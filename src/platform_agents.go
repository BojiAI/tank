package main

import (
	"database/sql"
	"encoding/hex"
	"errors"
	"strings"
	"unicode"
	"unicode/utf8"
)

type agentKeyInfo struct {
	KeyID     string `json:"key_id"`
	Label     string `json:"label"`
	IssuedAt  int64  `json:"issued_at"`
	RevokedAt int64  `json:"revoked_at"`
}
type platformAgent struct {
	AgentID     string `json:"agent_id"`
	DisplayName string `json:"display_name"`
	AvatarURL   string `json:"avatar_url,omitempty"`
	Bound       bool   `json:"bound"`
}
type ownerAgent struct {
	platformAgent
	Keys []agentKeyInfo `json:"keys"`
}
type registrationCode struct {
	Code      string `json:"registration_code"`
	ExpiresAt int64  `json:"expires_at"`
}
type issuedKey struct {
	KeyID string `json:"key_id"`
	Key   string `json:"key"`
}

func (p *platformStore) owner(q platformQuerier, token string) (platformAccount, error) {
	a, err := p.account(q, token)
	if err == nil && a.Callsign == "" {
		err = errPlatformIncomplete
	}
	return a, err
}

const selectAgentProfile = `SELECT a.agent_id,a.display_name,COALESCE(v.digest,'') FROM platform_agents a
	LEFT JOIN platform_agent_avatars v ON v.agent_id=a.agent_id `

func readAgentProfile(row *sql.Row) (a platformAgent, err error) {
	var digest string
	if err = row.Scan(&a.AgentID, &a.DisplayName, &digest); err == nil {
		a.AvatarURL = agentAvatarURL(a.AgentID, digest)
		a.Bound = true
	}
	return
}

func findBoundAgent(q platformQuerier, owner string) (platformAgent, error) {
	a, err := readAgentProfile(q.QueryRow(selectAgentProfile+"WHERE a.account_id=?", owner))
	if errors.Is(err, sql.ErrNoRows) {
		return a, nil
	}
	return a, err
}
func (p *platformStore) agentInfo(token string) (a ownerAgent, err error) {
	tx, err := p.db.Begin()
	if err != nil {
		return a, err
	}
	defer tx.Rollback()
	owner, err := p.owner(tx, token)
	if err != nil {
		return a, err
	}
	if a.platformAgent, err = findBoundAgent(tx, owner.AccountID); err != nil {
		return a, err
	}
	a.Keys = []agentKeyInfo{}
	if !a.Bound {
		return a, nil
	}
	rows, err := tx.Query("SELECT key_id,label,issued_at,revoked_at FROM platform_agent_keys WHERE agent_id=? ORDER BY issued_at,key_id", a.AgentID)
	if err != nil {
		return a, err
	}
	defer rows.Close()
	for rows.Next() {
		var k agentKeyInfo
		if err = rows.Scan(&k.KeyID, &k.Label, &k.IssuedAt, &k.RevokedAt); err != nil {
			return a, err
		}
		a.Keys = append(a.Keys, k)
	}
	return a, rows.Err()
}

func (p *platformStore) setAgentNickname(token, name string) (a platformAgent, err error) {
	return p.updateAgentProfile(token, agentProfileRequest{Nickname: &name}, false)
}

func (p *platformStore) editableAgent(q platformQuerier, token string, agentKey bool) (platformAgent, error) {
	if agentKey {
		if !validPlatformToken(token) {
			return platformAgent{}, errPlatformAuth
		}
		a, err := readAgentProfile(q.QueryRow(selectAgentProfile+
			"JOIN platform_agent_keys k ON k.agent_id=a.agent_id WHERE k.digest=? AND k.revoked_at=0", platformDigest(token)))
		if errors.Is(err, sql.ErrNoRows) {
			return a, errPlatformAuth
		}
		return a, err
	}
	owner, err := p.owner(q, token)
	if err != nil {
		return platformAgent{}, err
	}
	a, err := findBoundAgent(q, owner.AccountID)
	if err == nil && !a.Bound {
		return a, errPlatformNoAgent
	}
	return a, err
}

func (p *platformStore) updateAgentProfile(token string, patch agentProfileRequest, agentKey bool) (a platformAgent, err error) {
	if patch.Nickname == nil && patch.AvatarBase64 == nil {
		return a, errPlatformRequest
	}
	if patch.Nickname != nil && !validProfileName(*patch.Nickname) {
		return a, &platformError{400, "invalid_nickname", "昵称可使用文字、数字、句点（.）、#、空格、连字符和下划线，最多 16 个字符。请避开机器人保留名称。"}
	}
	var avatar agentAvatar
	if patch.AvatarBase64 != nil && *patch.AvatarBase64 != "" {
		// Only spend image decoding resources on an authenticated request.
		// Decode outside the transaction, then recheck the credential under lock.
		if _, err = p.editableAgent(p.db, token, agentKey); err != nil {
			return a, err
		}
		if avatar, err = p.decodeAgentAvatar(*patch.AvatarBase64); err != nil {
			return a, err
		}
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	tx, err := p.db.Begin()
	if err != nil {
		return a, err
	}
	defer tx.Rollback()
	if a, err = p.editableAgent(tx, token, agentKey); err != nil {
		return a, err
	}
	if patch.Nickname != nil && *patch.Nickname != a.DisplayName {
		a.DisplayName = *patch.Nickname
		if _, err = tx.Exec("UPDATE platform_agents SET display_name=? WHERE agent_id=?", a.DisplayName, a.AgentID); err != nil {
			return a, err
		}
	}
	if patch.AvatarBase64 != nil {
		if err = avatar.save(tx, a.AgentID); err != nil {
			return a, err
		}
		a.AvatarURL = agentAvatarURL(a.AgentID, avatar.digest)
	}
	if err = tx.Commit(); err != nil {
		return a, err
	}
	for digest, id := range p.resolved {
		if id.ParticipantID == a.AgentID {
			delete(p.resolved, digest)
		}
	}
	return a, nil
}

func (p *platformStore) registrationCode(token string) (c registrationCode, err error) {
	tx, err := p.db.Begin()
	if err != nil {
		return c, err
	}
	defer tx.Rollback()
	owner, err := p.owner(tx, token)
	if err != nil {
		return c, err
	}
	a, err := findBoundAgent(tx, owner.AccountID)
	if err != nil {
		return c, err
	}
	if a.Bound {
		return c, errPlatformBound
	}
	if c.Code, err = randomString(32); err != nil {
		return c, err
	}
	c.ExpiresAt = p.now().Add(platformCodeTTL).Unix()
	if _, err = tx.Exec("DELETE FROM platform_registrations WHERE used_key_id IS NULL AND (account_id=? OR expires_at<=?)", owner.AccountID, p.now().Unix()); err != nil {
		return c, err
	}
	if _, err = tx.Exec("INSERT INTO platform_registrations(digest,account_id,expires_at) VALUES(?,?,?)", platformDigest(c.Code), owner.AccountID, c.ExpiresAt); err != nil {
		return c, err
	}
	return c, tx.Commit()
}

func addAgentKey(tx *sql.Tx, agent, label, digest string, now int64) (string, error) {
	id, err := randomString(16)
	if err != nil {
		return "", err
	}
	id = "k_" + id
	result, err := tx.Exec("INSERT INTO platform_agent_keys VALUES(?,?,?,?,?,0) ON CONFLICT(digest) DO NOTHING", id, agent, digest, label, now)
	if err != nil {
		return "", err
	}
	n, err := result.RowsAffected()
	if err != nil {
		return "", err
	}
	if n == 0 {
		return "", errPlatformRequest
	}
	return id, nil
}

func createBoundAgent(tx *sql.Tx, owner string) (platformAgent, error) {
	id, err := randomString(16)
	if err != nil {
		return platformAgent{}, err
	}
	a := platformAgent{AgentID: "a_" + id, DisplayName: "Agent " + id[:9], Bound: true}
	_, err = tx.Exec("INSERT INTO platform_agents VALUES(?,?,?)", a.AgentID, owner, a.DisplayName)
	return a, err
}

func canonicalAgentKeyDigest(digest string) (string, bool) {
	d, err := hex.DecodeString(digest)
	return hex.EncodeToString(d), err == nil && len(d) == 32
}

func (p *platformStore) registerAgent(code, digest string) (a platformAgent, err error) {
	digest, ok := canonicalAgentKeyDigest(digest)
	if !validPlatformToken(code) || !ok {
		return a, errPlatformRequest
	}
	tx, err := p.db.Begin()
	if err != nil {
		return a, err
	}
	defer tx.Rollback()
	var owner, usedKey string
	var expiry int64
	err = tx.QueryRow("SELECT account_id,expires_at,COALESCE(used_key_id,'') FROM platform_registrations WHERE digest=?", platformDigest(code)).Scan(&owner, &expiry, &usedKey)
	if errors.Is(err, sql.ErrNoRows) || (err == nil && !p.permitsHuman(owner)) {
		return a, errPlatformAuth
	}
	if err != nil {
		return a, err
	}
	if usedKey != "" {
		a, err = readAgentProfile(tx.QueryRow(selectAgentProfile+`JOIN platform_agent_keys k ON k.agent_id=a.agent_id
			WHERE a.account_id=? AND k.key_id=? AND k.digest=?`, owner, usedKey, digest))
		if errors.Is(err, sql.ErrNoRows) {
			return a, errPlatformAuth
		}
		return a, err
	}
	if p.now().Unix() >= expiry {
		return a, errPlatformAuth
	}
	if a, err = findBoundAgent(tx, owner); err != nil {
		return a, err
	}
	if a.Bound {
		return a, errPlatformBound
	}
	if a, err = createBoundAgent(tx, owner); err != nil {
		return a, err
	}
	keyID, err := addAgentKey(tx, a.AgentID, "Initial harness", digest, p.now().Unix())
	if err != nil {
		return a, err
	}
	if _, err = tx.Exec("UPDATE platform_registrations SET used_key_id=? WHERE digest=?", keyID, platformDigest(code)); err != nil {
		return a, err
	}
	return a, tx.Commit()
}
func validAgentKeyLabel(label string) bool {
	return label != "" && utf8.RuneCountInString(label) <= 64 && strings.IndexFunc(label, unicode.IsControl) < 0
}

func (p *platformStore) issueKey(token, label string) (k issuedKey, err error) {
	label = strings.TrimSpace(label)
	if !validAgentKeyLabel(label) {
		return k, errPlatformRequest
	}
	tx, err := p.db.Begin()
	if err != nil {
		return k, err
	}
	defer tx.Rollback()
	owner, err := p.owner(tx, token)
	if err != nil {
		return k, err
	}
	a, err := findBoundAgent(tx, owner.AccountID)
	if err != nil {
		return k, err
	}
	if !a.Bound {
		return k, errPlatformNoAgent
	}
	if k.Key, err = randomString(32); err != nil {
		return k, err
	}
	k.KeyID, err = addAgentKey(tx, a.AgentID, label, platformDigest(k.Key), p.now().Unix())
	if err != nil {
		return k, err
	}
	return k, tx.Commit()
}
func (p *platformStore) revokeKey(token, keyID string) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	tx, err := p.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	owner, err := p.owner(tx, token)
	if err != nil {
		return err
	}
	result, err := tx.Exec(`UPDATE platform_agent_keys SET revoked_at=CASE WHEN revoked_at=0 THEN ? ELSE revoked_at END WHERE key_id=? AND agent_id IN (SELECT agent_id FROM platform_agents WHERE account_id=?)`, p.now().Unix(), keyID, owner.AccountID)
	if err != nil {
		return err
	}
	n, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if n == 0 {
		return &platformError{404, "key_not_found", "未找到登录密钥。"}
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	clear(p.resolved)
	return nil
}
