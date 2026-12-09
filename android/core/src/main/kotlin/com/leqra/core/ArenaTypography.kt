package com.leqra.core

import kotlin.math.max

object ArenaTypography {
    /** Screen-space size shared by tank identities and their death notices. */
    fun labelSize(zoom: Double, infinity: Boolean, fontScale: Double = 1.0): Double {
        val zoomedSize = ((if (infinity) 19 else 18) * zoom).coerceIn(18.0, 26.0)
        return max(18 * max(1.0, fontScale), zoomedSize)
    }
}

data class DeathNotice(val killer: String, val color: String) {
    val text: String
        get() = "Killed by $killer"

    companion object {
        fun from(tank: ArenaTank?): DeathNotice? =
            tank
                ?.takeIf { it.hp <= 0 && it.killedBy.isNotEmpty() }
                ?.let { DeathNotice(it.killedBy, it.killedByColor) }
    }
}
