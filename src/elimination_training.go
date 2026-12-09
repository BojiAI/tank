package main

import (
	"context"
	"encoding/json"
	"log"
	"maps"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"cel.dev/cel-go/cel"
)

const (
	trainingDeadline    = 6 * time.Second
	trainingDefaultMaps = 8
	trainingMaxMaps     = 12
	trainingCooldown    = 5 * time.Second
	trainingRest        = time.Second
)

var (
	errTrainingBusy     = &platformError{429, "training_busy", "训练场正在运行其他练习，请稍后重试。"}
	errTrainingCooldown = &platformError{429, "training_cooldown", "练习间隔较短，请稍后重试。"}
	errTrainingTimeout  = &platformError{503, "training_timeout", "训练已超时或取消。"}
)

type eliminationTrainingInput struct {
	Maps     *int   `json:"maps,omitempty" jsonschema:"地图数 1 至 12，默认 8；每张地图交换出生位打 2 回合"`
	Source   string `json:"source" jsonschema:"自行编写的完整 CEL 源码（最多 32768 个 UTF-8 字节）"`
	Opponent string `json:"opponent,omitempty" jsonschema:"内置陪练难度 dumb、easy、normal 或 hard，默认 normal"`
	Seed     *int64 `json:"seed,omitempty" jsonschema:"地图编号，1 至 2147483646，省略时随机抽取"`
}

type eliminationTrainingReport struct {
	Seed     int64                      `json:"seed"`
	Opponent string                     `json:"opponent"`
	Status   string                     `json:"status"`
	Totals   eliminationTrialStats      `json:"totals"`
	Rounds   []eliminationTrainingRound `json:"rounds"`
}

type eliminationTrainingRound struct {
	Seed      int64                        `json:"seed"`
	Start     int                          `json:"start"`
	Result    string                       `json:"result"`
	Reason    string                       `json:"reason"`
	PlayTicks int                          `json:"playTicks"`
	Stats     eliminationTrialStats        `json:"stats"`
	Failures  []eliminationTrainingFailure `json:"failures,omitempty"`
}

type eliminationTrainingFailure struct {
	Side    string `json:"side"`
	Tick    int    `json:"tick"`
	Message string `json:"message"`
}

// Both transports use this single bounded worker outside the room simulation.
// The inter-job rest also bounds the number of unexpired source entries.
type eliminationTrainingService struct {
	mu      sync.Mutex
	busy    bool
	next    time.Time
	sources map[string]time.Time
}

func (s *eliminationTrainingService) acquire(source string, now time.Time) (time.Duration, *platformError) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if until := s.sources[source]; now.Before(until) {
		return until.Sub(now), errTrainingCooldown
	}
	if s.busy {
		return trainingRest, errTrainingBusy
	}
	if now.Before(s.next) {
		return s.next.Sub(now), errTrainingBusy
	}
	if s.sources == nil {
		s.sources = make(map[string]time.Time)
	}
	maps.DeleteFunc(s.sources, func(_ string, until time.Time) bool { return !until.After(now) })
	s.sources[source] = now.Add(trainingCooldown)
	s.busy = true
	return 0, nil
}

func (s *eliminationTrainingService) release() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.busy = false
	s.next = time.Now().Add(trainingRest)
}

func (s *eliminationTrainingService) run(ctx context.Context, clientSource string, args eliminationTrainingInput) (*eliminationTrainingReport, time.Duration, *platformError) {
	if ctx.Err() != nil {
		return nil, 0, errTrainingTimeout
	}
	if len(args.Source) > maxScriptBytes || strings.TrimSpace(args.Source) == "" {
		return nil, 0, &platformError{400, "invalid_script", "请提供 1 至 " + strconv.Itoa(maxScriptBytes) + " 字节的 CEL 源码。"}
	}
	if args.Opponent == "" {
		args.Opponent = "normal"
	}
	opponent := builtInBotPrograms[args.Opponent]
	if opponent == nil {
		return nil, 0, &platformError{400, "invalid_opponent", "陪练难度须为 dumb、easy、normal 或 hard。"}
	}
	if args.Seed != nil && (*args.Seed < 1 || *args.Seed > maxTrialSeed) {
		return nil, 0, &platformError{400, "invalid_seed", "地图编号须在 1 至 2147483646 之间。"}
	}
	mapCount := trainingDefaultMaps
	if args.Maps != nil {
		mapCount = *args.Maps
	}
	if mapCount < 1 || mapCount > trainingMaxMaps {
		return nil, 0, &platformError{400, "invalid_maps", "每次训练请选择 1 至 12 张地图。"}
	}
	if retry, problem := s.acquire(clientSource, time.Now()); problem != nil {
		return nil, retry, problem
	}
	defer s.release()
	pilot, err := compileScript(args.Source)
	if err != nil {
		return nil, 0, &platformError{400, "invalid_script", shortScriptMessage(err.Error())}
	}
	var seed int64
	if args.Seed != nil {
		seed = *args.Seed
	} else {
		seeds, err := trialSeeds("", 1)
		if err != nil {
			return nil, 0, &platformError{503, "training_unavailable", "暂时无法生成训练地图。"}
		}
		seed = seeds[0]
	}
	rules := defaultRules()
	rules.MapSize, rules.PickupRate, rules.TimeLimit, rules.ScoreTarget = "standard", "normal", 75, 1
	report := &eliminationTrainingReport{Status: "complete", Seed: seed, Opponent: args.Opponent}
	report.Rounds = make([]eliminationTrainingRound, 0, 2*mapCount)
	for offset := 0; offset < mapCount; offset++ {
		mapSeed := (seed-1+int64(offset))%maxTrialSeed + 1
		trialContext, cancel := context.WithTimeout(ctx, trainingDeadline)
		pair, err := runEliminationTrial(trialContext, mapSeed, rules, [2]cel.Program{pilot, opponent})
		expired := trialContext.Err() != nil
		cancel()
		if expired {
			return nil, 0, errTrainingTimeout
		}
		if err != nil {
			return nil, 0, &platformError{503, "training_unavailable", "训练场暂时无法完成本次练习。"}
		}
		report.addTrainingPair(pair)
	}
	return report, 0, nil
}

func (report *eliminationTrainingReport) addTrainingPair(pair eliminationTrialResult) {
	for _, run := range pair.Runs {
		report.Rounds = append(report.Rounds, eliminationTrainingRound{Seed: pair.Seed})
		round := &report.Rounds[len(report.Rounds)-1]
		round.Start = slices.Index(run.SeatOrder[:], 0) + 1
		round.PlayTicks, round.Reason, round.Stats = run.PlayTicks, run.Reason, run.Stats[0]
		switch {
		case len(run.Failures) > 0:
			report.Status, round.Result = "invalid", "error"
			for _, f := range run.Failures {
				if f.Side == 1 {
					log.Printf("training opponent %q failed on seed %d at tick %d: %s", report.Opponent, pair.Seed, f.Tick, f.Message)
					round.Failures = append(round.Failures, eliminationTrainingFailure{"opponent", f.Tick, "官方陪练执行失败。"})
				} else {
					round.Failures = append(round.Failures, eliminationTrainingFailure{"pilot", f.Tick, f.Message})
				}
			}
			continue
		case run.Winner == nil:
			round.Result = "draw"
		case *run.Winner == 0:
			round.Result = "win"
		default:
			round.Result = "loss"
		}
		report.Totals.add(round.Stats)
	}
}

func (a *App) trainElimination(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("Cross-Origin-Resource-Policy", "same-origin")
	if origins := r.Header.Values("Origin"); len(origins) > 1 || len(origins) == 1 && !validOrigin(r, a.origins) {
		accountError(w, 403, "origin_not_allowed", "请求来源未获允许。")
		return
	}
	if r.URL.RawQuery != "" {
		accountError(w, 400, "invalid_request", "请在 JSON 正文中传递训练参数。")
		return
	}
	release, ok := a.reserveGuestRequest(r)
	if !ok {
		w.Header().Set("Retry-After", "60")
		accountError(w, 429, errPlatformRate.code, errPlatformRate.message)
		return
	}
	defer release()
	var args eliminationTrainingInput
	if problem := decodeJSONFields(w, r, maxScriptMessageBytes, []string{"source", "opponent", "seed", "maps"}, &args); problem != nil {
		accountError(w, problem.status, problem.code, problem.message)
		return
	}
	_ = http.NewResponseController(w).SetWriteDeadline(time.Now().Add(trainingDeadline*trainingMaxMaps + 5*time.Second))
	report, retry, problem := a.training.run(r.Context(), a.requestSource(r), args)
	if problem != nil {
		if retry > 0 {
			w.Header().Set("Retry-After", strconv.Itoa(int((retry+time.Second-1)/time.Second)))
		}
		accountError(w, problem.status, problem.code, problem.message)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(report)
}
