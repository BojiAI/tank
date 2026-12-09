package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func TestCombatJournalSurvivesUpgradeAndReplaysOnce(t *testing.T) {
	app, f, people := roundFixture(t)
	store := app.hub.rounds
	pilot, opponent := people[0].AccountID, people[1].AccountID
	// The old server has round_totals, but no combat table. An unpublished
	// outcome from that version can still be present in the journal at startup.
	if _, err := f.db.Exec("DROP TABLE round_combat_totals"); err != nil {
		t.Fatal(err)
	}
	legacy := fmt.Sprintf(`[{"participant":%q,"id":"old-event-awaiting-replay","mode":"ctf","result":"win"}]`, pilot)
	if err := os.WriteFile(filepath.Join(store.directory, "legacy.json"), []byte(legacy), 0600); err != nil {
		t.Fatal(err)
	}
	store, err := openRoundStore(f.db, store.game)
	if err != nil {
		t.Fatal(err)
	}
	rows, _, err := store.leaderboard("all", "online", 0)
	if err != nil || len(rows) != 1 || rows[0].Wins != 1 || rows[0].Combat != nil {
		t.Fatalf("old history: %+v, %v", rows, err)
	}

	combat := roundCombat{Eliminations: 3, Deaths: 2, SelfDestructs: 1, TeamKills: 1}
	batch := []roundRecord{
		{participant: pilot, id: "new-completed-event", mode: "ctf", result: "loss", combat: &combat},
		{participant: opponent, id: "new-completed-event", mode: "ctf", result: "win", combat: &roundCombat{}},
		{participant: "unregistered_guest", id: "new-completed-event", mode: "ctf", result: "win", combat: &combat},
		{participant: pilot, id: "new-combat-only-event", mode: "ctf", combat: &roundCombat{Deaths: 1}},
	}
	store.online(batch)
	store.online(batch)
	combat.Eliminations = 99 // The asynchronous journal owns the values present at settlement.
	if err := store.retryJournal(); err != nil {
		t.Fatal(err)
	}
	store, err = openRoundStore(f.db, store.game)
	if err != nil {
		t.Fatal(err)
	}
	rows, _, err = store.leaderboard("ctf", "online", 0)
	if err != nil || len(rows) != 2 {
		t.Fatalf("standings: %+v, %v", rows, err)
	}
	winner, second := rows[0], rows[1]
	if winner.ParticipantID != opponent || winner.Combat == nil || *winner.Combat != (roundCombat{}) || winner.CombatRounds != 1 {
		t.Errorf("measured zero: %+v", winner)
	}
	want := roundCombat{Eliminations: 3, Deaths: 3, SelfDestructs: 1, TeamKills: 1}
	if second.ParticipantID != pilot || second.Wins != 1 || second.Losses != 1 || second.Rounds != 2 || second.Combat == nil || *second.Combat != want || second.CombatRounds != 1 {
		t.Errorf("deduplicated mixed coverage: %+v, combat %+v", second, second.Combat)
	}
	tx, err := f.db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	if err = deleteAccountRounds(tx, pilot, ""); err != nil {
		t.Fatal(err)
	}
	var n int
	if err = tx.QueryRow("SELECT COUNT(*) FROM round_combat_totals WHERE participant=?", pilot).Scan(&n); err != nil || n != 0 {
		t.Fatal("account erasure", n, err)
	}
}

func TestLeaderboardFindsFilteredRankBeyondFirstPage(t *testing.T) {
	app, f, people := roundFixture(t)
	store := app.hub.rounds
	agent, _ := f.bindAgent(t, people[0])
	tx, err := f.db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	for i := 0; i < roundPageSize+1; i++ {
		id := fmt.Sprintf("u_rank_fixture_%05d", i)
		if _, err = tx.Exec("INSERT INTO platform_accounts(account_id,email,callsign) VALUES(?,?,?)", id, id+"@example.test", id); err != nil {
			t.Fatal(err)
		}
		if err = store.save(tx, "online", []roundRecord{{participant: id, id: "ranking-fixture-event", mode: "ctf", result: "win"}}); err != nil {
			t.Fatal(err)
		}
	}
	if err = store.save(tx, "online", []roundRecord{{participant: agent.AgentID, id: "ranking-fixture-event", mode: "ctf", result: "loss"}}); err != nil {
		t.Fatal(err)
	}
	if err = tx.Commit(); err != nil {
		t.Fatal(err)
	}
	h := http.NewServeMux()
	app.registerRoundHTTP(h)
	testPage := func(query string, code int) ([]roundStanding, bool) {
		t.Helper()
		resp := httptest.NewRecorder()
		h.ServeHTTP(resp, httptest.NewRequest("GET", "/api/rounds/leaderboard?"+query, nil))
		if resp.Code != code {
			t.Fatalf("%s: %d %s", query, resp.Code, resp.Body.String())
		}
		var page struct {
			Entries []roundStanding
			HasMore bool
		}
		if code == 200 {
			if err := json.Unmarshal(resp.Body.Bytes(), &page); err != nil {
				t.Fatal(err)
			}
		}
		return page.Entries, page.HasMore
	}
	if rows, more := testPage("", 200); len(rows) != roundPageSize || !more || rows[0].Rank != 1 {
		t.Fatal("first page", len(rows), more)
	}
	if rows, more := testPage("offset=50", 200); len(rows) != 2 || more || rows[1].Rank != 52 {
		t.Fatal("second page", rows, more)
	}
	if rows, more := testPage("participantId="+agent.AgentID, 200); len(rows) != 1 || more || rows[0].Rank != 52 {
		t.Fatal("lookup", rows, more)
	}
	if rows, _ := testPage("kind=agent&participantId="+agent.AgentID, 200); len(rows) != 1 || rows[0].Rank != 1 {
		t.Fatal("agent rank", rows)
	}
	for _, q := range []string{"kind=human&participantId=" + agent.AgentID, "mode=koth&participantId=" + agent.AgentID, "source=local&participantId=" + agent.AgentID} {
		if rows, more := testPage(q, 200); len(rows) != 0 || more {
			t.Fatal(q, rows, more)
		}
	}
	testPage("kind=guest", 400)
	testPage("offset=50&participantId="+agent.AgentID, 400)
}

func TestClientCombatReportsStayLocalAndValidateWholeBatch(t *testing.T) {
	app, _, people := roundFixture(t)
	h := http.NewServeMux()
	app.registerRoundHTTP(h)
	post := func(events string, want int) {
		t.Helper()
		req := httptest.NewRequest("POST", "/api/rounds/local", bytes.NewBufferString(`{"events":[`+events+`]}`))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+people[0].Session)
		resp := httptest.NewRecorder()
		h.ServeHTTP(resp, req)
		if resp.Code != want {
			t.Fatalf("%s: %d (%s)", events, resp.Code, resp.Body.String())
		}
	}
	round := `{"id":"local-mixed-round-1","mode":"ctf","result":"win","combat":{"eliminations":2,"deaths":1,"selfDestructs":1,"teamKills":1}}`
	for _, bad := range []string{`{"eliminations":-1}`, `{"deaths":1,"selfDestructs":2}`, `{"eliminations":1000001}`, `{"eliminations":1.5}`, `{"otherPlayerId":"fake"}`, `{}`} {
		post(round+`,{"id":"invalid-local-event","mode":"ctf","combat":`+bad+`}`, 400)
	}
	store := app.hub.rounds
	query := func(source string) []roundStanding {
		t.Helper()
		rows, _, err := store.leaderboardContext(context.Background(), roundPageKey{"ctf", source, "human"}, 0, people[0].AccountID)
		if err != nil {
			t.Fatal(err)
		}
		return rows
	}
	if len(query("all")) != 0 {
		t.Fatal("partial invalid batch was recorded")
	}
	post(round, 200)
	post(round, 200)
	post(`{"id":"local-combat-only-event","mode":"ctf","combat":{"eliminations":1}}`, 200)
	if rows := query("online"); len(rows) != 0 {
		t.Fatalf("local data leaked online: %+v", rows)
	}
	rows := query("all")
	want := roundCombat{Eliminations: 3, Deaths: 1, SelfDestructs: 1, TeamKills: 1}
	if len(rows) != 1 || rows[0].Wins != 1 || rows[0].LocalRounds != 1 || rows[0].CombatRounds != 1 || rows[0].Combat == nil || *rows[0].Combat != want {
		t.Fatalf("local counters: %+v", rows)
	}
}
