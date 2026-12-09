package main

import (
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"
)

func TestRankedGuestScriptsArchiveAndCompete(t *testing.T) {
	f := newRankedRoomFixture(t)
	h := f.h
	host := f.client(t, f.session(t, false))
	invite := hostedRoomArgs{RoomCode: host.room.Code, InviteToken: guestInviteForTest(t, h, host)}
	guest := callHostedForTest(t, h, "join_guest_room", "", invite)
	token := guest["seat_token"].(string)
	expectHostedError(t, h, "upload_cel_script", token, hostedRoomArgs{Source: "{}"}, "bad_model")
	expectHostedError(t, h, "upload_cel_script", token, hostedRoomArgs{Model: "model\ninjection", Source: "{}"}, "bad_model")
	expectHostedError(t, h, "upload_cel_script", token, hostedRoomArgs{Model: "test-model", Source: "("}, "bad_script")
	const source = `{"forward":true,"fire":true} // Private source marker`
	for range 2 {
		callHostedForTest(t, h, "upload_cel_script", token, hostedRoomArgs{Model: "  test-model  ", Harness: "  Codex  ", Source: source})
	}
	scriptAction(t, h, host, "script_upload", `{"reverse":true}`)
	var count int
	var id, name, saved string
	err := h.ranked.db.QueryRow("SELECT COUNT(*), COALESCE(MAX(id),''), COALESCE(MAX(name),''), COALESCE(MAX(source),'') FROM ranked_guest_scripts").
		Scan(&count, &id, &name, &saved)
	if err != nil || count != 1 || saved != source {
		t.Fatalf("unexpected archive count %d, %v", count, err)
	}
	var model string
	if err := h.ranked.db.QueryRow("SELECT model FROM ranked_guest_script_models WHERE script=?", id).Scan(&model); err != nil || model != "test-model" {
		t.Fatalf("unexpected archived model: %q, %v", model, err)
	}
	var harness string
	if err := h.ranked.db.QueryRow("SELECT harness FROM ranked_guest_script_harnesses WHERE script=? AND model=?", id, model).Scan(&harness); err != nil || harness != "Codex" {
		t.Fatalf("unexpected archived harness: %q, %v", harness, err)
	}
	callHostedForTest(t, h, "leave_room", token, hostedRoomArgs{})

	session := f.session(t, false)
	player := f.enter(t, session, "human", "")
	enqueued := player.room.Queue.Enqueued
	h.tick(enqueued.Add(guestScriptWait - time.Second))
	if player.room.Queue == nil {
		t.Fatal("automated opponent did not wait for registered opponents")
	}
	now := enqueued.Add(guestScriptWait + time.Second)
	h.tick(now)
	battle := player.room
	ranked := battle.rankedMatch()
	if ranked == nil || battle.Players[1] == nil || battle.Players[1].Client != nil || !battle.Players[1].platformScript || battle.Players[1].script == nil {
		t.Fatal("no archived strategy in the ranked battle")
	}
	if ranked.Entrants[1].ParticipantID != id || ranked.Entrants[1].TierName != "黑铁" {
		t.Fatalf("incorrect initial opponent standing: %+v", ranked.Entrants[1])
	}
	public, err := json.Marshal(drain(player))
	if err != nil || strings.Contains(string(public), "Private source marker") || !strings.Contains(string(public), name) {
		t.Fatal("ranked public messages lost the opponent name or exposed its source", err)
	}
	started := now.Add(time.Second)
	rankBegin(t, h, battle, started)
	if !battle.Game.Tanks[1].Alive {
		t.Fatal("autonomous seat did not spawn")
	}
	initial := battle.Game.Tanks[1].Y
	for i := 1; i <= 12; i++ {
		h.tick(started.Add(time.Duration(i) * time.Second / 60))
	}
	if battle.Game.Tanks[1].Y >= initial {
		t.Fatal("autonomous strategy did not drive its tank")
	}
	mmAction(t, h, player, map[string]any{"type": "ranked_forfeit"})
	if ranked.Result == nil || ranked.Result.Winner != 1 || ranked.Result.Players[1].After.Wins != 1 ||
		ranked.Result.Players[1].After.Stars != 1 || ranked.Result.Players[0].After.Losses != 1 {
		t.Fatalf("normal ranked settlement did not update both seats: %+v", ranked.Result)
	}
	reopened, err := openRankedStore(h.ranked.db)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := reopened.guestScriptOpponent(ranked.Entrants[0], 400, now.Add(time.Minute)); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("the same registered player immediately received the same script: %v", err)
	}
	opponent, archived, err := reopened.guestScriptOpponent(ranked.Entrants[0], 400, now.Add(time.Hour))
	if err != nil || opponent.ParticipantID != id || archived != source {
		t.Fatalf("script identity did not survive reopening: %+v, %v", opponent, err)
	}

}

func TestRankedGuestScriptsPreferRegisteredOpponent(t *testing.T) {
	f := newRankedRoomFixture(t)
	h := f.h
	if _, err := h.ranked.archiveGuestScript("{}", "test-model", "", time.Now()); err != nil {
		t.Fatal(err)
	}
	a := f.enter(t, f.session(t, true), "cel", "{}")
	b := f.enter(t, f.session(t, true), "cel", "{}")
	latest := b.room.Queue.Enqueued.Add(guestScriptWait + time.Second)
	h.tick(latest)
	if a.room != b.room || a.room.rankedMatch() == nil || a.room.Players[0].platformScript || a.room.Players[1].platformScript {
		t.Fatal("available registered competitors were not paired together")
	}
}
