package main

import (
	"testing"
	"time"
)

// Drive the authoritative room clock without a ten-second sleep in gameplay fixtures.
func advanceRoomStart(t *testing.T, h *Hub, r *Room) {
	t.Helper()
	if r.startAt.IsZero() {
		t.Fatal("room has no pending start", r.Code, r.Game.Phase)
	}
	h.tick(r.startAt)
	if r.Game.Phase != "countdown" {
		t.Fatal("ready room did not start", r.Code, r.Game.Phase)
	}
}

func TestScriptAutoReadyAndHostCountdownReset(t *testing.T) {
	h, cs, r := makeRoom(t, 2)
	host, guest := cs[0], cs[1]
	scriptAction(t, h, guest, "script_upload", `{"forward": true}`)
	readyAt := guest.player.scriptReadyAt
	if readyAt.IsZero() || guest.player.Ready || !r.startAt.IsZero() {
		t.Fatal("new upload skipped the ready delay")
	}
	h.tick(readyAt.Add(-time.Nanosecond))
	if guest.player.Ready || !r.startAt.IsZero() {
		t.Fatal("script was ready early")
	}
	h.tick(readyAt)
	if !guest.player.Ready || !r.startAt.Equal(readyAt.Add(10*time.Second)) {
		t.Fatal("last player becoming ready did not start a ten-second countdown")
	}
	first := r.startAt
	reset := first.Add(-time.Second)
	host.msgWindow = time.Time{}
	if err := h.handle(host, []byte(`{"type":"start"}`), reset); err != nil {
		t.Fatal(err)
	}
	if r.Game.Phase != "lobby" || !r.startAt.Equal(reset.Add(10*time.Second)) {
		t.Fatal("host did not restart the full countdown", r.startAt)
	}
	h.tick(first)
	h.tick(r.startAt.Add(-time.Nanosecond))
	if r.Game.Phase != "lobby" {
		t.Fatal("room started on the old deadline or before the new one")
	}
	advanceRoomStart(t, h, r)
	if guest.player.Ready || !r.startAt.IsZero() || r.scriptMatchSerial != 1 {
		t.Fatal("match did not consume readiness exactly once")
	}
}

func TestRoomCountdownCancellationAndScriptOptOut(t *testing.T) {
	h, cs, r := makeRoom(t, 2)
	host, guest := cs[0], cs[1]
	now := time.Now()
	sendReady := func(c *Client, ready bool, at time.Time) {
		t.Helper()
		h.setRoomReady(c, clientMessage{Type: "ready", Ready: ready}, at)
	}
	scriptAction(t, h, guest, "script_upload", `{"forward": true}`)
	oldReady := guest.player.scriptReadyAt
	sendReady(guest, false, oldReady.Add(-time.Second))
	h.tick(oldReady)
	if guest.player.Ready || !guest.player.scriptReadyAt.IsZero() || !r.startAt.IsZero() {
		t.Fatal("manual unready did not cancel automatic readiness")
	}
	scriptAction(t, h, guest, "script_upload", `{"forward": false}`)
	if guest.player.scriptReadyAt.IsZero() {
		t.Fatal("replacement script did not rearm automatic readiness")
	}
	sendReady(guest, true, now)
	if !r.startAt.Equal(now.Add(roomStartDelay)) || !guest.player.scriptReadyAt.IsZero() {
		t.Fatal("explicit readiness did not start the countdown")
	}
	sendReady(guest, false, now.Add(time.Second))
	if !r.startAt.IsZero() {
		t.Fatal("withdrawing readiness did not cancel the countdown")
	}
	sendReady(guest, true, now.Add(2*time.Second))
	second := r.startAt
	h.removeClient(guest)
	h.tick(second)
	if !r.startAt.IsZero() || r.Game.Phase != "lobby" || r.Host != host.player.ID {
		t.Fatal("room started with a disconnected player")
	}
}

func TestRoomCountdownTracksHostScriptAndRoster(t *testing.T) {
	h, cs, r := makeRoom(t, 2)
	host, guest := cs[0], cs[1]
	action(t, h, guest, map[string]any{"type": "ready", "ready": true})
	first := r.startAt
	scriptAction(t, h, host, "script_upload", `{"forward": true}`)
	if first.IsZero() || !r.startAt.IsZero() || host.player.scriptReadyAt.IsZero() {
		t.Fatal("host script should get the same preparation window")
	}
	h.tick(host.player.scriptReadyAt)
	start := r.startAt
	viewer33(t, h, r, "AUDIENCE")
	if start.IsZero() || !r.startAt.Equal(start) {
		t.Fatal("adding a spectator interrupted the countdown")
	}
	h.configureRoom(host, clientMessage{Type: "add", Kind: "bot", Difficulty: "normal"}, start.Add(-time.Second))
	if !r.startAt.IsZero() || host.player.Ready || guest.player.Ready {
		t.Fatal("roster change retained earlier consent")
	}
	h.tick(start)
	if r.Game.Phase != "lobby" {
		t.Fatal("old roster started")
	}
}

func TestRetainedScriptReadiesAgainAfterMatch(t *testing.T) {
	h, cs, r := makeRoom(t, 2)
	guest := cs[1]
	scriptAction(t, h, guest, "script_upload", `{"forward": true}`)
	h.tick(guest.player.scriptReadyAt)
	firstStart := r.startAt
	advanceRoomStart(t, h, r)
	r.Game.Phase, r.Game.PhaseTime, r.Game.roundClinched = "roundOver", 0, true
	finished := firstStart.Add(time.Minute)
	h.tick(finished)
	if r.Game.Phase != "matchOver" || guest.player.Ready || !guest.player.scriptReadyAt.Equal(finished.Add(3*time.Second)) || !r.startAt.IsZero() {
		t.Fatal("retained script did not receive a new preparation window")
	}
	h.tick(guest.player.scriptReadyAt)
	if !guest.player.Ready || !r.startAt.Equal(finished.Add(13*time.Second)) {
		t.Fatal("rematch countdown did not follow the retained script's three-second delay")
	}
	advanceRoomStart(t, h, r)
	if r.scriptMatchSerial != 2 {
		t.Fatal("more than one match started for one countdown")
	}
}

func TestNonPartySetupCancelsBothTimers(t *testing.T) {
	h, cs, r := makeRoom(t, 2)
	scriptAction(t, h, cs[1], "script_upload", `{}`)
	due := cs[1].player.scriptReadyAt
	r.Queue = &QueueTicket{}
	r.refreshSetupTimers(due.Add(-time.Second))
	if !r.startAt.IsZero() || !cs[1].player.scriptReadyAt.IsZero() || r.setupTimerDue(due) {
		t.Fatal("party setup timers survived leaving fixed-room setup")
	}
}

func TestRoomAutoStartToggleKeepsReadinessAndRenewsDeadline(t *testing.T) {
	h, cs, r := makeRoom(t, 2)
	host, guest := cs[0], cs[1]
	now := time.Now()
	command := func(c *Client, packet string, at time.Time) {
		t.Helper()
		if err := h.handle(c, []byte(packet), at); err != nil {
			t.Fatal(err)
		}
	}
	const disable = `{"type":"set_auto_start","enabled":false}`
	const enable = `{"type":"set_auto_start","enabled":true}`
	if pref := h.roomWireAt(r, now).AutoStart; pref == nil || !*pref {
		t.Fatal("fixed rooms should start with automatic countdowns")
	}
	command(guest, `{"type":"ready","ready":true}`, now)
	first := r.startAt
	if !first.Equal(now.Add(roomStartDelay)) {
		t.Fatal("expected initial countdown", first)
	}
	command(guest, disable, now)
	command(host, `{"type":"set_auto_start"}`, now)
	if !hasError(guest, "not_host") || !hasError(host, "invalid_setting") || !r.startAt.Equal(first) {
		t.Fatal("unauthorized or malformed toggle affected the countdown")
	}
	command(host, disable, first.Add(-time.Second))
	h.tick(first)
	state := h.roomWireAt(r, first)
	if state.AutoStart == nil || *state.AutoStart || state.StartCountdownMs != 0 || !state.CanStart ||
		!guest.player.Ready || r.Game.Phase != "lobby" || !r.startAt.IsZero() {
		t.Fatal("disabling the timer must cancel the deadline and preserve readiness")
	}
	command(host, enable, first)
	second := first.Add(roomStartDelay)
	command(host, enable, first.Add(time.Second))
	if !r.startAt.Equal(second) {
		t.Fatal("enabling should give the lineup one fresh ten-second countdown", r.startAt)
	}
	h.tick(second.Add(-time.Nanosecond))
	if r.Game.Phase != "lobby" {
		t.Fatal("re-enabled countdown started early")
	}
	advanceRoomStart(t, h, r)
	command(host, disable, second)
	if !hasError(host, "auto_start_unavailable") || r.manualStart {
		t.Fatal("active match accepted a room setup change")
	}
}

func TestManualRoomStartStillAutoReadiesScripts(t *testing.T) {
	h, cs, r := makeRoom(t, 2)
	host, guest := cs[0], cs[1]
	action(t, h, host, map[string]any{"type": "set_auto_start", "enabled": false})
	action(t, h, host, map[string]any{"type": "start"})
	if !hasError(host, "not_ready") {
		t.Fatal("manual start bypassed readiness")
	}
	scriptAction(t, h, guest, "script_upload", `{"forward": true}`)
	readyAt := guest.player.scriptReadyAt
	h.tick(readyAt)
	h.tick(readyAt.Add(roomStartDelay))
	if !guest.player.Ready || !r.startAt.IsZero() || r.Game.Phase != "lobby" {
		t.Fatal("the script should be ready and waiting for its host")
	}
	start := readyAt.Add(roomStartDelay + time.Second)
	if err := h.handle(host, []byte(`{"type":"start"}`), start); err != nil {
		t.Fatal(err)
	}
	if r.Game.Phase != "countdown" || r.scriptMatchSerial != 1 || guest.player.Ready || !r.startAt.IsZero() {
		t.Fatal("host did not immediately start the prepared match")
	}
	r.Game.Phase, r.Game.PhaseTime, r.Game.roundClinched = "roundOver", 0, true
	h.tick(start.Add(time.Minute))
	h.tick(guest.player.scriptReadyAt)
	if !r.manualStart || r.Game.Phase != "matchOver" || !guest.player.Ready || !r.startAt.IsZero() {
		t.Fatal("manual start did not carry over to the rematch with a retained script")
	}
}
