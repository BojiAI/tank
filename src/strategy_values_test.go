package main

import "testing"

func TestCELShortCircuitMapOrderUsesTheSameBudgetOnReplay(t *testing.T) {
	graph := map[string]any{"stop": 1, "after": 2, "z": 3}
	obs := map[string]any{"objects": []map[string]any{graph}}
	g := battle(2)
	tank := *g.Tanks[0]
	tank.AI = &BotState{}
	for _, tc := range []struct {
		path, first string
		cost        int
	}{
		{"memory", "after", 0},
		{"observation.objects[0]", "after", 0},
		{"arena.traceWall(10.0, 10.0, 20.0, 20.0, 0.0)", "fraction", 1},
	} {
		// Only a key preceding the expected first key can spend an additional point.
		program, err := compileScript(`{"forward": ` + tc.path + `.exists(k, k == "` + tc.first + `" || !arena.traceWall(10.0, 10.0, 20.0, 20.0, 0.0).hit)}`)
		if err != nil {
			t.Fatal(err)
		}
		for i := 0; i < 32; i++ {
			arena := &strategyArena{remaining: strategyQueryBudget, queries: &gameStrategyQueries{game: g, terrain: &Game{World: g.World}, tank: tank}}
			input, _, err := evaluateScript(program, obs, graph, arena)
			if err != nil || !input.Forward || strategyQueryBudget-arena.remaining != tc.cost {
				t.Fatalf("%s: remaining=%d input=%+v err=%v", tc.path, arena.remaining, input, err)
			}
		}
	}
}
