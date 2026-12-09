package main

import (
	"math"

	"cel.dev/cel-go/cel"
	"cel.dev/cel-go/common/ast"
	"cel.dev/cel-go/common/types"
	"cel.dev/cel-go/common/types/ref"
	"cel.dev/cel-go/common/types/traits"
)

const (
	reduceList  = "@boji_reduce_list"
	reduceValue = "@boji_reduce_value"
)

// A native CEL comprehension meters the loop and its expression, including
// nested reductions. Its range and running value are checked in constant time.
func strategyReduceOptions() []cel.EnvOption {
	element := cel.TypeParamType("T")
	list := cel.ListType(element)
	return []cel.EnvOption{
		cel.Macros(cel.ReceiverMacro("reduce", 4, expandStrategyReduce)),
		cel.Function(reduceList, cel.Overload("boji_reduce_list", []*cel.Type{list}, list,
			cel.UnaryBinding(func(value ref.Val) ref.Val {
				if _, ok := value.(traits.Lister); !ok {
					return types.NewErr("reduce 只能遍历列表。")
				}
				return value
			}))),
		cel.Function(reduceValue, cel.Overload("boji_reduce_value", []*cel.Type{cel.DynType, element}, element,
			cel.BinaryBinding(func(_ ref.Val, value ref.Val) ref.Val {
				switch v := value.(type) {
				case types.Bool, types.Int, types.Uint, *strategyWork:
					return value
				case types.Double:
					if n := float64(v); !math.IsNaN(n) && !math.IsInf(n, 0) {
						return v
					}
				}
				return types.NewErr("reduce 的初始值和每步结果须为布尔值、有限数字或工作区。")
			}))),
	}
}

func expandStrategyReduce(m cel.MacroExprFactory, target ast.Expr, args []ast.Expr) (ast.Expr, *cel.Error) {
	for _, arg := range args[:2] {
		if arg.Kind() != ast.IdentKind {
			return nil, m.NewError(arg.ID(), "reduce 的元素名和累积值名称须为标识符。")
		}
	}
	item, accumulator := args[0].AsIdent(), args[1].AsIdent()
	if item == accumulator {
		return nil, m.NewError(args[1].ID(), "reduce 的元素名和累积值名称须不同。")
	}
	// CEL initializes accumulators lazily. Passing the previous value to this
	// strict call enforces an invalid initial or earlier step even when the
	// author's next expression would otherwise overwrite it without reading it.
	return m.NewComprehension(m.NewCall(reduceList, target), item, accumulator,
		m.NewCall(reduceValue, m.NewLiteral(types.True), args[2]), m.NewLiteral(types.True),
		m.NewCall(reduceValue, m.NewIdent(accumulator), args[3]), m.NewIdent(accumulator)), nil
}
