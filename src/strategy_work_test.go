package main

import (
	"math"
	"slices"
	"strings"
	"testing"

	"cel.dev/cel-go/cel"
)

func workScript(t *testing.T, source string) cel.Program {
	t.Helper()
	program, err := compileScript(source)
	if err != nil {
		t.Fatal(err)
	}
	return program
}

func TestScriptWorkPersistsOnlySuccessfulReturnedValue(t *testing.T) {
	previous := emptyStrategyWork.put(9, 11)
	store := previous
	program := workScript(t, `cel.bind(left,work.put(9,14),cel.bind(right,work.put(2047,22),
		{"work":right, "memory":{"old":work.get(9),"left":left.get(9),"right":right.get(9)}}))`)
	_, memory, err := evaluateScriptDecision(program, nil, nil, nil, &store)
	if err != nil || memory["old"] != int64(11) || memory["left"] != int64(14) || memory["right"] != int64(11) ||
		store.get(9) != 11 || store.get(2047) != 22 || previous.get(2047) != 0 {
		t.Fatalf("work branches or commit incorrect: %v, %v", memory, err)
	}
	committed := store
	_, _, err = evaluateScriptDecision(workScript(t, `{"fire":work.put(9,99).get(9)==99}`), nil, nil, nil, &store)
	if err != nil || store != committed {
		t.Fatalf("omitted work changed state: %v", err)
	}
	for _, source := range []string{
		`{"work":work.put(9,99), "fire":observation.bad}`,
		`{"work":work.put(9,99), "memory":{"n":observation.bad}}`,
		`{"work":work.put(9,99).put(observation.index,33)}`,
		`{"work":observation.bad}`,
	} {
		_, _, err := evaluateScriptDecision(workScript(t, source), map[string]any{"bad": []int{}, "index": 2048}, nil, nil, &store)
		if err == nil || store != committed || store.get(9) != 11 {
			t.Fatalf("failure leaked work for %s: %v", source, err)
		}
	}
}

func TestScriptWorkBoundsTypesAndMetering(t *testing.T) {
	for _, source := range []string{
		`{"work":memory}`, `{"work":1}`, `{"work":steps(4)}`, `{"work":work.put(3, true)}`,
		`{"work":work.put(4,3.0)}`, `{"work":work.put(4u,3)}`, `{"memory":{"x":work}}`,
		`{"work":work.put(1,2), "forward":work}`, `{"memory":{"x":steps(3)}}`,
	} {
		if _, err := compileScript(source); err == nil {
			t.Errorf("invalid work type compiled: %s", source)
		}
	}
	for _, source := range []string{
		`{"work":work.put(-1,22)}`, `{"work":work.put(2048,22)}`,
		`{"fire":work.get(-1)>0}`, `{"fire":work.get(2048)>0}`,
		`{"fire":steps(-1).exists(i,i==0)}`, `{"fire":steps(65).exists(i,i==0)}`,
	} {
		if _, _, err := evaluateScript(workScript(t, source), nil, nil, nil); err == nil {
			t.Errorf("out-of-range input accepted: %s", source)
		}
	}
	store := emptyStrategyWork
	program := workScript(t, `{"work":steps(64).reduce(i,w,work,w.put(i*32+31,i+1)),
		"memory":{"empty":steps(0).reduce(i,n,17,n+1)}}`)
	_, memory, err := evaluateScriptDecision(program, nil, nil, nil, &store)
	if err != nil || memory["empty"] != int64(17) || store.get(2047) != 64 || store.get(0) != 0 {
		t.Fatalf("bounded iteration: %v %v", memory, err)
	}
	// 512 writes (even to one index) require 8192 points for writes alone.
	program = workScript(t, `{"work":steps(8).reduce(i,a,work,steps(64).reduce(j,b,a,b.put(0,0)))}`)
	prior := store
	if _, _, err := evaluateScriptDecision(program, nil, nil, nil, &store); err == nil || !strings.Contains(err.Error(), "cost limit") || store != prior {
		t.Fatalf("nested writes exceeded budget without rollback: %v", err)
	}
}

func TestScriptWorkIsScopedToSeatAndLife(t *testing.T) {
	program := workScript(t, `{"work":work.put(0,work.get(0)+1),"fire":work.get(0)>0}`)
	a, b := strategyRunner{program: program}, strategyRunner{program: program}
	observe := func() (map[string]any, strategyQueries) { return nil, nil }
	step := func(r *strategyRunner, tick int, life uint64) bool {
		t.Helper()
		input, err := r.controls(strategyTurn{tick: tick, life: life, active: true}, 1, observe)
		if err != nil {
			t.Fatal(err)
		}
		return input.Fire
	}
	if step(&a, 1, 1) || !step(&a, 5, 1) || step(&b, 5, 1) || b.work.get(0) != 1 || a.work.get(0) != 2 {
		t.Fatal("drivers shared storage or failed to retain their own writes")
	}
	if step(&a, 8, 0) || a.work != nil || step(&a, 9, 2) || a.work.get(0) != 1 {
		t.Fatal("work survived death or leaked into the next life")
	}
}

// Private test pilot. Builds a FIFO and a parent table from the published
// adjacency, then walks parents backwards into a path. One expansion and one
// reconstruction step per decision require the runner to persist both stages.
func TestPublicScriptReconstructsShortestPathAroundWall(t *testing.T) {
	const bfs = `
		cel.bind(world,observation.world,
		cel.bind(enemy,observation.opponents[0],
		cel.bind(start,int(observation.self.y / world.cellSize)*world.cols + int(observation.self.x / world.cellSize),
		cel.bind(goal,int(enemy.y / world.cellSize)*world.cols + int(enemy.x / world.cellSize),
		cel.bind(initial,work.get(1)==0 ? work.put(1,1).put(16,start).put(512+start,start+1) : work,
		cel.bind(search,steps(1).reduce(i,w,initial,
			w.get(512+goal)!=0 || w.get(0)>=w.get(1) ? w :
			cel.bind(node,w.get(16+w.get(0)),
				world.neighbors[node].reduce(v,b,w.put(0,w.get(0)+1),
					b.get(512+v)!=0 ? b : b.put(16+b.get(1),v).put(1,b.get(1)+1).put(512+v,node+1)))),
		cel.bind(result,search.get(512+goal)==0 || search.get(4)==1 ? search :
			cel.bind(node,search.get(2)==0 ? goal : search.get(3),
				search.put(1024+search.get(2),node).put(2,search.get(2)+1)
					.put(3,search.get(512+node)-1).put(4,node==start ? 1 : 0)),
		{"work":result, "memory":{"length":result.get(2)}, "forward":result.get(4)==1})))))))`
	g := battle(2)
	g.World = World{Cols: 4, Rows: 3, Width: 4 * cellSize, Height: 3 * cellSize,
		Walls: []Wall{{X: cellSize - 4, Y: 0, W: 8, H: 2 * cellSize}}}
	g.Neighbors, g.spatial = nil, nil
	g.Tanks[0].X, g.Tanks[0].Y = g.cellCenter(0)
	g.Tanks[1].X, g.Tanks[1].Y = g.cellCenter(1)
	var frame strategyFrame
	runner := strategyRunner{program: workScript(t, bfs)}
	observe := func() (map[string]any, strategyQueries) { return frame.observation(g, g.Tanks[0]), nil }
	var finished bool
	for i := 0; i < 24; i++ {
		g.Tick = 1 + i*scriptTickInterval
		command, err := runner.controls(strategyTurn{tick: g.Tick, life: 1, active: true}, 1, observe)
		if err != nil {
			t.Fatal(err)
		}
		if command.Forward {
			finished = true
			break
		}
		if i == 0 && runner.work.get(2) != 0 {
			t.Fatal("path was found before multiple decision ticks")
		}
	}
	if !finished {
		t.Fatal("script never reconstructed a path")
	}
	var path []int
	for i := int(runner.memory["length"].(int64)) - 1; i >= 0; i-- {
		path = append(path, int(runner.work.get(1024+i)))
	}
	if !slices.Equal(path, []int{0, 4, 8, 9, 5, 1}) {
		t.Fatalf("script reconstructed path %v", path)
	}
}

func TestScriptWorkFloatingPointIsLosslessAndMetered(t *testing.T) {
	store := emptyStrategyWork
	storeValue := workScript(t, `{"work":work.putFloat(1,observation.value),"memory":{"zero":work.getFloat(0)}}`)
	readValue := workScript(t, `{"memory":{"value":work.getFloat(1),"bits":work.get(1)}}`)
	for _, value := range []float64{0, math.Copysign(0, -1), math.Pi, math.SmallestNonzeroFloat64, -math.MaxFloat64} {
		_, memory, err := evaluateScriptDecision(storeValue, map[string]any{"value": value}, nil, nil, &store)
		if err != nil || math.Float64bits(memory["zero"].(float64)) != 0 {
			t.Fatalf("storing %v: %v, %v", value, memory, err)
		}
		_, memory, err = evaluateScriptDecision(readValue, nil, nil, nil, &store)
		want := math.Float64bits(value)
		if err != nil || math.Float64bits(memory["value"].(float64)) != want || uint64(memory["bits"].(int64)) != want {
			t.Fatalf("floating-point bits changed for %v: %v, %v", value, memory, err)
		}
	}
	prior := store
	for _, invalid := range []float64{math.NaN(), math.Inf(-1), math.Inf(1)} {
		_, _, err := evaluateScriptDecision(storeValue, map[string]any{"value": invalid}, nil, nil, &store)
		if err == nil || store != prior {
			t.Fatalf("committed invalid value %v", invalid)
		}
		asBits := prior.put(1, int64(math.Float64bits(invalid)))
		if _, _, err := evaluateScriptDecision(readValue, nil, nil, nil, &asBits); err == nil {
			t.Fatalf("returned invalid value for bits %x", math.Float64bits(invalid))
		}
	}
	program := workScript(t, `{"work":steps(8).reduce(i,a,work,steps(64).reduce(j,b,a,b.putFloat(0,0.0)))}`)
	if _, _, err := evaluateScriptDecision(program, nil, nil, nil, &store); err == nil || !strings.Contains(err.Error(), "cost limit") || store != prior {
		t.Fatalf("unmetered float writes or broken atomicity: %v", err)
	}
}
