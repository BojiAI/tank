package main

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"
)

const reconnectGrace = 20 * time.Second
const roomIdleLimit = 30 * time.Minute
const inputTimeout = 350 * time.Millisecond
const clientMessageLimit = 100
const clientActionLimit = 8
const socketHeartbeatInterval = 10 * time.Second
const roomTransportIdle = socketHeartbeatInterval + 2*time.Second

// Keep kick tombstones beyond the entire reconnect window, even if the removal
// notification was lost. This is not an IP/account ban; fresh manual joins work.
const kickNoticeTTL = 2 * time.Minute
const maxKickNotices = 1024

type Player struct {
	identity gameIdentity
	Away     *MatchTravel // Reserved in a private lobby while playing a queue match.
	Return   *MatchTravel // Only present on the travelling match identity.

	ChatTokens     float64
	ChatAt         time.Time
	Spectating     bool    // A room member without a combat seat.
	Controller     *Player // Local P2 controller may itself be spectating.
	spectatorColor string  // Preserve automatic FFA paint while the combat seat is absent.

	Kind                    string // Empty/human = remote pilot; local = second keyboard pilot; bot = server AI.
	Owner                   int    // Primary pilot whose socket controls a local pilot.
	ColorIndex              *int   // Optional FFA palette identity; owner-scoped for online humans.
	Team                    int    // 0 = individual free-for-all; 1..4 = shared side.
	Difficulty              string
	ID                      int
	Member                  uint64 // Public seat-incarnation ID; never a credential.
	Name, Token             string
	PublicToken             string `json:"-"` // Durable online callsign owner, sent only to this controller.
	Client                  *Client
	Ready                   bool
	Input                   Input
	FirePending             bool // Coalesce fire edges until the next tick; never replay a backlog.
	InputAt, DisconnectedAt time.Time
	script                  *strategyDriver
	nextScript              *queuedRoomScript
	waitingAgent            bool
	platformScript          bool
	libraryScriptID         string
	scriptRevision          uint64
	scriptReadyAt           time.Time
	scriptAutoReadyOff      bool
}
type Room struct {
	pendingRoundFailures [maxTanks]error
	guestInvite          string // Reusable invitation, disclosed only to the room host.
	directoryID          string // Opaque public listing incarnation. Empty for invite-only rooms.
	Queue                *QueueTicket
	Match                *QueueMatch

	Chat             []ChatMessage
	OpponentChat     []ChatMessage
	NextChat         uint64
	NextOpponentChat uint64
	Code             string
	Host             int
	humanHosted      bool
	Players          [maxTanks]*Player
	Spectators       map[int]*Player
	WaitingAgents    map[int]*Player
	NextViewerID     int
	RoleVersion      int
	Game             *Game
	LastAction       time.Time
	NextMember       uint64
	Kicked           map[[32]byte]time.Time

	infinityActive         bool
	infinityPublic         bool
	infinityGeneration     uint64
	nextStandingsBroadcast time.Time

	manualStart       bool // Fixed rooms count down automatically unless the host opts out.
	startAt           time.Time
	startPlayers      [maxTanks]*Player
	startHost         *Player
	scriptMatchSerial uint64

	strategies matchStrategies
	state      stateScratch // reusable snapshot buffers; encoded before reuse
	stateDirty bool         // Idle snapshots are sent on room changes.
}
type Client struct {
	hosted                        *hostedSeat // Server-hosted controller, guarded by Hub.mu.
	identity                      gameIdentity
	localParticipant              string
	localRoundExpiry              int64
	gameSession, localGameSession string
	accountFailureSeat            *int
	callsignConflicts             []callsignConflict // Admission-only metadata before the joined read loop.
	callsignReserved              bool
	onlineOwnerToken              string // Durable owner retained across room transitions; guarded by Hub.mu.
	accountRevoked                bool   // Terminal even before the delayed transport close flushes its notice.
	independentAccounts           bool
	localOwnerToken               string
	ws                            *wsConn
	sourceIP                      string // IPv4 address or IPv6 prefix fixed at admission.
	requireVersion                bool   // Real WebSocket clients must complete the version handshake.
	versionOK                     bool
	send                          chan []byte
	updates                       chan snapshotFrame // Replaceable snapshots; reliable messages stay in send.
	done                          chan struct{}
	stopOnce                      sync.Once
	room                          *Room // Everything below is guarded by Hub.mu.
	player                        *Player
	mapGeneration                 int
	msgWindow                     time.Time
	msgCount, actionCount         int
	secondaryInputCount           int
	born                          time.Time
	kickedRoom                    string // Terminal for this socket, protected by Hub.mu.
}

func (c *Client) stop() {
	c.stopOnce.Do(func() {
		close(c.done)
		if c.ws != nil {
			c.ws.close()
		}
	})
}
func encodePacket(v any) ([]byte, bool) { data, err := json.Marshal(v); return data, err == nil }
func (c *Client) enqueue(v any) bool {
	if c.hosted != nil {
		c.hosted.receive(v)
		return true
	}
	data, ok := encodePacket(v)
	if !ok {
		return false
	}
	return c.enqueueBytes(data)
}
func (c *Client) enqueueBytes(data []byte) bool {
	if c.hosted != nil {
		return true // Hosted controllers read the authoritative state on demand.
	}
	select {
	case <-c.done:
		return false
	default:
	}
	select {
	case c.send <- data:
		return true
	default:
		c.stop()
		return false
	}
}

// Keep only the newest replaceable snapshot if a connection falls behind.
// Maze-bearing snapshots use the reliable queue so coalescing cannot drop a map.
func (c *Client) enqueueState(v any, reliable bool) bool {
	data, ok := encodePacket(v)
	if !ok {
		return false
	}
	return c.enqueueStateFrame(snapshotFrame{data: data}, reliable)
}
func (c *Client) enqueueStateFrame(frame snapshotFrame, reliable bool) bool {
	if c.updates == nil {
		return c.enqueueBytes(frame.data)
	}
	select {
	case <-c.done:
		return false
	default:
	}
	if reliable {
		select {
		case <-c.updates:
		default:
		}
		return c.enqueueBytes(frame.data)
	}
	select {
	case <-c.updates:
	default:
	}
	select {
	case c.updates <- frame:
		return true
	default:
		return false
	}
}
func (c *Client) writeLoop() {
	defer c.stop()
	heartbeat := time.NewTicker(socketHeartbeatInterval)
	defer heartbeat.Stop()
	for {
		// Reliable room/world/control messages precede replaceable snapshots.
		select {
		case <-c.done:
			return
		case msg := <-c.send:
			if err := c.ws.writeText(msg); err != nil {
				return
			}
			continue
		default:
		}
		select {
		case <-c.done:
			return
		case msg := <-c.updates:
			if err := c.ws.writeText(msg.data); err != nil {
				return
			}
		case msg := <-c.send:
			if err := c.ws.writeText(msg); err != nil {
				return
			}
		case <-heartbeat.C:
			if err := c.ws.ping(); err != nil {
				return
			}
		}
	}
}

type Hub struct {
	hostedAgents           map[[32]byte]*Client // Per-harness key digest; independent from guest credentials.
	hostedGuests           map[[32]byte]*Client
	hostedJoins            map[[32]byte]*Client
	timings                tickTimings
	roomSteps              []roomTickStep // Scratch for independent fixed-maze rooms, under mu.
	legacyAdmission        bool           // Only set by fixtures covering the archived callsign protocol.
	matchmakingEnabled     bool           // New rooms use direct admission while public queues are paused.
	rounds                 *roundStore
	ranked                 *rankedStore
	platform               *platformStore
	callsigns              *onlineCallsignRegistry
	resumeRoutes           map[resumeRouteKey]resumeRoute
	revokedRoomTokens      map[[32]byte]time.Time
	publicInfinityRequests map[*Room]*Client

	queues                         map[uint64]*QueueTicket
	nextQueueID                    uint64
	nextQueueScan, nextQueueStatus time.Time

	mu       sync.Mutex
	rooms    map[string]*Room
	clients  map[*Client]bool
	maxRooms int
	closed   bool
}

func newRoomHub(maxRooms int) *Hub {
	return &Hub{callsigns: newOnlineCallsignRegistry(), rooms: map[string]*Room{}, clients: map[*Client]bool{}, maxRooms: maxRooms, queues: map[uint64]*QueueTicket{}}
}
func randomString(n int) (string, error) {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(b), nil
}
func roomCode() (string, error) {
	const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789" // 32 symbols, no modulo bias.
	b := make([]byte, 6)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	for i := range b {
		b[i] = chars[int(b[i])%len(chars)]
	}
	return string(b), nil
}
func cleanCallsign(name string) string {
	var out []rune
	for _, r := range strings.TrimSpace(name) {
		if unicode.IsLetter(r) || unicode.IsDigit(r) || r == ' ' || r == '_' || r == '-' || r == '#' || r == '.' {
			out = append(out, r)
		}
		if len(out) >= 16 {
			break
		}
	}
	return strings.Join(strings.Fields(string(out)), " ")
}
func cleanName(name string) string {
	s := cleanCallsign(name)
	if s == "" {
		s = "Player 1"
	}
	return s
}

// Room names are arbitrary single-line UTF-8 text. A bounded length prevents
// unbounded keys/URLs; spaces, punctuation, emoji and non-Latin scripts are valid.
const maxRoomRunes = 128

func cleanCode(s string) string {
	s = strings.TrimFunc(s, func(r rune) bool { return unicode.IsSpace(r) || r == '\uFEFF' })
	// Keep the old random-code invitations case-insensitive. Other names retain
	// their exact case and spelling; never strip punctuation or URL characters.
	upper := strings.ToUpper(s)
	legacy := len(s) == 6 && len(upper) == 6
	for _, r := range upper {
		if !strings.ContainsRune("ABCDEFGHJKLMNPQRSTUVWXYZ23456789", r) {
			legacy = false
			break
		}
	}
	if legacy {
		return upper
	}
	return s
}
func validCode(s string) bool {
	if !utf8.ValidString(s) || s == "" || utf8.RuneCountInString(s) > maxRoomRunes {
		return false
	}
	visible := false
	for _, r := range s {
		if unicode.IsControl(r) || r == '\u2028' || r == '\u2029' {
			return false
		}
		if !unicode.IsSpace(r) && !unicode.Is(unicode.Cf, r) {
			visible = true
		}
	}
	return visible
}
func roomError(code, message string) map[string]any {
	return map[string]any{"type": "error", "code": code, "message": message}
}

func versionError() map[string]any {
	v := roomError("version_mismatch", fmt.Sprintf("服务器需要 BOJI 协议 %d。请更新应用或重新加载页面后再加入。", protocolVersion))
	v["action"] = "version"
	v["serverVersion"] = version
	v["protocol"] = protocolVersion
	return v
}
func (h *Hub) addClient(c *Client) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.closed || len(h.clients) >= h.maxRooms*maxRoomMembers+32 {
		return false
	}
	h.clients[c] = true
	return true
}
func (h *Hub) removeClient(c *Client) {
	h.mu.Lock()
	defer h.mu.Unlock()
	delete(h.clients, c)
	p, r := c.player, c.room
	if p == nil || r == nil || p.Client != c {
		return
	}
	h.detachController(r, p, time.Now())
	h.electHost(r)
	h.broadcastRoom(r)
}

func (h *Hub) detachController(r *Room, p *Player, now time.Time) {
	if r.Queue != nil && r.Queue.involves(p) {
		h.cancelQueue(r, "A party member disconnected. Rejoin the queue when everyone is connected.")
	}
	p.Client = nil
	p.scriptReadyAt = time.Time{}
	p.Ready = false
	if r.Match != nil && r.Match.Rematch != nil {
		delete(r.Match.Rematch, p.Member)
	}
	for _, other := range r.members() {
		if other != nil && other.Kind == "local" && other.Owner == p.ID {
			other.Input = Input{}
			other.FirePending = false
		}
	}
	p.Input = Input{}
	p.FirePending = false
	if p.script != nil && r.rankedMatch() == nil {
		p.script.runner.resetInput()
	}
	p.DisconnectedAt = now
}
func (h *Hub) canInheritRoom(p *Player) bool {
	return p.Kind != "bot" && p.Kind != "local" &&
		(p.identity.Kind == "human" || h.platform == nil && p.identity.Kind == "") &&
		h.platform.permitsRoomHost(p.identity)
}

func (h *Hub) canManageRoom(p *Player) bool {
	return h.canInheritRoom(p) && socketLive(p) && p.Client.hosted == nil
}

func (h *Hub) electHost(r *Room) {
	if r.Match != nil {
		r.Host = -1
		return
	}
	if p := r.member(r.Host); p != nil && (p.Away != nil || h.canManageRoom(p)) {
		return
	}
	r.Host = -1
	// Combat members precede spectators.
	for _, p := range r.members() {
		if h.canManageRoom(p) {
			r.Host = p.ID
			r.humanHosted = true
			break
		}
	}
}

// Disconnected humans retain their chance to reconnect until their seat expires.
func (h *Hub) closeOrphanedRoom(r *Room, now time.Time) bool {
	if !r.humanHosted || r.Host >= 0 || r.Match != nil || r.hasAway() {
		return false
	}
	for _, p := range r.members() {
		if h.canInheritRoom(p) {
			return false
		}
	}
	h.cancelQueue(r, "房间已关闭。")
	h.closeSharedRoom(r, now, func(*Client) map[string]any {
		return map[string]any{"type": "room_offline", "room": r.Code, "dissolved": true,
			"message": "房主已离开，房间没有真人接任，已解散。"}
	})
	return true
}
func connectedPlayers(r *Room) int {
	n := 0
	for _, p := range r.members() {
		if p.Client != nil {
			n++
		}
	}
	return n
}
func (r *Room) setupOpen() bool {
	return !r.infinityActive && (r.Game.Phase == "lobby" || r.Game.Phase == "matchOver")
}
func canStart(r *Room) bool {
	if r.Queue != nil || r.Match != nil || r.hasAway() {
		return false
	}
	if !r.setupOpen() {
		return false
	}
	if connectedPlayers(r) < 1 || r.lineupError() != "" {
		return false
	}
	infinity := r.Game.settings().Infinity
	if !infinity && !r.infinityPublic {
		return r.fixedPlayersReady()
	}
	for _, p := range r.Players {
		if p != nil && p.Client != nil && p.ID != r.Host && !p.Ready &&
			(!infinity || infinityCanPlay(p)) {
			return false
		}
	}
	return true
}

// The caller holds Hub.mu, so the private receipt is ordered before any
// subsequent host start or roster edit that consumes the readiness decision.
func (h *Hub) setRoomReady(c *Client, m clientMessage, now time.Time) {
	r, p := c.room, c.player
	if p != nil && p.waitingAgent && c.ownsRoomSeat() {
		if m.RoomCode != r.Code || m.Member != p.Member {
			queueError(c, m.Type, "not_owned", "房间或席位已变更，请重新查看房间状态。")
		} else if p.nextScript == nil {
			queueError(c, m.Type, "script_required", "请先上传下场使用的脚本。")
		} else {
			p.nextScript.ready = m.Ready
			c.enqueue(map[string]any{"type": "ready_status", "room": r.Code, "member": p.Member, "ready": false, "nextReady": m.Ready})
			h.broadcastRoomAt(r, now)
		}
		return
	}
	scoped := m.Member != 0 || m.RoomCode != ""
	if r == nil || p == nil || p.Client != c || !r.contains(p) || p.Spectating || !r.setupOpen() {
		if scoped {
			queueError(c, m.Type, "ready_unavailable", "请在房间准备阶段更改参战席位的准备状态。")
		}
		return
	}
	if scoped && (m.RoomCode != r.Code || m.Member != p.Member) {
		queueError(c, m.Type, "not_owned", "房间或席位已变更，请重新查看房间状态。")
		return
	}
	p.Ready = m.Ready
	p.scriptAutoReadyOff = !m.Ready
	p.scriptReadyAt = time.Time{}
	r.LastAction = now
	if scoped {
		c.enqueue(map[string]any{"type": "ready_status", "room": r.Code, "member": p.Member, "ready": p.Ready})
	}
	h.broadcastRoomAt(r, now)
}

func (h *Hub) broadcastRoom(r *Room) {
	h.broadcastRoomAt(r, time.Now())
}

func (h *Hub) broadcastRoomAt(r *Room, now time.Time) {
	if r.Game.roundFence.blocked() {
		return
	}
	h.admitWaitingAgents(r, now)
	r.refreshSetupTimers(now)
	if b := r.Game.roomBoard; b != nil {
		b.changed.Store(false)
	}
	if r.Game.Phase == "lobby" || r.Game.Phase == "matchOver" {
		r.stateDirty = true
	}
	// Every controller receives the same metadata. Encode it once into immutable
	// bytes so a full spectator gallery does not repeat JSON work per socket.
	data, ok := encodePacket(h.roomWireAt(r, now))
	if !ok {
		return
	}
	for _, p := range r.members() {
		if p.Client != nil {
			p.Client.enqueueBytes(data)
		}
	}
}
func (h *Hub) expirePlayer(r *Room, id int) {
	p := r.member(id)
	if p == nil {
		return
	}
	if r.Queue != nil && r.Queue.involves(p) {
		h.cancelQueue(r, "A party member left. The party search was cancelled.")
	}
	if p.Kind == "local" && p.Controller != nil && p.Controller.Client != nil {
		p.Controller.Client.localGameSession = ""
	}
	if p.Return != nil {
		h.abandonTravel(p.Return)
	}
	for _, other := range r.members() {
		if other.Kind == "local" && other.Owner == id {
			h.expirePlayer(r, other.ID)
		}
	}
	if p.Client != nil {
		h.forgetHostedSeat(p.Client)
		p.Client.room = nil
		p.Client.player = nil
	}
	p.Input = Input{}
	p.FirePending = false
	p.Ready = false
	p.Client = nil
	if p.Spectating {
		r.removeViewer(p)
	} else {
		oldTank := r.Game.Tanks[id]
		r.clearCombatSeat(id)
		r.Game.Tanks[id] = oldTank // Retain the eliminated wreck/history until the next round.
		r.Players[id] = nil
	}
	h.electHost(r)
}
func kickedMessage(code string) map[string]any {
	return map[string]any{"type": "kicked", "room": code, "message": "房主已将你移出房间，自动重连已停止。"}
}
func (r *Room) rememberKick(token string, now time.Time) {
	if r.Kicked == nil {
		r.Kicked = make(map[[32]byte]time.Time)
	}
	for key, until := range r.Kicked {
		if !now.Before(until) {
			delete(r.Kicked, key)
		}
	}
	// Independent of room age and host churn, retained metadata is bounded.
	if len(r.Kicked) >= maxKickNotices {
		var oldest [32]byte
		var earliest time.Time
		for key, until := range r.Kicked {
			if earliest.IsZero() || until.Before(earliest) {
				oldest, earliest = key, until
			}
		}
		delete(r.Kicked, oldest)
	}
	r.Kicked[sha256.Sum256([]byte(token))] = now.Add(kickNoticeTTL)
}
func (h *Hub) kick(c *Client, target *int, member uint64, now time.Time) {
	fail := func(code, text string) {
		msg := roomError(code, text)
		msg["action"] = "kick"
		c.enqueue(msg)
	}
	r, host := c.room, c.player
	if r == nil || host == nil || host.Client != c || !r.contains(host) {
		fail("not_joined", "请先加入房间，再管理玩家。")
		return
	}
	if r.Host != host.ID {
		fail("not_host", "只有当前房主可以移除玩家。")
		return
	}
	if target == nil || *target < 0 || (*target >= maxTanks && r.member(*target) == nil) || member == 0 {
		fail("bad_target", "请从当前房间阵容中选择玩家。")
		return
	}
	if *target == host.ID {
		fail("kick_self", "要退出房间，请选择离开房间。")
		return
	}
	p := r.member(*target)
	if p == nil || p.Member != member {
		fail("player_missing", "该玩家已离开，请查看更新后的阵容。")
		return
	}
	// Scope comes only from the sender's room. Member pins the selected occupant,
	// preventing a stale confirmation from kicking a replacement in the same slot.
	h.cancelQueue(r, "房主已更改队伍，准备好后可重新匹配。")
	removed := p.Client
	if p.Token != "" {
		r.rememberKick(p.Token, now)
	}
	h.expirePlayer(r, p.ID)
	r.LastAction = now
	if removed != nil {
		removed.kickedRoom = r.Code
		removed.born = now // Allow time for the terminal notice to flush before idle cleanup.
		removed.enqueue(kickedMessage(r.Code))
	}
	c.enqueue(map[string]any{"type": "player_kicked", "id": p.ID, "member": p.Member, "name": p.Name})
	h.broadcastRoom(r)
	for _, other := range r.members() {
		if other != nil && other.Client != nil {
			h.sendState(other.Client, r)
		}
	}
}

// Called only while Hub.mu is held. Lookup, optional creation, and assigning the
// first pilot are one transaction, including concurrent joins for the same code.
func (h *Hub) join(c *Client, create bool, code, name, token string, now time.Time, spectate ...bool) {
	h.joinRoom(c, create, code, name, token, now, len(spectate) > 0 && spectate[0], false)
}

// Publishing imports rules and all seats before the first room/state packets.
func (h *Hub) joinRoom(c *Client, create bool, code, name, token string, now time.Time, spectating, deferInitialState bool, identity ...onlineRoomIdentity) {
	if c.accountRevoked {
		c.enqueue(accountRevokedPacket())
		return
	}
	if token != "" {
		digest := sha256.Sum256([]byte(token))
		if until, revoked := h.revokedRoomTokens[digest]; revoked {
			if now.Before(until) {
				c.enqueue(accountRevokedPacket())
				return
			}
			delete(h.revokedRoomTokens, digest)
		}
	}
	if c.room != nil {
		c.enqueue(roomError("already_joined", "请先离开当前房间。"))
		return
	}
	if c.identity.Kind == "agent" && c.hosted == nil && h.hasHostedParticipant(c.identity.ParticipantID) {
		c.enqueue(roomError("agent_in_room", "该 Agent 已有托管席位，请先离开原房间。"))
		return
	}
	if spectating && cleanCallsign(name) == "" {
		c.enqueue(roomError("bad_name", "请先选择游戏昵称，再进入观战。"))
		return
	}
	code = cleanCode(code)
	if !create && token != "" {
		if room, destination := h.resumeDestination(code, token, now); room != nil {
			token = destination
			// Routes hold the destination room itself, whose current code already
			// follows later renames. Recursing can loop forever after A -> B -> A.
			code = room.Code
		}
	}
	var r *Room
	created := false
	if create {
		if len(h.rooms) >= h.maxRooms {
			c.enqueue(roomError("server_full", "服务器已满，请稍后重试。"))
			return
		}
		var err error
		for tries := 0; tries < 16; tries++ {
			code, err = roomCode()
			if err != nil || h.rooms[code] == nil {
				break
			}
		}
		if err != nil || h.rooms[code] != nil {
			c.enqueue(roomError("server_error", "无法创建房间。"))
			return
		}
	} else {
		if !validCode(code) {
			c.enqueue(roomError("bad_code", "请输入单行 1–128 字符的房间名称。"))
			return
		}
		r = h.rooms[code]
		if r == nil && token != "" {
			// Background reconnects must not resurrect an empty room or silently
			// turn a revoked/expired identity into a new host. Explicit invitations
			// can retry once as a fresh join through the normal client invite flow.
			c.enqueue(roomError("room_missing", "房间已关闭，用其代码加入可创建新房间。"))
			return
		}
	}
	if r == nil {
		// The same capacity bound applies to named rooms and random-code rooms.
		// Existing rooms remain joinable when the room limit has been reached.
		if !h.platform.permitsRoomHost(c.identity) {
			action := "join"
			if len(identity) > 0 {
				action = identity[0].action
			}
			queueError(c, action, "host_required", "本服仅房主账号可以创建房间。")
			return
		}
		if len(h.rooms) >= h.maxRooms {
			c.enqueue(roomError("server_full", "服务器已满，请稍后重试。"))
			return
		}
		var seed [8]byte
		if _, err := rand.Read(seed[:]); err != nil {
			c.enqueue(roomError("server_error", "无法创建房间。"))
			return
		}
		r = &Room{Code: code, Host: -1, Game: newGame(int64(binary.LittleEndian.Uint64(seed[:]))), LastAction: now}
		created = true
		if len(identity) > 0 && identity[0].listed {
			if !r.setListing(c, true, identity[0].action) {
				return
			}
		}
		// Publish only after allocating the pilot below; failures leave no orphan.
	}
	// A travelling identity can reconnect with its original invite/session.
	if token != "" && r != nil {
		for _, old := range r.members() {
			if old.Token == token && old.Away != nil {
				h.joinRoom(c, false, old.Away.Battle.Code, name, old.Away.Pilot.Token, now, spectating, false, identity...)
				return
			}
		}
	}
	// A resume credential is never silently converted into a fresh player.
	if token != "" {
		if until, ok := r.Kicked[sha256.Sum256([]byte(token))]; ok && now.Before(until) {
			c.kickedRoom = r.Code
			c.born = now
			c.enqueue(kickedMessage(r.Code))
			return
		}
		for _, p := range r.members() {
			if p.Token != token {
				continue
			}
			if h.platform != nil && !h.authorizeResume(c, r, p, spectating, identity) {
				return
			}
			previous := p.Client
			if socketLive(p) && (previous.ws == nil || previous.ws.peerReadRecently(now, roomTransportIdle)) {
				c.enqueue(roomError("session_active", "此玩家已在另一窗口连接。"))
				return
			}
			if previous == nil && now.Sub(p.DisconnectedAt) > reconnectGrace && !(r.rankedMatch() != nil && r.rankedMatch().Category == "cel" && r.rankedMatch().Result == nil && !p.Spectating) {
				c.enqueue(roomError("resume_expired", "重连时限已过，请重新加入。"))
				return
			}
			becameSpectator := spectating && !p.Spectating
			if becameSpectator && len(r.Spectators) >= maxSpectators {
				c.enqueue(roomError("room_capacity", "此房间观战席已满。"))
				return
			}
			if len(identity) > 0 && !h.resumeControllerAccounts(c, r, p, identity[0]) {
				return
			}
			resumeName := p.Name
			if spectating {
				resumeName = cleanName(name)
			}
			ownerToken, ok := h.claimControllerCallsigns(c, "join", r, p, p, resumeName)
			if !ok {
				return
			}
			p.PublicToken, c.onlineOwnerToken = ownerToken, ownerToken
			if becameSpectator {
				h.cancelQueue(r, "A player changed roles. Join the queue again when the party is ready.")
			}
			// A half-open connection can still hold the seat after the browser
			// starts retrying. Replace only an authenticated, stale transport.
			if previous != nil {
				previous.stop()
				previous.room, previous.player = nil, nil
				h.detachController(r, p, now)
			}
			p.Client = c
			if h.platform != nil {
				r.refreshSeatIdentity(p, c.identity)
				if local := roomLocalController(r, p); local != nil {
					r.refreshSeatIdentity(local, identity[0].localIdentity)
					c.localGameSession = identity[0].credentials.LocalGameSession
				}
			}
			p.Input = Input{}
			p.FirePending = false
			if tank := r.tankFor(p); tank != nil {
				tank.Ack = 0
				tank.AckSteps = 0
				tank.ControlAck = nil
			}
			p.InputAt = now
			for _, other := range r.members() {
				if other != nil && other.Kind == "local" && other.Owner == p.ID {
					other.Input = Input{}
					other.FirePending = false
					other.InputAt = now
					if t := r.tankFor(other); t != nil {
						t.Ack = 0
						t.AckSteps = 0
						t.ControlAck = nil
					}
				}
			}
			if spectating {
				p.Name = cleanName(name)
				if becameSpectator {
					r.moveMember(p, r.viewerID(), true)
					r.resetReadinessAfterRoleChange()
				}
			}
			c.player = p
			c.room = r
			c.mapGeneration = -1
			r.LastAction = now
			h.electHost(r)
			welcome := map[string]any{"type": "welcome", "protocol": protocolVersion, "room": code, "id": p.ID, "token": p.Token, "publicToken": p.PublicToken, "resumed": true, "created": false, "spectating": p.Spectating, "member": p.Member}
			if local := roomLocalController(r, p); local != nil && local.PublicToken != "" {
				welcome["localPublicToken"] = local.PublicToken
			}
			addGuestWelcome(welcome, p)
			c.enqueue(welcome)
			h.broadcastRoom(r)
			h.sendState(c, r)
			h.sendChatHistory(c, r)
			return
		}
		c.enqueue(roomError("resume_expired", "重连时限已过，请重新加入。"))
		return
	}
	busy := r.Queue != nil || r.hasAway() || r.Match != nil || r.survivalRunning()
	waiting := len(identity) > 0 && identity[0].waitingAgent
	if busy || waiting {
		spectating = true
	}
	id := r.freeJoinSeat()
	fallback := id < 0 && !spectating
	if spectating || id < 0 {
		if waiting && len(r.WaitingAgents) >= maxWaitingAgents {
			c.enqueue(roomError("room_capacity", "此房间的下场备战名单已满，请稍后重试。"))
			return
		}
		if !waiting && len(r.Spectators) >= maxSpectators {
			c.enqueue(roomError("room_capacity", "此房间已达观战人数上限，请在有人离开后重试。"))
			return
		}
		id = r.viewerID()
		spectating = true
	}
	secret, err := randomString(32)
	if err != nil {
		c.enqueue(roomError("server_error", "无法分配玩家席位。"))
		return
	}
	ownerToken, names, claimAction := c.onlineOwnerToken, []string{cleanName(name)}, "join"
	if len(identity) > 0 {
		if identity[0].token != "" {
			ownerToken = identity[0].token
		}
		if len(identity[0].names) > 0 {
			names = identity[0].names
		}
		if identity[0].action != "" {
			claimAction = identity[0].action
		}
	}
	localToken, localNew, independent := "", false, false
	if len(identity) > 0 {
		localToken, localNew, independent = identity[0].localToken, identity[0].localNew, identity[0].independent
	}
	ownerToken, ok := h.claimNewRoomAccounts(c, claimAction, ownerToken, localToken, localNew, independent, names)
	if !ok {
		return
	}
	c.onlineOwnerToken = ownerToken
	r.NextMember++
	p := &Player{identity: c.identity, ID: id, Member: r.NextMember, Name: cleanName(name), Token: secret, PublicToken: ownerToken, Client: c, InputAt: now, Spectating: spectating, waitingAgent: waiting}
	p.Team = joinTeam(r)
	if spectating {
		r.putViewer(p)
	} else {
		r.Players[id] = p
		r.initializeSeat(p, -1)
	}
	if created {
		h.rooms[code] = r
	}
	c.room = r
	c.player = p
	c.mapGeneration = -1
	r.LastAction = now
	h.electHost(r)
	welcome := map[string]any{"type": "welcome", "protocol": protocolVersion, "room": code, "id": id, "token": secret, "publicToken": ownerToken, "resumed": false, "created": created, "spectating": p.Spectating, "member": p.Member, "full": fallback, "busy": busy}
	if c.localOwnerToken != "" {
		welcome["localPublicToken"] = c.localOwnerToken
	}
	addGuestWelcome(welcome, p)
	c.enqueue(welcome)
	if !deferInitialState {
		h.broadcastRoom(r)
		h.sendState(c, r)
	}
	h.sendChatHistory(c, r)
}

type clientMessage struct {
	Listed       *bool  `json:"listed"`
	Directory    bool   `json:"directory"`
	DirectoryID  string `json:"directoryId"`
	ExistingOnly bool   `json:"existingOnly"`
	Category     string `json:"category"`
	Dissolve     bool   `json:"dissolve"`
	gameCredentials
	readyAfterScript bool // Hosted upload can publish one already-ready roster update.
	localIdentity    gameIdentity
	QueueKey         string `json:"queue"`
	QueueID          uint64 `json:"queueId"`
	RoomCode         string `json:"room"`
	Offset           int    `json:"offset"`

	Enabled         *bool  `json:"enabled"`
	Spectating      *bool  `json:"spectating"`
	Spectator       *int   `json:"spectator"`
	SpectatorMember uint64 `json:"spectatorMember"`

	Rules               *MatchRules `json:"rules"`
	PlayerID            *int        `json:"player"`
	Kind                string      `json:"kind"`
	Difficulty          string      `json:"difficulty"`
	Team                *int        `json:"team"`
	ColorIndex          *int        `json:"colorIndex"`
	Roster              []SeatSpec  `json:"roster"`
	Target              *int        `json:"target"`
	Member              uint64      `json:"member"`
	Text                string      `json:"text"`
	Source              string      `json:"source"`
	Model               string      `json:"model"`
	Harness             string      `json:"harness"`
	Channel             string      `json:"channel"`
	Type                string      `json:"type"`
	Code                string      `json:"code"`
	Name                string      `json:"name"`
	Token               string      `json:"token"`
	Invite              string      `json:"invite"`
	PublicToken         string      `json:"publicToken"`
	LocalPublicToken    string      `json:"localPublicToken"`
	LocalNewAccount     bool        `json:"localNewAccount"`
	IndependentAccounts bool        `json:"independentAccounts"`
	Ready               bool        `json:"ready"`
	T                   float64     `json:"t"`
	Version             string      `json:"version"`
	Protocol            int         `json:"protocol"`
	Generation          int         `json:"generation"`
	Wave                int         `json:"wave"`
	Input
}

func (h *Hub) handle(c *Client, data []byte, now time.Time) error {
	if len(data) > maxScriptMessageBytes {
		return &wsError{1009, "Message too large"}
	}
	var m clientMessage
	err := json.Unmarshal(data, &m)
	if len(data) > maxMessage && (err != nil || m.Type != "script_upload" && m.Type != "ranked_join") {
		return &wsError{1009, "Message too large"}
	}
	if err != nil {
		return &wsError{1007, "Invalid JSON"}
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.handleMessageLocked(c, m, now)
}

func (h *Hub) handleMessageLocked(c *Client, m clientMessage, now time.Time) error {
	h.syncAccountCallsignsLocked()
	defer h.syncAccountCallsignsLocked()
	select {
	case <-c.done:
		return nil // A replaced socket can still have an already-read packet.
	default:
	}
	if now.Sub(c.msgWindow) >= time.Second {
		c.msgWindow = now
		c.msgCount = 0
		c.secondaryInputCount = 0
		c.actionCount = 0
	}
	// Give authenticated P2 controls their own budget on the shared socket.
	// Unowned seat IDs cannot bypass the primary/socket message limit.
	var secondary *Player
	count := &c.msgCount
	if m.Type == "input" && c.room != nil && c.player != nil && c.player.Client == c && m.PlayerID != nil {
		id := *m.PlayerID
		if id != c.player.ID && id >= 0 && id < len(c.room.Players) {
			if p := c.room.Players[id]; p != nil && p.Kind == "local" && p.Owner == c.player.ID {
				secondary = p
				count = &c.secondaryInputCount
			}
		}
	}
	(*count)++
	if *count > clientMessageLimit {
		return &wsError{1008, "Input rate exceeded"}
	}
	firstHandshake := m.Type == "client_hello" && !c.versionOK && m.Protocol == protocolVersion
	if m.Type != "input" && m.Type != "ping" && !firstHandshake {
		c.actionCount++
		if c.actionCount > clientActionLimit {
			e := roomError("action_rate", "房间操作过于频繁，请稍后重试。")
			e["action"] = m.Type
			if m.Type == "chat" {
				e["channel"] = m.chatChannel()
			}
			c.enqueue(e)
			return nil
		}
	}
	// Once kicked, an old socket cannot send inputs or rejoin behind the UI.
	if c.accountRevoked {
		c.enqueue(accountRevokedPacket())
		return nil
	}
	if c.kickedRoom != "" {
		c.enqueue(kickedMessage(c.kickedRoom))
		return nil
	}
	if m.Type == "client_hello" {
		if m.Protocol != protocolVersion {
			c.enqueue(versionError())
			return nil
		}
		c.versionOK = true
		c.enqueue(map[string]any{"type": "client_ready", "version": version, "protocol": protocolVersion})
		return nil
	}
	if c.requireVersion && !c.versionOK {
		c.enqueue(versionError())
		return nil
	}
	if m.Type == "join_guest" || m.Type == "join_guest_player" {
		h.joinGuest(c, m, now)
		return nil
	}
	if !h.authenticateRoomMessage(c, &m) {
		return nil
	}
	if c.room != nil && c.room.Game.roundFence != nil && !c.waitingAgentCommand(m.Type) && m.Type != "input" && m.Type != "ping" && m.Type != "chat" && m.Type != "room_standings" {
		queueError(c, m.Type, "settling_round", "正在保存回合战绩，请稍后重试。")
		return nil
	}
	if h.guardQueueAction(c, m) {
		return nil
	}
	switch m.Type {
	case "ranked_join":
		h.joinRanked(c, m, now)
	case "ranked_watch":
		h.watchRanked(c)
	case "ranked_forfeit":
		if c.room.rankedMatch() == nil || c.player == nil || c.player.Spectating {
			queueError(c, m.Type, "no_ranked_match", "当前没有参战的排位对局。")
			break
		}
		h.rankedDeparture(c.room, c.player, now)
	case "queue_join":
		h.joinQueue(c, m, now)
	case "queue_accept":
		h.acceptQueue(c, m, now)
	case "queue_cancel":
		h.cancelQueueRequest(c, m)
	case "queue_info":
		c.enqueue(map[string]any{"type": "queue_catalog", "queues": h.queueCatalog()})
	case "return_party":
		h.returnToParty(c, now)
	case "rematch":
		h.requestQueueRematch(c, now)
	case "restart_wave":
		h.restartSurvivalWave(c, m, now)
	case "chat":
		h.chat(c, m, now)
	case "rename_room":
		h.renameRoom(c, m, now)
	case "unshare":
		h.unshareRoom(c, now, m.Dissolve)
	case "spectate":
		h.setSpectating(c, m, now)
	case "swap":
		h.swapSpectator(c, m, now)
	case "rules":
		h.setRules(c, m, now)
	case "preset":
		h.applyPreset(c, m, now)
	case "publish":
		h.publishRoom(c, m, now)
	case "paint":
		h.paintTank(c, m, now)
	case "add", "configure", "lobby":
		h.configureRoom(c, m, now)
	case "kick":
		h.kick(c, m.Target, m.Member, now)
	case "guest_invite":
		h.setGuestInvite(c, m, now)
	case "room_standings":
		h.sendRoomStandings(c, m)
	case "room_visibility":
		h.setRoomVisibility(c, m, now)
	case "create":
		h.joinRoom(c, cleanCode(m.Code) == "", m.Code, m.Name, "", now, m.Spectating != nil && *m.Spectating, false, onlineRoomIdentity{listed: m.Listed != nil && *m.Listed, credentials: m.gameCredentials, localIdentity: m.localIdentity, token: m.PublicToken, action: m.Type, localToken: m.LocalPublicToken, localNew: m.LocalNewAccount, independent: m.IndependentAccounts})
	case "join":
		if m.Invite != "" {
			if c.identity.Kind != "agent" || m.Token != "" || (m.Spectating != nil && *m.Spectating) {
				queueError(c, m.Type, "invalid_guest_invite", "请使用已授权的 Agent 身份加入邀请中的参战席位。")
				return nil
			}
			if failure := h.rooms[cleanCode(m.Code)].checkAgentAdmission(m.Invite); failure != nil {
				queueError(c, m.Type, failure.code, failure.message)
				return nil
			}
		}
		if (m.Directory || m.DirectoryID != "") && !h.checkDirectoryJoin(c, m) {
			return nil
		}
		if m.ExistingOnly && m.Token == "" && h.rooms[cleanCode(m.Code)] == nil {
			queueError(c, m.Type, "room_missing", "找不到这个房间，请核对房间号或邀请链接。")
			return nil
		}
		h.joinRoom(c, false, m.Code, m.Name, m.Token, now, m.Spectating != nil && *m.Spectating, false, onlineRoomIdentity{waitingAgent: m.Invite != "" && h.rooms[cleanCode(m.Code)].agentWaitsForNextMatch(m.Invite), credentials: m.gameCredentials, localIdentity: m.localIdentity, token: m.PublicToken, action: m.Type, localToken: m.LocalPublicToken, localNew: m.LocalNewAccount, independent: m.IndependentAccounts})
	case "rename_local":
		h.renameLocal(c, m, now)
	case "rename":
		// Identity comes only from the authenticated socket, never a supplied ID.
		if c.room == nil || c.player == nil || c.player.Client != c || !c.room.contains(c.player) {
			c.enqueue(roomError("not_joined", "请先加入房间，再更改游戏昵称。"))
			return nil
		}
		name := cleanCallsign(m.Name)
		if name == "" {
			c.enqueue(roomError("bad_name", "可使用文字、数字、句点（.）、#、空格、连字符和下划线，最多 16 个字符。"))
			return nil
		}
		p, r := c.player, c.room
		ownerToken, ok := h.claimControllerCallsigns(c, "rename", r, p, p, name)
		if !ok {
			return nil
		}
		p.PublicToken, c.onlineOwnerToken = ownerToken, ownerToken
		p.Name = name
		if tank := r.tankFor(p); tank != nil {
			tank.Name = name
		}
		r.LastAction = now
		c.enqueue(map[string]any{"type": "renamed", "id": p.ID, "name": name, "publicToken": p.PublicToken})
		h.broadcastRoom(r)
	case "ping":
		if !math.IsNaN(m.T) && !math.IsInf(m.T, 0) {
			c.enqueue(map[string]any{"type": "pong", "t": m.T})
		}
	case "leave":
		if c.room != nil && c.player != nil {
			r, id := c.room, c.player.ID
			h.rankedDeparture(r, c.player, now)
			h.expirePlayer(r, id)
			r.LastAction = now
			if !h.closeOrphanedRoom(r, now) {
				h.broadcastRoom(r)
			}
			c.born = now // Give the writer time to deliver the acknowledgement.
		}
		c.enqueue(map[string]any{"type": "left"})
	case "input":
		if c.room == nil || (m.RoomCode != "" && c.room.Code != m.RoomCode) {
			return nil
		}
		if c.player == nil || c.player.Client != c {
			return nil
		}
		p := c.player
		if m.PlayerID != nil && *m.PlayerID != p.ID {
			if secondary == nil {
				c.enqueue(roomError("not_owned", "只能控制自己的坦克。"))
				return nil
			}
			p = secondary
		}
		// A seat can change between sending and receiving an input, including
		// swaps between this controller's own P1 and P2. Do not let the old
		// occupant's sequence or fire edge enter the replacement's channel.
		// Older member-less input packets keep their existing protocol behavior.
		if m.Member != 0 && m.Member != p.Member {
			return nil
		}
		if p.Spectating {
			return nil
		} // Spectators cannot move, fire, detonate or collect.
		if p.script != nil && (c.room.fixedPartyRoom() || c.room.rankedMatch() != nil) {
			return nil
		}
		in := m.Input
		if in.Control != nil {
			g := c.room.Game
			if (g.Phase != "countdown" && g.Phase != "playing") || !g.controlMatches(c.room.tankFor(p), in.Control) {
				return nil
			}
		}
		if math.IsNaN(in.StickX) || math.IsNaN(in.StickY) || math.IsInf(in.StickX, 0) || math.IsInf(in.StickY, 0) || math.IsNaN(in.AimX) || math.IsNaN(in.AimY) || math.IsInf(in.AimX, 0) || math.IsInf(in.AimY, 0) {
			return &wsError{1008, "Invalid controls"}
		}
		if in.Seq <= p.Input.Seq {
			return nil
		}
		mag := normalizeControlAxes(&in)
		// Preserve even a quick press+release that both arrive between ticks.
		// FirePressed is never decoded from JSON; it is derived from button edges.
		if now.Sub(p.InputAt) > inputTimeout {
			p.FirePending = false
		}
		if in.Fire && !p.Input.Fire {
			p.FirePending = true
		}
		p.Input = in
		p.InputAt = now
		if in.Forward || in.Reverse || in.Left || in.Right || in.Fire || mag > .1 {
			c.room.LastAction = now
		}
	case "script_upload", "script_remove":
		h.changeScript(c, m, now)
	case "ready":
		h.setRoomReady(c, m, now)
	case "set_auto_start":
		h.setRoomAutoStart(c, m, now)
	case "select_public_infinity":
		h.selectPublicInfinity(c, m.Enabled, now)
	case "start_public_infinity":
		h.requestPublicInfinity(c, now)
	case "start":
		if c.room == nil || c.player == nil || c.player.Client != c || !c.room.contains(c.player) {
			return nil
		}
		r := c.room
		if c.player.ID != r.Host {
			c.enqueue(roomError("not_host", "只有房主可以开始对战。"))
			return nil
		}
		if r.infinityPublic && !r.infinityActive {
			h.requestPublicInfinity(c, now)
			return nil
		}
		if r.infinityActive {
			c.enqueue(roomError("match_active", "房间的无限对战已开始。"))
			return nil
		}
		if r.Game.settings().Infinity && r.infinityPrimaryRequired() {
			c.enqueue(roomError("local_requires_primary", infiniteLocalPrimaryRequired))
			return nil
		}
		if !canStart(r) {
			message := r.lineupError()
			if message == "" {
				message = "请让已连接的玩家准备后再开始对战。"
			}
			c.enqueue(roomError("not_ready", message))
			return nil
		}
		r.LastAction = now
		if r.Game.settings().Infinity {
			h.startRoomInfinity(r)
			return nil
		}
		if r.manualStart {
			h.startPreparedMatch(r, now)
			return nil
		}
		r.startAt = time.Time{} // The host can extend preparation by another full countdown.
		h.broadcastRoomAt(r, now)
	default:
		return &wsError{1008, "Unknown message type"}
	}
	return nil
}
func rounded(v float64) float64 { return math.Round(v*100) / 100 }

type stateScratch struct {
	tanks             []Tank
	bullets           []Bullet
	boostedIDs        []int
	machineBullets    [][12]float64
	machineAmmoEpochs []uint64
	pickups           []Pickup
	events            []Event
}

type stateWire struct {
	// Field order matches encoding/json's lexicographic map-key order from the
	// canonical stateMessage so the optimized packet remains byte-for-byte stable.
	BoostedBulletIDs []int `json:"boostedBulletIds,omitempty"`

	Bullets           []Bullet        `json:"bullets"`
	Events            []Event         `json:"events"`
	Generation        int             `json:"generation"`
	MachineAmmoEpochs []uint64        `json:"machineAmmoEpochs,omitempty"`
	MachineBullets    [][12]float64   `json:"machineBullets,omitempty"`
	MatchStats        json.RawMessage `json:"matchStats,omitempty"`
	Objectives        *ObjectiveState `json:"objectives"`
	Phase             string          `json:"phase"`
	PhaseTime         float64         `json:"phaseTime"`
	Pickups           []Pickup        `json:"pickups"`
	Round             int             `json:"round"`
	RoundClock        float64         `json:"roundClock"`
	Rules             MatchRules      `json:"rules"`
	Scores            [maxTanks]int   `json:"scores"`
	Tanks             []Tank          `json:"tanks"`
	Tick              int             `json:"tick"`
	Type              string          `json:"type"`
	Winner            int             `json:"winner"`
	World             *World          `json:"world,omitempty"`
}

// Direct and periodic snapshots reuse room-owned slice capacity. JSON encoding
// is synchronous under Hub.mu, so queued packets keep only immutable bytes.
func (h *Hub) stateWire(r *Room) stateWire {
	g, z := r.Game, &r.state
	z.tanks = z.tanks[:0]
	z.bullets = z.bullets[:0]
	z.boostedIDs = z.boostedIDs[:0]
	z.machineBullets = z.machineBullets[:0]
	z.machineAmmoEpochs = z.machineAmmoEpochs[:0]
	hasMachineEpoch := false
	z.pickups = z.pickups[:0]
	if cap(z.tanks) < maxTanks {
		z.tanks = make([]Tank, 0, maxTanks)
	}
	if z.bullets == nil || cap(z.bullets) < len(g.Bullets) {
		z.bullets = make([]Bullet, 0, len(g.Bullets))
	}
	if cap(z.machineBullets) < len(g.Bullets) {
		z.machineBullets = make([][12]float64, 0, len(g.Bullets))
	}
	if cap(z.machineAmmoEpochs) < len(g.Bullets) {
		z.machineAmmoEpochs = make([]uint64, 0, len(g.Bullets))
	}
	if z.pickups == nil || cap(z.pickups) < len(g.Pickups) {
		z.pickups = make([]Pickup, 0, len(g.Pickups))
	}
	for _, t := range g.Tanks {
		if t == nil {
			continue
		}
		v := *t
		v.X = rounded(v.X)
		v.Y = rounded(v.Y)
		v.Angle = math.Round(v.Angle*10000) / 10000
		v.VX = rounded(v.VX)
		v.VY = rounded(v.VY)
		v.Cooldown = rounded(v.Cooldown)
		v.Invulnerable = rounded(v.Invulnerable)
		v.Shield = rounded(v.Shield)
		v.PowerTime = rounded(v.PowerTime)
		v.Recoil = rounded(v.Recoil)
		v.Track = rounded(v.Track)
		z.tanks = append(z.tanks, v)
	}
	for _, b := range g.Bullets {
		b.publishFlight(float64(g.Tick))
		v := *b
		if b.boosted && !b.Dead {
			z.boostedIDs = append(z.boostedIDs, b.ID)
		}
		v.X = rounded(v.X)
		v.Y = rounded(v.Y)
		v.VX = rounded(v.VX)
		v.VY = rounded(v.VY)
		v.Age = rounded(v.Age)
		v.Life = rounded(v.Life)
		if v.Kind == "rapid" {
			color := tankColorIndex[v.Color]
			z.machineBullets = append(z.machineBullets, [12]float64{float64(v.ID), float64(v.Owner), float64(v.ShotSerial), float64(v.SpawnSerial), v.X, v.Y, v.VX, v.VY, v.Age, v.Life, float64(v.Bounces), float64(color)})
			z.machineAmmoEpochs = append(z.machineAmmoEpochs, v.AmmoEpoch)
			hasMachineEpoch = hasMachineEpoch || v.AmmoEpoch != 0
		} else {
			z.bullets = append(z.bullets, v)
		}
	}
	for _, p := range g.Pickups {
		v := *p
		v.Age = rounded(v.Age)
		v.Life = rounded(v.Life)
		z.pickups = append(z.pickups, v)
	}
	z.events = g.projectileSnapshotEvents(z.events[:0])
	machineEpochs := z.machineAmmoEpochs
	if !hasMachineEpoch {
		machineEpochs = nil
	}
	wire := stateWire{MachineAmmoEpochs: machineEpochs, Type: "state", Tick: g.Tick, Generation: g.Generation, Phase: g.Phase, PhaseTime: rounded(g.PhaseTime), Round: g.Round, RoundClock: rounded(g.Clock), Winner: g.Winner, Scores: g.Scores, Tanks: z.tanks, Bullets: z.bullets, BoostedBulletIDs: z.boostedIDs, MachineBullets: z.machineBullets, Pickups: z.pickups, Events: z.events, Rules: g.settings(), Objectives: g.Objectives}
	if g.Phase == "matchOver" && g.matchReportWire != nil {
		wire.MatchStats = g.matchReportWire
	}
	return wire
}

func (h *Hub) sendState(c *Client, r *Room) {
	if c.hosted != nil || r.Game.roundFence.blocked() {
		return
	}
	s := h.stateWire(r)
	reliable := c.mapGeneration != s.Generation
	if reliable && s.Generation > 0 {
		s.World = &r.Game.World
	}
	if c.enqueueState(s, reliable) {
		c.mapGeneration = s.Generation
	}
}

func (r *Room) hasSnapshotReceivers() bool {
	for _, p := range r.Players {
		if socketLive(p) && p.Client.hosted == nil {
			return true
		}
	}
	for _, roster := range [...]map[int]*Player{r.Spectators, r.WaitingAgents} {
		for _, p := range roster {
			if socketLive(p) && p.Client.hosted == nil {
				return true
			}
		}
	}
	return false
}

// No per-client secrets exist in state. Encode once and share immutable bytes.
// Map-bearing packets remain reliable and always precede replaceable snapshots.
func (h *Hub) broadcastState(r *Room) {
	if r.Game.roundFence.blocked() {
		return
	}
	// Disconnected rooms keep simulating during reconnect grace, but have no
	// snapshot recipients. Closed sockets may still await removeClient.
	if !r.hasSnapshotReceivers() {
		return
	}
	s := h.stateWire(r)
	data, ok := encodePacket(s)
	if !ok {
		return
	}
	var full snapshotFrame
	send := func(c *Client) bool {
		if c == nil || c.hosted != nil {
			return true
		}
		reliable := c.mapGeneration != r.Game.Generation
		payload := snapshotFrame{data: data}
		if reliable && r.Game.Generation > 0 {
			if full.data == nil {
				s.World = &r.Game.World
				full.data, ok = encodePacket(s)
				if !ok {
					return false
				}
			}
			payload = full
		}
		if c.enqueueStateFrame(payload, reliable) {
			c.mapGeneration = r.Game.Generation
		}
		return true
	}
	// Snapshot delivery does not depend on spectator ordering. Avoid allocating
	// Room.members()/sorted spectator IDs on every 60 Hz broadcast.
	for _, p := range r.Players {
		if p != nil && !send(p.Client) {
			return
		}
	}
	for _, roster := range [...]map[int]*Player{r.Spectators, r.WaitingAgents} {
		for _, p := range roster {
			if p != nil && !send(p.Client) {
				return
			}
		}
	}
}

func (h *Hub) tick(now time.Time) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.syncAccountCallsignsLocked()
	for c := range h.clients {
		if c.room != nil && !h.validRoomConnection(c) && !c.accountRevoked {
			c.accountRevoked = true
			h.detachController(c.room, c.player, now)
			h.electHost(c.room)
			h.broadcastRoom(c.room)
			stopAccountTransport(c, roomError("login_required", gameLoginRequired))
		}
		if c.room == nil && now.Sub(c.born) > 15*time.Second {
			c.stop()
		}
	}
	h.tickQueues(now)
	for code, r := range h.rooms {
		// A matchmaking transition may transfer a controller between rooms.
		// Complete earlier independent rooms before touching either end of a transfer.
		independent := len(h.rooms) > 1 && r.fixedPartyRoom()
		if !independent && len(h.roomSteps) != 0 {
			h.finishRoomBatch(now)
		}
		if r.Game.roundFence != nil {
			if r.Game.roundFence.blocked() {
				continue
			}
			r.Game.roundFence = nil
			h.afterRankedStep(r, r.pendingRoundFailures, now)
			r.pendingRoundFailures = [maxTanks]error{}
			h.finishQueueForfeit(r)
			if r.setupOpen() && r.fixedPartyRoom() {
				promoteRoomScripts(r, now)
			}
			h.broadcastRoomAt(r, now)
			h.broadcastState(r)
		}
		h.checkRankedClock(r, now)
		ranked := r.rankedMatch()
		for token, until := range r.Kicked {
			if !now.Before(until) {
				delete(r.Kicked, token)
			}
		}
		changed := false
		if !now.Before(r.nextStandingsBroadcast) && r.Game.roomBoard != nil && r.Game.roomBoard.changed.Load() {
			changed = true
			r.nextStandingsBroadcast = now.Add(500 * time.Millisecond)
		}
		var memberStorage [maxRoomMembers]*Player
		members := r.appendMembers(memberStorage[:0])
		for _, p := range members {
			if p.Client != nil && p.Client.hosted != nil {
				p.Client.maintainHostedLease(now)
			}
			id := p.ID
			if p.Client != nil && p.Client.hosted != nil && !h.refreshHostedIdentity(p.Client) {
				h.expirePlayer(r, id)
				changed = true
				continue
			}
			if !p.platformScript && (ranked == nil || ranked.Result != nil || p.Spectating) && p.Away == nil && p.Kind != "bot" && p.Kind != "local" && p.Client == nil && now.Sub(p.DisconnectedAt) > reconnectGrace {
				h.expirePlayer(r, id)
				changed = true
			}
		}
		if r.Host < 0 && h.closeOrphanedRoom(r, now) {
			continue
		}
		// Expiration may also remove a controller's P2. Refresh only after the
		// original snapshot has been consumed, so removed seats cannot keep an
		// empty room alive and expiration order remains deterministic.
		if changed {
			members = r.appendMembers(memberStorage[:0])
		}
		present := 0
		for _, p := range members {
			if !p.platformScript && p.Kind != "bot" && p.Kind != "local" && !p.guest() {
				present++
			}
		}
		if present == 0 {
			if ranked != nil && ranked.Result == nil {
				continue
			}
			h.cancelQueue(r, "房间已关闭。")
			// An invited guest cannot keep an unsupervised room alive after all
			// registered controllers have left or exhausted their reconnect grace.
			for _, p := range members {
				if p.guest() && p.Client != nil {
					p.Client.enqueue(map[string]any{"type": "room_offline", "room": r.Code, "message": "房主已离开，游客房间已关闭。"})
					p.Client.born = now
					h.expirePlayer(r, p.ID)
				}
			}
			delete(h.rooms, code)
			continue
		}
		if r.hasAway() {
			continue
		} // The private roster is reserved, not a second simulation.
		if r.Queue != nil {
			r.LastAction = now
		}
		if now.Sub(r.LastAction) > roomIdleLimit && (ranked == nil || ranked.Result != nil) {
			for _, p := range r.members() {
				if p.Client != nil {
					p.Client.stop()
				}
			}
			for _, p := range r.members() {
				if r.contains(p) {
					h.expirePlayer(r, p.ID)
				}
			}
			delete(h.rooms, code)
			continue
		}
		if r.setupTimerDue(now) {
			r.refreshSetupTimers(now)
			if !r.startAt.IsZero() && !now.Before(r.startAt) {
				h.startPreparedMatch(r, now)
				continue
			}
			changed = true
		}
		var inputs [maxTanks]Input
		var uploads [maxTanks]*strategyDriver
		for id, p := range r.Players {
			if p != nil {
				// Preserve sequence chronology even when stale input becomes neutral.
				inputs[id].Seq = p.Input.Seq
				if tank := r.Game.Tanks[id]; p.Input.Control != nil && tank != nil {
					inputs[id].Seq = tank.Ack
				}
				inputs[id].FireSuppressed = true
				if p.script != nil && (r.fixedPartyRoom() || ranked != nil && (ranked.Category == "cel" || p.platformScript)) {
					if ranked != nil || p.libraryScriptID != "" || socketLive(p) {
						uploads[id] = p.script
					}
				} else if participantAvailable(r.Players, id) && p.Kind != "bot" && now.Sub(p.InputAt) <= inputTimeout {
					inputs[id] = p.Input
					inputs[id].FirePressed = p.FirePending
				}
				// Keep a scoped press held through countdown until it can be sampled.
				if r.Game.Phase != "countdown" || inputs[id].Control == nil || !inputs[id].Fire {
					p.FirePending = false
				}
			}
		}
		r.Game.rounds = h.rounds
		r.Game.roundAt = now
		step := roomTickStep{room: r, inputs: inputs, uploads: uploads, changed: changed, oldPhase: r.Game.Phase}
		if s := r.Game.survivalState(); s != nil {
			step.oldSurvivalStatus = s.Status
		}
		step.dt, step.active = r.strategies.prepare(r.Game, tickDT, r.Players)
		if independent && step.active {
			h.roomSteps = append(h.roomSteps, step)
			continue
		}
		step.decide()
		h.finishRoomStep(&step, now)
	}
	h.finishRoomBatch(now)
}

func (h *Hub) finishRoomStep(step *roomTickStep, now time.Time) {
	r, changed, failures := step.room, step.changed, step.failures
	if step.active {
		r.Game.applyStep(step.dt, step.inputs, r.Players)
	}
	waiting := r.Game.roundFence != nil
	if waiting {
		r.pendingRoundFailures = failures
	} else {
		h.afterRankedStep(r, failures, now)
	}
	for id, failure := range failures {
		if failure != nil {
			p := r.Players[id]
			if p.Client != nil {
				p.Client.enqueue(scriptStatus(r, p, "failed", shortScriptMessage(failure.Error())))
			}
			changed = true
		}
	}
	if waiting {
		return
	}
	h.finishQueueForfeit(r)
	if step.oldPhase != r.Game.Phase {
		if r.setupOpen() && r.fixedPartyRoom() {
			promoteRoomScripts(r, now)
		}
		changed = true
	}
	if s := r.Game.survivalState(); s != nil && s.Status != step.oldSurvivalStatus {
		changed = true
	}
	if changed {
		h.broadcastRoomAt(r, now)
	}
	active := r.Game.Phase != "lobby" && r.Game.Phase != "matchOver"
	if active && r.Game.Tick%2 == 0 || !active && r.stateDirty {
		h.broadcastState(r)
	}
	r.stateDirty = false
}

func (h *Hub) run(done <-chan struct{}) {
	ticker := time.NewTicker(time.Second / 60)
	defer ticker.Stop()
	last := time.Now()
	var accumulated time.Duration
	step := simulationStep
	for {
		select {
		case <-done:
			return
		case now := <-ticker.C:
			elapsed := now.Sub(last)
			last = now
			if elapsed < 0 {
				elapsed = 0
			}
			if elapsed > 5*step {
				elapsed = 5 * step
			}
			accumulated += elapsed
			for accumulated >= step {
				started := time.Now()
				h.tick(now)
				h.timings.observe(time.Since(started))
				accumulated -= step
			}
		}
	}
}
func (h *Hub) notifyShutdown() int {
	data, ok := encodePacket(map[string]any{"type": "server_shutdown", "message": "BOJI 服务器即将关闭，正在返回主界面。"})
	if !ok {
		return 0
	}
	h.mu.Lock()
	clients := make([]*Client, 0, len(h.clients))
	for c := range h.clients {
		clients = append(clients, c)
	}
	h.mu.Unlock()
	sent := 0
	for _, c := range clients {
		if c.enqueueBytes(data) {
			sent++
		}
	}
	return sent
}
func (h *Hub) close() {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.closed = true
	for _, c := range h.hostedGuests {
		h.forgetHostedSeat(c)
	}
	for _, c := range h.hostedAgents {
		h.forgetHostedSeat(c)
	}
	for c := range h.clients {
		c.stop()
	}
}
func (h *Hub) roomCount() int { h.mu.Lock(); defer h.mu.Unlock(); return len(h.rooms) }
func (h *Hub) readLoop(c *Client) {
	defer c.stop()
	defer h.removeClient(c)
	// handle reserves the larger envelope for fixed-room CEL uploads.
	c.ws.socket.SetReadLimit(maxScriptMessageBytes)
	for {
		data, err := c.ws.readMessage()
		if err == nil {
			err = h.handle(c, data, time.Now())
		}
		if err != nil {
			var we *wsError
			if errors.As(err, &we) {
				c.ws.writeClose(we.code, we.reason)
			}
			return
		}
	}
}
func (r *Room) String() string { return fmt.Sprintf("room(%s)", r.Code) }
