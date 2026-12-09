package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"runtime"
	"strings"
	"sync"

	"cel.dev/cel-go/cel"
)

type trialSubmission struct {
	Name   string `json:"name"`
	SHA256 string `json:"sha256"`
}

func loadTrialSubmission(name string) (trialSubmission, cel.Program, error) {
	var source string
	var program cel.Program
	if level, builtin := strings.CutPrefix(name, "builtin:"); builtin {
		var err error
		source, program, err = trialBuiltInOpponent(level)
		if err != nil {
			return trialSubmission{}, nil, err
		}
	} else {
		f, err := os.Open(name)
		if err != nil {
			return trialSubmission{}, nil, err
		}
		defer f.Close()
		data, err := io.ReadAll(io.LimitReader(f, maxScriptBytes+1))
		if err != nil {
			return trialSubmission{}, nil, err
		}
		source = string(data)
		program, err = compileScript(source)
		if err != nil {
			return trialSubmission{}, nil, fmt.Errorf("%s: %w", name, err)
		}
	}
	hash := sha256.Sum256([]byte(source))
	return trialSubmission{name, hex.EncodeToString(hash[:])}, program, nil
}

// Replay the rules and map IDs from a prior referee report. A new run
// calculates all results from the supplied submissions.
func replayTrialPlan(path string) (MatchRules, []int64, error) {
	var plan struct {
		Rules MatchRules
		Pairs []struct{ Seed int64 }
	}
	f, err := os.Open(path)
	if err != nil {
		return MatchRules{}, nil, err
	}
	defer f.Close()
	const limit = 4 << 20
	data, err := io.ReadAll(io.LimitReader(f, limit+1))
	if err != nil {
		return MatchRules{}, nil, err
	}
	if len(data) > limit {
		return MatchRules{}, nil, errors.New("trial report is too large")
	}
	if err := json.Unmarshal(data, &plan); err != nil {
		return MatchRules{}, nil, err
	}
	if len(plan.Pairs) == 0 || len(plan.Pairs) > 128 || plan.Rules.Infinity || plan.Rules.Mode != "elimination" {
		return MatchRules{}, nil, errors.New("expected an Elimination trial report with 1 to 128 map pairs")
	}
	if err := validateRules(plan.Rules); err != nil {
		return MatchRules{}, nil, err
	}
	seeds := make([]int64, 0, len(plan.Pairs))
	for _, pair := range plan.Pairs {
		seeds = append(seeds, pair.Seed)
	}
	if err := validateTrialSeeds(seeds); err != nil {
		return MatchRules{}, nil, err
	}
	return plan.Rules, seeds, nil
}

func eliminationTrialCLI(ctx context.Context, args []string, output, diagnostics io.Writer) error {
	flags := flag.NewFlagSet("elimination-trial", flag.ContinueOnError)
	flags.SetOutput(diagnostics)
	explicit := flags.String("seeds", "", "Replay a comma-separated list of distinct map seeds")
	replay := flags.String("replay", "", "Reuse the rules and map seeds from a saved trial report")
	count := flags.Int("maps", 8, "Number of fresh maps when -seeds is omitted")
	jobs := flags.Int("jobs", 1, "Number of map pairs to simulate concurrently")
	rules := defaultRules()
	rules.ScoreTarget = 1
	flags.StringVar(&rules.MapSize, "map-size", "standard", "Elimination map size")
	flags.StringVar(&rules.PickupRate, "pickups", "normal", "Pickup rate (off, slow, normal, fast, superfast)")
	flags.IntVar(&rules.TimeLimit, "seconds", rules.TimeLimit, "Round time limit in simulation seconds")
	flags.Usage = func() {
		if standaloneReferee {
			fmt.Fprintln(diagnostics, "Usage: boji-referee [options] A.cel B.cel")
		} else {
			fmt.Fprintln(diagnostics, "Usage: leqra elimination-trial [options] A.cel B.cel")
			fmt.Fprintln(diagnostics, "Either submission can also be builtin:dumb, easy, normal or hard (e.g. builtin:normal).")
		}
		flags.PrintDefaults()
	}
	if err := flags.Parse(args); err != nil {
		return err
	}
	if flags.NArg() != 2 {
		flags.Usage()
		return errors.New("two strategy submissions are required")
	}
	var hasCount, hasSeeds, hasReplayOverrides bool
	flags.Visit(func(f *flag.Flag) {
		hasCount = hasCount || f.Name == "maps"
		hasSeeds = hasSeeds || f.Name == "seeds"
		hasReplayOverrides = hasReplayOverrides || (f.Name != "replay" && f.Name != "jobs")
	})
	if hasSeeds && (hasCount || *explicit == "") {
		return errors.New("use either -maps or a nonempty -seeds list")
	}
	if *jobs < 1 || *jobs > 128 {
		return errors.New("choose between 1 and 128 workers")
	}
	if *replay != "" && hasReplayOverrides {
		return errors.New("-replay loads the rules and seeds and can only be combined with -jobs")
	}
	report := struct {
		GameVersion string                   `json:"gameVersion"`
		Submissions [2]trialSubmission       `json:"submissions"`
		Rules       MatchRules               `json:"rules"`
		Pairs       []eliminationTrialResult `json:"pairs"`
		Summary     trialSeriesSummary       `json:"summary"`
	}{GameVersion: version, Rules: rules}
	var programs [2]cel.Program
	for i, name := range flags.Args() {
		submission, program, err := loadTrialSubmission(name)
		if err != nil {
			return err
		}
		report.Submissions[i], programs[i] = submission, program
	}
	var seeds []int64
	var err error
	if *replay != "" {
		rules, seeds, err = replayTrialPlan(*replay)
		report.Rules = rules
	} else if err = validateRules(rules); err == nil {
		seeds, err = trialSeeds(*explicit, *count)
	}
	if err != nil {
		return err
	}
	report.Pairs = make([]eliminationTrialResult, len(seeds))
	errs := make([]error, len(seeds))
	workers := min(*jobs, len(seeds), runtime.GOMAXPROCS(0))
	var work sync.WaitGroup
	for offset := range workers {
		work.Go(func() {
			for index := offset; index < len(seeds); index += workers {
				report.Pairs[index], errs[index] = runEliminationTrial(ctx, seeds[index], rules, programs)
				if errs[index] != nil {
					return
				}
			}
		})
	}
	work.Wait()
	for _, err := range errs {
		if err != nil {
			return err
		}
	}
	report.Summary = summarizeTrialSeries(report.Pairs)
	if err := json.NewEncoder(output).Encode(report); err != nil {
		return err
	}
	if report.Summary.MapsInvalid > 0 {
		return errors.New("series invalid: see the script errors in the JSON report")
	}
	return nil
}
