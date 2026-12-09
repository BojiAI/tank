package main

import (
	"crypto/hmac"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
)

// This internal identifier cannot pass normalizedEmail, including when the
// deployment subsequently opens email registration.
const hostAccountEmail = "/local/host"

var errRegistrationClosed = &platformError{403, "registration_closed", "本服暂未开放邮箱注册，请凭房间邀请游玩。"}

type platformHost struct {
	accountID string
	keyDigest []byte
}

func (p *platformStore) accessMode() string {
	if p != nil && p.host != nil {
		return "host-only"
	}
	return "email"
}

func (p *platformStore) permitsHuman(id string) bool {
	return p == nil || p.host == nil || p.host.accountID == id
}

func (p *platformStore) permitsRoomHost(id gameIdentity) bool {
	return p == nil || p.host == nil || (id.Kind == "human" && id.AccountID == p.host.accountID)
}

// Configured once at startup before serving. Only the high-entropy key's
// SHA-256 verifier is installed on the server.
func (p *platformStore) configureAccess(mode, digest string) error {
	switch mode {
	case "", "email":
		if digest != "" {
			return errors.New("LEQRA_HOST_KEY_SHA256 requires LEQRA_ACCESS_MODE=host-only")
		}
		return nil
	case "host-only":
	default:
		return errors.New("LEQRA_ACCESS_MODE must be email or host-only")
	}
	hash, err := hex.DecodeString(digest)
	if err != nil || len(hash) != sha256.Size {
		return errors.New("host-only mode requires a SHA-256 hex digest in LEQRA_HOST_KEY_SHA256")
	}
	tx, err := p.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err = tx.Exec(`CREATE TABLE IF NOT EXISTS platform_host_access (
		account_id TEXT PRIMARY KEY REFERENCES platform_accounts(account_id) ON DELETE CASCADE,
		key_digest BLOB NOT NULL)`); err != nil {
		return err
	}
	host := &platformHost{keyDigest: hash}
	var previous []byte
	err = tx.QueryRow(`SELECT a.account_id,h.key_digest FROM platform_accounts a
		JOIN platform_host_access h USING(account_id) WHERE email=?`, hostAccountEmail).Scan(&host.accountID, &previous)
	if errors.Is(err, sql.ErrNoRows) {
		id, err := randomString(16)
		if err != nil {
			return err
		}
		host.accountID = "u_" + id
		name := "BOJI 房主"
		var taken bool
		if err = tx.QueryRow("SELECT EXISTS(SELECT 1 FROM platform_accounts WHERE canonical_name=?)", canonicalCallsign(name)).Scan(&taken); err != nil {
			return err
		}
		if taken {
			name += "-" + id[:6]
		}
		if _, err = tx.Exec("INSERT INTO platform_accounts(account_id,email,callsign,canonical_name) VALUES(?,?,?,?)", host.accountID, hostAccountEmail, name, canonicalCallsign(name)); err != nil {
			return err
		}
	} else if err != nil {
		return err
	}
	if !hmac.Equal(previous, hash) {
		// Rotating the login key also invalidates its old browser/game sessions.
		if _, err = tx.Exec("DELETE FROM platform_sessions WHERE account_id=?", host.accountID); err != nil {
			return err
		}
		if _, err = tx.Exec("INSERT INTO platform_host_access VALUES(?,?) ON CONFLICT(account_id) DO UPDATE SET key_digest=excluded.key_digest", host.accountID, hash); err != nil {
			return err
		}
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	p.host = host
	return nil
}

func (p *platformStore) loginHost(key string) (a platformAccount, err error) {
	hash := sha256.Sum256([]byte(key))
	if p.host == nil || !hmac.Equal(hash[:], p.host.keyDigest) || !validPlatformToken(key) {
		return a, errPlatformAuth
	}
	tx, err := p.db.Begin()
	if err != nil {
		return a, err
	}
	defer tx.Rollback()
	a.AccountID = p.host.accountID
	if err = tx.QueryRow("SELECT callsign FROM platform_accounts WHERE account_id=?", a.AccountID).Scan(&a.Callsign); err != nil {
		return a, err
	}
	return p.createLoginSession(tx, a, p.now())
}
