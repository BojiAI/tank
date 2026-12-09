package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"testing"
	"time"
)

func assertFullReadyAmmo(t *testing.T, tank *Tank, epoch uint64) {
	t.Helper()
	if tank.AmmoEpoch != epoch || tank.Cooldown != 0 || tank.CooldownTotal != 0 {
		t.Fatalf("magazine is not fresh/ready: epoch%d want%d power%s cooldown%v/%v blocked%v", tank.AmmoEpoch, epoch, tank.Power, tank.Cooldown, tank.CooldownTotal, tank.fireBlocked)
	}
	want := 0
	switch tank.Power {
	case "scatter":
		want = 5
	case "homing", "grenade", "laser", "cannon":
		want = 3
	}
	if tank.Charges != want || tank.Power == "rapid" && tank.MachineRounds != machineFiringRounds || tank.Power != "rapid" && tank.MachineRounds != 0 {
		t.Fatal("selected weapon did not refill", tank.Power, tank.Charges, tank.MachineRounds)
	}
}

func TestWeaponPickupsReloadOnlyTheEquippedWeapon(t *testing.T) {
	for _, infinity := range []bool{false, true} {
		for _, weapon := range finiteHoldWeapons {
			t.Run(fmt.Sprintf("%s/infinity=%v", weapon, infinity), func(t *testing.T) {
				h := newMachineSynergyArena(infinity)
				for range 5 {
					h.tank.Cooldown = 0
					if !h.fire() {
						t.Fatal("ordinary slot unavailable before pickup")
					}
				}
				h.grant(weapon)
				assertFullReadyAmmo(t, h.tank, 1)
				h.tank.Charges, h.tank.MachineRounds = 1, 1
				if !h.fire() || h.tank.Power != "" {
					t.Fatal("full ordinary slots blocked the special magazine")
				}
				h.tank.Cooldown = 0
				if h.fire() {
					t.Fatal("returning to ordinary rounds freed a live slot")
				}
				if infinity {
					h.arena.bullets[0].dead = true
				} else {
					h.game.Bullets[0].Dead = true
				}
				if !h.fire() {
					t.Fatal("an expired ordinary round did not free its slot")
				}
				h.tank.Cooldown = 0
				if h.fire() {
					t.Fatal("one expired round freed multiple slots")
				}
			})
		}
	}
}

func TestPassivePickupsPreserveTheCurrentMagazine(t *testing.T) {
	for _, infinity := range []bool{false, true} {
		for _, kind := range []string{"", "rapid", "grenade", "scatter", "homing", "laser", "cannon"} {
			for _, buff := range []string{"shield", "speed", "ghost", "starman"} {
				t.Run(fmt.Sprintf("%s/%s/infinity=%v", kind, buff, infinity), func(t *testing.T) {
					h := newMachineSynergyArena(infinity)
					if kind != "" {
						h.grant(kind)
					}
					h.tank.Cooldown, h.tank.CooldownTotal = .4, .7
					h.tank.MachineRounds, h.tank.Charges = 1, 1
					h.tank.fireHeld, h.tank.fireBlocked = true, true
					epoch := h.tank.AmmoEpoch
					h.grant(buff)
					if h.tank.AmmoEpoch != epoch || h.tank.Power != kind || h.tank.MachineRounds != 1 || h.tank.Charges != 1 || !h.tank.fireHeld || !h.tank.fireBlocked {
						t.Fatal("passive pickup changed the equipped magazine or controls")
					}
					if buff != "starman" && (h.tank.Cooldown != .4 || h.tank.CooldownTotal != .7) {
						t.Fatal("passive pickup reset a pending reload")
					}
				})
			}
		}
	}
}

func expireAmmoFixture(tank *Tank, kind string) {
	tank.Power, tank.PowerTime, tank.Charges, tank.MachineRounds = "rapid", 5, 1, 1
	tank.Cooldown, tank.CooldownTotal = .5, .8
	switch kind {
	case "shield":
		tank.Shield, tank.ShieldCharges = tickDT/2, 1
	case "speed":
		tank.SpeedTime, tank.SpeedStacks = tickDT/2, 2
	case "ghost":
		tank.GhostTime = tickDT / 2
	case "starman":
		tank.StarmanTime = tickDT / 2
	default:
		tank.Power, tank.PowerTime = kind, tickDT/2
	}
}

func TestOnlyWeaponExpiryStartsANewMagazine(t *testing.T) {
	for _, kind := range pickupTypes {
		for _, infinity := range []bool{false, true} {
			t.Run(fmt.Sprintf("%s/infinity=%v", kind, infinity), func(t *testing.T) {
				h := newMachineSynergyArena(infinity)
				h.tank.AmmoEpoch = 17
				expireAmmoFixture(h.tank, kind)
				h.stepHeld(false, false)
				switch kind {
				case "shield", "speed", "ghost", "starman":
					if h.tank.Power != "rapid" || h.tank.MachineRounds != 1 || h.tank.AmmoEpoch != 17 || h.tank.Cooldown <= 0 {
						t.Fatal("passive expiry changed the current magazine or reload")
					}
				default:
					assertFullReadyAmmo(t, h.tank, 18)
					if h.tank.Power != "" || !h.fire() {
						t.Fatal("failed to return to ordinary rounds after weapon expiry")
					}
				}
			})
		}
	}
	for _, bot := range []bool{false, true} {
		g := battle(2)
		p := g.Tanks[0]
		p.Bot = bot
		p.Difficulty = "dumb"
		p.AmmoEpoch = 31
		p.Power = "cannon"
		p.PowerTime, p.Shield, p.StarmanTime, p.SpeedTime, p.GhostTime = tickDT/2, tickDT/2, tickDT/2, tickDT/2, tickDT/2
		p.ShieldCharges, p.SpeedStacks = 1, 1
		g.step(tickDT, [maxTanks]Input{}, testPlayers(2))
		if p.AmmoEpoch != 32 || p.Power != "" {
			t.Fatal("simultaneous timer ends reset more than once", bot, p.AmmoEpoch)
		}
	}
	a := newSeededInfiniteArena(503)
	p := a.addPilot("Pilot", false, 0, 0, 0, 0)
	p.kit = Tank{AmmoEpoch: 31, Power: "cannon", PowerTime: tickDT / 2, Shield: tickDT / 2, ShieldCharges: 1, StarmanTime: tickDT / 2, SpeedTime: tickDT / 2, SpeedStacks: 1, GhostTime: tickDT / 2}
	a.advanceEquipment(p)
	assertFullReadyAmmo(t, &p.kit, 32)
}

func TestWeaponDepletionAndLastShieldKeepIndependentAmmo(t *testing.T) {
	for _, kind := range []string{"rapid", "scatter", "homing", "grenade", "laser", "cannon"} {
		t.Run(kind, func(t *testing.T) {
			g := battle(2)
			p := g.Tanks[0]
			g.Tanks[1].Alive = false
			p.Invulnerable = 1
			g.grantPower(p, kind)
			p.Charges, p.MachineRounds = 1, 1
			epoch := p.AmmoEpoch
			if !g.fire(p) {
				t.Fatal("last charge did not fire")
			}
			assertDepletedAmmo(t, p, epoch+1, kind)
			if p.Power != "" {
				t.Fatal("depleted weapon survived")
			}
			for _, b := range g.Bullets {
				if b.Dead || b.AmmoEpoch != epoch {
					t.Fatal("last-charge projectile was removed or retagged")
				}
			}
			if g.fire(p) {
				t.Fatal("depletion bypassed standard reload")
			}
			p.Cooldown = 0
			if !g.fire(p) {
				t.Fatal("standard ammo was not available after reload")
			}
			a := newSeededInfiniteArena(503)
			q := a.addPilot("Pilot", false, 0, 0, 0, 0)
			q.X, q.Y, q.Angle = 42, 42, 0
			q.kit = Tank{}
			applyPower(&q.kit, kind, 15, 8)
			q.kit.Charges, q.kit.MachineRounds = 1, 1
			e := q.kit.AmmoEpoch
			a.fire(q)
			assertDepletedAmmo(t, &q.kit, e+1, kind)
			if q.kit.Power != "" {
				t.Fatal("Infinity depleted weapon survived")
			}
			for _, b := range a.bullets {
				if b.dead || b.AmmoEpoch != e {
					t.Fatal("Infinity discarded last-charge projectile")
				}
			}
		})
	}
	g := battle(2)
	p := g.Tanks[0]
	g.grantPower(p, "rapid")
	g.grantPower(p, "shield")
	p.ShieldCharges, p.MachineRounds = 1, 1
	p.Cooldown = .4
	e := p.AmmoEpoch
	g.hurt(p, &Bullet{Owner: 1})
	if p.AmmoEpoch != e || p.Cooldown != .4 || p.MachineRounds != 1 {
		t.Fatal("last shield changed current magazine")
	}
	if !p.Alive || p.Shield != 0 || p.Invulnerable != .35 {
		t.Fatal("last Shield reset changed damage protection")
	}
	a := newSeededInfiniteArena(503)
	q := a.addPilot("Pilot", false, 0, 0, 0, 0)
	q.kit = Tank{AmmoEpoch: 9, Power: "rapid", PowerTime: 5, MachineRounds: 1, Shield: 5, ShieldCharges: 1, Cooldown: .4}
	q.Protected = false
	a.hurt(q, 99, 0, "Other")
	if q.kit.AmmoEpoch != 9 || q.kit.Cooldown != .4 || q.kit.MachineRounds != 1 {
		t.Fatal("last shield changed Infinity magazine")
	}
	if q.HP == 0 || q.kit.Invulnerable != .35 {
		t.Fatal("Infinity shield refill changed damage protection")
	}
}

func TestOldEpochProjectileStillHitsAndOldGrenadeFinishesNaturally(t *testing.T) {
	g := battle(2)
	p, target := g.Tanks[0], g.Tanks[1]
	target.X = 400
	g.fire(p)
	old := g.Bullets[0]
	epoch := old.AmmoEpoch
	g.grantPower(p, "shield")
	target.X, target.Y = old.X+30, old.Y
	g.updateBullets(.1)
	if !old.Dead || target.Alive || old.AmmoEpoch != epoch || p.stats.Eliminations != 1 {
		t.Fatal("refill changed old projectile damage")
	}
	a := newSeededInfiniteArena(503)
	q := a.addPilot("Pilot", false, 0, 0, 0, 0)
	r := a.addPilot("Target", false, 0, 0, 0, 0)
	q.X, q.Y, q.Angle, r.X, r.Y = 20, 42, 0, 70, 42
	q.kit, r.kit = Tank{}, Tank{}
	q.Protected, r.Protected = false, false
	a.fire(q)
	if len(a.bullets) != 1 {
		t.Fatal("old Infinity projectile fixture hit too early")
	}
	oldEpoch := a.bullets[0].AmmoEpoch
	applyPower(&q.kit, "shield", 15, 8)
	a.advanceBullet(&a.bullets[0], 30, 0)
	if r.HP != 0 || q.Score != 1 || a.bullets[0].AmmoEpoch != oldEpoch {
		t.Fatal("Infinity refill changed old shot's collision/credit")
	}
	for _, infinity := range []bool{false, true} {
		t.Run(fmt.Sprint("grenade/", infinity), func(t *testing.T) {
			if infinity {
				a := newSeededInfiniteArena(503)
				p := a.addPilot("Pilot", false, 0, 0, 0, 0)
				p.kit = Tank{}
				applyPower(&p.kit, "grenade", 15, 8)
				p.kit.Charges = 1
				a.weaponControl(p, true, true)
				if len(a.bullets) != 1 {
					t.Fatal("grenade did not launch")
				}
				applyPower(&p.kit, "rapid", 15, 8)
				b := &a.bullets[0]
				a.weaponControl(p, false, false)
				a.weaponControl(p, true, true)
				if b.dead || len(a.bullets) < 2 || a.bullets[1].Kind != "rapid" {
					t.Fatal("old grenade consumed fresh weapon trigger")
				}
				a.bullets[0].Life = tickDT / 2
				a.advanceBullets()
				found := false
				for _, fx := range a.effects {
					found = found || fx.Kind == "blast"
				}
				if !found {
					t.Fatal("old grenade lost natural fuse")
				}
			} else {
				g := battle(2)
				p := g.Tanks[0]
				g.Tanks[1].Alive = false
				g.grantPower(p, "grenade")
				p.Charges = 1
				g.weaponControl(p, true, true)
				b := g.Bullets[0]
				g.grantPower(p, "rapid")
				g.weaponControl(p, false, false)
				g.weaponControl(p, true, true)
				if b.Dead || len(g.Bullets) < 2 || g.Bullets[1].Kind != "rapid" {
					t.Fatal("old grenade consumed fresh weapon trigger")
				}
				b.Life = tickDT / 2
				g.updateBullets(tickDT)
				if !b.Dead {
					t.Fatal("old grenade lost natural fuse")
				}
			}
		})
	}
}

func TestAmmoEpochTransportAndWrapPreserveLegacyRapidTuple(t *testing.T) {
	g := battle(2)
	g.Tanks[0].AmmoEpoch = 7
	g.Bullets = []*Bullet{{ID: 1, Owner: 0, Kind: "rapid", Color: tankColors[0], AmmoEpoch: 6}, {ID: 2, Owner: 0, Kind: "rapid", Color: tankColors[0], AmmoEpoch: 7}, {ID: 3, Owner: 1, Kind: "rapid", Color: tankColors[1]}, {ID: 4, Owner: 0, Color: tankColors[0], AmmoEpoch: 8}}
	h, r, _ := performanceRoom437(0)
	r.Game = g
	wire := h.stateWire(r)
	if fmt.Sprint(wire.MachineAmmoEpochs) != "[6 7 0]" || len(wire.MachineBullets) != 3 || len(wire.MachineBullets[0]) != 12 || wire.Bullets[0].AmmoEpoch != 8 || wire.Tanks[0].AmmoEpoch != 7 {
		t.Fatal("epoch transport changed tuples/order", wire.MachineAmmoEpochs)
	}
	encoded, _ := json.Marshal(wire)
	reference, _ := json.Marshal(h.stateMessage(r))
	if !bytes.Equal(encoded, reference) {
		t.Fatal("optimized epoch packet differs from reference")
	}
	for _, b := range g.Bullets {
		b.AmmoEpoch = 0
	}
	wire = h.stateWire(r)
	encoded, _ = json.Marshal(wire)
	if len(wire.MachineAmmoEpochs) != 0 || bytes.Contains(encoded, []byte("machineAmmoEpochs")) {
		t.Fatal("zero legacy epoch vector was not omitted")
	}
	p := &Tank{AmmoEpoch: maxAmmoEpoch, fireHeld: true, fireBlocked: true, rapidTick: 10, rapidFired: true}
	refillAmmo(p)
	if p.AmmoEpoch != 1 || !p.fireHeld || !p.fireBlocked || !p.rapidFired || p.rapidTick != 10 {
		t.Fatal("wrap/reset changed held input or rapid cadence")
	}
	a := newSeededInfiniteArena(503)
	c := partySnapshotClient()
	q := a.join(c, "Pilot", time.Now())
	q.kit.AmmoEpoch = 9
	q.X, q.Y = 42, 42
	a.bullets = []infiniteBullet{{ID: 1, Owner: q.ID, Kind: "grenade", AmmoEpoch: 8, Life: 7, X: 50, Y: 42}, {ID: 2, Owner: q.ID, Kind: "grenade", AmmoEpoch: 9, Life: 5, X: 50, Y: 42}, {ID: 3, Owner: q.ID, spawn: q.kit.SpawnSerial, AmmoEpoch: 9, Life: 4, X: 50, Y: 42}, {ID: 4, Owner: q.ID, spawn: q.kit.SpawnSerial, AmmoEpoch: 9, Life: 4, X: 50, Y: 42, boosted: true}}
	a.broadcast()
	snapshot := readPartySnapshot(t, c)
	if snapshot.Tanks[0].AmmoEpoch != 9 || snapshot.Tanks[0].AmmoUsed != 1 || snapshot.Tanks[0].Grenades != 1 || snapshot.Tanks[0].GrenadeLife != 5 || len(snapshot.Bullets) != 4 {
		t.Fatal("Infinity HUD lost current ammo or retired old visible shots", snapshot.Tanks[0])
	}
}

func TestRepeatedRefillsKeepRapidSixtyHzAndLegacyTupleBound(t *testing.T) {
	g := battle(maxTanks)
	g.World.Cols, g.World.Rows = 24, 14
	g.World.Width, g.World.Height = 24*cellSize, 14*cellSize
	g.World.Walls = nil
	for i, p := range g.Tanks {
		p.X, p.Y, p.Angle = 42, 42+float64(i)*100, 0
		p.Invulnerable = 1000
		p.SpawnProtected = false
	}
	for range 240 {
		g.Tick++
		for _, p := range g.Tanks {
			g.grantPower(p, "rapid")
			if !g.fire(p) {
				t.Fatal("first rapid shot in tick blocked")
			}
			g.grantPower(p, "shield")
			if g.fire(p) {
				t.Fatal("refill allowed two rapid shots within one tick")
			}
		}
		g.updateBullets(tickDT)
		if len(g.Bullets) > maxTanks*machineCapacity {
			t.Fatal("natural rapid TTL exceeded legacy transport bound", len(g.Bullets))
		}
	}
}

func TestStarmanCannotExceedFiveLiveOrdinaryRounds(t *testing.T) {
	for _, infinity := range []bool{false, true} {
		h := newMachineSynergyArena(infinity)
		if !h.fire() {
			t.Fatal("ordinary shot unavailable")
		}
		h.grant("starman")
		for range 4 {
			if !h.fire() {
				t.Fatal("Starman should skip reload until all five slots are used")
			}
		}
		h.grant("shield")
		if h.fire() || len(h.shots()) != 5 {
			t.Fatal("Starman granted a sixth standard slot")
		}
		h.tank.StarmanTime = tickDT
		h.stepHeld(false, false)
		if h.fire() {
			t.Fatal("Starman expiry retired ordinary shots")
		}
	}
}

func TestRespawnAdvancesAmmoEpochWithoutRetiringPreviousLifeShots(t *testing.T) {
	g, _ := objectiveFixture("ctf")
	p := g.Tanks[0]
	p.AmmoEpoch = 99
	p.Power = "rapid"
	p.MachineRounds = 1
	p.Cooldown = .7
	old := &Bullet{ID: 100, Owner: p.ID, AmmoEpoch: 99, Life: 5}
	g.Bullets = []*Bullet{old}
	g.respawnTank(p)
	assertFullReadyAmmo(t, p, 100)
	if old.Dead || len(g.Bullets) != 1 || !p.SpawnProtected {
		t.Fatal("respawn changed old shot physics or spawn protection")
	}
	a := newSeededInfiniteArena(503)
	q := a.addPilot("Pilot", false, 0, 0, 0, 0)
	if q.kit.AmmoEpoch != 0 {
		t.Fatal("fresh actor must use legacy-compatible initial epoch0")
	}
	applyPower(&q.kit, "shield", 15, 8)
	epoch := q.kit.AmmoEpoch
	a.bullets = []infiniteBullet{{ID: 100, Owner: q.ID, AmmoEpoch: epoch, Life: 5}}
	id := q.ID
	q.Score = 17
	a.spawn(q, q.X, q.Y, 2, 5)
	assertFullReadyAmmo(t, &q.kit, epoch+1)
	if a.bullets[0].dead || q.ID != id || q.Score != 17 || !q.kit.SpawnProtected {
		t.Fatal("Infinity respawn changed old physics, score, identity or spawn protection")
	}
}

func TestSpecialBonusShotsYieldToTheSameWeaponAfterStarman(t *testing.T) {
	for _, infinity := range []bool{false, true} {
		h := newMachineSynergyArena(infinity)
		h.grant("homing")
		if !h.fire() {
			t.Fatal("first homing shot was not accepted")
		}
		first := h.shots()[0]
		h.grant("starman")
		for range machineCapacity {
			if !h.fire() {
				t.Fatal("Starman blocked a bonus shot")
			}
		}
		if h.tank.Charges != 2 {
			t.Fatal("Starman spent the underlying magazine")
		}
		h.tank.StarmanTime = tickDT
		h.stepHeld(false, false)
		if !h.fire() {
			t.Fatal("bonus projectiles occupied the original weapon's slots")
		}
		shots := h.shots()
		if len(shots) != machineCapacity || shots[0].id != first.id || shots[0].boosted || shots[len(shots)-1].boosted {
			t.Fatal("capacity guard retired a real shot instead of the oldest bonus shots")
		}
	}
}

func TestStandardSlotsFollowLifeAcrossWeaponExpiryAndRespawn(t *testing.T) {
	for _, infinity := range []bool{false, true} {
		h := newMachineSynergyArena(infinity)
		for range 5 {
			h.tank.Cooldown = 0
			if !h.fire() {
				t.Fatal("regular magazine lacked five slots")
			}
		}
		h.grant("cannon")
		h.tank.PowerTime = tickDT / 2
		h.stepHeld(false, false)
		if h.tank.Power != "" || h.fire() {
			t.Fatal("weapon expiry unlocked occupied regular slots")
		}
		if infinity {
			h.arena.spawn(h.pilot, h.pilot.X, h.pilot.Y, 2, 5)
		} else {
			h.game.respawnTank(h.tank)
		}
		h.tank.SpawnProtected = false
		if !h.fire() || len(h.shots()) != 6 {
			t.Fatal("previous-life shells disappeared or occupied the new life's magazine")
		}
	}
}
