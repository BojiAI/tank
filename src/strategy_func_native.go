package main

import (
	"context"
	"math"
	"runtime"
	"sync"
	"sync/atomic"

	"github.com/tetratelabs/wazero"
	"github.com/tetratelabs/wazero/api"
	"golang.org/x/sys/cpu"
)

// Creating the compiler can panic on systems which cannot map executable
// pages. Such hosts use BOJI's metered register VM for the entire strategy.
var strategyNativeRuntime = sync.OnceValue(func() (rt wazero.Runtime) {
	if runtime.GOARCH != "arm64" && !(runtime.GOARCH == "amd64" && cpu.X86.HasSSE41) {
		return nil
	}
	defer func() {
		if recover() != nil {
			rt = nil
		}
	}()
	ctx := context.Background()
	rt = wazero.NewRuntimeWithConfig(ctx, wazero.NewRuntimeConfigCompiler().WithDebugInfoEnabled(false))
	if err := registerStrategyWasmMath(ctx, rt); err != nil {
		_ = rt.Close(ctx)
		return nil
	}
	return rt
})

type strategyNativeModule struct{ module api.Module }

type strategyNativeFunction struct {
	owner    *strategyNativeModule
	calls    sync.Pool
	disabled atomic.Bool
}

type strategyNativeCall struct {
	fn    api.Function
	stack []uint64
}

// Only compiler-generated modules reach this boundary. Their only imports are
// pure math operations. They have no shared data or linear memory. Each
// concurrent caller owns a separate stack.
func installStrategyNativeFunctions(functions []*strategyFunction) {
	code, exported := emitStrategyWasm(functions)
	if len(exported) == 0 {
		return
	}
	rt := strategyNativeRuntime()
	if rt == nil {
		return
	}
	module := instantiateStrategyNative(rt, code)
	if module == nil {
		return
	}
	owner := &strategyNativeModule{module: module}
	// Programs can outlive a room (training, preview and the referee share
	// them). Release this instance and its compiled code at their last use.
	runtime.AddCleanup(owner, func(m api.Module) { _ = m.Close(context.Background()) }, module)
	for _, f := range exported {
		name, size := f.name, max(3, len(f.params)+1)
		entry := &strategyNativeFunction{owner: owner}
		entry.calls.New = func() any {
			return &strategyNativeCall{fn: module.ExportedFunction(name), stack: make([]uint64, size)}
		}
		f.native = entry
	}
}

func instantiateStrategyNative(rt wazero.Runtime, code []byte) (module api.Module) {
	// A host can deny a new executable mapping even after successfully
	// creating the engine. Keep the checked program usable in that case.
	defer func() {
		if recover() != nil {
			module = nil
		}
	}()
	module, _ = rt.InstantiateWithConfig(context.Background(), code, wazero.NewModuleConfig().WithName(""))
	return module
}

func (n *strategyNativeFunction) run(args []strategyFuncValue, fuel *int) (strategyFuncValue, error, bool) {
	if n.disabled.Load() {
		return strategyFuncValue{}, nil, false
	}
	call := n.calls.Get().(*strategyNativeCall)
	for i, arg := range args {
		call.stack[i] = math.Float64bits(arg.number)
	}
	call.stack[len(args)] = uint64(*fuel)
	err := call.fn.CallWithStack(context.Background(), call.stack)
	bits, left, status := call.stack[0], int(uint32(call.stack[1])), uint32(call.stack[2])
	n.calls.Put(call)
	runtime.KeepAlive(n.owner)
	if err != nil || left > *fuel || status > 2 {
		// A host/backend failure is distinct from a script error. This call
		// had no side effects. Replay the original instructions and charge once.
		n.disabled.Store(true)
		return strategyFuncValue{}, nil, false
	}
	*fuel = left
	switch status {
	case 1:
		return strategyFuncValue{}, errStrategyFuncBudget, true
	case 2:
		return strategyFuncValue{}, errStrategyFuncNumber, true
	}
	return strategyFuncValue{number: math.Float64frombits(bits)}, nil, true
}
