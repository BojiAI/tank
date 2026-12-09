package main

import (
	"crypto/rand"
	"errors"
	"math"
	"math/big"
	"strconv"
	"strings"
)

// math/rand.NewSource reduces its seed modulo 2^31-1. Keep the published
// map IDs in its positive, non-aliasing range.
const maxTrialSeed int64 = 2147483646

func validateTrialSeeds(seeds []int64) error {
	seen := make(map[int64]bool)
	for _, seed := range seeds {
		if seed < 1 || seed > maxTrialSeed || seen[seed] {
			return errors.New("map seeds must be distinct integers from 1 to 2147483646")
		}
		seen[seed] = true
	}
	return nil
}

func trialSeeds(explicit string, count int) ([]int64, error) {
	if count < 1 || count > 128 {
		return nil, errors.New("choose between 1 and 128 maps")
	}
	var seeds []int64
	if explicit != "" {
		for _, token := range strings.Split(explicit, ",") {
			seed, err := strconv.ParseInt(strings.TrimSpace(token), 10, 64)
			if err != nil || len(seeds) == 128 {
				return nil, errors.New("supply up to 128 distinct map seeds from 1 to 2147483646")
			}
			seeds = append(seeds, seed)
		}
		return seeds, validateTrialSeeds(seeds)
	}
	seen := make(map[int64]bool)
	for len(seeds) < count {
		n, err := rand.Int(rand.Reader, big.NewInt(maxTrialSeed))
		if err != nil {
			return nil, err
		}
		seed := n.Int64() + 1
		if !seen[seed] {
			seeds = append(seeds, seed)
			seen[seed] = true
		}
	}
	return seeds, nil
}

type trialSeriesSummary struct {
	MapsWon     [2]int                   `json:"mapsWon"`
	MapsTied    int                      `json:"mapsTied"`
	MapsInvalid int                      `json:"mapsInvalid"`
	Totals      [2]eliminationTrialStats `json:"totals"`
	Outcome     string                   `json:"outcome"`
	MapSignP    *float64                 `json:"mapSignP,omitempty"`
}

func summarizeTrialSeries(pairs []eliminationTrialResult) trialSeriesSummary {
	var s trialSeriesSummary
	for _, pair := range pairs {
		if len(pair.Runs[0].Failures) != 0 || len(pair.Runs[1].Failures) != 0 {
			s.MapsInvalid++
			continue
		}
		for side, stats := range pair.Totals {
			s.Totals[side].add(stats)
		}
		switch {
		case pair.Totals[0].Wins > pair.Totals[1].Wins:
			s.MapsWon[0]++
		case pair.Totals[1].Wins > pair.Totals[0].Wins:
			s.MapsWon[1]++
		default:
			s.MapsTied++
		}
	}
	switch {
	case s.MapsInvalid > 0:
		s.Outcome = "invalid"
	case s.MapsWon[0] > s.MapsWon[1]:
		s.Outcome = "A"
	case s.MapsWon[1] > s.MapsWon[0]:
		s.Outcome = "B"
	default:
		s.Outcome = "tie"
	}
	if n := s.MapsWon[0] + s.MapsWon[1]; s.MapsInvalid == 0 && n > 0 {
		// The two legs use the same maze. Count one sign per decisive map,
		// then sum the smaller tail of Binomial(n, 1/2) and double it.
		term := math.Ldexp(1, -n)
		tail := term
		for i := 1; i <= min(s.MapsWon[0], s.MapsWon[1]); i++ {
			term *= float64(n-i+1) / float64(i)
			tail += term
		}
		p := min(1.0, 2*tail)
		s.MapSignP = &p
	}
	return s
}
