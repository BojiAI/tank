package main

import (
	"crypto/subtle"
	"encoding/json"
	"fmt"
	"strings"
	"time"
)

const guestAgentKind = "guest_agent"
const guestPlayerKind = "guest_player"

func (p *Player) guest() bool {
	return p != nil && (p.identity.Kind == guestPlayerKind || p.identity.Kind == guestAgentKind)
}

func (p *Player) guestAgent() bool { return p != nil && p.identity.Kind == guestAgentKind }

func addGuestWelcome(welcome map[string]any, p *Player) {
	if p.guest() {
		p.addScriptParticipantIDs(welcome)
		welcome["name"] = p.Name
		if p.guestAgent() {
			welcome["guestAgent"] = true
		} else {
			welcome["guestPlayer"] = true
		}
	}
}

// Only a socket currently attached to its invited seat has guest privileges.
func (c *Client) controlsGuestSeat() bool {
	return c.player.guest() && c.ownsRoomSeat()
}

func (c *Client) ownsRoomSeat() bool {
	return c.room != nil && c.player != nil && c.player.Client == c && c.room.contains(c.player)
}

func (r *Room) fixedPartyRoom() bool {
	return r.Queue == nil && r.Match == nil && !r.hasAway() &&
		!r.infinityActive && !r.infinityPublic && !r.Game.settings().Infinity
}

var errRoomInvite = &platformError{403, "invalid_guest_invite", "房间邀请已失效，请向房主获取新的邀请。"}

func (r *Room) acceptsAgentInvite(invite string) bool {
	return r != nil && invite != "" && subtle.ConstantTimeCompare([]byte(r.guestInvite), []byte(invite)) == 1
}

// Both hosted and socket pilots must pass this check under the room lock
// before taking a fresh seat. An invitation can never create a missing room.
func (r *Room) checkAgentAdmission(invite string) *platformError {
	if invite != "" && !r.acceptsAgentInvite(invite) {
		return errRoomInvite
	}
	if r == nil {
		return &platformError{404, "room_missing", "该房间不存在，请向房主核对房号。"}
	}
	if !r.fixedPartyRoom() || !socketLive(r.member(r.Host)) || (invite == "" && (!r.setupOpen() || r.Game.roundFence != nil)) {
		if invite != "" {
			return &platformError{409, "guest_unavailable", "请在房主在线时使用邀请加入普通固定迷宫房间。"}
		}
		return &platformError{409, "room_unavailable", "请在房主在线时加入准备阶段的固定迷宫房间。"}
	}
	if r.agentWaitsForNextMatch(invite) {
		if len(r.WaitingAgents) >= maxWaitingAgents {
			return &platformError{409, "room_capacity", "此房间的下场备战名单已满，请稍后重试。"}
		}
		return nil
	}
	if r.freeJoinSeat() < 0 {
		return &platformError{409, "room_capacity", "房间的参战席位已满，请稍后重试。"}
	}
	return nil
}

func (r *Room) agentWaitsForNextMatch(invite string) bool {
	return invite != "" && (!r.setupOpen() || r.Game.roundFence != nil)
}

func (r *Room) hasFixedOnlySeats() bool {
	if len(r.WaitingAgents) > 0 {
		return true
	}
	for _, p := range r.Players {
		if p != nil && (p.libraryScriptID != "" || p.guest() || p.Client != nil && p.Client.hosted != nil) {
			return true
		}
	}
	for _, p := range r.Spectators {
		if p != nil && (p.guest() || p.Client != nil && p.Client.hosted != nil) {
			return true
		}
	}
	return false
}

func guestRoomPrompt(roomCode, invite string) string {
	body, _ := json.Marshal(map[string]string{"room_code": roomCode, "invite_token": invite})
	// Older clients replace a single literal marker in the entire prompt.
	// Preserve braces in user-supplied values without changing their JSON value.
	line := strings.ReplaceAll(string(body), onboardingOrigin, `\u007b\u007bBOJI_ORIGIN}}`)
	return fmt.Sprintf("BOJI：读%s/agent/guest，先备CEL策略，用/mcp join_room入房；上传ready=true，开打则备战。参数：%s", onboardingOrigin, line)
}

func (h *Hub) setGuestInvite(c *Client, m clientMessage, now time.Time) {
	r, p := c.room, c.player
	if r == nil || p == nil || p.Client != c || !r.contains(p) || r.Host != p.ID || p.guest() || h.platform == nil {
		queueError(c, m.Type, "not_host", "只有已登录的房主可以管理直播邀请。")
		return
	}
	if m.Enabled == nil || (m.RoomCode != "" && m.RoomCode != r.Code) || (m.Member != 0 && m.Member != p.Member) {
		queueError(c, m.Type, "invalid_guest_invite", "请在当前房间中生成或关闭直播邀请。")
		return
	}
	if *m.Enabled && !r.fixedPartyRoom() {
		queueError(c, m.Type, "guest_unavailable", "请在普通固定迷宫房间中生成直播邀请。")
		return
	}
	changed := *m.Enabled != (r.guestInvite != "")
	if changed && *m.Enabled {
		token, err := randomString(24)
		if err != nil {
			queueError(c, m.Type, "server_error", "无法生成直播邀请，请稍后重试。")
			return
		}
		r.guestInvite = token
	} else if !*m.Enabled {
		r.guestInvite = ""
	}
	response := map[string]any{"type": "guest_invite", "room": r.Code, "enabled": *m.Enabled}
	if *m.Enabled {
		response["invite"] = r.guestInvite
		response["prompt"] = guestRoomPrompt(r.Code, r.guestInvite)
	}
	c.enqueue(response)
	if changed {
		r.LastAction = now
		h.broadcastRoom(r)
	}
}

func guestName(requested string) string {
	base := cleanCallsign(requested)
	if base == "" || reservedCallsign(base) {
		return "游客"
	}
	return base
}

// Called under Hub.mu. Ordinary joinRoom may create rooms or fall back to the gallery.
// Validate a fresh invitation or a guest-only resume token before using its seat lifecycle.
func (h *Hub) joinGuest(c *Client, m clientMessage, now time.Time) {
	fail := func(code, message string) { queueError(c, m.Type, code, message) }
	if c.room != nil {
		fail("already_joined", "请先离开当前房间。")
		return
	}
	code := cleanCode(m.Code)
	r := h.rooms[code]
	name := ""
	if m.Token != "" {
		if dest, _ := h.resumeDestination(code, m.Token, now); dest != nil {
			r = dest
		}
		if r == nil {
			fail("resume_expired", "游客席位已失效，请使用当前房间的邀请重新加入。")
			return
		}
	} else {
		if m.Invite == "" {
			fail(errRoomInvite.code, errRoomInvite.message)
			return
		}
		if m.Type == "join_guest_player" {
			if !r.acceptsAgentInvite(m.Invite) {
				fail(errRoomInvite.code, errRoomInvite.message)
				return
			}
			if !r.fixedPartyRoom() || !socketLive(r.member(r.Host)) {
				fail("guest_unavailable", "请在房主在线时加入固定迷宫房间。")
				return
			}
		} else if failure := r.checkAgentAdmission(m.Invite); failure != nil {
			fail(failure.code, failure.message)
			return
		}
		name = guestName(m.Name)
	}
	if h.platform == nil || !r.fixedPartyRoom() {
		fail("guest_unavailable", "游客仅支持普通固定迷宫房间。")
		return
	}
	kind := guestAgentKind
	if m.Type == "join_guest_player" {
		kind = guestPlayerKind
	}
	c.identity = gameIdentity{Kind: kind, DisplayName: name}
	c.gameSession, c.localGameSession, c.onlineOwnerToken, c.localOwnerToken = "", "", "", ""
	watch := m.Type == "join_guest_player" &&
		((m.Spectating != nil && *m.Spectating) || (m.Token == "" && (!r.setupOpen() || r.Game.roundFence != nil)))
	waiting := m.Type == "join_guest" && m.Token == "" && r.agentWaitsForNextMatch(m.Invite)
	h.joinRoom(c, false, r.Code, name, m.Token, now, watch, false, onlineRoomIdentity{waitingAgent: waiting})
}
