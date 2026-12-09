package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"reflect"
	"sync"
	"testing"
	"time"
)

func roundFixture(t *testing.T) (*App, *platformFixture, [2]platformAccount) {
	t.Helper()
	f := newPlatformFixture(t, filepath.Join(t.TempDir(), "rounds.sqlite"))
	a := applicationWithHub(newRoomHub(4), nil)
	a.platform, a.hub.platform = f.platformStore, f.platformStore
	var err error
	a.hub.rounds, err = openRoundStore(f.db, "leqra")
	if err != nil {
		t.Fatal(err)
	}
	return a, f, [2]platformAccount{f.signIn(t, "one@example.test", "First"), f.signIn(t, "two@example.test", "Second")}
}

func TestLocalRoundImportIsAuthenticatedIsolatedAndReplayable(t *testing.T) {
	a, f, people := roundFixture(t)
	h := http.NewServeMux()
	a.registerRoundHTTP(h)
	post := func(token, body string) int {
		request := httptest.NewRequest("POST", "/api/rounds/local", bytes.NewBufferString(body))
		request.Header.Set("Content-Type", "application/json")
		request.Header.Set("Authorization", "Bearer "+token)
		response := httptest.NewRecorder()
		h.ServeHTTP(response, request)
		return response.Code
	}
	const event = `{"events":[{"id":"one_round_receipt","mode":"elimination","result":"win"}]}`
	if got := post("", event); got != 401 {
		t.Fatal("unauthenticated local update", got)
	}
	if got := post(people[0].Session, `{"events":[{"id":"another_event_123","mode":"ctf","result":"draw"},{"id":"invalid","mode":"ctf","result":"win"}]}`); got != 400 {
		t.Fatal("partial invalid batch", got)
	}
	if got := post(people[0].Session, `{"source":"online","events":[{"id":"one_round_receipt","mode":"elimination","result":"win"}]}`); got != 400 {
		t.Fatal("client controlled provenance", got)
	}
	var group sync.WaitGroup
	for range 8 {
		group.Go(func() {
			if got := post(people[0].Session, event); got != 200 {
				t.Errorf("replay rejected: %d", got)
			}
		})
	}
	group.Wait()
	if got := post(people[1].Session, event); got != 200 {
		t.Fatal("independent seat", got)
	}
	if _, err := f.setCallsign(people[1].Session, "New Name"); err != nil {
		t.Fatal(err)
	}
	a.hub.rounds.online([]roundRecord{{participant: people[0].AccountID, mode: "survival", result: "loss"}})
	lookup := func(query string) []roundStanding {
		t.Helper()
		response := httptest.NewRecorder()
		h.ServeHTTP(response, httptest.NewRequest("GET", "/api/rounds/leaderboard?"+query, nil))
		var list struct{ Entries []roundStanding }
		if response.Code != 200 || json.Unmarshal(response.Body.Bytes(), &list) != nil {
			t.Fatal(response.Body.String())
		}
		return list.Entries
	}
	if list := lookup(""); len(list) != 0 {
		t.Fatal("reading online board flushed unannounced rounds", list)
	}
	a.hub.rounds.flush(time.Now())
	if list := lookup("mode=all&source=all"); len(list) != 2 || list[0].Name != "New Name" || list[1].Rounds != 2 || list[1].Wins != 1 || list[1].Losses != 1 || list[1].LocalRounds != 1 {
		t.Fatal("wrong aggregate", list)
	}
	if list := lookup(""); len(list) != 1 || list[0].LocalRounds != 0 || list[0].Losses != 1 {
		t.Fatal("server-only records", list)
	}
	if list := lookup("mode=ctf"); len(list) != 0 {
		t.Fatal("part of rejected batch was saved", list)
	}
	if err := f.logout(people[1].Session); err != nil {
		t.Fatal(err)
	}
	if got := post(people[1].Session, event); got != 401 {
		t.Fatal("logged out session updated scores", got)
	}
}

func TestCompletedGameModesAttributeEachRoundToItsParticipant(t *testing.T) {
	a, _, people := roundFixture(t)
	s := a.hub.rounds
	start := func(mode string) (*Game, [maxTanks]*Player) {
		g := newGame(2)
		g.rounds = s
		g.Rules.Mode = mode
		g.Rules.TeamMode = "teams"
		g.Rules.ScoreTarget = 3
		var players [maxTanks]*Player
		for i, p := range people {
			players[i] = &Player{ID: i, Team: 1, Name: p.Callsign, identity: gameIdentity{ParticipantID: p.AccountID}, Client: fakeClient()}
			players[i].Client.player = players[i]
		}
		players[1].Kind = "local"
		players[1].Controller = players[0]
		if mode != "survival" {
			players[2] = &Player{ID: 2, Team: 2, Name: "CPU", Kind: "bot"}
		}
		g.startMatch(players)
		g.Phase = "playing"
		return g, players
	}
	g, _ := start("elimination")
	g.finishRound(0)
	g.finishRound(0)
	g.Phase = "playing"
	g.finishRound(-1)
	for _, mode := range []string{"ctf", "koth"} {
		g, _ = start(mode)
		g.endObjective(2)
		g.endObjective(2)
	}
	g, squad := start("survival")
	for _, tank := range g.Tanks {
		if tank != nil && tank.SurvivalEnemy {
			tank.Alive = false
		}
	}
	g.stepSurvival(squad)
	if g.survivalState().WavesCleared != 1 {
		t.Fatal("survival fixture did not clear wave")
	}
	g.nextSurvivalWave(squad)
	g.Phase = "playing"
	g.endSurvival(squad, false)
	s.flush(time.Now())
	list, _, err := s.leaderboard("all", "online", 0)
	if err != nil || len(list) != 2 {
		t.Fatal(list, err)
	}
	for _, row := range list {
		if row.Wins != 2 || row.Losses != 3 || row.Draws != 1 || row.Rounds != 6 || row.LocalRounds != 0 {
			t.Fatal(row)
		}
	}
}

func TestBoundAgentAndOwnerEarnRoundStandingsIndependently(t *testing.T) {
	for _, scenario := range []struct {
		name       string
		spectating bool
	}{{"owner plays", false}, {"owner watches", true}} {
		t.Run(scenario.name, func(t *testing.T) {
			app, f, people := roundFixture(t)
			h, owner := app.hub, people[0]
			bound, key := f.bindAgent(t, owner)
			if _, err := f.setAgentNickname(owner.Session, owner.Callsign); err != nil {
				t.Fatal(err)
			}
			agentSession, err := f.issueGameSession(rankedGame, key, true)
			if err != nil {
				t.Fatal(err)
			}
			driver := fakeClient()
			h.addClient(driver)
			mmAction(t, h, driver, map[string]any{"type": "create", "game_session": agentSession.GameSession})
			room := driver.room
			if room == nil {
				t.Fatal("Agent could not create a room", drain(driver))
			}
			join := func(account platformAccount, watch bool) *Client {
				t.Helper()
				session, err := f.issueGameSession(rankedGame, account.Session, false)
				if err != nil {
					t.Fatal(err)
				}
				c := fakeClient()
				h.addClient(c)
				mmAction(t, h, c, map[string]any{"type": "join", "game_session": session.GameSession, "code": room.Code, "spectating": watch})
				if c.room != room || c.player.Spectating != watch {
					t.Fatal("could not take requested role", drain(c))
				}
				return c
			}
			opponent := owner
			pilot := join(owner, scenario.spectating)
			if scenario.spectating {
				opponent = people[1]
				pilot = join(opponent, false)
			}
			mmAction(t, h, pilot, map[string]any{"type": "ready", "ready": true})
			mmAction(t, h, driver, map[string]any{"type": "ready", "ready": true})
			advanceRoomStart(t, h, driver.room)
			game := room.Game
			if game.Phase != "countdown" {
				t.Fatal("match did not start", drain(driver))
			}
			// Advance the simulation and platform on the same clock.
			room.LastAction = f.clock
			game.PhaseTime = 0
			h.tick(f.clock)
			game.eliminateTank(game.Tanks[pilot.player.ID], driver.player.ID)
			h.tick(f.clock.Add(time.Second / 60))
			h.rounds.flush(f.clock)

			rows, _, err := h.rounds.leaderboard("all", "online", 0)
			wantWinner := roundStanding{Rank: 1, ParticipantID: bound.AgentID, Name: owner.Callsign, Kind: "agent", Wins: 1, Rounds: 1, CombatRounds: 1, Combat: &roundCombat{Eliminations: 1}}
			wantLoser := roundStanding{Rank: 2, ParticipantID: opponent.AccountID, Name: opponent.Callsign, Kind: "human", Losses: 1, Rounds: 1, CombatRounds: 1, Combat: &roundCombat{Deaths: 1}}
			if err != nil || len(rows) != 2 || !reflect.DeepEqual(rows, []roundStanding{wantWinner, wantLoser}) {
				t.Fatalf("standings: %+v, %v; want %+v, %+v", rows, err, wantWinner, wantLoser)
			}
		})
	}
}

func TestProfileAvatarRefreshesRoomAndCachedStanding(t *testing.T) {
	app, f, accounts := roundFixture(t)
	bound, key := f.bindAgent(t, accounts[0])
	session, err := f.issueGameSession("leqra", key, true)
	if err != nil {
		t.Fatal(err)
	}
	c := fakeClient()
	h := app.hub
	h.addClient(c)
	mmAction(t, h, c, map[string]any{"type": "create", "game_session": session.GameSession})
	if c.room == nil {
		t.Fatal("Agent could not create room", drain(c))
	}
	h.rounds.online([]roundRecord{{participant: bound.AgentID, mode: "elimination", result: "win"}})
	h.rounds.flush(f.clock)
	checkStanding := func(url string) {
		t.Helper()
		rows, _, err := h.rounds.leaderboard("all", "online", 0)
		want := roundStanding{Rank: 1, ParticipantID: bound.AgentID, Name: bound.DisplayName, Kind: "agent", AvatarURL: url, Wins: 1, Rounds: 1}
		if err != nil || len(rows) != 1 || rows[0] != want {
			t.Fatalf("standings: %+v, %v; want %+v", rows, err, want)
		}
	}
	checkStanding("") // Populate the leaderboard's first-page cache.
	handler := app.handler()
	update := func(data string) string {
		t.Helper()
		body, err := json.Marshal(map[string]string{"avatar_base64": data})
		if err != nil {
			t.Fatal(err)
		}
		req := httptest.NewRequest("POST", "/api/platform/agent/profile", bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+key)
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, req)
		var updated platformAgent
		if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &updated) != nil || updated.AgentID != bound.AgentID || (updated.AvatarURL == "") != (data == "") {
			t.Fatal("profile update failed", w.Code, w.Body.String())
		}
		drain(c)
		mmAction(t, h, c, map[string]any{"type": "ping"})
		// An avatar-only change must also broadcast a fresh room record.
		packets := drain(c)
		for _, packet := range packets {
			if packet["type"] == "room" {
				seat := packet["players"].([]any)[0].(map[string]any)
				avatar, _ := seat["avatarUrl"].(string)
				if avatar != updated.AvatarURL {
					t.Fatal("stale room avatar", seat)
				}
				checkStanding(updated.AvatarURL)
				return avatar
			}
		}
		t.Fatal("profile change did not reach the room", packets)
		return ""
	}
	var previous string
	for _, size := range []int{1, 8} {
		url := update(encodedAvatarFixture(t, size, size, false))
		if url == previous {
			t.Fatal("distinct thumbnails share a URL", url)
		}
		previous = url
	}
	update("")
}

func TestInfinityRoundUnitsAndRetryAfterDatabaseFailure(t *testing.T) {
	app, f, people := roundFixture(t)
	s := app.hub.rounds
	a := newInfiniteArena()
	a.rounds = s
	p := &infinitePilot{participant: people[0].AccountID}
	p.ID = 1
	q := &infinitePilot{participant: people[1].AccountID}
	q.ID = 2
	bot := &infinitePilot{}
	bot.ID = 3
	bot.Bot = true
	a.pilots = []*infinitePilot{p, q, bot}
	a.recordRoundKill(q, p, p.ID, p.Team)
	a.recordRoundKill(p, q, q.ID, q.Team)
	a.finishRoundEncounters()
	a.recordRoundKill(p, p, p.ID, p.Team)
	a.finishRoundEncounters()
	a.recordRoundKill(bot, p, p.ID, p.Team)
	a.finishRoundEncounters()
	a.rules = &infiniteRules{TeamMode: "teams", FriendlyFire: true}
	p.Team, q.Team = 1, 1
	a.recordRoundKill(q, p, p.ID, p.Team)
	a.finishRoundEncounters()
	a.rules = &infiniteRules{Target: 3}
	a.recordRoundKill(p, q, q.ID, q.Team)
	a.finishRoundEncounters()
	a.result = &infiniteResult{ID: q.ID}
	a.finishRoundEncounters()
	a.finishRoundEncounters()
	if _, err := f.db.Exec("CREATE TRIGGER fail_round BEFORE INSERT ON round_totals BEGIN SELECT RAISE(ABORT,'write interrupted'); END"); err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	s.flush(now)
	list, _, err := s.leaderboard("infinity", "all", 0)
	if err != nil || len(list) != 0 {
		t.Fatal("partial result", list, err)
	}
	if _, err = f.db.Exec("DROP TRIGGER fail_round"); err != nil {
		t.Fatal(err)
	}
	s.flush(now.Add(2 * time.Second))
	reopened, err := openRoundStore(f.db, "leqra")
	if err != nil {
		t.Fatal(err)
	}
	list, _, err = reopened.leaderboard("infinity", "online", 0)
	if err != nil || len(list) != 2 || list[0].ParticipantID != q.participant || list[0].Wins != 1 || list[0].Draws != 1 || list[0].Losses != 0 || list[1].Wins != 1 || list[1].Draws != 1 || list[1].Losses != 2 {
		t.Fatal(list, err)
	}
}

func TestRoundLedgerIsScopedToTheGame(t *testing.T) {
	app, f, people := roundFixture(t)
	other, err := openRoundStore(f.db, "other")
	if err != nil {
		t.Fatal(err)
	}
	event := []roundRecord{{participant: people[0].AccountID, id: "same-stable-event", mode: "elimination", result: "win"}}
	for _, s := range []*roundStore{app.hub.rounds, other} {
		tx, err := f.db.Begin()
		if err != nil {
			t.Fatal(err)
		}
		if err = s.save(tx, "local", event); err != nil {
			tx.Rollback()
			t.Fatal(err)
		}
		if err = tx.Commit(); err != nil {
			t.Fatal(err)
		}
	}
	for _, s := range []*roundStore{app.hub.rounds, other} {
		rows, _, err := s.leaderboard("all", "all", 0)
		if err != nil || len(rows) != 1 || rows[0].Wins != 1 {
			t.Fatal(rows, err)
		}
	}
}
