package main

import (
	"context"
	"errors"
	"fmt"

	"cel.dev/cel-go/cel"
	"cel.dev/cel-go/common/types"
	"cel.dev/cel-go/common/types/ref"
	"cel.dev/cel-go/interpreter"
)

// Numeric VM instructions are cheaper than CEL dispatch. Both draw on the
// same decision meter; each outer call rounds its charge up and costs one unit.
const functionInstructionsPerCost = 8

func reservedPlannerName(name string) bool {
	switch name {
	case "route", "traceShot", "aim", "avoid", "objective", "pickup":
		return true
	}
	return false
}

func strategyFunctionEnvironment(env *cel.Env, functions []*strategyFunction) (*cel.Env, cel.ProgramOption, error) {
	existing := env.Functions()
	reserved := make(map[string]bool)
	for _, macro := range env.Macros() {
		reserved[macro.Function()] = true
	}
	declarations := make([]cel.EnvOption, 0, len(functions))
	costs := make([]interpreter.CostTrackerOption, 0, len(functions))
	for _, f := range functions {
		if reservedPlannerName(f.name) || existing[f.name] != nil || reserved[f.name] || f.name == "in" || f.name == "null" {
			return nil, nil, fmt.Errorf("策略函数名称 %q 已保留。", f.name)
		}
		reserved[f.name] = true
		params := []*cel.Type{strategyArenaType}
		for _, t := range f.params {
			params = append(params, functionCELType(t))
		}
		id := "boji_authored_" + f.name
		declarations = append(declarations, cel.Function(f.name, cel.MemberOverload(id, params, functionCELType(f.result),
			cel.FunctionBinding(f.callFromCEL))))
		costs = append(costs, interpreter.OverloadCostTracker(id, measuredStrategyFunctionCost))
	}
	extended, err := env.Extend(declarations...)
	return extended, cel.CostTrackerOptions(costs...), err
}

func functionCELType(t strategyFuncType) *cel.Type {
	switch t {
	case funcSnapshot, funcMemory:
		return cel.MapType(cel.StringType, cel.DynType)
	case funcDecision:
		return strategyDecisionType
	case funcBool:
		return cel.BoolType
	case funcString:
		return cel.StringType
	case funcWorkspace:
		return strategyWorkType
	case funcIntGrid:
		return cel.ListType(cel.ListType(cel.IntType))
	}
	return cel.DoubleType
}

func (f *strategyFunction) callFromCEL(args ...ref.Val) ref.Val {
	arena, ok := args[0].(*strategyArena)
	if !ok || arena == nil || arena.functionMeter == nil {
		return types.NewErr("策略函数只在决策中可用。")
	}
	if arena.lastFunctionCost != 0 {
		return types.NewErr("策略函数的计算量尚未结算。")
	}
	// Reserve one unit for the call. Native loops must stop even when only a
	// few instructions remain after evaluating earlier CEL expressions.
	available := scriptCostLimit - int(*arena.functionMeter.ActualCost()) - 1
	fuel := max(0, available) * functionInstructionsPerCost
	left := fuel
	result, err := f.eval(arena, args[1:], &left)
	arena.lastFunctionCost = uint64(1 + (fuel-left+functionInstructionsPerCost-1)/functionInstructionsPerCost)
	if errors.Is(err, errStrategyFuncBudget) {
		// Exceed the shared CEL limit even if an enclosing CEL operator could
		// otherwise discard this error when combining boolean expressions.
		arena.lastFunctionCost = uint64(max(1, available+2))
	}
	if err != nil {
		return types.WrapErr(err)
	}
	return result
}

func measuredStrategyFunctionCost(args []ref.Val, _ ref.Val) *uint64 {
	cost := uint64(1)
	if len(args) > 0 {
		if arena, ok := args[0].(*strategyArena); ok && arena != nil {
			cost = max(cost, arena.lastFunctionCost)
			arena.lastFunctionCost = 0
		}
	}
	return &cost
}

// CEL exposes the live cost through EvalDetails. Evaluate a zero-cost literal
// once on the same execution frame to obtain the meter before the entry runs.
// Both programs use the same overload cost table; CEL shares the tracker for
// the lifetime of the frame. Ordinary CEL strategies need no extra frame setup.
type strategyFunctionProgram struct {
	cel.Program
	meter cel.Program
}

func newStrategyFunctionProgram(env *cel.Env, program cel.Program, options []cel.ProgramOption) (cel.Program, error) {
	literal, issues := env.Compile("true")
	if issues.Err() != nil {
		return nil, issues.Err()
	}
	meter, err := env.Program(literal, options...)
	if err != nil {
		return nil, err
	}
	return &strategyFunctionProgram{Program: program, meter: meter}, nil
}

func (p *strategyFunctionProgram) evaluate(ctx context.Context, vars any) (ref.Val, *cel.EvalDetails, error) {
	frame, err := interpreter.NewExecutionFrame(vars)
	if err != nil {
		return nil, nil, err
	}
	defer frame.Close()
	if ctx != nil {
		if err := ctx.Err(); err != nil {
			return nil, nil, err
		}
		if err := frame.SetContext(ctx, 100); err != nil {
			return nil, nil, err
		}
	}
	raw, _ := frame.ResolveName("arena")
	arena, _ := raw.(*strategyArena)
	if arena == nil {
		return nil, nil, errors.New("策略函数需要本次决策的战场上下文。")
	}
	_, meter, err := p.meter.Eval(frame)
	if err != nil {
		return nil, meter, err
	}
	arena.functionMeter = meter
	defer func() {
		arena.releaseRecords()
		arena.functionMeter = nil
		arena.lastFunctionCost = 0
	}()
	out, details, err := p.Program.Eval(frame)
	if err == nil && arena.lastFunctionCost != 0 {
		return nil, details, errors.New("策略函数的计算量尚未结算。")
	}
	return out, details, err
}

func (p *strategyFunctionProgram) Eval(vars any) (ref.Val, *cel.EvalDetails, error) {
	return p.evaluate(nil, vars)
}

func (p *strategyFunctionProgram) ContextEval(ctx context.Context, vars any) (ref.Val, *cel.EvalDetails, error) {
	if ctx == nil {
		return nil, nil, errors.New("需要执行上下文。")
	}
	return p.evaluate(ctx, vars)
}

// BOJI has only synchronous CEL functions; the asynchronous entry performs
// the very same metered decision on its own frame.
func (p *strategyFunctionProgram) ConcurrentEval(ctx context.Context, vars any) <-chan cel.EvalResult {
	results := make(chan cel.EvalResult, 1)
	go func() {
		defer close(results)
		v, d, err := p.ContextEval(ctx, vars)
		results <- cel.EvalResult{Val: v, EvalDetails: d, Err: err}
	}()
	return results
}
