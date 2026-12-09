package main

import (
	"context"
	"fmt"
	"math"
	"reflect"
	"strings"
	"sync"
	"testing"
)

func TestStrategyDecisionEntryReadsSnapshotAndCommits(t *testing.T) {
	const source = `func result(s snapshot, m memory) memory {
  wall:=s.world.walls[0]
  e:=s.opponents[0]
  grid:=s.world.neighbors
  return memory{heading:s.self.x + e.dirX, count:integer(len(s.scores) + len(s.allies)),
   cell:integer(grid.at(1,0)), wall:wall.w, flag:s.objectives.flags[0].home,
   item:s.pickups[0].kind=="speed", bullet:s.bullets[0].kind=="grenade", score:integer(s.scores[1]),
   previous:m.number("last",-1), seen:m.has("last") && m.flag("flag",false)}
}
func drive(s snapshot, m memory, w workspace) decision {
  r:=result(s,m)
  return decision{fire:r.flag("seen",false),stickX:r.number("heading",0),
      memory:r,work:w.put(0,r.number("score",0))}
}
---
arena.drive(observation,memory,work)`
	p := compileFunctionFixture(t, source)
	scores := [maxTanks]int{0, 9}
	obs := map[string]any{
		"self": map[string]any{"x": .25}, "scores": scores,
		"opponents": []map[string]any{{"dirX": .5}}, "allies": []map[string]any{},
		"world":      map[string]any{"neighbors": [][]int{{1}, {3}}, "walls": []map[string]any{{"w": 12.5}}},
		"objectives": map[string]any{"flags": []map[string]any{{"home": true}}},
		"pickups":    []map[string]any{{"type": "speed"}}, "bullets": &scriptBulletList{inlineBullets: []*sampledScriptBullet{{kind: "grenade"}}},
	}
	mem := map[string]any{"last": int64(3), "flag": true}
	store := emptyStrategyWork.put(0, 14)
	old := store
	in, got, err := evaluateScriptDecision(p, obs, mem, &strategyArena{}, &store)
	want := map[string]any{"heading": .75, "count": int64(maxTanks), "cell": int64(3), "wall": 12.5, "flag": true, "item": true, "bullet": true, "score": int64(9), "previous": 3.0, "seen": true}
	if err != nil || !in.Fire || in.StickX != .75 || !reflect.DeepEqual(got, want) || old.get(0) != 14 || store.get(0) != 9 || len(mem) != 2 {
		t.Fatal(in, got, err)
	}
}

func TestStrategyDecisionEntryBudgetsAndPreview(t *testing.T) {
	const script = `func sample(s snapshot) decision {
   before:=budget.queries()
   c:=traceWall(s.self.x,s.self.y,s.self.x+1,s.self.y,0)
   return decision{fire:before-budget.queries()==1 && budget.fuel()>0 && len(s.projectiles)==s.bulletCount, aimX:c.fraction}
}
---
arena.sample(observation)`
	report, err := previewEliminationStrategy(context.Background(), script)
	if err != nil {
		t.Fatal(err)
	}
	for _, row := range report.Scenarios {
		if row.Error != "" || row.CELCost == nil || *row.CELCost < 30 || row.QueryUnits != 1 || row.Controls["fire"] != true {
			t.Fatal(row)
		}
	}
	// The larger literal is evaluated by the same function meter as its caller.
	// A failed decision must not publish an updated workspace.
	p := compileFunctionFixture(t, `func write(w workspace) decision {
   changed:=w.put(0,8)
   r:=memory{}
   for range 64 {for range 8 {r=memory{x:1}}}
   return decision{work:changed, memory:r}
}
---
arena.write(work)`)
	before := emptyStrategyWork.put(1, 42)
	store := before
	if _, _, err := evaluateScriptDecision(p, nil, nil, &strategyArena{}, &store); err == nil || store != before {
		t.Fatal("unmetered or partial result", err)
	}
}

func TestStrategyDecisionEntryValidatesDynamicShapes(t *testing.T) {
	before := emptyStrategyWork.put(1, 42)
	for _, tc := range []struct {
		term string
		obs  map[string]any
		mem  map[string]any
	}{
		{"s.opponents[0].x", map[string]any{"opponents": []map[string]any{}}, nil},
		{"s.opponents[0.5].x", map[string]any{"opponents": []map[string]any{{"x": 1.0}}}, nil},
		{"s.self.x", map[string]any{"self": true}, nil},
		{"s.self.x", map[string]any{"self": map[string]any{"x": math.NaN()}}, nil},
		{`m.number("x",0)`, nil, map[string]any{"x": true}},
		{"1", nil, map[string]any{"x": []int{1}}},
	} {
		p := compileFunctionFixture(t, "func drive(s snapshot,m memory,w workspace) decision {next:=w.put(1,7);return decision{work:next,stickX:"+tc.term+"}}\n---\narena.drive(observation,memory,work)")
		store := before
		if _, _, err := evaluateScriptDecision(p, tc.obs, tc.mem, &strategyArena{}, &store); err == nil || store != before {
			t.Fatalf("%s escaped rollback: %v", tc.term, err)
		}
	}
	// The inline bullet list may also be supplied as native observation rows.
	// Its declared field types must be checked before the VM consumes them.
	pBadBullet := compileFunctionFixture(t, `func tick(s snapshot) decision {return decision{fire:s.bullets[0].kind == "shell"}}
---
arena.tick(observation)`)
	if _, _, err := evaluateScript(pBadBullet, map[string]any{"bullets": []map[string]any{{"kind": 0}}}, nil, &strategyArena{}); err == nil {
		t.Fatal("accepted a numeric projectile kind")
	}
	for _, body := range []string{
		"return decision{fire:1}", "return decision{fire:true,fire:false}", "return decision{unknown:1}",
		"return decision{memory:memory{a:s.self}}", "return decision{work:m}", "return decision{fire:m.has(s.mode)}",
		"return decision{aimX:s.secret}", "return decision{aimX:s.opponents[true].x}", "return decision{aimX:len(s.self)}",
		`return decision{memory:memory{"":2}}`,
	} {
		if _, err := compileScript("func drive(s snapshot,m memory) decision {" + body + "}\n---\narena.drive(observation,memory)"); err == nil {
			t.Fatalf("accepted %s", body)
		}
	}
	p := compileFunctionFixture(t, "func drive(m memory) decision {return decision{memory:m}}\n---\narena.drive(observation)")
	for _, bad := range []map[string]any{{"nested": map[string]any{}}, {strings.Repeat("x", 25): float64(0)}, {"bad": math.Inf(1)}} {
		if _, _, err := evaluateScript(p, bad, nil, &strategyArena{}); err == nil {
			t.Fatalf("accepted invalid forwarded memory %v", bad)
		}
	}
}

func TestStrategyDecisionEntryMemoryLifecycleAndSharing(t *testing.T) {
	const src = `func drive(s snapshot,m memory,w workspace) decision {
  if s.tick==1 {return decision{}}
  if s.tick==2 {return decision{memory:memory{}}}
  return decision{memory:m,work:w.putFloat(2,s.tick)}
}
---
arena.drive(observation,memory,work)`
	p := compileFunctionFixture(t, src)
	old := map[string]any{"n": uint64(1<<63 + 7)}
	var wg sync.WaitGroup
	for i := range 10 {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			before := emptyStrategyWork.put(0, int64(i+1))
			store := before
			_, out, err := evaluateScriptDecision(p, map[string]any{"tick": i + 1}, old, &strategyArena{}, &store)
			if err != nil {
				t.Error(err)
				return
			}
			if i == 1 {
				if out == nil || len(out) != 0 {
					t.Error("clear memory", out)
				}
			} else if !reflect.DeepEqual(out, old) {
				t.Errorf("memory lost exact uint64: %v", out)
			}
			if i >= 2 && (math.Float64frombits(uint64(store.get(2))) != float64(i+1) || before.get(2) != 0) {
				t.Error("cross-seat work")
			}
			if i < 2 && store != before {
				t.Error("omitted work was changed")
			}
		}(i)
	}
	wg.Wait()
	// The 25th field still fails when hidden behind a dynamic CEL map argument.
	oversized := make(map[string]any, maxScriptMemory+1)
	for i := range maxScriptMemory + 1 {
		oversized[fmt.Sprint(i)] = float64(i)
	}
	if _, _, err := evaluateScript(p, map[string]any{"tick": 3}, oversized, &strategyArena{}); err == nil {
		t.Fatal("accepted oversized memory")
	}
}

func TestStrategyDecisionSeparatesBorrowedMemoryFromSeats(t *testing.T) {
	p := compileFunctionFixture(t, `func echo(m memory) memory {return m}
func drive(m memory) decision {return decision{memory:echo(m)}}
---
arena.drive(observation.row)`)
	row := map[string]any{"n": int64(5)}
	obs := map[string]any{"row": row}
	_, a, err := evaluateScript(p, obs, nil, &strategyArena{})
	if err != nil {
		t.Fatal(err)
	}
	_, b, err := evaluateScript(p, obs, nil, &strategyArena{})
	if err != nil {
		t.Fatal(err)
	}
	row["n"] = int64(7)
	a["private"] = true
	if a["n"] != int64(5) || b["n"] != int64(5) || b["private"] != nil || row["private"] != nil {
		t.Fatal(a, b, row)
	}
}

func TestStrategyDecisionInlineBulletLimitAndExistingFunctionNames(t *testing.T) {
	p := compileFunctionFixture(t, `func drive(s snapshot) decision {
  return decision{memory:memory{count:integer(len(s.bullets)),id:integer(s.bullets[95].id)}}
}
---
arena.drive(observation)`)
	bullets := make([]map[string]any, maxScriptBullets+5)
	for i := range bullets {
		bullets[i] = map[string]any{"id": i}
	}
	_, m, err := evaluateScript(p, map[string]any{"bullets": bullets}, nil, &strategyArena{})
	if err != nil || m["count"] != int64(maxScriptBullets) || m["id"] != int64(maxScriptBullets-1) {
		t.Fatal(m, err)
	}
	// Existing pilot functions named len or integer keep their source meaning.
	p = compileFunctionFixture(t, `func len(x float64) float64{return x+1}
func integer(x float64) float64{return x+0.5}
func drive() decision{return decision{memory:memory{x:integer(len(2))}}}
---
arena.drive()`)
	_, m, err = evaluateScript(p, nil, nil, &strategyArena{})
	if err != nil || m["x"] != 3.5 {
		t.Fatal(m, err)
	}
}
