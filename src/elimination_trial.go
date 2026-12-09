package main

import (
	"context"
	"errors"
	"math"
	"time"

	"cel.dev/cel-go/cel"
)

// Every player index in the public result refers to the original program
// order (0 = A, 1 = B), including failures in the reversed leg.
type eliminationTrialResult struct {
	Seed   int64                    `json:"seed"`
	Runs   [2]eliminationTrialRun   `json:"runs"`
	Totals [2]eliminationTrialStats `json:"totals"`
}

type eliminationTrialRun struct {
	SeatOrder [2]int                    `json:"seatOrder"` // seat -> program index
	Tick      int                       `json:"tick"`      // authoritative tick, including countdown
	PlayTicks int                       `json:"playTicks"` // live simulation time in 1/60 seconds
	Reason    string                    `json:"reason"`
	Winner    *int                      `json:"winner"` // nil on a draw or invalid sample
	Stats     [2]eliminationTrialStats  `json:"stats"`
	Failures  []eliminationTrialFailure `json:"failures,omitempty"`
}

type eliminationTrialFailure struct {
	Side    int    `json:"side"`
	Tick    int    `json:"tick"`
	Message string `json:"message"`
}

type eliminationTrialStats struct {
	Wins          int `json:"wins"`
	Losses        int `json:"losses"`
	Draws         int `json:"draws"`
	Eliminations  int `json:"eliminations"`
	Deaths        int `json:"deaths"`
	SelfDestructs int `json:"selfDestructs"`
}

func (s *eliminationTrialStats) add(other eliminationTrialStats) {
	s.Wins += other.Wins
	s.Losses += other.Losses
	s.Draws += other.Draws
	s.Eliminations += other.Eliminations
	s.Deaths += other.Deaths
	s.SelfDestructs += other.SelfDestructs
}

// Run one authoritative elimination round per leg; a timeout draw is a
// complete sample. A fresh seeded game and fresh drivers in each leg preserve
// the maze and spawn slots while resetting strategy memory and control edges.
func runEliminationTrial(ctx context.Context, seed int64, rules MatchRules, programs [2]cel.Program) (eliminationTrialResult, error) {
	if err := ctx.Err(); err != nil {
		return eliminationTrialResult{}, err
	}
	if rules.Infinity || rules.Mode != "elimination" {
		return eliminationTrialResult{}, errors.New("对照试验仅支持固定迷宫淘汰赛。")
	}
	if err := validateRules(rules); err != nil {
		return eliminationTrialResult{}, err
	}
	if programs[0] == nil || programs[1] == nil {
		return eliminationTrialResult{}, errors.New("两方都需要已编译的策略。")
	}
	result := eliminationTrialResult{Seed: seed}
	for leg, order := range [2][2]int{{0, 1}, {1, 0}} {
		run, err := runEliminationLeg(ctx, seed, rules, programs, order)
		if err != nil {
			return eliminationTrialResult{}, err
		}
		result.Runs[leg] = run
	}
	// Retain both leg reports for diagnosis, but publishing a single good leg
	// would favor the side whose script failed at its unfavorable spawn.
	if len(result.Runs[0].Failures) != 0 || len(result.Runs[1].Failures) != 0 {
		return result, nil
	}
	for _, run := range result.Runs {
		for side, stats := range run.Stats {
			result.Totals[side].add(stats)
		}
	}
	return result, nil
}

func runEliminationLeg(ctx context.Context, seed int64, rules MatchRules, programs [2]cel.Program, order [2]int) (eliminationTrialRun, error) {
	var players [maxTanks]*Player
	var drivers [maxTanks]*strategyDriver
	for seat, side := range order {
		// A connected primary seat routes its supplied CEL driver through the
		// regular room simulation. No socket or server is needed.
		p := &Player{ID: seat, Member: uint64(seat + 1), Name: [2]string{"A", "B"}[side], Client: &Client{}}
		if rules.TeamMode == "teams" {
			p.Team = seat + 1
		}
		players[seat] = p
		drivers[seat] = newStrategyDriver(programs[side])
	}
	g := newGame(seed)
	g.Rules, g.roomBoard, g.roundAt = rules, nil, time.Unix(0, 0)
	g.startMatch(players)
	g.stats.matchID = "trial"
	var strategies matchStrategies
	run := eliminationTrialRun{SeatOrder: order}
	for g.Phase != "roundOver" {
		if err := ctx.Err(); err != nil {
			return eliminationTrialRun{}, err
		}
		failures := strategies.step(g, tickDT, [maxTanks]Input{}, players, drivers)
		for seat, err := range failures {
			if err != nil {
				run.Failures = append(run.Failures, eliminationTrialFailure{order[seat], g.Tick, shortScriptMessage(err.Error())})
			}
		}
		if len(run.Failures) > 0 {
			run.Reason = "script_error"
			break
		}
	}
	run.Tick = g.Tick
	run.PlayTicks = int(math.Round(g.stats.duration / tickDT))
	if err := ctx.Err(); err != nil {
		return eliminationTrialRun{}, err
	}
	if len(run.Failures) != 0 {
		return run, nil
	}
	switch {
	case g.Winner >= 0:
		winner := order[g.Winner]
		run.Winner, run.Reason = &winner, "elimination"
	case !g.Tanks[0].Alive && !g.Tanks[1].Alive:
		run.Reason = "mutual_elimination"
	default:
		run.Reason = "timeout"
	}
	for seat, side := range order {
		stats := &run.Stats[side]
		report := g.Tanks[seat].stats
		stats.Eliminations, stats.Deaths, stats.SelfDestructs = report.Eliminations, report.Deaths, report.SelfDestructs
		switch {
		case g.Winner == seat:
			stats.Wins++
		case g.Winner >= 0:
			stats.Losses++
		default:
			stats.Draws++
		}
	}
	return run, nil
}
