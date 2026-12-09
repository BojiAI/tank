package com.leqra.android.network

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.leqra.android.accounts.*
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class AccountInvalidationTest {
    @Test
    fun chatPacketsAreIgnoredWithoutInterruptingRoomEvents() {
        val context = isolatedAccountContext()
        val events = mutableListOf<NetworkEvent>()
        try {
            InstrumentationRegistry.getInstrumentation().runOnMainSync {
                val client = NativeNetworkClient(EncryptedAccountStore(context), events::add)
                val receive =
                    NativeNetworkClient::class
                        .java
                        .getDeclaredMethod("receive", JSONObject::class.java)
                        .apply { isAccessible = true }
                for (type in listOf("chat", "chat_history")) receive.invoke(
                    client,
                    JSONObject().put("type", type).put("text", "Ignored message"),
                )
                assertTrue(events.isEmpty())
                receive.invoke(client, JSONObject().put("type", "queue_info"))
                assertEquals(
                    "queue_info",
                    (events.single() as NetworkEvent.Packet).packet.optString("type"),
                )
                client.disconnect(false)
            }
        } finally {
            context.noBackupFilesDir.deleteRecursively()
        }
    }

    @Test
    fun expiredGameSessionStopsRetryAndPreservesBothSignedInAccounts() {
        val context = isolatedAccountContext()
        val store = EncryptedAccountStore(context)
        val origin = "https://example.test"
        com.leqra.android.installLocalPlatformFixture(store, origin)
        try {
            InstrumentationRegistry.getInstrumentation().runOnMainSync {
                val events = mutableListOf<NetworkEvent>()
                val client = NativeNetworkClient(store, events::add)
                NativeNetworkClient::class
                    .java
                    .getDeclaredMethod("receive", JSONObject::class.java)
                    .run {
                        isAccessible = true
                        invoke(
                            client,
                            JSONObject()
                                .put("type", "error")
                                .put("code", "local_login_required")
                                .put("seat", 1),
                        )
                    }
                assertTrue(events.filterIsInstance<NetworkEvent.Error>().single().terminal)
                assertFalse(events.any { it is NetworkEvent.Reconnecting })
                assertEquals("fixture0", store.platformPilot(origin, 0)?.accountId)
                assertEquals("fixture1", store.platformPilot(origin, 1)?.accountId)
                client.close()
            }
        } finally {
            context.noBackupFilesDir.deleteRecursively()
        }
    }
}
