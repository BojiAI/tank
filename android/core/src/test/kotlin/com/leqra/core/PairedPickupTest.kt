package com.leqra.core

import kotlin.math.hypot
import org.junit.Assert.*
import org.junit.Test

class PairedPickupTest {
    @Test
    fun firstFixedPickupWaitsForConfiguredCombatTimeOnEveryStart() {
        val firstTicks =
            mapOf("superfast" to 60, "fast" to 120, "normal" to 240, "slow" to 420, "off" to 600)
        for ((rate, ticks) in firstTicks) {
            val rules = RoomRules.localDefaults("ctf").copy(pickupRate = rate, weapons = listOf("shield"))
            val arena = FixedArena(rules, "One", 0, botCount = 0, seed = 42)
            repeat(2) {
                assertTrue(rate, arena.snapshot.pickups.isEmpty())
                repeat(180) { arena.step(GameInput(), 1.0 / 60) }
                assertEquals("playing", arena.snapshot.phase)
                assertTrue(rate, arena.snapshot.pickups.isEmpty())
                repeat(ticks - 1) { arena.step(GameInput(), 1.0 / 60) }
                assertTrue(rate, arena.snapshot.pickups.isEmpty())
                arena.step(GameInput(), 1.0 / 60)
                assertEquals(
                    rate,
                    if (rate == "off") emptyList() else listOf("shield"),
                    arena.snapshot.pickups.map { it.type },
                )
                arena.restart()
            }
        }
    }

    @Test
    fun everyLivingSeparatedPilotGetsNearbyPickupsOnTheSameInterval() {
        val arena = PracticeArena(123, "One", 0, 0)
        arena.respawnsEnabled = false
        arena.configureLocal("Two", 1)
        arena.snapshot.tanks[1].apply {
            x = 10000.0
            y = -10000.0
        }
        repeat(74) { arena.step(GameInput(), 1.0 / 60) }
        assertTrue(arena.snapshot.pickups.isEmpty())
        repeat(76) { arena.step(GameInput(), 1.0 / 60) }
        for (pilot in arena.snapshot.tanks) assertEquals(
            3,
            arena.snapshot.pickups.count { hypot(it.x - pilot.x, it.y - pilot.y) < 5 * 84 },
        )
        arena.snapshot.pickups = emptyList()
        arena.snapshot.tanks[0].hp = 0
        repeat(150) { arena.step(GameInput(), 1.0 / 60) }
        assertEquals(3, arena.snapshot.pickups.size)
        assertTrue(arena.snapshot.pickups.all { hypot(it.x - 10000, it.y + 10000) < 5 * 84 })
    }

    @Test
    fun deadSeatsKeepTheirAnchoredPickupsAndContributeToTheGlobalBudget() {
        val arena = PracticeArena(123, "One", 0, 0)
        arena.respawnsEnabled = false
        arena.configureLocal("Two", 1)
        val dead =
            arena.snapshot.tanks[1].apply {
                x = 10000.0
                y = -10000.0
                hp = 0
            }
        arena.snapshot.pickups =
            (0..6).map {
                ArenaPickup(id = 200 + it, x = dead.x + it * 90, y = dead.y, type = "speed")
            } + ArenaPickup(id = 999, x = -100000.0, y = 100000.0, type = "shield")
        repeat(150) { arena.step(GameInput(), 1.0 / 60) }
        assertEquals(
            "All seven dead-seat anchors remain, while the living seat receives three",
            10,
            arena.snapshot.pickups.size,
        )
        assertFalse(arena.snapshot.pickups.any { it.id == 999 })
        assertTrue(arena.snapshot.pickups.filter { it.id in 200..206 }.all { it.life < 30 })
        assertEquals(
            3,
            arena.snapshot.pickups.count {
                hypot(it.x - arena.snapshot.tanks[0].x, it.y - arena.snapshot.tanks[0].y) < 5 * 84
            },
        )
    }
}
