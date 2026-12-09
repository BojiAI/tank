//go:build localreferee

package main

import (
	"context"
	"errors"
	"flag"
	"log"
	"net/http"
	"os"
	"os/signal"

	"cel.dev/cel-go/cel"
)

const standaloneReferee = true

var builtInBotPrograms map[string]cel.Program

func trialBuiltInOpponent(string) (string, cel.Program, error) {
	return "", nil, errors.New("the local referee accepts two CEL files")
}

func registerLocalReferees(*http.ServeMux) []localRefereeDownload { return nil }

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()
	if err := eliminationTrialCLI(ctx, os.Args[1:], os.Stdout, os.Stderr); err != nil && !errors.Is(err, flag.ErrHelp) {
		log.Fatal(err)
	}
}
