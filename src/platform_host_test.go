package main

import (
	"encoding/base64"
	"encoding/json"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
)

func TestHostOnlyRegistrationLoginAndRoomOwnership(t *testing.T) {
	key, err := randomString(32)
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("LEQRA_ACCESS_MODE", "host-only")
	t.Setenv("LEQRA_HOST_KEY_SHA256", platformDigest(key))
	a := applicationWithHub(newRoomHub(4), nil)
	db, err := a.openStore(filepath.Join(t.TempDir(), "db"), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	handler := a.handler()
	request := func(method, path, body string, status int) string {
		t.Helper()
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, req)
		if response.Code != status {
			t.Fatalf("%s: expected %d, got %d", path, status, response.Code)
		}
		return response.Body.String()
	}
	if !strings.Contains(request("GET", "/api/config", "", 200), `"accessMode":"host-only"`) ||
		!strings.Contains(request("GET", "/", "", 200), `<meta name="leqra-access-mode" content="host-only">`) {
		t.Fatal("missing host-only discovery")
	}
	request("GET", "/readyz", "", 200)
	request("POST", "/api/platform/code/request", `{"email":"viewer@example.test"}`, 403)
	request("POST", "/api/platform/code/verify", `{"email":"viewer@example.test","code":"111111"}`, 403)
	request("POST", "/api/platform/host/login", `{"key":"wrong"}`, 401)
	request("POST", "/api/platform/host/login", `{"key":"`+platformDigest(key)+`"}`, 401)
	var host platformAccount
	if err := json.Unmarshal([]byte(request("POST", "/api/platform/host/login", `{"key":"`+key+`"}`, 200)), &host); err != nil {
		t.Fatal(err)
	}
	if host.Callsign != "BOJI 房主" || host.AccountID == "" || !validPlatformToken(host.Session) || host.Session == key {
		t.Fatal("login must create a normal session for the provisioned human")
	}
	game, err := a.platform.issueGameSession("leqra", host.Session, false)
	if err != nil {
		t.Fatal(err)
	}
	h := a.hub
	owner := fakeClient()
	h.addClient(owner)
	mmAction(t, h, owner, map[string]any{"type": "create", "game_session": game.GameSession})
	if owner.room == nil || owner.room.Host != owner.player.ID || owner.identity.ParticipantID != host.AccountID {
		t.Fatal("the operator could not create their own room")
	}
	f := &platformFixture{platformStore: a.platform}
	_, agentKey := f.bindAgent(t, host)
	agent, err := a.platform.issueGameSession("leqra", agentKey, true)
	if err != nil {
		t.Fatal(err)
	}
	pilot := fakeClient()
	h.addClient(pilot)
	for _, packet := range []map[string]any{
		{"type": "create", "game_session": agent.GameSession},
		{"type": "join", "code": "unknown", "game_session": agent.GameSession},
	} {
		mmAction(t, h, pilot, packet)
		if !hasError(pilot, "host_required") || len(h.rooms) != 1 {
			t.Fatal("a playing Agent created an additional room")
		}
	}
	mmAction(t, h, pilot, map[string]any{"type": "join", "code": owner.room.Code, "game_session": agent.GameSession})
	if pilot.room != owner.room || h.canManageRoom(pilot.player) {
		t.Fatal("invited permanent Agent should play without host privileges")
	}
	if err := a.platform.logout(host.Session); err != nil {
		t.Fatal(err)
	}
	if _, err := a.platform.resolveGame("leqra", game.GameSession); err != errPlatformAuth {
		t.Fatal("logout did not invalidate the host game session")
	}
	if _, err := db.Exec("DELETE FROM platform_host_access"); err != nil {
		t.Fatal(err)
	}
	request("GET", "/readyz", "", 503)
}

func TestHostAccessRotationAndEmailIsolation(t *testing.T) {
	path := filepath.Join(t.TempDir(), "db")
	f := newPlatformFixture(t, path)
	other := f.signIn(t, "owner@example.test", "BOJI 房主")
	oldGame, err := f.issueGameSession("leqra", other.Session, false)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := normalizedEmail(hostAccountEmail); err == nil {
		t.Fatal("the reserved host identifier is an ordinary email")
	}
	key, err := randomString(32)
	if err != nil {
		t.Fatal(err)
	}
	reopen := func(key string) *platformStore {
		t.Helper()
		p, err := openPlatformStore(f.db, nil)
		if err != nil {
			t.Fatal(err)
		}
		if err = p.configureAccess("host-only", platformDigest(key)); err != nil {
			t.Fatal(err)
		}
		return p
	}
	p := reopen(key)
	if _, err = p.account(p.db, other.Session); err != errPlatformAuth {
		t.Fatal("another account retained private access")
	}
	if _, err = p.issueGameSession("leqra", other.Session, false); err != errPlatformAuth {
		t.Fatal("another account could issue a human game session")
	}
	if _, err = p.resolveGame("leqra", oldGame.GameSession); err != errPlatformAuth {
		t.Fatal("previous public game session can enter private rooms")
	}
	account, err := p.loginHost(key)
	if err != nil {
		t.Fatal(err)
	}
	if account.AccountID == other.AccountID || account.Callsign == other.Callsign || !validProfileName(account.Callsign) {
		t.Fatal("existing public username captured the host identity")
	}
	p = reopen(key)
	if _, err = p.account(p.db, account.Session); err != nil {
		t.Fatal("restart with same login key invalidated the host")
	}
	replacement, err := randomString(32)
	if err != nil {
		t.Fatal(err)
	}
	p = reopen(replacement)
	if _, err = p.account(p.db, account.Session); err != errPlatformAuth {
		t.Fatal("rotated host credential retained a previous session")
	}
	if _, err = p.loginHost(key); err != errPlatformAuth {
		t.Fatal("accepted previous host key")
	}
	again, err := p.loginHost(replacement)
	if err != nil || again.AccountID != account.AccountID {
		t.Fatal("rotation replaced the permanent host")
	}
	for _, config := range [][2]string{{"host-only", ""}, {"host-only", "invalid"}, {"private", platformDigest(key)}, {"", platformDigest(key)}} {
		if err := p.configureAccess(config[0], config[1]); err == nil {
			t.Fatal("invalid access configuration")
		}
	}
}

func TestHostOnlyRejectsOldAgentGrants(t *testing.T) {
	for _, state := range []string{"pending", "redeemed"} {
		t.Run(state, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "db")
			f := newPlatformFixture(t, path)
			owner := f.signIn(t, "pilot@example.test", "Pilot")
			reg, err := f.registrationCode(owner.Session)
			if err != nil {
				t.Fatal(err)
			}
			remote, err := f.authorizeRemoteAgent(owner.Session, "test harness")
			if err != nil {
				t.Fatal(err)
			}
			regKey := base64.RawURLEncoding.EncodeToString([]byte(strings.Repeat("a", 32)))
			remoteKey := base64.RawURLEncoding.EncodeToString([]byte(strings.Repeat("b", 32)))
			if state == "redeemed" {
				if _, err := f.registerAgent(reg.Code, platformDigest(regKey)); err != nil {
					t.Fatal(err)
				}
				if _, err := f.exchangeRemoteGrant(remote.Code, platformDigest(remoteKey)); err != nil {
					t.Fatal(err)
				}
			}
			if err := f.db.Close(); err != nil {
				t.Fatal(err)
			}
			f = newPlatformFixture(t, path)
			if err := f.configureAccess("host-only", platformDigest("test host key")); err != nil {
				t.Fatal(err)
			}
			if _, err := f.registerAgent(reg.Code, platformDigest(regKey)); err != errPlatformAuth {
				t.Fatalf("registration after mode change: %v", err)
			}
			if _, err := f.exchangeRemoteGrant(remote.Code, platformDigest(remoteKey)); err != errPlatformAuth {
				t.Fatalf("remote authorization after mode change: %v", err)
			}
			for _, key := range []string{regKey, remoteKey} {
				_, err := f.issueGameSession("leqra", key, true)
				if state == "redeemed" && err != nil || state == "pending" && err != errPlatformAuth {
					t.Fatalf("unexpected Agent key status after mode change: %v", err)
				}
			}
		})
	}
}
