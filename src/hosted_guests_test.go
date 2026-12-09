package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"testing"
	"time"
)

func hostedTestRoom(t *testing.T) (*Hub, *Client, hostedRoomArgs) {
	t.Helper()
	f := newRankedRoomFixture(t)
	host := f.client(t, f.session(t, false))
	return f.h, host, hostedRoomArgs{RoomCode: host.room.Code, InviteToken: guestInviteForTest(t, f.h, host),
		Nickname: "小狮子", RequestID: "b28fc06d-60b2-4346-bfb9-050190351d71"}
}

func callHostedForTest(t *testing.T, h *Hub, tool, token string, args hostedRoomArgs) map[string]any {
	t.Helper()
	result, err := h.hostedGuestCall(tool, token, args)
	if err != nil {
		t.Fatalf("%s: %v", tool, err)
	}
	return result
}

func expectHostedError(t *testing.T, h *Hub, tool, token string, args hostedRoomArgs, code string) {
	t.Helper()
	_, err := h.hostedGuestCall(tool, token, args)
	var pe *platformError
	if !errors.As(err, &pe) || pe.code != code {
		t.Fatalf("%s returned %v, want %s", tool, err, code)
	}
}

func TestHostedGuestPrivateIdempotentJoin(t *testing.T) {
	h, host, args := hostedTestRoom(t)
	drain(host)
	untrusted := args
	untrusted.RequestID = "nickname"
	expectHostedError(t, h, "join_guest_room", "", untrusted, "invalid_request")

	type receipt struct {
		data map[string]any
		err  error
	}
	concurrent := make(chan receipt, 6)
	for range cap(concurrent) {
		go func() {
			data, err := h.hostedGuestCall("join_guest_room", "", args)
			concurrent <- receipt{data, err}
		}()
	}
	var token string
	for range cap(concurrent) {
		replay := <-concurrent
		if replay.err != nil {
			t.Fatal(replay.err)
		}
		if token == "" {
			token = replay.data["seat_token"].(string)
		}
		if replay.data["seat_token"] != token || replay.data["ready"] != false || replay.data["display_name"] != "小狮子" {
			t.Fatal("concurrent retries allocated a different seat")
		}
	}
	if len(host.room.members()) != 2 || len(h.hostedGuests) != 1 || len(h.hostedJoins) != 1 || h.hasHostedGuest(args.InviteToken) || h.hasHostedGuest(host.player.Token) {
		t.Fatal("invalid admission, token scope or replay bookkeeping")
	}
	for _, m := range drain(host) {
		data, _ := json.Marshal(m)
		if bytes.Contains(data, []byte(token)) || bytes.Contains(data, []byte(args.RequestID)) {
			t.Fatal("public roster exposed a guest credential")
		}
	}
	untrusted = args
	untrusted.Nickname = "Other"
	expectHostedError(t, h, "join_guest_room", "", untrusted, "request_conflict")
	untrusted = args
	untrusted.RequestID = ""
	other := callHostedForTest(t, h, "join_guest_room", "", untrusted)["seat_token"].(string)
	if other == token || len(host.room.members()) != 3 {
		t.Fatal("the public invitation and matching nickname identified another pilot")
	}
	callHostedForTest(t, h, "leave_room", other, hostedRoomArgs{})
	expectHostedError(t, h, "observe", other, hostedRoomArgs{}, "invalid_seat")

	mmAction(t, h, host, map[string]any{"type": "rename_room", "code": "新房间"})
	recovered := callHostedForTest(t, h, "join_guest_room", "", args)
	if recovered["seat_token"] != token || recovered["room"] != "新房间" {
		t.Fatal("lost successful join response could not be recovered after rename")
	}
	mmAction(t, h, host, map[string]any{"type": "guest_invite", "enabled": false})
	expectHostedError(t, h, "join_guest_room", "", args, "invalid_guest_invite")
	state := callHostedForTest(t, h, "observe", token, hostedRoomArgs{})
	if _, private := state["seat_token"]; private || state["room"] != "新房间" || state["script_status"] != "manual" {
		t.Fatal("private pilot did not follow the room independently of invite revocation")
	}
	mmAction(t, h, host, map[string]any{"type": "kick", "target": state["tank_id"], "member": state["member"]})
	if h.hasHostedGuest(token) || len(h.hostedGuests) != 0 || len(h.hostedJoins) != 0 {
		t.Fatal("a kicked pilot retained authority or replay state")
	}
}

func TestHostedGuestSeesRoomStartPreference(t *testing.T) {
	h, host, args := hostedTestRoom(t)
	joined := callHostedForTest(t, h, "join_guest_room", "", args)
	if joined["auto_start"] != true {
		t.Fatal("missing default auto-start setting")
	}
	mmAction(t, h, host, map[string]any{"type": "set_auto_start", "enabled": false})
	status := callHostedForTest(t, h, "observe", joined["seat_token"].(string), hostedRoomArgs{})
	if status["auto_start"] != false || status["start_countdown_ms"] != nil {
		t.Fatal("hosted seat did not see manual-start mode")
	}
}

func TestHostedGuestReadyStrategyCompletesMatchWithoutPolling(t *testing.T) {
	h, host, args := hostedTestRoom(t)
	r := host.room
	r.Game.Rules.ScoreTarget = 1
	joined := callHostedForTest(t, h, "join_guest_room", "", args)
	token := joined["seat_token"].(string)
	p := r.member(joined["tank_id"].(int))
	if p.Client.send != nil || p.Client.updates != nil || h.clients[p.Client] {
		t.Fatal("a pull-only pilot retains a socket or frame queue")
	}
	mmAction(t, h, host, map[string]any{"type": "start"})
	if r.Game.Phase != "lobby" {
		t.Fatal("unready hosted pilot allowed a start")
	}
	ready := true
	expectHostedError(t, h, "upload_cel_script", token, hostedRoomArgs{Model: "test-model", Source: "(", Ready: &ready}, "bad_script")
	if p.Ready || p.script != nil {
		t.Fatal("invalid script changed readiness")
	}
	drain(host)
	callHostedForTest(t, h, "upload_cel_script", token, hostedRoomArgs{Model: "test-model", Source: `{"forward":true}`, Ready: &ready})
	roomPackets := 0
	for _, m := range drain(host) {
		if m["type"] == "room" {
			roomPackets++
			if m["canStart"] != true {
				t.Fatal("combined upload and ready published an intermediate roster")
			}
		}
	}
	if roomPackets != 1 {
		t.Fatal("host did not receive the committed readiness update")
	}
	advanceRoomStart(t, h, host.room)
	if r.Game.Phase != "countdown" || p.Ready {
		t.Fatal("host start did not consume readiness")
	}
	// The actual simulation clock advances past both leases with no guest
	// calls. The strategy must be evaluated by the authoritative simulation.
	now := time.Now().Add(2 * roomIdleLimit)
	r.Game.PhaseTime = 0
	h.tick(now)
	h.tick(now.Add(time.Second))
	if !h.hasHostedGuest(token) || !p.script.runner.input.Forward {
		t.Fatal("hosted strategy did not pilot a live battle without a heartbeat")
	}
	r.Game.eliminateTank(r.Game.Tanks[host.player.ID], p.ID)
	h.tick(now.Add(2 * time.Second))
	if r.Game.Phase != "roundOver" || r.Game.Scores[p.ID] != 1 {
		t.Fatal("hosted strategy did not survive round completion")
	}
	block := make(chan struct{})
	r.Game.roundFence = block
	r.Game.PhaseTime = 0
	settled := now.Add(2 * roomIdleLimit)
	h.tick(settled)
	if !h.hasHostedGuest(token) {
		t.Fatal("pending round settlement removed a hosted pilot")
	}
	close(block)
	h.tick(settled)
	if r.Game.Phase != "matchOver" || p.Ready {
		t.Fatal("final match result or readiness is incorrect")
	}
	h.tick(settled.Add(time.Second))
	h.tick(settled.Add(11 * time.Minute))
	if !h.hasHostedGuest(token) || r.member(p.ID) == nil || len(h.hostedJoins) == 0 {
		t.Fatal("post-match idle pilot was removed")
	}
}

func TestHostedGuestControlOrderingAndObservation(t *testing.T) {
	h, host, args := hostedTestRoom(t)
	r := host.room
	joined := callHostedForTest(t, h, "join_guest_room", "", args)
	token := joined["seat_token"].(string)
	p := r.member(joined["tank_id"].(int))
	callHostedForTest(t, h, "upload_cel_script", token, hostedRoomArgs{Model: "test-model", Source: `{"fire":true}`})
	if p.Ready || p.script == nil {
		t.Fatal("standalone upload must keep the pilot unready")
	}
	callHostedForTest(t, h, "remove_cel_script", token, hostedRoomArgs{})
	if p.Ready || p.script != nil {
		t.Fatal("removing the script must restore an unready manual pilot")
	}
	expectHostedError(t, h, "control", token, hostedRoomArgs{}, "control_unavailable")
	callHostedForTest(t, h, "set_ready", token, hostedRoomArgs{})
	advanceRoomStart(t, h, host.room)
	callHostedForTest(t, h, "control", token, hostedRoomArgs{Forward: true, Fire: true, AimY: 1, Seq: 8})
	if !p.Input.Forward || p.Input.AimY != 1 || !p.FirePending {
		t.Fatal("manual controller did not feed shared movement and firing channel")
	}
	p.Input = Input{} // Round spawn clears simulation input.
	expectHostedError(t, h, "control", token, hostedRoomArgs{Seq: 8, Left: true}, "stale_input")
	release := callHostedForTest(t, h, "control", token, hostedRoomArgs{})
	if release["seq"] != uint64(9) || p.Input.Seq != 9 || p.Input.Fire || p.Input.Forward {
		t.Fatal("implicit sequence failed to release the prior controls across a spawn")
	}
	obs := callHostedForTest(t, h, "observe", token, hostedRoomArgs{Full: true})
	var state stateWire
	if json.Unmarshal(obs["state"].(json.RawMessage), &state) != nil || state.World == nil || len(state.Tanks) != 2 {
		t.Fatal("full observation lacks current maze or combatants")
	}
	var roster roomMetadataWire
	if json.Unmarshal(obs["roster"].(json.RawMessage), &roster) != nil || roster.Players[p.ID].Name != p.Name || !roster.Players[p.ID].GuestAgent {
		t.Fatal("observation lacks authoritative public roster")
	}
	s := p.Client.hosted
	s.calls = hostedSeatCallsPerSecond - 1
	s.callWindow = time.Now()
	callHostedForTest(t, h, "observe", token, hostedRoomArgs{})
	expectHostedError(t, h, "control", token, hostedRoomArgs{Fire: true}, "rate_limited")
	if p.Input.Fire || p.Input.Seq != 9 {
		t.Fatal("a rate-limited control changed the simulation input")
	}
	s.lastUse = time.Now().Add(-11 * time.Minute)
	if !h.hasHostedGuest(token) {
		t.Fatal("idle manual pilot lost its seat")
	}
	h.tick(time.Now())
	if r.member(p.ID) == nil || len(h.hostedGuests) == 0 || len(h.hostedJoins) == 0 {
		t.Fatal("idle manual pilot was removed")
	}
}

func TestHostedGuestUnshareReclaimsKeys(t *testing.T) {
	h, host, args := hostedTestRoom(t)
	token := callHostedForTest(t, h, "join_guest_room", "", args)["seat_token"].(string)
	mmAction(t, h, host, map[string]any{"type": "unshare"})
	if h.hasHostedGuest(token) || len(h.hostedGuests) != 0 || len(h.hostedJoins) != 0 {
		t.Fatal("unsharing leaked a private capability or replay key")
	}
}

func TestInvitedHostedAgentWaitsForNextMatchSeat(t *testing.T) {
	h, host, args := hostedTestRoom(t)
	r := host.room
	r.Game.Phase = "playing"
	for id := 1; id < maxTanks; id++ {
		r.Players[id] = &Player{ID: id, Kind: "bot"}
	}
	for range maxSpectators {
		r.putViewer(&Player{ID: r.viewerID(), Spectating: true})
	}
	players, tanks, scores := r.Players, r.Game.Tanks, r.Game.Scores
	first := callHostedForTest(t, h, "join_guest_room", "", args)
	args.RequestID = ""
	second := callHostedForTest(t, h, "join_guest_room", "", args)
	token := first["seat_token"].(string)
	p := r.member(first["tank_id"].(int))
	q := r.member(second["tank_id"].(int))
	if first["waiting_for_next_match"] != true || first["seat_role"] != "waiting" || first["next_match_ready"] != false ||
		r.WaitingAgents[p.ID] != p || r.Spectators[p.ID] != nil {
		t.Fatal("live invited Agent did not enter the independent staging roster", first)
	}
	yes := true
	callHostedForTest(t, h, "upload_cel_script", token, hostedRoomArgs{Model: "test-model", Source: `{"forward":true}`})
	callHostedForTest(t, h, "set_ready", token, hostedRoomArgs{Ready: &yes})
	callHostedForTest(t, h, "upload_cel_script", second["seat_token"].(string), hostedRoomArgs{Model: "test-model", Source: `{"reverse":true}`, Ready: &yes})
	expectHostedError(t, h, "control", token, hostedRoomArgs{Forward: true}, "control_unavailable")
	wire := h.roomWire(r)
	if len(wire.WaitingAgents) != 2 || !wire.WaitingAgents[0].NextReady || wire.WaitingAgents[0].ID != p.ID ||
		len(wire.Spectators) != maxSpectators || r.Players != players || r.Game.Tanks != tanks || r.Game.Scores != scores {
		t.Fatal("staging changed the current combat or spectator roster")
	}
	now := time.Now()
	r.Game.Phase = "roundOver"
	r.Players[1] = nil
	h.broadcastRoomAt(r, now)
	if !p.Spectating || !q.Spectating {
		t.Fatal("an Agent entered between rounds")
	}
	r.Players[1] = &Player{ID: 1, Kind: "bot"}
	r.Game.Phase = "matchOver"
	h.broadcastRoomAt(r, now)
	if !p.Spectating || !q.Spectating || p.nextScript == nil {
		t.Fatal("full room did not retain the waiting lineup")
	}
	r.Players[1] = nil
	h.broadcastRoomAt(r, now)
	if r.Players[1] != p || p.Spectating || !p.Ready || p.script == nil || p.nextScript != nil || !q.Spectating || len(r.WaitingAgents) != 1 {
		t.Fatal("first ready Agent did not take the first available seat")
	}
	if resumed := callHostedForTest(t, h, "observe", token, hostedRoomArgs{}); resumed["tank_id"] != 1 || resumed["ready"] != true {
		t.Fatal("seat promotion broke the existing hosted connection", resumed)
	}
}

func TestNextMatchStagingCapacityIsIndependent(t *testing.T) {
	f := newRankedRoomFixture(t)
	h := f.h
	host := f.client(t, f.session(t, false))
	args := hostedRoomArgs{RoomCode: host.room.Code, InviteToken: guestInviteForTest(t, h, host)}
	r := host.room
	r.Game.Phase = "playing"
	for range maxWaitingAgents {
		r.putViewer(&Player{ID: r.viewerID(), Spectating: true, waitingAgent: true})
	}
	expectHostedError(t, h, "join_guest_room", "", args, "room_capacity")
	c := fakeClient()
	h.addClient(c)
	mmAction(t, h, c, map[string]any{"type": "join", "code": r.Code, "game_session": f.session(t, false).GameSession, "spectating": true})
	if c.room != r || r.Spectators[c.player.ID] != c.player || len(r.WaitingAgents) != maxWaitingAgents {
		t.Fatal("full staging roster blocked a spectator")
	}
}

func TestHostedGuestColorReservationAndAutomaticFallback(t *testing.T) {
	h, host, args := hostedTestRoom(t)
	first := callHostedForTest(t, h, "join_guest_room", "", args)["seat_token"].(string)
	args.RequestID = ""
	second := callHostedForTest(t, h, "join_guest_room", "", args)["seat_token"].(string)
	color := 0
	callHostedForTest(t, h, "set_color", first, hostedRoomArgs{ColorIndex: &color})
	expectHostedError(t, h, "set_color", second, hostedRoomArgs{ColorIndex: &color}, "color_taken")
	r := host.room
	r.Game.startMatch(r.Players)
	seen := map[string]bool{}
	for _, tank := range r.Game.Tanks {
		if tank != nil {
			if seen[tank.Color] {
				t.Fatalf("duplicate combat color %s", tank.Color)
			}
			seen[tank.Color] = true
		}
	}
	if r.Game.Tanks[1].Color != tankColors[color] || r.Game.Tanks[0].Color == tankColors[color] {
		t.Fatal("chosen color did not take priority over automatic color")
	}
}
