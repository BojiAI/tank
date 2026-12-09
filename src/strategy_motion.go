package main

import (
	"math"

	"cel.dev/cel-go/common/types"
	"cel.dev/cel-go/common/types/ref"
)

const maxTraceMoveTicks = 30

func (a *strategyArena) traceMove(args []ref.Val) ref.Val {
	x, xOK := strategyNumber(args[0])
	y, yOK := strategyNumber(args[1])
	drive, driveOK := strategyNumber(args[2])
	ticks, ticksOK := args[3].(types.Int)
	if !xOK || !yOK || x == 0 && y == 0 || !driveOK || drive < -1 || drive > 1 || !ticksOK || ticks < 1 || ticks > maxTraceMoveTicks {
		return types.NewErr("traceMove 需要有限非零方向、−1 至 1 的油门和 1 至 30 的整数步数。")
	}
	return strategyResult(a.queries.traceMove(x, y, drive, int(ticks)))
}

func (a *gameStrategyQueries) traceMove(dirX, dirY, drive float64, ticks int) map[string]any {
	// Convert the candidate into controls available to a real CEL pilot.
	// Steering-only and reverse use the same tank turn rate as forward stick input.
	y, x := math.Sincos(math.Atan2(dirY, dirX))
	in := Input{StickX: x, StickY: y, AimOnly: drive <= 0, Reverse: drive < 0}
	if drive > 0 {
		in.StickX *= drive
		in.StickY *= drive
	}
	t := a.tank
	t.AI = nil // Rematerializing inside a wall must not reset a live planner.
	blocked := false
	for range ticks {
		// The live simulation advances this speed effect before applying movement.
		t.StarmanTime = math.Max(0, t.StarmanTime-tickDT)
		if a.terrain.driveTank(&t, in, tickDT) {
			blocked = true
		}
	}
	return map[string]any{"x": t.X, "y": t.Y, "bodyAngle": bodyHeading(t.Angle, t.BodyAngle, t.IndependentAim), "blocked": blocked}
}
