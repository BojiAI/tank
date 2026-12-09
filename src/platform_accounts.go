package main

import (
	"crypto/hmac"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"math/big"
	"net/mail"
	"strings"
	"time"
)

const (
	platformCodeTTL    = 10 * time.Minute
	platformSessionTTL = 30 * 24 * time.Hour
	gameSessionTTL     = 24 * time.Hour
	offlineGrantTTL    = 7 * 24 * time.Hour
)

type platformAccount struct {
	AccountID string `json:"account_id"`
	Callsign  string `json:"callsign"`
	Session   string `json:"session,omitempty"`
}

func normalizedEmail(input string) (string, error) {
	s := strings.ToLower(strings.TrimSpace(input))
	if s == "" || len(s) > 254 || strings.ContainsAny(s, "\r\n") {
		return "", errPlatformRequest
	}
	addr, err := mail.ParseAddress(s)
	if err != nil || addr.Name != "" || addr.Address != s {
		return "", errPlatformRequest
	}
	return s, nil
}

// Both scopes use the same transaction, so concurrent requests and restarts
// cannot reset a budget. The SMTP call is always outside this transaction.
func (p *platformStore) limitCode(action, email, source string, emailLimit, sourceLimit int) error {
	tx, err := p.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	now := p.now().Unix()
	if _, err = tx.Exec("DELETE FROM platform_rate_limits WHERE expires_at<=?", now); err != nil {
		return err
	}
	for _, budget := range []struct {
		scope, value string
		limit        int
	}{{"source", source, sourceLimit}, {"email", email, emailLimit}} {
		bucket := hex.EncodeToString(p.mac("rate-"+action+"-"+budget.scope, budget.value))
		result, err := tx.Exec(`INSERT INTO platform_rate_limits VALUES(?,1,?) ON CONFLICT(bucket) DO UPDATE SET attempts=attempts+1 WHERE attempts<?`, bucket, now+int64(platformCodeTTL/time.Second), budget.limit)
		if err != nil {
			return err
		}
		count, err := result.RowsAffected()
		if err != nil {
			return err
		}
		if count == 0 {
			return errPlatformRate
		}
	}
	return tx.Commit()
}

func (p *platformStore) requestCode(input, source string) error {
	if p.host != nil {
		return errRegistrationClosed
	}
	email, err := normalizedEmail(input)
	if err != nil {
		return err
	}
	if err = p.limitCode("send", email, source, 3, 30); err != nil {
		return err
	}
	return p.deliverCode(email, email, false)
}

// key binds the challenge to either a login email or a deletion-specific account ID.
func (p *platformStore) deliverCode(email, key string, deletion bool) error {
	if p.send == nil {
		return errPlatformMail
	}
	n, err := rand.Int(rand.Reader, big.NewInt(1000000))
	if err != nil {
		return err
	}
	code := fmt.Sprintf("%06d", n.Int64())
	digest := p.mac("email-code", key+"\x00"+code)
	now := p.now()
	if _, err = p.db.Exec("DELETE FROM platform_codes WHERE expires_at<=?", now.Unix()); err != nil {
		return err
	}
	if _, err = p.db.Exec(`INSERT INTO platform_codes VALUES(?,?,?) ON CONFLICT(email) DO UPDATE SET digest=excluded.digest,expires_at=excluded.expires_at`, key, digest, now.Add(platformCodeTTL).Unix()); err != nil {
		return err
	}
	if err = p.send(email, code, deletion); err != nil {
		if _, err = p.db.Exec("DELETE FROM platform_codes WHERE email=? AND digest=?", key, digest); err != nil {
			return err
		}
		return errPlatformMail
	}
	return nil
}

func (p *platformStore) verifyCode(input, code, source string) (a platformAccount, err error) {
	if p.host != nil {
		return a, errRegistrationClosed
	}
	email, err := normalizedEmail(input)
	if err != nil {
		return a, err
	}
	if err = p.limitCode("verify", email, source, 10, 60); err != nil {
		return a, err
	}
	if len(code) != 6 || strings.Trim(code, "0123456789") != "" {
		return a, errPlatformCode
	}
	tx, err := p.db.Begin()
	if err != nil {
		return a, err
	}
	defer tx.Rollback()
	now := p.now()
	if err = p.consumeCode(tx, email, code, now); err != nil {
		return a, err
	}
	id, err := randomString(16)
	if err != nil {
		return a, err
	}
	if _, err = tx.Exec("INSERT INTO platform_accounts(account_id,email) VALUES(?,?) ON CONFLICT(email) DO NOTHING", "u_"+id, email); err != nil {
		return a, err
	}
	if err = tx.QueryRow("SELECT account_id,callsign FROM platform_accounts WHERE email=?", email).Scan(&a.AccountID, &a.Callsign); err != nil {
		return a, err
	}
	return p.createLoginSession(tx, a, now)
}

func (p *platformStore) createLoginSession(tx *sql.Tx, a platformAccount, now time.Time) (platformAccount, error) {
	session, err := randomString(32)
	if err != nil {
		return a, err
	}
	a.Session = session
	if _, err = tx.Exec("DELETE FROM platform_sessions WHERE expires_at<=?", now.Unix()); err != nil {
		return a, err
	}
	if _, err = tx.Exec("INSERT INTO platform_sessions VALUES(?,?,?)", platformDigest(a.Session), a.AccountID, now.Add(platformSessionTTL).Unix()); err != nil {
		return a, err
	}
	return a, tx.Commit()
}

type platformQuerier interface{ QueryRow(string, ...any) *sql.Row }

func (p *platformStore) account(q platformQuerier, token string) (a platformAccount, err error) {
	if !validPlatformToken(token) {
		return a, errPlatformAuth
	}
	err = q.QueryRow(`SELECT a.account_id,a.callsign FROM platform_accounts a JOIN platform_sessions s USING(account_id) WHERE s.digest=? AND s.expires_at>?`, platformDigest(token), p.now().Unix()).Scan(&a.AccountID, &a.Callsign)
	if errors.Is(err, sql.ErrNoRows) || (err == nil && !p.permitsHuman(a.AccountID)) {
		err = errPlatformAuth
	}
	return
}
func validProfileName(name string) bool {
	return name != "" && name == cleanCallsign(name) && !reservedCallsign(name)
}
func (p *platformStore) setCallsign(token, name string) (a platformAccount, err error) {
	if !validProfileName(name) {
		return a, &platformError{400, "invalid_callsign", "请使用有效且非保留的游戏昵称。"}
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	tx, err := p.db.Begin()
	if err != nil {
		return a, err
	}
	defer tx.Rollback()
	a, err = p.account(tx, token)
	if err != nil {
		return a, err
	}
	result, err := tx.Exec("UPDATE OR IGNORE platform_accounts SET callsign=?,canonical_name=? WHERE account_id=?", name, canonicalCallsign(name), a.AccountID)
	if err != nil {
		return a, err
	}
	count, err := result.RowsAffected()
	if err != nil {
		return a, err
	}
	if count != 1 {
		return a, errPlatformName
	}
	if err = tx.Commit(); err != nil {
		return a, err
	}
	clear(p.resolved)
	a.Callsign = name
	return a, nil
}
func (p *platformStore) logout(token string) error {
	if !validPlatformToken(token) {
		return errPlatformAuth
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if _, err := p.db.Exec("DELETE FROM platform_sessions WHERE digest=?", platformDigest(token)); err != nil {
		return err
	}
	clear(p.resolved)
	return nil
}

func (p *platformStore) consumeCode(tx *sql.Tx, key, code string, now time.Time) error {
	var stored []byte
	err := tx.QueryRow("SELECT digest FROM platform_codes WHERE email=? AND expires_at>?", key, now.Unix()).Scan(&stored)
	if errors.Is(err, sql.ErrNoRows) {
		return errPlatformCode
	}
	if err != nil {
		return err
	}
	if !hmac.Equal(stored, p.mac("email-code", key+"\x00"+code)) {
		return errPlatformCode
	}
	if _, err = tx.Exec("DELETE FROM platform_codes WHERE email=?", key); err != nil {
		return err
	}
	return nil
}
