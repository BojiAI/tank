package com.leqra.core

/** One resolved round for a human seat in an on-device simulation. */
data class LocalRoundResult(
    val pilot: Int,
    val result: String,
    val combat: LocalRoundCombat = LocalRoundCombat(),
)

data class LocalRoundCombat(
    val eliminations: Int = 0,
    val deaths: Int = 0,
    val selfDestructs: Int = 0,
    val teamKills: Int = 0,
)

internal class LocalCombatLedger {
    private val pilots = mutableMapOf<Int, LocalRoundCombat>()
    val hasCombat: Boolean
        get() = pilots.isNotEmpty()

    fun record(owner: Int, victim: Int, friendly: Boolean, primary: Int, secondary: Int?) {
        if (victim == primary || victim == secondary) {
            val combat = pilots[victim] ?: LocalRoundCombat()
            pilots[victim] =
                combat.copy(
                    deaths = combat.deaths + 1,
                    selfDestructs = combat.selfDestructs + if (owner == victim) 1 else 0,
                )
        }
        if (owner != victim && (owner == primary || owner == secondary)) {
            val combat = pilots[owner] ?: LocalRoundCombat()
            pilots[owner] =
                if (friendly) combat.copy(teamKills = combat.teamKills + 1)
                else combat.copy(eliminations = combat.eliminations + 1)
        }
    }

    fun settle(results: List<LocalRoundResult>): List<LocalRoundResult> = buildList {
        for (outcome in results)
            add(outcome.copy(combat = pilots.remove(outcome.pilot) ?: LocalRoundCombat()))
        for ((pilot, combat) in pilots.toSortedMap()) add(LocalRoundResult(pilot, "", combat))
        pilots.clear()
    }
}

internal fun terminalRounds(
    tanks: List<ArenaTank>,
    winner: Int,
    winningTeam: Int = 0,
    survivalStatus: String? = null,
): List<LocalRoundResult> =
    tanks
        .filter { !it.bot && !it.survivalEnemy }
        .map { pilot ->
            val result =
                when {
                    survivalStatus != null -> if (survivalStatus == "lost") "loss" else "win"
                    winner < 0 && winningTeam == 0 -> "draw"
                    pilot.id == winner || winningTeam > 0 && pilot.team == winningTeam -> "win"
                    else -> "loss"
                }
            LocalRoundResult(pilot.id, result)
        }

internal fun encounterRounds(
    kills: Set<Pair<Int, Int>>,
    primary: Int,
    secondary: Int?,
): List<LocalRoundResult> = buildList {
    fun record(id: Int, result: String) {
        if (id == primary || id == secondary) add(LocalRoundResult(id, result))
    }
    for ((attacker, victim) in kills) {
        if (attacker == victim) record(victim, "loss")
        else if ((victim to attacker) in kills) {
            if (attacker < victim) {
                record(attacker, "draw")
                record(victim, "draw")
            }
        } else {
            record(attacker, "win")
            record(victim, "loss")
        }
    }
}
