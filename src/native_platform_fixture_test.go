package main

import (
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"sync"
	"syscall"
	"testing"
	"time"
)

// Native clients use the production handler and an isolated database. Only the
// email delivery function and the local test inbox are substituted.
func TestNativePlatformFixture(t *testing.T) {
	addr := os.Getenv("LEQRA_NATIVE_FIXTURE_ADDR")
	if addr == "" {
		t.Skip("opt-in native integration fixture")
	}
	host, _, err := net.SplitHostPort(addr)
	if err != nil || !net.ParseIP(host).IsLoopback() {
		t.Fatal("native fixture requires a numeric loopback address")
	}
	app := applicationWithHub(newRoomHub(64), nil)
	mux := nativeFixtureRoutes(t, app, os.Getenv("LEQRA_NATIVE_FIXTURE_DB"))
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	stopped := make(chan os.Signal, 1)
	signal.Notify(stopped, os.Interrupt, syscall.SIGTERM)
	defer signal.Stop(stopped)
	t.Logf("LEQRA_NATIVE_FIXTURE_URL=http://%s", ln.Addr())
	if err := app.serve(&http.Server{Handler: mux, ReadHeaderTimeout: 5 * time.Second}, ln, stopped); err != nil {
		t.Fatal(err)
	}
}

func nativeFixtureRoutes(t *testing.T, app *App, dbPath string) http.Handler {
	t.Helper()
	if dbPath == "" {
		dbPath = filepath.Join(t.TempDir(), "game.db")
	}
	var inbox sync.Map
	db, err := app.openStore(dbPath, func(email, code string, _ bool) error {
		inbox.Store(email, code)
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	if os.Getenv("LEQRA_NATIVE_FIXTURE_SCRIPT_LIBRARY") == "1" {
		t.Setenv("LEQRA_SCRIPT_ADMIN_ACCOUNTS", "u_library_fixture")
		if _, err := db.Exec("INSERT INTO platform_accounts(account_id,email) VALUES(?,?)", "u_library_fixture", "library-admin@example.test"); err != nil {
			t.Fatal(err)
		}
		for n := 1; n <= scriptLibraryPageSize+1; n++ {
			source := fmt.Sprintf("// Pilot %d\n{}", n)
			if _, err := app.hub.ranked.archiveGuestScript(source, "Fixture Model", "Fixture Harness", time.Unix(int64(n), 0)); err != nil {
				t.Fatal(err)
			}
		}
	}
	mux := http.NewServeMux()
	mux.Handle("/", app.handler())
	mux.HandleFunc("POST /_fixture/mailbox", func(w http.ResponseWriter, r *http.Request) {
		var body struct{ Email string }
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024)).Decode(&body); err != nil {
			http.Error(w, "invalid request", http.StatusBadRequest)
			return
		}
		email, err := normalizedEmail(body.Email)
		code, ok := inbox.LoadAndDelete(email)
		if err != nil || !ok {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "no-store")
		json.NewEncoder(w).Encode(map[string]any{"code": code})
	})
	return mux
}
