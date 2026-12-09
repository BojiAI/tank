package main

import (
	"crypto/sha256"
	"database/sql"
	"errors"
	"fmt"
	"log"
	"time"
)

const (
	guestScriptWait         = 20 * time.Second
	guestScriptRetry        = 2 * time.Second
	guestScriptRepeatWindow = 30 * time.Minute
)

func (s *rankedStore) archiveGuestScript(source, model, harness string, now time.Time) (string, error) {
	id, err := randomString(18)
	if err != nil {
		return "", err
	}
	digest := fmt.Sprintf("%x", sha256.Sum256([]byte(source)))
	tx, err := s.db.Begin()
	if err != nil {
		return "", err
	}
	defer tx.Rollback()
	if _, err := tx.Exec(`INSERT INTO ranked_guest_scripts(id,digest,name,source,created) VALUES(?,?,?,?,?)
		ON CONFLICT(digest) DO NOTHING`, "rule-"+id, digest, "迷宫 "+id[:6], source, now.UnixMilli()); err != nil {
		return "", err
	}
	var archiveID string
	if err := tx.QueryRow("SELECT id FROM ranked_guest_scripts WHERE digest=?", digest).Scan(&archiveID); err != nil {
		return "", err
	}
	if _, err := tx.Exec(`INSERT INTO ranked_guest_script_models(script,model)
		VALUES(?,?) ON CONFLICT(script,model) DO NOTHING`, archiveID, model); err != nil {
		return "", err
	}
	if harness != "" {
		if _, err := tx.Exec(`INSERT INTO ranked_guest_script_harnesses(script,model,harness)
			VALUES(?,?,?) ON CONFLICT(script,model,harness) DO NOTHING`, archiveID, model, harness); err != nil {
			return "", err
		}
	}
	if err := tx.Commit(); err != nil {
		return "", err
	}
	return archiveID, nil
}

// Keep the source and its digest off the public match and leaderboard records.
func (s *rankedStore) guestScriptOpponent(player rankedEntrant, distance float64, now time.Time) (rankedEntrant, string, error) {
	var opponent rankedEntrant
	var source string
	err := s.db.QueryRow(`
  SELECT scripts.id, scripts.name, scripts.source
  FROM ranked_guest_scripts AS scripts
  LEFT JOIN ranked_standings AS standing
    ON standing.game=? AND standing.category=? AND standing.participant=scripts.id
  WHERE scripts.disabled=0 AND ABS(COALESCE(standing.rating,1500)-?)<=?
    AND NOT EXISTS (SELECT 1 FROM ranked_tickets AS active
      WHERE active.game=? AND active.participant=scripts.id AND active.state IN ('queued','playing'))
    AND NOT EXISTS (
      SELECT 1 FROM ranked_tickets AS own
      JOIN ranked_matches AS matches ON matches.left_ticket=own.id OR matches.right_ticket=own.id
      JOIN ranked_tickets AS other ON other.id=CASE WHEN matches.left_ticket=own.id THEN matches.right_ticket ELSE matches.left_ticket END
      WHERE own.game=? AND own.category=? AND own.participant=? AND own.created>=?
        AND other.participant=scripts.id
    )
  ORDER BY ABS(COALESCE(standing.rating,1500)-?), standing.reached, scripts.created, scripts.id
  LIMIT 1`, player.GameID, player.Category, player.Rating, distance, player.GameID,
		player.GameID, player.Category, player.ParticipantID, now.Add(-guestScriptRepeatWindow).UnixMilli(), player.Rating).
		Scan(&opponent.ParticipantID, &opponent.Name, &source)
	opponent.GameID, opponent.Category = player.GameID, player.Category
	opponent.Owner, opponent.SessionID = opponent.ParticipantID, opponent.ParticipantID
	if opponent.Category == "cel" {
		opponent.ScriptVersion = opponent.ParticipantID
	}
	return opponent, source, err
}

func (h *Hub) matchGuestScript(pool []*QueueTicket, now time.Time) bool {
	for _, q := range pool {
		wait := now.Sub(q.Enqueued)
		if wait < guestScriptWait || now.Before(q.nextScriptSearch) {
			continue
		}
		q.nextScriptSearch = now.Add(guestScriptRetry)
		if !h.queueValid(q) || !h.rankSessionValid(q) {
			h.cancelQueue(q.Room, "排位驾驶会话已失效。")
			continue
		}
		opponent, source, err := h.ranked.guestScriptOpponent(q.Ranked.rankedEntrant, rankedRange(wait), now)
		if errors.Is(err, sql.ErrNoRows) {
			continue
		}
		if err != nil {
			log.Printf("select ranked script: %v", err)
			continue
		}
		if h.scriptSlotsFull() {
			return false
		}
		program, err := h.compileRoomScript(source)
		if errors.Is(err, errScriptCompilerBusy) {
			return false
		}
		if err != nil {
			if _, err := h.ranked.db.Exec("UPDATE ranked_guest_scripts SET disabled=1 WHERE id=?", opponent.ParticipantID); err != nil {
				log.Printf("disable incompatible ranked script: %v", err)
			}
			continue
		}
		if !h.matchmakingEnabled || q.Ranked.cancelled || !h.queueValid(q) || !h.rankSessionValid(q) || h.scriptSlotsFull() {
			continue
		}
		// A registered opponent can arrive while compilation releases Hub.mu.
		var registered []*QueueTicket
		for _, other := range h.queues {
			if other.Ranked != nil && !other.Ranked.cancelled {
				registered = append(registered, other)
			}
		}
		if pair := rankPair(registered, now); pair[0] != nil {
			return true
		}
		// Library operators can disable or rename the opponent during compilation.
		err = h.ranked.db.QueryRow("SELECT name FROM ranked_guest_scripts WHERE id=? AND disabled=0", opponent.ParticipantID).Scan(&opponent.Name)
		if err != nil {
			if !errors.Is(err, sql.ErrNoRows) {
				log.Printf("recheck ranked script: %v", err)
			}
			continue
		}
		opponent, err = h.ranked.enqueue(opponent, now)
		if err != nil {
			if !errors.Is(err, errRankOccupied) {
				log.Printf("queue ranked script: %v", err)
			}
			continue
		}
		seat := &Player{Name: opponent.Name, platformScript: true, Ready: true,
			identity: gameIdentity{GameID: opponent.GameID, AccountID: opponent.Owner, ParticipantID: opponent.ParticipantID, SessionID: opponent.SessionID}}
		ticket := &QueueTicket{Ranked: &rankedSignup{rankedEntrant: opponent, program: program},
			Leader: seat, Pilots: []*Player{seat}, Enqueued: now}
		if h.createQueueMatch([2][]*QueueTicket{{q}, {ticket}}, q.Definition, now) {
			return true
		}
		if err := h.ranked.cancel(opponent.ID); err != nil {
			log.Printf("cancel ranked script: %v", err)
		}
	}
	return false
}
