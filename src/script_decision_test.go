package main

import (
	"cel.dev/cel-go/common/types"
	"math"
	"reflect"
	"testing"

	"cel.dev/cel-go/cel"
	"cel.dev/cel-go/common/types/ref"
)

// Supply a fixed program output so decoding can also be tested independently.
type fixedDecisionResult struct {
	cel.Program
	result ref.Val
}

func (p fixedDecisionResult) Eval(any) (ref.Val, *cel.EvalDetails, error) {
	return p.result, nil, nil
}

func TestScriptDecisionCELAndNativeMapResults(t *testing.T) {
	newWork := emptyStrategyWork.put(3, 42)
	for _, tc := range []struct {
		name   string
		fields func(map[string]ref.Val) ref.Val
	}{
		{"literal", func(fields map[string]ref.Val) ref.Val {
			values := make(map[ref.Val]ref.Val, len(fields))
			for key, value := range fields {
				values[types.String(key)] = value
			}
			return types.NewRefValMap(strategyValueAdapter{}, values)
		}},
		{"native", func(fields map[string]ref.Val) ref.Val {
			values := make(map[string]any, len(fields))
			for key, value := range fields {
				values[key] = value
			}
			return types.NewStringInterfaceMap(strategyValueAdapter{}, values)
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			run := func(stored **strategyWork, value ref.Val) (Input, map[string]any, error) {
				result := tc.fields(map[string]ref.Val{
					"work": newWork, "fire": types.True, "aimX": types.Int(2),
					"memory": tc.fields(map[string]ref.Val{"turn": value, "ready": types.False}),
				})
				return evaluateScriptDecision(fixedDecisionResult{result: result}, nil, map[string]any{"stale": true}, nil, stored)
			}
			stored := emptyStrategyWork
			input, memory, err := run(&stored, types.Uint(17))
			if err != nil || !input.Fire || input.AimX != 1 || stored != newWork ||
				!reflect.DeepEqual(memory, map[string]any{"turn": uint64(17), "ready": false}) {
				t.Fatalf("input=%+v memory=%v work=%p err=%v", input, memory, stored, err)
			}
			stored = emptyStrategyWork
			_, _, err = run(&stored, types.Double(math.NaN()))
			if err == nil || stored != emptyStrategyWork {
				t.Fatalf("invalid memory committed: work=%p err=%v", stored, err)
			}
		})
	}
}

func TestScriptObservationLookupPreservesCELCost(t *testing.T) {
	p, err := compileScript(`{"forward": has(observation.self.x) && observation.self["x"] > 0 && !has(observation.missing), "fire": size(observation.self) == 2}`)
	if err != nil {
		t.Fatal(err)
	}
	fields := map[string]any{"x": 12, "y": 24}
	adapter := strategyValueAdapter{}
	reference := types.NewStringInterfaceMap(adapter, map[string]any{"self": types.NewStringInterfaceMap(adapter, fields)})
	current := adapter.NativeToValue(map[string]any{"self": fields})
	want, refDetails, err := p.Eval(map[string]any{"observation": reference})
	if err != nil {
		t.Fatal(err)
	}
	got, details, err := p.Eval(map[string]any{"observation": current})
	if err != nil || got.Equal(want) != types.True || *details.ActualCost() != *refDetails.ActualCost() {
		t.Fatalf("got %v (%v), want %v (%v), err=%v", got, details, want, refDetails, err)
	}
}

func BenchmarkScriptDecisionMap(b *testing.B) {
	program, err := compileScript(`{
		"fire": observation.self.ammo > 0, "forward": observation.self.x < observation.target.x,
		"aimX": observation.target.x - observation.self.x, "aimY": observation.target.y - observation.self.y,
		"memory": {"x": observation.self.x, "y": observation.self.y, "angle": observation.self.angle,
			"tx": observation.target.x, "ty": observation.target.y, "ready": observation.self.ammo > 0}}`)
	if err != nil {
		b.Fatal(err)
	}
	observation := map[string]any{
		"self":   map[string]any{"x": 1.0, "y": 2.0, "angle": 0.25, "ammo": 2},
		"target": map[string]any{"x": 5.0, "y": 7.0},
	}
	result, _, err := program.Eval(map[string]any{"observation": observation})
	if err != nil {
		b.Fatal(err)
	}
	for _, tc := range []struct {
		name string
		p    cel.Program
	}{
		{"Decode", fixedDecisionResult{result: result}},
		{"EvaluateAndDecode", program},
	} {
		b.Run(tc.name, func(b *testing.B) {
			b.ReportAllocs()
			for b.Loop() {
				input, memory, err := evaluateScript(tc.p, observation, nil, nil)
				if err != nil || !input.Fire || !input.Forward || memory["tx"] != 5.0 {
					b.Fatalf("%+v %v %v", input, memory, err)
				}
			}
		})
	}
}
