package main

// Room resume tokens locate seats. Platform sessions authorize their use.
type gameCredentials struct {
	GameSession      string `json:"game_session"`
	LocalGameSession string `json:"local_game_session"`
}

const gameLoginRequired = "请使用有效的游戏会话登录后参战。"
const localLoginRequired = "P2 需要另一个已登录的真人账号。"

func (s *platformStore) localPilot(primary gameIdentity, token string) (gameIdentity, bool) {
	local, err := s.resolveGame("leqra", token)
	return local, err == nil && primary.Kind == "human" && local.Kind == "human" && primary.AccountID != local.AccountID
}

func (c *Client) bindLocalSeat(p *Player, m clientMessage) {
	p.identity = m.localIdentity
	c.localGameSession = m.LocalGameSession
}

func (r *Room) refreshSeatIdentity(p *Player, id gameIdentity) bool {
	if p == nil {
		return false
	}
	avatarChanged := p.identity.AvatarURL != id.AvatarURL
	p.identity = id
	if p.Name == id.DisplayName {
		return avatarChanged
	}
	p.Name = id.DisplayName
	if t := r.tankFor(p); t != nil {
		t.Name = p.Name
	}
	return true
}

// Called under Hub.mu. Authenticate before room creation or any roster mutation,
// then derive all human names from the verified sessions. Extra credentials in
// ordinary control frames cannot replace the controller of an occupied seat.
func (h *Hub) authenticateRoomMessage(c *Client, m *clientMessage) bool {
	if c.controlsGuestSeat() {
		switch m.Type {
		case "room_standings", "input", "ping", "ready", "script_upload", "script_remove", "chat", "leave":
			return true
		case "paint":
			if c.player.guestAgent() {
				return true
			}
		case "spectate":
			if c.player.identity.Kind == guestPlayerKind {
				return true
			}
		}
		queueError(c, m.Type, "guest_restricted", "游客仅能在受邀房间内游玩。")
		return false
	}
	if h.platform == nil {
		if !h.legacyAdmission {
			queueError(c, m.Type, "login_required", gameLoginRequired)
		}
		return h.legacyAdmission
	}
	admission := m.Type == "create" || m.Type == "publish" || m.Type == "join" || m.Type == "ranked_watch"
	if c.room == nil && (m.Type == "ping" || m.Type == "queue_info" || m.Type == "leave") {
		return true
	}
	token := c.gameSession
	if admission && c.room == nil {
		token = m.GameSession
	}
	primary, err := h.platform.resolveGame("leqra", token)
	if err != nil {
		queueError(c, m.Type, "login_required", gameLoginRequired)
		return false
	}
	if c.room == nil {
		c.gameSession = token
		c.independentAccounts = true
		c.localGameSession = ""
	}
	var secondary gameIdentity
	if c.localGameSession != "" {
		var ok bool
		if secondary, ok = h.platform.localPilot(primary, c.localGameSession); !ok {
			queueError(c, m.Type, "local_login_required", localLoginRequired)
			return false
		}
	}
	c.identity = primary
	if c.room != nil {
		profileChanged := c.room.refreshSeatIdentity(c.player, primary)
		if secondary.ParticipantID != "" && c.room.refreshSeatIdentity(roomLocalController(c.room, c.player), secondary) {
			profileChanged = true
		}
		if profileChanged {
			h.broadcastRoom(c.room)
		}
	}
	if admission {
		m.Name = primary.DisplayName
	}
	if m.Type == "preset" || m.Type == "publish" {
		if len(m.Roster) > 0 {
			m.Roster[0].Name = primary.DisplayName
		}
	}
	addLocal := m.Type == "add" && m.Kind == "local"
	needsLocal := addLocal
	for _, seat := range m.Roster {
		needsLocal = needsLocal || seat.Kind == "local"
	}
	if needsLocal || admission && m.LocalGameSession != "" {
		local, ok := h.platform.localPilot(primary, m.LocalGameSession)
		if !ok {
			queueError(c, m.Type, "local_login_required", localLoginRequired)
			return false
		}
		m.localIdentity = local
		if addLocal {
			m.Name = local.DisplayName
		}
		for i := range m.Roster {
			if m.Roster[i].Kind == "local" {
				m.Roster[i].Name = local.DisplayName
			}
		}
	}
	return true
}

func (h *Hub) authorizeResume(c *Client, r *Room, p *Player, spectating bool, requests []onlineRoomIdentity) bool {
	// joinRoom has matched the private token to this seat under Hub.mu.
	if p.guest() && c.identity.Kind == p.identity.Kind {
		c.identity = p.identity
		return true
	}
	valid := c.identity.ParticipantID == p.identity.ParticipantID && c.identity.ParticipantID != ""
	if match := r.rankedMatch(); match != nil && !p.Spectating {
		valid = valid && !spectating && (match.Category == "cel" || c.identity.SessionID == p.identity.SessionID)
	}
	if !valid {
		queueError(c, "join", "resume_forbidden", "此游戏会话不能恢复该席位。")
		return false
	}
	if local := roomLocalController(r, p); local != nil {
		if len(requests) == 0 || requests[0].localIdentity.ParticipantID != local.identity.ParticipantID {
			queueError(c, "join", "local_login_required", localLoginRequired)
			return false
		}
	}
	return true
}

func (h *Hub) validRoomConnection(c *Client) bool {
	return c.controlsGuestSeat() || h.platform.validConnection(c)
}

func (s *platformStore) validConnection(c *Client) bool {
	if s == nil {
		return true
	}
	if _, err := s.resolveGame("leqra", c.gameSession); err != nil {
		return false
	}
	if c.localGameSession != "" {
		_, err := s.resolveGame("leqra", c.localGameSession)
		return err == nil
	}
	return true
}

func (s *platformStore) authorizeInfinite(c *Client, m *infiniteMessage) string {
	primary, err := s.resolveGame("leqra", m.GameSession)
	if err != nil {
		return gameLoginRequired
	}
	c.identity, c.gameSession = primary, m.GameSession
	m.Name, m.PublicToken = primary.DisplayName, s.seatToken(primary)
	m.IndependentAccounts, m.UpdateNames, m.LocalNewAccount = true, true, false
	m.LocalPublicToken = ""
	if m.LocalGameSession == "" && m.LocalName == "" {
		return ""
	}
	local, ok := s.localPilot(primary, m.LocalGameSession)
	if !ok {
		return localLoginRequired
	}
	c.localGameSession, c.localParticipant = m.LocalGameSession, local.ParticipantID
	c.localRoundExpiry = local.ExpiresAt
	m.LocalName, m.LocalPublicToken = local.DisplayName, s.seatToken(local)
	return ""
}
