package main

import "log"

type builtInBotSeat struct {
	difficulty string
	driver     *strategyDriver
}

type matchStrategies struct {
	game  *Game
	bots  [maxTanks]builtInBotSeat
	frame strategyFrame
}

func (m *matchStrategies) botScript(id int, difficulty string) *strategyDriver {
	seat := &m.bots[id]
	if seat.driver == nil || seat.difficulty != difficulty {
		program := builtInBotPrograms[difficulty]
		if program == nil {
			program = builtInBotPrograms["normal"]
		}
		*seat = builtInBotSeat{difficulty: difficulty, driver: newStrategyDriver(program)}
	}
	return seat.driver
}

// Prepare the simulation tick first, then resolve every strategy from the
// same decision frame before applying any controls.
func (m *matchStrategies) step(g *Game, dt float64, inputs [maxTanks]Input, players [maxTanks]*Player, uploads [maxTanks]*strategyDriver) [maxTanks]error {
	dt, active := m.prepare(g, dt, players)
	if !active {
		return [maxTanks]error{}
	}
	failures := m.decide(g, &inputs, uploads)
	g.applyStep(dt, inputs, players)
	return failures
}

func (m *matchStrategies) prepare(g *Game, dt float64, players [maxTanks]*Player) (float64, bool) {
	if m.game != g {
		*m = matchStrategies{game: g}
	}
	return g.prepareStep(dt, players)
}

// Only touches this room's sampled game, drivers and candidate controls.
func (m *matchStrategies) decide(g *Game, inputs *[maxTanks]Input, uploads [maxTanks]*strategyDriver) [maxTanks]error {
	var failures [maxTanks]error
	for id, tank := range g.Tanks {
		driver := uploads[id]
		isBot := tank != nil && tank.Bot && !tank.libraryScript
		if isBot {
			driver = m.botScript(id, tank.Difficulty)
		} else {
			m.bots[id] = builtInBotSeat{}
		}
		if driver == nil {
			continue
		}
		input, err := driver.controls(g, &m.frame, id, inputs[id].Seq)
		if err != nil {
			if isBot {
				log.Printf("fixed-maze bot strategy %q failed: %s", tank.Difficulty, shortScriptMessage(err.Error()))
			} else {
				failures[id] = err
			}
		}
		inputs[id] = input
	}
	return failures
}
