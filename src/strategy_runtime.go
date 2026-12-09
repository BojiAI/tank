package main

import "cel.dev/cel-go/cel"

const scriptTickInterval = 4 // 15 decisions per second at 60 simulation Hz.

type strategyTurn struct {
	tick   int
	life   uint64 // Zero when the seat has no living tank.
	active bool
}

type strategyRunner struct {
	program  cel.Program
	failed   bool
	input    Input
	nextTick int
	life     uint64
	memory   map[string]any
	work     *strategyWork
}

func (s *strategyRunner) resetInput() {
	s.input = Input{}
	s.nextTick = 0
}

func (s *strategyRunner) controls(turn strategyTurn, seq uint64, observe func() (map[string]any, strategyQueries)) (Input, error) {
	neutral := Input{Seq: seq, FireSuppressed: true}
	if turn.life == 0 {
		s.life = 0
		s.memory = nil
		s.work = nil
	}
	if s.failed || turn.life == 0 || !turn.active {
		s.resetInput()
		return neutral, nil
	}
	if turn.life != s.life {
		s.resetInput()
		s.life = turn.life
		s.memory = nil
		s.work = nil
	}
	pressed := false
	if turn.tick >= s.nextTick {
		observation, queries := observe()
		arena := &strategyArena{queries: queries, remaining: strategyQueryBudget}
		input, memory, err := evaluateScriptDecision(s.program, observation, s.memory, arena, &s.work)
		if err != nil {
			s.failed = true
			s.resetInput()
			return neutral, err
		}
		pressed = input.Fire && !s.input.Fire
		s.input = input
		s.memory = memory
		s.nextTick = turn.tick + scriptTickInterval
	}
	input := s.input
	input.Seq, input.FirePressed = seq, pressed
	return input, nil
}
