package main

import (
	"database/sql"
	"errors"
	"math"
	"testing"
	"time"
)

func rankTestDB(t *testing.T) *sql.DB {
	t.Helper()
	db, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	db.SetMaxOpenConns(1)
	t.Cleanup(func() { db.Close() })
	return db
}

func TestRankPromotionAndDemotion(t *testing.T) {
	now := time.Unix(1000, 0)
	p := rankStanding{Rating: 1500}
	for wins := range 33 {
		p = p.withResult(1500, 1, now)
		if wins < 32 && p.Tier == 6 {
			t.Fatal("promoted before 33 wins", wins+1)
		}
	}
	if p.Tier != 6 || p.Stars != 0 || p.Wins != 33 {
		t.Fatal(p)
	}
	p = p.withResult(1500, 0, now)
	if p.Tier != 5 || p.Stars != 7 {
		t.Fatal("demotion", p)
	}
	p = p.withResult(1500, 1, now)
	for range 11 {
		p = p.withResult(1500, 1, now)
	}
	if p.Stars != 11 || p.Tier != 6 {
		t.Fatal("top tier cap", p)
	}
	draw := p.withResult(1500, .5, now.Add(time.Hour))
	if draw.Stars != 11 || draw.ReachedAt != p.ReachedAt || draw.Rating >= p.Rating {
		t.Fatal("draw", draw)
	}
	p = rankStanding{Rating: 1500, Stars: 2}.withResult(1500, 0, now)
	if p.Tier != 0 || p.Stars != 2 || p.Rating != 1484 || p.ReachedAt != 0 {
		t.Fatal("beginner protection", p)
	}
}

func TestRankPairMutualWindowAndOldestFeasible(t *testing.T) {
	now := time.Unix(1000, 0)
	ticket := func(id uint64, age time.Duration, rating float64, category string) *QueueTicket {
		return &QueueTicket{ID: id, Enqueued: now.Add(-age), Ranked: &rankedSignup{rankedEntrant: rankedEntrant{ParticipantID: string(rune('a' + id)), GameID: "leqra", Category: category, Rating: rating}}}
	}
	a := ticket(1, 240*time.Second, 1901, "human")
	b := ticket(2, 25*time.Second, 1500, "human")
	// c is within b's expanded range but hasn't waited long enough itself.
	c := ticket(3, time.Second, 1650, "human")
	d := ticket(4, 24*time.Second, 1590, "human")
	e := ticket(5, 22*time.Second, 1410, "human")
	f := ticket(6, 220*time.Second, 1901, "cel")
	pair := rankPair([]*QueueTicket{c, e, f, b, d, a}, now)
	if pair != [2]*QueueTicket{b, d} {
		t.Fatal("wrong feasible/tied opponent", pair)
	}
	if rankPair([]*QueueTicket{b, c}, now)[0] != nil {
		t.Fatal("one-sided expansion")
	}
	c.Enqueued = now.Add(-10 * time.Second)
	if rankPair([]*QueueTicket{b, c}, now)[0] != b {
		t.Fatal("first expansion step")
	}
	if rankedRange(4*time.Minute) != 400 {
		t.Fatal("uncapped expansion")
	}
}

func TestRankAtomicSettlementAndRecovery(t *testing.T) {
	db := rankTestDB(t)
	s, err := openRankedStore(db)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Unix(1000, 0)
	entry := func(id, game, category string) rankedEntrant {
		e := rankedEntrant{GameID: game, Category: category, Owner: "owner-" + id, ParticipantID: id, Name: "pilot " + id, SessionID: "driver-" + id}
		if category == "cel" {
			e.ScriptVersion = "source-digest"
		}
		return e
	}
	enqueue := func(e rankedEntrant) rankedEntrant {
		t.Helper()
		e, err := s.enqueue(e, now)
		if err != nil {
			t.Fatal(err)
		}
		return e
	}
	pair := [2]rankedEntrant{enqueue(entry("alice", "leqra", "realtime")), enqueue(entry("bob", "leqra", "realtime"))}
	if _, err := s.enqueue(entry("alice", "leqra", "cel"), now); !errors.Is(err, errRankOccupied) {
		t.Fatal("dual driver occupancy", err)
	}
	other := enqueue(entry("alice", "other", "realtime"))
	if _, err := s.pair([2]rankedEntrant{pair[1], other}, now); !errors.Is(err, errRankRoster) {
		t.Fatal("cross-game match", err)
	}
	match, err := s.pair(pair, now)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.pair(pair, now); !errors.Is(err, errRankRoster) {
		t.Fatal("ticket reuse", err)
	}
	if _, err := db.Exec(`CREATE TRIGGER interrupt_settlement BEFORE UPDATE ON ranked_standings WHEN NEW.participant='bob' BEGIN SELECT RAISE(ABORT,'disk fault'); END`); err != nil {
		t.Fatal(err)
	}
	if _, err := s.settle("leqra", match, rankOutcome{0, false, "score_target"}, now); err == nil {
		t.Fatal("missing simulated failure")
	}
	before, history, err := s.record(t.Context(), "leqra", "realtime", "alice", 0)
	if err != nil || before.Wins != 0 || len(history) != 0 {
		t.Fatal("partial transaction", before, history, err)
	}
	if _, err := db.Exec("DROP TRIGGER interrupt_settlement"); err != nil {
		t.Fatal(err)
	}
	res, err := s.settle("leqra", match, rankOutcome{0, false, "score_target"}, now)
	if err != nil || res.Players[0].After.Rating != 1516 || res.Players[1].After.Rating != 1484 || res.Players[0].Before.Stars != 0 || res.Players[0].After.Stars != 1 {
		t.Fatal(res, err)
	}
	replayed, err := s.settle("leqra", match, rankOutcome{1, false, "forfeit"}, now.Add(time.Minute))
	if err != nil || *res != *replayed {
		t.Fatal("immutable result", replayed, err)
	}
	pair = [2]rankedEntrant{enqueue(entry("alice", "leqra", "cel")), enqueue(entry("bob", "leqra", "cel"))}
	if _, err = s.pair(pair, now); err != nil {
		t.Fatal(err)
	}
	s, err = openRankedStore(db)
	if err != nil {
		t.Fatal(err)
	}
	p, history, err := s.record(t.Context(), "leqra", "cel", "alice", 0)
	if err != nil || p.Stars != 0 || p.Rating != 1500 || len(history) != 1 || history[0].Status != "void" || history[0].Reason != "server_restart" {
		t.Fatal("recover interrupted match", p, history, err)
	}
	leaders, err := s.leaderboard(t.Context(), "leqra", "realtime", 0)
	if err != nil || len(leaders) != 2 || leaders[0].ParticipantID != "alice" || leaders[0].Wins != 1 {
		t.Fatal("completed game survives restart", leaders, err)
	}
	p, history, err = s.record(t.Context(), "other", "realtime", "alice", 0)
	if err != nil || p.Stars != 0 || len(history) != 0 || math.Abs(p.Rating-1500) > 1e-12 {
		t.Fatal("independent game progress", p, history, err)
	}
	_ = enqueue(entry("alice", "leqra", "realtime"))
	_ = enqueue(entry("alice", "other", "realtime"))
}
