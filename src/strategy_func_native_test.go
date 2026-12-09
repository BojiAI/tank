package main

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"
	"testing"

	"cel.dev/cel-go/common/types"
	"cel.dev/cel-go/common/types/ref"
)

func TestStrategyNativeCallsShareOnlyCode(t *testing.T) {
	const source = `func orbit(x float64) float64 {
	  for i:=range 48 { if x>0.75 {x=x*0.5} else {x=x+0.125}; x=x+i*0.003 }
	  return x+budget.fuel()
	}`
	functions, err := compileStrategyFunctions(source)
	if err != nil {
		t.Fatal(err)
	}
	if strategyNativeRuntime() == nil {
		t.Skip("native compiler unavailable on this host")
	}
	// Compile the reference independently so it still uses the register VM.
	reference, err := compileStrategyFunctions(source)
	if err != nil {
		t.Fatal(err)
	}
	installStrategyNativeFunctions(functions)
	native := functions[0].native
	if native == nil {
		t.Fatal("eligible loop did not compile")
	}
	compare := func(i int) {
		args := []ref.Val{types.Double(float64(i) / 37)}
		for _, limit := range []int{0, 65 + i, 2193 + i} {
			actualFuel, wantFuel := limit, limit
			actual, err := functions[0].eval(nil, args, &actualFuel)
			want, wantErr := reference[0].eval(nil, args, &wantFuel)
			if actual != want || !errors.Is(err, wantErr) || actualFuel != wantFuel {
				t.Errorf("call %d budget %d: got %v,%d,%v want %v,%d,%v", i, limit, actual, actualFuel, err, want, wantFuel, wantErr)
				return
			}
		}
	}
	var workers sync.WaitGroup
	for i := range 16 {
		workers.Go(func() {
			for j := range 10 {
				compare(i*10 + j)
			}
		})
	}
	workers.Wait()
	if native.disabled.Load() {
		t.Fatal("unexpected host failure in parallel use")
	}
	// If the native engine becomes unavailable, evaluation resumes at the
	// same metering boundary and future decisions use the checked bytecode.
	if err := native.owner.module.Close(context.Background()); err != nil {
		t.Fatal(err)
	}
	compare(5)
	if !native.disabled.Load() {
		t.Fatal("closed module was not retired")
	}
}

func TestStrategyNativeLargeFrameFallback(t *testing.T) {
	if strategyNativeRuntime() == nil {
		t.Skip("native compiler unavailable on this host")
	}
	var source strings.Builder
	source.WriteString("func large(x float64) float64 {")
	for i := range 80 {
		fmt.Fprintf(&source, "v%d := x + 0.25; x = v%d;", i, i)
	}
	source.WriteString("return x}")
	functions, err := compileStrategyFunctions(source.String())
	if err != nil {
		t.Fatal(err)
	}
	f := functions[0]
	if f.registers <= 64 {
		t.Fatal("fixture must exceed the inline register frame")
	}
	arg := []ref.Val{types.Double(7)}
	referenceFuel := 1200
	want, err := f.eval(nil, arg, &referenceFuel)
	if err != nil {
		t.Fatal(err)
	}
	installStrategyNativeFunctions(functions)
	if f.native == nil {
		t.Fatal("expected a native entry")
	}
	for _, closeModule := range []bool{false, true} {
		if closeModule {
			if err := f.native.owner.module.Close(context.Background()); err != nil {
				t.Fatal(err)
			}
		}
		fuel := 1200
		result, err := f.eval(nil, arg, &fuel)
		if result != want || fuel != referenceFuel || err != nil || f.native.disabled.Load() != closeModule {
			t.Fatalf("closed=%v: got %v, fuel %d, error %v; want %v, fuel %d", closeModule, result, fuel, err, want, referenceFuel)
		}
	}
}
