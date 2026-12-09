package main

import (
	"fmt"
	"testing"
	"time"
)

func TestNextScriptWaitsForTheMatchToFinish(t *testing.T) {
	h, clients, r := makeRoom(t, 2)
	pilot, observer := clients[1], clients[0]
	p := pilot.player
	scriptAction(t, h, pilot, "script_upload", `{"left":true}`)
	active := p.script
	now := time.Now()
	h.startPreparedMatch(r, now)
	p.Input, p.InputAt, p.FirePending = Input{Seq: 17, Forward: true}, now, true
	drain(observer)
	scriptAction(t, h, pilot, "script_upload", `{"right":true}`)
	first := p.nextScript
	if first == nil || p.script != active || p.Ready || !p.Input.Forward || p.InputAt != now || !p.FirePending {
		t.Fatal("staging a replacement during the opening countdown changed the current pilot")
	}
	wire := h.roomWire(r).Players[p.ID]
	if wire.Script != "active" || wire.NextScript != "queued" {
		t.Fatalf("roster did not distinguish this match from the next: %+v", wire)
	}
	for _, msg := range drain(observer) {
		if msg["type"] == "script_status" {
			t.Fatal("the other participant received the private upload receipt")
		}
	}
	r.Game.Phase = "playing"
	scriptAction(t, h, pilot, "script_upload", `{"reverse":true}`)
	last := p.nextScript
	if last == nil || last == first || p.script != active {
		t.Fatal("editing the next pilot changed the running one")
	}
	scriptAction(t, h, pilot, "script_upload", `{"fire":1}`)
	if !hasError(pilot, "bad_script") || p.nextScript != last || p.script != active {
		t.Fatal("invalid source discarded a validated pilot")
	}
	r.Game.Phase, r.Game.PhaseTime = "roundOver", 0
	h.tick(last.validatedAt.Add(time.Second))
	if r.Game.Phase != "countdown" || r.Game.Round != 2 || p.nextScript != last || p.script != active {
		t.Fatal("the next match's script leaked into an intermediate round")
	}
	p.Input = Input{Seq: 21, Forward: true}
	r.Game.Phase, r.Game.PhaseTime, r.Game.roundClinched = "roundOver", 0, true
	h.tick(last.validatedAt.Add(scriptReadyDelay))
	if r.Game.Phase != "matchOver" || p.nextScript != nil || p.script != last.driver || !p.Ready || p.Input.Seq != 21 || p.Input.Forward {
		t.Fatalf("match completion: phase=%s queued=%t promoted=%t ready=%t input=%+v", r.Game.Phase, p.nextScript != nil, p.script == last.driver, p.Ready, p.Input)
	}
	promoted := 0
	for _, msg := range drain(pilot) {
		if msg["type"] == "script_status" && msg["status"] == "active" && msg["promoted"] == true {
			promoted++
		}
	}
	if promoted != 1 {
		t.Fatalf("got %d promotion notices", promoted)
	}
}

func TestManualPilotCanCancelOrPromoteNextScript(t *testing.T) {
	h, clients, r := makeRoom(t, 2)
	host, pilot := clients[0], clients[1]
	p := pilot.player
	h.startPreparedMatch(r, time.Now())
	r.Game.Phase = "playing"
	p.Input = Input{Seq: 9, Reverse: true}
	scriptAction(t, h, pilot, "script_upload", `{}`)
	if p.nextScript == nil || p.script != nil || !p.Input.Reverse {
		t.Fatal("uploading a future pilot interrupted manual control")
	}
	scriptAction(t, h, pilot, "script_remove", "")
	if p.nextScript != nil || p.script != nil || !p.Input.Reverse || p.Input.Seq != 9 {
		t.Fatal("cancelling a future pilot changed the current controls")
	}
	found := false
	for _, msg := range drain(pilot) {
		if msg["type"] == "script_status" && msg["status"] == "queue_cleared" {
			found = true
		}
	}
	if !found {
		t.Fatal("missing queued removal receipt")
	}
	scriptAction(t, h, pilot, "script_upload", `{}`)
	next := p.nextScript
	action(t, h, host, map[string]any{"type": "lobby"})
	if next == nil || r.Game.Phase != "lobby" || p.nextScript != nil || p.script != next.driver || p.Ready ||
		!p.scriptReadyAt.Equal(next.validatedAt.Add(scriptReadyDelay)) {
		t.Fatal("returning to the lobby did not preserve the partial preparation interval")
	}
	h.tick(next.validatedAt.Add(scriptReadyDelay))
	if !p.Ready {
		t.Fatal("next pilot never became ready")
	}
}

func TestPendingAndActiveScriptsShareOneSeatAtCapacity(t *testing.T) {
	h, clients, r := makeRoom(t, 3)
	first, second, third := clients[0], clients[1], clients[2]
	scriptAction(t, h, first, "script_upload", `{}`)
	// Reserve all but one other seat across unrelated rooms.
	for i := 0; i < maxScriptPlayers-2; i++ {
		code := fmt.Sprintf("full-%d", i/maxTanks)
		if h.rooms[code] == nil {
			h.rooms[code] = &Room{}
		}
		h.rooms[code].Players[i%maxTanks] = &Player{script: first.player.script}
	}
	r.Game.Phase = "playing"
	scriptAction(t, h, first, "script_upload", `{}`)
	if first.player.nextScript == nil || h.scriptSlotsFull() {
		t.Fatal("an active pilot reserved an extra script seat for the next match")
	}
	scriptAction(t, h, second, "script_upload", `{}`)
	previous := second.player.nextScript
	if previous == nil || !h.scriptSlotsFull() {
		t.Fatal("a manual pilot did not reserve a seat for its next script")
	}
	scriptAction(t, h, third, "script_upload", `{}`)
	if !hasError(third, "script_full") || third.player.nextScript != nil {
		t.Fatal("an unreserved participant exceeded the script seat limit")
	}
	scriptAction(t, h, second, "script_upload", `{"right":true}`)
	if second.player.nextScript == nil || second.player.nextScript == previous {
		t.Fatal("the pilot could not edit its reservation at capacity")
	}
	scriptAction(t, h, second, "script_remove", "")
	if h.scriptSlotsFull() {
		t.Fatal("cancelling the reservation did not release the script seat")
	}
}

func TestCompilingUploadKeepsItsIntendedSeatAndMatch(t *testing.T) {
	h, clients, r := makeRoom(t, 2)
	pilot := clients[1]
	p := pilot.player
	m := clientMessage{Type: "script_upload", RoomCode: r.Code, Member: p.Member, Source: `{}`}
	program, err := compileScript(m.Source)
	if err != nil {
		t.Fatal(err)
	}
	begin := func() roomScriptTarget {
		t.Helper()
		target, ok := h.scriptTarget(pilot, m)
		if !ok {
			t.Fatal("fixture cannot submit its script")
		}
		return target
	}
	now := time.Now()
	lobbyUpload := begin()
	h.startPreparedMatch(r, now)
	h.finishRoomScriptUpload(pilot, m, lobbyUpload, program, nil, now)
	if !hasError(pilot, "script_changed") || p.script != nil || p.nextScript != nil {
		t.Fatal("a late lobby upload applied to the wrong match")
	}
	superseded := begin()
	scriptAction(t, h, pilot, "script_upload", `{"forward":true}`)
	queued := p.nextScript
	h.finishRoomScriptUpload(pilot, m, superseded, program, nil, now)
	if !hasError(pilot, "script_changed") || queued == nil || p.nextScript != queued {
		t.Fatal("an older compilation overwrote a newer valid edit")
	}
	// Returning to setup is still the intended upcoming match. Revalidate
	// against the installed revision and start readiness at completion.
	inMatch := begin()
	action(t, h, clients[0], map[string]any{"type": "lobby"})
	completed := now.Add(time.Second)
	h.finishRoomScriptUpload(pilot, m, inMatch, program, nil, completed)
	if p.script == nil || p.script == queued.driver || p.script.runner.program != program || p.nextScript != nil ||
		!p.scriptReadyAt.Equal(completed.Add(scriptReadyDelay)) {
		t.Fatal("a valid replacement finishing during setup missed its upcoming match")
	}
}

func TestDisconnectedPilotKeepsNextScriptWithoutReadyVote(t *testing.T) {
	h, cs, r := makeRoom(t, 2)
	p := cs[1].player
	h.startPreparedMatch(r, time.Now())
	scriptAction(t, h, cs[1], "script_upload", `{}`)
	next := p.nextScript
	h.removeClient(cs[1])
	r.Game.Phase, r.Game.PhaseTime, r.Game.roundClinched = "roundOver", 0, true
	h.tick(next.validatedAt.Add(scriptReadyDelay))
	if p.script != next.driver || p.nextScript != nil || p.Ready || !p.scriptReadyAt.IsZero() || !r.startAt.IsZero() {
		t.Fatal("the disconnected pilot must keep its validated script and wait for reconnect")
	}
	resumed := fakeClient()
	action(t, h, resumed, map[string]any{"type": "join", "code": r.Code, "token": p.Token})
	if resumed.player != p || p.Ready || p.scriptReadyAt.IsZero() {
		t.Fatal("reconnecting did not rearm the pilot's preparation interval")
	}
	h.tick(p.scriptReadyAt)
	if !p.Ready || r.startAt.IsZero() {
		t.Fatal("resumed pilot failed to rejoin the ready lineup")
	}
}

func TestCompilingPilotWaitsForDurableMatchEnd(t *testing.T) {
	h, cs, r := makeRoom(t, 2)
	pilot := cs[1]
	p := pilot.player
	scriptAction(t, h, pilot, "script_upload", `{"left":true}`)
	active := p.script
	now := time.Now()
	h.startPreparedMatch(r, now)
	m := clientMessage{Type: "script_upload", RoomCode: r.Code, Member: p.Member, Source: `{}`}
	target, ok := h.scriptTarget(pilot, m)
	program, err := compileScript(m.Source)
	if !ok || err != nil {
		t.Fatalf("cannot start the pending upload: %v", err)
	}
	saved := make(chan struct{})
	r.Game.Phase, r.Game.roundFence = "matchOver", saved
	h.finishRoomScriptUpload(pilot, m, target, program, nil, now)
	queued := p.nextScript
	if queued == nil || p.script != active || p.Ready {
		t.Fatal("an in-flight upload changed the finishing match before settlement")
	}
	h.tick(now.Add(scriptReadyDelay))
	if p.nextScript != queued || p.script != active {
		t.Fatal("a blocked match promoted the new pilot")
	}
	close(saved)
	h.tick(now.Add(scriptReadyDelay))
	if p.nextScript != nil || p.script != queued.driver || !p.Ready {
		t.Fatal("completed durable settlement did not promote the queued pilot")
	}
}
