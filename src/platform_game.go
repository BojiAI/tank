package main

import (
	"crypto/ecdsa"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
)

// AccountID identifies the account managing this session. ParticipantID identifies
// the competitor for seats and standings: the human's account ID or the Agent's ID.
type gameIdentity struct {
	GameID        string `json:"game_id"`
	AccountID     string `json:"account_id"`
	ParticipantID string `json:"participant_id"`
	Kind          string `json:"kind"`
	DisplayName   string `json:"display_name"`
	AvatarURL     string `json:"avatar_url,omitempty"`
	SessionID     string `json:"-"`
	KeyID         string `json:"-"`
	ExpiresAt     int64  `json:"game_expires_at"`
}
type issuedGameSession struct {
	gameIdentity
	GameSession      string `json:"game_session"`
	OfflineGrant     string `json:"offline_grant,omitempty"`
	OfflinePublicKey string `json:"offline_public_key,omitempty"`
}
type offlineClaims struct {
	AccountID string `json:"account_id"`
	Callsign  string `json:"callsign"`
	GameID    string `json:"game_id"`
	ExpiresAt int64  `json:"expires_at"`
}

func (p *platformStore) signOffline(id gameIdentity) (string, error) {
	raw, err := json.Marshal(offlineClaims{id.AccountID, id.DisplayName, id.GameID, p.now().Add(offlineGrantTTL).Unix()})
	if err != nil {
		return "", err
	}
	encoded := base64.RawURLEncoding.EncodeToString(raw)
	hash := sha256.Sum256([]byte(encoded))
	r, s, err := ecdsa.Sign(rand.Reader, p.signingKey, hash[:])
	if err != nil {
		return "", err
	}
	signature := make([]byte, 64)
	r.FillBytes(signature[:32])
	s.FillBytes(signature[32:])
	return encoded + "." + base64.RawURLEncoding.EncodeToString(signature), nil
}
func (p *platformStore) issueGameSession(game, token string, agent bool) (session issuedGameSession, err error) {
	if game != "leqra" {
		return session, &platformError{400, "unknown_game", "该游戏尚未接入平台。"}
	}
	if !validPlatformToken(token) {
		return session, errPlatformAuth
	}
	tx, err := p.db.Begin()
	if err != nil {
		return session, err
	}
	defer tx.Rollback()
	now := p.now()
	session.GameID = game
	session.ExpiresAt = now.Add(gameSessionTTL).Unix()
	var loginDigest, keyID any
	if agent {
		session.Kind = "agent"
		var digest string
		err = tx.QueryRow(`SELECT a.account_id,a.agent_id,a.display_name,k.key_id,COALESCE(v.digest,'')
			FROM platform_agent_keys k JOIN platform_agents a USING(agent_id)
			LEFT JOIN platform_agent_avatars v USING(agent_id) WHERE k.digest=? AND revoked_at=0`,
			platformDigest(token)).Scan(&session.AccountID, &session.ParticipantID, &session.DisplayName, &session.KeyID, &digest)
		if errors.Is(err, sql.ErrNoRows) {
			return session, errPlatformAuth
		}
		if err != nil {
			return session, err
		}
		keyID = session.KeyID
		session.AvatarURL = agentAvatarURL(session.ParticipantID, digest)
	} else {
		session.Kind = "human"
		var parentExpiry int64
		err = tx.QueryRow(`SELECT account_id,callsign,expires_at FROM platform_sessions JOIN platform_accounts USING(account_id) WHERE digest=? AND expires_at>?`, platformDigest(token), now.Unix()).Scan(&session.AccountID, &session.DisplayName, &parentExpiry)
		if errors.Is(err, sql.ErrNoRows) || (err == nil && !p.permitsHuman(session.AccountID)) {
			return session, errPlatformAuth
		}
		if err != nil {
			return session, err
		}
		if session.DisplayName == "" {
			return session, errPlatformIncomplete
		}
		session.ParticipantID = session.AccountID
		session.ExpiresAt = min(session.ExpiresAt, parentExpiry)
		loginDigest = platformDigest(token)
		if session.OfflineGrant, err = p.signOffline(session.gameIdentity); err != nil {
			return session, err
		}
		session.OfflinePublicKey = p.publicKey
	}
	if session.GameSession, err = randomString(32); err != nil {
		return session, err
	}
	session.SessionID = platformDigest(session.GameSession)
	if _, err = tx.Exec("DELETE FROM platform_game_sessions WHERE expires_at<=?", now.Unix()); err != nil {
		return session, err
	}
	if _, err = tx.Exec("INSERT INTO platform_game_sessions VALUES(?,?,?,?,?,?)", session.SessionID, game, session.AccountID, loginDigest, keyID, session.ExpiresAt); err != nil {
		return session, err
	}
	return session, tx.Commit()
}

func (p *platformStore) resolveGame(game, token string) (id gameIdentity, err error) {
	if !validPlatformToken(token) {
		return id, errPlatformAuth
	}
	digest := platformDigest(token)
	now := p.now().Unix()
	p.mu.RLock()
	cached, found := p.resolved[digest]
	p.mu.RUnlock()
	if found {
		if cached.GameID != game || now >= cached.ExpiresAt {
			return id, errPlatformAuth
		}
		return cached, nil
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	var avatarDigest string
	err = p.db.QueryRow(`SELECT g.game_id,g.account_id,COALESCE(a.agent_id,u.account_id),
		CASE WHEN k.key_id IS NULL THEN 'human' ELSE 'agent' END,
		COALESCE(a.display_name,u.callsign),COALESCE(k.key_id,''),g.expires_at,COALESCE(v.digest,'')
		FROM platform_game_sessions g JOIN platform_accounts u ON u.account_id=g.account_id
		LEFT JOIN platform_sessions s ON s.digest=g.login_digest
		LEFT JOIN platform_agent_keys k ON k.key_id=g.key_id
		LEFT JOIN platform_agents a ON a.agent_id=k.agent_id
		LEFT JOIN platform_agent_avatars v ON v.agent_id=a.agent_id
		WHERE g.digest=? AND g.game_id=? AND g.expires_at>? AND (s.expires_at>? OR k.revoked_at=0)`, digest, game, now, now).Scan(&id.GameID, &id.AccountID, &id.ParticipantID, &id.Kind, &id.DisplayName, &id.KeyID, &id.ExpiresAt, &avatarDigest)
	if errors.Is(err, sql.ErrNoRows) || (err == nil && id.Kind == "human" && !p.permitsHuman(id.AccountID)) {
		return id, errPlatformAuth
	}
	if err != nil {
		return id, err
	}
	id.SessionID = digest
	id.AvatarURL = agentAvatarURL(id.ParticipantID, avatarDigest)
	if len(p.resolved) >= 8192 {
		clear(p.resolved)
	}
	p.resolved[digest] = id
	return id, nil
}
