package main

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func TestRoomStandingsFollowActualCombatantsAcrossRematches(t *testing.T) {
	g, players := statsBattle("elimination", 3)
	owner, guest, cpu := players[0], players[1], players[2]
	owner.identity = gameIdentity{ParticipantID: "account-internal", AccountID: "owner-internal"}
	guest.identity.Kind = guestAgentKind
	cpu.Kind = "bot"

	g.recordDeath(g.Tanks[guest.ID], owner.ID)
	g.recordDeath(g.Tanks[cpu.ID], owner.ID)
	g.recordCompletedRound(owner.ID, "")
	g.recordCompletedRound(guest.ID, "")
	rows, _ := g.roomBoard.standings(nil, 0, true)
	if len(rows) != 2 || rows[0].Member != owner.Member || rows[0].Eliminations != 2 || rows[0].Wins != 1 || rows[0].Losses != 1 ||
		rows[1].Kind != "guestAgent" || rows[1].Deaths != 1 || rows[1].Wins != 1 {
		t.Fatal(rows)
	}
	// A mid-round departure keeps that pilot's combat at the boundary, but
	// the replacement takes the round result using a fresh member identity.
	g.startMatch(players)
	g.Phase = "playing"
	g.recordDeath(g.Tanks[guest.ID], guest.ID)
	g.Tanks[1].stats.Active = false
	replacement := &Player{ID: guest.ID, Member: 20, Name: guest.Name, identity: gameIdentity{Kind: guestPlayerKind}}
	players[1] = replacement
	g.Tanks[1] = &Tank{ID: 1, Alive: true}
	g.bindTankStats(g.Tanks[1], replacement)
	g.recordCompletedRound(1, "")
	g.resetLobby()
	rows, total := g.roomBoard.standings(nil, 0, true)
	if total != 3 {
		t.Fatal(rows)
	}
	for _, row := range rows {
		switch row.Member {
		case guest.Member:
			if row.Wins != 1 || row.Losses != 1 || row.Deaths != 2 || row.SelfDestructs != 1 {
				t.Fatal(row)
			}
		case replacement.Member:
			if row.Wins != 1 || row.Deaths != 0 || row.Kind != "guestPlayer" {
				t.Fatal(row)
			}
		case owner.Member:
			if row.Wins != 1 || row.Losses != 2 || row.Eliminations != 2 {
				t.Fatal(row)
			}
		default:
			t.Fatal(row)
		}
	}
	returned := *owner
	returned.Member = 21
	returned.Name = "NEW CALLSIGN"
	rows, total = g.roomBoard.standings([]*Player{&returned}, 0, true)
	if total != 3 {
		t.Fatal("rejoin split account", rows)
	}
	found := false
	for _, row := range rows {
		if row.Member == returned.Member && row.Name == returned.Name && row.Eliminations == 2 {
			found = true
		}
	}
	raw, _ := json.Marshal(rows)
	if !found || strings.Contains(string(raw), "internal") || !g.roomBoard.forget(owner.identity.AccountID) {
		t.Fatal("identity or privacy", string(raw))
	}
	if _, n := g.roomBoard.standings(nil, 0, true); n != 2 {
		t.Fatal("deleted account survived")
	}
}

func TestRoomStandingsOnlyMembersCanPageAndAttendanceSurvivesBroadcastLimit(t *testing.T) {
	h, clients, r := makeRoom(t, 2)
	board := r.Game.roomBoard
	var changes standingsUpdates
	for i := 0; i < roomStandingsPageSize+9; i++ {
		p := &Player{Member: uint64(i + 20), Name: "TEMP", identity: gameIdentity{Kind: guestAgentKind}}
		changes.add(entrantFor(board, p), "win", roundCombat{})
	}
	attendee := clients[1].player
	changes.add(entrantFor(board, attendee), "loss", roundCombat{})
	fence := make(chan struct{})
	changes.submit(fence)
	if _, n := board.standings(r.members(), 0, true); n != 0 {
		t.Fatal("observed unjournaled results")
	}
	close(fence)
	wire := h.roomWire(r)
	if wire.RoomStandingCount != roomStandingsPageSize+10 || len(wire.RoomStandings) != roomStandingsPageSize+1 ||
		wire.RoomStandings[roomStandingsPageSize].Member != attendee.Member || wire.RoomStandings[roomStandingsPageSize].Rank != roomStandingsPageSize+10 {
		t.Fatal("attending pilot missing or non-paginated room metadata", wire.RoomStandings)
	}
	// A former participant can still page the full history from the gallery.
	action(t, h, clients[1], map[string]any{"type": "spectate", "spectating": true})
	drain(clients[1])
	action(t, h, clients[1], map[string]any{"type": "room_standings", "room": r.Code, "offset": 100})
	messages := drain(clients[1])
	if len(messages) != 1 || messages[0]["type"] != "room_standings_page" || len(messages[0]["entries"].([]any)) != 10 || messages[0]["offset"] != float64(100) {
		t.Fatal(messages)
	}
	action(t, h, clients[1], map[string]any{"type": "room_standings", "room": "another-room", "offset": 0})
	if !hasError(clients[1], "not_joined") {
		t.Fatal("foreign room data returned")
	}
	action(t, h, clients[1], map[string]any{"type": "room_standings", "room": r.Code, "offset": -1})
	if !hasError(clients[1], "invalid_offset") {
		t.Fatal("negative offset accepted")
	}
}

func TestInfinityCombatCreditsAndPrivateRoomResults(t *testing.T) {
	app, f, people := roundFixture(t)
	a := newInfiniteArena()
	a.rounds = app.hub.rounds
	b := &roomStandingsBoard{}
	fixed := [2]*Player{
		{Member: 1, Name: "P", identity: gameIdentity{Kind: "agent", ParticipantID: people[0].AccountID}},
		{Member: 2, Name: "Q", identity: gameIdentity{ParticipantID: people[1].AccountID}},
	}
	p, q := &infinitePilot{participant: people[0].AccountID, entrant: entrantFor(b, fixed[0])}, &infinitePilot{participant: people[1].AccountID, entrant: entrantFor(b, fixed[1])}
	p.ID, q.ID = 11, 12
	a.pilots = []*infinitePilot{p, q}
	a.recordRoundKill(q, p, p.ID, 0)
	a.recordRoundKill(p, q, q.ID, 0)
	a.finishRoundEncounters()
	a.recordRoundKill(p, p, p.ID, 0)
	a.finishRoundEncounters()
	a.rules = &infiniteRules{TeamMode: "teams", FriendlyFire: true, Target: 10}
	p.Team, q.Team = 1, 1
	a.recordRoundKill(q, p, p.ID, p.Team)
	a.finishRoundEncounters()
	p.Team = 2
	a.recordRoundKill(q, p, p.ID, p.Team)
	a.result = &infiniteResult{ID: p.ID, Team: 2}
	a.finishRoundEncounters()
	a.finishRoundEncounters()
	app.hub.rounds.flush(f.clock)
	rows, n := b.standings(nil, 0, true)
	if n != 2 || rows[0].Member != 1 || rows[0].Wins != 1 || rows[0].Draws != 1 || rows[0].Losses != 1 || rows[0].roundCombat != (roundCombat{Eliminations: 2, Deaths: 2, SelfDestructs: 1, TeamKills: 1}) ||
		rows[1].Wins != 0 || rows[1].Draws != 1 || rows[1].Losses != 1 || rows[1].roundCombat != (roundCombat{Eliminations: 1, Deaths: 3}) {
		t.Fatal(rows)
	}
	all, _, err := app.hub.rounds.leaderboard("infinity", "online", 0)
	if err != nil || len(all) != 2 || all[0].Combat == nil || all[1].Combat == nil || *all[0].Combat != rows[0].roundCombat || *all[1].Combat != rows[1].roundCombat {
		t.Fatal(all, err)
	}
}

func TestInfinityRoomStandingsBroadcastFollowsWallClock(t *testing.T) {
	h, cs, r := makeRoom(t, 2)
	r.infinityActive = true
	r.Game.Tick = 17
	now := r.LastAction
	var changes standingsUpdates
	changes.add(entrantFor(r.Game.roomBoard, cs[0].player), "win", roundCombat{Eliminations: 1})
	changes.submit(nil)
	drain(cs[1])
	h.tick(now.Add(time.Second))
	for _, m := range drain(cs[1]) {
		if m["type"] == "room" && m["roomStandingCount"] == float64(1) {
			return
		}
	}
	t.Fatal("fixed-maze tick prevented an Infinity room standings update")
}

func TestRoomStandingsPendingInfinityResultsReachReturnedLobby(t *testing.T) {
	h, cs, r := makeRoom(t, 2)
	fence := make(chan struct{})
	var changes standingsUpdates
	changes.add(entrantFor(r.Game.roomBoard, cs[0].player), "win", roundCombat{Eliminations: 1})
	changes.submit(fence)
	h.broadcastRoom(r)
	drain(cs[1])
	close(fence)
	h.tick(r.LastAction.Add(time.Second))
	for _, m := range drain(cs[1]) {
		if m["type"] == "room" && m["roomStandingCount"] == float64(1) {
			return
		}
	}
	t.Fatal("settlement completing after returning to lobby was not broadcast")
}

func TestSurvivalCombatCountsCompletedAttemptsWithoutReplayingCheckpoints(t *testing.T) {
	app, f, accounts := roundFixture(t)
	g := newGame(37)
	g.rounds = app.hub.rounds
	g.Rules.Mode, g.Rules.ScoreTarget = "survival", 3
	players := testPlayers(1)
	players[0].Member = 15
	players[0].identity = gameIdentity{ParticipantID: accounts[0].AccountID}
	g.startMatch(players)
	g.Phase = "playing"
	clearWave := func() {
		for _, t := range g.Tanks {
			if t != nil && t.SurvivalEnemy && t.Alive {
				g.eliminateTank(t, 0)
			}
		}
		g.stepSurvival(players)
	}
	clearWave()
	earned := g.Tanks[0].stats.Eliminations
	if earned == 0 || g.survivalState().WavesCleared != 1 {
		t.Fatal("wave was not cleared")
	}
	g.nextSurvivalWave(players)
	g.Phase = "playing"
	for _, enemy := range g.Tanks {
		if enemy != nil && enemy.SurvivalEnemy {
			g.eliminateTank(enemy, 0)
			break
		}
	}
	// The unfinished attempt is discarded; the completed loss is a real
	// separate outcome even if the host later retries the failed wave.
	g.restartSurvivalWave(players)
	g.Phase = "playing"
	g.eliminateTank(g.Tanks[0], 0)
	g.stepSurvival(players)
	g.restartSurvivalWave(players)
	g.Phase = "playing"
	clearWave()
	app.hub.rounds.flush(f.clock)
	expected := roundCombat{Eliminations: g.Tanks[0].stats.Eliminations, Deaths: 1, SelfDestructs: 1}
	if expected.Eliminations <= earned {
		t.Fatal("retry did not clear wave", expected)
	}
	rows, _, err := g.rounds.leaderboard("survival", "online", 0)
	if err != nil || len(rows) != 1 || rows[0].Wins != 2 || rows[0].Losses != 1 || rows[0].CombatRounds != 3 || rows[0].Combat == nil || *rows[0].Combat != expected {
		t.Fatalf("permanent totals %+v expected combat %+v, %v", rows, expected, err)
	}
	board, _ := g.roomBoard.standings(nil, 0, true)
	if len(board) != 1 || board[0].roundCombat != expected || board[0].Wins != 2 || board[0].Losses != 1 {
		t.Fatal(board)
	}
}
