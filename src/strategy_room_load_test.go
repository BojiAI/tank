package main

import (
	"fmt"
	"math"
	"testing"
	"time"
)

// Run with -benchtime=600x -count=3 to retain individual, same-machine tail measurements.
// Each sample covers one complete Hub.tick including snapshot encoding/enqueue.
// Synthetic clients drain their queues outside the timer. Socket writes, compression,
// persistence, map generation and the 60 Hz scheduler's idle time are excluded.
func BenchmarkStrategyFullRoomTicks(b *testing.B) {
	for _, load := range []struct {
		rooms, pilots int
		stress        string
	}{
		{1, maxTanks, ""},
		{maxScriptPlayers / maxTanks, maxTanks, ""},
		{maxScriptPlayers / (maxTanks / 2), maxTanks / 2, ""},
		{maxScriptPlayers / maxTanks, maxTanks, "writes"},
		{maxScriptPlayers / (maxTanks / 2), maxTanks / 2, "writes"},
		{maxScriptPlayers / (maxTanks / 2), maxTanks / 2, "typed-writes"},
		{1, maxTanks, "arithmetic"},
		{maxScriptPlayers / maxTanks, maxTanks, "arithmetic"},
		{maxScriptPlayers / maxTanks, maxTanks / 2, "arithmetic"},
		{maxScriptPlayers / (maxTanks / 2), maxTanks / 2, "arithmetic"},
		{maxScriptPlayers / (maxTanks / 2), maxTanks / 2, "functions"},
		{maxScriptPlayers / (maxTanks / 2), maxTanks / 2, "wall-sweeps"},
		{maxScriptPlayers / (maxTanks / 2), maxTanks / 2, "function-wall-sweeps"},
		{maxScriptPlayers / (maxTanks / 2), maxTanks / 2, "typed-decision"},
		{maxScriptPlayers / (maxTanks / 2), maxTanks / 2, "typed-weapons"},
		{maxScriptPlayers / (maxTanks / 2), maxTanks / 2, "snapshot"},
	} {
		name := fmt.Sprintf("%drooms-%dupload-%dnormal", load.rooms, load.pilots, maxTanks-load.pilots)
		if load.stress != "" {
			name += "-" + load.stress
		}
		b.Run(name, func(b *testing.B) {
			typedDecision := load.stress == "typed-decision" || load.stress == "typed-weapons" || load.stress == "typed-writes"
			// These workload signals exercise public operations without implementing a pilot.
			source := `cel.bind(t, observation.tick,
				{"stickX": math.sin(double(t)/64.0), "stickY": math.cos(double(t)/64.0),
				"fire": t%19 < 4, "memory": {"x": arena.traceMove(1.0, 1.0, 1.0, 12).x,
				"y": arena.shotMuzzle(1.0, 1.0).y},
				"work": steps(8).reduce(i, w, work, w.put((t+i)%2048, i+t))})`
			if load.stress != "" {
				geometry := fmt.Sprintf(`"x": steps(%d).reduce(i,x,0.0,x +
					arena.traceMove(math.cos(double(i)),math.sin(double(i)),1.0,30).x)`, strategyQueryBudget/moveQueryPoints)
				switch load.stress {
				case "writes":
					// A stride of 273 visits different leaves and pages. The tick
					// changes each time so the persistent writes allocate real nodes.
					source = `cel.bind(t,int(observation.tick)+1,
						{"memory":{` + geometry + `},
						 "work":steps(4).reduce(block,acc,work,steps(32).reduce(i,w,acc,
						   cel.bind(p,(block*32+i)*546,
						     w.put(p%2048,t).putFloat((p+273)%2048,double(t)))))})`
				case "typed-writes":
					source = fmt.Sprintf(`func sample(s snapshot,m memory,w workspace) decision {
						turns := m.number("turns",0)+1
						x := 0
						for j := range %d {
							hit := traceMove(cos(j),sin(j),1,30)
							x = x + hit.x
						}
						p := 0
						for range 4 {
							for range 57 {
								w = w.put(p,turns)
								p = (p+273)%%2048
								w = w.putFloat(p,turns)
								p = (p+273)%%2048
							}
						}
						return decision{stickX:cos(x),stickY:sin(x),
							memory:memory{turns:turns,tick:integer(s.tick)},work:w}
					}
					---
					arena.sample(observation,memory,work)`, strategyQueryBudget/moveQueryPoints)
				case "wall-sweeps":
					// Sweep nearly the full large map in both axes. Short motion probes
					// touch fewer wall buckets and do not capture this geometry load.
					source = fmt.Sprintf(`cel.bind(w,double(observation.world.width),cel.bind(h,double(observation.world.height),
					  {"memory":{"probe":steps(%d).reduce(i,s,0.0,s+steps(32).reduce(j,x,0.0,
					    x+arena.traceWall(11.0+double(i+j),12.0,w-double(i+j)-10.0,h-11.0,17.0).x)),
					    "sum":steps(15).reduce(i,s,0.0,s+steps(16).reduce(j,a,0.0,
					        a+math.sin(double(i*32+j+observation.tick))*0.001))}}))`, strategyQueryBudget/32)
				case "snapshot":
					// Keep the snapshot inside the loop to exercise the interpreter's
					// host-field reads even on servers that compile numeric helpers.
					source = fmt.Sprintf(`func sample(s snapshot) decision {
						total := 0
						for i := range 32 {
							for j := range 49 {
								for range 2 { total = total + s.self.x + s.projectiles[j].x*0.001 + i }
							}
						}
						for j := range %d {
							hit := traceMove(cos(j),sin(j),1,30)
							total = total + hit.x
						}
						return decision{fire:total>0}
					}
					---
					arena.sample(observation)`, strategyQueryBudget/moveQueryPoints)
				case "functions", "function-wall-sweeps":
					probe := "q := traceMove(cos(k),sin(k),1,30); sum = sum+q.x"
					rows, groups, probes := 47, 1, strategyQueryBudget/moveQueryPoints
					if load.stress == "function-wall-sweeps" {
						rows, groups, probes = 44, strategyQueryBudget/32, 32
						probe = "q := traceWall(11+k,12,w-10-k,h-11,17); sum = sum+q.x"
					}
					source = fmt.Sprintf(`func sample(t,w,h float64) float64 {
						sum := 0
						for i := range %d {
							for range 2 {
								for j := range 54 { sum = sum + sin(t+i+j)*0.001 }
							}
						}
						for i := range %d {
							for j := range %d {
								k := j+i*17
								%s
							}
						}
						return sum
					}
					---
					{"memory":{"x":arena.sample(double(observation.tick),observation.world.width,observation.world.height)}}`,
						rows, groups, probes, probe)
				case "arithmetic":
					source = `{"memory":{` + geometry + `}, "fire":steps(31).reduce(i,s,0.0,
						s+steps(16).reduce(j,a,0.0,a+math.sin(double(i*32+j+observation.tick))*0.001))
						+ steps(29).reduce(i,a,0.0,a+math.cos(double(i+observation.tick))*0.001)>7.0}`
				case "typed-decision", "typed-weapons":
					// A pure numeric helper followed by host geometry, a persistent
					// workspace update, and a single complete decision per seat.
					sweeps := fmt.Sprintf(`for i := range %d {
							for j := range 32 {
								k := j+i*17
								c := traceWall(11+k,12,width-10-k,height-11,17)
								x = x+c.x
							}
						}`, strategyQueryBudget/32)
					rounds := 44
					contactField := ""
					if load.stress == "typed-weapons" {
						rounds = 45
						contactField = ",contacts:integer(contacts)"
						// Alternate beam and piercing contacts on long diagonals across the maze.
						sweeps = fmt.Sprintf(`contacts := 0
						for i := range %d {
							kind := "laser"
							if i%%2==1 {kind="cannon"}
							startY := 12+i
							dy := height-2*startY
							if i%%4>=2 {startY=height-startY; dy=-dy}
							contact:=weaponSegment(kind,s.self.id,11,startY,width-22,dy,0)
							if contact.kind!="end" {contacts=contacts+1}
							x=x+(contact.x+contact.y)*contact.fraction
						}`, strategyQueryBudget/projectileQueryPoints)
					}
					source = fmt.Sprintf(`func accumulate(t float64) float64 {
						v := t
						for i := range %d {
							for range 2 {
								for j := range 54 { v = v*0.999 + (i+j)*0.001 }
							}
						}
						return v
					}
					func drive(s snapshot, m memory, w workspace) decision {
						x := accumulate(s.tick)
						width := s.world.width
						height := s.world.height
						%s
						n := m.number("turns",0)+1
						return decision{stickX:cos(x), stickY:sin(x), fire:false,
							memory:memory{turns:n,tick:integer(s.tick)%s},work:w.put(0,n)}
					}
					---
					arena.drive(observation,memory,work)`, rounds, sweeps, contactField)
				}
			}
			program, err := compileScript(source)
			if err != nil {
				b.Fatal(err)
			}
			h := newRoomHub(load.rooms)
			now := time.Unix(1_800_000_000, 0)
			rooms := make([]*Room, load.rooms)
			for i := range rooms {
				_, r, _ := performanceRoom437(0)
				r.Code = fmt.Sprintf("LOAD-%d", i)
				for id, p := range r.Players {
					if id < load.pilots {
						h.clients[p.Client] = true
						p.script = newStrategyDriver(program)
					} else {
						p.Kind, p.Difficulty, p.Client = "bot", "normal", nil
					}
				}
				rooms[i], h.rooms[r.Code] = r, r
			}
			if h.scriptSlotsFull() != (load.rooms*load.pilots == maxScriptPlayers) {
				b.Fatal("fixture disagrees with production script admission")
			}

			// Fixed-size windows keep real matches near their opening and prevent
			// round-ending attrition from silently making long benchmark runs cheaper.
			// In the dense fixture damage immunity keeps every seat researching for
			// every decision; synthetic rounds replenish the 224 projectiles per arena.
			samples := make([]time.Duration, 0, b.N)
			var elapsed time.Duration
			var probeCost uint64
			var probePoints int
			var weaponContacts int64
			var liveUploads, liveBots, decisionSamples, committedTyped, projectiles int
			b.ResetTimer()
			for frame := 0; frame < b.N; frame++ {
				for i, r := range rooms {
					if frame%120 == 0 {
						r.Game = newGame(1 + int64(frame/120*load.rooms+i))
						r.Game.Rules.MapSize = "large"
						r.Game.Rules.PickupRate = "normal"
						r.Game.startMatch(r.Players)
						r.Game.Phase = "playing"
						for _, t := range r.Game.Tanks {
							if load.stress != "" {
								t.Invulnerable, t.SpawnProtected = 60, false
							}
						}
					}
					g := r.Game
					if load.stress != "" {
						fillStrategyLoadProjectiles(g)
					}
					if frame == 0 && i == 0 {
						var sample strategyFrame
						obs := sample.observation(g, g.Tanks[0])
						arena := &strategyArena{queries: &gameStrategyQueries{game: g, terrain: &sample.terrain, frame: &sample, tank: *g.Tanks[0]}, remaining: strategyQueryBudget}
						_, details, err := program.Eval(map[string]any{"observation": obs, "arena": arena, "work": emptyStrategyWork, "memory": map[string]any{}})
						if err != nil || details == nil || details.ActualCost() == nil {
							b.Fatalf("cannot meter workload: %v", err)
						}
						probeCost, probePoints = *details.ActualCost(), strategyQueryBudget-arena.remaining
						if load.stress != "" {
							minCost := uint64(scriptCostLimit * 9 / 10)
							if typedDecision || load.stress == "snapshot" {
								minCost = scriptCostLimit * 98 / 100
							}
							if probePoints != strategyQueryBudget || probeCost < minCost {
								b.Fatalf("%s used %d cost units and %d geometry points", load.stress, probeCost, probePoints)
							}
						}
					}
					projectiles += len(g.Bullets)
					for id, p := range r.Players {
						if c := p.Client; c != nil {
							for len(c.send) > 0 {
								<-c.send
							}
							for len(c.updates) > 0 {
								<-c.updates
							}
						}
						if t := g.Tanks[id]; t.Alive && g.Phase == "playing" {
							if id < load.pilots {
								liveUploads++
							} else {
								liveBots++
							}
						}
					}
					r.LastAction = now
				}
				now = now.Add(simulationStep)
				started := time.Now()
				h.tick(now)
				duration := time.Since(started)
				elapsed += duration
				samples = append(samples, duration)
				for _, r := range rooms {
					for id, p := range r.Players {
						driver := p.script
						if p.Kind == "bot" {
							driver = r.strategies.bots[id].driver
						}
						if driver != nil {
							if driver.runner.failed {
								b.Fatalf("strategy failed in room %s seat %d on frame %d", r.Code, id, frame)
							}
							if driver.runner.nextTick == r.Game.Tick+scriptTickInterval {
								decisionSamples++
								if typedDecision && id < load.pilots {
									runner := &driver.runner
									turns, ok := runner.memory["turns"].(float64)
									if !ok || turns < 1 || runner.memory["tick"] != int64(r.Game.Tick) || runner.work == nil || runner.work.get(0) != int64(turns) {
										b.Fatalf("incomplete typed decision in room %s seat %d on frame %d", r.Code, id, frame)
									}
									if direction := math.Hypot(runner.input.StickX, runner.input.StickY); !(math.Abs(direction-1) < 1e-12) {
										b.Fatalf("invalid typed controls in room %s seat %d on frame %d", r.Code, id, frame)
									}
									if load.stress == "typed-weapons" {
										contacts, ok := runner.memory["contacts"].(int64)
										if !ok || contacts < 0 || contacts > strategyQueryBudget/projectileQueryPoints {
											b.Fatal("invalid weapon contact count")
										}
										weaponContacts += contacts
									}
									committedTyped++
								}
							}
						}
					}
				}
			}
			b.StopTimer()
			if typedDecision {
				want := ((b.N + scriptTickInterval - 1) / scriptTickInterval) * load.rooms * load.pilots
				if committedTyped != want {
					b.Fatalf("expected %d uploaded decisions, committed %d", want, committedTyped)
				}
			}
			if load.stress == "typed-weapons" {
				if weaponContacts == 0 {
					b.Fatal("weapon sweeps did not encounter a wall or tank")
				}
				b.ReportMetric(float64(weaponContacts)/float64(committedTyped), "weapon-contacts/decision")
			}
			report := summarizeTicks(samples) // Sorts the whole run, not only a rolling window.
			b.ReportMetric(float64(elapsed.Nanoseconds())/float64(b.N), "ns/op")
			b.ReportMetric(float64(samples[(len(samples)-1)/2])/float64(time.Millisecond), "p50-ms/tick")
			b.ReportMetric(float64(probeCost), "CEL-cost/decision")
			b.ReportMetric(float64(probePoints), "geometry-points/decision")
			b.ReportMetric(report.P95Ms, "p95-ms/tick")
			b.ReportMetric(report.P99Ms, "p99-ms/tick")
			b.ReportMetric(float64(samples[len(samples)-1])/float64(time.Millisecond), "max-ms/tick")
			b.ReportMetric(float64(report.OverBudget), "ticks-over-16.67ms")
			b.ReportMetric(float64(liveUploads)/float64(b.N), "live-uploads/tick")
			b.ReportMetric(float64(liveBots)/float64(b.N), "live-bots/tick")
			b.ReportMetric(float64(decisionSamples)/float64(b.N), "decisions/tick")
			b.ReportMetric(float64(projectiles)/float64(b.N*len(rooms)), "projectiles/room")
		})
	}
}

func fillStrategyLoadProjectiles(g *Game) {
	for len(g.Bullets) < 224 {
		g.nextBullet++
		id := g.nextBullet
		x, y := g.cellCenter((37*id + g.Tick) % len(g.Neighbors))
		sine, cosine := math.Sincos(float64(id) * 2.4)
		g.Bullets = append(g.Bullets, &Bullet{ID: id, Owner: id % maxTanks, Target: -1,
			X: x, Y: y, VX: 230 * cosine, VY: 230 * sine, R: 4, Life: 6})
	}
}
