package main

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func TestDeletingRankedAccountRetainsOnlyAnonymousOpposingHistory(t *testing.T) {
	a, f, people := roundFixture(t)
	s, err := openRankedStore(f.db)
	if err != nil {
		t.Fatal(err)
	}
	a.hub.ranked = s
	deleted, opponent := people[0].AccountID, people[1].AccountID
	now := time.Unix(1_800_000_000, 0)
	enqueue := func(owner, id, name, category, game string) rankedEntrant {
		t.Helper()
		e, err := s.enqueue(rankedEntrant{Owner: owner, ParticipantID: id, Name: name, GameID: game, SessionID: "session-" + id, Category: category}, now)
		if err != nil {
			t.Fatal(err)
		}
		return e
	}
	match := func(left, right rankedEntrant) string {
		t.Helper()
		id, err := s.pair([2]rankedEntrant{left, right}, now)
		if err != nil {
			t.Fatal(err)
		}
		return id
	}
	first := match(enqueue(opponent, opponent, "Opponent", "human", rankedGame), enqueue(deleted, deleted, "OldPilot", "human", rankedGame))
	if _, err = s.settle(rankedGame, first, rankOutcome{winner: 0, reason: "score_target"}, now); err != nil {
		t.Fatal(err)
	}
	const agent = "deleted-agent"
	pair := [2]rankedEntrant{enqueue(deleted, agent, "OldHarness", "realtime", rankedGame), enqueue(opponent, "other-agent", "OpponentAgent", "realtime", rankedGame)}
	active := match(pair[0], pair[1])
	queued := enqueue(deleted, deleted, "OldPilot", "human", "another-game").ID
	m := &rankedMatch{ID: active, GameID: rankedGame, Entrants: pair, Started: now}
	r := &Room{Game: newGame(77), Match: &QueueMatch{Ranked: m}}
	a.hub.rooms["active"] = r
	tx, err := f.db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	if err := a.hub.settleDeletedRankedSeats(tx, deleted, now); err != nil {
		t.Fatal(err)
	}
	if err := deleteCompetitionAccount(tx, deleted, agent); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	a.hub.eraseRankedRoomsLocked(deleted, agent)
	if m.Result == nil || m.Result.Winner != 1 || m.Entrants[0].Name != deletedRankName || r.Game.Phase != "matchOver" {
		t.Fatalf("stale active match: %+v", m)
	}
	for _, tc := range []struct {
		category, id string
		seat         int
	}{
		{"human", opponent, 1}, {"realtime", "other-agent", 0},
	} {
		standing, matches, err := s.record(t.Context(), rankedGame, tc.category, tc.id, 0)
		if err != nil || standing.Wins != 1 || len(matches) != 1 {
			t.Fatalf("opponent history %v %v %v", standing, matches, err)
		}
		p := matches[0].Players[tc.seat]
		if p.Name != deletedRankName || p.ParticipantID != "" || p.Before.ParticipantID != "" || p.After.ParticipantID != "" {
			t.Fatal("retained identity", p)
		}
		data, _ := json.Marshal(matches)
		for _, removed := range []string{deleted, agent, "OldPilot", "OldHarness"} {
			if strings.Contains(string(data), removed) {
				t.Fatal("leaked participant", removed)
			}
		}
	}
	late, err := s.settle(rankedGame, active, rankOutcome{winner: 0, reason: "score_target"}, now.Add(time.Minute))
	if err != nil || late.Winner != 1 || late.Reason != "account_deleted" {
		t.Fatal("late outcome", late, err)
	}
	var left int
	if err := f.db.QueryRow("SELECT COUNT(*) FROM ranked_tickets WHERE owner=? OR participant IN (?,?) OR id=? OR session=?", deleted, deleted, agent, queued, "session-"+agent).Scan(&left); err != nil || left != 0 {
		t.Fatal("identifying or queued ticket remains", left, err)
	}
}

func TestAccountDeletionHonorsClinchedRoundAwaitingJournal(t *testing.T) {
	f := newRankedRoomFixture(t)
	a, b := f.session(t, false), f.session(t, false)
	c := f.enter(t, a, "human", "")
	f.enter(t, b, "human", "")
	now := time.Now()
	f.h.matchRankedQueues(now)
	room := c.room
	m := room.rankedMatch()
	if m == nil {
		t.Fatal("seats did not pair")
	}
	rankBegin(t, f.h, room, now)
	left := m.Entrants[0]
	room.Game.Phase, room.Game.roundClinched, room.Game.Winner = "roundOver", true, 0
	room.Game.roundFence = make(chan struct{})
	tx, err := f.h.ranked.db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	if err := f.h.settleDeletedRankedSeats(tx, left.Owner, now); err != nil {
		t.Fatal(err)
	}
	result, err := settleRankedTx(tx, m.GameID, m.ID, rankOutcome{winner: 1, reason: "late"}, now)
	if err != nil || result.Winner != 0 || result.Reason != "score_target" {
		t.Fatal(result, err)
	}
}
