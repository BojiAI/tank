package com.leqra.android

import com.leqra.core.RoomRules
import org.json.JSONObject

internal fun JSONObject.roomRosterMembers(): List<JSONObject> =
    optJSONArray("players")?.objects().orEmpty() + optJSONArray("spectators")?.objects().orEmpty()

internal fun JSONObject.canUseReadyAction(pilotID: Int?, publicSelected: Boolean): Boolean {
    if (pilotID == null) return false
    if (!optBoolean("infinityActive") && pilotID == optInt("host", -1)) {
        return optBoolean(if (publicSelected) "canStartPublicInfinity" else "canStart")
    }
    if (optJSONArray("players")?.objects()?.any { it.optInt("id") == pilotID } == true) return true
    return optBoolean("infinityActive") &&
        !optBoolean("infinityPublic") &&
        optJSONArray("spectators")?.objects()?.any { it.optInt("id") == pilotID } == true
}

internal fun JSONObject.fixedRoomHint(pilotID: Int?): String {
    val players = optJSONArray("players")?.objects().orEmpty()
    if (optLong("startCountdownMs") > 0)
        return if (pilotID == optInt("host", -1)) "点击可重置开局倒计时" else "全员已准备，即将开局"
    if (pilotID == optInt("host", -1)) {
        if (optBoolean("canStart")) return "可以开始对战"
        if (
            optString("startError").isEmpty() &&
                players.any {
                    it.optInt("id") != pilotID &&
                        it.optBoolean("connected") &&
                        !it.optBoolean("ready")
                }
        )
            return "等待参战玩家准备"
        return "请查看房间状态"
    }
    return if (players.firstOrNull { it.optInt("id") == pilotID }?.optBoolean("ready") == false)
        "准备好后请点「准备」"
    else "等待房主开始"
}

internal fun JSONObject.rosterStatus(member: JSONObject, pilotID: Int?): String? {
    val id = member.optInt("id")
    val watching = member.optBoolean("spectating")
    if (member.optBoolean("away")) return "对战中"
    if (!watching && member.optBoolean("connected")) {
        val prefix = if (id == optInt("host")) "房主，" else ""
        if (member.optString("nextScript") == "queued") return prefix + "下场脚本已就绪"
        if (member.optLong("autoReadyMs") > 0) return prefix + "即将自动准备"
    }
    if (id == optInt("host")) return if (watching) "房主，观战中" else "房主"
    if (watching) return "观战中"
    if (member.optString("kind") != "human" || id == pilotID) return null
    if (!member.optBoolean("connected")) return "重连中"
    if (
        optBoolean("infinityActive") ||
            !isNull("queue") ||
            !isNull("matchmaking") ||
            optString("awayMatch").isNotEmpty() ||
            optString("phase") !in setOf("lobby", "matchOver")
    )
        return null
    return if (member.optBoolean("ready")) "已准备 ✓" else "未准备"
}

internal data class RoomPilotAccess(
    val localSeat: Int,
    val bot: Boolean,
    val canRenameBot: Boolean,
    val canPaint: Boolean,
    val teamCount: Int,
    val canToggleSpectating: Boolean,
    val canRemove: Boolean,
)

internal fun roomPilotAccess(
    member: JSONObject,
    controller: Int?,
    host: Boolean,
    setupOpen: Boolean,
    matchmaking: Boolean,
    rules: RoomRules,
): RoomPilotAccess {
    val kind = member.optString("kind")
    val bot = kind == "bot" || member.optBoolean("bot")
    val id = member.optInt("id", -1)
    val spectating = member.optBoolean("spectating")
    val seat =
        when {
            controller == null || bot -> 0
            id == controller -> 1
            kind == "local" && member.optInt("owner", -1) == controller -> 2
            else -> 0
        }
    val canConfigure = host && setupOpen
    val teamCount =
        if (!canConfigure || spectating || rules.teamMode != "teams") 0
        else if (!rules.infinity && rules.mode == "survival") 1
        else if (!rules.infinity && rules.mode == "ctf") 2 else 4
    return RoomPilotAccess(
        localSeat = seat,
        bot = bot,
        canRenameBot = canConfigure && bot,
        canPaint = setupOpen && !spectating && rules.teamMode == "ffa" && (seat > 0 || host && bot),
        teamCount = teamCount,
        canToggleSpectating = seat > 0,
        canRemove = host && !matchmaking && seat != 1,
    )
}
