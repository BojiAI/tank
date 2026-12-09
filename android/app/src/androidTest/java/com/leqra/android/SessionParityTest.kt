package com.leqra.android

import android.content.Context
import android.content.ContextWrapper
import android.content.SharedPreferences
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.leqra.android.accounts.isolatedAccountContext
import com.leqra.android.network.NetworkEvent
import com.leqra.android.network.NetworkWelcome
import com.leqra.android.network.ProtocolJson
import com.leqra.core.*
import java.io.File
import java.util.UUID
import java.util.concurrent.TimeUnit
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class SessionParityTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val testWorld = ArenaWorld(8400.0, 8400.0, 100, 100)

    @Test
    fun fixedRoomWatchingPrimaryKeepsSecondaryControlsAndAudio() {
        val context = context()
        val session = main { GameSession(context) }
        try {
            main {
                val joined =
                    NetworkWelcome.parse(
                        JSONObject()
                            .put("id", 1)
                            .put("member", 10)
                            .put("spectating", true)
                            .put("localId", 2)
                            .put("localMember", 20),
                    )
                set(session, "online", true)
                set(session, "infinity", false)
                set(session.network, "connected", true)
                set(session.network, "welcome", joined)
                event(session, NetworkEvent.Welcome(joined))
                event(
                    session,
                    NetworkEvent.State(snapshot(1).apply { tanks = tanks.filter { it.id == 2 } }),
                )
                assertTrue(session.spectating)
                assertEquals(2, session.localID2)
                assertTrue(session.canControlSecondary)
                assertTrue(session.hasLocalPlayer)
                assertTrue(session.audioGameplayActive)
                val p1 = session.network.lastInputSequence
                val p2 = session.network.lastLocalInputSequence
                session.input2 = GameInput(fire = true)
                session.input2 = GameInput()
                assertEquals(
                    "P2 press and release are sent while P1 watches",
                    p2 + 2,
                    session.network.lastLocalInputSequence,
                )
                assertEquals(p1, session.network.lastInputSequence)
                session.input2 = GameInput(forward = true)
                session.frame(System.nanoTime())
                session.neutral()
                assertTrue(session.network.lastLocalInputSequence > p2 + 2)
                assertEquals(
                    "Spectating P1 never sends movement or neutral packets",
                    p1,
                    session.network.lastInputSequence,
                )
                val hud = NativeHudView(context)
                hud.update(session.snapshot, session.localID, session.localID2, false, false, true)
                assertTrue(hud.contentDescription.toString().contains("Secondary (P2)"))
                val view = com.leqra.android.render.NativeArenaView(context)
                try {
                    view.showControls = false
                    view.mouseInputEnabled = true
                    val mouse =
                        android.view.MotionEvent.obtain(
                            0,
                            0,
                            android.view.MotionEvent.ACTION_HOVER_MOVE,
                            80f,
                            80f,
                            0,
                        )
                    mouse.source = android.view.InputDevice.SOURCE_MOUSE
                    try {
                        assertTrue(view.onGenericMotionEvent(mouse))
                        assertTrue(view.hasMouseInput)
                    } finally {
                        mouse.recycle()
                    }
                } finally {
                    view.release()
                }
                set(session, "arenaActive", true)
                set(session.arenaNetwork, "welcome", joined)
                assertFalse(
                    "Infinity spectators cannot retain a playing P2",
                    session.canControlSecondary,
                )
                assertFalse(session.hasLocalPlayer)
                set(session.network, "welcome", welcome(local = true))
                set(session.arenaNetwork, "welcome", welcome(local = true))
                assertTrue(
                    "An active Infinity primary retains P2 controls",
                    session.canControlSecondary,
                )
                assertTrue(session.hasLocalPlayer)
            }
        } finally {
            main { session.release() }
            context.noBackupFilesDir.deleteRecursively()
        }
    }

    @Test
    fun publicInfinityRoomUpdatesKeepArenaModeUntilItEnds() {
        val context = context()
        val session = main { GameSession(context) }
        try {
            main {
                set(session, "online", true)
                set(session, "arenaActive", true)
                val arenaWelcome =
                    NetworkWelcome.parse(
                        JSONObject().put("id", 9).put("localId", 10).put("seed", 42),
                    )
                event(session, NetworkEvent.Welcome(arenaWelcome), arena = true)
                val room =
                    JSONObject()
                        .put("type", "room")
                        .put("code", "ROOM")
                        .put("phase", "lobby")
                        .put("infinityPublic", true)
                        .put("infinityActive", true)
                        .put("rules", GameSession.rulesJson(RoomRules.localDefaults("koth")))

                event(session, NetworkEvent.Packet(room))
                assertEquals("koth", session.mode)
                assertFalse(session.rules.infinity)
                assertEquals(Screen.PLAYING, session.screen)
                assertTrue(
                    "The retained room cannot put a running Infinity arena into fixed match mode",
                    session.infinity,
                )
                assertEquals(10, session.localID2)

                event(session, NetworkEvent.Packet(room.put("infinityActive", false)))
                assertEquals(Screen.READY, session.screen)
                assertFalse(
                    "Returning to the retained room restores its finite mode",
                    session.infinity,
                )
            }
        } finally {
            main { session.release() }
            context.noBackupFilesDir.deleteRecursively()
        }
    }

    @Test
    fun onlineModeAndRulesWaitForTheServerToAcceptThem() {
        val server = InstrumentationRegistry.getArguments().getString("server")
        assumeTrue("A disposable current Go backend is required", server != null)
        val context = context()
        installLivePlatformFixture(context, server!!)
        val suffix = UUID.randomUUID().toString().take(8)
        context
            .getSharedPreferences("leqra-settings", 0)
            .edit()
            .putString("server", server)
            .putString("callsign", "Rules $suffix")
            .putBoolean("autoPending0", false)
            .putBoolean("publicSelected", false)
            .commit()
        val session = main { GameSession(context) }
        val errors = mutableListOf<String>()
        try {
            main {
                session.notifyError = { errors += it }
                session.botCount = 4
                session.share()
            }
            eventually("Five pilots did not enter the Elimination room") {
                session.room?.optJSONArray("players")?.length() == 5 &&
                    session.mode == "elimination"
            }
            main {
                session.selectMode("survival")
                assertEquals("elimination", session.mode)
            }
            eventually("The server did not reject a five-tank Survival squad") {
                errors.any { it.contains("Survival supports up to four allied tanks") }
            }
            main {
                assertEquals("elimination", session.mode)
                assertEquals("elimination", session.rules.mode)
                session.selectMode("koth")
                assertEquals("elimination", session.mode)
            }
            eventually("The accepted King of the Hill mode did not update the lobby") {
                session.mode == "koth"
            }
            main {
                val previous = session.rules
                session.changeRules(previous.copy(scoreTarget = 17, friendlyFire = true))
                assertEquals(previous, session.rules)
            }
            eventually("The accepted rules did not update the lobby") {
                session.rules.scoreTarget == 17 && session.rules.friendlyFire
            }
        } finally {
            main {
                session.leave()
                session.release()
            }
            context.noBackupFilesDir.deleteRecursively()
        }
    }

    @Test
    fun eliminationOnlyEntryRestoresTheRememberedEliminationProfile() {
        val context = context()
        val prefs = context.getSharedPreferences("leqra-settings", 0)
        val ctf = ProtocolJson.rules(RoomRules.localDefaults("ctf"))
        val elimination = ProtocolJson.rules(RoomRules.localDefaults("elimination").copy(scoreTarget = 11))
        prefs.edit()
            .putString("mode", "ctf")
            .putString("rules", ctf.toString())
            .putString("modeProfiles", JSONObject().put("elimination", elimination).toString())
            .putBoolean("publicSelected", true)
            .putString("localBots", "[]")
            .commit()
        val session = main { GameSession(context) }
        try {
            main {
                assertFalse(session.publicSelected)
                assertEquals("elimination", session.mode)
                assertEquals(11, session.rules.scoreTarget)
                assertEquals(3, session.botCount)
                val profiles = JSONObject(prefs.getString("modeProfiles", "{}"))
                assertEquals("ctf", profiles.getJSONObject("ctf").getString("mode"))
            }
        } finally {
            main { session.release() }
            context.noBackupFilesDir.deleteRecursively()
        }
    }

    @Test
    fun publicInfinityLeavesPrivateRulesAndRosterIntact() {
        val context = context()
        var session = main { GameSession(context, extraGameModesEnabled = true) }
        try {
            main {
                assertTrue(session.publicSelected)
                assertEquals("elimination", session.mode)
                assertTrue(session.localBots.isEmpty())
                assertEquals(7319, session.maze?.seed)
                assertEquals(listOf(session.callsign), session.snapshot.tanks.map { it.name })
                assertEquals(listOf("cannon", "shield"), session.snapshot.pickups.map { it.type })
                session.togglePublic(false)
                assertEquals(listOf("Rust", "Vapor", "Ember"), session.localBots.map { it.name })
                session.selectMode("koth")
                session.changeRules(session.rules.copy(teamMode = "teams", scoreTarget = 18))
                session.botCount = 0
                repeat(3) { session.addLocalBot() }
                val bots = session.localBots.toList()
                assertEquals(listOf(2, 1, 2), bots.map { it.team })
                session.togglePublic(true)
                assertEquals("koth", session.mode)
                assertEquals(18, session.rules.scoreTarget)
                session.release()
                session = GameSession(context, extraGameModesEnabled = true)
                assertTrue(session.publicSelected)
                session.togglePublic(false)
                assertEquals("koth", session.mode)
                assertEquals(18, session.rules.scoreTarget)
                assertEquals(bots, session.localBots)
            }
        } finally {
            main { session.release() }
            context.noBackupFilesDir.deleteRecursively()
        }
    }

    @Test
    fun namedPresetsRestoreAPairedSquadWhileKeepingLegacyRulesPresets() {
        val context = context()
        val prefs = context.getSharedPreferences("leqra-settings", 0)
        prefs
            .edit()
            .putBoolean("publicSelected", false)
            .putString(
                "preset",
                GameSession.rulesJson(RoomRules.localDefaults("koth")).toString(),
            )
            .commit()
        var session = main { GameSession(context, extraGameModesEnabled = true) }
        try {
            main {
                assertEquals("Saved preset", session.presets.single().name)
                session.botCount = 2
                session.localSelected = true
                session.localColorIndex = 5
                session.selectMode("survival")
                session.changeRules(session.rules.copy(scoreTarget = 7))
                val guard = session.localBots.first()
                session.updateLocalBot(guard.id, name = "Veteran", difficulty = "hard")
                val squad = session.localBots.toList()
                assertTrue(session.savePreset("A-team"))
                session.selectMode("elimination")
                session.localSelected = false
                session.botCount = 7
                session.save()
                session.release()
                session = GameSession(context, extraGameModesEnabled = true)
                assertEquals(listOf("Saved preset", "A-team"), session.presets.map { it.name })
                assertTrue(session.loadPreset(session.presets.last()))
                assertEquals("survival", session.mode)
                assertEquals(7, session.rules.scoreTarget)
                assertEquals(squad, session.localBots)
                assertTrue(session.localSelected)
                assertEquals(5, session.localColorIndex)
                assertTrue(session.loadPreset(session.presets.first()))
                assertEquals("koth", session.mode)
                assertEquals(squad, session.localBots)
                assertTrue(session.localSelected)
            }
        } finally {
            main { session.release() }
            context.noBackupFilesDir.deleteRecursively()
        }
    }

    @Test
    fun incompatibleSurvivalChangesNeverDeleteTheRosterOrChangePublicSelection() {
        val context = context()
        context
            .getSharedPreferences("leqra-settings", 0)
            .edit()
            .putString("server", "http://127.0.0.1:1")
            .putString("callsign", "Audit Pilot")
            .putString("localCallsign", "Audit Wing")
            .putBoolean("autoPending0", false)
            .putBoolean("autoPending1", false)
            .putBoolean("publicSelected", false)
            .commit()
        var session = main { GameSession(context, extraGameModesEnabled = true) }
        try {
            main {
                session.localSelected = false
                session.selectMode("elimination")
                session.botCount = 6
                session.localBots.forEachIndexed { i, bot ->
                    session.updateLocalBot(
                        bot.id,
                        name = "Custom $i",
                        colorIndex = i + 1,
                        difficulty = if (i % 2 == 0) "hard" else "easy",
                        team = i % 2 + 1,
                    )
                }
                session.togglePublic(true)
                val roster = session.localBots.toList()
                val rules = session.rules.copy()
                session.selectMode("survival")
                assertEquals("elimination", session.mode)
                assertTrue(session.publicSelected)
                assertEquals(rules, session.rules)
                assertEquals(roster, session.localBots)
                assertTrue(session.configurationError?.contains("four squad tanks") == true)
                session.changeRules(RoomRules.localDefaults("survival"))
                assertEquals(rules, session.rules)
                assertEquals(roster, session.localBots)
                session.save()
                session.release()
                session = GameSession(context, extraGameModesEnabled = true)
                assertEquals(roster, session.localBots)
                assertTrue(session.publicSelected)
                session.selectMode("elimination")
                assertEquals(roster, session.localBots)
                assertFalse(session.publicSelected)
                session.botCount = 3
                session.selectMode("survival")
                val squad = session.localBots.toList()
                session.localSelected = true
                session.save()
                assertFalse(
                    "P2 cannot silently replace a configured squad bot",
                    session.localSelected,
                )
                assertEquals(squad, session.localBots)
                assertNotNull(session.configurationError)
                set(session, "online", true)
                session.localSelected = true
                session.save()
                assertTrue("Online P2 stays enabled until an actual Leave", session.localSelected)
                session.leave()
                assertFalse(
                    "Leave restores the earlier personal P2 preference",
                    session.localSelected,
                )
                assertEquals(squad, session.localBots)
                session.save()
                assertEquals(
                    "Saving after Leave cannot delete a squad bot",
                    squad,
                    session.localBots,
                )
                session.removeLocalBot(squad.last().id)
                session.localSelected = true
                assertTrue(session.localSelected)
                assertNull(session.configurationError)
                session.togglePublic(true)
                session.selectMode("infinity")
                assertFalse("Explicit room Infinity is local", session.publicSelected)
                session.togglePublic(true)
                session.changeRules(RoomRules.localDefaults("elimination"))
                assertFalse("Applying a local preset is local", session.publicSelected)
                session.save()
            }
        } finally {
            main { session.release() }
            context.noBackupFilesDir.deleteRecursively()
        }
    }

    @Test
    fun subphysicsFireEdgesRearmBothSeatsAndReachOnlineSequenceChronology() {
        for (finite in listOf(false, true)) for (power in
            listOf("rapid", "scatter", "homing", "grenade", "laser", "cannon")) {
            val context = context()
            val session = main { GameSession(context) }
            try {
                main {
                    val arena =
                        PracticeArena(
                            42,
                            "P1",
                            0,
                            0,
                            world = if (finite) ArenaWorld(10000.0, 10000.0, 120, 120) else null,
                        )
                    arena.configureLocal("P2", 1)
                    arena.snapshot.tanks.forEachIndexed { index, tank ->
                        tank.x = 42.0 + index * 24 * 84
                        tank.y = tank.x
                        tank.angle = 0.0
                        tank.invulnerable = 0.0
                        tank.spawnProtected = false
                        PracticeArena.applyPower(tank, power)
                        if (power == "rapid") tank.machineRounds = 1 else tank.charges = 1
                    }
                    set(session, "practice", arena)
                    set(session, "fixed", null)
                    set(session, "online", false)
                    set(session, "screen", Screen.PLAYING)
                    set(session, "infinity", !finite)
                    set(session, "localID", 1)
                    set(session, "localID2", 2)
                    set(session, "snapshot", arena.snapshot)
                    val clicks = mutableListOf<com.leqra.android.audio.AudioCue>()
                    session.muted = false
                    session.volume = .5f
                    session.emitAudioCue = { clicks += it }
                    session.input = GameInput(fire = true)
                    session.input2 = GameInput(fire = true)
                    arena.step(mapOf(1 to session.input, 2 to session.input2), 1.0 / 60)
                    assertTrue(arena.snapshot.tanks.all { it.power.isEmpty() })
                    for (seat in 0..1) {
                        if (seat == 0) {
                            session.input = GameInput()
                            session.input = GameInput(fire = true)
                            session.input = GameInput()
                        } else {
                            session.input2 = GameInput()
                            session.input2 = GameInput(fire = true)
                            session.input2 = GameInput()
                        }
                    }
                    arena.step(mapOf(1 to session.input, 2 to session.input2), 1.0 / 60)
                    if (power == "grenade") {
                        assertTrue(arena.snapshot.bullets.isEmpty())
                        session.input = GameInput(fire = true)
                        session.input = GameInput()
                        session.input2 = GameInput(fire = true)
                        session.input2 = GameInput()
                        arena.step(mapOf(1 to session.input, 2 to session.input2), 1.0 / 60)
                    }
                    for (id in 1..2) assertEquals(
                        "A captured $power repress fires one standard shot for P$id",
                        1,
                        arena.snapshot.bullets.count { it.owner == id && it.kind.isEmpty() },
                    )
                    repeat(8) { arena.step(GameInput(), 1.0 / 60) }
                    assertEquals(2, arena.snapshot.bullets.count { it.kind.isEmpty() })
                    assertTrue("Available ammo never generates a dry click", clicks.isEmpty())
                    session.input = GameInput(fire = true)
                    session.input2 = GameInput(fire = true)
                    session.neutral()
                    arena.step(GameInput(), 1.0 / 60)
                    assertEquals(
                        "Neutral discards queued taps",
                        2,
                        arena.snapshot.bullets.count { it.kind.isEmpty() },
                    )
                }
            } finally {
                main { session.release() }
                context.noBackupFilesDir.deleteRecursively()
            }
        }
        val context = context()
        val session = main { GameSession(context) }
        try {
            main {
                set(session, "online", true)
                set(session, "screen", Screen.PLAYING)
                set(session.network, "connected", true)
                event(session, NetworkEvent.Welcome(welcome(local = true)))
                event(
                    session,
                    NetworkEvent.State(
                        ArenaSnapshot(tanks = listOf(ArenaTank(id = 1), ArenaTank(id = 2))),
                    ),
                )
                val before = session.authoritativeSnapshot.tanks.map { it.copy() }
                val primary = session.network.lastInputSequence
                val secondary = session.network.lastLocalInputSequence
                session.input = GameInput(fire = true)
                session.input = GameInput()
                session.input2 = GameInput(fire = true)
                session.input2 = GameInput()
                assertEquals(primary + 2, session.network.lastInputSequence)
                assertEquals(secondary + 2, session.network.lastLocalInputSequence)
                assertEquals(before, session.authoritativeSnapshot.tanks)
            }
        } finally {
            main { session.release() }
            context.noBackupFilesDir.deleteRecursively()
        }
    }

    @Test
    fun emptyQuickPressesAnimateBothSeatsInEveryModeWithoutInventingShotsOrMutatingAuthority() {
        for (online in listOf(false, true)) for (finite in listOf(false, true)) {
            val context = context()
            val session = main { GameSession(context) }
            try {
                main {
                    val arena =
                        PracticeArena(
                            42,
                            "P1",
                            0,
                            0,
                            world = if (finite) ArenaWorld(10000.0, 10000.0, 120, 120) else null,
                        )
                    arena.configureLocal("P2", 1)
                    arena.snapshot.tanks[1].apply {
                        x = 9000.0
                        y = 9000.0
                    }
                    arena.snapshot.tanks.forEach {
                        it.invulnerable = 0.0
                        it.spawnProtected = false
                    }
                    for (id in 1..2) repeat(5) {
                        arena.snapshot.tanks[id - 1].cooldown = 0.0
                        arena.step(mapOf(id to GameInput(fire = true)), 1.0 / 60)
                    }
                    arena.snapshot.tanks.forEach {
                        it.cooldown = 0.0
                        it.cooldownTotal = 0.0
                        it.recoil = 0.0
                    }
                    assertTrue(arena.snapshot.tanks.all { it.ammoUsed == 5 && it.hp > 0 })
                    set(session, "online", online)
                    set(session, "screen", Screen.PLAYING)
                    set(session, "infinity", !finite)
                    set(session, "localID", 1)
                    set(session, "localID2", 2)
                    if (online) {
                        set(session.network, "connected", true)
                        event(session, NetworkEvent.Welcome(welcome(local = true)))
                        event(session, NetworkEvent.State(arena.snapshot))
                    } else {
                        set(session, "practice", arena)
                        set(session, "fixed", null)
                        set(session, "snapshot", arena.snapshot)
                    }
                    assertTrue(session.audioGameplayActive)
                    val before = session.authoritativeSnapshot.tanks.map { it.copy() }
                    val bullets = session.authoritativeSnapshot.bullets.map { it.copy() }
                    val clicks = mutableListOf<com.leqra.android.audio.AudioCue>()
                    session.muted = false
                    session.volume = .5f
                    session.emitAudioCue = { clicks += it }
                    session.input = GameInput(fire = true)
                    session.input = GameInput()
                    session.input2 = GameInput(fire = true)
                    session.input2 = GameInput()
                    val now = System.nanoTime()
                    session.frame(now)
                    assertTrue("P1 quick tap survives until draw", session.previewRecoil > .8)
                    assertTrue("P2 quick tap survives until draw", session.localPreviewRecoil > .8)
                    assertEquals(before, session.authoritativeSnapshot.tanks)
                    assertEquals(bullets, session.authoritativeSnapshot.bullets)
                    assertTrue(session.snapshot.tanks.all { it.recoil == 0.0 })
                    assertEquals(
                        listOf(
                            com.leqra.android.audio.AudioCue.DRY_FIRE,
                            com.leqra.android.audio.AudioCue.DRY_FIRE,
                        ),
                        clicks,
                    )
                    session.cancelFireFeedback()
                    session.muted = true
                    session.input = GameInput(fire = true)
                    session.input = GameInput()
                    assertEquals(2, clicks.size)
                    session.cancelFireFeedback()
                    session.muted = false
                    session.volume = 0f
                    session.input = GameInput(fire = true)
                    session.input = GameInput()
                    assertEquals(2, clicks.size)
                    session.cancelFireFeedback()
                    session.volume = .5f
                    session.authoritativeSnapshot.tanks.first().starmanTime = 1.0
                    session.input = GameInput(fire = true)
                    session.input = GameInput()
                    assertEquals(2, clicks.size)
                    session.cancelFireFeedback()
                    session.authoritativeSnapshot.tanks.first().starmanTime = 0.0
                    AmmoEpoch.refill(session.authoritativeSnapshot.tanks.first())
                    session.input = GameInput(fire = true)
                    session.input = GameInput()
                    assertEquals("Available ammo must use normal shot audio only", 2, clicks.size)
                    session.cancelFireFeedback()
                    session.fireFeedbackAllowed = { false }
                    session.input = GameInput(fire = true)
                    session.input = GameInput()
                    session.frame(System.nanoTime())
                    assertEquals(0.0, session.previewRecoil, 0.0)
                    assertEquals(2, clicks.size)
                    session.fireFeedbackAllowed = { true }
                    session.neutral()
                    assertEquals(0.0, session.localPreviewRecoil, 0.0)
                }
            } finally {
                main { session.release() }
                context.noBackupFilesDir.deleteRecursively()
            }
        }
    }

    @Test
    fun eitherAmmoEpochRefreshesHudImmediatelyWithoutWaitingForTheTenHzTicker() {
        val context = context()
        val session = main { GameSession(context) }
        try {
            main {
                val arena = PracticeArena(42, "P1", 0, 0, world = testWorld)
                arena.configureLocal("P2", 1)
                arena.snapshot.tanks.forEach {
                    it.invulnerable = 0.0
                    it.spawnProtected = false
                }
                set(session, "practice", arena)
                set(session, "fixed", null)
                set(session, "online", false)
                set(session, "screen", Screen.PLAYING)
                set(session, "localID", 1)
                set(session, "localID2", 2)
                var updates = 0
                session.changed = { updates++ }
                val start = System.nanoTime()
                session.frame(start)
                updates = 0
                session.frame(start + 1_000_000_000L / 120)
                assertEquals(0, updates)
                PracticeArena.applyPower(arena.snapshot.tanks.first(), "speed")
                session.frame(start + 2_000_000_000L / 120)
                assertEquals(1, updates)
                PracticeArena.applyPower(arena.snapshot.tanks[1], "shield")
                session.frame(start + 3_000_000_000L / 120)
                assertEquals(2, updates)
            }
        } finally {
            main { session.release() }
            context.noBackupFilesDir.deleteRecursively()
        }
    }

    @Test
    fun targetedOfflineInfinityNeedsAnOpponentWhenEveryRoamingTierIsOff() {
        val context = context()
        context
            .getSharedPreferences("leqra-settings", 0)
            .edit()
            .putString("server", "http://127.0.0.1:1")
            .putString("callsign", "Rate Pilot")
            .putBoolean("autoPending0", false)
            .putBoolean("publicSelected", false)
            .commit()
        val session = main { GameSession(context) }
        try {
            main {
                session.botCount = 0
                session.localSelected = false
                session.changeRules(
                    RoomRules.localDefaults("infinity")
                        .copy(
                            infinityTarget = 3,
                            infinityRandomBots = true,
                            infinityBotSpawnRates = emptyMap(),
                        ),
                )
                val errors = mutableListOf<String>()
                session.notifyError = { errors.add(it) }
                assertNotNull(session.localStartError)
                session.play()
                assertEquals(Screen.READY, session.screen)
                assertEquals(1, errors.size)
                session.botCount = 1
                assertNull(session.localStartError)
                session.play()
                assertEquals(Screen.PLAYING, session.screen)
            }
        } finally {
            main {
                session.leave()
                session.release()
            }
            context.noBackupFilesDir.deleteRecursively()
        }
    }

    @Test
    fun roomTierMapsPublishAndAcknowledgeExactRatesAndAllOffReadiness() {
        val server = InstrumentationRegistry.getArguments().getString("server")
        assumeTrue("A disposable current Go backend is required", server != null)
        val context = context()
        installLivePlatformFixture(context, server!!)
        context
            .getSharedPreferences("leqra-settings", 0)
            .edit()
            .putString("server", server)
            .putString("callsign", "rates-${UUID.randomUUID().toString().take(8)}")
            .putBoolean("autoPending0", false)
            .putBoolean("publicSelected", false)
            .commit()
        val session = main { GameSession(context) }
        val configured = mapOf("dumb" to 2.0 / 3, "normal" to 1.5, "godlike" to 4.0)
        try {
            main {
                session.botCount = 0
                session.localSelected = false
                session.changeRules(
                    RoomRules.localDefaults("infinity")
                        .copy(infinityRandomBots = true, infinityBotSpawnRates = configured),
                )
                session.share()
            }
            eventually("Per-tier room did not publish") {
                session.network.connected && session.room != null
            }
            main {
                assertEquals(
                    configured
                        .withDefault { 0.0 }
                        .let { r -> BotDifficulty.names.associateWith { r.getValue(it) } },
                    com.leqra.android.network.ProtocolJson.roomRules(
                            session.room!!.getJSONObject("rules"),
                        )
                        .roamingBotSpawnRates(),
                )
            }
            main {
                session.changeRules(
                    session.rules.copy(infinityTarget = 3, infinityBotSpawnRates = emptyMap()),
                )
            }
            eventually("All-Off target room still allowed a single-side start") {
                val room = session.room
                room != null &&
                    room.getJSONObject("rules").optInt("infinityTarget") == 3 &&
                    com.leqra.android.network.ProtocolJson.roomRules(room.getJSONObject("rules"))
                        .roamingBotSpawnRates()
                        .values
                        .all { it == 0.0 } &&
                    !room.optBoolean("canStart")
            }
            main {
                assertEquals(
                    "Add an opposing tank or enable a roaming bot spawn rate to play to a score target.",
                    session.room!!.optString("startError"),
                )
                session.command(
                    "add",
                    "kind" to "bot",
                    "name" to "Rate Bot",
                    "difficulty" to "hard",
                )
            }
            eventually("An authored opposing bot did not make the target room playable") {
                session.room?.optBoolean("canStart") == true
            }
        } finally {
            main {
                session.leave()
                session.release()
            }
            context.noBackupFilesDir.deleteRecursively()
        }
    }

    @Test
    fun onlineHostAddsRemovesAndRestoresIndependentSecondPilot() {
        val server = InstrumentationRegistry.getArguments().getString("server")
        assumeTrue("A disposable current Go backend is required", server != null)
        val context = context()
        val pilots = installLivePlatformFixture(context, server!!)
        val suffix = UUID.randomUUID().toString().take(8)
        val secondary = pilots[1].callsign
        context
            .getSharedPreferences("leqra-settings", 0)
            .edit()
            .putString("server", server)
            .putString("callsign", "One $suffix")
            .putString("localCallsign", secondary)
            .putBoolean("autoPending0", false)
            .putBoolean("autoPending1", false)
            .putBoolean("publicSelected", false)
            .putBoolean("localSelected", false)
            .commit()
        val session = main { GameSession(context) }
        try {
            main { session.share() }
            eventually("Room did not accept a second pilot") { session.canAddRoomLocalPilot }
            main {
                assertNotNull(session.store.platformPilot(session.server, 1))
                session.addRoomLocalPilot()
            }
            eventually("Separate P2 credential was not acknowledged") {
                session.roomLocalPilot?.optString("name") == secondary &&
                    session.store.platformPilot(session.server, 1)?.callsign == secondary
            }
            val key = main {
                val credential = session.store.platformPilot(session.server, 1)!!
                assertNotEquals(
                    session.store.platformPilot(session.server, 0)?.accountId,
                    credential.accountId,
                )
                assertFalse(
                    "Online roster changes should leave offline P2 preference alone",
                    session.localSelected,
                )
                val pilot = session.roomLocalPilot!!
                session.command(
                    "kick",
                    "target" to pilot.getInt("id"),
                    "member" to pilot.getLong("member"),
                )
                credential.accountId
            }
            eventually("P2 remove did not clear the roster seat") {
                session.roomLocalPilot == null && session.canAddRoomLocalPilot
            }
            main { session.addRoomLocalPilot() }
            eventually("Saved P2 account did not rejoin the roster") {
                session.roomLocalPilot?.optString("name") == secondary
            }
            main { assertEquals(key, session.store.platformPilot(session.server, 1)?.accountId) }
        } finally {
            main {
                session.leave()
                session.release()
            }
            context.noBackupFilesDir.deleteRecursively()
        }
    }

    @Test
    fun privateRoomJoinCarriesP2WhenHostingAndIgnoresP2WhenWatching() {
        val server = InstrumentationRegistry.getArguments().getString("server")
        assumeTrue("A disposable current Go backend is required", server != null)
        val playerContext = context()
        val pilots = installLivePlatformFixture(playerContext, server!!)
        val spectatorContext = context()
        installLivePlatformFixture(spectatorContext, server, group = 1, seats = 1)
        val suffix = UUID.randomUUID().toString().take(8)
        val firstRoom = "First $suffix"
        val secondRoom = "Second $suffix"
        val secondary = pilots[1].callsign
        playerContext
            .getSharedPreferences("leqra-settings", 0)
            .edit()
            .putString("server", server)
            .putString("callsign", "One $suffix")
            .putString("localCallsign", secondary)
            .putBoolean("autoPending0", false)
            .putBoolean("autoPending1", false)
            .putBoolean("publicSelected", false)
            .putBoolean("localSelected", true)
            .commit()
        spectatorContext
            .getSharedPreferences("leqra-settings", 0)
            .edit()
            .putString("server", server)
            .putString("callsign", "View $suffix")
            .putString("localCallsign", "Bot Reserved")
            .putBoolean("autoPending0", false)
            .putBoolean("autoPending1", false)
            .putBoolean("publicSelected", false)
            .putBoolean("localSelected", true)
            .commit()
        val player = main { GameSession(playerContext) }
        val spectator = main { GameSession(spectatorContext) }
        try {
            main { player.join(firstRoom) }
            eventually("P2 was not added after joining as host") {
                player.roomCode == firstRoom &&
                    player.roomLocalPilot?.optString("name") == secondary
            }
            val secondaryKey = main {
                val key = player.store.platformPilot(player.server, 1)!!.accountId
                assertNotEquals(player.store.platformPilot(player.server, 0)?.accountId, key)
                // The current online party, not the offline roster, determines who joins the next
                // room.
                player.localSelected = false
                player.join(secondRoom)
                key
            }
            eventually("P2 did not move to the next room with P1") {
                player.roomCode == secondRoom &&
                    player.roomLocalPilot?.optString("name") == secondary
            }
            main {
                assertEquals(secondaryKey, player.store.platformPilot(player.server, 1)?.accountId)
                spectator.join(secondRoom, spectator = true)
            }
            eventually("Spectating incorrectly required the configured P2 callsign") {
                spectator.roomCode == secondRoom && spectator.roomSpectating
            }
            main {
                assertNull(spectator.roomLocalPilot)
                assertNull(spectator.store.platformPilot(spectator.server, 1))
            }
        } finally {
            main {
                spectator.leave()
                spectator.release()
                player.leave()
                player.release()
            }
            playerContext.noBackupFilesDir.deleteRecursively()
            spectatorContext.noBackupFilesDir.deleteRecursively()
        }
    }

    @Test
    fun pairedRoomJoinRequestsAnAuthenticatedP2OnceAfterInitialLobby() {
        val context = context()
        val session = main { GameSession(context) }
        try {
            main {
                session.localCallsign = "Second pilot"
                set(session, "online", true)
                set(session, "pendingLocalJoin", true)
                set(session.network, "origin", session.server)
                val joined = NetworkWelcome.parse(JSONObject().put("id", 1).put("member", 20))
                set(session.network, "welcome", joined)
                event(session, NetworkEvent.Welcome(joined))
                val pilot = session.store.platformPilot(session.server, 1)!!
                val room =
                    NetworkEvent.Packet(
                        JSONObject()
                            .put("type", "room")
                            .put("phase", "lobby")
                            .put("code", "Test room")
                            .put("host", 1)
                            .put("players", JSONArray().put(JSONObject().put("id", 1)))
                    )
                event(session, room)
                assertFalse(field(session, "pendingLocalJoin") as Boolean)
                event(session, room)
                assertEquals(
                    pilot.accountId,
                    session.store.platformPilot(session.server, 1)?.accountId,
                )
            }
        } finally {
            main { session.release() }
            context.noBackupFilesDir.deleteRecursively()
        }
    }

    @Test
    fun unsharedRoomDropsTheStaleLobbyAndRestoresTheLocalRules() {
        val context = context()
        val session = main { GameSession(context) }
        try {
            main {
                for (publicArena in listOf(false, true)) {
                    session.selectMode("survival")
                    val joined = NetworkWelcome.parse(JSONObject().put("id", 1).put("member", 20))
                    set(session, "online", true)
                    set(session.network, "welcome", joined)
                    event(session, NetworkEvent.Welcome(joined))
                    event(
                        session,
                        NetworkEvent.Packet(
                            JSONObject()
                                .put("type", "room")
                                .put("phase", "lobby")
                                .put("code", "Test room")
                                .put("host", 2)
                                .put(
                                    "rules",
                                    GameSession.rulesJson(RoomRules.localDefaults("ctf")),
                                ),
                        ),
                    )
                    assertEquals("ctf", session.mode)
                    if (publicArena) {
                        set(session, "arenaActive", true)
                        set(session.arenaNetwork, "infinity", true)
                        event(
                            session,
                            NetworkEvent.Welcome(
                                NetworkWelcome.parse(
                                    JSONObject().put("id", 9).put("seed", 42).put("public", true),
                                ),
                            ),
                            arena = true,
                        )
                        assertEquals(Screen.PLAYING, session.screen)
                    }

                    var notice: String? = null
                    session.notifyError = { notice = it }
                    event(
                        session,
                        NetworkEvent.Packet(
                            JSONObject().put("type", "unshared").put("message", "Room unshared."),
                        ),
                    )
                    assertEquals("Room unshared.", notice)
                    assertFalse(session.online)
                    assertNull(session.roomCode)
                    assertEquals(Screen.READY, session.screen)
                    assertEquals("survival", session.mode)
                }
            }
        } finally {
            main { session.release() }
            context.noBackupFilesDir.deleteRecursively()
        }
    }

    @Test
    fun pausedResultOverlayFinishesOnlyTheProjectilePresentation() {
        val context = context()
        val session = main { GameSession(context) }
        try {
            main {
                set(session, "online", true)
                event(session, NetworkEvent.Welcome(welcome()))
                event(session, NetworkEvent.State(snapshot(0)))
                val flight =
                    ProjectileFlight(
                        17,
                        1,
                        0,
                        0.0,
                        .2,
                        listOf(
                            ProjectileFlightPoint(4200.0, 4200.0, 0.0),
                            ProjectileFlightPoint(4210.0, 4200.0, .2),
                        ),
                    )
                val victim =
                    ArenaTank(
                        id = 8,
                        name = "Target",
                        x = 4245.0,
                        y = 4200.0,
                        hp = 0,
                        spawnSerial = 2,
                    )
                val terminal =
                    snapshot(1)
                        .copy(
                            result = ArenaResult(id = 1, score = 1),
                            tanks = snapshot(1).tanks + victim,
                            effects =
                                listOf(
                                    ArenaEffect(id = 1, kind = "impact", flight = flight),
                                    ArenaEffect(
                                        id = 2,
                                        kind = "hit",
                                        tick = 1,
                                        contact =
                                            CombatContact(
                                                17,
                                                "cannon",
                                                .2,
                                                8,
                                                2,
                                                ContactTankState(4245.0, 4200.0, 0.0),
                                            ),
                                    ),
                                ),
                        )
                event(session, NetworkEvent.State(terminal))
                set(session, "paused", true)
                assertTrue(session.finishingProjectilePresentation)
                session.input = GameInput(forward = true, fire = true)
                val beforeSequence = session.network.lastInputSequence
                val start = System.nanoTime()
                var visible = false
                var contacted = false
                var exploded = false
                session.present = { image, _, _, _, _ ->
                    val shell = image.bullets.firstOrNull { it.id == 17 }
                    visible = visible || shell != null
                    if (shell?.x == 4210.0) {
                        assertEquals(1, image.tanks.first { it.id == 8 }.hp)
                        contacted = true
                        assertNull(image.result)
                    }
                    if (image.effects.any { it.id == 2 }) {
                        assertTrue(contacted)
                        assertEquals(0, image.tanks.first { it.id == 8 }.hp)
                        exploded = true
                    }
                }
                repeat(40) { session.frame(start + it * 1_000_000_000L / 120) }
                assertTrue(visible)
                assertTrue(contacted && exploded)
                assertFalse(session.finishingProjectilePresentation)
                assertEquals(4200.0, session.snapshot.tanks.first().x, 0.0)
                assertEquals(1, session.snapshot.result!!.score)
                assertEquals(beforeSequence, session.network.lastInputSequence)
                assertTrue(session.snapshot.bullets.isEmpty())
            }
        } finally {
            main { session.release() }
            context.noBackupFilesDir.deleteRecursively()
        }
    }

    @Test
    fun roomDemotionStopsInputAndPowerAudioBeforeTheArenaSocketIsReplaced() {
        val context = context()
        val session = main { GameSession(context) }
        try {
            main {
                val pilot = welcome()
                val viewer = NetworkWelcome.parse(JSONObject().put("id", 9).put("spectating", true))
                set(session, "online", true)
                set(session, "arenaActive", true)
                set(session.arenaNetwork, "welcome", pilot)
                set(session.arenaNetwork, "connected", true)
                event(session, NetworkEvent.Welcome(pilot), arena = true)
                val state = snapshot(1).apply { tanks[0].starmanTime = 5.0 }
                event(session, NetworkEvent.State(state), arena = true)
                assertTrue(session.audioGameplayActive)
                // Reliable control identity precedes its roster and arena invalidation.
                set(session.network, "welcome", viewer)
                event(session, NetworkEvent.Welcome(viewer))
                assertTrue(session.spectating)
                assertTrue("The watched scene still has ordinary audio", session.audioSceneActive)
                assertFalse(session.audioGameplayActive)
                session.input = GameInput(forward = true, fire = true)
                val sequence = session.arenaNetwork.lastInputSequence
                val start = System.nanoTime()
                repeat(12) { session.frame(start + it * 1_000_000_000L / 120) }
                assertEquals(
                    "The old actor receives no controls after its room role changes",
                    sequence,
                    session.arenaNetwork.lastInputSequence,
                )
            }
        } finally {
            main { session.release() }
            context.noBackupFilesDir.deleteRecursively()
        }
    }

    @Test
    fun onlySignedIndependentPlatformGrantsStartLocalGame() {
        val ctx = context()
        val session = main { GameSession(ctx) }
        try {
            main {
                session.store.savePlatformPilot(session.server, 0, null)
                session.store.prepareRegistration(session.server, 0)
                session.localSelected = true
                var missing = -1
                session.requireLogin = { missing = it }
                session.play()
                assertEquals(0, missing)
                assertEquals(Screen.READY, session.screen)
                installLocalPlatformFixture(session.store, session.server)
                val p1 = session.store.platformPilot(session.server, 0)!!
                assertThrows(IllegalArgumentException::class.java) {
                    session.store.savePlatformPilot(session.server, 1, p1)
                }
                val p2 = session.store.platformPilot(session.server, 1)!!
                session.store.savePlatformPilot(session.server, 1, null)
                session.play()
                assertEquals(1, missing)
                session.store.savePlatformPilot(session.server, 1, p2)
                session.play()
                assertEquals(Screen.PLAYING, session.screen)
                assertNotNull(session.localID2)
            }
        } finally {
            main { session.release() }
            ctx.noBackupFilesDir.deleteRecursively()
        }
    }

    private fun <T> main(block: () -> T): T {
        var result: Result<T>? = null
        instrumentation.runOnMainSync { result = runCatching(block) }
        return result!!.getOrThrow()
    }

    private fun context(): Context {
        val base = isolatedAccountContext()
        installLocalPlatformFixture(base, "https://leqra.com")
        val prefix = "session-parity-${UUID.randomUUID()}-"
        return object : ContextWrapper(base) {
            override fun getNoBackupFilesDir(): File = base.noBackupFilesDir

            override fun getSharedPreferences(name: String, mode: Int): SharedPreferences =
                super.getSharedPreferences(prefix + name, mode)
        }
    }

    private fun field(instance: Any, name: String): Any? =
        instance.javaClass.getDeclaredField(name).run {
            isAccessible = true
            get(instance)
        }

    private fun set(instance: Any, name: String, value: Any?) =
        instance.javaClass.getDeclaredField(name).run {
            isAccessible = true
            set(instance, value)
        }

    private fun event(session: GameSession, value: NetworkEvent, arena: Boolean = false) {
        GameSession::class
            .java
            .getDeclaredMethod(
                "networkEvent",
                NetworkEvent::class.java,
                Boolean::class.javaPrimitiveType,
            )
            .run {
                isAccessible = true
                invoke(session, value, arena)
            }
    }

    private fun eventually(
        message: String,
        diagnostic: (() -> String)? = null,
        condition: () -> Boolean,
    ) {
        val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(20)
        while (System.nanoTime() < deadline) {
            if (main(condition)) return
            Thread.sleep(30)
        }
        throw AssertionError(message + (diagnostic?.let { ": " + main(it) } ?: ""))
    }

    private fun welcome(local: Boolean = false) =
        NetworkWelcome.parse(
            JSONObject().put("id", 1).put("member", 10).apply {
                if (local) put("localId", 2).put("localMember", 20)
            },
        )

    private fun snapshot(tick: Long) =
        ArenaSnapshot(
            tick = tick,
            generation = 1,
            world = testWorld,
            tanks =
                listOf(
                    ArenaTank(id = 1, name = "Primary", x = 4200.0, y = 4200.0, spawnSerial = 1),
                    ArenaTank(id = 2, name = "Secondary", x = 4700.0, y = 4200.0, spawnSerial = 1),
                ),
        )

    @Test
    fun serverSnapshotsNeverAddHudRefreshesBetweenDisplayCadenceUpdates() {
        val context = context()
        val session = main { GameSession(context) }
        try {
            main {
                val updates = mutableListOf<Boolean>()
                session.changed = { updates.add(it) }
                event(session, NetworkEvent.Welcome(welcome()))
                set(session, "online", true)
                event(session, NetworkEvent.State(snapshot(0)))
                updates.clear()
                repeat(120) { event(session, NetworkEvent.State(snapshot((it + 1).toLong()))) }
                assertTrue(
                    "Server snapshots must not trigger per-packet hierarchy updates",
                    updates.isEmpty(),
                )
                val base = System.nanoTime()
                var presents = 0
                session.present = { _, _, _, _, _ -> presents++ }
                repeat(121) { session.frame(base + it * 1_000_000_000L / 120) }
                assertEquals(121, presents)
                assertTrue("HUD cadence should remain10Hz: ${updates.size}", updates.size in 9..10)
                assertTrue(updates.none { it })
            }
        } finally {
            main { session.release() }
            context.noBackupFilesDir.deleteRecursively()
        }
    }

    @Test
    fun reconnectAndIdentityUpdatesPreserveAnExplicitPause() {
        val context = context()
        val session = main { GameSession(context) }
        val publicWelcome = NetworkWelcome.parse(JSONObject().put("id", 1).put("public", true))
        try {
            main {
                event(session, NetworkEvent.Welcome(publicWelcome))
                assertEquals(Screen.PLAYING, session.screen)
                assertFalse(session.paused)
                session.pause(true)
                event(session, NetworkEvent.Welcome(publicWelcome))
                assertTrue("Same-socket identity updates must keep the menu paused", session.paused)
                set(session, "timelineConnection", -1L)
                event(session, NetworkEvent.Reconnecting(1))
                event(session, NetworkEvent.Welcome(publicWelcome))
                assertEquals(Screen.PLAYING, session.screen)
                assertTrue("A reconnect must preserve an explicit pause", session.paused)
                session.pause(false)
                event(session, NetworkEvent.Welcome(publicWelcome))
                assertFalse("An active game should remain active", session.paused)
            }
        } finally {
            main { session.release() }
            context.noBackupFilesDir.deleteRecursively()
        }
    }

    @Test
    fun sameSocketP2WelcomeKeepsPrimaryPredictionAndImmediatelyPredictsP2() {
        val context = context()
        val session = main { GameSession(context) }
        try {
            main {
                event(session, NetworkEvent.Welcome(welcome()))
                set(session, "online", true)
                event(session, NetworkEvent.State(snapshot(0)))
                session.input = GameInput(forward = true)
                val base = System.nanoTime()
                repeat(6) { session.frame(base + it * 1_000_000_000L / 60) }
                val timeline = field(session, "timeline")!!
                val primary = field(timeline, "primary")!!
                val history = (field(primary, "frames") as Collection<*>).size
                val sequence = field(primary, "sequence") as Long
                val position = session.snapshot.tanks.first { it.id == 1 }.x
                assertTrue(history > 0)
                event(session, NetworkEvent.Welcome(welcome(local = true)))
                assertSame(timeline, field(session, "timeline"))
                assertEquals(history, (field(primary, "frames") as Collection<*>).size)
                assertEquals(sequence, field(primary, "sequence"))
                assertEquals(Screen.PLAYING, session.screen)
                session.input2 = GameInput(reverse = true)
                session.frame(base + 6 * 1_000_000_000L / 60)
                assertTrue(session.snapshot.tanks.first { it.id == 1 }.x > position)
                assertTrue(
                    "P2 must be predicted rather than delayed like a remote tank",
                    session.snapshot.tanks.first { it.id == 2 }.x < 4700,
                )
            }
        } finally {
            main { session.release() }
            context.noBackupFilesDir.deleteRecursively()
        }
    }

    @Test
    fun customRosterAndPaintPersistAndPublishExactlyTheOfflineIdentities() {
        val server = InstrumentationRegistry.getArguments().getString("server")
        assumeTrue("Local server argument was not supplied", server != null)
        val context = context()
        val pilots = installLivePlatformFixture(context, server!!)
        var session: GameSession? = null
        val tag = (System.nanoTime() % 1_000_000_000).toString()
        data class Identity(val bot: Boolean, val color: Int, val team: Int, val difficulty: String)
        var expected = emptyMap<String, Identity>()
        try {
            main {
                session = GameSession(context)
                session!!.setServer(server!!)
                session!!.callsign = pilots[0].callsign
                session!!.localCallsign = pilots[1].callsign
                session!!.localSelected = true
                session!!.togglePublic(false)
                session!!.selectMode("koth")
                session!!.changeRules(
                    session!!.rules.copy(teamMode = "teams", teamColors = listOf(4, 5, 6, 7)),
                )
                session!!.localTeam = 3
                session!!.secondLocalTeam = 4
                session!!.botCount = 2
                val bots = session!!.localBots.toList()
                session!!.updateLocalBot(
                    bots[0].id,
                    "A$tag",
                    colorIndex = 3,
                    difficulty = "hard",
                    team = 1,
                )
                session!!.updateLocalBot(
                    bots[1].id,
                    "B$tag",
                    colorIndex = 7,
                    difficulty = "godlike",
                    team = 2,
                )
                val saved = session!!.localBots.toList()
                session!!.save()
                session!!.release()
                session = GameSession(context, extraGameModesEnabled = true)
                assertEquals(saved, session!!.localBots)
                assertEquals(3, session!!.localTeam)
                assertEquals(4, session!!.secondLocalTeam)
                session!!.play()
                session!!.frame(System.nanoTime())
                session!!.restartMatch()
                val actors = session!!.snapshot.tanks
                assertTrue(
                    actors.any {
                        it.name == pilots[1].callsign && !it.bot && it.id == session!!.localID2
                    }
                )
                assertTrue(actors.none { it.bot && it.name == pilots[1].callsign })
                expected =
                    actors.associate {
                        it.name to Identity(it.bot, it.colorIndex, it.team, it.difficulty)
                    }
                session!!.lobby()
                session!!.roomName = "Parity $tag"
                session!!.togglePublic(true)
                session!!.share(listed = true)
            }
            eventually(
                "Room publication did not preserve the current roster and settings",
                { session!!.status },
            ) {
                session!!.room?.optJSONArray("players")?.length() == 4 &&
                    session!!.room?.optBoolean("infinityPublic") == true &&
                    session!!.room?.optBoolean("listed") == true
            }
            main {
                assertEquals("Parity $tag", session!!.roomCode)
                assertEquals("koth", session!!.rules.mode)
                val rows = session!!.room!!.getJSONArray("players")
                assertEquals(
                    expected.keys,
                    (0 until rows.length())
                        .map { rows.getJSONObject(it).getString("name") }
                        .toSet(),
                )
                repeat(rows.length()) { index ->
                    val player = rows.getJSONObject(index)
                    val value = expected.getValue(player.getString("name"))
                    assertEquals(value.bot, player.getString("kind") == "bot")
                    assertEquals(value.color, GamePalette.colors.indexOf(player.getString("color")))
                    assertEquals(value.team, player.getInt("team"))
                    if (value.bot) assertEquals(value.difficulty, player.getString("difficulty"))
                }
            }
        } finally {
            main {
                session?.let {
                    it.leave()
                    it.release()
                }
            }
            context.noBackupFilesDir.deleteRecursively()
        }
    }

    @Test
    fun onlinePowerAudioRequiresFreshStateForTheCurrentTransport() {
        val context = context()
        lateinit var session: GameSession
        try {
            main {
                session = GameSession(context)
                set(session, "screen", Screen.PLAYING)
                assertTrue(session.audioGameplayActive)
                session.pause(true)
                assertFalse(session.audioGameplayActive)
                session.pause(false)
                set(session, "online", true)
                set(session, "arenaActive", true)
                set(session.arenaNetwork, "connected", true)
                assertFalse(
                    "A connected Welcome must not replay a stale pre-background power",
                    session.audioGameplayActive,
                )
                event(
                    session,
                    NetworkEvent.State(
                        ArenaSnapshot(
                            tick = 1,
                            tanks = listOf(ArenaTank(id = 1, starmanTime = 8.0)),
                        ),
                    ),
                    true,
                )
                assertTrue(session.audioGameplayActive)
                set(session.arenaNetwork, "epoch", session.arenaNetwork.connectionGeneration + 1)
                assertFalse(session.audioGameplayActive)
                event(
                    session,
                    NetworkEvent.State(ArenaSnapshot(tick = 2, tanks = listOf(ArenaTank(id = 1)))),
                    true,
                )
                assertTrue(session.audioGameplayActive)
                set(
                    session.arenaNetwork,
                    "welcome",
                    NetworkWelcome.parse(JSONObject().put("id", 1).put("spectating", true)),
                )
                assertFalse(
                    "Spectators cannot activate a local power-up loop",
                    session.audioGameplayActive,
                )
                set(session.arenaNetwork, "connected", false)
                assertFalse(session.audioGameplayActive)
                session.background()
                assertFalse(session.audioGameplayActive)
            }
        } finally {
            main {
                session.leave()
                session.release()
            }
            context.noBackupFilesDir.deleteRecursively()
        }
    }
}
