package main

import (
	"fmt"
	"math"
	"testing"
)

func TestTraceWallReportsFirstContactAndCornerNormals(t *testing.T) {
	terrain := &Game{World: World{Width: 200, Height: 200, Walls: []Wall{
		{X: 120, Y: 100, W: 8, H: 40}, {X: 100, Y: 100, W: 8, H: 40},
	}}}
	live := &Game{World: terrain.World}
	q := &gameStrategyQueries{game: live, terrain: terrain}
	for _, tc := range []struct {
		name                   string
		x1, y1, x2, y2, r      float64
		hit                    bool
		x, y, nx, ny, fraction float64
	}{
		{"nearest", 50, 110, 150, 110, 0, true, 100, 110, -1, 0, .5},
		{"opposite face", 200, 110, 0, 110, 0, true, 128, 110, 1, 0, .36},
		{"endpoint", 50, 110, 100, 110, 0, true, 100, 110, -1, 0, 1},
		{"clear centerline", 50, 94, 150, 94, 0, false, 150, 94, 0, 0, 1},
		{"width touches edge", 50, 94, 150, 94, 6, true, 94, 94, -1, 0, .44},
		{"hull radius", 50, 83, 150, 83, 17, true, 83, 83, -1, 0, .33},
		{"dodge clearance", 50, 82.5, 150, 82.5, 17.5, true, 82.5, 82.5, -1, 0, .325},
		{"route clearance", 50, 82, 150, 82, 18, true, 82, 82, -1, 0, .32},
		{"corner contact", 50, 50, 150, 150, 0, true, 100, 100, -1, -1, .5},
		{"starting inside", 105, 110, 70, 110, 0, false, 70, 110, 0, 0, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got := q.traceWall(tc.x1, tc.y1, tc.x2, tc.y2, tc.r)
			if got["hit"] != tc.hit || got["x"] != tc.x || got["y"] != tc.y || got["normalX"] != tc.nx || got["normalY"] != tc.ny ||
				got["fraction"] != tc.fraction {
				t.Fatal(got)
			}
		})
	}
	if live.spatial != nil {
		t.Fatal("probe touched the live wall index")
	}
}

func TestTraceWallCELValidatesBoundsAndChargesOnePoint(t *testing.T) {
	q := &gameStrategyQueries{terrain: &Game{World: World{Width: 200, Height: 200}}}
	for _, tc := range []string{
		"-0.01, 0.0, 2.0, 2.0, 0.0",
		"0.0, 200.01, 2.0, 2.0, 0.0",
		"0.0, 0.0, 201.0, 2.0, 0.0",
		"0.0, 0.0, 2.0, -1.0, 0.0",
		"1.0, 1.0, 1.0, 1.0, 0.0",
		"0.0, 0.0, 2.0, 2.0, -0.1",
		"0.0, 0.0, 2.0, 2.0, 18.1",
		"0.0, 0.0, observation.inf, 2.0, 0.0",
		"0.0, 0.0, 2.0, 2.0, observation.nan",
	} {
		program, err := compileScript(`{"fire": arena.traceWall(` + tc + `).hit}`)
		if err != nil {
			t.Fatal(err)
		}
		arena := &strategyArena{queries: q, remaining: strategyQueryBudget}
		if _, _, err := evaluateScript(program, map[string]any{"inf": math.Inf(1), "nan": math.NaN()}, nil, arena); err == nil {
			t.Errorf("accepted invalid wall query %s", tc)
		}
	}
	const query = "arena.traceWall(0.0, 0.0, 200.0, 200.0, 0.0).fraction"
	for _, n := range []int{strategyQueryBudget, strategyQueryBudget + 1} {
		program, err := compileScript(`{"memory":{"count":` + fmt.Sprintf("observation.items.reduce(i, sum, 0.0, sum + %s)", query) + `}}`)
		if err != nil {
			t.Fatal(err)
		}
		arena := &strategyArena{queries: q, remaining: strategyQueryBudget}
		_, memory, err := evaluateScript(program, map[string]any{"items": make([]int, n)}, nil, arena)
		if arena.remaining != 0 || (err == nil) != (n == strategyQueryBudget) || (err == nil && memory["count"] != float64(n)) {
			t.Fatalf("%d probes: %v, remaining=%d, error=%v", n, memory, arena.remaining, err)
		}
	}
}
