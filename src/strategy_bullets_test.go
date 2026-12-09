package main

import (
	"encoding/json"
	"reflect"
	"sync"
	"testing"

	"cel.dev/cel-go/common/types"
	"cel.dev/cel-go/common/types/traits"
)

func TestScriptReadsEveryActiveBulletInStableOrder(t *testing.T) {
	g := battle(2)
	g.Rules.FriendlyFire = true
	for id := 0; id <= maxScriptBullets+2; id++ {
		g.Bullets = append(g.Bullets, &Bullet{ID: id, Owner: 0, Dead: id == 3, RangeLeft: 62.5, SeekDelay: .125})
	}
	script := `cel.bind(n, size(observation.bullets), cel.bind(b, arena.bulletAt(n), {
		"fire": observation.friendlyFire && observation.bulletCount == n + 2 &&
			int(b.id) == n + 1 && b.rangeLeft == 62.5 && b.seekDelay == 0.125 &&
			int(arena.bulletAt(3).id) == int(observation.bullets[3].id)
	}))`
	p, err := compileScript(script)
	if err != nil {
		t.Fatal(err)
	}
	var frame strategyFrame
	in, err := newStrategyDriver(p).controls(g, &frame, 0, 1)
	if err != nil || !in.Fire || len(frame.inlineBullets) != maxScriptBullets {
		t.Fatalf("sparse live bullets not accessible: %+v, %v", in, err)
	}
	q := &gameStrategyQueries{frame: &frame}
	if !reflect.DeepEqual(q.bulletAt(0), frame.inlineBullets[0].observation()) || q.bulletAt(-1) != nil || q.bulletAt(maxScriptBullets+2) != nil {
		t.Fatal("inconsistent inline observations or bounds")
	}
	g.Tick++
	g.Bullets = g.Bullets[:1]
	frame.sample(g)
	if q.bulletAt(1) != nil {
		t.Fatal("new frame retained a previous bullet")
	}
}

func TestParticipantChoosesTargetFromSeatOrder(t *testing.T) {
	g := battle(3)
	g.Tanks[0].X, g.Tanks[1].X, g.Tanks[2].X = 100, 380, 160
	p, err := compileScript(`{"fire": observation.opponents[0].id == 1 &&
		observation.opponents[1].id == 2 &&
		observation.opponents[0].distance > observation.opponents[1].distance}`)
	if err != nil {
		t.Fatal(err)
	}
	in, err := newStrategyDriver(p).controls(g, &strategyFrame{}, 0, 1)
	if err != nil || !in.Fire {
		t.Fatal("the public observation ranked its targets", err)
	}
}

func TestScriptBulletObservationIsLazyAndSharedAcrossSeats(t *testing.T) {
	g := battle(2)
	for i := range maxScriptBullets + 2 {
		g.Bullets = append(g.Bullets, &Bullet{ID: i, X: float64(i), Life: 1})
	}
	var frame strategyFrame
	first := frame.observation(g, g.Tanks[0])
	second := frame.observation(g, g.Tanks[1])
	queries := &gameStrategyQueries{frame: &frame}
	arena := &strategyArena{queries: queries, remaining: strategyQueryBudget}
	execute := func(source string, obs map[string]any) {
		t.Helper()
		program, err := compileScript(source)
		if err != nil {
			t.Fatal(err)
		}
		control, _, err := evaluateScript(program, obs, nil, arena)
		if err != nil || !control.Fire {
			t.Fatalf("bullet read: %+v %v", control, err)
		}
	}
	execute(`{"fire":size(observation.bullets)==96 && observation.bulletCount==98}`, first)
	for i := range frame.bullets {
		if frame.bullets[i].fields != nil {
			t.Fatalf("size materialized bullet %d", i)
		}
	}
	execute(`{"fire": observation.bullets[71].id == 71 && arena.bulletAt(97).id==97}`, first)
	cached := frame.bullets[71].fields
	execute(`{"fire": observation.bullets[71].x==71.0 && arena.bulletAt(71).id==71 && arena.bulletAt(97).id==97}`, second)
	if cached == nil || reflect.ValueOf(cached).Pointer() != reflect.ValueOf(queries.bulletAt(71)).Pointer() {
		t.Fatal("list and indexed queries used different rows")
	}
	for i := range frame.bullets {
		if materialized := frame.bullets[i].fields != nil; materialized != (i == 71 || i == 97) {
			t.Fatalf("materialization of %d was %t", i, materialized)
		}
	}
	// Both a previously-read and an untouched element belong to the old tick.
	for _, b := range g.Bullets {
		b.X += 400
		b.Life = 0.5
	}
	g.Tick++
	newer := frame.observation(g, g.Tanks[0])
	execute(`{"fire":observation.bullets[71].x==71.0 && observation.bullets[5].x==5.0 && observation.bullets[5].life==1.0}`, first)
	execute(`{"fire":observation.bullets[5].x==405.0 && observation.bullets[5].life==0.5}`, newer)
	// Existing comprehensions still iterate ordinary field maps in list order.
	execute(`{"fire":observation.bullets.reduce(b,n,0,int(b.id)+n)==4560}`, first)
}

func TestScriptBulletSnapshotWorkersAndJSON(t *testing.T) {
	g := battle(2)
	g.grantPower(g.Tanks[1], "grenade")
	g.Bullets = []*Bullet{{ID: 3, Owner: 1, Kind: "grenade", X: 2, Y: 3, VX: -4, VY: 5, Life: 0.75, R: 1, RangeLeft: 6,
		SeekDelay: 0.125, Target: -1, Age: 0.25, Bounces: 2, AmmoEpoch: g.Tanks[1].AmmoEpoch}}
	var frame strategyFrame
	view := frame.observation(g, g.Tanks[0])["bullets"].(*scriptBulletList)
	want := map[string]any{"id": 3.0, "owner": 1.0, "kind": "grenade", "x": 2.0, "y": 3.0, "vx": -4.0, "vy": 5.0,
		"life": 0.75, "radius": 1.0, "rangeLeft": 6.0, "seekDelay": 0.125, "target": -1.0, "age": 0.25, "bounces": 2.0, "remoteGrenade": true,
		"hitMask": 0.0, "usesAmmoSlot": true}
	var wg sync.WaitGroup
	for range 8 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			list := strategyValueAdapter{}.NativeToValue(view).(traits.Lister)
			row := list.Get(types.Int(0)).(traits.Mapper)
			if row.Get(types.String("kind")) != types.String("grenade") {
				t.Error("invalid concurrent observation")
			}
		}()
	}
	wg.Wait()
	for _, source := range []any{view, view.observations()} {
		encoded, err := json.Marshal(source)
		var actual []map[string]any
		if err != nil {
			t.Fatal(err)
		}
		if err = json.Unmarshal(encoded, &actual); err != nil || len(actual) != 1 || !reflect.DeepEqual(want, actual[0]) {
			t.Fatalf("wire projection diverged: %s, %v", encoded, err)
		}
	}
}

func TestScriptReadsCannonContactsAndOccupiedAmmoSlots(t *testing.T) {
	g := battle(3)
	shooter, target := g.Tanks[0], g.Tanks[1]
	g.grantPower(shooter, "cannon")
	g.grantPower(target, "shield")
	cannon := &Bullet{Owner: shooter.ID, Kind: "cannon", X: shooter.X, Y: shooter.Y, R: cannonRadius, Life: cannonLifetime, AmmoEpoch: shooter.AmmoEpoch}
	g.cannonSegment(cannon, target.X-shooter.X, 0, 0, tickDT, true)
	g.Bullets = []*Bullet{cannon, {Owner: shooter.ID, boosted: true, AmmoEpoch: shooter.AmmoEpoch}, {Owner: shooter.ID, AmmoEpoch: shooter.AmmoEpoch + 1}}
	var frame strategyFrame
	obs := frame.observation(g, shooter)
	arena := &strategyArena{queries: &gameStrategyQueries{frame: &frame}, remaining: strategyQueryBudget}
	for _, source := range []string{
		`{"fire": observation.bullets[0].hitMask == 2 && arena.bulletAt(0).usesAmmoSlot &&
			!observation.bullets[1].usesAmmoSlot && !observation.bullets[2].usesAmmoSlot}`,
		`func check(s snapshot) decision {
			return decision{fire:s.projectiles[0].hitMask == 2 && bulletAt(0).usesAmmoSlot &&
				!s.bullets[1].usesAmmoSlot && !s.bullets[2].usesAmmoSlot}
		}
		---
		arena.check(observation)`,
	} {
		program := compileFunctionFixture(t, source)
		control, _, err := evaluateScript(program, obs, nil, arena)
		if err != nil || !control.Fire {
			t.Fatalf("projectile contact history or slot occupancy: %+v, %v", control, err)
		}
	}
	// On the next life the same shell may hit this seat again. An old
	// projectile view still describes the old life even if accessed later.
	target.SpawnSerial++
	shooter.AmmoEpoch++
	g.Tick++
	frame.sample(g)
	old := obs["bullets"].(*scriptBulletList).bullets[0].observation()
	if old["hitMask"] != 2 || old["usesAmmoSlot"] != true || frame.bullets[0].hitMask != 0 || frame.bullets[0].usesAmmoSlot {
		t.Fatalf("old or new projectile state drifted across lives: %v, %v", old, frame.bullets[0].observation())
	}
}

func BenchmarkStrategyBulletObservation(b *testing.B) {
	for _, workload := range []string{"unread", "one-index-eight-seats", "eager-prefix"} {
		b.Run(workload, func(b *testing.B) {
			g := battle(2)
			for i := range 128 {
				g.Bullets = append(g.Bullets, &Bullet{ID: i, Owner: i % 2, X: float64(i) + .125, Y: 100, VX: 10, VY: 40, Life: 2})
			}
			var frame strategyFrame
			frame.sample(g)
			b.ReportAllocs()
			b.ResetTimer()
			for range b.N {
				g.Tick++
				frame.sample(g)
				switch workload {
				case "one-index-eight-seats":
					for range 8 {
						frame.inlineBullets[47].observation()
					}
				case "eager-prefix":
					for _, sample := range frame.inlineBullets {
						sample.observation()
					}
				}
			}
		})
	}
}

func TestStrategyDecisionScansFullFrozenProjectileSnapshot(t *testing.T) {
	const source = `func scan(s snapshot) decision {
		rows := s.projectiles
		n := len(rows)
		matched := 0
		sum := 0
		for page := range 4 {
			for slot := range 64 {
				i := page*64+slot
				if i < n {
					b := rows[i]
					if b.id == 5000+3*i && b.owner == i%2 && b.vy == -3*i && b.x == i*0.25 {
						matched = matched+1
					}
					sum = sum+b.x
				}
			}
		}
		return decision{fire:n==s.bulletCount && len(s.bullets)==96 && rows[n-1].kind=="grenade",
			memory:memory{matched:integer(matched),sum:sum}}
	}
	---
	arena.scan(observation)`
	p := compileFunctionFixture(t, source)
	g := battle(2)
	const active = 224
	g.Bullets = []*Bullet{nil, {Dead: true}}
	for i := range active {
		g.Bullets = append(g.Bullets, &Bullet{ID: 5000 + 3*i, Owner: i % 2, X: float64(i) * .25, VY: float64(-3 * i), Life: 1})
	}
	g.Bullets[len(g.Bullets)-1].Kind = "grenade"
	var frame strategyFrame
	obs := frame.observation(g, g.Tanks[0])
	frozen := frame.scriptBulletList
	if other := frame.observation(g, g.Tanks[1]); other["bullets"] != frozen {
		t.Fatal("the room sampled the same tick twice")
	}
	scan := func() uint64 {
		t.Helper()
		arena := &strategyArena{queries: &gameStrategyQueries{frame: &frame}, remaining: strategyQueryBudget}
		out, details, err := p.Eval(map[string]any{"observation": obs, "memory": map[string]any{}, "work": emptyStrategyWork, "arena": arena})
		if err != nil {
			t.Fatal(err)
		}
		d := out.(*strategyDecision)
		wantSum := float64(active*(active-1)) / 8
		if !d.input.Fire || d.memory["matched"] != int64(active) || d.memory["sum"] != wantSum || arena.remaining != strategyQueryBudget {
			t.Fatalf("incorrect dense snapshot result: %v, %v, %d queries remain", d.input, d.memory, arena.remaining)
		}
		if details == nil || details.ActualCost() == nil || *details.ActualCost() < active || *details.ActualCost() > scriptCostLimit {
			t.Fatal("scan did not charge the executed instructions within the decision budget", details)
		}
		return *details.ActualCost()
	}
	cost := scan()
	for i := range frozen.bullets {
		if frozen.bullets[i].fields != nil {
			t.Fatalf("compiled read materialized field map at %d", i)
		}
	}
	// Keep the previous observation while the world and the query adapter advance.
	g.Tick++
	g.Bullets = nil
	frame.sample(g)
	if len(frame.bullets) != 0 || scan() != cost {
		t.Fatal("old observation changed after sampling a new tick")
	}
	t.Logf("scanned %d projectiles, verified id/owner/x/vy for each, %d shared cost units, zero geometry points", active, cost)

	bad := compileFunctionFixture(t, `func bad(s snapshot) decision {return decision{fire:s.projectiles[len(s.projectiles)].id==0}}
	---
	arena.bad(observation)`)
	if _, _, err := evaluateScript(bad, obs, nil, &strategyArena{}); err == nil {
		t.Fatal("accepted an out-of-range projectile index")
	}
}

func TestScriptAmmoSlotsFollowOrdinaryShellsAcrossWeaponChanges(t *testing.T) {
	g := newMachineSynergyArena(false).game
	tank := g.Tanks[0]
	if !g.fire(tank) {
		t.Fatal("ordinary shot unavailable")
	}
	ordinary := g.Bullets[0]
	g.grantPower(tank, "rapid")
	if !g.fire(tank) {
		t.Fatal("fresh weapon unavailable")
	}
	special := g.Bullets[1]
	if sampleScriptBullet(g, ordinary).usesAmmoSlot || !sampleScriptBullet(g, special).usesAmmoSlot {
		t.Fatal("the script should see occupancy of the selected rapid magazine")
	}
	refillDepletedWeapon(tank)
	if !sampleScriptBullet(g, ordinary).usesAmmoSlot || sampleScriptBullet(g, special).usesAmmoSlot {
		t.Fatal("the script lost the previous ordinary shell after a weapon change")
	}
	g.respawnTank(tank)
	if sampleScriptBullet(g, ordinary).usesAmmoSlot {
		t.Fatal("the script counted an ordinary shell from a previous life")
	}
}
