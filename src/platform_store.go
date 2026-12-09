package main

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"sync"
	"time"
)

type platformError struct {
	status        int
	code, message string
}

func (e *platformError) Error() string { return e.message }

var (
	errPlatformAuth       = &platformError{401, "unauthorized", "登录已失效，请重新登录。"}
	errPlatformRequest    = &platformError{400, "invalid_request", "请求参数无效。"}
	errPlatformCode       = &platformError{400, "invalid_code", "验证码无效或已过期。"}
	errPlatformRate       = &platformError{429, "rate_limited", "请求过于频繁，请稍后重试。"}
	errPlatformName       = &platformError{409, "callsign_taken", "该游戏昵称已被使用，请选择其他游戏昵称。"}
	errPlatformIncomplete = &platformError{409, "callsign_required", "请先设置游戏昵称完成注册。"}
	errPlatformBound      = &platformError{409, "already_bound", "该账号已绑定 Agent。"}
	errPlatformNoAgent    = &platformError{404, "agent_not_found", "请先绑定 Agent。"}
	errPlatformMail       = &platformError{503, "mail_unavailable", "验证码暂时无法发送，请稍后重试。"}
)

type codeSender func(email, code string, deletion bool) error

type platformStore struct {
	db            *sql.DB
	send          codeSender
	host          *platformHost
	now           func() time.Time
	secret        []byte
	signingKey    *ecdsa.PrivateKey
	publicKey     string
	avatarUploads chan struct{}
	avatarReads   chan struct{}
	mu            sync.RWMutex // Orders cached decisions with revocation and renaming.
	resolved      map[string]gameIdentity
}

const platformSchema = `
CREATE TABLE platform_secrets (id INTEGER PRIMARY KEY CHECK(id=1), hmac_key BLOB NOT NULL, signing_key BLOB NOT NULL);
CREATE TABLE platform_accounts (account_id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, callsign TEXT NOT NULL DEFAULT '', canonical_name TEXT UNIQUE);
CREATE TABLE platform_codes (email TEXT PRIMARY KEY, digest BLOB NOT NULL, expires_at INTEGER NOT NULL);
CREATE INDEX platform_codes_expiry ON platform_codes(expires_at);
CREATE TABLE platform_rate_limits (bucket TEXT PRIMARY KEY, attempts INTEGER NOT NULL, expires_at INTEGER NOT NULL);
CREATE INDEX platform_limits_expiry ON platform_rate_limits(expires_at);
CREATE TABLE platform_sessions (digest TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES platform_accounts, expires_at INTEGER NOT NULL);
CREATE INDEX platform_sessions_expiry ON platform_sessions(expires_at);
CREATE TABLE platform_agents (agent_id TEXT PRIMARY KEY, account_id TEXT NOT NULL UNIQUE REFERENCES platform_accounts, display_name TEXT NOT NULL);
CREATE TABLE platform_agent_keys (key_id TEXT PRIMARY KEY, agent_id TEXT NOT NULL REFERENCES platform_agents, digest TEXT NOT NULL UNIQUE, label TEXT NOT NULL, issued_at INTEGER NOT NULL, revoked_at INTEGER NOT NULL DEFAULT 0);
CREATE INDEX platform_keys_by_agent ON platform_agent_keys(agent_id);
CREATE TABLE platform_registrations (digest TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES platform_accounts, expires_at INTEGER NOT NULL, used_key_id TEXT REFERENCES platform_agent_keys);
CREATE TABLE platform_game_sessions (digest TEXT PRIMARY KEY, game_id TEXT NOT NULL, account_id TEXT NOT NULL REFERENCES platform_accounts,
	login_digest TEXT REFERENCES platform_sessions ON DELETE CASCADE, key_id TEXT REFERENCES platform_agent_keys,
	expires_at INTEGER NOT NULL, CHECK((login_digest IS NULL) <> (key_id IS NULL)));
CREATE INDEX platform_game_sessions_expiry ON platform_game_sessions(expires_at);
CREATE INDEX platform_game_sessions_parent ON platform_game_sessions(login_digest);
`

func openPlatformStore(db *sql.DB, sender codeSender) (*platformStore, error) {
	tx, err := db.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	if _, err = tx.Exec("CREATE TABLE IF NOT EXISTS platform_schema(version INTEGER PRIMARY KEY)"); err != nil {
		return nil, err
	}
	var version int
	if err = tx.QueryRow("SELECT COALESCE(MAX(version),0) FROM platform_schema").Scan(&version); err != nil {
		return nil, err
	}
	if version > 1 {
		return nil, fmt.Errorf("unsupported platform schema %d", version)
	}
	if version == 0 {
		if _, err = tx.Exec(platformSchema); err != nil {
			return nil, err
		}
		secret := make([]byte, 32)
		if _, err = rand.Read(secret); err != nil {
			return nil, err
		}
		signer, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
		if err != nil {
			return nil, err
		}
		der, err := x509.MarshalECPrivateKey(signer)
		if err != nil {
			return nil, err
		}
		if _, err = tx.Exec("INSERT INTO platform_secrets VALUES(1,?,?)", secret, der); err != nil {
			return nil, err
		}
		if _, err = tx.Exec("INSERT INTO platform_schema VALUES(1)"); err != nil {
			return nil, err
		}
	}
	// This extension is compatible with v1 servers, including their account
	// deletion path. Create it for existing databases without blocking rollback.
	if _, err = tx.Exec(`CREATE TABLE IF NOT EXISTS platform_agent_avatars (
		agent_id TEXT PRIMARY KEY REFERENCES platform_agents(agent_id) ON DELETE CASCADE,
		digest TEXT NOT NULL, png BLOB NOT NULL)`); err != nil {
		return nil, err
	}
	if _, err = tx.Exec(`CREATE TABLE IF NOT EXISTS platform_remote_grants (
		digest TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES platform_accounts ON DELETE CASCADE,
		label TEXT NOT NULL, expires_at INTEGER NOT NULL,
		used_key_id TEXT REFERENCES platform_agent_keys ON DELETE CASCADE);
		CREATE INDEX IF NOT EXISTS platform_remote_grants_expiry ON platform_remote_grants(expires_at);
		CREATE UNIQUE INDEX IF NOT EXISTS platform_remote_grants_pending ON platform_remote_grants(account_id) WHERE used_key_id IS NULL`); err != nil {
		return nil, err
	}
	p := &platformStore{db: db, send: sender, now: time.Now, resolved: make(map[string]gameIdentity),
		avatarUploads: make(chan struct{}, 2), avatarReads: make(chan struct{}, 128)}
	var der []byte
	if err = tx.QueryRow("SELECT hmac_key,signing_key FROM platform_secrets WHERE id=1").Scan(&p.secret, &der); err != nil {
		return nil, err
	}
	if len(p.secret) != 32 {
		return nil, errors.New("invalid platform HMAC key")
	}
	p.signingKey, err = x509.ParseECPrivateKey(der)
	if err != nil {
		return nil, err
	}
	if p.signingKey.Curve != elliptic.P256() {
		return nil, errors.New("invalid platform signing key")
	}
	publicDER, err := x509.MarshalPKIXPublicKey(&p.signingKey.PublicKey)
	if err != nil {
		return nil, err
	}
	p.publicKey = base64.RawURLEncoding.EncodeToString(publicDER)
	return p, tx.Commit()
}
func platformDigest(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}
func validPlatformToken(token string) bool {
	if len(token) != 43 {
		return false
	}
	decoded, err := base64.RawURLEncoding.Strict().DecodeString(token)
	return err == nil && len(decoded) == 32
}
func (p *platformStore) mac(context, data string) []byte {
	mac := hmac.New(sha256.New, p.secret)
	mac.Write([]byte(context + "\x00" + data))
	return mac.Sum(nil)
}

// The legacy Infinity score index accepts this server-internal token format.
// Its HMAC namespace separates it from every external bearer credential.
func (p *platformStore) seatToken(id gameIdentity) string {
	return "p_" + base64.RawURLEncoding.EncodeToString(p.mac("infinity", id.GameID+"\x00"+id.ParticipantID))
}
