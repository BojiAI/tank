package main

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"testing"

	releaseassets "leqra"
)

func TestOnboardingManifestServesTheMatchingWheel(t *testing.T) {
	handler := applicationWithHub(newRoomHub(1), nil).handler()
	get := func(method, path, etag string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path, nil)
		req.Host = "internal-proxy.example:8180"
		req.Header.Set("If-None-Match", etag)
		result := httptest.NewRecorder()
		handler.ServeHTTP(result, req)
		return result
	}
	r := get("GET", "/agent/setup.json", "")
	var manifest struct {
		Preferred string            `json:"preferred_connection"`
		MCP       map[string]string `json:"remote_mcp"`
		Wheel     struct{ Path, SHA256 string }
		Training  map[string]string `json:"training"`
		Hosted    map[string]string `json:"hosted_guest"`
		Remote    map[string]string `json:"remote_agent"`
		Setup     struct {
			Command string
			Args    []string
		}
		Guest struct {
			Command string
			Args    []string
		}
	}
	if err := json.Unmarshal(r.Body.Bytes(), &manifest); err != nil {
		t.Fatal(err)
	}
	if r.Code != 200 || strings.Contains(r.Body.String(), "internal-proxy.example") ||
		!strings.Contains(strings.Join(manifest.Setup.Args, " "), onboardingOrigin+manifest.Wheel.Path+"#sha256="+manifest.Wheel.SHA256) {
		t.Fatal("installer origin or digest not bound to manifest")
	}
	artifact := get("GET", manifest.Wheel.Path, "")
	if artifact.Code != 200 || fmt.Sprintf("%x", sha256.Sum256(artifact.Body.Bytes())) != manifest.Wheel.SHA256 {
		t.Fatal("wheel bytes and advertised identity differ")
	}
	if got := get("GET", manifest.Wheel.Path, artifact.Header().Get("ETag")); got.Code != http.StatusNotModified {
		t.Fatal(got.Code)
	}
	if got := get("HEAD", manifest.Wheel.Path, ""); got.Code != 200 || got.Body.Len() != 0 {
		t.Fatal("HEAD should advertise wheel without downloading it")
	}
	if info := get("GET", "/agent/setup", ""); info.Code != 200 || !strings.Contains(info.Body.String(), "/agent/setup.json") {
		t.Fatal("missing unauthenticated discovery guide")
	}
	if info := get("GET", "/agent/guest", ""); info.Code != 200 ||
		!strings.Contains(info.Body.String(), "join_guest_room") || !strings.Contains(info.Body.String(), "/agent/setup.json") {
		t.Fatal("missing public guest guide")
	}
	if manifest.Training["page_path"] != "/training" || manifest.Training["elimination_path"] != "/api/training/elimination" ||
		manifest.Training["mcp_tool"] != "train_elimination_strategy" {
		t.Fatal("standalone training should be discoverable before room admission")
	}
	if manifest.Hosted["join_path"] != "/api/guest/join" || manifest.Hosted["mcp_path"] != "/mcp" || manifest.Hosted["mcp_transport"] != "streamable-http" {
		t.Fatal("guest discovery must identify both hosted transports")
	}
	if manifest.Preferred != "remote_mcp" || manifest.MCP["path"] != "/mcp" || manifest.MCP["transport"] != "streamable-http" ||
		manifest.MCP["join_tool"] != "join_room" || manifest.MCP["guest_guide_path"] != manifest.Hosted["guide_path"] ||
		manifest.MCP["bound_guide_path"] != manifest.Remote["guide_path"] || manifest.MCP["local_realtime_guide_path"] != "/agent/setup" {
		t.Fatal("discovery should recommend one remote endpoint for both identities")
	}
	if manifest.Remote["mcp_path"] != manifest.MCP["path"] || manifest.Remote["transport"] != "streamable-http" ||
		manifest.Remote["authentication"] != "bearer" || manifest.Remote["exchange_path"] != "/api/platform/agent/remote/exchange" {
		t.Fatal("missing authenticated remote Agent discovery")
	}
	info := get("GET", manifest.Remote["guide_path"], "")
	if info.Code != 200 || !strings.Contains(info.Body.String(), "get_agent_profile") || !strings.Contains(info.Body.String(), manifest.Remote["exchange_path"]) {
		t.Fatal("missing matching authorization and connection instructions")
	}
	guide := get("GET", manifest.Hosted["strategy_guide_path"], "")
	if guide.Code != 200 || guide.Body.String() != releaseassets.BotGuide {
		t.Fatal("guest strategies need a public scripting reference")
	}
	page := get("GET", manifest.Hosted["play_path"], "")
	if page.Code != 200 || page.Header().Get("Cache-Control") != "no-store" || !strings.Contains(page.Body.String(), "guest-play.js?build=") ||
		!regexp.MustCompile(`<textarea\s+id="source"[^>]*></textarea>`).Match(page.Body.Bytes()) || strings.Contains(page.Body.String(), "预填") {
		t.Fatal("browser guest page must include the versioned script and an empty CEL editor")
	}
	guestArgs := "--python 3.12 --from " + onboardingOrigin + manifest.Wheel.Path + "#sha256=" + manifest.Wheel.SHA256 +
		" boji-guest --server " + onboardingOrigin + " --room={{BOJI_ROOM}}"
	if manifest.Guest.Command != "uvx" || strings.Join(manifest.Guest.Args, " ") != guestArgs {
		t.Fatal("guest console must use the release-pinned wheel without account credentials")
	}
}
