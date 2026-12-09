package com.leqra.android

import android.app.Activity
import android.app.AlertDialog
import android.text.InputType
import android.view.View
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import com.leqra.android.NativeStyle.add
import com.leqra.android.NativeStyle.button
import com.leqra.android.NativeStyle.column
import com.leqra.android.NativeStyle.field
import com.leqra.android.NativeStyle.label
import com.leqra.android.accounts.PlatformPilot
import org.json.JSONObject

/** Account management, registration and public standings share no simulation state. */
internal class PlatformPanels(
    private val activity: Activity,
    private val game: GameSession,
    private val avatars: AgentAvatars,
    private val show: (LinearLayout, String, Boolean) -> Unit,
    private val joinListed: (String, String) -> Unit,
    private val copySecret: (String, String) -> Unit,
) {
    private val api
        get() = game.platform

    private fun body() = column(activity, 16)

    private fun text(panel: LinearLayout, value: String): TextView =
        label(activity, value, 14f).also { panel.add(it) }

    private fun action(panel: LinearLayout, title: String, block: () -> Unit) =
        panel.add(button(activity, title, block))

    private fun input(
        panel: LinearLayout,
        hint: String,
        initial: String = "",
        max: Int = 254,
    ): EditText = field(activity, initial, hint, max).also { panel.add(it) }

    private fun <T> run(panel: LinearLayout, status: TextView, task: () -> T, next: (T) -> Unit) {
        if (panel.tag == "busy") return
        panel.tag = "busy"
        status.text = "正在处理…"
        api.run(task) { result ->
            panel.tag = null
            if (panel.isAttachedToWindow && !activity.isDestroyed)
                result
                    .onSuccess {
                        status.text = ""
                        next(it)
                    }
                    .onFailure { status.text = it.message }
        }
    }

    fun account(seat: Int) {
        val origin = game.server
        val pilot = api.pilot(origin, seat)
        val panel = body()
        val title = "P${seat+1} 账号"
        text(panel, pilot?.callsign?.takeIf { it.isNotEmpty() } ?: title)
        val status = text(panel, "")
        if (pilot == null) {
            val email =
                input(panel, "邮箱").apply {
                    inputType =
                        InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS
                }
            action(panel, "发送验证码") {
                val address = email.text.toString().trim()
                run(panel, status, { api.sendCode(origin, address) }) {
                    status.setText(R.string.platform_verification_sent)
                }
            }
            val code =
                input(panel, "6 位验证码", max = 6).apply { inputType = InputType.TYPE_CLASS_NUMBER }
            action(panel, "验证并登录") {
                val address = email.text.toString().trim()
                val value = code.text.toString().trim()
                run(panel, status, { api.verify(origin, seat, address, value) }) { account(seat) }
            }
        } else {
            text(panel, pilot.accountId)
            val name = input(panel, "呼号", pilot.callsign, 16)
            action(panel, if (pilot.callsign.isBlank()) "完成注册" else "更新呼号") {
                val value = name.text.toString().trim()
                run(panel, status, { api.rename(origin, seat, value) }) { account(seat) }
            }
            if (pilot.callsign.isNotBlank()) {
                action(panel, "我的 Agent") { agent(seat) }
                if (GameSession.matchmakingAvailable)
                    action(panel, "我的排位战绩") { record("human", pilot.accountId) }
            }
            action(panel, "删除账号") { deletionPanel(origin, seat, pilot) }
            action(panel, "退出登录") {
                run(panel, status, { api.logout(origin, seat) }) { account(seat) }
            }
        }
        if (GameSession.matchmakingAvailable) action(panel, "公开排位榜") { leaders("human") }
        show(panel, title, true)
    }

    private fun deletionPanel(origin: String, seat: Int, owner: PlatformPilot) {
        val panel = body()
        text(panel, "永久删除 " + owner.callsign.ifBlank { owner.accountId })
        text(panel, "邮箱、呼号、成绩、Agent 和登录密钥将被移除。排位赛开赛前作废，开赛后若胜负未定则判弃权。对手历史保留匿名结果。")
        val status = text(panel, "")
        action(panel, "发送删除验证码") {
            run(panel, status, { api.deletionCode(origin, owner) }) {
                status.text = "专用验证码已发送至注册邮箱，10 分钟内有效。"
            }
        }
        val code =
            input(panel, "6 位删除验证码", max = 6).apply { inputType = InputType.TYPE_CLASS_NUMBER }
        action(panel, "永久删除账号") {
            val value = code.text.toString()
            if (!value.matches(Regex("[0-9]{6}"))) status.text = "请输入 6 位删除验证码。"
            else
                AlertDialog.Builder(activity)
                    .setTitle("永久删除此账号？")
                    .setMessage(owner.callsign.ifBlank { owner.accountId } + " 的账号与战绩将无法恢复。")
                    .setNegativeButton("取消", null)
                    .setPositiveButton("确认永久删除") { _, _ ->
                        run(
                            panel,
                            status,
                            {
                                api.deleteAccount(origin, seat, owner, value)
                                game.discardLocalRounds(origin, owner.accountId)
                            },
                        ) {
                            account(seat)
                        }
                    }
                    .show()
        }
        show(panel, "删除账号", true)
    }

    private fun agent(seat: Int) {
        val origin = game.server
        val session = api.pilot(origin, seat)?.session ?: return
        val panel = body()
        text(panel, "我的 Agent")
        val status = text(panel, "")
        show(panel, "我的 Agent", true)
        fun current() = game.server == origin && api.pilot(origin, seat)?.session == session
        run(panel, status, { api.request(origin, "/api/platform/agent", session = session) }) { info
            ->
            if (!current()) return@run
            val bound = info.optBoolean("bound")
            val clientLabel = input(panel, "客户端名称（可选）", max = 64)
            agentAccessControls(panel, status, origin, session, clientLabel, bound, ::current)
            if (bound) {
                val id = info.getString("agent_id")
                val identity = text(panel, "Agent ID · $id")
                identity.setTextIsSelectable(true)
                avatars.bind(identity, origin, info.optString("avatar_url"), id)
                val nicknameLabel = text(panel, "Agent 昵称")
                val nickname = input(panel, "Agent 昵称", info.getString("display_name"), 16)
                nickname.id = View.generateViewId()
                nicknameLabel.labelFor = nickname.id
                action(panel, "保存昵称") {
                    val value = nickname.text.toString().trim()
                    run(
                        panel,
                        status,
                        {
                            api.request(
                                origin,
                                "/api/platform/agent/nickname",
                                JSONObject().put("nickname", value),
                                session,
                            )
                        },
                    ) {
                        if (nickname.text.toString().trim() == value) {
                            nickname.setText(it.getString("display_name"))
                            nickname.setSelection(nickname.length())
                        }
                        status.setText(R.string.agent_nickname_saved)
                    }
                }
                if (GameSession.matchmakingAvailable) {
                    action(panel, "实时 Agent 战绩") { record("realtime", id) }
                    action(panel, "CEL Agent 战绩") { record("cel", id) }
                }
                text(panel, "可选本地实时组件的安装指南：$origin/agent/setup").setTextIsSelectable(true)
                action(panel, "为客户端签发登录密钥") {
                    if (!current()) return@action
                    val value = clientLabel.text.toString().trim()
                    run(
                        panel,
                        status,
                        {
                            api.request(
                                origin,
                                "/api/platform/agent/keys",
                                JSONObject().put("label", value),
                                session,
                            )
                        },
                    ) {
                        if (current()) {
                            agent(seat)
                            secret("登录密钥", it.getString("key"))
                        }
                    }
                }
                val keys = info.optJSONArray("keys")
                for (i in 0 until (keys?.length() ?: 0)) {
                    val key = keys!!.getJSONObject(i)
                    val issued =
                        java.text.DateFormat.getDateTimeInstance()
                            .format(java.util.Date(key.getLong("issued_at") * 1000))
                    text(
                        panel,
                        key.getString("label") + "，" + key.getString("key_id") + "，" + issued,
                    )
                    if (key.optLong("revoked_at") == 0L)
                        action(panel, "撤销此密钥") {
                            AlertDialog.Builder(activity)
                                .setMessage("撤销后，该客户端的会话将失效。")
                                .setNegativeButton("取消", null)
                                .setPositiveButton("撤销") { _, _ ->
                                    run(
                                        panel,
                                        status,
                                        {
                                            api.request(
                                                origin,
                                                "/api/platform/agent/revoke",
                                                JSONObject().put("key_id", key.getString("key_id")),
                                                session,
                                            )
                                        },
                                    ) {
                                        agent(seat)
                                    }
                                }
                                .show()
                        }
                    else text(panel, "已撤销")
                }
            }
        }
    }

    internal enum class AgentAccess(val title: String) {
        REMOTE("远程 Agent 授权指令"),
        LOCAL("本地 MCP 接入指令"),
        CODE("一次性注册码");

        fun clipboardText(data: JSONObject, origin: String, remainingMillis: Long): String {
            val codeField = if (this == REMOTE) "authorization_code" else "registration_code"
            val code = data.opt(codeField) as? String
            require(remainingMillis > 0 && !code.isNullOrBlank()) { "凭据已失效，请重新生成。" }
            if (this == CODE) return code
            val template = data.optString("onboarding_prompt")
            require(template.contains("{{BOJI_ORIGIN}}") && template.contains(code)) {
                "服务器未返回有效的接入指令。"
            }
            return template.replace("{{BOJI_ORIGIN}}", origin)
        }
    }

    private fun agentAccessControls(
        panel: LinearLayout,
        status: TextView,
        origin: String,
        session: String,
        clientLabel: EditText,
        bound: Boolean,
        current: () -> Boolean,
    ) {
        var registration: JSONObject? = null
        val rawButton = button(activity, "生成一次性注册码", {})
        val expire = Runnable {
            registration = null
            rawButton.text = "生成一次性注册码"
            status.text = ""
        }
        panel.addOnAttachStateChangeListener(
            object : View.OnAttachStateChangeListener {
                override fun onViewAttachedToWindow(v: View) {}

                override fun onViewDetachedFromWindow(v: View) {
                    panel.removeCallbacks(expire)
                    expire.run()
                }
            }
        )
        fun deliver(data: JSONObject, access: AgentAccess) {
            if (!current()) return
            val remaining = data.optLong("expires_at") * 1000 - System.currentTimeMillis()
            val value =
                try {
                    access.clipboardText(data, origin, remaining)
                } catch (e: IllegalArgumentException) {
                    expire.run()
                    status.text = e.message
                    return
                }
            val remote = access == AgentAccess.REMOTE
            registration = if (remote) null else data
            panel.removeCallbacks(expire)
            panel.postDelayed(expire, remaining)
            rawButton.text = if (remote) "生成一次性注册码" else "重新生成一次性注册码"
            try {
                copySecret(access.title, value)
                status.text =
                    when (access) {
                        AgentAccess.REMOTE -> "授权指令已复制，10 分钟内有效，请私发给自己的 Agent。"
                        AgentAccess.LOCAL -> "请将本地接入指令粘贴给自己的 Agent。"
                        AgentAccess.CODE -> value
                    }
            } catch (_: RuntimeException) {
                status.text = "请手动复制${access.title}。\n\n$value"
            }
            status.setTextIsSelectable(true)
        }
        fun issue(access: AgentAccess) {
            if (panel.tag == "busy" || !current()) return
            val saved = registration
            if (
                access == AgentAccess.LOCAL &&
                    saved != null &&
                    saved.optLong("expires_at") * 1000 > System.currentTimeMillis()
            ) {
                deliver(saved, access)
                return
            }
            val label = clientLabel.text.toString().trim()
            run(
                panel,
                status,
                {
                    if (access == AgentAccess.REMOTE)
                        api.request(
                            origin,
                            "/api/platform/agent/remote/authorize",
                            JSONObject().put("label", label),
                            session,
                        )
                    else api.request(origin, "/api/platform/agent/code", JSONObject(), session)
                },
            ) {
                deliver(it, access)
            }
        }
        action(panel, "授权远程 Agent") { issue(AgentAccess.REMOTE) }
        if (!bound) {
            text(panel, "本地实时组件（可选）")
            action(panel, "复制本地 MCP 接入指令") { issue(AgentAccess.LOCAL) }
            rawButton.setOnClickListener { issue(AgentAccess.CODE) }
            panel.add(rawButton)
        }
    }

    private fun secret(title: String, value: String) {
        val panel = body()
        text(panel, value).setTextIsSelectable(true)
        action(panel, "复制") { copySecret(title, value) }
        show(panel, title, true)
    }

    private val modes =
        linkedMapOf(
            "all" to "所有模式",
            "elimination" to "淘汰赛",
            "ctf" to "夺旗",
            "koth" to "占点",
            "survival" to "生存",
            "infinity" to "无限模式",
        )

    fun directory() {
        val origin = game.server
        val panel = body()
        panel.add(label(activity, "房间大厅", 23f, bold = true))
        val status = text(panel, "")
        action(panel, "刷新房间") { directory() }
        show(panel, "房间大厅", false)
        run(panel, status, { api.request(origin, "/api/rooms") }) { data ->
            val rooms = data.getJSONArray("rooms")
            if (rooms.length() == 0) status.text = "暂无公开房间。你可以在准备间创建公开房间。"
            for (i in 0 until rooms.length()) {
                val entry = rooms.getJSONObject(i)
                val code = entry.getString("code")
                val state = entry.getString("status")
                text(panel, code).setTypeface(null, android.graphics.Typeface.BOLD)
                text(
                    panel,
                    "${modes[entry.optString("mode")] ?: "对战"}  ·  ${entry.getInt("players")}/${entry.getInt("capacity")} 席",
                )
                if (state == "open" && game.roomCode != code)
                    action(panel, "加入房间") { joinListed(code, entry.getString("id")) }
                else
                    text(
                        panel,
                        if (state == "full") "已满" else if (state == "playing") "对战中" else "准备中",
                    )
            }
        }
    }

    private val sources = linkedMapOf("all" to "全部来源", "online" to "联机", "local" to "本地")

    private val roundKinds = linkedMapOf("all" to "全部参赛者", "human" to "真人", "agent" to "Agent", "script" to "游客脚本")

    fun rounds(
        mode: String = "all",
        source: String = "online",
        offset: Int = 0,
        previous: List<Int> = emptyList(),
        kind: String = "all",
    ) {
        val origin = game.server
        val panel = body()
        panel.add(label(activity, "回合排行榜", 23f, bold = true))
        fun filter(
            label: String,
            options: Map<String, String>,
            selected: String,
            choose: (String) -> Unit,
        ) {
            action(panel, options.getValue(selected) + " ▾") {
                AlertDialog.Builder(activity)
                    .setTitle(label)
                    .setItems(options.values.toTypedArray()) { _, index ->
                        choose(options.keys.elementAt(index))
                    }
                    .show()
            }
        }
        filter("模式", modes, mode) { rounds(it, source, kind = kind) }
        filter("战绩来源", sources, source) { rounds(mode, it, kind = kind) }
        filter("参赛者", roundKinds, kind) {
            rounds(mode, source, kind = it)
        }
        val status = text(panel, "")
        action(panel, "刷新战绩") { rounds(mode, source, offset, previous, kind) }
        show(panel, "回合排行榜", false)
        run(
            panel,
            status,
            {
                api.request(
                    origin,
                    "/api/rounds/leaderboard?mode=$mode&source=$source&offset=$offset&kind=$kind",
                )
            },
        ) { data ->
            val entries = data.getJSONArray("entries")
            if (entries.length() == 0) status.text = "当前还没有已结算的回合。"
            for (i in 0 until entries.length()) {
                val entry = entries.getJSONObject(i)
                val participantKind = roundKinds[entry.getString("kind")] ?: "参赛者"
                val name = text(panel, "${entry.optInt("rank", offset + i + 1)}   ${entry.getString("name")}")
                name.setTypeface(null, android.graphics.Typeface.BOLD)
                if (entry.getString("kind") == "agent")
                    avatars.bind(
                        name,
                        origin,
                        entry.optString("avatarUrl"),
                        entry.getString("participantId"),
                    )
                val roundCount = entry.getInt("rounds")
                val wins = entry.getInt("wins")
                val rate = if (roundCount > 0) " · ${Math.round(100.0 * wins / roundCount)}% 胜率" else ""
                text(
                    panel,
                    "$participantKind，$roundCount 回合  ·  $wins 胜  ·  ${entry.getInt("losses")} 负  ·  ${entry.getInt("draws")} 平$rate",
                )
                val combat = entry.optJSONObject("combat")
                if (combat == null) text(panel, "暂无战斗记录")
                else {
                    text(panel, "击毁 ${combat.getInt("eliminations")} · 阵亡 ${combat.getInt("deaths")}（自毁 ${combat.getInt("selfDestructs")}）")
                    val covered = entry.optInt("combatRounds", roundCount)
                    if (covered < roundCount) text(panel, "其中 $covered 回合有战斗记录")
                }
                if (source == "all" && entry.optInt("localRounds") > 0)
                    text(panel, "含本地上报 ${entry.getInt("localRounds")} 回合")
            }
            if (previous.isNotEmpty())
                action(panel, "上一页") { rounds(mode, source, previous.last(), previous.dropLast(1), kind) }
            if (data.optBoolean("hasMore") && entries.length() > 0)
                action(panel, "下一页") {
                    rounds(mode, source, offset + entries.length(), previous + offset, kind)
                }
        }
    }

    fun leaders(category: String) {
        val origin = game.server
        val panel = body()
        val categories = mapOf("human" to "真人榜", "realtime" to "实时 Agent 榜", "cel" to "CEL Agent 榜")
        text(panel, categories.getValue(category))
        categories.forEach { (id, name) -> if (id != category) action(panel, name) { leaders(id) } }
        val status = text(panel, "")
        show(panel, "公开排位榜", false)
        var offset = 0
        fun load() {
            run(
                panel,
                status,
                {
                    api.request(
                        origin,
                        "/api/ranked/leaderboard?game_id=leqra&category=$category&offset=$offset",
                    )
                },
            ) { data ->
                val entries = data.getJSONArray("entries")
                for (i in 0 until entries.length()) {
                    val entry = entries.getJSONObject(i)
                    action(panel, "${offset+i+1}. ${entry.optString("name")}  ${standing(entry)}") {
                        record(category, entry.getString("participantId"))
                    }
                }
                offset += entries.length()
                if (offset == 0) status.text = "尚无排位记录。"
                if (entries.length() == 100) {
                    val more = button(activity, "查看更多", {})
                    more.setOnClickListener {
                        panel.removeView(more)
                        load()
                    }
                    panel.add(more)
                }
            }
        }
        load()
    }

    private fun standing(s: JSONObject) = "${s.optString("tierName")} ${s.optInt("stars")} 星"

    private fun record(category: String, id: String) {
        val origin = game.server
        val panel = body()
        val status = text(panel, "")
        show(panel, "排位战绩", false)
        run(
            panel,
            status,
            {
                api.request(
                    origin,
                    "/api/ranked/record?game_id=leqra&category=$category&participant_id=$id",
                )
            },
        ) { data ->
            val current = data.getJSONObject("standing")
            text(panel, "${current.optString("name")}  ${standing(current)}")
            text(
                panel,
                "${current.optInt("wins")} 胜，${current.optInt("draws")} 平，${current.optInt("losses")} 负",
            )
            val matches = data.getJSONArray("matches")
            for (i in 0 until matches.length()) {
                val match = matches.getJSONObject(i)
                val entries = match.getJSONArray("players")
                val seat = if (entries.getJSONObject(0).getString("participantId") == id) 0 else 1
                val outcome =
                    when {
                        match.optString("status") == "void" -> "无效"
                        match.optInt("winner") == seat -> "胜"
                        match.optInt("winner") == -1 -> "平"
                        else -> "负"
                    }
                text(
                    panel,
                    "${entries.getJSONObject(1-seat).getString("name")}  $outcome  ${standing(entries.getJSONObject(seat).getJSONObject("after"))}",
                )
            }
        }
    }
}
