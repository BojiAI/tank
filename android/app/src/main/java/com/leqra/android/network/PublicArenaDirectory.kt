package com.leqra.android.network

import android.os.Handler
import android.os.Looper
import java.io.IOException
import java.util.concurrent.TimeUnit
import okhttp3.*
import org.json.JSONArray
import org.json.JSONObject

data class PublicStatus(
    val players: Int,
    val tankCount: Int,
    val capacity: Int,
    val leaders: List<PublicLeader>,
    val latencyMilliseconds: Double,
)

data class PublicLeader(
    val id: Int,
    val name: String,
    val score: Int,
    val colorIndex: Int,
    val rank: Int,
    val bot: Boolean,
    val difficulty: String = "",
)

/** Anonymous lobby population, standings and latency. */
class PublicArenaDirectory(
    private val dispatch: ((() -> Unit) -> Unit) = { Handler(Looper.getMainLooper()).post(it) }
) {
    private val http =
        OkHttpClient.Builder()
            .followRedirects(false)
            .followSslRedirects(false)
            .callTimeout(6, TimeUnit.SECONDS)
            .build()

    fun close() {
        http.dispatcher.cancelAll()
    }

    fun publicStatus(origin: String, callback: (Result<PublicStatus>) -> Unit): Call {
        val request = Request.Builder().url(ServerAddress.endpoint(origin, "/api/infinity")).build()
        val call = http.newCall(request)
        val started = System.nanoTime()
        fun finish(result: Result<PublicStatus>) = dispatch {
            if (!call.isCanceled()) callback(result)
        }
        call.enqueue(
            object : Callback {
                override fun onFailure(call: Call, e: IOException) = finish(Result.failure(e))

                override fun onResponse(call: Call, response: Response) =
                    finish(
                        runCatching {
                            response.use {
                                check(it.isSuccessful) { "服务器返回了 HTTP ${it.code}。" }
                                val source = it.body?.source() ?: error("服务器返回了空响应。")
                                require(!source.request(65537)) { "服务器返回的数据过大。" }
                                val json = JSONObject(source.readUtf8())
                                val rows = json.optJSONArray("leaders") ?: JSONArray()
                                require(rows.length() <= 128)
                                val leaders =
                                    (0 until rows.length()).map {
                                        rows.getJSONObject(it).run {
                                            PublicLeader(
                                                getInt("id"),
                                                getString("name"),
                                                getInt("score"),
                                                optInt("colorIndex"),
                                                optInt("rank"),
                                                optBoolean("bot"),
                                                optString("difficulty", ""),
                                            )
                                        }
                                    }
                                PublicStatus(
                                    json.getInt("players"),
                                    json.getInt("tankCount"),
                                    json.getInt("capacity"),
                                    leaders,
                                    (System.nanoTime() - started) / 1_000_000.0,
                                )
                            }
                        }
                    )
            }
        )
        return call
    }
}
