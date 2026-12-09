package main

import (
	"cmp"
	"maps"
	"slices"
	"sync"
	"sync/atomic"
)

// One board lasts for the lifetime of the room, including rematches and mode
// changes. Its own lock lets the Infinity simulation submit results without
// acquiring Hub.mu (the room roster and the arena have independent locks).
type roomStandingsBoard struct {
	mu      sync.Mutex
	rows    map[standingKey]*roomStanding
	sorted  []roomStanding
	waiting []roomStandingsBatch
	changed atomic.Bool
}

type standingKey struct {
	participant string
	member      uint64
}

const roomStandingsPageSize = 100

type roomStanding struct {
	Rank      int    `json:"rank"`
	Member    uint64 `json:"member"`
	Name      string `json:"name"`
	Kind      string `json:"kind"`
	AvatarURL string `json:"avatarUrl,omitempty"`
	Wins      int    `json:"wins"`
	Losses    int    `json:"losses"`
	Draws     int    `json:"draws"`
	roundCombat
	account string
}

type roomEntrant struct {
	board              *roomStandingsBoard
	key                standingKey
	account            string
	member             uint64
	name, kind, avatar string
}

func entrantFor(board *roomStandingsBoard, p *Player) roomEntrant {
	if board == nil || p == nil || p.Kind == "bot" || p.Member == 0 {
		return roomEntrant{}
	}
	key := standingKey{participant: p.identity.ParticipantID}
	kind := "human"
	switch {
	case p.identity.Kind == guestAgentKind:
		kind = "guestAgent"
	case p.identity.Kind == guestPlayerKind:
		kind = "guestPlayer"
	case p.identity.Kind == "agent":
		kind = "agent"
	case p.Kind == "local":
		kind = "local"
	}
	if key.participant == "" || p.guest() {
		key = standingKey{member: p.Member}
	}
	return roomEntrant{board, key, p.identity.AccountID, p.Member, p.Name, kind, p.identity.AvatarURL}
}

type roomStandingUpdate struct {
	entrant roomEntrant
	result  string
	combat  roundCombat
}

type roomStandingsBatch struct {
	updates []roomStandingUpdate
	fence   roundFence
}

type standingsUpdates map[*roomStandingsBoard][]roomStandingUpdate

func (changes *standingsUpdates) add(e roomEntrant, result string, combat roundCombat) {
	if e.board == nil {
		return
	}
	if *changes == nil {
		*changes = make(standingsUpdates)
	}
	(*changes)[e.board] = append((*changes)[e.board], roomStandingUpdate{e, result, combat})
}

// Publish all pilots in one simulation tick together, after its durable journal
// fence, including when a public Infinity encounter spans two home rooms.
func (changes standingsUpdates) submit(fence roundFence) {
	for board, updates := range changes {
		board.mu.Lock()
		board.waiting = append(board.waiting, roomStandingsBatch{updates, fence})
		board.flush()
		board.changed.Store(true)
		board.mu.Unlock()
	}
}

// Caller holds mu. Applying in FIFO order also preserves settlements submitted
// by successive arenas after the room returns to its lobby.
func (b *roomStandingsBoard) flush() {
	for len(b.waiting) > 0 && !b.waiting[0].fence.blocked() {
		for _, change := range b.waiting[0].updates {
			b.apply(change)
		}
		b.waiting[0] = roomStandingsBatch{}
		b.waiting = b.waiting[1:]
	}
}

func (b *roomStandingsBoard) apply(change roomStandingUpdate) {
	e, result, combat := change.entrant, change.result, change.combat
	if b.rows == nil {
		b.rows = make(map[standingKey]*roomStanding)
	}
	row := b.rows[e.key]
	if row == nil {
		row = &roomStanding{}
		b.rows[e.key] = row
	}
	if e.member > row.Member {
		e.setProfile(row)
	}
	b.sorted = nil
	switch result {
	case "win":
		row.Wins++
	case "loss":
		row.Losses++
	case "draw":
		row.Draws++
	}
	row.Eliminations += combat.Eliminations
	row.Deaths += combat.Deaths
	row.SelfDestructs += combat.SelfDestructs
	row.TeamKills += combat.TeamKills
}

func (e roomEntrant) setProfile(row *roomStanding) {
	row.Member, row.Name, row.Kind, row.AvatarURL, row.account = e.member, e.name, e.kind, e.avatar, e.account
}

// The sorted copy is immutable once published. Uniform room broadcasts carry
// the first page and any attending pilots outside it. A member can request the
// rest in bounded pages without exposing a room's guests to public HTTP.
func (b *roomStandingsBoard) standings(members []*Player, offset int, includePresent bool) ([]roomStanding, int) {
	if b == nil {
		return nil, 0
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	b.flush()
	if len(b.waiting) > 0 {
		b.changed.Store(true)
	}
	if len(b.rows) == 0 {
		return nil, 0
	}
	for _, p := range members {
		e := entrantFor(b, p)
		if row := b.rows[e.key]; row != nil && e.member >= row.Member && (e.member != row.Member || e.name != row.Name || e.kind != row.Kind || e.avatar != row.AvatarURL) {
			e.setProfile(row)
			b.sorted = nil
		}
	}
	if b.sorted == nil {
		rows := slices.Collect(maps.Values(b.rows))
		slices.SortFunc(rows, func(a, b *roomStanding) int {
			return cmp.Or(cmp.Compare(b.Wins, a.Wins), cmp.Compare(b.Draws, a.Draws), cmp.Compare(a.Losses, b.Losses), cmp.Compare(b.Eliminations, a.Eliminations), cmp.Compare(a.Member, b.Member))
		})
		b.sorted = make([]roomStanding, len(rows))
		for i, row := range rows {
			row.Rank = i + 1
			b.sorted[i] = *row
		}
	}
	total := len(b.sorted)
	if offset >= total {
		return nil, total
	}
	end := offset + min(total-offset, roomStandingsPageSize)
	page := b.sorted[offset:end:end]
	if includePresent && end < total {
		var extras []roomStanding
		for _, p := range members {
			e := entrantFor(b, p)
			if row := b.rows[e.key]; row != nil && row.Rank > end && row.Member == e.member {
				extras = append(extras, *row)
			}
		}
		slices.SortFunc(extras, func(a, b roomStanding) int { return cmp.Compare(a.Rank, b.Rank) })
		page = append(page, extras...)
	}
	return page, total
}

func (h *Hub) sendRoomStandings(c *Client, m clientMessage) {
	r, p := c.room, c.player
	if r == nil || p == nil || p.Client != c || !r.contains(p) || m.RoomCode != r.Code {
		queueError(c, m.Type, "not_joined", "请先加入该房间。")
		return
	}
	if m.Offset < 0 {
		queueError(c, m.Type, "invalid_offset", "战绩页码无效。")
		return
	}
	entries, total := r.Game.roomBoard.standings(r.members(), m.Offset, false)
	if entries == nil {
		entries = []roomStanding{}
	}
	c.enqueue(map[string]any{"type": "room_standings_page", "code": r.Code, "offset": m.Offset, "entries": entries, "total": total})
}

func (b *roomStandingsBoard) forget(account string) bool {
	if b == nil || account == "" {
		return false
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	changed := false
	for i := range b.waiting {
		b.waiting[i].updates = slices.DeleteFunc(b.waiting[i].updates, func(u roomStandingUpdate) bool { return u.entrant.account == account })
	}
	for key, row := range b.rows {
		if row.account == account {
			delete(b.rows, key)
			b.sorted = nil
			changed = true
		}
	}
	return changed
}
