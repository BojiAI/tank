package main

import (
	"crypto/ecdsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

type platformFixture struct {
	*platformStore
	code  string
	clock time.Time
}

func (f *platformFixture) bindAgent(t *testing.T, owner platformAccount) (platformAgent, string) {
	t.Helper()
	code, err := f.registrationCode(owner.Session)
	if err != nil {
		t.Fatal(err)
	}
	key, err := randomString(32)
	if err != nil {
		t.Fatal(err)
	}
	bound, err := f.registerAgent(code.Code, platformDigest(key))
	if err != nil {
		t.Fatal(err)
	}
	return bound, key
}

func newPlatformFixture(t *testing.T, path string) *platformFixture {
	t.Helper()
	f := &platformFixture{clock: time.Unix(1_800_000_000, 0)}
	db, err := openAppDatabase(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	f.platformStore, err = openPlatformStore(db, func(email, code string, _ bool) error { f.code = code; return nil })
	if err != nil {
		t.Fatal(err)
	}
	f.now = func() time.Time { return f.clock }
	return f
}
func (f *platformFixture) signIn(t *testing.T, email, name string) platformAccount {
	t.Helper()
	if err := f.requestCode(email, "source"); err != nil {
		t.Fatal(err)
	}
	a, err := f.verifyCode(email, f.code, "source")
	if err != nil {
		t.Fatal(err)
	}
	if a.Callsign == "" && name != "" {
		out, err := f.setCallsign(a.Session, name)
		if err != nil {
			t.Fatal(err)
		}
		a.Callsign = out.Callsign
	}
	return a
}
func TestPlatformEmailRecoverySessionAndOfflineGrant(t *testing.T) {
	path := filepath.Join(t.TempDir(), "db.sqlite")
	f := newPlatformFixture(t, path)
	first := f.signIn(t, "Pilot@example.org", "")
	if _, err := f.issueGameSession("leqra", first.Session, false); err != errPlatformIncomplete {
		t.Fatalf("incomplete registration: %v", err)
	}
	if _, err := f.verifyCode("pilot@example.org", f.code, "source"); err != errPlatformCode {
		t.Fatalf("reused code: %v", err)
	}
	if _, err := f.setCallsign(first.Session, "Pilot"); err != nil {
		t.Fatal(err)
	}
	p2 := f.signIn(t, "second@example.org", "Another")
	if _, err := f.setCallsign(p2.Session, "PILOT"); err != errPlatformName {
		t.Fatalf("duplicate callsign: %v", err)
	}
	original, err := f.issueGameSession("leqra", first.Session, false)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = f.resolveGame("another", original.GameSession); err != errPlatformAuth {
		t.Fatal("game scope bypass")
	}
	if _, err = f.resolveGame("leqra", original.GameSession); err != nil {
		t.Fatal(err)
	}
	if _, err = f.setCallsign(first.Session, "New Pilot"); err != nil {
		t.Fatal(err)
	}
	id, err := f.resolveGame("leqra", original.GameSession)
	if err != nil || id.DisplayName != "New Pilot" {
		t.Fatalf("stale callsign %v %v", id, err)
	}
	if err = f.db.Close(); err != nil {
		t.Fatal(err)
	}
	f = newPlatformFixture(t, path)
	if _, err = f.resolveGame("leqra", original.GameSession); err != nil {
		t.Fatal(err)
	}
	recovered := f.signIn(t, " pilot@EXAMPLE.org ", "")
	if recovered.AccountID != first.AccountID || recovered.Callsign != "New Pilot" {
		t.Fatal("email did not restore identity")
	}
	renewed, err := f.issueGameSession("leqra", recovered.Session, false)
	if err != nil {
		t.Fatal(err)
	}
	parts := strings.Split(renewed.OfflineGrant, ".")
	if len(parts) != 2 {
		t.Fatal("invalid signed grant")
	}
	hash := sha256.Sum256([]byte(parts[0]))
	payload, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil {
		t.Fatal(err)
	}
	var claims offlineClaims
	if err = json.Unmarshal(payload, &claims); err != nil || claims.AccountID != recovered.AccountID || claims.Callsign != recovered.Callsign || claims.GameID != "leqra" || claims.ExpiresAt != f.clock.Add(offlineGrantTTL).Unix() {
		t.Fatalf("invalid claims: %v, %v", claims, err)
	}
	sig, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil || len(sig) != 64 || !ecdsa.Verify(&f.signingKey.PublicKey, hash[:], new(big.Int).SetBytes(sig[:32]), new(big.Int).SetBytes(sig[32:])) {
		t.Fatal("invalid signature")
	}
	if original.OfflinePublicKey != renewed.OfflinePublicKey || original.OfflinePublicKey == "" {
		t.Fatal("signing key changed at restart")
	}
	if err = f.logout(first.Session); err != nil {
		t.Fatal(err)
	}
	if _, err = f.resolveGame("leqra", original.GameSession); err != errPlatformAuth {
		t.Fatal("logout left game session active")
	}
	if _, err = f.resolveGame("leqra", renewed.GameSession); err != nil {
		t.Fatal(err)
	}
	f.clock = f.clock.Add(gameSessionTTL)
	if _, err = f.resolveGame("leqra", renewed.GameSession); err != errPlatformAuth {
		t.Fatal("cached authorization outlived expiry")
	}
}
func TestPlatformRateLimitsAndCodeExpiry(t *testing.T) {
	f := newPlatformFixture(t, filepath.Join(t.TempDir(), "db.sqlite"))
	for i := 0; i < 3; i++ {
		if err := f.requestCode("rate@example.org", "a"); err != nil {
			t.Fatal(err)
		}
	}
	if err := f.requestCode("rate@example.org", "different-source"); err != errPlatformRate {
		t.Fatal("per-email limit bypassed")
	}
	for i := 0; i < 10; i++ {
		if _, err := f.verifyCode("rate@example.org", "xxxxx", "a"); err != errPlatformCode {
			t.Fatal(err)
		}
	}
	if _, err := f.verifyCode("rate@example.org", f.code, "b"); err != errPlatformRate {
		t.Fatal("verification guessing limit bypassed")
	}
	f.clock = f.clock.Add(platformCodeTTL)
	if _, err := f.verifyCode("rate@example.org", f.code, "b"); err != errPlatformCode {
		t.Fatal("expired code accepted")
	}
	for i := 0; i < 30; i++ {
		if err := f.requestCode(fmt.Sprintf("rate-%d@example.org", i), "shared"); err != nil {
			t.Fatal(err)
		}
	}
	if err := f.requestCode("fresh@example.org", "shared"); err != errPlatformRate {
		t.Fatalf("per-source limit bypassed: %v", err)
	}
}
func TestPlatformAgentRegistrationRetryAndIndependentRevocation(t *testing.T) {
	f := newPlatformFixture(t, filepath.Join(t.TempDir(), "db.sqlite"))
	a := f.signIn(t, "a@example.org", "Pilot")
	c, err := f.registrationCode(a.Session)
	if err != nil {
		t.Fatal(err)
	}
	first, _ := randomString(32)
	second, _ := randomString(32)
	var wg sync.WaitGroup
	results := make(chan platformAgent, 8)
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			id, e := f.registerAgent(c.Code, platformDigest(first))
			if e != nil {
				t.Error(e)
				return
			}
			results <- id
		}()
	}
	wg.Wait()
	close(results)
	var agent platformAgent
	for id := range results {
		if agent.Bound && agent != id {
			t.Fatal("concurrent registrations split identity")
		}
		agent = id
	}
	if !agent.Bound {
		t.Fatal("missing binding")
	}
	if _, err = f.registerAgent(c.Code, platformDigest(second)); err != errPlatformAuth {
		t.Fatal("spent code accepted different key")
	}
	if _, err = f.registrationCode(a.Session); err != errPlatformBound {
		t.Fatal("created second agent")
	}
	info, err := f.agentInfo(a.Session)
	if err != nil || len(info.Keys) != 1 {
		t.Fatalf("issued keys: %v %v", info.Keys, err)
	}
	key, err := f.issueKey(a.Session, "Laptop")
	if err != nil {
		t.Fatal(err)
	}
	s1, err := f.issueGameSession("leqra", first, true)
	if err != nil {
		t.Fatal(err)
	}
	s2, err := f.issueGameSession("leqra", key.Key, true)
	if err != nil {
		t.Fatal(err)
	}
	for _, s := range []issuedGameSession{s1, s2} {
		id, err := f.resolveGame("leqra", s.GameSession)
		if err != nil || id.ParticipantID != agent.AgentID || id.AccountID != a.AccountID || id.Kind != "agent" {
			t.Fatalf("session identity %v %v", id, err)
		}
	}
	other := f.signIn(t, "other@example.org", "Other")
	if err = f.revokeKey(other.Session, key.KeyID); err == nil {
		t.Fatal("foreign revocation")
	}
	if err = f.revokeKey(a.Session, info.Keys[0].KeyID); err != nil {
		t.Fatal(err)
	}
	if _, err = f.resolveGame("leqra", s1.GameSession); err != errPlatformAuth {
		t.Fatal("revoked session still active")
	}
	if _, err = f.issueGameSession("leqra", first, true); err != errPlatformAuth {
		t.Fatal("revoked key accepted")
	}
	if _, err = f.resolveGame("leqra", s2.GameSession); err != nil {
		t.Fatal("unrelated key revoked")
	}
	f.clock = f.clock.Add(platformCodeTTL)
	if again, err := f.registerAgent(c.Code, platformDigest(first)); err != nil || again != agent {
		t.Fatal("lost-response retry after expiry did not recover original binding")
	}
	c, err = f.registrationCode(other.Session)
	if err != nil {
		t.Fatal(err)
	}
	f.clock = f.clock.Add(platformCodeTTL)
	if _, err = f.registerAgent(c.Code, platformDigest(second)); err != errPlatformAuth {
		t.Fatal("expired registration accepted")
	}
}
func TestPlatformPublicHTTPAdmissionAndRetiredRoutes(t *testing.T) {
	f := newPlatformFixture(t, filepath.Join(t.TempDir(), "db.sqlite"))
	a := newApp(4, nil)
	a.platform = f.platformStore
	h := a.handler()
	request := func(path, origin, body string) int {
		r := httptest.NewRequest("POST", "http://test"+path, strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("Origin", origin)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w.Code
	}
	if got := request("/api/platform/code/request", "https://different.example", `{"email":"a@example.org"}`); got != http.StatusForbidden {
		t.Fatalf("origin %d", got)
	}
	if got := request("/api/platform/game-session", "", `{"game_id":"leqra"}`); got != http.StatusUnauthorized {
		t.Fatalf("missing auth %d", got)
	}
	for _, path := range []string{"/api/account/create", "/api/account", "/api/callsigns/generate", "/api/account/release"} {
		if got := request(path, "http://test", "{}"); got != 404 && got != 405 {
			t.Fatalf("legacy endpoint %s returned %d", path, got)
		}
	}
	if got := request("/api/platform/code/request", "", `{"email":"a@example.org"}`); got != 200 {
		t.Fatal(got)
	}
	f.send = func(string, string, bool) error { return errors.New("SMTP failure") }
	if err := f.requestCode("a@example.org", "b"); err != errPlatformMail {
		t.Fatal("mail errors should remain anonymous")
	}
}

func TestAgentNicknameBelongsToOwnerAndPreservesIdentity(t *testing.T) {
	path := filepath.Join(t.TempDir(), "db.sqlite")
	f := newPlatformFixture(t, path)
	owner := f.signIn(t, "pilot@example.org", "Pilot")
	other := f.signIn(t, "other@example.org", "Other")
	reg, err := f.registrationCode(owner.Session)
	if err != nil {
		t.Fatal(err)
	}
	key, err := randomString(32)
	if err != nil {
		t.Fatal(err)
	}
	original, err := f.registerAgent(reg.Code, platformDigest(key))
	if err != nil {
		t.Fatal(err)
	}
	game, err := f.issueGameSession("leqra", key, true)
	if err != nil {
		t.Fatal(err)
	}
	if id, err := f.resolveGame("leqra", game.GameSession); err != nil || id.DisplayName != original.DisplayName {
		t.Fatalf("original game session: %v, %v", id, err)
	}
	app := newApp(4, nil)
	app.platform = f.platformStore
	handler := app.handler()
	postName := func(action, token, name string, status int) platformAgent {
		t.Helper()
		body, _ := json.Marshal(map[string]string{"nickname": name})
		r := httptest.NewRequest("POST", "/api/platform/agent/"+action, strings.NewReader(string(body)))
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("Authorization", "Bearer "+token)
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		if w.Code != status {
			t.Fatalf("rename %q returned %d, expected %d: %s", name, w.Code, status, w.Body)
		}
		var agent platformAgent
		if status == http.StatusOK {
			if err := json.Unmarshal(w.Body.Bytes(), &agent); err != nil {
				t.Fatal(err)
			}
		}
		return agent
	}
	rename := func(token, name string, status int) platformAgent {
		t.Helper()
		return postName("nickname", token, name, status)
	}
	postName("profile", "", "Shadow", http.StatusUnauthorized)
	postName("profile", owner.Session, "Shadow", http.StatusUnauthorized)
	postName("profile", game.GameSession, "Shadow", http.StatusUnauthorized)
	postName("profile", key, "Bot Scout", http.StatusBadRequest)
	rename(key, "Shadow", http.StatusUnauthorized)
	rename(game.GameSession, "Shadow", http.StatusUnauthorized)
	rename(other.Session, "Shadow", http.StatusNotFound)
	for _, name := range []string{"", "Bot Scout", "two  spaces", "a\nb", strings.Repeat("甲", 17)} {
		rename(owner.Session, name, http.StatusBadRequest)
	}
	if info, err := f.agentInfo(owner.Session); err != nil || info.platformAgent != original {
		t.Fatal("rejected requests changed the original binding", info.platformAgent, err)
	}
	name := "云雀 #7"
	want := platformAgent{AgentID: original.AgentID, DisplayName: name, Bound: true}
	for range 2 {
		if got := rename(owner.Session, name, http.StatusOK); got != want {
			t.Fatalf("rename returned %+v, expected %+v", got, want)
		}
	}
	otherCode, err := f.registrationCode(other.Session)
	if err != nil {
		t.Fatal(err)
	}
	otherKey, err := randomString(32)
	if err != nil {
		t.Fatal(err)
	}
	otherAgent, err := f.registerAgent(otherCode.Code, platformDigest(otherKey))
	if err != nil {
		t.Fatal(err)
	}
	if got := rename(other.Session, name, http.StatusOK); got.AgentID != otherAgent.AgentID || got.AgentID == want.AgentID || got.DisplayName != name {
		t.Fatal("same nickname should retain each owner's separate binding", got)
	}
	if _, err := f.resolveGame("leqra", game.GameSession); err != nil {
		t.Fatal(err)
	}
	name = "星河"
	want.DisplayName = name
	if got := postName("profile", key, name, http.StatusOK); got != want {
		t.Fatal("self update changed the Agent identity", got)
	}
	if info, err := f.agentInfo(other.Session); err != nil || info.DisplayName != "云雀 #7" {
		t.Fatal("self update affected another Agent", info.DisplayName, err)
	}
	if id, err := f.resolveGame("leqra", game.GameSession); err != nil || id.DisplayName != name || id.ParticipantID != want.AgentID || id.AccountID != owner.AccountID {
		t.Fatal("existing game session did not pick up the new name", id, err)
	}
	if err := f.db.Close(); err != nil {
		t.Fatal(err)
	}
	f = newPlatformFixture(t, path)
	if info, err := f.agentInfo(owner.Session); err != nil || info.platformAgent != want {
		t.Fatal("nickname did not persist across restart", info.platformAgent, err)
	}
	if s, err := f.issueGameSession("leqra", key, true); err != nil || s.DisplayName != name || s.ParticipantID != want.AgentID {
		t.Fatal("existing key did not retain the same identity", s.gameIdentity, err)
	}
	app.platform = f.platformStore
	if err := f.revokeKey(owner.Session, game.KeyID); err != nil {
		t.Fatal(err)
	}
	postName("profile", key, "After revocation", http.StatusUnauthorized)
	if info, err := f.agentInfo(owner.Session); err != nil || info.platformAgent != want {
		t.Fatal("revoked key changed the nickname", info.DisplayName, err)
	}
}
