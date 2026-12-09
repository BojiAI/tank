package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"slices"
	"testing"
)

func TestEliminationCLISelectsBuiltinByNameButChecksAllFilesAsParticipants(t *testing.T) {
	for _, level := range builtInBotDifficulties {
		_, program, err := loadTrialSubmission("builtin:" + level)
		if err != nil || program != builtInBotPrograms[level] {
			t.Fatalf("could not select built-in %s: %v", level, err)
		}
	}
	path := filepath.Join(t.TempDir(), "normal.cel")
	if err := os.WriteFile(path, []byte(builtInStrategySource(2)), 0600); err != nil {
		t.Fatal(err)
	}
	if _, _, err := loadTrialSubmission(path); err == nil {
		t.Fatal("file contents granted access to a private built-in planner")
	}
}

func TestEliminationTrialCLIReplaysTheSameMapAndSubmissions(t *testing.T) {
	tank := filepath.Join(t.TempDir(), "hold.cel")
	if err := os.WriteFile(tank, []byte("{}"), 0600); err != nil {
		t.Fatal(err)
	}
	args := []string{"-seeds", "17,42", "-seconds", "30", "-pickups", "off", tank, tank}
	run := func() []byte {
		t.Helper()
		var output bytes.Buffer
		if err := eliminationTrialCLI(context.Background(), args, &output, io.Discard); err != nil {
			t.Fatal(err)
		}
		return output.Bytes()
	}
	data := run()
	if !bytes.Equal(data, run()) {
		t.Fatal("the same build, submissions, seeds and rules must reproduce the report")
	}
	var report struct {
		Submissions [2]trialSubmission
		Pairs       []eliminationTrialResult
		Summary     trialSeriesSummary
	}
	if err := json.Unmarshal(data, &report); err != nil {
		t.Fatal(err)
	}
	if len(report.Pairs) != 2 || report.Pairs[0].Seed != 17 || report.Pairs[1].Seed != 42 ||
		report.Summary.MapsTied != 2 || report.Summary.Totals[0].Draws != 4 || report.Summary.Outcome != "tie" ||
		report.Submissions[0] != report.Submissions[1] || len(report.Submissions[0].SHA256) != 64 {
		t.Fatalf("unexpected trial summary: %+v", report)
	}
	path := filepath.Join(t.TempDir(), "report.json")
	if err := os.WriteFile(path, data, 0600); err != nil {
		t.Fatal(err)
	}
	args = []string{"-replay", path, "-jobs", "2", tank, tank}
	if !bytes.Equal(data, run()) {
		t.Fatal("saved conditions must replay identically")
	}
}

func TestTrialMapsCannotBeRepeatedOrAliasedToInflateResults(t *testing.T) {
	for _, list := range []string{"17,17", "17,", "0", "-1", "2147483647", "2147483648"} {
		if _, err := trialSeeds(list, 1); err == nil {
			t.Errorf("accepted seeds %q", list)
		}
	}
	seeds, err := trialSeeds("", 12)
	if err != nil {
		t.Fatal(err)
	}
	slices.Sort(seeds)
	if len(seeds) != 12 || len(slices.Compact(seeds)) != 12 || seeds[0] < 1 || seeds[11] > maxTrialSeed {
		t.Fatal(seeds)
	}
}

func TestTrialRefereeCountsMapsAndFlagsIncompletePairs(t *testing.T) {
	pairs := []eliminationTrialResult{
		{Totals: [2]eliminationTrialStats{{Wins: 2}, {Losses: 2}}},
		{Totals: [2]eliminationTrialStats{{Wins: 1, Losses: 1}, {Wins: 1, Losses: 1}}},
	}
	s := summarizeTrialSeries(pairs)
	if s.Outcome != "A" || s.MapsWon != [2]int{1, 0} || s.MapsTied != 1 || s.Totals[0].Wins != 3 ||
		s.MapSignP == nil || *s.MapSignP != 1 {
		t.Fatal(s)
	}
	pairs[0].Runs[1].Failures = []eliminationTrialFailure{{Side: 1, Tick: 100}}
	s = summarizeTrialSeries(pairs)
	if s.Outcome != "invalid" || s.MapsInvalid != 1 || s.MapsWon != [2]int{} || s.Totals[0].Wins != 1 || s.MapSignP != nil {
		t.Fatal(s)
	}
}

func TestTrialSignCountsOneVotePerDecisiveMap(t *testing.T) {
	pairs := make([]eliminationTrialResult, 12)
	for i := 0; i < 5; i++ {
		pairs[i].Totals[0].Wins = 2
	}
	pairs[5].Totals[1].Wins = 2
	p := summarizeTrialSeries(pairs).MapSignP
	if p == nil || *p != 14.0/64 {
		t.Fatal(p)
	}
}
