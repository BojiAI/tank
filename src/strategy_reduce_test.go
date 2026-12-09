package main

import (
	"math"
	"strings"
	"testing"
)

func TestScriptReduceUsesListOrderAndLexicalScope(t *testing.T) {
	obs := map[string]any{
		"items": []int{2, 5, 8}, "empty": []int{},
		"rows": [][]int{{2, 3}, {}, {5}},
	}
	for _, tc := range []struct {
		expression string
		want       any
	}{
		{`observation.items.reduce(v, n, 0, n*10 + int(v))`, int64(258)},
		{`observation.empty.reduce(v, n, 7, n+int(v))`, int64(7)},
		{`observation.items.reduce(v, found, false, found || int(v) == 5)`, true},
		{`observation.rows.reduce(row, n, 0, n + row.reduce(v, n, 0, n+int(v)))`, int64(10)},
	} {
		program, err := compileScript(`{"memory":{"result":` + tc.expression + `}}`)
		if err != nil {
			t.Fatal(tc.expression, err)
		}
		_, memory, err := evaluateScript(program, obs, nil, nil)
		if err != nil || memory["result"] != tc.want {
			t.Fatalf("%s = %v, %v", tc.expression, memory, err)
		}
	}
}

func TestScriptReduceRejectsNonListsAndInvalidAccumulators(t *testing.T) {
	obs := map[string]any{
		"items": []int{1, 2}, "labels": map[string]any{"hello": 1},
		"values": []int{9}, "text": "hello", "inf": math.Inf(1),
	}
	for _, tc := range []string{
		`observation.labels.reduce(k, n, 0, n+1)`,
		`observation.items.reduce(v, n, observation.values, int(v))`,
		`observation.items.reduce(v, n, observation.inf, int(v))`,
		`observation.items.reduce(v, n, 0, int(v) == 1 ? observation.text : 2)`,
		`observation.items.reduce(v, n, 0, int(v) == 1 ? observation.labels : 2)`,
		`observation.items.reduce(v, n, 0, int(v) == 1 ? observation.values : 2)`,
		`observation.items.reduce(v, n, 0, int(v) == 1 ? observation.inf : 2)`,
	} {
		program, err := compileScript(`{"memory":{"result":` + tc + `}}`)
		if err != nil {
			t.Fatalf("%s should reach dynamic validation: %v", tc, err)
		}
		if _, _, err := evaluateScript(program, obs, nil, nil); err == nil {
			t.Errorf("accepted invalid reduce %s", tc)
		}
	}
	for _, tc := range []string{
		`observation.items.reduce(v, v, 0, v)`,
		`observation.items.reduce(v.id, n, 0, n+1)`,
		`observation.items.reduce(v, 1, 0, v)`,
		`observation.items.reduce(v, n, 0, n+1) + n`,
		`observation.items.reduce(v, n, 0, n+1) + v`,
		`observation.items.reduce(v, n, [1], n)`,
		`observation.items.reduce(v, n, 0, {"x": n})`,
	} {
		if _, err := compileScript(`{"memory":{"result":` + tc + `}}`); err == nil {
			t.Errorf("accepted invalid reduce syntax %s", tc)
		}
	}
}

func TestScriptReduceChargesOneStepPerItemAndHonorsBudgets(t *testing.T) {
	g := battle(2)
	query := &gameStrategyQueries{game: g, terrain: &Game{World: g.World}, tank: *g.Tanks[0]}
	program, err := compileScript(`{"memory":{"n": observation.items.reduce(v, n, int(arena.traceWall(10.0, 10.0, 20.0, 20.0, 0.0).fraction), n + int(arena.traceWall(10.0, 10.0, 20.0, 20.0, 0.0).fraction))}}`)
	if err != nil {
		t.Fatal(err)
	}
	for _, count := range []int{0, 3, strategyQueryBudget - 1, strategyQueryBudget} {
		arena := &strategyArena{queries: query, remaining: strategyQueryBudget}
		_, _, err := evaluateScript(program, map[string]any{"items": make([]int, count)}, nil, arena)
		switch {
		case count < strategyQueryBudget:
			if err != nil || arena.remaining != strategyQueryBudget-count-1 {
				t.Fatalf("count=%d remaining=%d: %v", count, arena.remaining, err)
			}
		case err == nil || !arena.exhausted:
			t.Fatalf("reduce bypassed the query budget: %v", err)
		}
	}
	program, err = compileScript(`{"memory":{"n": observation.items.reduce(x, sum, 0,
		sum + observation.items.reduce(y, n, 0, n + 1))}}`)
	if err != nil {
		t.Fatal(err)
	}
	_, _, err = evaluateScript(program, map[string]any{"items": make([]int, 96)}, nil, nil)
	if err == nil || !strings.Contains(err.Error(), "cost limit") {
		t.Fatalf("nested reductions should hit the CEL cost limit: %v", err)
	}
}

func TestScriptCanScoreExplicitNumericCandidates(t *testing.T) {
	program, err := compileScript(`{
		"fire": [1u, 3u].exists(v, v == 3u),
		"memory": {
			"sum": [-3, 1, 2, 5].reduce(v, total, 0, total + v),
			"last": [-0.5, 0.0, 0.5].reduce(v, last, 0.0, v),
			"empty": [].reduce(v, best, 99, best)
		}
	}`)
	if err != nil {
		t.Fatal(err)
	}
	input, memory, err := evaluateScript(program, nil, nil, nil)
	if err != nil || !input.Fire || memory["sum"] != int64(5) || memory["last"] != .5 || memory["empty"] != int64(99) {
		t.Fatal(input, memory, err)
	}
	if _, err := compileScript(`{"forward": size([0,1,2,3,4,5,6,7,8,9,10,11]) == 12}`); err != nil {
		t.Fatal(err)
	}
	for _, expr := range []string{
		`[1,2,3,4,5,6,7,8,9,10,11,12,13]`, `[observation.tick]`, `[-observation.tick]`,
		`[["nested"]]`, `[{}]`, `[1+2]`, `[double(1)]`, `[true]`, `[null]`, `["id"]`,
		`[2e999]`, `[1]+[2]`,
	} {
		if _, err := compileScript(`{"forward": size(` + expr + `) > 0}`); err == nil {
			t.Errorf("accepted invalid list %s", expr)
		}
	}
	for _, source := range []string{`{"aimX": [1]}`, `{"fire": [1]}`, `{"memory":{"keep":[1]}}`, `[1]`} {
		if _, err := compileScript(source); err == nil {
			t.Errorf("accepted list as a result: %s", source)
		}
	}
}

func TestScriptCandidateListCountsAllLiteralNodes(t *testing.T) {
	parsed, issues := scriptEnv.Parse("[1, 2, 3]")
	if err := issues.Err(); err != nil {
		t.Fatal(err)
	}
	for _, budget := range []int{3, 4} {
		validation := scriptSyntax{remaining: budget}
		err := validation.check(parsed.NativeRep().Expr(), false, 0)
		if (err == nil) != (budget == 4) {
			t.Fatalf("numeric list with three constants and a container at budget %d: %v", budget, err)
		}
	}
}
