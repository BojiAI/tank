package main

import (
	"maps"
	"math"

	"cel.dev/cel-go/cel"
)

const maxScriptBullets = 96

// The driver adapts a simulation seat to a strategy turn. The runner receives
// a life identifier, a clock and read-only queries, without the live tank.
type strategyDriver struct {
	archiveID  string // Immutable library identity of this particular program, when archived.
	runner     strategyRunner
	tank       *Tank
	spawn      int
	generation int
	life       uint64
	planner    BotState
}

func newStrategyDriver(program cel.Program) *strategyDriver {
	return &strategyDriver{runner: strategyRunner{program: program}}
}

func (d *strategyDriver) controls(g *Game, frame *strategyFrame, id int, seq uint64) (Input, error) {
	tank := g.Tanks[id]
	turn := strategyTurn{tick: g.Tick, active: g.Phase == "playing"}
	if state := g.survivalState(); state != nil && state.Status != "wave" {
		turn.active = false
	}
	if tank == nil || !tank.Alive {
		d.tank = nil
	} else {
		if turn.active && !d.runner.failed && (tank != d.tank || tank.SpawnSerial != d.spawn || g.Generation != d.generation) {
			d.tank, d.spawn, d.generation = tank, tank.SpawnSerial, g.Generation
			d.life++
			d.planner = BotState{}
		}
		turn.life = d.life
	}
	return d.runner.controls(turn, seq, func() (map[string]any, strategyQueries) {
		self := *tank
		self.AI = &d.planner
		self.Bot, self.Difficulty = false, "hard"
		return frame.observation(g, tank), &gameStrategyQueries{game: g, terrain: &frame.terrain, frame: frame, tank: self}
	})
}

type strategyFrame struct {
	generation, tick         int
	terrain                  Game // Read-only collision inputs with a private wall-index scratch buffer.
	world, rules, objectives map[string]any
	pickups                  []map[string]any
	// Box the fixed array once per lineup. All seats see the same immutable
	// CEL list, including when another decision still holds the previous tick.
	seatTeams any // [maxTanks]int
	respawnIn any // [maxTanks]float64, boxed once when a timer changes
	*scriptBulletList
	grenades  [maxTanks]bool
	liveTanks int
	tankRows  [maxTanks]map[string]any
}

// Sample room-wide data once on a decision tick. The same immutable maps are
// exposed to every strategy, with a separate tank-relative view for each seat.
func (frame *strategyFrame) sample(g *Game) {
	if frame.world == nil || frame.generation != g.Generation {
		if len(g.Neighbors) != g.World.Cols*g.World.Rows {
			g.buildNavigation()
		}
		walls := make([]map[string]any, 0, len(g.World.Walls))
		for _, wall := range g.World.Walls {
			walls = append(walls, map[string]any{"x": wall.X, "y": wall.Y, "w": wall.W, "h": wall.H})
		}
		frame.world = map[string]any{
			"cols": g.World.Cols, "rows": g.World.Rows, "width": g.World.Width, "height": g.World.Height,
			"cellSize": cellSize, "neighbors": g.Neighbors, "walls": walls,
		}
		rules := g.settings()
		frame.rules = map[string]any{
			"teamMode": rules.TeamMode, "timeLimit": rules.TimeLimit, "respawnSeconds": rules.RespawnSeconds,
			"pickupRate": rules.PickupRate, "weapons": append([]string{}, rules.Weapons...),
		}
		frame.terrain = Game{World: g.World}
		frame.generation, frame.tick = g.Generation, -1
	}
	if frame.tick == g.Tick {
		return
	}
	frame.tick = g.Tick
	frame.tankRows = [maxTanks]map[string]any{}
	frame.liveTanks = 0
	frame.terrain.Tanks, frame.terrain.Rules = g.Tanks, g.Rules
	frame.objectives = scriptObjectives(g.Objectives)
	var teams [maxTanks]int
	var respawnIn [maxTanks]float64
	respawns := g.Objectives != nil && g.objectiveMode() && !g.suddenDeath() && g.Phase == "playing"
	for id, tank := range g.Tanks {
		teams[id] = -1
		if tank != nil {
			teams[id] = tank.Team
			if tank.Alive {
				frame.liveTanks++
			}
			if respawns && !tank.Alive {
				respawnIn[id] = max(0, tank.RespawnTime)
			}
		}
	}
	if frame.seatTeams != teams {
		frame.seatTeams = teams
	}
	if frame.respawnIn != respawnIn {
		frame.respawnIn = respawnIn
	}
	// Keep the backing array unique to this tick. An earlier observation may
	// still need to read an untouched bullet after physics has advanced.
	frame.scriptBulletList = &scriptBulletList{
		bullets:       make([]sampledScriptBullet, 0, len(g.Bullets)),
		inlineBullets: make([]*sampledScriptBullet, 0, min(len(g.Bullets), maxScriptBullets)),
	}
	frame.grenades = [maxTanks]bool{}
	for _, bullet := range g.Bullets {
		if bullet == nil || bullet.Dead {
			continue
		}
		frame.bullets = append(frame.bullets, sampleScriptBullet(g, bullet))
		if frame.bullets[len(frame.bullets)-1].remote {
			frame.grenades[bullet.Owner] = true
		}
		if len(frame.bullets) <= maxScriptBullets {
			frame.inlineBullets = append(frame.inlineBullets, &frame.bullets[len(frame.bullets)-1])
		}
	}
	frame.pickups = make([]map[string]any, 0, len(g.Pickups))
	for _, pickup := range g.Pickups {
		frame.pickups = append(frame.pickups, map[string]any{"id": pickup.ID, "x": pickup.X, "y": pickup.Y, "type": pickup.Type, "life": pickup.Life})
	}
}

func (frame *strategyFrame) observation(g *Game, self *Tank) map[string]any {
	frame.sample(g)
	opponents := make([]map[string]any, 0, max(0, frame.liveTanks-1))
	allies := make([]map[string]any, 0)
	for _, tank := range g.Tanks {
		if tank == nil || !tank.Alive || tank.ID == self.ID {
			continue
		}
		value := frame.observedTank(g, self, tank)
		if g.isOpponent(self.ID, tank) {
			opponents = append(opponents, value)
		} else {
			allies = append(allies, value)
		}
	}
	heading := bodyHeading(self.Angle, self.BodyAngle, self.IndependentAim)
	rules := g.settings()
	return map[string]any{
		"tick": g.Tick, "round": g.Round, "mode": rules.Mode, "clock": g.Clock,
		"scoreTarget": rules.ScoreTarget, "scores": g.Scores, "seatTeams": frame.seatTeams, "respawnIn": frame.respawnIn, "friendlyFire": rules.FriendlyFire, "rules": frame.rules,
		"world": frame.world, "opponents": opponents, "allies": allies, "bullets": frame.scriptBulletList,
		"bulletCount": len(frame.bullets), "pickups": frame.pickups,
		"objectives":   frame.objectives,
		"frontBlocked": g.rayBlocked(self.X, self.Y, 28*math.Cos(heading), 28*math.Sin(heading), self.R),
		"self": map[string]any{
			"id": self.ID, "seatBit": 1 << self.ID, "team": self.Team, "score": g.Scores[self.ID], "x": self.X, "y": self.Y, "angle": self.Angle, "bodyAngle": heading,
			"radius": self.R, "spawnProtected": self.SpawnProtected, "survivalEnemy": self.SurvivalEnemy, "survivalBoss": self.SurvivalBoss,
			"vx": self.VX, "vy": self.VY, "cooldown": self.Cooldown, "power": self.Power, "powerTime": self.PowerTime, "charges": self.Charges,
			"machineRounds": self.MachineRounds, "invulnerable": self.Invulnerable,
			"speedTime": self.SpeedTime, "speedStacks": speedCount(self),
			"shield": self.Shield, "shieldCharges": shieldCount(self), "ghostTime": self.GhostTime, "starmanTime": self.StarmanTime,
			"shotSerial": int64(self.ShotSerial), "grenadeActive": frame.grenades[self.ID], "ammoCapacity": capacity(self), "fireHeld": self.fireHeld,
		},
	}
}

// Tank rows are immutable once returned. Reuse their already-boxed, tank-specific
// values across observers in the same tick. Each observer gets its own relative
// position and line of sight. Two-seat rooms observe each opponent only once.
func (frame *strategyFrame) observedTank(g *Game, self, tank *Tank) map[string]any {
	dx, dy := tank.X-self.X, tank.Y-self.Y
	distance := math.Hypot(dx, dy)
	length := math.Max(1, distance)
	dirX, dirY := dx/length, dy/length
	visible := !g.rayBlocked(self.X, self.Y, dx, dy, 0)

	if template := frame.tankRows[tank.ID]; template != nil {
		row := maps.Clone(template)
		row["distance"], row["dirX"], row["dirY"], row["visible"] = distance, dirX, dirY, visible
		return row
	}
	row := map[string]any{
		"id": tank.ID, "seatBit": 1 << tank.ID, "team": tank.Team, "score": g.Scores[tank.ID], "x": tank.X, "y": tank.Y, "vx": tank.VX, "vy": tank.VY,
		"radius": tank.R, "spawnProtected": tank.SpawnProtected, "survivalEnemy": tank.SurvivalEnemy, "survivalBoss": tank.SurvivalBoss,
		"distance": distance, "dirX": dirX, "dirY": dirY,
		"visible": visible,
		"angle":   tank.Angle, "bodyAngle": bodyHeading(tank.Angle, tank.BodyAngle, tank.IndependentAim),
		"speedTime": tank.SpeedTime, "speedStacks": speedCount(tank),
		"power": tank.Power, "powerTime": tank.PowerTime, "charges": tank.Charges, "machineRounds": tank.MachineRounds, "cooldown": tank.Cooldown, "invulnerable": tank.Invulnerable,
		"shield": tank.Shield, "shieldCharges": shieldCount(tank), "ghostTime": tank.GhostTime, "starmanTime": tank.StarmanTime,
	}
	if frame.liveTanks > 2 {
		frame.tankRows[tank.ID] = row
	}
	return row
}

func scriptObjectives(o *ObjectiveState) map[string]any {
	flags := make([]map[string]any, 0, 2)
	if o == nil {
		return map[string]any{"mode": "", "flags": flags, "showdown": 0, "hold": 0.0, "survival": inactiveScriptSurvival}
	}
	survival := inactiveScriptSurvival
	if o.Mode == "survival" && o.Survival != nil {
		survival = scriptSurvival(*o.Survival)
	}
	for _, f := range o.Flags {
		flags = append(flags, map[string]any{
			"team": f.Team, "x": f.X, "y": f.Y, "homeX": f.HomeX, "homeY": f.HomeY,
			"carrier": f.Carrier, "home": f.Home, "returnIn": f.ReturnIn,
		})
	}
	return map[string]any{
		"mode": o.Mode, "suddenDeath": o.SuddenDeath, "showdown": o.Showdown, "hold": o.Hold, "flags": flags, "survival": survival,
		"hillX": o.HillX, "hillY": o.HillY, "radius": o.Radius, "owner": o.Owner, "contested": o.Contested,
	}
}

var inactiveScriptSurvival = scriptSurvival(SurvivalState{})

func scriptSurvival(s SurvivalState) map[string]any {
	return map[string]any{
		"active": s.Status == "wave" || s.Status == "break", "status": s.Status,
		"wave": s.Wave, "wavesCleared": s.WavesCleared, "waveTarget": s.WaveTarget,
		"enemiesRemaining": s.EnemiesRemaining, "boss": s.Boss, "breakTime": s.BreakTime,
	}
}
