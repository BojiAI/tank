package main

import (
	"fmt"
	"math"
	"testing"
)

func wideStrategyArena() *Game {
	g := battle(2)
	g.World.Cols, g.World.Width = 24, 24*cellSize
	g.World.Walls[0].W, g.World.Walls[1].W = g.World.Width+8, g.World.Width+8
	g.World.Walls[3].X, g.World.Walls[3].Line = g.World.Width-4, g.World.Width
	return g
}

// Follow the public primitives as a script author might. The individual
// queries never choose another segment. The same composition is also tested
// through the public CEL loop below, including both the query and bounce caps.
type testShotEnd struct {
	id, bounces int
	x, y        float64
}

func followPublicShot(t *testing.T, q *gameStrategyQueries, dirX, dirY float64) testShotEnd {
	t.Helper()
	m := q.shotMuzzle(dirX, dirY)
	p := testShotEnd{m["tankId"].(int), m["bounces"].(int), m["x"].(float64), m["y"].(float64)}
	if m["kind"] != "flight" {
		return p
	}
	dx, dy := m["dirX"].(float64), m["dirY"].(float64)
	for left := m["remaining"].(float64); left > 0 && p.bounces <= m["bounceLimit"].(int); {
		next := q.shotSegment(p.x, p.y, dx, dy, left)
		if next == nil {
			t.Fatalf("could not continue at %+v with %.8f remaining", p, left)
		}
		p.x, p.y, p.id = next["x"].(float64), next["y"].(float64), next["tankId"].(int)
		if next["kind"] != "wall" {
			break
		}
		nx, ny, push := next["normalX"].(float64), next["normalY"].(float64), next["push"].(float64)
		p.x, p.y = p.x+nx*push, p.y+ny*push
		if nx != 0 {
			dx = -dx
		}
		if ny != 0 {
			dy = -dy
		}
		p.bounces++
		left = next["remaining"].(float64)
	}
	return p
}

func frameShotQueries(g *Game) *gameStrategyQueries {
	var f strategyFrame
	f.sample(g)
	return &gameStrategyQueries{game: g, terrain: &f.terrain, tank: *g.Tanks[0]}
}

func TestStrategyOrdinaryAimUsesActualShotRange(t *testing.T) {
	for _, tc := range []struct {
		separation float64
		clear      bool
	}{
		{cellSize * 11, true},
		{regularShotRange + tankRadius + regularRadius - .01, true},
		{regularShotRange + tankRadius + regularRadius, true},
		{regularShotRange + tankRadius + regularRadius + .01, false},
	} {
		g := wideStrategyArena()
		shooter, enemy := g.Tanks[0], g.Tanks[1]
		queries := frameShotQueries(g)
		queries.tank.AI = &BotState{}
		enemy.X = shooter.X + tc.separation
		aim := queries.aim(int64(enemy.ID), false, 0)
		trace := followPublicShot(t, queries, 1, 0)
		if aim["clear"] != tc.clear || (trace.id == enemy.ID) != tc.clear {
			t.Fatalf("separation %.2f: aim %+v, trace %+v", tc.separation, aim, trace)
		}
		wantDistance := min(regularShotRange, tc.separation-enemy.R-regularRadius)
		if math.Abs((trace.x-shooter.X)-wantDistance) > 1e-5 {
			t.Fatalf("travelled %v, want %.6f", trace.x-shooter.X, wantDistance)
		}
		if !g.fire(shooter) {
			t.Fatal("ordinary shot failed")
		}
		for i := 0; i < 320 && len(g.Bullets) > 0; i++ {
			g.updateBullets(tickDT)
		}
		if enemy.Alive == tc.clear {
			t.Fatalf("live shell disagrees with range %.2f, clear %t", tc.separation, tc.clear)
		}
	}
}

func TestStrategyTraceMatchesLiveStationaryShell(t *testing.T) {
	wall := func(g *Game, x float64) {
		g.World.Walls = append(g.World.Walls, Wall{X: x, Y: 75, W: 8, H: 240})
	}
	for _, tc := range []struct {
		name        string
		id, bounces int
		configure   func(*Game)
	}{
		{"first opponent", 1, 0, func(*Game) {}},
		{"muzzle contact", 1, 0, func(g *Game) { g.Tanks[1].X = g.Tanks[0].X + 24 }},
		{"ally blocks", 1, 0, func(g *Game) {
			g.Rules.FriendlyFire = true
			g.Tanks[0].Team, g.Tanks[1].Team = 1, 1
		}},
		{"ally permits passage", 2, 0, func(g *Game) {
			g.Tanks[0].Team, g.Tanks[1].Team = 1, 1
		}},
		{"protected permits passage", 2, 0, func(g *Game) { g.Tanks[1].Invulnerable = 10 }},
		{"shield absorbs", 1, 0, func(g *Game) { g.Tanks[1].Shield = 10 }},
		{"reflected opponent", 1, 1, func(g *Game) {
			g.Tanks[0].X, g.Tanks[0].Y, g.Tanks[0].Angle = 100, 100, math.Pi/4
			g.Tanks[1].X, g.Tanks[1].Y = 130, 263
			wall(g, 200)
		}},
		{"return hits shooter", 0, 1, func(g *Game) { wall(g, 160) }},
		{"muzzle reflection hits shooter", 0, 1, func(g *Game) { wall(g, 113) }},
		{"phased muzzle inside wall", 0, 1, func(g *Game) {
			g.Tanks[0].X, g.Tanks[0].GhostTime = 160, 2
			wall(g, 160)
		}},
		{"absorbed phased launch", -1, 0, func(g *Game) {
			g.Tanks[0].GhostTime = 2
			g.World.Walls = append(g.World.Walls, Wall{X: 20, Y: 100, W: 200, H: 220})
		}},
		{"corner return", 0, 1, func(g *Game) {
			g.Tanks[0].X, g.Tanks[0].Y, g.Tanks[0].Angle = 100, 100, -3*math.Pi/4
		}},
		{"bounce limit", -1, regularBounceLimit + 1, func(g *Game) {
			g.Tanks[0].Invulnerable = 10
			wall(g, 60)
			wall(g, 113)
		}},
		{"lifetime expires", -1, 3, func(g *Game) {
			g.Tanks[0].Invulnerable = 10
			g.Tanks[1].Y, g.Tanks[2].Y = 80, 80
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			g := battle(3)
			tc.configure(g)
			shooter := g.Tanks[0]
			queries := frameShotQueries(g)
			trace := followPublicShot(t, queries, 17*math.Cos(shooter.Angle), 17*math.Sin(shooter.Angle))
			if trace.id != tc.id || trace.bounces != tc.bounces {
				t.Fatalf("unexpected trace: %+v", trace)
			}
			if shooter.ShotSerial != 0 || len(g.Bullets) != 0 || !g.fire(shooter) {
				t.Fatal("query changed the shooter's ready shot")
			}
			if len(g.Bullets) > 0 {
				shell := g.Bullets[0]
				for i := 0; i < 320 && !shell.Dead; i++ {
					g.updateBullets(tickDT)
				}
				if !shell.Dead || shell.Bounces != tc.bounces ||
					dist(shell.X, shell.Y, trace.x, trace.y) > 1e-5 {
					t.Fatalf("trace %+v disagrees with live shell at %.6f %.6f with %d bounces", trace, shell.X, shell.Y, shell.Bounces)
				}
			}
			for _, tank := range g.Tanks {
				if tank == nil {
					continue
				}
				hit := !tank.Alive || tc.name == "shield absorbs" && tank.ID == 1 && tank.Shield == 0
				if hit != (tank.ID == tc.id) {
					t.Fatalf("live contact on %d = %t, trace %+v", tank.ID, hit, trace)
				}
			}
		})
	}
}

func TestShotQueriesCELBudgetAndValidation(t *testing.T) {
	g := battle(2)
	q := frameShotQueries(g)
	for _, power := range []string{"rapid", "scatter", "laser", "cannon", "homing", "grenade"} {
		q.tank.Power = power
		result := q.shotMuzzle(1, 0)
		if result["kind"] != "unsupported" || result["tankId"] != -1 || result["remaining"] != 0.0 {
			t.Fatalf("ordinary launch offered for %s: %+v", power, result)
		}
	}
	q.tank.Power = ""
	const call = "arena.shotMuzzle(1.0,0.0).bounceLimit"
	const segment = "arena.shotSegment(118.0,210.0,1.0,0.0,200.0).tankId"
	exact := fmt.Sprintf("steps(%d).reduce(i, total, 0, total + %s) + %s", strategyQueryBudget/projectileQueryPoints-1, call, segment)
	for _, tc := range []struct {
		expression string
		ok         bool
	}{
		{exact, true},
		{exact + "+" + segment, false},
		{"arena.shotMuzzle(0.0,0.0).tankId", false},
		{"arena.shotMuzzle(observation.bad,1.0).tankId", false},
		{"arena.shotSegment(-1.0,2.0,1.0,0.0,1.0).tankId", false},
		{"arena.shotSegment(10.0,2.0,0.0,0.0,1.0).tankId", false},
		{"arena.shotSegment(10.0,2.0,1.0,0.0,0.0).tankId", false},
		{"arena.shotSegment(10.0,2.0,1.0,0.0,1494.601).tankId", false},
		{"arena.shotSegment(10.0,2.0,observation.bad,0.0,1.0).tankId", false},
	} {
		program, err := compileScript(`{"memory":{"sum":` + tc.expression + `}}`)
		if err != nil {
			t.Fatal(err)
		}
		arena := &strategyArena{queries: q, remaining: strategyQueryBudget}
		_, memory, err := evaluateScript(program, map[string]any{"bad": math.Inf(1)}, nil, arena)
		if (err == nil) != tc.ok || tc.ok && (memory["sum"] != int64((strategyQueryBudget/projectileQueryPoints-1)*regularBounceLimit+1) || arena.remaining != 0) {
			t.Fatalf("%s: memory %v remainder %d error %v", tc.expression, memory, arena.remaining, err)
		}
	}
	large := q.shotSegment(118, 210, math.MaxFloat64, math.MaxFloat64, 10)
	if large["kind"] != "end" || math.Abs(large["x"].(float64)-118-math.Sqrt(50)) > 1e-8 ||
		math.Abs(large["y"].(float64)-210-math.Sqrt(50)) > 1e-8 {
		t.Fatalf("unexpected normalized finite direction: %v", large)
	}
}

func TestPublicShotSegmentsCanIdentifyTwoBounceSelfContact(t *testing.T) {
	g := battle(2)
	q := frameShotQueries(g)
	const script = `cel.bind(m, arena.shotMuzzle(-82.5,-197.0),
		cel.bind(a, arena.shotSegment(m.x,m.y,m.dirX,m.dirY,m.remaining),
		cel.bind(b, arena.shotSegment(a.x+a.normalX*a.push, a.y+a.normalY*a.push,
			-m.dirX, m.dirY, a.remaining),
		cel.bind(c, arena.shotSegment(b.x+b.normalX*b.push, b.y+b.normalY*b.push,
			-m.dirX, -m.dirY, b.remaining),
		{"fire": m.kind == "flight" && a.kind == "wall" && a.normalX != 0.0
			&& b.kind == "wall" && b.normalY != 0.0 && c.kind == "tank" && int(c.tankId) == observation.self.id}))))`
	program, err := compileScript(script)
	if err != nil {
		t.Fatal(err)
	}
	arena := &strategyArena{queries: q, remaining: strategyQueryBudget}
	input, _, err := evaluateScript(program, map[string]any{"self": map[string]any{"id": 0}}, nil, arena)
	if err != nil || !input.Fire || arena.remaining != strategyQueryBudget-4*projectileQueryPoints || len(g.Bullets) != 0 || g.Tanks[0].ShotSerial != 0 {
		t.Fatalf("expected self contact after two independent wall queries: %+v, %v", input, err)
	}
	g.Tanks[0].Angle = math.Atan2(-197, -82.5)
	if !g.fire(g.Tanks[0]) || len(g.Bullets) != 1 {
		t.Fatal("ordinary shell did not launch")
	}
	b := g.Bullets[0]
	for i := 0; !b.Dead && i < 320; i++ {
		g.updateBullets(tickDT)
	}
	if g.Tanks[0].Alive || !g.Tanks[1].Alive || b.Bounces != 2 || g.Tanks[0].stats.SelfDestructs != 1 {
		t.Fatalf("live shell disagreed with script: alive %t bounces %d", g.Tanks[0].Alive, b.Bounces)
	}
}

func TestEliminationScriptReadsScoringSidesAndEliminatedSeats(t *testing.T) {
	g := battle(4)
	g.Rules.ScoreTarget = 5
	g.Tanks[0].Team, g.Tanks[1].Team, g.Tanks[2].Team = 1, 1, 2
	g.Tanks[3].Alive = false
	g.Scores = [maxTanks]int{1, 1, 3, 2}
	g.finishRound(0)
	g.Phase = "playing"
	source := `{"fire": observation.scoreTarget == 5 && observation.self.score == 2
		&& size(observation.scores) == 8 && observation.scores[3] == 2
		&& int(observation.allies[0].score) == observation.scores[1]
		&& int(observation.allies[0].score) == observation.self.score
		&& observation.opponents[0].score == 3 && size(observation.opponents) == 1}`
	program, err := compileScript(source)
	if err != nil {
		t.Fatal(err)
	}
	driver := newStrategyDriver(program)
	controls, err := driver.controls(g, &strategyFrame{}, 0, 1)
	if err != nil || !controls.Fire {
		t.Fatalf("team scores, eliminated seat or match point unavailable: %v, %v", controls, err)
	}
}

func TestStrategySeesMovementEffectsAndProjectileHistory(t *testing.T) {
	g := battle(2)
	g.Tanks[0].SpeedTime = 2.5
	g.Tanks[0].SpeedStacks = 3
	other := g.Tanks[1]
	other.IndependentAim, other.Angle, other.BodyAngle = true, 0.0, 1.5
	other.SpeedTime = 1.5 // Legacy speed timer without an explicit stack count.
	g.Tanks[0].AmmoEpoch = 7
	g.Bullets = []*Bullet{
		{ID: 1, Owner: other.ID, Kind: "homing", Bounces: 2, Life: 2, RangeLeft: 123.5, SeekDelay: .04},
		{ID: 2, Owner: 0, Kind: "grenade", AmmoEpoch: 6, Life: 2},
		{ID: 3, Owner: 0, Kind: "grenade", AmmoEpoch: 7, Life: 2},
	}
	program, err := compileScript(`cel.bind(foe, observation.opponents[0], {"memory": {"valid":
		observation.self.speedTime == 2.5 && observation.self.speedStacks == 3 &&
		foe.speedTime == 1.5 && foe.speedStacks == 1 && foe.angle == 0.0 && foe.bodyAngle == 1.5 &&
		observation.bullets[0].bounces == 2 && !observation.bullets[0].remoteGrenade &&
		observation.bullets[0].rangeLeft == 123.5 && observation.bullets[0].seekDelay == 0.04 &&
		!observation.bullets[1].remoteGrenade && observation.bullets[2].remoteGrenade && observation.self.grenadeActive}})`)
	if err != nil {
		t.Fatal(err)
	}
	var frame strategyFrame
	observation := frame.observation(g, g.Tanks[0])
	_, memory, err := evaluateScript(program, observation, nil, nil)
	if err != nil || memory["valid"] != true {
		t.Fatalf("unexpected motion facts: %v, error %v", memory, err)
	}
}

func TestPublicShotLoopReachesRealBounceLimit(t *testing.T) {
	g := battle(2)
	shooter := g.Tanks[0]
	shooter.Invulnerable = 10 // Keep the narrow corridor clear throughout flight.
	g.World.Walls = append(g.World.Walls,
		Wall{X: 51, Y: 75, W: 8, H: 240},
		Wall{X: 128, Y: 75, W: 8, H: 240})
	const script = `cel.bind(m, arena.shotMuzzle(1.0, 0.01345945123),
		cel.bind(initial, work.putFloat(0,m.x).putFloat(1,m.y).putFloat(2,m.dirX)
			.putFloat(3,m.dirY).putFloat(4,m.remaining).put(5,int(m.bounces)),
		cel.bind(last, steps(int(m.bounceLimit)+1).reduce(i,w,initial,
			w.getFloat(4) <= 0.0 || w.get(5) > int(m.bounceLimit) ? w :
			cel.bind(s,arena.shotSegment(w.getFloat(0),w.getFloat(1),w.getFloat(2),w.getFloat(3),w.getFloat(4)),
				s.kind == "wall" ?
					w.putFloat(0,s.x+s.normalX*s.push).putFloat(1,s.y+s.normalY*s.push)
						.putFloat(2,s.normalX != 0.0 ? -w.getFloat(2) : w.getFloat(2))
						.putFloat(3,s.normalY != 0.0 ? -w.getFloat(3) : w.getFloat(3))
						.putFloat(4,s.remaining).put(5,w.get(5)+1)
				: w.putFloat(0,s.x).putFloat(1,s.y).putFloat(4,0.0))),
		{"memory":{"x":last.getFloat(0),"y":last.getFloat(1),"remaining":last.getFloat(4),"bounces":last.get(5)}})))`
	program, err := compileScript(script)
	if err != nil {
		t.Fatal(err)
	}
	arena := &strategyArena{queries: frameShotQueries(g), remaining: strategyQueryBudget}
	_, memory, err := evaluateScript(program, nil, nil, arena)
	if err != nil || memory["bounces"] != int64(regularBounceLimit+1) || memory["remaining"].(float64) <= 0 ||
		strategyQueryBudget-arena.remaining != (1+regularBounceLimit+1)*projectileQueryPoints {
		t.Fatalf("script should spend 1 launch and 23 single-segment queries before lifetime expiry: %+v, remaining %d, error %v", memory, arena.remaining, err)
	}
	shooter.Angle = math.Atan2(0.01345945123, 1)
	if !g.fire(shooter) || len(g.Bullets) != 1 {
		t.Fatal("real regular round did not launch")
	}
	shell := g.Bullets[0]
	for i := 0; i < 320 && !shell.Dead; i++ {
		g.updateBullets(tickDT)
	}
	if !shell.Dead || shell.Bounces != regularBounceLimit+1 || shell.Life <= 0 ||
		dist(shell.X, shell.Y, memory["x"].(float64), memory["y"].(float64)) > 1e-6 {
		t.Fatalf("live shell ended at (%.8f, %.8f), bounces %d, life %.3f; public loop returned %+v",
			shell.X, shell.Y, shell.Bounces, shell.Life, memory)
	}
}
