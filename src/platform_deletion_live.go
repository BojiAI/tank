package main

import (
	"encoding/json"
	"slices"
)

func (p *platformStore) infinityHashes(a deletionAccount) map[string]bool {
	hashes := make(map[string]bool, 2)
	for _, id := range []string{a.id, a.agent} {
		if id != "" {
			hash, _ := publicTokenHash(p.seatToken(gameIdentity{GameID: "leqra", ParticipantID: id}))
			hashes[hash] = true
		}
	}
	return hashes
}

// Scrub all ledgers first: removing a travelling player can broadcast their home room.
func (h *Hub) forgetDeletedSeats(account string) {
	affected := map[*Room][]*Player{}
	for _, r := range h.rooms {
		changed := r.Game.eraseMatchParticipant(account)
		if r.Game.roomBoard.forget(account) {
			changed = true
		}
		for _, p := range r.members() {
			if p.identity.AccountID != account {
				continue
			}
			affected[r] = append(affected[r], p)
			p.Name = deletedRankName
			if tank := r.tankFor(p); tank != nil {
				tank.Name = deletedRankName
			}
		}
		owned := func(m ChatMessage) bool { return m.accountID == account }
		chats := len(r.Chat) + len(r.OpponentChat)
		r.Chat = slices.DeleteFunc(r.Chat, owned)
		r.OpponentChat = slices.DeleteFunc(r.OpponentChat, owned)
		if (changed || chats != len(r.Chat)+len(r.OpponentChat)) && len(affected[r]) == 0 {
			affected[r] = nil
		}
	}
	for key, route := range h.resumeRoutes {
		if route.Returned != nil && route.Returned.identity.AccountID == account {
			delete(h.resumeRoutes, key)
		}
	}
	for r, seats := range affected {
		for _, p := range seats {
			if r.member(p.ID) != p {
				continue
			}
			if p.Client != nil {
				p.Client.accountRevoked = true
				stopAccountTransport(p.Client, roomError("login_required", gameLoginRequired))
			}
			h.expirePlayer(r, p.ID)
		}
		h.finishQueueForfeit(r)
		r.stateDirty = true
		h.broadcastRoom(r)
	}
}

// The ledger outlives departed players. Frozen reports and survival retry checkpoints
// are independent copies, so detach all three from the account before the next broadcast.
func (g *Game) eraseMatchParticipant(account string) bool {
	if g == nil || g.stats == nil {
		return false
	}
	deleted := make(map[int]bool)
	for seat, row := range g.stats.members {
		if seat == nil || seat.identity.AccountID != account {
			continue
		}
		deleted[row.ID] = true
		delete(g.stats.members, seat)
		row.Name, row.participant = deletedRankName, nil
		for _, tank := range g.Tanks {
			if tank != nil && tank.stats == row {
				tank.Name = deletedRankName
			}
		}
	}
	if cp := g.survivalCheckpoint; cp != nil {
		for i := range cp.rows {
			row := &cp.rows[i]
			if row.participant != nil && row.participant.identity.AccountID == account {
				row.Name, row.participant = deletedRankName, nil
			}
		}
	}
	if len(deleted) == 0 {
		return false
	}
	if report := g.matchReport; report != nil {
		for i := range report.Players {
			if deleted[report.Players[i].ID] {
				report.Players[i].Name = deletedRankName
			}
		}
		g.matchReportWire, _ = json.Marshal(report)
	}
	return true
}

// Infinity holds its admission/tick lock throughout deletion. Retiring a pilot may snapshot its
// score once more; remove the corresponding cache and pending write after all retirements.
func (s *infiniteServer) forgetDeletedParticipants(a deletionAccount) {
	matches := func(id string) bool { return id != "" && (id == a.id || id == a.agent) }
	for c, seat := range s.connections {
		if c.identity.AccountID == a.id || matches(c.localParticipant) {
			delete(s.connections, c)
			s.retire(seat)
			stopAccountTransport(c, roomError("login_required", gameLoginRequired))
		}
	}
	for key, res := range s.reservations {
		c := res.connection
		if c.pilot != nil && matches(c.pilot.participant) || c.local != nil && matches(c.local.participant) {
			s.expireReservation(key, res)
		}
	}
	s.forgetPublicProfiles(s.hub.platform.infinityHashes(a))
}
