package main

import (
	"math"

	"cel.dev/cel-go/common/types"
	"cel.dev/cel-go/common/types/ref"
)

func (a *strategyArena) shotMuzzle(args []ref.Val) ref.Val {
	x, xOK := strategyNumber(args[0])
	y, yOK := strategyNumber(args[1])
	if !xOK || !yOK || x == 0 && y == 0 {
		return types.NewErr("shotMuzzle 需要有限且非零的方向向量。")
	}
	return strategyResult(a.queries.shotMuzzle(x, y))
}

func (a *strategyArena) shotSegment(args []ref.Val) ref.Val {
	var input [5]float64
	for i := range input {
		n, ok := strategyNumber(args[i])
		if !ok {
			return types.NewErr("shotSegment 需要有限的坐标、方向与距离。")
		}
		input[i] = n
	}
	result := a.queries.shotSegment(input[0], input[1], input[2], input[3], input[4])
	if result == nil {
		return types.NewErr("shotSegment 需要地图内起点、非零方向和普通炮飞行射程内的正距离。")
	}
	return strategyResult(result)
}

// The hidden launch segment uses the same shooter exclusion and phased-wall
// handling as fire. It ends before the first simulation step of visible flight.
func (a *gameStrategyQueries) shotMuzzle(x, y float64) map[string]any {
	t := &a.tank
	b := Bullet{X: t.X, Y: t.Y, R: regularRadius, Owner: t.ID}
	kind, tankID, remaining := "unsupported", -1, 0.0
	if t.Power == "" {
		launch := a.terrain.projectileLaunch(t, math.Atan2(y, x), regularRadius, projectileMuzzle)
		kind = "absorbed"
		if launch.valid {
			b.VX, b.VY = launch.ux, launch.uy
			if launch.bounced {
				b.Bounces++
			}
			target, _, _ := a.terrain.sweepProjectileMuzzle(&b, launch)
			if target != nil {
				kind, tankID = "tank", target.ID
			} else {
				kind, remaining = "flight", regularSpeed*regularLifetime
			}
		}
	}
	return map[string]any{
		"kind": kind, "tankId": tankID, "x": b.X, "y": b.Y, "dirX": b.VX, "dirY": b.VY,
		"remaining": remaining, "bounces": b.Bounces, "bounceLimit": regularBounceLimit,
	}
}

// Trace one straight span as a regular shell owned by the acting tank. A wall
// returns the surface contact. Applying its separation and reflection is up
// to the caller; the live shell does not charge the separation against its life.
func (a *gameStrategyQueries) shotSegment(x, y, dirX, dirY, distance float64) map[string]any {
	g := a.terrain
	if x < 0 || x > g.World.Width || y < 0 || y > g.World.Height || dirX == 0 && dirY == 0 ||
		distance <= 0 || distance > regularSpeed*regularLifetime {
		return nil
	}
	// Scale before normalizing so even the largest finite direction components
	// produce a bounded sweep. Preserve an exactly axial or reflected direction.
	scale := max(math.Abs(dirX), math.Abs(dirY))
	dirX, dirY = dirX/scale, dirY/scale
	length := math.Hypot(dirX, dirY)
	dx, dy := dirX/length*distance, dirY/length*distance
	b := Bullet{Owner: a.tank.ID, R: regularRadius}
	wall, hit := g.projectileWallHit("", x, y, dx, dy, regularRadius)
	target, at := g.projectileTankBeforeWall(&b, x, y, dx, dy, false, wall, hit)
	kind, tankID, push := "end", -1, 0.0
	if target != nil {
		kind, tankID = "tank", target.ID
		wall = RayHit{}
	} else if hit {
		kind, push = "wall", projectileBouncePush
	}
	return map[string]any{
		"kind": kind, "tankId": tankID, "x": x + dx*at, "y": y + dy*at,
		"normalX": wall.NX, "normalY": wall.NY, "push": push, "remaining": distance * (1 - at),
	}
}
