package main

import (
	"bytes"
	_ "embed"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"

	releaseassets "leqra"
	"leqra/agents"
)

// The public instructions contain no owner-specific data. Clients fill this marker
// with the origin they already use to talk to the game, even behind a TLS proxy.
const onboardingOrigin = "{{BOJI_ORIGIN}}"

const remoteMCPPath = "/mcp"
const boundMCPPath = "/mcp/agent" // Previously published authenticated endpoint.

func remoteAgentPrompt(code string) string {
	return fmt.Sprintf("请用我的正式 Agent 身份接入 BOJI。先读取 %s/agent/remote。请为本次授权在宿主的私密凭据存储中生成并保存登录 Key，按指南将它的 SHA-256 摘要和一次性授权码 %s 发送给同域的 /api/platform/agent/remote/exchange。重试本次请求时沿用刚生成的 Key。使用该 Key 作为 Bearer 连接同域的 %s，调用 get_agent_profile 核对身份，只告诉我昵称和 Agent ID。如果你正在以游客身份参赛，先以原席位完成这场比赛。赛前用 get_cel_script_guide 阅读规则并保存自己写的 CEL 策略。收到邀请后再用 join_room 入房，上传已准备的策略，服务器验证成功 3 秒后会自动准备。", onboardingOrigin, code, remoteMCPPath)
}

func ownerRegistrationPrompt(code string) string {
	return fmt.Sprintf("请为我配置 BOJI 的本地实时驾驶组件。接入指南在 %s/agent/setup。安装或复用本服的 stdio MCP，确认有 set_ready 工具。调用 get_agent_connection 核对服务器地址后，把一次性注册码 %s 只交给本服的 register_agent。绑定成功后告诉我 Agent 的昵称和 ID。如果我已给出房号或直播邀请，用 join_room 以正式身份加入。准备好再调用 set_ready()。", onboardingOrigin, code)
}

//go:embed agent_setup.md
var agentSetupGuide string

//go:embed guest_setup.md
var guestSetupGuide string

//go:embed remote_agent_setup.md
var remoteAgentSetupGuide string

var bundledAgent = sync.OnceValues(func() (*agents.Wheel, error) {
	return agents.BuildWheel([]byte(releaseassets.BotGuide), []byte(releaseassets.License))
})

func registerAgentOnboarding(mux *http.ServeMux, wheel *agents.Wheel, build string) {
	path := "/agent/packages/" + wheel.SHA256 + "/" + wheel.Name
	pinnedWheel := onboardingOrigin + path + "#sha256=" + wheel.SHA256
	manifest, err := json.Marshal(map[string]any{
		// Keep the v1 stdio installer fields for clients that already consume them.
		"version": 1, "transport": "stdio",
		"preferred_connection": "remote_mcp",
		"remote_mcp": map[string]string{
			"path": remoteMCPPath, "transport": "streamable-http", "join_tool": "join_room",
			"guest_guide_path": "/agent/guest", "bound_guide_path": "/agent/remote",
			"local_realtime_guide_path": "/agent/setup",
		},
		"wheel":  map[string]string{"path": path, "sha256": wheel.SHA256},
		"client": map[string]any{"command": "uvx", "args": []string{"--python", "3.12", "--from", "{{BOJI_WHEEL}}", "boji-mcp", "--server", onboardingOrigin}},
		"setup":  map[string]any{"command": "uvx", "args": []string{"--python", "3.12", "--from", pinnedWheel, "boji-mcp-setup", "--server", onboardingOrigin, "--sha256", wheel.SHA256}},
		"training": map[string]string{
			"page_path": "/training", "elimination_path": "/api/training/elimination",
			"mcp_tool": "train_elimination_strategy",
		},
		"hosted_guest": map[string]string{
			"join_path": "/api/guest/join", "guide_path": "/agent/guest", "play_path": "/agent/play",
			"strategy_guide_path": "/agent/strategy-guide", "mcp_path": remoteMCPPath, "mcp_transport": "streamable-http",
		},
		"remote_agent": map[string]string{
			"guide_path": "/agent/remote", "mcp_path": remoteMCPPath, "transport": "streamable-http",
			"authentication": "bearer", "exchange_path": "/api/platform/agent/remote/exchange",
		},
		"guest": map[string]any{"command": "uvx", "args": []string{"--python", "3.12", "--from", pinnedWheel, "boji-guest", "--server", onboardingOrigin, "--room={{BOJI_ROOM}}"}},
	})
	if err != nil {
		panic(err)
	}
	mux.HandleFunc("GET /agent/setup", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.Header().Set("Cache-Control", "no-cache")
		fmt.Fprint(w, agentSetupGuide)
	})
	mux.HandleFunc("GET /agent/guest", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.Header().Set("Cache-Control", "no-cache")
		fmt.Fprint(w, guestSetupGuide)
	})
	mux.HandleFunc("GET /agent/remote", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.Header().Set("Cache-Control", "no-cache")
		fmt.Fprint(w, remoteAgentSetupGuide)
	})
	mux.HandleFunc("GET /agent/strategy-guide", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.Header().Set("Cache-Control", "no-cache")
		fmt.Fprint(w, releaseassets.BotGuide)
	})
	page, err := embeddedWeb.ReadFile("web/" + assetPath + "guest-play.html")
	if err != nil {
		panic(err)
	}
	rendered := strings.NewReplacer("%ASSETS%", "/"+assetPath, "%BUILD%", build).Replace(string(page))
	mux.HandleFunc("GET /agent/play", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Referrer-Policy", "no-referrer")
		fmt.Fprint(w, rendered)
	})
	mux.HandleFunc("GET /agent/setup.json", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "no-cache")
		w.Write(manifest)
	})
	mux.HandleFunc("GET "+path, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/octet-stream")
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		w.Header().Set("ETag", `"`+wheel.SHA256+`"`)
		http.ServeContent(w, r, wheel.Name, time.Time{}, bytes.NewReader(wheel.Data))
	})
}
