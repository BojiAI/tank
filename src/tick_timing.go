package main

import (
	"slices"
	"sync"
	"time"
)

const simulationStep = time.Second / 60

// The fixed room loop has one producer. Only a probe sorts samples, outside its lock.
type tickTimings struct {
	mu          sync.Mutex
	samples     [600]time.Duration
	count, next int
}

func (t *tickTimings) observe(d time.Duration) {
	t.mu.Lock()
	t.samples[t.next] = d
	t.next = (t.next + 1) % len(t.samples)
	t.count = min(t.count+1, len(t.samples))
	t.mu.Unlock()
}

type tickReport struct {
	Samples    int     `json:"samples"`
	P95Ms      float64 `json:"p95Ms"`
	P99Ms      float64 `json:"p99Ms"`
	OverBudget int     `json:"overBudget"`
}

func (t *tickTimings) report() tickReport {
	t.mu.Lock()
	window := slices.Clone(t.samples[:t.count])
	t.mu.Unlock()
	return summarizeTicks(window)
}
func summarizeTicks(window []time.Duration) tickReport {
	if len(window) == 0 {
		return tickReport{}
	}
	slices.Sort(window)
	percentile := func(percent int) float64 {
		return float64(window[(len(window)*percent+99)/100-1]) / float64(time.Millisecond)
	}
	over, _ := slices.BinarySearch(window, simulationStep+1)
	return tickReport{len(window), percentile(95), percentile(99), len(window) - over}
}
