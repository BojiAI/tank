package main

// Equipment epochs are presentation-safe JSON integers. Powered weapons start a
// new magazine when equipped. Standard shells belong to the life that fired them.
const maxAmmoEpoch = uint64(1<<53 - 1)

func (t *Tank) currentMagazine(kind string, epoch uint64, spawn int) bool {
	if kind != t.Power {
		return false
	}
	if kind == "" {
		return spawn == t.SpawnSerial
	}
	return epoch == t.AmmoEpoch
}

// Starman accelerates every weapon, but only powered weapons get bonus shots.
func (t *Tank) bonusAmmo() bool {
	return t.StarmanTime > 0 && t.Power != ""
}

func refillAmmo(t *Tank) {
	t.GrenadeEpoch = nil
	if t.AmmoEpoch >= maxAmmoEpoch {
		t.AmmoEpoch = 1
	} else {
		t.AmmoEpoch++
	}
	t.Cooldown, t.CooldownTotal = 0, 0
	t.MachineRounds = 0
	switch t.Power {
	case "rapid":
		t.MachineRounds, t.Charges = machineFiringRounds, 0
	case "scatter":
		t.Charges = 5
	case "homing", "grenade", "laser", "cannon":
		t.Charges = 3
	default:
		t.Charges = 0
	}
}

func grenadeControlEpoch(t *Tank) uint64 {
	if t.GrenadeEpoch != nil {
		return *t.GrenadeEpoch
	}
	return t.AmmoEpoch
}

// A final grenade still owns its next remote-detonation press even though its
// automatic return to standard ammo retires the grenade magazine.
func refillDepletedWeapon(t *Tank) {
	grenade, bank := t.Power == "grenade", grenadeControlEpoch(t)
	// Replacing the magazine must not turn one brief press into a powered shot
	// followed immediately by a standard shot. Held fire resumes after reload.
	cooldown := max(regularShotCooldown, t.Cooldown)
	clearWeapon(t)
	refillAmmo(t)
	t.Cooldown, t.CooldownTotal = cooldown, cooldown
	if grenade {
		t.GrenadeEpoch = &bank
	}
}

func clearWeapon(t *Tank) {
	t.Power, t.PowerTime, t.Charges, t.MachineRounds = "", 0, 0, 0
}
