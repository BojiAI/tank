package main

import (
	"errors"
	"reflect"
	"sync"
	"testing"
	"time"
)

func hostedAgentHost(t *testing.T, h *Hub, f *platformFixture, account platformAccount) *Client {
	t.Helper()
	session, err := f.issueGameSession("leqra", account.Session, false)
	if err != nil {
		t.Fatal(err)
	}
	c := fakeClient()
	h.addClient(c)
	mmAction(t, h, c, map[string]any{"type": "create", "game_session": session.GameSession})
	if c.room == nil {
		t.Fatal("failed to create room")
	}
	return c
}

func TestHostedAgentJoinIsIsolatedAndRetryable(t *testing.T) {
	app, f, accounts := roundFixture(t)
	h := app.hub
	host := hostedAgentHost(t, h, f, accounts[0])
	otherRoom := hostedAgentHost(t, h, f, accounts[1]).room
	agent, key := f.bindAgent(t, accounts[0])
	otherKey, err := f.issueKey(accounts[0].Session, "second harness")
	if err != nil {
		t.Fatal(err)
	}
	args := hostedRoomArgs{RoomCode: host.room.Code}
	fails := func(tool, bearer string, input hostedRoomArgs, code string) {
		t.Helper()
		_, err := h.hostedAgentCall(tool, bearer, input)
		var pe *platformError
		if !errors.As(err, &pe) || pe.code != code {
			t.Fatalf("%s error %v, want %s", tool, err, code)
		}
	}
	fails("join_room", accounts[0].Session, args, errPlatformAuth.code)
	fails("join_room", key, hostedRoomArgs{RoomCode: "missing"}, "room_missing")
	if len(h.rooms) != 2 {
		t.Fatal("missing room was created")
	}
	var group sync.WaitGroup
	for range 4 {
		group.Go(func() {
			joined, err := h.hostedAgentCall("join_room", key, args)
			if err != nil || joined["agent_id"] != agent.AgentID || joined["member"] != uint64(2) || joined["guest_agent"] != false || joined["ready"] != false || joined["seat_token"] != nil {
				t.Errorf("join did not recover the same permanent unready Agent seat: %v", err)
			}
		})
	}
	group.Wait()
	if len(h.hostedAgents) != 1 || len(host.room.members()) != 2 || !h.hasHostedAgent(key) || h.hasHostedAgent(otherKey.Key) {
		t.Fatal("retries changed the roster or another harness obtained control")
	}
	pilot := host.room.Players[1]
	if pilot == nil || h.hasHostedGuest(pilot.Token) || h.hasHostedGuest(key) || h.hasHostedAgent(pilot.Token) {
		t.Fatal("guest and registered credentials are interchangeable")
	}
	fails("set_ready", otherKey.Key, hostedRoomArgs{}, "not_joined")
	fails("join_room", otherKey.Key, hostedRoomArgs{RoomCode: otherRoom.Code}, "agent_in_room")
	fails("join_room", key, hostedRoomArgs{RoomCode: otherRoom.Code}, "agent_in_room")

	// Stdio/WebSocket harnesses for this Agent cannot create a second tank
	// while the hosted seat is active, even under a different valid key.
	s, err := f.issueGameSession("leqra", otherKey.Key, true)
	if err != nil {
		t.Fatal(err)
	}
	local := fakeClient()
	h.addClient(local)
	stdioJoin := map[string]any{"type": "join", "code": otherRoom.Code, "game_session": s.GameSession}
	mmAction(t, h, local, stdioJoin)
	if local.room != nil || !hasError(local, "agent_in_room") {
		t.Fatal("a second permanent seat was admitted via WebSocket")
	}
	drain(host)
	name := "松鸦"
	if _, err := f.updateAgentProfile(key, agentProfileRequest{Nickname: &name}, true); err != nil {
		t.Fatal(err)
	}
	h.tick(time.Now())
	if pilot.Name != name {
		t.Fatal("profile edits did not reach the absent pilot's seat")
	}
	if _, err := h.hostedAgentCall("leave_room", key, hostedRoomArgs{}); err != nil {
		t.Fatal(err)
	}
	if h.hasHostedAgent(key) || len(host.room.members()) != 1 {
		t.Fatal("leaving did not release the seat")
	}
	mmAction(t, h, local, stdioJoin)
	if local.room != otherRoom {
		t.Fatal("local MCP did not reacquire the Agent's released identity")
	}
	fails("join_room", key, args, "agent_in_room")
}

func TestHostedAgentWithoutAClientScoresUnderOwnID(t *testing.T) {
	app, f, accounts := roundFixture(t)
	h := app.hub
	host := hostedAgentHost(t, h, f, accounts[0])
	r := host.room
	agent, key := f.bindAgent(t, accounts[0])
	joined, err := h.hostedAgentCall("join_room", key, hostedRoomArgs{RoomCode: r.Code})
	if err != nil {
		t.Fatal(err)
	}
	p := r.Players[joined["tank_id"].(int)]
	if canStart(r) || p.identity.ParticipantID != agent.AgentID || p.identity.AccountID != accounts[0].AccountID {
		t.Fatal("incorrect permanent competitor or a fresh pilot is already ready")
	}
	ready := true
	_, err = h.hostedAgentCall("upload_cel_script", key, hostedRoomArgs{Source: `{"forward":true}`, Ready: &ready})
	if err != nil || !canStart(r) {
		t.Fatal("host cannot start with the installed strategy", err)
	}
	advanceRoomStart(t, h, host.room)
	r.LastAction = f.clock
	r.Game.PhaseTime = 0
	h.tick(f.clock)
	h.tick(f.clock.Add(time.Second / 60))
	if !p.script.runner.input.Forward {
		t.Fatal("server did not drive the bound Agent")
	}
	r.Game.eliminateTank(r.Game.Tanks[host.player.ID], p.ID)
	h.tick(f.clock.Add(time.Second / 30))
	h.rounds.flush(f.clock)
	rows, _, err := h.rounds.leaderboard("all", "online", 0)
	want := roundStanding{Rank: 1, ParticipantID: agent.AgentID, Name: agent.DisplayName, Kind: "agent", Wins: 1, Rounds: 1, CombatRounds: 1, Combat: &roundCombat{Eliminations: 1}}
	if err != nil || len(rows) != 2 || !reflect.DeepEqual(rows[0], want) || rows[1].ParticipantID != accounts[0].AccountID || rows[1].Losses != 1 {
		t.Fatal("owner and Agent were not settled independently", rows, err)
	}
}

func TestGuestRoleChangePreservesHostedAgentReadiness(t *testing.T) {
	app, f, accounts := roundFixture(t)
	h := app.hub
	host := hostedAgentHost(t, h, f, accounts[0])
	r := host.room
	args := hostedRoomArgs{RoomCode: r.Code, InviteToken: guestInviteForTest(t, h, host)}
	_, key := f.bindAgent(t, accounts[0])
	bound, err := h.hostedAgentCall("join_room", key, args)
	if err != nil {
		t.Fatal(err)
	}
	guest := callHostedForTest(t, h, "join_guest_room", "", args)
	ready := true
	upload := hostedRoomArgs{Model: "test-model", Source: `{"forward":true}`, Ready: &ready}
	if _, err := h.hostedAgentCall("upload_cel_script", key, upload); err != nil {
		t.Fatal(err)
	}
	callHostedForTest(t, h, "upload_cel_script", guest["seat_token"].(string), upload)
	boundPilot := r.member(bound["tank_id"].(int))
	guestPilot := r.member(guest["tank_id"].(int))

	human := fakeClient()
	h.addClient(human)
	mmAction(t, h, human, map[string]any{"type": "join_guest_player", "code": r.Code, "invite": args.InviteToken})
	mmAction(t, h, human, map[string]any{"type": "ready", "ready": true})
	if human.player == nil || !human.player.Ready || !canStart(r) {
		t.Fatal("host could not start with all three invited pilots ready")
	}
	for _, watch := range []bool{true, false} {
		role33(t, h, human, watch)
		if !boundPilot.Ready || !guestPilot.Ready || boundPilot.script == nil || guestPilot.script == nil {
			t.Fatalf("a hosted strategy lost its preparation after spectating=%t", watch)
		}
		if human.player.Spectating != watch || human.player.Ready || canStart(r) != watch {
			t.Fatalf("unexpected role, readiness or start availability after spectating=%t", watch)
		}
	}
	// Room rule changes still require every hosted pilot to confirm the new settings.
	rules := r.Game.settings()
	rules.ScoreTarget++
	mmAction(t, h, host, map[string]any{"type": "rules", "rules": rules})
	if r.Game.settings().ScoreTarget != rules.ScoreTarget || boundPilot.Ready || guestPilot.Ready {
		t.Fatal("room rule change did not reset both hosted pilots' readiness")
	}
	role33(t, h, human, true)
	if _, err := h.hostedAgentCall("set_ready", key, hostedRoomArgs{}); err != nil {
		t.Fatal(err)
	}
	callHostedForTest(t, h, "set_ready", guest["seat_token"].(string), hostedRoomArgs{})
	swap33(t, h, host, boundPilot, human.player)
	if !boundPilot.Spectating || boundPilot.Ready || human.player.Spectating || human.player.Ready || !guestPilot.Ready {
		t.Fatal("host swap must reset the two moved seats and preserve the other hosted pilot's vote")
	}
}

func TestHostedAgentKeyRevocationEndsUnattendedSeat(t *testing.T) {
	app, f, accounts := roundFixture(t)
	h := app.hub
	host := hostedAgentHost(t, h, f, accounts[0])
	r := host.room
	_, key := f.bindAgent(t, accounts[1])
	j, err := h.hostedAgentCall("join_room", key, hostedRoomArgs{RoomCode: r.Code})
	if err != nil {
		t.Fatal(err)
	}
	p := r.Players[j["tank_id"].(int)]
	ready := true
	if _, err = h.hostedAgentCall("upload_cel_script", key, hostedRoomArgs{Source: `{"forward":true}`, Ready: &ready}); err != nil {
		t.Fatal(err)
	}
	advanceRoomStart(t, h, host.room)
	if err = f.revokeKey(accounts[1].Session, p.identity.KeyID); err != nil {
		t.Fatal(err)
	}
	if h.hasHostedAgent(key) {
		t.Fatal("revoked grant is still authorized")
	}
	h.tick(time.Now())
	if r.Players[p.ID] != nil || len(h.hostedAgents) != 0 {
		t.Fatal("revoking an offline strategy did not release its seat")
	}
	if _, err = h.hostedAgentCall("join_room", key, hostedRoomArgs{RoomCode: r.Code}); !errors.Is(err, errPlatformAuth) {
		t.Fatal("revoked credential can rejoin", err)
	}
}

func TestHostedAgentLeavesHostRoleForReturningOwner(t *testing.T) {
	app, f, accounts := roundFixture(t)
	h := app.hub
	host := hostedAgentHost(t, h, f, accounts[0])
	r := host.room
	_, key := f.bindAgent(t, accounts[0])
	if _, err := h.hostedAgentCall("join_room", key, hostedRoomArgs{RoomCode: r.Code}); err != nil {
		t.Fatal(err)
	}
	resume := map[string]any{"type": "join", "code": r.Code, "token": host.player.Token, "game_session": host.gameSession}
	h.removeClient(host)
	if r.Host != -1 {
		t.Fatal("a hosted pilot took the host role without room management tools")
	}
	reconnected := fakeClient()
	h.addClient(reconnected)
	mmAction(t, h, reconnected, resume)
	if reconnected.room != r || r.Host != reconnected.player.ID {
		t.Fatal("returning room owner could not resume management")
	}
	viewerSession, err := f.issueGameSession("leqra", accounts[1].Session, false)
	if err != nil {
		t.Fatal(err)
	}
	viewer := fakeClient()
	h.addClient(viewer)
	mmAction(t, h, viewer, map[string]any{"type": "join", "code": r.Code, "spectating": true, "game_session": viewerSession.GameSession})
	h.removeClient(reconnected)
	if viewer.room != r || r.Host != viewer.player.ID || !viewer.player.Spectating {
		t.Fatal("connected human spectator lost host priority to the hosted pilot")
	}
}

func TestHostedAgentEntersOnlyAvailableFixedCombatSeats(t *testing.T) {
	app, f, accounts := roundFixture(t)
	h := app.hub
	host := hostedAgentHost(t, h, f, accounts[0])
	r := host.room
	_, key := f.bindAgent(t, accounts[1])
	args := hostedRoomArgs{RoomCode: r.Code}
	reject := func(code string) {
		t.Helper()
		_, err := h.hostedAgentCall("join_room", key, args)
		var pe *platformError
		if !errors.As(err, &pe) || pe.code != code || len(r.Spectators) != 0 || len(h.hostedAgents) != 0 {
			t.Fatalf("unavailable combat seat returned %v or added a spectator", err)
		}
	}
	r.Game.Phase = "playing"
	reject("room_unavailable")
	r.Game.Phase = "lobby"
	r.Game.Rules.Infinity = true
	reject("room_unavailable")
	r.Game.Rules.Infinity = false
	for i := 1; i < len(r.Players); i++ {
		r.Players[i] = &Player{ID: i, Kind: "bot"}
	}
	reject("room_capacity")
	var sessions int
	if err := f.db.QueryRow("SELECT COUNT(*) FROM platform_game_sessions WHERE key_id IS NOT NULL").Scan(&sessions); err != nil || sessions != 0 {
		t.Fatalf("unavailable room created game sessions: %d, %v", sessions, err)
	}
}

func TestBoundAgentCanWaitWithInvitationDuringMatch(t *testing.T) {
	app, f, accounts := roundFixture(t)
	h := app.hub
	host := hostedAgentHost(t, h, f, accounts[0])
	r := host.room
	_, key := f.bindAgent(t, accounts[1])
	invite := guestInviteForTest(t, h, host)
	r.Game.Phase = "playing"
	result, err := h.hostedAgentCall("join_room", key, hostedRoomArgs{RoomCode: r.Code, InviteToken: invite})
	if err != nil || result["waiting_for_next_match"] != true || result["agent_id"] == nil {
		t.Fatalf("bound Agent could not wait with its own identity: %v %v", result, err)
	}
	ready := true
	if result, err = h.hostedAgentCall("upload_cel_script", key, hostedRoomArgs{Source: `{"fire":true}`, Ready: &ready}); err != nil || result["next_match_ready"] != true {
		t.Fatalf("bound Agent could not ready a next-match script: %v %v", result, err)
	}
	r.Game.Phase = "matchOver"
	h.broadcastRoom(r)
	if result, err = h.hostedAgentCall("observe", key, hostedRoomArgs{}); err != nil || result["spectating"] != false || result["ready"] != true {
		t.Fatalf("bound Agent did not enter ready after the match: %v %v", result, err)
	}
}
