package main

import (
	"math"

	"cel.dev/cel-go/cel"
	"cel.dev/cel-go/common/types"
	"cel.dev/cel-go/common/types/ref"
)

// These scalar operations depend only on arguments chosen by the script.
func strategyGeometryOptions() []cel.EnvOption {
	unary := func(name string, operation func(float64) float64) cel.EnvOption {
		return cel.Function("math."+name, cel.Overload("boji_math_"+name, []*cel.Type{cel.DoubleType}, cel.DoubleType,
			cel.UnaryBinding(func(arg ref.Val) ref.Val {
				n, ok := strategyNumber(arg)
				if !ok {
					return types.NewErr("math.%s 需要有限的 double。", name)
				}
				result := operation(n)
				if !funcFinite(result) {
					return types.NewErr("math.%s 的参数超出定义域。", name)
				}
				return types.Double(result)
			})))
	}
	return []cel.EnvOption{
		unary("sin", math.Sin),
		unary("cos", math.Cos),
		unary("sqrt", math.Sqrt),
		unary("exp", math.Exp),
		cel.Function("math.atan2", cel.Overload("boji_math_atan2", []*cel.Type{cel.DoubleType, cel.DoubleType}, cel.DoubleType,
			cel.BinaryBinding(func(y, x ref.Val) ref.Val {
				dy, yOK := strategyNumber(y)
				dx, xOK := strategyNumber(x)
				if !yOK || !xOK {
					return types.NewErr("math.atan2 需要两个有限的 double。")
				}
				return types.Double(math.Atan2(dy, dx))
			}))),
	}
}
