package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

type boundMCPTestBearer string

func (token boundMCPTestBearer) RoundTrip(r *http.Request) (*http.Response, error) {
	r = r.Clone(r.Context())
	r.Header.Set("Authorization", "Bearer "+string(token))
	return http.DefaultTransport.RoundTrip(r)
}

func TestBoundMCPSDKUsesPrivateHeaderAcrossConnections(t *testing.T) {
	f := newRankedRoomFixture(t)
	owner := f.account(t)
	host := f.client(t, f.sessionFor(t, owner, false))
	app := applicationWithHub(f.h, nil)
	app.platform = f.p
	remote := remoteMCPTestMux(app)
	invite := guestInviteForTest(t, f.h, host)
	guest := guestMCPToolCall(t, remote, "join_room", map[string]any{"room_code": host.room.Code, "invite_token": invite}, false)
	pilot, key := (&platformFixture{platformStore: f.p}).bindAgent(t, owner)
	server := httptest.NewServer(remote)
	defer server.Close()
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()

	connect := func(path string) *mcp.ClientSession {
		t.Helper()
		client := mcp.NewClient(&mcp.Implementation{Name: "bound-pilot", Version: "1"}, nil)
		session, err := client.Connect(ctx, &mcp.StreamableClientTransport{
			Endpoint: server.URL + path, HTTPClient: &http.Client{Transport: boundMCPTestBearer(key)},
		}, nil)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { session.Close() })
		if session.InitializeResult().ServerInfo.Name != "boji" {
			t.Fatal("authenticated connection did not identify the BOJI server")
		}
		return session
	}
	call := func(session *mcp.ClientSession, name string, args map[string]any, wantError bool) map[string]any {
		t.Helper()
		result, err := session.CallTool(ctx, &mcp.CallToolParams{Name: name, Arguments: args})
		if err != nil {
			t.Fatal(err)
		}
		if result.IsError != wantError {
			t.Fatalf("%s: got tool error %v, want %v", name, result.IsError, wantError)
		}
		if wantError {
			return nil
		}
		data, ok := result.StructuredContent.(map[string]any)
		if !ok {
			t.Fatalf("%s: expected a structured result", name)
		}
		return data
	}
	session := connect("/mcp")
	list, err := session.ListTools(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, tool := range list.Tools {
		names = append(names, tool.Name)
		schema, err := json.Marshal(tool.InputSchema)
		if err != nil || strings.Contains(string(schema), "seat_token") || strings.Contains(string(schema), `"key"`) {
			t.Fatalf("%s tool arguments should not contain credentials", tool.Name)
		}
	}
	for _, name := range []string{"get_agent_profile", "update_agent_profile", "join_room", "observe", "set_ready", "control", "upload_cel_script", "remove_cel_script", "leave_room", "get_cel_script_guide", "get_local_referee", "preview_elimination_strategy", "train_elimination_strategy"} {
		if !slices.Contains(names, name) {
			t.Fatalf("tool %s missing from authenticated server", name)
		}
	}
	if slices.Contains(names, "join_guest_room") {
		t.Fatal("permanent Agent connection offered guest admission")
	}
	original := call(session, "get_agent_profile", nil, false)
	if original["agent_id"] != pilot.AgentID || original["bound"] != true {
		t.Fatal("authenticated key did not identify its original Agent")
	}
	call(session, "observe", nil, true)
	seat := map[string]any{"seat_token": guest["seat_token"]}
	call(session, "observe", seat, true)
	observed := guestMCPToolCall(t, remote, "observe", seat, false)
	if observed["guest_agent"] != true || observed["member"] != guest["member"] || observed["agent_id"] != nil {
		t.Fatal("owner authorization changed an existing guest's identity")
	}
	guestMCPToolCall(t, remote, "leave_room", seat, false)
	// The authenticated endpoint also carries images larger than the guest script limit.
	image, err := base64.StdEncoding.DecodeString(encodedAvatarFixture(t, 10, 10, false))
	if err != nil {
		t.Fatal(err)
	}
	avatar := base64.StdEncoding.EncodeToString(append(image, make([]byte, maxGuestMCPBody)...))
	updated := call(session, "update_agent_profile", map[string]any{"nickname": "北极星", "avatar_base64": avatar}, false)
	if updated["display_name"] != "北极星" || updated["agent_id"] != pilot.AgentID || updated["avatar_url"] == nil {
		t.Fatal("profile update did not persist identity, nickname and avatar")
	}
	call(session, "update_agent_profile", map[string]any{"avatar_base64": "", "clear_avatar": true}, true)
	for _, invalid := range []any{"", "wrong", nil} {
		call(session, "join_room", map[string]any{"room_code": host.room.Code, "invite_token": invalid}, true)
	}
	invited := map[string]any{"room_code": host.room.Code, "invite_token": invite, "nickname": "游客昵称", "request_id": strings.Repeat("x", 32)}
	joined := call(session, "join_room", invited, false)
	if paint := call(session, "set_color", map[string]any{"color_index": 3}, false); paint["color"] != tankColors[3] {
		t.Fatal("bound Agent could not select its own color", paint)
	}
	if joined["guest_agent"] != false || joined["ready"] != false || joined["agent_id"] != pilot.AgentID || joined["display_name"] != "北极星" || joined["seat_token"] != nil {
		t.Fatal("unexpected permanent pilot in room")
	}
	if retry := call(session, "join_room", invited, false); retry["member"] != joined["member"] {
		t.Fatal("retrying an invite allocated another seat")
	}
	mmAction(t, f.h, host, map[string]any{"type": "guest_invite", "enabled": false})
	call(session, "join_room", invited, true)
	if current := call(session, "observe", nil, false); current["member"] != joined["member"] {
		t.Fatal("revoking admission changed an existing formal seat")
	}
	session.Close()

	next := connect("/mcp/agent")
	rejoined := call(next, "join_room", map[string]any{"room_code": host.room.Code}, false)
	if rejoined["member"] != joined["member"] {
		t.Fatal("new MCP connection allocated a second room seat")
	}
	call(next, "observe", map[string]any{"seat_token": "wrong"}, true)
	ready := call(next, "upload_cel_script", map[string]any{"source": `{"fire":true}`, "ready": true}, false)
	if ready["ready"] != true {
		t.Fatal("resumed MCP connection failed to arm its strategy")
	}
	cleared := call(next, "update_agent_profile", map[string]any{"clear_avatar": true}, false)
	if cleared["avatar_url"] != nil || cleared["display_name"] != "北极星" {
		t.Fatal("clearing an avatar changed unrelated profile fields")
	}
	// Gameplay uses the seat's budget; discovery and profile edits share admission limits.
	request := guestMCPRequest(t, "tools/call", map[string]any{"name": "observe", "arguments": map[string]any{}})
	request.Header.Set("Authorization", "Bearer "+key)
	source := app.requestSource(request)
	app.mu.Lock()
	app.ips[source] = &ipBudget{attempts: 120, window: time.Now()}
	app.mu.Unlock()
	if response := guestMCPResponse(t, remote, request, http.StatusOK); !strings.Contains(response.Body.String(), `"structuredContent"`) {
		t.Fatal("active driver was blocked by discovery traffic")
	}
	request = guestMCPRequest(t, "tools/list", nil)
	request.Header.Set("Authorization", "Bearer "+key)
	guestMCPResponse(t, remote, request, http.StatusTooManyRequests)

	info, err := f.p.agentInfo(owner.Session)
	if err != nil || len(info.Keys) != 1 {
		t.Fatal("failed to resolve owner credential")
	}
	if err = f.p.revokeKey(owner.Session, info.Keys[0].KeyID); err != nil {
		t.Fatal(err)
	}
	if _, err = next.CallTool(ctx, &mcp.CallToolParams{Name: "observe"}); err == nil {
		t.Fatal("revoked key retained access to a live seat")
	}
	request = guestMCPRequest(t, "tools/list", nil)
	request.RemoteAddr = "192.0.2.10:1234"
	request.Header.Set("Authorization", "Bearer "+key)
	guestMCPResponse(t, remote, request, http.StatusUnauthorized)
}

func TestBoundMCPRejectsOtherIdentityAndAllowsAuthorizedPreflight(t *testing.T) {
	f := newRankedRoomFixture(t)
	owner := f.account(t)
	_, key := (&platformFixture{platformStore: f.p}).bindAgent(t, owner)
	host := f.client(t, f.sessionFor(t, owner, false))
	guest, err := f.h.hostedGuestCall("join_guest_room", "", hostedRoomArgs{RoomCode: host.room.Code, InviteToken: guestInviteForTest(t, f.h, host)})
	if err != nil {
		t.Fatal(err)
	}
	app := applicationWithHub(f.h, []string{"https://pilot.example"})
	app.platform = f.p
	handler := remoteMCPTestMux(app)
	for _, path := range []string{"/mcp", "/mcp/agent"} {
		for _, values := range [][]string{{""}, {"Basic " + key}, {"Bearer "}, {"Bearer " + owner.Session}, {"Bearer " + guest["seat_token"].(string)}, {"Bearer " + key, "Bearer " + owner.Session}} {
			req := guestMCPRequest(t, "tools/list", nil)
			req.URL.Path = path
			for _, v := range values {
				req.Header.Add("Authorization", v)
			}
			w := guestMCPResponse(t, handler, req, http.StatusUnauthorized)
			if w.Header().Get("WWW-Authenticate") == "" || !strings.Contains(w.Header().Get("Cache-Control"), "no-store") {
				t.Fatal("missing authentication challenge or private response headers")
			}
		}
	}
	req := guestMCPRequest(t, "tools/list", nil)
	req.URL.Path = "/mcp/agent"
	guestMCPResponse(t, handler, req, http.StatusUnauthorized)
	req = httptest.NewRequest(http.MethodOptions, "/mcp/agent", nil)
	req.Header.Set("Origin", "https://pilot.example")
	req.Header.Set("Access-Control-Request-Method", "POST")
	req.Header.Set("Access-Control-Request-Headers", "Authorization, mcp-protocol-version")
	w := guestMCPResponse(t, handler, req, http.StatusNoContent)
	if !strings.Contains(w.Header().Get("Access-Control-Allow-Headers"), "Authorization") {
		t.Fatal("approved web connector cannot send its bearer")
	}
	req.Header.Set("Origin", "https://elsewhere.example")
	guestMCPResponse(t, handler, req, http.StatusForbidden)
}
