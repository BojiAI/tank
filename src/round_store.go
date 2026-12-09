package main

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"sync"
	"time"
)

// A round is an independently decided competitive unit. A match can contain
// many rounds. Source stays part of the key so local reports can never change
// an authoritative counter, even when the caller chooses an existing event ID.
type roundRecord struct {
	participant, id, mode, result string
	combat                        *roundCombat
}

// Combat increments cover one settlement. A nil pointer on a round means the
// originating server or client did not measure combat for that result.
type roundCombat struct {
	Eliminations  int `json:"eliminations"`
	Deaths        int `json:"deaths"`
	SelfDestructs int `json:"selfDestructs"`
	TeamKills     int `json:"teamKills"`
}

func (c roundCombat) valid() bool {
	return c.Eliminations >= 0 && c.Deaths >= 0 && c.SelfDestructs >= 0 && c.SelfDestructs <= c.Deaths && c.TeamKills >= 0
}

func validRoundRecord(result string, combat *roundCombat) bool {
	return (combat == nil || combat.valid()) && (validRoundResult(result) || (result == "" && combat != nil && *combat != (roundCombat{})))
}

type roundStore struct {
	game                                 string
	db                                   *sql.DB
	mu                                   sync.Mutex
	writer                               sync.Mutex
	directory                            string
	journalMu                            sync.Mutex
	journalWriter                        sync.Mutex
	writeReady                           chan struct{}
	unwritten                            []journalBatch
	pendingSince                         time.Time
	generation                           uint64
	localFailureVersion                  uint64
	journalError, applyError, localError error
	retryAt                              time.Time
	pages                                map[roundPageKey]cachedRoundPage
	ready                                chan struct{}
}

func openRoundStore(db *sql.DB, game string) (*roundStore, error) {
	tx, err := db.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	for _, ddl := range []string{
		guestScriptTable,
		`CREATE TABLE IF NOT EXISTS round_receipts (
			game TEXT NOT NULL, participant TEXT NOT NULL, source TEXT NOT NULL, event TEXT NOT NULL,
			PRIMARY KEY(game,participant,source,event)) WITHOUT ROWID`,
		`CREATE TABLE IF NOT EXISTS round_totals (
			game TEXT NOT NULL, participant TEXT NOT NULL, source TEXT NOT NULL, mode TEXT NOT NULL,
			wins INTEGER NOT NULL DEFAULT 0, losses INTEGER NOT NULL DEFAULT 0, draws INTEGER NOT NULL DEFAULT 0,
			PRIMARY KEY(game,participant,source,mode)) WITHOUT ROWID`,
		`CREATE TABLE IF NOT EXISTS round_combat_totals (
			game TEXT NOT NULL, participant TEXT NOT NULL, source TEXT NOT NULL, mode TEXT NOT NULL,
			eliminations INTEGER NOT NULL, deaths INTEGER NOT NULL, self_destructs INTEGER NOT NULL,
			team_kills INTEGER NOT NULL, covered_rounds INTEGER NOT NULL,
			PRIMARY KEY(game,participant,source,mode)) WITHOUT ROWID`,
		`CREATE INDEX IF NOT EXISTS round_combat_by_participant ON round_combat_totals(participant)`,
		`CREATE INDEX IF NOT EXISTS round_receipts_by_participant ON round_receipts(participant)`,
		`CREATE INDEX IF NOT EXISTS round_totals_by_participant ON round_totals(participant)`,
		`CREATE INDEX IF NOT EXISTS round_totals_by_source ON round_totals(game,source,mode,participant)`,
		`CREATE TABLE IF NOT EXISTS round_board_version (singleton INTEGER PRIMARY KEY CHECK(singleton=1),revision INTEGER NOT NULL)`,
		`INSERT OR IGNORE INTO round_board_version VALUES(1,0)`,
		`CREATE TRIGGER IF NOT EXISTS round_account_rename AFTER UPDATE OF callsign ON platform_accounts WHEN NEW.callsign!=OLD.callsign BEGIN UPDATE round_board_version SET revision=revision+1; END`,
		`CREATE TRIGGER IF NOT EXISTS round_account_removed AFTER DELETE ON platform_accounts BEGIN UPDATE round_board_version SET revision=revision+1; END`,
		`CREATE TRIGGER IF NOT EXISTS round_script_rename AFTER UPDATE OF name ON ranked_guest_scripts WHEN NEW.name!=OLD.name BEGIN UPDATE round_board_version SET revision=revision+1; END`,
		`CREATE TRIGGER IF NOT EXISTS round_script_removed AFTER DELETE ON ranked_guest_scripts BEGIN UPDATE round_board_version SET revision=revision+1; END`,
		`CREATE TRIGGER IF NOT EXISTS round_agent_rename AFTER UPDATE OF display_name ON platform_agents WHEN NEW.display_name!=OLD.display_name BEGIN UPDATE round_board_version SET revision=revision+1; END`,
		`CREATE TRIGGER IF NOT EXISTS round_agent_removed AFTER DELETE ON platform_agents BEGIN UPDATE round_board_version SET revision=revision+1; END`,
		`CREATE TRIGGER IF NOT EXISTS round_avatar_added AFTER INSERT ON platform_agent_avatars BEGIN UPDATE round_board_version SET revision=revision+1; END`,
		`CREATE TRIGGER IF NOT EXISTS round_avatar_changed AFTER UPDATE OF digest ON platform_agent_avatars WHEN NEW.digest!=OLD.digest BEGIN UPDATE round_board_version SET revision=revision+1; END`,
		`CREATE TRIGGER IF NOT EXISTS round_avatar_removed AFTER DELETE ON platform_agent_avatars BEGIN UPDATE round_board_version SET revision=revision+1; END`,
	} {
		if _, err = tx.Exec(ddl); err != nil {
			return nil, err
		}
	}
	var path string
	if err = tx.QueryRow("SELECT file FROM pragma_database_list WHERE name='main'").Scan(&path); err != nil {
		return nil, err
	}
	if path == "" {
		return nil, errors.New("round journal requires a file-backed database")
	}
	if err = tx.Commit(); err != nil {
		return nil, err
	}
	dir, err := roundJournalPath(path, game)
	if err != nil {
		return nil, err
	}
	s := &roundStore{db: db, game: game, ready: make(chan struct{}, 1), writeReady: make(chan struct{}, 1), directory: dir, pendingSince: time.Now()}
	// Replay the first page before admission; the worker drains any backlog.
	s.flush(time.Now())
	return s, nil
}

func supportedRoundMode(mode string) bool {
	switch mode {
	case "elimination", "ctf", "koth", "survival", "infinity":
		return true
	}
	return false
}

func validRoundResult(value string) bool { return value == "win" || value == "loss" || value == "draw" }

func deleteAccountRounds(tx *sql.Tx, account, agent string) error {
	for _, table := range []string{"round_receipts", "round_totals", "round_combat_totals"} {
		// Account-only stores in old deployments may not yet have game tables.
		var exists bool
		if err := tx.QueryRow("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name=?)", table).Scan(&exists); err != nil {
			return err
		}
		if !exists {
			continue
		}
		if _, err := tx.Exec("DELETE FROM "+table+" WHERE participant IN (?,?)", account, agent); err != nil {
			return err
		}
	}
	return nil
}

func (s *roundStore) save(tx *sql.Tx, source string, events []roundRecord) error {
	changed := false
	for _, e := range events {
		receipt, err := tx.Exec(`INSERT INTO round_receipts
			SELECT ?,?,?,?
			WHERE EXISTS(SELECT 1 FROM platform_accounts WHERE account_id=? AND callsign!='')
				OR EXISTS(SELECT 1 FROM platform_agents g JOIN platform_accounts a ON g.account_id=a.account_id WHERE g.agent_id=?)
				OR (?='online' AND EXISTS(SELECT 1 FROM ranked_guest_scripts WHERE id=?))
			ON CONFLICT DO NOTHING`, s.game, e.participant, source, e.id, e.participant, e.participant, source, e.participant)
		if err != nil {
			return err
		}
		n, err := receipt.RowsAffected()
		if err != nil {
			return err
		}
		if n == 0 {
			continue
		}
		changed = true
		// Combat-only events create a board entry without adding a settled round.
		_, err = tx.Exec(`INSERT INTO round_totals VALUES(?,?,?,?,?,?,?) ON CONFLICT(game,participant,source,mode) DO UPDATE
			SET wins=wins+excluded.wins,losses=losses+excluded.losses,draws=draws+excluded.draws`,
			s.game, e.participant, source, e.mode, e.result == "win", e.result == "loss", e.result == "draw")
		if err != nil {
			return err
		}
		if c := e.combat; c != nil {
			_, err = tx.Exec(`INSERT INTO round_combat_totals
				(game,participant,source,mode,eliminations,deaths,self_destructs,team_kills,covered_rounds)
				VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(game,participant,source,mode) DO UPDATE SET
				eliminations=eliminations+excluded.eliminations,deaths=deaths+excluded.deaths,
				self_destructs=self_destructs+excluded.self_destructs,team_kills=team_kills+excluded.team_kills,
				covered_rounds=covered_rounds+excluded.covered_rounds`,
				s.game, e.participant, source, e.mode, c.Eliminations, c.Deaths, c.SelfDestructs, c.TeamKills, e.result != "")
			if err != nil {
				return err
			}
		}
	}
	if changed {
		_, err := tx.Exec("UPDATE round_board_version SET revision=revision+1")
		return err
	}
	return nil
}

// Replayed files retain their event IDs until their SQLite transaction commits.
// A crash between commit and cleanup repeats only the receipt lookup.
func (s *roundStore) flush(now time.Time) {
	if s != nil && s.retryJournal() == nil {
		s.applyJournal(now)
	}
}

func (s *roundStore) applyJournal(now time.Time) {
	s.writer.Lock()
	defer s.writer.Unlock()
	s.mu.Lock()
	pending, gen := !s.pendingSince.IsZero() && !now.Before(s.retryAt), s.generation
	s.mu.Unlock()
	if !pending {
		return
	}
	page, err := s.readJournal()
	if err == nil && len(page.names) > 0 {
		var tx *sql.Tx
		tx, err = s.db.Begin()
		if err == nil {
			if err = s.save(tx, "online", page.records); err == nil {
				err = tx.Commit()
			} else {
				tx.Rollback()
			}
		}
		if err == nil {
			for _, name := range page.names {
				if err = os.Remove(filepath.Join(s.directory, name)); err != nil && !errors.Is(err, os.ErrNotExist) {
					break
				}
				err = nil
			}
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err != nil {
		if s.applyError == nil {
			log.Printf("round history unavailable: %v", err)
		}
		s.applyError = err
		s.retryAt = now.Add(time.Second)
		return
	}
	if s.applyError != nil {
		log.Print("round history persistence recovered")
	}
	s.applyError = nil
	s.retryAt = time.Time{}
	if len(page.names) < roundJournalPage && gen == s.generation && len(s.unwritten) == 0 {
		s.pendingSince = time.Time{}
	} else {
		if len(page.names) > 0 {
			s.pendingSince = time.Now()
		}
		if len(page.names) == roundJournalPage || gen != s.generation {
			s.wake()
		}
	}
}

func (s *roundStore) noteJournal(err error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err != nil && s.journalError == nil {
		log.Printf("cannot journal online result: %v", err)
	}
	s.journalError = err
}

func (s *roundStore) noteLocalFailure(err error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.localError == nil {
		log.Printf("cannot save local round report: %v", err)
	}
	s.localFailureVersion++
	s.localError = err
}

// Check the failed write path before reopening readiness, even when a load
// balancer has stopped sending traffic. The diagnostic row is always rolled back.
func (s *roundStore) checkLocalWrites() {
	s.mu.Lock()
	failed, version := s.localError != nil, s.localFailureVersion
	s.mu.Unlock()
	if !failed {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO round_receipts VALUES(?,?,?,?)`, s.game, "", "local", "readiness")
	if err == nil {
		_, err = tx.ExecContext(ctx, `INSERT INTO round_totals VALUES(?,?,?, ?,0,0,1)`, s.game, "", "local", "elimination")
	}
	if err == nil {
		_, err = tx.ExecContext(ctx, `INSERT INTO round_combat_totals VALUES(?,?,?, ?,0,0,0,0,1)`, s.game, "", "local", "elimination")
	}
	rolled := tx.Rollback()
	if err == nil && rolled == nil {
		s.mu.Lock()
		if version == s.localFailureVersion {
			s.localError = nil
			log.Print("local round report storage recovered")
		}
		s.mu.Unlock()
	}
}

func (s *roundStore) health(ctx context.Context) error {
	if s == nil || s.db == nil {
		return errors.New("round store unavailable")
	}
	s.mu.Lock()
	err := errors.Join(s.journalError, s.applyError, s.localError)
	since := s.pendingSince
	s.mu.Unlock()
	if err != nil {
		return err
	}
	if !since.IsZero() && time.Since(since) > 30*time.Second {
		return fmt.Errorf("round journal has made no progress since %s", since.UTC())
	}
	var readable bool
	return s.db.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM round_totals LIMIT 1)").Scan(&readable)
}

func (s *roundStore) run(done <-chan struct{}) {
	// Separate workers keep scoreboard database transactions independent of
	// simulation publication, even if the shared connection is busy.
	writesDone := make(chan struct{})
	go func() {
		defer close(writesDone)
		ticker := time.NewTicker(time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-done:
				return
			case <-s.writeReady:
			case <-ticker.C:
			}
			_ = s.retryJournal()
		}
	}()
	defer func() { <-writesDone }()
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-done:
			return
		case <-s.ready:
			s.applyJournal(time.Now())
		case now := <-ticker.C:
			s.applyJournal(now)
			s.checkLocalWrites()
		}
	}
}
