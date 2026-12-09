package main

import (
	"errors"
	"math"
	"reflect"

	"cel.dev/cel-go/cel"
	"cel.dev/cel-go/common/types"
	"cel.dev/cel-go/common/types/ref"
	"cel.dev/cel-go/interpreter"
)

const (
	strategyWorkSize = 2048
	strategyMaxSteps = 64
	strategyPutCost  = 16
)

var strategyWorkType = cel.OpaqueType("leqra.Work")
var emptyStrategyWork = &strategyWork{}

// Persistent storage lets two branches start from the same value. An update
// copies one root, one page and one leaf, independent of the cell index or the
// length of a previous computation. Untouched subtrees are shared read-only.
type strategyWork struct {
	pages [strategyWorkSize / 256]*workPage
}

type workPage [16]*[16]int64

func (w *strategyWork) get(index int) int64 {
	page := w.pages[index/256]
	if page == nil || page[index/16%16] == nil {
		return 0
	}
	return page[index/16%16][index%16]
}

func (w *strategyWork) put(index int, value int64) *strategyWork {
	if w.get(index) == value {
		return w
	}
	next := *w
	var page workPage
	if old := w.pages[index/256]; old != nil {
		page = *old
	}
	var leaf [16]int64
	if old := page[index/16%16]; old != nil {
		leaf = *old
	}
	leaf[index%16] = value
	page[index/16%16] = &leaf
	next.pages[index/256] = &page
	return &next
}

func (w *strategyWork) Value() any     { return w }
func (w *strategyWork) Type() ref.Type { return strategyWorkType }
func (w *strategyWork) ConvertToNative(reflect.Type) (any, error) {
	return nil, errors.New("cannot convert work storage to a native value")
}
func (w *strategyWork) ConvertToType(t ref.Type) ref.Val {
	switch t {
	case strategyWorkType:
		return w
	case types.TypeType:
		return strategyWorkType
	default:
		return types.NewErr("无效的工作区类型。")
	}
}
func (w *strategyWork) Equal(other ref.Val) ref.Val {
	if _, ok := other.(*strategyWork); !ok {
		return types.False
	}
	return types.NewErr("工作区不能直接比较。")
}

// The complete set of ranges is fixed at startup. steps(n) never allocates
// elements or runs an unmetered loop during a strategy decision.
var strategyStepRanges = func() [strategyMaxSteps + 1]ref.Val {
	var values [strategyMaxSteps]ref.Val
	for i := range values {
		values[i] = types.Int(i)
	}
	var ranges [strategyMaxSteps + 1]ref.Val
	for i := range ranges {
		ranges[i] = types.NewRefValList(types.DefaultTypeAdapter, values[:i])
	}
	return ranges
}()

func strategyWorkOptions() []cel.EnvOption {
	return []cel.EnvOption{
		cel.Variable("work", strategyWorkType),
		cel.Function("steps", cel.Overload("boji_steps", []*cel.Type{cel.IntType}, cel.ListType(cel.IntType),
			cel.UnaryBinding(func(arg ref.Val) ref.Val {
				count, ok := arg.(types.Int)
				if !ok || count < 0 || count > strategyMaxSteps {
					return types.NewErr("steps 需要 0 至 %d 的整数。", strategyMaxSteps)
				}
				return strategyStepRanges[count]
			}))),
		workRead("get", cel.IntType, func(bits int64) ref.Val { return types.Int(bits) }),
		workRead("getFloat", cel.DoubleType, func(bits int64) ref.Val {
			value := math.Float64frombits(uint64(bits))
			if math.IsNaN(value) || math.IsInf(value, 0) {
				return types.NewErr("work.getFloat 的位模式须为有限的 double。")
			}
			return types.Double(value)
		}),
		workWrite("put", cel.IntType, func(arg ref.Val) (int64, bool) {
			value, ok := arg.(types.Int)
			return int64(value), ok
		}),
		workWrite("putFloat", cel.DoubleType, func(arg ref.Val) (int64, bool) {
			value, ok := strategyNumber(arg)
			return int64(math.Float64bits(value)), ok
		}),
	}
}

func workRead(name string, result *cel.Type, decode func(int64) ref.Val) cel.EnvOption {
	return cel.Function(name, cel.MemberOverload("boji_work_"+name, []*cel.Type{strategyWorkType, cel.IntType}, result,
		cel.BinaryBinding(func(receiver, arg ref.Val) ref.Val {
			w, ok := receiver.(*strategyWork)
			index, valid := arg.(types.Int)
			if !ok || !valid || index < 0 || index >= strategyWorkSize {
				return types.NewErr("work.%s 需要 0 至 %d 的整数下标。", name, strategyWorkSize-1)
			}
			return decode(w.get(int(index)))
		})))
}

func workWrite(name string, input *cel.Type, encode func(ref.Val) (int64, bool)) cel.EnvOption {
	return cel.Function(name, cel.MemberOverload("boji_work_"+name, []*cel.Type{strategyWorkType, cel.IntType, input}, strategyWorkType,
		cel.FunctionBinding(func(args ...ref.Val) ref.Val {
			w, ok := args[0].(*strategyWork)
			index, indexOK := args[1].(types.Int)
			bits, valueOK := encode(args[2])
			if !ok || !indexOK || index < 0 || index >= strategyWorkSize || !valueOK {
				return types.NewErr("work.%s 需要 0 至 %d 的整数下标和有限的 %s。", name, strategyWorkSize-1, input.TypeName())
			}
			return w.put(int(index), bits)
		})))
}

func strategyWorkCost() cel.ProgramOption {
	constantCost := uint64(strategyPutCost)
	cost := func([]ref.Val, ref.Val) *uint64 { return &constantCost }
	return cel.CostTrackerOptions(interpreter.OverloadCostTracker("boji_work_put", cost),
		interpreter.OverloadCostTracker("boji_work_putFloat", cost))
}
