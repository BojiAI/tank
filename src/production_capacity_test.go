package main

import (
	"fmt"
	"testing"
	"time"
)

// Real fixed-room simulation and snapshot encoding, with one human observer/controller
// and two server CEL bots in every room. Network writes and SQLite are measured separately.
func BenchmarkProductionRoomLoad(b *testing.B) {
	for _, count := range []int{1, 4, 8, 16} {
		b.Run(fmt.Sprintf("%02d_rooms", count), func(b *testing.B) {
			now := time.Unix(1_800_000_000, 0)
			h := newRoomHub(count)
			for i := range count {
				_, r, _ := performanceRoom437(0)
				r.Code = fmt.Sprintf("BENCH-%d", i)
				r.Game = newGame(int64(i + 1))
				for id := 1; id < maxTanks; id++ {
					if id > 2 {
						r.Players[id] = nil
						continue
					}
					r.Players[id].Kind = "bot"
					r.Players[id].Difficulty = "normal"
					r.Players[id].Client = nil
				}
				r.Game.startMatch(r.Players)
				r.Game.Phase = "playing"
				h.rooms[r.Code] = r
			}
			var timings tickTimings
			b.ResetTimer()
			for range b.N {
				for _, r := range h.rooms {
					// Drain the player's reliable messages, like a live transport.
					c := r.Players[0].Client
					for len(c.send) > 0 {
						<-c.send
					}
					if r.Game.Phase == "matchOver" {
						r.Game.startMatch(r.Players)
					}
					r.LastAction = now
				}
				now = now.Add(simulationStep)
				started := time.Now()
				h.tick(now)
				timings.observe(time.Since(started))
			}
			b.StopTimer()
			report := timings.report()
			b.ReportMetric(report.P95Ms, "p95-ms/tick")
			b.ReportMetric(report.P99Ms, "p99-ms/tick")
			b.ReportMetric(float64(report.OverBudget)*100/float64(report.Samples), "over-budget-%")
		})
	}
}
