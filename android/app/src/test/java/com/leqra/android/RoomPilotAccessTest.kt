package com.leqra.android

import com.leqra.core.RoomRules
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class RoomPilotAccessTest {
    @Test
    fun spectatingHostFollowsReadinessWhileSpectatingGuestWaits() {
        val room =
            JSONObject(
                """{"host":8,"phase":"lobby","players":[{"id":1,"kind":"human","connected":true,"ready":false}],
                "spectators":[{"id":8,"spectating":true},{"id":9,"spectating":true}],
                "canStart":false,"canStartPublicInfinity":true}"""
            )
        val agent = room.getJSONArray("players").getJSONObject(0)
        for (ready in listOf(false, true, false)) {
            agent.put("ready", ready)
            room.put("canStart", ready)
            assertEquals(ready, room.canUseReadyAction(8, false))
            assertTrue(room.canUseReadyAction(1, false))
            assertFalse(room.canUseReadyAction(9, false))
            assertEquals(if (ready) "可以开始对战" else "等待参战玩家准备", room.fixedRoomHint(8))
            assertEquals("等待房主开始", room.fixedRoomHint(9))
            assertEquals(if (ready) "已准备 ✓" else "未准备", room.rosterStatus(agent, 8))
            assertNull(room.rosterStatus(agent, 1))
        }
        room.put("startCountdownMs", 10000)
        assertEquals("点击可重置开局倒计时", room.fixedRoomHint(8))
        assertEquals("全员已准备，即将开局", room.fixedRoomHint(9))
        room.remove("startCountdownMs")
        room.put("startError", "至少需要两个阵营")
        assertEquals("请查看房间状态", room.fixedRoomHint(8))
        assertEquals(
            "房主，观战中",
            room.rosterStatus(room.getJSONArray("spectators").getJSONObject(0), 8),
        )
        room.put("phase", "playing")
        assertNull(room.rosterStatus(agent, 8))
        agent.put("nextScript", "queued")
        assertEquals("下场脚本已就绪", room.rosterStatus(agent, 8))
    }

    @Test
    fun rosterControlsFollowOwnershipBattleModeAndRoomPhase() {
        val remote = JSONObject().put("kind", "human").put("id", 3)
        val bot = JSONObject().put("kind", "bot").put("id", 4)
        val local = JSONObject().put("kind", "local").put("id", 5).put("owner", 1)
        fun controls(member: JSONObject, host: Boolean, editable: Boolean, rules: RoomRules) =
            roomPilotAccess(
                member,
                controller = 1,
                host = host,
                setupOpen = editable,
                matchmaking = false,
                rules = rules,
            )

        val ctf = RoomRules(mode = "ctf", teamMode = "teams")
        val hostRemote = controls(remote, true, true, ctf)
        assertEquals(2, hostRemote.teamCount)
        assertFalse(hostRemote.canToggleSpectating)
        assertFalse(hostRemote.canPaint)
        assertTrue(hostRemote.canRemove)
        assertEquals(1, controls(remote, true, true, ctf.copy(mode = "survival")).teamCount)
        assertEquals(0, controls(remote, false, true, ctf).teamCount)

        val ffa = RoomRules(teamMode = "ffa")
        val hostBot = controls(bot, true, true, ffa)
        assertTrue(hostBot.canRenameBot)
        assertTrue(hostBot.canPaint)
        assertFalse(controls(bot, true, false, ffa).canRenameBot)
        assertFalse(controls(bot, true, false, ffa).canPaint)
        assertFalse(controls(bot, false, true, ffa).canPaint)
        val localPilot = controls(local, true, true, ffa)
        assertEquals(2, localPilot.localSeat)
        assertTrue(localPilot.canToggleSpectating)
        assertTrue(localPilot.canPaint)
        assertFalse(controls(local.put("spectating", true), true, true, ffa).canPaint)
    }
}
