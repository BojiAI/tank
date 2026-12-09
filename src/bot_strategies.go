//go:build !localreferee

package main

import (
	_ "embed"
	"fmt"
	"slices"

	"cel.dev/cel-go/cel"
)

//go:embed strategies/builtin.cel
var builtInStrategyBody string

var builtInBotDifficulties = [...]string{"dumb", "easy", "normal", "hard"}
var builtInBotPrograms = compileBuiltInBotPrograms()

func builtInStrategySource(level int) string {
	return fmt.Sprintf("cel.bind(level, %d,\n%s)\n", level, builtInStrategyBody)
}

func compileBuiltInBotPrograms() map[string]cel.Program {
	programs := make(map[string]cel.Program, len(builtInBotDifficulties))
	for level, difficulty := range builtInBotDifficulties {
		env, err := scriptEnv.Extend(builtInPlannerOptions()...)
		if err != nil {
			panic(err)
		}
		program, err := compileScriptIn(env, builtInStrategySource(level))
		if err != nil {
			panic(fmt.Errorf("compile %s strategy: %w", difficulty, err))
		}
		programs[difficulty] = program
	}
	return programs
}

const standaloneReferee = false

func trialBuiltInOpponent(level string) (string, cel.Program, error) {
	index := slices.Index(builtInBotDifficulties[:], level)
	if index < 0 {
		return "", nil, fmt.Errorf("unknown built-in opponent %q", level)
	}
	return builtInStrategySource(index), builtInBotPrograms[level], nil
}

func builtInPlannerOptions() []cel.EnvOption {
	return []cel.EnvOption{
		strategyQuery("route", 1, []*cel.Type{cel.DoubleType, cel.DoubleType}, (*strategyArena).route),
		strategyQuery("aim", 2, []*cel.Type{cel.IntType, cel.BoolType, cel.DoubleType}, (*strategyArena).aim),
		strategyQuery("avoid", 3, []*cel.Type{cel.DoubleType, cel.DoubleType, cel.DoubleType}, (*strategyArena).avoid),
		strategyQuery("objective", 1, nil, (*strategyArena).objective),
	}
}
