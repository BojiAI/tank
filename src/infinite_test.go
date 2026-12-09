package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"math"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestInfiniteShotBounceAndRespawn(t *testing.T) {
	a := newSeededInfiniteArena(16)
	now := time.Now()
	first, second := a.join(fakeClient(), "First", now), a.join(fakeClient(), "Second", now)
	a.nextBot = 1000
	a.tick = 60
	var wall Wall
	for _, candidate := range a.maze.wallsNear(-500, -500, 500, 500) {
		if candidate.Axis == "v" {
			wall = candidate
			break
		}
	}
	if wall.H == 0 {
		t.Fatal("test seed needs a vertical wall")
	}
	y := wall.Y + wall.H/2
	first.X, first.Y, first.Angle, first.Protected = wall.X-30, y, 0, false
	second.X, second.Y, second.Protected = wall.X+wall.W+30, y, false
	for range 40 {
		a.drive(first, Input{Forward: true})
	}
	if first.X > wall.X-tankRadius {
		t.Fatalf("tank moved through wall: x=%f, wall=%+v", first.X, wall)
	}

	first.X = wall.X - 40
	bullet := infiniteBullet{Owner: first.ID, X: first.X + 28, Y: y, VX: 282}
	if a.advanceBullet(&bullet, 60, 0) || bullet.Bounces != 1 || bullet.VX >= 0 {
		t.Fatalf("expected a reflected bullet to terminate on its shooter, got %+v", bullet)
	}
	if first.HP != 0 || first.Score != -1 || second.HP != infiniteMaxHP {
		t.Fatal("self damage gave kill credit or bypassed a wall")
	}

	second.X, second.HP = wall.X-85, 1
	bullet = infiniteBullet{Owner: first.ID, X: first.X - 28, Y: y}
	if a.advanceBullet(&bullet, -20, 0) || second.HP != 0 || first.Score != 0 || second.Score != -1 {
		t.Fatal("a lethal hit must consume the projectile, add a point, and deduct a point")
	}
	if death := second.wireTank(a.tick); death.KilledBy != "First" || death.RespawnTime != 1 {
		t.Fatalf("death did not report the shooter and one-second timer: %+v", death)
	}
	for range 59 {
		a.step(now)
	}
	if second.HP != 0 {
		t.Fatal("pilot respawned early")
	}
	a.step(now)
	if second.HP != infiniteMaxHP || second.Score != -1 || !second.Protected || second.KilledBy != "" || a.maze.blocked(second.X, second.Y, tankRadius) {
		t.Fatalf("respawn lost score, protection, or a valid spawn position: %+v", second)
	}
}

func TestInfiniteCannonLifetimeAndAmmo(t *testing.T) {
	const lifetime = 5.3
	const rangeAfterMuzzle = lifetime * cannonSpeed
	const muzzle = tankRadius + cannonRadius + 1
	ticksBeforeExpiry := int(math.Round(lifetime/tickDT)) - 1
	for _, tc := range []struct {
		name         string
		boundaryGap  float64
		target, kill bool
	}{
		{name: "miss"},
		{name: "hit near expiry beyond 18 cells", target: true, boundaryGap: -1, kill: true},
		{name: "miss just beyond expiry distance", target: true, boundaryGap: 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			a := newSeededInfiniteArena(37)
			now := time.Unix(0, 0)
			c := fakeClient()
			shooter := a.join(c, "Shooter", now)
			shooter.kit.Invulnerable = 0 // This weapon/input fixture starts after spawn protection.
			shooter.X, shooter.Y, shooter.Angle = 46, 42, 0
			var target *infinitePilot
			if tc.target {
				target = a.join(fakeClient(), "Target", now)
				target.X = shooter.X + muzzle + rangeAfterMuzzle + tankRadius + cannonRadius + tc.boundaryGap
				target.Y, target.Protected = shooter.Y, false
			}
			drain(c)
			applyPower(&shooter.kit, "cannon", infinitePowerDuration, infiniteStarDuration)
			a.fire(shooter)
			if len(a.bullets) != 1 || a.bullets[0].Kind != "cannon" || a.bullets[0].X != shooter.X+muzzle {
				t.Fatalf("expected one Cannon projectile at the muzzle: %+v", a.bullets)
			}
			for range ticksBeforeExpiry {
				a.advanceBullets()
			}
			if len(a.bullets) != 1 || a.bullets[0].Bounces != 0 || target != nil && target.HP == 0 {
				t.Fatalf("shot should still be alive with no hit before its final tick: %+v", a.bullets)
			}
			if traveled := a.bullets[0].X - shooter.X - muzzle; traveled <= 18*cellSize {
				t.Fatalf("shot stopped at %.1f units instead of traveling past 18 cells", traveled)
			}
			if math.Abs(a.bullets[0].Life-tickDT) > 1e-9 {
				t.Fatalf("remaining flight time = %.6fs, want one tick", a.bullets[0].Life)
			}
			checkAmmo := func(want int) {
				t.Helper()
				a.broadcast()
				var snapshot infiniteSnapshot
				if err := json.Unmarshal(<-c.send, &snapshot); err != nil {
					t.Fatal(err)
				}
				if len(snapshot.Tanks) != 1 || snapshot.Tanks[0].AmmoUsed != want || len(snapshot.Bullets) != 0 {
					t.Fatalf("expected %d ammo slots occupied and no visible bullets, got %+v", want, snapshot)
				}
			}
			checkAmmo(1)
			a.advanceBullets()
			if len(a.bullets) != 0 {
				t.Fatalf("shot survived the 5.3-second lifetime: %+v", a.bullets)
			}
			if target != nil && (target.HP == 0) != tc.kill {
				t.Fatalf("target HP = %d with collision point %.1f units relative to the range limit", target.HP, tc.boundaryGap)
			}
			checkAmmo(0)
		})
	}
}

func TestInfiniteCannonPiercesEveryTankThroughWall(t *testing.T) {
	a := newSeededInfiniteArena(16)
	now := time.Unix(0, 0)
	shooter := a.join(fakeClient(), "Shooter", now)
	shooter.kit.Invulnerable = 0 // This weapon/input fixture starts after spawn protection.
	first := a.join(fakeClient(), "First", now)
	second := a.join(fakeClient(), "Second", now)
	var wall Wall
	for _, candidate := range a.maze.wallsNear(-500, -500, 500, 500) {
		if candidate.Axis == "v" {
			wall = candidate
			break
		}
	}
	if wall.H == 0 {
		t.Fatal("test seed needs a vertical wall")
	}
	y := wall.Y + wall.H/2
	shooter.X, shooter.Y, shooter.Angle = wall.Line-cellSize/2, y, 0
	first.X, first.Y, first.Protected = wall.Line+cellSize/2, y, false
	second.X, second.Y, second.Protected = first.X+cellSize, y, false
	if !a.rayBlocked(shooter.X, y, first.X-shooter.X, 0, cannonRadius) {
		t.Fatal("test wall must block a conventional shot")
	}
	applyPower(&shooter.kit, "cannon", infinitePowerDuration, infiniteStarDuration)
	a.fire(shooter)
	for range 8 {
		a.advanceBullets()
	}
	if first.HP != 0 || second.HP != 0 || shooter.Score != 2 || len(a.bullets) != 1 {
		t.Fatalf("Cannon must pass through the wall and every tank: first HP=%d, second HP=%d, score=%d, bullets=%+v", first.HP, second.HP, shooter.Score, a.bullets)
	}
}

func TestInfinitePauseHoldsRespawnAndKeepsArenaLive(t *testing.T) {
	a := newSeededInfiniteArena(37)
	now := time.Now()
	paused, other := a.join(fakeClient(), "Paused", now), a.join(fakeClient(), "Other", now)
	a.nextBot, a.nextPickup = 1000, 1000
	pausedX, pausedY, pausedAngle := paused.X, paused.Y, paused.Angle
	otherX, otherY := other.X, other.Y
	spawn := paused.Spawn

	a.setInput(paused, Input{Seq: 1, Fire: true}, false, now)
	a.setInput(paused, Input{Seq: 2, Fire: true, Forward: true, StickY: 1}, true, now)
	a.setInput(other, Input{Seq: 1, Forward: true}, false, now)
	a.step(now)
	if paused.X != pausedX || paused.Y != pausedY || paused.Angle != pausedAngle || a.nextBullet != 0 || paused.Ack != 2 {
		t.Fatalf("pause failed to neutralize and acknowledge movement, aim or a pending shot: %+v", paused)
	}
	if other.X == otherX && other.Y == otherY {
		t.Fatal("another pilot stopped moving when the menu opened")
	}

	paused.kit.Invulnerable, paused.Protected = 0, false
	a.hurt(paused, other.ID, other.Team, other.Name)
	if paused.HP != 0 || paused.Score != -1 || other.Score != 1 {
		t.Fatal("a paused pilot must still take damage and lose a point on death")
	}
	for range infiniteRespawnTicks + 1 {
		a.step(now.Add(inputTimeout + time.Millisecond))
	}
	if death := paused.wireTank(a.tick); death.HP != 0 || death.Spawn != spawn || death.RespawnTime != 0 || death.KilledBy != other.Name {
		t.Fatalf("pause did not retain the death and attacker after the timer or control timeout: %+v", death)
	}
	a.setInput(paused, Input{Seq: 3}, false, now.Add(inputTimeout+time.Millisecond))
	a.step(now.Add(inputTimeout + time.Millisecond))
	if paused.HP != infiniteMaxHP || paused.Spawn != spawn+1 || paused.Score != -1 || !paused.Protected || paused.KilledBy != "" {
		t.Fatalf("resuming after the respawn timer did not restore the pilot with score and protection: %+v", paused)
	}
}

func TestInfiniteFireEdgeAndProximitySnapshot(t *testing.T) {
	a := newSeededInfiniteArena(37)
	now := time.Now()
	c := fakeClient()
	p := a.join(c, "Pilot", now)
	p.kit.Invulnerable = 0 // This weapon/input fixture starts after spawn protection.
	other := a.join(fakeClient(), "Distant", now)
	other.X = p.X - infiniteSight*2
	a.nextBot = 1000
	drain(c)
	a.setInput(p, Input{Fire: true}, false, now)
	a.setInput(p, Input{}, false, now)
	a.step(now)
	if a.nextBullet != 1 {
		t.Fatal("press and release between ticks lost the shot")
	}
	a.step(now)
	if a.nextBullet != 1 {
		t.Fatal("one fire edge produced more than one shot")
	}
	a.broadcast()
	var packet infiniteSnapshot
	if err := json.Unmarshal(<-c.send, &packet); err != nil {
		t.Fatal(err)
	}
	if packet.Type != "state" || packet.Players != 2 || len(packet.Tanks) != 1 || packet.Tanks[0].ID != p.ID || packet.Leaders == nil {
		t.Fatalf("invalid proximity snapshot: %+v", packet)
	}

	a.remove(p)
	a.remove(other)
	if len(a.pilots)+len(a.bullets) != 0 {
		t.Fatal("empty arena retained match state")
	}
}

func TestInfiniteSnapshotReportsCombatStateOutsideView(t *testing.T) {
	a := newSeededInfiniteArena(37)
	now := time.Now()
	c := fakeClient()
	p := a.join(c, "Pilot", now)
	p.kit.Invulnerable = 0 // This weapon/input fixture starts after spawn protection.
	other := a.join(fakeClient(), "Other", now)
	other.X, other.Y = p.X, p.Y+100
	drain(c)
	applyPower(&p.kit, "cannon", infinitePowerDuration, infiniteStarDuration)
	a.fire(p)
	// A pickup can change the weapon while the previous weapon is reloading.
	applyPower(&p.kit, "grenade", infinitePowerDuration, infiniteStarDuration)
	a.advanceEquipment(p)
	far := p.X + 2*infiniteSight
	a.bullets = append(a.bullets,
		infiniteBullet{ID: 2, Owner: p.ID, AmmoEpoch: p.kit.AmmoEpoch, X: far, Kind: "grenade", Life: 4},
		infiniteBullet{ID: 3, Owner: p.ID, AmmoEpoch: p.kit.AmmoEpoch, X: far, Kind: "grenade", Life: 7, boosted: true},
		infiniteBullet{ID: 4, Owner: p.ID, AmmoEpoch: p.kit.AmmoEpoch, X: far, Kind: "grenade", Life: 9, dead: true},
		infiniteBullet{ID: 5, Owner: p.ID, AmmoEpoch: p.kit.AmmoEpoch, X: far, Kind: "grenade", Life: 0},
		infiniteBullet{ID: 6, Owner: other.ID, X: far, Kind: "homing", Life: 1, Target: p.ID},
	)
	other.HP, other.respawn = 0, a.tick+infiniteRespawnTicks
	a.broadcast()
	var packet infiniteSnapshot
	if err := json.Unmarshal(<-c.send, &packet); err != nil {
		t.Fatal(err)
	}
	if len(packet.Bullets) != 1 || packet.Bullets[0].Kind != "cannon" {
		t.Fatalf("out-of-view combat state leaked extra projectile positions: %+v", packet.Bullets)
	}
	if len(packet.Tanks) != 2 {
		t.Fatalf("expected both nearby tanks: %+v", packet.Tanks)
	}
	hud := packet.Tanks[0]
	if hud.ID != p.ID || hud.Power != "grenade" || hud.CooldownTotal != 0 ||
		hud.Cooldown != 0 ||
		hud.AmmoUsed != 1 || hud.Grenades != 2 || hud.GrenadeLife != 7 || !hud.Locked {
		t.Fatalf("incorrect combat state: %+v", hud)
	}
	if packet.Tanks[1].RespawnTime != 1 {
		t.Fatalf("incorrect respawn time: %+v", packet.Tanks[1])
	}
}

func TestInfiniteSnapshotIncludesVisibleGuidedProjectileLocks(t *testing.T) {
	a := newSeededInfiniteArena(37)
	now := time.Now()
	c := fakeClient()
	p := a.join(c, "Pilot", now)
	other := a.join(fakeClient(), "Other", now)
	drain(c)
	a.bullets = []infiniteBullet{
		{ID: 1, Owner: other.ID, X: p.X, Y: p.Y, Kind: "homing", Life: 3, Target: p.ID},
		{ID: 2, Owner: other.ID, X: p.X, Y: p.Y, Kind: "grenade", Life: 6, Target: p.ID},
		{ID: 3, Owner: other.ID, X: p.X, Y: p.Y, Kind: "homing", Life: 3},
		{ID: 4, Owner: other.ID, X: p.X, Y: p.Y, Life: 3},
	}
	a.broadcast()
	var packet struct {
		Bullets []struct {
			Target *int `json:"target"`
		}
	}
	if err := json.Unmarshal(<-c.send, &packet); err != nil {
		t.Fatal(err)
	}
	if len(packet.Bullets) != 4 {
		t.Fatalf("expected four visible bullets, got %d", len(packet.Bullets))
	}
	for i, b := range packet.Bullets {
		if i < 2 && (b.Target == nil || *b.Target != p.ID) {
			t.Fatalf("guided bullet %d is missing its visible lock", i)
		}
		if i >= 2 && b.Target != nil {
			t.Fatalf("unlocked bullet %d should omit its target", i)
		}
	}
}

func TestInfiniteProjectileReportsRelocatedBotCallsign(t *testing.T) {
	a := newSeededInfiniteArena(37)
	c := fakeClient()
	target := a.join(c, "Pilot", time.Now())
	drain(c)
	shooter := a.addPilot("RUST", true, 0, 0, 0, 0)
	shooter.kit.Invulnerable = 0 // This weapon/input fixture starts after spawn protection.
	target.X, target.Y, target.Protected = 142, 42, false
	shooter.X, shooter.Y, shooter.Angle = 42, 42, 0
	applyPower(&shooter.kit, "cannon", infinitePowerDuration, infiniteStarDuration)
	a.fire(shooter)
	if len(a.bullets) != 1 {
		t.Fatal("expected a live projectile before culling the bot")
	}
	shooter.X = target.X + 17*cellSize
	spawn := shooter.Spawn
	a.populate()
	if a.pilotByID(shooter.ID) != shooter || shooter.Spawn != spawn+1 || shooter.Name != "RUST" {
		t.Fatal("distant roaming bot did not relocate with its original identity")
	}
	if !a.advanceBullet(&a.bullets[0], 100, 0) || target.HP != 0 {
		t.Fatal("expected the surviving projectile to kill the pilot")
	}
	a.broadcast()
	var packet infiniteSnapshot
	if err := json.Unmarshal(<-c.send, &packet); err != nil {
		t.Fatal(err)
	}
	if len(packet.Tanks) == 0 || packet.Tanks[0].ID != target.ID || packet.Tanks[0].KilledBy != shooter.Name {
		t.Fatalf("death snapshot lost the culled bot's callsign: %+v", packet.Tanks)
	}
}

func TestInfiniteFireTimeoutPreservesPressIdentity(t *testing.T) {
	a := newSeededInfiniteArena(37)
	now := time.Now()
	p := a.join(fakeClient(), "Pilot", now)
	p.kit.Invulnerable = 0 // This weapon/input fixture starts after spawn protection.
	a.nextBot = 1000
	applyPower(&p.kit, "grenade", infinitePowerDuration, infiniteStarDuration)
	a.setInput(p, Input{Fire: true}, false, now)
	afterTimeout := now.Add(inputTimeout + time.Millisecond)
	a.setInput(p, Input{}, false, afterTimeout)
	a.step(afterTimeout)
	if a.nextBullet != 0 {
		t.Fatal("fresh neutral input revived an expired press")
	}

	a.setInput(p, Input{Fire: true}, false, afterTimeout)
	a.step(afterTimeout)
	if len(a.bullets) != 1 || a.bullets[0].Kind != "grenade" {
		t.Fatal("fresh press did not throw a grenade")
	}
	afterTimeout = afterTimeout.Add(inputTimeout + time.Millisecond)
	a.step(afterTimeout)
	a.setInput(p, Input{Fire: true}, false, afterTimeout)
	a.step(afterTimeout)
	if len(a.bullets) != 1 {
		t.Fatal("held heartbeat detonated a grenade after timeout")
	}
	a.setInput(p, Input{}, false, afterTimeout)
	a.setInput(p, Input{Fire: true}, false, afterTimeout)
	a.step(afterTimeout)
	if len(a.bullets) != 0 {
		t.Fatal("release and fresh press did not detonate the grenade")
	}
}

func TestInfiniteRespawnDoesNotTurnHeldFireIntoGrenadeDetonation(t *testing.T) {
	a := newSeededInfiniteArena(37)
	now := time.Now()
	p := a.join(fakeClient(), "Pilot", now)
	a.nextBot, a.nextPickup = 1000, 1000
	p.kit.Invulnerable, p.Protected = 0, false
	a.setInput(p, Input{Seq: 1, Fire: true}, false, now)
	a.bullets = []infiniteBullet{{Owner: p.ID, Kind: "grenade", X: p.X, Y: p.Y, Life: 10}}
	a.hurt(p, p.ID+1, 0, "Opponent")
	for i := 0; i < infiniteRespawnTicks; i++ {
		a.setInput(p, Input{Seq: uint64(i + 2), Fire: true}, false, now)
		a.step(now)
	}
	if p.HP != infiniteMaxHP {
		t.Fatal("pilot did not respawn")
	}
	a.setInput(p, Input{Seq: 62, Fire: true}, false, now)
	a.step(now)
	hasGrenade := func() bool {
		for _, b := range a.bullets {
			if b.Kind == "grenade" && !b.dead {
				return true
			}
		}
		return false
	}
	if !hasGrenade() {
		t.Fatal("the next held-fire heartbeat detonated the grenade without a fresh press")
	}
	for range 60 {
		a.step(now)
	}
	a.setInput(p, Input{Seq: 63}, false, now)
	a.setInput(p, Input{Seq: 64, Fire: true}, false, now)
	a.step(now)
	if !hasGrenade() {
		t.Fatal("a fresh press detonated the previous life's retired grenade")
	}
}

func TestInfinitePickupsAndOneHitCombat(t *testing.T) {
	a := newSeededInfiniteArena(37)
	now := time.Now()
	shooter := a.join(fakeClient(), "Shooter", now)
	target := a.join(fakeClient(), "Target", now)
	target.kit.Invulnerable, target.Protected = 0, false
	a.pickups = []Pickup{{X: target.X, Y: target.Y, Type: "shield", Life: 30}}
	a.collectPickup(target)
	if target.kit.ShieldCharges != 1 || a.pickups[0].Life != 0 {
		t.Fatal("a shield must be collected and removed exactly once")
	}
	a.hurt(target, shooter.ID, shooter.Team, shooter.Name)
	if target.HP != 1 || target.kit.ShieldCharges != 0 || !target.Protected || target.KilledBy != "" {
		t.Fatal("shield did not absorb the shot")
	}
	for range 21 {
		a.advanceEquipment(target)
	}
	a.hurt(target, shooter.ID, shooter.Team, shooter.Name)
	if target.HP != 0 || target.Score != -1 || shooter.Score != 1 {
		t.Fatal("one unshielded hit must kill and adjust both scores")
	}
}

func TestInfiniteGrenadeHomingTurnsAtMissileRate(t *testing.T) {
	a := newSeededInfiniteArena(37)
	a.pilots = []*infinitePilot{{infiniteTank: infiniteTank{ID: 1, X: 63, Y: 67, HP: 1}}}
	for _, weapon := range []struct {
		kind        string
		speed, turn float64
	}{
		{"homing", missileSpeed, missileTurn},
		{"grenade", grenadeSpeed, missileTurn},
	} {
		a.bullets = []infiniteBullet{{Kind: weapon.kind, X: 42, Y: 42, VX: weapon.speed, Life: 9, age: 1, radius: 6}}
		a.advanceBullets()
		if len(a.bullets) != 1 || a.bullets[0].Target != 1 {
			t.Fatalf("%s must keep flying and acquire the target, got %+v", weapon.kind, a.bullets)
		}
		b := a.bullets[0]
		if angle, want := math.Atan2(b.VY, b.VX), weapon.turn*tickDT; math.Abs(angle-want) > 1e-12 {
			t.Fatalf("%s turn = %v, want %v", weapon.kind, angle, want)
		}
	}
}

func TestInfiniteStarmanContactAwardsOneKillAndRespectsProtection(t *testing.T) {
	a := newSeededInfiniteArena(37)
	now := time.Now()
	attacker := a.join(fakeClient(), "Attacker", now)
	target := a.join(fakeClient(), "Target", now)
	a.nextBot, a.nextPickup = 1000, 1000
	a.pickups = nil
	attacker.X, attacker.Y = 24, 42
	target.X, target.Y = attacker.X+2*tankRadius, attacker.Y
	applyPower(&attacker.kit, "starman", infinitePowerDuration, infiniteStarDuration)
	applyPower(&target.kit, "starman", infinitePowerDuration, infiniteStarDuration)
	target.kit.StarmanTime, target.kit.GhostTime = 0, 0
	target.kit.Invulnerable = 1
	a.step(now)
	if target.HP == 0 {
		t.Fatal("contact ignored temporary invulnerability")
	}
	target.kit.Invulnerable, target.kit.SpawnProtected = 1, true
	applyPower(&target.kit, "shield", infinitePowerDuration, infiniteStarDuration)
	a.step(now)
	if target.HP != 0 || target.respawn != a.tick+infiniteRespawnTicks || target.Score != -1 || attacker.Score != 1 || target.KilledBy != attacker.Name {
		t.Fatalf("contact should bypass spawn protection and the shield and award a normal kill: attacker=%+v target=%+v", attacker, target)
	}
	a.step(now)
	if attacker.Score != 1 || target.Score != -1 {
		t.Fatal("continued contact with a dead tank scored more than once")
	}
}

func TestInfiniteStarmanContactCannotCrossWalls(t *testing.T) {
	a := newSeededInfiniteArena(37)
	now := time.Now()
	attacker := a.join(fakeClient(), "Attacker", now)
	target := a.join(fakeClient(), "Target", now)
	a.nextBot, a.nextPickup = 1000, 1000
	a.pickups = nil
	var wall Wall
	for _, candidate := range a.maze.wallsNear(-500, -500, 500, 500) {
		if candidate.Axis == "v" {
			wall = candidate
			break
		}
	}
	if wall.H == 0 {
		t.Fatal("fixture needs a vertical wall")
	}
	target.X, target.Y = wall.X+wall.W+tankRadius, wall.Y+wall.H/2
	target.kit.Invulnerable = 0
	attacker.Y = target.Y
	applyPower(&attacker.kit, "starman", infinitePowerDuration, infiniteStarDuration)
	for _, x := range []float64{wall.X - 1, wall.X + wall.W/2} {
		attacker.X = x
		a.step(now)
		if target.HP == 0 {
			t.Fatalf("contact from x=%f reached a tank through wall %+v", x, wall)
		}
	}
	attacker.X = wall.X + wall.W + 1
	a.step(now)
	if target.HP != 0 {
		t.Fatal("Starman did not eliminate a tank after reaching the same side of the wall")
	}
}

func TestInfiniteStarmanWeaponsFireWithoutSpendingAmmoOrReloading(t *testing.T) {
	for _, kind := range []string{"regular", "rapid", "scatter", "homing", "grenade", "laser", "cannon"} {
		t.Run(kind, func(t *testing.T) {
			a := newSeededInfiniteArena(37)
			now := time.Now()
			p := a.join(fakeClient(), "Pilot", now)
			a.nextBot, a.nextPickup = 1000, 1000
			k := &p.kit
			if kind != "regular" {
				applyPower(k, kind, infinitePowerDuration, infiniteStarDuration)
				k.Charges, k.MachineRounds, k.PowerTime = 1, 1, 2*tickDT
			}
			k.Cooldown = 1
			applyPower(k, "starman", infinitePowerDuration, infiniteStarDuration)
			if k.Cooldown != 0 {
				t.Fatal("Starman pickup left the old cooldown active")
			}
			power, charges, rounds, remaining := k.Power, k.Charges, k.MachineRounds, k.PowerTime
			for tick := range 16 {
				fire := kind != "grenade" || tick%2 == 0
				a.setInput(p, Input{Seq: uint64(tick + 1), Fire: fire}, false, now)
				a.step(now)
			}
			shots := uint64(16)
			if kind == "regular" {
				shots = 5
			}
			if kind == "grenade" {
				shots = 4
			}
			if k.ShotSerial != shots || k.Cooldown != 0 || k.Power != power || k.PowerTime != remaining || k.Charges != charges || k.MachineRounds != rounds {
				t.Fatalf("want %d volleys with full saved equipment while boosted, got %+v", shots, k)
			}
			k.StarmanTime = tickDT
			a.setInput(p, Input{}, false, now)
			a.step(now)
			if kind != "regular" && k.PowerTime != tickDT {
				t.Fatal("equipped weapon timer did not resume when Starman ended")
			}
		})
	}
}

func TestInfiniteStarmanRetiresOldestProjectileAtSafetyLimit(t *testing.T) {
	a := newSeededInfiniteArena(37)
	p := a.join(fakeClient(), "Pilot", time.Now())
	for id := 1; id <= machineCapacity; id++ {
		a.bullets = append(a.bullets, infiniteBullet{ID: id, Owner: p.ID})
	}
	a.bullets = append(a.bullets, infiniteBullet{ID: machineCapacity + 1, Owner: p.ID + 1})
	a.nextBullet = machineCapacity + 1
	applyPower(&p.kit, "homing", infinitePowerDuration, infiniteStarDuration)
	applyPower(&p.kit, "starman", infinitePowerDuration, infiniteStarDuration)
	for i := 0; i < machineCapacity; i++ {
		a.bullets[i].AmmoEpoch = p.kit.AmmoEpoch
		a.bullets[i].boosted = true
		a.bullets[i].Kind = "homing"
	}
	a.fire(p)
	if a.nextBullet != machineCapacity+2 {
		t.Fatal("safety ceiling blocked Starman from firing")
	}
	if !a.bullets[0].dead || a.bullets[1].dead || a.bullets[machineCapacity].dead || a.bullets[len(a.bullets)-1].dead {
		t.Fatal("ceiling did not retire exactly the oldest owned shot")
	}
}

func TestInfiniteSimultaneousLaserPriorityRotates(t *testing.T) {
	for winner := range 2 {
		a := newSeededInfiniteArena(37)
		now := time.Now()
		pilots := []*infinitePilot{a.join(fakeClient(), "First", now), a.join(fakeClient(), "Second", now)}
		a.nextBot, a.nextPickup = 1000, 1000
		a.tick = uint64(99 + winner)
		foundLane := false
		for x := range 8 {
			px, py := infiniteCenter(x, 0)
			if _, blocked := a.rayWalls(px, py, cellSize, 0, laserRadius); blocked {
				continue
			}
			pilots[0].X, pilots[0].Y, pilots[0].Angle = px, py, 0
			pilots[1].X, pilots[1].Y, pilots[1].Angle = px+cellSize, py, math.Pi
			foundLane = true
			break
		}
		if !foundLane {
			t.Fatal("fixture needs a clear two-cell lane")
		}
		for _, p := range pilots {
			p.kit.Invulnerable = 0
			applyPower(&p.kit, "laser", infinitePowerDuration, infiniteStarDuration)
			a.setInput(p, Input{Fire: true}, false, now)
		}
		a.step(now)
		if pilots[winner].kit.ShotSerial != 1 || pilots[1-winner].kit.ShotSerial != 0 || pilots[winner].Score != 0 || pilots[1-winner].Score != -1 {
			t.Fatalf("tick %d wanted pilot %d to fire first and then take the reflected hit", a.tick, winner)
		}
	}
}

func TestInfiniteLeaderboardRanksTenIncludingBots(t *testing.T) {
	a := newSeededInfiniteArena(51)
	now := time.Now()
	p := a.join(fakeClient(), "Pilot", now)
	bot := a.addPilot("Top bot", true, p.X, p.Y, 3, 6)
	bot.Score, bot.HP = 2, 0
	p.Score = -1
	for range 12 {
		a.addPilot("Other bot", true, p.X, p.Y, 3, 6)
	}
	leaders := a.leaderboard(nil)
	if len(leaders) != 10 || leaders[0].Name != "Top bot" || leaders[0].Score != 2 || !leaders[0].Bot || leaders[9].ID != 11 {
		t.Fatalf("unexpected leaders: %+v", leaders)
	}
	a.pilots = a.pilots[:3]
	bot.ColorIndex = 5
	leaders = a.leaderboard(leaders)
	if leaders[0].ID != bot.ID || leaders[0].ColorIndex != bot.ColorIndex || leaders[1].Score != 0 || leaders[2].ID != p.ID || leaders[2].Score != -1 {
		t.Fatalf("leaderboard lost the current color, respawning bot, or zero/negative score: %+v", leaders)
	}
}

func TestInfiniteLeaderboardCarriesCurrentTankColors(t *testing.T) {
	for _, teams := range []bool{false, true} {
		name := "free for all"
		if teams {
			name = "teams"
		}
		t.Run(name, func(t *testing.T) {
			a := newSeededInfiniteArena(51)
			primaryTeam, secondaryTeam := 0, 0
			if teams {
				rules := defaultRules()
				rules.TeamMode = "teams"
				rules.TeamColors = []int{0, 7, 3, 5}
				a = newRoomInfiniteArena(rules, nil)
				primaryTeam, secondaryTeam = 1, 2
			}
			now := time.Unix(0, 0)
			c := fakeClient()
			primary, local := a.joinSeats(c,
				infiniteSeat{name: "Primary", team: primaryTeam, colorIndex: 0},
				&infiniteSeat{name: "Player 2", team: secondaryTeam, colorIndex: 7}, 0, now)
			distant, _ := a.joinSeats(fakeClient(), infiniteSeat{name: "Distant", team: primaryTeam, colorIndex: 0}, nil, 0, now)
			distant.X = primary.X + 3*infiniteSight
			bot := a.addPilot("Respawning bot", true, primary.X, primary.Y, 3, 6)
			bot.Team, bot.ColorIndex, bot.HP = secondaryTeam, 7, 0
			primary.Score, local.Score, distant.Score, bot.Score = 2, 3, 4, -1
			drain(c)
			a.broadcast()
			var packet struct {
				Tanks   []infiniteTank `json:"tanks"`
				Leaders []struct {
					ID         int  `json:"id"`
					ColorIndex *int `json:"colorIndex"`
					Team       int  `json:"team"`
					Bot        bool `json:"bot"`
				} `json:"leaderboard"`
			}
			if err := json.Unmarshal(<-c.send, &packet); err != nil {
				t.Fatal(err)
			}
			for _, tank := range packet.Tanks {
				if tank.ID == distant.ID {
					t.Fatal("distant tank unexpectedly entered the primary snapshot view")
				}
			}
			pilots := map[int]*infinitePilot{primary.ID: primary, local.ID: local, distant.ID: distant, bot.ID: bot}
			if len(packet.Leaders) != len(pilots) || packet.Leaders[0].ID != distant.ID {
				t.Fatalf("leaderboard lost a pilot or changed score ordering: %+v", packet.Leaders)
			}
			for _, leader := range packet.Leaders {
				pilot := pilots[leader.ID]
				if pilot == nil || leader.ColorIndex == nil || *leader.ColorIndex != pilot.ColorIndex ||
					leader.Team != pilot.Team || leader.Bot != pilot.Bot {
					t.Fatalf("leaderboard does not carry the tank's color and side: %+v", leader)
				}
			}
		})
	}
}

func TestInfiniteSnapshotCountsTheWholeLeaderboardPool(t *testing.T) {
	a := newSeededInfiniteArena(51)
	c := fakeClient()
	p := a.join(c, "Pilot", time.Unix(0, 0))
	for range 9 {
		bot := a.addPilot("Distant bot", true, p.X, p.Y, 3, 6)
		bot.X = p.X + 3*infiniteSight
	}
	a.pilots[1].HP = 0
	drain(c)
	readSnapshot := func(want int) []infiniteLeader {
		t.Helper()
		a.broadcast()
		var packet struct {
			TankCount *int             `json:"tankCount"`
			Players   int              `json:"players"`
			Tanks     []infiniteTank   `json:"tanks"`
			Leaders   []infiniteLeader `json:"leaderboard"`
		}
		if err := json.Unmarshal(<-c.send, &packet); err != nil {
			t.Fatal(err)
		}
		if packet.TankCount == nil || *packet.TankCount != want || packet.Players != 1 || len(packet.Tanks) != 1 || len(packet.Leaders) != 10 {
			t.Fatalf("expected %d total tanks, one nearby human and ten leaders, got %+v", want, packet)
		}
		return packet.Leaders
	}
	first := readSnapshot(10)
	bot := a.addPilot("Eleventh bot", true, p.X, p.Y, 3, 6)
	bot.X, bot.Score = p.X+3*infiniteSight, -1
	second := readSnapshot(11)
	for i, leader := range first {
		if leader != second[i] {
			t.Fatalf("adding an eleventh tank changed the top ten at row %d", i)
		}
	}
	a.pilots = a.pilots[:10]
	readSnapshot(10)
}

func TestInfiniteWebSocketSharesAnAuthoritativeArena(t *testing.T) {
	app := newApp(4, nil)
	app.infinite.public = newSeededInfiniteArena(99)
	done := make(chan struct{})
	go app.infinite.run(done)
	t.Cleanup(func() {
		close(done)
		app.infinite.close()
	})
	server := httptest.NewServer(app.handler())
	t.Cleanup(server.Close)

	_, bad := dialInfinite(t, server.URL, map[string]any{"type": "join", "version": version, "protocol": protocolVersion + 1}, false)
	var refusal map[string]any
	readInfinitePacket(t, bad, &refusal)
	if refusal["type"] != "error" || refusal["code"] != "version_mismatch" || refusal["protocol"] != float64(protocolVersion) {
		t.Fatalf("incompatible protocol did not receive a structured error: %+v", refusal)
	}

	type welcome struct {
		Type     string `json:"type"`
		ID       int    `json:"id"`
		Seed     uint32 `json:"seed"`
		Protocol int    `json:"protocol"`
	}
	var clients [2]welcome
	for i, name := range []string{"First", "Second"} {
		_, reader := dialInfinite(t, server.URL, map[string]any{"type": "join", "version": "999.0.0", "protocol": protocolVersion, "name": name}, false)
		w := &clients[i]
		readInfinitePacket(t, reader, w)
		if w.Type != "welcome" || w.Seed != 99 || w.ID == 0 || w.Protocol != protocolVersion {
			t.Fatalf("invalid welcome: %+v", w)
		}
		var state infiniteSnapshot
		if readInfinitePacket(t, reader, &state) || state.Type != "state" || state.Players != i+1 {
			t.Fatalf("invalid initial world state: %+v", state)
		}
		for _, client := range clients[:i+1] {
			found := false
			for _, tank := range state.Tanks {
				found = found || tank.ID == client.ID
			}
			if !found {
				t.Fatalf("nearby pilot %d absent from state: %+v", client.ID, state)
			}
		}
	}
	if clients[0].ID == clients[1].ID {
		t.Fatal("two connections acquired the same pilot ID")
	}
}

func TestInfiniteWebSocketNegotiatesSnapshotDeflate(t *testing.T) {
	app := newApp(4, nil)
	t.Cleanup(app.infinite.close)
	server := httptest.NewServer(app.handler())
	t.Cleanup(server.Close)
	_, reader := dialInfinite(t, server.URL, map[string]string{"type": "join", "version": version, "name": "Pilot"}, true)
	var welcome infiniteMessage
	if readInfinitePacket(t, reader, &welcome) || welcome.Type != "welcome" {
		t.Fatalf("expected a plain reliable welcome, got %+v", welcome)
	}
	a := app.infinite.public
	a.mu.Lock()
	p := a.pilots[0]
	for i := range 30 {
		a.bullets = append(a.bullets, infiniteBullet{ID: i + 1, X: p.X, Y: p.Y, Owner: p.ID, Kind: "rapid", Life: 2})
	}
	a.broadcast()
	a.mu.Unlock()
	var state infiniteSnapshot
	if !readInfinitePacket(t, reader, &state) || state.Type != "state" || len(state.Bullets) != 30 {
		t.Fatalf("expected compressed state with 30 projectiles, got %s with %d", state.Type, len(state.Bullets))
	}
}

func TestInfinitySocketControlsTwoPilotsAndUnionsTheirViews(t *testing.T) {
	app := newApp(4, nil)
	t.Cleanup(app.infinite.close)
	server := httptest.NewServer(app.handler())
	t.Cleanup(server.Close)
	key, ok := seedLegacyAccountFixture(t, app.hub.callsigns, "", []string{"FIRST", "SECOND"})
	if !ok {
		t.Fatal("legacy fixture")
	}
	conn, reader := dialInfinite(t, server.URL, map[string]string{"type": "join", "version": version, "name": "FIRST", "localName": "SECOND", "publicToken": key}, false)
	var welcome struct {
		Type  string `json:"type"`
		ID    int    `json:"id"`
		Local int    `json:"localId"`
	}
	readInfinitePacket(t, reader, &welcome)
	if welcome.Type != "welcome" || welcome.ID == 0 || welcome.Local == 0 || welcome.ID == welcome.Local {
		t.Fatalf("invalid two-seat welcome: %+v", welcome)
	}
	for _, input := range []string{
		`{"type":"input","seq":11,"paused":true,"forward":true}`,
		`{"type":"input","seq":22,"local":true,"left":true}`,
	} {
		if _, err := conn.Write(maskedFrame(1, true, []byte(input))); err != nil {
			t.Fatal(err)
		}
	}
	a := app.infinite.public
	deadline := time.Now().Add(time.Second)
	for {
		a.mu.Lock()
		first, local := a.pilots[0], a.pilots[1]
		if first.input.Seq == 11 && local.input.Seq == 22 {
			if !first.paused || first.input.Forward || local.paused || !local.input.Left {
				t.Fatalf("controllers shared pause or input: %v %v", first.input, local.input)
			}
			first.X, local.X = 42, 5000
			first.Y, local.Y = 42, 42
			a.pickups = []Pickup{{X: first.X, Y: first.Y, Life: 1}, {X: local.X, Y: local.Y, Life: 1}, {X: 2500, Y: 42, Life: 1}}
			a.broadcast()
			a.mu.Unlock()
			break
		}
		a.mu.Unlock()
		if time.Now().After(deadline) {
			t.Fatal("independent input sequences never reached both pilots")
		}
		time.Sleep(time.Millisecond)
	}
	var state infiniteSnapshot
	readInfinitePacket(t, reader, &state)
	if state.Players != 2 || len(state.Tanks) != 2 || len(state.Pickups) != 2 ||
		state.Tanks[0].ID != welcome.ID || state.Tanks[1].ID != welcome.Local || state.Tanks[1].Name != "SECOND" ||
		state.Rules != nil || state.Result != nil {
		t.Fatalf("incorrect combined public snapshot: %+v", state)
	}
}

func TestPrivateInfinityTeamsCreditDepartedBotAndFreezeAtTarget(t *testing.T) {
	rules := defaultRules()
	rules.Infinity, rules.TeamMode, rules.InfinityTarget = true, "teams", 2
	rules.TeamNames[0] = "Amber"
	a := newRoomInfiniteArena(rules, nil)
	now := time.Now()
	first, _ := a.joinSeats(fakeClient(), infiniteSeat{name: "First", team: 1}, nil, 0, now)
	second, _ := a.joinSeats(fakeClient(), infiniteSeat{name: "Second", team: 2}, nil, 0, now)
	ally, _ := a.joinSeats(fakeClient(), infiniteSeat{name: "Ally", team: 1}, nil, 0, now)
	ally.Protected, second.Protected = false, false
	a.hurt(ally, first.ID, first.Team, first.Name)
	if ally.HP == 0 || first.Score != 0 {
		t.Fatal("friendly fire off did not protect an ally")
	}
	a.hurt(second, a.nextID+1, 1, "Bot") // A departed bot's projectile still belongs to its team.
	if a.teamScores != [4]int{1, -1, 0, 0} || a.result != nil || first.Score != 0 || second.Score != -1 {
		t.Fatalf("unexpected team scores: %v", a.teamScores)
	}
	second.HP, second.kit.Invulnerable = 1, 0
	a.rules.FriendlyFire = true
	a.hurt(ally, first.ID, first.Team, first.Name)
	if ally.HP != 0 || a.teamScores != [4]int{1, -1, 0, 0} || a.result != nil {
		t.Fatal("a permitted friendly kill should net zero team points")
	}
	first.X, first.Y, second.X, second.Y = 35, 42, 65, 42
	applyPower(&first.kit, "starman", infinitePowerDuration, infiniteStarDuration)
	a.nextBot, a.nextPickup = 1<<32, 1<<32
	a.step(now)
	if a.result == nil || *a.result != (infiniteResult{Team: 1, Name: "Amber", Score: 2}) ||
		a.teamScores != [4]int{2, -2, 0, 0} || first.Score != 2 || second.Score != -2 {
		t.Fatalf("wrong final score or winner: %v %+v", a.teamScores, a.result)
	}
	if got := drain(first.client); len(got) != 2 || got[1]["type"] != "state" || got[1]["result"] == nil {
		t.Fatalf("the score target did not send a final state: %v", got)
	}
	tick := a.tick
	a.step(now.Add(time.Second))
	if a.tick != tick || len(first.client.send) != 0 {
		t.Fatal("completed arena continued simulating or broadcasting")
	}
}

func TestPrivateInfinityFreeForAllReachesPersonalTarget(t *testing.T) {
	rules := defaultRules()
	rules.Infinity, rules.InfinityTarget = true, 1
	a := newRoomInfiniteArena(rules, nil)
	now := time.Now()
	winner, target := a.join(fakeClient(), "Winner", now), a.join(fakeClient(), "Target", now)
	target.Protected = false
	a.hurt(target, winner.ID, winner.Team, winner.Name)
	if a.result == nil || *a.result != (infiniteResult{ID: winner.ID, Name: winner.Name, Score: 1}) {
		t.Fatalf("incorrect free-for-all result: %+v", a.result)
	}
}

func TestInfiniteSnapshotSharesOnlyEqualVisibility(t *testing.T) {
	a := newSeededInfiniteArena(9)
	now := time.Now()
	for _, x := range []float64{0, 0, 0, 1} {
		c := fakeClient()
		c.updates = make(chan snapshotFrame, 1)
		p := a.join(c, "Pilot", now)
		p.X, p.Y = x, 0
	}
	for i := range 30 {
		a.bullets = append(a.bullets, infiniteBullet{ID: i + 1, Owner: 1, Kind: "rapid", Life: 2})
	}
	a.pickups = append(a.pickups, Pickup{ID: 1, X: -infiniteSight, Life: 1})
	a.broadcast()
	first, same, plain, edge := <-a.pilots[0].client.updates, <-a.pilots[1].client.updates, <-a.pilots[2].client.updates, <-a.pilots[3].client.updates
	if &first.data[0] != &same.data[0] || &first.data[0] != &plain.data[0] {
		t.Fatal("equal views did not share an encoded snapshot across compatible peers")
	}
	var nearState, edgeState infiniteSnapshot
	if err := json.Unmarshal(plain.data, &nearState); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(edge.data, &edgeState); err != nil {
		t.Fatal(err)
	}
	if len(nearState.Pickups) != 1 || len(edgeState.Pickups) != 0 || len(edgeState.Tanks) != 4 || len(edgeState.Bullets) != 30 {
		t.Fatal("sharing snapshots changed the viewport at the edge of sight")
	}
	for i, tank := range nearState.Tanks {
		if tank.Rank != tank.ID || edgeState.Tanks[i].Rank != tank.Rank {
			t.Fatal("shared views lost the global human ranks")
		}
	}
}

func TestInfiniteSnapshotRanksBothLocalHumansBeyondTheTopTen(t *testing.T) {
	a := newSeededInfiniteArena(37)
	now := time.Unix(0, 0)
	c := fakeClient()
	primary, local := a.joinSeats(c, infiniteSeat{name: "P1"}, &infiniteSeat{name: "P2"}, 0, now)
	otherClient := fakeClient()
	other := a.join(otherClient, "Other", now)
	reserved := a.join(fakeClient(), "Reserved", now)
	a.suspend(reserved)
	primary.X, primary.Y, local.X, local.Y, other.X, other.Y = 0, 0, 0, 0, 0, 0
	local.HP, local.respawn = 0, a.tick+infiniteRespawnTicks
	reserved.X, reserved.Y = 2*infiniteSight, 0
	for i := range 12 {
		bot := a.addPilot(fmt.Sprintf("Bot %d", i+1), true, 0, 0, 0, 0)
		bot.Score, bot.X, bot.Y = 100+i, 2*infiniteSight, 0
		if i == 0 {
			bot.X = 0 // Visible bots still omit the human-only rank field.
		}
		if i == 11 {
			bot.HP = 0 // Respawning competitors remain in the standings.
		}
	}
	a.inactiveBots = append(a.inactiveBots, &infinitePilot{infiniteTank: infiniteTank{ID: 999, Bot: true, Score: 999}})
	drain(c)
	drain(otherClient)
	for pass := range 2 {
		wantRanks := map[int]int{primary.ID: 14, local.ID: 15, other.ID: 16}
		if pass == 1 {
			primary.Score, local.Score = 250, 250
			wantRanks[primary.ID], wantRanks[local.ID] = 2, 3
			for i, j := 0, len(a.pilots)-1; i < j; i, j = i+1, j-1 {
				a.pilots[i], a.pilots[j] = a.pilots[j], a.pilots[i]
			}
		}
		leaders := a.leaderboard(nil)
		a.broadcast()
		for _, client := range []*Client{c, otherClient} {
			var packet struct {
				Tanks []struct {
					ID   int  `json:"id"`
					Bot  bool `json:"bot"`
					Rank *int `json:"rank"`
				} `json:"tanks"`
				Leaders []infiniteLeader `json:"leaderboard"`
			}
			if err := json.Unmarshal(<-client.send, &packet); err != nil {
				t.Fatal(err)
			}
			seen := 0
			for _, tank := range packet.Tanks {
				if tank.Bot {
					if tank.Rank != nil {
						t.Fatal("bot wire unexpectedly contains a rank")
					}
					continue
				}
				if tank.Rank == nil || *tank.Rank != wantRanks[tank.ID] {
					t.Fatalf("human %d rank=%v, want %d", tank.ID, tank.Rank, wantRanks[tank.ID])
				}
				seen++
			}
			if seen != 3 || len(packet.Leaders) != infiniteLeaderCount {
				t.Fatal("snapshot lost a local rank or changed the top-ten limit")
			}
			for i, leader := range packet.Leaders {
				if leader != leaders[i] {
					t.Fatal("human rank changed the global top-ten ordering")
				}
			}
		}
	}
}

func dialInfinite(t *testing.T, url string, first any, deflate bool) (net.Conn, *bufio.Reader) {
	t.Helper()
	host := strings.TrimPrefix(url, "http://")
	c, err := net.Dial("tcp", host)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = c.Close() })
	if err := c.SetDeadline(time.Now().Add(3 * time.Second)); err != nil {
		t.Fatal(err)
	}
	extension := ""
	if deflate {
		extension = "Sec-WebSocket-Extensions: permessage-deflate; client_max_window_bits\r\n"
	}
	_, err = fmt.Fprintf(c, "GET /ws/infinite HTTP/1.1\r\nHost: %s\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nOrigin: %s\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n%s\r\n", host, url, extension)
	if err != nil {
		t.Fatal(err)
	}
	reader := bufio.NewReader(c)
	response, err := http.ReadResponse(reader, &http.Request{Method: "GET"})
	if err != nil {
		t.Fatal(err)
	}
	if response.StatusCode != http.StatusSwitchingProtocols {
		t.Fatalf("expected WebSocket upgrade, got %s", response.Status)
	}
	want := ""
	if deflate {
		want = "permessage-deflate; client_no_context_takeover; server_no_context_takeover"
	}
	if got := response.Header.Get("Sec-WebSocket-Extensions"); got != want {
		t.Fatalf("unexpected negotiated extension %q, want %q", got, want)
	}
	message, err := json.Marshal(first)
	if err != nil {
		t.Fatal(err)
	}
	var join map[string]json.RawMessage
	if err := json.Unmarshal(message, &join); err != nil {
		t.Fatal(err)
	}
	if _, explicit := join["protocol"]; !explicit {
		join["protocol"] = json.RawMessage(fmt.Sprint(protocolVersion))
		message, err = json.Marshal(join)
		if err != nil {
			t.Fatal(err)
		}
	}
	if _, err := c.Write(maskedFrame(1, true, message)); err != nil {
		t.Fatal(err)
	}
	return c, reader
}

func readInfinitePacket(t *testing.T, reader *bufio.Reader, target any) bool {
	t.Helper()
	packet, compressed, err := readTransportMessage(reader)
	if err != nil {
		t.Fatal(err)
	}
	if compressed {
		var err error
		packet, err = inflateMessage(packet, lenLimitForTest)
		if err != nil {
			t.Fatal(err)
		}
	}
	if err := json.Unmarshal(packet, target); err != nil {
		t.Fatalf("decoding %q: %v", packet, err)
	}
	return compressed
}

func TestPublicInfinityReclaimsIdleSeat(t *testing.T) {
	server := newInfiniteServer(newHub(4))
	now := time.Now()
	c := fakeClient()
	if !server.admit(c) {
		t.Fatal("could not open a test Infinity connection")
	}
	conn, reject := server.join(c, infiniteMessage{}, now)
	if reject != "" {
		t.Fatal(reject)
	}
	server.public.setInput(conn.pilot, Input{}, false, now.Add(4*time.Minute))
	aim := Input{AimOnly: true, StickX: 1}
	aimedAt := now.Add(4*time.Minute + 30*time.Second)
	server.public.setInput(conn.pilot, aim, false, aimedAt)
	expiry := aimedAt.Add(infinitePublicIdle)
	server.public.spawn(conn.pilot, conn.pilot.X, conn.pilot.Y, 2, 5)
	server.public.setInput(conn.pilot, aim, false, expiry.Add(-time.Second))
	server.step(expiry.Add(-time.Nanosecond))
	if server.public.players != 1 {
		t.Fatal("pilot was removed before five minutes elapsed from the last active control")
	}
	server.public.setInput(conn.pilot, Input{}, false, expiry)
	server.step(expiry)
	select {
	case <-c.done:
	default:
		t.Fatal("neutral keepalive or stationary aim retained a public socket")
	}
	if server.public.players != 0 || len(server.connections) != 0 {
		t.Fatal("idle public pilot still occupies admission capacity")
	}
}

func TestPrivateInfinityAuthenticatesAndIsolatesRoomPilots(t *testing.T) {
	h, clients, firstRoom := makeRoom(t, 2)
	otherHost := fakeClient()
	h.addClient(otherHost)
	action(t, h, otherHost, map[string]any{"type": "create", "name": "Other host"})
	otherRoom := otherHost.room
	h.mu.Lock()
	firstRoom.Game.Rules.Infinity = true
	otherRoom.Game.Rules.Infinity = true
	h.startRoomInfinity(firstRoom)
	h.startRoomInfinity(otherRoom)
	h.mu.Unlock()
	server := newInfiniteServer(h)
	now := time.Now()
	join := func(code, token string) (infiniteConnection, *Client, string) {
		t.Helper()
		c := fakeClient()
		if !server.admit(c) {
			t.Fatal("could not open a test Infinity connection")
		}
		m, reject := server.join(c, infiniteMessage{Name: "Forged name", Code: code, Token: token}, now)
		if reject != "" {
			server.remove(c)
		}
		return m, c, reject
	}
	if _, _, reject := join(firstRoom.Code, otherHost.player.Token); reject == "" {
		t.Fatal("cross-room token admitted")
	}
	if _, _, reject := join(firstRoom.Code, ""); reject == "" {
		t.Fatal("private room join without token admitted")
	}
	first, firstSocket, reject := join(firstRoom.Code, clients[0].player.Token)
	if reject != "" || first.pilot.Name != clients[0].player.Name {
		t.Fatalf("authorized pilot rejected or caller name trusted: %s", reject)
	}
	second, _, reject := join(firstRoom.Code, clients[1].player.Token)
	if reject != "" || second.arena != first.arena {
		t.Fatalf("pilots in the same room did not share an arena: %s", reject)
	}
	if _, _, reject := join(firstRoom.Code, clients[1].player.Token); reject == "" {
		t.Fatal("one room member joined twice")
	}
	other, _, reject := join(otherRoom.Code, otherHost.player.Token)
	if reject != "" || other.arena == first.arena {
		t.Fatalf("distinct rooms shared an arena: %s", reject)
	}
	public, _, reject := join("", "")
	if reject != "" || public.arena == first.arena || public.arena == other.arena {
		t.Fatalf("public and private pilots shared an arena: %s", reject)
	}
	first.pilot.Score++
	if other.arena.leaderboard(nil)[0].Score != 0 || public.arena.leaderboard(nil)[0].Score != 0 {
		t.Fatal("private kill leaked to another arena")
	}
	server.step(now.Add(infinitePublicIdle))
	if first.arena.players != 2 || other.arena.players != 1 {
		t.Fatal("public idle timer affected a private arena")
	}
	action(t, h, clients[0], map[string]any{"type": "leave"})
	server.step(now)
	if _, connected := server.connections[firstSocket]; connected || !hasError(firstSocket, "room_access_changed") {
		t.Fatal("room departure retained authority or omitted its terminal notice")
	}
	select {
	case <-firstSocket.done:
	case <-time.After(time.Second):
		t.Fatal("room departure did not revoke the Infinity socket")
	}
	if first.arena.players > 1 {
		t.Fatal("room departure retained a private pilot")
	}
}
