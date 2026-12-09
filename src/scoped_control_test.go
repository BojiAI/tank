package main

import (
	"math"
	"testing"
	"time"
)

func TestScopedControlAcknowledgesFirstLiveTick(t *testing.T) {
	h, clients, r := makeRoom(t, 2)
	g, p := r.Game, clients[0].player
	g.startMatch(r.Players)
	tank := g.Tanks[p.ID]
	scope := scopedControl{ID: 1, Generation: g.Generation, Round: g.Round, SpawnSerial: tank.SpawnSerial}
	press := map[string]any{"type": "input", "seq": 1, "member": p.Member, "control": scope, "aimX": 1, "fire": true}
	action(t, h, clients[0], press)
	g.PhaseTime = tickDT
	h.tick(time.Now())
	if g.Phase != "playing" || tank.ControlAck != nil || !p.FirePending {
		t.Fatalf("countdown processed a press before the first live tick: %+v", tank.ControlAck)
	}
	h.tick(time.Now())
	if tank.ControlAck == nil || *tank.ControlAck != (controlReceipt{ID: 1, Tick: g.Tick}) || tank.Angle != 0 {
		t.Fatalf("held input wasn't applied on the first live tick: %+v, angle %v", tank.ControlAck, tank.Angle)
	}
	first := *tank.ControlAck
	press["seq"] = 2
	action(t, h, clients[0], press)
	h.tick(time.Now())
	if tank.Ack != 2 || *tank.ControlAck != first {
		t.Fatalf("refresh did not retain the first tick: %+v, seq %v", tank.ControlAck, tank.Ack)
	}

	g.Round++
	g.startRound(r.Players)
	press["seq"] = 5001
	action(t, h, clients[0], press)
	if p.Input.Seq != 0 || p.FirePending || g.Tanks[p.ID].ControlAck != nil {
		t.Fatalf("an old round entered the new input channel: %+v", p.Input)
	}
}

func TestScopedControlCannotApplyAfterRespawn(t *testing.T) {
	g := newGame(1)
	g.makeMaze(7, 7)
	tank := &Tank{Alive: true, SpawnSerial: 2, X: 42, Y: 42, R: tankRadius, Ack: 9}
	stale := Input{
		Seq: 10, Forward: true, AimY: 1, Fire: true, FirePressed: true,
		Control: &scopedControl{ID: 1, Generation: g.Generation, Round: g.Round, SpawnSerial: 1},
	}
	g.control(tank, stale, tickDT)
	if tank.X != 42 || tank.Angle != 0 || tank.IndependentAim || tank.fireHeld || tank.Ack != 9 || tank.ControlAck != nil {
		t.Fatalf("old life was applied after respawn: %+v", tank)
	}
	stale.Control = &scopedControl{ID: 2, Generation: g.Generation, Round: g.Round, SpawnSerial: 2}
	stale.Fire, stale.FirePressed = false, false
	g.control(tank, stale, tickDT)
	if tank.X <= 42 || math.Abs(tank.Angle-math.Pi/2) > 1e-9 || tank.Ack != 10 || tank.ControlAck == nil || tank.ControlAck.ID != 2 {
		t.Fatalf("fresh input was not accepted after respawn: %+v", tank)
	}
}
