package com.rezein.hub

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** The relay on this computer: the same behaviour as hub.mjs (apps/server/test/hub.test.ts). */
class RelayTest {
    private fun ev(id: String) = JSONObject().put("id", id).put("orderId", "o1").put("type", "ItemAdded").put("deviceId", "till")
    private fun events(vararg ids: String) = JSONObject().put("events", JSONArray(ids.map { ev(it) })).toString()
    private fun idsOf(reply: String) = JSONObject(reply).getJSONArray("events").let { a -> (0 until a.length()).map { a.getJSONObject(it).getJSONObject("event").getString("id") } }

    @Test fun keepsEachEventOnceRefusesAWrongKeyAndSurvivesARestart() {
        val file = File.createTempFile("relay", ".log").also { it.delete() }
        var clock = 1_000_000L
        var relay = Relay("k1", file, "Test hub", port = 0, allAddresses = false, now = { clock })
        val at = { path: String -> "http://127.0.0.1:${relay.port}$path" }
        assertEquals(200, relayCall("GET", at("/relay/hello"), "", "").first)
        assertEquals(401, relayCall("GET", at("/relay/pull?after=0"), "wrong", "").first)
        assertEquals(401, relayCall("POST", at("/relay/push"), "wrong", events("a")).first)
        assertEquals(2, JSONObject(relayCall("POST", at("/relay/push"), "k1", events("a", "b")).second).getInt("added"))
        assertEquals(1, JSONObject(relayCall("POST", at("/relay/push"), "k1", events("b", "c")).second).getInt("added"))
        assertEquals(listOf("a", "b", "c"), idsOf(relayCall("GET", at("/relay/pull?after=0"), "k1", "").second))
        assertEquals(listOf("c"), idsOf(relayCall("GET", at("/relay/pull?after=2"), "k1", "").second))
        relay.stop()
        relay = Relay("k1", file, "Test hub", port = 0, allAddresses = false, now = { clock })
        assertEquals(listOf("b", "c"), idsOf(relayCall("GET", at("/relay/pull?after=1"), "k1", "").second))
        assertEquals(4, JSONObject(relayCall("POST", at("/relay/push"), "k1", events("a", "d")).second).getInt("latestSeq"))
        assertEquals(4, idsOf(relayCall("GET", at("/relay/pull?after=99"), "k1", "").second).size)
        clock += 49L * 3600 * 1000
        relayCall("POST", at("/relay/push"), "k1", events("e"))
        assertEquals(listOf("e"), idsOf(relayCall("GET", at("/relay/pull?after=0"), "k1", "").second))
        relay.stop()
        assertEquals(0, relayCall("GET", at("/relay/hello"), "", "", timeoutMs = 500).first)
    }

    @Test fun thePosPageCanOnlyReachARelayOnTheShopsOwnNetwork() {
        assertTrue(isRelayUrl("http://192.168.1.20:8791/relay/pull?after=12"))
        assertTrue(isRelayUrl("http://10.0.0.5:8791/relay/push"))
        assertTrue(isRelayUrl("http://127.0.0.1:8791/relay/hello"))
        assertFalse(isRelayUrl("http://example.com:8791/relay/push"))
        assertFalse(isRelayUrl("https://192.168.1.20:8791/relay/push"))
        assertFalse(isRelayUrl("http://192.168.1.20:8791/admin"))
        assertFalse(isRelayUrl("http://8.8.8.8:80/relay/push"))
        assertEquals(0, relayCall("GET", "http://example.com:80/relay/hello", "k", "").first)
    }
}

/** A till with no internet hands the hub a ticket to print. */
class RelayPrintTest {
    @Test fun printsOnlyOnTheShopsOwnNetworkAndReportsHowItWent() {
        val sent = ArrayList<String>()
        val sender = object : Sender {
            override fun send(host: String, port: Int, bytes: ByteArray) { sent.add("$host:$port:${String(bytes)}") }
            override fun sendConfirmed(host: String, port: Int, bytes: ByteArray, ackMs: Int): Boolean? {
                if (port == 9101) throw PrinterNotReady("the printer is out of paper")
                sent.add("$host:$port:${String(bytes)}"); return true
            }
        }
        val relay = Relay("k1", null, "Test hub", port = 0, allAddresses = false, sender = sender)
        val at = "http://127.0.0.1:${relay.port}/relay/print"
        val ticket = java.util.Base64.getEncoder().encodeToString("KITCHEN A009".toByteArray())
        fun body(host: String, port: Int, handshake: Boolean) = JSONObject().put("host", host).put("port", port).put("payloadBase64", ticket).put("handshake", handshake).toString()
        assertEquals(401, relayCall("POST", at, "wrong", body("192.168.1.50", 9100, true)).first)
        assertEquals(400, relayCall("POST", at, "k1", body("8.8.8.8", 9100, true)).first)
        val ok = JSONObject(relayCall("POST", at, "k1", body("192.168.1.50", 9100, true)).second)
        assertTrue(ok.getBoolean("ok")); assertTrue(ok.getBoolean("acknowledged"))
        assertEquals(listOf("192.168.1.50:9100:KITCHEN A009"), sent)
        val plain = JSONObject(relayCall("POST", at, "k1", body("192.168.1.50", 9100, false)).second)
        assertTrue(plain.getBoolean("ok")); assertFalse(plain.has("acknowledged"))
        val paper = JSONObject(relayCall("POST", at, "k1", body("192.168.1.50", 9101, true)).second)
        assertFalse(paper.getBoolean("ok")); assertTrue(paper.getBoolean("needsPerson")); assertEquals("the printer is out of paper", paper.getString("error"))
        relay.stop()
    }
}
