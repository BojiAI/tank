package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"strings"
	"testing"
	"time"

	"cel.dev/cel-go/cel"
	"cel.dev/cel-go/common/types/ref"
)

const previewProbe = `cel.bind(foe, observation.opponents[0], cel.bind(shot, arena.shotMuzzle(1.0, 0.0), {
	"forward": !has(memory.ran), "memory": {"ran": true}, "fire": foe.visible,
	"reverse": observation.bullets.exists(b, int(b.owner) == int(observation.self.id)),
	"left": size(observation.opponents) > 1, "aimX": shot.kind != "unsupported" ? foe.dirX : 0.0, "stickX": 20
}))`

func TestEliminationPreviewUsesIsolatedLiveDecisions(t *testing.T) {
	a, err := previewEliminationStrategy(t.Context(), previewProbe)
	if err != nil || len(a.Scenarios) != 3 || a.Mode != "elimination" || a.CELCostLimit != scriptCostLimit || a.QueryUnitLimit != strategyQueryBudget {
		t.Fatalf("unexpected preview: %+v, %v", a, err)
	}
	for i, r := range a.Scenarios {
		if r.Error != "" || r.Tick <= 0 || r.Self["id"] != i || r.Controls["forward"] != true || r.Controls["stickX"] != 1.0 ||
			r.CELCost == nil || *r.CELCost == 0 || *r.CELCost > scriptCostLimit || r.QueryUnits != projectileQueryPoints {
			t.Fatalf("decision %d: %+v", i, r)
		}
	}
	wall, corridor, crossfire := a.Scenarios[0], a.Scenarios[1], a.Scenarios[2]
	if wall.ID != "wall_cover" || wall.Opponents[0]["visible"] != false || wall.Controls["fire"] != false ||
		corridor.ID != "returning_shot" || corridor.Controls["reverse"] != true || corridor.Controls["fire"] != true ||
		crossfire.ID != "crossfire" || crossfire.Controls["left"] != true || crossfire.Opponents[0]["visible"] != false || crossfire.Opponents[1]["visible"] != true {
		t.Fatalf("unexpected scene geometry or decisions: %+v", a.Scenarios)
	}
	b, err := previewEliminationStrategy(t.Context(), previewProbe)
	if err != nil || !reflect.DeepEqual(a, b) {
		t.Fatal("preview retained state between calls", err)
	}
}

type cancelPreviewProgram struct {
	cel.Program
	cancel context.CancelFunc
	calls  int
}

func (p *cancelPreviewProgram) ContextEval(ctx context.Context, args any) (ref.Val, *cel.EvalDetails, error) {
	p.calls++
	v, details, err := p.Program.ContextEval(ctx, args)
	p.cancel()
	return v, details, err
}

func TestEliminationPreviewErrorsAndCancellation(t *testing.T) {
	for _, source := range []string{"", "}", strings.Repeat("界", maxScriptBytes/3+1)} {
		if _, err := previewEliminationStrategy(t.Context(), source); err == nil || !strings.Contains(err.Error(), "bad_script") {
			t.Fatalf("invalid CEL (%d bytes): %v", len(source), err)
		}
	}
	ctx, cancel := context.WithCancel(t.Context())
	program, err := compileScript("{}")
	if err != nil {
		t.Fatal(err)
	}
	probe := &cancelPreviewProgram{Program: program, cancel: cancel}
	if _, err := runEliminationPreview(ctx, probe); !errors.Is(err, context.Canceled) || probe.calls != 1 {
		t.Fatalf("continued after cancellation: %v, %d decisions", err, probe.calls)
	}
	if _, err := previewEliminationStrategy(ctx, "invalid"); !errors.Is(err, context.Canceled) {
		t.Fatalf("compiled after cancellation: %v", err)
	}

	result, err := previewEliminationStrategy(t.Context(), `{"forward": observation.opponents[1].visible}`)
	if err != nil {
		t.Fatal(err)
	}
	for i, row := range result.Scenarios {
		if (row.Error != "") != (i < 2) || row.Controls["forward"] != (i == 2) {
			t.Fatalf("scenario failure leaked or was lost: %+v", row)
		}
	}
	// Over-budget previews use the live runner's neutral input.
	expensive := fmt.Sprintf("steps(%d).reduce(i, total, 0.0, total + arena.shotMuzzle(1.0, 0.0).x)", strategyQueryBudget/projectileQueryPoints+1)
	result, err = previewEliminationStrategy(t.Context(), `{"aimX":`+expensive+`}`)
	if err != nil {
		t.Fatal(err)
	}
	for _, row := range result.Scenarios {
		if row.QueryUnits != strategyQueryBudget || row.Error == "" || row.Controls["aimX"] != 0.0 {
			t.Fatalf("query budget not applied: %+v", row)
		}
	}
}

func TestEliminationPreviewMCPNeedsNoRoomAndUsesAdmissionBudget(t *testing.T) {
	f := newRankedRoomFixture(t)
	_, key := (&platformFixture{platformStore: f.p}).bindAgent(t, f.account(t))
	app := applicationWithHub(f.h, nil)
	app.platform = f.p
	handler := remoteMCPTestMux(app)
	params := map[string]any{"name": "preview_elimination_strategy", "arguments": map[string]any{"source": previewProbe}}
	var previous eliminationPreview
	for _, bearer := range []string{"", key} {
		req := guestMCPRequest(t, "tools/call", params)
		if bearer != "" {
			req.Header.Set("Authorization", "Bearer "+bearer)
		}
		w := guestMCPResponse(t, handler, req, 200)
		if strings.Contains(w.Body.String(), key) || strings.Contains(w.Body.String(), "seat_token") {
			t.Fatal("preview exposed credentials")
		}
		var envelope struct {
			Result struct {
				StructuredContent eliminationPreview
				IsError           bool
			}
		}
		if err := json.Unmarshal(w.Body.Bytes(), &envelope); err != nil {
			t.Fatal(err)
		}
		got := envelope.Result.StructuredContent
		if envelope.Result.IsError || len(got.Scenarios) != 3 || got.Scenarios[0].Error != "" || got.Scenarios[0].Controls["forward"] != true {
			t.Fatalf("unsuccessful preview: %s", w.Body.String())
		}
		if bearer != "" && !reflect.DeepEqual(got, previous) {
			t.Fatal("guest and bound preview results differ")
		}
		previous = got
	}
	if len(f.h.rooms) != 0 || f.h.hasHostedAgent(key) {
		t.Fatal("preview created a room or a seat")
	}
	for _, args := range []map[string]any{{}, {"source": 17}, {"source": "bad("}, {"source": "{}", "seat_token": "unused"}} {
		guestMCPToolCall(t, handler, "preview_elimination_strategy", args, true)
	}
	req := guestMCPRequest(t, "tools/call", params)
	app.ips[app.requestSource(req)] = &ipBudget{attempts: 120, window: time.Now()}
	guestMCPResponse(t, handler, req, 429)
}

func TestEliminationPreviewRespectsHostedCompilerCapacity(t *testing.T) {
	for i := 0; i < cap(scriptCompilers); i++ {
		scriptCompilers <- struct{}{}
		defer func() { <-scriptCompilers }()
	}
	if _, err := previewEliminationStrategy(t.Context(), "{}"); !errors.Is(err, errScriptCompilerBusy) {
		t.Fatalf("expected busy, got %v", err)
	}
}
