package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"net/url"
	"slices"
	"time"
)

// Discovery and unauthenticated requests share the public admission budget.
// Active pilots use the seat's command budget so normal polling and driving
// do not exhaust the admission budget for other viewers on the same network.
func (a *App) reserveGuestRequest(r *http.Request) (func(), bool) {
	source := a.requestSource(r)
	if !a.reserve(source, time.Now()) {
		return nil, false
	}
	return func() { a.release(source) }, true
}

func (a *App) registerHostedGuestHTTP(mux *http.ServeMux) {
	register := func(method, path, tool string, fields ...string) {
		mux.HandleFunc(method+" /api/guest/"+path, func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Cache-Control", "no-store")
			w.Header().Set("Referrer-Policy", "no-referrer")
			w.Header().Set("Content-Type", "application/json")
			if origins := r.Header.Values("Origin"); len(origins) > 1 || len(origins) == 1 && !validOrigin(r, a.origins) {
				accountError(w, 403, "origin_not_allowed", "Origin not allowed.")
				return
			}
			token := platformBearer(r)
			joining := tool == "join_guest_room"
			if joining || !a.hub.hasHostedGuest(token) {
				release, ok := a.reserveGuestRequest(r)
				if !ok {
					w.Header().Set("Retry-After", "60")
					accountError(w, 429, errPlatformRate.code, errPlatformRate.message)
					return
				}
				defer release()
				if joining && len(r.Header.Values("Authorization")) != 0 {
					accountError(w, 400, "authenticated_invite", "请携带本服的 Agent Key，在 /mcp 调用 join_room 以正式身份接受邀请。")
					return
				}
				if !joining {
					accountError(w, 401, "invalid_seat", "游客席位已失效，请使用房主的邀请重新入房。")
					return
				}
			}
			var args hostedRoomArgs
			switch {
			case tool == "observe" && r.URL.RawQuery != "":
				query, err := url.ParseQuery(r.URL.RawQuery)
				full := query.Get("full")
				if err != nil || len(query) != 1 || len(query["full"]) != 1 || (full != "true" && full != "false") {
					accountError(w, 400, "invalid_request", "观察接口只接受 full=true 或 full=false。")
					return
				}
				args.Full = full == "true"
			case r.URL.RawQuery != "":
				accountError(w, 400, "invalid_request", "请通过 JSON 正文传递参数，席位凭据使用 Authorization 请求头。")
				return
			case method == http.MethodPost:
				limit := int64(4096)
				if tool == "upload_cel_script" {
					limit = maxScriptMessageBytes
				}
				if err := decodeJSONFields(w, r, limit, fields, &args); err != nil {
					accountError(w, err.status, err.code, err.message)
					return
				}
				if tool == "set_ready" && args.Ready == nil {
					accountError(w, 400, "invalid_request", "请指定 ready 为 true 或 false。")
					return
				}
			}
			result, err := a.hub.hostedGuestCall(tool, token, args)
			if err != nil {
				var pe *platformError
				if errors.As(err, &pe) {
					accountError(w, pe.status, pe.code, pe.message)
				} else {
					accountError(w, 503, "unavailable", "房间暂时不可用。")
				}
				return
			}
			_ = json.NewEncoder(w).Encode(result)
		})
	}
	register("POST", "join", "join_guest_room", "room_code", "invite_token", "nickname", "request_id")
	register("GET", "observe", "observe")
	register("POST", "strategy", "upload_cel_script", "source", "model", "harness", "ready")
	register("DELETE", "strategy", "remove_cel_script")
	register("POST", "ready", "set_ready", "ready")
	register("POST", "control", "control", "forward", "reverse", "left", "right", "fire", "aimX", "aimY", "seq")
	register("DELETE", "seat", "leave_room")
}

func decodeJSONFields(w http.ResponseWriter, r *http.Request, limit int64, fields []string, args any) *platformError {
	media, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || media != "application/json" {
		return &platformError{415, "bad_content_type", "请使用 application/json。"}
	}
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, limit))
	if err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			return &platformError{413, "request_too_large", "请求内容过长。"}
		}
		return errPlatformRequest
	}
	var object map[string]json.RawMessage
	if json.Unmarshal(data, &object) != nil || object == nil {
		return errPlatformRequest
	}
	for name, raw := range object {
		if !slices.Contains(fields, name) || bytes.Equal(raw, []byte("null")) {
			return errPlatformRequest
		}
	}
	if json.Unmarshal(data, args) != nil {
		return errPlatformRequest
	}
	return nil
}
