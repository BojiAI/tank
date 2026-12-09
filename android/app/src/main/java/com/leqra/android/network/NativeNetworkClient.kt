package com.leqra.android.network

import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import com.leqra.android.BuildConfig
import com.leqra.android.accounts.AccountStore
import com.leqra.android.accounts.PlatformPilot
import com.leqra.android.accounts.PublicIntent
import com.leqra.core.GameInput
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlin.math.min
import kotlin.math.pow
import okhttp3.Call
import okhttp3.Callback
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import org.json.JSONArray
import org.json.JSONObject

/** Native transport. Public mutations and event delivery belong to the main thread. */
class NativeNetworkClient(
    private val store: AccountStore,
    var onEvent: (NetworkEvent) -> Unit = {},
    private val main: Handler = Handler(Looper.getMainLooper()),
) {
    private val http =
        OkHttpClient.Builder()
            .followRedirects(false)
            .followSslRedirects(false)
            .connectTimeout(6, TimeUnit.SECONDS)
            .readTimeout(0, TimeUnit.SECONDS)
            .build()
    private var socket: WebSocket? = null
    private var discovery: Call? = null
    private var epoch = 0L
    private var origin: String? = null
    private var infinity = false
    private var pendingJoin = JSONObject()
    private var resumeJoin: JSONObject? = null
    private var retryAttempt = 0
    private var deadline: Long? = null
    private var suspended = false
    private var lastReceived = 0L
    private var sequence = 0L
    private var localSequence = 0L
    private var renameSequence = 0L
    private val pingTimes = LinkedHashSet<Long>()
    private var retry: Runnable? = null
    private var heartbeat: Runnable? = null
    var connected: Boolean = false
        private set

    private var serverVersion: String? = null
    val connectedServerVersion: String?
        get() = if (connected) serverVersion else null

    var welcome: NetworkWelcome? = null
        private set

    internal val connectionGeneration: Long
        get() = epoch

    private sealed interface Incoming {
        class State(val snapshot: com.leqra.core.ArenaSnapshot) : Incoming

        class Packet(val json: JSONObject) : Incoming
    }

    var automaticallyReconnects = true
    val lastInputSequence: Long
        get() = sequence

    val lastLocalInputSequence: Long
        get() = localSequence

    val isPublic: Boolean
        get() = infinity && !pendingJoin.has("code")

    fun connectPublic(
        origin: String,
        name: String,
        colorIndex: Int,
        localName: String? = null,
        localColorIndex: Int = 1,
        updateNames: Boolean = false,
    ) {
        val normalized = ServerAddress.origin(origin)
        val join =
            JSONObject()
                .put("type", "join")
                .put("name", name)
                .put("colorIndex", colorIndex.coerceIn(0, 7))
                .put("localName", localName)
        if (localName != null) {
            attachLocalCredential(join, normalized)
            join.put("localColorIndex", localColorIndex.coerceIn(0, 7))
        }
        store.setActiveIntent(
            PublicIntent(normalized, name, colorIndex, localName, localColorIndex)
        )
        begin(normalized, true, join, false)
    }

    /** Restores only deliberately active public play. Merely saving a P2 key never joins P2. */
    fun restorePublicIntent(): Boolean {
        val saved = store.activeIntent() ?: return false
        connectPublic(
            saved.origin,
            saved.name,
            saved.colorIndex,
            saved.localName,
            saved.localColorIndex,
        )
        return true
    }

    fun connectRoom(
        origin: String,
        name: String,
        code: String? = null,
        spectating: Boolean = false,
        directoryId: String? = null,
    ) {
        val join =
            JSONObject()
                .put("type", if (code.isNullOrBlank()) "create" else "join")
                .put("name", name)
                .put("spectating", spectating)

        if (directoryId != null) join.put("directory", true).put("directoryId", directoryId)
        if (!code.isNullOrBlank()) join.put("code", code)
        begin(ServerAddress.origin(origin), false, join, false)
    }

    fun connectPublishedRoom(
        origin: String,
        name: String,
        rules: JSONObject,
        roster: JSONArray,
        code: String? = null,
        listed: Boolean = false,
    ) {
        val join =
            JSONObject()
                .put("type", "publish")
                .put("name", name)
                .put("rules", rules)
                .put("roster", roster)
                .put("code", code)

        if (listed) join.put("listed", true)
        if ((0 until roster.length()).any { roster.getJSONObject(it).optString("kind") == "local" })
            attachLocalCredential(join, origin)
        begin(ServerAddress.origin(origin), false, join, false)
    }

    fun connectRoomInfinity(
        origin: String,
        code: String,
        token: String,
        resume: Boolean = false,
        generation: Long? = null,
        includeLocal: Boolean = false,
        spectating: Boolean = false,
        target: Int? = null,
    ) {
        val join =
            JSONObject()
                .put("type", "join")
                .put("code", code)
                .put("token", token)
                .put("spectating", spectating)
        if (spectating && target != null && target > 0) join.put("target", target)
        if (resume) join.put("resume", true).put("generation", generation)
        if (includeLocal && !spectating) attachLocalCredential(join, origin)
        begin(ServerAddress.origin(origin), true, join, resume)
    }

    private fun gamePilot(origin: String, seat: Int): PlatformPilot {
        val pilot = store.platformPilot(origin, seat)
        require(pilot != null && pilot.hasGameSession(System.currentTimeMillis() / 1000)) {
            "请先登录 P${seat+1} 账号。"
        }
        return pilot
    }

    private fun attachLocalCredential(json: JSONObject, origin: String) {
        val secondary = gamePilot(origin, 1)
        require(secondary.accountId != gamePilot(origin, 0).accountId) { "P1 和 P2 需要独立账号。" }
        json.put("local_game_session", secondary.gameSession)
    }

    fun send(command: JSONObject) {
        // These mutations can register/migrate P2, so its durable candidate must precede the send.
        val type = command.optString("type")
        if (
            infinity &&
                welcome?.spectating == true &&
                type in setOf("input", "rename", "rename_local")
        )
            return
        val includesLocal =
            type == "add" && command.optString("kind") == "local" ||
                type == "preset" &&
                    command.optJSONArray("roster")?.let { rows ->
                        (0 until rows.length()).any {
                            rows.getJSONObject(it).optString("kind") == "local"
                        }
                    } == true
        val editsLocal =
            type in setOf("configure", "rename_local") &&
                welcome?.localId != null &&
                command.optInt("target", -1) == welcome?.localId
        if ((includesLocal || editsLocal) && origin != null)
            attachLocalCredential(command, origin!!)
        command.stringOrNull("local_game_session")?.let {
            pendingJoin.put("local_game_session", it)
        }
        val text = command.toString()
        if (text.toByteArray(Charsets.UTF_8).size > 8192) return
        val active = socket ?: return
        if (active.queueSize() > 128 * 1024 || !active.send(text))
            fail("连接速度不足，正在重连…", false)
    }

    fun sendInput(
        input: GameInput,
        paused: Boolean = false,
        local: Boolean = false,
        player: Int? = null,
        member: Long? = null,
    ) {
        if (
            !connected ||
                welcome?.spectating == true && (infinity || !local || welcome?.localId == null)
        )
            return
        val previous = if (local) localSequence else sequence
        val next = if (input.seq > 0) input.seq else previous + 1
        if (next <= previous) return
        if (local) localSequence = next else sequence = next
        val command =
            JSONObject()
                .put("type", "input")
                .put("seq", next)
                .put("forward", !paused && input.forward)
                .put("reverse", !paused && input.reverse)
                .put("left", !paused && input.left)
                .put("right", !paused && input.right)
                .put("fire", !paused && input.fire)
                .put("stickX", if (paused) 0.0 else input.stickX)
                .put("stickY", if (paused) 0.0 else input.stickY)
                .put("touchAim", input.touchAim)
                .put("aimOnly", input.aimOnly)
                .put("snapAim", input.snapAim)
                .put("aimX", if (paused) 0.0 else input.aimX)
                .put("aimY", if (paused) 0.0 else input.aimY)
        if (infinity) {
            command.put("paused", paused)
            if (local) command.put("local", true)
        } else command.put("player", player).put("member", member)
        send(command)
    }

    fun renameInfinity(name: String, seat: Int = 0): Long {
        renameSequence++
        send(
            JSONObject()
                .put("type", "rename")
                .put("name", name)
                .put("seat", seat)
                .put("requestId", renameSequence),
        )
        return renameSequence
    }

    fun updateResumeRoomCode(code: String) {
        if (!isPublic) {
            resumeJoin?.put("code", code)
            welcome?.room = code
        }
    }

    fun hasRoomReservation(code: String): Boolean =
        !infinity &&
            resumeJoin?.optString("code") == code &&
            deadline?.let { SystemClock.elapsedRealtime() < it } != false

    fun reconnect(): Boolean {
        suspended = false
        return scheduleReconnect(true)
    }

    fun resume(): Boolean {
        suspended = false
        return if (resumeJoin != null) scheduleReconnect(true) else false
    }

    /**
     * Backgrounding sends neutral controls and closes transport, without leave or erasing public
     * intent.
     */
    fun suspend() {
        if (connected) {
            sendInput(GameInput(), paused = true, player = welcome?.id, member = welcome?.member)
            if (welcome?.localId != null)
                sendInput(
                    GameInput(),
                    paused = true,
                    local = true,
                    player = welcome?.localId,
                    member = welcome?.localMember,
                )
        }
        if (!isPublic && resumeJoin != null && deadline == null)
            deadline = SystemClock.elapsedRealtime() + 18_000
        suspended = true
        invalidate()
    }

    fun close() {
        suspend()
        http.dispatcher.cancelAll()
        http.dispatcher.executorService.shutdown()
        http.connectionPool.evictAll()
    }

    /** Explicit exit retires the tank; account credentials are retained. */
    fun disconnect(clearPublicIntent: Boolean = true) {
        if (connected) socket?.send("{\"type\":\"leave\"}")
        if (clearPublicIntent && isPublic) store.setActiveIntent(null)
        resumeJoin = null
        deadline = null
        retryAttempt = 0
        suspended = false
        invalidate()
        origin = null
    }

    private fun invalidate() {
        epoch++
        retry?.let(main::removeCallbacks)
        retry = null
        heartbeat?.let(main::removeCallbacks)
        heartbeat = null
        discovery?.cancel()
        discovery = null
        socket?.close(1001, null)
        socket = null
        connected = false
        serverVersion = null
        welcome = null
        pingTimes.clear()
    }

    private fun begin(origin: String, infinity: Boolean, join: JSONObject, resuming: Boolean) {
        invalidate()
        this.origin = origin
        this.infinity = infinity
        this.pendingJoin = JSONObject(join.toString())
        if (!resuming || !pendingJoin.has("game_session"))
            pendingJoin.put("game_session", gamePilot(origin, 0).gameSession)
        this.suspended = false
        if (!resuming) {
            deadline = null
            retryAttempt = 0
            resumeJoin = null
        }
        if (infinity && !join.has("code")) resumeJoin = JSONObject(pendingJoin.toString())
        else if (infinity && join.has("token")) resumeJoin = JSONObject(pendingJoin.toString())
        sequence = 0
        localSequence = 0
        lastReceived = SystemClock.elapsedRealtime()
        val current = epoch
        onEvent(NetworkEvent.Status(if (resuming) "Reconnecting…" else "Connecting…"))
        startHeartbeat(current)
        val call =
            http.newCall(
                Request.Builder()
                    .url(ServerAddress.endpoint(origin, "/api/build"))
                    .header("Cache-Control", "no-cache")
                    .build(),
            )
        discovery = call
        call.enqueue(
            object : Callback {
                override fun onFailure(call: Call, e: IOException) {
                    main.post {
                        if (epoch == current && !call.isCanceled())
                            fail("无法连接服务器，正在重试…", false)
                    }
                }

                override fun onResponse(call: Call, response: Response) {
                    val build = runCatching {
                        response.use {
                            if (it.code == 429 || it.code >= 500)
                                throw NetworkFailure(
                                    "server_busy",
                                    "服务器暂时不可用，正在重连…",
                                    terminal = false,
                                )
                            if (!it.isSuccessful)
                                throw NetworkFailure(
                                    "invalid_response",
                                    "服务器返回了无效响应。",
                                )
                            val source =
                                it.body?.source()
                                    ?: throw NetworkFailure(
                                        "invalid_response",
                                        "服务器返回了无效响应。",
                                    )
                            if (source.request(8193) && source.buffer.size > 8192)
                                throw NetworkFailure(
                                    "invalid_response",
                                    "服务器返回了无效响应。",
                                )
                            GameWireProtocol.check(JSONObject(source.readUtf8()))
                        }
                    }
                    main.post {
                        if (epoch != current || call.isCanceled()) return@post
                        build.fold(
                            { openSocket(current) },
                            { error ->
                                fail(
                                    error.message ?: "服务器返回了无效响应。",
                                    (error as? NetworkFailure)?.terminal ?: (error !is IOException),
                                    (error as? NetworkFailure)?.code,
                                )
                            },
                        )
                    }
                }
            },
        )
    }

    private fun openSocket(current: Long) {
        val address = origin ?: return
        val decoder = SnapshotDecoder()
        val request =
            Request.Builder()
                .url(ServerAddress.endpoint(address, if (infinity) "/ws/infinite" else "/ws"))
                .header("Origin", address)
                .build()
        socket =
            http.newWebSocket(
                request,
                object : WebSocketListener() {
                    override fun onOpen(webSocket: WebSocket, response: Response) {
                        main.post {
                            if (epoch != current) {
                                webSocket.close(1001, null)
                                return@post
                            }
                            if (infinity)
                                send(
                                    JSONObject(pendingJoin.toString())
                                        .put("version", BuildConfig.GAME_VERSION)
                                        .put("protocol", GameWireProtocol.epoch),
                                )
                        }
                    }

                    override fun onMessage(webSocket: WebSocket, text: String) {
                        if (text.length > 2 * 1024 * 1024) {
                            main.post {
                                if (epoch == current)
                                    fail("服务器发送的消息超出大小限制。", true)
                            }
                            return
                        }
                        val value = runCatching {
                            val json = JSONObject(text)
                            // A queued state needs its DTOs, not a second retained
                            // JSONObject tree containing every projectile as well.
                            if (json.optString("type") == "state")
                                Incoming.State(decoder.decode(json))
                            else Incoming.Packet(json)
                        }
                        main.post {
                            if (epoch != current) return@post
                            lastReceived = SystemClock.elapsedRealtime()
                            value.fold(
                                { incoming ->
                                    try {
                                        when (incoming) {
                                            is Incoming.State -> {
                                                if (
                                                    incoming.snapshot.spectating &&
                                                        incoming.snapshot.following > 0
                                                )
                                                    resumeJoin?.put(
                                                        "target",
                                                        incoming.snapshot.following,
                                                    )
                                                onEvent(NetworkEvent.State(incoming.snapshot))
                                            }
                                            is Incoming.Packet -> receive(incoming.json)
                                        }
                                    } catch (error: Exception) {
                                        fail(
                                            error.message ?: "服务器返回了无效响应。",
                                            true,
                                            (error as? NetworkFailure)?.code,
                                        )
                                    }
                                },
                                { fail("服务器返回了无效响应。", true) },
                            )
                        }
                    }

                    override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
                        onMessage(webSocket, bytes.utf8())
                    }

                    override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                        main.post {
                            if (epoch == current)
                                fail("连接已关闭，正在重连…", false)
                        }
                    }

                    override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                        webSocket.close(code, null)
                    }

                    override fun onFailure(
                        webSocket: WebSocket,
                        t: Throwable,
                        response: Response?,
                    ) {
                        response?.close()
                        main.post {
                            if (epoch == current)
                                fail("连接已中断，正在重连…", false)
                        }
                    }
                },
            )
    }

    private fun receive(json: JSONObject) {
        when (val type = json.getString("type")) {
            "server_hello" -> {
                if (infinity)
                    throw NetworkFailure(
                        "invalid_response",
                        "服务器返回了异常的房间握手信息。",
                    )
                GameWireProtocol.check(json)
                json.stringOrNull("version")?.takeIf { it.isNotBlank() }?.let { serverVersion = it }
                send(
                    JSONObject()
                        .put("type", "client_hello")
                        .put("version", BuildConfig.GAME_VERSION)
                        .put("protocol", GameWireProtocol.epoch),
                )
                send(pendingJoin)
            }
            "welcome" -> {
                GameWireProtocol.check(json)
                json.stringOrNull("version")?.takeIf { it.isNotBlank() }?.let { serverVersion = it }
                acceptWelcome(json, identity = false)
            }
            "identity" -> acceptWelcome(json, identity = true)
            "room" -> {
                if (!infinity) {
                    resumeJoin?.put("code", json.optString("code"))
                    welcome?.room = json.optString("code")
                    // Room welcomes carry credentials; the following roster supplies stable P2
                    // seat/member IDs.
                    welcome?.let { current ->
                        val players = json.optJSONArray("players") ?: JSONArray()
                        val local =
                            (0 until players.length())
                                .map { players.getJSONObject(it) }
                                .firstOrNull {
                                    it.optString("kind") == "local" &&
                                        it.optInt("owner", -1) == current.id
                                }
                        val localId = local?.getInt("id")
                        val localMember = local?.getLong("member")
                        val hasSecondary =
                            local != null ||
                                json.optJSONArray("spectators")?.let { rows ->
                                    (0 until rows.length()).any {
                                        rows.getJSONObject(it).let { p ->
                                            p.optString("kind") == "local" &&
                                                p.optInt("owner", -1) == current.id
                                        }
                                    }
                                } == true
                        if (hasSecondary)
                            resumeJoin?.put(
                                "local_game_session",
                                pendingJoin.stringOrNull("local_game_session"),
                            )
                        else {
                            resumeJoin?.remove("local_game_session")
                            pendingJoin.remove("local_game_session")
                        }
                        val spectators = json.optJSONArray("spectators") ?: JSONArray()
                        val spectating =
                            (0 until spectators.length()).any {
                                spectators.getJSONObject(it).optInt("id", -1) == current.id
                            }
                        if (
                            localId != current.localId ||
                                localMember != current.localMember ||
                                spectating != current.spectating
                        ) {
                            welcome = current.withLocal(localId, localMember, spectating)
                            onEvent(NetworkEvent.Welcome(welcome!!))
                        }
                    }
                }
                onEvent(NetworkEvent.Packet(json))
            }
            "room_renamed" -> {
                updateResumeRoomCode(json.getString("room"))
                onEvent(NetworkEvent.Packet(json))
            }
            "renamed" -> {
                val seat = json.renamedSeat(welcome?.id ?: -1, welcome?.localId) ?: return
                if (seat == 0) resumeJoin?.put("name", json.optString("name"))
                else resumeJoin?.put("localName", json.optString("name"))
                onEvent(NetworkEvent.Packet(json))
            }
            "infinity_start" -> onEvent(NetworkEvent.InfinityStarted(json.optBoolean("public")))
            "followed" -> {
                if (welcome?.spectating == true) resumeJoin?.put("target", json.optInt("following"))
                onEvent(NetworkEvent.Packet(json))
            }
            "pong" -> {
                val timestamp = json.optLong("t", -1)
                if (pingTimes.remove(timestamp)) {
                    val elapsed = SystemClock.elapsedRealtime() - timestamp
                    if (elapsed in 0..6000) onEvent(NetworkEvent.Latency(elapsed.toDouble()))
                }
            }
            "error" -> {
                val code = json.optString("code")
                val seat = json.intOrNull("seat")
                val message =
                    when (code) {
                        "callsign_reserved" -> com.leqra.core.Callsigns.botNamespaceMessage
                        "session_replaced" ->
                            "${if (seat == 1) "P2 的坦克" else "此坦克"}已在另一台设备被接管，重新加入可取回。"
                        else -> json.optString("message", "服务器拒绝了此操作。")
                    }
                onEvent(NetworkEvent.Packet(json))
                val transient =
                    isPublic &&
                        code in
                            setOf(
                                "server_shutdown",
                                "server_busy",
                                "full",
                                "arena_full",
                                "busy",
                                "session_active",
                            )
                if (transient || code == "session_active" && deadline != null)
                    fail(message, false, code, seat)
                else if (
                    !connected ||
                        code in
                            setOf(
                                "login_required",
                                "local_login_required",
                                "kicked",
                                "session_replaced",
                                "room_access_changed",
                            ) ||
                        json.optString("action") == "version"
                )
                    fail(message, true, code, seat)
                else onEvent(NetworkEvent.Error(message, code, seat))
            }
            "server_shutdown" ->
                if (isPublic) fail("服务器重启后正在重新连接…", false)
                else fail(json.optString("message", "服务器正在重启。"), true, type)
            "kicked",
            "room_offline" ->
                fail(json.optString("message", "服务器已结束此会话。"), true, type)
            "unshared" -> {
                onEvent(NetworkEvent.Packet(json))
                disconnect()
            }
            "chat",
            "chat_history" -> Unit
            else -> onEvent(NetworkEvent.Packet(json))
        }
    }

    private fun acceptWelcome(json: JSONObject, identity: Boolean) {
        if (identity) {
            json.put("room", welcome?.room)
            json.put("token", welcome?.token)
        }
        if (infinity && !json.optBoolean("public") && pendingJoin.has("code")) {
            // Arena welcomes omit the private route already authenticated by the room socket.
            json
                .put("room", pendingJoin.getString("code"))
                .put("token", pendingJoin.stringOrNull("token"))
        }
        val info = NetworkWelcome.parse(json)
        welcome = info
        connected = true
        if (infinity && info.isPublic) {
            val route = JSONObject(pendingJoin.toString())
            listOf("code", "token", "generation", "updateNames", "localNewAccount")
                .forEach(route::remove)
            route.put("resume", true)
            if (info.localId == null) {
                route.remove("localName")
                route.remove("localColorIndex")
            }
            resumeJoin = route
            pendingJoin = JSONObject(route.toString())
        } else if (info.room != null && info.token != null) {
            resumeJoin =
                JSONObject()
                    .put("type", "join")
                    .put("code", info.room)
                    .put("token", info.token)
                    .put("name", pendingJoin.optString("name"))
                    .put("spectating", info.spectating)
                    .put("game_session", pendingJoin.getString("game_session"))
                    .put("local_game_session", pendingJoin.stringOrNull("local_game_session"))
            if (infinity) resumeJoin?.put("resume", true)?.put("generation", info.generation)
            if (info.spectating && info.following > 0) resumeJoin?.put("target", info.following)
        }
        deadline = null
        retryAttempt = 0
        onEvent(NetworkEvent.Welcome(info))
        onEvent(NetworkEvent.Status("已连接"))
    }

    private fun fail(message: String, terminal: Boolean, code: String? = null, seat: Int? = null) {
        if (!terminal && scheduleReconnect()) return
        if (isPublic) store.setActiveIntent(null)
        resumeJoin = null
        deadline = null
        invalidate()
        onEvent(NetworkEvent.Error(message, code, seat, true))
        onEvent(NetworkEvent.Disconnected(message))
    }

    private fun scheduleReconnect(force: Boolean = false): Boolean {
        if (suspended || !automaticallyReconnects && !force) return false
        val route = resumeJoin ?: return false
        val address = origin ?: return false
        val public = infinity && !route.has("code")
        val now = SystemClock.elapsedRealtime()
        if (public) deadline = null else if (deadline == null) deadline = now + 18_000
        if (deadline?.let { now >= it } == true) {
            // Background suspension removes timers. An expired foreground
            // resume must still leave the session with an explicit error.
            if (force) fail("重连时限已过，请重新加入房间。", true)
            return false
        }
        retryAttempt++
        val attempt = retryAttempt
        invalidate()
        val current = epoch
        val delay =
            if (public) min(10_000.0, 300 * 1.6.pow(min(attempt - 1, 8))).toLong()
            else min(2000L, 300L * attempt)
        onEvent(NetworkEvent.Reconnecting(attempt))
        onEvent(NetworkEvent.Status("Reconnecting…"))
        retry =
            Runnable {
                if (epoch == current && !suspended) {
                    if (deadline?.let { SystemClock.elapsedRealtime() >= it } == true)
                        fail("重连时限已过，请重新加入房间。", true)
                    else begin(address, infinity, route, true)
                }
            }
                .also { main.postDelayed(it, delay) }
        return true
    }

    private fun startHeartbeat(current: Long) {
        heartbeat =
            object : Runnable {
                    override fun run() {
                        if (epoch != current || suspended) return
                        val now = SystemClock.elapsedRealtime()
                        if (deadline?.let { now >= it } == true && !connected) {
                            fail("重连时限已过，请重新加入房间。", true)
                            return
                        }
                        if (now - lastReceived > if (connected) 12_000 else 6500) {
                            fail("服务器停止响应，正在重连…", false)
                            return
                        }
                        if (connected) {
                            pingTimes.removeAll { now - it > 6000 }
                            while (pingTimes.size >= 8) pingTimes.remove(pingTimes.first())
                            pingTimes.add(now)
                            send(JSONObject().put("type", "ping").put("t", now))
                        }
                        main.postDelayed(this, 1000)
                    }
                }
                .also { main.postDelayed(it, 1000) }
    }
}
