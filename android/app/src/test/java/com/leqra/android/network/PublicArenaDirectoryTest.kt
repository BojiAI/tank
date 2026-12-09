package com.leqra.android.network

import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.*
import org.junit.Test

class PublicArenaDirectoryTest {
    private fun <T> awaitOperation(start: ((Result<T>) -> Unit) -> Unit): Result<T> {
        val latch = CountDownLatch(1)
        var value: Result<T>? = null
        start {
            value = it
            latch.countDown()
        }
        assertTrue("No API callback", latch.await(10, TimeUnit.SECONDS))
        return value!!
    }

    @Test
    fun publicPreviewCarriesBotDifficultyAndKeepsLegacyFieldsOptional() {
        MockWebServer().use { server ->
            server.start()
            server.enqueue(
                MockResponse()
                    .setBody(
                        """{"players":1,"tankCount":4,"capacity":32,"leaders":[{"id":1,"name":"Pilot","score":9},{"id":2,"name":"Bot 2 - Normal","score":8,"bot":true,"difficulty":"normal"},{"id":3,"name":"Bot 3 - Dumb","score":7,"bot":true,"difficulty":"dumb"},{"id":4,"name":"Bot 4 - Godlike","score":6,"bot":true,"difficulty":"godlike"}]}"""
                    )
            )
            val result =
                awaitOperation<PublicStatus> {
                        PublicArenaDirectory() { it() }.publicStatus(server.url("/").toString(), it)
                    }
                    .getOrThrow()
            assertEquals(
                listOf("", "normal", "dumb", "godlike"),
                result.leaders.map { it.difficulty },
            )
            assertEquals("Bot 2 - Normal", result.leaders[1].name)
            assertEquals("GET", server.takeRequest().method)
        }
    }
}
