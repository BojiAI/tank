package main

import (
	"errors"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"cel.dev/cel-go/cel"
)

const (
	maxScriptPlayers       = 32
	maxGuestScriptMetadata = 120
	// JSON can encode a source byte as a six-byte escape. Allow room and seat metadata too.
	maxScriptMessageBytes = 6*maxScriptBytes + 2048
)

// Bound concurrent compilation while keeping the simulation lock available.
var scriptCompilers = make(chan struct{}, 2)

type queuedRoomScript struct {
	driver      *strategyDriver
	validatedAt time.Time
	ready       bool
}

// A new matchmaking seat never inherits its private-room pilot or timers.
func (p *Player) clearPartyScripts() {
	p.script = nil
	p.nextScript = nil
	p.scriptRevision = 0
	p.setScriptReadiness(time.Time{}, false)
}

// Capture the intended seat and match before dropping Hub.mu for compilation.
type roomScriptTarget struct {
	room     *Room
	pilot    *Player
	seat     int
	revision uint64
	match    uint64
}

func (h *Hub) scriptTarget(c *Client, m clientMessage) (roomScriptTarget, bool) {
	r, p := c.room, c.player
	if r == nil || p == nil || p.Client != c || !socketLive(p) || !r.contains(p) {
		queueError(c, m.Type, "not_joined", "请先加入联机房间。")
		return roomScriptTarget{}, false
	}
	if !h.validRoomConnection(c) {
		queueError(c, m.Type, "login_required", gameLoginRequired)
		return roomScriptTarget{}, false
	}
	if m.RoomCode != r.Code || m.Member != p.Member || m.PlayerID != nil && *m.PlayerID != p.ID {
		queueError(c, m.Type, "not_owned", "只能更改当前房间自己的主驾驶策略。")
		return roomScriptTarget{}, false
	}
	if (p.Spectating && !p.waitingAgent) || playerKind(p) != "human" || !r.fixedPartyRoom() {
		queueError(c, m.Type, "script_unavailable", "只有固定迷宫联机房间的参赛者可以更改自己的主驾驶策略。")
		return roomScriptTarget{}, false
	}
	return roomScriptTarget{room: r, pilot: p, seat: p.ID, revision: p.scriptRevision, match: r.scriptMatchSerial}, true
}

func (h *Hub) scriptSlotsFull() bool {
	count := 0
	for _, q := range h.queues {
		if q.Ranked != nil && q.Ranked.program != nil {
			count++
		}
	}
	for _, r := range h.rooms {
		for _, p := range r.Players {
			if p != nil && (p.script != nil || p.nextScript != nil) {
				count++
			}
		}
		for _, roster := range [...]map[int]*Player{r.Spectators, r.WaitingAgents} {
			for _, p := range roster {
				if p.script != nil || p.nextScript != nil {
					count++
				}
			}
		}
		if count >= maxScriptPlayers {
			return true
		}
	}
	return count >= maxScriptPlayers
}

func (h *Hub) changeScript(c *Client, m clientMessage, now time.Time) {
	target, ok := h.scriptTarget(c, m)
	if !ok {
		return
	}
	if m.Type == "script_remove" {
		h.applyRoomScript(c, m, target, nil, now)
		return
	}
	if target.pilot.guest() {
		if strings.IndexFunc(m.Model, unicode.IsControl) >= 0 {
			queueError(c, m.Type, "bad_model", "模型型号不能包含换行或控制字符。")
			return
		}
		m.Model = strings.TrimSpace(m.Model)
		if m.Model == "" || utf8.RuneCountInString(m.Model) > maxGuestScriptMetadata {
			queueError(c, m.Type, "bad_model", "请填写编写脚本的具体模型型号，最多 120 个字符。")
			return
		}
		if strings.IndexFunc(m.Harness, unicode.IsControl) >= 0 {
			queueError(c, m.Type, "bad_harness", "Harness 不能包含换行或控制字符。")
			return
		}
		m.Harness = strings.TrimSpace(m.Harness)
		if utf8.RuneCountInString(m.Harness) > maxGuestScriptMetadata {
			queueError(c, m.Type, "bad_harness", "Harness 最多 120 个字符。")
			return
		}
	}
	started := time.Now()
	program, err := h.compileRoomScript(m.Source)
	h.finishRoomScriptUpload(c, m, target, program, err, now.Add(time.Since(started)))
}

func (h *Hub) finishRoomScriptUpload(c *Client, m clientMessage, target roomScriptTarget, program cel.Program, err error, now time.Time) {
	current, ok := h.scriptTarget(c, m)
	if !ok {
		return
	}
	if current != target {
		queueError(c, m.Type, "script_changed", "验证期间席位、脚本或场次已变更，请重新提交。")
		return
	}
	if err != nil {
		code := "bad_script"
		if errors.Is(err, errScriptCompilerBusy) {
			code = "script_busy"
		}
		queueError(c, m.Type, code, shortScriptMessage(err.Error()))
		return
	}
	if current.pilot.script == nil && current.pilot.nextScript == nil && h.scriptSlotsFull() {
		queueError(c, m.Type, "script_full", "服务器的策略席位已满，请稍后重试。")
		return
	}
	driver := newStrategyDriver(program)
	if current.pilot.guest() && h.ranked != nil {
		id, err := h.ranked.archiveGuestScript(m.Source, m.Model, m.Harness, now)
		if err != nil {
			queueError(c, m.Type, "script_store_unavailable", "暂时无法保存策略，请稍后重试。")
			return
		}
		driver.archiveID = id
	}
	h.applyRoomScript(c, m, current, driver, now)
}

func (h *Hub) applyRoomScript(c *Client, m clientMessage, target roomScriptTarget, script *strategyDriver, now time.Time) {
	r, p := target.room, target.pilot
	status := "manual"
	switch {
	case !p.waitingAgent && r.setupOpen() && r.Game.roundFence == nil:
		p.nextScript = nil
		p.activateRoomScript(script, now, m.readyAfterScript && script != nil)
		if script != nil {
			status = "active"
		}
	case script != nil:
		p.nextScript = &queuedRoomScript{driver: script, validatedAt: now, ready: m.readyAfterScript}
		status = "queued"
	case p.nextScript != nil:
		p.nextScript = nil
		status = "queue_cleared"
	default:
		queueError(c, m.Type, "script_unavailable", "当前没有待替换的下场脚本。")
		return
	}
	p.scriptRevision++
	if now.After(r.LastAction) {
		r.LastAction = now
	}
	c.enqueue(scriptStatus(r, p, status, ""))
	h.broadcastRoomAt(r, now)
}

func (p *Player) activateRoomScript(script *strategyDriver, validatedAt time.Time, ready bool) {
	p.script = script
	p.setScriptReadiness(validatedAt, ready)
	p.Input = Input{Seq: p.Input.Seq}
	p.InputAt = time.Time{}
	p.FirePending = false
}

// The caller holds Hub.mu and has returned the room to pre-match setup.
func promoteRoomScripts(r *Room, now time.Time) {
	for _, p := range r.members() {
		next := p.nextScript
		if next == nil || p.waitingAgent {
			continue
		}
		p.nextScript = nil
		ready := socketLive(p) && (next.ready || !now.Before(next.validatedAt.Add(scriptReadyDelay)))
		p.activateRoomScript(next.driver, next.validatedAt, ready)
		if p.Client != nil {
			notice := scriptStatus(r, p, "active", "")
			notice["promoted"] = true
			p.Client.enqueue(notice)
		}
	}
}

// Called with Hub.mu held. The caller must revalidate admission after compilation.
func (h *Hub) compileRoomScript(source string) (cel.Program, error) {
	select {
	case scriptCompilers <- struct{}{}:
	default:
		return nil, errScriptCompilerBusy
	}
	h.mu.Unlock()
	defer h.mu.Lock()
	defer func() { <-scriptCompilers }()
	return compileScript(source)
}

var errScriptCompilerBusy = errors.New("服务器正在验证其他策略，请稍后重试。")

func scriptStatus(r *Room, p *Player, status, message string) map[string]any {
	packet := map[string]any{"type": "script_status", "room": r.Code, "member": p.Member, "status": status, "message": message}
	p.addScriptParticipantIDs(packet)
	return packet
}

func (p *Player) addScriptParticipantIDs(packet map[string]any) {
	if p.script != nil && p.script.archiveID != "" {
		packet["scriptParticipantId"] = p.script.archiveID
	}
	if p.nextScript != nil && p.nextScript.driver.archiveID != "" {
		packet["nextScriptParticipantId"] = p.nextScript.driver.archiveID
	}
}

func shortScriptMessage(s string) string {
	runes := []rune(s)
	if len(runes) > 160 {
		return string(runes[:160]) + "…"
	}
	return s
}
