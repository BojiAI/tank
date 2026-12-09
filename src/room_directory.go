package main

import (
	"encoding/json"
	"net/http"
	"sort"
	"time"
)

// Deliberately public fields. Player identities, invitations to private rooms
// and the credentials used to reconnect never appear in this response.
type listedRoom struct {
	ID       string `json:"id"`
	Code     string `json:"code"`
	Mode     string `json:"mode"`
	Players  int    `json:"players"`
	Capacity int    `json:"capacity"`
	Status   string `json:"status"`
}

func (r *Room) listedRoom() (listedRoom, bool) {
	if r == nil || r.directoryID == "" || r.Match != nil {
		return listedRoom{}, false
	}
	host := r.member(r.Host)
	if host == nil || (host.Away == nil && !socketLive(host)) {
		return listedRoom{}, false
	}
	rules := r.Game.settings()
	entry := listedRoom{ID: r.directoryID, Code: r.Code, Mode: rules.Mode, Players: participantCount(r.Players), Capacity: r.combatCapacity(), Status: "open"}
	if rules.Infinity || r.infinityActive {
		entry.Mode = "infinity"
	}
	switch {
	case r.Queue != nil || r.hasAway():
		entry.Status = "busy"
	case r.Game.roundFence != nil || !r.setupOpen():
		entry.Status = "playing"
	case r.freeJoinSeat() < 0:
		entry.Status = "full"
	}
	return entry, true
}

func (h *Hub) publicRooms() []listedRoom {
	h.mu.Lock()
	rooms := []listedRoom{}
	for _, r := range h.rooms {
		if entry, listed := r.listedRoom(); listed {
			rooms = append(rooms, entry)
		}
	}
	h.mu.Unlock()
	sort.Slice(rooms, func(i, j int) bool {
		a, b := rooms[i], rooms[j]
		if (a.Status == "open") != (b.Status == "open") {
			return a.Status == "open"
		}
		return a.Code < b.Code
	})
	return rooms
}

func (a *App) roomDirectory(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(struct {
		Rooms []listedRoom `json:"rooms"`
	}{a.hub.publicRooms()})
}

// A new listing receives a new ID even when its public room name is reused.
func (r *Room) setListing(c *Client, listed bool, action string) bool {
	if !listed {
		r.directoryID = ""
	} else if r.directoryID == "" {
		id, err := randomString(16)
		if err != nil {
			queueError(c, action, "server_error", "无法公开房间，请稍后重试。")
			return false
		}
		r.directoryID = id
	}
	return true
}

func (h *Hub) setRoomVisibility(c *Client, m clientMessage, now time.Time) {
	r, p := c.room, c.player
	if r == nil || p == nil || p.Client != c || r.Host != p.ID || r.Match != nil {
		queueError(c, m.Type, "not_host", "只有当前房主可以调整大厅可见性。")
		return
	}
	if m.Listed == nil {
		queueError(c, m.Type, "invalid_visibility", "请选择房间是否公开。")
		return
	}
	if r.setListing(c, *m.Listed, m.Type) {
		r.LastAction = now
		h.broadcastRoom(r)
	}
}

// Called under the same Hub lock as joinRoom. A stale directory click cannot
// create a missing room or be silently converted to spectator admission.
func (h *Hub) checkDirectoryJoin(c *Client, m clientMessage) bool {
	entry, listed := h.rooms[cleanCode(m.Code)].listedRoom()
	if !listed || m.DirectoryID != entry.ID {
		queueError(c, m.Type, "listing_unavailable", "房间已关闭或取消公开，请刷新大厅。")
		return false
	}
	if entry.Status != "open" || m.Token != "" || m.Spectating != nil && *m.Spectating {
		queueError(c, m.Type, "listing_unavailable", "房间当前不可加入，请刷新大厅。")
		return false
	}
	return true
}
