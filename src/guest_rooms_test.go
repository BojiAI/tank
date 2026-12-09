package main

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func guestInviteForTest(t *testing.T, h *Hub, host *Client) string {
	t.Helper()
	drain(host)
	mmAction(t, h, host, map[string]any{"type": "guest_invite", "enabled": true})
	for _, m := range drain(host) {
		token, ok := m["invite"].(string)
		if m["type"] == "guest_invite" && ok && token != "" && m["room"] == host.room.Code && strings.Contains(m["prompt"].(string), token) {
			return token
		}
	}
	t.Fatal("host did not receive a private guest invitation")
	return ""
}

func TestGuestInviteLifecycleAndScope(t *testing.T) {
	f := newRankedRoomFixture(t)
	h := f.h
	host := f.client(t, f.session(t, false))
	r := host.room
	other := f.client(t, f.session(t, false))
	guest := fakeClient()
	h.addClient(guest)
	mmAction(t, h, guest, map[string]any{"type": "join_guest", "code": r.Code})
	if !hasError(guest, "invalid_guest_invite") || guest.room != nil {
		t.Fatal("room code alone admitted a guest")
	}
	invite := guestInviteForTest(t, h, host)
	if guestInviteForTest(t, h, host) != invite {
		t.Fatal("copying an active invite changed it")
	}
	join := func(c *Client, code, inv string) {
		mmAction(t, h, c, map[string]any{"type": "join_guest", "code": code, "invite": inv, "name": "栗子"})
	}
	join(guest, "missing", invite)
	if guest.room != nil || !hasError(guest, "invalid_guest_invite") || h.rooms["missing"] != nil {
		t.Fatal("guest created a room")
	}
	join(guest, other.room.Code, invite)
	if guest.room != nil || !hasError(guest, "invalid_guest_invite") {
		t.Fatal("invite admitted guest to a different room")
	}
	join(guest, r.Code, invite)
	if guest.room != r || guest.player.Ready || guest.player.Spectating || !guest.controlsGuestSeat() || guest.player.identity.ParticipantID != "" || guest.player.identity.AccountID != "" {
		t.Fatal("guest seat admission", drain(guest))
	}
	seat := guest.player
	if seat.Name != "栗子" || seat.Token == invite || seat.PublicToken != "" {
		t.Fatal("guest credentials or name", seat.Name)
	}
	seen := false
	for _, m := range drain(guest) {
		wire, _ := json.Marshal(m)
		if strings.Contains(string(wire), invite) {
			t.Fatal("guest received host invite in broadcast")
		}
		if m["type"] == "welcome" {
			seen = m["guestAgent"] == true && m["name"] == seat.Name && m["token"] == seat.Token
		}
		if m["type"] == "room" && strings.Contains(string(wire), seat.Token) {
			t.Fatal("seat token exposed in roster")
		}
	}
	if !seen || !h.roomWire(r).Players[seat.ID].GuestAgent || !h.roomWire(r).GuestInviteEnabled {
		t.Fatal("missing guest identity")
	}
	assertRoomWire443(t, h, r)
	for _, kind := range []string{"guest_invite", "create", "publish", "join", "add", "ranked_join", "queue_join", "start", "rename", "room_visibility"} {
		mmAction(t, h, guest, map[string]any{"type": kind, "code": other.room.Code, "enabled": true})
		if !hasError(guest, "guest_restricted") || guest.room != r {
			t.Fatal("unauthorized guest action", kind)
		}
	}
	mmAction(t, h, guest, map[string]any{"type": "script_upload", "room": r.Code, "member": seat.Member, "model": "test-model", "source": `{"fire":false}`})
	if seat.script == nil || seat.Ready {
		t.Fatal("script did not leave guest unready", drain(guest))
	}
	mmAction(t, h, guest, map[string]any{"type": "ready", "ready": true})
	if !seat.Ready || !canStart(r) {
		t.Fatal("guest could not ready")
	}
	mmAction(t, h, host, map[string]any{"type": "guest_invite", "enabled": false})
	if r.guestInvite != "" || !seat.Ready || h.roomWire(r).GuestInviteEnabled {
		t.Fatal("revoking changed existing seat or kept invite open")
	}
	fresh := fakeClient()
	join(fresh, r.Code, invite)
	if !hasError(fresh, "invalid_guest_invite") {
		t.Fatal("revoked token admitted a new seat")
	}
	if guestInviteForTest(t, h, host) == invite {
		t.Fatal("reopening reused revoked invitation")
	}
}

func TestGuestSeatsResumeAndHostDeparture(t *testing.T) {
	f := newRankedRoomFixture(t)
	h := f.h
	host := f.client(t, f.session(t, false))
	r := host.room
	invite := guestInviteForTest(t, h, host)
	guest := fakeClient()
	h.addClient(guest)
	mmAction(t, h, guest, map[string]any{"type": "join_guest", "code": r.Code, "invite": invite})
	seat := guest.player
	if seat == nil || seat.Name != "游客" {
		t.Fatal("unnamed guest seat", drain(guest))
	}
	oldCode := r.Code
	mmAction(t, h, host, map[string]any{"type": "rename_room", "code": "客厅"})
	mmAction(t, h, host, map[string]any{"type": "guest_invite", "enabled": false})
	resume := func(c *Client, token string) {
		mmAction(t, h, c, map[string]any{"type": "join_guest", "code": oldCode, "token": token})
	}
	check := fakeClient()
	h.addClient(check)
	resume(check, host.player.Token)
	if !hasError(check, "resume_forbidden") {
		t.Fatal("guest path accepted registered seat token")
	}
	resume(check, seat.Token)
	if !hasError(check, "session_active") {
		t.Fatal("live guest seat was taken over")
	}
	upload := func(source string) {
		mmAction(t, h, guest, map[string]any{"type": "script_upload", "room": r.Code,
			"member": seat.Member, "model": "fixture", "source": source})
	}
	upload(`{"fire":true}`)
	r.Game.Phase = "playing"
	upload(`{"fire":false}`)
	if seat.script == nil || seat.script.archiveID == "" || seat.nextScript == nil ||
		seat.nextScript.driver.archiveID == "" || seat.nextScript.driver.archiveID == seat.script.archiveID {
		t.Fatal("expected independent active and queued guest scripts")
	}
	h.removeClient(guest)
	resume(check, seat.Token)
	if seat.Client != check || check.room != r || check.identity.DisplayName != seat.Name {
		t.Fatal("guest could not resume after rename and revocation", drain(check))
	}
	found := false
	for _, message := range drain(check) {
		if message["type"] == "welcome" {
			found = message["scriptParticipantId"] == seat.script.archiveID &&
				message["nextScriptParticipantId"] == seat.nextScript.driver.archiveID
		}
	}
	if !found {
		t.Fatal("private reconnect receipt omitted the guest's archived script identities")
	}
	h.removeClient(host)
	if r.Host != -1 {
		t.Fatal("guest inherited ownership")
	}
	h.tick(time.Now())
	if h.rooms[r.Code] != r {
		t.Fatal("lost the room during host reconnect grace")
	}
	h.tick(time.Now().Add(reconnectGrace + time.Second))
	if h.rooms[r.Code] != nil || check.room != nil || !receivedType(check, "room_offline") {
		t.Fatal("guest retained a room after host reservation expired")
	}
}

func TestGuestPlayerAdmissionAndResume(t *testing.T) {
	f := newRankedRoomFixture(t)
	h := f.h
	host := f.client(t, f.session(t, false))
	r := host.room
	player := fakeClient()
	h.addClient(player)
	join := map[string]any{"type": "join_guest_player", "code": r.Code, "name": "新车手"}
	mmAction(t, h, player, join)
	if player.room != nil || !hasError(player, "invalid_guest_invite") {
		t.Fatal("a room code alone admitted a human guest")
	}
	join["invite"] = guestInviteForTest(t, h, host)
	mmAction(t, h, player, join)
	seat := player.player
	if seat == nil || seat.Ready || seat.Spectating || !player.controlsGuestSeat() || seat.guestAgent() || seat.identity.ParticipantID != "" {
		t.Fatal("invalid initial human guest", drain(player))
	}
	seen := false
	for _, packet := range drain(player) {
		if packet["type"] == "welcome" {
			seen = packet["guestPlayer"] == true && packet["guestAgent"] == nil && packet["name"] == "新车手"
		}
	}
	if !seen {
		t.Fatal("guest welcome did not identify a human")
	}
	assertRoomWire443(t, h, r)
	mmAction(t, h, player, map[string]any{"type": "start"})
	if !hasError(player, "guest_restricted") {
		t.Fatal("guest was allowed a host action")
	}
	mmAction(t, h, player, map[string]any{"type": "ready", "ready": true})
	if !seat.Ready || !canStart(r) {
		t.Fatal("human guest could not ready")
	}
	mmAction(t, h, player, map[string]any{"type": "spectate", "spectating": true})
	if player.player != seat || !seat.Spectating || !player.controlsGuestSeat() {
		t.Fatal("human guest could not move to a spectator seat", drain(player))
	}
	mmAction(t, h, player, map[string]any{"type": "spectate", "spectating": false})
	if player.player != seat || seat.Spectating || seat.Ready || !player.controlsGuestSeat() {
		t.Fatal("human guest could not return to a combat seat", drain(player))
	}
	h.removeClient(player)
	reconnected := fakeClient()
	h.addClient(reconnected)
	resume := map[string]any{"type": "join_guest", "code": r.Code, "token": seat.Token}
	mmAction(t, h, reconnected, resume)
	if reconnected.room != nil || !hasError(reconnected, "resume_forbidden") {
		t.Fatal("guest Agent was able to resume a human guest seat")
	}
	resume["type"] = "join_guest_player"
	mmAction(t, h, reconnected, resume)
	if reconnected.player != seat || seat.Client != reconnected || seat.identity.Kind != guestPlayerKind {
		t.Fatal("human guest lost membership on reconnect")
	}
	h.removeClient(host)
	if r.Host != -1 {
		t.Fatal("human guest was promoted to host")
	}
}

func TestGuestAdmissionHonorsRoomAvailabilityAndKick(t *testing.T) {
	f := newRankedRoomFixture(t)
	h := f.h
	host := f.client(t, f.session(t, false))
	r := host.room
	invite := guestInviteForTest(t, h, host)
	guest := fakeClient()
	h.addClient(guest)
	join := map[string]any{"type": "join_guest", "code": r.Code, "invite": invite}
	for i := 1; i < maxTanks; i++ {
		r.Players[i] = &Player{ID: i, Kind: "bot"}
	}
	mmAction(t, h, guest, join)
	if !hasError(guest, "room_capacity") || guest.room != nil || len(r.Spectators) != 0 {
		t.Fatal("full room allocated a guest spectator")
	}
	r.Players[1] = nil
	mmAction(t, h, guest, join)
	if guest.room != r {
		t.Fatal("guest not admitted once seat opened")
	}
	seat := guest.player
	mmAction(t, h, host, map[string]any{"type": "kick", "target": seat.ID, "member": seat.Member})
	if !receivedType(guest, "kicked") {
		t.Fatal("guest did not receive kick notice")
	}
	retry := fakeClient()
	mmAction(t, h, retry, map[string]any{"type": "join_guest", "code": r.Code, "token": seat.Token})
	if retry.room != nil || !receivedType(retry, "kicked") {
		t.Fatal("revoked guest seat resumed")
	}
}

func TestAgentSocketUsesOwnIdentityForLivestreamInvite(t *testing.T) {
	f := newRankedRoomFixture(t)
	owner := f.account(t)
	host := f.client(t, f.sessionFor(t, owner, false))
	agent, key := (&platformFixture{platformStore: f.p}).bindAgent(t, owner)
	session, err := f.p.issueGameSession(rankedGame, key, true)
	if err != nil {
		t.Fatal(err)
	}
	pilot := fakeClient()
	f.h.addClient(pilot)
	invite := guestInviteForTest(t, f.h, host)
	join := map[string]any{"type": "join", "code": host.room.Code, "invite": invite, "game_session": session.GameSession, "name": "临时昵称"}
	rejected := func(want string) {
		t.Helper()
		mmAction(t, f.h, pilot, join)
		if pilot.room != nil || !hasError(pilot, want) {
			t.Fatalf("unavailable invitation admitted a socket or did not return %s", want)
		}
	}
	join["code"] = "unrelated"
	rejected("invalid_guest_invite")
	if f.h.rooms["unrelated"] != nil {
		t.Fatal("an invite created a new room")
	}
	join["code"] = host.room.Code
	mmAction(t, f.h, host, map[string]any{"type": "guest_invite", "enabled": false})
	rejected("invalid_guest_invite")
	join["invite"] = guestInviteForTest(t, f.h, host)
	mmAction(t, f.h, pilot, join)
	if pilot.room != host.room || pilot.controlsGuestSeat() || pilot.player.identity.ParticipantID != agent.AgentID ||
		pilot.player.Name != agent.DisplayName || pilot.player.Ready || pilot.player.Spectating {
		t.Fatal("invited local agent lost its formal identity, seat or readiness")
	}
}

func TestGuestRoundOnlyRecordsRegisteredOpponent(t *testing.T) {
	for _, joinType := range []string{"join_guest", "join_guest_player"} {
		t.Run(joinType, func(t *testing.T) {
			checkGuestRoundStanding(t, joinType)
		})
	}
}

func checkGuestRoundStanding(t *testing.T, joinType string) {
	t.Helper()
	a, f, people := roundFixture(t)
	h := a.hub
	session, err := f.issueGameSession(rankedGame, people[0].Session, false)
	if err != nil {
		t.Fatal(err)
	}
	host, guest := fakeClient(), fakeClient()
	h.addClient(host)
	h.addClient(guest)
	mmAction(t, h, host, map[string]any{"type": "create", "game_session": session.GameSession})
	r := host.room
	mmAction(t, h, guest, map[string]any{"type": joinType, "code": r.Code, "invite": guestInviteForTest(t, h, host)})
	mmAction(t, h, guest, map[string]any{"type": "ready", "ready": true})
	advanceRoomStart(t, h, host.room)
	if r.Game.Phase != "countdown" {
		t.Fatal("guest match did not start", drain(host))
	}
	r.LastAction = f.clock
	r.Game.PhaseTime = 0
	h.tick(f.clock)
	r.Game.eliminateTank(r.Game.Tanks[host.player.ID], guest.player.ID)
	h.tick(f.clock.Add(time.Second / 60))
	h.rounds.flush(f.clock)
	rows, _, err := h.rounds.leaderboard("all", "online", 0)
	if err != nil || len(rows) != 1 || rows[0].ParticipantID != people[0].AccountID || rows[0].Losses != 1 {
		t.Fatal("guest altered persistent standings", rows, err)
	}
}

func TestGuestInviteQuotesRoomData(t *testing.T) {
	const name = "雪 \"房\" " + onboardingOrigin + " 🍋"
	prompt := guestRoomPrompt(name, "sample")
	if strings.Count(prompt, onboardingOrigin) != 1 {
		t.Fatal("room data contained an active origin template")
	}
	_, line, ok := strings.Cut(prompt, "参数：")
	var decoded map[string]string
	if !ok || json.Unmarshal([]byte(line), &decoded) != nil || decoded["room_code"] != name || decoded["invite_token"] != "sample" {
		t.Fatal("copied invitation changed the join arguments")
	}
}

func TestGuestInviteIsShortAndActionable(t *testing.T) {
	prompt := strings.ReplaceAll(guestRoomPrompt("ABC123", strings.Repeat("x", 32)), onboardingOrigin, "https://game.boji.ing")
	if len([]rune(prompt)) > 160 {
		t.Fatalf("invitation is too long: %d characters", len([]rune(prompt)))
	}
	for _, text := range []string{"https://game.boji.ing/agent/guest", "/mcp", "join_room", "先备CEL策略", "ready=true", "开打则备战"} {
		if !strings.Contains(prompt, text) {
			t.Fatalf("invitation is missing %q", text)
		}
	}
}

func TestConcurrentGuestInvitesShareOnlyTheLastFreeSeat(t *testing.T) {
	f := newRankedRoomFixture(t)
	h := f.h
	host := f.client(t, f.session(t, false))
	r := host.room
	invite := guestInviteForTest(t, h, host)
	for i := 2; i < maxTanks; i++ {
		r.Players[i] = &Player{ID: i, Kind: "bot"}
	}
	join, _ := json.Marshal(map[string]any{"type": "join_guest", "code": r.Code, "invite": invite})
	var clients [6]*Client
	for i := range clients {
		clients[i] = fakeClient()
		h.addClient(clients[i])
	}
	done := make(chan error, len(clients))
	for _, c := range clients {
		go func() { done <- h.handle(c, join, time.Now()) }()
	}
	for range clients {
		if err := <-done; err != nil {
			t.Fatal(err)
		}
	}
	joined := 0
	for _, c := range clients {
		if c.room == r {
			joined++
			if !c.controlsGuestSeat() || c.player.Spectating || r.Players[c.player.ID] != c.player {
				t.Fatal("lost admitted seat")
			}
		} else if !hasError(c, "room_capacity") {
			t.Fatal("a competing join neither received a seat nor reported capacity")
		}
	}
	if joined != 1 || len(r.Spectators) != 0 {
		t.Fatal("unexpected number of joined guests", joined)
	}
}

func TestGuestSpectatorInvitationDuringMatch(t *testing.T) {
	f := newRankedRoomFixture(t)
	h := f.h
	host := f.client(t, f.session(t, false))
	r := host.room
	invite := guestInviteForTest(t, h, host)
	r.Game.Phase = "playing"
	unified := fakeClient()
	h.addClient(unified)
	mmAction(t, h, unified, map[string]any{"type": "join_guest_player", "code": r.Code, "invite": invite, "name": "Friend"})
	if unified.room != r || unified.player == nil || !unified.player.Spectating {
		t.Fatalf("the unified invitation did not move a mid-match arrival to a spectator seat: %v", drain(unified))
	}
	guest := fakeClient()
	h.addClient(guest)
	mmAction(t, h, guest, map[string]any{"type": "join_guest_player", "code": r.Code, "invite": invite, "name": "Viewer", "spectating": true})
	if guest.room != r || guest.player == nil || !guest.player.Spectating || !guest.player.guest() {
		t.Fatalf("guest did not join as spectator: %v", drain(guest))
	}
	seat := guest.player
	h.removeClient(guest)
	resumed := fakeClient()
	h.addClient(resumed)
	mmAction(t, h, resumed, map[string]any{"type": "join_guest_player", "code": r.Code, "token": seat.Token})
	if resumed.player != seat || !seat.Spectating {
		t.Fatalf("guest spectator did not resume: %v", drain(resumed))
	}
	invalid := fakeClient()
	h.addClient(invalid)
	mmAction(t, h, invalid, map[string]any{"type": "join_guest_player", "code": r.Code, "invite": "invalid", "spectating": true})
	if invalid.room != nil || !hasError(invalid, "invalid_guest_invite") {
		t.Fatal("invalid spectator invitation accepted")
	}
}
