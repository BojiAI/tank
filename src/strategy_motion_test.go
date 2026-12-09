package main

import (
	"math"
	"reflect"
	"strings"
	"testing"
)

func TestTraceMoveMatchesLiveTankAcrossControlAndEffectChanges(t *testing.T) {
	// Inputs below are the actual controls a pilot would submit in the room.
	wall := func(g *Game, pilot *Tank) {
		pilot.X, pilot.Y = 176, 190
		g.World.Walls = append(g.World.Walls, Wall{X: 200, Y: 130, W: 8, H: 150, Axis: "v", Line: 204})
	}
	for _, tc := range []struct {
		name          string
		dx, dy, drive float64
		ticks         int
		live          Input
		blocked       bool
		setup         func(*Game, *Tank)
	}{
		{"one step", 1, 0, 1, 1, Input{StickX: 1}, false, nil},
		{"turn while driving", 0, 3, .8, 30, Input{StickY: .8}, false, nil},
		{"rotate in place", 0, 1, 0, 12, Input{StickY: 1, AimOnly: true}, false, nil},
		{"stick dead zone", 0, 1, .08, 30, Input{StickY: .08}, false, nil},
		{"reverse while turning", 0, -1, -.15, 15, Input{StickY: -1, AimOnly: true, Reverse: true}, false, nil},
		{"slide against wall", 1, 1, 1, 30, Input{StickX: math.Sqrt(.5), StickY: math.Sqrt(.5)}, true, wall},
		{"ghost crosses inner wall", 1, 0, 1, 30, Input{StickX: 1}, false, func(g *Game, p *Tank) {
			wall(g, p)
			p.GhostTime = 1
		}},
		{"ghost expires inside wall", 1, 0, 1, 30, Input{StickX: 1}, true, func(g *Game, p *Tank) {
			wall(g, p)
			p.GhostTime = tickDT * 10
		}},
		{"ghost meets outer rim", 1, 0, 1, 30, Input{StickX: 1}, true, func(_ *Game, p *Tank) {
			p.X, p.GhostTime = 477, 2
		}},
		{"two speed effects expire", 0, 1, 1, 23, Input{StickY: 1}, false, func(_ *Game, p *Tank) {
			p.SpeedTime, p.SpeedStacks, p.StarmanTime = 4*tickDT, 3, 12*tickDT
		}},
		{"large finite direction", math.MaxFloat64, math.MaxFloat64, .5, 12, Input{StickX: .5 * math.Sqrt(.5), StickY: .5 * math.Sqrt(.5)}, false, nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			g, rngControl := battle(2), battle(2)
			pilot := g.Tanks[0]
			pilot.IndependentAim, pilot.BodyAngle, pilot.Angle = true, 0, math.Pi
			pilot.AI = &BotState{Path: []int{2, 3}, Think: 4, Recover: 5}
			g.Tanks[1].X, g.Tanks[1].Y = 440, 360
			g.Pickups, g.SpawnClock = nil, 120
			if tc.setup != nil {
				tc.setup(g, pilot)
			}
			original, originalIndex := *pilot, g.spatial
			queries := &gameStrategyQueries{game: g, terrain: &Game{World: g.World}, tank: *pilot}
			got := queries.traceMove(tc.dx, tc.dy, tc.drive, tc.ticks)
			if !reflect.DeepEqual(got, queries.traceMove(tc.dx, tc.dy, tc.drive, tc.ticks)) ||
				!reflect.DeepEqual(queries.tank, original) || !reflect.DeepEqual(*pilot, original) ||
				!reflect.DeepEqual(pilot.AI.Path, []int{2, 3}) || pilot.AI.Think != 4 || pilot.AI.Recover != 5 ||
				g.spatial != originalIndex || g.rng.Int63() != rngControl.rng.Int63() {
				t.Fatal("a hypothetical move changed the seat, planner or random stream")
			}

			var inputs [maxTanks]Input
			inputs[0] = tc.live
			inputs[0].AimX = -1 // Independent turret control cannot affect the prediction.
			players := testPlayers(2)
			for range tc.ticks {
				g.step(tickDT, inputs, players)
			}
			if got["blocked"] != tc.blocked || math.Abs(got["x"].(float64)-pilot.X) > 1e-8 ||
				math.Abs(got["y"].(float64)-pilot.Y) > 1e-8 || math.Abs(delta(got["bodyAngle"].(float64), pilot.BodyAngle)) > 1e-8 {
				t.Fatalf("trace %+v, live x=%g y=%g heading=%g; expected wall contact %t", got, pilot.X, pilot.Y, pilot.BodyAngle, tc.blocked)
			}
		})
	}
}

func TestTraceMoveUsesOnlyItsFrameGeometry(t *testing.T) {
	g := newGame(41)
	g.startMatch(testPlayers(2))
	// Two independent simulations may reuse immutable geometry, but their
	// wall candidate lists and sampled outcomes must not race with each other.
	frames := [2]strategyFrame{}
	for i := range frames {
		frames[i].sample(g)
	}
	liveIndex := g.spatial
	for i := range frames {
		t.Run([]string{"east", "west"}[i], func(t *testing.T) {
			t.Parallel()
			q := gameStrategyQueries{game: g, terrain: &frames[i].terrain, tank: *g.Tanks[0]}
			dir := float64(1 - 2*i)
			want := q.traceMove(dir, 1, 1, 30)
			for range 20 {
				if !reflect.DeepEqual(want, q.traceMove(dir, 1, 1, 30)) {
					t.Fatal("movement projection reused another frame's result")
				}
			}
			if q.terrain.spatial == nil || q.terrain.spatial == liveIndex || g.spatial != liveIndex {
				t.Fatal("movement prediction accessed the live wall index")
			}
		})
	}
}

func TestTraceMoveChecksHorizonInputsAndChargesEachCandidate(t *testing.T) {
	g := battle(2)
	queries := &gameStrategyQueries{game: g, terrain: &Game{World: g.World}, tank: *g.Tanks[0]}
	for _, tc := range []struct {
		args  string
		valid bool
	}{
		{"1.0, 0.0, 1.0, 1", true}, {"0.0, -1.0, -1.0, 30", true},
		{"0.0, 0.0, 0.0, 1", false}, {"1.0, 0.0, -1.1, 10", false}, {"1.0, 0.0, 1.1, 10", false},
		{"1.0, 0.0, 1.0, 0", false}, {"1.0, 0.0, 1.0, 31", false},
		{"observation.bad, 0.0, 1.0, 5", false}, {"1.0, 0.0, observation.bad, 5", false},
	} {
		p, err := compileScript(`{"memory":{"x":arena.traceMove(` + tc.args + `).x}}`)
		if err != nil {
			t.Fatal(err)
		}
		arena := &strategyArena{queries: queries, remaining: moveQueryPoints}
		_, _, err = evaluateScript(p, map[string]any{"bad": math.NaN()}, nil, arena)
		if (err == nil) != tc.valid || arena.remaining != 0 {
			t.Errorf("args %s: error %v, remaining %d", tc.args, err, arena.remaining)
		}
	}
	const x = "arena.traceMove(1.0, 0.0, 1.0, 30).x"
	for _, n := range []int{strategyQueryBudget / moveQueryPoints, strategyQueryBudget/moveQueryPoints + 1} {
		p, err := compileScript(`{"memory":{"x":` + strings.Repeat(x+" + ", n-1) + x + `}}`)
		if err != nil {
			t.Fatal(err)
		}
		arena := &strategyArena{queries: queries, remaining: strategyQueryBudget}
		_, _, err = evaluateScript(p, nil, nil, arena)
		if (err == nil) != (n*moveQueryPoints == strategyQueryBudget) || arena.remaining != 0 {
			t.Fatalf("%d probes: error %v, remaining %d", n, err, arena.remaining)
		}
	}
}

// Measure the full public CEL decision on a fixed frame, including six different
// held inputs at the maximum horizon. The giant-map case also rematerializes
// inside a wall at the start of every hypothetical trajectory.
func BenchmarkScriptSixMaxHorizonMoveTraces(b *testing.B) {
	directions := []string{"1.0, 0.0", "-1.0, 0.0", "0.0, 1.0", "0.0, -1.0", "1.0, 1.0", "-1.0, 1.0"}
	terms := make([]string, len(directions))
	for i, direction := range directions {
		terms[i] = "arena.traceMove(" + direction + ", 1.0, 30).x"
	}
	program, err := compileScript(`{"memory":{"sum":` + strings.Join(terms, " + ") + `}}`)
	if err != nil {
		b.Fatal(err)
	}
	for _, size := range []string{"standard", "giant"} {
		b.Run(size, func(b *testing.B) {
			g := newGame(42)
			g.Rules.MapSize = size
			g.startMatch(testPlayers(2))
			g.Phase = "playing"
			if size == "giant" {
				for _, w := range g.World.Walls {
					if w.Axis == "v" && w.Line > 0 && w.Line < g.World.Width {
						g.Tanks[0].X, g.Tanks[0].Y = w.Line, w.Y+w.H/2
						g.Tanks[0].GhostTime = tickDT
						break
					}
				}
				p := g.Tanks[0]
				if p.GhostTime != tickDT || g.clearTankAt(p.X, p.Y, p.R) {
					b.Fatal("missing ghost materialization fixture")
				}
			}
			driver := newStrategyDriver(program)
			var frame strategyFrame
			b.ReportAllocs()
			for b.Loop() {
				g.Tick += scriptTickInterval
				if _, err := driver.controls(g, &frame, 0, 1); err != nil {
					b.Fatal(err)
				}
			}
		})
	}
}
