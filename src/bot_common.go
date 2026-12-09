package main

import "math"

func (g *Game) botDistances(t *Tank, x, y float64) []int {
	n := g.World.Cols * g.World.Rows
	if n == 0 {
		return nil
	}
	if len(g.Neighbors) != n {
		g.buildNavigation()
	}
	a := t.AI
	if cap(a.goalDistances) < n {
		a.goalDistances = make([]int, n)
		a.goalQueue = make([]int, 0, n)
	}
	d := a.goalDistances[:n]
	for i := range d {
		d[i] = -1
	}
	start := g.cellAt(x, y)
	d[start] = 0
	q := a.goalQueue[:0]
	q = append(q, start)
	for i := 0; i < len(q); i++ {
		for _, next := range g.Neighbors[q[i]] {
			if d[next] < 0 {
				d[next] = d[q[i]] + 1
				q = append(q, next)
			}
		}
	}
	a.goalQueue = q
	return d
}

func (g *Game) botObjective(t *Tank) (float64, float64, bool) {
	o := g.Objectives
	if o == nil || o.SuddenDeath {
		return 0, 0, false
	}
	if o.Mode == "koth" {
		return o.HillX, o.HillY, true
	}
	var own, enemy *Flag
	for _, f := range o.Flags {
		if f.Team == t.Team {
			own = f
		} else {
			enemy = f
		}
	}
	if own == nil || enemy == nil {
		return 0, 0, false
	}
	if enemy.Carrier == t.ID {
		if !own.Home && own.Carrier < 0 {
			return own.X, own.Y, true
		}
		// A lone carrier has to recover its own flag; otherwise both sides
		// can camp at home forever. With support, protect the carried flag.
		if !own.Home {
			support := false
			for _, ally := range g.Tanks {
				if ally != nil && ally.Alive && ally.ID != t.ID && ally.Team == t.Team {
					support = true
					break
				}
			}
			if !support {
				return own.X, own.Y, true
			}
		}
		return own.HomeX, own.HomeY, true
	}
	if !own.Home {
		// The closest available teammate returns/intercepts; the others retain
		// pressure on the enemy flag instead of all abandoning the attack.
		d := g.botDistances(t, own.X, own.Y)
		nearest, best := t.ID, math.Inf(1)
		for _, ally := range g.Tanks {
			if ally == nil || !ally.Alive || ally.Team != t.Team || ally.ID == enemy.Carrier {
				continue
			}
			cell := g.cellAt(ally.X, ally.Y)
			if cell >= len(d) || d[cell] < 0 {
				continue
			}
			cost := float64(d[cell])*cellSize + dist(ally.X, ally.Y, own.X, own.Y)*.01
			if cost < best || cost == best && ally.ID < nearest {
				nearest, best = ally.ID, cost
			}
		}
		if nearest == t.ID || enemy.Carrier >= 0 {
			return own.X, own.Y, true
		}
	}
	if enemy.Carrier >= 0 && enemy.Carrier < maxTanks {
		carrier := g.Tanks[enemy.Carrier]
		if carrier != nil && carrier.Alive && carrier.Team == t.Team {
			if dist(t.X, t.Y, own.HomeX, own.HomeY) < cellSize*2 && dist(carrier.X, carrier.Y, own.HomeX, own.HomeY) < cellSize*3 {
				x, y := g.ctfCoverGoal(t, own, carrier)
				return x, y, true
			}
			// Meet threats to the returning carrier, or cover its route home.
			var threat *Tank
			best := cellSize * 4
			for _, e := range g.Tanks {
				if e != nil && e.Alive && g.isOpponent(t.ID, e) {
					if v := dist(e.X, e.Y, carrier.X, carrier.Y); v < best {
						best, threat = v, e
					}
				}
			}
			if threat != nil {
				return threat.X, threat.Y, true
			}
			x, y := g.ctfCoverGoal(t, own, carrier)
			return x, y, true
		}
	}
	return enemy.X, enemy.Y, true
}

func (g *Game) botRoutePenalty(t *Tank, penalty []float64) {
	for _, b := range g.Bullets {
		if b == nil || b.Dead || b.Kind != "grenade" || !g.canDamage(b.Owner, t) {
			continue
		}
		for cell := range penalty {
			x, y := g.cellCenter(cell)
			r := dist(x, y, b.X, b.Y)
			if r < blastRadius+t.R+12 && !g.rayBlocked(b.X, b.Y, x-b.X, y-b.Y, 0) {
				penalty[cell] += 4 + 6*(1-r/(blastRadius+t.R+12))
			}
		}
	}
}

func (g *Game) botCanDetonate(t *Tank) bool {
	hit := false
	for _, b := range g.Bullets {
		if b == nil || b.Dead || b.Owner != t.ID || b.AmmoEpoch != grenadeControlEpoch(t) || b.Kind != "grenade" {
			continue
		}
		for _, other := range g.Tanks {
			if other == nil || !other.Alive || !g.canDamage(t.ID, other) || dist(b.X, b.Y, other.X, other.Y) > blastRadius+other.R || g.rayBlocked(b.X, b.Y, other.X-b.X, other.Y-b.Y, 0) {
				continue
			}
			if !g.isOpponent(t.ID, other) {
				return false
			}
			if b.Age > .22 && other.Invulnerable <= 0 {
				hit = true
			}
		}
	}
	return hit
}

func (g *Game) botSafeShot(t, e *Tank, angle float64) bool {
	return g.safeBotShot(t, e, angle, 1)
}

func (g *Game) safeBotShot(t, e *Tank, angle, lead float64) bool {
	if t.Power == "grenade" {
		launch := g.projectileLaunch(t, angle, 6, 0)
		if !launch.valid || launch.bounced {
			return false
		}
		length := blastRadius + t.R + 35
		if wall, ok := g.rayWallsHit(t.X, t.Y, launch.ux*length, launch.uy*length, 6); ok {
			length *= wall.T
			if length < cellSize*1.5 {
				return false
			}
		}
		dx, dy := launch.ux*length, launch.uy*length
		b := &Bullet{Kind: "grenade", Owner: t.ID, R: 6}
		if target, at := g.projectileTankHit(b, t.X, t.Y, dx, dy, true); target != nil {
			if !g.isOpponent(t.ID, target) {
				return false
			}
			x, y := t.X+dx*at, t.Y+dy*at
			for _, ally := range g.Tanks {
				if g.canDamage(t.ID, ally) && ally.Alive && !g.isOpponent(t.ID, ally) && dist(x, y, ally.X, ally.Y) <= blastRadius+ally.R && !g.rayBlocked(x, y, ally.X-x, ally.Y-y, 0) {
					return false
				}
			}
		}
		return true
	}
	if t.Power == "homing" {
		launch := g.projectileLaunch(t, angle, 5, 0)
		return launch.valid && !launch.bounced && g.safeBotLine(t, e, angle, lead, 5, missileSpeed*.65, false)
	}
	if t.Power == "laser" {
		shooter := *t
		shooter.Angle = angle
		_, targets := g.traceLaser(&shooter)
		found := e == nil
		for _, target := range targets {
			if !g.isOpponent(t.ID, target) {
				return false
			}
			found = found || e != nil && target.ID == e.ID
		}
		return found
	}
	if t.Power == "cannon" {
		return g.safeBotLine(t, e, angle, lead, cannonRadius, cannonSpeed*cannonLifetime, true)
	}
	radius, length := regularRadius, cellSize*7
	if t.Power == "" {
		length = regularShotRange
	}
	if t.Power == "rapid" {
		radius, length = machineRadius, machineProjectileRange(t, g.machineTravelRange())
	}
	if t.Power == "scatter" {
		for _, offset := range [...]float64{-.21, .21} {
			if !g.safeBotLine(t, nil, angle+offset, lead, radius, length, false) {
				return false
			}
		}
	}
	return g.safeBotLine(t, e, angle, lead, radius, length, false)
}

func (g *Game) safeBotLine(t, enemy *Tank, angle, lead, radius, length float64, piercing bool) bool {
	launch := g.projectileLaunch(t, angle, radius, 0)
	if !launch.valid {
		return false
	}
	x, y, ux, uy := launch.x, launch.y, launch.ux, launch.uy
	left := length - launch.distance
	foundTarget := enemy == nil || t.Power == "homing"
	var ex, ey float64
	if enemy != nil {
		ex, ey = g.botLead(t, enemy, botTuning{lead: lead})
	}
	for k := 0; k < 24 && left > 1; k++ {
		w, ok := g.projectileWallHit(t.Power, x, y, ux*left, uy*left, radius)
		span := left
		if ok {
			span *= w.T
		}
		hit, unsafe := 2.0, 2.0
		if enemy != nil {
			if at, yes := circleHit(x, y, ux*span, uy*span, ex, ey, enemy.R+radius); yes {
				hit = at
			}
		}
		for _, other := range g.Tanks {
			if !g.canDamage(t.ID, other) || !other.Alive || other.Invulnerable > 0 ||
				other.ID == t.ID && k == 0 && !launch.bounced {
				continue
			}
			at, contact := circleHit(x, y, ux*span, uy*span, other.X, other.Y, other.R+radius)
			if !contact {
				continue
			}
			if g.isOpponent(t.ID, other) {
				if enemy == nil {
					hit = min(hit, at)
				}
			} else if other.ID != t.ID || !piercing || length-left+span*at <= cannonSpeed*.65 {
				// A distant cannon return leaves time for the regular dodge planner.
				unsafe = min(unsafe, at)
			}
		}
		if unsafe <= 1 && (piercing || unsafe <= hit) {
			return false
		}
		if hit <= 1 {
			if !piercing {
				return true
			}
			foundTarget = true
		}
		if !ok || piercing && foundTarget && !g.settings().FriendlyFire && length-left+span > cannonSpeed*.65 {
			break
		}
		x += ux*span + w.NX*.12
		y += uy*span + w.NY*.12
		left -= span
		if w.NX != 0 {
			ux = -ux
		}
		if w.NY != 0 {
			uy = -uy
		}
	}
	return foundTarget
}
