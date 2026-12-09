package main

import (
	"context"
	"fmt"
	"strings"
	"sync"
	"testing"

	"cel.dev/cel-go/cel"
)

// An asymmetric two-wall fixture checks that both programs carry the first
// contact into the next query, including position, direction and distance.
const functionTraceFixture = `func contact(dx, dy, id float64) bool {
	m := shotMuzzle(dx, dy)
	a := shotSegment(m.x, m.y, m.dirX, m.dirY, m.remaining)
	b := shotSegment(a.x+a.normalX*a.push, a.y+a.normalY*a.push, -m.dirX, m.dirY, a.remaining)
	c := shotSegment(b.x+b.normalX*b.push, b.y+b.normalY*b.push, -m.dirX, -m.dirY, b.remaining)
	return m.kind == "flight" && a.kind == "wall" && a.normalX != 0 &&
		b.kind == "wall" && b.normalY != 0 && c.kind == "tank" && c.tankId == id
}
---
{"fire": arena.contact(-82.5,-197.0,double(observation.self.id))}`

const expressionTraceFixture = `cel.bind(m, arena.shotMuzzle(-82.5,-197.0),
	cel.bind(a, arena.shotSegment(m.x,m.y,m.dirX,m.dirY,m.remaining),
	cel.bind(b, arena.shotSegment(a.x+a.normalX*a.push, a.y+a.normalY*a.push,
		-m.dirX, m.dirY, a.remaining),
	cel.bind(c, arena.shotSegment(b.x+b.normalX*b.push, b.y+b.normalY*b.push,
		-m.dirX, -m.dirY, b.remaining),
	{"fire": m.kind == "flight" && a.kind == "wall" && a.normalX != 0.0
		&& b.kind == "wall" && b.normalY != 0.0 && c.kind == "tank" && int(c.tankId) == observation.self.id}))))`

func compileFunctionFixture(t testing.TB, source string) cel.Program {
	t.Helper()
	p, err := compileScript(source)
	if err != nil {
		t.Fatal(err)
	}
	return p
}

func TestStrategyFunctionTraceUsesTheSameContactsAndPoints(t *testing.T) {
	q := frameShotQueries(battle(2))
	obs := map[string]any{"self": map[string]any{"id": 0}}
	for _, src := range []string{functionTraceFixture, expressionTraceFixture} {
		p := compileFunctionFixture(t, src)
		const required = 4 * projectileQueryPoints
		for _, units := range []int{required, required - 1} {
			a := &strategyArena{queries: q, remaining: units}
			in, _, err := evaluateScript(p, obs, nil, a)
			if units == required && (err != nil || !in.Fire || a.remaining != 0) {
				t.Fatalf("two-wall contact %+v %v, remaining %d", in, err, a.remaining)
			}
			if units < required && (err == nil || !a.exhausted) {
				t.Fatalf("fourth query not metered: %v %+v", err, a)
			}
		}
	}
}

// The author chooses the continuation rule, not the server. Applying a limit
// of two segments stops at the second wall; one more reveals the returning shot.
func TestStrategyFunctionAuthorControlsTrajectoryAndStop(t *testing.T) {
	const source = `func reflected(value, normal float64) float64 {
		if normal != 0 { return -value }
		return value
	}
	func target(dx, dy, limit float64) float64 {
		m := shotMuzzle(dx,dy)
		if m.kind != "flight" { return m.tankId }
		x := m.x; y := m.y; vx := m.dirX; vy := m.dirY; left := m.remaining
		for i := range 8 {
			if i >= limit || left <= 0 { break }
			s := shotSegment(x,y,vx,vy,left)
			if s.kind != "wall" { return s.tankId }
			x = s.x+s.normalX*s.push; y = s.y+s.normalY*s.push
			vx = reflected(vx,s.normalX); vy = reflected(vy,s.normalY); left = s.remaining
		}
		return -1
	}
---
{"memory":{"id":arena.target(-82.5,-197.0,double(observation.limit))}}`
	p := compileFunctionFixture(t, source)
	for _, tc := range []struct{ limit, used, id int }{{0, 1, -1}, {2, 3, -1}, {3, 4, 0}, {8, 4, 0}} {
		a := &strategyArena{queries: frameShotQueries(battle(2)), remaining: strategyQueryBudget}
		_, m, err := evaluateScript(p, map[string]any{"limit": tc.limit}, nil, a)
		if err != nil || m["id"] != float64(tc.id) || strategyQueryBudget-a.remaining != tc.used*projectileQueryPoints {
			t.Errorf("limit %d, id %v, points %d, err %v", tc.limit, m["id"], strategyQueryBudget-a.remaining, err)
		}
	}
}

func TestStrategyFunctionSharesCELAndGeometryBudgets(t *testing.T) {
	const source = `func burn(n float64) float64 {
	v := 0
	for i := range 64 {
		if i >= n { break }
		v = v+i
	}
	return v
}
---
`
	eval := func(body string, points int) (int, error) {
		p := compileFunctionFixture(t, source+body)
		a := &strategyArena{remaining: points, queries: frameShotQueries(battle(2))}
		_, d, err := p.Eval(map[string]any{"arena": a})
		if d == nil || d.ActualCost() == nil {
			t.Fatal("missing actual cost")
		}
		return int(*d.ActualCost()), err
	}
	short, err := eval(`{"aimX":arena.burn(0.0)}`, 24)
	if err != nil {
		t.Fatal(err)
	}
	long, err := eval(`{"aimX":arena.burn(64.0)}`, 24)
	if err != nil || long-short < 64 {
		t.Fatalf("short=%d long=%d err=%v", short, long, err)
	}
	combined, err := eval(`{"aimX":arena.burn(arena.burn(64.0))}`, 24)
	parallel, parallelErr := eval(`{"aimX": arena.burn(64.0)+arena.burn(64.0)}`, 24)
	if err != nil || parallelErr != nil || combined < parallel-8 || combined > parallel+8 {
		t.Fatalf("nested calls not both charged: %d and %d, %v", long, combined, err)
	}

	// Distinguish a single shared meter from independent allowances. Both halves succeed separately and their combination fails.
	celPart := `steps(64).reduce(i,s,0.0,s+steps(8).reduce(j,a,0.0,a+double(j)))`
	cost, err := eval(`{"aimX":`+celPart+`}`, 24)
	if err != nil || cost <= long {
		t.Fatalf("CEL half %d, %v", cost, err)
	}
	perCall := parallel - long // Remove the output map cost paid only once.
	calls := (scriptCostLimit-cost)/perCall + 2
	nativePart := fmt.Sprintf("steps(%d).reduce(i, total, 0.0, total + arena.burn(64.0))", calls)
	if cost, err := eval(`{"aimX":`+nativePart+`}`, 24); err != nil || cost >= scriptCostLimit {
		t.Fatalf("function half %d, %v", cost, err)
	}
	for _, expr := range []string{celPart + "+" + nativePart, nativePart + "+" + celPart} {
		if cost, err := eval(`{"aimX":`+expr+`}`, 24); err == nil || cost <= scriptCostLimit {
			t.Fatalf("combined work accepted or undercounted: cost=%d, err=%v", cost, err)
		}
	}

	// Errors in a boolean operand may normally be absorbed by CEL. A budget
	// exhaustion must still abort the decision, including inside comprehensions.
	masked := `{"fire": steps(64).all(i, steps(2).all(j, arena.burn(64.0)>0.0)) || true}`
	if n, err := eval(masked, 24); err == nil || n <= scriptCostLimit {
		t.Fatalf("lost budget exhaustion in a fold: cost=%d err=%v", n, err)
	}

	geom := compileFunctionFixture(t, `func hit() bool { return traceWall(1,1,10,10,0).hit }
---
{"fire": arena.hit() == arena.traceWall(1.0,1.0,10.0,10.0,0.0).hit}`)
	a := &strategyArena{remaining: 1, queries: frameShotQueries(battle(2))}
	if _, _, err := evaluateScript(geom, nil, nil, a); err == nil || !a.exhausted {
		t.Fatalf("pending geometry after a function call: %v %+v", err, a)
	}
}

func TestStrategyFunctionsHaveIsolatedScopesAndSourceLocations(t *testing.T) {
	const helper = "func identity(x float64) float64 { return x }\n---\n"
	compileFunctionFixture(t, "\uFEFF"+helper+`{"aimX":arena.identity(1.0)}`)
	compileFunctionFixture(t, strings.ReplaceAll(helper+"{\"aimX\": arena.identity(2.0)}", "\n", "\r\n"))
	for _, tc := range []struct{ source, want string }{
		{helper + `{"fire": arena.aim(0,true,1.0).clear}`, "停用"},
		{"func avoid() bool { return true }\n---\n{}", "已保留"},
		{"func in() bool { return true }\n---\n{}", "已保留"},
		{"func null() bool { return true }\n---\n{}", "已保留"},
		{helper + `{"fire": missing}`, "第 3 行"},
		{`{"aimX": arena.identity(2.0)}`, "identity"},
	} {
		if _, err := compileScript(tc.source); err == nil || !strings.Contains(err.Error(), tc.want) {
			t.Errorf("got %v; expected %q", err, tc.want)
		}
	}
	header, _, splitErr := splitStrategyFunctions("\n// multiline literal\n{\"fire\": '''first\n---\nlast''' == ''}")
	if header != "" || splitErr != nil {
		t.Fatal("a CEL literal was parsed as a function header")
	}
	// Balanced CEL addition plus a function block must share the static cap.
	var sum func(int) string
	sum = func(n int) string {
		if n == 1 {
			return "1"
		}
		return "(" + sum(n/2) + "+" + sum(n-n/2) + ")"
	}
	expr := `{"aimX":` + sum(maxScriptNodes/2-16) + `}`
	compileFunctionFixture(t, expr)
	many := "func count() float64 { x:=0;" + strings.Repeat("x=x+1;", 14) + "return x }\n---\n" + expr
	if _, err := compileScript(many); err == nil || !strings.Contains(err.Error(), fmt.Sprint(maxScriptNodes)) {
		t.Fatalf("combined static limit did not apply: %v", err)
	}
}

func TestStrategyFunctionProgramSharedAcrossSeats(t *testing.T) {
	p := compileFunctionFixture(t, `func sum(n float64) float64 { v:=0; for i:=range 8 { v=v+n };return v }
---
{"memory":{"total":arena.sum(double(observation.value))}}`)
	var wg sync.WaitGroup
	for seat := range 8 {
		wg.Go(func() {
			for range 8 {
				a := &strategyArena{}
				vars := map[string]any{"arena": a, "observation": map[string]any{"value": seat}}
				out, d, err := p.ContextEval(context.Background(), vars)
				if err != nil || out == nil || *d.ActualCost() == 0 {
					t.Errorf("seat %d, %v %v", seat, out, err)
					return
				}
				_, m, err := evaluateScript(p, vars["observation"].(map[string]any), nil, a)
				if err != nil || m["total"] != float64(seat*8) || a.functionMeter != nil {
					t.Errorf("seat %d: %+v %v", seat, m, err)
					return
				}
			}
		})
	}
	wg.Wait()
}

func BenchmarkStrategyFunctionTrace(b *testing.B) {
	q := frameShotQueries(battle(2))
	obs := map[string]any{"self": map[string]any{"id": 0}}
	for _, tc := range []struct{ name, source string }{{"CEL", expressionTraceFixture}, {"Function", functionTraceFixture}} {
		b.Run(tc.name, func(b *testing.B) {
			p := compileFunctionFixture(b, tc.source)
			b.ReportAllocs()
			for b.Loop() {
				a := &strategyArena{queries: q, remaining: strategyQueryBudget}
				in, _, err := evaluateScript(p, obs, nil, a)
				if err != nil || !in.Fire || a.remaining != strategyQueryBudget-4*projectileQueryPoints {
					b.Fatal(in, err, a.remaining)
				}
			}
		})
	}
}

func TestStrategyBudgetReadingsShareTheLiveDecision(t *testing.T) {
	const source = `func fuel() float64 { return budget.fuel() }
func probe() float64 {
 start := budget.fuel()
 first := budget.queries()
 sweep := traceWall(1,1,10,10,18)
 if !sweep.hit && budget.queries() == first-1 && fuel() < start { return first }
 return -1
}
---
{"memory":{"before":arena.probe(), "later":arena.probe()}}
`
	p := compileFunctionFixture(t, source)
	for _, limit := range []int{2, 7} {
		a := &strategyArena{queries: &gameStrategyQueries{terrain: &Game{World: World{Width: 100, Height: 100}}}, remaining: limit}
		_, m, err := evaluateScript(p, nil, nil, a)
		if err != nil || a.remaining != limit-2 || m["before"] != float64(limit) || m["later"] != float64(limit-1) {
			t.Fatalf("decision with %d query points: memory %v, remaining %d, err %v", limit, m, a.remaining, err)
		}
	}
	for _, expr := range []string{"budget.fuel(1)", "budget.queries(1)", "budget.reset()", "foreign.fuel()"} {
		if _, err := compileScript("func probe() float64 {return " + expr + "}\n---\n{}"); err == nil {
			t.Fatalf("invalid budget query %s", expr)
		}
	}
}

func TestStrategyFunctionStringParametersAndResults(t *testing.T) {
	const library = `func echo(value string) string {return value}
func projectile(s snapshot) string {return echo(s.projectiles[0].kind)}
func wanted(kind, mode string) bool {return echo(kind)=="grenade" && mode=="ctf"}
func contact(kind string) string {hit:=weaponSegment(kind,0,90,210,200,0,1); return hit.kind}
func drive(s snapshot) decision {return decision{fire:wanted(projectile(s),s.mode) && echo(s.self.power)=="" && contact(projectile(s))=="tank"}}
---
`
	g := battle(2)
	g.Rules.Mode = "ctf"
	g.Bullets = []*Bullet{{Kind: "grenade", Owner: 1, Life: 1}}
	for _, entry := range []string{
		`arena.drive(observation)`,
		`{"fire":arena.projectile(observation)=="grenade" && arena.wanted(observation.bullets[0].kind, arena.echo(observation.mode)) && arena.echo(observation.self.power)=="" && arena.contact(arena.projectile(observation))=="tank"}`,
	} {
		p := compileFunctionFixture(t, library+entry)
		in, err := newStrategyDriver(p).controls(g, &strategyFrame{}, 0, 1)
		if err != nil || !in.Fire {
			t.Fatalf("%s: %+v, %v", entry, in, err)
		}
	}
	for _, invalid := range []string{
		library + `{"memory":{"value":arena.echo("x")}}`,
		"func echo(x string) string {return x}\nfunc drive() decision {return decision{memory:memory{value:echo(\"x\")}}}\n---\narena.drive()",
		library + `{"fire":arena.echo(false)=="x"}`,
	} {
		if _, err := compileScript(invalid); err == nil {
			t.Fatalf("accepted %s", invalid)
		}
	}
	dynamic := compileFunctionFixture(t, library+`{"fire":arena.echo(observation.self.id)=="0"}`)
	if _, err := newStrategyDriver(dynamic).controls(g, &strategyFrame{}, 0, 1); err == nil {
		t.Fatal("accepted non-string dynamic argument")
	}
}

func TestStrategyFunctionStringArgumentsUseExistingComparisonCost(t *testing.T) {
	p := compileFunctionFixture(t, `func same(a,b string) bool {return a==b}
---
{"fire":arena.same(observation.a,observation.b)}`)
	cost := func(n int) uint64 {
		t.Helper()
		a := strings.Repeat("x", n)
		_, details, err := p.Eval(map[string]any{"observation": map[string]any{"a": a, "b": strings.Clone(a)}, "arena": &strategyArena{}})
		if err != nil || details == nil || details.ActualCost() == nil {
			t.Fatal(err)
		}
		return *details.ActualCost()
	}
	if extra := cost(1024) - cost(16); extra != 63 {
		t.Fatalf("long comparison cost %d extra units, want 63", extra)
	}
}
