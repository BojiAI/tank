package main

import (
	"context"
	"encoding/json"
	"net/http"
	"time"
)

type infiniteStatusLeader struct {
	infiniteLeader
	Rank int `json:"rank"`
}

// The room can show the public standings without allocating a tank.
func (a *App) infinityStatus(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		w.Header().Set("Allow", http.MethodGet)
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	arena := a.infinite.public
	arena.mu.Lock()
	if arena.roundFence.blocked() {
		ctx, cancel := context.WithTimeout(r.Context(), 250*time.Millisecond)
		defer cancel()
		for arena.roundFence.blocked() {
			fence := arena.roundFence
			arena.mu.Unlock()
			select {
			case <-ctx.Done():
				http.Error(w, "正在保存战绩。", http.StatusServiceUnavailable)
				return
			case <-fence:
			}
			arena.mu.Lock()
		}
	}
	players := arena.connected
	ranked := arena.rankedLeaders(nil)
	tankCount := arena.leaderboardPoolCount(ranked)
	leaders := make([]infiniteStatusLeader, min(len(ranked), infiniteLeaderCount))
	for i := range leaders {
		leaders[i] = infiniteStatusLeader{ranked[i], i + 1}
	}
	arena.mu.Unlock()
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	_ = json.NewEncoder(w).Encode(struct {
		Players   int                    `json:"players"`
		TankCount int                    `json:"tankCount"`
		Capacity  int                    `json:"capacity"`
		Leaders   []infiniteStatusLeader `json:"leaders"`
	}{players, tankCount, infiniteCapacity, leaders})
}
