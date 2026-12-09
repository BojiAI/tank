package main

import (
	"database/sql"
	"errors"
	"strings"
)

type remoteAgentGrant struct {
	Code      string `json:"authorization_code"`
	ExpiresAt int64  `json:"expires_at"`
}

type remoteAgentAccess struct {
	platformAgent
	KeyID string `json:"key_id"`
}

func (p *platformStore) authorizeRemoteAgent(token, label string) (remoteAgentGrant, error) {
	var grant remoteAgentGrant
	label = strings.TrimSpace(label)
	if label == "" {
		label = "远程 MCP"
	}
	if !validAgentKeyLabel(label) {
		return grant, errPlatformRequest
	}
	tx, err := p.db.Begin()
	if err != nil {
		return grant, err
	}
	defer tx.Rollback()
	owner, err := p.owner(tx, token)
	if err != nil {
		return grant, err
	}
	if grant.Code, err = randomString(32); err != nil {
		return grant, err
	}
	now := p.now()
	grant.ExpiresAt = now.Add(platformCodeTTL).Unix()
	// Each owner can replace an outstanding instruction. Redeemed grants stay
	// until expiry so their original client can recover a lost response.
	if _, err = tx.Exec("DELETE FROM platform_remote_grants WHERE expires_at<=? OR (account_id=? AND used_key_id IS NULL)", now.Unix(), owner.AccountID); err != nil {
		return grant, err
	}
	if _, err = tx.Exec("INSERT INTO platform_remote_grants(digest,account_id,label,expires_at) VALUES(?,?,?,?)", platformDigest(grant.Code), owner.AccountID, label, grant.ExpiresAt); err != nil {
		return grant, err
	}
	return grant, tx.Commit()
}

func (p *platformStore) exchangeRemoteGrant(code, digest string) (access remoteAgentAccess, err error) {
	digest, ok := canonicalAgentKeyDigest(digest)
	if !validPlatformToken(code) || !ok {
		return access, errPlatformRequest
	}
	tx, err := p.db.Begin()
	if err != nil {
		return access, err
	}
	defer tx.Rollback()
	now := p.now().Unix()
	grantDigest := platformDigest(code)
	if digest == grantDigest {
		return access, errPlatformRequest
	}
	var owner, label string
	err = tx.QueryRow("SELECT account_id,label,COALESCE(used_key_id,'') FROM platform_remote_grants WHERE digest=? AND expires_at>?", grantDigest, now).Scan(&owner, &label, &access.KeyID)
	if errors.Is(err, sql.ErrNoRows) || (err == nil && !p.permitsHuman(owner)) {
		return remoteAgentAccess{}, errPlatformAuth
	}
	if err != nil {
		return access, err
	}
	if access.KeyID != "" {
		access.platformAgent, err = readAgentProfile(tx.QueryRow(selectAgentProfile+`
			JOIN platform_agent_keys k ON k.agent_id=a.agent_id
			WHERE a.account_id=? AND k.key_id=? AND k.digest=? AND k.revoked_at=0`, owner, access.KeyID, digest))
		if errors.Is(err, sql.ErrNoRows) {
			return access, errPlatformAuth
		}
		return access, err
	}
	access.platformAgent, err = findBoundAgent(tx, owner)
	if err != nil {
		return access, err
	}
	if !access.Bound {
		if access.platformAgent, err = createBoundAgent(tx, owner); err != nil {
			return access, err
		}
	}
	if access.KeyID, err = addAgentKey(tx, access.AgentID, label, digest, now); err != nil {
		return access, err
	}
	if _, err = tx.Exec("UPDATE platform_remote_grants SET used_key_id=? WHERE digest=?", access.KeyID, grantDigest); err != nil {
		return access, err
	}
	return access, tx.Commit()
}
