package main

import (
	"crypto/sha256"
	"encoding/json"
	"math"
	"regexp"
	"time"
)

const hostedSeatCallsPerSecond = 20

var hostedRequestID = regexp.MustCompile(`^[A-Za-z0-9_-]{32,128}$`)
var errGuestSeat = &platformError{401, "invalid_seat", "游客席位已失效，请使用房主的邀请重新入房。"}
var errHostedUnavailable = &platformError{503, "unavailable", "房间暂时不可用。"}

type hostedRoomArgs struct {
	ColorIndex  *int    `json:"color_index"`
	RoomCode    string  `json:"room_code"`
	InviteToken string  `json:"invite_token"`
	Nickname    string  `json:"nickname"`
	RequestID   string  `json:"request_id"`
	Source      string  `json:"source"`
	Model       string  `json:"model"`
	Harness     string  `json:"harness"`
	Ready       *bool   `json:"ready"`
	Full        bool    `json:"full"`
	Forward     bool    `json:"forward"`
	Reverse     bool    `json:"reverse"`
	Left        bool    `json:"left"`
	Right       bool    `json:"right"`
	Fire        bool    `json:"fire"`
	AimX        float64 `json:"aimX"`
	AimY        float64 `json:"aimY"`
	Seq         uint64  `json:"seq"`
}

// Transport-specific state only. Room membership, input, readiness and the CEL
// driver belong to the same Player used by WebSocket pilots.
type hostedSeat struct {
	tokenKey, joinKey      [32]byte
	joinCode, joinNickname string
	lastUse, callWindow    time.Time
	calls                  int
	lastSeq                uint64 // Transport ordering survives round resets of Player.Input.
	inMatch, busy          bool
	commandErr             *platformError
	scriptMessage          string
}

func newHostedController(seat *hostedSeat, now time.Time) *Client {
	return &Client{hosted: seat, done: make(chan struct{}), born: now, mapGeneration: -1}
}

func (s *hostedSeat) receive(packet any) {
	m, ok := packet.(map[string]any)
	if !ok {
		return
	}
	if m["type"] == "script_status" {
		if m["status"] == "failed" {
			s.scriptMessage, _ = m["message"].(string)
		} else if m["status"] == "active" || m["status"] == "manual" {
			s.scriptMessage = ""
		}
		return
	}
	if m["type"] != "error" {
		return
	}
	code, _ := m["code"].(string)
	message, _ := m["message"].(string)
	status := 409
	switch code {
	case "invalid_guest_invite", "guest_restricted":
		status = 403
	case "bad_script", "bad_code", "bad_name", "bad_model", "bad_harness":
		status = 400
	case "action_rate", "script_busy", "script_full":
		status = 429
	case "server_error", "server_full", "script_store_unavailable":
		status = 503
	case "not_joined", "login_required":
		status = 401
	}
	s.commandErr = &platformError{status, code, message}
}

func (s *hostedSeat) allow(now time.Time) bool {
	if now.Sub(s.callWindow) >= time.Second {
		s.callWindow, s.calls = now, 0
	}
	if s.calls >= hostedSeatCallsPerSecond {
		return false
	}
	s.calls++
	return true
}

func (c *Client) runningHostedScript() bool {
	return !c.player.Spectating && c.player.script != nil && !c.room.setupOpen()
}

func (c *Client) touchHostedSeat(now time.Time) {
	if now.After(c.hosted.lastUse) {
		c.hosted.lastUse = now
	}
	if now.After(c.room.LastAction) {
		c.room.LastAction = now
	}
}

// The host's start consumes readiness. Retain an installed driver throughout
// countdown, play, inter-round transitions and settlement. Start a fresh
// room activity through settlement, including delayed durable settlement.
func (c *Client) maintainHostedLease(now time.Time) {
	running := c.runningHostedScript()
	if running || c.hosted.inMatch {
		c.touchHostedSeat(now)
	}
	c.hosted.inMatch = running
}

func (h *Hub) forgetHostedSeat(c *Client) {
	if s := c.hosted; s != nil {
		if c.identity.Kind == "agent" {
			delete(h.hostedAgents, s.tokenKey)
		} else {
			delete(h.hostedGuests, s.tokenKey)
			delete(h.hostedJoins, s.joinKey)
		}
		c.stop()
	}
}

func (h *Hub) hostedGuestLocked(token string, now time.Time) *Client {
	if h.closed || len(token) != 43 { // randomString(32), unpadded base64url
		return nil
	}
	c := h.hostedGuests[sha256.Sum256([]byte(token))]
	if c == nil || !c.controlsGuestSeat() {
		return nil
	}
	return c
}

func (h *Hub) hasHostedGuest(token string) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.hostedGuestLocked(token, time.Now()) != nil
}

func hostedSeatStatus(c *Client) map[string]any {
	p := c.player
	status := "manual"
	if p.script != nil {
		status = "active"
		if p.script.runner.failed {
			status = "failed"
		}
	}
	result := map[string]any{"room": c.room.Code, "phase": c.room.Game.Phase, "member": p.Member,
		"tank_id": p.ID, "display_name": p.Name, "guest_agent": p.guestAgent(), "spectating": p.Spectating,
		"ready": p.Ready, "script_status": status, "seq": c.hosted.lastSeq}
	if p.ColorIndex != nil {
		result["color_index"] = *p.ColorIndex
	} else {
		result["color_index"] = -1
	}
	r := c.room
	rules := r.Game.settings()
	color := p.roomColor(rules)
	if !p.Spectating && r.fixedPartyRoom() {
		var tanks *[maxTanks]*Tank
		if !r.setupOpen() {
			tanks = &r.Game.Tanks
		}
		color = uniqueCombatColors(r.Players, tanks, rules)[p.ID]
	}
	result["color"] = color
	result["color_palette"] = tankColors
	if c.room.fixedPartyRoom() {
		result["auto_start"] = !c.room.manualStart
	}
	if p.waitingAgent {
		result["waiting_for_next_match"] = true
		result["seat_role"] = "waiting"
		result["next_match_ready"] = p.nextScript != nil && p.nextScript.ready
		result["next_ready"] = p.nextScript != nil && p.nextScript.ready
	}
	if p.guest() && p.script != nil && p.script.archiveID != "" {
		result["script_participant_id"] = p.script.archiveID
	}
	if p.nextScript != nil {
		if id := p.nextScript.driver.archiveID; p.guest() && id != "" {
			result["next_script_participant_id"] = id
		}
		result["next_script_status"] = "queued"
	}
	now := time.Now()
	if ms := remainingMillis(p.scriptReadyAt, now); ms > 0 {
		result["auto_ready_ms"] = ms
	}
	if ms := remainingMillis(c.room.startAt, now); ms > 0 {
		result["start_countdown_ms"] = ms
	}
	if p.identity.Kind == "agent" {
		result["agent_id"] = p.identity.ParticipantID
	}
	if status == "failed" && c.hosted.scriptMessage != "" {
		result["script_message"] = c.hosted.scriptMessage
	}
	return result
}

// Idempotency keys are private, independently generated by each client. Scope
// the replay credential to one invite. Retain it only while the seat exists.
func (h *Hub) joinHostedGuest(args hostedRoomArgs, now time.Time) (map[string]any, error) {
	if !validCode(cleanCode(args.RoomCode)) || args.InviteToken == "" || len(args.InviteToken) > 128 ||
		len(args.Nickname) > 256 || args.RequestID != "" && !hostedRequestID.MatchString(args.RequestID) {
		return nil, errPlatformRequest
	}
	code := cleanCode(args.RoomCode)
	var joinKey [32]byte
	if args.RequestID != "" {
		joinKey = sha256.Sum256([]byte(args.InviteToken + "\x00" + args.RequestID))
		if existing := h.hostedJoins[joinKey]; existing != nil {
			if !existing.room.acceptsAgentInvite(args.InviteToken) {
				return nil, errRoomInvite
			}
			if existing.hosted.joinCode != code || existing.hosted.joinNickname != args.Nickname {
				return nil, &platformError{409, "request_conflict", "请使用与原入房请求相同的参数。"}
			}
			if !existing.hosted.allow(now) {
				return nil, errPlatformRate
			}
			existing.touchHostedSeat(now)
			result := hostedSeatStatus(existing)
			result["seat_token"] = existing.player.Token
			return result, nil
		}
	}
	s := &hostedSeat{joinKey: joinKey, joinCode: code, joinNickname: args.Nickname, lastUse: now}
	c := newHostedController(s, now)
	h.joinGuest(c, clientMessage{Type: "join_guest", Code: code, Name: args.Nickname, Invite: args.InviteToken}, now)
	if s.commandErr != nil {
		return nil, s.commandErr
	}
	if !c.controlsGuestSeat() {
		return nil, errHostedUnavailable
	}
	s.tokenKey = sha256.Sum256([]byte(c.player.Token))
	if h.hostedGuests == nil {
		h.hostedGuests = make(map[[32]byte]*Client)
		h.hostedJoins = make(map[[32]byte]*Client)
	}
	h.hostedGuests[s.tokenKey] = c
	if args.RequestID != "" {
		h.hostedJoins[joinKey] = c
	}
	result := hostedSeatStatus(c)
	result["seat_token"] = c.player.Token
	return result, nil
}

func (h *Hub) hostedObservation(c *Client, full bool) (map[string]any, error) {
	r := c.room
	if r.Game.roundFence.blocked() {
		return nil, &platformError{409, "settling_round", "正在保存回合战绩，请稍后重试。"}
	}
	result := hostedSeatStatus(c)
	state := h.stateWire(r)
	if full && state.Generation > 0 {
		state.World = &r.Game.World
	}
	// Both wire objects may reference live simulation or reusable buffers.
	// Freeze this read under the lock; caller serialization happens later.
	stateData, ok := encodePacket(state)
	if !ok {
		return nil, errHostedUnavailable
	}
	rosterData, ok := encodePacket(h.roomWire(r))
	if !ok {
		return nil, errHostedUnavailable
	}
	result["state"], result["roster"] = json.RawMessage(stateData), json.RawMessage(rosterData)
	return result, nil
}

func hostedControl(c *Client, args hostedRoomArgs) (Input, error) {
	p, r := c.player, c.room
	if p.Spectating || p.script != nil || r.Game.Phase != "countdown" && r.Game.Phase != "playing" {
		return Input{}, &platformError{409, "control_unavailable", "请在倒计时或进行中的对局中驾驶自己的实时席位。"}
	}
	if args.AimX < -1 || args.AimX > 1 || args.AimY < -1 || args.AimY > 1 || math.IsNaN(args.AimX) || math.IsNaN(args.AimY) {
		return Input{}, errPlatformRequest
	}
	seq := args.Seq
	if seq == 0 {
		seq = c.hosted.lastSeq + 1
	}
	if seq <= c.hosted.lastSeq {
		return Input{}, &platformError{409, "stale_input", "控制序号已过期，请重新观察后发送新的输入。"}
	}
	return Input{Seq: seq, Forward: args.Forward, Reverse: args.Reverse, Left: args.Left,
		Right: args.Right, Fire: args.Fire, AimX: args.AimX, AimY: args.AimY}, nil
}

func (h *Hub) hostedGuestCall(tool, token string, args hostedRoomArgs) (map[string]any, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	now := time.Now()
	if h.closed {
		return nil, errHostedUnavailable
	}
	if tool == "join_guest_room" {
		if token != "" {
			return nil, errPlatformRequest
		}
		return h.joinHostedGuest(args, now)
	}
	c := h.hostedGuestLocked(token, now)
	if c == nil {
		return nil, errGuestSeat
	}
	return h.runHostedSeatCommand(c, tool, args, now)
}

// Called under Hub.mu for an already authenticated controller of either kind.
func (h *Hub) runHostedSeatCommand(c *Client, tool string, args hostedRoomArgs, now time.Time) (map[string]any, error) {
	s := c.hosted
	if !s.allow(now) {
		return nil, errPlatformRate
	}
	if tool == "observe" {
		c.touchHostedSeat(now)
		return h.hostedObservation(c, args.Full)
	}
	if s.busy {
		return nil, &platformError{409, "seat_busy", "席位正在处理另一项操作，请稍后重试。"}
	}
	m := clientMessage{RoomCode: c.room.Code, Member: c.player.Member}
	switch tool {
	case "set_color":
		m.Type, m.ColorIndex = "paint", args.ColorIndex
	case "set_ready":
		m.Type, m.Ready = "ready", args.Ready == nil || *args.Ready
	case "upload_cel_script":
		m.Type, m.Source, m.Model, m.Harness = "script_upload", args.Source, args.Model, args.Harness
		m.readyAfterScript = args.Ready != nil && *args.Ready
	case "remove_cel_script":
		m.Type = "script_remove"
	case "control":
		in, err := hostedControl(c, args)
		if err != nil {
			return nil, err
		}
		m.Type, m.Input = "input", in
	case "leave_room":
		m.Type = "leave"
	default:
		return nil, errPlatformRequest
	}
	// Compilation temporarily releases Hub.mu. Other mutations on this seat
	// wait for a retry; host actions still pass normal seat revalidation.
	s.commandErr, s.busy = nil, true
	defer func() { s.busy = false }()
	if err := h.handleMessageLocked(c, m, now); err != nil {
		return nil, errPlatformRate
	}
	if s.commandErr != nil {
		return nil, s.commandErr
	}
	if tool == "leave_room" {
		return map[string]any{"left": true}, nil
	}
	if h.closed || !c.ownsRoomSeat() {
		if c.identity.Kind == "agent" {
			return nil, errHostedAgentSeat
		}
		return nil, errGuestSeat
	}
	if tool == "control" {
		s.lastSeq = c.player.Input.Seq
	}
	c.touchHostedSeat(now)
	return hostedSeatStatus(c), nil
}
