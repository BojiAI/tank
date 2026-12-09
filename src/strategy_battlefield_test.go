package main

import (
	"fmt"
	"strings"
	"testing"

	"cel.dev/cel-go/cel"
)

// The predicates below use only syntax shared by the two public entry forms.
func battlefieldProbes(t *testing.T, condition string) [2]cel.Program {
	t.Helper()
	return trialPrograms(t,
		`{"fire":`+strings.NewReplacer("obs.", "observation.", "len(", "size(").Replace(condition)+`}`,
		"func probe(obs snapshot) decision {return decision{fire:"+condition+"}}\n---\narena.probe(observation)")
}

func TestStrategyBattlefieldTeamAndPickupStates(t *testing.T) {
	for _, mode := range []string{"ctf", "koth"} {
		t.Run(mode, func(t *testing.T) {
			// An ordinary shot remains in flight while its owner is waiting to respawn.
			for _, enemyShot := range []bool{false, true} {
				g := newGame(42)
				g.Rules.Mode, g.Rules.FriendlyFire = mode, false
				players := testPlayers(5)
				players[0].Team, players[1].Team, players[2].Team, players[3].Team, players[4].Team = 1, 1, 1, 2, 2
				if enemyShot {
					players[2].Team, players[3].Team = 2, 1
				}
				g.startMatch(players)
				g.buildNavigation()
				g.Phase = "playing"
				self, ally, shooter, opponent := g.Tanks[0], g.Tanks[1], g.Tanks[2], g.Tanks[4]
				self.X, self.Y = g.cellCenter(0)
				shooter.X, shooter.Y = g.cellCenter(g.Neighbors[0][0])
				shooter.SpawnProtected, shooter.Invulnerable = false, 0
				if !g.fire(shooter) || len(g.Bullets) != 1 {
					t.Fatal("missing projectile")
				}
				g.eliminateTank(shooter, 2)
				g.eliminateTank(g.Tanks[3], 3)
				g.grantPower(self, "rapid")
				g.grantPower(ally, "shield")
				g.grantPower(opponent, "cannon")
				shields := 1
				if enemyShot {
					shields = maxShieldCharges
				}
				for range shields {
					g.grantPower(self, "shield")
				}
				self.fireHeld = true
				condition := fmt.Sprintf(`obs.seatTeams[obs.bullets[0].owner]==%d && obs.seatTeams[7]==-1 &&
					obs.self.shieldCharges==%d && obs.self.powerTime>3 && obs.self.radius>0 &&
					obs.self.fireHeld && obs.self.ammoCapacity==%d && obs.self.seatBit==1 &&
					obs.allies[0].shieldCharges==1 && obs.allies[0].seatBit==2 && obs.allies[0].powerTime==0 &&
					obs.opponents[0].charges==3 && obs.opponents[0].machineRounds==0 && obs.opponents[0].powerTime>3 &&
					obs.opponents[0].seatBit==16 && obs.objectives.hold==0 && obs.objectives.showdown==0 &&
					!obs.objectives.survival.active`, shooter.Team, shields, capacity(self))
				var frame strategyFrame
				for _, p := range battlefieldProbes(t, condition) {
					input, err := newStrategyDriver(p).controls(g, &frame, self.ID, 1)
					if err != nil || !input.Fire {
						t.Fatal(mode, enemyShot, err, input)
					}
				}
				old := frame.observation(g, self)
				g.Tanks[2] = nil
				g.Tick++
				if newTeams := frame.observation(g, self)["seatTeams"].([maxTanks]int); newTeams[2] != -1 || old["seatTeams"].([maxTanks]int)[2] != shooter.Team {
					t.Fatal("old seat assignment aliased next tick")
				}
			}
		})
	}
}

func TestStrategyBattlefieldHillAndShowdown(t *testing.T) {
	g := newGame(42)
	g.Rules.Mode = "koth"
	players := testPlayers(2)
	g.startMatch(players)
	g.Phase = "playing"
	self := g.Tanks[0]
	self.Invulnerable, self.X, self.Y = 0, g.Objectives.HillX, g.Objectives.HillY
	g.Tanks[1].X, g.Tanks[1].Y = g.cellCenter(0)
	g.stepObjectives(.25, players)
	var frame strategyFrame
	old := frame.observation(g, self)
	g.beginSuddenDeath(players, false)
	g.Tick++
	current := frame.observation(g, self)
	for _, sample := range []struct {
		obs       map[string]any
		condition string
	}{
		{old, "obs.objectives.hold==0.25 && obs.objectives.showdown==0 && !obs.objectives.suddenDeath"},
		{current, "obs.objectives.hold==0 && obs.objectives.showdown==1 && obs.objectives.suddenDeath"},
	} {
		for _, program := range battlefieldProbes(t, sample.condition) {
			in, _, err := evaluateScript(program, sample.obs, nil, &strategyArena{})
			if err != nil || !in.Fire {
				t.Fatal(sample.condition, in, err)
			}
		}
	}
}

func TestStrategyBattlefieldSurvivalLifecycle(t *testing.T) {
	g := newGame(42)
	g.Rules.Mode, g.Rules.ScoreTarget = "survival", 10
	players := testPlayers(1)
	players[0].Team = 1
	g.startMatch(players)
	for g.survivalState().Wave < 5 {
		g.nextSurvivalWave(players)
	}
	g.Phase = "playing"
	self := g.Tanks[0]
	var frame strategyFrame
	probes := battlefieldProbes(t, `obs.objectives.survival.active && obs.objectives.survival.status=="wave" &&
		obs.objectives.survival.wave==5 && obs.objectives.survival.waveTarget==10 &&
		obs.objectives.survival.enemiesRemaining==4 && obs.objectives.survival.boss &&
		obs.objectives.survival.breakTime==0 && obs.objectives.survival.wavesCleared==0 &&
		obs.opponents[0].survivalEnemy && obs.opponents[0].survivalBoss && !obs.self.survivalEnemy &&
		obs.opponents[0].spawnProtected && obs.seatTeams[obs.opponents[0].id]==2`)
	for _, p := range probes {
		in, err := newStrategyDriver(p).controls(g, &frame, self.ID, 1)
		if err != nil || !in.Fire {
			t.Fatal(in, err)
		}
	}
	observe := func() map[string]any {
		return frame.observation(g, self)["objectives"].(map[string]any)["survival"].(map[string]any)
	}
	wave := observe()
	for _, tank := range g.Tanks {
		if tank != nil && tank.SurvivalEnemy {
			g.eliminateTank(tank, 0)
		}
	}
	g.stepSurvival(players)
	g.Tick++
	brk := observe()
	if brk["active"] != true || brk["status"] != "break" || brk["breakTime"] != survivalBreakSeconds || brk["wavesCleared"] != 1 ||
		wave["status"] != "wave" || wave["enemiesRemaining"] != 4 {
		t.Fatal(wave, brk)
	}
	for _, p := range probes {
		in, err := newStrategyDriver(p).controls(g, &frame, self.ID, 1)
		if err != nil || in.Fire || !in.FireSuppressed {
			t.Fatal("strategy acted during a wave break", in, err)
		}
	}
	g.endSurvival(players, true)
	g.Tick++
	end := observe()
	if end["active"] != false || end["status"] != "won" || end["wavesCleared"] != 1 {
		t.Fatal(end)
	}
}

func TestStrategyBattlefieldPreviewAndTrialDefaults(t *testing.T) {
	condition := `!obs.objectives.survival.active && obs.objectives.survival.status=="" &&
		obs.seatTeams[obs.self.id]>=0 && obs.seatTeams[7]==-1 &&
		obs.self.shieldCharges>=0 && obs.self.powerTime>=0 && obs.self.ammoCapacity>0`
	source := "func probe(obs snapshot) decision {return decision{fire:" + condition + "}}\n---\narena.probe(observation)"
	preview, err := previewEliminationStrategy(t.Context(), source)
	if err != nil {
		t.Fatal(err)
	}
	for _, scene := range preview.Scenarios {
		if scene.Error != "" || scene.Controls["fire"] != true {
			t.Fatal(scene)
		}
	}
	var calls [2]int
	programs := battlefieldProbes(t, condition)
	for i, p := range programs {
		programs[i] = observeTrialTurn{p, func(obs map[string]any) {
			teams := obs["seatTeams"].([maxTanks]int)
			if teams[0] != 0 || teams[1] != 0 || teams[7] != -1 {
				t.Fatal(teams)
			}
			calls[i]++
		}}
	}
	result, err := runEliminationTrial(t.Context(), 23, trialRules(), programs)
	if err != nil || calls[0] == 0 || calls[1] == 0 {
		t.Fatal(result, err, calls)
	}
	for _, leg := range result.Runs {
		if leg.Reason == "script_error" {
			t.Fatal(leg)
		}
	}
}

func TestStrategyBattlefieldRulesAndRespawn(t *testing.T) {
	for _, mode := range []string{"ctf", "koth"} {
		t.Run(mode, func(t *testing.T) {
			g := newGame(42)
			g.Rules.Mode, g.Rules.TeamMode = mode, "teams"
			g.Rules.TimeLimit, g.Rules.RespawnSeconds = 180, 5
			g.Rules.PickupRate, g.Rules.Weapons = "off", []string{"shield", "rapid", "ghost"}
			if err := validateRules(g.Rules); err != nil {
				t.Fatal(err)
			}
			players := testPlayers(2)
			players[0].Team, players[1].Team = 1, 2
			g.startMatch(players)
			g.Phase = "playing"
			var frame strategyFrame
			observe := func() map[string]any { return frame.observation(g, g.Tanks[0]) }
			initial := observe()
			rules := `obs.rules.teamMode=="teams" && obs.rules.timeLimit==180 && obs.rules.respawnSeconds==5 &&
				obs.rules.pickupRate=="off" && len(obs.rules.weapons)==3 && obs.rules.weapons[0]=="shield" &&
				obs.rules.weapons[1]=="rapid" && obs.rules.weapons[2]=="ghost"`
			verify := func(obs map[string]any, term string) {
				t.Helper()
				for _, p := range battlefieldProbes(t, term) {
					input, _, err := evaluateScript(p, obs, nil, &strategyArena{})
					if err != nil || !input.Fire {
						t.Fatalf("%s: %+v %v", term, input, err)
					}
				}
			}
			// Rules are known even when no pickup has ever spawned.
			verify(initial, rules+` && len(obs.respawnIn)==8 && obs.respawnIn[0]==0 && obs.respawnIn[1]==0 && obs.respawnIn[7]==0`)
			withStrings := compileFunctionFixture(t, `func echo(x string) string {return x}
				func selectKind(obs snapshot) string {return echo(obs.rules.weapons[1])}
				---
				{"fire":arena.echo(observation.rules.weapons[0])=="shield" && arena.selectKind(observation)=="rapid"}`)
			if in, _, err := evaluateScript(withStrings, initial, nil, &strategyArena{}); err != nil || !in.Fire {
				t.Fatal(in, err)
			}

			g.eliminateTank(g.Tanks[1], 0)
			g.Tick++
			afterDeath := observe()
			g.respawnPlayers(.75, players)
			g.Tick++
			waiting := observe()
			verify(afterDeath, rules+" && obs.respawnIn[1]==5")
			verify(waiting, rules+" && obs.respawnIn[1]==4.25")
			verify(initial, rules+" && obs.respawnIn[1]==0")
			g.respawnPlayers(4.25, players)
			g.Tick++
			verify(observe(), rules+" && obs.respawnIn[1]==0")
			g.beginSuddenDeath(players, false)
			g.eliminateTank(g.Tanks[1], 0)
			g.Tick++
			verify(observe(), rules+" && obs.objectives.suddenDeath && obs.respawnIn[1]==0")

			// A later generation can reuse a rules slice without changing any old observation.
			g.Rules.Weapons[1] = "homing"
			g.Generation++
			verify(observe(), `obs.rules.weapons[1]=="homing"`)
			verify(waiting, rules+" && obs.respawnIn[1]==4.25")
			g.Rules.Weapons = nil
			g.Generation++
			empty := observe()
			verify(empty, "len(obs.rules.weapons)==0")
			for _, p := range battlefieldProbes(t, `obs.rules.weapons[0]=="rapid"`) {
				if _, _, err := evaluateScript(p, empty, nil, &strategyArena{}); err == nil {
					t.Fatal("indexed an empty pickup list")
				}
			}
		})
	}
}

func TestStrategyBattlefieldRulesWithoutRespawns(t *testing.T) {
	for _, mode := range []string{"elimination", "survival"} {
		g := newGame(42)
		g.Rules.Mode = mode
		players := testPlayers(2)
		if mode == "survival" {
			g.Rules.TeamMode = "teams"
			players[0].Team, players[1].Team = 1, 1
		}
		g.startMatch(players)
		g.Phase = "playing"
		g.eliminateTank(g.Tanks[1], 0)
		g.Tanks[1].RespawnTime = 7 // The ordinary objective timer is inactive in these modes.
		var frame strategyFrame
		obs := frame.observation(g, g.Tanks[0])
		defaults := defaultRules()
		condition := fmt.Sprintf(`obs.rules.pickupRate=="%s" && len(obs.rules.weapons)==%d && obs.rules.timeLimit==%d && obs.rules.respawnSeconds==%d && obs.respawnIn[1]==0`,
			defaults.PickupRate, len(defaults.Weapons), defaults.TimeLimit, defaults.RespawnSeconds)
		for _, p := range battlefieldProbes(t, condition) {
			in, _, err := evaluateScript(p, obs, nil, &strategyArena{})
			if err != nil || !in.Fire {
				t.Fatal(mode, in, err)
			}
		}
	}
}
