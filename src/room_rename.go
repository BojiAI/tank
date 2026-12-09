package main

import "time"

// renameRoom changes only the public room key. The room object, roster, scores,
// chat, reconnect identities and current maze remain intact.
func (h *Hub) renameRoom(c *Client, m clientMessage, now time.Time) {
	fail := func(code, text string) {
		e := roomError(code, text)
		e["action"] = "rename_room"
		c.enqueue(e)
	}
	r, p := c.room, c.player
	if r == nil || p == nil || p.Client != c || !r.contains(p) {
		fail("not_joined", "请先加入联机房间，再更改名称。")
		return
	}
	if r.Host != p.ID {
		fail("not_host", "只有房主可以更改房间代码。")
		return
	}
	if r.Match != nil || r.Queue != nil || r.hasAway() {
		fail("room_busy", "请让队伍返回房间并取消匹配后再更改名称。")
		return
	}
	code := cleanCode(m.Code)
	if !validCode(code) {
		fail("bad_code", "房间名称须为单行 1–128 个字符。")
		return
	}
	old := r.Code
	if code == old {
		c.enqueue(map[string]any{"type": "room_renamed", "old": old, "room": code, "unchanged": true})
		return
	}
	if h.rooms[code] != nil {
		fail("room_exists", "此房间代码已被使用，请选择其他名称。")
		return
	}

	// Preserve automatic reconnects that were already in flight when the host
	// renamed the room. Old public invite links are not aliases for fresh joins.
	for _, member := range r.members() {
		if member == nil || member.Token == "" {
			continue
		}
		h.rememberResumeRoute(old, member.Token, r, now)
	}

	delete(h.rooms, old)
	r.Code = code
	h.rooms[code] = r
	r.LastAction = now
	event := map[string]any{"type": "room_renamed", "old": old, "room": code}
	for _, member := range r.members() {
		if member != nil && member.Client != nil {
			member.Client.enqueue(event)
		}
	}
	h.broadcastRoom(r)
}
