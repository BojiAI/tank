package com.leqra.android.accounts

import android.os.Handler
import android.os.Looper
import com.leqra.android.network.NetworkFailure
import com.leqra.android.network.ServerAddress
import java.math.BigInteger
import java.security.KeyFactory
import java.security.Signature
import java.security.spec.X509EncodedKeySpec
import java.util.Base64
import java.util.concurrent.Executors
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject

/**
 * Local storage is origin and seat scoped; only authenticated server responses supply the verifier.
 */
class PlatformPilot(
    val accountId: String,
    val callsign: String,
    val session: String,
    val gameSession: String,
    val gameExpiry: Long,
    val grant: String,
    val publicKey: String,
) {
    fun json() =
        JSONObject()
            .put("id", accountId)
            .put("name", callsign)
            .put("session", session)
            .put("game", gameSession)
            .put("expiry", gameExpiry)
            .put("grant", grant)
            .put("key", publicKey)

    companion object {
        fun parse(row: JSONObject) =
            PlatformPilot(
                row.getString("id"),
                row.getString("name"),
                row.getString("session"),
                row.getString("game"),
                row.getLong("expiry"),
                row.getString("grant"),
                row.getString("key"),
            )
    }

    fun hasGameSession(now: Long) = gameSession.isNotEmpty() && gameExpiry > now

    fun offlineExpiry(): Long =
        runCatching {
                val (payload, signature) = grant.split('.', limit = 2)
                val decoder = Base64.getUrlDecoder()
                val raw = decoder.decode(signature)
                require(raw.size == 64)
                // Java's ECDSA provider accepts an ASN.1 sequence of unsigned r and s.
                fun component(start: Int): ByteArray {
                    val integer = BigInteger(1, raw.copyOfRange(start, start + 32)).toByteArray()
                    return byteArrayOf(2, integer.size.toByte()) + integer
                }
                val numbers = component(0) + component(32)
                val verifier = Signature.getInstance("SHA256withECDSA")
                verifier.initVerify(
                    KeyFactory.getInstance("EC")
                        .generatePublic(X509EncodedKeySpec(decoder.decode(publicKey)))
                )
                verifier.update(payload.toByteArray(Charsets.US_ASCII))
                require(verifier.verify(byteArrayOf(48, numbers.size.toByte()) + numbers))
                val claims = JSONObject(String(decoder.decode(payload), Charsets.UTF_8))
                require(
                    claims.getString("game_id") == "leqra" &&
                        claims.getString("account_id") == accountId &&
                        claims.getString("callsign") == callsign
                )
                claims.getLong("expires_at")
            }
            .getOrDefault(0L)
}

interface PlatformPilotStorage {
    fun platformPilot(origin: String, seat: Int): PlatformPilot?

    fun savePlatformPilot(origin: String, seat: Int, pilot: PlatformPilot?)
}

internal class PlatformAccounts(
    private val store: PlatformPilotStorage,
    private val dispatch: ((() -> Unit) -> Unit) = { task ->
        Handler(Looper.getMainLooper()).post(task)
    },
) {
    private val http =
        OkHttpClient.Builder().followRedirects(false).followSslRedirects(false).build()
    private val worker = Executors.newSingleThreadExecutor()
    var onIdentityChanged: (String) -> Unit = {}

    private fun identityChanged(origin: String) {
        dispatch { if (!closed) onIdentityChanged(origin) }
    }

    @Volatile private var closed = false

    fun pilot(origin: String, seat: Int) = store.platformPilot(origin, seat)

    fun <T> run(task: () -> T, complete: (Result<T>) -> Unit) {
        if (closed) return
        worker.execute {
            val result = runCatching(task)
            dispatch { if (!closed) complete(result) }
        }
    }

    fun close() {
        closed = true
        http.dispatcher.cancelAll()
        worker.shutdownNow()
    }

    fun request(
        origin: String,
        route: String,
        body: JSONObject? = null,
        session: String? = null,
    ): JSONObject {
        val request = Request.Builder().url(ServerAddress.endpoint(origin, route))
        if (session != null) request.header("Authorization", "Bearer $session")
        if (body != null)
            request.post(body.toString().toRequestBody("application/json".toMediaType()))
        http.newCall(request.build()).execute().use {
            val source = it.body?.source() ?: error("服务器返回了空响应。")
            require(!source.request(524289)) { "服务器返回的数据过大。" }
            val text = source.readUtf8()
            val json = runCatching { JSONObject(text) }.getOrNull()
            if (!it.isSuccessful)
                throw NetworkFailure(
                    json?.optString("code") ?: "http_${it.code}",
                    json?.optString("message") ?: "账号请求失败（${it.code}）。",
                )
            return json ?: error("服务器返回了无效响应。")
        }
    }

    fun sendCode(origin: String, email: String) =
        request(origin, "/api/platform/code/request", JSONObject().put("email", email))

    fun verify(origin: String, seat: Int, email: String, code: String): PlatformPilot {
        val response =
            request(
                origin,
                "/api/platform/code/verify",
                JSONObject().put("email", email).put("code", code),
            )
        val pilot =
            PlatformPilot(
                response.getString("account_id"),
                response.getString("callsign"),
                response.getString("session"),
                "",
                0,
                "",
                "",
            )
        store.savePlatformPilot(origin, seat, pilot)
        identityChanged(origin)
        return if (pilot.callsign.isEmpty()) pilot else renew(origin, seat)
    }

    fun rename(origin: String, seat: Int, name: String): PlatformPilot {
        val p = pilot(origin, seat) ?: error("请先验证邮箱。")
        val result =
            request(origin, "/api/platform/callsign", JSONObject().put("callsign", name), p.session)
        store.savePlatformPilot(
            origin,
            seat,
            PlatformPilot(p.accountId, result.getString("callsign"), p.session, "", 0, "", ""),
        )
        identityChanged(origin)
        return renew(origin, seat)
    }

    fun renew(origin: String, seat: Int): PlatformPilot {
        val p = pilot(origin, seat) ?: error("请先登录 P${seat+1} 账号。")
        val json =
            request(
                origin,
                "/api/platform/game-session",
                JSONObject().put("game_id", "leqra"),
                p.session,
            )
        require(json.getString("kind") == "human" && json.getString("account_id") == p.accountId)
        val next =
            PlatformPilot(
                p.accountId,
                json.getString("display_name"),
                p.session,
                json.getString("game_session"),
                json.getLong("game_expires_at"),
                json.getString("offline_grant"),
                json.getString("offline_public_key"),
            )
        check(next.offlineExpiry() > System.currentTimeMillis() / 1000) { "本地游玩授权无效。" }
        store.savePlatformPilot(origin, seat, next)
        return next
    }

    fun deletionCode(origin: String, pilot: PlatformPilot) {
        request(origin, "/api/platform/account/deletion-code", JSONObject(), pilot.session)
    }

    fun deleteAccount(origin: String, seat: Int, owner: PlatformPilot, code: String) {
        check(pilot(origin, seat)?.session == owner.session) { "当前账号已更改，请重试。" }
        val receipt =
            request(
                origin,
                "/api/platform/account/delete",
                JSONObject().put("code", code).put("confirmation", "DELETE"),
                owner.session,
            )
        check(receipt.getString("account_id") == owner.accountId)
        if (pilot(origin, seat)?.accountId == owner.accountId) {
            store.savePlatformPilot(origin, seat, null)
            identityChanged(origin)
        }
    }

    fun logout(origin: String, seat: Int) {
        val p = pilot(origin, seat) ?: return
        request(origin, "/api/platform/logout", JSONObject(), p.session)
        store.savePlatformPilot(origin, seat, null)
        identityChanged(origin)
    }
}
