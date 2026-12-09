package main

import (
	"fmt"
	"reflect"
	"testing"
	"time"
)

// The single-room Hubs are a serial reference. Use the same compiled programs
// across every seat, so a leaked arena, workspace or per-evaluation CEL state
// also shows up under the race detector.
func TestBatchedRoomDecisionsMatchIndependentSerialRooms(t *testing.T) {
	p, err := compileScript(`cel.bind(t, work.get(0), {
		"work":work.put(0,t+1), "stickX":t%3 == 0 ? -1.0 : 0.5, "stickY":-0.3,
		"aimX":1.0,"fire":t%3 == 0 && arena.shotMuzzle(1.0,0.0).tankId < 0
	})`)
	if err != nil {
		t.Fatal(err)
	}
	bad, err := compileScript(`{"fire":observation.opponents[100].visible}`)
	if err != nil {
		t.Fatal(err)
	}
	start := time.Unix(1_800_000_000, 0)
	newRoom := func(index int) (*Hub, *Room) {
		h, r, _ := performanceRoom437(0)
		delete(h.rooms, r.Code)
		r.Code = fmt.Sprintf("R%d", index)
		h.rooms[r.Code] = r
		for id, member := range r.Players {
			switch id {
			case 0, 1:
				member.script = newStrategyDriver(p)
			case 2:
				member.script = newStrategyDriver(bad)
			case 3:
				member.Kind, member.Difficulty, member.Client = "bot", "hard", nil
			default:
				member.Input = Input{Seq: 19, AimX: 1, Forward: true}
				member.InputAt = start
			}
		}
		r.Game = newGame(int64(413 + index))
		r.Game.startMatch(r.Players)
		r.Game.Phase = "playing"
		return h, r
	}
	const n = 4
	batch := newRoomHub(n)
	var serial [n]*Hub
	for i := range serial {
		h, _ := newRoom(i)
		serial[i] = h
		_, r := newRoom(i)
		batch.rooms[r.Code] = r
	}
	for tick := range 120 {
		now := start.Add(time.Duration(tick) * simulationStep)
		batch.tick(now)
		for i, h := range serial {
			h.tick(now)
			code := fmt.Sprintf("R%d", i)
			r, want := batch.rooms[code], h.rooms[code]
			for id := range r.Players {
				gotTank, wantTank := r.Game.Tanks[id], want.Game.Tanks[id]
				if gotTank.X != wantTank.X || gotTank.Y != wantTank.Y || gotTank.Angle != wantTank.Angle ||
					gotTank.Alive != wantTank.Alive || gotTank.ShotSerial != wantTank.ShotSerial {
					t.Fatalf("tick %d room %s tank %d diverged", tick, code, id)
				}
				if c := r.Players[id].Client; c != nil {
					s := want.Players[id].Client
					if len(c.send) != len(s.send) {
						t.Fatalf("tick %d room %s seat %d lost a reliable event", tick, code, id)
					}
					for len(c.send) > 0 {
						if !reflect.DeepEqual(<-c.send, <-s.send) {
							t.Fatalf("tick %d room %s seat %d reliable events differ", tick, code, id)
						}
					}
				}
			}
			got, ref := r.Players[0].script.runner, want.Players[0].script.runner
			if tick == 0 && (got.work == nil || ref.work == nil || got.work.get(0) != 1) {
				t.Fatalf("room %s never executed the initial control", code)
			}
			if r.Game.Tick != want.Game.Tick || !reflect.DeepEqual(got.work, ref.work) ||
				!r.Players[2].script.runner.failed || r.Game.Phase != want.Game.Phase || r.Game.Scores != want.Game.Scores {
				t.Fatalf("tick %d room %s decisions or standings differ", tick, code)
			}
		}
	}
}
