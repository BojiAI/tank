package main

import "math"

// Queries read the simulation and use a private copy of the acting tank.
type gameStrategyQueries struct {
	game    *Game
	terrain *Game
	frame   *strategyFrame
	tank    Tank
}

func (a *gameStrategyQueries) point(x, y float64) (float64, float64, bool) {
	w := a.game.World
	return clamp(x, 0, w.Width), clamp(y, 0, w.Height), w.Cols > 0 && w.Rows > 0
}

func (a *gameStrategyQueries) route(x, y float64) map[string]any {
	x, y, ok := a.point(x, y)
	if !ok {
		return nil
	}
	g, t := a.game, &a.tank
	remaining := dist(t.X, t.Y, x, y)
	steps, reachable := 0, true
	if t.GhostTime <= 0 && g.rayBlocked(t.X, t.Y, x-t.X, y-t.Y, t.R+1) {
		path := g.botPath(t, &Tank{X: x, Y: y})
		steps = len(path)
		if len(path) > 0 {
			x, y = g.cellCenter(path[0])
			// A shortcut may skip several cells while remaining wide enough for the tank.
			for _, cell := range path[1:] {
				nx, ny := g.cellCenter(cell)
				if g.rayBlocked(t.X, t.Y, nx-t.X, ny-t.Y, t.R+1) {
					break
				}
				x, y = nx, ny
			}
		}
		if len(path) == 0 || g.rayBlocked(t.X, t.Y, x-t.X, y-t.Y, t.R+1) {
			x, y = g.cellCenter(g.cellAt(t.X, t.Y))
			reachable = len(path) > 0 || dist(t.X, t.Y, x, y) > 2
		}
	}
	dx, dy := x-t.X, y-t.Y
	length := math.Max(1, math.Hypot(dx, dy))
	return map[string]any{
		"x": x, "y": y, "dirX": dx / length, "dirY": dy / length,
		"distance": remaining, "steps": steps, "reachable": reachable,
	}
}

func (a *gameStrategyQueries) aim(goal int64, reflectShot bool, lead float64) map[string]any {
	g, t := a.game, &a.tank
	angle, valid := t.Angle, false
	if goal >= 0 && goal < maxTanks {
		if enemy := g.Tanks[goal]; enemy != nil && enemy.Alive && g.isOpponent(t.ID, enemy) {
			lead = clamp(lead, 0, 1)
			// Previous calls cannot reserve the solver for one caller or target.
			t.AI.Bank = 0
			angle, valid = g.botAim(t, enemy, botTuning{lead: lead, bank: reflectShot})
		}
	}
	heading := bodyHeading(t.Angle, t.BodyAngle, t.IndependentAim)
	bodySafe := valid && (math.Abs(delta(angle, heading)) < 1e-7 || g.safeBotShot(t, nil, heading, 0))
	return map[string]any{
		"dirX": math.Cos(angle), "dirY": math.Sin(angle), "clear": valid,
		"bodyX": math.Cos(heading), "bodyY": math.Sin(heading), "bodySafe": bodySafe,
		"detonate": g.botCanDetonate(t),
	}
}

func (a *gameStrategyQueries) routeHeading(x, y float64) float64 {
	if math.Hypot(x, y) > .01 {
		return math.Atan2(y, x)
	}
	t := &a.tank
	return bodyHeading(t.Angle, t.BodyAngle, t.IndependentAim)
}

func (a *gameStrategyQueries) avoid(x, y, drive float64) map[string]any {
	angle, drive := a.avoidDirection(a.routeHeading(x, y), drive)
	return map[string]any{"dirX": math.Cos(angle), "dirY": math.Sin(angle), "drive": drive}
}

func (a *gameStrategyQueries) avoidDirection(angle, drive float64) (float64, float64) {
	t := a.tank
	t.Angle = bodyHeading(t.Angle, t.BodyAngle, t.IndependentAim)
	drive = clamp(drive, -.72, 1)
	speed := float64(movementSpeedCount(&t))
	d := botTuning{speed: 128 * (1 + boostSpeedPerStack*speed), turn: 5.8 * (1 + boostTurnPerStack*speed)}
	t.Difficulty = "hard"
	angle, drive = a.game.botDodge(&t, d, angle, drive)
	angle, drive = a.game.botAvoidGrenades(&t, d, angle, drive)
	return angle, clamp(drive, -.72, 1)
}

func (a *gameStrategyQueries) objective() map[string]any {
	g, t := a.game, &a.tank
	t.AI.ctfYield = false
	t.AI.ctfCoverClock = 0
	x, y, active := g.botObjective(t)
	hold := active && (g.botHoldingHill(t) || t.AI.ctfYield && dist(t.X, t.Y, x, y) < 10)
	return map[string]any{"x": x, "y": y, "active": active, "hold": hold}
}
