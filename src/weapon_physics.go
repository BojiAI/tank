package main

import "math"

const regularShotCooldown = .34

// The fixed-maze simulation and script measurements use the same launch rules.
// rangeLimit is a separate path-length cap for beams, machine rounds and missiles.
// The other moving projectiles expire by lifetime.
type weaponPhysics struct {
	kind                                              string
	radius, speed, life, cooldown, rangeLimit, muzzle float64
	pellets, bounceLimit                              int
}

func (g *Game) weaponPhysics(t *Tank, kind string) (weaponPhysics, bool) {
	p := weaponPhysics{kind: kind, radius: regularRadius, speed: regularSpeed, life: regularLifetime,
		cooldown: regularShotCooldown, muzzle: projectileMuzzle, pellets: 1, bounceLimit: regularBounceLimit}
	switch kind {
	case "":
	case "scatter":
		p.speed, p.life, p.cooldown, p.pellets = shotgunSpeed, 3.9, .27, 3
	case "rapid":
		p.radius, p.cooldown, p.bounceLimit = machineRadius, 0, 128
		// These helpers inspect the equipped power and its current boost.
		p.speed, p.rangeLimit = machineProjectileSpeed(t), machineProjectileRange(t, g.machineTravelRange())
		p.life = p.rangeLimit / p.speed
	case "cannon":
		p.radius, p.speed, p.life, p.cooldown = cannonRadius, cannonSpeed, cannonLifetime, cannonCooldown
		p.muzzle = math.Max(p.muzzle, t.R+p.radius+1)
	case "homing":
		p.radius, p.speed, p.rangeLimit, p.cooldown, p.bounceLimit = 5, missileSpeed, g.missileTravelRange(), .36, 128
		p.life = p.rangeLimit/p.speed + .5
	case "grenade":
		p.radius, p.speed, p.life, p.cooldown, p.bounceLimit = 6, grenadeSpeed, grenadeFuse, .8, 128
	case "laser":
		p.radius, p.speed, p.life, p.cooldown = laserRadius, 0, 0, laserCooldown
		p.rangeLimit, p.bounceLimit = g.laserRange(), laserMaxSegments-1
	default:
		p.kind = ""
	}
	if t.StarmanTime > 0 {
		p.cooldown = 0
	}
	return p, kind == p.kind
}

func (p weaponPhysics) pelletOffset(index int) float64 {
	if p.kind == "scatter" {
		return float64(index-1) * .21
	}
	return 0
}
