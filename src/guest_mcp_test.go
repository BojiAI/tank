package main

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

func remoteMCPTestMux(app *App) http.Handler {
	mux := http.NewServeMux()
	app.registerRemoteMCP(mux)
	return mux
}

func TestGuestMCPSDKClient(t *testing.T) {
	server := httptest.NewServer(remoteMCPTestMux(applicationWithHub(newHub(3), nil)))
	defer server.Close()
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	client := mcp.NewClient(&mcp.Implementation{Name: "boji-test", Version: "1"}, nil)
	session, err := client.Connect(ctx, &mcp.StreamableClientTransport{Endpoint: server.URL + "/mcp"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer session.Close()
	if session.InitializeResult().ServerInfo.Name != "boji" {
		t.Fatal("guest connection did not identify the BOJI server")
	}
	list, err := session.ListTools(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(list.Tools) != len(roomMCPTools)+6 { // both admission names, the guide, referee, preview and training
		t.Fatalf("client discovered %d tools", len(list.Tools))
	}
	result, err := session.CallTool(ctx, &mcp.CallToolParams{Name: "get_cel_script_guide"})
	if err != nil {
		t.Fatal(err)
	}
	if result.IsError || result.StructuredContent == nil {
		t.Fatal("client failed to read the strategy guide")
	}
}

func guestMCPRequest(t *testing.T, method string, params any) *http.Request {
	t.Helper()
	body := map[string]any{"jsonrpc": "2.0", "method": method}
	if !strings.HasPrefix(method, "notifications/") {
		body["id"] = 42
	}
	if params != nil {
		body["params"] = params
	}
	data, err := json.Marshal(body)
	if err != nil {
		t.Fatal(err)
	}
	r := httptest.NewRequest(http.MethodPost, "/mcp", strings.NewReader(string(data)))
	r.Header.Set("Content-Type", "application/json")
	r.Header.Set("Accept", "application/json, text/event-stream")
	if method != "initialize" {
		r.Header.Set("MCP-Protocol-Version", "2025-11-25")
	}
	return r
}

func guestMCPResponse(t *testing.T, h http.Handler, req *http.Request, status int) *httptest.ResponseRecorder {
	t.Helper()
	w := httptest.NewRecorder()
	h.ServeHTTP(w, req)
	if w.Code != status {
		t.Fatalf("status = %d, want %d: %s", w.Code, status, w.Body.String())
	}
	return w
}

func TestGuestMCPProtocolAndTools(t *testing.T) {
	handler := remoteMCPTestMux(applicationWithHub(newHub(3), nil))
	req := guestMCPRequest(t, "initialize", map[string]any{
		"protocolVersion": "2025-11-25", "clientInfo": map[string]string{"name": "test", "version": "1"}, "capabilities": map[string]any{},
	})
	init := guestMCPResponse(t, handler, req, 200)
	if init.Header().Get("Mcp-Session-Id") != "" || !strings.Contains(init.Result().Header.Get("Cache-Control"), "no-store") ||
		!strings.Contains(init.Body.String(), `"protocolVersion":"2025-11-25"`) {
		t.Fatalf("unexpected initialization response: %s", init.Body.String())
	}
	guestMCPResponse(t, handler, guestMCPRequest(t, "notifications/initialized", nil), 202)

	w := guestMCPResponse(t, handler, guestMCPRequest(t, "tools/list", nil), 200)
	var listing struct {
		Result struct {
			Tools []struct {
				Name        string
				InputSchema struct {
					Required             []string
					Properties           map[string]any
					AdditionalProperties bool
				}
			}
		}
	}
	if err := json.Unmarshal(w.Body.Bytes(), &listing); err != nil {
		t.Fatal(err)
	}
	expected := map[string]string{"join_room": "room_code,invite_token", "join_guest_room": "room_code,invite_token", "get_cel_script_guide": "", "get_local_referee": "", "preview_elimination_strategy": "source", "train_elimination_strategy": "source", "observe": "seat_token", "set_ready": "seat_token", "set_color": "seat_token,color_index", "upload_cel_script": "seat_token,source,model", "remove_cel_script": "seat_token", "control": "seat_token", "leave_room": "seat_token"}
	for _, tool := range listing.Result.Tools {
		required, ok := expected[tool.Name]
		if !ok || strings.Join(tool.InputSchema.Required, ",") != required || tool.InputSchema.AdditionalProperties {
			t.Fatalf("unexpected tool schema for %s: %+v", tool.Name, tool.InputSchema)
		}
		delete(expected, tool.Name)
	}
	if len(expected) != 0 {
		t.Fatalf("tools missing: %v", expected)
	}
	guide := guestMCPToolCall(t, handler, "get_cel_script_guide", map[string]any{}, false)
	if doc, ok := guide["guide"].(string); !ok || !strings.Contains(doc, "CEL") {
		t.Fatal("CEL guide is missing")
	}
	guestMCPToolCall(t, handler, "observe", map[string]any{}, true)
	guestMCPToolCall(t, handler, "observe", map[string]any{"seat_token": "wrong-token"}, true)
	guestMCPToolCall(t, handler, "set_ready", map[string]any{"seat_token": "wrong-token", "extra": 1}, true)
	w = guestMCPResponse(t, handler, guestMCPRequest(t, "tools/call", map[string]any{"name": "unknown", "arguments": map[string]any{}}), 200)
	if !strings.Contains(w.Body.String(), `"error"`) {
		t.Fatal("unknown tool did not return a protocol error")
	}
}

func guestMCPToolCall(t *testing.T, handler http.Handler, name string, args map[string]any, wantError bool) map[string]any {
	t.Helper()
	w := guestMCPResponse(t, handler, guestMCPRequest(t, "tools/call", map[string]any{"name": name, "arguments": args}), 200)
	var response struct {
		Result struct {
			IsError           bool
			StructuredContent map[string]any
		}
	}
	if err := json.Unmarshal(w.Body.Bytes(), &response); err != nil || response.Result.IsError != wantError || !wantError && response.Result.StructuredContent == nil {
		t.Fatalf("unexpected response for %s (tool error expected: %v)", name, wantError)
	}
	return response.Result.StructuredContent
}

func TestEliminationTrainingMCPRequiresNoSeatAndSharesHTTPQuota(t *testing.T) {
	f := newRankedRoomFixture(t)
	_, key := (&platformFixture{platformStore: f.p}).bindAgent(t, f.account(t))
	for _, kind := range []string{"guest", "bound"} {
		t.Run(kind, func(t *testing.T) {
			app := applicationWithHub(f.h, nil)
			app.platform = f.p
			mux := remoteMCPTestMux(app)
			args := map[string]any{"source": `{"fire": observation.missing}`, "opponent": "dumb", "seed": 17, "maps": 1}
			req := guestMCPRequest(t, "tools/call", map[string]any{"name": "train_elimination_strategy", "arguments": args})
			if kind == "bound" {
				req.Header.Set("Authorization", "Bearer "+key)
			}
			w := guestMCPResponse(t, mux, req, http.StatusOK)
			var response struct {
				Result struct {
					StructuredContent eliminationTrainingReport
					IsError           bool
				}
			}
			if err := json.Unmarshal(w.Body.Bytes(), &response); err != nil {
				t.Fatal(err)
			}
			report := response.Result.StructuredContent
			if response.Result.IsError || report.Status != "invalid" || report.Opponent != "dumb" || report.Seed != 17 {
				t.Fatalf("unexpected training report: %s", w.Body.String())
			}
			for i, round := range report.Rounds {
				if round.Start != i+1 || round.Result != "error" || len(round.Failures) == 0 || round.Failures[0].Side != "pilot" {
					t.Fatalf("missing personal runtime diagnostic: %+v", round)
				}
			}
			if len(f.h.rooms) != 0 || f.h.hasHostedAgent(key) {
				t.Fatal("training created a room or occupied a hosted seat")
			}

			// Changing transport and forging a forwarding header cannot start another job.
			practice := httptest.NewRequest(http.MethodPost, "/api/training/elimination", strings.NewReader(`{"source":"{}"}`))
			practice.RemoteAddr = req.RemoteAddr
			practice.Header.Set("Content-Type", "application/json")
			practice.Header.Set("X-Real-IP", "192.0.2.20")
			w = httptest.NewRecorder()
			app.trainElimination(w, practice)
			if w.Code != http.StatusTooManyRequests || !strings.Contains(w.Body.String(), errTrainingCooldown.code) || w.Header().Get("Retry-After") == "" {
				t.Fatalf("HTTP and %s MCP did not share the client quota: %d %s", kind, w.Code, w.Body.String())
			}
			retry := guestMCPResponse(t, mux, guestMCPRequest(t, "tools/call", map[string]any{
				"name": "train_elimination_strategy", "arguments": args,
			}), http.StatusOK)
			if !strings.Contains(retry.Body.String(), errTrainingCooldown.code) {
				t.Fatalf("anonymous retry should share the same quota: %s", retry.Body.String())
			}
		})
	}
}

func TestGuestMCPSeatSurvivesConnections(t *testing.T) {
	f := newRankedRoomFixture(t)
	host := f.client(t, f.session(t, false))
	a := applicationWithHub(f.h, nil)
	h := remoteMCPTestMux(a)
	guestMCPToolCall(t, h, "join_room", map[string]any{"room_code": host.room.Code}, true)
	invite := map[string]any{
		"room_code": host.room.Code, "invite_token": guestInviteForTest(t, f.h, host), "nickname": "火花", "request_id": strings.Repeat("a", 32),
	}
	join := guestMCPToolCall(t, h, "join_room", invite, false)
	token, ok := join["seat_token"].(string)
	if !ok || token == "" || join["ready"] != false {
		t.Fatal("new guest did not receive an unready seat and private token")
	}
	if retry := guestMCPToolCall(t, h, "join_guest_room", invite, false); retry["seat_token"] != token {
		t.Fatal("legacy guest admission did not resume the same seat")
	}
	// Exhaust the IP discovery budget. The already admitted guest must still
	// be able to play from a new connection and release its seat.
	source := a.requestSource(guestMCPRequest(t, "tools/list", nil))
	a.ips[source] = &ipBudget{attempts: 120, window: time.Now()}
	guestMCPResponse(t, h, guestMCPRequest(t, "tools/list", nil), 429)
	seat := map[string]any{"seat_token": token}
	paint := guestMCPToolCall(t, h, "set_color", map[string]any{"seat_token": token, "color_index": 0}, false)
	if paint["color_index"] != float64(0) || paint["color"] != tankColors[0] {
		t.Fatal("MCP did not apply the chosen color", paint)
	}
	guestMCPToolCall(t, h, "set_ready", seat, false)
	observed := guestMCPToolCall(t, h, "observe", seat, false)
	if observed["ready"] != true {
		t.Fatal("readiness change did not persist across requests")
	}
	guestMCPToolCall(t, h, "leave_room", seat, false)
	guestMCPResponse(t, h, guestMCPRequest(t, "tools/call", map[string]any{"name": "observe", "arguments": seat}), 429)
}

func TestGuestMCPHTTPBoundaries(t *testing.T) {
	a := applicationWithHub(newHub(3), []string{"https://pilot.example"})
	h := remoteMCPTestMux(a)
	guestMCPResponse(t, h, httptest.NewRequest("GET", "/mcp", nil), 405)
	r := httptest.NewRequest("GET", "/mcp", nil)
	r.Header.Set("Origin", "https://other.example")
	guestMCPResponse(t, h, r, 403)
	r = httptest.NewRequest("OPTIONS", "/mcp", nil)
	r.Header.Set("Origin", "https://pilot.example")
	r.Header.Set("Access-Control-Request-Method", "POST")
	r.Header.Set("Access-Control-Request-Headers", "authorization, mcp-protocol-version, content-type")
	preflight := guestMCPResponse(t, h, r, 204)
	if preflight.Header().Get("Access-Control-Allow-Origin") != "https://pilot.example" || preflight.Header().Get("Access-Control-Allow-Methods") != "POST" || !strings.Contains(preflight.Header().Get("Access-Control-Allow-Headers"), "Authorization") {
		t.Fatal("allowed browser MCP client could not send its request")
	}
	r.Header.Add("Origin", "https://other.example")
	guestMCPResponse(t, h, r, 403)
	r = guestMCPRequest(t, "tools/list", nil)
	r.Header.Set("Accept", "text/plain")
	guestMCPResponse(t, h, r, 400)
	r = guestMCPRequest(t, "tools/list", nil)
	r.Header.Set("Content-Type", "text/plain")
	guestMCPResponse(t, h, r, 415)
	r = guestMCPRequest(t, "tools/list", nil)
	r.Header.Set("Mcp-Protocol-Version", "1999-01-01")
	guestMCPResponse(t, h, r, 400)
	r = httptest.NewRequest("POST", "/mcp", strings.NewReader(strings.Repeat(" ", maxGuestMCPBody+1)))
	guestMCPResponse(t, h, r, 413)

	fromProxy := func() *http.Request {
		req := guestMCPRequest(t, "tools/list", nil)
		req.Host = "boji.example"
		req.RemoteAddr = "127.0.0.2:12345"
		return req.WithContext(context.WithValue(req.Context(), http.LocalAddrContextKey, &net.TCPAddr{IP: net.ParseIP("127.0.0.1"), Port: 8080}))
	}
	guestMCPResponse(t, h, fromProxy(), 403)
	a.trustedProxies, _ = parseTrustedProxies("127.0.0.2")
	guestMCPResponse(t, h, fromProxy(), 200)
}
