package main

import (
	"errors"
	"math"
	"strings"
	"testing"

	"cel.dev/cel-go/common/types"
	"cel.dev/cel-go/common/types/ref"
)

func TestStrategyFunctionMeterIncludesSetupAndOnlyExecutedInstructions(t *testing.T) {
	f := strategyFunction{
		registers: 65,
		result:    funcBool,
		code: []strategyFuncInstruction{
			{op: fnBool, dst: 0},
			{op: fnJumpFalse, a: 0, target: 3},
			{op: fnJump, target: 2},
			{op: fnReturn, a: 0},
		},
	}
	budget := 9*functionInstructionsPerCost + 3 // Nine shared setup units and three VM instructions.
	got, err := f.eval(nil, nil, &budget)
	if err != nil || got != types.False || budget != 0 {
		t.Fatalf("value %v, error %v, remaining %d", got, err, budget)
	}
	f.code[0].number = 1 // This takes the other branch into a loop.
	budget = 20
	if _, err := f.eval(nil, nil, &budget); !errors.Is(err, errStrategyFuncBudget) || budget != 0 {
		t.Fatalf("expected metered loop to exhaust budget, got %v/%d", err, budget)
	}
}

func TestStrategyFunctionNumericDomain(t *testing.T) {
	for _, tc := range []struct {
		name string
		ins  strategyFuncInstruction
		args []ref.Val
	}{
		{"overflow", strategyFuncInstruction{op: fnMul, a: 0, b: 1}, []ref.Val{types.Double(math.MaxFloat64), types.Double(2)}},
		{"division", strategyFuncInstruction{op: fnDiv, a: 0, b: 1}, []ref.Val{types.Double(1), types.Double(0)}},
		{"remainder", strategyFuncInstruction{op: fnMod, a: 0, b: 1}, []ref.Val{types.Double(1), types.Double(0)}},
		{"sqrt", strategyFuncInstruction{op: fnSqrt, a: 0}, []ref.Val{types.Double(-1), types.Double(0)}},
		{"nonfinite argument", strategyFuncInstruction{op: fnAdd, a: 0, b: 1}, []ref.Val{types.Double(math.Inf(1)), types.Double(0)}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := strategyFunction{
				params: []strategyFuncType{funcNumber, funcNumber}, result: funcNumber, registers: 2,
				code: []strategyFuncInstruction{tc.ins, {op: fnReturn, a: 0}},
			}
			budget := 30
			if _, err := f.eval(nil, tc.args, &budget); !errors.Is(err, errStrategyFuncNumber) {
				t.Fatalf("expected nonfinite error, got %v", err)
			}
		})
	}
}

func TestStrategyFunctionNumericIntrinsics(t *testing.T) {
	x, y := 2.25, -3.75
	args := []ref.Val{types.Double(x), types.Double(y)}
	for _, tc := range []struct {
		expr string
		want float64
	}{
		{"abs(y)", math.Abs(y)}, {"sqrt(x)", math.Sqrt(x)},
		{"sin(y)", math.Sin(y)}, {"cos(y)", math.Cos(y)}, {"math.exp(y)", math.Exp(y)},
		{"atan2(y, x)", math.Atan2(y, x)}, {"hypot(x, y)", math.Hypot(x, y)},
		{"min(y, x)", math.Min(y, x)}, {"max(y, x)", math.Max(y, x)},
		{"floor(y)", math.Floor(y)}, {"ceil(y)", math.Ceil(y)},
	} {
		t.Run(tc.expr, func(t *testing.T) {
			fns, err := compileStrategyFunctions("func f(x, y float64) float64 { return " + tc.expr + " }")
			if err != nil {
				t.Fatal(err)
			}
			// One register group, one intrinsic and one return.
			budget := functionInstructionsPerCost + 2
			got, err := fns[0].eval(nil, args, &budget)
			if err != nil || got != types.Double(tc.want) || budget != 0 {
				t.Fatalf("got %v, %v, remaining %d; want %v, nil, 0", got, err, budget, tc.want)
			}
		})
	}
}

func TestStrategyFunctionLongEqualityIsMetered(t *testing.T) {
	label := strings.Repeat("a", 1024)
	f := strategyFunction{registers: 3, result: funcBool, code: []strategyFuncInstruction{
		{op: fnString, dst: 0, text: label}, {op: fnString, dst: 1, text: strings.Clone(label)},
		{op: fnStringEq, a: 0, b: 1, dst: 2}, {op: fnReturn, a: 2},
	}}
	const cost = 64*functionInstructionsPerCost + 4 // Setup, long comparison and four instructions.
	budget := cost - 1
	if _, err := f.eval(nil, nil, &budget); !errors.Is(err, errStrategyFuncBudget) {
		t.Fatalf("expected budget exhaustion, got %v", err)
	}
	budget = cost
	v, err := f.eval(nil, nil, &budget)
	if err != nil || v != types.True || budget != 0 {
		t.Fatalf("comparison returned %v, %v, %d left", v, err, budget)
	}
}

func TestStrategyFunctionRejectsInvalidGeometryArguments(t *testing.T) {
	q := frameShotQueries(battle(2))
	for _, tc := range []struct {
		name string
		args []float64
	}{
		{"traceMove", []float64{1, 0, 0, .5}},
		{"traceMove", []float64{1, 0, 0, 31}},
		{"traceMove", []float64{1, 0, 2, 1}},
		{"shotMuzzle", []float64{0, 0}},
		{"shotSegment", []float64{1, 1, 0, 0, 1}},
		{"traceWall", []float64{1, 1, 3, 3, 18.1}},
		{"bulletAt", []float64{.5}},
		{"bulletAt", []float64{0x1p63}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ins := strategyFuncInstruction{text: tc.name}
			var regs []strategyFuncValue
			for i, arg := range tc.args {
				ins.args = append(ins.args, i)
				regs = append(regs, strategyFuncValue{number: arg})
			}
			a := &strategyArena{queries: q, remaining: strategyQueryBudget}
			if _, err := ins.call(a, regs); err == nil {
				t.Fatal("invalid public geometry input accepted")
			}
			if a.remaining != strategyQueryBudget-strategyFuncSignatures[tc.name].points {
				t.Fatalf("%d points left after attempted call", a.remaining)
			}
			a.remaining = 0
			if _, err := ins.call(a, regs); err == nil || !a.exhausted {
				t.Fatal("expected exhaustion before query dispatch")
			}
		})
	}
}

func TestStrategyFunctionRecordsCoverPublicQueryFields(t *testing.T) {
	g := battle(2)
	g.Bullets = append(g.Bullets, &Bullet{ID: 7, Owner: 1, Kind: "rapid", X: 42, Y: 64, R: 4, Life: 2})
	var frame strategyFrame
	frame.sample(g)
	q := &gameStrategyQueries{game: g, terrain: &frame.terrain, frame: &frame, tank: *g.Tanks[0]}
	records := map[strategyFuncType]map[string]any{
		funcMuzzle:  q.shotMuzzle(1, 0),
		funcSegment: q.shotSegment(42, 64, 1, 0, 10),
		funcMove:    q.traceMove(1, 0, 1, 4),
		funcWall:    q.traceWall(42, 64, 99, 64, 1),
		funcBullet:  q.bulletAt(0),
	}
	for recordType, row := range records {
		if len(row) != len(strategyFuncFields[recordType]) {
			t.Fatalf("native function record %d disagrees with public fields: %v", recordType, row)
		}
		for name, value := range row {
			var want strategyFuncType
			switch value.(type) {
			case float64, int:
				want = funcNumber
			case bool:
				want = funcBool
			case string:
				want = funcString
			default:
				t.Fatalf("unexpected query field %s of type %T", name, value)
			}
			if got := strategyFuncFieldType(recordType, name); got != want {
				t.Fatalf("native function field %d.%s type %d, want %d", recordType, name, got, want)
			}
		}
	}
}

func TestStrategyFunctionFloatingRemainderCost(t *testing.T) {
	f := strategyFunction{registers: 2, params: []strategyFuncType{funcNumber, funcNumber}, result: funcNumber,
		code: []strategyFuncInstruction{{op: fnMod, dst: 0, a: 0, b: 1}, {op: fnReturn, a: 0}}}
	left, right := math.MaxFloat64, 3*math.SmallestNonzeroFloat64
	args := []ref.Val{types.Double(left), types.Double(right)}
	budget := 80
	if _, err := f.eval(nil, args, &budget); !errors.Is(err, errStrategyFuncBudget) {
		t.Fatalf("expected exhaustion on wide-exponent remainder, got %v", err)
	}
	budget = scriptCostLimit * functionInstructionsPerCost
	got, err := f.eval(nil, args, &budget)
	if err != nil || got != types.Double(math.Mod(left, right)) {
		t.Fatalf("remainder returned %v, %v", got, err)
	}
}

func TestStrategyFunctionNestedCallSharesBothBudgets(t *testing.T) {
	query := strategyFunction{registers: 2, params: []strategyFuncType{funcNumber}, result: funcNumber,
		code: []strategyFuncInstruction{
			{op: fnCall, dst: 1, text: "shotMuzzle", args: []int{0, 0}},
			{op: fnField, a: 1, dst: 0, text: "remaining"},
			{op: fnReturn, a: 0},
		}}
	caller := strategyFunction{registers: 2, params: []strategyFuncType{funcNumber}, result: funcNumber,
		code: []strategyFuncInstruction{
			{op: fnUserCall, dst: 1, args: []int{0}, callee: &query},
			{op: fnUserCall, dst: 1, args: []int{0}, callee: &query},
			{op: fnReturn, a: 1},
		}}
	a := &strategyArena{queries: frameShotQueries(battle(2)), remaining: 2 * projectileQueryPoints}
	const cost = 3*functionInstructionsPerCost + 9 // Three setups and nine instructions.
	budget := cost
	args := []ref.Val{types.Double(1)}
	_, err := caller.eval(a, args, &budget)
	if err != nil || budget != 0 || a.remaining != 0 || a.exhausted {
		t.Fatalf("two calls got %v, %d execution units, %d query points", err, budget, a.remaining)
	}
	a.remaining, budget = projectileQueryPoints, cost
	if _, err := caller.eval(a, args, &budget); err == nil || !a.exhausted {
		t.Fatalf("expected shared query exhaustion, got %v", err)
	}
	a.exhausted, a.remaining, budget = false, 2*projectileQueryPoints, cost-1
	if _, err := caller.eval(a, args, &budget); !errors.Is(err, errStrategyFuncBudget) || a.exhausted {
		t.Fatalf("expected shared instruction exhaustion, got %v, query error %v", err, a.exhausted)
	}
}
