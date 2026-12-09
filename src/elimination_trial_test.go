package main

import (
	"context"
	"encoding/json"
	"errors"
	"reflect"
	"testing"

	"cel.dev/cel-go/cel"
	"cel.dev/cel-go/common/types/ref"
)

func trialPrograms(t *testing.T, a, b string) [2]cel.Program {
	t.Helper()
	var pair [2]cel.Program
	for i, source := range [2]string{a, b} {
		program, err := compileScript(source)
		if err != nil {
			t.Fatal(err)
		}
		pair[i] = program
	}
	return pair
}

func trialRules() MatchRules {
	rules := defaultRules()
	rules.MapSize, rules.TimeLimit, rules.PickupRate = "compact", 30, "off"
	return rules
}

type observeTrialTurn struct {
	cel.Program
	observe func(map[string]any)
}

func (p observeTrialTurn) Eval(vars any) (ref.Val, *cel.EvalDetails, error) {
	p.observe(vars.(map[string]any)["observation"].(map[string]any))
	return p.Program.Eval(vars)
}

func TestEliminationTrialReusesMazeAndSpawnWhileSwappingPilots(t *testing.T) {
	programs := trialPrograms(t, "{}", "{}")
	type start struct {
		side  int
		x, y  float64
		world map[string]any
	}
	var starts [2][]start
	firstTick := 0
	for side, program := range programs {
		programs[side] = observeTrialTurn{program, func(obs map[string]any) {
			tick := obs["tick"].(int)
			if firstTick == 0 {
				firstTick = tick
			}
			if tick == firstTick {
				me := obs["self"].(map[string]any)
				seat := me["id"].(int)
				starts[seat] = append(starts[seat], start{side, me["x"].(float64), me["y"].(float64), obs["world"].(map[string]any)})
			}
		}}
	}
	result, err := runEliminationTrial(context.Background(), 9983, trialRules(), programs)
	if err != nil {
		t.Fatal(err)
	}
	for seat, sampled := range starts {
		if len(sampled) != 2 || sampled[0].side != seat || sampled[1].side != 1-seat ||
			sampled[0].x != sampled[1].x || sampled[0].y != sampled[1].y || !reflect.DeepEqual(sampled[0].world, sampled[1].world) {
			t.Fatal("pilot order, maze or spawn differed between legs", seat)
		}
	}
	for _, run := range result.Runs {
		if run.Reason != "timeout" || run.Winner != nil || len(run.Failures) != 0 || run.Tick-run.PlayTicks != firstTick-1 ||
			run.PlayTicks < 30*60 || run.PlayTicks > 30*60+1 {
			t.Fatal(run)
		}
	}
	if result.Totals != ([2]eliminationTrialStats{{Draws: 2}, {Draws: 2}}) {
		t.Fatal(result)
	}
}

// All two-player spawns occupy a maze corner. Shoot toward its outside wall
// until the returning round strikes the shooter.
const trialSelfHit = `{"aimX": observation.self.x < 84.0 ? -1.0 : 1.0, "fire": true}`

func TestEliminationTrialAttributesRealSelfHitsAndMutualEliminations(t *testing.T) {
	rules := trialRules()
	rules.TeamMode = "teams"
	for _, tc := range []struct {
		opponent string
		reason   string
		totals   [2]eliminationTrialStats
	}{
		{"{}", "elimination", [2]eliminationTrialStats{{Losses: 2, Deaths: 2, SelfDestructs: 2}, {Wins: 2}}},
		{trialSelfHit, "mutual_elimination", [2]eliminationTrialStats{{Draws: 2, Deaths: 2, SelfDestructs: 2}, {Draws: 2, Deaths: 2, SelfDestructs: 2}}},
	} {
		programs := trialPrograms(t, trialSelfHit, tc.opponent)
		result, err := runEliminationTrial(context.Background(), 811, rules, programs)
		if err != nil || result.Totals != tc.totals {
			t.Fatal(result, err)
		}
		for _, run := range result.Runs {
			if run.Reason != tc.reason || run.Reason == "elimination" && (run.Winner == nil || *run.Winner != 1) ||
				run.Reason == "mutual_elimination" && run.Winner != nil {
				t.Fatal(run)
			}
		}
		replay, err := runEliminationTrial(context.Background(), 811, rules, programs)
		if err != nil || !reflect.DeepEqual(result, replay) {
			t.Fatal("same-seed replay diverged", result, replay, err)
		}
	}
}

func TestEliminationTrialSeparatesRuntimeFailuresFromPlayedRounds(t *testing.T) {
	const failing = `{"forward": observation.self.id == 0 ? observation.missing : false}`
	result, err := runEliminationTrial(context.Background(), 5, trialRules(), trialPrograms(t, failing, "{}"))
	if err != nil || result.Totals != ([2]eliminationTrialStats{}) || result.Runs[1].Stats != ([2]eliminationTrialStats{{Draws: 1}, {Draws: 1}}) {
		t.Fatal(result, err)
	}
	first := result.Runs[0]
	if first.Reason != "script_error" || first.Winner != nil || len(first.Failures) != 1 || first.Failures[0].Side != 0 ||
		first.Failures[0].Tick != first.Tick || first.Failures[0].Message == "" || first.Stats != ([2]eliminationTrialStats{}) {
		t.Fatal(first)
	}
	const broken = `{"fire": observation.missing}`
	result, err = runEliminationTrial(context.Background(), 5, trialRules(), trialPrograms(t, broken, broken))
	if err != nil {
		t.Fatal(err)
	}
	for _, run := range result.Runs {
		if len(run.Failures) != 2 || run.Failures[0].Side != run.SeatOrder[0] || run.Failures[1].Side != run.SeatOrder[1] ||
			run.Failures[0].Tick != run.Failures[1].Tick || run.Stats != ([2]eliminationTrialStats{}) {
			t.Fatal(run)
		}
	}
}

func TestEliminationTrialNormalVersusStationary(t *testing.T) {
	pair := trialPrograms(t, "{}", "{}")
	pair[0] = builtInBotPrograms["normal"]
	rules := trialRules()
	rules.PickupRate = "superfast"
	kills := 0
	for _, seed := range []int64{14, 80} {
		result, err := runEliminationTrial(context.Background(), seed, rules, pair)
		if err != nil {
			t.Fatal(err)
		}
		for _, run := range result.Runs {
			if run.Reason == "script_error" || run.Stats[1].Eliminations != 0 || run.Stats[1].SelfDestructs != 0 ||
				run.Stats[0].Eliminations != run.Stats[1].Deaths {
				t.Fatal(run)
			}
		}
		raw, err := json.Marshal(result)
		if err != nil {
			t.Fatal(err)
		}
		t.Log(string(raw))
		kills += result.Totals[0].Eliminations
	}
	if kills == 0 {
		t.Fatal("the combat fixtures never exercised an opponent elimination")
	}
}

func TestEliminationTrialRejectsInvalidInputsAndCancelsInProgress(t *testing.T) {
	pair := trialPrograms(t, "{}", "{}")
	for _, change := range []func(*MatchRules){
		func(r *MatchRules) { r.Infinity = true },
		func(r *MatchRules) { r.Mode = "ctf" },
		func(r *MatchRules) { r.TimeLimit = 0 },
	} {
		rules := trialRules()
		change(&rules)
		if _, err := runEliminationTrial(context.Background(), 0, rules, pair); err == nil {
			t.Fatal("accepted invalid rules")
		}
	}
	if _, err := runEliminationTrial(context.Background(), 0, trialRules(), [2]cel.Program{}); err == nil {
		t.Fatal("accepted missing programs")
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	pair[0] = observeTrialTurn{pair[0], func(map[string]any) { cancel() }}
	result, err := runEliminationTrial(ctx, 0, trialRules(), pair)
	if !errors.Is(err, context.Canceled) || !reflect.DeepEqual(result, eliminationTrialResult{}) {
		t.Fatal("published a partial trial after cancellation", result, err)
	}
}
