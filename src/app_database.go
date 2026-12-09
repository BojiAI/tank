package main

import (
	"database/sql"
	"fmt"
	"net/url"
	"os"
	"path/filepath"

	_ "modernc.org/sqlite"
)

func openAppDatabase(path string) (*sql.DB, error) {
	absolute, err := filepath.Abs(path)
	if err != nil {
		return nil, err
	}
	if err = os.MkdirAll(filepath.Dir(absolute), 0700); err != nil {
		return nil, err
	}
	f, err := os.OpenFile(absolute, os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return nil, err
	}
	if err = f.Close(); err != nil {
		return nil, err
	}
	if err = os.Chmod(absolute, 0600); err != nil {
		return nil, err
	}
	db, err := sql.Open("sqlite", (&url.URL{Scheme: "file", Path: absolute}).String())
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	for _, statement := range []string{"PRAGMA busy_timeout=5000", "PRAGMA locking_mode=EXCLUSIVE", "PRAGMA journal_mode=WAL", "PRAGMA synchronous=FULL", "PRAGMA foreign_keys=ON"} {
		if _, err = db.Exec(statement); err != nil {
			db.Close()
			return nil, fmt.Errorf("open application data: %w", err)
		}
	}
	return db, nil
}

// One owner controls the database lifetime across HTTP, room and ranking services.
func (a *App) openStore(path string, mailer codeSender) (*sql.DB, error) {
	db, err := openAppDatabase(path)
	if err != nil {
		return nil, err
	}
	p, err := openPlatformStore(db, mailer)
	if err == nil {
		err = p.configureAccess(os.Getenv("LEQRA_ACCESS_MODE"), os.Getenv("LEQRA_HOST_KEY_SHA256"))
	}
	if err == nil {
		a.platform, a.hub.platform = p, p
		err = a.infinite.loadPublicStore(db)
	}
	if err == nil {
		a.hub.ranked, err = openRankedStore(db)
	}
	if err == nil {
		a.hub.rounds, err = openRoundStore(db, "leqra")
		a.infinite.public.rounds = a.hub.rounds
	}
	if err != nil {
		db.Close()
		return nil, err
	}
	return db, nil
}
