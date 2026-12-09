package main

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// A settled simulation step is published only after its journal file and the
// parent directory entry have reached disk. No main-database connection is
// acquired while a room/arena holds its lock (including account transactions).
type journalResult struct {
	Participant string       `json:"participant"`
	ID          string       `json:"id"`
	Mode        string       `json:"mode"`
	Result      string       `json:"result"`
	Combat      *roundCombat `json:"combat,omitempty"`
}

type journalBatch struct {
	name string
	rows []journalResult
	done chan struct{}
}

type roundFence <-chan struct{}

func (f roundFence) blocked() bool {
	if f == nil {
		return false
	}
	select {
	case <-f:
		return false
	default:
		return true
	}
}

func syncDirectory(path string) error {
	dir, err := os.Open(path)
	if err != nil {
		return err
	}
	defer dir.Close()
	return dir.Sync()
}

func roundJournalPath(dbPath, game string) (string, error) {
	root := dbPath + ".rounds"
	gameDir := filepath.Join(root, fmt.Sprintf("%x", sha256.Sum256([]byte(game))))
	for _, dir := range []string{root, gameDir} {
		if err := os.Mkdir(dir, 0700); err != nil && !errors.Is(err, os.ErrExist) {
			return "", err
		}
		info, err := os.Lstat(dir)
		if err != nil {
			return "", err
		}
		if !info.IsDir() {
			return "", fmt.Errorf("round journal path is not a directory: %s", dir)
		}
		if err := syncDirectory(filepath.Dir(dir)); err != nil {
			return "", err
		}
	}
	return gameDir, nil
}

func (s *roundStore) writeJournal(b journalBatch) error {
	tmp, err := os.CreateTemp(s.directory, ".writing-")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	if err = json.NewEncoder(tmp).Encode(b.rows); err == nil {
		err = tmp.Sync()
	}
	closeErr := tmp.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	s.journalMu.Lock()
	defer s.journalMu.Unlock()
	if err = os.Rename(tmp.Name(), filepath.Join(s.directory, b.name)); err != nil {
		return err
	}
	return syncDirectory(s.directory)
}

func (s *roundStore) wake() {
	select {
	case s.ready <- struct{}{}:
	default:
	}
}

func (s *roundStore) online(records []roundRecord) roundFence {
	if len(records) == 0 {
		return nil
	}
	id := rand.Text()
	rows := make([]journalResult, len(records))
	for i, e := range records {
		if e.id == "" {
			e.id = id
		}
		rows[i] = journalResult{Participant: e.participant, ID: e.id, Mode: e.mode, Result: e.result}
		if e.combat != nil {
			// Queued files must keep a snapshot even if a game resets its counters.
			value := *e.combat
			rows[i].Combat = &value
		}
	}
	b := journalBatch{name: id + ".json", rows: rows, done: make(chan struct{})}
	s.mu.Lock()
	s.unwritten = append(s.unwritten, b)
	if s.pendingSince.IsZero() {
		s.pendingSince = time.Now()
	}
	s.generation++
	s.mu.Unlock()
	select {
	case s.writeReady <- struct{}{}:
	default:
	}
	return b.done
}

func (s *roundStore) retryJournal() error {
	s.journalWriter.Lock()
	defer s.journalWriter.Unlock()
	for {
		s.mu.Lock()
		if len(s.unwritten) == 0 {
			s.mu.Unlock()
			return nil
		}
		b := s.unwritten[0]
		s.mu.Unlock()
		if err := s.writeJournal(b); err != nil {
			s.noteJournal(err)
			return err
		}
		s.mu.Lock()
		s.unwritten[0] = journalBatch{}
		s.unwritten = s.unwritten[1:]
		s.journalError = nil
		close(b.done)
		s.mu.Unlock()
		s.wake()
	}
}

type journalPage struct {
	names   []string
	records []roundRecord
}

const roundJournalPage = 32

func (s *roundStore) journalFiles() ([]string, error) {
	// Snapshot published names under the rename/fsync lock. Decoding and SQL
	// do not hold up publication of the next simulated outcome.
	s.journalMu.Lock()
	defer s.journalMu.Unlock()
	dir, err := os.Open(s.directory)
	if err != nil {
		return nil, err
	}
	defer dir.Close()
	var names []string
	for len(names) < roundJournalPage {
		entries, err := dir.ReadDir(roundJournalPage - len(names))
		if err != nil && err != io.EOF {
			return nil, err
		}
		for _, entry := range entries {
			if !strings.HasSuffix(entry.Name(), ".json") {
				continue
			}
			if !entry.Type().IsRegular() {
				return nil, fmt.Errorf("unexpected round journal entry %s", entry.Name())
			}
			names = append(names, entry.Name())
		}
		if err == io.EOF {
			break
		}
	}
	return names, nil
}

func (s *roundStore) readJournal() (journalPage, error) {
	names, err := s.journalFiles()
	page := journalPage{names: names}
	if err != nil {
		return page, err
	}
	for _, name := range names {
		data, err := os.ReadFile(filepath.Join(s.directory, name))
		if err != nil {
			return page, err
		}
		var rows []journalResult
		if err = json.Unmarshal(data, &rows); err != nil || len(rows) == 0 {
			return page, fmt.Errorf("unreadable round journal %s", name)
		}
		for _, r := range rows {
			if r.Participant == "" || !roundBoardID.MatchString(r.ID) || !supportedRoundMode(r.Mode) || !validRoundRecord(r.Result, r.Combat) {
				return page, fmt.Errorf("invalid round journal %s", name)
			}
			page.records = append(page.records, roundRecord{participant: r.Participant, id: r.ID, mode: r.Mode, result: r.Result, combat: r.Combat})
		}
	}
	return page, nil
}
