package main

import (
	"context"
	"errors"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestRoundPublishedAfterDurableJournalAndRecoveredWithoutDoubleCount(t *testing.T) {
	app, f, people := roundFixture(t)
	s := app.hub.rounds
	h, clients, room := makeRoom(t, 2)
	h.rounds = s
	for i, c := range clients {
		c.player.identity = gameIdentity{ParticipantID: people[i].AccountID}
		drain(c)
	}
	g := room.Game
	g.rounds = s
	g.startMatch(room.Players)
	g.Phase = "playing"
	g.finishRound(0)
	if !g.roundFence.blocked() {
		t.Fatal("unpersisted result was ready")
	}
	h.broadcastRoom(room)
	h.sendState(clients[0], room)
	h.broadcastState(room)
	if got := drain(clients[0]); len(got) > 0 {
		t.Fatal("published before journal", got)
	}
	// Use the sole application connection. The journal fence must clear even
	// while an existing account/deletion transaction still owns SQLite.
	tx, err := f.db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	wrote := make(chan error, 1)
	go func() { wrote <- s.retryJournal() }()
	select {
	case err = <-wrote:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("journal attempted to acquire the nested DB connection")
	}
	if g.roundFence.blocked() {
		t.Fatal("durable result still withheld")
	}
	h.broadcastState(room)
	got := drain(clients[0])
	if len(got) != 1 || got[0]["phase"] != "roundOver" {
		t.Fatal("durable result not delivered", got)
	}
	if err = tx.Rollback(); err != nil {
		t.Fatal(err)
	}
	paths, err := s.journalFiles()
	if err != nil || len(paths) != 1 {
		t.Fatal(paths, err)
	}
	path := filepath.Join(s.directory, paths[0])
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	// Drop all process-owned state and re-open the same files, before a SQL commit.
	var dbPath string
	if err = f.db.QueryRow("SELECT file FROM pragma_database_list WHERE name='main'").Scan(&dbPath); err != nil {
		t.Fatal(err)
	}
	if err = f.db.Close(); err != nil {
		t.Fatal(err)
	}
	db, err := openAppDatabase(dbPath)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	for i := 0; i < 2; i++ {
		if i == 1 { // Crash after SQL commit, before journal file removal persisted.
			if err = os.WriteFile(path, data, 0600); err != nil {
				t.Fatal(err)
			}
		}
		reopened, err := openRoundStore(db, "leqra")
		if err != nil {
			t.Fatal(err)
		}
		rows, _, err := reopened.leaderboard("all", "online", 0)
		if err != nil || len(rows) != 2 || rows[0].Wins != 1 || rows[1].Losses != 1 {
			t.Fatal("replay produced wrong totals", rows, err)
		}
		if err = reopened.health(context.Background()); err != nil {
			t.Fatal(err)
		}
	}
}

func TestRoundJournalFaultHoldsInfinityAndReadinessRecovers(t *testing.T) {
	app, _, people := roundFixture(t)
	s := app.hub.rounds
	a := newInfiniteArena()
	a.rounds = s
	c := fakeClient()
	c.identity.ParticipantID = people[0].AccountID
	p := a.join(c, "Pilot", time.Now())
	drain(c)
	a.result = &infiniteResult{ID: p.ID, Name: p.Name}
	a.finishRoundEncounters()
	old := s.directory + ".moved"
	if err := os.Rename(s.directory, old); err != nil {
		t.Fatal(err)
	}
	s.flush(time.Now())
	if err := s.health(context.Background()); err == nil {
		t.Fatal("journal failure passed readiness")
	}
	a.broadcast()
	if msgs := drain(c); len(msgs) != 0 {
		t.Fatal("result visible after journal fault", msgs)
	}
	if err := os.Rename(old, s.directory); err != nil {
		t.Fatal(err)
	}
	s.flush(time.Now().Add(2 * time.Second))
	if err := s.health(context.Background()); err != nil {
		t.Fatal(err)
	}
	a.step(time.Now())
	if msgs := drain(c); len(msgs) != 1 || msgs[0]["result"] == nil {
		t.Fatal("recovered target outcome never reached player", msgs)
	}
}

func TestDeletedPilotCannotReappearFromReplayAndBoardCacheHonorsRename(t *testing.T) {
	app, f, people := roundFixture(t)
	s := app.hub.rounds
	const deleted = "gone-account"
	if _, err := f.db.Exec("INSERT INTO platform_accounts(account_id,callsign,email) VALUES(?,?,?)", deleted, "Former Pilot", "gone@example.test"); err != nil {
		t.Fatal(err)
	}
	both := []roundRecord{{participant: deleted, mode: "ctf", result: "loss"}, {participant: people[1].AccountID, mode: "ctf", result: "win"}}
	s.online(both)
	s.flush(time.Now())
	if rows, _, err := s.leaderboard("all", "online", 0); err != nil || len(rows) != 2 {
		t.Fatal(rows, err)
	}
	s.online(both) // A legitimate result is still in transit during deletion.
	if err := s.retryJournal(); err != nil {
		t.Fatal(err)
	}
	tx, err := f.db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	if err = deleteAccountRounds(tx, deleted, ""); err == nil {
		_, err = tx.Exec("DELETE FROM platform_accounts WHERE account_id=?", deleted)
	}
	if err != nil {
		t.Fatal(err)
	}
	if err = tx.Commit(); err != nil {
		t.Fatal(err)
	}
	if rows, _, err := s.leaderboard("all", "online", 0); err != nil || len(rows) != 1 || rows[0].Wins != 1 {
		t.Fatal("deleted participant in cached board", rows, err)
	}
	s.flush(time.Now())
	if _, err = f.setCallsign(people[1].Session, "Active Pilot"); err != nil {
		t.Fatal(err)
	}
	rows, _, err := s.leaderboard("all", "online", 0)
	if err != nil || len(rows) != 1 || rows[0].Wins != 2 || rows[0].Name != "Active Pilot" {
		t.Fatal(rows, err)
	}
	var receipts int
	if err = f.db.QueryRow("SELECT count(*) FROM round_receipts WHERE participant=?", deleted).Scan(&receipts); err != nil || receipts != 0 {
		t.Fatal("late journal recreated deleted receipt", receipts, err)
	}
}

func TestRoundHealthHonorsContextAndExpiredArenaSeats(t *testing.T) {
	app, f, people := roundFixture(t)
	s := app.hub.rounds
	if ((*roundStore)(nil)).health(context.Background()) == nil {
		t.Fatal("unset store ready")
	}
	tx, err := f.db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Millisecond)
	defer cancel()
	if err = s.health(ctx); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("readiness did not test the connection under deadline: %v", err)
	}
	if err = tx.Rollback(); err != nil {
		t.Fatal(err)
	}
	a := newInfiniteArena()
	a.rounds = s
	a.clock = time.Now()
	p := &infinitePilot{participant: people[0].AccountID, roundExpiry: a.clock.Unix() - 1}
	p.ID = 1
	q := &infinitePilot{participant: people[1].AccountID, roundExpiry: a.clock.Unix() + 600}
	q.ID = 2
	a.pilots = []*infinitePilot{p, q}
	a.recordRoundKill(p, q, q.ID, 0)
	a.finishRoundEncounters()
	a.result = &infiniteResult{ID: q.ID}
	a.finishRoundEncounters()
	s.flush(time.Now())
	rows, _, err := s.leaderboard("infinity", "online", 0)
	if err != nil || len(rows) != 1 || rows[0].ParticipantID != q.participant || rows[0].Wins != 2 {
		t.Fatal("expired identity counted", rows, err)
	}
}

func TestLocalRoundWriteFailureRemainsUnreadyUntilTheWriterRecovers(t *testing.T) {
	app, f, people := roundFixture(t)
	s := app.hub.rounds
	if _, err := f.db.Exec("CREATE TRIGGER reject_local_round BEFORE INSERT ON round_totals BEGIN SELECT RAISE(ABORT,'unavailable'); END"); err != nil {
		t.Fatal(err)
	}
	request := httptest.NewRequest("POST", "/api/rounds/local", strings.NewReader(`{"events":[{"id":"readiness-regression-id","mode":"ctf","result":"win"}]}`))
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Authorization", "Bearer "+people[0].Session)
	resp := httptest.NewRecorder()
	app.importLocalRounds(resp, request)
	if resp.Code != 503 || s.health(context.Background()) == nil {
		t.Fatal("uncommitted import looked healthy", resp.Code)
	}
	s.checkLocalWrites()
	if s.health(context.Background()) == nil {
		t.Fatal("read-only connectivity concealed a failed write")
	}
	if _, err := f.db.Exec("DROP TRIGGER reject_local_round"); err != nil {
		t.Fatal(err)
	}
	s.checkLocalWrites()
	if err := s.health(context.Background()); err != nil {
		t.Fatal(err)
	}
	for _, table := range []string{"round_receipts", "round_totals", "round_combat_totals"} {
		var n int
		if err := f.db.QueryRow("SELECT count(*) FROM " + table).Scan(&n); err != nil || n != 0 {
			t.Fatal("probe or aborted import left a row", table, n, err)
		}
	}
}
