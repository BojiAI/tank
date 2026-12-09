package com.leqra.android

import com.leqra.core.ArenaSnapshot
import com.leqra.core.ArenaTank
import com.leqra.core.GamePalette
import com.leqra.core.RoomRules
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class RoundAnnouncementTest {
    @Test
    fun roundsShowCountdownBriefGoAndWrapUpAfterTheFinalProjectile() {
        val sequence = RoundAnnouncementSequence()
        val countdown = ArenaSnapshot(phase = "countdown", phaseTime = 2.1, round = 4)
        fun update(snapshot: ArenaSnapshot?, now: Long, holding: Boolean = false) =
            sequence.update(
                snapshot,
                RoomRules(),
                primaryID = 1,
                secondaryID = 2,
                finishingProjectile = holding,
                nowMillis = now,
            )

        assertEquals(
            RoundAnnouncement("回合 04", "3", "反弹、闪避，坚持到最后"),
            update(countdown, 0),
        )
        val playing = countdown.copy(phase = "playing")
        assertEquals(RoundAnnouncement("武器已启用", "开战", ""), update(playing, 100))
        assertEquals("开战", update(playing, 899)?.title)
        assertNull(update(playing, 900))

        val roundOver =
            playing.copy(
                phase = "roundOver",
                phaseTime = 1.1,
                winner = 2,
                tanks = listOf(ArenaTank(id = 2, name = "Wing", colorIndex = 5)),
            )
        assertNull(update(roundOver, 1000, holding = true))
        assertEquals(
            RoundAnnouncement(
                "",
                "Wing (P2) 获胜",
                "2 秒后进入新迷宫",
                GamePalette.colors[5],
                result = true,
            ),
            update(roundOver, 1100),
        )
        assertEquals("回合平局", update(roundOver.copy(winner = -1), 1200)?.title)
        assertNull(update(null, 1300))
        assertNull(update(playing, 1400))
    }
}
