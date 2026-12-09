package main

import (
	"errors"
	"fmt"
	"go/ast"
	"go/token"
	"maps"
	"math"
	"reflect"
	"strconv"

	"cel.dev/cel-go/cel"
	"cel.dev/cel-go/common"
	"cel.dev/cel-go/common/types"
	"cel.dev/cel-go/common/types/ref"
)

var strategyDecisionType = cel.OpaqueType("leqra.Decision")

// CEL callers may pass a read-only observation row as memory. Keep it borrowed
// for scalar reads; only copy it if the author selects it for publication.
type borrowedStrategyMemory map[string]any

func (v strategyFuncValue) entryFields() map[string]any {
	if borrowed, ok := v.storage.(borrowedStrategyMemory); ok {
		return borrowed
	}
	return v.storage.(map[string]any)
}

// A compiled literal holds the output until the whole evaluation succeeds.
// Omitted memory and workspace fields inherit from the seat at publication.
type strategyDecision struct {
	input     Input
	work      *strategyWork
	memory    map[string]any
	hasMemory bool
}

func (d *strategyDecision) Value() any     { return d }
func (d *strategyDecision) Type() ref.Type { return strategyDecisionType }
func (d *strategyDecision) ConvertToNative(reflect.Type) (any, error) {
	return nil, errors.New("驾驶指令只能作为决策结果。")
}
func (d *strategyDecision) ConvertToType(t ref.Type) ref.Val {
	switch t {
	case strategyDecisionType:
		return d
	case types.TypeType:
		return strategyDecisionType
	}
	return types.NewErr("驾驶指令不支持类型转换。")
}
func (d *strategyDecision) Equal(other ref.Val) ref.Val {
	if _, ok := other.(*strategyDecision); ok {
		return types.NewErr("驾驶指令不能直接比较。")
	}
	return types.False
}

func entryArgument(kind strategyFuncType, arg ref.Val, fuel *int) (strategyFuncValue, error) {
	if kind == funcDecision {
		if d, ok := arg.(*strategyDecision); ok && d != nil {
			return strategyFuncValue{storage: d}, nil
		}
		return strategyFuncValue{}, errors.New("策略函数需要驾驶指令。")
	}
	m, ok := arg.Value().(map[string]any)
	if !ok {
		return strategyFuncValue{}, errors.New("策略函数需要战场快照或标量记忆。")
	}
	if kind == funcMemory {
		// A CEL caller can pass any dynamic map. Check before it can become
		// published memory, including when a function returns the argument.
		if len(m) > maxScriptMemory {
			return strategyFuncValue{}, errors.New("memory 字段数量超出限制。")
		}
		if !spendFuncUnits(fuel, len(m)*functionInstructionsPerCost) {
			return strategyFuncValue{}, errStrategyFuncBudget
		}
		for key, value := range m {
			if len(key) == 0 || len(key) > 24 {
				return strategyFuncValue{}, errors.New("无效的 memory 字段名。")
			}
			switch n := value.(type) {
			case bool, int64, uint64:
			case float64:
				if !funcFinite(n) {
					return strategyFuncValue{}, errStrategyFuncNumber
				}
			default:
				return strategyFuncValue{}, errors.New("memory 字段须为布尔值或有限数字。")
			}
		}
		return strategyFuncValue{storage: borrowedStrategyMemory(m)}, nil
	}
	return strategyFuncValue{storage: m}, nil
}

func (c *functionCompiler) memoryRead(call *ast.CallExpr, sel *ast.SelectorExpr, receiver functionRegister) functionRegister {
	name := sel.Sel.Name
	count, kind, op := 2, funcNumber, fnMemoryRead
	switch name {
	case "number":
	case "flag":
		kind = funcBool
	case "has":
		count, kind, op = 1, funcBool, fnMemoryHas
	default:
		c.fail(sel, "memory 没有方法 %q。", name)
		return functionRegister{}
	}
	if len(call.Args) != count {
		c.fail(call, "memory.%s 需要 %d 个参数。", name, count)
		return functionRegister{}
	}
	key, ok := strategyFieldName(call.Args[0], false)
	if !ok {
		c.fail(call.Args[0], "记忆键须为 1 至 24 字节的字符串常量。")
		return functionRegister{}
	}
	ins := strategyFuncInstruction{op: op, a: receiver.slot, target: int(kind), text: key}
	if count == 2 {
		fallback := c.expr(call.Args[1])
		if fallback.kind != kind {
			c.fail(call.Args[1], "默认值类型与记忆读取方法不符。")
			return functionRegister{}
		}
		ins.b = fallback.slot
	}
	dst := c.newRegister(kind)
	ins.dst = dst.slot
	c.emit(ins)
	return dst
}

func strategyFieldName(expr ast.Expr, identifiers bool) (name string, ok bool) {
	switch key := expr.(type) {
	case *ast.Ident:
		if identifiers {
			name = key.Name
		}
	case *ast.BasicLit:
		if key.Kind == token.STRING {
			name, _ = strconv.Unquote(key.Value)
		}
	}
	return name, len(name) >= 1 && len(name) <= 24
}

type strategyLiteralField struct {
	name string
	functionRegister
	integer bool
}

type strategyRecordLiteral struct {
	kind   strategyFuncType
	fields []strategyLiteralField
}

func (c *functionCompiler) recordLiteral(lit *ast.CompositeLit) functionRegister {
	id, ok := lit.Type.(*ast.Ident)
	if !ok || (id.Name != "memory" && id.Name != "decision") {
		c.fail(lit, "对象字面量需要 memory 或 decision 类型。")
		return functionRegister{}
	}
	plan := strategyRecordLiteral{kind: funcMemory}
	if id.Name == "decision" {
		plan.kind = funcDecision
	} else if len(lit.Elts) > maxScriptMemory {
		c.fail(lit, "memory 最多包含 %d 个字段。", maxScriptMemory)
		return functionRegister{}
	}
	seen := make(map[string]bool)
	for _, node := range lit.Elts {
		pair, ok := node.(*ast.KeyValueExpr)
		if !ok {
			c.fail(node, "使用 字段:值 填写对象。")
			return functionRegister{}
		}
		name, ok := strategyFieldName(pair.Key, true)
		if !ok || seen[name] {
			c.fail(pair.Key, "无效或重复的字段名 %q。", name)
			return functionRegister{}
		}
		seen[name] = true
		expr := pair.Value
		field := strategyLiteralField{name: name}
		if plan.kind == funcMemory {
			if call, ok := expr.(*ast.CallExpr); ok && !call.Ellipsis.IsValid() && len(call.Args) == 1 {
				if id, ok := call.Fun.(*ast.Ident); ok && id.Name == "integer" && c.earlier[id.Name] == nil {
					field.integer, expr = true, call.Args[0]
				}
			}
		}
		field.functionRegister = c.expr(expr)
		if plan.kind == funcMemory {
			if field.kind != funcNumber && (field.kind != funcBool || field.integer) {
				c.fail(expr, "memory 字段需要有限数值或布尔值。")
				return functionRegister{}
			}
		} else if want := decisionFieldType(name); want == funcInvalid || field.kind != want {
			c.fail(pair, "无效的驾驶指令字段或类型 %q。", name)
			return functionRegister{}
		}
		plan.fields = append(plan.fields, field)
	}
	dst := c.newRegister(plan.kind)
	c.emit(strategyFuncInstruction{op: fnRecordLiteral, target: len(c.function.literals), dst: dst.slot})
	c.function.literals = append(c.function.literals, plan)
	return dst
}

func decisionFieldType(name string) strategyFuncType {
	var in Input
	button, axis := scriptControlField(&in, name)
	switch {
	case button != nil:
		return funcBool
	case axis != nil:
		return funcNumber
	case name == "memory":
		return funcMemory
	case name == "work":
		return funcWorkspace
	default:
		return funcInvalid
	}
}

func (plan *strategyRecordLiteral) build(regs []strategyFuncValue, fuel *int) (strategyFuncValue, error) {
	// Pay for allocation and for every copied field, even if all the source
	// expressions were already computed locals.
	if !spendFuncUnits(fuel, (common.MapCreateBaseCost+len(plan.fields))*functionInstructionsPerCost) {
		return strategyFuncValue{}, errStrategyFuncBudget
	}
	if plan.kind == funcMemory {
		row := make(map[string]any, len(plan.fields))
		for _, field := range plan.fields {
			v := regs[field.slot].number
			switch {
			case field.integer:
				if v < -0x1p63 || v >= 0x1p63 || v != math.Trunc(v) {
					return strategyFuncValue{}, fmt.Errorf("memory.%s 超出 int64 范围或不是整数。", field.name)
				}
				row[field.name] = int64(v)
			case field.kind == funcBool:
				row[field.name] = v != 0
			default:
				row[field.name] = v
			}
		}
		return strategyFuncValue{storage: row}, nil
	}
	d := &strategyDecision{}
	for _, field := range plan.fields {
		v := regs[field.slot]
		switch field.kind {
		case funcMemory:
			d.memory, d.hasMemory = v.entryFields(), true
			if _, borrowed := v.storage.(borrowedStrategyMemory); borrowed {
				if !spendFuncUnits(fuel, (common.MapCreateBaseCost+len(d.memory))*functionInstructionsPerCost) {
					return strategyFuncValue{}, errStrategyFuncBudget
				}
				d.memory = maps.Clone(d.memory)
			}
		case funcWorkspace:
			d.work = v.storage.(*strategyWork)
		case funcNumber:
			_, axis := scriptControlField(&d.input, field.name)
			*axis = v.number
		case funcBool:
			button, _ := scriptControlField(&d.input, field.name)
			*button = v.number != 0
		}
	}
	normalizeControlAxes(&d.input)
	return strategyFuncValue{storage: d}, nil
}
