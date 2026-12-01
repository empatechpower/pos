package com.rezein.hub

import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.File
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.NetworkInterface
import java.net.ServerSocket
import java.net.Socket
import java.net.URI
import kotlin.concurrent.thread

/**
 * The shop's relay for when the internet is down (developer package B-3): a till hands its orders to it and the kitchen screen takes
 * them from it, over the shop's own network. The shop's server stays the record; each device still sends its own orders there once
 * the internet is back. Same protocol as hub.mjs (startRelay), and nothing Android in it, so it is tested on a normal computer.
 *
 *   GET  /relay/hello            is it there (no key needed; says nothing about the shop)
 *   POST /relay/push  {events}   hand in order events; each is kept once (by its id)
 *   GET  /relay/pull?after=N     events handed in after number N, by any device
 *   POST /relay/print {host, port, payloadBase64, handshake}
 *                                print a ticket a till made itself because the shop's server cannot be reached. Only to a printer on
 *                                the shop's own network. Answers { ok, acknowledged } or { ok: false, error, ambiguous, needsPerson }.
 *
 * `key` is the outlet's relay key from the shop's server; a call without it is refused. `file` keeps what was handed in, so a restart
 * loses nothing.
 */
const val RELAY_PORT = 8791
private const val RELAY_KEEP_MS = 48L * 3600 * 1000
private const val MAX_BODY = 4_000_000

class Relay(
    private val key: String,
    private val file: File? = null,
    private val name: String = "Hub",
    port: Int = RELAY_PORT,
    allAddresses: Boolean = true,
    private val now: () -> Long = { System.currentTimeMillis() },
    private val sender: Sender = SocketSender(),
) {
    private class Row(val seq: Long, val at: Long, val id: String, val event: String)
    private val log = ArrayList<Row>()
    private val ids = HashSet<String>()
    private var seq = 0L
    private val ss = ServerSocket()
    val port: Int get() = ss.localPort

    init {
        if (file != null && file.exists()) {
            for (line in file.readLines()) {
                if (line.isBlank()) continue
                try {
                    val r = JSONObject(line)
                    val e = r.getJSONObject("event")
                    val id = e.getString("id")
                    if (ids.add(id)) { log.add(Row(r.getLong("seq"), r.getLong("at"), id, e.toString())); seq = maxOf(seq, r.getLong("seq")) }
                } catch (_: Exception) { /* a line cut short by a power loss */ }
            }
        }
        trim()
        ss.reuseAddress = true
        ss.bind(InetSocketAddress(if (allAddresses) InetAddress.getByName("0.0.0.0") else InetAddress.getByName("127.0.0.1"), port), 50)
        thread(isDaemon = true, name = "relay") {
            try { while (true) { val s = ss.accept(); thread(isDaemon = true) { try { s.use { serve(it) } } catch (_: Exception) {} } } } catch (_: Exception) { /* stopped */ }
        }
    }

    fun stop() { try { ss.close() } catch (_: Exception) {} }

    @Synchronized private fun trim() {
        val cut = now() - RELAY_KEEP_MS
        if (log.isEmpty() || log[0].at >= cut) return
        log.removeAll { it.at < cut }
        ids.clear(); log.forEach { ids.add(it.id) }
        file?.writeText(log.joinToString("") { line(it) + "\n" })
    }
    private fun line(r: Row) = JSONObject().put("seq", r.seq).put("at", r.at).put("event", JSONObject(r.event)).toString()

    @Synchronized private fun push(body: String): Pair<Int, String> {
        val events: JSONArray = try { JSONObject(body).getJSONArray("events") } catch (_: Exception) { return Pair(400, """{"error":"events must be a list"}""") }
        trim()
        var added = 0
        for (i in 0 until events.length()) {
            val e = events.optJSONObject(i) ?: continue
            val id = e.optString("id", "")
            if (id.isEmpty() || e.optString("orderId", "").isEmpty() || e.optString("type", "").isEmpty() || !ids.add(id)) continue
            val r = Row(++seq, now(), id, e.toString())
            log.add(r); added++
            file?.appendText(line(r) + "\n")
        }
        return Pair(200, JSONObject().put("added", added).put("latestSeq", seq).toString())
    }

    @Synchronized private fun pull(after: Long): Pair<Int, String> {
        // A device that remembers a number this relay never reached (the relay's file was lost) starts again from the beginning.
        val from = if (after > seq) 0 else after
        val out = JSONArray()
        var n = 0
        for (r in log) { if (r.seq > from && n < 2000) { out.put(JSONObject().put("seq", r.seq).put("event", JSONObject(r.event))); n++ } }
        return Pair(200, JSONObject().put("events", out).put("latestSeq", seq).toString())
    }

    /** A till with no internet asks the hub to print a ticket it made itself. */
    private fun print(body: String): Pair<Int, String> {
        val j = try { JSONObject(body) } catch (_: Exception) { return Pair(400, """{"error":"bad_json"}""") }
        val host = j.optString("host", "")
        val port = j.optInt("port", 0)
        val payload = try { java.util.Base64.getDecoder().decode(j.optString("payloadBase64", "")) } catch (_: Exception) { ByteArray(0) }
        if (!PRINTER_HOST.matches(host) || port !in 1..65535 || payload.isEmpty()) return Pair(400, """{"error":"a printer on the shop's own network, a port and the ticket are needed"}""")
        return try {
            val ack: Boolean? = if (j.optBoolean("handshake", false)) sender.sendConfirmed(host, port, payload) else { sender.send(host, port, payload); null }
            Pair(200, JSONObject().put("ok", true).also { if (ack != null) it.put("acknowledged", ack) }.toString())
        } catch (e: Exception) {
            Pair(200, JSONObject().put("ok", false).put("error", e.message ?: e.javaClass.simpleName).also { if (e is AmbiguousDelivery) it.put("ambiguous", true); if (e is PrinterNotReady) it.put("needsPerson", true) }.toString())
        }
    }

    private fun serve(s: Socket) {
        s.soTimeout = 10_000
        val input = BufferedInputStream(s.getInputStream())
        fun readLine(): String { val sb = StringBuilder(); while (true) { val c = input.read(); if (c < 0 || c == '\n'.code) break; if (c != '\r'.code) sb.append(c.toChar()); if (sb.length > 8000) break }; return sb.toString() }
        val request = readLine().split(" ")
        if (request.size < 2) return
        var length = 0
        var given = ""
        while (true) {
            val h = readLine(); if (h.isEmpty()) break
            val k = h.substringBefore(":").trim().lowercase(); val v = h.substringAfter(":").trim()
            if (k == "content-length") length = v.toIntOrNull() ?: 0
            if (k == "x-relay-key") given = v
        }
        val method = request[0]
        val path = request[1].substringBefore("?")
        val query = request[1].substringAfter("?", "")
        val (status, reply) = when {
            method == "OPTIONS" -> Pair(204, "")
            length > MAX_BODY -> Pair(413, """{"error":"too_large"}""")
            method == "GET" && path == "/relay/hello" -> Pair(200, JSONObject().put("ok", true).put("relay", "rezein").put("name", name).toString())
            given != key -> Pair(401, """{"error":"wrong_key"}""")
            method == "GET" && path == "/relay/pull" -> pull(query.split("&").firstOrNull { it.startsWith("after=") }?.substringAfter("=")?.toLongOrNull() ?: 0)
            method == "POST" && path == "/relay/push" -> push(String(input.readNBytes(length), Charsets.UTF_8))
            method == "POST" && path == "/relay/print" -> print(String(input.readNBytes(length), Charsets.UTF_8))
            else -> Pair(404, """{"error":"not_found"}""")
        }
        val bytes = reply.toByteArray(Charsets.UTF_8)
        val head = "HTTP/1.1 $status X\r\ncontent-type: application/json\r\ncache-control: no-store\r\ncontent-length: ${bytes.size}\r\nconnection: close\r\n" +
            "access-control-allow-origin: *\r\naccess-control-allow-headers: content-type, x-relay-key\r\naccess-control-allow-methods: GET, POST, OPTIONS\r\naccess-control-allow-private-network: true\r\naccess-control-max-age: 600\r\n\r\n"
        s.getOutputStream().write(head.toByteArray(Charsets.US_ASCII) + bytes)
        s.getOutputStream().flush()
    }
}

private val PRINTER_HOST = Regex("""^(127\.0\.0\.1|localhost|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})$""")

/** An address on a shop's own network (or this device), never one on the internet: the only kind the POS page may reach through the app. */
private val LAN_URL = Regex("""^http://(127\.0\.0\.1|localhost|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}):\d{2,5}(/relay/[a-z]+(\?after=\d+)?)?$""")
fun isRelayUrl(url: String): Boolean = LAN_URL.matches(url)

/**
 * One call to a relay, over a plain socket (the app does not allow ordinary unencrypted web requests, and a relay on the shop's
 * network has no certificate). Returns the status and the body; status 0 when it could not be reached.
 */
fun relayCall(method: String, url: String, key: String, body: String, timeoutMs: Int = if (url.endsWith("/relay/print")) 70_000 else 3000): Pair<Int, String> {
    if (!isRelayUrl(url) || (method != "GET" && method != "POST")) return Pair(0, "")
    return try {
        val u = URI(url)
        Socket().use { s ->
            s.connect(InetSocketAddress(u.host, u.port), timeoutMs)
            s.soTimeout = timeoutMs
            val bytes = body.toByteArray(Charsets.UTF_8)
            val path = u.rawPath + (if (u.rawQuery != null) "?" + u.rawQuery else "")
            val head = "$method $path HTTP/1.1\r\nhost: ${u.host}:${u.port}\r\nx-relay-key: $key\r\nconnection: close\r\n" +
                (if (method == "POST") "content-type: application/json\r\ncontent-length: ${bytes.size}\r\n" else "") + "\r\n"
            s.getOutputStream().write(head.toByteArray(Charsets.US_ASCII) + (if (method == "POST") bytes else ByteArray(0)))
            s.getOutputStream().flush()
            val all = String(s.getInputStream().readBytes(), Charsets.UTF_8)
            val status = all.substringBefore("\r\n").split(" ").getOrNull(1)?.toIntOrNull() ?: 0
            Pair(status, all.substringAfter("\r\n\r\n", ""))
        }
    } catch (_: Exception) { Pair(0, "") }
}

/** This device's address on the shop's network (the first private IPv4 address it has), or null. */
fun lanAddress(): String? {
    try {
        for (ni in NetworkInterface.getNetworkInterfaces()) {
            if (!ni.isUp || ni.isLoopback) continue
            for (a in ni.inetAddresses) {
                val h = a.hostAddress ?: continue
                if (a.isSiteLocalAddress && !h.contains(":")) return h
            }
        }
    } catch (_: Exception) {}
    return null
}
