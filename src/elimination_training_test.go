package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

const trainingPath = "/api/training/elimination"

func postTraining(handler http.Handler, path, body, media, origin string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(http.MethodPost, path, strings.NewReader(body))
	if media != "" {
		r.Header.Set("Content-Type", media)
	}
	if origin != "" {
		r.Header.Set("Origin", origin)
	}
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, r)
	return w
}

func TestEliminationTrainingPracticesBeforeAdmissionAndRepeatsBothStarts(t *testing.T) {
	h := newHub(1)
	app := applicationWithHub(h, nil)
	handler := app.handler()
	payload, _ := json.Marshal(eliminationTrainingInput{Source: trialSelfHit})
	w := postTraining(handler, trainingPath, string(payload), "application/json", "")
	if w.Code != 200 || w.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("anonymous practice: %d %s", w.Code, w.Body)
	}
	var report eliminationTrainingReport
	if err := json.Unmarshal(w.Body.Bytes(), &report); err != nil {
		t.Fatal(err)
	}
	if report.Status != "complete" || report.Opponent != "normal" || report.Seed < 1 || report.Seed > maxTrialSeed ||
		report.Rounds[0].Start != 1 || report.Rounds[1].Start != 2 || report.Totals.Wins+report.Totals.Draws+report.Totals.Losses != 2*trainingDefaultMaps {
		t.Fatalf("unexpected training series: %+v", report)
	}
	if len(report.Rounds) != 16 {
		t.Fatalf("got %d rounds, want 16", len(report.Rounds))
	}
	var stats eliminationTrialStats
	for i, round := range report.Rounds {
		if round.Start != i%2+1 || round.Seed != (report.Seed-1+int64(i/2))%maxTrialSeed+1 {
			t.Fatal("map and start order differ", round)
		}
		stats.add(round.Stats)
		if round.PlayTicks <= 0 || round.Result == "error" || round.Reason == "" {
			t.Fatal(round)
		}
	}
	if stats != report.Totals || len(h.rooms) != 0 {
		t.Fatal("summary or admission changed", stats, report.Totals, len(h.rooms))
	}
	if w := postTraining(handler, trainingPath, string(payload), "application/json", ""); w.Code != 429 || w.Header().Get("Retry-After") == "" {
		t.Fatal("training skipped public cooldown", w.Code, w.Body)
	}
	// Use a separate service to replay the newly allocated seed without waiting.
	replay, _, problem := new(eliminationTrainingService).run(t.Context(), "pilot", eliminationTrainingInput{Source: trialSelfHit, Seed: &report.Seed})
	if problem != nil || !reflect.DeepEqual(replay, &report) {
		t.Fatal("unchanged submission did not replay", replay, problem)
	}
}

func TestEliminationTrainingRejectsInvalidInputAndRoomCredentials(t *testing.T) {
	a := applicationWithHub(newHub(1), nil)
	handler := a.handler()
	for _, tc := range []struct {
		path, body, media, origin string
		code                      int
	}{
		{trainingPath, `{"source":"{}"}`, "", "", 415},
		{trainingPath, `{"source":"{}"}`, "application/json", "https://foreign.example", 403},
		{trainingPath + "?seed=5", `{"source":"{}"}`, "application/json", "", 400},
		{trainingPath, `{"room":"X","token":"host","source":"{}"}`, "application/json", "", 400},
		{trainingPath, `{"opponent":"dumb"}`, "application/json", "", 400},
		{trainingPath, `{"source":"   "}`, "application/json", "", 400},
		{trainingPath, `{"source":"{}","opponent":"someone-elses-agent"}`, "application/json", "", 400},
		{trainingPath, `{"source":"{}","maps":13}`, "application/json", "", 400},
		{trainingPath, `{"source":"{}","seed":0}`, "application/json", "", 400},
		{trainingPath, `{"source":"{}","seed":2147483647}`, "application/json", "", 400},
		{trainingPath, `{"source":"{}","seed":1.2}`, "application/json", "", 400},
		{trainingPath, `{"source":"{}","seed":null}`, "application/json", "", 400},
		{trainingPath, `{"source":"` + strings.Repeat(" ", maxScriptMessageBytes) + `"}`, "application/json", "", 413},
		{trainingPath, `{"source":"` + strings.Repeat("a", maxScriptBytes+1) + `"}`, "application/json", "", 400},
		{trainingPath, `{"source":"not_a_defined_variable"}`, "application/json", "", 400},
	} {
		if w := postTraining(handler, tc.path, tc.body, tc.media, tc.origin); w.Code != tc.code {
			t.Fatalf("%s: HTTP %d want %d: %s", tc.path, w.Code, tc.code, w.Body)
		}
	}
	if old := postTraining(handler, "/api/rooms/elimination-trial", `{"room":"X","token":"host"}`, "application/json", ""); old.Code != 404 && old.Code != 405 {
		t.Fatalf("room rehearsal still exposed: HTTP %d", old.Code)
	}
}

func TestEliminationTrainingRedactsOfficialOpponentDiagnostics(t *testing.T) {
	report := eliminationTrainingReport{Opponent: "hard"}
	pair := eliminationTrialResult{Seed: 42, Runs: [2]eliminationTrialRun{
		{SeatOrder: [2]int{0, 1}},
		{SeatOrder: [2]int{1, 0}, Failures: []eliminationTrialFailure{
			{Side: 1, Tick: 9, Message: "internal planner diagnostic"},
			{Side: 0, Tick: 9, Message: "player script diagnostic"},
		}},
	}}
	report.addTrainingPair(pair)
	failures := report.Rounds[1].Failures
	if report.Status != "invalid" || len(failures) != 2 ||
		failures[0] != (eliminationTrainingFailure{"opponent", 9, "官方陪练执行失败。"}) ||
		failures[1] != (eliminationTrainingFailure{"pilot", 9, "player script diagnostic"}) {
		t.Fatalf("unexpected public diagnostics: %+v", failures)
	}
}

func TestEliminationTrainingReportsOnlyCompletedRoundsAndOwnRuntimeErrors(t *testing.T) {
	var service eliminationTrainingService
	seed, one := int64(42), 1
	// The first start exercises an error, the second completes independently.
	report, _, problem := service.run(t.Context(), "agent", eliminationTrainingInput{
		Source:   `{"fire": observation.self.id == 0 ? observation.unknownControl : true}`,
		Opponent: "easy", Seed: &seed, Maps: &one,
	})
	if problem != nil {
		t.Fatal(problem)
	}
	failed, played := report.Rounds[0], report.Rounds[1]
	if report.Status != "invalid" || failed.Result != "error" || failed.Reason != "script_error" || len(failed.Failures) != 1 ||
		failed.Failures[0].Side != "pilot" || failed.Failures[0].Tick < 1 || !strings.Contains(failed.Failures[0].Message, "unknownControl") {
		t.Fatal("missing private execution diagnostic", report)
	}
	if report.Totals != played.Stats || report.Totals.Wins+report.Totals.Draws+report.Totals.Losses != 1 {
		t.Fatal("failed round counted as a result", report)
	}
}

func TestEliminationTrainingBoundsParallelWorkAndReleasesQuota(t *testing.T) {
	var service eliminationTrainingService
	now := time.Now()
	var admitted atomic.Int32
	var workers sync.WaitGroup
	for i := 0; i < 16; i++ {
		workers.Go(func() {
			if _, problem := service.acquire("pilot", now); problem == nil {
				admitted.Add(1)
			}
		})
	}
	workers.Wait()
	if admitted.Load() != 1 {
		t.Fatalf("admitted %d requests simultaneously", admitted.Load())
	}
	if retry, problem := service.acquire("other", now); problem != errTrainingBusy || retry <= 0 {
		t.Fatal(retry, problem)
	}
	service.release()
	if retry, problem := service.acquire("other", now); problem != errTrainingBusy || retry <= 0 {
		t.Fatal(retry, problem)
	}
	if retry, problem := service.acquire("pilot", now.Add(trainingRest)); problem != errTrainingCooldown || retry <= 0 {
		t.Fatal(retry, problem)
	}
	if _, problem := service.acquire("other", now.Add(trainingCooldown)); problem != nil {
		t.Fatal(problem)
	}
	if _, ok := service.sources["pilot"]; ok {
		t.Fatal("expired source retained")
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	fresh := new(eliminationTrainingService)
	if report, _, problem := fresh.run(ctx, "canceled", eliminationTrainingInput{Source: "{}"}); report != nil || problem != errTrainingTimeout || fresh.busy || len(fresh.sources) != 0 {
		t.Fatal("canceled request acquired quota or returned a report", report, problem)
	}
}

func TestEliminationTrainingLeavesOfficialSeatScoresAndStandingsIntact(t *testing.T) {
	app, f, accounts := roundFixture(t)
	_, key := f.bindAgent(t, accounts[0])
	login, err := f.issueGameSession(rankedGame, key, true)
	if err != nil {
		t.Fatal(err)
	}
	pilot := fakeClient()
	app.hub.addClient(pilot)
	mmAction(t, app.hub, pilot, map[string]any{"type": "create", "game_session": login.GameSession})
	if pilot.room == nil {
		t.Fatal("missing official room")
	}
	scriptAction(t, app.hub, pilot, "script_upload", "{}")
	mmAction(t, app.hub, pilot, map[string]any{"type": "ready", "ready": true})
	p, room := pilot.player, pilot.room
	if !p.Ready || p.script == nil {
		t.Fatal("official strategy was not ready")
	}
	strategy, scores := p.script, room.Game.Scores
	app.hub.rounds.online([]roundRecord{{participant: p.identity.ParticipantID, mode: "elimination", result: "win"}})
	app.hub.rounds.flush(f.clock)
	before, _, err := app.hub.rounds.leaderboard("all", "online", 0)
	if err != nil || len(before) != 1 || before[0].Wins != 1 {
		t.Fatal("missing prior official result", before, err)
	}
	payload, _ := json.Marshal(eliminationTrainingInput{Source: trialSelfHit, Opponent: "dumb"})
	w := postTraining(app.handler(), trainingPath, string(payload), "application/json", "")
	if w.Code != 200 {
		t.Fatal(w.Code, w.Body)
	}
	if p.script != strategy || !p.Ready || p.script.runner.life != 0 || room.Game.Scores != scores || room.Game.Phase != "lobby" || room.Game.Tick != 0 {
		t.Fatal("training changed the official room or its ready strategy")
	}
	if _, n := room.Game.roomBoard.standings(nil, 0, true); n != 0 {
		t.Fatalf("training created %d official room standings", n)
	}
	app.hub.rounds.flush(f.clock)
	after, _, err := app.hub.rounds.leaderboard("all", "online", 0)
	if err != nil || !reflect.DeepEqual(before, after) {
		t.Fatal("training changed a player's official record", before, after, err)
	}
}

func TestEliminationTrainingTwelveMapsAgainstHard(t *testing.T) {
	seed, count := maxTrialSeed, 12
	report, _, problem := new(eliminationTrainingService).run(t.Context(), "pilot", eliminationTrainingInput{
		Source: trialSelfHit, Opponent: "hard", Seed: &seed, Maps: &count,
	})
	if problem != nil || report.Status != "complete" || len(report.Rounds) != 24 ||
		report.Rounds[2].Seed != 1 || report.Rounds[23].Seed != 11 {
		t.Fatalf("hard series did not cover 12 maps: %+v %v", report, problem)
	}
}
