package main

import (
	"sort"
	"time"
)

// Spectators are room members, not hidden tanks. They consume neither one of
// the eight combat seats nor a ready vote. Bounds also cover disconnected members.
const (
	maxSpectators    = 16
	maxWaitingAgents = 16
	maxRoomMembers   = maxTanks + maxSpectators + maxWaitingAgents
)

func (r *Room) member(id int) *Player {
	if id >= 0 && id < len(r.Players) {
		return r.Players[id]
	}
	if p := r.Spectators[id]; p != nil {
		return p
	}
	return r.WaitingAgents[id]
}
func (r *Room) contains(p *Player) bool { return p != nil && r.member(p.ID) == p }
func (r *Room) members() []*Player {
	return r.appendMembers(make([]*Player, 0, maxTanks+len(r.Spectators)+len(r.WaitingAgents)))
}

// The tick loop supplies stack storage; other callers retain an independent
// snapshot. Keep spectator ordering identical without allocating an ID slice
// for the normal, bounded roster.
func (r *Room) appendMembers(all []*Player) []*Player {
	for _, p := range r.Players {
		if p != nil {
			all = append(all, p)
		}
	}
	var storage [maxSpectators + maxWaitingAgents]int
	ids := storage[:0]
	for id := range r.Spectators {
		ids = append(ids, id)
	}
	for id := range r.WaitingAgents {
		ids = append(ids, id)
	}
	sort.Ints(ids)
	for _, id := range ids {
		all = append(all, r.member(id))
	}
	return all
}

func (r *Room) tankFor(p *Player) *Tank {
	if p == nil || p.Spectating || p.ID < 0 || p.ID >= maxTanks {
		return nil
	}
	return r.Game.Tanks[p.ID]
}
func (r *Room) viewerID() int {
	if r.NextViewerID < maxTanks {
		r.NextViewerID = maxTanks
	}
	id := r.NextViewerID
	r.NextViewerID++
	return id
}
func (r *Room) putViewer(p *Player) {
	if p.waitingAgent {
		if r.WaitingAgents == nil {
			r.WaitingAgents = map[int]*Player{}
		}
		r.WaitingAgents[p.ID] = p
		return
	}
	if r.Spectators == nil {
		r.Spectators = map[int]*Player{}
	}
	r.Spectators[p.ID] = p
}
func (r *Room) removeViewer(p *Player) {
	if p.waitingAgent {
		delete(r.WaitingAgents, p.ID)
	} else {
		delete(r.Spectators, p.ID)
	}
}

func (r *Room) freeJoinSeat() int {
	if r.combatCapacity() == survivalMaxPlayers && (r.survivalRunning() || participantCount(r.Players) >= survivalMaxPlayers) {
		return -1
	}
	for id, p := range r.Players {
		if p == nil && (r.Game.Phase == "lobby" || r.Game.Phase == "matchOver" || r.Game.Tanks[id] == nil) {
			return id
		}
	}
	return -1
}
func (r *Room) freeCombatSeat() int {
	for id, p := range r.Players {
		if p == nil {
			return id
		}
	}
	return -1
}

// Clear every gameplay effect owned by a vacated seat before it is reused.
// Drop carried objectives before deleting the tank. Spectators cannot carry,
// score, respawn, collect or fire through a former combat identity.
func (r *Room) clearCombatSeat(id int) {
	if id < 0 || id >= maxTanks {
		return
	}
	g := r.Game
	if t := g.Tanks[id]; t != nil && t.stats != nil {
		// A seat's score may be reset or inherited by its next occupant. Keep
		// the departed participant's earned result before that identity is lost.
		if t.stats.Active {
			t.stats.Score = g.Scores[id]
		}
		t.stats.Active = false
	}
	g.dropFlags(id)
	if t := g.Tanks[id]; t != nil && t.Alive {
		t.Alive = false
		t.VX = 0
		t.VY = 0
		g.emit("hit", t, -1, t.Name+" left the arena.")
	}
	g.Tanks[id] = nil
	live := g.Bullets[:0]
	for _, b := range g.Bullets {
		if b.Owner != id {
			live = append(live, b)
		}
	}
	g.Bullets = live
	// A missile locked onto the removed occupant must reacquire, not inherit a
	// target because a different person happens to be assigned this slot.
	for _, b := range g.Bullets {
		if b.Target == id {
			b.Target = -1
		}
	}
}
func (r *Room) initializeSeat(p *Player, inheritScore int) {
	id := p.ID
	g := r.Game
	g.Scores[id] = 0
	if inheritScore >= 0 {
		g.Scores[id] = inheritScore
	} else if p.Team > 0 {
		for otherID, other := range r.Players {
			if other != nil && otherID != id && other.Team == p.Team && g.Scores[otherID] > g.Scores[id] {
				g.Scores[id] = g.Scores[otherID]
			}
		}
	}
	// Joining a running elimination round never grants an extra life. Objectives
	// use their normal delayed respawn and spawn-protection rules.
	if g.Phase != "lobby" && g.Phase != "matchOver" {
		r.RoleVersion++
		t := &Tank{ID: id, Name: p.Name, Team: p.Team, Color: selectedColor(id, p.Team, p.ColorIndex, r.Game.settings()), R: tankRadius, Alive: false, X: cellSize / 2, Y: cellSize / 2, SpawnSerial: 1000000 + r.RoleVersion*10000}
		if g.objectiveMode() {
			t.RespawnTime = float64(g.settings().RespawnSeconds)
		}
		g.Tanks[id] = t
		g.bindTankStats(t, p)
	}
}

// Membership and host authority survive role changes. Controller pointers keep
// the secondary keyboard tank attached even when its owner watches the game.
func (r *Room) moveMember(p *Player, id int, spectating bool) {
	old := p.ID
	if p.Spectating {
		r.removeViewer(p)
	} else {
		if spectating {
			p.spectatorColor = p.roomColor(r.Game.settings())
			if tank := r.Game.Tanks[old]; tank != nil && !r.setupOpen() {
				p.spectatorColor = tank.Color
			}
		}
		r.clearCombatSeat(old)
		r.Players[old] = nil
	}
	p.ID = id
	p.Spectating = spectating
	p.scriptReadyAt = time.Time{}
	p.Input = Input{}
	p.FirePending = false
	p.Ready = false
	if spectating {
		r.putViewer(p)
	} else {
		p.spectatorColor = ""
		r.Players[id] = p
	}
	if r.Host == old {
		r.Host = id
	}
	if p.Kind != "local" && p.Kind != "bot" {
		for _, other := range r.members() {
			if other.Kind == "local" && other.Owner == old {
				other.Owner = id
				other.Controller = p
				other.Input = Input{}
				other.FirePending = false
			}
		}
	}
}
func (r *Room) resetReadinessAfterRoleChange() {
	// The move already reset each changed seat. A hosted pilot can be waiting
	// with its client offline, so keep its ready vote when its seat did not move.
	for _, p := range r.Players {
		if p != nil && (p.Client == nil || p.Client.hosted == nil) {
			p.Ready = false
		}
	}
}
func (h *Hub) roleChanged(r *Room, now time.Time) {
	r.LastAction = now
	r.resetReadinessAfterRoleChange()
	h.electHost(r)
	// This reliable identity message precedes the roster and forced world state.
	// It invalidates local input history without issuing a new reconnect token.
	var memberStorage [maxRoomMembers]*Player
	members := r.appendMembers(memberStorage[:0])
	for _, p := range members {
		if p.Client != nil {
			localID, localMember := -1, uint64(0)
			for _, child := range members {
				if child.Kind == "local" && child.Owner == p.ID {
					localID, localMember = child.ID, child.Member
					break
				}
			}
			packet := map[string]any{"type": "identity", "id": p.ID, "member": p.Member, "spectating": p.Spectating, "localId": localID, "localMember": localMember}
			if local := roomLocalController(r, p); local != nil && local.PublicToken != "" {
				packet["localPublicToken"] = local.PublicToken
			}
			p.Client.enqueue(packet)
			p.Client.mapGeneration = -1
		}
	}
	h.broadcastRoomAt(r, now)
	// All controllers need the same forced map. Encode it once while retaining
	// each socket's reliable identity -> room -> state ordering.
	h.broadcastState(r)
}
func (h *Hub) setSpectating(c *Client, m clientMessage, now time.Time) {
	fail := func(code, text string) { e := roomError(code, text); e["action"] = "spectate"; c.enqueue(e) }
	r, p := c.room, c.player
	if r == nil || p == nil || p.Client != c || !r.contains(p) {
		fail("not_joined", "请先加入房间。")
		return
	}
	if m.Spectating == nil {
		fail("bad_role", "请选择参战或观战。")
		return
	}
	// A controller may change either of its own local roles, never a guest's.
	if m.Target != nil {
		target := r.member(*m.Target)
		if target == nil || target.Member != m.Member {
			fail("player_missing", "成员信息已变化，请查看房间。")
			return
		}
		if target != p && (target.Kind != "local" || target.Owner != p.ID) {
			fail("not_owned", "只能更改自己的玩家身份。")
			return
		}
		p = target
	}
	if p.waitingAgent && !*m.Spectating {
		fail("waiting_agent", "已进入下场候场，准备好后会自动入席。")
		return
	}
	if p.Spectating == *m.Spectating {
		h.broadcastRoom(r)
		return
	}
	if r.infinityActive && !r.infinityPublic && r.Game.settings().Infinity {
		if *m.Spectating && p.Kind != "local" && r.activeInfinityLocal(p) {
			fail("local_requires_primary", infiniteLocalPrimaryRequired)
			return
		}
		if !*m.Spectating && p.Kind == "local" {
			owner := p.Controller
			if owner == nil {
				owner = r.member(p.Owner)
			}
			if !infinityCanPlay(owner) {
				fail("local_requires_primary", infiniteLocalPrimaryRequired)
				return
			}
		}
	}
	if !*m.Spectating && r.combatCapacity() == survivalMaxPlayers {
		if r.survivalRunning() {
			fail("survival_active", "生存挑战已开始，请等这一局结束后再加入小队。")
			return
		}
		if participantCount(r.Players) >= survivalMaxPlayers {
			fail("survival_full", "生存小队的 4 个席位已满。")
			return
		}
	}
	if *m.Spectating {
		if len(r.Spectators) >= maxSpectators {
			fail("spectators_full", "观战席位已满，请在有人离开后重试。")
			return
		}
		h.cancelQueue(r, "A player changed roles. Join the queue again when the party is ready.")
		r.moveMember(p, r.viewerID(), true)
	} else {
		id := r.freeCombatSeat()
		if id < 0 {
			fail("no_seat", "8 个坦克席位已满。可继续观战，或请房主交换席位。")
			return
		}
		if p.Kind == "local" {
			owner := r.member(p.Owner)
			if owner == nil || owner.Client == nil {
				fail("not_connected", "本地玩家正在重连。")
				return
			}
		}
		h.cancelQueue(r, "A player changed roles. Join the queue again when the party is ready.")
		p.Team = joinTeam(r)
		r.moveMember(p, id, false)
		r.initializeSeat(p, -1)
	}
	h.roleChanged(r, now)
}
func (h *Hub) swapSpectator(c *Client, m clientMessage, now time.Time) {
	r, ok := h.editableHost(c, "swap")
	if !ok {
		return
	}
	fail := func(code, text string) { e := roomError(code, text); e["action"] = "swap"; c.enqueue(e) }
	if r.survivalRunning() {
		fail("survival_active", "生存挑战已开始，请等这一局结束后再交换席位。")
		return
	}
	if m.Target == nil || m.Spectator == nil || m.Member == 0 || m.SpectatorMember == 0 {
		fail("bad_target", "请选择一名参战玩家和一名观战者。")
		return
	}
	active, viewer := r.member(*m.Target), r.member(*m.Spectator)
	if active == nil || viewer == nil || active.Member != m.Member || viewer.Member != m.SpectatorMember || active.Spectating || !viewer.Spectating {
		fail("player_missing", "阵容已变化，请重新选择玩家。")
		return
	}
	if viewer.waitingAgent {
		fail("waiting_agent", "候场 Agent 会在准备后自动入席。")
		return
	}
	if active.Kind == "bot" || viewer.Kind == "bot" {
		fail("bad_target", "只能交换玩家席位。可通过移除机器人腾出空位。")
		return
	}
	connected := viewer.Client != nil
	if viewer.Kind == "local" {
		owner := r.member(viewer.Owner)
		connected = owner != nil && owner.Client != nil
	}
	if !connected {
		fail("not_connected", "请等此观战者重新连接，再交换席位。")
		return
	}
	// Atomic exchange under Hub.mu, even when the gallery or arena is full. The
	// replacement takes the seat's side and score, but never its tank or weapon.
	slot, viewerID, team, score := active.ID, viewer.ID, active.Team, r.Game.Scores[active.ID]
	delete(r.Spectators, viewerID)
	r.moveMember(active, viewerID, true)
	// viewer is temporarily outside the collections; do not delete active at its
	// new ID while moving the incoming member into the vacated combat seat.
	viewer.Spectating = false
	viewer.ID = slot
	viewer.Team = team
	viewer.Input = Input{}
	viewer.FirePending = false
	viewer.Ready = false
	r.Players[slot] = viewer
	// The incoming local spectator was temporarily removed from the member
	// collections during the atomic exchange. Update its owner explicitly when
	// it swaps with its own primary controller, which has just become a viewer.
	if viewer.Kind == "local" && viewer.Controller != nil {
		viewer.Owner = viewer.Controller.ID
	}
	if r.Host == viewerID && active.Client != c {
		r.Host = slot
	}
	if viewer.Kind != "local" {
		for _, other := range r.members() {
			if other.Kind == "local" && other.Controller == viewer {
				other.Owner = slot
				other.Input = Input{}
				other.FirePending = false
			}
		}
	}
	r.initializeSeat(viewer, score)
	h.roleChanged(r, now)
	c.enqueue(map[string]any{"type": "swapped", "message": viewer.Name + " is now playing; " + active.Name + " is spectating."})
}

func (c *Client) waitingAgentCommand(kind string) bool {
	if !c.ownsRoomSeat() || !c.player.waitingAgent {
		return false
	}
	switch kind {
	case "script_upload", "script_remove", "ready", "paint", "leave":
		return true
	}
	return false
}

// Promote ready viewers in arrival order, after the last round is settled.
func (h *Hub) admitWaitingAgents(r *Room, now time.Time) {
	if len(r.WaitingAgents) == 0 || !r.fixedPartyRoom() || !r.setupOpen() || r.Game.roundFence != nil {
		return
	}
	for _, p := range r.members() {
		if !p.waitingAgent || !socketLive(p) || p.nextScript == nil || !p.nextScript.ready {
			continue
		}
		id := r.freeJoinSeat()
		if id < 0 {
			return
		}
		next := p.nextScript
		p.Team = joinTeam(r)
		r.moveMember(p, id, false)
		p.waitingAgent = false
		p.nextScript = nil
		p.scriptRevision++
		p.activateRoomScript(next.driver, next.validatedAt, true)
		p.Client.mapGeneration = -1
		p.Client.enqueue(map[string]any{"type": "identity", "id": id, "member": p.Member, "spectating": false, "localId": -1})
		notice := scriptStatus(r, p, "active", "")
		notice["promoted"] = true
		p.Client.enqueue(notice)
		r.LastAction = now
	}
}
