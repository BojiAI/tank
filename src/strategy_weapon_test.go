package main

import (
	"fmt"
	"math"
	"reflect"
	"testing"
)

func TestWeaponLaunchMatchesFiredProjectiles(t *testing.T) {
	for _, kind := range []string{"", "rapid", "scatter", "grenade", "homing", "cannon"} {
		for _, boosted := range []bool{false, true} {
			t.Run(fmt.Sprintf("%s/boost=%t", kind, boosted), func(t *testing.T) {
				g := battle(2)
				me := g.Tanks[0]
				me.Power, me.Charges, me.MachineRounds = kind, 3, 12
				if boosted {
					me.StarmanTime = 5
				}
				q := frameShotQueries(g)
				open := q.weaponLaunch(kind, 1, 0, 0)
				count := open["pellets"].(int)
				if !g.fire(me) || len(g.Bullets) != count {
					t.Fatalf("expected %d live rounds, got %d", count, len(g.Bullets))
				}
				if open["cooldown"] != me.Cooldown {
					t.Fatalf("reported cooldown %v, live %v", open["cooldown"], me.Cooldown)
				}
				for i, b := range g.Bullets {
					row := q.weaponLaunch(kind, 1, 0, i)
					x, y := row["x"].(float64), row["y"].(float64)
					dx, dy := row["dirX"].(float64), row["dirY"].(float64)
					muzzle, speed := row["muzzle"].(float64), row["speed"].(float64)
					life := row["life"].(float64)
					if kind == "rapid" {
						life = (row["rangeLimit"].(float64) - muzzle) / speed
					}
					if row["valid"] != true || row["bounced"] != false || row["radius"] != b.R ||
						dist(x+dx*muzzle, y+dy*muzzle, b.X, b.Y) > 1e-8 || dist(dx*speed, dy*speed, b.VX, b.VY) > 1e-8 ||
						math.Abs(life-b.Life) > 1e-8 || kind == "homing" && math.Abs(row["rangeLimit"].(float64)-muzzle-b.RangeLeft) > 1e-8 {
						t.Fatalf("launch %+v disagrees with live projectile %+v", row, b)
					}
				}
			})
		}
	}
}

func TestWeaponSegmentsEnumeratePiercingContactsAndRespectWallRules(t *testing.T) {
	g := battle(3)
	me := g.Tanks[0]
	g.World.Walls = append(g.World.Walls, Wall{X: 232, Y: 120, W: 8, H: 180, Axis: "v", Line: 236})
	q := frameShotQueries(g)
	for _, kind := range []string{"laser", "cannon"} {
		row := q.weaponLaunch(kind, 1, 0, 0)
		first := q.weaponSegment(kind, me.ID, row["x"].(float64), row["y"].(float64), 400, 0, 1)
		if first["tankId"] != 1 || first["hitBit"] != 2 {
			t.Fatalf("%s first hit %+v", kind, first)
		}
		next := q.weaponSegment(kind, me.ID, me.X, me.Y, 400, 0, 3)
		if kind == "laser" {
			if next["kind"] != "wall" {
				t.Fatalf("laser ignored interior wall: %+v", next)
			}
			shooter := *me
			shooter.Power = "laser"
			_, hits := g.traceLaser(&shooter)
			if len(hits) == 0 || hits[0].ID != first["tankId"] {
				t.Fatalf("beam hit order disagrees: %+v", hits)
			}
		} else {
			if next["tankId"] != 2 || next["hitBit"] != 4 {
				t.Fatalf("cannon second hit: %+v", next)
			}
			me.Power, me.Charges = "cannon", 3
			if !g.fire(me) {
				t.Fatal("cannon did not fire")
			}
			for range 14 {
				g.updateBullets(tickDT)
			}
			if g.Tanks[1].Alive || g.Tanks[2].Alive {
				t.Fatal("live cannon did not pierce both targets")
			}
		}
	}
}

func TestWeaponSegmentContactRules(t *testing.T) {
	g := battle(2)
	me, other := g.Tanks[0], g.Tanks[1]
	me.Team, other.Team = 1, 1
	q := frameShotQueries(g)
	for _, kind := range []string{"", "rapid", "scatter", "homing", "grenade", "laser", "cannon"} {
		r := q.weaponSegment(kind, 0, me.X, me.Y, 125, 0, 1)
		if (r["tankId"] == other.ID) != (kind == "grenade") {
			t.Errorf("%s teammate contact: %v", kind, r)
		}
	}
	other.Team = 2
	other.Invulnerable = .5
	for _, kind := range []string{"homing", "grenade", "laser", "cannon"} {
		r := q.weaponSegment(kind, 0, me.X, me.Y, 125, 0, 1)
		if (r["tankId"] == other.ID) != (kind == "grenade") {
			t.Errorf("%s protected contact: %v", kind, r)
		}
	}
	other.Invulnerable = 0
	// Laser records hits strictly before the end, including in unobstructed space.
	dx := other.X - other.R - laserRadius - me.X
	if r := q.weaponSegment("laser", 0, me.X, me.Y, dx, 0, 1); r["kind"] != "end" {
		t.Fatalf("beam endpoint %+v", r)
	}
	if r := q.weaponSegment("laser", 0, me.X, me.Y, dx+1e-4, 0, 1); r["tankId"] != 1 {
		t.Fatalf("beam near-end %+v", r)
	}
	if r := q.weaponSegment("", 0, me.X, me.Y, other.X-other.R-regularRadius-me.X, 0, 1); r["tankId"] != 1 {
		t.Fatalf("regular endpoint %+v", r)
	}
}

func TestWeaponQueryCompiledAndExpressionParity(t *testing.T) {
	const script = `func scan(s snapshot) decision {
		m:=weaponLaunch("scatter",1,0,0)
		h:=weaponSegment("laser",s.self.id,s.self.x,s.self.y,400,0,1)
		next:=weaponSegment("laser",s.self.id,s.self.x,s.self.y,400,0,1+h.hitBit)
		return decision{fire:m.valid && !m.bounced && h.kind=="tank" && next.tankId==2,
			aimX:m.dirX,aimY:m.dirY,memory:memory{first:integer(h.hitBit),second:integer(next.hitBit),x:h.x,t:h.fraction}}
	}
	---
	arena.scan(observation)`
	const canonical = `cel.bind(s,observation.self,cel.bind(m,arena.weaponLaunch("scatter",1.0,0.0,0),
		cel.bind(h,arena.weaponSegment("laser",s.id,s.x,s.y,400.0,0.0,1),
		cel.bind(next,arena.weaponSegment("laser",s.id,s.x,s.y,400.0,0.0,1+h.hitBit),
		{"fire":m.valid && !m.bounced && h.kind=="tank" && next.tankId==2,"aimX":m.dirX,"aimY":m.dirY,
		"memory":{"first":h.hitBit,"second":next.hitBit,"x":h.x,"t":h.fraction}}))))`
	g := battle(3)
	var frame strategyFrame
	q := frameShotQueries(g)
	obs := frame.observation(g, g.Tanks[0])
	var want Input
	var memory map[string]any
	for i, tc := range []struct {
		src     string
		queries strategyQueries
	}{{canonical, q}, {script, mapRecordQueries{q}}, {script, q}} {
		p := compileFunctionFixture(t, tc.src)
		a := &strategyArena{queries: tc.queries, remaining: 3 * projectileQueryPoints}
		got, mem, e := evaluateScript(p, obs, nil, a)
		if e != nil || !got.Fire || a.remaining != 0 || a.records != nil {
			t.Fatalf("mode %d input %+v remaining=%d err=%v", i, got, a.remaining, e)
		}
		if i == 0 {
			want, memory = got, mem
		} else if !reflect.DeepEqual(got, want) || !reflect.DeepEqual(mem, memory) {
			t.Fatalf("outputs differ: %+v %v vs %+v %v", got, mem, want, memory)
		}
		a.remaining = 3*projectileQueryPoints - 1
		if _, _, e = evaluateScript(p, obs, nil, a); e == nil || !a.exhausted {
			t.Fatalf("expected exhausted budget: %v", e)
		}
	}
}

func TestWeaponQueriesRejectOutOfRangeInputs(t *testing.T) {
	q := frameShotQueries(battle(2))
	if q.weaponLaunch("shield", 1, 0, 0) != nil || q.weaponLaunch("scatter", 1, 0, 3) != nil || q.weaponLaunch("rapid", 1, 0, 1) != nil ||
		q.weaponLaunch("laser", 0, 0, 0) != nil || q.weaponLaunch("laser", math.NaN(), 0, 0) != nil {
		t.Fatal("invalid launch accepted")
	}
	if q.weaponSegment("unknown", 0, 90, 210, 5, 0, 0) != nil || q.weaponSegment("", 6, 90, 210, 5, 0, 0) != nil ||
		q.weaponSegment("", 0, 90, 210, 1e300, 0, 0) != nil || q.weaponSegment("", 0, -1, 210, 1, 0, 0) != nil ||
		q.weaponSegment("", 0, 90, 210, 0, 0, 0) != nil {
		t.Fatal("invalid segment accepted")
	}
	for _, tc := range []string{
		`{"fire":arena.weaponSegment("laser",0,90.0,210.0,1.0,0.0,-1).hitBit>0}`,
		`func bad() bool {r:=weaponSegment("laser",0,90,210,1,0,256);return r.kind=="tank"}` + "\n---\n" + `{"fire":arena.bad()}`,
		`func bad() bool {r:=weaponLaunch("scatter",1,0,1.75);return r.valid}` + "\n---\n" + `{"fire":arena.bad()}`,
	} {
		p := compileFunctionFixture(t, tc)
		if _, _, e := evaluateScript(p, nil, nil, &strategyArena{queries: q, remaining: strategyQueryBudget}); e == nil {
			t.Fatal(tc)
		}
	}
}

func TestWeaponLaunchHandlesPhasedWalls(t *testing.T) {
	for _, kind := range []string{"", "rapid", "scatter", "homing", "grenade", "laser", "cannon"} {
		t.Run(kind, func(t *testing.T) {
			g := battle(2)
			me := g.Tanks[0]
			me.X, me.GhostTime = 160, 2
			g.World.Walls = append(g.World.Walls, Wall{X: 160, Y: 75, W: 8, H: 240, Axis: "v", Line: 164})
			q := frameShotQueries(g)
			row := q.weaponLaunch(kind, 1, 0, 0)
			if row["valid"] != true || row["bounced"] != (kind != "cannon") {
				t.Fatalf("phase launch %+v", row)
			}
			if kind == "cannon" {
				if row["x"] != me.X || row["dirX"] != 1.0 || row["offsetDistance"] != 0.0 {
					t.Fatal(row)
				}
			} else if row["x"].(float64) >= me.X || row["dirX"].(float64) >= 0 || row["muzzle"] != 0.0 || row["offsetDistance"].(float64) <= 0 {
				t.Fatal(row)
			}
		})
	}
}

func TestWeaponCompiledRecordsExposeAllMeasuredFields(t *testing.T) {
	g := battle(2)
	q := frameShotQueries(g)
	type recordSample struct {
		kind  strategyFuncType
		row   map[string]any
		index int
	}
	a := &strategyArena{queries: q, remaining: strategyQueryBudget}
	l, ok := q.measureWeaponLaunch("scatter", 1, .2, 0)
	if !ok {
		t.Fatal("launch")
	}
	h, ok := q.measureWeaponSegment("laser", 0, 90, 210, 400, 0, 1)
	if !ok {
		t.Fatal("segment")
	}
	fields := []recordSample{{funcWeaponLaunch, q.weaponLaunch("scatter", 1, .2, 0), a.addWeaponLaunch(l)}, {funcWeaponContact, h.fields(), a.addWeaponContact(h)}}
	defer a.releaseRecords()
	for _, sample := range fields {
		if len(sample.row) != len(strategyFuncFields[sample.kind]) {
			t.Fatal(sample.row)
		}
		for k, v := range sample.row {
			field, e := a.nativeRecordField(sample.kind, sample.index, k)
			if e != nil {
				t.Fatal(e)
			}
			var want strategyFuncType
			var equal bool
			switch val := v.(type) {
			case bool:
				want, equal = funcBool, field.number == funcFlag(val)
			case int:
				want, equal = funcNumber, field.number == float64(val)
			case float64:
				want, equal = funcNumber, field.number == val
			case string:
				want, equal = funcString, field.stringValue() == val
			}
			if strategyFuncFieldType(sample.kind, k) != want || !equal {
				t.Errorf("field %s=%v, typed=%v", k, v, field)
			}
		}
	}
}

func TestWeaponLaunchTravelLimits(t *testing.T) {
	g := battle(2)
	q := frameShotQueries(g)
	for _, tc := range []struct {
		kind             string
		rangeLimit, life float64
		bounces          int
	}{
		{"", 0, regularLifetime, 22},
		{"scatter", 0, 3.9, 22},
		{"rapid", g.machineTravelRange(), g.machineTravelRange() / machineSpeed, 128},
		{"homing", g.missileTravelRange(), g.missileTravelRange()/missileSpeed + .5, 128},
		{"grenade", 0, grenadeFuse, 128},
		{"cannon", 0, cannonLifetime, 22},
		{"laser", g.laserRange(), 0, 255},
	} {
		row := q.weaponLaunch(tc.kind, 1, 0, 0)
		if row["rangeLimit"] != tc.rangeLimit || row["life"] != tc.life || row["bounceLimit"] != tc.bounces {
			t.Errorf("%q range/life/bounce fields %+v", tc.kind, row)
		}
	}
}

func TestWeaponCannonRimLaunchAndLiveBounceLimit(t *testing.T) {
	g := battle(2)
	g.World = World{Cols: 2, Rows: 2, Width: 168, Height: 168}
	shooter := g.Tanks[0]
	shooter.X, shooter.Y, shooter.Angle, shooter.Power, shooter.Charges = 146, 84, 0, "cannon", 3
	shooter.Invulnerable = 10
	g.Tanks[1].Alive = false
	q := frameShotQueries(g)
	launch := q.weaponLaunch("cannon", 1, 0, 0)
	muzzle := launch["muzzle"].(float64)
	initial := q.weaponSegment("cannon", 0, shooter.X, shooter.Y, muzzle, 0, 1)
	if muzzle != 32 || initial["kind"] != "wall" || initial["x"] != 150.0 || initial["normalX"] != -1.0 {
		t.Fatalf("wrong cannon barrel contact %+v", initial)
	}
	if !g.fire(shooter) || len(g.Bullets) != 1 {
		t.Fatal("cannon did not launch")
	}
	b := g.Bullets[0]
	if b.Bounces != 1 || b.VX != -cannonSpeed || math.Abs(b.X-(150-.12)) > 1e-9 {
		t.Fatalf("hidden barrel reflection at %.8f", b.X)
	}
	// Stop this step at exactly the next rim impact. In flight the separation
	// along the wall normal differs from the hidden muzzle separation.
	rim := wallSize/2 + cannonRadius
	g.updateBullets((b.X - rim) / cannonSpeed)
	if b.Bounces != 2 || math.Abs(b.X-(rim+projectileBouncePush)) > 1e-8 {
		t.Fatalf("live rim reflection at %.8f (bounces %d)", b.X, b.Bounces)
	}
	for range 500 {
		if b.Dead {
			break
		}
		g.updateBullets(tickDT)
	}
	if !b.Dead || b.Life <= 0 || b.Bounces != launch["bounceLimit"].(int)+1 {
		t.Fatalf("cannon end life=%g, bounces=%d", b.Life, b.Bounces)
	}
}

func TestWeaponLaunchCooldownOnLastRound(t *testing.T) {
	for _, kind := range []string{"rapid", "scatter", "grenade", "laser", "homing", "cannon"} {
		for _, boost := range []bool{false, true} {
			g := battle(2)
			me := g.Tanks[0]
			me.Power = kind
			me.Charges, me.MachineRounds = 1, 1
			if boost {
				me.StarmanTime = 1
			}
			row := frameShotQueries(g).weaponLaunch(kind, 1, 0, 0)
			if !g.fire(me) || row["cooldown"] != me.Cooldown {
				t.Fatalf("%s boost=%v reported %v, live cooldown=%g", kind, boost, row["cooldown"], me.Cooldown)
			}
		}
	}
}

func TestPublicLaserSegmentsMatchLiveReflectedPiercingBeam(t *testing.T) {
	// One fixed ray from seat zero. All contacts on a span are measured from
	// its original start, masking a pierced life before measuring again.
	const source = `func drive(s snapshot) decision {
		l:=weaponLaunch("laser",1,0,0)
		x:=l.x; y:=l.y; ux:=l.dirX; uy:=l.dirY
		left:=l.rangeLimit-l.offsetDistance
		mask:=0; first:=!l.bounced
		for range 23 {
			if left<=0.0000001 {break}
			skip:=mask
			if first {skip=skip+1}
			h:=weaponSegment("laser",s.self.id,x,y,ux*left,uy*left,skip)
			if h.kind=="tank" {mask=mask+h.hitBit;continue}
			if h.kind=="end" {left=0;break}
			first=false
			left=left-left*h.fraction
			if h.normalX!=0 {ux=-ux}
			if h.normalY!=0 {uy=-uy}
			push:=min(0.001,left)
			x=h.x+ux*push; y=h.y+uy*push; left=left-push
		}
		return decision{memory:memory{mask:integer(mask),complete:left<=0.0000001}}
	}
	---
	arena.drive(observation)`
	program := compileFunctionFixture(t, source)
	for _, friendly := range []bool{false, true} {
		t.Run(fmt.Sprintf("friendlyFire=%t", friendly), func(t *testing.T) {
			g := battle(4)
			g.Rules.TeamMode, g.Rules.FriendlyFire = "teams", friendly
			g.World.Walls = append(g.World.Walls, Wall{X: 416, Y: 126, W: 8, H: 168, Axis: "v", Line: 420})
			self := g.Tanks[0]
			self.Power, self.Angle = "laser", 0
			self.Team, g.Tanks[1].Team, g.Tanks[2].Team, g.Tanks[3].Team = 1, 1, 2, 2
			g.Tanks[3].X = 460 // Another opponent behind the interior wall.
			points, hit := g.traceLaser(self)
			liveMask := 0
			for _, victim := range hit {
				liveMask |= 1 << victim.ID
			}
			want := 1<<0 | 1<<2 // Enemy on the outward path, shooter on the return.
			if friendly {
				want |= 1 << 1
			}
			if len(points) < 4 || liveMask != want {
				t.Fatalf("bad fixture: %d beam vertices, live hit mask=%d, want %d", len(points), liveMask, want)
			}

			var frame strategyFrame
			obs := frame.observation(g, self)
			q := &gameStrategyQueries{game: g, terrain: &frame.terrain, frame: &frame, tank: *self}
			a := &strategyArena{queries: q, remaining: strategyQueryBudget}
			_, memory, err := evaluateScript(program, obs, nil, a)
			if err != nil || memory["complete"] != true || memory["mask"] != int64(liveMask) || a.exhausted {
				t.Fatalf("public hits %+v, live mask %d, points left %d: %v", memory, liveMask, a.remaining, err)
			}
			t.Logf("%d beam segments, hit mask %d, %d/%d query points", len(points)-1, liveMask, strategyQueryBudget-a.remaining, strategyQueryBudget)
		})
	}
}
