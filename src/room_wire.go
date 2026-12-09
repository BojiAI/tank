package main

import "time"

// Match encoding/json's lexicographic map-key order in roomMessage, including
// optional false rematch votes and explicit color index zero. These public-only
// records avoid per-field map allocation/sorting on each room broadcast.
type roomMemberWire struct {
	Agent        bool   `json:"agent,omitempty"`
	AutoReadyMs  int64  `json:"autoReadyMs,omitempty"`
	AvatarURL    string `json:"avatarUrl,omitempty"`
	Away         bool   `json:"away"`
	Color        string `json:"color"`
	ColorIndex   *int   `json:"colorIndex,omitempty"`
	Connected    bool   `json:"connected"`
	Difficulty   string `json:"difficulty"`
	GuestAgent   bool   `json:"guestAgent,omitempty"`
	GuestPlayer  bool   `json:"guestPlayer,omitempty"`
	HasParty     bool   `json:"hasParty"`
	ID           int    `json:"id"`
	Kind         string `json:"kind"`
	Member       uint64 `json:"member"`
	Name         string `json:"name"`
	WaitingAgent bool   `json:"waitingAgent,omitempty"`
	NextReady    bool   `json:"nextReady,omitempty"`
	NextScript   string `json:"nextScript,omitempty"`
	Owner        int    `json:"owner"`
	Ready        bool   `json:"ready"`
	Rematch      *bool  `json:"rematch,omitempty"`
	Score        int    `json:"score"`
	Script       string `json:"script,omitempty"`
	Spectating   bool   `json:"spectating"`
	Team         int    `json:"team"`
}

type roomMetadataWire struct {
	AutoStart                *bool            `json:"autoStart,omitempty"`
	AwayMatch                string           `json:"awayMatch"`
	CanRestartWave           bool             `json:"canRestartWave"`
	CanStart                 bool             `json:"canStart"`
	CanStartPublicInfinity   bool             `json:"canStartPublicInfinity"`
	Code                     string           `json:"code"`
	GuestInviteEnabled       bool             `json:"guestInviteEnabled,omitempty"`
	Host                     int              `json:"host"`
	InfinityActive           bool             `json:"infinityActive"`
	InfinityPublic           bool             `json:"infinityPublic"`
	Listed                   bool             `json:"listed,omitempty"`
	Matchmaking              any              `json:"matchmaking"`
	MaxPlayers               int              `json:"maxPlayers"`
	MaxSpectators            int              `json:"maxSpectators"`
	Phase                    string           `json:"phase"`
	Players                  []roomMemberWire `json:"players"`
	Queue                    any              `json:"queue"`
	RoomStandingCount        int              `json:"roomStandingCount,omitempty"`
	RoomStandings            []roomStanding   `json:"roomStandings,omitempty"`
	Rules                    MatchRules       `json:"rules"`
	ScriptLimit              int              `json:"scriptLimit,omitempty"`
	ScriptMessageLimit       int              `json:"scriptMessageLimit,omitempty"`
	Sides                    int              `json:"sides"`
	Spectators               []roomMemberWire `json:"spectators"`
	StartCountdownMs         int64            `json:"startCountdownMs,omitempty"`
	StartError               string           `json:"startError"`
	StartPublicInfinityError string           `json:"startPublicInfinityError"`
	Type                     string           `json:"type"`
	WaitingAgents            []roomMemberWire `json:"waitingAgents,omitempty"`
}

// Omit inactive deadlines. A deadline awaiting the next server tick stays
// visible to clients even if the wall clock has just passed it.
func remainingMillis(deadline, now time.Time) int64 {
	if deadline.IsZero() {
		return 0
	}
	return max(int64(1), (deadline.Sub(now) + time.Millisecond - 1).Milliseconds())
}

func (h *Hub) roomWire(r *Room) roomMetadataWire {
	return h.roomWireAt(r, time.Now())
}

func (h *Hub) roomWireAt(r *Room, now time.Time) roomMetadataWire {
	rules := r.Game.settings()
	scriptLimit, scriptMessageLimit := 0, 0
	var autoStart *bool
	if r.fixedPartyRoom() {
		enabled := !r.manualStart
		autoStart = &enabled
		scriptLimit, scriptMessageLimit = maxScriptBytes, maxScriptMessageBytes
	}
	players := make([]roomMemberWire, 0, maxTanks)
	viewers := make([]roomMemberWire, 0, len(r.Spectators))
	waiting := make([]roomMemberWire, 0, len(r.WaitingAgents))
	var tanks *[maxTanks]*Tank
	if !r.setupOpen() {
		tanks = &r.Game.Tanks
	}
	combatColors := uniqueCombatColors(r.Players, tanks, rules)
	members := r.members()
	for _, p := range members {
		score := 0
		if !p.Spectating {
			score = r.Game.Scores[p.ID]
		}
		connected := p.Client != nil || p.platformScript
		if p.Kind == "bot" {
			connected = true
		}
		if p.Kind == "local" {
			owner := r.member(p.Owner)
			connected = owner != nil && owner.Client != nil
		}
		entry := roomMemberWire{ID: p.ID, Member: p.Member, Name: p.Name, Color: p.roomColor(rules), Connected: connected, Ready: !p.Spectating && (p.Ready || p.Kind == "bot" || p.Kind == "local"), Score: score, Kind: playerKind(p), Owner: p.Owner, Team: p.Team, Difficulty: p.Difficulty, Spectating: p.Spectating, Away: p.Away != nil, HasParty: p.Return != nil}
		if !p.Spectating && r.fixedPartyRoom() {
			entry.Color = combatColors[p.ID]
		}
		entry.AutoReadyMs = remainingMillis(p.scriptReadyAt, now)
		entry.WaitingAgent = p.waitingAgent
		entry.NextReady = p.waitingAgent && p.nextScript != nil && p.nextScript.ready
		if (!p.Spectating || p.waitingAgent) && p.nextScript != nil {
			entry.NextScript = "queued"
		}
		entry.AvatarURL = p.identity.AvatarURL
		entry.Agent = p.identity.Kind == "agent"
		entry.GuestAgent = p.guestAgent()
		entry.GuestPlayer = p.identity.Kind == guestPlayerKind
		if (scriptLimit != 0 || r.rankedMatch() != nil) && !p.Spectating && p.script != nil && (!p.platformScript || p.libraryScriptID != "") {
			entry.Script = "active"
			if p.script.runner.failed {
				entry.Script = "failed"
			}
		}
		if r.Match != nil && r.Game.Phase == "matchOver" && r.Match.Rematch != nil {
			vote := r.Match.Rematch[p.Member]
			entry.Rematch = &vote
		}
		if p.ColorIndex != nil && rules.TeamMode == "ffa" {
			// Copy the value: a later roster edit cannot mutate a prepared record.
			color := *p.ColorIndex
			entry.ColorIndex = &color
		}
		if p.waitingAgent {
			waiting = append(waiting, entry)
		} else if p.Spectating {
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
	roomStandings, total := r.Game.roomBoard.standings(members, 0, true)
	return roomMetadataWire{AutoStart: autoStart, StartCountdownMs: remainingMillis(r.startAt, now), RoomStandingCount: total, RoomStandings: roomStandings, GuestInviteEnabled: r.guestInvite != "", Listed: r.directoryID != "", CanStartPublicInfinity: publicError == "", StartPublicInfinityError: publicError, Type: "room", Code: r.Code, Host: r.Host, InfinityActive: r.infinityActive, InfinityPublic: r.infinityPublic, Phase: r.Game.Phase, Players: players, Spectators: viewers, WaitingAgents: waiting, CanStart: canStart(r), CanRestartWave: r.canRestartSurvivalWave(), MaxPlayers: r.combatCapacity(), MaxSpectators: maxSpectators, Rules: rules, ScriptLimit: scriptLimit, ScriptMessageLimit: scriptMessageLimit, StartError: r.lineupError(), Sides: availableSides(r.Players), Queue: h.queueView(r.Queue), Matchmaking: matchView(r), AwayMatch: r.awayMatchCode()}
}
