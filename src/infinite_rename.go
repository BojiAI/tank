package main

import (
	"errors"
	"time"
)

// Only the authenticated connection's two seats can be renamed. The server
// mutex also excludes reconnect replacement and room-seat retirement.
func (s *infiniteServer) renamePilot(c *Client, msg infiniteMessage, now time.Time) {
	defer s.hub.syncAccountCallsigns()
	s.mu.Lock()
	defer s.mu.Unlock()
	fail := func(message string) {
		c.enqueue(map[string]any{"type": "rename_error", "requestId": msg.RequestID, "seat": msg.Seat, "message": message})
	}
	if err := s.applySeatMigrations(); err != nil {
		fail(infinitePublicStoreBusy)
		return
	}
	connection, ok := s.connections[c]
	if s.closed || !ok || connection.arena == nil || connection.pilot == nil {
		fail("请先重新连接，再更改游戏昵称。")
		return
	}
	if connection.seat != nil && !s.hub.validInfiniteMember(connection.room.room, connection.seat, connection.room.generation) {
		fail("此房间席位已不可用。")
		return
	}
	if msg.RequestID == 0 || msg.RequestID > 1<<53-1 || msg.Seat < 0 || msg.Seat > 1 {
		fail("请选择当前出战的本地坦克。")
		return
	}
	name := cleanCallsign(msg.Name)
	if name == "" {
		fail("可使用文字、数字、句点（.）、#、空格、连字符和下划线，最多 16 个字符。")
		return
	}
	pilot, member := connection.pilot, connection.seat
	if msg.Seat == 1 {
		pilot, member = connection.local, connection.localSeat
	}
	if pilot == nil {
		fail("此本地坦克已不可用。")
		return
	}
	a := connection.arena
	a.mu.Lock()
	valid := connection.pilot.client == c &&
		(pilot == connection.pilot || pilot == connection.pilot.local)
	a.mu.Unlock()
	if !valid {
		fail("请先重新连接，再更改游戏昵称。")
		return
	}
	names := []string{connection.pilot.Name}
	if msg.Seat == 0 {
		names[0] = name
	}
	if connection.local != nil {
		localName := connection.local.Name
		if msg.Seat == 1 {
			localName = name
		}
		names = append(names, localName)
	}
	var claimErr error
	if connection.local != nil && connection.local.publicKey != connection.pilot.publicKey {
		_, claimErr = s.hub.callsigns.claimSeatAccounts([]accountSeatClaim{{token: connection.pilot.publicToken, name: names[0]}, {token: connection.local.publicToken, name: names[1]}}, nil)
	} else {
		_, claimErr = s.hub.callsigns.claim(connection.pilot.publicToken, names)
	}
	if err := claimErr; err != nil {
		packet := map[string]any{"type": "rename_error", "requestId": msg.RequestID, "seat": msg.Seat, "message": err.Error()}
		var conflict *callsignConflictError
		var reserved *callsignReservedError
		if errors.As(err, &reserved) {
			packet["code"], packet["reason"], packet["conflicts"] = "callsign_reserved", "reserved", reserved.Conflicts
		} else if errors.As(err, &conflict) {
			packet["code"] = "callsign_taken"
			packet["conflicts"] = conflict.Conflicts
		} else if errors.Is(err, errCallsignImmutable) {
			packet["code"] = "callsign_immutable"
		} else if errors.Is(err, errOnlineOwnerRevoked) {
			packet["code"] = "account_key_revoked"
		} else {
			packet["code"] = "server_busy"
		}
		c.enqueue(packet)
		return
	}
	if connection.seat != nil && !s.hub.renameInfiniteMember(connection.room, connection.seat, member, name, now) {
		fail("此房间席位已不可用。")
		return
	}
	a.mu.Lock()
	pilot.Name = name
	a.mu.Unlock()
	if a == s.public {
		if err := s.persistPublicLocked(nil, nil); err != nil {
			s.publicStoreError(err)
			fail(infinitePublicStoreBusy)
			return
		}
	}
	c.enqueue(map[string]any{"type": "renamed", "requestId": msg.RequestID, "seat": msg.Seat, "name": name})
}

// Hub metadata and the streamed arena keep one raw callsign. Do not acquire an
// arena mutex here: room broadcasts can run independently of Infinity input.
func (h *Hub) renameInfiniteMember(key infiniteRoom, owner, member *Player, name string, now time.Time) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	r := key.room
	if !h.infiniteMemberValid(r, owner, key.generation, now) || member == nil || !r.contains(member) ||
		(member != owner && !infinityOwnsLocal(owner, member)) {
		return false
	}
	member.Name = name
	if tank := r.tankFor(member); tank != nil {
		tank.Name = name
	}
	r.LastAction = now
	h.broadcastRoom(r)
	return true
}
