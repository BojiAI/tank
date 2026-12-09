package main

import (
	"crypto/sha256"
	"errors"
	"fmt"
	"log"
	"math"
	"sort"
	"time"

	"cel.dev/cel-go/cel"
)

type rankedSignup struct {
	rankedEntrant
	program   cel.Program
	cancelled bool
}

type rankedMatch struct {
	GameID, ID, Category string
	Entrants             [2]rankedEntrant
	Started              time.Time
	decision             *rankOutcome
	nextSave             time.Time
	Result               *rankedResult
}

func (r *Room) rankedMatch() *rankedMatch {
	if r == nil || r.Match == nil {
		return nil
	}
	return r.Match.Ranked
}

func rankQueueName(category string) string {
	switch category {
	case "human":
		return "真人淘汰赛排位"
	case "realtime":
		return "实时 Agent 淘汰赛排位"
	default:
		return "CEL Agent 淘汰赛排位"
	}
}

func (h *Hub) joinRanked(c *Client, m clientMessage, now time.Time) {
	r, p := c.room, c.player
	fail := func(code, msg string) { queueError(c, m.Type, code, msg) }
	if h.ranked == nil || h.platform == nil {
		fail("ranked_unavailable", "排位暂不可用。")
		return
	}
	if p == nil || p.Client != c || !socketLive(p) || !r.contains(p) || c.identity.GameID != rankedGame || c.identity.SessionID == "" {
		fail("not_joined", "请先登录并进入自己的单人联机房间。")
		return
	}
	id := c.identity
	if !validRankCategory(m.Category) || (m.Category == "human") != (id.Kind == "human") || (id.Kind != "agent" && id.Kind != "human") {
		fail("wrong_category", "请选择与当前参赛身份对应的排位类别。")
		return
	}
	if (m.Category == "cel") != (m.Source != "") {
		fail("bad_script", "CEL 排位须提交本场使用的策略，其他类别只能实时驾驶。")
		return
	}
	scriptVersion := ""
	if m.Category == "cel" {
		scriptVersion = fmt.Sprintf("%x", sha256.Sum256([]byte(m.Source)))
	}
	if q := r.Queue; q != nil && q.Ranked != nil && q.Leader == p && q.Ranked.SessionID == id.SessionID && q.Ranked.Category == m.Category && !q.Ranked.cancelled {
		if q.Ranked.ScriptVersion != scriptVersion {
			fail("strategy_locked", "本次报名已锁定策略。请先取消排队，再提交新版本。")
			return
		}
		h.broadcastRoom(r)
		return
	}
	if ranked := r.rankedMatch(); ranked != nil && !p.Spectating && ranked.Category == m.Category {
		if ranked.Entrants[p.ID].ScriptVersion != scriptVersion {
			fail("strategy_locked", "本场参赛策略已锁定。")
			return
		}
		h.broadcastRoom(r)
		return
	}
	if !rankLobbyAvailable(c, r, p) {
		fail("ranked_solo", "请从只有一名参战玩家的准备房间报名。")
		return
	}
	signup := &rankedSignup{rankedEntrant: rankedEntrant{GameID: id.GameID, Category: m.Category, Owner: id.AccountID, ParticipantID: id.ParticipantID, Name: id.DisplayName, SessionID: id.SessionID}}
	if m.Category == "cel" {
		program, err := h.compileRoomScript(m.Source)
		if err != nil {
			fail("bad_script", shortScriptMessage(err.Error()))
			return
		}
		if !rankLobbyAvailable(c, r, p) || c.identity.SessionID != id.SessionID {
			fail("ranked_solo", "房间或驾驶会话已变化，请重新报名。")
			return
		}
		if h.scriptSlotsFull() {
			fail("script_full", "服务器策略席位已满。")
			return
		}
		signup.program = program
		signup.ScriptVersion = scriptVersion
	}
	if _, err := h.platform.resolveGame(id.GameID, c.gameSession); err != nil {
		fail("unauthorized", "游戏会话已过期，请重新登录。")
		return
	}
	total, source := 0, 0
	for _, q := range h.queues {
		if q.Ranked != nil && q.Ranked.GameID == id.GameID && q.Ranked.Category == m.Category {
			total++
			if c.sourceIP != "" && q.SourceIP == c.sourceIP {
				source++
			}
		}
	}
	if total >= maxQueueTickets || source >= maxSourceQueueTickets {
		fail("queue_full", "排位队列已满，请稍后重试。")
		return
	}
	e, err := h.ranked.enqueue(signup.rankedEntrant, now)
	if err != nil {
		if errors.Is(err, errRankOccupied) {
			fail("ranked_occupied", "此身份已有排位报名或对局。")
		} else {
			fail("ranked_unavailable", "暂时无法保存排位报名。")
		}
		return
	}
	signup.rankedEntrant = e
	d, _ := queueDefinition("elimination-1")
	d.Key = "ranked-" + m.Category
	d.Name = rankQueueName(m.Category)
	h.nextQueueID++
	q := &QueueTicket{ID: h.nextQueueID, Ranked: signup, Definition: d, Room: r, Leader: p, SourceIP: c.sourceIP, Pilots: []*Player{p}, Controllers: []*Player{p}, Accepted: map[*Player]bool{p: true}, Created: now, Enqueued: now}
	r.Queue = q
	h.queues[q.ID] = q
	r.LastAction = now
	h.broadcastRoom(r)
}

func rankLobbyAvailable(c *Client, r *Room, p *Player) bool {
	if r == nil || c.room != r || c.player != p || p.Client != c || !socketLive(p) || p.Spectating || r.Queue != nil || r.Match != nil || r.hasAway() || !r.setupOpen() {
		return false
	}
	// Agents can queue from a solo staging room without holding room ownership.
	if r.Host != p.ID && (c.identity.Kind != "agent" || r.Host >= 0 || r.humanHosted) {
		return false
	}
	for _, other := range r.members() {
		if other != p && other.Kind != "bot" && (!other.Spectating || other.Kind == "local") {
			return false
		}
	}
	return true
}

func rankedRange(wait time.Duration) float64 {
	return min(400, 100+50*float64(max(time.Duration(0), wait)/(10*time.Second)))
}

// An isolated oldest ticket does not prevent the remaining tickets matching.
// Sorted traversal also gives equal-distance opponents deterministic age priority.
func rankPair(pool []*QueueTicket, now time.Time) [2]*QueueTicket {
	sort.Slice(pool, func(i, j int) bool {
		a, b := pool[i], pool[j]
		return a.Enqueued.Before(b.Enqueued) || a.Enqueued.Equal(b.Enqueued) && a.ID < b.ID
	})
	for i, a := range pool {
		best := math.Inf(1)
		var opponent *QueueTicket
		for _, b := range pool[i+1:] {
			x, y := a.Ranked, b.Ranked
			if x.cancelled || y.cancelled || x.GameID != y.GameID || x.Category != y.Category || x.ParticipantID == y.ParticipantID {
				continue
			}
			diff := math.Abs(x.Rating - y.Rating)
			if diff < best && diff <= min(rankedRange(now.Sub(a.Enqueued)), rankedRange(now.Sub(b.Enqueued))) {
				best, opponent = diff, b
			}
		}
		if opponent != nil {
			return [2]*QueueTicket{a, opponent}
		}
	}
	return [2]*QueueTicket{}
}

func (h *Hub) matchRankedQueues(now time.Time) {
	if h.ranked == nil || !h.matchmakingEnabled {
		return
	}
	for made := 0; made < 4 && len(h.rooms) < h.maxRooms; made++ {
		var pool []*QueueTicket
		for _, q := range h.queues {
			if q.Ranked != nil && !q.Ranked.cancelled {
				pool = append(pool, q)
			}
		}
		pair := rankPair(pool, now)
		if pair[0] == nil {
			if !h.matchGuestScript(pool, now) {
				return
			}
			continue
		}
		valid := true
		for _, q := range pair {
			if !h.queueValid(q) || !h.rankSessionValid(q) {
				h.cancelQueue(q.Room, "排位驾驶会话已失效。")
				valid = false
			}
		}
		if valid && !h.createQueueMatch([2][]*QueueTicket{{pair[0]}, {pair[1]}}, pair[0].Definition, now) {
			return
		}
	}
}
func (h *Hub) rankSessionValid(q *QueueTicket) bool {
	c := q.Leader.Client
	if c == nil || h.platform == nil {
		return false
	}
	id, err := h.platform.resolveGame(q.Ranked.GameID, c.gameSession)
	return err == nil && id.ParticipantID == q.Ranked.ParticipantID && id.AccountID == q.Ranked.Owner && id.SessionID == q.Ranked.SessionID
}

func (h *Hub) bindRankedMatch(battle *Room, tickets []*QueueTicket, now time.Time) bool {
	if tickets[0].Ranked == nil {
		return true
	}
	if len(tickets) != 2 || tickets[1].Ranked == nil || h.ranked == nil {
		return false
	}
	pair := [2]rankedEntrant{tickets[0].Ranked.rankedEntrant, tickets[1].Ranked.rankedEntrant}
	for i, q := range tickets {
		p := battle.Players[i]
		if p == nil || p.identity.ParticipantID != pair[i].ParticipantID || p.identity.SessionID != pair[i].SessionID || q.Ranked.cancelled {
			return false
		}
	}
	id, err := h.ranked.pair(pair, now)
	if err != nil {
		return false
	}
	battle.Match.Ranked = &rankedMatch{GameID: pair[0].GameID, ID: id, Category: pair[0].Category, Entrants: pair}
	for i, q := range tickets {
		if q.Ranked.program != nil {
			driver := newStrategyDriver(q.Ranked.program)
			if battle.Players[i].platformScript {
				driver.archiveID = q.Ranked.ParticipantID
			}
			battle.Players[i].script = driver
		}
	}
	return true
}

func (h *Hub) watchRanked(c *Client) {
	for _, r := range h.rooms {
		m := r.rankedMatch()
		if m == nil || m.Result != nil || m.Category != "cel" {
			continue
		}
		for _, e := range m.Entrants {
			if c.identity.Kind == "agent" && c.identity.ParticipantID == e.ParticipantID && c.identity.GameID == m.GameID {
				c.enqueue(map[string]any{"type": "ranked_active", "room": r.Code, "matchId": m.ID, "gameId": m.GameID, "category": m.Category})
				return
			}
		}
	}
	queueError(c, "ranked_watch", "no_ranked_match", "当前没有可查看的 CEL 排位对局。")
}

// Evaluate both seats together, before the general room cleanup can remove
// either one. Locked participants remain present throughout reconnect grace.
func (h *Hub) checkRankedClock(r *Room, now time.Time) {
	m := r.rankedMatch()
	if m == nil {
		return
	}
	if m.decision != nil {
		if m.Result == nil && !now.Before(m.nextSave) {
			h.saveRanked(r, now)
		}
		return
	}
	if m.Category != "cel" {
		failed := [2]bool{}
		for i := range failed {
			p := r.Players[i]
			if (p == nil || !p.platformScript) && !socketLive(p) && (m.Started.IsZero() || p == nil || !p.DisconnectedAt.IsZero() && !now.Before(p.DisconnectedAt.Add(reconnectGrace))) {
				failed[i] = true
			}
		}
		if failed[0] || failed[1] {
			h.failRankedSeats(r, failed, "disconnect", now)
			return
		}
	}
	if !m.Started.IsZero() && !now.Before(m.Started.Add(15*time.Minute)) {
		winner := -1
		if r.Game.Scores[0] > r.Game.Scores[1] {
			winner = 0
		} else if r.Game.Scores[0] < r.Game.Scores[1] {
			winner = 1
		}
		h.endRanked(r, rankOutcome{winner, false, "time_limit"}, now)
	}
}
func (h *Hub) afterRankedStep(r *Room, failures [maxTanks]error, now time.Time) {
	m := r.rankedMatch()
	if m == nil || m.decision != nil {
		return
	}
	if m.Started.IsZero() && r.Game.Phase == "playing" {
		m.Started = now
	}
	if outcome, decided := m.stepOutcome(r.Game, failures); decided {
		h.endRanked(r, outcome, now)
	}
}

func (m *rankedMatch) stepOutcome(g *Game, failures [maxTanks]error) (rankOutcome, bool) {
	failed := [2]bool{failures[0] != nil, failures[1] != nil}
	if failed[0] || failed[1] {
		return m.departureOutcome(failed, "script_failure"), true
	}
	if g.Phase == "matchOver" || g.Phase == "roundOver" && g.roundClinched {
		return rankOutcome{g.Winner, false, "score_target"}, true
	}
	return rankOutcome{}, false
}
func (h *Hub) failRankedSeats(r *Room, failed [2]bool, reason string, now time.Time) {
	m := r.rankedMatch()
	if m == nil || m.decision != nil {
		return
	}
	h.endRanked(r, m.departureOutcome(failed, reason), now)
}
func (m *rankedMatch) departureOutcome(failed [2]bool, reason string) rankOutcome {
	o := rankOutcome{winner: -1, reason: reason}
	switch {
	case m.Started.IsZero():
		o.void = true
		o.reason = "before_start"
	case failed[0] && failed[1]:
		o.void = true
	case failed[0]:
		o.winner = 1
	default:
		o.winner = 0
	}
	return o
}
func (h *Hub) rankedDeparture(r *Room, p *Player, now time.Time) {
	if r.rankedMatch() == nil || p == nil || p.Spectating || p.ID < 0 || p.ID > 1 {
		return
	}
	h.failRankedSeats(r, [2]bool{p.ID == 0, p.ID == 1}, "forfeit", now)
}

func (h *Hub) endRanked(r *Room, o rankOutcome, now time.Time) {
	m := r.rankedMatch()
	if m.decision != nil {
		return
	}
	m.decision = &o
	g := r.Game
	g.finishMatchStats(o.winner)
	g.Phase, g.Winner, g.PhaseTime = "matchOver", o.winner, 0
	g.emit("matchEnd", nil, o.winner, "排位对局结束。")
	r.stateDirty = true
	h.saveRanked(r, now)
}
func (h *Hub) saveRanked(r *Room, now time.Time) {
	m := r.rankedMatch()
	result, err := h.ranked.settle(m.GameID, m.ID, *m.decision, now)
	if err != nil {
		log.Printf("record ranked match %s: %v", m.ID, err)
		m.nextSave = now.Add(time.Second)
		return
	}
	r.applyRankedResult(result)
	h.broadcastRoom(r)
}

// The persisted outcome also closes a room when account deletion settled it outside its tick.
func (r *Room) applyRankedResult(result *rankedResult) {
	m := r.rankedMatch()
	m.Result = result
	m.decision = &rankOutcome{winner: result.Winner, void: result.Status == "void", reason: result.Reason}
	if g := r.Game; g != nil && g.Phase != "matchOver" {
		g.finishMatchStats(result.Winner)
		g.Phase, g.Winner, g.PhaseTime = "matchOver", result.Winner, 0
	}
	r.stateDirty = true
}
