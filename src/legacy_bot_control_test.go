package main

import "math"

// The historical Go driver provides a reference for older tactical regressions.
// The server runs the downloadable CEL program through matchStrategies.
func tuneBot(s string) botTuning {
	switch s {
	case "dumb":
		return botTuning{60, 1.8, .9, 1.8, .6, 0, false, false}
	case "easy":
		return botTuning{89, 2.8, .30, .72, .10, .4, false, false}
	case "hard":
		return botTuning{123, 4.3, .13, .26, .012, 1, true, true}
	default:
		return botTuning{108, 3.4, .19, .42, .037, .85, true, true}
	}
}

func (g *Game) botControl(t *Tank, dt float64) {
	d := tuneBot(t.Difficulty)
	t.SpeedTime = math.Max(0, t.SpeedTime-dt)
	if t.SpeedTime <= 0 {
		t.SpeedStacks = 0
	}
	g.advanceGhost(t, dt)
	if n := movementSpeedCount(t); n > 0 {
		d.speed *= 1 + boostSpeedPerStack*float64(n)
		d.turn *= 1 + boostTurnPerStack*float64(n)
	}
	if t.AI == nil {
		t.AI = &BotState{Think: g.random(.1, .35), Shot: g.random(.3, .9), Goal: -1, Target: -1, LastX: t.X, LastY: t.Y}
		if t.Difficulty == "dumb" {
			t.AI.Shot = 1.8
		}
	}
	a := t.AI
	a.ctfCoverClock -= dt
	a.ctfYield = false
	a.Think -= dt
	a.Shot -= dt
	a.Bank -= dt
	a.Recover -= dt
	a.RouteClock -= dt
	a.Advance = math.Max(0, a.Advance-dt)
	a.DodgeTime = math.Max(0, a.DodgeTime-dt)
	var enemy *Tank
	best := math.Inf(1)
	for _, e := range g.Tanks {
		if e == nil || !e.Alive || e.ID == t.ID || !g.isOpponent(t.ID, e) {
			continue
		}
		cost := dist(t.X, t.Y, e.X, e.Y)
		if e.ID == a.Target {
			cost *= .85
		}
		if cost < best {
			best = cost
			enemy = e
		}
	}
	gx, gy, objective := g.objectiveGoal(t)
	if enemy == nil && !objective {
		a.Target = -1
		return
	}
	if enemy == nil {
		enemy = &Tank{ID: -1, X: gx, Y: gy, R: tankRadius, Invulnerable: 1}
	}
	destination := enemy
	if objective {
		destination = &Tank{X: gx, Y: gy, R: tankRadius}
	}
	a.Target = enemy.ID
	// Remotely detonate against an exposed opponent, not an ally or a guessed hit.
	if a.Shot <= 0 {
		for _, b := range g.Bullets {
			if !b.Dead && b.Owner == t.ID && b.AmmoEpoch == t.AmmoEpoch && b.Kind == "grenade" && b.Age > .22 && dist(b.X, b.Y, enemy.X, enemy.Y) < blastRadius+enemy.R && !g.rayBlocked(b.X, b.Y, enemy.X-b.X, enemy.Y-b.Y, 0) {
				g.detonateOwned(t)
				a.Shot = d.reaction
				break
			}
		}
	}
	if a.Think <= 0 {
		a.Think = d.think * g.random(.9, 1.1)
		a.HasAim = false
		if enemy.Alive && (t.Difficulty != "dumb" || g.rng.Float64() >= .35) {
			a.Aim, a.HasAim = g.botAim(t, enemy, d)
		}
		if a.HasAim {
			a.Aim += g.random(-d.error, d.error)
		}
		goal := g.cellAt(destination.X, destination.Y)
		replan := goal != a.Goal || a.RouteClock <= 0 || len(a.Path) > 0 && g.rng.Float64() < .35
		if t.GhostTime <= 0 && replan {
			a.Goal = goal
			a.Path = g.botPath(t, destination)
			a.RouteClock = .42 + float64(t.ID%3)*.02
		}
		angle, drive := t.Angle, 0.0
		if a.HasAim && (!objective || g.botHoldingHill(t) || dist(t.X, t.Y, gx, gy) < 10 && !g.rayBlocked(t.X, t.Y, gx-t.X, gy-t.Y, 0)) {
			angle = a.Aim
			r := dist(t.X, t.Y, enemy.X, enemy.Y)
			if r < cellSize*.95 {
				drive = -.6
			} else if r > cellSize*2.7 {
				drive = .4
			}
		} else if t.GhostTime > 0 {
			angle = math.Atan2(destination.Y-t.Y, destination.X-t.X)
			if dist(t.X, t.Y, destination.X, destination.Y) > 12 {
				drive = 1
			}
		} else {
			for len(a.Path) > 0 {
				x, y := g.cellCenter(a.Path[0])
				if dist(t.X, t.Y, x, y) >= 10 {
					break
				}
				a.Path = a.Path[1:]
			}
			// Finish an interaction directly once the complete tank fits. Cell
			// centres are navigation waypoints, not pickup/flag arrival points.
			if objective && !g.rayBlocked(t.X, t.Y, destination.X-t.X, destination.Y-t.Y, t.R+1) {
				a.Path = nil
			}
			x, y := destination.X, destination.Y
			if len(a.Path) > 0 {
				x, y = g.cellCenter(a.Path[0])
				skip := 0
				for i := 1; i < len(a.Path) && i < 4; i++ {
					nx, ny := g.cellCenter(a.Path[i])
					if g.rayBlocked(t.X, t.Y, nx-t.X, ny-t.Y, t.R+2) {
						break
					}
					x, y = nx, ny
					skip = i
				}
				// Do not steer back to a waypoint already bypassed by a shortcut.
				a.Path = a.Path[skip:]
			}
			if g.rayBlocked(t.X, t.Y, x-t.X, y-t.Y, t.R+1) {
				cx, cy := g.cellCenter(g.cellAt(t.X, t.Y))
				if dist(t.X, t.Y, cx, cy) > 5 {
					x, y = cx, cy
				}
			}
			angle = math.Atan2(y-t.Y, x-t.X)
			drive = 1
			if objective && dist(t.X, t.Y, gx, gy) < 10 {
				drive = 0
			}
		}
		if g.botHoldingHill(t) || a.ctfYield && dist(t.X, t.Y, gx, gy) < 10 {
			drive = 0 // Hold scoring position; imminent danger can still override.
		}
		if d.dodge {
			angle, drive = g.botDodge(t, d, angle, drive)
		}
		a.MoveAngle = angle
		a.Drive = drive
	}
	angle, drive := a.MoveAngle, a.Drive
	if a.Recover > 0 {
		angle = t.Angle
		drive = -.8
	}
	if t.Difficulty != "dumb" {
		angle, drive = g.botAvoidGrenades(t, d, angle, drive)
	}
	diff := delta(t.Angle, angle)
	t.Angle += clamp(diff, -d.turn*dt, d.turn*dt)
	throttle := drive * math.Max(0, math.Cos(diff))
	g.moveTank(t, math.Cos(t.Angle)*d.speed*throttle*dt, math.Sin(t.Angle)*d.speed*throttle*dt)
	if a.HasAim && a.Shot <= 0 && a.Recover <= 0 && math.Abs(delta(t.Angle, a.Aim)) < .13 && enemy.Invulnerable < .05 {
		a.Shot = .09
		ex, ey := g.botLead(t, enemy, d)
		bank := 0
		if d.bank {
			bank = 1
		}
		safe := g.botShot(t, enemy, t.Angle, ex, ey, bank)
		if t.Power == "homing" || t.Power == "grenade" {
			safe = !g.rayBlocked(t.X, t.Y, enemy.X-t.X, enemy.Y-t.Y, 5)
		}
		hasGrenade := false
		for _, b := range g.Bullets {
			if !b.Dead && b.Kind == "grenade" && b.Owner == t.ID && b.AmmoEpoch == t.AmmoEpoch {
				hasGrenade = true
			}
		}
		if safe && !hasGrenade && g.fire(t) {
			a.Shot = d.reaction * g.random(.9, 1.15)
			if t.Difficulty == "dumb" {
				a.Shot = d.reaction
			}
			if t.Power == "rapid" && t.Difficulty != "dumb" {
				a.Shot = 0
			}
		}
	}
	if math.Abs(throttle) > .25 && dist(t.X, t.Y, a.LastX, a.LastY) < .12 {
		a.Stuck += dt
	} else {
		a.Stuck = math.Max(0, a.Stuck-dt*1.5)
	}
	if a.Stuck > .55 {
		a.Recover = .38
		a.Stuck = 0
		a.Path = nil
		a.RouteClock = 0
		a.HasAim = false
		a.Think = 0
	}
	a.LastX, a.LastY = t.X, t.Y
}
