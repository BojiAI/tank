package main

import (
	"runtime"
	"sync"
	"time"
)

// Network input, room membership, physics, round commits and outbound messages
// stay on the Hub goroutine. One worker owns all decisions in a room so every
// seat observes the same frame and its arena scratch is never shared across workers.
type roomTickStep struct {
	room                        *Room
	oldPhase, oldSurvivalStatus string
	changed, active             bool
	dt                          float64
	inputs                      [maxTanks]Input
	uploads                     [maxTanks]*strategyDriver
	failures                    [maxTanks]error
}

func (step *roomTickStep) decide() {
	if step.active {
		step.failures = step.room.strategies.decide(step.room.Game, &step.inputs, step.uploads)
	}
}

func (h *Hub) finishRoomBatch(now time.Time) {
	steps := h.roomSteps
	if len(steps) == 0 {
		return
	}
	decideRooms(steps, min(4, runtime.GOMAXPROCS(0)))
	for i := range steps {
		h.finishRoomStep(&steps[i], now)
	}
	clear(steps)
	h.roomSteps = steps[:0]
}

func decideRooms(steps []roomTickStep, workers int) {
	workers = min(workers, len(steps))
	if workers <= 1 {
		for i := range steps {
			steps[i].decide()
		}
		return
	}
	var wg sync.WaitGroup
	run := func(first int) {
		for i := first; i < len(steps); i += workers {
			steps[i].decide()
		}
	}
	for i := 1; i < workers; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			run(i)
		}()
	}
	run(0)
	wg.Wait()
}
