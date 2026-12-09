package main

import (
	"fmt"
	"math"
	"reflect"
	"sort"
	"strings"
	"testing"

	"cel.dev/cel-go/common/types"
	"cel.dev/cel-go/common/types/traits"
)

// Exposes exactly the same answers through the map-returning query contract.
type mapRecordQueries struct{ strategyQueries }

func TestStrategyFunctionQueryRecordsMatchMaps(t *testing.T) {
	g := battle(2)
	q := frameShotQueries(g)
	q.frame = &strategyFrame{scriptBulletList: &scriptBulletList{bullets: []sampledScriptBullet{{id: 12, owner: 2, target: 4, bounces: 3, kind: "grenade", x: 71.25, y: 73.5, vx: -4.5, vy: 11, life: 1.7, radius: 2, rangeLeft: 232, seekDelay: .75, age: .12, remote: true}}}}
	for _, row := range []struct {
		kind        strategyFuncType
		declaration string
	}{
		{funcBullet, "v:=bulletAt(0)"},
		{funcWall, "v:=traceWall(50,100,1,100,17.5)"},
	} {
		var fields []string
		for field := range strategyFuncFields[row.kind] {
			fields = append(fields, field)
		}
		sort.Strings(fields)
		var functions, outputs []string
		for _, field := range fields {
			read := "v." + field
			result := "float64"
			switch strategyFuncFields[row.kind][field] {
			case funcString:
				read += ` == "grenade"`
				result = "bool"
			case funcBool:
				result = "bool"
			}
			functions = append(functions, fmt.Sprintf("func get_%s() %s { %s; return %s }", field, result, row.declaration, read))
			outputs = append(outputs, fmt.Sprintf("%q: arena.get_%s()", field, field))
		}
		p := compileFunctionFixture(t, strings.Join(functions, "\n")+"\n---\n"+`{"memory":{`+strings.Join(outputs, ",")+`}}`)
		var baseline map[string]any
		for i, queries := range []strategyQueries{mapRecordQueries{q}, q} {
			a := &strategyArena{queries: queries, remaining: strategyQueryBudget}
			_, got, err := evaluateScript(p, nil, nil, a)
			if err != nil || a.remaining != strategyQueryBudget-len(fields) || a.records != nil {
				t.Fatalf("query cost/lifetime mismatch: %d %v", a.remaining, err)
			}
			if i == 0 {
				baseline = got
			} else if !reflect.DeepEqual(got, baseline) {
				t.Fatalf("kind %d got %v, want %v", row.kind, got, baseline)
			}
		}
	}
}

func TestStrategyFunctionWallRecordSurvivesNestedQueriesAndError(t *testing.T) {
	const source = `func later() float64 { return traceWall(50,100,200,100,0).fraction }
func retained() float64 {
 first:=traceWall(50,100,1,100,0)
 again:=first
 for range 64 {
    if later() < 0 { return -1 }
 }
 return again.x + first.normalX
}
---
{"aimX":arena.retained()}`
	p := compileFunctionFixture(t, source)
	a := &strategyArena{queries: frameShotQueries(battle(2)), remaining: 1}
	if _, _, err := evaluateScript(p, nil, nil, a); err == nil || a.records != nil {
		t.Fatalf("expected exhausted query with released scratch: %v", err)
	}
	a.remaining, a.exhausted = strategyQueryBudget, false
	raw, _, err := p.Eval(map[string]any{"arena": a})
	if err != nil || a.records != nil || a.remaining != strategyQueryBudget-65 {
		t.Fatalf("retained record failed: %v", err)
	}
	// The left wall ends at x=4 and its inward-facing normal has x=1.
	got := raw.(traits.Mapper).Get(types.String("aimX"))
	if math.Abs(float64(got.(types.Double))-5) > 1e-9 {
		t.Fatalf("retained contact changed: %v", got)
	}
}

func BenchmarkStrategyFunctionWallRecords(b *testing.B) {
	g := newGame(372)
	g.startMatch(testPlayers(2))
	q := frameShotQueries(g)
	const src = `func sample(x float64) float64 {
  total:=0
  for i:=range 48 {
   s:=traceWall(x+i,72,128+i,85,4)
   total=total+s.fraction+s.normalX+s.x*0.01
  }
  return total
 }
 ---
 {"memory":{"sum":arena.sample(68.0)}}`
	p, err := compileScript(src)
	if err != nil {
		b.Fatal(err)
	}
	// The native control performs exactly the same sweeps and scalar additions.
	// Check its checksum against the VM before measuring either path.
	native := func() float64 {
		total := 0.0
		for i := 0; i < 48; i++ {
			offset := float64(i)
			wall, _ := q.measureWall(68+offset, 72, 128+offset, 85, 4)
			total = total + wall.contact.T + wall.contact.NX + wall.x*0.01
		}
		return total
	}
	want := native()
	_, mem, err := evaluateScript(p, nil, nil, &strategyArena{queries: q, remaining: strategyQueryBudget})
	if err != nil || mem["sum"] != want {
		b.Fatalf("different checksums: VM %v (%v), Go %v", mem, err, want)
	}
	b.Run("go", func(b *testing.B) {
		b.ReportAllocs()
		for b.Loop() {
			native()
		}
	})
	for _, run := range []struct {
		name string
		q    strategyQueries
	}{{"direct", q}, {"mapContract", mapRecordQueries{q}}} {
		b.Run(run.name, func(b *testing.B) {
			a := &strategyArena{queries: run.q}
			vars := map[string]any{"arena": a}
			b.ReportAllocs()
			for b.Loop() {
				a.remaining = strategyQueryBudget
				if _, _, err := p.Eval(vars); err != nil {
					b.Fatal(err)
				}
			}
		})
	}
}
