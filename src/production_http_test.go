package main

import (
	"encoding/json"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestTrustedProxySource(t *testing.T) {
	a := applicationWithHub(newRoomHub(1), nil)
	var err error
	a.trustedProxies, err = parseTrustedProxies("127.0.0.1, ::ffff:192.0.2.4")
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		peer    string
		headers []string
		want    string
	}{
		{"127.0.0.1:80", []string{"2001:db8:1::efe"}, "2001:db8:1::/64"},
		{"192.0.2.4:80", []string{"::ffff:198.51.100.2"}, "198.51.100.2"},
		{"192.0.2.5:80", []string{"198.51.100.2"}, "192.0.2.5"},
		{"127.0.0.1:80", []string{"198.51.100.2", "198.51.100.3"}, "127.0.0.1"},
		{"127.0.0.1:80", []string{"198.51.100.2, 198.51.100.3"}, "127.0.0.1"},
		{"127.0.0.1:80", nil, "127.0.0.1"},
	} {
		r := httptest.NewRequest("GET", "/", nil)
		r.RemoteAddr = tc.peer
		r.Header.Set("X-Forwarded-For", "192.0.2.200")
		for _, v := range tc.headers {
			r.Header.Add("X-Real-IP", v)
		}
		if got := a.requestSource(r); got != tc.want {
			t.Errorf("%s %v: got %s, want %s", tc.peer, tc.headers, got, tc.want)
		}
	}
	for _, bad := range []string{"127.0.0.0/8", "127.0.0.1,", "0.0.0.0", "proxy.local"} {
		if _, err := parseTrustedProxies(bad); err == nil {
			t.Errorf("accepted %s", bad)
		}
	}
}
func TestReadinessAndLivenessDuringDependencyFailure(t *testing.T) {
	a := applicationWithHub(newRoomHub(2), nil)
	handler := a.handler()
	check := func(path string, status int, value string) {
		t.Helper()
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, httptest.NewRequest("GET", path, nil))
		if w.Code != status || !strings.Contains(w.Body.String(), value) {
			t.Fatalf("%s: %d %s", path, w.Code, w.Body.String())
		}
		if path == "/readyz" && w.Header().Get("Cache-Control") != "no-store" {
			t.Fatal("cacheable readiness")
		}
	}
	check("/healthz", 200, "ok")
	check("/readyz", 503, "storage_unavailable")
	db, err := a.openStore(filepath.Join(t.TempDir(), "db"), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	check("/readyz", 503, "mail_unconfigured")
	a.platform.send = func(string, string, bool) error { return nil }
	check("/readyz", 200, "ok")
	a.stopping = true
	check("/readyz", 503, "draining")
	a.stopping = false
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	check("/readyz", 503, "storage_unavailable")
	check("/healthz", 200, "ok")
}
func TestMailReadinessConfiguration(t *testing.T) {
	t.Setenv("LEQRA_SMTP_ADDR", "localhost:25")
	t.Setenv("LEQRA_SMTP_FROM", "BOJI <mail@example.test>")
	t.Setenv("LEQRA_SMTP_USER", "")
	t.Setenv("LEQRA_SMTP_PASSWORD", "")
	if smtpCodeSender() == nil {
		t.Fatal("valid offline configuration rejected")
	}
	for _, tc := range []struct{ key, value string }{
		{"LEQRA_SMTP_ADDR", "relay"}, {"LEQRA_SMTP_ADDR", "relay:65536"}, {"LEQRA_SMTP_ADDR", ":25"},
		{"LEQRA_SMTP_FROM", "x\nBOJI <mail@example.test>"}, {"LEQRA_SMTP_FROM", "invalid"}, {"LEQRA_SMTP_USER", "incomplete"},
	} {
		t.Run(tc.key+tc.value, func(t *testing.T) {
			t.Setenv(tc.key, tc.value)
			if smtpCodeSender() != nil {
				t.Fatal("invalid mail configuration marked ready")
			}
		})
	}
}
func TestRecentTickTimingWindow(t *testing.T) {
	var m tickTimings
	if m.report().Samples != 0 {
		t.Fatal("empty window")
	}
	for range 600 {
		m.observe(simulationStep)
	}
	for range 7 {
		m.observe(20 * time.Millisecond)
	}
	s := m.report()
	if s.Samples != 600 || s.OverBudget != 7 || s.P99Ms != 20 || s.P95Ms >= 17 {
		t.Fatal(s)
	}
}

// Current release behavior for old clients that can still send queue commands.
func TestRoomPlayWithMatchmakingPaused(t *testing.T) {
	app, f, accounts := roundFixture(t)
	h := app.hub
	var err error
	h.ranked, err = openRankedStore(f.db)
	if err != nil {
		t.Fatal(err)
	}
	w := httptest.NewRecorder()
	app.handler().ServeHTTP(w, httptest.NewRequest("GET", "/api/config", nil))
	var config struct {
		Matchmaking *bool
		Queues      []QueueDefinition
	}
	if err := json.Unmarshal(w.Body.Bytes(), &config); err != nil || config.Matchmaking == nil || *config.Matchmaking || config.Queues == nil || len(config.Queues) != 0 {
		t.Fatalf("unexpected public queue configuration: %+v, %v", config, err)
	}

	host := fakeClient()
	h.addClient(host)
	session, err := f.issueGameSession(rankedGame, accounts[0].Session, false)
	if err != nil {
		t.Fatal(err)
	}
	mmAction(t, h, host, map[string]any{"type": "create", "game_session": session.GameSession})
	if host.room == nil {
		t.Fatal("host could not create room", drain(host))
	}
	drain(host)
	mmAction(t, h, host, map[string]any{"type": "queue_info"})
	packets := drain(host)
	if len(packets) != 1 || packets[0]["type"] != "queue_catalog" {
		t.Fatal("missing queue catalog", packets)
	}
	if queues, ok := packets[0]["queues"].([]any); !ok || len(queues) != 0 {
		t.Fatal("closed queues advertised", packets)
	}
	for _, category := range rankedCategories {
		mmAction(t, h, host, map[string]any{"type": "ranked_join", "category": category})
		if !hasError(host, "ranked_paused") {
			t.Fatal("ranked signup available", category)
		}
	}
	mmAction(t, h, host, map[string]any{"type": "queue_join", "queue": "elimination-1"})
	if !hasError(host, "matchmaking_paused") || host.room.Queue != nil || len(h.queues) != 0 {
		t.Fatal("automatic signup available")
	}
	guest := fakeClient()
	h.addClient(guest)
	session, err = f.issueGameSession(rankedGame, accounts[1].Session, false)
	if err != nil {
		t.Fatal(err)
	}
	mmAction(t, h, guest, map[string]any{"type": "join", "code": host.room.Code, "game_session": session.GameSession})
	mmAction(t, h, guest, map[string]any{"type": "ready", "ready": true})
	advanceRoomStart(t, h, host.room)
	if guest.room != host.room || host.room.Game.Phase != "countdown" {
		t.Fatal("ordinary room failed to start", drain(host), drain(guest))
	}
}
