package main

import (
	"cel.dev/cel-go/common/types"
	"cel.dev/cel-go/common/types/ref"
)

// Tank navigation tests a one-unit clearance around the hull.
const maxTraceWallRadius = tankRadius + 1

func (a *strategyArena) traceWall(args []ref.Val) ref.Val {
	var numbers [5]float64
	for i := range numbers {
		n, ok := strategyNumber(args[i])
		if !ok {
			return types.NewErr("traceWall 需要有限的坐标和半径。")
		}
		numbers[i] = n
	}
	result := a.queries.traceWall(numbers[0], numbers[1], numbers[2], numbers[3], numbers[4])
	if result == nil {
		return types.NewErr("traceWall 的两个端点须在地图内且不同，半径须在 0 至 %g 之间。", float64(maxTraceWallRadius))
	}
	return strategyResult(result)
}

type scriptWallContact struct {
	x, y    float64
	contact RayHit
	hit     bool
}

func (a *gameStrategyQueries) traceWall(x1, y1, x2, y2, radius float64) map[string]any {
	wall, valid := a.measureWall(x1, y1, x2, y2, radius)
	if !valid {
		return nil
	}
	return map[string]any{"hit": wall.hit, "x": wall.x, "y": wall.y, "normalX": wall.contact.NX, "normalY": wall.contact.NY, "fraction": wall.contact.T}
}

func (a *gameStrategyQueries) measureWall(x1, y1, x2, y2, radius float64) (scriptWallContact, bool) {
	terrain := a.terrain
	w := terrain.World
	if x1 < 0 || x1 > w.Width || x2 < 0 || x2 > w.Width || y1 < 0 || y1 > w.Height || y2 < 0 || y2 > w.Height ||
		(x1 == x2 && y1 == y2) || radius < 0 || radius > maxTraceWallRadius {
		return scriptWallContact{}, false
	}
	dx, dy := x2-x1, y2-y1
	contact, hit := terrain.rayWallsHit(x1, y1, dx, dy, radius)
	if hit {
		x2, y2 = x1+dx*contact.T, y1+dy*contact.T
	} else {
		contact.T = 1
	}
	return scriptWallContact{x: x2, y: y2, contact: contact, hit: hit}, true
}
