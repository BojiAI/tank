package main

import (
	"fmt"
	"testing"
	"time"
)

func TestStrategyTankRowsStayRelativeAndFrozen(t *testing.T) {
	g := battle(3)
	left, target, right := g.Tanks[0], g.Tanks[1], g.Tanks[2]
	left.X, target.X, right.X = 80, 210, 380
	g.World.Walls = append(g.World.Walls, Wall{X: 150, Y: 160, W: 8, H: 100, Axis: "v", Line: 154})
	g.spatial = nil
	var frame strategyFrame
	fromLeft := frame.observation(g, left)["opponents"].([]map[string]any)[0]
	fromRight := frame.observation(g, right)["opponents"].([]map[string]any)[1]
	if fromLeft["id"] != target.ID || fromRight["id"] != target.ID ||
		fromLeft["dirX"] != 1.0 || fromRight["dirX"] != -1.0 ||
		fromLeft["visible"] != false || fromRight["visible"] != true ||
		fromLeft["distance"] != 130.0 || fromRight["distance"] != 170.0 {
		t.Fatalf("incorrect seat-relative tank row: left=%v right=%v", fromLeft, fromRight)
	}
	g.Tick++
	target.X, target.Power = 220, "laser"
	current := frame.observation(g, right)["opponents"].([]map[string]any)[1]
	if current["x"] != 220.0 || current["power"] != "laser" ||
		fromLeft["x"] != 210.0 || fromRight["power"] != "" {
		t.Fatal("new game state leaked into a prior snapshot")
	}
}

func BenchmarkStrategyFrameLineups(b *testing.B) {
	for _, seats := range []int{2, maxTanks} {
		b.Run(fmt.Sprintf("%dseats", seats), func(b *testing.B) {
			g := newGame(17)
			g.startMatch(testPlayers(seats))
			var frame strategyFrame
			b.ReportAllocs()
			b.ResetTimer()
			for range b.N {
				g.Tick++
				for _, tank := range g.Tanks {
					if tank != nil {
						frame.observation(g, tank)
					}
				}
			}
		})
	}
}

// Use the same room messages as a pilot. Shorten only the initial countdown.
func startUploadedMode(t *testing.T, rules MatchRules, seats int, source string) (*Hub, *Room) {
	t.Helper()
	h, clients, room := makeRoom(t, seats)
	host := clients[0]
	action(t, h, host, map[string]any{"type": "rules", "rules": rules})
	scriptAction(t, h, host, "script_upload", source)
	if host.player.script == nil {
		t.Fatalf("script upload failed: %v", drain(host))
	}
	readyAll(t, h, clients)
	advanceRoomStart(t, h, host.room)
	if room.Game.Phase != "countdown" || room.Game.Rules.Mode != rules.Mode {
		t.Fatalf("failed to start %s: %v", rules.Mode, drain(host))
	}
	room.Game.PhaseTime = tickDT
	h.tick(time.Now())
	if room.Game.Phase != "playing" {
		t.Fatalf("%s did not leave countdown", rules.Mode)
	}
	return h, room
}

func TestUploadedStrategyPlaysTeamModes(t *testing.T) {
	for _, mode := range []string{"elimination", "ctf", "koth"} {
		for _, friendlyFire := range []bool{false, true} {
			t.Run(fmt.Sprintf("%s/friendly-fire-%t", mode, friendlyFire), func(t *testing.T) {
				// Move forward only in the requested mode. Fire the collected cannon
				// with a live ally and two foes. The segment skips the shooter.
				source := fmt.Sprintf(`func drive(s snapshot) decision {
					if s.mode != %q || s.friendlyFire != %t {return decision{}}
					if s.mode == "ctf" && len(s.objectives.flags) != 2 {return decision{}}
					if s.mode == "koth" && s.objectives.radius <= 0 {return decision{}}
					fire := len(s.allies)==1 && len(s.opponents)==2 && s.self.power=="cannon" && s.self.charges>0
					if fire {
						ally:=s.allies[0]
						start:=weaponLaunch("cannon",1,0,0)
						hit:=weaponSegment("cannon",s.self.id,start.x,start.y,150,0,s.self.seatBit)
						fire = start.valid && s.seatTeams[ally.id]==s.self.team && s.seatTeams[s.opponents[0].id]!=s.self.team && ((hit.kind=="tank" && hit.tankId==ally.id)==s.friendlyFire)
					}
					return decision{forward:true, fire:fire}
				}
				---
				arena.drive(observation)`, mode, friendlyFire)
				rules := defaultRules()
				rules.Mode, rules.TeamMode, rules.FriendlyFire = mode, "teams", friendlyFire
				rules.PickupRate = "normal"
				h, room := startUploadedMode(t, rules, 4, source)
				g := room.Game
				openArena(g)
				g.spatial = nil
				g.buildNavigation()
				pilot := g.Tanks[room.Host]
				var ally *Tank
				for _, tank := range g.Tanks {
					if tank == nil {
						continue
					}
					tank.X, tank.Y, tank.Angle = 360, 50+float64(tank.ID)*80, 0
					tank.Invulnerable, tank.SpawnProtected = 0, false
					if tank != pilot && tank.Team == pilot.Team {
						if ally != nil {
							t.Fatal("fixture has more than one ally")
						}
						ally = tank
					}
				}
				if ally == nil {
					t.Fatal("2v2 room did not assign an ally")
				}
				pilot.X, pilot.Y, ally.X, ally.Y = 90, 210, 190, 210
				g.Pickups = []*Pickup{{ID: 1, Type: "cannon", X: pilot.X, Y: pilot.Y, Life: 10}}
				var flag *Flag
				switch mode {
				case "ctf":
					for _, f := range g.Objectives.Flags {
						if f.Team != pilot.Team {
							flag = f
							f.X, f.HomeX, f.Y, f.HomeY = 129, 129, 210, 210
						} else {
							f.X, f.HomeX, f.Y, f.HomeY = 42, 42, 42, 42
						}
					}
				case "koth":
					g.Objectives.HillX, g.Objectives.HillY = 130, 210
				}
				now := time.Now()
				for tick := range 20 {
					h.tick(now.Add(time.Duration(tick) * simulationStep))
				}
				if pilot.X <= 90 || pilot.ShotSerial == 0 || len(g.Pickups) != 0 || ally.Alive == friendlyFire {
					t.Fatalf("scripted movement, weapon pickup or team damage failed: x=%g shots=%d pickups=%d ally alive=%t", pilot.X, pilot.ShotSerial, len(g.Pickups), ally.Alive)
				}
				if mode == "ctf" && (flag == nil || flag.Carrier != pilot.ID) {
					t.Fatalf("script did not carry the enemy flag: %+v", flag)
				}
				if mode == "koth" && (g.Objectives.Owner != pilot.Team || g.Objectives.Hold <= 0) {
					t.Fatalf("script did not hold the hill: %+v", g.Objectives)
				}
			})
		}
	}
}

func TestUploadedStrategyClearsSurvivalWaveAndResumes(t *testing.T) {
	const source = `func drive(s snapshot) decision {
		wave:=s.objectives.survival
		if !wave.active || wave.status!="wave" || wave.enemiesRemaining<1 || len(s.opponents)==0 {return decision{}}
		return decision{fire:s.opponents[0].survivalEnemy, memory:memory{wave:integer(wave.wave)}}
	}
	---
	arena.drive(observation)`
	rules := defaultRules()
	rules.Mode, rules.TeamMode, rules.ScoreTarget = "survival", "teams", 3
	h, room := startUploadedMode(t, rules, 1, source)
	g := room.Game
	openArena(g)
	g.spatial = nil
	g.buildNavigation()
	pilot := g.Tanks[room.Host]
	pilot.X, pilot.Y, pilot.Angle = 90, 210, 0
	pilot.Invulnerable, pilot.SpawnProtected = 0, false
	g.grantPower(pilot, "cannon")
	// Start at the final enemy of wave one. Only the uploaded pilot can clear it.
	var target *Tank
	for _, tank := range g.Tanks {
		if tank != nil && tank.SurvivalEnemy {
			if target == nil {
				target = tank
				target.X, target.Y, target.Invulnerable, target.SpawnProtected = 180, 210, 0, false
			} else {
				tank.Alive = false
			}
		}
	}
	now := time.Now()
	tick := func() { now = now.Add(simulationStep); h.tick(now) }
	wave := g.survivalState()
	for i := 0; i < 30 && wave.Status == "wave"; i++ {
		tick()
	}
	driver := room.Players[room.Host].script
	if target == nil || target.Alive || pilot.ShotSerial == 0 || wave.Status != "break" || g.Scores[pilot.ID] != 1 || driver.runner.memory["wave"] != int64(1) {
		t.Fatalf("script did not clear the wave: state=%+v shots=%d memory=%v", wave, pilot.ShotSerial, driver.runner.memory)
	}
	next := driver.runner.nextTick
	for range scriptTickInterval + 1 {
		tick()
	}
	if wave.Status != "break" || driver.runner.nextTick != next || len(g.Bullets) != 0 {
		t.Fatal("pilot continued to act during the intermission")
	}
	wave.BreakTime = tickDT
	tick()
	if g.Phase != "countdown" || wave.Wave != 2 {
		t.Fatalf("next wave did not start: %+v", wave)
	}
	g.PhaseTime = tickDT
	tick()
	tick()
	if driver.runner.failed || driver.runner.memory["wave"] != int64(2) || !driver.runner.input.Fire {
		t.Fatalf("script did not resume against the new enemies: memory=%v", driver.runner.memory)
	}
}
