package com.rezein.hub

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class HeartbeatTest {
    @Test fun aWorkerThatKeepsSayingItIsAliveIsLeftAlone() {
        var t = 0L
        val h = Heartbeat({ t })
        t = 9 * 60_000L
        assertNull(h.verdict(workerAlive = true))
        h.beat()
        t += 9 * 60_000L
        assertNull(h.verdict(workerAlive = true))
    }

    @Test fun aDeadWorkerIsStartedAgainAtOnce() {
        val h = Heartbeat({ 0L })
        assertEquals("it had stopped", h.verdict(workerAlive = false))
    }

    @Test fun aWorkerThatHangsIsStartedAgainAfterTenMinutesAndNotBefore() {
        var t = 0L
        val h = Heartbeat({ t })
        t = 10 * 60_000L
        assertNull(h.verdict(workerAlive = true))
        t = 12 * 60_000L
        assertEquals("it had not moved for 12 minutes", h.verdict(workerAlive = true))
        h.beat() // the new worker
        assertNull(h.verdict(workerAlive = true))
    }
}
