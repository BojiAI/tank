package main

import (
	"bytes"
	"database/sql"
	"errors"
	"path/filepath"
	"testing"
	"time"
)

func TestAccountDeletionRevokesCredentialsAndDoesNotRestorePriorResults(t *testing.T) {
	app := applicationWithHub(newRoomHub(8), nil)
	var login, deletion string
	db, err := app.openStore(filepath.Join(t.TempDir(), "fixture.db"), func(email, code string, removing bool) error {
		if removing {
			deletion = code
		} else {
			login = code
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	p := app.platform
	now := time.Now()
	p.now = func() time.Time { return now }
	create := func(mail, name string) platformAccount {
		t.Helper()
		if err := p.requestCode(mail, "source"); err != nil {
			t.Fatal(err)
		}
		acc, err := p.verifyCode(mail, login, "source")
		if err != nil {
			t.Fatal(err)
		}
		if _, err := p.setCallsign(acc.Session, name); err != nil {
			t.Fatal(err)
		}
		return acc
	}
	const mail = "pilot@example.test"
	owner := create(mail, "Pilot")
	other := create("wing@example.test", "Wing")
	game, err := p.issueGameSession("leqra", owner.Session, false)
	if err != nil {
		t.Fatal(err)
	}
	registration, err := p.registrationCode(owner.Session)
	if err != nil {
		t.Fatal(err)
	}
	raw, err := randomString(32)
	if err != nil {
		t.Fatal(err)
	}
	agent, err := p.registerAgent(registration.Code, platformDigest(raw))
	if err != nil {
		t.Fatal(err)
	}
	avatar := encodedAvatarFixture(t, 1, 1, false)
	if _, err = p.updateAgentProfile(raw, agentProfileRequest{AvatarBase64: &avatar}, true); err != nil {
		t.Fatal(err)
	}
	agentSession, err := p.issueGameSession("leqra", raw, true)
	if err != nil {
		t.Fatal(err)
	}
	for _, s := range []string{game.GameSession, agentSession.GameSession} {
		if _, err = p.resolveGame("leqra", s); err != nil {
			t.Fatal(err)
		}
	}
	hashes := p.infinityHashes(deletionAccount{id: owner.AccountID, agent: agent.AgentID})
	id := 412
	for hash := range hashes {
		if _, err = db.Exec("INSERT INTO infinity_scores(id,name,score,bot,color_index) VALUES(?,'Pilot',21,0,0)", id); err != nil {
			t.Fatal(err)
		}
		if _, err = db.Exec("INSERT INTO infinity_profiles(token_hash,primary_id,last_used) VALUES(?,?,123)", hash, id); err != nil {
			t.Fatal(err)
		}
		app.infinite.indexPublicProfile(infinitePublicProfile{hash: hash, primary: id})
		id++
	}
	if err = p.requestDeletionCode("", "unknown@example.test", "s"); err != nil || deletion != "" {
		t.Fatalf("unknown email sent a code: %v", err)
	}
	if err = p.requestDeletionCode(other.Session, mail, "s"); !errors.Is(err, errPlatformRequest) {
		t.Fatal("mismatched seat")
	}
	req := deletionRequest{Email: mail, Code: "123456", Confirmation: "DELETE"}
	if _, err = app.confirmDeletion("", "s", req); !errors.Is(err, errPlatformCode) {
		t.Fatalf("missing challenge: %v", err)
	}
	if err = p.requestDeletionCode(owner.Session, "", "s"); err != nil {
		t.Fatal(err)
	}
	req.Code = deletion
	req.Confirmation = ""
	if _, err = app.confirmDeletion("", "s", req); !errors.Is(err, errPlatformRequest) {
		t.Fatal("missing explicit confirmation")
	}
	req.Confirmation = "DELETE"
	now = now.Add(platformCodeTTL)
	if _, err = app.confirmDeletion("", "s", req); !errors.Is(err, errPlatformCode) {
		t.Fatal("accepted expired challenge")
	}
	if err = p.requestDeletionCode("", mail, "s"); err != nil {
		t.Fatal(err)
	}
	req.Code = deletion
	if _, err = p.verifyCode(mail, req.Code, "s"); !errors.Is(err, errPlatformCode) {
		t.Fatal("used deletion challenge for sign-in")
	}
	usedGrant, err := p.authorizeRemoteAgent(owner.Session, "Studio")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = p.exchangeRemoteGrant(usedGrant.Code, platformDigest("remote test key")); err != nil {
		t.Fatal(err)
	}
	if _, err = p.authorizeRemoteAgent(owner.Session, "Wing"); err != nil {
		t.Fatal(err)
	}
	deleted, err := app.confirmDeletion("", "s", req)
	if err != nil || deleted != owner.AccountID {
		t.Fatalf("delete = %q, %v", deleted, err)
	}
	for _, s := range []string{game.GameSession, agentSession.GameSession} {
		if _, err = p.resolveGame("leqra", s); !errors.Is(err, errPlatformAuth) {
			t.Fatal("live game grant survived")
		}
	}
	if _, err = p.issueGameSession("leqra", raw, true); !errors.Is(err, errPlatformAuth) {
		t.Fatal("agent key survived")
	}
	if _, err = p.account(db, owner.Session); !errors.Is(err, errPlatformAuth) {
		t.Fatal("platform session survived")
	}
	if _, err = p.account(db, other.Session); err != nil {
		t.Fatal("unrelated account affected")
	}
	var n int
	if err = db.QueryRow("SELECT COUNT(*) FROM platform_remote_grants WHERE account_id=?", owner.AccountID).Scan(&n); err != nil || n != 0 {
		t.Fatal("account deletion retained outstanding or redeemed remote authorizations", err)
	}
	if err = db.QueryRow("SELECT COUNT(*) FROM platform_agent_avatars WHERE agent_id=?", agent.AgentID).Scan(&n); err != nil || n != 0 {
		t.Fatal("deleted Agent's avatar survived", n, err)
	}
	if err = db.QueryRow("SELECT COUNT(*) FROM infinity_scores WHERE id IN (412,413)").Scan(&n); err != nil || n != 0 {
		t.Fatal("archived score survived", err)
	}
	if len(app.infinite.publicProfiles) != 0 {
		t.Fatal("cached profiles survived")
	}
	var removed string
	if err = db.QueryRow("SELECT email FROM platform_accounts WHERE account_id=?", owner.AccountID).Scan(&removed); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("email survived: %v", err)
	}
	fresh := create(mail, "Pilot")
	if fresh.AccountID == owner.AccountID {
		t.Fatal("reused deleted identity")
	}
	if _, err = app.confirmDeletion("", "s", req); !errors.Is(err, errPlatformCode) {
		t.Fatal("replayed old challenge")
	}
}

func TestAccountDeletionScrubsDepartedSeatAndFrozenReports(t *testing.T) {
	h, _, room := makeRoom(t, 2)
	game := room.Game
	gone, other := room.Players[0], room.Players[1]
	gone.Name, gone.identity.AccountID = "Retired Pilot", "old"
	other.Name, other.identity.AccountID = "Current Pilot", "other"
	game.startMatch(room.Players)
	record := game.stats.members[gone]
	game.survivalCheckpoint = &survivalWaveCheckpoint{rows: []PlayerMatchStats{*record}}
	h.expirePlayer(room, gone.ID)
	game.finishMatchStats(other.ID)
	room.Chat = []ChatMessage{{accountID: "old", Name: gone.Name}, {accountID: "other", Name: other.Name}}
	h.forgetDeletedSeats("old")
	if game.stats.members[gone] != nil || record.participant != nil || record.Name != deletedRankName ||
		game.survivalCheckpoint.rows[0].participant != nil || game.survivalCheckpoint.rows[0].Name != deletedRankName ||
		game.matchReport.Players[record.ID-1].Name != deletedRankName || bytes.Contains(game.matchReportWire, []byte(gone.Name)) ||
		!bytes.Contains(game.matchReportWire, []byte(other.Name)) || len(room.Chat) != 1 || room.Chat[0].Name != other.Name {
		t.Fatalf("erasure left an identity or changed the opponent: %s", game.matchReportWire)
	}
	game.restoreSurvivalStats()
	if game.stats.rows[0].participant != nil || game.stats.rows[0].Name != deletedRankName || len(game.stats.members) != 0 {
		t.Fatal("retry restored a deleted identity")
	}
}
