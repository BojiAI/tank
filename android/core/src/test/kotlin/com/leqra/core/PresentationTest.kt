package com.leqra.core

import kotlin.math.*
import org.junit.Assert.*
import org.junit.Test

class PresentationTest {
    private fun read(
        t: ArenaTank,
        state: ArenaSnapshot = ArenaSnapshot(tanks = listOf(t)),
        infinity: Boolean = false,
        paused: Boolean = false,
        online: Boolean = true,
    ) = PilotReadout(t, state, infinity, paused, online)

    @Test
    fun everyWeaponHasCorrectCapacityAndLaserUsesCharges() {
        for ((power, capacity) in
            listOf(
                "" to 5,
                "rapid" to 115,
                "scatter" to 12,
                "homing" to 3,
                "grenade" to 3,
                "laser" to 3,
                "cannon" to 3,
            )) {
            val t =
                ArenaTank(id = 1, powerTime = 5.0, power = power, charges = 3, machineRounds = 180)
            assertEquals(capacity, read(t).capacity)
            assertEquals(capacity, read(t).available)
        }
        val laser = read(ArenaTank(id = 1, powerTime = 4.01, power = "laser", charges = 2))
        assertEquals(2, laser.available)
        assertEquals("激光 ×2，5 秒", laser.weapon)
    }

    @Test
    fun ordinaryAmmoCountsTheCurrentLifeAndExcludesSpecialWeaponsAndOtherOwners() {
        val tank = ArenaTank(id = 1)
        val state =
            ArenaSnapshot(
                tanks = listOf(tank),
                bullets =
                    listOf(
                        ArenaBullet(id = 1, owner = 1),
                        ArenaBullet(id = 2, owner = 1, kind = "rapid"),
                        ArenaBullet(id = 3, owner = 1, spawnSerial = 2),
                        ArenaBullet(id = 4, owner = 2),
                    ),
                boostedBulletIds = listOf(2, 3),
            )
        val r = read(tank, state)
        assertEquals(4, r.available)
        assertEquals("可开火", r.readiness)
        assertEquals("普通炮弹", r.weapon)
    }

    @Test
    fun authoritativeAmmoSurvivesDelayedProjectileDisplay() {
        val r = read(ArenaTank(id = 1, ammoUsed = 5))
        assertEquals(0, r.available)
        assertEquals("等待弹药", r.readiness)
        assertEquals("等待", r.fireLabel)
    }

    @Test
    fun machineGunHasThreeSecondsOfFiringBudgetIndependentFromPickupTimer() {
        val t = ArenaTank(id = 1, powerTime = 15.0, power = "rapid", machineRounds = 180)
        assertEquals(3.0, read(t).firingSeconds!!, 0.0)
        assertEquals("机枪，剩余 15 秒", read(t).weapon)
        t.machineRounds = 114
        t.powerTime = 13.0
        assertEquals(1.9, read(t).firingSeconds!!, 0.0)
    }

    @Test
    fun starmanOverridesCooldownAmmoAndMachineGunBudget() {
        val t =
            ArenaTank(
                id = 1,
                cooldown = 1.0,
                cooldownTotal = 1.0,
                powerTime = 15.0,
                starmanTime = 3.1,
                power = "rapid",
                machineRounds = 12,
                ammoUsed = 115,
            )
        val r = read(t, infinity = true)
        assertTrue(r.unlimited)
        assertNull(r.firingSeconds)
        assertEquals("机枪，无限弹药", r.weapon)
        val ordinary = read(t.copy(power = "", ammoUsed = 5), infinity = true)
        assertFalse(ordinary.unlimited)
        assertEquals("等待弹药", ordinary.readiness)
        assertEquals(0, ordinary.available)
        assertEquals("无敌 4 秒", r.buffs)
        assertEquals("可开火", r.readiness)
        assertEquals(1.0, r.progress, 0.0)
    }

    @Test
    fun boostedGrenadeRetainsDetonationWithoutUsingAmmoSlot() {
        val t = ArenaTank(id = 1, powerTime = 15.0, power = "grenade", charges = 3)
        val state =
            ArenaSnapshot(
                tanks = listOf(t),
                bullets = listOf(ArenaBullet(id = 9, owner = 1, kind = "grenade", life = 7.24)),
                boostedBulletIds = listOf(9),
            )
        val r = read(t, state)
        assertEquals(3, r.available)
        assertEquals("手雷，7.2 秒", r.weapon)
        assertEquals("可以引爆", r.readiness)
        assertEquals("击毁", r.fireLabel)
        assertEquals("按住投掷，点按引爆", r.fireHint)
        t.power = ""
        assertEquals("点按引爆，按住开火", read(t, state).fireHint)
        assertEquals(
            "按住投掷",
            read(ArenaTank(id = 1, power = "grenade", charges = 3)).fireHint,
        )
    }

    @Test
    fun infinityReadsOffscreenGrenadeAndAmmoMetadata() {
        val t =
            ArenaTank(
                id = 1,
                grenadeLife = 4.5,
                power = "grenade",
                charges = 2,
                ammoUsed = 3,
                grenades = 1,
            )
        val ready = read(t, infinity = true)
        assertEquals(0, ready.available)
        assertEquals("可以引爆", ready.readiness)
        assertEquals("手雷，4.5 秒", ready.weapon)
        t.grenadeLife = 0.0
        assertEquals("等待弹药", read(t, infinity = true).readiness)
    }

    @Test
    fun cooldownUsesWeaponProgressAndWebRounding() {
        val t = ArenaTank(id = 1, cooldown = .17)
        val half = read(t)
        assertEquals(.5, half.progress, 1e-12)
        assertEquals("冷却 0.2 秒", half.readiness)
        t.cooldown = .25
        assertEquals("冷却 0.3 秒", read(t).readiness)
        t.cooldown = 0.0
        t.ghostTime = 5.0
        assertEquals("可开火", read(t).readiness)
        assertEquals("开火", read(t).fireLabel)
    }

    @Test
    fun cachedCooldownLabelsMatchThePreviousDecimalFormattingAtEveryBoundary() {
        val values = mutableListOf(.0001, 1.25, 12.34)
        for (tenths in 0..10) {
            val boundary = (tenths + .5) / 10
            values += listOf(Math.nextDown(boundary), boundary, Math.nextUp(boundary))
        }
        for (value in values) {
            val expected =
                String.format(
                    java.util.Locale.ROOT,
                    "%.1f",
                    max(.1, (value * 10).roundToInt() / 10.0),
                )
            val tank = ArenaTank(id = 1, cooldown = value, cooldownTotal = .34)
            for (infinity in listOf(false, true)) {
                val readout = read(tank, infinity = infinity)
                assertEquals("冷却 ${expected} 秒", readout.readiness)
                assertEquals("${expected}s", readout.fireLabel)
            }
        }
    }

    @Test
    fun spawnProtectionSuppressesFireAndLockWarning() {
        val r =
            read(
                ArenaTank(id = 1, spawnProtected = true, invulnerable = .5, locked = true),
                infinity = true,
            )
        assertEquals("出生保护", r.readiness)
        assertEquals("等待", r.fireLabel)
        assertEquals("等待开火", r.fireHint)
        assertEquals(0.0, r.progress, 0.0)
        assertFalse(r.locked)
    }

    @Test
    fun fixedMatchPhasesTakePriorityOverOldLife() {
        val dead = ArenaTank(id = 1, hp = 0, respawnTime = 1.0)
        for ((phase, text, label, progress) in
            listOf(
                listOf("countdown", "准备", "开火", 0.0),
                listOf("roundOver", "回合结束", "完成", 1.0),
                listOf("matchOver", "对战结束", "完成", 1.0),
            )) {
            val r = read(dead, ArenaSnapshot(tanks = listOf(dead), phase = phase as String))
            assertEquals(text, r.readiness)
            assertEquals(label, r.fireLabel)
            assertEquals(progress as Double, r.progress, 0.0)
            assertEquals("", r.weapon)
            assertEquals(0, r.available)
        }
    }

    @Test
    fun deathReadinessDistinguishesEliminationObjectivesAndSurvival() {
        val dead = ArenaTank(id = 1, hp = 0, respawnTime = 2.4)
        for ((mode, text) in
            listOf(
                "elimination" to "已出局",
                "ctf" to "2.4 秒后重生",
                "koth" to "2.4 秒后重生",
                "survival" to "下一波重返",
            )) {
            val r = read(dead, ArenaSnapshot(objectives = ArenaObjectives(mode = mode)))
            assertEquals(text, r.readiness)
            assertEquals("已出局", r.fireLabel)
        }
        assertEquals(
            "已出局",
            read(
                    dead,
                    ArenaSnapshot(objectives = ArenaObjectives(mode = "ctf", suddenDeath = true)),
                )
                .readiness,
        )
    }

    @Test
    fun survivalBreakHasOneStatusEvenWhenFallen() {
        val dead = ArenaTank(id = 1, hp = 0)
        val r =
            read(
                dead,
                ArenaSnapshot(
                    objectives =
                        ArenaObjectives(
                            mode = "survival",
                            survival = ArenaSurvival(wave = 2, breakTime = 1.2, status = "break"),
                        ),
                ),
            )
        assertEquals("下一波 2 秒", r.readiness)
        assertEquals("等待", r.fireLabel)
        assertEquals("下一波", r.fireHint)
    }

    @Test
    fun infinityPauseDistinguishesOnlineHeldRespawnAndOfflinePause() {
        val dead = ArenaTank(id = 1, hp = 0, respawnTime = .8)
        assertEquals(
            "暂停重生",
            read(dead, infinity = true, paused = true, online = true).readiness,
        )
        assertEquals(
            "0.8 秒后重生",
            read(dead, infinity = true, paused = true, online = false).readiness,
        )
        val r = read(ArenaTank(id = 1, locked = true), infinity = true, paused = true)
        assertEquals("已暂停", r.readiness)
        assertFalse(r.locked)
    }

    @Test
    fun buffsCompactExactlyLikeTheWeb() {
        val t = ArenaTank(id = 1, shield = 2.1, speedTime = 4.1, ghostTime = 1.1)
        assertEquals("护盾×1 高速×15 穿墙2", read(t).buffs)
        val stale = ArenaTank(id = 1, shieldCharges = 4)
        assertEquals("", read(stale).buffs)
        stale.shield = 2.0
        assertEquals("护盾×4 2 秒", read(stale).buffs)
    }

    @Test
    fun friendlyHomingLockHonorsTeamAndFriendlyFire() {
        val t = ArenaTank(id = 1, team = 1)
        val owner = ArenaTank(id = 2, team = 1)
        val state =
            ArenaSnapshot(
                tanks = listOf(t, owner),
                rules = RoomRules(friendlyFire = false),
                bullets =
                    listOf(ArenaBullet(id = 9, owner = 2, kind = "homing", target = 1, life = 2.0)),
            )
        assertFalse(read(t, state).locked)
        state.rules!!.friendlyFire = true
        assertTrue(read(t, state).locked)
        state.rules!!.friendlyFire = false
        owner.team = 2
        assertTrue(read(t, state).locked)
    }

    @Test
    fun combinedProjectileScanKeepsBoostedGrenadesMetadataAndHostileLocksIndependent() {
        val tank =
            ArenaTank(
                id = 1,
                team = 1,
                power = "grenade",
                charges = 2,
                ammoUsed = 1,
                grenades = 2,
                grenadeLife = 2.9,
            )
        val friend = ArenaTank(id = 2, team = 1)
        val bullets =
            listOf(
                ArenaBullet(id = 1000, owner = 1),
                ArenaBullet(id = 1001, owner = 1, kind = "grenade", life = 7.24),
                ArenaBullet(id = 1002, owner = 2, kind = "homing", target = 1),
                ArenaBullet(id = 1003, owner = 99, kind = "homing", target = 1),
                ArenaBullet(id = 1004, owner = 99, kind = "rapid", target = 1),
            )
        for (ordered in listOf(bullets, bullets.reversed())) {
            val state =
                ArenaSnapshot(
                    tanks = listOf(tank, friend),
                    bullets = ordered,
                    boostedBulletIds = listOf(1001),
                    rules = RoomRules(friendlyFire = false),
                )
            val fixed = read(tank, state)
            assertEquals(2, fixed.available)
            assertEquals("手雷，7.2 秒", fixed.weapon)
            assertEquals("可以引爆", fixed.readiness)
            assertTrue(fixed.locked)
            val infinity = read(tank, state, infinity = true)
            assertEquals(2, infinity.available)
            assertEquals("手雷，2.9 秒", infinity.weapon)
            assertEquals("可以引爆", infinity.readiness)
            assertTrue(infinity.locked)
        }
    }

    @Test
    fun winningSideIncludesTeamButNotFfaOrMissingPilots() {
        val team =
            ArenaSnapshot(
                tanks = listOf(ArenaTank(id = 1, team = 2), ArenaTank(id = 3, team = 2)),
                winner = 3,
            )
        assertEquals(true, team.isWinningSide(1))
        assertEquals(true, team.isWinningSide(3))
        team.tanks[0].team = 0
        assertEquals(false, team.isWinningSide(1))
        assertNull(team.isWinningSide(99))
        assertNull(team.copy(winner = -1).isWinningSide(1))
    }

    @Test
    fun independentP2PresentationPreservesPoseWhenControlsChangeBetweenTicks() {
        val world = ArenaWorld(8400.0, 8400.0, 100, 100)
        val a = PracticeArena(42, "P1", 0, 0, world = world)
        a.configureLocal("P2", 1)
        a.snapshot.tanks =
            listOf(
                ArenaTank(
                    id = 1,
                    x = 4000.0,
                    y = 4000.0,
                    speedTime = 100.0,
                    ghostTime = 100.0,
                    speedStacks = 5,
                ),
                ArenaTank(
                    id = 2,
                    x = 4200.0,
                    y = 4200.0,
                    speedTime = 100.0,
                    ghostTime = 100.0,
                    speedStacks = 5,
                ),
            )
        val forward = GameInput(forward = true)
        val before = a.presentationSnapshot(.5, GameInput(), forward).tanks.first { it.id == 2 }
        for (input in listOf(GameInput(), GameInput(reverse = true), GameInput(stickY = 1.0))) {
            val after = a.presentationSnapshot(.5, GameInput(), input).tanks.first { it.id == 2 }
            assertEquals(before.x, after.x, 1e-9)
            assertEquals(before.y, after.y, 1e-9)
            assertEquals(before.angle, after.angle, 1e-9)
        }
        assertEquals(4200.0, a.snapshot.tanks[1].x, 0.0)
        assertEquals(4000.0, a.snapshot.tanks[0].x, 0.0)
    }
}
