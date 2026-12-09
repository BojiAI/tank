package com.leqra.android.accounts

import com.leqra.core.LocalRoundCombat
import com.leqra.core.LocalRoundResult
import org.junit.Assert.*
import org.junit.Test

class LocalRoundOutboxTest {
    @Test
    fun oldAndNewPendingEventsKeepTheirOriginalIdAndCombatCoverage() {
        val legacy = LocalRoundOutbox.event("existing-id", "elimination/win")
        assertEquals("existing-id", legacy.getString("id"))
        assertEquals("win", legacy.getString("result"))
        assertFalse(legacy.has("combat"))
        val stored = LocalRoundOutbox.encode("infinity", LocalRoundResult(2, "", LocalRoundCombat(deaths = 1, selfDestructs = 1)))
        val event = LocalRoundOutbox.event("new-id", stored)
        assertEquals("new-id", event.getString("id"))
        assertEquals("", event.getString("result"))
        assertEquals(1, event.getJSONObject("combat").getInt("selfDestructs"))
        assertFalse(event.has("pilot"))
    }
}
