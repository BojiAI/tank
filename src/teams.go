package main

import (
	"errors"
	"strings"
	"unicode"
	"unicode/utf8"
)

const maxTeamNameRunes = 24

func defaultTeamNames() []string { return []string{"Team 1", "Team 2", "Team 3", "Team 4"} }
func validateTeamNames(names []string) error {
	if names == nil {
		return nil
	} // Compatibility with older saved presets.
	if len(names) != 4 {
		return errors.New("请为四支队伍命名。")
	}
	for _, value := range names {
		name := strings.TrimSpace(value)
		if !utf8.ValidString(name) || utf8.RuneCountInString(name) < 1 || utf8.RuneCountInString(name) > maxTeamNameRunes {
			return errors.New("队名须包含 1–24 个字符。")
		}
		visible := false
		for _, r := range value {
			if unicode.IsControl(r) || r == '\u2028' || r == '\u2029' {
				return errors.New("队名必须为单行且不得包含控制字符。")
			}
			if !unicode.IsSpace(r) && !unicode.Is(unicode.Cf, r) {
				visible = true
			}
		}
		if !visible {
			return errors.New("队名须包含至少一个可见字符。")
		}
	}
	return nil
}

// Copy collection fields so accepted rules never alias a request or preset buffer.
func normalizedRules(r MatchRules) MatchRules {
	if !r.Infinity && r.Mode == "survival" {
		r.TeamMode = "teams"
	}
	if r.InfinityBotDifficulty == "" {
		r.InfinityBotDifficulty = "normal"
	}
	if r.InfinityBotSpawnRate == 0 {
		r.InfinityBotSpawnRate = 2
	}
	r.Weapons = append([]string{}, r.Weapons...)
	if r.InfinityBotSpawnRates != nil {
		rates := make(infinityBotSpawnRates, len(*r.InfinityBotSpawnRates))
		for tier, rate := range *r.InfinityBotSpawnRates {
			rates[tier] = rate
		}
		r.InfinityBotSpawnRates = &rates
	}
	names := defaultTeamNames()
	if len(r.TeamNames) == 4 {
		for i, name := range r.TeamNames {
			names[i] = strings.TrimSpace(name)
		}
	}
	r.TeamNames = names
	r.TeamColors = append([]int{}, r.TeamColors...)
	if len(r.TeamColors) != 4 {
		r.TeamColors = defaultTeamColors()
	}
	return r
}
