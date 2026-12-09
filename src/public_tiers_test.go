package main

import (
	"bytes"
	"encoding/json"
	"net/http/httptest"
	"reflect"
	"testing"
)

func TestOpenTierSelection(t *testing.T) {
	if !reflect.DeepEqual(builtInBotDifficulties[:], []string{"dumb", "easy", "normal", "hard"}) {
		t.Fatal("unexpected tier list")
	}
	for _, level := range []string{"dumb", "easy", "normal", "hard", "godlike", "god"} {
		h := applicationWithHub(newRoomHub(2), nil).handler()
		allowed := level != "god" && level != "godlike"
		roster := []SeatSpec{{Kind: "human", Name: "Player"}, {Kind: "bot", Name: "Bot", Difficulty: level}}
		if validDifficulty(level) != allowed || (validPresetRoster(roster) == nil) != allowed {
			t.Fatal("unexpected room tier", level)
		}
		rules := defaultRules()
		rules.Infinity = true
		rules.InfinityBotSpawnRates = spawnRateMap(map[string]float64{level: 1})
		if (validateRules(rules) == nil) != allowed {
			t.Fatal("unexpected Infinity tier", level)
		}
		if _, _, err := trialBuiltInOpponent(level); (err == nil) != allowed {
			t.Fatal("unexpected command-line tier", level)
		}
		m, seed := 1, int64(1729)
		body, err := json.Marshal(eliminationTrainingInput{Source: `{"forward":true}`, Opponent: level, Maps: &m, Seed: &seed})
		if err != nil {
			t.Fatal(err)
		}
		r := httptest.NewRequest("POST", "/api/training/elimination", bytes.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		var result eliminationTrainingReport
		if allowed {
			if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &result) != nil || result.Opponent != level || len(result.Rounds) != 2 || result.Status != "complete" {
				t.Fatalf("training %s: %d %s", level, w.Code, w.Body)
			}
		} else if w.Code != 400 || !bytes.Contains(w.Body.Bytes(), []byte("invalid_opponent")) {
			t.Fatalf("unavailable tier %s: %d %s", level, w.Code, w.Body)
		}
		t.Log(level, "training status", w.Code)
	}
}
