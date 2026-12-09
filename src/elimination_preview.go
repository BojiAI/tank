package main

import (
	"context"
	"fmt"
	"math"

	"cel.dev/cel-go/cel"
	"cel.dev/cel-go/common/types/ref"
)

type eliminationPreview struct {
	Mode           string                  `json:"mode"`
	CELCostLimit   int                     `json:"celCostLimit"`
	QueryUnitLimit int                     `json:"queryUnitLimit"`
	Scenarios      []eliminationPreviewRow `json:"scenarios"`
}

type eliminationPreviewRow struct {
	ID         string           `json:"id"`
	Summary    string           `json:"summary"`
	Tick       int              `json:"tick"`
	Self       map[string]any   `json:"self"`
	Opponents  []map[string]any `json:"opponents"`
	Bullets    []map[string]any `json:"bullets"`
	Controls   map[string]any   `json:"controls"`
	QueryUnits int              `json:"queryUnits"`
	CELCost    *uint64          `json:"celCost,omitempty"`
	Error      string           `json:"error,omitempty"`
}

// Each pose uses cell centers, ordered by seat ID. The pilot changes seats
// between scenes. All snapshots share the same small, connected maze.
type previewPose struct {
	column, row int
	heading     float64
}
type eliminationScene struct {
	id, summary   string
	pilot         int
	poses         []previewPose
	returningShot bool
}

var eliminationScenes = [...]eliminationScene{
	{"wall_cover", "对手在隔墙另一侧，双方之间有绕行通路。", 0, []previewPose{{1, 1, 0}, {2, 1, math.Pi}}, false},
	{"returning_shot", "走廊内，自己打出的炮弹已从东侧墙面反弹。", 1, []previewPose{{1, 2, 0}, {3, 2, 0}}, true},
	{"crossfire", "两名对手位于东西两侧，距离和视线条件不同。", 2, []previewPose{{1, 1, 0}, {4, 1, math.Pi}, {2, 1, math.Pi}}, false},
}

func (s eliminationScene) game() *Game {
	g := newGame(1)
	g.Phase, g.Generation, g.Tick = "playing", 1, 120
	g.Clock -= float64(g.Tick) * tickDT
	const width, height = 5 * cellSize, 3 * cellSize
	horizontal := func(x, y, length float64) Wall {
		return Wall{x - wallSize/2, y - wallSize/2, length + wallSize, wallSize, "h", y}
	}
	vertical := func(x, y, length float64) Wall {
		return Wall{x - wallSize/2, y - wallSize/2, wallSize, length + wallSize, "v", x}
	}
	g.World = World{Cols: 5, Rows: 3, Width: width, Height: height, Walls: []Wall{
		horizontal(0, 0, width), horizontal(0, height, width),
		vertical(0, 0, height), vertical(width, 0, height),
		vertical(2*cellSize, cellSize, cellSize), horizontal(2*cellSize, 2*cellSize, 3*cellSize),
	}}
	for id, pose := range s.poses {
		x, y := g.cellCenter(pose.row*g.World.Cols + pose.column)
		g.Tanks[id] = &Tank{ID: id, Alive: true, SpawnSerial: 1, X: x, Y: y, Angle: pose.heading, R: tankRadius}
	}
	if s.returningShot {
		tank := g.Tanks[s.pilot]
		tank.ShotSerial = 1
		g.Bullets = append(g.Bullets, &Bullet{ID: 1, Owner: tank.ID, SpawnSerial: 1, ShotSerial: 1, Target: -1,
			X: tank.X + cellSize, Y: tank.Y, VX: -regularSpeed, R: regularRadius, Age: .5, Life: regularLifetime - .5, Bounces: 1})
	}
	return g
}

// Only the preview decorates the program. Capture the exact observation and
// budgets of the live driver without evaluating the source a second time.
type previewProgram struct {
	cel.Program
	ctx context.Context
	row *eliminationPreviewRow
}

func (p previewProgram) Eval(vars any) (ref.Val, *cel.EvalDetails, error) {
	args := vars.(map[string]any)
	obs := args["observation"].(map[string]any)
	p.row.Self = obs["self"].(map[string]any)
	p.row.Opponents = obs["opponents"].([]map[string]any)
	p.row.Bullets = obs["bullets"].(*scriptBulletList).observations()
	arena := args["arena"].(*strategyArena)
	out, details, err := p.Program.ContextEval(p.ctx, vars)
	p.row.CELCost = details.ActualCost()
	p.row.QueryUnits = strategyQueryBudget - arena.remaining
	return out, details, err
}

func (s eliminationScene) preview(ctx context.Context, program cel.Program) eliminationPreviewRow {
	g := s.game()
	row := eliminationPreviewRow{ID: s.id, Summary: s.summary, Tick: g.Tick}
	driver := newStrategyDriver(previewProgram{program, ctx, &row})
	input, err := driver.controls(g, &strategyFrame{}, s.pilot, 1)
	if err != nil {
		row.Error = shortScriptMessage(err.Error())
	}
	row.Controls = map[string]any{
		"forward": input.Forward, "reverse": input.Reverse, "left": input.Left, "right": input.Right, "fire": input.Fire,
		"aimOnly": input.AimOnly, "aimX": input.AimX, "aimY": input.AimY, "stickX": input.StickX, "stickY": input.StickY,
	}
	return row
}

func previewEliminationStrategy(ctx context.Context, source string) (eliminationPreview, error) {
	if err := ctx.Err(); err != nil {
		return eliminationPreview{}, err
	}
	// Share the hosted script admission budget. A request occupies one slot
	// through its three decisions, bounding anonymous CPU work process-wide.
	select {
	case scriptCompilers <- struct{}{}:
		defer func() { <-scriptCompilers }()
	default:
		return eliminationPreview{}, errScriptCompilerBusy
	}
	program, err := compileScript(source)
	if err != nil {
		return eliminationPreview{}, fmt.Errorf("bad_script: %s", shortScriptMessage(err.Error()))
	}
	return runEliminationPreview(ctx, program)
}

func runEliminationPreview(ctx context.Context, program cel.Program) (eliminationPreview, error) {
	result := eliminationPreview{Mode: "elimination", CELCostLimit: scriptCostLimit, QueryUnitLimit: strategyQueryBudget}
	for _, scene := range eliminationScenes {
		if err := ctx.Err(); err != nil {
			return eliminationPreview{}, err
		}
		result.Scenarios = append(result.Scenarios, scene.preview(ctx, program))
	}
	if err := ctx.Err(); err != nil {
		return eliminationPreview{}, err
	}
	return result, nil
}
