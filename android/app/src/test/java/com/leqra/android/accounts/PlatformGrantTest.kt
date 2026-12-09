package com.leqra.android.accounts

import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class PlatformGrantTest {
    private val key =
        "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE2gByrp9TxwQFzp30ZdMHsPNr6n-AP1i2Y0ekuRzinZHVgtpPDc7X7m92tO6NEQbAksdOa1FG8j2GpYHqX_z_vQ"
    private val signed =
        "eyJhY2NvdW50X2lkIjoiZml4dHVyZTAiLCJjYWxsc2lnbiI6IkxvY2FsIFBpbG90IiwiZ2FtZV9pZCI6ImxlcXJhIiwiZXhwaXJlc19hdCI6NDEwMjQ0NDgwMH0.MBFrI2h8Dm0jEG5zqT3Uap44qfYjc81aL9dhhPe6VjbFNG33UqQHkDWbB7upp5qGa0QIhYRXnXdf3aJbHG1hxA"

    @Test
    fun shortLivedSessionAtTheEndOfAnEmailLoginRemainsUsableUntilExpiry() {
        val pilot = PlatformPilot("id", "Pilot", "login", "game", 607, "", "")
        assertTrue(pilot.hasGameSession(606))
        assertFalse(pilot.hasGameSession(607))
        assertFalse(PlatformPilot("id", "Pilot", "login", "", 607, "", "").hasGameSession(606))
    }

    @Test
    fun accountGameAndCallsignAreBoundToTheServerSignature() {
        fun pilot(id: String, name: String, grant: String) =
            PlatformPilot(id, name, "login", "game", 0, grant, key)
        assertEquals(4102444800L, pilot("fixture0", "Local Pilot", signed).offlineExpiry())
        assertEquals(0L, pilot("fixture1", "Local Pilot", signed).offlineExpiry())
        assertEquals(0L, pilot("fixture0", "fake", signed).offlineExpiry())
        assertEquals(0L, pilot("fixture0", "Local Pilot", signed.dropLast(8)).offlineExpiry())
    }

    @Test
    fun firstLoginSetsCallsignObtainsSignedGrantAndRevokesSession() {
        MockWebServer().use { server ->
            val records =
                object : PlatformPilotStorage {
                    val slots = arrayOfNulls<PlatformPilot>(2)

                    override fun platformPilot(origin: String, seat: Int) = slots[seat]

                    override fun savePlatformPilot(
                        origin: String,
                        seat: Int,
                        pilot: PlatformPilot?,
                    ) {
                        slots[seat] = pilot
                    }
                }
            val service = PlatformAccounts(records) { it() }
            try {
                val origin = server.url("/").toString()
                fun reply(json: JSONObject) {
                    server.enqueue(MockResponse().setBody(json.toString()))
                }
                reply(JSONObject())
                service.sendCode(origin, "pilot@example.test")
                assertEquals("/api/platform/code/request", server.takeRequest().path)
                reply(
                    JSONObject()
                        .put("session", "login")
                        .put("account_id", "fixture0")
                        .put("callsign", "")
                )
                assertEquals("", service.verify(origin, 0, "pilot@example.test", "123456").callsign)
                assertEquals("/api/platform/code/verify", server.takeRequest().path)
                reply(JSONObject().put("callsign", "Local Pilot"))
                reply(
                    JSONObject()
                        .put("kind", "human")
                        .put("account_id", "fixture0")
                        .put("display_name", "Local Pilot")
                        .put("game_session", "game")
                        .put("game_expires_at", 4102444800L)
                        .put("offline_grant", signed)
                        .put("offline_public_key", key)
                )
                service.rename(origin, 0, "Local Pilot")
                assertEquals("Bearer login", server.takeRequest().getHeader("Authorization"))
                val game = server.takeRequest()
                assertEquals("/api/platform/game-session", game.path)
                assertEquals("leqra", JSONObject(game.body.readUtf8()).getString("game_id"))
                assertEquals(4102444800L, records.slots[0]!!.offlineExpiry())
                reply(JSONObject())
                service.logout(origin, 0)
                assertNull(records.slots[0])
                assertEquals("Bearer login", server.takeRequest().getHeader("Authorization"))
            } finally {
                service.close()
            }
        }
    }
}
