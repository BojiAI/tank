package main

import (
	"path/filepath"
	"testing"
	"time"
)

func TestRoomHubRequiresPlatformBeforeAdmission(t *testing.T) {
	h, c := newRoomHub(1), fakeClient()
	h.addClient(c)
	mmAction(t, h, c, map[string]any{"type": "create", "name": "Guest"})
	if !hasError(c, "login_required") || len(h.rooms) != 0 || c.player != nil {
		t.Fatal("uninitialized platform accepted a guest")
	}
}

func TestGameAdmissionBindsBothLocalSeats(t *testing.T) {
	f := newRankedRoomFixture(t)
	h := f.h
	primary, local := f.session(t, false), f.session(t, false)
	c := fakeClient()
	h.addClient(c)
	request := map[string]any{"type": "publish", "code": "party", "roster": []map[string]string{
		{"kind": "human", "name": "Impostor"}, {"kind": "local", "name": "Another impostor"},
	}}
	mmAction(t, h, c, request)
	if !hasError(c, "login_required") || h.rooms["party"] != nil {
		t.Fatal("unverified publish allocated a room")
	}
	request["game_session"] = primary.GameSession
	for _, second := range []string{"", primary.GameSession} {
		request["local_game_session"] = second
		mmAction(t, h, c, request)
		if !hasError(c, "local_login_required") || h.rooms["party"] != nil {
			t.Fatal("publish admitted an unverified or duplicate local account")
		}
	}
	request["local_game_session"] = local.GameSession
	mmAction(t, h, c, request)
	if c.room == nil {
		t.Fatal("authenticated publish failed", drain(c))
	}
	r, p := c.room, c.player
	p2 := roomLocalController(r, p)
	if p.Name != primary.DisplayName || p2 == nil || p2.Name != local.DisplayName || p2.identity.ParticipantID != local.ParticipantID {
		t.Fatal("roster did not use authoritative identities")
	}
	h.removeClient(c)
	resume := fakeClient()
	h.addClient(resume)
	join := map[string]any{"type": "join", "code": r.Code, "token": p.Token, "game_session": local.GameSession}
	mmAction(t, h, resume, join)
	if !hasError(resume, "resume_forbidden") {
		t.Fatal("a room token resumed a foreign seat")
	}
	join["game_session"] = primary.GameSession
	mmAction(t, h, resume, join)
	if !hasError(resume, "local_login_required") {
		t.Fatal("room resume bypassed P2 authorization")
	}
	join["local_game_session"] = local.GameSession
	mmAction(t, h, resume, join)
	if resume.player != p || p.Client != resume || p2.Controller != p {
		t.Fatal("valid P1/P2 credentials did not recover the original room")
	}
}

func TestPlatformPublicInfinityUsesVerifiedScoreIdentity(t *testing.T) {
	path := filepath.Join(t.TempDir(), "data.sqlite")
	legacy := publicStoreFixture(t, path)
	previous, _, _ := savedPublicJoin(t, legacy, infiniteMessage{Name: "First"})
	previous.pilot.Score = 17
	commitPublicFixture(t, legacy)
	legacy.close()
	app := applicationWithHub(newRoomHub(4), nil)
	var code string
	db, err := app.openStore(path, func(_, otp string, _ bool) error { code = otp; return nil })
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	platform := app.platform
	sessions := make([]issuedGameSession, 2)
	for i, name := range []string{"First", "Second"} {
		email := name + "@example.test"
		if err := platform.requestCode(email, "source"); err != nil {
			t.Fatal(err)
		}
		account, err := platform.verifyCode(email, code, "source")
		if err != nil {
			t.Fatal(err)
		}
		if _, err = platform.setCallsign(account.Session, name); err != nil {
			t.Fatal(err)
		}
		if sessions[i], err = platform.issueGameSession("leqra", account.Session, false); err != nil {
			t.Fatal(err)
		}
	}
	s := app.infinite
	now := time.Now()
	c := fakeClient()
	s.admit(c)
	msg := infiniteMessage{Name: "Forged", LocalName: "Forged P2"}
	if _, reason := s.join(c, msg, now); reason != gameLoginRequired {
		t.Fatal("legacy admission without a platform session", reason)
	}
	msg.GameSession = sessions[0].GameSession
	if _, reason := s.join(c, msg, now); reason != localLoginRequired {
		t.Fatal("unverified Infinity P2", reason)
	}
	msg.LocalGameSession = sessions[1].GameSession
	joined, reason := s.join(c, msg, now)
	if reason != "" || joined.pilot.Name != "First" || joined.local.Name != "Second" {
		t.Fatal("platform pair did not join", reason)
	}
	if archived := s.public.publicEntries[previous.pilot.ID]; archived.Score != 17 || joined.pilot.ID == previous.pilot.ID || joined.pilot.Score != 0 {
		t.Fatal("platform registration changed or inherited a historical callsign's score")
	}
	welcome := drain(c)[0]
	if welcome["publicToken"] != nil || welcome["localPublicToken"] != nil {
		t.Fatal("internal score handles were exposed")
	}
	secondID := joined.local.ID
	s.remove(c)
	other := fakeClient()
	s.admit(other)
	second, reason := s.join(other, infiniteMessage{gameCredentials: gameCredentials{GameSession: sessions[1].GameSession}}, now)
	if reason != "" || second.pilot.ID != secondID {
		t.Fatal("independent P2 did not recover its own score", reason)
	}
}
