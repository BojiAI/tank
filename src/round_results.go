package main

import (
	"crypto/rand"
	"time"
)

func (p *infinitePilot) bindRoundIdentity(c *Client, local *infinitePilot) {
	p.participant, p.roundExpiry = c.identity.ParticipantID, c.identity.ExpiresAt
	if local != nil {
		local.participant, local.roundExpiry = c.localParticipant, c.localRoundExpiry
	}
}

func activeRoundParticipant(id string, expires, now int64) string {
	if expires != 0 && expires <= now {
		return ""
	}
	return id
}

// Combat totals in the match report span multiple rounds; persist only the
// difference since the last settlement. In-progress Survival retries restore
// this baseline with the rest of the wave checkpoint.
func (row *PlayerMatchStats) takeRoundCombat() roundCombat {
	previous := row.settledCombat
	row.settledCombat = roundCombat{Eliminations: row.Eliminations, Deaths: row.Deaths, SelfDestructs: row.SelfDestructs, TeamKills: row.TeamKills}
	return roundCombat{
		Eliminations: row.Eliminations - previous.Eliminations, Deaths: row.Deaths - previous.Deaths,
		SelfDestructs: row.SelfDestructs - previous.SelfDestructs, TeamKills: row.TeamKills - previous.TeamKills,
	}
}

func (g *Game) recordCompletedRound(winner int, squadResult string) {
	if g.stats == nil {
		return
	}
	at := g.roundAt
	if at.IsZero() {
		at = time.Now()
	}
	var records []roundRecord
	var changes standingsUpdates
	for _, row := range g.stats.rows {
		p := row.participant
		if p == nil || (p.Kind == "bot" && row.archiveID == "") {
			continue
		}
		combat := row.takeRoundCombat()
		result := ""
		// A departed participant keeps their own combat, but doesn't acquire
		// a win or loss from a new occupant of the same tank seat.
		if t := g.Tanks[row.Seat]; row.Active && t != nil && t.stats == row {
			switch {
			case squadResult != "":
				result = squadResult
			case winner < 0:
				result = "draw"
			case t.ID == winner || g.Tanks[winner] != nil && t.Team > 0 && t.Team == g.Tanks[winner].Team:
				result = "win"
			default:
				result = "loss"
			}
		}
		if result == "" && combat == (roundCombat{}) {
			continue
		}
		changes.add(entrantFor(g.roomBoard, p), result, combat)
		id := row.archiveID
		if id == "" && !p.guest() {
			id = activeRoundParticipant(p.identity.ParticipantID, p.identity.ExpiresAt, at.Unix())
		}
		if id != "" && g.rounds != nil {
			event := roundRecord{participant: id, mode: g.settings().Mode, result: result, combat: &combat}
			// Rejoining participants can contribute combat from a departed seat.
			// Multiple seats can also field the same archived program in one round.
			// Give each such appearance its own durable receipt.
			if result == "" || row.archiveID != "" {
				event.id = rand.Text()
			}
			records = append(records, event)
		}
	}
	if len(records) > 0 {
		g.roundFence = g.rounds.online(records)
	}
	changes.submit(g.roundFence)
}

type arenaRoundKill struct {
	victim, killer         int
	victimSeat, killerSeat *infinitePilot
	friendly               bool
}

func (a *infiniteArena) tracksRoundPilot(p *infinitePilot) bool {
	return p != nil && !p.Bot && (p.entrant.board != nil || a.rounds != nil && activeRoundParticipant(p.participant, p.roundExpiry, a.clock.Unix()) != "")
}

func (a *infiniteArena) recordRoundKill(victim, shooter *infinitePilot, owner, ownerTeam int) {
	if !a.tracksRoundPilot(victim) && !a.tracksRoundPilot(shooter) {
		return
	}
	friendly := a.rules != nil && a.rules.TeamMode == "teams" && owner != victim.ID && ownerTeam > 0 && ownerTeam == victim.Team
	a.roundKills = append(a.roundKills, arenaRoundKill{victim.ID, owner, victim, shooter, friendly})
}

// settlePilot updates the private room's own board for guests and named pilots
// alike. Only a platform participant can contribute to the permanent board.
func (a *infiniteArena) settlePilot(changes *standingsUpdates, batch []roundRecord, p *infinitePilot, id, result string, combat roundCombat) []roundRecord {
	if p == nil || p.Bot {
		return batch
	}
	changes.add(p.entrant, result, combat)
	if activeRoundParticipant(p.participant, p.roundExpiry, a.clock.Unix()) == "" || a.rounds == nil {
		return batch
	}
	return append(batch, roundRecord{participant: p.participant, id: id, mode: "infinity", result: result, combat: &combat})
}

func (a *infiniteArena) finishRoundEncounters() {
	target := a.rules != nil && a.rules.Target > 0
	var batch []roundRecord
	var changes standingsUpdates
	for i, k := range a.roundKills {
		if k.victim < 0 {
			continue
		}
		// Continuous mode merges reciprocal eliminations in one simulation
		// step into a drawn encounter; both pilots still have a kill and death.
		if !target && !k.friendly && k.victim != k.killer {
			mutual := false
			for j := i + 1; j < len(a.roundKills); j++ {
				other := &a.roundKills[j]
				if !other.friendly && other.victim == k.killer && other.killer == k.victim {
					other.victim = -1
					mutual = true
					break
				}
			}
			if mutual {
				id := rand.Text()
				combat := roundCombat{Deaths: 1, Eliminations: 1}
				batch = a.settlePilot(&changes, batch, k.victimSeat, id, "draw", combat)
				batch = a.settlePilot(&changes, batch, k.killerSeat, id, "draw", combat)
				continue
			}
		}
		victimResult, killerResult := "", ""
		if !target && !k.friendly {
			victimResult, killerResult = "loss", "win"
		}
		id := rand.Text()
		victimCombat := roundCombat{Deaths: 1}
		if k.victim == k.killer {
			victimCombat.SelfDestructs = 1
		}
		batch = a.settlePilot(&changes, batch, k.victimSeat, id, victimResult, victimCombat)
		if k.victim != k.killer {
			killerCombat := roundCombat{Eliminations: 1}
			if k.friendly {
				killerCombat = roundCombat{TeamKills: 1}
			}
			batch = a.settlePilot(&changes, batch, k.killerSeat, id, killerResult, killerCombat)
		}
	}
	clear(a.roundKills)
	a.roundKills = a.roundKills[:0]
	if a.result != nil && !a.roundResultRecorded {
		a.roundResultRecorded = true
		for _, p := range a.pilots {
			result := "loss"
			if a.result.Team > 0 && a.result.Team == p.Team || a.result.Team == 0 && a.result.ID == p.ID {
				result = "win"
			}
			batch = a.settlePilot(&changes, batch, p, "", result, roundCombat{})
		}
	}
	if len(batch) > 0 {
		a.roundFence = a.rounds.online(batch)
	}
	changes.submit(a.roundFence)
}
