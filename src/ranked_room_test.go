package main

import (
	"strconv"
	"testing"
	"time"
)

// Use real platform-issued credentials all the way through Hub.handle; channel
// clients replace only the WebSocket transport and email delivery.
type rankedRoomFixture struct {
	h      *Hub
	p      *platformStore
	number int
	code   string
}

func newRankedRoomFixture(t *testing.T) *rankedRoomFixture {
	t.Helper()
	f := &rankedRoomFixture{h: newHub(24)}
	db := rankTestDB(t)
	var err error
	f.p, err = openPlatformStore(db, func(_, code string, _ bool) error { f.code = code; return nil })
	if err != nil {
		t.Fatal(err)
	}
	f.h.platform = f.p
	f.h.ranked, err = openRankedStore(db)
	if err != nil {
		t.Fatal(err)
	}
	return f
}
func (f *rankedRoomFixture) account(t *testing.T) platformAccount {
	t.Helper()
	f.number++
	name := "Pilot" + strconv.Itoa(f.number)
	email := name + "@example.test"
	if err := f.p.requestCode(email, "source"); err != nil {
		t.Fatal(err)
	}
	account, err := f.p.verifyCode(email, f.code, "source")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.p.setCallsign(account.Session, name); err != nil {
		t.Fatal(err)
	}
	account.Callsign = name
	return account
}
func (f *rankedRoomFixture) session(t *testing.T, agent bool) issuedGameSession {
	t.Helper()
	return f.sessionFor(t, f.account(t), agent)
}
func (f *rankedRoomFixture) sessionFor(t *testing.T, account platformAccount, agent bool) issuedGameSession {
	t.Helper()
	token := account.Session
	if agent {
		code, err := f.p.registrationCode(token)
		if err != nil {
			t.Fatal(err)
		}
		token, err = randomString(32)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := f.p.registerAgent(code.Code, platformDigest(token)); err != nil {
			t.Fatal(err)
		}
	}
	session, err := f.p.issueGameSession(rankedGame, token, agent)
	if err != nil {
		t.Fatal(err)
	}
	return session
}
func (f *rankedRoomFixture) client(t *testing.T, s issuedGameSession) *Client {
	t.Helper()
	c := fakeClient()
	f.h.addClient(c)
	mmAction(t, f.h, c, map[string]any{"type": "create", "game_session": s.GameSession})
	if c.room == nil {
		t.Fatal("admission failed", drain(c))
	}
	return c
}
func (f *rankedRoomFixture) enter(t *testing.T, s issuedGameSession, category, source string) *Client {
	t.Helper()
	c := f.client(t, s)
	mmAction(t, f.h, c, map[string]any{"type": "ranked_join", "category": category, "source": source})
	if c.room.Queue == nil {
		t.Fatal("ranked admission failed", drain(c))
	}
	return c
}
func rankBegin(t *testing.T, h *Hub, r *Room, now time.Time) {
	t.Helper()
	r.Game.PhaseTime = 0
	h.tick(now)
	if r.rankedMatch().Started != now || r.Game.Phase != "playing" {
		t.Fatal("rank clock and simulation start mismatch", r.Game.Phase, r.rankedMatch())
	}
}

func TestRankedOwnerAndBoundAgentCompeteIndependently(t *testing.T) {
	f := newRankedRoomFixture(t)
	owner := f.account(t)
	humanSession := f.sessionFor(t, owner, false)
	agentSession := f.sessionFor(t, owner, true)
	agent, err := f.p.setAgentNickname(owner.Session, owner.Callsign)
	if err != nil {
		t.Fatal(err)
	}

	human := f.enter(t, humanSession, "human", "")
	driver := f.enter(t, agentSession, "realtime", "")
	humanOpponent := f.enter(t, f.session(t, false), "human", "")
	agentOpponent := f.enter(t, f.session(t, true), "realtime", "")
	mmScan(f.h)
	if human.room != humanOpponent.room || driver.room != agentOpponent.room || human.room == driver.room {
		t.Fatal("owner and Agent did not receive their own matched opponents")
	}
	now := time.Now()
	rankBegin(t, f.h, human.room, now)
	rankBegin(t, f.h, driver.room, now)
	mmAction(t, f.h, human, map[string]any{"type": "ranked_forfeit"})
	mmAction(t, f.h, agentOpponent, map[string]any{"type": "ranked_forfeit"})

	const newCallsign = "北辰"
	if _, err := f.p.setCallsign(owner.Session, newCallsign); err != nil {
		t.Fatal(err)
	}
	humans, err := f.h.ranked.leaderboard(t.Context(), rankedGame, "human", 0)
	if err != nil || len(humans) != 2 || humans[1].ParticipantID != owner.AccountID || humans[1].Name != newCallsign || humans[1].Losses != 1 || humans[1].Wins != 0 {
		t.Fatalf("owner's standing after losing: %+v, %v", humans, err)
	}
	agents, err := f.h.ranked.leaderboard(t.Context(), rankedGame, "realtime", 0)
	if err != nil || len(agents) != 2 || agents[0].ParticipantID != agent.AgentID || agents[0].Name != owner.Callsign || agents[0].Wins != 1 || agents[0].Losses != 0 {
		t.Fatalf("bound Agent's standing after winning: %+v, %v", agents, err)
	}
}

func TestRankedAgentNicknameUpdatesStandingAndPreservesMatchNames(t *testing.T) {
	f := newRankedRoomFixture(t)
	agent := f.session(t, true)
	driver := f.enter(t, agent, "realtime", "")
	f.enter(t, f.session(t, true), "realtime", "")
	mmScan(f.h)
	match := driver.room.rankedMatch()
	if match == nil {
		t.Fatal("agents were not matched")
	}
	const nickname = "苍鹭"
	if _, err := f.p.db.Exec("UPDATE platform_agents SET display_name=? WHERE agent_id=?", nickname, agent.ParticipantID); err != nil {
		t.Fatal(err)
	}
	s := f.h.ranked
	side := driver.player.ID
	if _, err := s.settle(rankedGame, match.ID, rankOutcome{winner: side, reason: "score_target"}, time.Now()); err != nil {
		t.Fatal(err)
	}
	leaders, err := s.leaderboard(t.Context(), rankedGame, "realtime", 0)
	if err != nil || len(leaders) != 2 || leaders[0].ParticipantID != agent.ParticipantID || leaders[0].Name != nickname || leaders[0].Wins != 1 {
		t.Fatalf("renamed leaderboard: %+v, %v", leaders, err)
	}
	standing, history, err := s.record(t.Context(), rankedGame, "realtime", agent.ParticipantID, 0)
	if err != nil || standing != leaders[0] || len(history) != 1 {
		t.Fatalf("ranked record: %+v, %+v, %v", standing, history, err)
	}
	played := history[0].Players[side]
	if played.ParticipantID != agent.ParticipantID || played.Name != agent.DisplayName || played.Before.Name != agent.DisplayName || played.After.Name != agent.DisplayName {
		t.Fatalf("match nickname snapshot: %+v", played)
	}
}

func TestRankedDriversAndHomogeneousMatches(t *testing.T) {
	f := newRankedRoomFixture(t)
	h := f.h
	var pilots [3][2]*Client
	for i, category := range rankedCategories {
		source := ""
		if category == "cel" {
			source = `{"forward":true}`
		}
		for side := range 2 {
			s := f.session(t, category != "human")
			pilots[i][side] = f.enter(t, s, category, source)
			if side == 0 && category == "realtime" {
				other := f.client(t, s)
				mmAction(t, h, other, map[string]any{"type": "ranked_join", "category": "cel", "source": `{"left":true}`})
				if !hasError(other, "ranked_occupied") {
					t.Fatal("agent queued in both driver modes")
				}
			}
			q := pilots[i][side].room.Queue
			mmAction(t, h, pilots[i][side], map[string]any{"type": "ranked_join", "category": category, "source": source})
			if q != pilots[i][side].room.Queue {
				t.Fatal("duplicate signup changed ticket")
			}
			if category == "cel" {
				mmAction(t, h, pilots[i][side], map[string]any{"type": "ranked_join", "category": category, "source": `{"left":true}`})
				if !hasError(pilots[i][side], "strategy_locked") || pilots[i][side].room.Queue != q {
					t.Fatal("different strategy received confirmation for the original CEL ticket")
				}
			}
		}
	}
	mmScan(h)
	now := time.Now().Add(2 * time.Second)
	for i, category := range rankedCategories {
		r := pilots[i][0].room
		if r != pilots[i][1].room || r.rankedMatch() == nil || r.rankedMatch().Category != category {
			t.Fatal("wrong match partition", category)
		}
		if r.Game.World.Cols != 7 || r.Game.World.Rows != 7 || r.Game.Rules.ScoreTarget != 5 || r.Game.Rules.TimeLimit != 75 {
			t.Fatal("ranked rules", r.Game.Rules)
		}
		if r.Players[0].Token == r.Players[0].Return.Original.Token {
			t.Fatal("match reused lobby resume token")
		}
	}
	human := pilots[0][0].room
	mmAction(t, h, pilots[0][0], map[string]any{"type": "return_party"})
	if result := human.rankedMatch().Result; result.Status != "void" || result.Reason != "before_start" {
		t.Fatal("countdown forfeit", result)
	}
	realtime := pilots[1][0].room
	rankBegin(t, h, realtime, now)
	p0, p1 := realtime.Players[0], realtime.Players[1]
	h.detachController(realtime, p0, now)
	h.detachController(realtime, p1, now.Add(-time.Second))
	h.tick(now.Add(reconnectGrace))
	if res := realtime.rankedMatch().Result; res == nil || res.Status != "void" || res.Reason != "disconnect" {
		t.Fatal("simultaneous disconnect", res)
	}
	cel := pilots[2][0].room
	h.detachController(cel, cel.Players[0], now)
	h.detachController(cel, cel.Players[1], now)
	cel.Game.PhaseTime = 0
	h.tick(now.Add(25 * time.Second))
	if cel.rankedMatch().Result != nil || cel.Game.Phase != "playing" || !participantAvailable(cel.Players, 0) {
		t.Fatal("offline CEL stopped")
	}
	h.tick(now.Add(26 * time.Second))
	if cel.Players[0].script.runner.failed {
		t.Fatal("CEL did not continue")
	}
	cel.Game.Scores[0] = 2
	cel.Game.Scores[1] = 1
	h.tick(now.Add(16 * time.Minute))
	res := cel.rankedMatch().Result
	if res == nil || res.Winner != 0 || res.Reason != "time_limit" || res.Players[0].After.Stars != 1 {
		t.Fatal("elapsed deadline", res)
	}
}

func TestRankedLockedHarnessAndRuntimeFailures(t *testing.T) {
	f := newRankedRoomFixture(t)
	h := f.h
	for _, both := range []bool{true, false} {
		s1, s2 := f.session(t, true), f.session(t, true)
		source := `{"left":observation.missing}`
		c1 := f.enter(t, s1, "cel", source)
		if !both {
			source = `{"right":true}`
		}
		f.enter(t, s2, "cel", source)
		h.nextQueueScan = time.Time{}
		mmScan(h)
		r := c1.room
		if r.rankedMatch() == nil {
			t.Fatal("missing match")
		}
		initial := c1.player.script
		mmAction(t, h, c1, map[string]any{"type": "script_remove", "room": r.Code, "member": c1.player.Member})
		if c1.player.script != initial || !hasError(c1, "script_unavailable") {
			t.Fatal("unlocked CEL edit")
		}
		now := time.Now()
		rankBegin(t, h, r, now)
		h.removeClient(c1)
		h.tick(now.Add(time.Second))
		result := r.rankedMatch().Result
		if result == nil || result.Reason != "script_failure" || both != (result.Status == "void") || !both && result.Winner != 1 {
			t.Fatal("same-step failure", result)
		}
	}
}

func TestRankedResumeAndSingleForfeit(t *testing.T) {
	f := newRankedRoomFixture(t)
	h := f.h
	s := f.session(t, true)
	first := f.enter(t, s, "realtime", "")
	second := f.enter(t, f.session(t, true), "realtime", "")
	mmScan(h)
	r, p := first.room, first.player
	now := time.Now()
	rankBegin(t, h, r, now)
	h.removeClient(first)
	// A different harness can authenticate as the same agent but cannot
	// reclaim the driver's live seat, even if handed the room resume token.
	otherKey, err := randomString(32)
	if err != nil {
		t.Fatal(err)
	}
	tx, err := f.p.db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	if _, err = addAgentKey(tx, s.ParticipantID, "other", platformDigest(otherKey), now.Unix()); err != nil {
		t.Fatal(err)
	}
	if err = tx.Commit(); err != nil {
		t.Fatal(err)
	}
	secondSession, err := f.p.issueGameSession(rankedGame, otherKey, true)
	if err != nil {
		t.Fatal(err)
	}
	fresh := fakeClient()
	h.addClient(fresh)
	mmAction(t, h, fresh, map[string]any{"type": "join", "code": r.Code, "token": p.Token, "game_session": secondSession.GameSession})
	if fresh.room != nil || !hasError(fresh, "resume_forbidden") {
		t.Fatal("different driving session took seat")
	}
	mmAction(t, h, fresh, map[string]any{"type": "join", "code": r.Code, "token": p.Token, "game_session": s.GameSession})
	if fresh.player != p {
		t.Fatal("same session could not recover", drain(fresh))
	}
	h.detachController(r, second.player, now)
	h.tick(now.Add(19 * time.Second))
	if r.rankedMatch().Result != nil {
		t.Fatal("seat expired early")
	}
	h.tick(now.Add(reconnectGrace))
	res := r.rankedMatch().Result
	if res == nil || res.Winner != p.ID || res.Reason != "disconnect" || res.Status != "settled" {
		t.Fatal("timeout result", res)
	}
	if report := r.Game.matchReport; report == nil || report.ID != res.MatchID {
		t.Fatal("the match report and ranked result must identify the same match")
	}
	mmAction(t, h, fresh, map[string]any{"type": "ranked_forfeit"})
	if *r.rankedMatch().Result != *res {
		t.Fatal("late forfeit overwrote result")
	}
}

func TestRankedSettlementRetriesAfterRoomIdleLimit(t *testing.T) {
	f := newRankedRoomFixture(t)
	c := f.enter(t, f.session(t, false), "human", "")
	f.enter(t, f.session(t, false), "human", "")
	mmScan(f.h)
	r := c.room
	now := time.Now()
	rankBegin(t, f.h, r, now)
	if _, err := f.p.db.Exec(`CREATE TRIGGER block_result BEFORE UPDATE ON ranked_matches BEGIN SELECT RAISE(ABORT,'write unavailable'); END`); err != nil {
		t.Fatal(err)
	}
	mmAction(t, f.h, c, map[string]any{"type": "ranked_forfeit"})
	later := now.Add(roomIdleLimit + time.Minute)
	f.h.tick(later)
	match := r.rankedMatch()
	if f.h.rooms[r.Code] != r || match.decision == nil || match.Result != nil {
		t.Fatal("an uncommitted outcome was lost during room cleanup")
	}
	if _, err := f.p.db.Exec("DROP TRIGGER block_result"); err != nil {
		t.Fatal(err)
	}
	f.h.tick(later.Add(2 * time.Second))
	if match.Result == nil || match.Result.Status != "settled" || match.Result.Reason != "forfeit" || match.Result.Winner != match.decision.winner {
		t.Fatal("the original outcome did not survive the outage", match.Result)
	}
}
