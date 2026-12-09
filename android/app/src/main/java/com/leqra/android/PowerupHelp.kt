package com.leqra.android

import com.leqra.core.ArenaWorld
import com.leqra.core.RoomRules
import kotlin.math.roundToInt

internal object PowerupHelp {
    val kinds =
        listOf(
            "cannon",
            "ghost",
            "laser",
            "homing",
            "grenade",
            "speed",
            "rapid",
            "scatter",
            "shield",
            "starman",
        )
    private val mapAreas =
        mapOf(
            "compact" to 49,
            "standard" to 72,
            "large" to 120,
            "huge" to 168,
            "giant" to 224,
            "ultrawide" to 336,
        )

    fun title(kind: String): String =
        when (kind) {
            "cannon" -> "加农炮"
            "ghost" -> "穿墙"
            "laser" -> "激光"
            "rapid" -> "机枪"
            "scatter" -> "霰弹枪"
            "homing" -> "追踪导弹"
            "grenade" -> "手雷"
            "speed" -> "高速"
            "shield" -> "护盾"
            "starman" -> "无敌星"
            else -> kind
        }

    private fun mapArea(rules: RoomRules, world: ArenaWorld?): Int =
        world?.let { it.cols * it.rows }?.takeIf { it > 0 } ?: mapAreas[rules.mapSize] ?: 72

    fun duration(rules: RoomRules, world: ArenaWorld? = null): Int =
        if (rules.infinity || mapArea(rules, world) >= 168) 15 else 10

    fun starDuration(rules: RoomRules, world: ArenaWorld? = null): Int {
        if (rules.infinity) return 8
        val area = mapArea(rules, world)
        return when {
            area >= 336 -> 8
            area >= 224 -> 7
            area >= 168 -> 6
            area >= 120 -> 5
            else -> 4
        }
    }

    fun groundLifetime(rules: RoomRules, world: ArenaWorld? = null): Int {
        if (rules.infinity) return 30
        val area = mapArea(rules, world)
        val cap = (area / 9.8).roundToInt()
        return maxOf(if (area <= 120) 30 else 0, cap * 8 / 3)
    }

    fun summary(rules: RoomRules, world: ArenaWorld? = null): String {
        val enabled = rules.weapons.distinct().count { it in kinds }
        val interval =
            when (rules.pickupRate) {
                "superfast" -> "1–2"
                "fast" -> "2–3.5"
                "slow" -> "7–10"
                else -> "4–6"
            }
        val spawning =
            when {
                rules.infinity ->
                    "无限模式会在活跃玩家附近生成全部 10 种强化道具。道具频率和类型设置适用于固定迷宫。"
                rules.pickupRate == "off" || enabled == 0 ->
                    "此规则已关闭强化道具生成。"
                else ->
                    "已启用 $enabled 种强化道具。未达数量上限时，每隔 $interval 秒生成新道具。"
            }
        val timing =
            "多数道具持续 ${duration(rules, world)} 秒，无敌星持续 ${starDuration(rules, world)} 秒。未拾取的道具在 ${groundLifetime(rules, world)} 秒后消失。"
        return "$spawning $timing 新武器会替换当前武器。护盾、高速、穿墙和无敌星可与武器同时生效。"
    }

    fun description(
        kind: String,
        rules: RoomRules,
        world: ArenaWorld? = null,
        includeGrenadeControls: Boolean = false,
    ): String {
        val duration = duration(rules, world)
        val effect =
            when (kind) {
                "rapid" ->
                    "按住开火可发射小口径反弹弹丸，$duration 秒内累计可开火 3 秒。射程为${if (rules.infinity) "18 个迷宫格" else "迷宫周长的四分之一"}。"
                "scatter" -> "每轮发射 3 颗可反弹的散弹，最多 5 轮，持续 $duration 秒。"
                "shield" ->
                    "每层抵挡一次伤害，最多 5 层，共用 $duration 秒计时。"
                "homing" ->
                    "可追踪视野内的对手并从墙壁反弹，最多 3 发，持续 $duration 秒。射程为${if (rules.infinity) "18 个迷宫格" else "迷宫周长的一半"}。"
                "grenade" -> {
                    val facts =
                        "自动追踪对手，撞击或经过 10 秒时爆炸，墙壁会挡住爆炸。最多投掷 3 次，持续 $duration 秒。"
                    if (includeGrenadeControls)
                        "$facts 点按或按住开火投掷。松开后再次按下开火可提前引爆。引爆后松开开火键，即可再次射击。"
                    else facts
                }
                "speed" ->
                    "每层提高 65% 移速和 25% 转向速度，最多 5 层，共用 $duration 秒计时。"
                "laser" ->
                    "瞬发光束可反弹并击中沿途所有可攻击的坦克，最多 3 发，持续 $duration 秒。射程为${if (rules.infinity) "36 个迷宫格" else "迷宫周长的两倍"}。"
                "cannon" ->
                    "炮弹可穿过内墙及所有可攻击的坦克，5.3 秒后消失。${if (rules.infinity) "" else "炮弹可在外墙反弹。 "}最多 3 发，持续 $duration 秒。"
                "ghost" ->
                    "$duration 秒内可穿过迷宫内墙。${if (rules.infinity) "" else " 外墙无法穿过。"}"
                "starman" ->
                    "${starDuration(rules, world)} 秒内无敌，可穿墙和撞毁敌方坦克，开火无需装填。特殊武器暂停计时且弹药无限，普通弹仍限五发同时在场。${if (rules.infinity) "" else " 生效期间无法进行夺旗、占点等目标操作。"}"
                else -> return ""
            }
        return if (!rules.infinity && (rules.pickupRate == "off" || kind !in rules.weapons))
            "此房间已关闭此道具。$effect"
        else effect
    }
}
