package main

import (
	"path/filepath"
	"strings"
	"testing"
)

func TestRemoteGrantBindsOnceAndCanBeRevoked(t *testing.T) {
	path := filepath.Join(t.TempDir(), "server.sqlite")
	f := newPlatformFixture(t, path)
	owner := f.signIn(t, "pilot@example.test", "Pilot")
	grant, err := f.authorizeRemoteAgent(owner.Session, "Studio")
	if err != nil {
		t.Fatal(err)
	}
	key, err := randomString(32)
	if err != nil {
		t.Fatal(err)
	}
	digest := platformDigest(key)
	if _, err = f.registerAgent(grant.Code, digest); err != errPlatformAuth {
		t.Fatal("remote grant accepted as an initial-registration code")
	}
	if _, err = f.exchangeRemoteGrant(grant.Code, platformDigest(grant.Code)); err != errPlatformRequest {
		t.Fatal("copied authorization code could itself become a persistent credential")
	}
	type result struct {
		remoteAgentAccess
		err error
	}
	replies := make(chan result, 5)
	for range cap(replies) {
		go func() {
			access, err := f.exchangeRemoteGrant(grant.Code, digest)
			replies <- result{access, err}
		}()
	}
	var access remoteAgentAccess
	for range cap(replies) {
		reply := <-replies
		if reply.err != nil || !reply.Bound || reply.KeyID == "" || access.Bound && access != reply.remoteAgentAccess {
			t.Fatalf("different outcomes for concurrent retries: %v", reply.err)
		}
		access = reply.remoteAgentAccess
	}
	if _, err = f.exchangeRemoteGrant(grant.Code, platformDigest("different client")); err != errPlatformAuth {
		t.Fatal("redeemed grant issued another key")
	}
	if err = f.db.Close(); err != nil {
		t.Fatal(err)
	}
	f = newPlatformFixture(t, path)
	if again, err := f.exchangeRemoteGrant(grant.Code, digest); err != nil || again != access {
		t.Fatal("could not retry redemption after server restart", err)
	}
	info, err := f.agentInfo(owner.Session)
	if err != nil || info.AgentID != access.AgentID || len(info.Keys) != 1 || info.Keys[0].Label != "Studio" {
		t.Fatal("owner key list or permanent identity is incorrect", err)
	}
	if _, err = f.authorizeRemoteAgent(key, ""); err != errPlatformAuth {
		t.Fatal("an Agent key approved another client")
	}
	if err = f.revokeKey(owner.Session, access.KeyID); err != nil {
		t.Fatal(err)
	}
	if _, err = f.exchangeRemoteGrant(grant.Code, digest); err != errPlatformAuth {
		t.Fatal("grant retry acknowledged a revoked key")
	}
	if _, err = f.issueGameSession("leqra", key, true); err != errPlatformAuth {
		t.Fatal("revoked harness received a game session")
	}
}

func TestRemoteGrantUsesExistingIdentityAndExpiresIndependently(t *testing.T) {
	f := newPlatformFixture(t, filepath.Join(t.TempDir(), "server.sqlite"))
	owner := f.signIn(t, "pilot@example.test", "Pilot")
	agent, originalKey := f.bindAgent(t, owner)
	if _, err := f.authorizeRemoteAgent(owner.Session, strings.Repeat("x", 65)); err != errPlatformRequest {
		t.Fatal("invalid harness label was accepted")
	}
	authorize := func() remoteAgentGrant {
		t.Helper()
		grant, err := f.authorizeRemoteAgent(owner.Session, "")
		if err != nil {
			t.Fatal(err)
		}
		return grant
	}
	first, second := authorize(), authorize()
	key, err := randomString(32)
	if err != nil {
		t.Fatal(err)
	}
	digest := platformDigest(key)
	if _, err = f.exchangeRemoteGrant(first.Code, digest); err != errPlatformAuth {
		t.Fatal("superseded grant remained valid")
	}
	// A duplicate digest is rolled back, leaving the instruction usable.
	if _, err = f.exchangeRemoteGrant(second.Code, platformDigest(originalKey)); err != errPlatformRequest {
		t.Fatal("duplicate permanent key accepted")
	}
	access, err := f.exchangeRemoteGrant(second.Code, digest)
	if err != nil || access.platformAgent != agent {
		t.Fatal("adding a remote client changed the bound identity", err)
	}
	unused := authorize()
	f.clock = f.clock.Add(platformCodeTTL)
	if _, err = f.exchangeRemoteGrant(unused.Code, digest); err != errPlatformAuth {
		t.Fatal("expired grant was accepted")
	}
	for _, k := range []string{key, originalKey} {
		s, err := f.issueGameSession("leqra", k, true)
		if err != nil || s.ParticipantID != agent.AgentID {
			t.Fatal("grant expiry broke an established credential", err)
		}
	}
}
