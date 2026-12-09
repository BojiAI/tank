package main

import (
	"math"
	"testing"
)

func TestStrategyGeometryUsesWorldAnglesWithoutAnArena(t *testing.T) {
	program, err := compileScript(`cel.bind(a, math.atan2(observation.y, observation.x), {
		"aimX": math.cos(a), "aimY": math.sin(a),
		"memory": {"length": math.sqrt(observation.x * observation.x + observation.y * observation.y)}
	})`)
	if err != nil {
		t.Fatal(err)
	}
	obs := map[string]any{"x": -3.0, "y": 4.0}
	action, memory, err := evaluateScript(program, obs, nil, nil)
	if err != nil || math.Abs(action.AimX+.6) > 1e-12 || math.Abs(action.AimY-.8) > 1e-12 || memory["length"] != 5.0 {
		t.Fatalf("action=%+v memory=%+v error=%v", action, memory, err)
	}
}

func TestStrategyGeometryRejectsInvalidArguments(t *testing.T) {
	obs := map[string]any{"invalid": math.Inf(1), "wrongType": "1"}
	for _, expression := range []string{"math.sqrt(-1.0)", "math.exp(800.0)", "math.sin(observation.invalid)", "math.atan2(0.0, observation.wrongType)"} {
		program, err := compileScript(`{"aimX":` + expression + "}")
		if err != nil {
			t.Fatal(err)
		}
		if _, _, err := evaluateScript(program, obs, nil, nil); err == nil {
			t.Errorf("accepted invalid arguments in %s", expression)
		}
	}
}

func TestStrategyExponentialKeepsAuthoredFunctionName(t *testing.T) {
	p := compileFunctionFixture(t, `func exp(x float64) float64 { return x+10 }
	func check(x float64) bool { return exp(x)==10 && math.exp(x)==1 }
	---
	{"fire": arena.check(0.0) && math.exp(0.0) == 1.0}`)
	control, _, err := evaluateScript(p, nil, nil, &strategyArena{})
	if err != nil || !control.Fire {
		t.Fatalf("authored and standard exponential names: %+v, %v", control, err)
	}
}

func TestScriptPredictsGuidedFlightFromPublicState(t *testing.T) {
	// A locked projectile in open space isolates steering and grenade drag.
	// Both inputs come from the public observation before the simulation step.
	strategy := compileFunctionFixture(t, `func dragIntegral(age float64) float64 {
		late := max(0, age - 7)
		return 0.025 * age + 2 * late * late * late / 27
	}
	func sample(s snapshot) decision {
		b := s.projectiles[0]
		t := s.opponents[0]
		dt := 1 / 60
		start := atan2(b.vy, b.vx)
		angle := atan2(t.y-b.y, t.x-b.x) - start
		angle = start + min(4.8*dt, max(-4.8*dt, atan2(sin(angle),cos(angle))))
		speed := hypot(b.vx, b.vy)
		if b.kind == "grenade" {
			speed = speed * math.exp(dragIntegral(10-b.life) - dragIntegral(10-b.life+dt))
		}
		return decision{memory:memory{x:b.x + cos(angle)*speed*dt, y:b.y + sin(angle)*speed*dt}}
	}
	---
	arena.sample(observation)`)
	for _, tc := range []struct {
		kind string
		age  float64
	}{{"homing", .25}, {"grenade", .25}, {"grenade", 7 - tickDT/2}, {"grenade", 9}} {
		g := battle(2)
		speed, radius := missileSpeed, 5.0
		if tc.kind == "grenade" {
			speed, radius = grenadeSpeed*grenadeDragFactor(grenadeFuse, grenadeFuse-tc.age), 6
		}
		b := &Bullet{Owner: 0, Target: 1, Kind: tc.kind, X: 136, Y: 193, VX: speed, R: radius, Age: tc.age, Life: grenadeFuse - tc.age}
		g.Bullets = []*Bullet{b}
		driver := newStrategyDriver(strategy)
		if _, err := driver.controls(g, &strategyFrame{}, 0, 1); err != nil {
			t.Fatal(err)
		}
		g.updateBullets(tickDT)
		m := driver.runner.memory
		if b.Dead || b.Target != 1 || dist(b.X, b.Y, m["x"].(float64), m["y"].(float64)) > 1e-10 {
			t.Errorf("%s at age %v: script %v, live (%g, %g)", tc.kind, tc.age, m, b.X, b.Y)
		}
	}
}
