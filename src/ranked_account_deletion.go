package main

import (
	"database/sql"
	"encoding/json"
	"log"
	"time"
)

const deletedRankName = "已注销玩家"

// A deleted seat stays linked to the anonymous match so opponents keep their history.
func deleteCompetitionAccount(tx *sql.Tx, accountID, agentID string) error {
	if err := deleteAccountRounds(tx, accountID, agentID); err != nil {
		return err
	}
	const owned = "owner=? AND owner<>''"
	rows, err := tx.Query(`SELECT m.game,m.id,l.owner=?,r.owner=?
		FROM ranked_matches m JOIN ranked_tickets l ON l.id=m.left_ticket JOIN ranked_tickets r ON r.id=m.right_ticket
		WHERE m.result IS NULL AND (l.owner=? OR r.owner=?)`, accountID, accountID, accountID, accountID)
	if err != nil {
		return err
	}
	type pending struct {
		game, id    string
		left, right bool
	}
	var matches []pending
	for rows.Next() {
		var m pending
		if err := rows.Scan(&m.game, &m.id, &m.left, &m.right); err != nil {
			rows.Close()
			return err
		}
		matches = append(matches, m)
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return err
	}
	now := time.Now()
	for _, m := range matches {
		o := rankOutcome{winner: 0, reason: "account_deleted"}
		if m.left && m.right {
			o.winner, o.void = -1, true
		} else if m.left {
			o.winner = 1
		}
		if _, err := settleRankedTx(tx, m.game, m.id, o, now); err != nil {
			return err
		}
	}
	anonymous, err := json.Marshal(rankedPlayerResult{Name: deletedRankName})
	if err != nil {
		return err
	}
	for _, q := range []string{
		"UPDATE ranked_matches SET result=json_set(result,'$.players[0]',json(?)) WHERE left_ticket IN (SELECT id FROM ranked_tickets WHERE " + owned + ")",
		"UPDATE ranked_matches SET result=json_set(result,'$.players[1]',json(?)) WHERE right_ticket IN (SELECT id FROM ranked_tickets WHERE " + owned + ")",
	} {
		if _, err := tx.Exec(q, string(anonymous), accountID); err != nil {
			return err
		}
	}
	if _, err := tx.Exec("DELETE FROM ranked_standings WHERE participant IN (?, ?) AND participant<>''", accountID, agentID); err != nil {
		return err
	}
	if _, err := tx.Exec("DELETE FROM ranked_tickets WHERE "+owned+" AND state='queued'", accountID); err != nil {
		return err
	}
	_, err = tx.Exec("UPDATE ranked_tickets SET owner='',participant='',session='',script_version='',name=? WHERE "+owned, deletedRankName, accountID)
	return err
}

// Called under the hub lock after the deletion transaction commits, before room broadcasts.
func (h *Hub) eraseRankedRoomsLocked(accountID, agentID string) {
	for _, room := range h.rooms {
		m := room.rankedMatch()
		if m == nil {
			continue
		}
		affected := false
		for i, e := range m.Entrants {
			if e.Owner != accountID && e.ParticipantID != accountID && (agentID == "" || e.ParticipantID != agentID) {
				continue
			}
			affected = true
			m.Entrants[i] = rankedEntrant{Name: deletedRankName}
			if m.Result != nil {
				m.Result.Players[i] = rankedPlayerResult{Name: deletedRankName}
			}
		}
		if !affected {
			continue
		}
		var raw string
		var result rankedResult
		err := h.ranked.db.QueryRow("SELECT result FROM ranked_matches WHERE game=? AND id=?", m.GameID, m.ID).Scan(&raw)
		if err == nil {
			err = json.Unmarshal([]byte(raw), &result)
		}
		if err != nil {
			log.Printf("reload anonymized ranked result: %v", err)
			// saveRanked will read the already-settled database result on the next tick.
			m.decision = &rankOutcome{winner: -1, void: true, reason: "account_deleted"}
			m.Result = nil
			continue
		}
		room.applyRankedResult(&result)
	}
}

// Carry a decision already made by the simulation across a pending save. Before
// countdown completes, the usual ranked disconnect policy voids the match.
func (h *Hub) settleDeletedRankedSeats(tx *sql.Tx, accountID string, now time.Time) error {
	for _, room := range h.rooms {
		m := room.rankedMatch()
		if m == nil || m.Result != nil {
			continue
		}
		left, right := m.Entrants[0].Owner == accountID, m.Entrants[1].Owner == accountID
		if !left && !right {
			continue
		}
		outcome := m.departureOutcome([2]bool{left, right}, "account_deleted")
		if m.decision != nil {
			outcome = *m.decision
		} else if room.Game.roundFence != nil {
			if settled, ok := m.stepOutcome(room.Game, room.pendingRoundFailures); ok {
				outcome = settled
			}
		}
		if _, err := settleRankedTx(tx, m.GameID, m.ID, outcome, now); err != nil {
			return err
		}
	}
	return nil
}
