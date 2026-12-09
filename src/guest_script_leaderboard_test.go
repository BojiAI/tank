package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestArchivedGuestScriptLeaderboard(t *testing.T) {
	app, f, players := roundFixture(t)
	board := app.hub.rounds
	const script = "rule-archive_fixture"
	const insert = "INSERT INTO ranked_guest_scripts(id,digest,name,source,created) VALUES(?,?,?,?,0)"
	if _, err := f.db.Exec(insert, script, "private-digest", "Library Pilot", "private-source"); err != nil {
		t.Fatal(err)
	}
	if _, err := f.db.Exec(insert, "rule-never_played", "unused-digest", "Unplayed", "unplayed-source"); err != nil {
		t.Fatal(err)
	}
	router := http.NewServeMux()
	app.registerRoundHTTP(router)
	page := func(query string) []roundStanding {
		t.Helper()
		response := httptest.NewRecorder()
		router.ServeHTTP(response, httptest.NewRequest("GET", "/api/rounds/leaderboard?"+query, nil))
		if response.Code != 200 || strings.Contains(response.Body.String(), "private-") {
			t.Fatalf("unexpected public response: %d %s", response.Code, response.Body.String())
		}
		var page struct{ Entries []roundStanding }
		if err := json.Unmarshal(response.Body.Bytes(), &page); err != nil {
			t.Fatal(err)
		}
		return page.Entries
	}
	if got := page("kind=script"); len(got) != 0 {
		t.Fatalf("unplayed archive ranked: %+v", got)
	}

	records := []roundRecord{
		{participant: script, id: "archived_round_first", mode: "ctf", result: "win", combat: &roundCombat{Eliminations: 3}},
		{participant: script, id: "archived_round_second", mode: "ctf", result: "loss", combat: &roundCombat{Eliminations: 1, Deaths: 2, SelfDestructs: 1}},
		{participant: players[0].AccountID, id: "archived_round_first", mode: "ctf", result: "loss"},
		{participant: "rule-missing_archive", id: "archived_round_first", mode: "ctf", result: "win"},
	}
	// A journal replay must not credit the same appearance twice. A separate
	// appearance of the same archive has an independent receipt.
	for range 2 {
		board.online(records)
		board.flush(time.Now())
	}
	// The store must not accept a client-reported result for an archive.
	tx, err := f.db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	if err := board.save(tx, "local", records[:1]); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	var count int
	if err := f.db.QueryRow("SELECT COUNT(*) FROM round_receipts WHERE participant=? OR participant=?", script, "rule-missing_archive").Scan(&count); err != nil || count != 2 {
		t.Fatalf("expected two authoritative receipts, got %d (%v)", count, err)
	}
	if all := page(""); len(all) != 2 || all[0].ParticipantID != script || all[1].Kind != "human" {
		t.Fatalf("mixed board: %+v", all)
	}
	for _, query := range []string{"kind=agent", "kind=script&source=local", "kind=script&mode=survival", "kind=human&participantId=" + script} {
		if got := page(query); len(got) != 0 {
			t.Fatalf("%s: %+v", query, got)
		}
	}
	rows := page("kind=script&mode=ctf&participantId=" + script)
	if len(rows) != 1 {
		t.Fatalf("personal lookup: %+v", rows)
	}
	entry := rows[0]
	want := roundCombat{Eliminations: 4, Deaths: 2, SelfDestructs: 1}
	if entry.ParticipantID != script || entry.Kind != "script" || entry.Name != "Library Pilot" || entry.Rank != 1 ||
		entry.Rounds != 2 || entry.Wins != 1 || entry.Losses != 1 || entry.Combat == nil || *entry.Combat != want || entry.CombatRounds != 2 {
		t.Fatalf("script standing: %+v, combat %+v", entry, entry.Combat)
	}
	if _, err := f.db.Exec("UPDATE ranked_guest_scripts SET name='Renamed', disabled=1 WHERE id=?", script); err != nil {
		t.Fatal(err)
	}
	if got := page(""); len(got) != 2 || got[0].Name != "Renamed" || got[0].ParticipantID != script {
		t.Fatalf("cached leaderboard did not reflect library rename: %+v", got)
	}
}
