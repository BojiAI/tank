package com.leqra.android

import android.content.Context
import android.os.Handler
import android.os.Looper
import com.leqra.android.accounts.*
import com.leqra.android.audio.AudioCue
import com.leqra.android.network.*
import com.leqra.core.*
import java.security.SecureRandom
import kotlin.math.*
import org.json.JSONArray
import org.json.JSONObject

internal enum class Screen {
    READY,
    CONNECTING,
    PLAYING,
}

/**
 * Main-thread owner of simulation, transport and presentation. Scores never leave via client
 * commands.
 */
internal class GameSession(context: Context, val extraGameModesEnabled: Boolean = false) {
    private val prefs = context.getSharedPreferences("leqra-settings", Context.MODE_PRIVATE)
    val store = EncryptedAccountStore(context)
    val platform = PlatformAccounts(store)
    private val roundOutbox = LocalRoundOutbox(context, platform)
    private val arenaDirectory = PublicArenaDirectory()
    val network = NativeNetworkClient(store, { networkEvent(it, false) })
    val arenaNetwork = NativeNetworkClient(store, { networkEvent(it, true) })
    private var arenaActive = false
    private val activeNetwork: NativeNetworkClient
        get() = if (arenaActive) arenaNetwork else network

    val settingsVersionText: String
        get() {
            val serverVersion =
                if (arenaActive)
                    arenaNetwork.connectedServerVersion ?: network.connectedServerVersion
                else network.connectedServerVersion ?: arenaNetwork.connectedServerVersion
            return "BOJI ${BuildConfig.GAME_VERSION}" + (serverVersion?.let { " （服务器 $it）" } ?: "")
        }

    var changed: (Boolean) -> Unit = {}
    var present: (ArenaSnapshot, InfiniteMaze?, Int, Int?, Boolean) -> Unit = { _, _, _, _, _ -> }
    var notifyError: (String) -> Unit = {}
    var copyGuestInvite: (String) -> Unit = {}
    var emitAudioCue: (AudioCue) -> Unit = {}
    var server =
        prefs.getString("server", null)?.let { address ->
            runCatching { ServerAddress.configuredOrigin(address, BuildConfig.DEBUG) }.getOrNull()
        } ?: defaultServer
        private set

    init {
        // A saved battle can resume only on the server selected in Controls.
        if (store.activeIntent()?.origin?.let { it != server } == true) store.setActiveIntent(null)
    }

    var callsign = platform.pilot(server, 0)?.callsign.orEmpty()
    var localCallsign = platform.pilot(server, 1)?.callsign.orEmpty()
    private val committedCallsigns = arrayOf(callsign, localCallsign)
    private var authorizing = false
    private var authGeneration = 0L
    private var localExpiry = 0L

    init {
        platform.onIdentityChanged = { origin -> if (origin == server) accountChanged() }
    }

    var requireLogin: (Int) -> Unit = { seat -> error("请先登录 P${seat+1} 账号。") }

    fun discardLocalRounds(origin: String, owner: String) = roundOutbox.discard(origin, owner)

    fun accountChanged() {
        authGeneration++
        store.setActiveIntent(null)
        if (online || screen != Screen.READY) leave()
        callsign = platform.pilot(server, 0)?.callsign.orEmpty()
        localCallsign = platform.pilot(server, 1)?.callsign.orEmpty()
        committedCallsigns[0] = callsign
        committedCallsigns[1] = localCallsign
        if (active) roundOutbox.resume(server)
        preparePreview()
        changed(true)
    }

    private fun authorize(includeLocal: Boolean, networked: Boolean, action: () -> Unit): Boolean {
        val seats = if (includeLocal) listOf(0, 1) else listOf(0)
        val now = System.currentTimeMillis() / 1000
        var expiry = Long.MAX_VALUE
        val renew = mutableListOf<Int>()
        for (seat in seats) {
            val p = platform.pilot(server, seat)
            if (p == null || p.callsign.isBlank()) {
                requireLogin(seat)
                return false
            }
            if (seat == 0) callsign = p.callsign else localCallsign = p.callsign
            val ends = p.offlineExpiry()
            expiry = minOf(expiry, ends)
            if (networked && !p.hasGameSession(now) || !networked && ends <= now) renew.add(seat)
        }
        if (renew.isEmpty()) {
            localExpiry = expiry
            return true
        }
        if (authorizing) return false
        authorizing = true
        val origin = server
        val stamp = authGeneration
        platform.run({ renew.forEach { platform.renew(origin, it) } }) { result ->
            authorizing = false
            if (stamp == authGeneration && server == origin && active)
                result.onSuccess { action() }.onFailure { error(it.message) }
        }
        return false
    }

    var colorIndex = prefs.getInt("color", 0)
    var localColorIndex = prefs.getInt("localColor", 1)
    var localSelected = prefs.getBoolean("localSelected", false)
        set(value) {
            if (rejectSurvivalRosterChange(mode, rules.infinity, value)) return
            if (field != value) configurationError = null
            field = value
        }

    var publicSelected = extraGameModesEnabled && prefs.getBoolean("publicSelected", true)
    var mode = prefs.getString("mode", "elimination")!!.takeIf { it in modes } ?: "elimination"
    var rules =
        runCatching {
            prefs.getString("rules", null)?.let { SnapshotDecoder.rules(JSONObject(it)) }
        }
            .getOrNull() ?: RoomRules.localDefaults(mode)
    private var savedLocalRules = rules.copy()
    private var savedLocalMode = mode
    private var savedLocalPublic = publicSelected
    private var savedLocalSelected = localSelected
    private val modeProfiles = mutableMapOf<String, RoomRules>()
    private val mutableLocalBots = mutableListOf<LocalBot>()
    val localBots: List<LocalBot>
        get() = mutableLocalBots

    private val mutablePresets = readPresets()
    val presets: List<RoomPreset>
        get() = mutablePresets.filter { offersEntry(it.rules.mode, it.rules.infinity) }

    fun offersEntry(mode: String, infinity: Boolean = false) =
        extraGameModesEnabled || (mode == "elimination" && !infinity)

    val localStartError: String?
        get() =
            if (online || publicSelected) null
            else
                rules.infinityStartError(
                    listOf(localTeam) +
                        (if (localSelected) listOf(secondLocalTeam) else emptyList()) +
                        localBots.map { it.team },
                )

    var botCount: Int
        get() = mutableLocalBots.size
        set(value) {
            val count = value.coerceIn(0, maxLocalBots)
            if (count != mutableLocalBots.size) configurationError = null
            resizeBots(count)
        }

    var localTeam = prefs.getInt("localTeam", 1).coerceIn(1, 4)
    var secondLocalTeam = prefs.getInt("secondLocalTeam", 1).coerceIn(1, 4)
    var difficulty =
        prefs.getString("difficulty", "normal")?.takeIf { it in BotDifficulty.names } ?: "normal"
    var roomName = ""
    var muted = prefs.getBoolean("muted", false)
    var volume = prefs.getFloat("volume", .5f)
    var highRefresh = prefs.getBoolean("highRefresh", true)
    var keyboardBindings =
        NativeControlBindings.decode(prefs.getString(NativeControlBindings.storageKey, null))
    var mouseAim = prefs.getBoolean("mouseAim", true)
    var mouseFire = prefs.getBoolean("mouseFire", true)
    var gamepadSupport = prefs.getBoolean("gamepadSupport", true)
    var showFPS = prefs.getBoolean("showPerformanceReadout", true)
    var screen = Screen.READY
        private set

    var paused = false
        private set

    var online = false
        private set

    val audioSceneActive: Boolean
        get() =
            active &&
                screen == Screen.PLAYING &&
                !paused &&
                (!online ||
                    activeNetwork.connected &&
                        !timeline.stale &&
                        audioStateOwner === activeNetwork &&
                        audioStateConnection == activeNetwork.connectionGeneration)

    val audioGameplayActive: Boolean
        get() = audioSceneActive && hasLocalPlayer

    var infinity = true
        private set

    var room: JSONObject? = null
        private set(value) {
            field = value
            val remaining = value?.optLong("startCountdownMs") ?: 0L
            startDeadlineMs = if (remaining > 0) android.os.SystemClock.elapsedRealtime() + remaining else null
        }

    private var startDeadlineMs: Long? = null
    val roomStartSeconds: Long?
        get() {
            val deadline = startDeadlineMs ?: return null
            val remaining = (deadline - android.os.SystemClock.elapsedRealtime()).coerceAtLeast(0)
            return (remaining + 999) / 1000
        }

    val roomStartLabel: String?
        get() {
            if (!isHost) return null
            val seconds = roomStartSeconds ?: return null
            return if (seconds == 0L) "正在开局…" else "自动开始（${seconds} 秒），点击重置"
        }

    var status = "可以立即本地对战，也可以分享房间邀请好友联机。"
        private set

    var configurationError: String? = null
        private set

    var latency: Double? = null
        private set

    var publicStatus: PublicStatus? = null
        private set

    var snapshot = ArenaSnapshot()
        private set

    var localID = 1
        private set

    var localID2: Int? = null
        private set

    val roomSpectating: Boolean
        get() = online && network.welcome?.spectating == true

    val spectating: Boolean
        get() =
            online && (roomSpectating || arenaActive && arenaNetwork.welcome?.spectating == true)

    val canControlSecondary: Boolean
        get() = localID2 != null && (!spectating || !arenaActive)

    val hasLocalPlayer: Boolean
        get() = !spectating || canControlSecondary

    var followingID = 0
        private set

    fun followTank(id: Int) {
        if (
            !spectating ||
                !arenaActive ||
                !arenaNetwork.connected ||
                id <= 0 ||
                snapshot.leaderboard.none { it.id == id }
        )
            return
        arenaNetwork.send(JSONObject().put("type", "follow").put("target", id))
    }

    var maze: InfiniteMaze? = null
        private set

    var queuePacket: JSONObject? = null
        private set

    private val spawnNotices = GodlikeSpawnNotices()
    val encounterNotice: String?
        get() =
            if (online && activeNetwork.isPublic) spawnNotices.current(System.nanoTime() / 1e9)
            else null

    private val fireFeedback = PressFireFeedback()
    private val localFireFeedback = PressFireFeedback()
    private var observedFire = false
    private var observedLocalFire = false
    var previewRecoil = 0.0
        private set

    var localPreviewRecoil = 0.0
        private set

    var fireFeedbackAllowed: () -> Boolean = { true }
    var input = GameInput()
        set(value) {
            field = value
            observeFire(false, value.fire, System.nanoTime())
        }

    var input2 = GameInput()
        set(value) {
            field = value
            observeFire(true, value.fire, System.nanoTime())
        }

    private var practice: PracticeArena? = null
    private var fixed: FixedArena? = null
    private var previousFrame = 0L
    private var accumulator = 0.0
    private var uiElapsed = 0.0
    private val offlineInputs = HashMap<Int, GameInput>(2)
    private var offlinePrimary = Int.MIN_VALUE
    private var offlineSecondary: Int? = null
    private val renameNames = arrayOfNulls<String>(2)
    private val renameRequests = LongArray(2)
    private var active = true
    private var timeline = OnlinePresentation()
    private var timelineOwner: NativeNetworkClient? = null
    private var timelineConnection = -1L
    private var audioStateOwner: NativeNetworkClient? = null
    private var audioStateConnection = -1L
    private var pendingRanked = false
    private var pendingQueue = false
    private var pendingPublicSelection = false
    private var pendingLocalJoin = false
    private var spectatorAutoEnter = true
    private val main = Handler(Looper.getMainLooper())
    private var statusRequest: okhttp3.Call? = null
    private var statusInFlight = false
    private var statusEpoch = 0L
    private val statusTicker =
        object : Runnable {
            override fun run() {
                if (active) {
                    refreshStatus()
                    main.postDelayed(this, 1000)
                }
            }
        }
    val isHost: Boolean
        get() = room == null || room?.optInt("host") == network.welcome?.id

    val roomSetupOpen: Boolean
        get() =
            room?.let {
                screen == Screen.READY &&
                    !it.optBoolean("infinityActive") &&
                    it.optString("phase") in setOf("lobby", "matchOver") &&
                    it.isNull("queue") &&
                    it.isNull("matchmaking") &&
                    it.optString("awayMatch").isEmpty()
            } == true

    val roomLocalPilot: JSONObject?
        get() {
            val controller = network.welcome?.id ?: return null
            return room?.roomRosterMembers()?.firstOrNull {
                it.optString("kind") == "local" && it.optInt("owner", -1) == controller
            }
        }

    val canAddRoomLocalPilot: Boolean
        get() =
            room?.let { current ->
                isHost &&
                    roomSetupOpen &&
                    (current.optJSONArray("players")?.length() ?: 0) <
                        current.optInt("maxPlayers", 8) &&
                    current.roomRosterMembers().none { it.optString("kind") == "local" }
            } == true

    val roomCode: String?
        get() = room?.optString("code")?.takeIf { it.isNotBlank() } ?: network.welcome?.room

    val identity: String
        get() = "$callsign (P1)"

    val maxLocalBots: Int
        get() = rules.botCapacity(if (localSelected) 2 else 1)

    val modeTitle: String
        get() = modes[if (infinity && screen == Screen.PLAYING) "infinity" else mode] ?: "无限模式"

    init {
        mode = if (rules.infinity) "infinity" else rules.mode
        runCatching {
            prefs.getString("modeProfiles", null)?.let { encoded ->
                val profiles = JSONObject(encoded)
                modes.keys.forEach { key ->
                    profiles.optJSONObject(key)?.let {
                        modeProfiles["local:$key"] = SnapshotDecoder.rules(it)
                    }
                }
            }
        }
        if (!offersEntry(mode, rules.infinity)) {
            modeProfiles.putIfAbsent("local:$mode", rules)
            mode = "elimination"
            rules =
                modeProfiles["local:$mode"]?.takeIf { offersEntry(it.mode, it.infinity) }
                    ?: RoomRules.localDefaults(mode)
        }
        runCatching {
            prefs.getString("localBots", null)?.let { encoded ->
                val rows = JSONArray(encoded)
                repeat(minOf(rows.length(), 7)) { index ->
                    val bot = rows.getJSONObject(index)
                    mutableLocalBots.add(
                        LocalBot(
                            index + 2,
                            Callsigns.limit(bot.optString("name", "BOT")).ifBlank { "BOT" },
                            GamePalette.index(bot.optInt("colorIndex", index + 1)),
                            bot.optString("difficulty", "normal").takeIf {
                                it in BotDifficulty.names
                            } ?: "normal",
                            bot.optInt("team").coerceIn(0, 4),
                        ),
                    )
                }
            }
                ?: resizeBots(
                    prefs.getInt("bots", if (publicSelected) 0 else 3).coerceIn(0, maxLocalBots),
                )
        }
            .onFailure {
                mutableLocalBots.clear()
                resizeBots(3.coerceAtMost(maxLocalBots))
            }
        if (!extraGameModesEnabled && !localSelected && mutableLocalBots.isEmpty() &&
            prefs.getBoolean("publicSelected", true)
        ) {
            resizeBots(3.coerceAtMost(maxLocalBots))
        }
        normalizeLocalTeams(resetCTF = false)
        if (!prefs.contains("color")) randomizePilotColor(0)
        if (!prefs.contains("localColor")) randomizePilotColor(1)
        preparePreview()
        save()
    }

    private val profileContext: String
        get() = roomCode?.takeIf { online } ?: if (online) "online" else "local"

    private fun randomizePilotColor(seat: Int) {
        val other = if (seat == 0) localColorIndex else colorIndex
        val bots =
            if (online)
                room
                    ?.roomRosterMembers()
                    .orEmpty()
                    .filter { it.optString("kind") == "bot" }
                    .map {
                        GamePalette.index(
                            it.optInt(
                                "colorIndex",
                                GamePalette.colors.indexOf(it.optString("color")),
                            ),
                        )
                    }
            else localBots.map { it.colorIndex }
        val current = if (seat == 0) colorIndex else localColorIndex
        val next = GamePalette.randomPilotColor(current, bots + other)
        if (seat == 0) colorIndex = next else localColorIndex = next
    }

    fun save() {
        if (!online) {
            botCount = botCount.coerceIn(0, maxLocalBots)
            savedLocalRules = rules.copy()
            savedLocalMode = mode
            savedLocalPublic = publicSelected
            savedLocalSelected = localSelected
            modeProfiles["local:${if(rules.infinity) "infinity" else rules.mode}"] = rules.copy()
        }
        val profiles = JSONObject()
        modes.keys.forEach { key ->
            modeProfiles["local:$key"]?.let { profiles.put(key, rulesJson(it)) }
        }
        prefs
            .edit()
            .putInt("color", colorIndex)
            .putInt("localColor", localColorIndex)
            .putString("mode", savedLocalMode)
            .putString("rules", rulesJson(savedLocalRules).toString())
            .putString("modeProfiles", profiles.toString())
            .putBoolean("publicSelected", savedLocalPublic)
            .putBoolean("localSelected", savedLocalSelected)
            .putInt("bots", botCount)
            .putString(
                "localBots",
                JSONArray()
                    .apply {
                        mutableLocalBots.forEach { bot ->
                            put(
                                JSONObject()
                                    .put("name", bot.name)
                                    .put("colorIndex", bot.colorIndex)
                                    .put("difficulty", bot.difficulty)
                                    .put("team", bot.team),
                            )
                        }
                    }
                    .toString(),
            )
            .putInt("localTeam", localTeam)
            .putInt("secondLocalTeam", secondLocalTeam)
            .putString("difficulty", difficulty)
            .putBoolean("muted", muted)
            .putFloat("volume", volume)
            .putBoolean("highRefresh", highRefresh)
            .putString(NativeControlBindings.storageKey, keyboardBindings.encode())
            .putBoolean("mouseAim", mouseAim)
            .putBoolean("mouseFire", mouseFire)
            .putBoolean("gamepadSupport", gamepadSupport)
            .putBoolean("showPerformanceReadout", showFPS)
            .apply()
    }

    fun setServer(address: String) {
        val normalized = ServerAddress.configuredOrigin(address, BuildConfig.DEBUG)
        if (normalized == server) return
        if (online || screen == Screen.CONNECTING) leave()
        else if (store.activeIntent() != null) store.setActiveIntent(null)
        server = normalized
        accountChanged()
        prefs.edit().putString("server", server).apply()
        statusRequest?.cancel()
        statusRequest = null
        statusInFlight = false
        statusEpoch++
        publicStatus = null
        latency = null
        refreshStatus()
        changed(true)
    }

    fun selectMode(value: String) {
        if (value !in modes) return
        if (rejectSurvivalRosterChange(value, value == "infinity", localSelected)) return
        modeProfiles["$profileContext:${if(rules.infinity) "infinity" else rules.mode}"] =
            rules.copy()
        val selected = rules.selectingMode(value, modeProfiles["$profileContext:$value"])
        if (online) {
            command("rules", "rules" to rulesJson(selected.serverRules()))
            return
        }
        val enteringLocal = publicSelected
        if (value != mode) configurationError = null
        rules = selected
        mode = value
        normalizeLocalTeams()
        if (enteringLocal && localBots.isEmpty()) resizeBots(3.coerceAtMost(maxLocalBots))
        publicSelected = false
        save()
        changed(true)
    }

    fun changeRules(value: RoomRules) {
        if (rejectSurvivalRosterChange(value.mode, value.infinity, localSelected)) return
        val updated =
            value.copy(
                teamMode =
                    if (!value.infinity && value.mode in listOf("ctf", "survival")) "teams"
                    else value.teamMode,
            )
        if (online) {
            command("rules", "rules" to rulesJson(updated.serverRules()))
            return
        }
        if (value != rules) configurationError = null
        rules = updated
        mode = if (rules.infinity) "infinity" else rules.mode
        publicSelected = false
        normalizeLocalTeams()
        modeProfiles["$profileContext:$mode"] = rules.copy()
        save()
        changed(true)
    }

    private fun rejectSurvivalRosterChange(
        mode: String,
        infinity: Boolean,
        paired: Boolean,
    ): Boolean {
        if (
            online || infinity || mode != "survival" || localBots.size + (if (paired) 2 else 1) <= 4
        )
            return false
        configurationError =
            "生存小队最多支持 4 辆坦克。请先移除一名机器人或本地玩家。"
        changed(true)
        return true
    }

    fun togglePublic(enabled: Boolean) {
        configurationError = null
        publicSelected = enabled
        if (online) command("select_public_infinity", "enabled" to enabled)
        else if (!enabled && !rules.infinity && localBots.isEmpty())
            resizeBots(3.coerceAtMost(maxLocalBots))
        save()
        changed(true)
    }

    private fun resizeBots(count: Int) {
        while (mutableLocalBots.size > count) mutableLocalBots.removeAt(mutableLocalBots.lastIndex)
        while (mutableLocalBots.size < count) {
            val id = (mutableLocalBots.maxOfOrNull { it.id } ?: 1) + 1
            val name =
                BotNames.next(mutableLocalBots.map { it.name } + callsign + localCallsign, id)
            mutableLocalBots.add(
                LocalBot(
                    id,
                    name,
                    GamePalette.index(id - 1),
                    difficulty,
                    nextLocalBotTeam(),
                ),
            )
        }
    }

    private fun nextLocalBotTeam(): Int {
        if (!rules.infinity && rules.mode == "survival") return 1
        if (rules.teamMode != "teams") return 0
        val first = localBots.count { it.team == 1 } + (if (localTeam == 1) 1 else 0)
        val second = localBots.count { it.team == 2 } + (if (localTeam == 2) 1 else 0)
        return if (first <= second) 1 else 2
    }

    private fun normalizeLocalTeams(resetCTF: Boolean = true) {
        if (!rules.infinity && rules.mode == "survival") {
            localTeam = 1
            secondLocalTeam = 1
            mutableLocalBots.indices.forEach { index ->
                mutableLocalBots[index] = mutableLocalBots[index].copy(team = 1)
            }
        } else if (!rules.infinity && rules.mode == "ctf") {
            localTeam = if (resetCTF) 1 else localTeam.coerceIn(1, 2)
            secondLocalTeam = secondLocalTeam.coerceIn(1, 2)
            mutableLocalBots.indices.forEach { index ->
                mutableLocalBots[index] =
                    mutableLocalBots[index].copy(
                        team =
                            if (resetCTF) if (index % 2 == 0) 2 else 1
                            else mutableLocalBots[index].team.coerceIn(1, 2),
                    )
            }
        }
        resizeBots(botCount.coerceAtMost(maxLocalBots))
    }

    fun addLocalBot() {
        if (botCount < maxLocalBots) {
            resizeBots(botCount + 1)
            save()
            changed(true)
        }
    }

    fun removeLocalBot(id: Int) {
        configurationError = null
        mutableLocalBots.removeAll { it.id == id }
        save()
        changed(true)
    }

    fun updateLocalBot(
        id: Int,
        name: String? = null,
        colorIndex: Int? = null,
        difficulty: String? = null,
        team: Int? = null,
    ) {
        val index = mutableLocalBots.indexOfFirst { it.id == id }
        if (index < 0) return
        val old = mutableLocalBots[index]
        val side =
            if (!rules.infinity && rules.mode == "survival") 1
            else team?.coerceIn(0, if (!rules.infinity && rules.mode == "ctf") 2 else 4) ?: old.team
        mutableLocalBots[index] =
            old.copy(
                name = name?.let { Callsigns.limit(it.trim()).ifBlank { "BOT" } } ?: old.name,
                colorIndex = colorIndex?.let(GamePalette::index) ?: old.colorIndex,
                difficulty = difficulty?.takeIf { it in BotDifficulty.names } ?: old.difficulty,
                team = side,
            )
        save()
        changed(true)
    }

    private fun preparePreview() {
        fixed = null
        practice = null
        localID = 1
        localID2 = null
        accumulator = 0.0
        previousFrame = 0
        maze = InfiniteMaze(7319)
        snapshot =
            ArenaSnapshot(
                tanks =
                    listOf(
                        ArenaTank(
                            id = localID,
                            name = callsign,
                            x = 126.0,
                            y = 126.0,
                            angle = -.6,
                            colorIndex = colorIndex,
                        ),
                    ),
                pickups =
                    listOf(
                        ArenaPickup(id = 1, x = 210.0, y = 210.0, type = "cannon"),
                        ArenaPickup(id = 2, x = 42.0, y = 210.0, type = "shield"),
                    ),
            )
    }

    val canUseReadyAction: Boolean
        get() =
            if (online) room?.canUseReadyAction(network.welcome?.id, publicSelected) == true
            else localStartError == null

    fun play() {
        if (online && !canUseReadyAction) return
        if (!online && !authorize(localSelected, publicSelected, ::play)) return
        localStartError?.let {
            error(it)
            return
        }
        save()
        neutral()
        if (online) {
            if (room?.optBoolean("infinityActive") == true) {
                spectatorAutoEnter = true
                if (!arenaNetwork.connected)
                    attachRoomArena(room?.optBoolean("infinityPublic") == true)
                else {
                    arenaActive = true
                    screen = Screen.PLAYING
                    paused = false
                    changed(true)
                }
            } else if (isHost) command(if (publicSelected) "start_public_infinity" else "start")
            else {
                ownCombatSeat?.let { command("ready", "ready" to !it.optBoolean("ready")) }
            }
            return
        }
        if (publicSelected) {
            online = true
            infinity = true
            arenaActive = true
            screen = Screen.CONNECTING
            changed(true)
            runCatching {
                arenaNetwork.connectPublic(
                    server,
                    callsign,
                    colorIndex,
                    localCallsign.takeIf { localSelected },
                    localColorIndex,
                    updateNames = true,
                )
            }
                .onFailure {
                    online = false
                    arenaActive = false
                    screen = Screen.READY
                    store.setActiveIntent(null)
                    error(it.message)
                }
            return
        }
        infinity = rules.infinity
        val seed = SecureRandom().nextInt()
        val secondaryPlayer =
            if (localSelected) LocalPilot(localCallsign, localColorIndex, secondLocalTeam) else null
        if (infinity) {
            practice =
                PracticeArena(
                    seed = seed,
                    name = callsign,
                    colorIndex = colorIndex,
                    botCount = botCount,
                    difficulty = difficulty,
                    secondaryPlayer = secondaryPlayer,
                )
            practice!!.configure(rules)
            practice!!.configurePilot(
                practice!!.localID,
                callsign,
                colorIndex,
                if (rules.teamMode == "teams") localTeam else 0,
            )
            practice!!.secondaryLocalID?.let {
                practice!!.configurePilot(
                    it,
                    localCallsign,
                    localColorIndex,
                    if (rules.teamMode == "teams") secondLocalTeam else 0,
                )
            }
            val firstBotID = (practice!!.secondaryLocalID ?: practice!!.localID) + 1
            localBots.forEachIndexed { index, bot ->
                practice!!.configurePilot(
                    index + firstBotID,
                    bot.name,
                    bot.colorIndex,
                    if (rules.teamMode == "teams") bot.team.coerceAtLeast(1) else 0,
                    bot.difficulty,
                )
            }
            fixed = null
            maze = practice!!.maze
            snapshot = practice!!.snapshot
        } else {
            fixed =
                FixedArena(
                    name = callsign,
                    colorIndex = colorIndex,
                    rules = rules,
                    botCount = botCount,
                    difficulty = difficulty,
                    seed = seed,
                    botNames = localBots.map { it.name },
                    botColors = localBots.map { it.colorIndex },
                    botDifficulties = localBots.map { it.difficulty },
                    botTeams = localBots.map { it.team },
                    localTeam = localTeam,
                    secondaryPlayer = secondaryPlayer,
                )
            practice = null
            maze = fixed!!.maze
            snapshot = fixed!!.snapshot
        }
        localID = practice?.localID ?: fixed!!.localID
        localID2 = practice?.secondaryLocalID ?: fixed?.secondaryLocalID
        val origin = server
        val owners = buildMap {
            platform.pilot(origin, 0)?.let { put(localID, it.accountId) }
            localID2?.let { id -> platform.pilot(origin, 1)?.let { put(id, it.accountId) } }
        }
        val roundMode = if (infinity) "infinity" else rules.mode
        val report: (List<LocalRoundResult>) -> Unit = { rounds ->
            rounds.forEach { round ->
                owners[round.pilot]?.let { roundOutbox.append(origin, it, roundMode, round) }
            }
        }
        practice?.onRounds = report
        fixed?.onRounds = report
        snapshot = practice?.snapshot ?: fixed!!.snapshot
        accumulator = 0.0
        previousFrame = 0
        paused = false
        screen = Screen.PLAYING
        changed(true)
    }

    private fun localRoster(): List<PresetSeat> = buildList {
        add(PresetSeat("human", callsign, colorIndex, localTeam))
        if (localSelected) add(PresetSeat("local", localCallsign, localColorIndex, secondLocalTeam))
        localBots.forEach { bot ->
            add(PresetSeat("bot", bot.name, bot.colorIndex, bot.team, bot.difficulty))
        }
    }

    private fun onlineRoster(current: JSONObject): List<PresetSeat> {
        val host = current.optInt("host")
        return current
            .optJSONArray("players")
            ?.objects()
            .orEmpty()
            .filter { player ->
                val kind = player.optString("kind")
                player.optInt("id") == host ||
                    kind == "bot" ||
                    kind == "local" && player.optInt("owner") == host
            }
            .sortedBy { it.optInt("id") != host }
            .map { player ->
                val seat = PresetSeat.fromJson(player)
                if (player.optInt("id") == host) seat.copy(kind = "human") else seat
            }
    }

    private fun readPresets(): MutableList<RoomPreset> {
        val presets = runCatching {
            JSONArray(prefs.getString("roomPresets", "[]")!!).objects()
        }
            .getOrDefault(emptyList())
            .mapNotNull { runCatching { RoomPreset.fromJson(it) }.getOrNull() }
            .takeLast(RoomPreset.maxCount)
            .toMutableList()
        if (presets.isEmpty())
            prefs.getString("preset", null)?.let { encoded ->
                runCatching {
                    RoomPreset("已保存的预设", SnapshotDecoder.rules(JSONObject(encoded)), null)
                }
                    .onSuccess { presets += it }
            }
        return presets
    }

    val canLoadPreset: Boolean
        get() {
            if (screen != Screen.READY) return false
            if (!online) return true
            val current = room ?: return false
            return isHost &&
                roomSetupOpen &&
                (current.optJSONArray("spectators")?.length() ?: 0) == 0 &&
                current.optJSONArray("players")?.objects().orEmpty().none {
                    it.optInt("id") != current.optInt("host") &&
                        it.optString("kind") !in setOf("bot", "local")
                }
        }

    fun savePreset(value: String): Boolean {
        val name = Callsigns.limit(value.trim(), RoomPreset.maxNameLength)
        if (name.isEmpty() || !isHost || screen != Screen.READY) return false
        val roster =
            if (online) room?.let(::onlineRoster)?.takeIf { it.isNotEmpty() } ?: return false
            else localRoster()
        mutablePresets.removeAll { it.name == name }
        mutablePresets.add(RoomPreset(name, rules.copy(), roster))
        if (mutablePresets.size > RoomPreset.maxCount) mutablePresets.removeAt(0)
        prefs
            .edit()
            .putString("roomPresets", JSONArray(mutablePresets.map(RoomPreset::toJson)).toString())
            .remove("preset")
            .apply()
        return true
    }

    fun loadPreset(preset: RoomPreset): Boolean {
        if (!offersEntry(preset.rules.mode, preset.rules.infinity)) return false
        if (!canLoadPreset) {
            error("房间没有联机访客或观战者时，房主才可加载预设。")
            return false
        }
        val roster = preset.roster
        if (roster == null) {
            if (rejectSurvivalRosterChange(preset.rules.mode, preset.rules.infinity, localSelected))
                return false
            changeRules(preset.rules)
            return true
        }
        if (online) {
            val current = onlineRoster(room ?: return false)
            val primary = current.firstOrNull() ?: return false
            val selectedSecondary = platform.pilot(server, 1)?.callsign
            if (roster.any { it.kind == "local" } && !authorize(true, true) { loadPreset(preset) })
                return false
            val localName =
                current.firstOrNull { it.kind == "local" }?.name
                    ?: selectedSecondary
                    ?: localCallsign
            val seats = roster.map { seat ->
                when (seat.kind) {
                    "human" -> seat.copy(name = primary.name)
                    "local" -> seat.copy(name = localName)
                    else -> seat
                }
            }
            command(
                "preset",
                "rules" to rulesJson(preset.rules.serverRules()),
                "roster" to seats.toServerRosterJson(),
            )
            return true
        }
        val primary = roster.firstOrNull()?.takeIf { it.kind == "human" } ?: return false
        val secondary = roster.firstOrNull { it.kind == "local" }
        val bots = roster.filter { it.kind == "bot" }
        if (bots.size > preset.rules.botCapacity(if (secondary == null) 1 else 2)) {
            error("已保存的阵容超过当前模式的坦克数量上限。")
            return false
        }
        rules = preset.rules.copy()
        mode = if (rules.infinity) "infinity" else rules.mode
        mutableLocalBots.clear()
        bots.forEachIndexed { index, bot ->
            mutableLocalBots.add(LocalBot(index + 2, bot.name, bot.color, bot.difficulty, bot.team))
        }
        configurationError = null
        localTeam = primary.team.coerceIn(1, 4)
        localSelected = secondary != null
        secondLocalTeam = secondary?.team?.coerceIn(1, 4) ?: 1
        localColorIndex = secondary?.color ?: 1
        publicSelected = false
        normalizeLocalTeams(resetCTF = false)
        save()
        changed(true)
        return true
    }

    fun share(forQueue: Boolean = false, listed: Boolean = false) {
        if (online) return
        if (!authorize(localSelected, true) { share(forQueue, listed) }) return
        save()
        arenaNetwork.disconnect(false)
        arenaActive = false
        online = true
        infinity = rules.infinity
        screen = Screen.CONNECTING
        pendingQueue = forQueue
        pendingPublicSelection = publicSelected
        queuePacket = null
        spectatorAutoEnter = true
        runCatching {
                network.connectPublishedRoom(
                    server,
                    callsign,
                    rulesJson(rules.serverRules()),
                    localRoster().toServerRosterJson(),
                    roomName.takeIf { it.isNotBlank() },
                    listed = listed,
                )
            }
            .onFailure {
                pendingQueue = false
                pendingPublicSelection = false
                online = false
                screen = Screen.READY
                error(it.message)
            }
        changed(true)
    }

    fun join(code: String, spectator: Boolean = false, directoryId: String? = null) {
        val includeLocal =
            !spectator && (if (room != null) roomLocalPilot != null else localSelected)
        join(code, spectator, includeLocal, directoryId)
    }

    private fun join(
        code: String,
        spectator: Boolean,
        includeLocal: Boolean,
        directoryId: String? = null,
    ) {
        if (!authorize(includeLocal, true) { join(code, spectator, includeLocal, directoryId) })
            return
        save()
        if (online) leave()
        online = true
        screen = Screen.CONNECTING
        infinity = false
        pendingQueue = false
        pendingPublicSelection = false
        pendingLocalJoin = includeLocal
        queuePacket = null
        spectatorAutoEnter = true
        runCatching { network.connectRoom(server, callsign, code.trim(), spectator, directoryId) }
            .onFailure {
                pendingLocalJoin = false
                online = false
                screen = Screen.READY
                error(it.message)
            }
        changed(true)
    }

    fun findRanked() {
        if (!matchmakingAvailable) return
        if (online) {
            command("ranked_join", "category" to "human")
            return
        }
        if (!authorize(false, true, ::findRanked)) return
        pendingRanked = true
        online = true
        arenaActive = false
        infinity = false
        pendingLocalJoin = false
        screen = Screen.CONNECTING
        runCatching { network.connectRoom(server, callsign) }
            .onFailure {
                leave()
                error(it.message)
            }
        changed(true)
    }

    fun findMatch() {
        if (!matchmakingAvailable) return
        if (online) command("queue_info") else share(forQueue = true)
    }

    fun leave() {
        pendingRanked = false
        authGeneration++
        pendingQueue = false
        pendingPublicSelection = false
        pendingLocalJoin = false
        queuePacket = null
        spawnNotices.clear()
        neutral()
        arenaNetwork.disconnect()
        network.disconnect()
        store.setActiveIntent(null)
        arenaActive = false
        room = null
        online = false
        paused = false
        screen = Screen.READY
        localID = 1
        localID2 = null
        followingID = 0
        latency = null
        timeline.reset()
        timelineOwner = null
        timelineConnection = -1
        renameNames.fill(null)
        renameRequests.fill(0)
        rules = savedLocalRules.copy()
        mode = savedLocalMode
        publicSelected = savedLocalPublic
        localSelected = savedLocalSelected
        configurationError = null
        preparePreview()
        status = "可以立即本地对战，也可以分享房间邀请好友联机。"
        changed(true)
    }

    fun lobby(endMatch: Boolean = true) {
        neutral()
        paused = false
        if (online && room != null) {
            arenaNetwork.disconnect()
            arenaActive = false
            spectatorAutoEnter = false
            followingID = 0
            localID = network.welcome?.id ?: localID
            localID2 = network.welcome?.localId
            if (endMatch && isHost) command("lobby")
            screen = Screen.READY
            changed(true)
        } else if (online) leave()
        else {
            screen = Screen.READY
            preparePreview()
            changed(true)
        }
    }

    val canResume: Boolean
        get() =
            (!online || activeNetwork.connected) && (spectating || !Callsigns.botReserved(callsign))

    val canRestartWave: Boolean
        get() =
            if (online) room?.optBoolean("canRestartWave") == true
            else fixed?.canRestartWave == true

    val canRequestRematch: Boolean
        get() {
            if (!online || room?.optJSONObject("matchmaking") != null) return true
            if (isHost) return room?.optBoolean("canStart") == true
            return ownCombatSeat?.optBoolean("ready") == false
        }

    val rematchTitle: String
        get() {
            if (!online || isHost || room?.optJSONObject("matchmaking") != null) return "再来一局 ↻"
            val own = ownCombatSeat ?: return "等待房主"
            return if (own.optBoolean("ready")) "已准备 ✓" else "准备再战"
        }

    internal val ownCombatSeat: JSONObject?
        get() =
            room?.optJSONArray("players")?.objects()?.firstOrNull {
                it.optInt("id") == network.welcome?.id
            }

    fun restartMatch(wave: Boolean = false) {
        if (!wave && !canRequestRematch) return
        if (!online && !authorize(localSelected, false) { restartMatch(wave) }) return
        neutral()
        paused = false
        previousFrame = 0
        accumulator = 0.0
        if (!online) {
            val arena = fixed
            if (arena == null) play()
            else {
                if (wave) arena.restartWave() else arena.restart()
                maze = arena.maze
                snapshot = arena.snapshot
                screen = Screen.PLAYING
                changed(true)
            }
        } else if (wave) {
            snapshot.objectives?.survival?.let {
                command("restart_wave", "generation" to snapshot.generation, "wave" to it.wave)
            }
        } else if (room?.optJSONObject("matchmaking") != null) command("rematch")
        else if (isHost) command("start")
        else {
            command("ready", "ready" to true)
            screen = Screen.READY
            changed(true)
        }
    }

    fun pause(value: Boolean) {
        paused = value
        neutral()
        previousFrame = 0
        changed(true)
    }

    fun neutral() {
        input = GameInput()
        input2 = GameInput()
        for (id in listOfNotNull(localID, localID2)) {
            practice?.resetFire(id)
            fixed?.combat?.resetFire(id)
        }
        cancelFireFeedback()
        if (online && hasLocalPlayer) {
            val client = activeNetwork
            if (!spectating)
                client.sendInput(
                    timeline.neutralPacket(),
                    paused = true,
                    player = localID,
                    member = client.welcome?.member,
                )
            if (canControlSecondary)
                client.sendInput(
                    timeline.neutralLocalPacket() ?: GameInput(),
                    paused = true,
                    local = true,
                    player = localID2,
                    member = client.welcome?.localMember,
                )
        }
        timeline.neutralize()
    }

    private var lastGrantRefresh = 0L

    private fun refreshLocalGrants() {
        val now = System.currentTimeMillis() / 1000
        if (online || screen != Screen.READY || now - lastGrantRefresh < 3600) return
        val origin = server
        val seats =
            (0..1).filter {
                platform.pilot(origin, it)?.let { p ->
                    p.callsign.isNotBlank() && p.offlineExpiry() < now + 24 * 3600
                } == true
            }
        if (seats.isEmpty()) return
        lastGrantRefresh = now
        platform.run({ seats.forEach { platform.renew(origin, it) } }) {}
    }

    fun foreground() {
        roundOutbox.resume(server)
        refreshLocalGrants()
        active = true
        previousFrame = 0
        val intent =
            if (online || !extraGameModesEnabled) null
            else store.activeIntent()?.takeIf { it.origin == server }
        if (online) {
            network.resume()
            if (arenaActive) arenaNetwork.resume()
        } else if (intent != null) {
            val primary = platform.pilot(server, 0)
            val secondary = platform.pilot(server, 1)
            if (
                primary == null ||
                    primary.callsign != intent.name ||
                    intent.localName != null && intent.localName != secondary?.callsign
            ) {
                store.setActiveIntent(null)
                return
            }
            if (!authorize(intent.localName != null, true, ::foreground)) return
            online = true
            infinity = true
            arenaActive = true
            screen = Screen.CONNECTING
            callsign = intent.name
            localSelected = intent.localName != null
            localCallsign = intent.localName ?: localCallsign
            colorIndex = intent.colorIndex
            localColorIndex = intent.localColorIndex
            runCatching { arenaNetwork.restorePublicIntent() }
                .onFailure {
                    online = false
                    arenaActive = false
                    screen = Screen.READY
                    store.setActiveIntent(null)
                    error(it.message)
                }
            changed(true)
        }
        main.removeCallbacks(statusTicker)
        main.post(statusTicker)
    }

    fun background() {
        roundOutbox.pause()
        active = false
        neutral()
        network.suspend()
        arenaNetwork.suspend()
        previousFrame = 0
        statusRequest?.cancel()
        statusRequest = null
        statusInFlight = false
        statusEpoch++
        main.removeCallbacks(statusTicker)
    }

    fun release() {
        background()
        network.close()
        arenaNetwork.close()
        main.removeCallbacksAndMessages(null)
        arenaDirectory.close()
        platform.close()
    }

    fun refreshStatus() {
        if (
            !active ||
                statusInFlight ||
                screen != Screen.READY ||
                (!publicSelected && (!showFPS || network.connected))
        )
            return
        statusInFlight = true
        val requestedServer = server
        val requestEpoch = ++statusEpoch
        statusRequest =
            arenaDirectory.publicStatus(server) { result ->
                if (requestEpoch == statusEpoch) {
                    statusInFlight = false
                    statusRequest = null
                    if (active && requestedServer == server && screen == Screen.READY)
                        result.onSuccess {
                            publicStatus = it
                            if (!network.connected) latency = it.latencyMilliseconds
                            changed(false)
                        }
                }
            }
    }

    fun frame(nanos: Long) {
        if (!active) return
        if (
            !online && screen == Screen.PLAYING && System.currentTimeMillis() / 1000 >= localExpiry
        ) {
            leave()
            error("本地游玩授权已到期，请联网续期。")
            return
        }
        val dt =
            if (previousFrame == 0L) 0.0 else ((nanos - previousFrame) / 1e9).coerceIn(0.0, .08)
        previousFrame = nanos
        // Mutable controller inputs must be sampled before physics so their edge is not replayed.
        observeFire(false, input.fire, nanos)
        observeFire(true, input2.fire, nanos)
        if (screen == Screen.PLAYING && !paused) {
            if (online) {
                val client = activeNetwork
                snapshot =
                    timeline.render(
                        dt,
                        input,
                        nanos / 1e9,
                        maze,
                        input2 = input2.takeIf { localID2 != null },
                        sendLocal = { packet ->
                            if (canControlSecondary)
                                client.sendInput(
                                    packet,
                                    local = true,
                                    player = localID2,
                                    member = client.welcome?.localMember,
                                )
                        },
                    ) { packet ->
                        if (!spectating)
                            client.sendInput(
                                packet,
                                player = localID,
                                member = client.welcome?.member,
                            )
                    } ?: snapshot
            } else {
                accumulator += dt
                var steps = 0
                if (offlinePrimary != localID || offlineSecondary != localID2) {
                    offlineInputs.clear()
                    offlinePrimary = localID
                    offlineSecondary = localID2
                }
                offlineInputs[localID] = input
                localID2?.let { offlineInputs[it] = input2 }
                while (accumulator + 1e-9 >= 1.0 / 60 && steps < 5) {
                    practice?.step(offlineInputs, 1.0 / 60)
                    fixed?.step(offlineInputs, 1.0 / 60)
                    accumulator = max(0.0, accumulator - 1.0 / 60)
                    steps++
                }
                snapshot =
                    practice?.presentationSnapshot(accumulator * 60, input, input2)
                        ?: fixed?.presentationSnapshot(accumulator * 60, input, input2)
                        ?: snapshot
                fixed?.let { maze = it.maze }
            }
        }
        if (
            screen == Screen.PLAYING &&
                paused &&
                (authoritativeSnapshot.result != null ||
                    authoritativeSnapshot.phase in listOf("roundOver", "matchOver"))
        ) {
            snapshot =
                if (online) timeline.renderTerminal(dt) ?: snapshot
                else if (finishingProjectilePresentation)
                    practice?.presentationSnapshot(0.0, nowSeconds = nanos / 1e9)
                        ?: fixed?.presentationSnapshot(0.0, nowSeconds = nanos / 1e9)
                        ?: snapshot
                else snapshot
        }
        val authority = authoritativeSnapshot
        val feedbackPlaying = fireFeedbackPlaying(authority)
        previewRecoil =
            fireFeedback.pulse(
                authority.tanks.firstOrNull { it.id == localID },
                authority.generation,
                feedbackPlaying,
                nanos / 1e9,
            )
        localPreviewRecoil =
            localFireFeedback.pulse(
                localID2?.let { id -> authority.tanks.firstOrNull { it.id == id } },
                authority.generation,
                feedbackPlaying,
                nanos / 1e9,
            )
        present(snapshot, maze, localID, localID2, online)
        if (screen == Screen.PLAYING) {
            uiElapsed += dt
            val authority = authoritativeSnapshot
            val primaryEpoch =
                authority.tanks.firstOrNull { it.id == localID }?.ammoEpoch ?: Long.MIN_VALUE
            val secondaryEpoch =
                localID2?.let { id -> authority.tanks.firstOrNull { it.id == id }?.ammoEpoch }
                    ?: Long.MIN_VALUE
            val refilled = primaryEpoch != hudAmmoEpoch || secondaryEpoch != hudLocalAmmoEpoch
            hudAmmoEpoch = primaryEpoch
            hudLocalAmmoEpoch = secondaryEpoch
            if (uiElapsed >= .1 || refilled) {
                uiElapsed %= .1
                changed(false)
            }
        } else uiElapsed = 0.0
    }

    private var hudAmmoEpoch = Long.MIN_VALUE
    private var hudLocalAmmoEpoch = Long.MIN_VALUE

    fun cancelFireFeedback() {
        fireFeedback.reset(input.fire)
        localFireFeedback.reset(input2.fire)
        previewRecoil = 0.0
        localPreviewRecoil = 0.0
    }

    private fun fireFeedbackPlaying(state: ArenaSnapshot) =
        audioGameplayActive &&
            fireFeedbackAllowed() &&
            state.phase == "playing" &&
            state.result == null &&
            state.objectives?.survival?.status != "break"

    private fun observeFire(local: Boolean, fire: Boolean, nanos: Long) {
        val state = authoritativeSnapshot
        val id = if (local) localID2 else localID
        val tank = id?.let { target -> state.tanks.firstOrNull { it.id == target } }
        val edge = fire != (if (local) observedLocalFire else observedFire)
        if (local) observedLocalFire = fire else observedFire = fire
        val playing = fireFeedbackPlaying(state)
        if (edge && playing && id != null && tank != null && tank.hp > 0) {
            if (online) {
                val client = activeNetwork
                timeline.inputEdgePacket(if (local) input2 else input, local)?.let { packet ->
                    client.sendInput(
                        packet,
                        local = local,
                        player = id,
                        member = if (local) client.welcome?.localMember else client.welcome?.member,
                    )
                }
            } else {
                practice?.captureFire(id, fire)
                fixed?.combat?.captureFire(id, fire)
            }
        }
        val age = if (online) max(0.0, nanos / 1e9 - timeline.authoritativeArrivalTime) else 0.0
        val accepted =
            (if (local) localFireFeedback else fireFeedback).controls(
                fire,
                tank,
                state.generation,
                playing,
                nanos / 1e9,
                age,
            )
        if (
            accepted &&
                tank != null &&
                !muted &&
                volume > 0 &&
                PressFireFeedback.ammoUnavailable(tank, state, age, infinity)
        )
            emitAudioCue(AudioCue.DRY_FIRE)
    }

    val finishingProjectilePresentation: Boolean
        get() =
            if (online) timeline.hasPendingProjectileFlights
            else
                practice?.hasPendingProjectileFlights ?: fixed?.hasPendingProjectileFlights ?: false

    /** HUD and input readiness always read immediate authority, never a held contact body. */
    val authoritativeSnapshot: ArenaSnapshot
        get() =
            if (online) timeline.authoritativeSnapshot ?: snapshot
            else practice?.snapshot ?: fixed?.snapshot ?: snapshot

    fun renameCallsign(name: String, seat: Int = 0) {
        val origin = server
        if (platform.pilot(origin, seat) == null) {
            requireLogin(seat)
            return
        }
        platform.run({ platform.rename(origin, seat, name.trim()) }) { result ->
            if (server == origin) result.onFailure { error(it.message) }
        }
    }

    fun addRoomLocalPilot() {
        if (!canAddRoomLocalPilot || !authorize(true, true, ::addRoomLocalPilot)) return
        command("add", "kind" to "local", "name" to localCallsign)
    }

    fun command(type: String, vararg fields: Pair<String, Any?>) {
        val json = JSONObject().put("type", type)
        fields.forEach { (key, value) -> json.put(key, value) }
        val target = json.optInt("target", -1)
        if (type == "rename" && json.has("name")) {
            renameCallsign(json.getString("name"), 0)
            return
        }
        if (
            type in setOf("rename_local", "configure") &&
                json.has("name") &&
                target == network.welcome?.localId
        ) {
            renameCallsign(json.getString("name"), 1)
            return
        }
        runCatching { (if (room != null) network else activeNetwork).send(json) }
            .onFailure { error(it.message) }
    }

    private fun error(message: String?) {
        status = message ?: "无法完成此操作。"
        changed(true)
        notifyError(status)
    }

    private fun attachRoomArena(public: Boolean) {
        val identity = network.welcome ?: return
        if (public && identity.spectating) {
            status = "房间无限战场支持观战。"
            changed(true)
            return
        }
        val code = identity.room ?: return
        val token = identity.token ?: return
        infinity = true
        arenaActive = true
        screen = Screen.CONNECTING
        val roomLocal =
            room?.optJSONArray("players")?.let { rows ->
                (0 until rows.length())
                    .map { rows.getJSONObject(it) }
                    .firstOrNull {
                        it.optString("kind") == "local" && it.optInt("owner", -1) == identity.id
                    }
            }
        val hasLocal = identity.localId != null || roomLocal != null
        if (public)
            store.setActiveIntent(
                PublicIntent(
                    server,
                    callsign,
                    colorIndex,
                    if (hasLocal) roomLocal?.optString("name", localCallsign) ?: localCallsign
                    else null,
                    localColorIndex,
                ),
            )
        runCatching {
            arenaNetwork.connectRoomInfinity(
                server,
                code,
                token,
                includeLocal = hasLocal,
                spectating = identity.spectating,
            )
        }
            .onFailure {
                arenaActive = false
                screen = Screen.READY
                error(it.message)
            }
        changed(true)
    }

    private fun networkEvent(event: NetworkEvent, fromArena: Boolean) {
        val previousScreen = screen
        val client = if (fromArena) arenaNetwork else network
        val isPlayingClient = if (arenaActive) fromArena else !fromArena
        when (event) {
            is NetworkEvent.Status ->
                if (isPlayingClient || screen == Screen.CONNECTING) status = event.message
            is NetworkEvent.Welcome -> {
                val welcome = event.welcome
                if (isPlayingClient) {
                    localID = welcome.id
                    localID2 =
                        welcome.localId.takeUnless {
                            welcome.spectating && (fromArena || welcome.isPublic)
                        }
                    followingID = welcome.following
                    welcome.seed?.let { maze = InfiniteMaze(it) }
                    if (fromArena || welcome.isPublic) {
                        screen = Screen.PLAYING
                    } else screen = Screen.READY
                    val newTransport =
                        timelineOwner !== client ||
                            timelineConnection != client.connectionGeneration
                    timeline.setLocalIDs(
                        if (welcome.spectating) -1 else localID,
                        localID2,
                        client.lastLocalInputSequence,
                    )
                    if (newTransport) {
                        timeline.reset(client.lastInputSequence, client.lastLocalInputSequence)
                        timelineOwner = client
                        timelineConnection = client.connectionGeneration
                        previousFrame = 0
                    } else if (!fromArena && previousScreen == Screen.PLAYING)
                        screen = previousScreen
                }
            }
            is NetworkEvent.State ->
                if (isPlayingClient) {
                    audioStateOwner = client
                    audioStateConnection = client.connectionGeneration
                    if (client.isPublic)
                        spawnNotices.accept(event.snapshot.godlikeSpawns, System.nanoTime() / 1e9)
                    val previous = timeline.authoritativeSnapshot
                    timeline.accept(event.snapshot, System.nanoTime() / 1e9)
                    if (client.isPublic && client.welcome?.spectating != true) {
                        val accepted = timeline.authoritativeSnapshot
                        val primary =
                            GamePalette.changedPilotColor(
                                previous?.tanks?.firstOrNull { it.id == localID }?.colorIndex,
                                accepted?.tanks?.firstOrNull { it.id == localID }?.colorIndex,
                            )
                        val secondary = localID2?.let { id ->
                            GamePalette.changedPilotColor(
                                previous?.tanks?.firstOrNull { it.id == id }?.colorIndex,
                                accepted?.tanks?.firstOrNull { it.id == id }?.colorIndex,
                            )
                        }
                        if (primary != null || secondary != null) {
                            if (
                                primary != null && primary != colorIndex ||
                                    secondary != null && secondary != localColorIndex
                            ) {
                                if (primary != null) colorIndex = primary
                                if (secondary != null) localColorIndex = secondary
                                prefs
                                    .edit()
                                    .putInt("color", colorIndex)
                                    .putInt("localColor", localColorIndex)
                                    .apply()
                            }
                            store
                                .activeIntent()
                                ?.takeIf { it.origin == server }
                                ?.let { old ->
                                    val updated =
                                        old.copy(
                                            colorIndex = primary ?: old.colorIndex,
                                            localColorIndex = secondary ?: old.localColorIndex,
                                        )
                                    if (updated != old) store.setActiveIntent(updated)
                                }
                        }
                    }
                    if (event.snapshot.spectating) followingID = event.snapshot.following
                    event.snapshot.world?.let { world ->
                        if (maze?.world !== world) maze = InfiniteMaze(world)
                    }
                    if (event.snapshot.phase != "lobby") screen = Screen.PLAYING
                    snapshot = event.snapshot
                    for (seat in 0..1) {
                        val id = if (seat == 0) localID else localID2
                        event.snapshot.tanks
                            .firstOrNull { it.id == id }
                            ?.let { tank ->
                                if (committedCallsigns[seat] != tank.name) {
                                    committedCallsigns[seat] = tank.name
                                }
                            }
                    }
                }
            is NetworkEvent.Latency -> if (isPlayingClient) latency = event.milliseconds
            is NetworkEvent.InfinityStarted ->
                if (!fromArena) {
                    spectatorAutoEnter = true
                    attachRoomArena(event.isPublic)
                }
            is NetworkEvent.Reconnecting ->
                if (isPlayingClient) {
                    neutral()
                    status = "正在重连… (${event.attempt})"
                }
            is NetworkEvent.Disconnected ->
                if (isPlayingClient && event.message != null) status = event.message
            is NetworkEvent.Error -> {
                if (
                    fromArena &&
                        event.terminal &&
                        event.code == "room_access_changed" &&
                        room != null
                ) {
                    neutral()
                    paused = false
                    arenaNetwork.disconnect(false)
                    arenaActive = false
                    followingID = 0
                    screen = Screen.READY
                    status = event.message
                } else if (
                    event.terminal &&
                        !fromArena &&
                        arenaActive &&
                        arenaNetwork.isPublic &&
                        event.code !in
                            setOf("login_required", "local_login_required", "session_replaced")
                ) {
                    // Public accounts survive loss of the temporary party/room route.
                    network.disconnect(false)
                    room = null
                } else {
                    neutral()
                    paused = false
                    if (event.terminal) {
                        pendingRanked = false
                        pendingQueue = false
                        pendingPublicSelection = false
                        pendingLocalJoin = false
                        screen = Screen.READY
                        online = false
                        room = null
                        arenaActive = false
                        network.disconnect(false)
                        arenaNetwork.disconnect(false)
                        store.setActiveIntent(null)
                    }
                    error(event.message)
                }
            }
            is NetworkEvent.Packet -> packet(event.packet, fromArena)
        }
        // Display-paced frame() owns HUD updates. Network snapshots must not
        // trigger an additional hierarchy/layout pass at every server tick.
        if (event !is NetworkEvent.State) changed(event !is NetworkEvent.Latency)
        else if (screen != previousScreen) changed(true)
    }

    private fun packet(packet: JSONObject, fromArena: Boolean) {
        when (packet.optString("type")) {
            "guest_invite" -> {
                if (fromArena || !isHost || roomCode != packet.optString("room")) return
                if (!packet.optBoolean("enabled")) {
                    status = "Agent 直播邀请已关闭。"
                } else {
                    ServerAddress.guestInstruction(packet.optString("prompt"), server)
                        ?.let(copyGuestInvite)
                }
            }
            "room" -> {
                if (fromArena) return
                if (room?.optString("code")?.let { it != packet.optString("code") } == true)
                    queuePacket = null
                room = packet
                packet.optJSONArray("players")?.let { rows ->
                    for (seat in 0..1) {
                        val id = if (seat == 0) network.welcome?.id else network.welcome?.localId
                        val player =
                            (0 until rows.length())
                                .map { rows.getJSONObject(it) }
                                .firstOrNull { it.optInt("id") == id }
                        player
                            ?.optString("name")
                            ?.takeIf { it.isNotBlank() && it != committedCallsigns[seat] }
                            ?.let { name -> committedCallsigns[seat] = name }
                    }
                }
                packet.optJSONObject("rules")?.let {
                    rules = SnapshotDecoder.rules(it)
                    mode = if (rules.infinity) "infinity" else rules.mode
                }
                val publishedPublic = pendingPublicSelection && isHost
                pendingPublicSelection = false
                publicSelected = publishedPublic || packet.optBoolean("infinityPublic")
                if (publishedPublic && !packet.optBoolean("infinityPublic"))
                    command("select_public_infinity", "enabled" to true)
                if (pendingRanked) {
                    pendingRanked = false
                    command("ranked_join", "category" to "human")
                }
                if (pendingQueue) {
                    pendingQueue = false
                    command("queue_info")
                }
                if (packet.optString("phase") == "lobby" && !packet.optBoolean("infinityActive")) {
                    if (arenaActive) {
                        arenaNetwork.disconnect()
                        arenaActive = false
                        localID = network.welcome?.id ?: localID
                        localID2 = network.welcome?.localId
                    }
                    screen = Screen.READY
                    followingID = 0
                } else if (
                    packet.optBoolean("infinityActive") && !packet.optBoolean("infinityPublic")
                ) {
                    val changedRole =
                        arenaActive &&
                            arenaNetwork.welcome?.let { it.spectating != roomSpectating } == true
                    if (changedRole) {
                        spectatorAutoEnter = true
                        neutral()
                        arenaNetwork.disconnect(false)
                        arenaActive = false
                    }
                    if (!arenaActive && (roomSpectating && spectatorAutoEnter || changedRole))
                        attachRoomArena(false)
                }
                infinity = arenaActive || rules.infinity
                if (pendingLocalJoin) {
                    pendingLocalJoin = false
                    if (!roomSpectating) addRoomLocalPilot()
                }
            }
            "followed" -> if (fromArena && spectating) followingID = packet.optInt("following")
            "room_renamed" -> {
                packet
                    .optString("room")
                    .takeIf { it.isNotBlank() }
                    ?.let {
                        network.updateResumeRoomCode(it)
                        arenaNetwork.updateResumeRoomCode(it)
                        room?.put("code", it)
                    }
            }
            "renamed",
            "rename_error" -> {
                val seat =
                    packet.renamedSeat(
                        if (fromArena) localID else network.welcome?.id ?: localID,
                        if (fromArena) localID2 else network.welcome?.localId,
                    ) ?: return
                if (fromArena && packet.optLong("requestId") != renameRequests[seat]) return
                val expected = renameNames[seat]
                val draft = if (seat == 0) callsign else localCallsign
                if (expected != null && draft != expected) return
                if (packet.optString("type") == "rename_error") {
                    renameNames[seat] = null
                    error(packet.optString("message", "无法使用该呼号。"))
                } else {
                    val value = packet.optString("name", draft)
                    if (expected == null || value == expected) {
                        if (seat == 1) localCallsign = value else callsign = value
                        renameNames[seat] = null
                        save()
                    }
                }
            }
            "error" -> {
                if (!fromArena && packet.optString("action") == "select_public_infinity")
                    publicSelected = room?.optBoolean("infinityPublic") == true
            }
            "queue_catalog",
            "queue_status",
            "queue_cancelled" -> {
                if (fromArena) return
                if (!packet.has("queues"))
                    queuePacket?.optJSONArray("queues")?.let { packet.put("queues", it) }
                queuePacket = packet
            }
            "unshared" ->
                if (!fromArena) {
                    leave()
                    error(packet.optString("message", "房间已不可用。"))
                }
            "leaderboard_reset" -> status = "排行榜已重置，所有人从 0 分开始。"
        }
    }

    companion object {
        const val defaultServer = "https://leqra.com"
        const val matchmakingAvailable = false
        const val extraGameModesTestArgument = "testExtraGameModes"

        val modes =
            linkedMapOf(
                "infinity" to "无限模式",
                "elimination" to "淘汰赛",
                "ctf" to "夺旗",
                "koth" to "占点",
                "survival" to "生存",
            )

        fun rulesJson(r: RoomRules) = ProtocolJson.rules(r)
    }
}
