package main

import (
	"crypto/sha256"
	"time"
)

var errHostedAgentSeat = &platformError{409, "not_joined", "此授权还没有参战席位，请先加入房间。"}
var errAgentInRoom = &platformError{409, "agent_in_room", "该 Agent 已有参战席位，请先离开原房间。"}

func (h *Hub) hasHostedParticipant(id string) bool {
	for _, c := range h.hostedAgents {
		if c.identity.ParticipantID == id {
			return true
		}
	}
	return false
}

// resolveGame uses the revocation-aware platform cache shared with WebSocket
// pilots. Both a disconnected strategy and a polling pilot keep the same ID.
func (h *Hub) refreshHostedIdentity(c *Client) bool {
	if c.player.guestAgent() {
		return true
	}
	id, err := h.platform.resolveGame(rankedGame, c.gameSession)
	if err != nil || id.Kind != "agent" || id.ParticipantID != c.player.identity.ParticipantID {
		return false
	}
	c.identity = id
	if c.room.refreshSeatIdentity(c.player, id) {
		h.broadcastRoom(c.room)
	}
	return true
}

func (h *Hub) hasHostedAgent(key string) bool {
	if !validPlatformToken(key) {
		return false
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	c := h.hostedAgents[sha256.Sum256([]byte(key))]
	return !h.closed && c != nil && c.ownsRoomSeat() && h.validRoomConnection(c)
}

// Called under Hub.mu. Include reserved WebSocket seats so a reconnect cannot
// create two scoring tanks for the same permanent Agent.
func (h *Hub) checkHostedAgentJoin(code, id, invite string) *platformError {
	if failure := h.rooms[code].checkAgentAdmission(invite); failure != nil {
		return failure
	}
	for _, other := range h.rooms {
		for _, p := range other.members() {
			if p.identity.ParticipantID == id {
				return errAgentInRoom
			}
		}
	}
	return nil
}

func (h *Hub) activeHostedAgent(digest [32]byte, now time.Time) *Client {
	c := h.hostedAgents[digest]
	if c != nil && !h.refreshHostedIdentity(c) {
		r := c.room
		h.expirePlayer(r, c.player.ID)
		h.broadcastRoom(r)
		return nil
	}
	return c
}

func (h *Hub) existingHostedAgentCall(c *Client, tool string, args hostedRoomArgs, now time.Time) (map[string]any, error) {
	if tool == "join_room" {
		code := cleanCode(args.RoomCode)
		if args.InviteToken != "" && (code != c.room.Code || !c.room.acceptsAgentInvite(args.InviteToken)) {
			return nil, errRoomInvite
		}
		if code != c.room.Code && code != c.hosted.joinCode {
			return nil, errAgentInRoom
		}
		if !c.hosted.allow(now) {
			return nil, errPlatformRate
		}
		c.touchHostedSeat(now)
		return hostedSeatStatus(c), nil
	}
	return h.runHostedSeatCommand(c, tool, args, now)
}

func (h *Hub) hostedAgentCall(tool, key string, args hostedRoomArgs) (map[string]any, error) {
	if !validPlatformToken(key) {
		return nil, errPlatformAuth
	}
	digest := sha256.Sum256([]byte(key))
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.closed || h.platform == nil {
		return nil, errHostedUnavailable
	}
	if c := h.activeHostedAgent(digest, time.Now()); c != nil {
		return h.existingHostedAgentCall(c, tool, args, time.Now())
	}
	// Check the harness before exposing a room's status. Allocate a game
	// session only for a viable admission. Database I/O releases the game lock.
	h.mu.Unlock()
	profile, err := h.platform.editableAgent(h.platform.db, key, true)
	h.mu.Lock()
	if err != nil {
		return nil, err
	}
	if tool != "join_room" {
		return nil, errHostedAgentSeat
	}
	code := cleanCode(args.RoomCode)
	if !validCode(code) {
		return nil, errPlatformRequest
	}
	if c := h.activeHostedAgent(digest, time.Now()); c != nil {
		return h.existingHostedAgentCall(c, tool, args, time.Now())
	}
	if failure := h.checkHostedAgentJoin(code, profile.AgentID, args.InviteToken); failure != nil {
		return nil, failure
	}
	h.mu.Unlock()
	session, err := h.platform.issueGameSession(rankedGame, key, true)
	h.mu.Lock()
	if err != nil {
		return nil, err
	}
	now := time.Now()
	if h.closed {
		return nil, errHostedUnavailable
	}
	if c := h.activeHostedAgent(digest, time.Now()); c != nil {
		return h.existingHostedAgentCall(c, tool, args, now)
	}
	if failure := h.checkHostedAgentJoin(code, session.ParticipantID, args.InviteToken); failure != nil {
		return nil, failure
	}
	c := newHostedController(&hostedSeat{tokenKey: digest, joinCode: code, lastUse: now}, now)
	// Use ordinary admission to bind participation, profile and round scoring.
	m := clientMessage{Type: "join", Code: code, Invite: args.InviteToken, gameCredentials: gameCredentials{GameSession: session.GameSession}}
	if err := h.handleMessageLocked(c, m, now); err != nil {
		return nil, errHostedUnavailable
	}
	if c.hosted.commandErr != nil {
		return nil, c.hosted.commandErr
	}
	if !c.ownsRoomSeat() {
		return nil, errHostedUnavailable
	}
	if h.hostedAgents == nil {
		h.hostedAgents = make(map[[32]byte]*Client)
	}
	h.hostedAgents[digest] = c
	return hostedSeatStatus(c), nil
}
