package com.rezein.hub

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.net.ServerSocket
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.concurrent.thread

/** The printer handshake against pretend printers on this computer: the same cases as apps/server/test/hub.test.ts. */
class HandshakeTest {
    /** mode: ok (answers everything), silent (an old printer), nopaper, noack (ready, but never confirms the ticket). */
    private class FakePrinter(private val mode: String) {
        val ss = ServerSocket(0, 5, java.net.InetAddress.getByName("127.0.0.1"))
        val got = CopyOnWriteArrayList<Byte>()
        init {
            thread(isDaemon = true) {
                try {
                    val s = ss.accept()
                    val input = s.getInputStream(); val out = s.getOutputStream()
                    val buf = ByteArray(4096)
                    while (true) {
                        val n = input.read(buf); if (n < 0) break
                        val chunk = buf.copyOf(n); chunk.forEach { got.add(it) }
                        if (mode == "silent") continue
                        fun has(p: ByteArray) = (0..chunk.size - p.size).any { i -> p.indices.all { chunk[i + it] == p[it] } }
                        if (has(byteArrayOf(0x10, 0x04, 0x02))) { out.write(if (mode == "nopaper") byteArrayOf(0x32, 0x72) else byteArrayOf(0x12, 0x12)); out.flush() }
                        if (mode != "noack" && has(ASK_DONE)) { out.write(0); out.flush() }
                    }
                } catch (_: Exception) {}
            }
        }
        val text: String get() = String(got.toByteArray(), Charsets.ISO_8859_1)
    }
    private val ticket = "KITCHEN TICKET A001\n".toByteArray()

    @Test fun aPrinterThatConfirms() {
        val p = FakePrinter("ok")
        assertEquals(true, SocketSender().sendConfirmed("127.0.0.1", p.ss.localPort, ticket, 2000))
        assertTrue(p.text.contains("KITCHEN TICKET A001"))
    }

    @Test fun readyButNeverConfirms() {
        val p = FakePrinter("noack")
        assertEquals(false, SocketSender().sendConfirmed("127.0.0.1", p.ss.localPort, ticket, 400))
        Thread.sleep(100)
        assertTrue(p.text.contains("KITCHEN TICKET A001"))
    }

    @Test fun anOldPrinterThatAnswersNothingCannotConfirm() {
        val p = FakePrinter("silent")
        assertEquals(false, SocketSender().sendConfirmed("127.0.0.1", p.ss.localPort, ticket, 400))
        Thread.sleep(100)
        assertTrue(p.text.contains("KITCHEN TICKET A001"))
    }

    @Test fun noPaperSendsNothingAndNeedsAPerson() {
        val p = FakePrinter("nopaper")
        try { SocketSender().sendConfirmed("127.0.0.1", p.ss.localPort, ticket, 400); fail("should have refused") } catch (e: PrinterNotReady) { assertEquals("the printer is out of paper", e.message) }
        Thread.sleep(100)
        assertFalse(p.text.contains("KITCHEN TICKET"))
    }

    @Test fun whatAReadyAnswerMeans() {
        assertEquals(null, notReady(0x12, 0x12))
        assertEquals("the printer's cover is open", notReady(0x16, 0x12))
        assertEquals("the printer is out of paper", notReady(0x32, 0x12))
        assertEquals("the printer is out of paper", notReady(0x12, 0x72))
        assertEquals(15_000, ackWait(500)); assertEquals(20_000, ackWait(10_000)); assertEquals(60_000, ackWait(1_000_000))
    }
}
