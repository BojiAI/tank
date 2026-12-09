package main

import (
	"math"
	"slices"
	"strconv"
)

const (
	publicHardLifeInterval   = 64
	publicNormalLifeInterval = 16
	publicPlayersPerHard     = 16
	dumbBotThinkTicks        = 54
	dumbBotShotTicks         = 108
)

// A bot's difficulty belongs to its identity. Ambient spawn opportunities pick
// a tier before selecting an inactive identity; respawning never changes it.
func (a *infiniteArena) startBotLife(p *infinitePilot) {
	a.resetBotDecisions(p)
	if a.rules == nil && p.roomBot == nil && p.ambientNumber == 0 {
		p.botLevel = a.chooseAmbientBotLevel()
	}
	p.publicBotName()
	a.recordHardSpawn(p)
}

func (a *infiniteArena) chooseAmbientBotLevel() int {
	if a.rules != nil {
		return a.chooseRoomBotLevel()
	}
	a.publicBotLives++
	if a.publicBotLives%publicHardLifeInterval == 0 && a.livingPublicHards(nil) < a.publicHardLimit() {
		return infiniteBotLevel("hard")
	} else if a.publicBotLives%publicNormalLifeInterval == publicNormalLifeInterval/2 {
		// Stagger Medium lives between Hard slots so neither rarity
		// consumes the other's opportunity.
		return infiniteBotLevel("normal")
	}
	return infiniteBotLevel("dumb")
}

func (a *infiniteArena) publicHardLimit() int {
	if a.connected <= 0 {
		return 0
	}
	return 1 + (a.connected-1)/publicPlayersPerHard
}

func (a *infiniteArena) resetBotDecisions(p *infinitePilot) {
	p.botThink, p.botShot = a.tick, a.tick+dumbBotShotTicks
	p.botAim, p.botTarget, p.botHasAim = 0, 0, false
}

func publicHard(p *infinitePilot) bool {
	return p.Bot && p.roomBot == nil && p.HP > 0 && infiniteBotTunings[p.botLevel].name == "hard"
}

func (a *infiniteArena) livingPublicHards(except *infinitePilot) int {
	count := 0
	for _, other := range a.pilots {
		if other != except && publicHard(other) {
			count++
		}
	}
	return count
}

// Retain visible encounters first. Excess bosses wait for another Hard
// opportunity without changing their identity, difficulty, or earned score.
func (a *infiniteArena) enforcePublicHardLimit() {
	if a.rules != nil {
		return
	}
	remaining := a.publicHardLimit()
	for pass := 0; pass < 2; pass++ {
		for i := len(a.pilots) - 1; i >= 0; i-- {
			p := a.pilots[i]
			if !publicHard(p) || a.outsideActiveViews(p) != (pass == 1) {
				continue
			}
			if remaining > 0 {
				remaining--
				continue
			}
			a.hardSpawns = slices.DeleteFunc(a.hardSpawns, func(event infiniteHardSpawn) bool { return event.ID == p.ID })
			a.parkAmbientBot(i)
		}
	}
}

func (p *infinitePilot) publicBotName() {
	if p.ambientNumber == 0 {
		return
	}
	p.Name = "Bot " + strconv.Itoa(p.ambientNumber)
	switch infiniteBotTunings[p.botLevel].name {
	case "hard":
		p.Name += " - Hard"
	case "normal":
		p.Name += " - Medium"
	default:
		p.Name += " - Dumb"
	}
}

// Dumb bots notice opponents slowly, sometimes decline the encounter, and keep
// aiming at an inaccurate old position. A larger firing cone alone would let
// the ordinary perfect-tracking AI shoot sooner instead of making it easier.
func (a *infiniteArena) dumbBotInput(p *infinitePilot, sight, roam, aim float64) Input {
	if a.tick >= p.botThink {
		p.botThink = a.tick + dumbBotThinkTicks
		p.botHasAim, p.botTarget = false, 0
		if target := a.nearestPilot(p, cellSize*8*sight, true); target != nil {
			dx, dy := target.X-p.X, target.Y-p.Y
			if !a.rayBlocked(p.X, p.Y, dx, dy, infiniteBulletRadius) && a.random.Float64() >= .35 {
				p.botAim = math.Atan2(dy, dx) + (a.random.Float64()*2-1)*.6
				p.botTarget, p.botHasAim = target.ID, true
			}
		}
	}
	if p.botHasAim {
		target := a.pilotByID(p.botTarget)
		if target != nil && target.HP > 0 && infiniteOpposes(p.ID, p.Team, target) &&
			math.Hypot(target.X-p.X, target.Y-p.Y) < cellSize*8*sight &&
			!a.rayBlocked(p.X, p.Y, target.X-p.X, target.Y-p.Y, infiniteBulletRadius) {
			fire := a.tick >= p.botShot && !target.Protected && !p.kit.fireBlocked && math.Abs(delta(p.Angle, p.botAim)) < .12*aim && a.botFireSafe(p)
			if fire {
				p.botShot = a.tick + dumbBotShotTicks
			}
			return Input{StickX: math.Cos(p.botAim), StickY: math.Sin(p.botAim), AimOnly: true, Fire: fire}
		}
	}
	return a.botRoam(p, nil, roam)
}

func (a *infiniteArena) botFireSafe(p *infinitePilot) bool {
	armed, useful := false, false
	for i := range a.bullets {
		b := &a.bullets[i]
		if b.dead || b.Kind != "grenade" || b.Owner != p.ID || b.AmmoEpoch != grenadeControlEpoch(&p.kit) {
			continue
		}
		armed = true
		if dist(p.X, p.Y, b.X, b.Y) <= blastRadius+tankRadius && !a.rayBlocked(b.X, b.Y, p.X-b.X, p.Y-b.Y, 0) {
			return false
		}
		for _, target := range a.pilots {
			if target.HP == 0 || target.Protected || !a.canDamage(p.ID, p.Team, target) ||
				dist(target.X, target.Y, b.X, b.Y) > blastRadius+tankRadius || a.rayBlocked(b.X, b.Y, target.X-b.X, target.Y-b.Y, 0) {
				continue
			}
			if !infiniteOpposes(p.ID, p.Team, target) {
				return false
			}
			useful = useful || b.age > .22
		}
	}
	if armed {
		return useful
	}
	kind := p.kit.Power
	if kind == "laser" {
		_, targets := a.traceLaser(p)
		return !slices.ContainsFunc(targets, func(target *infinitePilot) bool { return !infiniteOpposes(p.ID, p.Team, target) })
	}
	if kind == "cannon" {
		return true // Infinity has no arena rim to reflect Cannon shots.
	}
	spec := infiniteSpec(kind)
	offsets := []float64{0}
	if kind == "scatter" {
		offsets = []float64{-.21, 0, .21}
	}
	for _, offset := range offsets {
		launch := a.projectileLaunch(p, p.Angle+offset, spec.radius, 0)
		if !launch.valid {
			return false
		}
		x, y, ux, uy := launch.x, launch.y, launch.ux, launch.uy
		left := spec.speed * .65
		if kind == "grenade" {
			left = blastRadius + 2*tankRadius + spec.radius
		}
		for segment := 0; segment < 4 && left > 1; segment++ {
			dx, dy := ux*left, uy*left
			wall, blocked := a.rayWalls(x, y, dx, dy, spec.radius)
			limit := 1.0 + 1e-8
			if blocked {
				limit = wall.T
			}
			if target, at := a.hitTarget(p.ID, p.Team, x, y, dx, dy, spec.radius, limit, kind == "grenade", segment == 0 && !launch.bounced); target != nil {
				if !infiniteOpposes(p.ID, p.Team, target) {
					return false
				}
				if kind == "grenade" {
					hitX, hitY := x+dx*at, y+dy*at
					if dist(p.X, p.Y, hitX, hitY) <= blastRadius+tankRadius && !a.rayBlocked(hitX, hitY, p.X-hitX, p.Y-hitY, 0) {
						return false
					}
				}
				break
			}
			if !blocked {
				break
			}
			x, y = x+dx*limit+wall.NX*.12, y+dy*limit+wall.NY*.12
			left *= 1 - limit
			if wall.NX != 0 {
				ux = -ux
			}
			if wall.NY != 0 {
				uy = -uy
			}
		}
	}
	return true
}
