package main

import (
	"testing"
	"time"
)

func TestRoomHostHandoffRequiresHuman(t *testing.T) {
	for _, mode := range []string{"leave", "disconnect", "human_spectator"} {
		t.Run(mode, func(t *testing.T) {
			f := newRankedRoomFixture(t)
			host := f.client(t, f.session(t, false))
			room := host.room
			join := func(agent, spectator bool) *Client {
				session := f.session(t, agent)
				c := fakeClient()
				f.h.addClient(c)
				mmAction(t, f.h, c, map[string]any{
					"type": "join", "code": room.Code, "game_session": session.GameSession, "spectating": spectator,
				})
				if c.room != room {
					t.Fatal("could not join room", drain(c))
				}
				return c
			}
			agent := join(true, false)
			if mode == "human_spectator" {
				spectator := join(false, true)
				mmAction(t, f.h, host, map[string]any{"type": "leave"})
				if room.Host != spectator.player.ID || agent.room != room {
					t.Fatal("human spectator did not inherit ahead of the Agent pilot")
				}
				return
			}
			if mode == "disconnect" {
				pilot := host.player
				f.h.removeClient(host)
				f.h.tick(pilot.DisconnectedAt.Add(reconnectGrace - time.Second))
				if room.Host != -1 || f.h.rooms[room.Code] != room {
					t.Fatal("reconnect grace transferred or prematurely closed the room")
				}
				f.h.tick(pilot.DisconnectedAt.Add(reconnectGrace + time.Second))
			} else {
				room.Game.startMatch(room.Players)
				mmAction(t, f.h, host, map[string]any{"type": "leave"})
			}
			if room.Host != -1 || f.h.rooms[room.Code] != nil || agent.room != nil {
				t.Fatal("Agent-only room was retained after the human left")
			}
			found := false
			for _, packet := range drain(agent) {
				if packet["type"] == "room_offline" && packet["dissolved"] == true {
					found = true
				}
			}
			if !found {
				t.Fatal("Agent did not receive the dissolution notice")
			}
		})
	}
}
