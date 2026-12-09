package main

import "time"

// unshareRoom closes the server room. A legacy unshare lets the host keep
// the roster locally. Dissolving sends every controller back to the lobby.
func (h *Hub) unshareRoom(c *Client, now time.Time, dissolve bool) {
	action := "取消房间分享"
	if dissolve {
		action = "解散房间"
	}
	fail := func(code, text string) { e := roomError(code, text); e["action"] = "unshare"; c.enqueue(e) }
	r, host := c.room, c.player
	if r == nil || host == nil || host.Client != c || !r.contains(host) {
		fail("not_joined", "请先加入房间，再"+action+"。")
		return
	}
	if r.Host != host.ID {
		fail("host_only", "只有房主可以"+action+"。")
		return
	}
	if r.Queue != nil || r.Match != nil || r.hasAway() {
		fail("room_busy", "请先退出匹配并返回房间，再"+action+"。")
		return
	}
	if !r.setupOpen() {
		fail("match_active", "请先结束对战，再"+action+"。")
		return
	}
	h.closeSharedRoom(r, now, func(cl *Client) map[string]any {
		if dissolve {
			message := "房主已解散房间。"
			if cl == c {
				message = "房间已解散。"
			}
			return map[string]any{"type": "room_offline", "room": r.Code, "message": message, "dissolved": true}
		}
		if cl == c {
			return map[string]any{"type": "unshared", "room": r.Code}
		}
		return map[string]any{"type": "room_offline", "room": r.Code, "message": "房主已取消房间分享。"}
	})
}

func (h *Hub) closeSharedRoom(r *Room, now time.Time, notice func(*Client) map[string]any) {
	// Notify each socket once. A primary pilot and their local P2 can share one
	// Client, so iterating seats directly would otherwise enqueue duplicate
	// unshared/room_offline packets and make the browser run teardown twice.
	var seen [maxRoomMembers]*Client
	seenN := 0
	for _, p := range r.members() {
		if p == nil || p.Client == nil {
			continue
		}
		cl := p.Client
		duplicate := false
		for i := 0; i < seenN; i++ {
			if seen[i] == cl {
				duplicate = true
				break
			}
		}
		if duplicate {
			continue
		}
		seen[seenN] = cl
		seenN++
		cl.enqueue(notice(cl))
		h.forgetHostedSeat(cl)
		cl.room = nil
		cl.player = nil
		cl.mapGeneration = -1
		cl.born = now // Give the writer time to deliver the terminal notice.
	}
	for _, p := range r.members() {
		if p == nil {
			continue
		}
		p.Client = nil
		p.Input = Input{}
		p.FirePending = false
		p.Ready = false
	}
	r.LastAction = now
	delete(h.publicInfinityRequests, r)
	delete(h.rooms, r.Code)
}
