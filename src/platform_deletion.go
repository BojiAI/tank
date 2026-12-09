package main

import (
	"database/sql"
	"errors"
	"net/http"
	"strings"
)

type deletionRequest struct {
	Email        string `json:"email"`
	Code         string `json:"code"`
	Confirmation string `json:"confirmation"`
}

type deletionAccount struct {
	id, email, agent string
}

// A browser may start from the public deletion page; a signed-in client binds the request to its seat.
func (p *platformStore) deletionAccount(q platformQuerier, token, email string) (a deletionAccount, err error) {
	if token != "" {
		session, err := p.account(q, token)
		if err != nil {
			return a, err
		}
		err = q.QueryRow("SELECT account_id,email FROM platform_accounts WHERE account_id=?", session.AccountID).Scan(&a.id, &a.email)
		if err == nil && email != "" && !strings.EqualFold(strings.TrimSpace(email), a.email) {
			return a, errPlatformRequest
		}
		return a, err
	}
	a.email, err = normalizedEmail(email)
	if err != nil {
		return a, err
	}
	err = q.QueryRow("SELECT account_id FROM platform_accounts WHERE email=?", a.email).Scan(&a.id)
	if errors.Is(err, sql.ErrNoRows) {
		err = nil
	}
	return
}

func (p *platformStore) requestDeletionCode(token, email, source string) error {
	a, err := p.deletionAccount(p.db, token, email)
	if err != nil {
		return err
	}
	if a.email == hostAccountEmail {
		return &platformError{403, "managed_account", "房主账号由服务器管理。"}
	}
	if err = p.limitCode("send-delete", a.email, source, 3, 30); err != nil {
		return err
	}
	if p.send == nil {
		return errPlatformMail
	}
	// Return the same acknowledgement for an unregistered address, without creating an account.
	if a.id == "" {
		return nil
	}
	return p.deliverCode(a.email, "/delete/"+a.id, true)
}

func (a *App) confirmDeletion(token, source string, req deletionRequest) (string, error) {
	p := a.platform
	if req.Confirmation != "DELETE" || len(req.Code) != 6 || strings.Trim(req.Code, "0123456789") != "" {
		return "", errPlatformRequest
	}
	target, err := p.deletionAccount(p.db, token, req.Email)
	if err != nil {
		return "", err
	}
	if err = p.limitCode("verify-delete", target.email, source, 10, 60); err != nil {
		return "", err
	}
	if target.id == "" {
		return "", errPlatformCode
	}

	// Both arena admissions and their authoritative commits finish before removing the identity.
	// Keep the established Infinity -> Hub -> platform lock order; no locks span mail delivery.
	s, h := a.infinite, a.hub
	s.mu.Lock()
	defer s.mu.Unlock()
	h.mu.Lock()
	err = p.deleteAccount(h, token, &target, req.Code)
	if err == nil {
		h.eraseRankedRoomsLocked(target.id, target.agent)
		for key, reservation := range s.reservations {
			if reservation.connection.observer != nil && key.seat.identity.AccountID == target.id {
				// Observers were already removed from their arena on disconnect.
				delete(s.reservations, key)
			}
		}
		for key := range s.publicPending {
			local := roomLocalController(key.room.room, key.seat)
			if key.seat.identity.AccountID == target.id || (local != nil && local.identity.AccountID == target.id) {
				s.dropPublicPending(key)
			}
		}
		h.forgetDeletedSeats(target.id)
	}
	h.mu.Unlock()
	if err != nil {
		return "", err
	}
	s.forgetDeletedParticipants(target)
	return target.id, nil
}

func (p *platformStore) deleteAccount(h *Hub, token string, target *deletionAccount, code string) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	tx, err := p.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	current, err := p.deletionAccount(tx, token, target.email)
	if err != nil {
		return err
	}
	if target.id != current.id {
		return errPlatformCode
	}
	if err = p.consumeCode(tx, "/delete/"+target.id, code, p.now()); err != nil {
		return err
	}
	err = tx.QueryRow("SELECT COALESCE((SELECT agent_id FROM platform_agents WHERE account_id=?),'')", target.id).Scan(&target.agent)
	if err != nil {
		return err
	}
	if err = h.settleDeletedRankedSeats(tx, target.id, p.now()); err != nil {
		return err
	}
	if err = deleteCompetitionAccount(tx, target.id, target.agent); err != nil {
		return err
	}
	for hash := range p.infinityHashes(*target) {
		if err = deleteInfinityProfile(tx, hash); err != nil {
			return err
		}
	}
	for _, statement := range []string{
		"DELETE FROM platform_registrations WHERE account_id=?",
		"DELETE FROM platform_game_sessions WHERE account_id=?",
		"DELETE FROM platform_agent_keys WHERE agent_id IN (SELECT agent_id FROM platform_agents WHERE account_id=?)",
		"DELETE FROM platform_agents WHERE account_id=?",
		"DELETE FROM platform_sessions WHERE account_id=?",
		"DELETE FROM platform_accounts WHERE account_id=?",
	} {
		if _, err = tx.Exec(statement, target.id); err != nil {
			return err
		}
	}
	if _, err = tx.Exec("DELETE FROM platform_codes WHERE email=?", target.email); err != nil {
		return err
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	clear(p.resolved)
	return nil
}

func (a *App) registerDeletionHTTP(mux *http.ServeMux, build string) {
	platformRoute(mux, a, "POST", "account/deletion-code", func(p *platformStore, r *http.Request, v codeRequest) (any, error) {
		return nil, p.requestDeletionCode(platformBearer(r), v.Email, a.requestSource(r))
	})
	platformRoute(mux, a, "POST", "account/delete", func(p *platformStore, r *http.Request, v deletionRequest) (any, error) {
		id, err := a.confirmDeletion(platformBearer(r), a.requestSource(r), v)
		return map[string]string{"account_id": id}, err
	})
	page, err := embeddedWeb.ReadFile("web/" + assetPath + "account-deletion.html")
	if err != nil {
		panic(err)
	}
	rendered := strings.NewReplacer("%ASSETS%", "/"+assetPath, "%BUILD%", build).Replace(string(page))
	mux.HandleFunc("GET /account/delete", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		_, _ = w.Write([]byte(rendered))
	})
}
