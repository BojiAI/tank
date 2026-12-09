package com.leqra.android

import com.leqra.core.ArenaFlag
import com.leqra.core.ArenaObjectives
import com.leqra.core.ArenaSurvival
import com.leqra.core.RoomRules
import org.junit.Assert.assertEquals
import org.junit.Test

class NativeObjectiveViewTest {
    @Test
    fun objectiveReadoutUsesTeamPaintAndShowsSuddenDeath() {
        val rules = RoomRules(teamColors = listOf(3, 5, 2, 0))
        val captureTheFlag =
            ArenaObjectives(
                mode = "ctf",
                flags =
                    listOf(
                        ArenaFlag(team = 1, home = false, carrier = 0),
                        ArenaFlag(team = 2, home = false),
                    ),
            )
        assertEquals(
            listOf(
                ObjectiveMessage("1 队，旗帜被夺", 3),
                ObjectiveMessage("2 队，旗帜掉落", 5),
            ),
            objectiveMessages(captureTheFlag, rules),
        )
        val hill = ArenaObjectives(mode = "koth", owner = -1, suddenDeath = true)
        assertEquals(
            listOf(
                ObjectiveMessage("据点已占领"),
                ObjectiveMessage("突然死亡", urgent = true),
            ),
            objectiveMessages(hill, rules),
        )
        assertEquals(
            listOf(ObjectiveMessage("第 5 波"), ObjectiveMessage("剩余 4 辆敌方坦克")),
            objectiveMessages(
                ArenaObjectives(
                    mode = "survival",
                    survival = ArenaSurvival(wave = 5, enemiesRemaining = 4),
                ),
                rules,
            ),
        )
    }
}
