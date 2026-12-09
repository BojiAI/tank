package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestGuestScriptLibraryPermissionsAndRoomPlay(t *testing.T) {
	f := newRankedRoomFixture(t)
	admin, ordinary := f.account(t), f.account(t)
	t.Setenv("LEQRA_SCRIPT_ADMIN_ACCOUNTS", "unused, "+admin.AccountID+" ")
	host := f.client(t, f.sessionFor(t, admin, false))
	otherHost := f.client(t, f.sessionFor(t, ordinary, false))
	a := applicationWithHub(f.h, nil)
	a.platform = f.p
	mux := http.NewServeMux()
	a.registerPlatformHTTP(mux)
	request := func(method, path, token, body string, want int) string {
		t.Helper()
		r := httptest.NewRequest(method, "/api/platform/script-library"+path, strings.NewReader(body))
		r.Header.Set("Authorization", "Bearer "+token)
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatalf("%s %s status %d, want %d: %s", method, path, w.Code, want, w.Body)
		}
		return w.Body.String()
	}
	const source = `{"forward":true} // private marker`
	if _, err := f.h.ranked.archiveGuestScript(source, "test-model", "test-harness", time.Now()); err != nil {
		t.Fatal(err)
	}
	request("GET", "", "", "", 401)
	request("GET", "", ordinary.Session, "", 403)
	if got := request("GET", "/access", ordinary.Session, "", 200); !strings.Contains(got, `"allowed":false`) {
		t.Fatal(got)
	}
	if got := request("GET", "/access", admin.Session, "", 200); !strings.Contains(got, `"allowed":true`) {
		t.Fatal(got)
	}
	if _, err := f.h.ranked.archiveGuestScript(source, "other-model", "", time.Now()); err != nil {
		t.Fatal(err)
	}
	raw := request("GET", "", admin.Session, "", 200)
	var page struct {
		Scripts []struct {
			libraryScript
			Rating   float64
			TierName string
			Stars    int
		}
	}
	if err := json.Unmarshal([]byte(raw), &page); err != nil || len(page.Scripts) != 1 || strings.Contains(raw, "private marker") {
		t.Fatalf("invalid list response %s (%v)", raw, err)
	}
	models := page.Scripts[0].Models
	if len(models) != 2 || models[0].Name != "other-model" || len(models[0].Harnesses) != 0 ||
		models[1].Name != "test-model" || len(models[1].Harnesses) != 1 || models[1].Harnesses[0] != "test-harness" {
		t.Fatalf("unexpected list metadata: %+v", models)
	}
	initial := page.Scripts[0]
	id := initial.ID
	if initial.Rating != 1500 || initial.TierName != "黑铁" || initial.Stars != 0 {
		t.Fatalf("unexpected default rank: %+v", initial)
	}
	if _, err := f.h.ranked.db.Exec(`INSERT INTO ranked_standings
		(game,category,participant,name,tier,stars,rating,reached) VALUES(?,?,?,?,?,?,?,?)`,
		rankedGame, "human", id, initial.Name, 2, 3, 1612.5, 0); err != nil {
		t.Fatal(err)
	}
	raw = request("GET", "", admin.Session, "", 200)
	if err := json.Unmarshal([]byte(raw), &page); err != nil || len(page.Scripts) != 1 ||
		page.Scripts[0].Rating != initial.Rating || page.Scripts[0].TierName != initial.TierName {
		t.Fatalf("human rank leaked into CEL: %s (%v)", raw, err)
	}
	if _, err := f.h.ranked.db.Exec("UPDATE ranked_standings SET category='cel' WHERE participant=?", id); err != nil {
		t.Fatal(err)
	}
	raw = request("GET", "", admin.Session, "", 200)
	if err := json.Unmarshal([]byte(raw), &page); err != nil || len(page.Scripts) != 1 ||
		page.Scripts[0].Rating != 1612.5 || page.Scripts[0].TierName != "白银" || page.Scripts[0].Stars != 3 {
		t.Fatalf("unexpected CEL rank: %s (%v)", raw, err)
	}
	detail := "/detail?id=" + id
	request("GET", detail, ordinary.Session, "", 403)
	if got := request("GET", detail, admin.Session, "", 200); !strings.Contains(got, "private marker") || !strings.Contains(got, "test-harness") || !strings.Contains(got, "test-model") {
		t.Fatal(got)
	}
	add := func(token, code string, want int) {
		t.Helper()
		request("POST", "/add", token, `{"id":"`+id+`","room":"`+code+`"}`, want)
	}
	r := host.room
	add(ordinary.Session, r.Code, 403)
	add(admin.Session, otherHost.room.Code, 409)
	update := func(token, disabled string, want int) {
		t.Helper()
		request("POST", "/update", token, `{"id":"`+id+`","name":"Library Pilot","disabled":`+disabled+`}`, want)
	}
	update(ordinary.Session, "true", 403)
	update(admin.Session, "true", 200)
	add(admin.Session, r.Code, 409)
	update(admin.Session, "false", 200)
	add(admin.Session, r.Code, 200)
	add(admin.Session, r.Code, 409)
	p := r.Players[1]
	if p == nil || p.Name != "Library Pilot" || !p.Ready || p.script == nil || !r.hasFixedOnlySeats() {
		t.Fatalf("script seat not configured: %+v", p)
	}
	metadata, err := json.Marshal(f.h.roomWire(r))
	if err != nil || strings.Contains(string(metadata), id) || strings.Contains(string(metadata), "private marker") {
		t.Fatalf("room metadata exposes private data: %s (%v)", metadata, err)
	}

	// Closing library admission preserves the already seated driver.
	update(admin.Session, "true", 200)
	now := time.Now()
	f.h.startPreparedMatch(r, now)
	add(admin.Session, r.Code, 409)
	r.Game.PhaseTime = 0
	for i := range 12 {
		f.h.tick(now.Add(time.Duration(i+1) * simulationStep))
	}
	if r.Game.Phase != "playing" || !p.script.runner.input.Forward || r.strategies.bots[p.ID].driver != nil {
		t.Fatal("the archived script did not drive the tank")
	}
}

func TestGuestScriptLibrarySurvivalSeatLimit(t *testing.T) {
	f := newRankedRoomFixture(t)
	account := f.account(t)
	host := f.client(t, f.sessionFor(t, account, false))
	rules := defaultRules()
	rules.Mode, rules.TeamMode = "survival", "teams"
	f.h.setRules(host, clientMessage{Rules: &rules}, time.Now())
	for range survivalMaxPlayers - 1 {
		f.h.configureRoom(host, clientMessage{Type: "add", Kind: "bot"}, time.Now())
	}
	slot, err := f.h.libraryScriptSeat(host.room, account.AccountID, "another-script")
	if slot != -1 || err == nil {
		t.Fatalf("full survival squad offered library slot %d (%v)", slot, err)
	}
}

func TestGuestScriptLibraryDrivesAfterSurvivalWaveRestart(t *testing.T) {
	h, clients, r := survivalRoom427(t, 1)
	program, err := compileScript(`{"forward":true}`)
	if err != nil {
		t.Fatal(err)
	}
	p := &Player{ID: 1, Member: 2, Kind: "bot", Team: 1, platformScript: true,
		libraryScriptID: "archived", script: newStrategyDriver(program)}
	r.Players[p.ID] = p
	now := time.Now()
	h.startPreparedMatch(r, now)
	retryWave433(t, h, clients[0])
	r.Game.PhaseTime = 0
	for i := range 12 {
		h.tick(now.Add(time.Duration(i+1) * simulationStep))
	}
	if !p.script.runner.input.Forward || r.strategies.bots[p.ID].driver != nil {
		t.Fatal("survival wave restart replaced the archived strategy with a built-in bot")
	}
}
