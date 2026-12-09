package main

import "time"

const (
	scriptReadyDelay = 3 * time.Second
	roomStartDelay   = 10 * time.Second
)

func (p *Player) setScriptReadiness(now time.Time, ready bool) {
	p.Ready = ready && !p.Spectating
	p.scriptAutoReadyOff = false
	p.scriptReadyAt = time.Time{}
	if !p.Ready && !p.Spectating && p.script != nil && !p.script.runner.failed {
		p.scriptReadyAt = now.Add(scriptReadyDelay)
	}
}

// The host controls the countdown. A combat host with an uploaded strategy
// also gets its preparation window. A second keyboard pilot shares its
// controller's connection and built-in bots are always available.
func (r *Room) fixedPlayersReady() bool {
	if !socketLive(r.member(r.Host)) {
		return false
	}
	for _, p := range r.Players {
		if p == nil || p.Kind == "bot" {
			continue
		}
		if p.Kind == "local" {
			if !socketLive(r.member(p.Owner)) {
				return false
			}
			continue
		}
		if !socketLive(p) || (!p.Ready && (p.ID != r.Host || p.script != nil)) {
			return false
		}
	}
	return true
}

func (h *Hub) setRoomAutoStart(c *Client, m clientMessage, now time.Time) {
	r, ok := h.editableHost(c, m.Type)
	if !ok {
		return
	}
	if !r.setupOpen() || !r.fixedPartyRoom() {
		queueError(c, m.Type, "auto_start_unavailable", "请在固定迷宫房间准备阶段更改自动开始设置。")
		return
	}
	if m.Enabled == nil {
		queueError(c, m.Type, "invalid_setting", "请选择是否自动开始。")
		return
	}
	r.manualStart = !*m.Enabled
	r.LastAction = now
	h.broadcastRoomAt(r, now)
}

func (r *Room) clearStartCountdown() {
	r.startAt = time.Time{}
	r.startPlayers = [maxTanks]*Player{}
	r.startHost = nil
}

// All setup mutations broadcast a room snapshot under Hub.mu. Reconcile there
// so even a cancellation followed by a new ready vote between ticks restarts
// the countdown. Ordinary ticks only do the full check when a timer matures.
func (r *Room) refreshSetupTimers(now time.Time) {
	if !r.setupOpen() || !r.fixedPartyRoom() {
		for _, p := range r.Players {
			if p != nil {
				p.scriptReadyAt = time.Time{}
			}
		}
		r.clearStartCountdown()
		return
	}
	for _, p := range r.Players {
		if p == nil || p.script == nil {
			continue
		}
		if p.Ready || p.scriptAutoReadyOff || p.script.runner.failed || !socketLive(p) {
			p.scriptReadyAt = time.Time{}
		} else if p.scriptReadyAt.IsZero() {
			p.scriptReadyAt = now.Add(scriptReadyDelay)
		} else if !now.Before(p.scriptReadyAt) {
			p.Ready = true
			p.scriptReadyAt = time.Time{}
		}
	}

	if r.manualStart || !canStart(r) {
		r.clearStartCountdown()
		return
	}
	host := r.member(r.Host)
	if r.startAt.IsZero() || r.startPlayers != r.Players || r.startHost != host {
		r.startAt = now.Add(roomStartDelay)
		r.startPlayers = r.Players
		r.startHost = host
	}
}

func (r *Room) setupTimerDue(now time.Time) bool {
	if !r.setupOpen() {
		return false
	}
	if !r.startAt.IsZero() && !now.Before(r.startAt) {
		return true
	}
	for _, p := range r.Players {
		if p != nil && !p.scriptReadyAt.IsZero() && !now.Before(p.scriptReadyAt) {
			return true
		}
	}
	return false
}

// Called with a ready lineup by the room timer or a manual host start, under
// the same lock that accepts readiness, roster, and script changes.
func (h *Hub) startPreparedMatch(r *Room, now time.Time) {
	r.clearStartCountdown()
	r.scriptMatchSerial++
	r.LastAction = now
	r.Game.startMatch(r.Players)
	for _, p := range r.Players {
		if p != nil {
			p.Ready = false
			p.scriptReadyAt = time.Time{}
		}
	}
	h.broadcastRoomAt(r, now)
	for _, p := range r.members() {
		if p.Client != nil {
			h.sendState(p.Client, r)
		}
	}
}
