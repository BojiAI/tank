package main

import (
	"fmt"
	"math"
	"strings"
	"testing"
	"time"
)

func botMatchStep(g *Game, players [maxTanks]*Player) func([maxTanks]Input) {
	var strategies matchStrategies
	return func(inputs [maxTanks]Input) {
		strategies.step(g, tickDT, inputs, players, [maxTanks]*strategyDriver{})
	}
}

func TestSimulationAppliesOnlyTheSuppliedControlsToABot(t *testing.T) {
	g := battle(2)
	players := testPlayers(2)
	bot := g.Tanks[0]
	bot.Bot, bot.Difficulty = true, "normal"
	players[0].Kind = "bot"
	x := bot.X
	g.step(tickDT, [maxTanks]Input{}, players)
	if bot.X != x || bot.ShotSerial != 0 {
		t.Fatal("the simulation made a bot decision with neutral controls")
	}
	g.step(tickDT, [maxTanks]Input{{Seq: 7, Forward: true}}, players)
	if bot.X <= x || bot.Ack != 7 {
		t.Fatal("the simulation did not apply the supplied bot controls")
	}
}

func TestParticipantProgramsCannotCallBuiltInPlanners(t *testing.T) {
	for _, tc := range []struct{ name, expression string }{
		{"aim", "a.aim(1, true, 1.0).clear"},
		{"route", "a.route(100.0, 100.0).reachable"},
		{"traceShot", "a.traceShot(1.0, 0.0).hit == 'self'"},
		{"avoid", "a.avoid(1.0, 0.0, 1.0, true).drive > 0.0"},
		{"objective", "a.objective().active"},
		{"pickup", "a.pickup(1.0, 1.0, true).active"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if _, exists := scriptEnv.Functions()[tc.name]; exists {
				t.Fatalf("%s registered in participant environment", tc.name)
			}
			source := `cel.bind(a, arena, {"fire": ` + tc.expression + `})`
			_, err := compileScript(source)
			if err == nil || !strings.Contains(err.Error(), tc.name) || !strings.Contains(err.Error(), "/agent/strategy-guide") {
				t.Fatalf("missing actionable compile error: %v", err)
			}
		})
	}

	source := builtInStrategySource(3)
	if _, err := previewEliminationStrategy(t.Context(), source); err == nil || !strings.Contains(err.Error(), "bad_script") {
		t.Fatalf("preview accepted a copy of the server's private strategy: %v", err)
	}
	var training eliminationTrainingService
	if _, _, err := training.run(t.Context(), "test", eliminationTrainingInput{Source: source}); err == nil || err.code != "invalid_script" {
		t.Fatalf("training accepted a copy of the server's private strategy: %v", err)
	}
}

func TestEliminationDuelPlannerStaysPrivate(t *testing.T) {
	if _, err := compileScript(`{"fire": arena.duel(1, 1.0, 0.0, 1.0, false).shot.clear}`); err == nil {
		t.Fatal("an uploaded pilot could invoke the built-in duel planner")
	}
	if _, err := compileScript(`func duel(x float64) float64 { return x }
		---
		{"aimX":arena.duel(1.0)}`); err != nil {
		t.Fatalf("the private planner displaced a participant-defined function: %v", err)
	}
}

func TestRoomKeepsBuiltInPlannersExclusiveToComputerSeats(t *testing.T) {
	h, clients, r := makeRoom(t, 2)
	c := clients[0]
	scriptAction(t, h, c, "script_upload", "{}")
	readyAll(t, h, clients)
	installed := c.player.script
	scriptAction(t, h, c, "script_upload", builtInStrategySource(2))
	if !hasError(c, "bad_script") || installed == nil || c.player.script != installed || !c.player.Ready {
		t.Fatal("a rejected planner upload changed the seat's installed script or readiness")
	}

	r.Game = battle(2)
	r.Game.SpawnClock = 100
	r.Game.Pickups = nil
	bot, enemy := r.Game.Tanks[0], r.Game.Tanks[1]
	bot.Bot, bot.Difficulty = true, "normal"
	bot.X, bot.Y, bot.Angle = 130, 210, 0
	enemy.X, enemy.Y, enemy.Shield, enemy.ShieldCharges = 382, 210, 10, 3

	when := time.Now()
	for i := 0; i < 90; i++ {
		h.tick(when.Add(time.Duration(i) * (time.Second / 60)))
	}
	if bot.X <= 150 || bot.ShotSerial == 0 || r.strategies.bots[bot.ID].driver.runner.failed {
		t.Fatalf("built-in bot did not drive and fire with its own program: x=%.2f shots=%d", bot.X, bot.ShotSerial)
	}
}

func TestScriptMemoryPersistsWithinALifeAndResetsOnRespawn(t *testing.T) {
	program, err := compileScript(`{
		"forward": !has(memory.steps),
		"memory": {"steps": has(memory.steps) ? int(memory.steps) + 1 : 1}
	}`)
	if err != nil {
		t.Fatal(err)
	}
	s := newStrategyDriver(program)
	var frame strategyFrame
	g := battle(2)
	a, err := s.controls(g, &frame, 0, 1)
	if err != nil || !a.Forward || s.runner.memory["steps"] != int64(1) {
		t.Fatalf("first decision memory: %v, %v, %v", a, s.runner.memory, err)
	}
	g.Tick += scriptTickInterval
	b, err := s.controls(g, &frame, 0, 1)
	if err != nil || b.Forward || s.runner.memory["steps"] != int64(2) {
		t.Fatalf("second decision memory: %v, %v, %v", b, s.runner.memory, err)
	}
	s.runner.resetInput() // The same life can resume after reconnecting.
	if _, err := s.controls(g, &frame, 0, 1); err != nil || s.runner.memory["steps"] != int64(3) {
		t.Fatalf("reconnect memory: %v, %v", s.runner.memory, err)
	}
	g.Tanks[0].SpawnSerial++
	if next, err := s.controls(g, &frame, 0, 1); err != nil || !next.Forward || s.runner.memory["steps"] != int64(1) {
		t.Fatalf("respawn reused earlier decisions: %v, %v, %v", next, s.runner.memory, err)
	}
	g.Round++
	g.startRound(testPlayers(2))
	g.Phase = "playing"
	if next, err := s.controls(g, &frame, 0, 1); err != nil || !next.Forward || s.runner.memory["steps"] != int64(1) {
		t.Fatalf("new round reused earlier decisions: %v, %v, %v", next, s.runner.memory, err)
	}
}

func TestScriptMemoryAndArenaQueriesAreBounded(t *testing.T) {
	fields := make([]string, maxScriptMemory+1)
	for i := range fields {
		fields[i] = fmt.Sprintf(`"m%d":%d`, i, i)
	}
	for _, invalid := range []string{
		`{"memory": {"x": "string"}}`, `{"memory": {"x": [1]}}`, `{"memory": {"x": {}}}`,
		`{"memory": {"x": 1, "x": 2}}`, `{"memory": observation.world}`,
		`{"memory": {` + strings.Join(fields, ",") + `}}`,
	} {
		if _, err := compileScript(invalid); err == nil {
			t.Fatalf("unbounded memory was accepted: %s", invalid)
		}
	}
	g := battle(2)
	tank := *g.Tanks[0]
	tank.AI = &BotState{}
	const traceDistance = `arena.traceMove(1.0, 0.0, 1.0, 1).x`
	queriesAtLimit := strings.Repeat(traceDistance+" + ", strategyQueryBudget/moveQueryPoints-1) + traceDistance
	source := `{"aimX": ` + queriesAtLimit + `, "memory": {` + strings.Join(fields[:maxScriptMemory], ",") + `}}`
	program, err := compileScript(source)
	if err != nil {
		t.Fatal(err)
	}
	arena := &strategyArena{queries: &gameStrategyQueries{game: g, terrain: &Game{World: g.World}, tank: tank}, remaining: strategyQueryBudget}
	if _, memory, err := evaluateScript(program, nil, nil, arena); err != nil || arena.remaining != 0 || len(memory) != maxScriptMemory {
		t.Fatalf("script could not use the full query and memory budgets: remaining=%d memory=%v error=%v", arena.remaining, memory, err)
	}
	for _, tc := range []struct{ source, message string }{
		{`{"memory": {"x": observation.value}}`, "有限数字"},
		{`{"aimX": ` + queriesAtLimit + " + " + traceDistance + `}`, "战场查询过多"},
	} {
		program, err := compileScript(tc.source)
		if err != nil {
			t.Fatal(err)
		}
		arena := &strategyArena{queries: &gameStrategyQueries{game: g, terrain: &Game{World: g.World}, tank: tank}, remaining: strategyQueryBudget}
		if _, _, err := evaluateScript(program, map[string]any{"value": math.Inf(1)}, nil, arena); err == nil || !strings.Contains(err.Error(), tc.message) {
			t.Fatalf("wanted %q, got %v", tc.message, err)
		}
	}
}

func TestPublicScriptChoosesItsDetourFromWallMeasurements(t *testing.T) {
	g, bot := hardBotArena()
	bot.X, bot.Y = 100, 210
	g.Tanks[1].X, g.Tanks[1].Y = 400, 210
	g.World.Walls = append(g.World.Walls, Wall{X: 248, Y: 170, W: 8, H: 80, Axis: "v", Line: 252})
	g.buildNavigation()
	program, err := compileScript(`cel.bind(o, observation, cel.bind(e, o.opponents[0],
		cel.bind(blocked, arena.traceWall(o.self.x, o.self.y, e.x, e.y, 17.0).hit,
		{"stickX": blocked ? 0.0 : e.dirX, "stickY": blocked ? -1.0 : e.dirY})))`)
	if err != nil {
		t.Fatal(err)
	}
	s := newStrategyDriver(program)
	controls, err := s.controls(g, &strategyFrame{}, bot.ID, 0)
	if err != nil || controls.StickY != -1 || controls.StickX != 0 {
		t.Fatalf("expected the submitted detour: %+v, %v", controls, err)
	}
	if bot.X != 100 || bot.Y != 210 || len(g.Bullets) != 0 {
		t.Fatal("planning changed the tank or fired before the simulation applied controls")
	}
}

func TestBuiltInBotsCheckSelfDamageBeforeThrowingOrDetonating(t *testing.T) {
	for _, difficulty := range []string{"dumb", "easy", "normal", "hard"} {
		t.Run(difficulty, func(t *testing.T) {
			g := battle(2)
			bot, enemy := g.Tanks[0], g.Tanks[1]
			bot.Team, enemy.Team = 1, 2
			g.grantPower(bot, "grenade")
			driver := newStrategyDriver(builtInBotPrograms[difficulty])
			var frame strategyFrame
			sample := func(tick int) Input {
				g.Tick = tick
				input, err := driver.controls(g, &frame, bot.ID, uint64(tick))
				if err != nil {
					t.Fatal(err)
				}
				return input
			}
			sample(0)
			if sample(120).Fire {
				t.Fatal("bot threw at a nearby tank inside its own blast range")
			}
			enemy.X = 430
			if !sample(126).FirePressed {
				t.Fatal("bot declined a clear, safe throw")
			}
			epoch := bot.AmmoEpoch
			bot.Power, bot.AmmoEpoch, bot.GrenadeEpoch = "", epoch+1, &epoch
			near := &Bullet{Kind: "grenade", Owner: bot.ID, AmmoEpoch: epoch, X: 140, Y: bot.Y, Age: 1, Life: 9, R: 6}
			far := &Bullet{Kind: "grenade", Owner: bot.ID, AmmoEpoch: epoch, X: 420, Y: bot.Y, Age: 1, Life: 9, R: 6}
			g.Bullets = []*Bullet{near, far}
			if sample(132).Fire {
				t.Fatal("bot kept firing with a self-damaging grenade in its active bank")
			}
			near.Dead = true
			if !sample(138).FirePressed {
				t.Fatal("bot did not detonate the remaining safe grenade after depletion")
			}
		})
	}
}

func TestScriptAimChecksLaserReturnAndUnalignedHull(t *testing.T) {
	g := battle(2)
	bot, enemy := g.Tanks[0], g.Tanks[1]
	bot.X, bot.Angle = 35, math.Pi
	queries := &gameStrategyQueries{game: g, tank: *bot}
	queries.tank.AI = &BotState{}
	result := queries.aim(int64(enemy.ID), false, 0)
	if result["clear"] != true || result["bodySafe"] != false {
		t.Fatalf("turret shot is safe, but the west-facing hull would hit itself: %v", result)
	}
	queries.tank.Power = "laser"
	if result = queries.aim(int64(enemy.ID), false, 0); result["clear"] != false {
		t.Fatalf("laser pierces the target and then returns to its shooter: %v", result)
	}
}

func hardBotArena() (*Game, *Tank) {
	g := battle(2)
	g.buildNavigation()
	g.Pickups = nil
	bot := g.Tanks[0]
	bot.Difficulty = "hard"
	bot.Bot = true
	bot.X = 300
	bot.Y = 210
	bot.Angle = 0
	bot.Cooldown = 100
	bot.AI = &BotState{Goal: -1, Target: -1, LastX: bot.X, LastY: bot.Y}
	g.Tanks[1].X = 450
	g.Tanks[1].Y = 60
	return g, bot
}
