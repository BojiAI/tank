package com.leqra.core

import org.junit.Assert.assertEquals
import org.junit.Test

class LocalRoundResultTest {
    @Test
    fun selfDestructionCountsAsOneDeathAndOnlyInTheSettledRound() {
        val ledger = LocalCombatLedger()
        ledger.record(1, 1, false, 1, 2)
        assertEquals(listOf(LocalRoundResult(1, "loss", LocalRoundCombat(deaths = 1, selfDestructs = 1))), ledger.settle(listOf(LocalRoundResult(1, "loss"))))
        assertEquals(emptyList<LocalRoundResult>(), ledger.settle(emptyList()))
    }

    @Test
    fun continuousEncountersCreditEachLocalSeatAndMergeOnlyMutualKills() {
        val rounds = encounterRounds(setOf(1 to 2, 2 to 1, 1 to 3, 4 to 2, 5 to 6), 1, 2)
        assertEquals(listOf(LocalRoundResult(1, "loss")), encounterRounds(setOf(1 to 1), 1, null))
        assertEquals(
            listOf(
                LocalRoundResult(1, "draw"),
                LocalRoundResult(2, "draw"),
                LocalRoundResult(1, "win"),
                LocalRoundResult(2, "loss"),
            ),
            rounds,
        )
    }

    @Test
    fun finiteRoundsScoreTheWinningSideAndCountSurvivalForTheSquad() {
        val tanks =
            listOf(
                ArenaTank(id = 1, team = 1),
                ArenaTank(id = 2, team = 2),
                ArenaTank(id = 3, bot = true, team = 2),
            )
        assertEquals(listOf("loss", "win"), terminalRounds(tanks, 3, 2).map { it.result })
        assertEquals(listOf("draw", "draw"), terminalRounds(tanks, -1).map { it.result })
        assertEquals(
            listOf("win", "win"),
            terminalRounds(tanks, -1, survivalStatus = "break").map { it.result },
        )
        assertEquals(
            listOf("loss", "loss"),
            terminalRounds(tanks, -1, survivalStatus = "lost").map { it.result },
        )
    }

    @Test
    fun eliminationReportsAClinchingRoundOnlyOnceAcrossMatchOver() {
        val arena = FixedArena(RoomRules(scoreTarget = 1), "Host", 0, botCount = 1, seed = 19)
        val results = mutableListOf<LocalRoundResult>()
        arena.onRounds = { results.addAll(it) }
        repeat(180) { arena.step(GameInput(), 1.0 / 60) }
        arena.combat.snapshot.tanks.single { it.bot }.hp = 0
        repeat(180) { arena.step(GameInput(), 1.0 / 60) }
        assertEquals("matchOver", arena.snapshot.phase)
        assertEquals(listOf(LocalRoundResult(1, "win")), results)
    }
}
