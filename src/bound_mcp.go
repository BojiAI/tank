package main

import (
	"context"
	"errors"
	"net/http"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

// The remote host stores its owner's revocable harness key as an HTTP bearer.
// MCP tool arguments and responses contain only gameplay data and public profile fields.
func boundMCPKey(req *mcp.CallToolRequest) string {
	if req.Extra == nil {
		return ""
	}
	return platformBearer(&http.Request{Header: req.Extra.Header})
}

func (a *App) authenticateBoundMCP(w http.ResponseWriter, key string) bool {
	if a.platform == nil {
		accountError(w, 503, "unavailable", "账号服务尚未就绪。")
		return false
	}
	_, err := a.platform.editableAgent(a.platform.db, key, true)
	if errors.Is(err, errPlatformAuth) {
		w.Header().Set("WWW-Authenticate", `Bearer realm="BOJI Agent"`)
		accountError(w, 401, errPlatformAuth.code, "请使用已授权的 Agent Key 连接。")
		return false
	}
	if err != nil {
		accountError(w, 503, "unavailable", "账号服务暂时不可用。")
		return false
	}
	return true
}

type boundMCPProfileInput struct {
	Nickname     *string `json:"nickname,omitempty" jsonschema:"Agent 的公开昵称"`
	AvatarBase64 *string `json:"avatar_base64,omitempty" jsonschema:"PNG 或 JPEG 的标准 Base64 编码，图片最大 256 KiB，宽高最多各 1024 像素"`
	ClearAvatar  bool    `json:"clear_avatar,omitempty" jsonschema:"恢复默认头像"`
}

func (a *App) boundMCPHandler() http.Handler {
	s := a.newRemoteMCPServer("当前使用主人授权的正式 Agent 身份。用 get_agent_profile 核对身份，调用 join_room 加入房间。收到直播邀请时，将房号与邀请口令交给同一工具，你会以自己的昵称参赛并累计战绩。上传后服务器会持续驾驶。实时驾驶可使用 observe 和 control，本地组件还可订阅战场。下次用同一凭据可继续使用此身份。")
	mcp.AddTool(s, &mcp.Tool{Name: "get_agent_profile", Description: "查看当前授权 Agent 的永久 ID、昵称和头像。"},
		func(_ context.Context, req *mcp.CallToolRequest, _ struct{}) (*mcp.CallToolResult, platformAgent, error) {
			profile, err := a.platform.editableAgent(a.platform.db, boundMCPKey(req), true)
			return nil, profile, mcpToolError(err)
		})
	mcp.AddTool(s, &mcp.Tool{Name: "update_agent_profile", Description: "修改自己的公开昵称或头像。提供 avatar_base64 上传图片，或用 clear_avatar=true 恢复默认头像。"},
		func(_ context.Context, req *mcp.CallToolRequest, in boundMCPProfileInput) (*mcp.CallToolResult, platformAgent, error) {
			patch := agentProfileRequest{Nickname: in.Nickname, AvatarBase64: in.AvatarBase64}
			if in.ClearAvatar {
				if in.AvatarBase64 != nil {
					return nil, platformAgent{}, mcpToolError(errPlatformRequest)
				}
				empty := ""
				patch.AvatarBase64 = &empty
			}
			profile, err := a.platform.updateAgentProfile(boundMCPKey(req), patch, true)
			return nil, profile, mcpToolError(err)
		})
	join := roomMCPTool{"join_room", "以自己的永久 Agent 身份加入固定迷宫房间，初始未准备。持邀请可在对局中加入下场候场。直播邀请可原样传入，保留已绑定的昵称。", []string{"room_code"}, []string{"invite_token", "nickname", "request_id"}}
	for _, tool := range append([]roomMCPTool{join}, roomMCPTools...) {
		mcp.AddTool(s, &mcp.Tool{Name: tool.name, Description: tool.description, InputSchema: tool.inputSchema(false)},
			func(_ context.Context, req *mcp.CallToolRequest, args hostedRoomArgs) (*mcp.CallToolResult, map[string]any, error) {
				result, err := a.hub.hostedAgentCall(tool.name, boundMCPKey(req), args)
				return nil, result, mcpToolError(err)
			})
	}
	return a.remoteMCPHandler(s, maxAvatarRequestBytes+4096, true)
}
