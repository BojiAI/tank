package com.leqra.android

import com.leqra.android.PlatformPanels.AgentAccess
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class AgentAccessTest {
    private val origin = "https://arena.example:9443"

    @Test
    fun remoteInstructionUsesTheSelectedOriginAndOnlyItsLiveGrant() {
        val grant =
            JSONObject()
                .put("authorization_code", "private-grant")
                .put(
                    "onboarding_prompt",
                    "{{BOJI_ORIGIN}}/agent/remote private-grant {{BOJI_ORIGIN}}/mcp",
                )
        assertEquals(
            "$origin/agent/remote private-grant $origin/mcp",
            AgentAccess.REMOTE.clipboardText(grant, origin, 1),
        )
        assertThrows(IllegalArgumentException::class.java) {
            AgentAccess.REMOTE.clipboardText(grant, origin, 0)
        }
        grant.put("onboarding_prompt", "https://other.example/agent/remote private-grant")
        assertThrows(IllegalArgumentException::class.java) {
            AgentAccess.REMOTE.clipboardText(grant, origin, 1)
        }
    }

    @Test
    fun aLocalRegistrationCannotActAsARemoteAuthorization() {
        val registration =
            JSONObject()
                .put("registration_code", "local-code")
                .put("onboarding_prompt", "{{BOJI_ORIGIN}}/agent/setup local-code")
        assertEquals(
            "$origin/agent/setup local-code",
            AgentAccess.LOCAL.clipboardText(registration, origin, 1),
        )
        assertEquals("local-code", AgentAccess.CODE.clipboardText(registration, origin, 1))
        assertThrows(IllegalArgumentException::class.java) {
            AgentAccess.REMOTE.clipboardText(registration, origin, 1)
        }
    }
}
