package com.leqra.android

import android.app.AlertDialog
import android.content.Intent
import android.content.pm.ActivityInfo
import android.graphics.Bitmap
import android.net.Uri
import android.os.SystemClock
import android.view.InputDevice
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.widget.TextView
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.Configurator
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.UiSelector
import com.leqra.android.render.NativeArenaView
import com.leqra.core.ArenaResult
import com.leqra.core.ArenaSnapshot
import com.leqra.core.ArenaTank
import com.leqra.core.GameInput
import com.leqra.core.RoomRules
import java.io.File
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.sin
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

internal const val SYSTEM_ANR_TITLE_PATTERN =
    "^(?:System UI|Quickstep|Launcher|Launcher3) isn['’]t responding$"

@RunWith(AndroidJUnit4::class)
class MainActivityTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val testServer = InstrumentationRegistry.getArguments().getString("server")
    private val server = testServer ?: "http://10.0.2.2:8080"

    private fun launch(showTour: Boolean = false): MainActivity {
        // Each launch pairs fresh name preferences with fresh keys. Keeping a prior
        // account while clearing only its callsign cannot represent first install.
        val accountFile = File(instrumentation.targetContext.noBackupFilesDir, "accounts.v1")
        accountFile.delete()
        File(accountFile.path + ".bak").delete()
        instrumentation.targetContext
            .getSharedPreferences("leqra-settings", 0)
            .edit()
            .clear()
            .putString("server", server)
            .putBoolean("publicSelected", false)
            .putString("mode", "infinity")
            .putBoolean("muted", true)
            .putBoolean(QUICK_TOUR_SEEN, !showTour)
            .apply {
                if (testServer == null) {
                    putString("callsign", "Local Pilot")
                    putString("localCallsign", "Local Wing")
                    putBoolean("autoPending0", false)
                    putBoolean("autoPending1", false)
                }
            }
            .commit()
        if (testServer == null) installLocalPlatformFixture(instrumentation.targetContext, server)
        else installLivePlatformFixture(instrumentation.targetContext, server)
        val activity = startActivity()
        awaitWindowFocus(activity, showTour)
        main { activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_PORTRAIT }
        val orientationDeadline = SystemClock.elapsedRealtime() + 5000
        while (
            main { activity.resources.configuration.orientation } !=
                android.content.res.Configuration.ORIENTATION_PORTRAIT &&
                SystemClock.elapsedRealtime() < orientationDeadline
        ) SystemClock.sleep(30)
        return activity
    }

    private fun awaitWindowFocus(activity: MainActivity, showTour: Boolean) {
        val device = UiDevice.getInstance(instrumentation)
        val deadline = SystemClock.elapsedRealtime() + 30000
        while (SystemClock.elapsedRealtime() < deadline) {
            if (
                main {
                    if (showTour) quickTour(activity)?.window?.decorView?.hasWindowFocus() == true
                    else activity.hasWindowFocus()
                }
            )
                return
            // Cold CI emulators can leave System UI or the launcher unresponsive.
            // Only dismiss those system ANRs; an ANR in leqra must still fail.
            val close = device.findObject(UiSelector().resourceId("android:id/aerr_close"))
            val systemError =
                device.findObject(
                    UiSelector()
                        .packageName("android")
                        .resourceId("android:id/alertTitle")
                        .textMatches(SYSTEM_ANR_TITLE_PATTERN),
                )
            if (close.exists() && systemError.exists()) {
                close.click()
            }
            device.executeShellCommand("cmd statusbar collapse")
            val education = device.findObject(UiSelector().text("Got it"))
            if (education.exists()) education.click()
            SystemClock.sleep(20)
        }
        throw AssertionError(
            "The expected window handles input\n" + device.executeShellCommand("dumpsys window"),
        )
    }

    private fun startActivity(invite: Uri? = null): MainActivity {
        // A booted emulator can still be asleep or locked when instrumentation starts.
        UiDevice.getInstance(instrumentation).apply {
            wakeUp()
            executeShellCommand("wm dismiss-keyguard")
        }
        val intent =
            Intent(instrumentation.targetContext, MainActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK)
                .putExtra(GameSession.extraGameModesTestArgument, true)
        if (invite != null) intent.setAction(Intent.ACTION_VIEW).setData(invite)
        // The arena animates continuously. Watch Activity creation without assuming queue idleness.
        val monitor = instrumentation.addMonitor(MainActivity::class.java.name, null, false)
        return try {
            instrumentation.targetContext.startActivity(intent)
            monitor.waitForActivityWithTimeout(10000) as? MainActivity
                ?: throw AssertionError("MainActivity did not launch")
        } finally {
            instrumentation.removeMonitor(monitor)
        }
    }

    private fun quickTour(activity: MainActivity): QuickTour? =
        MainActivity::class.java.getDeclaredField("quickTourDialog").run {
            isAccessible = true
            get(activity) as? QuickTour
        }

    private fun await(message: String, condition: () -> Boolean) {
        val deadline = SystemClock.elapsedRealtime() + 5000
        while (!main(condition) && SystemClock.elapsedRealtime() < deadline) SystemClock.sleep(20)
        assertTrue(message, main(condition))
    }

    private fun descendants(view: View): List<View> =
        listOf(view) +
            if (view is ViewGroup)
                (0 until view.childCount).flatMap { descendants(view.getChildAt(it)) }
            else emptyList()

    @Test
    fun launchWakesSleepingDevice() {
        val device = UiDevice.getInstance(instrumentation)
        var activity: MainActivity? = null
        try {
            device.sleep()
            assertFalse("The regression starts with the screen asleep", device.isScreenOn)
            val launched = launch()
            activity = launched
            assertTrue("Launching wakes the screen", device.isScreenOn)
            assertTrue("Launching gives the app input focus", main { launched.hasWindowFocus() })
        } finally {
            device.wakeUp()
            main { activity?.finish() }
        }
    }

    @Test
    fun spectatorInvitePrefillsTheConfirmationPanelWithoutJoining() {
        val code = "Friday battle 🎮"
        val invite =
            Uri.parse("https://leqra.com")
                .buildUpon()
                .appendQueryParameter("room", code)
                .appendQueryParameter("spectate", "1")
                .build()
        val activity = startActivity(invite)
        try {
            await("Invite opens a prefilled Watch confirmation") {
                val dialog =
                    MainActivity::class.java.getDeclaredField("dialog").run {
                        isAccessible = true
                        get(activity) as? AlertDialog
                    }
                val window = dialog?.window ?: return@await false
                val texts =
                    descendants(window.decorView).filterIsInstance<TextView>().map {
                        it.text.toString()
                    }
                code in texts && "WATCH →" in texts
            }
            main {
                assertNull(state(activity).roomCode)
                assertFalse(state(activity).network.connected)
            }
        } finally {
            main { activity.finish() }
        }
    }

    @Test
    fun quickTourOpensOnceAndCanBeReplayedFromControls() {
        fun texts(root: View) = descendants(root).filterIsInstance<TextView>()
        fun click(root: View, title: String) =
            texts(root).single { it.text.toString() == title }.performClick()
        fun backgroundAnimating(activity: MainActivity): Boolean {
            val view =
                MainActivity::class
                    .java
                    .getDeclaredField("arena")
                    .apply { isAccessible = true }
                    .get(activity)
            return NativeArenaView::class
                .java
                .getDeclaredField("running")
                .apply { isAccessible = true }
                .getBoolean(view)
        }
        fun verifyTour(activity: MainActivity) {
            val window = main { quickTour(activity)!!.window!! }
            val root = main { window.decorView }
            val arena = main { descendants(root).filterIsInstance<NativeArenaView>().single() }
            val scroll = main {
                descendants(root).filterIsInstance<android.widget.ScrollView>().single()
            }
            val hardware =
                Regex(
                    "\\b(keyboard|mouse|gamepad|game controller|keys?)\\b",
                    RegexOption.IGNORE_CASE,
                )
            fun arenaFrame(): android.graphics.Rect {
                val origin = IntArray(2).also(arena::getLocationOnScreen)
                return android.graphics.Rect(
                    origin[0],
                    origin[1],
                    origin[0] + arena.width,
                    origin[1] + arena.height,
                )
            }
            var startingFrame: android.graphics.Rect? = null
            var startingScrollY = 0
            val instructions =
                listOf(
                    "Drag the left stick to drive. Touch near your tank to aim without moving.",
                    "Tap Fire to shoot, or hold it to fire continuously. Press off-center or drag Fire to aim while firing, even while driving with the joystick.",
                    "Destroy the stationary tank to score a point.",
                )
            fun point(name: String): Float =
                NativeArenaView::class.java.getDeclaredField(name).run {
                    isAccessible = true
                    getFloat(arena) * arena.resources.displayMetrics.density
                }
            fun touch(action: Int, x: Float, y: Float) {
                val now = SystemClock.uptimeMillis()
                val event = MotionEvent.obtain(now, now, action, x, y, 0)
                try {
                    assertTrue(arena.onTouchEvent(event))
                } finally {
                    event.recycle()
                }
            }
            fun fire() {
                touch(MotionEvent.ACTION_DOWN, point("fireX"), point("fireY"))
                touch(MotionEvent.ACTION_UP, point("fireX"), point("fireY"))
            }
            fun tankImages() =
                NativeArenaView::class.java.getDeclaredField("snapshot").run {
                    isAccessible = true
                    (get(arena) as ArenaSnapshot).tanks
                }
            for ((index, page) in listOf("Drive and aim", "Fire", "Score a point").withIndex()) {
                val button = main {
                    val labels = texts(root).filter { it.isShown }.map { it.text.toString() }
                    assertTrue(labels.contains("Quick tour"))
                    assertTrue(labels.contains(page))
                    assertTrue(labels.contains("${index + 1} / 3"))
                    assertTrue(labels.contains(instructions[index]))
                    assertFalse(
                        "$page is a touch-only tour page",
                        labels.any(hardware::containsMatchIn),
                    )
                    texts(root).single { it.text.toString() == if (index == 2) "DONE" else "NEXT" }
                }
                await("The arena renders for $page") { arena.isShown && arena.renderedFrames > 0 }
                main {
                    if (index == 0) {
                        startingFrame = arenaFrame()
                        startingScrollY = scroll.scrollY
                    }
                    assertEquals(
                        "Opening $page keeps the practice maze in place (scroll $startingScrollY → ${scroll.scrollY})",
                        startingFrame,
                        arenaFrame(),
                    )
                    assertFalse(
                        "The covered arena has no running frame loop",
                        backgroundAnimating(activity),
                    )
                    assertTrue(
                        "The practice dialog requests the gameplay display rate",
                        window.attributes.preferredRefreshRate > 30f,
                    )
                    if (android.os.Build.VERSION.SDK_INT >= 35)
                        assertEquals(
                            window.attributes.preferredRefreshRate,
                            arena.requestedFrameRate,
                            0f,
                        )
                    assertFalse(arena.showTankLabels)
                    assertEquals(index > 0, arena.showFireControl)
                    assertEquals(
                        index == 2,
                        texts(root).any { it.text == "score: 0" && it.isShown },
                    )
                    assertFalse("$page needs practice to continue", button.isEnabled)
                    when (index) {
                        0 -> {
                            touch(MotionEvent.ACTION_DOWN, point("stickX"), point("stickY"))
                            touch(
                                MotionEvent.ACTION_MOVE,
                                point("stickX"),
                                point("stickY") + 28f * arena.resources.displayMetrics.density,
                            )
                        }
                        1 -> fire()
                        2 -> Unit
                    }
                }
                if (index == 2) {
                    await("The stationary target appears in the practice arena") {
                        tankImages().size == 2
                    }
                    val desiredAngle = main {
                        val (pilot, target) = tankImages()
                        val angle = atan2(target.y - pilot.y, target.x - pilot.x)
                        val reach = 28 * arena.resources.displayMetrics.density
                        val x = point("aimTankX") + (cos(angle) * reach).toFloat()
                        val y = point("aimTankY") + (sin(angle) * reach).toFloat()
                        touch(MotionEvent.ACTION_DOWN, x, y)
                        touch(MotionEvent.ACTION_UP, x, y)
                        angle
                    }
                    await("Touch aims the tank at the target") {
                        abs(
                            com.leqra.core.TankMovement.angleDelta(
                                tankImages().first().angle,
                                desiredAngle,
                            ),
                        ) < .05
                    }
                    main { fire() }
                }
                await("Actual practice unlocks the button for $page") { button.isEnabled }
                if (index == 0)
                    main { touch(MotionEvent.ACTION_UP, point("stickX"), point("stickY")) }
                if (index == 2)
                    main {
                        assertTrue(texts(root).any { it.text == "score: 1" && it.isShown })
                        assertEquals(
                            "Scoring keeps the practice maze in place",
                            startingFrame,
                            arenaFrame(),
                        )
                    }
                main { assertTrue(button.performClick()) }
            }
        }

        val fresh = launch(showTour = true)
        try {
            verifyTour(fresh)
            await("Completing the tour resumes the room arena cadence") {
                quickTour(fresh) == null && backgroundAnimating(fresh)
            }
        } finally {
            main { fresh.finish() }
        }

        val returning = startActivity()
        try {
            await("The room is immediately interactive on relaunch") { returning.hasWindowFocus() }
            main { returning.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE }
            await("The room has rotated before the landscape replay") {
                returning.resources.configuration.orientation ==
                    android.content.res.Configuration.ORIENTATION_LANDSCAPE
            }
            val controls = main {
                assertNull(quickTour(returning))
                state(returning).selectMode("ctf")
                state(returning).localSelected = true
                MainActivity::class
                    .java
                    .getDeclaredMethod("showControls")
                    .apply { isAccessible = true }
                    .invoke(returning)
                val controls =
                    MainActivity::class.java.getDeclaredField("dialog").run {
                        isAccessible = true
                        get(returning) as AlertDialog
                    }
                assertTrue(click(controls.window!!.decorView, "QUICK TOUR"))
                controls
            }
            verifyTour(returning)
            await("Completing a replay returns to Controls") {
                quickTour(returning) == null && controls.isShowing && backgroundAnimating(returning)
            }
        } finally {
            main { returning.finish() }
        }
    }

    private fun state(activity: MainActivity): GameSession =
        MainActivity::class.java.getDeclaredField("session").run {
            isAccessible = true
            get(activity) as GameSession
        }

    private fun <T> main(block: () -> T): T {
        var result: Result<T>? = null
        instrumentation.runOnMainSync { result = runCatching(block) }
        return result!!.getOrThrow()
    }

    private fun awaitPlaying(activity: MainActivity) {
        val deadline = SystemClock.elapsedRealtime() + 5000
        while (
            main { state(activity).screen } != Screen.PLAYING &&
                SystemClock.elapsedRealtime() < deadline
        ) SystemClock.sleep(20)
        assertEquals(
            main { "Play: ${state(activity).status}, name=${state(activity).callsign}" },
            Screen.PLAYING,
            main { state(activity).screen },
        )
    }

    private fun tap(view: androidx.test.uiautomator.UiObject) {
        val bounds = view.visibleBounds
        val now = SystemClock.uptimeMillis()
        for ((action, time) in
            listOf(
                android.view.MotionEvent.ACTION_DOWN to now,
                android.view.MotionEvent.ACTION_UP to now + 70,
            )) {
            val event =
                android.view.MotionEvent.obtain(
                    now,
                    time,
                    action,
                    bounds.exactCenterX(),
                    bounds.exactCenterY(),
                    0,
                )
            try {
                instrumentation.sendPointerSync(event)
            } finally {
                event.recycle()
            }
        }
    }

    @Test
    fun sustainedPairedGameplaySurvivesModesRotationsAndBackgrounds() {
        val requestedSeconds =
            InstrumentationRegistry.getArguments().getString("soakSeconds")?.toIntOrNull()
        org.junit.Assume.assumeTrue(
            "Set soakSeconds for the extended gameplay audit",
            requestedSeconds != null && requestedSeconds > 0,
        )
        val seconds = requestedSeconds!!
        val activity = launch()
        val publicSoak = InstrumentationRegistry.getArguments().getString("publicSoak") == "true"
        val online =
            publicSoak || InstrumentationRegistry.getArguments().getString("onlineSoak") == "true"
        val reports = File(instrumentation.targetContext.cacheDir, "gameplay-soak.txt")
        var iterations = 0
        val until = SystemClock.elapsedRealtime() + seconds * 1000L
        try {
            val session = main { state(activity) }
            main {
                val reportError = session.notifyError
                session.notifyError = { message ->
                    reports.appendText("error cycle=$iterations $message\n")
                    reportError(message)
                }
                for ((label, client) in
                    listOf("room" to session.network, "arena" to session.arenaNetwork)) {
                    val eventField =
                        client.javaClass.getDeclaredField("onEvent").apply { isAccessible = true }
                    @Suppress("UNCHECKED_CAST")
                    val receive =
                        eventField.get(client) as (com.leqra.android.network.NetworkEvent) -> Unit
                    var previousPhase = ""
                    eventField.set(
                        client,
                        { event: com.leqra.android.network.NetworkEvent ->
                            val detail =
                                when (event) {
                                    is com.leqra.android.network.NetworkEvent.Error ->
                                        "error code=${event.code} seat=${event.seat} terminal=${event.terminal} ${event.message}"
                                    is com.leqra.android.network.NetworkEvent.Reconnecting ->
                                        "retry=${event.attempt}"
                                    is com.leqra.android.network.NetworkEvent.Welcome ->
                                        "welcome resumed=${event.welcome.resumed} connection=${client.connectionGeneration}"
                                    is com.leqra.android.network.NetworkEvent.Packet ->
                                        if (
                                            event.packet.optString("type") in
                                                listOf("room", "error", "room_offline")
                                        )
                                            "packet type=${event.packet.optString("type")} code=${event.packet.optString("code")} action=${event.packet.optString("action")} seat=${event.packet.optInt("seat", -1)} phase=${event.packet.optString("phase")} active=${event.packet.optBoolean("infinityActive")}"
                                        else ""
                                    is com.leqra.android.network.NetworkEvent.State ->
                                        "${event.snapshot.generation}:${event.snapshot.phase}"
                                            .let { phase ->
                                                if (phase == previousPhase) ""
                                                else {
                                                    previousPhase = phase
                                                    "state=$phase"
                                                }
                                            }
                                    else -> ""
                                }
                            if (detail.isNotEmpty())
                                reports.appendText("event cycle=$iterations $label $detail\n")
                            receive(event)
                        },
                    )
                }
            }
            for (mode in (if (publicSoak) listOf("infinity") else GameSession.modes.keys).cycle()) {
                if (SystemClock.elapsedRealtime() >= until) break
                main {
                    session.leave()
                    session.togglePublic(false)
                    session.localSelected = true
                    session.botCount = 2
                    session.selectMode(mode)
                    session.togglePublic(publicSoak)
                    if (online && !publicSoak) session.share() else session.play()
                    activity.requestedOrientation =
                        if (iterations % 2 == 0) ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE
                        else ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
                }
                if (online && !publicSoak) {
                    val deadline = SystemClock.elapsedRealtime() + 15000
                    while (
                        !main { session.network.connected && session.room != null } &&
                            SystemClock.elapsedRealtime() < deadline
                    ) SystemClock.sleep(20)
                    main {
                        assertNotNull(session.room)
                        session.play()
                    }
                }
                awaitPlaying(activity)
                repeat(10) { pass ->
                    if (SystemClock.elapsedRealtime() >= until) return@repeat
                    main {
                        session.input =
                            GameInput(
                                forward = true,
                                right = pass % 2 == 0,
                                fire = true,
                                touchAim = false,
                            )
                        session.input2 =
                            GameInput(
                                reverse = true,
                                left = pass % 2 != 0,
                                fire = true,
                                touchAim = false,
                            )
                    }
                    SystemClock.sleep(1000)
                    main {
                        assertTrue(
                            session.snapshot.tanks.all { it.x.isFinite() && it.y.isFinite() },
                        )
                        if (
                            session.snapshot.phase == "matchOver" || session.snapshot.result != null
                        ) {
                            MainActivity::class
                                .java
                                .getDeclaredMethod("dismissDialog")
                                .apply { isAccessible = true }
                                .invoke(activity)
                            session.restartMatch()
                        }
                    }
                }
                val tick = main {
                    session.pause(true)
                    session.snapshot.tick
                }
                SystemClock.sleep(100)
                main {
                    if (!online) assertEquals(tick, session.snapshot.tick)
                    assertFalse(session.input.fire)
                    assertFalse(session.input2.fire)
                }
                val device = UiDevice.getInstance(instrumentation)
                device.executeShellCommand(
                    "am start -W -a android.intent.action.MAIN -c android.intent.category.HOME",
                )
                val awayUntil = SystemClock.elapsedRealtime() + 5000
                while (
                    main { activity.hasWindowFocus() } && SystemClock.elapsedRealtime() < awayUntil
                ) SystemClock.sleep(20)
                assertFalse("Home removes the app's focus", main { activity.hasWindowFocus() })
                device.executeShellCommand(
                    "am start -W --activity-reorder-to-front -n ${activity.packageName}/${MainActivity::class.java.name}",
                )
                val resumeUntil = SystemClock.elapsedRealtime() + 15000
                while (
                    !main { activity.hasWindowFocus() } &&
                        SystemClock.elapsedRealtime() < resumeUntil
                ) {
                    // The online match can finish while Home is showing; its result dialog
                    // owns focus until dismissed, even though the Activity resumed normally.
                    main {
                        MainActivity::class
                            .java
                            .getDeclaredMethod("dismissDialog")
                            .apply { isAccessible = true }
                            .invoke(activity)
                    }
                    SystemClock.sleep(20)
                }
                if (!main { activity.hasWindowFocus() }) {
                    reports.appendText(
                        "focus-timeout cycle=$iterations visiblePackage=${device.currentPackageName}\n",
                    )
                    screenshot("online-soak-focus-failure")
                }
                main {
                    assertTrue("Activity regains focus after Home", activity.hasWindowFocus())
                    session.pause(false)
                }
                if (online) {
                    val deadline = SystemClock.elapsedRealtime() + 15000
                    fun connected() =
                        (publicSoak || session.network.connected) &&
                            (!session.infinity || session.arenaNetwork.connected)
                    while (
                        !main { connected() } && SystemClock.elapsedRealtime() < deadline
                    ) SystemClock.sleep(20)
                    val connection = main {
                        "mode=$mode public=$publicSoak online=${session.online} screen=${session.screen} infinity=${session.infinity} room=${session.network.connected} arena=${session.arenaNetwork.connected} phase=${session.snapshot.phase} roomPhase=${session.room?.optString("phase")} status=${session.status}"
                    }
                    reports.appendText("resume $iterations $connection\n")
                    if (!main { connected() }) screenshot("online-soak-reconnect-failure")
                    main { assertTrue("Online sockets reconnect: $connection", connected()) }
                }
                reports.appendText(
                    "$iterations $mode tick=$tick frame=${main { (MainActivity::class.java.getDeclaredField("arena").apply { isAccessible = true }.get(activity) as NativeArenaView).renderedFrames }}\n",
                )
                iterations++
            }
        } finally {
            main { activity.finish() }
        }
    }

    private fun <T> Collection<T>.cycle() = sequence { while (true) yieldAll(this@cycle) }

    @Test
    fun showcaseOnlyExitsWithEscapeOrAfterLeavingAndReturningToApp() {
        val activity = launch()
        fun preview() =
            MainActivity::class.java.getDeclaredField("showcaseDialog").run {
                isAccessible = true
                get(activity) as? android.app.Dialog
            }
        fun showcase(): ShowcaseView? {
            fun descendants(view: View): List<View> =
                listOf(view) +
                    if (view is ViewGroup)
                        (0 until view.childCount).flatMap { descendants(view.getChildAt(it)) }
                    else emptyList()
            return preview()?.window?.decorView?.let {
                descendants(it).filterIsInstance<ShowcaseView>().singleOrNull()
            }
        }
        fun controls() =
            MainActivity::class.java.getDeclaredField("dialog").run {
                isAccessible = true
                get(activity) as? AlertDialog
            }
        fun invoke(name: String) =
            MainActivity::class
                .java
                .getDeclaredMethod(name)
                .apply { isAccessible = true }
                .invoke(activity)
        fun openShowcase() = main {
            val button =
                descendants(controls()!!.window!!.decorView)
                    .filterIsInstance<android.widget.Button>()
                    .single { it.text == "SHOWCASE" }
            assertTrue(button.performClick())
        }
        fun await(message: String, condition: () -> Boolean) {
            val until = SystemClock.elapsedRealtime() + 5000
            while (!main(condition) && SystemClock.elapsedRealtime() < until) SystemClock.sleep(20)
            assertTrue(message, main(condition))
        }
        val device = UiDevice.getInstance(instrumentation)
        try {
            val session = main { state(activity) }
            main {
                session.localSelected = false
                session.botCount = 0
                session.play()
                invoke("showControls")
            }
            val tick = main { session.snapshot.tick }
            val key = main { session.store.platformPilot(session.server, 0)?.accountId }
            openShowcase()
            await("Showcase opens", { preview()?.isShowing == true })
            await(
                "Portrait showcase is drawn",
                {
                    showcase()?.let {
                        it.height > it.width &&
                            it.scene.snapshot.tanks.size == 10 &&
                            it.arena.renderedFrames > 0
                    } == true
                },
            )
            val immersiveEducation = device.findObject(UiSelector().textMatches("(?i)got it"))
            if (immersiveEducation.waitForExists(2500)) immersiveEducation.click()
            await(
                "Showcase receives keyboard input",
                { preview()?.window?.decorView?.hasWindowFocus() == true },
            )
            main {
                assertTrue(session.paused)
                assertEquals(tick, session.snapshot.tick)
                val shown = showcase()!!
                assertEquals(10, shown.scene.snapshot.tanks.size)
                assertEquals(4, shown.scene.snapshot.pickups.size)
                assertTrue(shown.arena.showControls)
                assertSame(
                    "Showcase uses the same device-specific status placement",
                    if (activity.resources.configuration.smallestScreenWidthDp >= 600) shown.header
                    else shown,
                    if (activity.resources.configuration.smallestScreenWidthDp >= 600)
                        (shown.status.parent as View).parent
                    else shown.status.parent,
                )
                val pauseButton =
                    (0 until shown.header.childCount).map(shown.header::getChildAt).single {
                        it.contentDescription == "Pause game"
                    }
                assertTrue(pauseButton.isEnabled)
                assertTrue(shown.loadout.contentDescription.toString().contains("aqsnow (P1)"))
            }
            device.pressBack()
            SystemClock.sleep(150)
            assertTrue("System Back cannot dismiss showcase", main { preview()?.isShowing == true })
            device.click(device.displayWidth / 2, device.displayHeight / 2)
            device.swipe(
                device.displayWidth / 3,
                device.displayHeight / 2,
                device.displayWidth * 2 / 3,
                device.displayHeight / 2,
                10,
            )
            assertTrue("Touch cannot dismiss showcase", main { preview()?.isShowing == true })
            screenshot("showcase-portrait")
            instrumentation.sendKeyDownUpSync(KeyEvent.KEYCODE_ESCAPE)
            await("Escape dismisses showcase", { preview() == null })
            main {
                assertTrue(controls()?.isShowing == true)
                assertTrue(session.paused)
                assertEquals(key, session.store.platformPilot(session.server, 0)?.accountId)
            }
            openShowcase()
            await("Showcase reopens", { preview()?.isShowing == true })
            main { activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE }
            await(
                "Landscape showcase fills its rotated window",
                {
                    val shown = showcase()
                    val decor = preview()?.window?.decorView
                    shown != null &&
                        decor != null &&
                        decor.width > decor.height &&
                        shown.width > shown.height &&
                        shown.scene.snapshot.tanks.size == 8 &&
                        shown.arena.renderedFrames > 0
                },
            )
            SystemClock.sleep(100)
            main {
                val shown = showcase()!!
                assertSame(
                    "Showcase keeps status placement after rotation",
                    if (activity.resources.configuration.smallestScreenWidthDp >= 600) shown.header
                    else shown,
                    if (activity.resources.configuration.smallestScreenWidthDp >= 600)
                        (shown.status.parent as View).parent
                    else shown.status.parent,
                )
            }
            screenshot("showcase-landscape")
            device.executeShellCommand(
                "am start -W -a android.intent.action.MAIN -c android.intent.category.HOME",
            )
            device.executeShellCommand(
                "am start -W --activity-reorder-to-front -n ${activity.packageName}/${MainActivity::class.java.name}",
            )
            await("Returning from another app dismisses showcase", { preview() == null })
            main {
                assertTrue(controls()?.isShowing == true)
                assertTrue(session.paused)
                assertEquals(tick, session.snapshot.tick)
                assertEquals(key, session.store.platformPilot(session.server, 0)?.accountId)
                assertFalse(session.online)
            }
        } finally {
            main {
                preview()?.dismiss()
                invoke("dismissDialog")
                activity.finish()
            }
        }
    }

    @Test
    fun publicInfinityRoomSettingsHidePrivateGameConfiguration() {
        val activity = launch()
        fun descendants(view: View): List<View> =
            listOf(view) +
                if (view is ViewGroup)
                    (0 until view.childCount).flatMap { descendants(view.getChildAt(it)) }
                else emptyList()
        fun settings(): List<View> {
            val panel = android.widget.LinearLayout(activity)
            MainActivity::class
                .java
                .getDeclaredMethod("roomSettings", android.widget.LinearLayout::class.java)
                .apply { isAccessible = true }
                .invoke(activity, panel)
            return descendants(panel)
        }
        try {
            main {
                val session = state(activity)
                session.togglePublic(true)
                val public = settings()
                val texts = public.filterIsInstance<TextView>().map { it.text.toString() }
                assertEquals(1, public.filterIsInstance<android.widget.EditText>().size)
                assertTrue(texts.any { it.contains("关闭公开无限战场后") })
                assertTrue(
                    texts.none { it in listOf("选择玩法", "规则", "组队对战", "预设") },
                )
                assertTrue(
                    descendants(activity.window.decorView).filterIsInstance<TextView>().any {
                        it.text.toString() == "分享联机房间 ↗"
                    },
                )
                session.togglePublic(false)
                val privateTexts =
                    settings().filterIsInstance<TextView>().map { it.text.toString() }
                assertTrue(privateTexts.contains("选择玩法"))
                assertTrue(privateTexts.containsAll(listOf("规则", "组队对战", "预设")))
            }
        } finally {
            main { activity.finish() }
        }
    }

    @Test
    fun closingControlsReturnsToThePauseMenuBeforeResumingBattle() {
        val activity = launch()
        fun invoke(name: String) =
            MainActivity::class
                .java
                .getDeclaredMethod(name)
                .apply { isAccessible = true }
                .invoke(activity)
        fun panel() =
            MainActivity::class.java.getDeclaredField("dialog").run {
                isAccessible = true
                get(activity) as? AlertDialog
            }
        fun button(title: String) =
            panel()?.window?.decorView?.let { root ->
                descendants(root).filterIsInstance<android.widget.Button>().singleOrNull {
                    it.text.toString() == title
                }
            }
        try {
            main {
                state(activity).play()
                invoke("showMenu")
                assertTrue(button("Controls")?.performClick() == true)
            }
            await("The Controls panel remains the tracked modal") { button("QUICK TOUR") != null }
            main {
                assertTrue("The open Controls panel keeps the match paused", state(activity).paused)
                invoke("handleBack")
            }
            await("Closing Controls returns to the paused battle card") {
                button("← BACK TO THE BATTLE") != null
            }
            main {
                assertTrue(state(activity).paused)
                assertTrue(button("← BACK TO THE BATTLE")?.performClick() == true)
            }
            await("Resuming closes the pause menu and unpauses play") {
                panel() == null && !state(activity).paused
            }
        } finally {
            main { activity.finish() }
        }
    }

    @Test
    fun applyingRulesRefreshesTheExpandedReadyRoom() {
        val activity = launch()
        fun readyViews() = descendants(activity.window.decorView)
        fun summary() =
            readyViews()
                .filterIsInstance<TextView>()
                .single { it.text.startsWith("FIRST TO ") }
                .text
                .toString()
        try {
            main {
                state(activity).changeRules(RoomRules.localDefaults("elimination"))
                assertTrue(
                    readyViews()
                        .single { it.contentDescription == "Room settings, Collapsed" }
                        .performClick(),
                )
                assertTrue(summary().startsWith("FIRST TO 5 WINS"))
                assertTrue(summary().contains("Friendly fire is off."))
                assertTrue(
                    readyViews()
                        .filterIsInstance<TextView>()
                        .single { it.text.toString() == "Rules" }
                        .performClick(),
                )

                val dialog =
                    MainActivity::class.java.getDeclaredField("dialog").run {
                        isAccessible = true
                        get(activity) as AlertDialog
                    }
                val rules = descendants(dialog.window!!.decorView)
                assertTrue(
                    rules
                        .single { it.contentDescription == "Increase Score target" }
                        .performClick(),
                )
                val friendlyFire =
                    rules.filterIsInstance<android.widget.Switch>().single {
                        it.text.toString() == "Friendly fire"
                    }
                friendlyFire.performClick()
                assertTrue(friendlyFire.isChecked)
                assertTrue(
                    rules
                        .filterIsInstance<TextView>()
                        .single { it.text.toString() == "APPLY RULES" }
                        .performClick(),
                )

                assertTrue(summary().startsWith("FIRST TO 6 WINS"))
                assertTrue(summary().contains("Friendly fire is on."))
            }
        } finally {
            main { activity.finish() }
        }
    }

    @Test
    fun rulesPowerHelpTracksActiveModeAndEditableDraft() {
        val activity = launch()
        fun invoke(name: String) =
            MainActivity::class
                .java
                .getDeclaredMethod(name)
                .apply { isAccessible = true }
                .invoke(activity)
        fun descendants(view: View): List<View> =
            listOf(view) +
                if (view is ViewGroup)
                    (0 until view.childCount).flatMap { descendants(view.getChildAt(it)) }
                else emptyList()
        fun panelViews(): List<View> =
            MainActivity::class.java.getDeclaredField("dialog").run {
                isAccessible = true
                descendants((get(activity) as AlertDialog).window!!.decorView)
            }
        fun text() = panelViews().filterIsInstance<TextView>().joinToString("\n") { it.text }
        try {
            main {
                val session = state(activity)
                for (mode in listOf("infinity", "elimination", "ctf", "koth", "survival")) {
                    session.selectMode(mode)
                    invoke("showRules")
                    val boxes =
                        panelViews().filterIsInstance<android.widget.CheckBox>().filter {
                            it.text.toString() in PowerupHelp.kinds.map(PowerupHelp::title)
                        }
                    val rate =
                        panelViews().filterIsInstance<android.widget.Spinner>().singleOrNull {
                            it.contentDescription == "POWER-UP FREQUENCY"
                        }
                    if (mode == "infinity") {
                        assertTrue(boxes.isEmpty())
                        assertNull(rate)
                        val labels =
                            panelViews().filterIsInstance<TextView>().map { it.text.toString() }
                        assertTrue(labels.containsAll(PowerupHelp.kinds.map(PowerupHelp::title)))
                        assertTrue(text().contains("always spawns all ten"))
                        assertTrue(text().contains("3 shots or 15 seconds"))
                        assertFalse(text().contains("arena rim"))
                    } else {
                        assertEquals(10, boxes.size)
                        assertTrue(boxes.all { it.isEnabled })
                        assertTrue(rate?.isEnabled == true)
                        assertTrue(text().contains("3 shots or 10 seconds"))
                        assertTrue(text().contains("arena rim"))
                    }
                    invoke("dismissDialog")
                }
                session.selectMode("elimination")
                invoke("showControls")
                assertFalse(text().contains("Power-ups can stack"))
                assertTrue(text().contains("Press off-center or drag Fire to aim while firing"))
                invoke("dismissDialog")
                invoke("showRules")
                panelViews()
                    .filterIsInstance<android.widget.Spinner>()
                    .single { it.contentDescription == "MAP SIZE" }
                    .setSelection(4)
            }
            SystemClock.sleep(150)
            main {
                assertTrue(text().contains("3 shots or 15 seconds"))
                assertTrue(text().contains("no reload for 7 seconds"))
                panelViews()
                    .filterIsInstance<android.widget.CheckBox>()
                    .single { it.text.toString() == "Laser" }
                    .performClick()
                assertTrue(text().contains("9 power-up types enabled"))
                panelViews()
                    .filterIsInstance<android.widget.Spinner>()
                    .single { it.contentDescription == "POWER-UP FREQUENCY" }
                    .setSelection(0)
            }
            SystemClock.sleep(150)
            main { assertTrue(text().contains("Power-up spawning is off")) }
        } finally {
            main {
                invoke("dismissDialog")
                activity.finish()
            }
        }
    }

    @Test
    fun onlineRoomsHaveNoChatControlsInLobbyOrGame() {
        org.junit.Assume.assumeNotNull(testServer)
        val activity = launch()
        fun show(method: String) =
            MainActivity::class
                .java
                .getDeclaredMethod(method)
                .apply { isAccessible = true }
                .invoke(activity)
        fun descendants(view: View): List<View> =
            listOf(view) +
                if (view is ViewGroup)
                    (0 until view.childCount).flatMap { descendants(view.getChildAt(it)) }
                else emptyList()
        fun checkControls(label: String) {
            main {
                val views = descendants(activity.window.decorView).toMutableList()
                (MainActivity::class
                        .java
                        .getDeclaredField("dialog")
                        .apply { isAccessible = true }
                        .get(activity) as? AlertDialog)
                    ?.window
                    ?.decorView
                    ?.let { views += descendants(it) }
                assertFalse(
                    "$label has no chat entry point",
                    views.any {
                        it.contentDescription?.toString()?.contains("chat", true) == true ||
                            it is TextView && it.text.toString().contains("chat", true)
                    },
                )
            }
        }
        try {
            val session = main { state(activity) }
            val configurations = GameSession.modes.keys.map { it to false } + ("infinity" to true)
            for ((mode, public) in configurations) {
                main {
                    show("dismissDialog")
                    session.leave()
                    session.localSelected = true
                    session.botCount = 2
                    session.selectMode(mode)
                    session.togglePublic(public)
                    if (public) session.play() else session.share()
                }
                if (!public) {
                    val deadline = SystemClock.elapsedRealtime() + 15000
                    while (
                        !main { session.network.connected && session.room != null } &&
                            SystemClock.elapsedRealtime() < deadline
                    ) SystemClock.sleep(30)
                    main {
                        assertNotNull("$mode room", session.room)
                        show("showMenu")
                    }
                    checkControls("$mode lobby")
                    main {
                        show("dismissDialog")
                        session.play()
                    }
                }
                awaitPlaying(activity)
                checkControls("$mode public=$public game")
                if (public) {
                    SystemClock.sleep(250)
                    screenshot("native-online-without-chat")
                }
                main { show("showMenu") }
                checkControls("$mode public=$public pause")
                if (public) {
                    SystemClock.sleep(250)
                    screenshot("native-online-menu-without-chat")
                }
                main {
                    show("dismissDialog")
                    session.leave()
                }
            }
            main { show("showControls") }
            main {
                val dialog =
                    MainActivity::class
                        .java
                        .getDeclaredField("dialog")
                        .apply { isAccessible = true }
                        .get(activity) as AlertDialog
                assertTrue(
                    "Center aiming and continuous firing instructions remain in Controls",
                    descendants(dialog.window!!.decorView).filterIsInstance<TextView>().any {
                        it.text.contains("Drag the center of Fire") &&
                            it.text.contains("outer area for continuous fire")
                    },
                )
            }
        } finally {
            main {
                show("dismissDialog")
                activity.finish()
            }
        }
    }

    @Test
    fun unlabelledNativeControlsStayClearWithFullyLoweredStick() {
        val activity = launch()
        try {
            val session = main { state(activity) }
            for (mode in listOf("infinity", "elimination")) for (landscape in listOf(false, true)) {
                main {
                    session.leave()
                    session.togglePublic(false)
                    session.localSelected = false
                    session.botCount = 0
                    session.selectMode(mode)
                    session.play()
                    activity.requestedOrientation =
                        if (landscape) ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE
                        else ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
                }
                val orientationDeadline = SystemClock.elapsedRealtime() + 5000
                while (
                    main { activity.window.decorView.width > activity.window.decorView.height } !=
                        landscape && SystemClock.elapsedRealtime() < orientationDeadline
                ) SystemClock.sleep(20)
                SystemClock.sleep(500)
                main {
                    val header =
                        MainActivity::class.java.getDeclaredField("header").run {
                            isAccessible = true
                            get(activity) as ViewGroup
                        }
                    val version =
                        (0 until header.childCount)
                            .map { header.getChildAt(it) }
                            .filterIsInstance<TextView>()
                            .single { it.text.toString() == BuildConfig.VERSION_NAME }
                    val visible = android.graphics.Rect()
                    assertTrue(
                        "Header version stays visible in both orientations",
                        version.isShown && version.getGlobalVisibleRect(visible),
                    )
                    assertEquals("Version is not clipped", version.width, visible.width())
                    val view =
                        MainActivity::class.java.getDeclaredField("arena").run {
                            isAccessible = true
                            get(activity) as NativeArenaView
                        }
                    fun coordinate(name: String) =
                        NativeArenaView::class.java.getDeclaredField(name).run {
                            isAccessible = true
                            getFloat(view)
                        } * view.resources.displayMetrics.density
                    val x = coordinate("stickX")
                    val y = coordinate("stickY")
                    val now = SystemClock.uptimeMillis()
                    for ((action, dy) in
                        listOf(
                            android.view.MotionEvent.ACTION_DOWN to 0f,
                            android.view.MotionEvent.ACTION_MOVE to 200f,
                        )) {
                        val event = android.view.MotionEvent.obtain(now, now, action, x, y + dy, 0)
                        try {
                            view.onTouchEvent(event)
                        } finally {
                            event.recycle()
                        }
                    }
                    val knob =
                        NativeArenaView::class.java.getDeclaredField("knobY").run {
                            isAccessible = true
                            getFloat(view)
                        }
                    assertEquals("Fully lowered stick", 29f, knob, .1f)
                }
                SystemClock.sleep(150)
                screenshot("controls-$mode-${if(landscape)"landscape"else"portrait"}-held")
            }
        } finally {
            main { activity.finish() }
        }
    }

    @Test
    fun twoRegisteredGamepadsRouteAxesTriggersAndButtonsToSeparateTanks() {
        val pads =
            android.view.InputDevice.getDeviceIds()
                .toList()
                .mapNotNull(android.view.InputDevice::getDevice)
                .filter {
                    it.name.startsWith("leqra Audit Pad") &&
                        it.sources and android.view.InputDevice.SOURCE_GAMEPAD ==
                            android.view.InputDevice.SOURCE_GAMEPAD
                }
                .sortedBy { it.id }
        org.junit.Assume.assumeTrue("Two virtual audit gamepads are required", pads.size == 2)
        val activity = launch()
        try {
            main {
                val session = state(activity)
                assertFalse(
                    "Connecting hardware does not automatically add P2",
                    session.localSelected,
                )
                session.localSelected = true
                session.botCount = 0
                session.play()
                fun axis(
                    id: Int,
                    x: Float,
                    y: Float,
                    trigger: Float,
                    aimX: Float = 0f,
                    aimY: Float = 0f,
                ) {
                    val pointer = android.view.MotionEvent.PointerProperties().apply { this.id = 0 }
                    val coordinates =
                        android.view.MotionEvent.PointerCoords().apply {
                            setAxisValue(android.view.MotionEvent.AXIS_X, x)
                            setAxisValue(android.view.MotionEvent.AXIS_Y, y)
                            setAxisValue(android.view.MotionEvent.AXIS_RTRIGGER, trigger)
                            setAxisValue(android.view.MotionEvent.AXIS_Z, aimX)
                            setAxisValue(android.view.MotionEvent.AXIS_RZ, aimY)
                            setAxisValue(android.view.MotionEvent.AXIS_RX, aimX)
                            setAxisValue(android.view.MotionEvent.AXIS_RY, aimY)
                        }
                    val now = SystemClock.uptimeMillis()
                    val event =
                        android.view.MotionEvent.obtain(
                            now,
                            now,
                            android.view.MotionEvent.ACTION_MOVE,
                            1,
                            arrayOf(pointer),
                            arrayOf(coordinates),
                            0,
                            0,
                            1f,
                            1f,
                            id,
                            0,
                            android.view.InputDevice.SOURCE_JOYSTICK,
                            0,
                        )
                    try {
                        activity.dispatchGenericMotionEvent(event)
                    } finally {
                        event.recycle()
                    }
                }
                axis(pads[0].id, .75f, -.5f, 1f)
                assertEquals(.75, session.input.stickX, 1e-6)
                assertEquals(-.5, session.input.stickY, 1e-6)
                assertTrue(session.input.fire)
                assertFalse(session.input2.fire)
                axis(pads[1].id, -.5f, .75f, 1f)
                assertEquals(-.5, session.input2.stickX, 1e-6)
                assertEquals(.75, session.input2.stickY, 1e-6)
                assertTrue(session.input2.fire)
                assertTrue(session.input.fire)
                axis(pads[1].id, -.5f, .75f, 1f, .75f, -.5f)
                assertEquals(.75, session.input2.stickX, 1e-6)
                assertEquals(-.5, session.input2.stickY, 1e-6)
                assertTrue(session.input2.aimOnly)
                assertTrue(session.input2.forward)
                assertFalse("P2 aim stays on P2", session.input.aimOnly)
                axis(pads[0].id, 0f, 0f, 0f)
                axis(pads[1].id, 0f, 0f, 0f)
                val now = SystemClock.uptimeMillis()
                fun start(action: Int, repeat: Int = 0) =
                    KeyEvent(
                        now,
                        now,
                        action,
                        KeyEvent.KEYCODE_BUTTON_START,
                        repeat,
                        0,
                        pads[0].id,
                        0,
                        0,
                        android.view.InputDevice.SOURCE_GAMEPAD,
                    )
                activity.dispatchKeyEvent(
                    KeyEvent(
                        now,
                        now,
                        KeyEvent.ACTION_DOWN,
                        KeyEvent.KEYCODE_BUTTON_A,
                        0,
                        0,
                        pads[1].id,
                        0,
                        0,
                        android.view.InputDevice.SOURCE_GAMEPAD,
                    ),
                )
                assertFalse(session.input.fire)
                assertTrue(session.input2.fire)
                activity.dispatchKeyEvent(
                    KeyEvent(
                        now,
                        now,
                        KeyEvent.ACTION_UP,
                        KeyEvent.KEYCODE_BUTTON_A,
                        0,
                        0,
                        pads[1].id,
                        0,
                        0,
                        android.view.InputDevice.SOURCE_GAMEPAD,
                    ),
                )
                assertFalse(session.input2.fire)
                activity.dispatchKeyEvent(KeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_Q))
                assertFalse(session.input.fire)
                assertTrue("Keyboard still belongs to P2 beside gamepads", session.input2.fire)
                activity.dispatchKeyEvent(
                    KeyEvent(
                        now,
                        now,
                        KeyEvent.ACTION_DOWN,
                        KeyEvent.KEYCODE_BUTTON_A,
                        0,
                        0,
                        pads[0].id,
                        0,
                        0,
                        android.view.InputDevice.SOURCE_GAMEPAD,
                    ),
                )
                assertTrue("First gamepad retains P1", session.input.fire)
                assertTrue(session.input2.fire)
                activity.dispatchKeyEvent(KeyEvent(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_Q))
                assertTrue(session.input.fire)
                assertFalse(session.input2.fire)
                activity.dispatchKeyEvent(
                    KeyEvent(
                        now,
                        now,
                        KeyEvent.ACTION_UP,
                        KeyEvent.KEYCODE_BUTTON_A,
                        0,
                        0,
                        pads[0].id,
                        0,
                        0,
                        android.view.InputDevice.SOURCE_GAMEPAD,
                    ),
                )
                activity.dispatchKeyEvent(start(KeyEvent.ACTION_DOWN))
                assertTrue("Start opens the match menu", session.paused)
                val pause =
                    MainActivity::class
                        .java
                        .getDeclaredField("dialog")
                        .apply { isAccessible = true }
                        .get(activity) as android.app.AlertDialog
                pause.dispatchKeyEvent(start(KeyEvent.ACTION_DOWN, repeat = 1))
                assertTrue("Holding Start does not close the menu again", session.paused)
                pause.dispatchKeyEvent(start(KeyEvent.ACTION_UP))
                pause.dispatchKeyEvent(start(KeyEvent.ACTION_DOWN))
                assertFalse("A fresh Start press returns to the battle", session.paused)
                activity.onWindowFocusChanged(false)
                assertEquals(0.0, session.input.stickX, 0.0)
                assertEquals(0.0, session.input2.stickX, 0.0)
            }
        } finally {
            main { activity.finish() }
        }
    }

    @Test
    fun unpluggingHeldGamepadsNeutralizesBothSeatsWithoutTransferringInputs() {
        org.junit.Assume.assumeTrue(
            "Set unplugGamepads for external uinput removal",
            InstrumentationRegistry.getArguments().getString("unplugGamepads") == "true",
        )
        val pads =
            android.view.InputDevice.getDeviceIds()
                .toList()
                .mapNotNull(android.view.InputDevice::getDevice)
                .filter { it.name.startsWith("leqra Audit Pad") }
                .sortedBy { it.id }
        assertEquals(2, pads.size)
        val activity = launch()
        try {
            main {
                val session = state(activity)
                session.localSelected = true
                session.botCount = 0
                session.play()
                for (pad in pads) {
                    val pointer = android.view.MotionEvent.PointerProperties().apply { id = 0 }
                    val coordinates =
                        android.view.MotionEvent.PointerCoords().apply {
                            setAxisValue(android.view.MotionEvent.AXIS_X, .8f)
                            setAxisValue(android.view.MotionEvent.AXIS_RTRIGGER, 1f)
                        }
                    val now = SystemClock.uptimeMillis()
                    val event =
                        android.view.MotionEvent.obtain(
                            now,
                            now,
                            android.view.MotionEvent.ACTION_MOVE,
                            1,
                            arrayOf(pointer),
                            arrayOf(coordinates),
                            0,
                            0,
                            1f,
                            1f,
                            pad.id,
                            0,
                            android.view.InputDevice.SOURCE_JOYSTICK,
                            0,
                        )
                    try {
                        activity.dispatchGenericMotionEvent(event)
                    } finally {
                        event.recycle()
                    }
                }
                assertTrue(session.input.fire)
                assertTrue(session.input2.fire)
            }
            File(instrumentation.targetContext.cacheDir, "unplug-ready").writeText("ready")
            val deadline = SystemClock.elapsedRealtime() + 30000
            while (
                pads.any { android.view.InputDevice.getDevice(it.id) != null } &&
                    SystemClock.elapsedRealtime() < deadline
            ) SystemClock.sleep(20)
            assertTrue(
                "External virtual gamepad removal occurred",
                pads.none { android.view.InputDevice.getDevice(it.id) != null },
            )
            SystemClock.sleep(100)
            main {
                val session = state(activity)
                assertFalse("Removed P1 controller cannot keep firing", session.input.fire)
                assertFalse("Removed P2 controller cannot keep firing", session.input2.fire)
                assertEquals(0.0, session.input.stickX, 0.0)
                assertEquals(0.0, session.input2.stickX, 0.0)
            }
        } finally {
            main { activity.finish() }
        }
    }

    @Test
    fun allFiveModesRenderMoveFirePauseAndRotate() {
        val activity = launch()
        try {
            val session = main { state(activity) }
            for (mode in GameSession.modes.keys) {
                main {
                    session.leave()
                    session.publicSelected = false
                    session.botCount = 0
                    session.localSelected = true
                    session.selectMode(mode)
                }
                // The menu animates continuously; wait for PLAY, not for rendering to stop.
                val configurator = Configurator.getInstance()
                val idleTimeout = configurator.waitForIdleTimeout
                configurator.waitForIdleTimeout = 0
                try {
                    val play =
                        UiDevice.getInstance(instrumentation).findObject(UiSelector().text("开始"))
                    assertTrue("Native Play button is present for $mode", play.waitForExists(2000))
                    tap(play)
                } finally {
                    configurator.waitForIdleTimeout = idleTimeout
                }
                awaitPlaying(activity)
                main {
                    assertEquals(Screen.PLAYING, session.screen)
                    session.input = GameInput(stickX = 1.0, fire = true)
                }
                SystemClock.sleep(150)
                if (mode == "infinity") {
                    instrumentation.sendKeySync(
                        KeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_DPAD_LEFT),
                    )
                    main {
                        assertTrue(
                            "P2 keyboard route: screen=${session.screen}, id=${session.localID2}, input=${session.input}, second=${session.input2}",
                            session.input2.left,
                        )
                        assertFalse(session.input.left)
                    }
                    instrumentation.sendKeySync(
                        KeyEvent(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_DPAD_LEFT),
                    )
                    main { assertFalse(session.input2.left) }
                }
                SystemClock.sleep(900)
                main {
                    assertEquals(Screen.PLAYING, session.screen)
                    val stage =
                        MainActivity::class.java.getDeclaredField("stage").run {
                            isAccessible = true
                            get(activity) as View
                        }
                    val header =
                        MainActivity::class.java.getDeclaredField("header").run {
                            isAccessible = true
                            get(activity) as View
                        }
                    assertTrue(
                        "$mode arena keeps usable height below native chrome",
                        stage.height > 0,
                    )
                    assertTrue(
                        "Horizontal header spacers cannot consume the window height",
                        header.height < 100 * activity.resources.displayMetrics.density,
                    )
                    assertTrue("$mode simulation advances", session.snapshot.tick > 10)
                    assertStatusAboveArena(activity)
                    assertEquals(2, session.localID2)
                    assertTrue(session.snapshot.tanks.any { it.id == session.localID2 && !it.bot })
                    assertTrue(session.snapshot.tanks.all { it.x.isFinite() && it.y.isFinite() })
                    assertEquals(mode == "infinity", session.snapshot.world == null)
                    session.pause(true)
                }
                screenshot("$mode-portrait")
                val tick = main { session.snapshot.tick }
                SystemClock.sleep(120)
                main {
                    assertEquals("Pause freezes local physics", tick, session.snapshot.tick)
                    session.pause(false)
                }
                main { activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE }
                SystemClock.sleep(
                    500,
                ) // Let the system rotation animation finish before visual evidence.
                screenshot("$mode-landscape")
                main {
                    assertEquals(Screen.PLAYING, session.screen)
                    assertStatusAboveArena(activity)
                    assertTrue(activity.window.decorView.width > activity.window.decorView.height)
                    assertNotNull(activity.findViewById<View>(android.R.id.content))
                    activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
                }
                SystemClock.sleep(200)
            }
        } finally {
            main { activity.finish() }
        }
    }

    @Test
    fun pairedTouchKeyboardAndMouseControlIndependentTanks() {
        val activity = launch()
        try {
            val session = main { state(activity) }
            main {
                session.callsign = "ABCDEFGHIJKLMNOP"
                session.localCallsign = "Wide界界界界界界界界界界界界"
            }
            for (mode in GameSession.modes.keys) for (landscape in listOf(false, true)) {
                main {
                    session.leave()
                    session.localSelected = true
                    session.botCount = 0
                    session.selectMode(mode)
                    session.play()
                    activity.requestedOrientation =
                        if (landscape) ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE
                        else ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
                }
                awaitPlaying(activity)
                SystemClock.sleep(600)
                main {
                    val view =
                        MainActivity::class.java.getDeclaredField("arena").run {
                            isAccessible = true
                            get(activity) as NativeArenaView
                        }
                    fun point(name: String) =
                        NativeArenaView::class.java.getDeclaredField(name).run {
                            isAccessible = true
                            getFloat(view)
                        } * view.resources.displayMetrics.density
                    fun key(code: Int, down: Boolean) {
                        val now = SystemClock.uptimeMillis()
                        activity.dispatchKeyEvent(
                            KeyEvent(
                                now,
                                now,
                                if (down) KeyEvent.ACTION_DOWN else KeyEvent.ACTION_UP,
                                code,
                                0,
                                0,
                                0,
                                0,
                                0,
                                android.view.InputDevice.SOURCE_KEYBOARD,
                            ),
                        )
                    }
                    fun touch(action: Int) {
                        val now = SystemClock.uptimeMillis()
                        android.view.MotionEvent.obtain(
                                now,
                                now,
                                action,
                                point("fireX") + 30 * view.resources.displayMetrics.density,
                                point("fireY"),
                                0,
                            )
                            .let {
                                view.onTouchEvent(it)
                                it.recycle()
                            }
                    }
                    var mouseDirection = 1.0
                    fun mouse(action: Int, buttons: Int = 0) {
                        val properties =
                            android.view.MotionEvent.PointerProperties().apply {
                                id = 0
                                toolType = android.view.MotionEvent.TOOL_TYPE_MOUSE
                            }
                        val location = IntArray(2).also(view::getLocationInWindow)
                        val distance = 35 * view.resources.displayMetrics.density
                        mouseDirection =
                            if (point("mouseTankX") + distance < view.width) 1.0 else -1.0
                        val coordinates =
                            android.view.MotionEvent.PointerCoords().apply {
                                x =
                                    location[0] +
                                        point("mouseTankX") +
                                        (distance * mouseDirection).toFloat()
                                y = location[1] + point("mouseTankY")
                            }
                        val now = SystemClock.uptimeMillis()
                        val event =
                            android.view.MotionEvent.obtain(
                                now,
                                now,
                                action,
                                1,
                                arrayOf(properties),
                                arrayOf(coordinates),
                                0,
                                buttons,
                                1f,
                                1f,
                                0,
                                0,
                                android.view.InputDevice.SOURCE_MOUSE,
                                0,
                            )
                        try {
                            if (action == android.view.MotionEvent.ACTION_HOVER_MOVE)
                                activity.dispatchGenericMotionEvent(event)
                            else activity.dispatchTouchEvent(event)
                        } finally {
                            event.recycle()
                        }
                    }
                    touch(android.view.MotionEvent.ACTION_DOWN)
                    assertTrue("Touch belongs to P1", session.input.fire)
                    assertFalse(session.input2.fire)
                    key(KeyEvent.KEYCODE_W, true)
                    key(KeyEvent.KEYCODE_Q, true)
                    assertFalse(session.input.forward)
                    assertTrue(session.input2.forward)
                    assertTrue(session.input2.fire)
                    key(KeyEvent.KEYCODE_Q, false)
                    mouse(android.view.MotionEvent.ACTION_HOVER_MOVE)
                    assertFalse(session.input2.aimOnly)
                    assertFalse(
                        "Mouse aim preserves held keyboard throttle",
                        session.input2.snapAim,
                    )
                    assertTrue(session.input2.forward)
                    assertEquals(0.0, session.input2.stickX, .001)
                    assertEquals(mouseDirection, session.input2.aimX, .001)
                    key(KeyEvent.KEYCODE_D, true)
                    assertTrue("Keyboard turns P2's hull while aiming", session.input2.right)
                    assertEquals(
                        "Turning retains the mouse target",
                        mouseDirection,
                        session.input2.aimX,
                        .001,
                    )
                    key(KeyEvent.KEYCODE_D, false)
                    key(KeyEvent.KEYCODE_W, false)
                    mouse(
                        android.view.MotionEvent.ACTION_DOWN,
                        android.view.MotionEvent.BUTTON_PRIMARY,
                    )
                    assertFalse(session.input2.snapAim)
                    assertEquals(
                        "Stationary mouse aim is independent",
                        mouseDirection,
                        session.input2.aimX,
                        .001,
                    )
                    assertTrue("Mouse fire belongs to P2", session.input2.fire)
                    assertTrue("Mouse cannot release P1 touch", session.input.fire)
                    mouse(android.view.MotionEvent.ACTION_UP)
                    assertFalse(session.input2.fire)
                    assertTrue(session.input.fire)
                    touch(android.view.MotionEvent.ACTION_UP)
                    assertFalse(session.input.fire)
                    mouse(
                        android.view.MotionEvent.ACTION_DOWN,
                        android.view.MotionEvent.BUTTON_PRIMARY,
                    )
                    assertEquals(
                        "P2 mouse input cannot clear P1's retained touch aim",
                        1.0,
                        session.input.aimX,
                        .001,
                    )
                    touch(android.view.MotionEvent.ACTION_DOWN)
                    key(KeyEvent.KEYCODE_W, true)
                    val devices =
                        MainActivity::class.java.getDeclaredField("controllerDevices").run {
                            isAccessible = true
                            get(activity) as android.hardware.input.InputManager.InputDeviceListener
                        }
                    devices.onInputDeviceRemoved(-1)
                    assertTrue(
                        "Disconnecting external input keeps P1 touch held",
                        session.input.fire,
                    )
                    assertFalse(
                        "Disconnected keyboard cannot keep P2 moving",
                        session.input2.forward,
                    )
                    assertFalse("Disconnected mouse cannot keep P2 firing", session.input2.fire)
                    touch(android.view.MotionEvent.ACTION_UP)
                    mouse(
                        android.view.MotionEvent.ACTION_DOWN,
                        android.view.MotionEvent.BUTTON_PRIMARY,
                    )
                    activity.onWindowFocusChanged(false)
                    assertFalse(session.input.fire)
                    assertFalse(session.input2.fire)
                    activity.onWindowFocusChanged(true)
                    for ((id, power) in
                        listOf(session.localID to "rapid", session.localID2 to "cannon")) {
                        session.authoritativeSnapshot.tanks
                            .firstOrNull { it.id == id }
                            ?.let { tank ->
                                com.leqra.core.PracticeArena.applyPower(tank, power)
                                com.leqra.core.PracticeArena.applyPower(tank, "shield")
                                com.leqra.core.PracticeArena.applyPower(tank, "speed")
                                com.leqra.core.PracticeArena.applyPower(
                                    tank,
                                    if (id == session.localID2) "starman" else "ghost",
                                )
                                tank.spawnProtected = false
                                tank.invulnerable = 0.0
                            }
                    }
                }
                SystemClock.sleep(200)
                screenshot("p2-input-$mode-${if (landscape) "landscape" else "portrait"}")
            }
        } finally {
            main { activity.finish() }
        }
    }

    @Test
    fun mouseTurretAimKeepsKeyboardHullControls() {
        val activity = launch()
        try {
            val session = main { state(activity) }
            val view = main {
                session.localSelected = false
                session.botCount = 0
                session.selectMode("infinity")
                session.play()
                MainActivity::class.java.getDeclaredField("arena").run {
                    isAccessible = true
                    get(activity) as NativeArenaView
                }
            }
            awaitPlaying(activity)
            main {
                session.authoritativeSnapshot.tanks
                    .first { it.id == session.localID }
                    .apply {
                        angle = 0.0
                        bodyAngle = 0.0
                        independentAim = false
                        ghostTime = 60.0
                        invulnerable = 60.0
                        spawnProtected = false
                        com.leqra.core.PracticeArena.applyPower(this, "cannon")
                    }
            }
            SystemClock.sleep(150)
            fun key(code: Int, down: Boolean) = main {
                activity.dispatchKeyEvent(
                    KeyEvent(if (down) KeyEvent.ACTION_DOWN else KeyEvent.ACTION_UP, code),
                )
            }
            fun mouse(action: Int, buttons: Int = 0) = main {
                fun point(name: String) =
                    NativeArenaView::class.java.getDeclaredField(name).run {
                        isAccessible = true
                        getFloat(view)
                    } * view.resources.displayMetrics.density
                val properties =
                    MotionEvent.PointerProperties().apply {
                        id = 0
                        toolType = MotionEvent.TOOL_TYPE_MOUSE
                    }
                val coordinates =
                    MotionEvent.PointerCoords().apply {
                        x = point("mouseTankX")
                        y = point("mouseTankY") - 70 * view.resources.displayMetrics.density
                    }
                val now = SystemClock.uptimeMillis()
                val event =
                    MotionEvent.obtain(
                        now,
                        now,
                        action,
                        1,
                        arrayOf(properties),
                        arrayOf(coordinates),
                        0,
                        buttons,
                        1f,
                        1f,
                        0,
                        0,
                        InputDevice.SOURCE_MOUSE,
                        0,
                    )
                try {
                    if (action == MotionEvent.ACTION_HOVER_MOVE) view.onHoverEvent(event)
                    else view.onTouchEvent(event)
                } finally {
                    event.recycle()
                }
            }
            val startX = main { session.authoritativeSnapshot.tanks.first().x }
            val startY = main { session.authoritativeSnapshot.tanks.first().y }
            mouse(MotionEvent.ACTION_HOVER_MOVE)
            key(KeyEvent.KEYCODE_DPAD_UP, true)
            await("Up drives the hull east while the mouse aims north") {
                val tank = session.authoritativeSnapshot.tanks.first()
                tank.x > startX + 8 && tank.independentAim && abs(tank.angle + Math.PI / 2) < .03
            }
            main {
                val tank = session.authoritativeSnapshot.tanks.first()
                assertEquals("Mouse aiming does not steer the hull", 0.0, tank.bodyAngle, .03)
                assertEquals(startY, tank.y, .1)
                assertEquals(0.0, session.input.stickX, 0.0)
                assertEquals(0.0, session.input.stickY, 0.0)
            }
            key(KeyEvent.KEYCODE_DPAD_RIGHT, true)
            await("Right turns the hull without moving the mouse target") {
                val tank = session.authoritativeSnapshot.tanks.first()
                tank.bodyAngle > .35 && tank.independentAim && abs(tank.angle + Math.PI / 2) < .03
            }
            key(KeyEvent.KEYCODE_DPAD_RIGHT, false)
            key(KeyEvent.KEYCODE_DPAD_UP, false)
            mouse(MotionEvent.ACTION_DOWN, MotionEvent.BUTTON_PRIMARY)
            await("Mouse fire follows the turret rather than the hull") {
                session.authoritativeSnapshot.bullets.any {
                    it.owner == session.localID && it.vy < 0 && abs(it.vx) < abs(it.vy) * .03
                }
            }
            mouse(MotionEvent.ACTION_UP)
            mouse(MotionEvent.ACTION_HOVER_EXIT)
            key(KeyEvent.KEYCODE_DPAD_DOWN, true)
            main {
                assertTrue("Down retains reverse throttle", session.input.reverse)
                assertEquals("Leaving the arena clears pointer aim", 0.0, session.input.aimX, 0.0)
                assertEquals(0.0, session.input.aimY, 0.0)
            }
            key(KeyEvent.KEYCODE_DPAD_DOWN, false)
            fun touch(action: Int, fire: Boolean = true, stick: Boolean = false) = main {
                fun point(name: String) =
                    NativeArenaView::class.java.getDeclaredField(name).run {
                        isAccessible = true
                        getFloat(view)
                    } * view.resources.displayMetrics.density
                val now = SystemClock.uptimeMillis()
                val event =
                    MotionEvent.obtain(
                        now,
                        now,
                        action,
                        point(if (stick) "stickX" else if (fire) "fireX" else "aimTankX") +
                            30 * view.resources.displayMetrics.density,
                        point(if (stick) "stickY" else if (fire) "fireY" else "aimTankY"),
                        0,
                    )
                try {
                    view.onTouchEvent(event)
                } finally {
                    event.recycle()
                }
            }
            touch(MotionEvent.ACTION_DOWN)
            mouse(MotionEvent.ACTION_HOVER_MOVE)
            main {
                assertEquals("Held touch Fire keeps aim priority", 1.0, session.input.aimX, .001)
                assertEquals(0.0, session.input.aimY, .001)
            }
            touch(MotionEvent.ACTION_UP)
            mouse(MotionEvent.ACTION_HOVER_MOVE)
            main {
                assertEquals(
                    "Fresh mouse motion replaces released touch aim",
                    0.0,
                    session.input.aimX,
                    .001,
                )
                assertEquals(-1.0, session.input.aimY, .001)
                assertFalse("Switching aim does not keep firing", session.input.fire)
            }
            touch(MotionEvent.ACTION_DOWN, fire = false)
            mouse(MotionEvent.ACTION_HOVER_MOVE)
            main {
                assertTrue("An active direct touch keeps its aim", session.input.snapAim)
                assertEquals(0.0, session.input.aimX, 0.0)
                assertEquals(0.0, session.input.aimY, 0.0)
            }
            touch(MotionEvent.ACTION_UP, fire = false)
            main { assertTrue("Released direct touch retains its aim", session.input.snapAim) }
            mouse(MotionEvent.ACTION_HOVER_MOVE)
            main {
                assertFalse(
                    "Fresh mouse motion replaces released direct touch",
                    session.input.snapAim,
                )
                assertEquals(0.0, session.input.stickX, 0.0)
                assertEquals(0.0, session.input.stickY, 0.0)
                assertEquals(-1.0, session.input.aimY, .001)
            }
            touch(MotionEvent.ACTION_DOWN, fire = false, stick = true)
            mouse(MotionEvent.ACTION_HOVER_MOVE)
            main {
                assertTrue("Active touch steering keeps priority", session.input.stickX > .1)
                assertEquals(0.0, session.input.aimX, 0.0)
                assertEquals(0.0, session.input.aimY, 0.0)
            }
            touch(MotionEvent.ACTION_UP, fire = false, stick = true)
            val pad = main {
                MainActivity::class.java.getDeclaredField("gamepads").run {
                    isAccessible = true
                    (get(activity) as GamepadControls)
                        .apply {
                            updateDevices(listOf(-77), primary = true, secondary = false)
                        }
                        .inputForSeat(0, primary = true, secondary = false)!!
                }
            }
            for (rightStick in listOf(false, true)) {
                main {
                    pad.motion(
                        if (rightStick) 0.0 else 1.0,
                        0.0,
                        if (rightStick) 1.0 else 0.0,
                        0.0,
                        0.0,
                        0.0,
                        0.0,
                    )
                }
                mouse(MotionEvent.ACTION_HOVER_MOVE)
                main {
                    assertEquals(
                        "Gamepad analog steering keeps priority",
                        1.0,
                        session.input.stickX,
                        .001,
                    )
                    assertEquals(0.0, session.input.aimX, 0.0)
                    assertEquals(0.0, session.input.aimY, 0.0)
                }
            }
            main {
                pad.motion(0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0)
                pad.key(KeyEvent.KEYCODE_DPAD_LEFT, down = true, repeat = false)
            }
            mouse(MotionEvent.ACTION_HOVER_MOVE)
            main {
                assertTrue("Gamepad turning keeps priority", session.input.left)
                assertEquals(0.0, session.input.aimX, 0.0)
                assertEquals(0.0, session.input.aimY, 0.0)
                pad.key(KeyEvent.KEYCODE_DPAD_LEFT, down = false, repeat = false)
            }
            mouse(MotionEvent.ACTION_HOVER_MOVE)
            main {
                assertEquals("Neutral gamepad yields to the mouse", -1.0, session.input.aimY, .001)
            }
        } finally {
            main { activity.finish() }
        }
    }

    @Test
    fun hardwareKeyboardMatchesWebAndSeatChangesNeverTransferAHeldShortcut() {
        val activity = launch()
        try {
            main {
                val session = state(activity)
                session.publicSelected = false
                session.botCount = 0
                session.localSelected = false
                session.selectMode("infinity")
                session.play()
                fun key(code: Int, down: Boolean, repeat: Int = 0) {
                    val now = SystemClock.uptimeMillis()
                    activity.dispatchKeyEvent(
                        KeyEvent(
                            now,
                            now,
                            if (down) KeyEvent.ACTION_DOWN else KeyEvent.ACTION_UP,
                            code,
                            repeat,
                        ),
                    )
                }
                fun seat(id: Int?) =
                    GameSession::class.java.getDeclaredField("localID2").run {
                        isAccessible = true
                        set(session, id)
                    }
                for (code in
                    listOf(
                        KeyEvent.KEYCODE_Q,
                        KeyEvent.KEYCODE_C,
                        KeyEvent.KEYCODE_SPACE,
                        KeyEvent.KEYCODE_ENTER,
                    )) {
                    key(code, true)
                    assertTrue("Solo $code fires P1", session.input.fire)
                    key(code, false)
                    assertFalse(session.input.fire)
                }
                key(KeyEvent.KEYCODE_SPACE, true)
                seat(2)
                key(KeyEvent.KEYCODE_W, true)
                assertFalse(session.input.forward)
                assertTrue(session.input2.forward)
                assertFalse("Old solo Space cannot transfer to P2", session.input2.fire)
                assertFalse(session.input.fire)
                key(KeyEvent.KEYCODE_SPACE, true, repeat = 1)
                assertFalse(
                    "A held key repeat cannot rearm after a seat change",
                    session.input2.fire,
                )
                key(KeyEvent.KEYCODE_SPACE, false)
                for (code in listOf(KeyEvent.KEYCODE_SPACE, KeyEvent.KEYCODE_ENTER)) {
                    key(code, true)
                    assertTrue("Paired $code belongs to P2", session.input2.fire)
                    assertFalse(session.input.fire)
                    key(code, false)
                    assertFalse(session.input2.fire)
                }
                for (code in listOf(KeyEvent.KEYCODE_Q, KeyEvent.KEYCODE_C)) {
                    key(code, true)
                    assertFalse(session.input.fire)
                    assertTrue(session.input2.fire)
                    key(code, false)
                }
                key(KeyEvent.KEYCODE_DPAD_UP, true)
                assertTrue(session.input2.forward)
                assertFalse(session.input.forward)
                key(KeyEvent.KEYCODE_DPAD_UP, false)
                key(KeyEvent.KEYCODE_SPACE, true)
                seat(null)
                key(KeyEvent.KEYCODE_A, true)
                assertFalse(
                    "Removing P2 cannot turn its Space hold into P1 fire",
                    session.input.fire,
                )
                key(KeyEvent.KEYCODE_SPACE, true, repeat = 1)
                assertFalse(session.input.fire)
                key(KeyEvent.KEYCODE_SPACE, false)
                key(KeyEvent.KEYCODE_SPACE, true)
                assertTrue(session.input.fire)
                activity.onWindowFocusChanged(false)
                assertFalse(session.input.fire)
                activity.onWindowFocusChanged(true)
                key(KeyEvent.KEYCODE_SPACE, true, repeat = 1)
                assertFalse("Focus restoration requires a new down edge", session.input.fire)
                key(KeyEvent.KEYCODE_SPACE, false)
                key(KeyEvent.KEYCODE_ENTER, true)
                assertTrue(session.input.fire)
                key(KeyEvent.KEYCODE_ENTER, false)
            }
        } finally {
            main { activity.finish() }
        }
    }

    @Test
    fun finalPowerUpTapNeverAlsoFiresStandardAmmo() {
        val activity = launch()
        try {
            val session = main { state(activity) }
            val view = main {
                MainActivity::class.java.getDeclaredField("arena").run {
                    isAccessible = true
                    get(activity) as NativeArenaView
                }
            }
            for (fixed in listOf(false, true)) for (weapon in
                listOf("rapid", "scatter", "homing", "grenade", "laser", "cannon")) {
                lateinit var practice: com.leqra.core.PracticeArena
                main {
                    view.resetControls()
                    practice =
                        com.leqra.core.PracticeArena(
                            42,
                            "TAP",
                            0,
                            0,
                            world =
                                if (fixed) com.leqra.core.ArenaWorld(840.0, 840.0, 10, 10)
                                else null,
                        )
                    practice.snapshot.tanks.first().apply {
                        x = 420.0
                        y = 420.0
                        invulnerable = 3600.0
                        spawnProtected = false
                        com.leqra.core.PracticeArena.applyPower(this, weapon)
                        charges = 1
                        machineRounds = 1
                    }
                    fun set(name: String, value: Any?) =
                        GameSession::class.java.getDeclaredField(name).run {
                            isAccessible = true
                            set(session, value)
                        }
                    set("practice", practice)
                    set("fixed", null)
                    set("online", false)
                    set("screen", Screen.PLAYING)
                    set("infinity", !fixed)
                    set("localID", 1)
                    set("maze", practice.maze)
                    set("snapshot", practice.snapshot)
                    session.mode = if (fixed) "elimination" else "infinity"
                    session.rules = RoomRules.localDefaults(session.mode)
                    session.input = GameInput()
                    session.changed(true)
                }
                SystemClock.sleep(150)
                var downTime = 0L
                fun touch(action: Int) = main {
                    val now = SystemClock.uptimeMillis()
                    if (action == MotionEvent.ACTION_DOWN) downTime = now
                    fun coordinate(name: String) =
                        NativeArenaView::class.java.getDeclaredField(name).run {
                            isAccessible = true
                            getFloat(view) * view.resources.displayMetrics.density
                        }
                    val event =
                        MotionEvent.obtain(
                            downTime,
                            now,
                            action,
                            coordinate("fireX") + 30 * view.resources.displayMetrics.density,
                            coordinate("fireY"),
                            0,
                        )
                    try {
                        assertTrue(view.onTouchEvent(event))
                    } finally {
                        event.recycle()
                    }
                }
                touch(MotionEvent.ACTION_DOWN)
                SystemClock.sleep(100)
                touch(MotionEvent.ACTION_UP)
                SystemClock.sleep(450)
                main {
                    assertEquals(
                        "Final $weapon charge is consumed",
                        "",
                        practice.snapshot.tanks.first().power,
                    )
                    assertFalse(
                        "A short final $weapon tap also fired standard ammo, fixed=$fixed",
                        practice.snapshot.bullets.any { it.kind.isEmpty() },
                    )
                }
                if (weapon == "grenade") {
                    touch(MotionEvent.ACTION_DOWN)
                    SystemClock.sleep(50)
                    touch(MotionEvent.ACTION_UP)
                }
                touch(MotionEvent.ACTION_DOWN)
                SystemClock.sleep(1100)
                touch(MotionEvent.ACTION_UP)
                main {
                    assertTrue(
                        "Held fire continues after $weapon reload, fixed=$fixed",
                        practice.snapshot.bullets.any { it.kind.isEmpty() },
                    )
                }
            }
        } finally {
            main { activity.finish() }
        }
    }

    @Test
    fun touchAndKeyboardFireRemainHeldUntilBothSourcesRelease() {
        val activity = launch()
        try {
            main {
                val session = state(activity)
                session.publicSelected = false
                session.botCount = 0
                session.selectMode("infinity")
                session.play()
            }
            SystemClock.sleep(200)
            main {
                val session = state(activity)
                val view =
                    MainActivity::class.java.getDeclaredField("arena").run {
                        isAccessible = true
                        get(activity) as NativeArenaView
                    }
                val density = view.resources.displayMetrics.density
                val x =
                    NativeArenaView::class
                        .java
                        .getDeclaredField("fireX")
                        .apply { isAccessible = true }
                        .getFloat(view) * density + 30 * density
                val y =
                    NativeArenaView::class
                        .java
                        .getDeclaredField("fireY")
                        .apply { isAccessible = true }
                        .getFloat(view) * density
                fun touch(action: Int) {
                    val now = SystemClock.uptimeMillis()
                    android.view.MotionEvent.obtain(now, now, action, x, y, 0).let {
                        view.onTouchEvent(it)
                        it.recycle()
                    }
                }
                fun key(down: Boolean) {
                    activity.dispatchKeyEvent(
                        KeyEvent(
                            if (down) KeyEvent.ACTION_DOWN else KeyEvent.ACTION_UP,
                            KeyEvent.KEYCODE_Q,
                        ),
                    )
                }
                key(true)
                touch(android.view.MotionEvent.ACTION_DOWN)
                assertTrue(session.input.fire)
                touch(android.view.MotionEvent.ACTION_UP)
                assertTrue(
                    "Releasing touch cannot release the held keyboard Fire",
                    session.input.fire,
                )
                key(false)
                assertFalse(session.input.fire)
                touch(android.view.MotionEvent.ACTION_DOWN)
                key(true)
                key(false)
                assertTrue("Releasing keyboard cannot release held touch Fire", session.input.fire)
                touch(android.view.MotionEvent.ACTION_UP)
                assertFalse(session.input.fire)
                // An independent touch joystick must also survive keyboard button changes.
                view.input.stickX = .8
                view.input.stickY = -.4
                view.onInput?.invoke(view.input.copy())
                key(true)
                assertEquals(.8, session.input.stickX, 0.0)
                assertEquals(-.4, session.input.stickY, 0.0)
                assertTrue(session.input.touchAim)
                key(false)
                view.resetControls()
                assertFalse(session.input.fire)
            }
        } finally {
            main { activity.finish() }
        }
    }

    @Test
    fun onlineTurretAimAndFireUseIndependentHeadings() {
        org.junit.Assume.assumeNotNull(testServer)
        val activity = launch()
        val reports = org.json.JSONArray()
        try {
            val session = main { state(activity) }
            var serial = 200_000
            for (mode in listOf("infinity", "elimination")) {
                main {
                    session.leave()
                    session.publicSelected = false
                    session.localSelected = false
                    session.botCount = 1
                    session.selectMode(mode)
                    session.share()
                }
                await("The real room connection is ready") {
                    session.network.connected && session.roomCode != null && session.room != null
                }
                main { session.play() }
                awaitPlaying(activity)
                val name = main { session.callsign }
                val code = main { session.roomCode }
                fun fixture(
                    open: Boolean = true,
                    ghost: Boolean = false,
                    read: Boolean = false,
                ): org.json.JSONObject {
                    val body =
                        org.json
                            .JSONObject()
                            .put("name", name)
                            .put("code", code)
                            .put("infinity", mode == "infinity")
                            .put("open", open)
                            .put("ghost", ghost)
                            .put("gap", if (ghost) 1 else 0)
                            .put("bodyAngle", if (ghost) Math.PI / 2 else 0)
                            .put("read", read)
                            .put("serial", if (read) serial else ++serial)
                    val connection =
                        java.net.URL("$server/_fixture/muzzle").openConnection()
                            as java.net.HttpURLConnection
                    connection.requestMethod = "POST"
                    connection.connectTimeout = 5000
                    connection.readTimeout = 5000
                    connection.doOutput = true
                    connection.setRequestProperty("Content-Type", "application/json")
                    return try {
                        connection.outputStream.use { it.write(body.toString().toByteArray()) }
                        check(connection.responseCode == 200) {
                            "Fixture HTTP ${connection.responseCode}"
                        }
                        org.json.JSONObject(
                            connection.inputStream.bufferedReader().use { it.readText() },
                        )
                    } finally {
                        connection.disconnect()
                    }
                }
                fun serverState(
                    message: String,
                    ready: (org.json.JSONObject) -> Boolean,
                ): org.json.JSONObject {
                    val deadline = SystemClock.elapsedRealtime() + 5000
                    var last = fixture(read = true)
                    while (!ready(last) && SystemClock.elapsedRealtime() < deadline) {
                        SystemClock.sleep(20)
                        last = fixture(read = true)
                    }
                    assertTrue("$message: $last", ready(last))
                    return last
                }
                for (landscape in listOf(false, true)) {
                    main {
                        activity.requestedOrientation =
                            if (landscape) ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE
                            else ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
                    }
                    await("The requested orientation is active") {
                        activity.resources.configuration.orientation ==
                            if (landscape) android.content.res.Configuration.ORIENTATION_LANDSCAPE
                            else android.content.res.Configuration.ORIENTATION_PORTRAIT
                    }
                    val view = main {
                        MainActivity::class.java.getDeclaredField("arena").run {
                            isAccessible = true
                            get(activity) as NativeArenaView
                        }
                    }
                    main { view.resetControls() }
                    val start = fixture()
                    await("The native client receives the arranged server position") {
                        session.authoritativeSnapshot.tanks.any {
                            it.id == session.localID &&
                                it.spawnSerial == serial &&
                                abs(it.x - start.getDouble("x")) < 1 &&
                                abs(it.y - start.getDouble("y")) < 1
                        }
                    }
                    val density = view.resources.displayMetrics.density
                    fun point(name: String): Float = main {
                        NativeArenaView::class.java.getDeclaredField(name).run {
                            isAccessible = true
                            getFloat(view) * density
                        }
                    }
                    data class Finger(val id: Int, val x: Float, val y: Float)
                    val fire = Finger(10, point("fireX"), point("fireY"))
                    val aimed = fire.copy(y = fire.y - 32 * density)
                    val stick = Finger(20, point("stickX") + 24 * density, point("stickY"))
                    val down = SystemClock.uptimeMillis()
                    fun touch(action: Int, vararg fingers: Finger) = main {
                        val properties =
                            fingers
                                .map { finger ->
                                    MotionEvent.PointerProperties().apply {
                                        id = finger.id
                                        toolType = MotionEvent.TOOL_TYPE_FINGER
                                    }
                                }
                                .toTypedArray()
                        val coordinates =
                            fingers
                                .map { finger ->
                                    MotionEvent.PointerCoords().apply {
                                        x = finger.x
                                        y = finger.y
                                        pressure = 1f
                                        size = 1f
                                    }
                                }
                                .toTypedArray()
                        val event =
                            MotionEvent.obtain(
                                down,
                                SystemClock.uptimeMillis(),
                                action,
                                fingers.size,
                                properties,
                                coordinates,
                                0,
                                0,
                                1f,
                                1f,
                                0,
                                0,
                                InputDevice.SOURCE_TOUCHSCREEN,
                                0,
                            )
                        try {
                            assertTrue(view.onTouchEvent(event))
                        } finally {
                            event.recycle()
                        }
                    }
                    touch(MotionEvent.ACTION_DOWN, fire)
                    touch(MotionEvent.ACTION_MOVE, aimed)
                    touch(
                        MotionEvent.ACTION_POINTER_DOWN or
                            (1 shl MotionEvent.ACTION_POINTER_INDEX_SHIFT),
                        aimed,
                        stick,
                    )
                    SystemClock.sleep(500)
                    val driving =
                        serverState("Server keeps drive and aim independent") {
                            val input = it.optJSONObject("input")
                            input != null &&
                                input.optDouble("stickX") > .1 &&
                                input.optDouble("aimY") < -.9
                        }
                    assertTrue(driving.getDouble("x") > start.getDouble("x") + 10)
                    assertEquals(start.getDouble("y"), driving.getDouble("y"), .1)
                    assertEquals(0.0, driving.getDouble("bodyAngle"), .01)
                    assertEquals(-Math.PI / 2, driving.getDouble("angle"), .01)
                    assertEquals(0, driving.getInt("shots"))
                    assertFalse(driving.getJSONObject("input").getBoolean("fire"))
                    touch(
                        MotionEvent.ACTION_POINTER_UP or
                            (1 shl MotionEvent.ACTION_POINTER_INDEX_SHIFT),
                        aimed,
                        stick,
                    )
                    touch(MotionEvent.ACTION_UP, aimed)
                    fixture()
                    serverState("Retained aim reaches the fresh server pose") {
                        it.optBoolean("independentAim") &&
                            abs(it.getDouble("angle") + Math.PI / 2) < .01
                    }
                    touch(MotionEvent.ACTION_DOWN, fire)
                    touch(MotionEvent.ACTION_UP, fire)
                    val fired =
                        serverState("A real tap creates a server projectile") {
                            it.getInt("shots") > 0
                        }
                    val bullet = fired.getJSONArray("bullets").getJSONObject(0)
                    assertTrue(bullet.getDouble("vy") < 0)
                    assertEquals(0.0, bullet.getDouble("vx"), .001)
                    assertEquals(fired.getDouble("x"), bullet.getDouble("x"), .01)
                    assertTrue(bullet.getDouble("y") < fired.getDouble("y") - 20)
                    touch(MotionEvent.ACTION_DOWN, fire)
                    SystemClock.sleep(750)
                    val held =
                        serverState("Holding the center fires continuously online") {
                            it.getInt("shots") >= fired.getInt("shots") + 2
                        }
                    touch(MotionEvent.ACTION_UP, fire)
                    touch(MotionEvent.ACTION_DOWN, fire)
                    touch(MotionEvent.ACTION_MOVE, fire.copy(x = fire.x + 32 * density))
                    touch(MotionEvent.ACTION_UP, fire.copy(x = fire.x + 32 * density))
                    val wallSetup = fixture(open = false, ghost = true)
                    serverState("The independent turret aims across the Ghost wall") {
                        it.optBoolean("independentAim") &&
                            abs(it.getDouble("bodyAngle") - Math.PI / 2) < .01 &&
                            abs(it.getDouble("angle")) < .01
                    }
                    touch(MotionEvent.ACTION_DOWN, fire)
                    touch(MotionEvent.ACTION_UP, fire)
                    val ghost =
                        serverState("Ghost fires from the wall-facing barrel") {
                            it.getInt("shots") > 0
                        }
                    val reflected = ghost.getJSONArray("bullets").getJSONObject(0)
                    assertTrue(reflected.getDouble("vx") < 0)
                    assertEquals(0.0, reflected.getDouble("vy"), .001)
                    assertTrue(reflected.getInt("bounces") > 0)
                    assertTrue(reflected.getDouble("x") < wallSetup.getDouble("wallX"))
                    reports.put(
                        org.json
                            .JSONObject()
                            .put("mode", mode)
                            .put("landscape", landscape)
                            .put("driving", driving)
                            .put("fired", fired)
                            .put("held", held)
                            .put("ghost", ghost),
                    )
                    screenshot("online-turret-$mode-${if (landscape) "landscape" else "portrait"}")
                    main { view.resetControls() }
                }
            }
            File(
                    instrumentation.targetContext.getExternalFilesDir(null),
                    "online-turret-checks.json",
                )
                .writeText(reports.toString(2))
        } finally {
            main {
                state(activity).leave()
                activity.finish()
            }
        }
    }

    private fun assertStatusAboveArena(activity: MainActivity) {
        fun view(name: String) =
            MainActivity::class.java.getDeclaredField(name).run {
                isAccessible = true
                get(activity) as View
            }
        val header = view("header")
        val loadout = view("loadout")
        val stage = view("stage")
        assertSame("Status and arena share the top-level layout", stage.parent, loadout.parent)
        assertTrue("Status is visible", loadout.visibility == View.VISIBLE && loadout.height > 0)
        assertTrue("Status sits below the header", loadout.top >= header.bottom)
        assertTrue("Status stays above the arena and touch controls", loadout.bottom <= stage.top)
    }

    @Test
    fun immersiveArenaKeepsTabletHeaderCombinedAndPhoneStatusSeparate() {
        val activity = launch()
        try {
            val session = main { state(activity) }
            val tablet = main { activity.resources.configuration.smallestScreenWidthDp >= 600 }
            fun verify() = main {
                fun view(name: String) =
                    MainActivity::class.java.getDeclaredField(name).run {
                        isAccessible = true
                        get(activity) as View
                    }
                val root = view("root") as ViewGroup
                val header = view("header")
                val status = view("statusLine")
                val stage = view("stage")
                val loadout = view("loadout")
                assertEquals(1, descendants(root).count { it is NativeStatusView })
                assertTrue("Arena status is visible", status.isShown && status.height > 0)
                if (tablet) {
                    assertTrue(
                        "Tablet status is one scrolling row",
                        status.parent is android.widget.HorizontalScrollView,
                    )
                    assertSame(
                        "Tablets combine status with the top header",
                        header,
                        (status.parent as View).parent,
                    )
                    assertTrue(status.height <= header.height)
                } else {
                    assertTrue(
                        "Phone arena status sits below the main header",
                        status.top >= header.bottom,
                    )
                    assertTrue("Phone status stays above the arena", status.bottom <= stage.top)
                }
                if (session.screen == Screen.READY) {
                    val density = activity.resources.displayMetrics.density
                    val inset = (9 * density + .5f).toInt()
                    fun safe(name: String) =
                        MainActivity::class.java.getDeclaredField(name).run {
                            isAccessible = true
                            getInt(activity)
                        }
                    val margins = stage.layoutParams as ViewGroup.MarginLayoutParams
                    assertEquals(inset + safe("safeLeft"), margins.leftMargin)
                    assertEquals(inset + safe("safeRight"), margins.rightMargin)
                    assertEquals(inset, margins.topMargin)
                    assertEquals(inset + safe("safeBottom"), margins.bottomMargin)
                    assertEquals(
                        root.height - root.paddingBottom,
                        stage.bottom + margins.bottomMargin,
                    )
                    assertTrue("Ready preview has rounded corners", stage.clipToOutline)
                    val outline = android.graphics.Outline()
                    stage.outlineProvider.getOutline(stage, outline)
                    assertEquals(inset.toFloat(), outline.radius, .1f)
                    val arena = view("arena") as NativeArenaView
                    val viewport =
                        NativeArenaView::class.java.getDeclaredField("fullViewport").run {
                            isAccessible = true
                            get(arena) as android.graphics.RectF
                        }
                    assertEquals(
                        "Preview fills its inset frame",
                        arena.width / density,
                        viewport.right,
                        .5f,
                    )
                    assertEquals(
                        "Preview fills the frame height",
                        arena.height / density,
                        viewport.bottom,
                        .5f,
                    )
                    val scroll = view("readyScroll") as android.widget.ScrollView
                    val holder = scroll.getChildAt(0) as ViewGroup
                    val panel = holder.getChildAt(0)
                    assertEquals(
                        "The menu remains centered",
                        holder.width / 2f,
                        panel.left + panel.width / 2f,
                        1f,
                    )
                }
                if (session.screen == Screen.PLAYING) {
                    assertEquals(tablet, (loadout as NativeHudView).inline)
                    val margins = stage.layoutParams as ViewGroup.MarginLayoutParams
                    assertEquals(
                        0,
                        margins.leftMargin +
                            margins.rightMargin +
                            margins.topMargin +
                            margins.bottomMargin,
                    )
                    assertTrue("Loadout stays above the arena", loadout.bottom <= stage.top)
                    assertTrue("Main header stays above the loadout", header.bottom <= loadout.top)
                    assertTrue("The live arena has rounded corners", stage.clipToOutline)
                    assertEquals(
                        android.graphics.Color.TRANSPARENT,
                        activity.window.navigationBarColor,
                    )
                    if (android.os.Build.VERSION.SDK_INT >= 29)
                        assertFalse(activity.window.isNavigationBarContrastEnforced)
                    val outline = android.graphics.Outline()
                    stage.outlineProvider.getOutline(stage, outline)
                    assertEquals(
                        (9 * activity.resources.displayMetrics.density + .5f).toInt().toFloat(),
                        outline.radius,
                        .1f,
                    )
                    val arena = view("arena") as NativeArenaView
                    fun rectangle(name: String) =
                        NativeArenaView::class.java.getDeclaredField(name).run {
                            isAccessible = true
                            get(arena) as android.graphics.RectF
                        }
                    val viewport = rectangle("fullViewport")
                    val controls = rectangle("controlViewport")
                    val safe = rectangle("safe")
                    val density = activity.resources.displayMetrics.density
                    assertEquals(
                        "Maze fills the arena width after rotation",
                        arena.width / density,
                        viewport.right,
                        .5f,
                    )
                    assertEquals(
                        "Maze includes the lower gesture area",
                        arena.height / density,
                        viewport.bottom,
                        .5f,
                    )
                    assertTrue(
                        "Touch controls stay above the gesture area",
                        controls.bottom <= arena.height / density - safe.bottom + .5f,
                    )
                }
                assertEquals(
                    1,
                    descendants(root).filterIsInstance<TextView>().count {
                        it.isShown && "fps:" in it.text.toString()
                    },
                )
                for (text in
                    descendants(status).filterIsInstance<TextView>().filter { it.isShown }) {
                    assertTrue(
                        "Status text stays readable",
                        text.textSize / activity.resources.displayMetrics.scaledDensity >= 10f,
                    )
                }
                for (button in
                    (descendants(header) + descendants(status)).filter {
                        it.isShown && it.isClickable
                    }) {
                    val visible = android.graphics.Rect()
                    assertTrue(
                        "${button.contentDescription} is reachable",
                        button.getGlobalVisibleRect(visible),
                    )
                    assertEquals(button.width, visible.width())
                    assertEquals(button.height, visible.height())
                }
            }
            for (mode in listOf("infinity", "elimination")) {
                for (landscape in listOf(false, true)) {
                    main {
                        session.leave()
                        session.publicSelected = false
                        session.localSelected = true
                        session.botCount = 0
                        session.showFPS = true
                        session.selectMode(mode)
                        activity.requestedOrientation =
                            if (landscape) ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE
                            else ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
                    }
                    await("Requested orientation is active") {
                        activity.resources.configuration.orientation ==
                            if (landscape) android.content.res.Configuration.ORIENTATION_LANDSCAPE
                            else android.content.res.Configuration.ORIENTATION_PORTRAIT
                    }
                    SystemClock.sleep(250)
                    verify()
                    screenshot(
                        "arena-ready-${if (tablet) "tablet" else "phone"}-$mode-${if (landscape) "landscape" else "portrait"}",
                    )
                    main { session.play() }
                    awaitPlaying(activity)
                    SystemClock.sleep(250)
                    verify()
                    screenshot(
                        "arena-status-${if (tablet) "tablet" else "phone"}-$mode-${if (landscape) "landscape" else "portrait"}",
                    )
                }
            }
            main {
                descendants(activity.window.decorView)
                    .single { it.contentDescription == "Enter fullscreen" }
                    .performClick()
            }
            awaitWindowFocus(activity, false)
            if (android.os.Build.VERSION.SDK_INT >= 30) {
                await("Fullscreen hides system navigation") {
                    !activity.window.decorView.rootWindowInsets.isVisible(
                        android.view.WindowInsets.Type.navigationBars(),
                    )
                }
            }
            SystemClock.sleep(150)
            verify()
            main {
                val arena =
                    MainActivity::class.java.getDeclaredField("arena").run {
                        isAccessible = true
                        get(activity) as View
                    }
                val location = IntArray(2).also(arena::getLocationInWindow)
                assertEquals(
                    "Fullscreen maze reaches the window bottom",
                    activity.window.decorView.height,
                    location[1] + arena.height,
                )
            }
            screenshot("arena-status-${if (tablet) "tablet" else "phone"}-fullscreen")
            main {
                descendants(activity.window.decorView)
                    .single { it.contentDescription == "Exit fullscreen" }
                    .performClick()
            }
        } finally {
            main { activity.finish() }
        }
    }

    @Test
    fun fireDragAimsInPlaceInBothLayouts() {
        for (mode in listOf("infinity", "elimination")) {
            val activity = launch()
            try {
                main {
                    val session = state(activity)
                    session.publicSelected = false
                    session.botCount = 0
                    session.selectMode(mode)
                    session.play()
                }
                awaitPlaying(activity)
                SystemClock.sleep(250)
                main {
                    assertStatusAboveArena(activity)
                    val session = state(activity)
                    val view =
                        MainActivity::class.java.getDeclaredField("arena").run {
                            isAccessible = true
                            get(activity) as NativeArenaView
                        }
                    val observed = mutableListOf<Boolean>()
                    val originalInput = view.onInput
                    view.onInput = { input ->
                        observed += input.fire
                        originalInput?.invoke(input)
                    }
                    val density = view.resources.displayMetrics.density
                    fun coordinate(name: String) =
                        NativeArenaView::class.java.getDeclaredField(name).run {
                            isAccessible = true
                            getFloat(view) * density
                        }
                    val x = coordinate("fireX")
                    val y = coordinate("fireY")
                    fun touch(action: Int, dx: Float = 0f, dy: Float = 0f) {
                        val now = SystemClock.uptimeMillis()
                        val event =
                            MotionEvent.obtain(
                                now,
                                now,
                                action,
                                x + dx * density,
                                y + dy * density,
                                0,
                            )
                        try {
                            assertTrue(view.onTouchEvent(event))
                        } finally {
                            event.recycle()
                        }
                    }
                    touch(MotionEvent.ACTION_DOWN)
                    assertTrue("Touching the center fires immediately", session.input.fire)
                    touch(MotionEvent.ACTION_MOVE, 7f)
                    assertFalse(session.input.snapAim)
                    touch(MotionEvent.ACTION_MOVE, 0f, -32f)
                    assertTrue("Dragging continues to fire", session.input.fire)
                    assertFalse(session.input.aimOnly)
                    assertFalse(session.input.snapAim)
                    assertEquals(0.0, session.input.stickX, .001)
                    assertEquals(-1.0, session.input.aimY, .001)
                    val touchControls =
                        NativeArenaView::class.java.getDeclaredField("touchControls").run {
                            isAccessible = true
                            get(view) as GameInput
                        }
                    val stickPointer =
                        NativeArenaView::class.java.getDeclaredField("stickPointer").apply {
                            isAccessible = true
                        }
                    stickPointer.setInt(view, 7)
                    touchControls.stickX = .6
                    touchControls.stickY = 0.0
                    view.onInput?.invoke(view.input.copy())
                    assertFalse(
                        "The joystick keeps moving while Fire steers",
                        session.input.aimOnly,
                    )
                    assertFalse(session.input.snapAim)
                    assertEquals(.6, session.input.stickX, .001)
                    assertEquals(0.0, session.input.stickY, .001)
                    assertEquals(-1.0, session.input.aimY, .001)
                    stickPointer.setInt(view, -1)
                    touchControls.stickX = 0.0
                    view.onInput?.invoke(view.input.copy())
                    assertFalse(session.input.aimOnly)
                    assertEquals(-24f, coordinate("fireCrosshairY") / density, .001f)
                    val bitmap =
                        Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
                    try {
                        view.draw(android.graphics.Canvas(bitmap))
                        assertEquals(
                            0xff32c5ff.toInt(),
                            bitmap.getPixel(x.toInt(), (y - 24 * density).toInt()),
                        )
                        assertNotEquals(0xff32c5ff.toInt(), bitmap.getPixel(x.toInt(), y.toInt()))
                    } finally {
                        bitmap.recycle()
                    }
                    touch(MotionEvent.ACTION_MOVE)
                    assertEquals(-1.0, session.input.aimY, .001)
                    touch(MotionEvent.ACTION_UP)
                    assertFalse(session.input.fire)
                    assertEquals(0f, coordinate("fireCrosshairX"), .001f)
                    assertEquals(0f, coordinate("fireCrosshairY"), .001f)
                    assertEquals(-1.0, session.input.aimY, .001)
                    assertTrue(
                        "Center dragging holds Fire until release",
                        observed.dropLast(1).all { it },
                    )
                    assertFalse(observed.last())
                    observed.clear()
                    touch(MotionEvent.ACTION_DOWN)
                    touch(MotionEvent.ACTION_UP)
                    assertEquals(
                        "A center tap fires on press and stops on release",
                        listOf(true, false),
                        observed,
                    )
                    touch(MotionEvent.ACTION_DOWN)
                    touch(MotionEvent.ACTION_MOVE, -32f)
                    touch(MotionEvent.ACTION_CANCEL)
                    assertFalse(session.input.fire)
                    assertFalse(session.input.snapAim)
                    assertEquals(0.0, session.input.stickX, .001)
                    assertEquals(0.0, session.input.stickY, .001)
                    NativeArenaView::class.java.getDeclaredField("aimTankX").apply {
                        isAccessible = true
                        setFloat(view, x / density + 20f)
                    }
                    NativeArenaView::class.java.getDeclaredField("aimTankY").apply {
                        isAccessible = true
                        setFloat(view, y / density)
                    }
                    touch(MotionEvent.ACTION_DOWN, 32f)
                    assertTrue("Fire wins when a tank is under its button", session.input.fire)
                    assertEquals(
                        "The first firing input already aims right",
                        1.0,
                        session.input.aimX,
                        .001,
                    )
                    assertEquals(0.0, session.input.aimY, .001)
                    touch(MotionEvent.ACTION_MOVE, 32f, -32f)
                    assertTrue(session.input.fire)
                    assertFalse(session.input.snapAim)
                    touch(MotionEvent.ACTION_UP, 32f, -32f)
                    assertFalse(session.input.fire)
                }
                fun centerTouch(action: Int) = main {
                    val view =
                        MainActivity::class.java.getDeclaredField("arena").run {
                            isAccessible = true
                            get(activity) as NativeArenaView
                        }
                    fun coordinate(name: String) =
                        NativeArenaView::class.java.getDeclaredField(name).run {
                            isAccessible = true
                            getFloat(view) * view.resources.displayMetrics.density
                        }
                    val now = SystemClock.uptimeMillis()
                    val event =
                        MotionEvent.obtain(
                            now,
                            now,
                            action,
                            coordinate("fireX"),
                            coordinate("fireY"),
                            0,
                        )
                    try {
                        assertTrue(view.onTouchEvent(event))
                    } finally {
                        event.recycle()
                    }
                }
                centerTouch(MotionEvent.ACTION_DOWN)
                main { assertTrue("Center Fire has no hold delay", state(activity).input.fire) }
                SystemClock.sleep(220)
                main {
                    assertTrue("Holding the center keeps Fire down", state(activity).input.fire)
                }
                centerTouch(MotionEvent.ACTION_UP)
                main { assertFalse(state(activity).input.fire) }
                centerTouch(MotionEvent.ACTION_DOWN)
                centerTouch(MotionEvent.ACTION_CANCEL)
                SystemClock.sleep(220)
                main {
                    assertFalse("Cancellation keeps Fire released", state(activity).input.fire)
                }
            } finally {
                main { activity.finish() }
            }
        }
    }

    @Test
    fun remappedKeyboardKeyReplacesItsDefaultInTheArena() {
        val activity = launch()
        try {
            main {
                val session = state(activity)
                session.keyboardBindings =
                    session.keyboardBindings.assign(
                        0,
                        NativeControlAction.FORWARD,
                        KeyEvent.KEYCODE_I,
                    )
                session.localSelected = true
                session.botCount = 0
                session.play()
                assertNotNull(session.localID2)
                fun key(down: Boolean, code: Int) {
                    activity.dispatchKeyEvent(
                        KeyEvent(if (down) KeyEvent.ACTION_DOWN else KeyEvent.ACTION_UP, code),
                    )
                }
                key(true, KeyEvent.KEYCODE_W)
                assertFalse(session.input.forward)
                assertFalse(session.input2.forward)
                key(false, KeyEvent.KEYCODE_W)
                key(true, KeyEvent.KEYCODE_I)
                assertFalse(session.input.forward)
                assertTrue(session.input2.forward)
                key(false, KeyEvent.KEYCODE_I)
                assertFalse(session.input2.forward)
            }
        } finally {
            main { activity.finish() }
        }
    }

    @Test
    fun readyRoomShowsNativeAccountControlsAndCombinedSettings() {
        val activity = launch()
        val device = UiDevice.getInstance(instrumentation)
        fun activeDialog() =
            MainActivity::class.java.getDeclaredField("dialog").run {
                isAccessible = true
                get(activity) as? AlertDialog
            }
        fun dialogViews() = activeDialog()?.window?.decorView?.let(::descendants).orEmpty()
        fun openControls() {
            main {
                val icon =
                    descendants(activity.window.decorView)
                        .filterIsInstance<android.widget.ImageButton>()
                        .single { it.isShown && it.contentDescription == "操作设置" }
                assertTrue(icon.performClick())
            }
            await("The Controls button opens Controls") {
                dialogViews().any { it.contentDescription == "关闭操作设置" }
            }
        }
        fun closeControls() {
            main {
                assertTrue(
                    dialogViews().single { it.contentDescription == "关闭操作设置" }.performClick()
                )
            }
            await("Controls closes to the room") { activeDialog() == null }
        }
        fun roomViews() = descendants(activity.window.decorView).filter { it.isShown }
        fun clickRoomButton(title: String) {
            assertTrue(
                roomViews()
                    .filterIsInstance<android.widget.Button>()
                    .single { it.text.toString() == title }
                    .performClick(),
            )
        }
        fun checkAccountActions(vararg expected: String) {
            main {
                val keys =
                    dialogViews()
                        .filterIsInstance<android.widget.Button>()
                        .filter { it.isShown && it.text.endsWith("账号") }
                        .map { it.text.toString() }
                assertEquals(expected.toList(), keys)
            }
        }
        fun checkAccountReturn(action: String, seat: Int) {
            val identity = main {
                val session = state(activity)
                assertTrue(
                    dialogViews()
                        .filterIsInstance<android.widget.Button>()
                        .single { it.text == action }
                        .performClick()
                )
                if (seat == 0) session.callsign else session.localCallsign
            }
            await("$action opens the account for $identity") {
                val labels = dialogViews().filterIsInstance<TextView>().map { it.text.toString() }
                identity in labels && "我的 Agent" in labels
            }
            main {
                assertTrue(activeDialog()!!.getButton(AlertDialog.BUTTON_NEGATIVE).performClick())
            }
            await("Close Account key returns to Controls") {
                dialogViews().any { it.contentDescription == "关闭操作设置" }
            }
        }
        try {
            val education = device.findObject(UiSelector().text("Got it"))
            if (education.waitForExists(500)) education.click()
            main {
                val lobby = roomViews().filterIsInstance<TextView>().map { it.text.toString() }
                assertTrue(lobby.containsAll(listOf("TANK ARENA", "房间大厅", "回合排行榜", "创建公开房间")))
                assertFalse(lobby.any { it.contains("匹配") || it.contains("排位") })
                state(activity).togglePublic(true)
                val sidebar = roomViews().single { it.contentDescription == "打开侧栏" }
                val controls = roomViews().single { it.contentDescription == "操作设置" }
                assertTrue(sidebar.parent is NativeGameHeader)
                assertSame(
                    "Sidebar appears alongside Controls in the game header",
                    controls.parent,
                    sidebar.parent,
                )
                assertTrue(sidebar.performClick())
            }
            await("The room sidebar shows the game controller tip") {
                dialogViews().filterIsInstance<TextView>().any { it.text == "连接游戏手柄即可游玩。" }
            }
            main {
                assertTrue(activeDialog()!!.getButton(AlertDialog.BUTTON_NEGATIVE).performClick())
            }
            await("The sidebar closes back to the room") { activeDialog() == null }
            main { state(activity).selectMode("elimination") }
            assertTrue(
                device
                    .findObject(UiSelector().text(main { state(activity).identity }))
                    .waitForExists(5000)
            )
            assertFalse(device.findObject(UiSelector().text("READY ROOM.")).exists())
            assertFalse(device.findObject(UiSelector().text("● READY ROOM")).exists())
            openControls()
            main {
                val controls = activeDialog()!!
                val root = controls.window!!.decorView
                val views = descendants(root)
                fun visibleTitles() =
                    descendants(root)
                        .filterIsInstance<TextView>()
                        .filter { it.isShown }
                        .map { it.text.toString() }
                val titles = visibleTitles()
                assertTrue(
                    titles.containsAll(
                        listOf(
                            "快速入门",
                            "战场展示",
                            "启用游戏手柄",
                            "显示帧率与延迟",
                            "音量",
                            "联机服务器",
                            "保存服务器",
                            "重置全部设置",
                            "上一步",
                        )
                    )
                )
                assertFalse(titles.contains("连接游戏手柄即可游玩。"))
                assertEquals("快速入门", titles[titles.indexOf("战场展示") - 1])
                val actionsBeforeSettings = listOf("快速入门", "战场展示", "账号", "显示帧率与延迟")
                assertEquals(
                    actionsBeforeSettings,
                    titles.filter { it in actionsBeforeSettings || it.endsWith("账号") },
                )
                assertEquals(
                    listOf("重置全部设置", "上一步", "BOJI ${BuildConfig.GAME_VERSION}"),
                    titles.takeLast(3),
                )
                val reset =
                    views.filterIsInstance<android.widget.Button>().single { it.text == "重置全部设置" }
                assertEquals(NativeStyle.danger, reset.currentTextColor)
                val devices =
                    InputDevice.getDeviceIds()
                        .asList()
                        .mapNotNull { InputDevice.getDevice(it) }
                        .filterNot { it.isVirtual }
                val keyboard =
                    devices.any { it.keyboardType == InputDevice.KEYBOARD_TYPE_ALPHABETIC }
                val mouse = devices.any { it.supportsSource(InputDevice.SOURCE_MOUSE) }
                val binds =
                    views.singleOrNull { it.isShown && it.contentDescription == "按键绑定, Collapsed" }
                assertEquals(keyboard || mouse, binds != null)
                assertFalse(titles.any { it.startsWith("默认用 WASD") })
                assertTrue(titles.none { it in listOf("键位 1", "恢复默认键位", "鼠标瞄准", "鼠标开火") })
                if (binds != null) {
                    val tour =
                        views.filterIsInstance<android.widget.Button>().single { it.text == "快速入门" }
                    val panel = tour.parent as ViewGroup
                    assertSame(
                        "Quick Tour follows the Binds section",
                        binds.parent,
                        panel.getChildAt(panel.indexOfChild(tour) - 1),
                    )
                    assertTrue(binds.performClick())
                    assertEquals("按键绑定, Expanded", binds.contentDescription)
                    val expanded = visibleTitles()
                    assertEquals(keyboard, expanded.any { it.startsWith("默认用 WASD") })
                    assertEquals(keyboard, "键位 1" in expanded)
                    assertEquals(keyboard, "恢复默认键位" in expanded)
                    assertEquals(mouse, "鼠标瞄准" in expanded)
                    assertEquals(mouse, "鼠标开火" in expanded)
                    assertTrue(binds.performClick())
                    assertEquals("按键绑定, Collapsed", binds.contentDescription)
                    assertEquals(titles, visibleTitles())
                }
                assertEquals(
                    "联机服务器",
                    views.filterIsInstance<android.widget.EditText>().single().contentDescription,
                )
                assertTrue(views.any { it.contentDescription == "关闭操作设置" })
                val sound =
                    views.filterIsInstance<android.widget.Switch>().single { it.text == "声音与触觉反馈" }
                val session = state(activity)
                val gamepad =
                    views.filterIsInstance<android.widget.Switch>().single { it.text == "启用游戏手柄" }
                assertTrue(gamepad.isChecked)
                gamepad.performClick()
                assertFalse(session.gamepadSupport)
                assertFalse(
                    instrumentation.targetContext
                        .getSharedPreferences("leqra-settings", 0)
                        .getBoolean("gamepadSupport", true),
                )
                val muted = session.muted
                sound.performClick()
                assertEquals(!muted, session.muted)
            }
            checkAccountReturn("账号", 0)
            closeControls()
            main {
                assertTrue(
                    roomViews()
                        .single { it.contentDescription?.startsWith("玩家与机器人,") == true }
                        .performClick()
                )
                clickRoomButton("＋ 添加本地 P2")
            }
            await("The local P2 is attached") { state(activity).localSelected }
            openControls()
            main {
                val toggle =
                    dialogViews().filterIsInstance<android.widget.Switch>().single {
                        it.text == "启用游戏手柄"
                    }
                assertFalse(toggle.isChecked)
                toggle.performClick()
                assertTrue(state(activity).gamepadSupport)
            }
            checkAccountActions("P1 账号", "P2 账号")
            checkAccountReturn("P1 账号", 0)
            checkAccountReturn("P2 账号", 1)
            closeControls()
            main { clickRoomButton("移除 P2") }
            await("The local P2 is detached") { !state(activity).localSelected }
            openControls()
            checkAccountActions("账号")
        } finally {
            main { activity.finish() }
        }
    }

    @Test
    fun onlineServerEditorValidatesSavesAndRestoresTheConfiguredOrigin() {
        val settings = instrumentation.targetContext.getSharedPreferences("leqra-settings", 0)
        val expectedOrigin = "https://leqra.test"
        fun showControls(activity: MainActivity) =
            MainActivity::class
                .java
                .getDeclaredMethod("showControls")
                .apply { isAccessible = true }
                .invoke(activity)
        fun controls(activity: MainActivity): List<View> =
            MainActivity::class.java.getDeclaredField("dialog").run {
                isAccessible = true
                descendants((get(activity) as AlertDialog).window!!.decorView)
            }
        fun editor(views: List<View>) =
            views.filterIsInstance<android.widget.EditText>().single {
                it.contentDescription == "Online server"
            }
        fun save(views: List<View>) =
            views
                .filterIsInstance<android.widget.Button>()
                .single { it.text == "SAVE SERVER" }
                .performClick()

        val activity = launch()
        try {
            main {
                val session = state(activity)
                val initialOrigin = session.server
                val initialPreference = settings.getString("server", null)
                showControls(activity)
                val views = controls(activity)
                val field = editor(views)
                assertEquals(initialOrigin, field.text.toString())
                field.setText("not a server")
                assertTrue(save(views))
                assertEquals(initialOrigin, session.server)
                assertEquals(initialPreference, settings.getString("server", null))
                val error = "Enter an HTTP or HTTPS server address."
                assertTrue(
                    field.error?.toString() == error ||
                        views.filterIsInstance<TextView>().any { it.text == error && it.isShown },
                )

                field.setText("  https://LEQRA.test:443/room?name=test#fragment  ")
                assertTrue(save(views))
                assertEquals(expectedOrigin, session.server)
                assertEquals(expectedOrigin, settings.getString("server", null))
                assertEquals(expectedOrigin, editor(controls(activity)).text.toString())
                assertTrue(
                    controls(activity).filterIsInstance<TextView>().any {
                        it.text == "Server saved." && it.isShown
                    },
                )
            }
        } finally {
            main { activity.finish() }
        }

        val returning = startActivity()
        try {
            await("The room reopens with the saved server") { returning.hasWindowFocus() }
            main {
                assertEquals(expectedOrigin, state(returning).server)
                showControls(returning)
                assertEquals(expectedOrigin, editor(controls(returning)).text.toString())
            }
        } finally {
            main { returning.finish() }
        }
    }

    @Test
    fun loggedOutSeatCanSignInWhileRankedEntryIsClosed() {
        val activity = launch()
        try {
            main {
                val session = state(activity)
                session.store.savePlatformPilot(session.server, 0, null)
                session.accountChanged()
            }
            val device = UiDevice.getInstance(instrumentation)
            val guest = device.findObject(UiSelector().text("邮箱登录 (P1)"))
            assertTrue(guest.waitForExists(5000))
            tap(guest)
            assertTrue(device.findObject(UiSelector().text("发送验证码")).waitForExists(5000))
            assertTrue(device.findObject(UiSelector().text("验证并登录")).exists())
            assertFalse(device.findObject(UiSelector().text("公开排位榜")).exists())
            assertFalse(device.findObject(UiSelector().text("我的 Agent")).exists())
        } finally {
            main { activity.finish() }
        }
    }

    @Test
    fun rejectedSurvivalModeKeepsReadyRoomGeometryAndShowsTheReservedNotice() {
        val activity = launch()
        try {
            main {
                val session = state(activity)
                session.publicSelected = false
                session.selectMode("elimination")
                session.botCount = 6
                session.changed(true)
            }
            SystemClock.sleep(150)
            val before = main {
                val play =
                    MainActivity::class.java.getDeclaredField("readyPlay").run {
                        isAccessible = true
                        get(activity) as View
                    }
                val error =
                    MainActivity::class.java.getDeclaredField("readyStartError").run {
                        isAccessible = true
                        get(activity) as TextView
                    }
                val location = IntArray(2)
                play.getLocationOnScreen(location)
                listOf(location[0], location[1], play.width, play.height, error.height)
            }
            main { state(activity).selectMode("survival") }
            SystemClock.sleep(150)
            main {
                val session = state(activity)
                assertEquals("elimination", session.mode)
                assertEquals(6, session.botCount)
                val play =
                    MainActivity::class.java.getDeclaredField("readyPlay").run {
                        isAccessible = true
                        get(activity) as View
                    }
                val error =
                    MainActivity::class.java.getDeclaredField("readyStartError").run {
                        isAccessible = true
                        get(activity) as TextView
                    }
                val location = IntArray(2)
                play.getLocationOnScreen(location)
                assertEquals(
                    before,
                    listOf(location[0], location[1], play.width, play.height, error.height),
                )
                assertEquals(View.VISIBLE, error.visibility)
                assertTrue(error.text.contains("four squad tanks"))
                assertTrue(play.isEnabled)
            }
        } finally {
            main { activity.finish() }
        }
    }

    @Test
    fun resultDialogKeepsLocalSeatBotIdentityAndCustomTeamNames() {
        val activity = launch()
        fun texts(view: View): List<TextView> =
            (if (view is TextView) listOf(view) else emptyList()) +
                if (view is ViewGroup)
                    (0 until view.childCount).flatMap { texts(view.getChildAt(it)) }
                else emptyList()
        try {
            main {
                val session = state(activity)
                session.publicSelected = false
                session.botCount = 0
                session.localSelected = true
                session.selectMode("infinity")
                session.play()
                (MainActivity::class.java.getDeclaredField("arena").run {
                        isAccessible = true
                        get(activity)
                    } as NativeArenaView)
                    .onFrame = null
                val show =
                    MainActivity::class.java.getDeclaredMethod("showResult").apply {
                        isAccessible = true
                    }
                val dismiss =
                    MainActivity::class.java.getDeclaredMethod("dismissDialog").apply {
                        isAccessible = true
                    }
                for (kind in listOf("local", "bot", "team")) {
                    session.rules =
                        RoomRules.localDefaults()
                            .copy(
                                teamMode = if (kind == "team") "teams" else "ffa",
                                teamNames = listOf("Blue Comets", "Jade Squad", "Third", "Fourth"),
                                teamColors = listOf(4, 5, 6, 7),
                            )
                    val tank =
                        ArenaTank(
                            id = 2,
                            name = if (kind == "bot") "RUST" else "Wing",
                            bot = kind == "bot",
                            colorIndex = 1,
                            score = 5,
                            team = if (kind == "team") 2 else 0,
                        )
                    val snapshot =
                        ArenaSnapshot(
                            tanks = listOf(tank),
                            winner = if (kind == "local") -1 else 2,
                            result =
                                if (kind == "local") ArenaResult(id = 2, name = "Wing", score = 5)
                                else null,
                        )
                    GameSession::class.java.getDeclaredField("snapshot").run {
                        isAccessible = true
                        set(session, snapshot)
                    }
                    show.invoke(activity)
                    val dialog =
                        MainActivity::class.java.getDeclaredField("dialog").run {
                            isAccessible = true
                            get(activity) as AlertDialog
                        }
                    val label = texts(dialog.window!!.decorView).single { it.text.endsWith("WINS") }
                    val expected =
                        when (kind) {
                            "local" -> "Wing (P2)"
                            "bot" -> "Bot Rust"
                            else -> "Jade Squad"
                        }
                    assertEquals("$expected WINS", label.text.toString())
                    assertEquals(
                        NativeStyle.paint(if (kind == "team") 5 else 1),
                        label.currentTextColor,
                    )
                    assertEquals(kind != "bot", label.typeface.isBold)
                    dismiss.invoke(activity)
                }
            }
        } finally {
            main { activity.finish() }
        }
    }

    @Test
    fun unchangedHudAndStandingsDoNotRebuildAndModalReleasesHeldKeys() {
        val activity = launch()
        val device = UiDevice.getInstance(instrumentation)
        try {
            val session = main { state(activity) }
            main {
                session.publicSelected = false
                session.botCount = 0
                session.selectMode("infinity")
            }
            tap(device.findObject(UiSelector().text("开始")))
            awaitPlaying(activity)
            main { session.pause(true) }
            device.findObject(UiSelector().description("Leaderboard")).click()
            main {
                val hud =
                    MainActivity::class.java.getDeclaredField("loadout").run {
                        isAccessible = true
                        get(activity) as NativeHudView
                    }
                val status =
                    MainActivity::class.java.getDeclaredField("statusLine").run {
                        isAccessible = true
                        get(activity) as NativeStatusView
                    }
                val builds = activity.scorePanelBuilds
                val content = hud.contentUpdates
                val labels = status.textUpdates
                val refresh =
                    MainActivity::class
                        .java
                        .getDeclaredMethod("refresh", Boolean::class.javaPrimitiveType)
                        .apply { isAccessible = true }
                repeat(60) { refresh.invoke(activity, false) }
                assertEquals(
                    "An unchanged leaderboard keeps its native views",
                    builds,
                    activity.scorePanelBuilds,
                )
                assertEquals(
                    "An unchanged loadout keeps its text layouts",
                    content,
                    hud.contentUpdates,
                )
                assertEquals(
                    "An unchanged status avoids TextView relayout",
                    labels,
                    status.textUpdates,
                )
                session.pause(false)
                activity.dispatchKeyEvent(KeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_W))
                assertTrue(session.input.forward)
                MainActivity::class
                    .java
                    .getDeclaredMethod("showMenu")
                    .apply { isAccessible = true }
                    .invoke(activity)
            }
            assertTrue(
                device.findObject(UiSelector().text("← BACK TO THE BATTLE")).waitForExists(2000),
            )
            device.findObject(UiSelector().text("← BACK TO THE BATTLE")).click()
            val deadline = SystemClock.elapsedRealtime() + 2000
            while (
                !main { activity.hasWindowFocus() } && SystemClock.elapsedRealtime() < deadline
            ) SystemClock.sleep(20)
            main {
                activity.dispatchKeyEvent(KeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_SPACE))
                assertFalse(
                    "A missed W release behind a modal cannot restart movement",
                    session.input.forward,
                )
                assertTrue(session.input.fire)
                activity.dispatchKeyEvent(KeyEvent(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_SPACE))
                assertFalse(session.input.fire)
            }
        } finally {
            main { activity.finish() }
        }
    }

    @Test
    fun nativeHudCooldownProgressUsesDisplayCadenceWithoutTextUpdates() {
        main {
            val hud = NativeHudView(instrumentation.targetContext)
            val snapshot =
                ArenaSnapshot(
                    tanks =
                        listOf(
                            ArenaTank(
                                id = 1,
                                name = "Rocket 🚀",
                                hp = 1,
                                cooldown = .3,
                                cooldownTotal = .34,
                                ammoUsed = 3,
                            ),
                        ),
                )
            for (rate in listOf(60, 120, 144)) {
                hud.update(snapshot, 1, null, true, false, false)
                val updates = hud.contentUpdates
                val began = System.nanoTime()
                val samples =
                    (0..rate / 10).map { hud.advance(began + (it * 1_000_000_000L / rate)) }
                assertTrue(samples.zipWithNext().all { (a, b) -> b >= a })
                assertTrue(samples.last() > samples.first())
                assertEquals(
                    "Only progress changes at the display cadence",
                    updates,
                    hud.contentUpdates,
                )
                assertTrue(hud.contentDescription.toString().contains("Rocket 🚀 (P1)"))
                assertTrue(hud.contentDescription.toString().contains("2 of 5 ammunition slots"))
            }
            hud.update(snapshot, 1, null, true, true, false)
            val began = System.nanoTime()
            assertEquals(
                "Paused progress does not drift",
                hud.advance(began),
                hud.advance(began + 1_000_000_000),
                0.0,
            )
        }
    }

    @Test
    fun transientFocusLossPausesPhysicsAndDoesNotOverrideExplicitPause() {
        val activity = launch()
        try {
            val session = main { state(activity) }
            main {
                session.publicSelected = false
                session.botCount = 0
                session.selectMode("infinity")
            }
            tap(UiDevice.getInstance(instrumentation).findObject(UiSelector().text("开始")))
            awaitPlaying(activity)
            main {
                activity.onWindowFocusChanged(false)
                assertTrue(session.paused)
            }
            val tick = main { session.snapshot.tick }
            SystemClock.sleep(150)
            main {
                assertEquals(
                    "A notification shade cannot leave offline combat running",
                    tick,
                    session.snapshot.tick,
                )
                activity.onWindowFocusChanged(true)
                assertFalse(session.paused)
                session.pause(true)
                activity.onWindowFocusChanged(false)
                activity.onWindowFocusChanged(true)
                assertTrue("An explicit pause remains paused after focus returns", session.paused)
            }
        } finally {
            main { activity.finish() }
        }
    }

    private fun screenshot(name: String) {
        val output = File(instrumentation.targetContext.cacheDir, "ui-polish").apply { mkdirs() }
        val bitmap = instrumentation.uiAutomation.takeScreenshot() ?: return
        File(output, "$name.png").outputStream().use {
            bitmap.compress(Bitmap.CompressFormat.PNG, 100, it)
        }
        bitmap.recycle()
    }

    @Test
    fun nativeAgentPanelAuthorizesRemoteClientsBeforeAndAfterBinding() {
        org.junit.Assume.assumeNotNull(testServer)
        val activity = launch()
        val device = UiDevice.getInstance(instrumentation)
        fun clipboardText(): String = main {
            activity
                .getSystemService(android.content.ClipboardManager::class.java)
                .primaryClip
                ?.getItemAt(0)
                ?.text
                ?.toString()
                .orEmpty()
        }
        fun openAgent() {
            val account =
                device.findObject(
                    UiSelector().text(main { state(activity).identity }).clickable(true)
                )
            assertTrue(account.waitForExists(5000))
            tap(account)
            val agent = device.findObject(UiSelector().text("我的 Agent"))
            assertTrue(agent.waitForExists(5000))
            tap(agent)
        }
        fun remotePrompt(): String {
            val authorize = device.findObject(UiSelector().text("授权远程 Agent"))
            assertTrue(authorize.waitForExists(5000))
            tap(authorize)
            assertTrue(
                device.findObject(UiSelector().text("授权指令已复制，10 分钟内有效，请私发给自己的 Agent。")).waitForExists(5000)
            )
            val instruction = clipboardText()
            assertTrue(instruction.contains("$server/agent/remote"))
            assertTrue(instruction.contains("$server/mcp"))
            assertFalse(instruction.contains("{{BOJI_ORIGIN}}"))
            return instruction
        }
        try {
            openAgent()
            val copy = device.findObject(UiSelector().text("复制本地 MCP 接入指令"))
            assertTrue(copy.waitForExists(5000))
            tap(copy)
            val copied = device.findObject(UiSelector().text("请将本地接入指令粘贴给自己的 Agent。"))
            assertTrue(copied.waitForExists(5000))
            val instruction = clipboardText()
            assertTrue(instruction.contains("$server/agent/setup"))
            assertTrue(instruction.contains("register_agent"))
            tap(copy)
            assertEquals(instruction, clipboardText())

            val grant = remotePrompt()
            val code = Regex("[A-Za-z0-9_-]{43}").findAll(grant).single().value
            val api = state(activity).platform
            val digest =
                java.security.MessageDigest.getInstance("SHA-256")
                    .digest(java.util.UUID.randomUUID().toString().toByteArray())
                    .joinToString("") { "%02x".format(it) }
            val agent =
                api.request(
                    server,
                    "/api/platform/agent/remote/exchange",
                    org.json.JSONObject().put("code", code).put("key_digest", digest),
                )
            device.pressBack()
            openAgent()
            val identity =
                device.findObject(UiSelector().text("Agent ID · " + agent.getString("agent_id")))
            assertTrue(identity.waitForExists(5000))
            assertFalse(grant == remotePrompt())
        } finally {
            main { activity.finish() }
        }
    }

    @Test
    fun nativeAccountPanelShowsAuthenticatedCallsign() {
        val activity = launch()
        try {
            val account =
                UiDevice.getInstance(instrumentation)
                    .findObject(
                        UiSelector().text(main { state(activity).identity }).clickable(true)
                    )
            assertTrue(account.waitForExists(5000))
            tap(account)
            assertTrue(
                UiDevice.getInstance(instrumentation)
                    .findObject(UiSelector().text("我的 Agent"))
                    .waitForExists(5000)
            )
        } finally {
            main { activity.finish() }
        }
    }

    @Test
    fun roomModeSwitchKeepsReadyCardPlayAndSharedControlsFixedInBothOrientations() {
        org.junit.Assume.assumeNotNull(testServer)
        val activity = launch()
        val device = UiDevice.getInstance(instrumentation)
        fun field(name: String): Any? =
            MainActivity::class.java.getDeclaredField(name).run {
                isAccessible = true
                get(activity)
            }
        fun eventually(message: String, condition: () -> Boolean) {
            val deadline = SystemClock.elapsedRealtime() + 20000
            while (SystemClock.elapsedRealtime() < deadline) {
                if (main(condition)) return
                SystemClock.sleep(30)
            }
            fail(message)
        }
        data class Bounds(val x: Int, val y: Int, val width: Int, val height: Int)
        data class Layout(val card: Bounds, val play: Bounds, val shared: Set<String>)
        fun bounds(view: View): Bounds {
            val point = IntArray(2)
            view.getLocationOnScreen(point)
            return Bounds(point[0], point[1], view.width, view.height)
        }
        fun buttons(view: View): List<android.widget.Button> =
            if (view is android.widget.Button) listOf(view)
            else if (view is android.view.ViewGroup)
                (0 until view.childCount).flatMap { buttons(view.getChildAt(it)) }
            else emptyList()
        val report = StringBuilder()
        val shared = setOf("复制邀请链接 ↗", "加入其他房间 ↗", "离开房间")
        fun capture(label: String): Layout {
            eventually("Room layout did not settle") {
                val scroll = field("readyScroll") as? android.widget.ScrollView
                scroll != null && scroll.isLaidOut && !scroll.isLayoutRequested
            }
            SystemClock.sleep(180)
            val layout = main {
                val scroll = field("readyScroll") as android.widget.ScrollView
                scroll.scrollTo(0, 0)
                val holder = scroll.getChildAt(0) as android.view.ViewGroup
                val card = holder.getChildAt(0)
                Layout(
                    bounds(card),
                    bounds(field("readyPlay") as View),
                    buttons(card)
                        .filter { it.visibility == View.VISIBLE && it.text.toString() in shared }
                        .map { it.text.toString() }
                        .toSet(),
                )
            }
            report.appendLine("$label $layout")
            device.takeScreenshot(
                File(
                    instrumentation.targetContext.getExternalFilesDir(null),
                    "android-room-$label.png",
                ),
            )
            return layout
        }
        try {
            val session = main { state(activity) }
            main {
                session.publicSelected = false
                session.localSelected = false
                session.botCount = 0
                session.selectMode("elimination")
                session.share()
            }
            eventually("Published native room did not reach its lobby") {
                session.room != null && session.network.connected && session.screen == Screen.READY
            }
            for (orientation in
                listOf(
                    ActivityInfo.SCREEN_ORIENTATION_PORTRAIT,
                    ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE,
                )) {
                val name =
                    if (orientation == ActivityInfo.SCREEN_ORIENTATION_PORTRAIT) "portrait"
                    else "landscape"
                main {
                    activity.requestedOrientation = orientation
                    session.changeRules(com.leqra.core.RoomRules.localDefaults("elimination"))
                }
                eventually("Elimination lobby orientation did not settle") {
                    activity.resources.configuration.orientation ==
                        if (orientation == ActivityInfo.SCREEN_ORIENTATION_PORTRAIT)
                            android.content.res.Configuration.ORIENTATION_PORTRAIT
                        else android.content.res.Configuration.ORIENTATION_LANDSCAPE
                }
                SystemClock.sleep(
                    500,
                ) // Let the system's rotation surface animation finish before screenshots.
                eventually("Room did not select Elimination") {
                    session.room?.optJSONObject("rules")?.optBoolean("infinity") == false
                }
                val before = capture("$name-elimination")
                main { session.changeRules(com.leqra.core.RoomRules.localDefaults("infinity")) }
                eventually("Room did not select room Infinity") {
                    session.room?.optJSONObject("rules")?.optBoolean("infinity") == true &&
                        !session.publicSelected
                }
                val infinity = capture("$name-infinity")
                main { session.changeRules(com.leqra.core.RoomRules.localDefaults("elimination")) }
                eventually("Room did not return to Elimination") {
                    session.room?.optJSONObject("rules")?.optBoolean("infinity") == false
                }
                val restored = capture("$name-restored")
                assertEquals("$name common room actions", shared, before.shared)
                assertEquals(
                    "$name Infinity must keep every common action",
                    shared,
                    infinity.shared,
                )
                assertEquals(
                    "$name restored must keep every common action",
                    shared,
                    restored.shared,
                )
                assertEquals(
                    "$name ready card moved/resized on room-mode switch: $report",
                    before.card,
                    infinity.card,
                )
                assertEquals(
                    "$name Play moved/resized on room-mode switch: $report",
                    before.play,
                    infinity.play,
                )
                assertEquals(before.card, restored.card)
                assertEquals(before.play, restored.play)
            }
            main { session.leave() }
        } finally {
            File(instrumentation.targetContext.getExternalFilesDir(null), "android-room-bounds.txt")
                .writeText(report.toString())
            main { activity.finish() }
        }
    }
}
