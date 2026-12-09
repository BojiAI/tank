package main

import (
	"context"
	"encoding/binary"
	"math"
	"slices"

	"github.com/tetratelabs/wazero"
	"github.com/tetratelabs/wazero/api"
)

// emitStrategyWasm translates the server's checked scalar bytecode. Modules have
// only fixed scalar math imports and no memory, tables, or mutable globals. Each export takes
// scalar arguments followed by its remaining instruction budget. It returns the
// scalar result, remaining budget and status. The Go caller charges the outer
// register frame before validating its arguments, just as it does in the VM.
func emitStrategyWasm(functions []*strategyFunction) ([]byte, []*strategyFunction) {
	var types, exports, signatures, bodies, imports wasmBytes
	offset := 0
	if slices.ContainsFunc(functions, func(f *strategyFunction) bool {
		return slices.ContainsFunc(f.code, func(ins strategyFuncInstruction) bool { return scalarWasmOp(ins.op).host })
	}) {
		for i, host := range wasmMathImports {
			arity := host.arity
			types = append(types, 0x60, byte(arity), wasmF64)
			if arity == 2 {
				types = append(types, wasmF64)
			}
			types = append(types, 1, wasmF64)
			imports.sized([]byte("boji.math"))
			imports.sized([]byte(host.name))
			imports = append(imports, 0)
			imports.uint(i)
			offset++
		}
	}
	var compiled []*strategyFunction
	indices := make(map[*strategyFunction]int)
	for _, f := range functions {
		body, hot := emitScalarBody(f, indices)
		if body == nil {
			continue
		}
		index := len(indices) + offset
		indices[f] = index
		types = append(types, 0x60) // function type
		types.uint(len(f.params) + 1)
		for range f.params {
			types = append(types, wasmF64)
		}
		types = append(types, wasmI32, 3, wasmF64, wasmI32, wasmI32)
		signatures.uint(index)
		bodies.sized(body)
		if hot {
			exports.sized([]byte(f.name))
			exports = append(exports, 0) // function export
			exports.uint(index)
			compiled = append(compiled, f)
		}
	}
	if len(compiled) == 0 {
		return nil, nil
	}
	module := wasmBytes{'\x00', 'a', 's', 'm', 1, 0, 0, 0}
	module.section(1, len(indices)+offset, types)
	if offset != 0 {
		module.section(2, offset, imports)
	}
	module.section(3, len(indices), signatures)
	module.section(7, len(compiled), exports)
	module.section(10, len(indices), bodies)
	return module, compiled
}

const (
	wasmI32  = 0x7f
	wasmF64  = 0x7c
	wasmVoid = 0x40
	wasmEnd  = 0x0b
	wasmGet  = 0x20 // local.get
	wasmSet  = 0x21 // local.set
	wasmTee  = 0x22 // local.tee
)

type wasmBytes []byte

func (b *wasmBytes) uint(n int) { *b = binary.AppendUvarint(*b, uint64(n)) }

func (b *wasmBytes) sized(data []byte) {
	b.uint(len(data))
	*b = append(*b, data...)
}

func (b *wasmBytes) section(id byte, count int, entries []byte) {
	var size wasmBytes
	size.uint(count)
	*b = append(*b, id)
	b.uint(len(size) + len(entries))
	*b = append(*b, size...)
	*b = append(*b, entries...)
}

func (b *wasmBytes) index(op byte, n int) {
	*b = append(*b, op)
	b.uint(n)
}

func (b *wasmBytes) i32(n int) {
	*b = append(*b, 0x41)
	b.uint(n) // All emitted signed constants are nonnegative.
	if (*b)[len(*b)-1]&0x40 != 0 {
		(*b)[len(*b)-1] |= 0x80
		*b = append(*b, 0)
	}
}

func (b *wasmBytes) f64(n float64) {
	*b = append(*b, 0x44)
	*b = binary.LittleEndian.AppendUint64(*b, math.Float64bits(n))
}

type wasmScalarOp struct {
	op                               byte
	binary, predicate, canFail, host bool
}

// Core Wasm f64 operations round after each instruction. Only operations capable
// of turning finite operands into a nonfinite result need an output check.
var wasmScalarOps = [...]wasmScalarOp{
	fnSin: {op: wasmSin, host: true}, fnCos: {op: wasmCos, host: true}, fnAtan2: {op: wasmAtan2, host: true, binary: true}, fnHypot: {op: wasmHypot, host: true, binary: true, canFail: true},
	fnAbs: {op: 0x99}, fnNeg: {op: 0x9a}, fnCeil: {op: 0x9b}, fnFloor: {op: 0x9c},
	fnSqrt: {op: 0x9f, canFail: true}, fnExp: {op: wasmExp, host: true, canFail: true},
	fnAdd: {op: 0xa0, binary: true, canFail: true}, fnSub: {op: 0xa1, binary: true, canFail: true},
	fnMul: {op: 0xa2, binary: true, canFail: true}, fnDiv: {op: 0xa3, binary: true, canFail: true},
	fnMin: {op: 0xa4, binary: true}, fnMax: {op: 0xa5, binary: true},
	fnLT: {op: 0x63, binary: true, predicate: true}, fnLE: {op: 0x65, binary: true, predicate: true},
	fnGT: {op: 0x64, binary: true, predicate: true}, fnGE: {op: 0x66, binary: true, predicate: true},
	fnNumEq: {op: 0x61, binary: true, predicate: true}, fnBoolEq: {op: 0x61, binary: true, predicate: true},
}

func scalarWasmOp(op strategyFuncOp) wasmScalarOp {
	if int(op) < len(wasmScalarOps) {
		return wasmScalarOps[op]
	}
	return wasmScalarOp{}
}

// Magnitude facts are valid only in a single basic block. IEEE-754 arithmetic
// on absolute upper bounds gives a conservative upper bound for finite input.
// If the bound itself overflows, keep the runtime check before another VM
// instruction can run. Checking division additionally needs a known divisor.
type wasmMagnitude struct {
	bound float64
	exact bool
}

type wasmRegisterFact struct {
	block     int
	magnitude wasmMagnitude
}

func interpretWasmMagnitude(ins strategyFuncInstruction, facts []wasmRegisterFact, block int) bool {
	magnitude := func(r int) wasmMagnitude {
		if f := facts[r]; f.block == block {
			return f.magnitude
		}
		return wasmMagnitude{bound: math.MaxFloat64}
	}
	a, b := magnitude(ins.a), magnitude(ins.b)
	var result wasmMagnitude
	switch ins.op {
	case fnNumber, fnBool:
		result = wasmMagnitude{math.Abs(ins.number), true}
	case fnAbs, fnNeg, fnCopy:
		result = a
	case fnAdd, fnSub:
		result.bound = a.bound + b.bound
	case fnMul:
		result = wasmMagnitude{a.bound * b.bound, a.exact && b.exact}
	case fnDiv:
		if !b.exact || b.bound == 0 {
			facts[ins.dst] = wasmRegisterFact{}
			return true
		}
		result = wasmMagnitude{a.bound / b.bound, a.exact}
	case fnJump, fnJumpFalse, fnReturn:
		return false
	default:
		facts[ins.dst] = wasmRegisterFact{}
		return scalarWasmOp(ins.op).canFail
	}
	if math.IsInf(result.bound, 0) {
		facts[ins.dst] = wasmRegisterFact{}
		return true
	}
	facts[ins.dst] = wasmRegisterFact{block, result}
	return false
}

// All forward branches to a PC share a block. A loop is identified by its
// backwards jump. PCs in the boundary table are stored plus one, with zero
// meaning absent.
type wasmBoundary struct {
	forwardFrom int // earliest forward predecessor
	loopFrom    int // loop header when a loop ends here
	opens       []wasmScope
}

type wasmScope struct {
	start, end int
	loop       bool
}

type wasmFunctionEmitter struct {
	wasmBytes
	fn          *strategyFunction
	indices     map[*strategyFunction]int
	boundaries  []wasmBoundary
	labelLevel  []int // active Wasm label depth by destination PC
	depth       int
	charge      []int
	finiteCheck []bool
}

func emitScalarBody(f *strategyFunction, indices map[*strategyFunction]int) (wasmBytes, bool) {
	scalar := func(t strategyFuncType) bool { return t == funcNumber || t == funcBool }
	if !scalar(f.result) || len(f.params) > 64 || f.registers < len(f.params) || len(f.code) == 0 {
		return nil, false
	}
	for _, t := range f.params {
		if !scalar(t) {
			return nil, false
		}
	}
	n := len(f.code)
	e := wasmFunctionEmitter{fn: f, indices: indices, boundaries: make([]wasmBoundary, n+1), labelLevel: make([]int, n+1), charge: make([]int, n)}
	leaders := make([]bool, n+1)
	leaders[0], leaders[n] = true, true
	hasLoop := false
	for pc, ins := range f.code {
		switch ins.op {
		case fnNumber, fnBool, fnCopy, fnNot:
		case fnFuelLeft, fnReturn:
			leaders[pc+1] = true
		case fnUserCall:
			if _, ok := indices[ins.callee]; !ok {
				return nil, false
			}
			leaders[pc+1] = true
		case fnJump, fnJumpFalse:
			target := ins.target
			if target < 0 || target > n || target == pc {
				return nil, false
			}
			leaders[target], leaders[pc+1] = true, true
			if target < pc {
				if ins.op != fnJump {
					return nil, false
				}
				e.boundaries[pc+1].loopFrom = target + 1
				hasLoop = true
			} else if e.boundaries[target].forwardFrom == 0 {
				e.boundaries[target].forwardFrom = pc + 1
			}
		default:
			op := scalarWasmOp(ins.op)
			if op.op == 0 {
				return nil, false
			}
		}
	}
	// Resolve finite-range proofs before introducing charge boundaries.
	e.finiteCheck = make([]bool, n)
	facts := make([]wasmRegisterFact, f.registers)
	block := 0
	for pc, ins := range f.code {
		if leaders[pc] {
			block = pc + 1
		}
		if interpretWasmMagnitude(ins, facts, block) {
			e.finiteCheck[pc] = true
		}
	}
	for pc, checked := range e.finiteCheck {
		if checked {
			leaders[pc+1] = true
		}
	}
	// Straight-line runs can pay once up to the next branch, observable fuel
	// read, callee, return or numeric failure. Exhaustion always reports zero.
	start := 0
	for pc := 1; pc <= n; pc++ {
		if leaders[pc] {
			e.charge[start] = pc - start
			start = pc
		}
	}
	// The fuel parameter follows the user parameters, then register locals and
	// one status local for calls. All VM register locals use f64, including flags.
	e.uint(2)
	e.uint(f.registers - len(f.params))
	e.wasmBytes = append(e.wasmBytes, wasmF64)
	e.uint(1)
	e.wasmBytes = append(e.wasmBytes, wasmI32)
	if !e.controlFlow() {
		return nil, false
	}
	// The source compiler proves every reachable path returns.
	e.wasmBytes = append(e.wasmBytes, 0x00, wasmEnd)
	// Do not pay a Go-to-Wasm crossing for typical short leaf helpers. They
	// are still available for direct calls from other compiled functions.
	return e.wasmBytes, hasLoop || n >= 64
}

func (e *wasmFunctionEmitter) reg(r int) int {
	if r >= len(e.fn.params) {
		return r + 1
	}
	return r
}

func (e *wasmFunctionEmitter) fuel() int { return len(e.fn.params) }

// Natural loops keep their exact bytecode bounds. A forward branch becomes a
// block from the earliest predecessor to its target. Intersecting intervals
// must nest in Wasm, so grow each forward block left to enclose any scope it
// crosses. Each scope enters and leaves the stack once, even for long series
// of independent if statements inside an outer conditional.
func (e *wasmFunctionEmitter) controlFlow() bool {
	var siblings []wasmScope
	for end, b := range e.boundaries {
		// At a shared end, the loop is inside its exit block.
		for pass, from := range [2]int{b.loopFrom, b.forwardFrom} {
			if from == 0 {
				continue
			}
			scope := wasmScope{start: from - 1, end: end, loop: pass == 0}
			for len(siblings) > 0 && siblings[len(siblings)-1].end > scope.start {
				enclosed := siblings[len(siblings)-1]
				siblings = siblings[:len(siblings)-1]
				if enclosed.start < scope.start {
					if scope.loop {
						return false
					} // an edge enters the middle of a loop
					scope.start = enclosed.start
				}
			}
			start := &e.boundaries[scope.start]
			start.opens = append(start.opens, scope)
			siblings = append(siblings, scope)
		}
	}
	for pc, b := range e.boundaries {
		if b.loopFrom > 0 && !e.closeLabel(b.loopFrom-1) {
			return false
		}
		if b.forwardFrom > 0 && !e.closeLabel(pc) {
			return false
		}
		for _, scope := range slices.Backward(b.opens) {
			dest, op := scope.end, byte(0x02) // block
			if scope.loop {
				dest, op = scope.start, 0x03
			}
			if e.labelLevel[dest] != 0 || e.depth >= maxScriptDepth*4 {
				return false
			}
			e.depth++
			e.labelLevel[dest] = e.depth
			e.wasmBytes = append(e.wasmBytes, op, wasmVoid)
		}
		if pc == len(e.fn.code) {
			break
		}
		if cost := e.charge[pc]; cost > 0 {
			e.spend(cost)
		}
		if !e.emit(&e.fn.code[pc], e.finiteCheck[pc]) {
			return false
		}
	}
	return e.depth == 0
}

func (e *wasmFunctionEmitter) closeLabel(dest int) bool {
	if e.depth == 0 || e.labelLevel[dest] != e.depth {
		return false
	}
	e.labelLevel[dest] = 0
	e.depth--
	e.wasmBytes = append(e.wasmBytes, wasmEnd)
	return true
}

func (e *wasmFunctionEmitter) spend(n int) {
	e.index(wasmGet, e.fuel())
	e.i32(n)
	e.wasmBytes = append(e.wasmBytes, 0x6b) // i32.sub
	e.index(wasmTee, e.fuel())
	e.i32(0)
	e.wasmBytes = append(e.wasmBytes, 0x48, 0x04, wasmVoid) // i32.lt_s; if
	e.f64(0)
	e.i32(0)
	e.i32(1)
	e.wasmBytes = append(e.wasmBytes, 0x0f, wasmEnd) // return; end
}

func (e *wasmFunctionEmitter) emit(ins *strategyFuncInstruction, check bool) bool {
	switch ins.op {
	case fnNumber, fnBool:
		e.f64(ins.number)
	case fnCopy:
		e.index(wasmGet, e.reg(ins.a))
	case fnNot:
		e.index(wasmGet, e.reg(ins.a))
		e.f64(0)
		e.wasmBytes = append(e.wasmBytes, 0x61, 0xb8) // f64.eq; f64.convert_i32_u
	case fnFuelLeft:
		e.index(wasmGet, e.fuel())
		e.wasmBytes = append(e.wasmBytes, 0xb8)
	case fnReturn:
		e.index(wasmGet, e.reg(ins.a))
		e.index(wasmGet, e.fuel())
		e.i32(0)
		e.wasmBytes = append(e.wasmBytes, 0x0f)
		return true
	case fnJump, fnJumpFalse:
		branch := byte(0x0c)
		if ins.op == fnJumpFalse {
			e.index(wasmGet, e.reg(ins.a))
			e.f64(0)
			e.wasmBytes = append(e.wasmBytes, 0x61)
			branch = 0x0d
		}
		level := e.labelLevel[ins.target]
		if level == 0 {
			return false
		}
		e.index(branch, e.depth-level)
		return true
	case fnUserCall:
		e.spend(((ins.callee.registers + 7) / 8) * functionInstructionsPerCost)
		for _, r := range ins.args {
			e.index(wasmGet, e.reg(r))
		}
		e.index(wasmGet, e.fuel())
		e.index(0x10, e.indices[ins.callee])
		status := e.fn.registers + 1
		e.index(wasmSet, status)
		e.index(wasmSet, e.fuel())
		e.index(wasmSet, e.reg(ins.dst))
		e.index(wasmGet, status)
		e.wasmBytes = append(e.wasmBytes, 0x04, wasmVoid)
		e.f64(0)
		e.index(wasmGet, e.fuel())
		e.index(wasmGet, status)
		e.wasmBytes = append(e.wasmBytes, 0x0f, wasmEnd)
		return true
	default:
		op := scalarWasmOp(ins.op)
		e.index(wasmGet, e.reg(ins.a))
		if op.binary {
			e.index(wasmGet, e.reg(ins.b))
		}
		if op.host {
			e.index(0x10, int(op.op)-1)
		} else {
			e.wasmBytes = append(e.wasmBytes, op.op)
		}
		if op.predicate {
			e.wasmBytes = append(e.wasmBytes, 0xb8)
		}
		if check {
			e.index(wasmTee, e.reg(ins.dst))
			e.wasmBytes = append(e.wasmBytes, 0x99) // f64.abs
			e.f64(math.MaxFloat64)
			e.wasmBytes = append(e.wasmBytes, 0x65, 0x45, 0x04, wasmVoid) // f64.le; i32.eqz; if
			e.f64(0)
			e.index(wasmGet, e.fuel())
			e.i32(2)
			e.wasmBytes = append(e.wasmBytes, 0x0f, wasmEnd)
			return true
		}
	}
	e.index(wasmSet, e.reg(ins.dst))
	return true
}

type wasmMathImport struct {
	name  string
	arity int
	call  api.GoFunc
}

func unaryWasmMath(name string, f func(float64) float64) wasmMathImport {
	return wasmMathImport{name, 1, func(_ context.Context, stack []uint64) {
		stack[0] = math.Float64bits(f(math.Float64frombits(stack[0])))
	}}
}

func binaryWasmMath(name string, f func(float64, float64) float64) wasmMathImport {
	return wasmMathImport{name, 2, func(_ context.Context, stack []uint64) {
		stack[0] = math.Float64bits(f(math.Float64frombits(stack[0]), math.Float64frombits(stack[1])))
	}}
}

// op is one-based so that a zero entry in wasmScalarOps still means unsupported.
const (
	wasmSin = iota + 1
	wasmCos
	wasmAtan2
	wasmHypot
	wasmExp
)

var wasmMathImports = [...]wasmMathImport{
	wasmSin - 1: unaryWasmMath("sin", math.Sin), wasmCos - 1: unaryWasmMath("cos", math.Cos),
	wasmAtan2 - 1: binaryWasmMath("atan2", math.Atan2), wasmHypot - 1: binaryWasmMath("hypot", math.Hypot),
	wasmExp - 1: unaryWasmMath("exp", math.Exp),
}

func registerStrategyWasmMath(ctx context.Context, rt wazero.Runtime) error {
	b := rt.NewHostModuleBuilder("boji.math")
	numbers := []api.ValueType{api.ValueTypeF64, api.ValueTypeF64}
	for _, host := range wasmMathImports {
		b.NewFunctionBuilder().WithGoFunction(host.call, numbers[:host.arity], numbers[:1]).Export(host.name)
	}
	_, err := b.Instantiate(ctx)
	return err
}
