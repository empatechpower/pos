package com.rezein.hub

/**
 * Self-healing for the hub (QA B-3: it must come back by itself, the shop never restarts anything by hand). The hub's worker says
 * "I am alive" each time it goes round and for each ticket; a watchdog looks once a minute and starts a new worker when the old one
 * has died or has said nothing for too long (hung on a printer or a dead connection). Nothing Android in it, so it is tested on a
 * normal computer.
 */
class Heartbeat(private val now: () -> Long = { System.currentTimeMillis() }, private val stuckAfterMs: Long = STUCK_AFTER_MS) {
    @Volatile private var lastBeatAt = now()

    fun beat() { lastBeatAt = now() }

    /** Null when all is well; otherwise why the worker must be started again, in words for the hub's log. */
    fun verdict(workerAlive: Boolean): String? = when {
        !workerAlive -> "it had stopped"
        now() - lastBeatAt > stuckAfterMs -> "it had not moved for ${(now() - lastBeatAt) / 60_000} minutes"
        else -> null
    }

    companion object {
        /** One round can be several long tickets, each waiting up to a minute for its printer; ten minutes of silence is never that. */
        const val STUCK_AFTER_MS = 10 * 60_000L
    }
}
