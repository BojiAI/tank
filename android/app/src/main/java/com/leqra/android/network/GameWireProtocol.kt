package com.leqra.android.network

import org.json.JSONObject

internal object GameWireProtocol {
    const val epoch = 2

    fun check(metadata: JSONObject) {
        val advertised = metadata.opt("protocol")
        if (advertised != epoch && advertised != epoch.toLong())
            throw NetworkFailure("version_mismatch", "服务器使用的游戏协议不受支持。")
    }
}
