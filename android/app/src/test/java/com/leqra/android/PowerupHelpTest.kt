package com.leqra.android

import com.leqra.core.ArenaWorld
import com.leqra.core.RoomRules
import org.junit.Assert.*
import org.junit.Test

class PowerupHelpTest {
    @Test
    fun fixedMazeHelpFollowsSizeAndPickupRules() {
        for (mode in listOf("elimination", "ctf", "koth", "survival")) {
            val rules = RoomRules.modeDefaults(mode)
            for ((size, seconds) in
                listOf(
                    "compact" to 10,
                    "standard" to 10,
                    "large" to 10,
                    "huge" to 15,
                    "giant" to 15,
                    "ultrawide" to 15,
                )) {
                rules.mapSize = size
                assertEquals(seconds, PowerupHelp.duration(rules))
                assertTrue(PowerupHelp.description("laser", rules).contains("$seconds 秒"))
                assertTrue(PowerupHelp.description("cannon", rules).contains("外墙"))
            }
            rules.pickupRate = "off"
            assertTrue(PowerupHelp.summary(rules).contains("已关闭强化道具生成"))
            rules.pickupRate = "fast"
            rules.weapons = listOf("laser", "shield")
            assertTrue(PowerupHelp.summary(rules).contains("已启用 2 种强化道具"))
            rules.weapons = emptyList()
            assertTrue(PowerupHelp.summary(rules).contains("已关闭强化道具生成"))
        }
    }

    @Test
    fun infinityHelpNeverDescribesIgnoredFixedMazeRules() {
        val rules =
            RoomRules.modeDefaults("infinity").apply {
                pickupRate = "off"
                weapons = emptyList()
                mapSize = "compact"
            }
        assertTrue(PowerupHelp.summary(rules).contains("生成全部 10 种强化道具"))
        assertEquals(15, PowerupHelp.duration(rules))
        assertEquals(8, PowerupHelp.starDuration(rules))
        assertFalse(PowerupHelp.description("cannon", rules).contains("外墙"))
        assertFalse(PowerupHelp.description("starman", rules).contains("目标操作"))
        PowerupHelp.kinds.forEach {
            assertTrue(PowerupHelp.title(it).isNotBlank())
            assertTrue(PowerupHelp.description(it, rules).isNotBlank())
        }
        assertEquals("机枪", PowerupHelp.title("rapid"))
        assertEquals("霰弹枪", PowerupHelp.title("scatter"))
        assertEquals("追踪导弹", PowerupHelp.title("homing"))
    }

    @Test
    fun fixedStarmanDurationMatchesEachMapSize() {
        val rules = RoomRules()
        listOf(
                "compact" to 4,
                "standard" to 4,
                "large" to 5,
                "huge" to 6,
                "giant" to 7,
                "ultrawide" to 8,
            )
            .forEach { (size, seconds) ->
                rules.mapSize = size
                assertEquals(seconds, PowerupHelp.starDuration(rules))
                assertTrue(PowerupHelp.description("starman", rules).contains("$seconds 秒"))
            }
    }

    @Test
    fun grenadeControlInstructionsAreOnlyInTheSidebar() {
        val rules = RoomRules.modeDefaults("elimination").apply { mapSize = "standard" }
        val rulesDescription = PowerupHelp.description("grenade", rules)
        assertTrue(rulesDescription.contains("撞击或经过 10 秒时爆炸"))
        assertTrue(rulesDescription.contains("墙壁会挡住爆炸"))
        assertTrue(rulesDescription.contains("最多投掷 3 次，持续 10 秒"))
        assertFalse(rulesDescription.contains("开火"))

        val sidebarDescription =
            PowerupHelp.description("grenade", rules, includeGrenadeControls = true)
        assertTrue(sidebarDescription.startsWith(rulesDescription))
        assertTrue(sidebarDescription.contains("点按或按住开火投掷"))
        assertTrue(sidebarDescription.contains("再次按下开火可提前引爆"))
        assertTrue(sidebarDescription.contains("引爆后松开开火键，即可再次射击"))
    }

    @Test
    fun manualUsesTheActiveMazeAndListsDisabledWeapons() {
        val rules =
            RoomRules.modeDefaults("ctf").apply {
                mapSize = "compact"
                pickupRate = "fast"
                weapons = listOf("laser", "laser")
            }
        val world = ArenaWorld(cols = 16, rows = 14)
        val summary = PowerupHelp.summary(rules, world)
        assertTrue(summary.contains("已启用 1 种强化道具"))
        assertTrue(summary.contains("每隔 2–3.5 秒"))
        assertTrue(summary.contains("多数道具持续 15 秒"))
        assertTrue(summary.contains("无敌星持续 7 秒"))
        assertTrue(summary.contains("在 61 秒后消失"))
        assertTrue(
            PowerupHelp.description("laser", rules, world).contains("迷宫周长的两倍"),
        )
        assertFalse(PowerupHelp.description("laser", rules, world).startsWith("此房间已关闭"))
        assertTrue(PowerupHelp.description("homing", rules, world).startsWith("此房间已关闭"))
        assertTrue(
            PowerupHelp.description("laser", rules.copy(pickupRate = "off"), world)
                .startsWith("此房间已关闭"),
        )

        val infinity = rules.copy(infinity = true, pickupRate = "off")
        assertEquals(30, PowerupHelp.groundLifetime(infinity, world))
        assertTrue(PowerupHelp.description("laser", infinity, world).contains("36 个迷宫格"))
        assertTrue(PowerupHelp.description("homing", infinity, world).contains("18 个迷宫格"))
        assertFalse(PowerupHelp.description("homing", infinity, world).startsWith("此房间已关闭"))
    }
}
