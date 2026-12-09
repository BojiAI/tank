package com.leqra.android.network

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.leqra.android.BuildConfig
import com.leqra.android.accounts.EncryptedAccountStore
import com.leqra.android.accounts.isolatedAccountContext
import java.net.ServerSocket
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class HttpDiscoveryRecoveryTest {
    @Test fun truncatedBuildBodiesKeepRetrying() = verify("truncated", true)

    @Test fun malformedBuildBodiesAreTerminal() = verify("malformed", false)

    @Test fun oversizedBuildBodiesAreTerminal() = verify("oversized", false)

    @Test fun unavailableBuildResponseRetriesWithoutRequiringJson() = verify("unavailable", true)

    @Test
    fun incompatibleBuildProtocolIsTerminalDespiteMatchingRelease() = verify("incompatible", false)

    private fun verify(kind: String, retries: Boolean) {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val context = isolatedAccountContext()
        val store = EncryptedAccountStore(context)
        val events = LinkedBlockingQueue<NetworkEvent>()
        val server = ServerSocket(0).apply { soTimeout = 6000 }
        val origin = "http://127.0.0.1:${server.localPort}"
        com.leqra.android.installLocalPlatformFixture(store, origin)
        val worker =
            Thread {
                    server.accept().use { socket ->
                        val reader = socket.getInputStream().bufferedReader()
                        while (reader.readLine()?.isNotEmpty() == true) Unit
                        val body =
                            when (kind) {
                                "incompatible" ->
                                    """{"version":"${BuildConfig.VERSION_NAME}","protocol":${GameWireProtocol.epoch + 1}}"""
                                "oversized" -> " ".repeat(8193)
                                "unavailable" -> "<html>Unavailable</html>"
                                else -> "{broken"
                            }
                        val declared = body.length + if (kind == "truncated") 100 else 0
                        val status = if (kind == "unavailable") "503 Unavailable" else "200 OK"
                        socket
                            .getOutputStream()
                            .write(
                                "HTTP/1.1 $status\r\nContent-Length: $declared\r\nConnection: close\r\n\r\n$body"
                                    .toByteArray()
                            )
                    }
                }
                .apply {
                    isDaemon = true
                    start()
                }
        var client: NativeNetworkClient? = null
        try {
            instrumentation.runOnMainSync {
                client = NativeNetworkClient(store, events::offer)
                client!!.connectPublic(origin, "HttpAudit", 0)
            }
            val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(6)
            var outcome: NetworkEvent? = null
            while (System.nanoTime() < deadline && outcome == null) {
                val event = events.poll(100, TimeUnit.MILLISECONDS)
                if (event is NetworkEvent.Error || event is NetworkEvent.Reconnecting)
                    outcome = event
            }
            if (retries) assertTrue("$kind retries: $outcome", outcome is NetworkEvent.Reconnecting)
            else
                assertTrue(
                    "$kind is rejected: $outcome",
                    outcome is NetworkEvent.Error && outcome.terminal,
                )
            if (kind == "incompatible")
                assertEquals("version_mismatch", (outcome as NetworkEvent.Error).code)
        } finally {
            instrumentation.runOnMainSync { client?.close() }
            server.close()
            worker.join(1000)
            context.noBackupFilesDir.deleteRecursively()
        }
    }
}
