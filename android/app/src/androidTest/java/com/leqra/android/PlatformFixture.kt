package com.leqra.android

import android.content.Context
import com.leqra.android.accounts.EncryptedAccountStore
import com.leqra.android.accounts.PlatformPilot

/** Pre-signed offline authorizations for native rendering and controls tests. */
internal fun installLocalPlatformFixture(context: Context, origin: String) =
    installLocalPlatformFixture(EncryptedAccountStore(context), origin)

internal fun installLocalPlatformFixture(store: EncryptedAccountStore, origin: String) {
    val publicKey =
        "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE2gByrp9TxwQFzp30ZdMHsPNr6n-AP1i2Y0ekuRzinZHVgtpPDc7X7m92tO6NEQbAksdOa1FG8j2GpYHqX_z_vQ"
    val grants =
        listOf(
            "eyJhY2NvdW50X2lkIjoiZml4dHVyZTAiLCJjYWxsc2lnbiI6IkxvY2FsIFBpbG90IiwiZ2FtZV9pZCI6ImxlcXJhIiwiZXhwaXJlc19hdCI6NDEwMjQ0NDgwMH0.MBFrI2h8Dm0jEG5zqT3Uap44qfYjc81aL9dhhPe6VjbFNG33UqQHkDWbB7upp5qGa0QIhYRXnXdf3aJbHG1hxA",
            "eyJhY2NvdW50X2lkIjoiZml4dHVyZTEiLCJjYWxsc2lnbiI6IkxvY2FsIFdpbmciLCJnYW1lX2lkIjoibGVxcmEiLCJleHBpcmVzX2F0Ijo0MTAyNDQ0ODAwfQ.9lWg2pHlNiZj4jIv9udN8jSl_pxOe2ZgKp_kdjIK5MxA-Dj5Cb_XSZU4brde_4JqVXy-3lTPx7nf1o91ZnO_jg",
        )
    grants.forEachIndexed { index, grant ->
        store.savePlatformPilot(
            origin,
            index,
            PlatformPilot(
                "fixture$index",
                if (index == 0) "Local Pilot" else "Local Wing",
                "test-session-$index",
                "test-game-$index",
                4102444800L,
                grant,
                publicKey,
            ),
        )
    }
}

/**
 * Sign into the opt-in Go fixture over the same HTTP API as the native account panel. Pool distinct
 * people so a full device suite stays within the email delivery limits. The fixture mailbox exists
 * only on the loopback test server.
 */
private val livePilots = mutableMapOf<Pair<String, Int>, PlatformPilot>()

@Synchronized
internal fun installLivePlatformFixture(
    context: Context,
    origin: String,
    group: Int = 0,
    seats: Int = 2,
): List<PlatformPilot> {
    val records = EncryptedAccountStore(context)
    val api = com.leqra.android.accounts.PlatformAccounts(records) { it() }
    try {
        return (0 until seats).map { seat ->
            val id = group * 2 + seat
            val key = origin to id
            val cached = livePilots[key]
            if (cached != null) {
                records.savePlatformPilot(origin, seat, cached)
                cached
            } else {
                val tag = java.util.UUID.randomUUID().toString().take(10)
                val email = "device-$tag@example.test"
                api.sendCode(origin, email)
                val mail =
                    api.request(
                        origin,
                        "/_fixture/mailbox",
                        org.json.JSONObject().put("email", email),
                    )
                api.verify(origin, seat, email, mail.getString("code"))
                api.rename(origin, seat, "Pilot$tag").also { livePilots[key] = it }
            }
        }
    } finally {
        api.close()
    }
}
