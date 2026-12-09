package main

import (
	"encoding/json"
	"errors"
	"io"
	"log"
	"mime"
	"net/http"
	"strings"
	"time"
)

type codeRequest struct {
	Email string `json:"email"`
}
type codeVerification struct {
	Email string `json:"email"`
	Code  string `json:"code"`
}
type gameRequest struct {
	GameID string `json:"game_id"`
}
type agentRegistrationRequest struct {
	RegistrationCode string `json:"registration_code"`
	KeyDigest        string `json:"key_digest"`
}
type agentLoginRequest struct {
	Key    string `json:"key"`
	GameID string `json:"game_id"`
}
type agentProfileRequest struct {
	Nickname     *string `json:"nickname"`
	AvatarBase64 *string `json:"avatar_base64"`
}

func platformBearer(r *http.Request) string {
	kind, token, _ := strings.Cut(r.Header.Get("Authorization"), " ")
	if !strings.EqualFold(kind, "Bearer") {
		return ""
	}
	return token
}

func platformRoute[T any](mux *http.ServeMux, a *App, method, route string, run func(*platformStore, *http.Request, T) (any, error)) {
	platformRouteWithLimit(mux, a, method, route, 4096, run)
}

func platformRouteWithLimit[T any](mux *http.ServeMux, a *App, method, route string, bodyLimit int64, run func(*platformStore, *http.Request, T) (any, error)) {
	mux.HandleFunc(method+" /api/platform/"+route, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("Cross-Origin-Resource-Policy", "same-origin")
		if a.platform == nil {
			accountError(w, 503, "unavailable", "账号服务尚未就绪。")
			return
		}
		// Native/MCP clients authenticate with an explicit bearer. A browser
		// sending an Origin must satisfy the same allowlist as room sockets.
		if r.Header.Get("Origin") != "" && !validOrigin(r, a.origins) {
			accountError(w, 403, "origin_not_allowed", "Origin not allowed.")
			return
		}
		source := a.requestSource(r)
		if !a.reserve(source, time.Now()) {
			accountError(w, 429, errPlatformRate.code, errPlatformRate.message)
			return
		}
		defer a.release(source)
		var req T
		if method == http.MethodPost {
			media, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
			if err != nil || media != "application/json" {
				accountError(w, 415, "bad_content_type", "Use application/json.")
				return
			}
			decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, bodyLimit))
			decoder.DisallowUnknownFields()
			if decoder.Decode(&req) != nil || decoder.Decode(new(any)) != io.EOF {
				accountError(w, 400, errPlatformRequest.code, errPlatformRequest.message)
				return
			}
		}
		data, err := run(a.platform, r, req)
		if err != nil {
			var pe *platformError
			if errors.As(err, &pe) {
				accountError(w, pe.status, pe.code, pe.message)
				return
			}
			log.Printf("platform %s: %v", route, err)
			accountError(w, 503, "unavailable", "账号服务暂时不可用。")
			return
		}
		if data == nil {
			data = map[string]bool{"ok": true}
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(data)
	})
}

func (a *App) registerPlatformHTTP(mux *http.ServeMux) {
	a.registerScriptLibrary(mux)
	platformRoute(mux, a, "POST", "host/login", func(p *platformStore, _ *http.Request, v struct {
		Key string `json:"key"`
	}) (any, error) {
		return p.loginHost(v.Key)
	})
	platformRoute(mux, a, "POST", "code/request", func(p *platformStore, r *http.Request, v codeRequest) (any, error) {
		return nil, p.requestCode(v.Email, a.requestSource(r))
	})
	platformRoute(mux, a, "POST", "code/verify", func(p *platformStore, r *http.Request, v codeVerification) (any, error) {
		return p.verifyCode(v.Email, v.Code, a.requestSource(r))
	})
	platformRoute(mux, a, "GET", "me", func(p *platformStore, r *http.Request, _ struct{}) (any, error) {
		return p.account(p.db, platformBearer(r))
	})
	platformRoute(mux, a, "POST", "callsign", func(p *platformStore, r *http.Request, v struct {
		Callsign string `json:"callsign"`
	}) (any, error) {
		return p.setCallsign(platformBearer(r), v.Callsign)
	})
	platformRoute(mux, a, "POST", "logout", func(p *platformStore, r *http.Request, _ struct{}) (any, error) {
		return nil, p.logout(platformBearer(r))
	})
	platformRoute(mux, a, "POST", "game-session", func(p *platformStore, r *http.Request, v gameRequest) (any, error) {
		return p.issueGameSession(v.GameID, platformBearer(r), false)
	})
	platformRoute(mux, a, "GET", "agent", func(p *platformStore, r *http.Request, _ struct{}) (any, error) {
		return p.agentInfo(platformBearer(r))
	})
	platformRoute(mux, a, "POST", "agent/nickname", func(p *platformStore, r *http.Request, v struct {
		Nickname string `json:"nickname"`
	}) (any, error) {
		return p.setAgentNickname(platformBearer(r), v.Nickname)
	})
	platformRouteWithLimit(mux, a, "POST", "agent/profile", maxAvatarRequestBytes, func(p *platformStore, r *http.Request, v agentProfileRequest) (any, error) {
		return p.updateAgentProfile(platformBearer(r), v, true)
	})
	mux.HandleFunc("GET /api/platform/agent/avatar/{agent_id}/{hash}", a.serveAgentAvatar)
	platformRoute(mux, a, "POST", "agent/code", func(p *platformStore, r *http.Request, _ struct{}) (any, error) {
		code, err := p.registrationCode(platformBearer(r))
		if err != nil {
			return nil, err
		}
		return struct {
			registrationCode
			Prompt string `json:"onboarding_prompt"`
		}{code, ownerRegistrationPrompt(code.Code)}, nil
	})
	platformRoute(mux, a, "POST", "agent/register", func(p *platformStore, r *http.Request, v agentRegistrationRequest) (any, error) {
		return p.registerAgent(v.RegistrationCode, v.KeyDigest)
	})
	platformRoute(mux, a, "POST", "agent/remote/authorize", func(p *platformStore, r *http.Request, v struct {
		Label string `json:"label"`
	}) (any, error) {
		grant, err := p.authorizeRemoteAgent(platformBearer(r), v.Label)
		if err != nil {
			return nil, err
		}
		return struct {
			remoteAgentGrant
			Prompt string `json:"onboarding_prompt"`
		}{grant, remoteAgentPrompt(grant.Code)}, nil
	})
	platformRoute(mux, a, "POST", "agent/remote/exchange", func(p *platformStore, _ *http.Request, v struct {
		Code      string `json:"code"`
		KeyDigest string `json:"key_digest"`
	}) (any, error) {
		return p.exchangeRemoteGrant(v.Code, v.KeyDigest)
	})
	platformRoute(mux, a, "POST", "agent/login", func(p *platformStore, r *http.Request, v agentLoginRequest) (any, error) {
		return p.issueGameSession(v.GameID, v.Key, true)
	})
	platformRoute(mux, a, "POST", "agent/keys", func(p *platformStore, r *http.Request, v struct {
		Label string `json:"label"`
	}) (any, error) {
		return p.issueKey(platformBearer(r), v.Label)
	})
	platformRoute(mux, a, "POST", "agent/revoke", func(p *platformStore, r *http.Request, v struct {
		KeyID string `json:"key_id"`
	}) (any, error) {
		return nil, p.revokeKey(platformBearer(r), v.KeyID)
	})
}
