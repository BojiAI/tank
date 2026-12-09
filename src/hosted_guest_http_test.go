package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestHostedGuestHTTPAdmissionAndPrivateControls(t *testing.T) {
	f := newRankedRoomFixture(t)
	host := f.client(t, f.session(t, false))
	room := host.room
	invite := guestInviteForTest(t, f.h, host)
	app := applicationWithHub(f.h, nil)
	mux := http.NewServeMux()
	app.registerHostedGuestHTTP(mux)

	request := func(method, path, body, token, media, origin string, status int) map[string]any {
		t.Helper()
		req := httptest.NewRequest(method, "/api/guest/"+path, strings.NewReader(body))
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		if media != "" {
			req.Header.Set("Content-Type", media)
		}
		if origin != "" {
			req.Header.Set("Origin", origin)
		}
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		if rec.Code != status {
			t.Fatalf("%s %s: expected %d, got %d", method, path, status, rec.Code)
		}
		if status == 405 {
			return nil
		}
		if rec.Header().Get("Cache-Control") != "no-store" {
			t.Fatal("guest response could be cached")
		}
		var data map[string]any
		if err := json.Unmarshal(rec.Body.Bytes(), &data); err != nil {
			t.Fatal(err)
		}
		return data
	}

	body, err := json.Marshal(map[string]string{"room_code": room.Code, "invite_token": invite, "nickname": "夜航"})
	if err != nil {
		t.Fatal(err)
	}
	const jsonType = "application/json"
	request("GET", "join", "", "", "", "", 405)
	request("POST", "join", string(body), "", jsonType, "https://other.example", 403)
	for _, authorization := range []string{"", "Basic unexpected", "Bearer agent-key"} {
		req := httptest.NewRequest("POST", "/api/guest/join", strings.NewReader(string(body)))
		req.Header.Set("Authorization", authorization)
		req.Header.Set("Content-Type", jsonType)
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		if rec.Code != 400 || !strings.Contains(rec.Body.String(), "authenticated_invite") {
			t.Fatal("a client presenting credentials should be directed to authenticated admission")
		}
	}
	request("POST", "join", string(body), "", "text/plain", "", 415)
	request("POST", "join", strings.Repeat(" ", 4097), "", jsonType, "", 413)
	request("POST", "join", `{"forward":true}`, "", jsonType, "", 400)
	if len(room.members()) != 1 {
		t.Fatal("room roster changed before admission")
	}
	joined := request("POST", "join", string(body), "", jsonType, "", 200)
	token, ok := joined["seat_token"].(string)
	if !ok || token == "" || token == invite || joined["room"] != room.Code || joined["ready"] != false || joined["guest_agent"] != true {
		t.Fatal("join did not issue an unready, private guest seat")
	}
	request("POST", "ready", `{"ready":true}`, invite, jsonType, "", 401)
	request("GET", "observe?full=1", "", token, "", "", 400)
	request("GET", "observe?full=true&full=false", "", token, "", "", 400)
	request("POST", "ready", `{}`, token, jsonType, "", 400)
	request("POST", "ready", `{"ready":null}`, token, jsonType, "", 400)
	request("POST", "strategy", `{"ready":true,"source":"{}"}`, token, jsonType, "", 400)
	request("POST", "strategy", `{"ready":true,"source":"!(","model":"test-model"}`, token, jsonType, "", 400)
	if canStart(room) {
		t.Fatal("an invalid script marked its seat ready")
	}
	request("POST", "strategy", `{"ready":true,"source":"{\"fire\":true}","model":"test-model"}`, token, jsonType, "", 200)
	view := request("GET", "observe?full=true", "", token, "", "", 200)
	public, err := json.Marshal(view)
	if err != nil || strings.Contains(string(public), token) || strings.Contains(string(public), invite) || !canStart(room) {
		t.Fatal("observation or readiness after atomic upload was incorrect")
	}
	request("DELETE", "seat", "", token, "", "", 200)
	request("GET", "observe", "", token, "", "", 401)
	if len(room.members()) != 1 {
		t.Fatal("leaving kept the guest in the roster")
	}
}
