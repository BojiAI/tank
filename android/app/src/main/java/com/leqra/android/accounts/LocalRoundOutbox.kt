package com.leqra.android.accounts

import android.content.Context
import android.os.Handler
import android.os.Looper
import com.leqra.core.LocalRoundResult
import java.util.UUID
import org.json.JSONArray
import org.json.JSONObject

/**
 * Pending events live in separate queues for each (server, account). Tokens are never persisted
 * here.
 */
internal class LocalRoundOutbox(context: Context, private val platform: PlatformAccounts) {
    private val app = context.applicationContext
    private val main = Handler(Looper.getMainLooper())
    private val active = mutableSetOf<Pair<String, String>>()
    private val retryAt = mutableMapOf<Pair<String, String>, Long>()
    private var origin: String? = null
    private val scheduled = Runnable { origin?.let(::flush) }

    private fun queue(origin: String, account: String) =
        app.getSharedPreferences(
            "boji-rounds-" +
                UUID.nameUUIDFromBytes(("${origin.length}:$origin$account").toByteArray()),
            Context.MODE_PRIVATE,
        )

    companion object {
        internal fun encode(mode: String, round: LocalRoundResult): String {
            val combat = JSONObject()
                .put("eliminations", round.combat.eliminations)
                .put("deaths", round.combat.deaths)
                .put("selfDestructs", round.combat.selfDestructs)
                .put("teamKills", round.combat.teamKills)
            return JSONObject().put("mode", mode).put("result", round.result).put("combat", combat).toString()
        }

        internal fun event(id: String, stored: String): JSONObject {
            if (stored.startsWith("{")) return JSONObject(stored).put("id", id)
            // Older versions persisted only the mode and result.
            val (mode, result) = stored.split('/', limit = 2)
            return JSONObject().put("id", id).put("mode", mode).put("result", result)
        }
    }

    fun append(origin: String, account: String, mode: String, round: LocalRoundResult) {
        queue(origin, account)
            .edit()
            .putString(UUID.randomUUID().toString(), encode(mode, round))
            .apply()
        schedule(500)
    }

    fun discard(origin: String, account: String) {
        queue(origin, account).edit().clear().apply()
    }

    fun resume(origin: String) {
        this.origin = origin
        retryAt.clear()
        schedule(100)
    }

    fun pause() {
        origin = null
        main.removeCallbacks(scheduled)
    }

    private fun schedule(delay: Long) {
        if (origin == null) return
        main.removeCallbacks(scheduled)
        main.postDelayed(scheduled, delay)
    }

    private fun flush(origin: String) {
        val now = android.os.SystemClock.elapsedRealtime()
        var retry: Long? = null
        for (seat in 0..1) {
            val pilot = platform.pilot(origin, seat) ?: continue
            val key = origin to pilot.accountId
            if (key in active || pilot.session.isBlank()) continue
            val remaining = (retryAt[key] ?: 0L) - now
            if (remaining > 0) {
                retry = minOf(retry ?: remaining, remaining)
                continue
            }
            val store = queue(origin, pilot.accountId)
            val batch = store.all.entries.take(100)
            if (batch.isEmpty()) continue
            active.add(key)
            platform.run({
                val events = JSONArray()
                for ((id, value) in batch) {
                    events.put(event(id, value as String))
                }
                val receipt =
                    platform.request(
                        origin,
                        "/api/rounds/local",
                        JSONObject().put("events", events),
                        pilot.session,
                    )
                check(receipt.getInt("accepted") == batch.size)
                val edit = store.edit()
                batch.forEach { edit.remove(it.key) }
                edit.apply()
            }) { completed ->
                active.remove(key)
                if (completed.isFailure)
                    retryAt[key] = android.os.SystemClock.elapsedRealtime() + 30_000
                else retryAt.remove(key)
                schedule(100)
            }
        }
        retry?.let(::schedule)
    }
}
