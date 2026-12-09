package main

import (
	"math"
	"slices"
	"time"
)

const hardSpawnNoticeTTL = 8 * time.Second
const hardSpawnNoticeRange = 12 * cellSize
const infiniteHardNoticeLimit = 24

type infiniteHardSpawn struct {
	ID    int    `json:"id"`
	Spawn int    `json:"spawnSerial"`
	Name  string `json:"name"`
	at    time.Time
	x, y  float64
}

func (a *infiniteArena) spawnNoticeTime() time.Time {
	if !a.clock.IsZero() {
		return a.clock
	}
	return time.Now()
}

func (a *infiniteArena) pruneHardSpawns(now time.Time) {
	a.hardSpawns = slices.DeleteFunc(a.hardSpawns, func(event infiniteHardSpawn) bool { return now.Sub(event.at) >= hardSpawnNoticeTTL })
}

// Called at a true birth only. Coordinates and time describe that birth even
// if the existing body later relocates or returns from the inactive pool.
func (a *infiniteArena) recordHardSpawn(p *infinitePilot) {
	if a.rules != nil || !publicHard(p) || p.ambientNumber == 0 {
		return
	}
	now := a.spawnNoticeTime()
	a.pruneHardSpawns(now)
	for _, event := range a.hardSpawns {
		if event.ID == p.ID && event.Spawn == p.Spawn {
			return
		}
	}
	if len(a.hardSpawns) >= infiniteHardNoticeLimit {
		a.hardSpawns = slices.Delete(a.hardSpawns, 0, 1)
	}
	a.hardSpawns = append(a.hardSpawns, infiniteHardSpawn{ID: p.ID, Spawn: p.Spawn, Name: p.Name, at: now, x: p.X, y: p.Y})
}

func (p *infinitePilot) nearHardSpawn(event infiniteHardSpawn, now time.Time) bool {
	age := now.Sub(event.at)
	if age < 0 || age >= hardSpawnNoticeTTL {
		return false
	}
	if math.Hypot(event.x-p.X, event.y-p.Y) <= hardSpawnNoticeRange {
		return true
	}
	return p.local != nil && math.Hypot(event.x-p.local.X, event.y-p.local.Y) <= hardSpawnNoticeRange
}
