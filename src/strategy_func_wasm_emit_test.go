package main

import (
	"context"
	"errors"
	"math"
	"slices"
	"strings"
	"testing"

	"cel.dev/cel-go/common/types"
	"cel.dev/cel-go/common/types/ref"
	"github.com/tetratelabs/wazero"
)

func TestWasmScalarFunctionsMatchVM(t *testing.T) {
	const source = `
func weighted(x, b float64) float64 {
    if b < 0 { return x - abs(b) }
    return max(x+b, min(x-b, ceil(x)))
}
func probe(x, y float64, flag bool) float64 {
    v := x
    for i := range 4 {
        if flag && budget.fuel() < 56 { return -v }
        if i > 2 || (v == 0 && y == 0) { break }
        for j := range 3 {
            if i == j { continue }
            v = weighted(v,y)
            if flag && j == 1 { break }
            if !flag && i > 1 { return floor(v) }
        }
        if flag {v = v/2} else {v = v*0.75}
    }
    return v
}
func flags(a,b float64) bool {
    for range 1 {
        if a >= b && !(a <= -b) {return true}
    }
    return a != b
}
func errorAt(x, y float64) float64 {
    for range 2 {
        if x<0 {return sqrt(x)}
        x = (x+y)/y
    }
    return x
}
func normValue(x, y float64) float64 {return hypot(x,y)}
func roundTrip(x,y float64, direct bool) float64 {
    for range 2 {
        if direct {return normValue(x,y)}
        x=sin(x)+cos(y)+atan2(y,x)
    }
    return x
}
func mathBits(x,y,which float64) float64 {
    for range 1 {
        if which == 0 {return sin(x)}
        if which == 1 {return cos(y)}
        if which == 2 {return atan2(x,y)}
        if which == 3 {return min(x,y)}
        if which == 4 {return max(x,y)}
        if which == 6 {return math.exp(x)}
    }
    return sqrt(x)
}`
	functions, err := compileStrategyFunctions(source)
	if err != nil {
		t.Fatal(err)
	}
	data, exports := emitStrategyWasm(functions)
	if len(exports) != 5 {
		t.Fatalf("unexpected exports: %v", exports)
	}
	ctx := context.Background()
	runtime := wazero.NewRuntime(ctx)
	defer runtime.Close(ctx)
	if err := registerStrategyWasmMath(ctx, runtime); err != nil {
		t.Fatal(err)
	}
	mod, err := runtime.Instantiate(ctx, data)
	if err != nil {
		t.Fatal(err)
	}
	for _, fn := range exports {
		guest := mod.ExportedFunction(fn.name)
		for _, v := range [][3]float64{
			{math.Copysign(0, -1), 0, 0}, {0, math.Copysign(0, -1), 1}, {0.125, -0.25, 0}, {.125, .25, 1},
			{math.MaxFloat64, math.MaxFloat64, 1}, {math.MaxFloat64, 1, 0}, {4, 0, 1},
			{math.Copysign(0, -1), math.Copysign(0, -1), 2}, {0, math.Copysign(0, -1), 2},
			{0, math.Copysign(0, -1), 3}, {math.Copysign(0, -1), 0, 4}, {math.Copysign(0, -1), 0, 5}, {-1, 1, 1}, {math.SmallestNonzeroFloat64, -math.SmallestNonzeroFloat64, 0},
			{-2, 0, 6}, {800, 0, 6},
		} {
			input := make([]ref.Val, len(fn.params))
			for i, p := range fn.params {
				if p == funcBool {
					input[i] = types.Bool(v[i] != 0)
				} else {
					input[i] = types.Double(v[i])
				}
			}
			frameCost := ((fn.registers + 7) / 8) * functionInstructionsPerCost
			for initial := 0; initial < 400; initial++ {
				vmFuel := initial + frameCost
				wanted, vmErr := fn.eval(nil, input, &vmFuel)
				var answer uint64
				status := uint64(0)
				switch {
				case errors.Is(vmErr, errStrategyFuncBudget):
					status = 1
				case errors.Is(vmErr, errStrategyFuncNumber):
					status = 2
				case vmErr != nil:
					t.Fatal(vmErr)
				case fn.result == funcBool:
					answer = math.Float64bits(funcFlag(bool(wanted.(types.Bool))))
				default:
					answer = math.Float64bits(float64(wanted.(types.Double)))
				}
				var stack [4]uint64
				for i, p := range fn.params {
					n := v[i]
					if p == funcBool {
						n = funcFlag(n != 0)
					}
					stack[i] = math.Float64bits(n)
				}
				stack[len(input)] = uint64(initial)
				if err := guest.CallWithStack(ctx, stack[:]); err != nil {
					t.Fatal(err)
				}
				if stack[0] != answer || uint32(stack[1]) != uint32(vmFuel) || uint32(stack[2]) != uint32(status) {
					t.Fatalf("%s input %v fuel %d: got %x,%d,%d want %x,%d,%d", fn.name, v, initial, stack[0], stack[1], stack[2], answer, vmFuel, status)
				}
			}
		}
	}
}

func TestWasmScalarEligibility(t *testing.T) {
	if _, err := compileStrategyFunctions(`func wrong(x string) float64 {return sin(x)}`); err == nil {
		t.Fatal("non-numeric argument passed validation for a math import")
	}
	functions, err := compileStrategyFunctions(`
func plain(x float64) float64 { return x*x }
func fallback(x float64) float64 {for range 8 {x=x%3};return x}
func needsHost(x float64) float64 {for range 2 {x=fallback(x)};return x}
func read(w workspace) float64 {return w.get(0)}
func doubleSquare(x float64) float64 {for range 2 {x=plain(x)};return x}
`)
	if err != nil {
		t.Fatal(err)
	}
	data, compiled := emitStrategyWasm(functions)
	if len(data) == 0 || !slices.Equal(compiled, functions[4:]) {
		t.Fatalf("unexpected scalar selection: %d, %v", len(data), compiled)
	}
	if data, compiled = emitStrategyWasm(functions[:4]); data != nil || len(compiled) != 0 {
		t.Fatal("emitted an unused module")
	}
}

// A large, flat run of ifs inside a single outer scope must not turn into
// hundreds of nested Wasm blocks or repeated scans of the enclosing branches.
func TestWasmSequentialBranches(t *testing.T) {
	const branchCount = 375
	src := "func many(x float64) float64 {if x>=0 {\n" + strings.Repeat("if x<1000 {x=x+1}\n", branchCount) + "};return x}"
	functions, err := compileStrategyFunctions(src)
	if err != nil {
		t.Fatal(err)
	}
	data, exports := emitStrategyWasm(functions)
	if len(exports) != 1 {
		t.Fatal("large sequence of sibling branches fell back")
	}
	ctx := context.Background()
	rt := wazero.NewRuntime(ctx)
	defer rt.Close(ctx)
	mod, err := rt.Instantiate(ctx, data)
	if err != nil {
		t.Fatal(err)
	}
	guest := mod.ExportedFunction(exports[0].name)
	for _, x := range []float64{-1, 0, 999} {
		results, err := guest.Call(ctx, math.Float64bits(x), 10000)
		if err != nil {
			t.Fatal(err)
		}
		want := x
		if x >= 0 {
			want = min(x+branchCount, 1000)
		}
		if uint32(results[2]) != 0 || results[0] != math.Float64bits(want) {
			t.Fatalf("many(%g) = %v", x, results)
		}
	}
}

func BenchmarkCompiledScalarLoop(b *testing.B) {
	const source = `func accumulate(a, b float64) float64 {
 r:=a
 for i:=range 64 {
     r=(r+b)*0.5
     if r>1 {r=r-0.25} else {r=r+0.375}
     r=r+i*0.015625
 }
 return r
}`
	functions, err := compileStrategyFunctions(source)
	if err != nil {
		b.Fatal(err)
	}
	data, exports := emitStrategyWasm(functions)
	if len(exports) != 1 {
		b.Fatal("expected a compiled scalar loop")
	}
	ctx := context.Background()
	runtime := wazero.NewRuntime(ctx)
	defer runtime.Close(ctx)
	mod, err := runtime.Instantiate(ctx, data)
	if err != nil {
		b.Fatal(err)
	}
	guest := mod.ExportedFunction(exports[0].name)
	const budget = scriptCostLimit * functionInstructionsPerCost
	fn := exports[0]
	frameCost := ((fn.registers + 7) / 8) * functionInstructionsPerCost
	// Both paths receive prevalidated scalar arguments and measure the same
	// instruction sequence. Leave CEL adaptation and room scheduling to the
	// full-decision benchmark.
	params := []strategyFuncValue{{number: .5}, {number: .1875}}
	args := strategyFuncArgs{frame: params, slots: []int{0, 1}}
	b.Run("VM", func(b *testing.B) {
		b.ReportAllocs()
		for b.Loop() {
			fuel := budget
			if _, err := fn.execute(nil, &fuel, args); err != nil {
				b.Fatal(err)
			}
		}
	})
	b.Run("Wasm", func(b *testing.B) {
		var stack [3]uint64
		b.ReportAllocs()
		for b.Loop() {
			stack = [3]uint64{math.Float64bits(params[0].number), math.Float64bits(params[1].number), uint64(budget - frameCost)}
			if err := guest.CallWithStack(ctx, stack[:]); err != nil || uint32(stack[2]) != 0 {
				b.Fatal(err, stack)
			}
		}
	})
}
