package main

import (
	"context"
	"net/http"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

// Include the JSON-RPC envelope in addition to a fully escaped CEL script.
const maxGuestMCPBody = maxScriptMessageBytes + 4096

type guestMCPInput struct {
	hostedRoomArgs
	SeatToken string `json:"seat_token"`
}

func (a *App) guestMCPHandler() http.Handler {
	s := a.newRemoteMCPServer("当前使用游客身份。用 join_room 和房主提供的邀请入房，私下保存 seat_token。上传后服务器会持续驾驶。游客脚本实际参赛后以脚本库身份累计公开战绩，可使用回复中的 script_participant_id 查询。实时驾驶可使用 observe 和 control，本地组件还可订阅战场。要以正式身份参赛，请由主人在网页授权，下次入房用同一地址和 Agent Key 连接。")
	join := roomMCPTool{"join_room", "以游客身份加入邀请指定的房间，初始未准备。持邀请可在对局中加入下场候场。返回的私密 seat_token 用于后续操作。重试时复用同一个私密 request_id。", []string{"room_code", "invite_token"}, []string{"nickname", "request_id"}}
	guestJoin := func(_ context.Context, _ *mcp.CallToolRequest, in guestMCPInput) (*mcp.CallToolResult, map[string]any, error) {
		result, err := a.hub.hostedGuestCall("join_guest_room", in.SeatToken, in.hostedRoomArgs)
		return nil, result, mcpToolError(err)
	}
	mcp.AddTool(s, &mcp.Tool{Name: join.name, Description: join.description, InputSchema: join.inputSchema(false)}, guestJoin)
	mcp.AddTool(s, &mcp.Tool{Name: "join_guest_room", Description: "join_room 的兼容别名。", InputSchema: join.inputSchema(false)}, guestJoin)
	for _, tool := range roomMCPTools {
		mcp.AddTool(s, &mcp.Tool{Name: tool.name, Description: tool.description, InputSchema: tool.inputSchema(true)},
			func(_ context.Context, _ *mcp.CallToolRequest, in guestMCPInput) (*mcp.CallToolResult, map[string]any, error) {
				result, err := a.hub.hostedGuestCall(tool.name, in.SeatToken, in.hostedRoomArgs)
				return nil, result, mcpToolError(err)
			})
	}
	return a.remoteMCPHandler(s, maxGuestMCPBody, false)
}
