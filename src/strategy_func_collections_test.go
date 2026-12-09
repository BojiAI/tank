package main

import (
	"math"
	"testing"

	"cel.dev/cel-go/common/types"
	"cel.dev/cel-go/common/types/ref"
)

func TestStrategyFunctionsReadMazeAndPublishSelectedWorkspace(t *testing.T) {
	p := compileFunctionFixture(t, `func identity(g intGrid) intGrid { return g }
func write(w workspace, g intGrid) workspace {
 a:=w.put(0,g.rows()).put(1,g.count(1))
 b:=a.putFloat(2,1.25)
 return b.put(3,g.at(1,0)+a.getFloat(2))
}
---
cel.bind(next,arena.write(work,arena.identity(observation.world.neighbors)),
 {"work":next,"memory":{"rows":next.get(0),"width":next.get(1),"value":next.getFloat(2),"fromOld":next.get(3),"original":work.get(0)}})`)
	var store *strategyWork
	obs := map[string]any{"world": map[string]any{"neighbors": [][]int{{}, {7, 2}}}}
	_, m, err := evaluateScriptDecision(p, obs, nil, &strategyArena{remaining: strategyQueryBudget}, &store)
	if err != nil || m["rows"] != int64(2) || m["width"] != int64(2) || m["value"] != 1.25 || m["fromOld"] != int64(7) || m["original"] != int64(0) || store.get(3) != 7 {
		t.Fatalf("unexpected update: %v %v", m, err)
	}
}

func TestStrategyFunctionCollectionsBoundsAndAtomicity(t *testing.T) {
	prior := emptyStrategyWork.put(0, 23).put(1, int64(math.Float64bits(math.Inf(1))))
	for _, term := range []string{"g.at(0,1)", "g.count(-1)", "g.at(0,0.5)", "w.get(2048)", "w.getFloat(1)", "w.put(0,1.5).get(0)", "w.put(0,9223372036854775808).get(0)"} {
		source := "func read(w workspace,g intGrid) float64{return " + term + "}\n---\n" + `{"work":work.put(0,77),"aimX":arena.read(work,observation.grid)}`
		p := compileFunctionFixture(t, source)
		store := prior
		if _, _, err := evaluateScriptDecision(p, map[string]any{"grid": [][]int{{4}}}, nil, &strategyArena{}, &store); err == nil || store != prior {
			t.Fatalf("%s: error %v, changed=%v", term, err, store != prior)
		}
	}
	p := compileFunctionFixture(t, `func fill(w workspace) workspace {
  for i:=range 64 {for j:=range 8 {w=w.put(i,j)}}
  return w
 }
 ---
 {"work":arena.fill(work)}`)
	store := prior
	if _, _, err := evaluateScriptDecision(p, nil, nil, &strategyArena{}, &store); err == nil || store != prior {
		t.Fatalf("unmetered write or published partial state: %v", err)
	}
	invalid := compileFunctionFixture(t, "func count(g intGrid) float64{return g.rows()}\n---\n"+`{"aimX":arena.count(observation.value)}`)
	for _, v := range []any{[]int{1, 2}, map[string]any{}, false} {
		if _, _, err := evaluateScript(invalid, map[string]any{"value": v}, nil, &strategyArena{}); err == nil {
			t.Fatalf("accepted grid input %T", v)
		}
	}
	for _, bad := range []string{"w.get(true)", "g.at(0)", "g.put(0,1)", "g==g", "w.get(0).rows()"} {
		if _, err := compileScript("func invalid(w workspace,g intGrid) float64 {return " + bad + "}\n---\n{}"); err == nil {
			t.Fatal("unexpectedly accepted " + bad)
		}
	}
}

func TestStrategyFunctionCollectionNumbers(t *testing.T) {
	p := compileFunctionFixture(t, `func read(budget workspace, x float64) float64 {
 w:=budget.putFloat(0,x)
 return w.getFloat(0)
}

---
{"aimX":arena.read(work,double(observation.x))}
`)
	input, _, err := evaluateScript(p, map[string]any{"x": 0.25}, nil, &strategyArena{})
	if err != nil || input.AimX != 0.25 {
		t.Fatal(input, err)
	}
	// Existing CEL scripts keep exact int64 reads; the numeric VM makes the
	// same conversion as an explicit CEL double(work.get(index)).
	p = compileFunctionFixture(t, "func read(w workspace) float64{return w.get(1)}\n---\n"+`{"memory":{"value":arena.read(work)}}`)
	store := emptyStrategyWork.put(1, math.MaxInt64)
	_, m, err := evaluateScriptDecision(p, nil, nil, &strategyArena{}, &store)
	if err != nil || m["value"] != float64(math.MaxInt64) {
		t.Fatal(m, err)
	}
}

func TestStrategyFunctionChargesFailedWorkspaceWrites(t *testing.T) {
	for _, method := range []string{"put", "putFloat"} {
		functions, err := compileStrategyFunctions("func write(w workspace, i float64) workspace {return w." + method + "(i,7)}")
		if err != nil {
			t.Fatal(err)
		}
		const initial = 1000
		valid, invalid := initial, initial
		args := []ref.Val{emptyStrategyWork, types.Double(0)}
		if _, err := functions[0].eval(nil, args, &valid); err != nil {
			t.Fatal(err)
		}
		args[1] = types.Double(-1)
		_, err = functions[0].eval(nil, args, &invalid)
		// Only the valid call advances one more instruction to return the result.
		if err == nil || invalid != valid+1 || initial-invalid < strategyPutCost*functionInstructionsPerCost {
			t.Fatalf("%s: valid fuel left %d, invalid fuel left %d, error %v", method, valid, invalid, err)
		}
	}
}
