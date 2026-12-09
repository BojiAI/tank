package main

import "time"

// Independent reference encoder for the typed room metadata tests.
func (h *Hub) roomMessage(r *Room) map[string]any {
	return h.roomMessageAt(r, time.Now())
}

func (h *Hub) roomMessageAt(r *Room, now time.Time) map[string]any {
	players, viewers := []map[string]any{}, []map[string]any{}
	var tanks *[maxTanks]*Tank
	if !r.setupOpen() {
		tanks = &r.Game.Tanks
	}
	combatColors := uniqueCombatColors(r.Players, tanks, r.Game.settings())
	for _, p := range r.members() {
		score := 0
		if !p.Spectating {
			score = r.Game.Scores[p.ID]
		}
		connected := p.Client != nil
		if p.Kind == "bot" {
			connected = true
		}
		if p.Kind == "local" {
			owner := r.member(p.Owner)
			connected = owner != nil && owner.Client != nil
		}
		color := selectedColor(p.ID, p.Team, p.ColorIndex, r.Game.settings())
		if !p.Spectating && r.fixedPartyRoom() {
			color = combatColors[p.ID]
		}
		if p.Spectating && p.Team == 0 && (p.ColorIndex == nil || *p.ColorIndex < 0) && p.spectatorColor != "" {
			color = p.spectatorColor
		}
		entry := map[string]any{"id": p.ID, "member": p.Member, "name": p.Name, "color": color, "connected": connected, "ready": !p.Spectating && (p.Ready || p.Kind == "bot" || p.Kind == "local"), "score": score, "kind": playerKind(p), "owner": p.Owner, "team": p.Team, "difficulty": p.Difficulty, "spectating": p.Spectating, "away": p.Away != nil, "hasParty": p.Return != nil}
		if !p.scriptReadyAt.IsZero() {
			entry["autoReadyMs"] = remainingMillis(p.scriptReadyAt, now)
		}
		if !p.Spectating && p.nextScript != nil {
			entry["nextScript"] = "queued"
		}
		if p.guestAgent() {
			entry["guestAgent"] = true
		}
		if p.identity.Kind == "agent" {
			entry["agent"] = true
		}
		if p.identity.Kind == guestPlayerKind {
			entry["guestPlayer"] = true
		}
		if p.identity.AvatarURL != "" {
			entry["avatarUrl"] = p.identity.AvatarURL
		}
		if r.fixedPartyRoom() && !p.Spectating && p.script != nil {
			entry["script"] = "active"
			if p.script.runner.failed {
				entry["script"] = "failed"
			}
		}
		if r.Match != nil && r.Game.Phase == "matchOver" && r.Match.Rematch != nil {
			entry["rematch"] = r.Match.Rematch[p.Member]
		}
		if p.ColorIndex != nil && r.Game.settings().TeamMode == "ffa" {
			entry["colorIndex"] = *p.ColorIndex
		}
		if p.Spectating {
			viewers = append(viewers, entry)
		} else {
			players = append(players, entry)
		}
	}
	var publicError string
	if host := r.member(r.Host); host != nil && host.Client != nil {
		_, publicError = publicInfinitySeats(host.Client)
	} else {
		publicError = "Wait for the host to reconnect."
	}
	wire := map[string]any{"infinityPublic": r.infinityPublic, "canStartPublicInfinity": publicError == "", "startPublicInfinityError": publicError, "type": "room", "code": r.Code, "host": r.Host, "infinityActive": r.infinityActive, "phase": r.Game.Phase, "players": players, "spectators": viewers, "canStart": canStart(r), "canRestartWave": r.canRestartSurvivalWave(), "maxPlayers": r.combatCapacity(), "maxSpectators": maxSpectators, "rules": r.Game.settings(), "startError": r.lineupError(), "sides": availableSides(r.Players), "queue": h.queueView(r.Queue), "matchmaking": matchView(r), "awayMatch": r.awayMatchCode()}
	if !r.startAt.IsZero() {
		wire["startCountdownMs"] = remainingMillis(r.startAt, now)
	}
	if r.guestInvite != "" {
		wire["guestInviteEnabled"] = true
	}
	if r.directoryID != "" {
		wire["listed"] = true
	}
	if r.fixedPartyRoom() {
		wire["autoStart"] = !r.manualStart
		wire["scriptLimit"] = maxScriptBytes
		wire["scriptMessageLimit"] = maxScriptMessageBytes
	}
	if rows, total := r.Game.roomBoard.standings(r.members(), 0, true); total != 0 {
		wire["roomStandingCount"] = total
		wire["roomStandings"] = rows
	}
	return wire
}
