package main

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"time"
)

const rankedGame = "leqra"

var rankedCategories = [...]string{"human", "realtime", "cel"}
var rankedTiers = [...]string{"黑铁", "青铜", "白银", "黄金", "铂金", "钻石", "王者"}
var promotionStars = [...]int{3, 4, 5, 6, 7, 8}

func validRankCategory(category string) bool {
	for _, v := range rankedCategories {
		if category == v {
			return true
		}
	}
	return false
}

type rankedStore struct {
	db                *sql.DB
	publicRankColumns string
}

type rankStanding struct {
	ParticipantID string  `json:"participantId"`
	Name          string  `json:"name"`
	Tier          int     `json:"tier"`
	TierName      string  `json:"tierName"`
	Stars         int     `json:"stars"`
	Rating        float64 `json:"rating"`
	ReachedAt     int64   `json:"reachedAt"` // Unix milliseconds
	Wins          int     `json:"wins"`
	Draws         int     `json:"draws"`
	Losses        int     `json:"losses"`
}

type rankedEntrant struct {
	ID, GameID, Category, Owner, ParticipantID, Name, SessionID, ScriptVersion string
	Rating                                                                     float64
	TierName                                                                   string
}
type rankedPlayerResult struct {
	ParticipantID string       `json:"participantId"`
	Name          string       `json:"name"`
	Before        rankStanding `json:"before"`
	After         rankStanding `json:"after"`
}
type rankedResult struct {
	GameID     string                `json:"gameId"`
	MatchID    string                `json:"matchId"`
	Category   string                `json:"category"`
	Status     string                `json:"status"`
	Reason     string                `json:"reason"`
	Winner     int                   `json:"winner"`
	FinishedAt int64                 `json:"finishedAt"`
	Players    [2]rankedPlayerResult `json:"players"`
}

// Round records and rated matchmaking both identify a guest script by its archive ID.
const guestScriptTable = `CREATE TABLE IF NOT EXISTS ranked_guest_scripts (
	id TEXT PRIMARY KEY, digest TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
	source TEXT NOT NULL, created INTEGER NOT NULL, disabled INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID`

func openRankedStore(db *sql.DB) (*rankedStore, error) {
	tx, err := db.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	for _, ddl := range []string{
		guestScriptTable,
		`CREATE TABLE IF NOT EXISTS ranked_guest_script_models (
			script TEXT NOT NULL REFERENCES ranked_guest_scripts(id), model TEXT NOT NULL,
			PRIMARY KEY(script, model)
		) WITHOUT ROWID`,
		`CREATE TABLE IF NOT EXISTS ranked_guest_script_harnesses (
			script TEXT NOT NULL, model TEXT NOT NULL, harness TEXT NOT NULL,
			PRIMARY KEY(script, model, harness),
			FOREIGN KEY(script, model) REFERENCES ranked_guest_script_models(script, model)
		) WITHOUT ROWID`,
		`CREATE TABLE IF NOT EXISTS ranked_standings (
			game TEXT NOT NULL, category TEXT NOT NULL, participant TEXT NOT NULL, name TEXT NOT NULL,
			tier INTEGER NOT NULL DEFAULT 0 CHECK(tier BETWEEN 0 AND 6), stars INTEGER NOT NULL DEFAULT 0 CHECK(stars>=0),
			rating REAL NOT NULL DEFAULT 1500, reached INTEGER NOT NULL, wins INTEGER NOT NULL DEFAULT 0,
			draws INTEGER NOT NULL DEFAULT 0, losses INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(game,category,participant)) WITHOUT ROWID`,
		`CREATE INDEX IF NOT EXISTS ranked_order ON ranked_standings(game,category,tier DESC,stars DESC,reached,participant)`,
		`CREATE TABLE IF NOT EXISTS ranked_tickets (
			id TEXT PRIMARY KEY, game TEXT NOT NULL, category TEXT NOT NULL, participant TEXT NOT NULL,
			owner TEXT NOT NULL, name TEXT NOT NULL, session TEXT NOT NULL, script_version TEXT NOT NULL,
			created INTEGER NOT NULL, state TEXT NOT NULL CHECK(state IN ('queued','playing','complete')))`,
		`CREATE UNIQUE INDEX IF NOT EXISTS ranked_one_seat ON ranked_tickets(game,participant) WHERE state IN ('queued','playing')`,
		`CREATE TABLE IF NOT EXISTS ranked_matches (
			game TEXT NOT NULL,id TEXT NOT NULL,category TEXT NOT NULL,left_ticket TEXT NOT NULL UNIQUE REFERENCES ranked_tickets(id),
			right_ticket TEXT NOT NULL UNIQUE REFERENCES ranked_tickets(id),created INTEGER NOT NULL,result TEXT,
			PRIMARY KEY(game,id),CHECK(left_ticket<>right_ticket)) WITHOUT ROWID`,
		`CREATE INDEX IF NOT EXISTS ranked_ticket_owner ON ranked_tickets(owner) WHERE owner<>''`,
		`CREATE INDEX IF NOT EXISTS ranked_history ON ranked_tickets(game,category,participant,created DESC)`,
		`DELETE FROM ranked_tickets WHERE state='queued'`,
	} {
		if _, err := tx.Exec(ddl); err != nil {
			return nil, err
		}
	}
	// Simulation lives in memory. Keep completed results and void only those
	// matches whose authoritative outcome was unknown at shutdown.
	rows, err := tx.Query("SELECT game,id FROM ranked_matches WHERE result IS NULL")
	if err != nil {
		return nil, err
	}
	var interrupted [][2]string
	for rows.Next() {
		var key [2]string
		if err := rows.Scan(&key[0], &key[1]); err != nil {
			rows.Close()
			return nil, err
		}
		interrupted = append(interrupted, key)
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return nil, err
	}
	for _, key := range interrupted {
		if _, err := settleRankedTx(tx, key[0], key[1], rankOutcome{-1, true, "server_restart"}, time.Now()); err != nil {
			return nil, err
		}
	}
	// A standalone ranked store uses signup names. In the shared application
	// database, resolve the current name of the participant on public reads.
	publicColumns := rankColumns
	var hasAgents bool
	if err := tx.QueryRow("SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='platform_agents')").Scan(&hasAgents); err != nil {
		return nil, err
	}
	if hasAgents {
		publicColumns = `participant,COALESCE(CASE category WHEN 'human' THEN
			(SELECT callsign FROM platform_accounts WHERE account_id=ranked_standings.participant)
			ELSE (SELECT display_name FROM platform_agents WHERE agent_id=ranked_standings.participant)
			END,name),` + rankScoreColumns
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return &rankedStore{db: db, publicRankColumns: publicColumns}, nil
}

var errRankOccupied = errors.New("participant already holds a ranked seat")
var errRankRoster = errors.New("invalid ranked match roster")

const rankScoreColumns = "tier,stars,rating,reached,wins,draws,losses"
const rankColumns = "participant,name," + rankScoreColumns

type rankScanner interface{ Scan(...any) error }

func readRankStanding(row rankScanner) (rankStanding, error) {
	var s rankStanding
	err := row.Scan(&s.ParticipantID, &s.Name, &s.Tier, &s.Stars, &s.Rating, &s.ReachedAt, &s.Wins, &s.Draws, &s.Losses)
	if err == nil {
		s.TierName = rankedTiers[s.Tier]
	}
	return s, err
}

func (s *rankedStore) enqueue(e rankedEntrant, now time.Time) (rankedEntrant, error) {
	if !validRankCategory(e.Category) || e.GameID == "" || e.ParticipantID == "" || e.Owner == "" || e.SessionID == "" || (e.Category == "cel") != (e.ScriptVersion != "") {
		return e, errRankRoster
	}
	id, err := randomString(18)
	if err != nil {
		return e, err
	}
	tx, err := s.db.Begin()
	if err != nil {
		return e, err
	}
	defer tx.Rollback()
	result, err := tx.Exec(`INSERT INTO ranked_tickets(id,game,category,participant,owner,name,session,script_version,created,state)
		VALUES(?,?,?,?,?,?,?,?,?,'queued') ON CONFLICT(game,participant) WHERE state IN ('queued','playing') DO NOTHING`,
		id, e.GameID, e.Category, e.ParticipantID, e.Owner, e.Name, e.SessionID, e.ScriptVersion, now.UnixMilli())
	if err != nil {
		return e, err
	}
	n, err := result.RowsAffected()
	if err != nil {
		return e, err
	}
	if n == 0 {
		return e, errRankOccupied
	}
	_, err = tx.Exec(`INSERT INTO ranked_standings(game,category,participant,name,reached) VALUES(?,?,?,?,?)
		ON CONFLICT(game,category,participant) DO UPDATE SET name=excluded.name`, e.GameID, e.Category, e.ParticipantID, e.Name, now.UnixMilli())
	if err != nil {
		return e, err
	}
	e.ID = id
	var tier int
	err = tx.QueryRow("SELECT rating, tier FROM ranked_standings WHERE game=? AND category=? AND participant=?", e.GameID, e.Category, e.ParticipantID).Scan(&e.Rating, &tier)
	if err != nil {
		return e, err
	}
	e.TierName = rankedTiers[tier]
	return e, tx.Commit()
}

func (s *rankedStore) cancel(ticket string) error {
	_, err := s.db.Exec("DELETE FROM ranked_tickets WHERE id=? AND state='queued'", ticket)
	return err
}

// Claim both tickets before exposing the room. Rechecking the stored signup
// records here prevents a stale allocation from consuming either ticket twice.
func (s *rankedStore) pair(pair [2]rankedEntrant, now time.Time) (string, error) {
	a, b := pair[0], pair[1]
	if a.GameID != b.GameID || a.Category != b.Category || a.ParticipantID == b.ParticipantID {
		return "", errRankRoster
	}
	id, err := randomString(18)
	if err != nil {
		return "", err
	}
	tx, err := s.db.Begin()
	if err != nil {
		return "", err
	}
	defer tx.Rollback()
	for _, p := range pair {
		res, err := tx.Exec(`UPDATE ranked_tickets SET state='playing' WHERE id=? AND game=? AND category=? AND participant=? AND owner=? AND session=? AND script_version=? AND state='queued'`,
			p.ID, p.GameID, p.Category, p.ParticipantID, p.Owner, p.SessionID, p.ScriptVersion)
		if err != nil {
			return "", err
		}
		n, err := res.RowsAffected()
		if err != nil {
			return "", err
		}
		if n != 1 {
			return "", errRankRoster
		}
	}
	_, err = tx.Exec("INSERT INTO ranked_matches(game,id,category,left_ticket,right_ticket,created) VALUES(?,?,?,?,?,?)", a.GameID, id, a.Category, a.ID, b.ID, now.UnixMilli())
	if err != nil {
		return "", err
	}
	return id, tx.Commit()
}

type rankOutcome struct {
	winner int // seat 0, seat 1, or -1 for draw/void
	void   bool
	reason string
}

func (p rankStanding) withResult(opponent float64, score float64, now time.Time) rankStanding {
	oldTier, oldStars := p.Tier, p.Stars
	expected := 1 / (1 + math.Pow(10, (opponent-p.Rating)/400))
	p.Rating += 32 * (score - expected)
	switch score {
	case 1:
		p.Wins++
		p.Stars++
		if p.Tier < len(promotionStars) && p.Stars == promotionStars[p.Tier] {
			p.Tier++
			p.Stars = 0
		}
	case 0:
		p.Losses++
		if p.Tier > 0 {
			if p.Stars > 0 {
				p.Stars--
			} else {
				p.Tier--
				p.Stars = promotionStars[p.Tier] - 1
			}
		}
	default:
		p.Draws++
	}
	if p.Tier != oldTier || p.Stars != oldStars {
		p.ReachedAt = now.UnixMilli()
	}
	p.TierName = rankedTiers[p.Tier]
	return p
}

func (s *rankedStore) settle(game, id string, o rankOutcome, now time.Time) (*rankedResult, error) {
	tx, err := s.db.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	result, err := settleRankedTx(tx, game, id, o, now)
	if err != nil {
		return nil, err
	}
	return result, tx.Commit()
}

func settleRankedTx(tx *sql.Tx, game, id string, o rankOutcome, now time.Time) (*rankedResult, error) {
	var saved sql.NullString
	var category string
	var tickets [2]string
	if err := tx.QueryRow("SELECT category,left_ticket,right_ticket,result FROM ranked_matches WHERE game=? AND id=?", game, id).
		Scan(&category, &tickets[0], &tickets[1], &saved); err != nil {
		return nil, err
	}
	if saved.Valid {
		var result rankedResult
		err := json.Unmarshal([]byte(saved.String), &result)
		return &result, err
	}
	if o.winner < -1 || o.winner > 1 || o.void && o.winner != -1 {
		return nil, errRankRoster
	}
	res := &rankedResult{GameID: game, MatchID: id, Category: category, Winner: o.winner, Status: "settled", Reason: o.reason, FinishedAt: now.UnixMilli()}
	if o.void {
		res.Status = "void"
	}
	var before [2]rankStanding
	for i, ticket := range tickets {
		var pid string
		if err := tx.QueryRow("SELECT participant FROM ranked_tickets WHERE id=? AND game=? AND category=? AND state='playing'", ticket, game, category).Scan(&pid); err != nil {
			return nil, fmt.Errorf("%w: %w", errRankRoster, err)
		}
		p, err := readRankStanding(tx.QueryRow("SELECT "+rankColumns+" FROM ranked_standings WHERE game=? AND category=? AND participant=?", game, category, pid))
		if err != nil {
			return nil, err
		}
		before[i] = p
	}
	if before[0].ParticipantID == before[1].ParticipantID {
		return nil, errRankRoster
	}
	for i, p := range before {
		after := p
		if !o.void {
			score := 0.0
			if o.winner == i {
				score = 1
			} else if o.winner == -1 {
				score = .5
			}
			after = p.withResult(before[1-i].Rating, score, now)
			_, err := tx.Exec(`UPDATE ranked_standings SET tier=?,stars=?,rating=?,reached=?,wins=?,draws=?,losses=?
				WHERE game=? AND category=? AND participant=?`, after.Tier, after.Stars, after.Rating, after.ReachedAt, after.Wins, after.Draws, after.Losses, game, category, p.ParticipantID)
			if err != nil {
				return nil, err
			}
		}
		res.Players[i] = rankedPlayerResult{p.ParticipantID, p.Name, p, after}
	}
	data, err := json.Marshal(res)
	if err != nil {
		return nil, err
	}
	if _, err = tx.Exec("UPDATE ranked_matches SET result=? WHERE game=? AND id=?", string(data), game, id); err != nil {
		return nil, err
	}
	_, err = tx.Exec("UPDATE ranked_tickets SET state='complete' WHERE id IN (?,?)", tickets[0], tickets[1])
	return res, err
}
