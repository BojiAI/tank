package com.leqra.android.network

import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

/** Credentials are bound to an origin, never a path, redirect, or invite URL. */
object ServerAddress {
    fun origin(value: String): String {
        val normalized =
            when {
                value.startsWith("wss://", true) -> "https://" + value.substring(6)
                value.startsWith("ws://", true) -> "http://" + value.substring(5)
                else -> value
            }
        val url =
            normalized.trim().toHttpUrlOrNull()
                ?: throw NetworkFailure("invalid_url", "请输入 HTTP 或 HTTPS 服务器地址。")
        require(url.username.isEmpty() && url.password.isEmpty()) {
            "服务器地址不得包含账号凭据。"
        }
        return url.newBuilder()
            .encodedPath("/")
            .query(null)
            .fragment(null)
            .build()
            .toString()
            .removeSuffix("/")
    }

    fun configuredOrigin(value: String, allowCleartext: Boolean): String {
        val address = origin(value.trim())
        require(allowCleartext || address.startsWith("https://")) {
            "请输入 HTTPS 服务器地址。"
        }
        return address
    }

    fun guestInstruction(prompt: String, origin: String): String? {
        if (!prompt.contains("{{BOJI_ORIGIN}}")) return null
        return prompt.replace("{{BOJI_ORIGIN}}", origin)
            .replace("\n/agent/play#", "\n${origin}/agent/play#")
    }

    fun endpoint(origin: String, path: String): HttpUrl =
        (origin(origin) + path).toHttpUrlOrNull()
            ?: throw NetworkFailure("invalid_url", "请输入 HTTP 或 HTTPS 服务器地址。")
}

class NetworkFailure(
    val code: String,
    override val message: String,
    val seat: Int? = null,
    val terminal: Boolean = true,
) : Exception(message)
