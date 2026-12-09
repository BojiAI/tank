package main

import (
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestRoomDirectoryOptInAndStaleJoin(t *testing.T) {
	app := newApp(12, nil)
	h := app.hub
	host, guest := fakeClient(), fakeClient()
	h.addClient(host)
	h.addClient(guest)
	mmAction(t, h, host, map[string]any{"type": "create", "code": "公开房", "name": "Pilot", "listed": true})
	if host.room == nil {
		t.Fatal("failed to create fixture", drain(host))
	}
	rows := h.publicRooms()
	if len(rows) != 1 || rows[0].Code != host.room.Code || rows[0].ID == "" || rows[0].Status != "open" {
		t.Fatal(rows)
	}
	entry := rows[0]
	mmAction(t, h, guest, map[string]any{"type": "join", "code": entry.Code, "directory": true, "name": "GUEST"})
	if !hasError(guest, "listing_unavailable") || guest.room != nil {
		t.Fatal("accepted directory join without listing identity")
	}
	mmAction(t, h, guest, map[string]any{"type": "join", "code": entry.Code, "directory": true, "directoryId": entry.ID, "spectating": true, "name": "GUEST"})
	if !hasError(guest, "listing_unavailable") || guest.room != nil {
		t.Fatal("accepted directory join as spectator")
	}
	mmAction(t, h, guest, map[string]any{"type": "join", "code": entry.Code, "directory": true, "directoryId": entry.ID, "name": "GUEST"})
	if guest.room != host.room || guest.player.Spectating {
		t.Fatal("did not join listed combat seat", drain(guest))
	}
	mmAction(t, h, guest, map[string]any{"type": "room_visibility", "listed": false})
	if !hasError(guest, "not_host") || len(h.publicRooms()) != 1 {
		t.Fatal("guest unlisted room")
	}
	mmAction(t, h, host, map[string]any{"type": "room_visibility", "listed": false})
	if len(h.publicRooms()) != 0 {
		t.Fatal("room remained public")
	}
	late := fakeClient()
	h.addClient(late)
	join := map[string]any{"type": "join", "code": entry.Code, "directory": true, "directoryId": entry.ID, "name": "LATE"}
	mmAction(t, h, late, join)
	if !hasError(late, "listing_unavailable") || late.room != nil {
		t.Fatal("joined withdrawn listing")
	}
	mmAction(t, h, host, map[string]any{"type": "room_visibility", "listed": true})
	mmAction(t, h, late, join)
	if !hasError(late, "listing_unavailable") || late.room != nil {
		t.Fatal("stale listing admitted after republication")
	}
	join["code"] = "已关闭"
	delete(join, "directory") // A listing-bearing request must never create a missing room.
	mmAction(t, h, late, join)
	if !hasError(late, "listing_unavailable") || len(h.rooms) != 1 {
		t.Fatal("directory join recreated a closed room")
	}
	hidden := fakeClient()
	h.addClient(hidden)
	mmAction(t, h, hidden, map[string]any{"type": "create", "code": "Private invite", "name": "HIDDEN"})
	resp := httptest.NewRecorder()
	app.handler().ServeHTTP(resp, httptest.NewRequest("GET", "/api/rooms", nil))
	var result struct{ Rooms []listedRoom }
	if resp.Code != 200 || resp.Header().Get("Cache-Control") != "no-store" || json.Unmarshal(resp.Body.Bytes(), &result) != nil || len(result.Rooms) != 1 {
		t.Fatal("invalid public response", resp.Code, resp.Body.String())
	}
	for _, private := range []string{host.player.Name, guest.player.Token, hidden.room.Code} {
		if strings.Contains(resp.Body.String(), private) {
			t.Fatalf("exposed private room data %q", private)
		}
	}
}

func TestRoomDirectoryReportsAvailabilityAndNeverJoinsAsViewer(t *testing.T) {
	h, clients, r := makeRoom(t, maxTanks)
	host := clients[0]
	mmAction(t, h, host, map[string]any{"type": "room_visibility", "listed": true})
	joiner := fakeClient()
	h.addClient(joiner)
	for _, tc := range []struct {
		phase  string
		queued bool
		status string
	}{
		{"lobby", false, "full"}, {"playing", false, "playing"}, {"lobby", true, "busy"},
	} {
		r.Game.Phase = tc.phase
		if tc.queued {
			r.Queue = &QueueTicket{}
		}
		if rows := h.publicRooms(); len(rows) != 1 || rows[0].Status != tc.status || rows[0].Players != maxTanks {
			t.Fatal(rows)
		}
		mmAction(t, h, joiner, map[string]any{"type": "join", "name": "Pilot", "code": r.Code, "directory": true, "directoryId": r.directoryID})
		if !hasError(joiner, "listing_unavailable") || joiner.room != nil {
			t.Fatal("unavailable room accepted directory join")
		}
	}
}

func TestRoomDirectoryPublish(t *testing.T) {
	h, c := newHub(2), fakeClient()
	h.addClient(c)
	mmAction(t, h, c, map[string]any{"type": "publish", "code": "Squad", "listed": true, "roster": []map[string]any{{"name": "HOST", "kind": "human"}, {"name": "BOT", "kind": "bot", "difficulty": "easy"}}})
	if c.room == nil || !h.roomWire(c.room).Listed || len(h.publicRooms()) != 1 {
		t.Fatal("published room did not reach directory", drain(c))
	}
}
