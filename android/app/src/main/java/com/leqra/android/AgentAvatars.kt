package com.leqra.android

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.drawable.BitmapDrawable
import android.os.Handler
import android.os.Looper
import android.util.LruCache
import android.widget.TextView
import com.leqra.android.network.ServerAddress
import java.io.IOException
import java.lang.ref.WeakReference
import kotlin.math.roundToInt
import okhttp3.Call
import okhttp3.Callback
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response

/** Shares public image downloads across panels and frequently rebuilt room rows. */
internal class AgentAvatars {
    private val http =
        OkHttpClient.Builder().followRedirects(false).followSslRedirects(false).build()
    private val main = Handler(Looper.getMainLooper())
    private val cache = LruCache<String, Bitmap>(64)
    private val waiting = mutableMapOf<String, MutableList<WeakReference<TextView>>>()

    fun bind(view: TextView, origin: String, path: String, agentId: String? = null) {
        val match = avatarPath.matchEntire(path) ?: return
        if (agentId != null && match.groupValues[1] != agentId) return
        val url = ServerAddress.endpoint(origin, path)
        val key = url.toString()
        cache.get(key)?.let {
            show(view, it)
            return
        }
        val target = WeakReference(view)
        waiting[key]?.let {
            it.add(target)
            return
        }
        waiting[key] = mutableListOf(target)
        http
            .newCall(Request.Builder().url(url).build())
            .enqueue(
                object : Callback {
                    override fun onFailure(call: Call, e: IOException) = finish(key, null)

                    override fun onResponse(call: Call, response: Response) {
                        val image =
                            try {
                                response.use(::decode)
                            } catch (_: IOException) {
                                null
                            }
                        finish(key, image)
                    }
                }
            )
    }

    private fun decode(response: Response): Bitmap? {
        if (!response.isSuccessful) return null
        val bytes = response.peekBody(96 * 1024L + 1).bytes()
        if (bytes.size > 96 * 1024) return null
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
        if (bounds.outWidth !in 1..128 || bounds.outHeight !in 1..128) return null
        return BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
    }

    private fun finish(key: String, bitmap: Bitmap?) {
        main.post {
            val views = waiting.remove(key) ?: return@post
            if (bitmap != null) {
                cache.put(key, bitmap)
                views.forEach { it.get()?.let { view -> show(view, bitmap) } }
            }
        }
    }

    private fun show(view: TextView, bitmap: Bitmap) {
        val density = view.resources.displayMetrics.density
        val size = (24 * density).roundToInt()
        val longest = maxOf(bitmap.width, bitmap.height)
        val drawable = BitmapDrawable(view.resources, bitmap)
        drawable.setBounds(
            0,
            0,
            maxOf(1, size * bitmap.width / longest),
            maxOf(1, size * bitmap.height / longest),
        )
        view.compoundDrawablePadding = (6 * density).roundToInt()
        view.setCompoundDrawablesRelative(drawable, null, null, null)
    }

    fun close() {
        waiting.clear()
        cache.evictAll()
        http.dispatcher.cancelAll()
    }

    private companion object {
        val avatarPath = Regex("/api/platform/agent/avatar/(a_[A-Za-z0-9_-]{22})/[0-9a-f]{64}")
    }
}
