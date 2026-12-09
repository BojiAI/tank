package com.leqra.android.network

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.leqra.android.accounts.*
import com.leqra.android.installLivePlatformFixture
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith

/** Runs against TestNativePlatformFixture. Pass -e server http://10.0.2.2:PORT. */
@RunWith(AndroidJUnit4::class)
class NativeNetworkIntegrationTest {
    private fun main(block: () -> Unit) =
        InstrumentationRegistry.getInstrumentation().runOnMainSync(block)

    private fun next(
        queue: LinkedBlockingQueue<NetworkEvent>,
        predicate: (NetworkEvent) -> Boolean,
    ): NetworkEvent {
        val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(20)
        while (System.nanoTime() < deadline) {
            val event = queue.poll(1, TimeUnit.SECONDS) ?: continue
            if (event is NetworkEvent.Error && event.terminal && !predicate(event))
                fail("Native connection failed: ${event.code}: ${event.message}")
            if (predicate(event)) return event
        }
        throw AssertionError("Timed out waiting for native protocol event")
    }

    private fun server(): String {
        val value = InstrumentationRegistry.getArguments().getString("server")
        assumeTrue("Local server argument was not supplied", value != null)
        return value!!
    }

    private fun welcome(events: LinkedBlockingQueue<NetworkEvent>) =
        (next(events) { it is NetworkEvent.Welcome } as NetworkEvent.Welcome).welcome

    @Test
    fun queueRequestsLeaveTheCurrentRoomUsable() {
        val origin = server()
        val context = isolatedAccountContext()
        val pilot = installLivePlatformFixture(context, origin, seats = 1).single()
        val events = LinkedBlockingQueue<NetworkEvent>()
        lateinit var client: NativeNetworkClient
        main { client = NativeNetworkClient(EncryptedAccountStore(context), events::offer) }
        try {
            main { client.connectRoom(origin, pilot.callsign) }
            welcome(events)
            main { client.send(JSONObject().put("type", "ranked_join").put("category", "human")) }
            next(events) { it is NetworkEvent.Error && it.code == "ranked_paused" && !it.terminal }
            main {
                client.send(JSONObject().put("type", "queue_join").put("queue", "elimination-2"))
            }
            next(events) {
                it is NetworkEvent.Error && it.code == "matchmaking_paused" && !it.terminal
            }
            main { client.send(JSONObject().put("type", "room_visibility").put("listed", true)) }
            next(events) {
                it is NetworkEvent.Packet &&
                    it.packet.optString("type") == "room" &&
                    it.packet.optBoolean("listed") &&
                    it.packet.isNull("queue")
            }
        } finally {
            main { client.close() }
            context.noBackupFilesDir.deleteRecursively()
        }
    }

    @Test
    fun roomVersionAndBothSeatsSurviveAnAuthenticatedResume() {
        val origin = server()
        val context = isolatedAccountContext()
        val pilots = installLivePlatformFixture(context, origin)
        val build = JSONObject(java.net.URL("$origin/api/build").readText()).getString("version")
        val events = LinkedBlockingQueue<NetworkEvent>()
        val records = EncryptedAccountStore(context)
        lateinit var client: NativeNetworkClient
        main { client = NativeNetworkClient(records, events::offer) }
        try {
            main { client.connectRoom(origin, pilots[0].callsign) }
            val joined = welcome(events)
            assertEquals(build, client.connectedServerVersion)
            main {
                client.send(
                    JSONObject()
                        .put("type", "add")
                        .put("kind", "local")
                        .put("name", pilots[1].callsign)
                )
            }
            val paired = welcome(events)
            assertNotNull(paired.localId)
            assertNotEquals(joined.member, paired.localMember)
            main {
                client.suspend()
                assertTrue(client.resume())
            }
            val resumed = welcome(events)
            assertTrue(resumed.resumed)
            assertEquals(joined.member, resumed.member)
            assertEquals(paired.localMember, resumed.localMember)
            for (seat in pilots.indices) assertEquals(
                pilots[seat].accountId,
                records.platformPilot(origin, seat)?.accountId,
            )
        } finally {
            main { client.close() }
            context.noBackupFilesDir.deleteRecursively()
        }
    }

    @Test
    fun coldPublicReconnectRestoresBothPlatformPilots() {
        val origin = server()
        val context = isolatedAccountContext()
        val pilots = installLivePlatformFixture(context, origin)
        val events = LinkedBlockingQueue<NetworkEvent>()
        lateinit var client: NativeNetworkClient
        main { client = NativeNetworkClient(EncryptedAccountStore(context), events::offer) }
        try {
            main { client.connectPublic(origin, pilots[0].callsign, 0, pilots[1].callsign, 1) }
            val before = welcome(events)
            assertTrue(before.isPublic)
            assertNotNull(before.localId)
            main {
                client.suspend()
                client.close()
                client = NativeNetworkClient(EncryptedAccountStore(context), events::offer)
                assertTrue(client.restorePublicIntent())
            }
            val after = welcome(events)
            assertTrue(after.isPublic)
            assertEquals(before.id, after.id)
            assertEquals(before.localId, after.localId)
            main { client.disconnect() }
            assertNull(EncryptedAccountStore(context).activeIntent())
        } finally {
            main { client.close() }
            context.noBackupFilesDir.deleteRecursively()
        }
    }
}
