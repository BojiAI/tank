package main

// Weapon IDs remain rapid/scatter for saved-preset and protocol compatibility.
// Labels are Machine gun / Shotgun. Visuals and simulation share these values.
const (
	regularSpeed         = 282.0
	regularRadius        = 3.5
	regularLifetime      = 5.3
	regularBounceLimit   = 22
	projectileMuzzle     = 28.0
	projectileBouncePush = .08
	regularShotRange     = projectileMuzzle + regularSpeed*regularLifetime
	shotgunSpeed         = regularSpeed * 3
	machineSpeed         = regularSpeed * 3
	machineRadius        = regularRadius / 3
	machineFiringRounds  = 3 * 60 // Three seconds of productive firing; idle or blocked ticks cost nothing.
	machineCapacity      = 115    // ceil(24×14 quarter-perimeter flight at 60 Hz) + 1.
	shieldDuration       = powerEffectDuration
	maxShieldCharges     = 5
)

func machineProjectileSpeed(t *Tank) float64 {
	if t.Power == "rapid" && t.StarmanTime > 0 {
		return machineSpeed * 2
	}
	return machineSpeed
}

func machineProjectileRange(t *Tank, ordinaryRange float64) float64 {
	if t.Power == "rapid" && t.StarmanTime > 0 {
		return ordinaryRange * 2
	}
	return ordinaryRange
}

// Old deterministic fixtures may specify only Shield. Treat that as one charge;
// real pickups always initialize the explicit charge count.
func shieldCount(t *Tank) int {
	if t == nil || t.Shield <= 0 {
		return 0
	}
	if t.ShieldCharges < 1 {
		return 1
	}
	if t.ShieldCharges > maxShieldCharges {
		return maxShieldCharges
	}
	return t.ShieldCharges
}

func speedCount(t *Tank) int {
	if t == nil || t.SpeedTime <= 0 {
		return 0
	}
	if t.SpeedStacks < 1 {
		return 1 // Compatibility with older fixtures/snapshots that only set SpeedTime.
	}
	if t.SpeedStacks > maxSpeedStacks {
		return maxSpeedStacks
	}
	return t.SpeedStacks
}

// Starman supplies a movement floor, not stored speed pickups. Expiry and
// pickup refreshes must retain their independent stack counts and timers.
func movementSpeedCount(t *Tank) int {
	n := speedCount(t)
	if t != nil && t.StarmanTime > 0 {
		n = max(n, 2)
	}
	return n
}
func pickupWeight(kind string) int {
	switch kind {
	case "shield", "speed":
		return 6
	case "starman":
		return 1
	default:
		return 2
	}
}
func (g *Game) choosePickup(types []string) string {
	total := 0
	for _, kind := range types {
		total += pickupWeight(kind)
	}
	if total == 0 {
		return ""
	}
	choice := g.rng.Intn(total)
	for _, kind := range types {
		choice -= pickupWeight(kind)
		if choice < 0 {
			return kind
		}
	}
	return types[len(types)-1]
}
