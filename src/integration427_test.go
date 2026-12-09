package main

import "testing"

func TestIntegration427HugeSurvivalBossUsesExtendedPowerDuration(t *testing.T) {
	_, _, r := survivalRoom427(t, 1)
	g := r.Game
	g.Rules.MapSize = "huge"
	g.startMatch(r.Players)
	g.Phase = "playing"
	g.survivalState().Wave = 4
	g.nextSurvivalWave(r.Players)
	for _, tank := range g.Tanks {
		if tank == nil || !tank.SurvivalBoss {
			continue
		}
		if tank.Power != "homing" || tank.PowerTime != 15 || tank.Shield != 15 || tank.SpeedTime != 0 || tank.ShieldCharges != 1 || tank.SpeedStacks != 0 || tank.Difficulty != "normal" {
			t.Fatalf("Huge boss did not receive the extended power-up duration: %+v", tank)
		}
		return
	}
	t.Fatal("wave five has no Medium boss")
}

func TestIntegration427MachineBudgetPausesDuringBreakAndResetsOnRevival(t *testing.T) {
	_, _, r := survivalRoom427(t, 2)
	g := r.Game
	g.startMatch(r.Players)
	g.Phase = "playing"
	tank := g.Tanks[0]
	g.grantPower(tank, "rapid")
	tank.MachineRounds = 30
	clearSurvivalWave427(t, r)
	if g.survivalState().Status != "break" {
		t.Fatal("wave did not enter intermission")
	}
	g.weaponControl(tank, true, true)
	if g.fire(tank) {
		t.Fatal("machine gun fired during intermission")
	}
	g.step(1.9, [maxTanks]Input{{Fire: true, FirePressed: true}}, r.Players)
	if g.survivalState().Status != "break" || tank.MachineRounds != 30 || tank.Power != "rapid" || len(g.Bullets) != 0 {
		t.Fatal("intermission consumed machine ammunition or advanced weapons")
	}
	tank.Alive = false
	g.step(.1, [maxTanks]Input{}, r.Players)
	if !tank.Alive || tank.Power != "" || tank.MachineRounds != 0 || g.survivalState().Status != "wave" {
		t.Fatal("wave revival did not reset the machine gun budget")
	}
}

func TestIntegration427BossIndicatorClearsWhileOtherRaidersRemain(t *testing.T) {
	_, _, r := survivalRoom427(t, 1)
	g := r.Game
	g.startMatch(r.Players)
	g.Phase = "playing"
	g.survivalState().Wave = 4
	g.nextSurvivalWave(r.Players)
	var boss *Tank
	for _, tank := range g.Tanks {
		if tank != nil && tank.SurvivalBoss {
			boss = tank
			break
		}
	}
	if boss == nil || !g.survivalState().Boss {
		t.Fatal("boss wave missing its live boss indicator")
	}
	boss.Shield, boss.Invulnerable = 0, 0
	g.hurt(boss, &Bullet{Owner: 0})
	g.stepSurvival(r.Players)
	s := g.survivalState()
	if boss.Alive || s.Boss || s.EnemiesRemaining != 3 || s.Status != "wave" {
		t.Fatalf("dead boss still advertised or wave ended prematurely: %+v", s)
	}
}

func TestIntegration427EnemyReusingDepartedSeatCannotInheritScore(t *testing.T) {
	h, _, r := survivalRoom427(t, 2)
	g := r.Game
	g.startMatch(r.Players)
	g.Phase = "playing"
	g.Scores[1] = 4
	h.expirePlayer(r, 1)
	g.nextSurvivalWave(r.Players)
	if r.Players[1] != nil || g.Tanks[1] == nil || !g.Tanks[1].SurvivalEnemy || g.Scores[1] != 0 {
		t.Fatal("generated enemy inherited a departed squadmate's score or identity")
	}
}

func TestIntegration427SurvivorLeavingDuringBreakStillRevivesConnectedSquadmate(t *testing.T) {
	h, _, r := survivalRoom427(t, 2)
	g := r.Game
	g.startMatch(r.Players)
	g.Phase = "playing"
	g.Tanks[0].Alive = false
	clearSurvivalWave427(t, r)
	h.expirePlayer(r, 1)
	g.step(1.9, [maxTanks]Input{}, r.Players)
	if g.Phase != "playing" || g.survivalState().Status != "break" || g.Tanks[0].Alive {
		t.Fatal("last survivor leaving cancelled an already-earned squad revival")
	}
	g.step(.1, [maxTanks]Input{}, r.Players)
	if g.Phase != "countdown" || g.survivalState().Wave != 2 || g.survivalState().Status != "wave" || !g.Tanks[0].Alive {
		t.Fatal("connected squadmate did not revive for the next wave")
	}
}
