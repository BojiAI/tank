package main

import (
	"fmt"
	"math"
	"reflect"

	"cel.dev/cel-go/cel"
	"cel.dev/cel-go/common/types"
	"cel.dev/cel-go/common/types/ref"
)

const (
	strategyQueryBudget   = 192
	projectileQueryPoints = 4
	moveQueryPoints       = 8
)

var strategyArenaType = cel.OpaqueType("leqra.Arena")

// The runtime receives a scoped query interface for each decision.
type strategyArena struct {
	queries          strategyQueries
	remaining        int
	exhausted        bool
	functionMeter    *cel.EvalDetails // Live cost for this decision, including the enclosing CEL expression.
	records          *strategyRecordBuffer
	lastFunctionCost uint64
}

func strategyArenaOptions() []cel.EnvOption {
	// CEL and author-defined functions spend the same points for each primitive.
	publicQuery := func(name string, params []*cel.Type, run func(*strategyArena, []ref.Val) ref.Val) cel.EnvOption {
		return strategyQuery(name, strategyFuncSignatures[name].points, params, run)
	}
	return []cel.EnvOption{
		cel.Variable("arena", strategyArenaType),
		publicQuery("bulletAt", []*cel.Type{cel.IntType}, (*strategyArena).bulletAt),
		publicQuery("weaponLaunch", []*cel.Type{cel.StringType, cel.DoubleType, cel.DoubleType, cel.IntType}, (*strategyArena).weaponLaunch),
		publicQuery("weaponSegment", []*cel.Type{cel.StringType, cel.IntType, cel.DoubleType, cel.DoubleType, cel.DoubleType, cel.DoubleType, cel.IntType}, (*strategyArena).weaponSegment),
		publicQuery("shotMuzzle", []*cel.Type{cel.DoubleType, cel.DoubleType}, (*strategyArena).shotMuzzle),
		publicQuery("shotSegment", []*cel.Type{cel.DoubleType, cel.DoubleType, cel.DoubleType, cel.DoubleType, cel.DoubleType}, (*strategyArena).shotSegment),
		publicQuery("traceWall", []*cel.Type{cel.DoubleType, cel.DoubleType, cel.DoubleType, cel.DoubleType, cel.DoubleType}, (*strategyArena).traceWall),
		publicQuery("traceMove", []*cel.Type{cel.DoubleType, cel.DoubleType, cel.DoubleType, cel.IntType}, (*strategyArena).traceMove),
	}
}

func strategyQuery(name string, cost int, params []*cel.Type, run func(*strategyArena, []ref.Val) ref.Val) cel.EnvOption {
	return cel.Function(name, cel.MemberOverload("leqra_arena_"+name,
		append([]*cel.Type{strategyArenaType}, params...), cel.MapType(cel.StringType, cel.DynType),
		cel.FunctionBinding(func(args ...ref.Val) ref.Val {
			arena, ok := args[0].(*strategyArena)
			if !ok {
				return types.NewErr("战场查询只在对局中可用。")
			}
			if err := arena.spendQueryPoints(cost); err != nil {
				return types.WrapErr(err)
			}
			return run(arena, args[1:])
		})))
}

func (a *strategyArena) Type() ref.Type { return strategyArenaType }
func (a *strategyArena) Value() any     { return a }
func (a *strategyArena) ConvertToNative(reflect.Type) (any, error) {
	return nil, fmt.Errorf("cannot convert arena to a native value")
}
func (a *strategyArena) ConvertToType(t ref.Type) ref.Val {
	switch t {
	case strategyArenaType:
		return a
	case types.TypeType:
		return strategyArenaType
	default:
		return types.NewErr("无效的战场查询类型。")
	}
}
func (a *strategyArena) Equal(other ref.Val) ref.Val {
	b, ok := other.(*strategyArena)
	return types.Bool(ok && a == b)
}

func strategyResult(fields map[string]any) ref.Val {
	return strategyValueAdapter{}.NativeToValue(fields)
}

func strategyNumber(value ref.Val) (float64, bool) {
	n, ok := value.(types.Double)
	return float64(n), ok && !math.IsNaN(float64(n)) && !math.IsInf(float64(n), 0)
}

// Simulation queries return values so CEL has no access to the live game.
type strategyQueries interface {
	bulletAt(index int64) map[string]any
	route(x, y float64) map[string]any
	aim(target int64, reflectShot bool, lead float64) map[string]any
	weaponLaunch(kind string, dx, dy float64, pellet int) map[string]any
	weaponSegment(kind string, owner int, x, y, dx, dy float64, skip uint8) map[string]any
	shotMuzzle(dirX, dirY float64) map[string]any
	shotSegment(x, y, dirX, dirY, distance float64) map[string]any
	traceMove(x, y, drive float64, ticks int) map[string]any
	traceWall(x1, y1, x2, y2, radius float64) map[string]any
	avoid(x, y, drive float64) map[string]any
	objective() map[string]any
}

func (a *strategyArena) route(args []ref.Val) ref.Val {
	x, xOK := strategyNumber(args[0])
	y, yOK := strategyNumber(args[1])
	if xOK && yOK {
		if result := a.queries.route(x, y); result != nil {
			return strategyResult(result)
		}
	}
	return types.NewErr("route 需要有限坐标。")
}

func (a *strategyArena) aim(args []ref.Val) ref.Val {
	goal, idOK := args[0].(types.Int)
	reflectShot, reflectOK := args[1].(types.Bool)
	lead, leadOK := strategyNumber(args[2])
	if !idOK || !reflectOK || !leadOK {
		return types.NewErr("aim 需要坦克编号、是否反弹和有限提前量。")
	}
	return strategyResult(a.queries.aim(int64(goal), bool(reflectShot), lead))
}

func (a *strategyArena) avoid(args []ref.Val) ref.Val {
	x, xOK := strategyNumber(args[0])
	y, yOK := strategyNumber(args[1])
	drive, driveOK := strategyNumber(args[2])
	if !xOK || !yOK || !driveOK {
		return types.NewErr("avoid 需要有限方向和油门。")
	}
	return strategyResult(a.queries.avoid(x, y, drive))
}

func (a *strategyArena) objective(_ []ref.Val) ref.Val {
	return strategyResult(a.queries.objective())
}
