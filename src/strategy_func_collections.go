package main

import (
	"errors"
	"go/ast"
	"math"
)

// Both aggregate types refer to immutable input values. Updating one branch of
// a script cannot alter another branch or publish a partial decision.
type strategyCollectionMethod struct {
	op     strategyFuncOp
	args   int
	result strategyFuncType
}

var strategyCollectionMethods = map[strategyFuncType]map[string]strategyCollectionMethod{
	funcWorkspace: {
		"get": {fnWorkGet, 1, funcNumber}, "getFloat": {fnWorkGetFloat, 1, funcNumber},
		"put": {fnWorkPut, 2, funcWorkspace}, "putFloat": {fnWorkPutFloat, 2, funcWorkspace},
	},
	funcIntGrid: {
		"rows": {fnGridRows, 0, funcNumber}, "count": {fnGridCount, 1, funcNumber}, "at": {fnGridAt, 2, funcNumber},
	},
}

func (c *functionCompiler) collectionCall(call *ast.CallExpr, sel *ast.SelectorExpr) functionRegister {
	receiver := c.expr(sel.X)
	if receiver.kind == funcMemory {
		return c.memoryRead(call, sel, receiver)
	}
	method, ok := strategyCollectionMethods[receiver.kind][sel.Sel.Name]
	if !ok {
		c.fail(sel, "此类型没有方法 %q。", sel.Sel.Name)
		return functionRegister{}
	}
	if len(call.Args) != method.args {
		c.fail(call, "方法 %q 需要 %d 个参数。", sel.Sel.Name, method.args)
		return functionRegister{}
	}
	ins := strategyFuncInstruction{op: method.op, a: receiver.slot}
	for i, e := range call.Args {
		arg := c.expr(e)
		if arg.kind != funcNumber {
			c.fail(e, "索引和值须为数字。")
			return functionRegister{}
		}
		if i == 0 {
			ins.b = arg.slot
		} else {
			ins.target = arg.slot
		}
	}
	dst := c.newRegister(method.result)
	ins.dst = dst.slot
	c.emit(ins)
	return dst
}

var errFuncIndex = errors.New("工作区或二维整数表的下标需要范围内的整数。")

func validFuncIndex(index float64, size int) bool {
	return index >= 0 && index < float64(size) && index == math.Trunc(index)
}

func (ins *strategyFuncInstruction) collectionValue(regs []strategyFuncValue, remaining *int) (strategyFuncValue, error) {
	storage := regs[ins.a].storage
	switch ins.op {
	case fnGridRows, fnGridCount, fnGridAt:
		grid := storage.([][]int)
		if ins.op == fnGridRows {
			return strategyFuncValue{number: float64(len(grid))}, nil
		}
		row := regs[ins.b].number
		if !validFuncIndex(row, len(grid)) {
			return strategyFuncValue{}, errFuncIndex
		}
		values := grid[int(row)]
		if ins.op == fnGridCount {
			return strategyFuncValue{number: float64(len(values))}, nil
		}
		col := regs[ins.target].number
		if !validFuncIndex(col, len(values)) {
			return strategyFuncValue{}, errFuncIndex
		}
		return strategyFuncValue{number: float64(values[int(col)])}, nil
	}
	w := storage.(*strategyWork)
	// CEL charges every attempted persistent write, including a bounds error
	// that a surrounding CEL boolean expression can absorb.
	if ins.op == fnWorkPut || ins.op == fnWorkPutFloat {
		if !spendFuncUnits(remaining, strategyPutCost*functionInstructionsPerCost) {
			return strategyFuncValue{}, errStrategyFuncBudget
		}
	}
	i := regs[ins.b].number
	if !validFuncIndex(i, strategyWorkSize) {
		return strategyFuncValue{}, errFuncIndex
	}
	switch ins.op {
	case fnWorkGet:
		return strategyFuncValue{number: float64(w.get(int(i)))}, nil
	case fnWorkGetFloat:
		v := math.Float64frombits(uint64(w.get(int(i))))
		if !funcFinite(v) {
			return strategyFuncValue{}, errStrategyFuncNumber
		}
		return strategyFuncValue{number: v}, nil
	}
	v := regs[ins.target].number
	bits := int64(math.Float64bits(v))
	if ins.op == fnWorkPut {
		if v < -0x1p63 || v >= 0x1p63 || v != math.Trunc(v) {
			return strategyFuncValue{}, errors.New("工作区整数写入需要可表示的 64 位整数。")
		}
		bits = int64(v)
	}
	return strategyFuncValue{storage: w.put(int(i), bits)}, nil
}
