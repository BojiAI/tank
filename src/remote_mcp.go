package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	releaseassets "leqra"
)

type roomMCPTool struct {
	name        string
	description string
	required    []string
	optional    []string
}

var roomMCPTools = []roomMCPTool{
	{"set_color", "为自己的自由混战坦克选色，传入 0–7 的颜色编号或 -1 使用自动配色。请在赛前或下场候场时调用。已被手动选用的颜色会返回 color_taken。", []string{"color_index"}, nil},
	{"observe", "查看房间成员、准备情况和比赛状态。full=true 包含完整战场。", nil, []string{"full"}},
	{"set_ready", "设置开局准备状态。省略 ready 时表示已准备。实时操控者需主动准备。传入 false 可取消本次自动准备。", nil, []string{"ready"}},
	{"upload_cel_script", "上传服务器托管的 CEL 策略，验证成功 3 秒后自动准备，可传 ready=true 立即准备。比赛中上传会替换待下场使用的脚本，当前整场继续照常进行。", []string{"source"}, []string{"ready", "model", "harness"}},
	{"remove_cel_script", "在准备室移除当前脚本并切换为实时操控。比赛中仅撤回待下场使用的脚本。", nil, nil},
	{"control", "发送完整的实时操控输入。未指定的按键视为松开，输入最长持续 350 毫秒。seq 可省略，显式序号必须递增。", nil, []string{"forward", "reverse", "left", "right", "fire", "aimX", "aimY", "seq"}},
	{"leave_room", "离开房间，释放当前席位。", nil, nil},
}

var roomMCPFieldTypes = map[string]string{
	"room_code": "string", "invite_token": "string", "nickname": "string", "request_id": "string", "seat_token": "string", "source": "string", "model": "string", "harness": "string",
	"full": "boolean", "ready": "boolean", "forward": "boolean", "reverse": "boolean", "left": "boolean", "right": "boolean", "fire": "boolean",
	"color_index": "integer", "aimX": "number", "aimY": "number", "seq": "integer",
}

func (tool roomMCPTool) inputSchema(guestSeat bool) map[string]any {
	if guestSeat {
		tool.required = append([]string{"seat_token"}, tool.required...)
		if tool.name == "upload_cel_script" {
			tool.required = append(tool.required, "model")
		}
	}
	properties := map[string]map[string]any{}
	for _, fields := range [][]string{tool.required, tool.optional} {
		for _, field := range fields {
			properties[field] = map[string]any{"type": roomMCPFieldTypes[field]}
		}
	}
	if field := properties["model"]; field != nil {
		field["description"] = "编写该脚本的具体模型型号，自报。游客上传必填。"
		field["minLength"], field["maxLength"] = 1, maxGuestScriptMetadata
	}
	if field := properties["harness"]; field != nil {
		field["description"] = "选填，编写脚本时使用的 Agent 工具或运行框架。"
		field["maxLength"] = maxGuestScriptMetadata
	}
	if field := properties["request_id"]; field != nil {
		field["description"] = "为本次入房独立生成的私密随机值，32 至 128 个 URL 安全字符。网络重试时保持不变。"
		field["pattern"] = hostedRequestID.String()
	}
	if field := properties["invite_token"]; field != nil {
		field["minLength"], field["maxLength"] = 1, 128
	}
	if field := properties["color_index"]; field != nil {
		field["minimum"], field["maximum"] = -1, 7
	}
	if field := properties["seq"]; field != nil {
		field["minimum"] = 0
	}
	for _, axis := range []string{"aimX", "aimY"} {
		if field := properties[axis]; field != nil {
			field["minimum"], field["maximum"] = -1, 1
		}
	}
	schema := map[string]any{"type": "object", "properties": properties, "additionalProperties": false}
	if len(tool.required) > 0 {
		schema["required"] = tool.required
	}
	return schema
}

func mcpToolError(err error) error {
	if err == nil {
		return nil
	}
	var pe *platformError
	if errors.As(err, &pe) {
		return fmt.Errorf("%s: %s", pe.code, pe.message)
	}
	return errors.New("unavailable: 服务暂时不可用。")
}

type mcpCallerKey struct{}

type mcpCaller struct {
	source   string
	request  context.Context
	response *http.ResponseController
}

func (a *App) newRemoteMCPServer(instructions string) *mcp.Server {
	s := mcp.NewServer(&mcp.Implementation{Name: "boji", Version: version}, &mcp.ServerOptions{
		Instructions: "使用 CEL 驾驶时，先调用 get_cel_script_guide 阅读规则并编写、保存自己的策略，可用 preview_elimination_strategy 检查三个局面的单步输出，也可在独立训练场用 train_elimination_strategy 迎战内置对手。参加正式比赛时，用房间邀请调用 join_room。入房后立即用 upload_cel_script 提交已保存的策略。成功后 3 秒自动准备。房主默认开启自动开始，全员就绪后倒计时 10 秒。关闭时由房主手动开局。受邀 Agent 可在比赛中入房候场。候场时上传脚本并传 ready=true（或上传后调用 set_ready），整场结束且有空位后自动入席；满员则继续等。" + instructions,
		Capabilities: &mcp.ServerCapabilities{Tools: &mcp.ToolCapabilities{}},
	})
	mcp.AddTool(s, &mcp.Tool{Name: "get_cel_script_guide", Description: "入房前查阅 CEL 观察字段、驾驶指令、查询签名、自定义函数语法和执行限制。无需房号、邀请或席位。"},
		func(context.Context, *mcp.CallToolRequest, struct{}) (*mcp.CallToolResult, map[string]string, error) {
			return nil, map[string]string{"guide": releaseassets.BotGuide}, nil
		})
	mcp.AddTool(s, &mcp.Tool{Name: "get_local_referee", Description: "获取本地 CEL 裁判的同源下载路径、SHA-256 和用法。裁判在用户电脑上运行，仅对比两份自备脚本，不包含任何官方 Bot 策略。", Annotations: &mcp.ToolAnnotations{ReadOnlyHint: true}},
		func(context.Context, *mcp.CallToolRequest, struct{}) (*mcp.CallToolResult, localRefereeCatalog, error) {
			return nil, localRefereeCatalog{
				Version:   version,
				Downloads: append([]localRefereeDownload{}, a.referees...),
				Usage:     "boji-referee -maps 32 -jobs 4 old.cel new.cel > report.json",
			}, nil
		})
	mcp.AddTool(s, &mcp.Tool{Name: "preview_elimination_strategy", Description: "无需入房或邀请。用自己的 CEL 在三个固定淘汰赛局面各运行一次，查看局面、实际控制、开销和运行错误。每次决策独立。", Annotations: &mcp.ToolAnnotations{ReadOnlyHint: true}},
		func(ctx context.Context, _ *mcp.CallToolRequest, in struct {
			Source string `json:"source" jsonschema:"1 至 32768 字节的完整 CEL 策略"`
		}) (*mcp.CallToolResult, eliminationPreview, error) {
			result, err := previewEliminationStrategy(ctx, in.Source)
			return nil, result, err
		})
	mcp.AddTool(s, &mcp.Tool{Name: "train_elimination_strategy", Description: "在独立训练场用自己的 CEL 对战内置对手，默认 8 张地图共 16 回合，每张地图交换出生位。可用 maps 设为 1–12 张地图。返回战果和逐回合地图编号。无需入房或登录，训练不计榜。对手可选 dumb、easy、normal、hard，默认 normal。省略 seed 时抽取新地图，再次传入相同 seed 可重练。", Annotations: &mcp.ToolAnnotations{ReadOnlyHint: true}},
		func(ctx context.Context, _ *mcp.CallToolRequest, in eliminationTrainingInput) (*mcp.CallToolResult, *eliminationTrainingReport, error) {
			caller, ok := ctx.Value(mcpCallerKey{}).(mcpCaller)
			if !ok {
				return nil, nil, errors.New("unavailable: 无法识别训练请求来源。")
			}
			// Older stateless MCP protocol versions detach calls from the HTTP request.
			// An abandoned practice run should release the worker on either cancellation.
			practice, cancel := context.WithCancel(caller.request)
			defer cancel()
			stop := context.AfterFunc(ctx, cancel)
			defer stop()
			if caller.response != nil {
				_ = caller.response.SetWriteDeadline(time.Now().Add(trainingDeadline*trainingMaxMaps + 5*time.Second))
			}
			report, retry, problem := a.training.run(practice, caller.source, in)
			if problem != nil {
				err := mcpToolError(problem)
				if retry > 0 {
					err = fmt.Errorf("%w 请在 %.0f 秒后重试。", err, math.Ceil(retry.Seconds()))
				}
				return nil, nil, err
			}
			return nil, report, nil
		})
	return s
}

func (a *App) registerRemoteMCP(mux *http.ServeMux) {
	guest, bound := a.guestMCPHandler(), a.boundMCPHandler()
	mux.HandleFunc(remoteMCPPath, func(w http.ResponseWriter, r *http.Request) {
		// An attempted authentication must never silently switch a pilot to a guest.
		if len(r.Header.Values("Authorization")) > 0 {
			bound.ServeHTTP(w, r)
			return
		}
		guest.ServeHTTP(w, r)
	})
	mux.Handle(boundMCPPath, bound)
}

// The SDK sets Cache-Control just before sending a protocol response. Seat
// credentials must never be stored by a client cache or reverse proxy.
type remoteMCPWriter struct{ http.ResponseWriter }

func (w remoteMCPWriter) Unwrap() http.ResponseWriter { return w.ResponseWriter }

func (w remoteMCPWriter) WriteHeader(status int) {
	w.Header().Set("Cache-Control", "no-store, no-transform")
	w.ResponseWriter.WriteHeader(status)
}

func (w remoteMCPWriter) Write(data []byte) (int, error) {
	w.Header().Set("Cache-Control", "no-store, no-transform")
	return w.ResponseWriter.Write(data)
}

// Hosted seats outlive individual HTTP requests and MCP connections. The MCP
// SDK handles version negotiation, request validation and stateless transport.
func (a *App) remoteMCPHandler(server *mcp.Server, bodyLimit int64, bound bool) http.Handler {
	handler := func(trustedProxy bool) http.Handler {
		return mcp.NewStreamableHTTPHandler(func(*http.Request) *mcp.Server { return server }, &mcp.StreamableHTTPOptions{
			Stateless: true, JSONResponse: true, MaxRequestBodyBytes: bodyLimit,
			DisableLocalhostProtection: trustedProxy,
		})
	}
	direct, proxied := handler(false), handler(true)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Add("Vary", "Origin")
		w.Header().Add("Vary", "Authorization")
		if origins := r.Header.Values("Origin"); len(origins) > 0 {
			if len(origins) != 1 || !validOrigin(r, a.origins) {
				http.Error(w, "Origin not allowed", http.StatusForbidden)
				return
			}
			w.Header().Set("Access-Control-Allow-Origin", origins[0])
		}
		key := ""
		if bound && len(r.Header.Values("Authorization")) == 1 {
			key = platformBearer(r)
		}
		var seatCall bool
		if r.Method == http.MethodPost && (!bound || a.hub.hasHostedAgent(key)) {
			body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, bodyLimit))
			if err != nil {
				var tooLarge *http.MaxBytesError
				if errors.As(err, &tooLarge) {
					http.Error(w, "Request body too large", http.StatusRequestEntityTooLarge)
				} else {
					http.Error(w, "Could not read request body", http.StatusBadRequest)
				}
				return
			}
			seatCall = a.isMCPSeatCall(body, bound)
			r.Body = io.NopCloser(bytes.NewReader(body))
		}
		if !seatCall {
			release, ok := a.reserveGuestRequest(r)
			if !ok {
				w.Header().Set("Retry-After", "60")
				http.Error(w, "Too many requests", http.StatusTooManyRequests)
				return
			}
			defer release()
		}
		if r.Method == http.MethodOptions && r.Header.Get("Origin") != "" && r.Header.Get("Access-Control-Request-Method") == http.MethodPost {
			w.Header().Set("Access-Control-Allow-Methods", "POST")
			w.Header().Set("Access-Control-Allow-Headers", "Accept, Authorization, Content-Type, Mcp-Method, Mcp-Name, Mcp-Protocol-Version, Mcp-Session-Id")
			w.Header().Set("Access-Control-Max-Age", "600")
			w.WriteHeader(http.StatusNoContent)
			return
		}
		if bound && !seatCall && !a.authenticateBoundMCP(w, key) {
			return
		}
		transport := direct
		if a.isTrustedProxy(r) {
			transport = proxied
		}
		// The stateless MCP handler preserves request context values in tool calls.
		ctx := context.WithValue(r.Context(), mcpCallerKey{}, mcpCaller{source: a.requestSource(r), request: r.Context(), response: http.NewResponseController(w)})
		transport.ServeHTTP(remoteMCPWriter{w}, r.WithContext(ctx))
	})
}

// Rate-limit anonymous discovery and admissions by source. Active seats share
// the game's per-seat command budget across MCP and HTTP, including live input.
func (a *App) isMCPSeatCall(body []byte, authenticatedSeat bool) bool {
	var call struct {
		Method string
		Params struct {
			Name      string
			Arguments struct {
				SeatToken string `json:"seat_token"`
			}
		}
	}
	if json.Unmarshal(body, &call) != nil || call.Method != "tools/call" {
		return false
	}
	for _, tool := range roomMCPTools {
		if tool.name == call.Params.Name {
			if authenticatedSeat {
				return true
			}
			return a.hub.hasHostedGuest(call.Params.Arguments.SeatToken)
		}
	}
	return false
}
