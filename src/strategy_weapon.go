package main

import (
	"math"

	"cel.dev/cel-go/common/types"
	"cel.dev/cel-go/common/types/ref"
)

func (a *strategyArena) weaponLaunch(args []ref.Val) ref.Val {
	kind, ok := args[0].(types.String)
	dx, xOK := strategyNumber(args[1])
	dy, yOK := strategyNumber(args[2])
	pellet, pOK := args[3].(types.Int)
	if ok && xOK && yOK && pOK && pellet >= 0 && pellet <= 2 {
		if row := a.queries.weaponLaunch(string(kind), dx, dy, int(pellet)); row != nil {
			return strategyResult(row)
		}
	}
	return types.NewErr("weaponLaunch 需要有效弹种、非零有限方向和有效的弹丸编号。")
}

func (a *strategyArena) weaponSegment(args []ref.Val) ref.Val {
	kind, ok := args[0].(types.String)
	owner, oOK := args[1].(types.Int)
	skip, sOK := args[6].(types.Int)
	var points [4]float64
	for i := range points {
		n, valid := strategyNumber(args[i+2])
		if !valid {
			return types.NewErr("weaponSegment 需要有限坐标与位移。")
		}
		points[i] = n
	}
	if ok && oOK && sOK && owner >= 0 && owner < maxTanks && skip >= 0 && skip < (1<<maxTanks) {
		if row := a.queries.weaponSegment(string(kind), int(owner), points[0], points[1], points[2], points[3], uint8(skip)); row != nil {
			return strategyResult(row)
		}
	}
	return types.NewErr("weaponSegment 需要有效弹种和弹主、地图内起点、非零有限位移及有效席位掩码。")
}

// Return the launch origin before sweeping the muzzle. Keeping the hidden
// segment separate lets the caller enumerate piercing contacts or stop early.
func (q *gameStrategyQueries) weaponLaunch(kind string, dx, dy float64, pellet int) map[string]any {
	h, ok := q.measureWeaponLaunch(kind, dx, dy, pellet)
	if !ok {
		return nil
	}
	l, p := h.launch, h.profile
	return map[string]any{
		"valid": l.valid, "bounced": l.bounced, "x": l.x, "y": l.y,
		"dirX": l.ux, "dirY": l.uy, "offsetDistance": l.distance, "muzzle": l.muzzle,
		"radius": p.radius, "speed": p.speed, "life": p.life, "rangeLimit": p.rangeLimit,
		"pellets": p.pellets, "bounceLimit": p.bounceLimit, "cooldown": p.cooldown,
	}
}

type weaponLaunchMeasurement struct {
	launch  projectileLaunch
	profile weaponPhysics
}

func (q *gameStrategyQueries) measureWeaponLaunch(kind string, dx, dy float64, pellet int) (weaponLaunchMeasurement, bool) {
	t := q.tank
	t.Power = kind
	p, ok := q.terrain.weaponPhysics(&t, kind)
	if !ok || !funcFinite(dx) || !funcFinite(dy) || dx == 0 && dy == 0 || pellet < 0 || pellet >= p.pellets {
		return weaponLaunchMeasurement{}, false
	}
	// Depleting an equipped magazine starts the ordinary reload after the shot.
	// Hypothetical weapons do not inherit the charge count of the actual one.
	if q.tank.Power == kind && t.StarmanTime <= 0 && kind != "" {
		last := t.Charges == 1
		if kind == "rapid" {
			last = t.MachineRounds == 1
		}
		if last {
			p.cooldown = max(regularShotCooldown, p.cooldown)
		}
	}
	launch := q.terrain.projectileLaunch(&t, math.Atan2(dy, dx)+p.pelletOffset(pellet), p.radius, p.muzzle)
	return weaponLaunchMeasurement{launch, p}, true
}

type weaponContact struct {
	kind                             string
	tankID, hitBit                   int
	x, y, fraction, normalX, normalY float64
}

func (c weaponContact) fields() map[string]any {
	return map[string]any{"kind": c.kind, "tankId": c.tankID, "hitBit": c.hitBit, "x": c.x, "y": c.y,
		"fraction": c.fraction, "normalX": c.normalX, "normalY": c.normalY}
}

func (q *gameStrategyQueries) weaponSegment(kind string, owner int, x, y, dx, dy float64, skip uint8) map[string]any {
	c, ok := q.measureWeaponSegment(kind, owner, x, y, dx, dy, skip)
	if !ok {
		return nil
	}
	return c.fields()
}

func (q *gameStrategyQueries) measureWeaponSegment(kind string, owner int, x, y, dx, dy float64, skip uint8) (weaponContact, bool) {
	g := q.terrain
	if owner < 0 || owner >= maxTanks || g.Tanks[owner] == nil || !funcFinite(x) || !funcFinite(y) ||
		x < 0 || x > g.World.Width || y < 0 || y > g.World.Height || !funcFinite(dx) || !funcFinite(dy) || dx == 0 && dy == 0 {
		return weaponContact{}, false
	}
	// Limit wall-index traversal even when the requested endpoint lies outside the maze.
	limit := math.Max(g.laserRange(), cannonSpeed*cannonLifetime) + projectileMuzzle*2
	if math.Hypot(dx, dy) > limit {
		return weaponContact{}, false
	}
	p, ok := g.weaponPhysics(g.Tanks[owner], kind)
	if !ok {
		return weaponContact{}, false
	}
	b := Bullet{Kind: kind, Owner: owner, R: p.radius}
	wall, blocked := g.projectileWallHit(kind, x, y, dx, dy, b.R)
	hit, at := g.projectileTankHitExcept(&b, x, y, dx, dy, skip)
	c := weaponContact{kind: "end", tankID: -1, fraction: 1}
	if blocked {
		c.kind, c.fraction, c.normalX, c.normalY = "wall", wall.T, wall.NX, wall.NY
	}
	// The live laser uses a strict contact before either the wall or endpoint.
	if hit != nil && (at < c.fraction || kind != "laser" && at == c.fraction) {
		c.kind, c.fraction, c.tankID, c.hitBit = "tank", at, hit.ID, 1<<hit.ID
		c.normalX, c.normalY = 0, 0
	}
	c.x, c.y = x+dx*c.fraction, y+dy*c.fraction
	return c, true
}
