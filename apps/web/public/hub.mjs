#!/usr/bin/env node
/**
 * Rezein. One file, no installs: needs only Node 18 or newer.
 *
 *   node hub.mjs setup <shop-address> <enrollment-code> ["Kitchen tablet"]   (once, to link this device)
 *   node hub.mjs test <printer-ip> [port]                                    (send a test page straight to a printer)
 *   node hub.mjs run                                                         (the hub itself; this is the default)
 *   node hub.mjs status                                                      (is it linked, and can it reach the shop?)
 *
 * What it does: asks the shop's server for print jobs, writes each one to its printer's network port (9100),
 * and tells the server how it went. The server keeps every job, so if this device, the printer or the internet
 * is down for a while nothing is lost. If a job is sent but the connection breaks before the printer confirms,
 * the server marks it "print unconfirmed" for a person to check. It is never printed twice on its own.
 *
 * When a manager presses "Find printers" (or a printer goes missing), it also looks along the shop's network for printers and tells
 * the server what it found, each with its hardware address where the printer gives one.
 *
 * It is also the shop's relay for when the internet is down: a till hands its orders to it and the kitchen screen takes them
 * from it, over the shop's own network (port 8791). The shop's server stays the record; each device still sends its own orders
 * there once the internet is back. Orders handed to the relay are kept in a file beside the settings, so a restart loses nothing.
 */
import { createConnection } from "node:net";
import { createServer } from "node:http";
import { createSocket } from "node:dgram";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, hostname, networkInterfaces } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const VERSION = "0.1.0";
const CONFIG_FILE = process.env.HUB_CONFIG || join(homedir(), ".rezein-hub.json");
const stamp = () => new Date().toLocaleTimeString("en-GB");
const log = (...a) => console.log(`[${stamp()}]`, ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The connection was made and then broke, so the printer may already have the job. */
export class AmbiguousDelivery extends Error {
  ambiguous = true;
}

/** The printer answered, and cannot print until a person does something (cover open, no paper). Nothing was sent to it. */
export class PrinterNotReady extends Error {
  needsPerson = true;
}
/** "Are you ready?": DLE EOT 2 (cover, stopped for paper) and DLE EOT 4 (paper sensor). */
const ASK_READY = Buffer.from([0x10, 0x04, 0x02, 0x10, 0x04, 0x04]);
/** "Tell me when you get here": GS r 1 after the ticket; its answer means the printer has worked through the ticket. */
const ASK_DONE = Buffer.from([0x1d, 0x72, 0x01]);
const notReady = (offline, paper) => (offline & 0x04 ? "the printer's cover is open" : offline & 0x20 || (paper & 0x60) === 0x60 ? "the printer is out of paper" : null);

/**
 * Write bytes to a printer's raw port. With `handshake`, a ticket is printed only when the printer says so: the printer is first asked
 * whether it is ready, then sent the ticket and a status request it answers once it has worked through the ticket. Resolves
 * { acknowledged: true } on that answer, { acknowledged: false } when the printer took the ticket but never confirmed.
 */
export const sendRaw = (host, port, bytes, opts = {}) =>
  new Promise((resolve, reject) => {
    let connected = false;
    let settled = false;
    const ok = (v) => { if (!settled) { settled = true; resolve(v); } };
    const fail = (e) => { if (!settled) { settled = true; reject(e instanceof PrinterNotReady ? e : connected ? new AmbiguousDelivery(e.message) : e); } };
    const sock = createConnection({ host, port, timeout: 5000 });
    sock.once("timeout", () => sock.destroy(new Error(`timed out talking to ${host}:${port}`)));
    sock.once("error", fail);
    if (!opts.handshake) {
      sock.once("connect", () => { connected = true; sock.end(Buffer.from(bytes)); });
      sock.once("close", (hadError) => !hadError && ok());
      return;
    }
    const got = [];
    let phase = "ready";
    let timer;
    const print = (talks) => {
      phase = "printing";
      connected = true; // from here the printer may have the ticket
      got.length = 0;
      if (!talks) { sock.end(Buffer.from(bytes)); return; } // a printer that answers nothing cannot confirm anything
      sock.write(Buffer.concat([Buffer.from(bytes), ASK_DONE]));
      timer = setTimeout(() => { sock.destroy(); ok({ acknowledged: false }); }, opts.ackMs ?? Math.min(60_000, 15_000 + Math.floor(bytes.length / 2000) * 1000));
    };
    sock.once("connect", () => {
      sock.setTimeout(0);
      sock.write(ASK_READY);
      timer = setTimeout(() => print(false), 800);
    });
    sock.on("data", (d) => {
      got.push(...d);
      if (phase === "ready" && got.length >= 2) {
        clearTimeout(timer);
        const why = notReady(got[0], got[1]);
        if (why) { sock.destroy(); fail(new PrinterNotReady(why)); return; }
        print(true);
      } else if (phase === "printing" && got.length >= 1) {
        clearTimeout(timer);
        sock.end();
        ok({ acknowledged: true });
      }
    });
    // Hung up before the ticket was sent: nothing printed, safe to try again. After it: the ticket went, unconfirmed.
    sock.once("close", () => { clearTimeout(timer); if (phase === "ready") fail(new Error(`${host}:${port} closed the connection`)); else ok({ acknowledged: false }); });
  });

/** A short receipt that proves the printer, the network and the hub all work: initialise, text, feed, cut. */
export const testPage = () =>
  Buffer.concat([
    Buffer.from([0x1b, 0x40]),
    Buffer.from(`Rezein\nTest page ${new Date().toLocaleString("en-GB")}\nIf you can read this, printing works.\n\n\n\n`, "ascii"),
    Buffer.from([0x1d, 0x56, 0x42, 0x00]),
  ]);

/** Tell the server how a job went. A lost report leaves the job leased; the server then parks it as unconfirmed. */
async function report(baseUrl, token, jobId, outcome, error, ambiguous = false, extra = {}) {
  const body = outcome === "failed" ? JSON.stringify({ error: error ?? "unknown error", ...(ambiguous ? { ambiguous: true } : {}), ...(extra.needsPerson ? { needsPerson: true } : {}) })
    : extra.acknowledged !== undefined ? JSON.stringify({ acknowledged: extra.acknowledged }) : undefined;
  const headers = { "x-device-token": token, ...(body ? { "content-type": "application/json" } : {}) };
  let last = "";
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const res = await fetch(`${baseUrl}/api/print/jobs/${jobId}/${outcome}`, { method: "POST", headers, body });
      if (res.ok) return true;
      last = `HTTP ${res.status}`;
      if (res.status === 404) return true; // the server no longer has it leased: nothing to report
    } catch (err) {
      last = err instanceof Error ? err.message : String(err);
    }
    await sleep(300 * attempt);
  }
  log(`!! could not tell the server job ${jobId} was ${outcome} (${last}). It will show as "print unconfirmed" if it printed.`);
  return false;
}

/** Deliver one printer's jobs in order. After a failure the rest of that printer's jobs wait for the server's retry. */
async function deliver(baseUrl, token, jobs, send) {
  let delivered = 0;
  let failed = 0;
  let broken = false;
  for (const job of jobs) {
    if (broken) {
      await report(baseUrl, token, job.id, "failed", "an earlier job to this printer failed");
      failed++;
      continue;
    }
    try {
      // This hub reaches printers on the network. One plugged in by USB or paired by Bluetooth prints through the Android hub app it is attached to.
      if (job.printer.via && job.printer.via !== "network") throw new Error(`this hub reaches network printers only; a ${job.printer.via === "usb" ? "USB" : "Bluetooth"} printer prints through the hub app it is attached to`);
      const r = await send(job.printer.host, job.printer.port, Buffer.from(job.payloadBase64, "base64"), { handshake: job.handshake === true });
      const ack = r && job.handshake ? r.acknowledged : undefined;
      await report(baseUrl, token, job.id, "done", undefined, false, ack === undefined ? {} : { acknowledged: ack });
      delivered++;
      log(ack === false ? `!! ${job.docType} sent to ${job.printer.name}, but the printer did not confirm it. The till is asking the cashier.` : `printed ${job.docType} on ${job.printer.name}${ack ? " (confirmed by the printer)" : ""}`);
    } catch (err) {
      broken = true;
      const msg = err instanceof Error ? err.message : String(err);
      await report(baseUrl, token, job.id, "failed", msg, err instanceof AmbiguousDelivery, { needsPerson: err instanceof PrinterNotReady });
      failed++;
      log(`!! ${job.docType} for ${job.printer.name} (${job.printer.host}) failed: ${msg}`);
    }
  }
  return { delivered, failed };
}

/** One pass: claim jobs, send them (different printers at the same time), report. */
let looking = false;
export async function runOnce({ baseUrl, token, send = sendRaw, find = () => findPrinters(), lookPauseMs = 5000 }) {
  const res = await fetch(`${baseUrl}/api/print/claim`, { method: "POST", headers: { "content-type": "application/json", "x-device-token": token }, body: JSON.stringify({ limit: 25 }) });
  if (res.status === 401) throw Object.assign(new Error("Rezein is not linked (or was removed). Run setup again."), { removed: true });
  if (!res.ok) throw new Error(`the server answered ${res.status}`);
  const { jobs, find: wanted } = await res.json();
  // The shop asked this hub to look for printers. Looking takes a few seconds, so it runs beside the printing, one look at a time.
  if (wanted && !looking) {
    looking = true;
    void (async () => {
      try {
        const found = await find();
        await fetch(`${baseUrl}/api/print/found`, { method: "POST", headers: { "content-type": "application/json", "x-device-token": token }, body: JSON.stringify({ printers: found }) });
        log(found.length ? `Found ${found.length} printer(s): ${found.map((f) => f.name ?? f.host).join(", ")}` : "Looked for printers: none found");
      } catch (err) {
        log(`!! could not look for printers: ${err instanceof Error ? err.message : err}`);
      } finally {
        await sleep(lookPauseMs);
        looking = false;
      }
    })();
  }
  const byPrinter = new Map();
  for (const j of jobs) byPrinter.set(j.printer.id, [...(byPrinter.get(j.printer.id) ?? []), j]);
  const results = await Promise.all([...byPrinter.values()].map((group) => deliver(baseUrl, token, group, send)));
  return results.reduce((a, r) => ({ delivered: a.delivered + r.delivered, failed: a.failed + r.failed }), { delivered: 0, failed: 0 });
}


// ---- finding printers on the shop's network ---------------------------------------------------------------------------------
/** Every address beside ours (the same first three numbers) that takes a connection on the printers' raw port. */
export async function sweep(myIp, { port = 9100, timeoutMs = 400, from = 1, to = 254 } = {}) {
  const prefix = myIp.split(".").slice(0, 3).join(".");
  const hosts = [];
  for (let i = from; i <= to; i++) if (`${prefix}.${i}` !== myIp) hosts.push(`${prefix}.${i}`);
  const answers = await Promise.all(hosts.map((host) => new Promise((resolve) => {
    const s = createConnection({ host, port, timeout: timeoutMs });
    const end = (ok) => { s.destroy(); resolve(ok ? host : null); };
    s.once("connect", () => end(true)); s.once("timeout", () => end(false)); s.once("error", () => end(false));
  })));
  return answers.filter(Boolean);
}

// The little of SNMP (version 1, the "public" community printers answer by default) needed to ask a printer who it is.
const tlv = (tag, body) => Buffer.concat([Buffer.from(body.length < 128 ? [tag, body.length] : body.length < 256 ? [tag, 0x81, body.length] : [tag, 0x82, body.length >> 8, body.length & 0xff]), body]);
const small = (v) => tlv(0x02, Buffer.from([v]));
export function oidBytes(oid) {
  const out = [oid[0] * 40 + oid[1]];
  for (const n of oid.slice(2)) { const parts = [n & 0x7f]; for (let v = n >> 7; v > 0; v >>= 7) parts.unshift((v & 0x7f) | 0x80); out.push(...parts); }
  return Buffer.from(out);
}
export function parseOid(b) {
  if (!b.length) return [];
  const out = [Math.floor(b[0] / 40), b[0] % 40];
  let v = 0;
  for (const x of b.subarray(1)) { v = (v << 7) | (x & 0x7f); if (!(x & 0x80)) { out.push(v); v = 0; } }
  return out;
}
export const snmpRequest = (pdu, oid, id = 1) =>
  tlv(0x30, Buffer.concat([small(0), tlv(0x04, Buffer.from("public")), tlv(pdu, Buffer.concat([small(id & 0x7f), small(0), small(0), tlv(0x30, tlv(0x30, Buffer.concat([tlv(0x06, oidBytes(oid)), tlv(0x05, Buffer.alloc(0))])))]))]));
/** The first answer in a reply: { oid, tag, value }. Null when it is not an answer, is cut short, or says "no such thing". */
export function snmpParse(b) {
  const read = (at) => {
    if (at + 2 > b.length) return null;
    let len = b[at + 1], start = at + 2;
    if (len & 0x80) { const n = len & 0x7f; if (!n || n > 2 || start + n > b.length) return null; len = 0; for (let i = 0; i < n; i++) len = (len << 8) | b[start + i]; start += n; }
    return start + len > b.length ? null : { tag: b[at], start, len, end: start + len };
  };
  const msg = read(0); if (!msg || msg.tag !== 0x30) return null;
  const version = read(msg.start); const community = version && read(version.end); const pdu = community && read(community.end);
  if (!pdu || pdu.tag !== 0xa2) return null;
  const id = read(pdu.start); const status = id && read(id.end);
  if (!status || status.len !== 1 || b[status.start] !== 0) return null;
  const index = read(status.end); const list = index && read(index.end); const bind = list && read(list.start); const oid = bind && read(bind.start); const value = oid && read(oid.end);
  if (!value || oid.tag !== 0x06) return null;
  return { oid: parseOid(b.subarray(oid.start, oid.end)), tag: value.tag, value: b.subarray(value.start, value.end) };
}
const snmpAsk = (host, port, packet, timeoutMs) => new Promise((resolve) => {
  const s = createSocket("udp4");
  const end = (v) => { clearTimeout(timer); try { s.close(); } catch {} resolve(v); };
  const timer = setTimeout(() => end(null), timeoutMs);
  s.once("error", () => end(null));
  s.once("message", (m) => end(snmpParse(m)));
  s.send(packet, port, host, (err) => { if (err) end(null); });
});
const IF_PHYS_ADDRESS = [1, 3, 6, 1, 2, 1, 2, 2, 1, 6];
/** The hardware address of the printer's network port: the first real one in its list of ports ("00:11:22:AA:BB:CC"), or null. */
export async function snmpMac(host, { port = 161, timeoutMs = 700 } = {}) {
  let at = IF_PHYS_ADDRESS;
  for (let step = 0; step < 8; step++) {
    const a = await snmpAsk(host, port, snmpRequest(0xa1, at, step + 1), timeoutMs);
    if (!a || a.oid.length <= IF_PHYS_ADDRESS.length || !IF_PHYS_ADDRESS.every((n, i) => a.oid[i] === n)) return null;
    if (a.tag === 0x04 && a.value.length === 6 && a.value.some((x) => x !== 0)) return [...a.value].map((x) => x.toString(16).padStart(2, "0").toUpperCase()).join(":");
    at = a.oid;
  }
  return null;
}
/** What the printer calls itself: its model if it says, else its own name. */
export async function snmpName(host, { port = 161, timeoutMs = 700 } = {}) {
  for (const oid of [[1, 3, 6, 1, 2, 1, 25, 3, 2, 1, 3, 1], [1, 3, 6, 1, 2, 1, 1, 5, 0], [1, 3, 6, 1, 2, 1, 1, 1, 0]]) {
    const a = await snmpAsk(host, port, snmpRequest(0xa0, oid), timeoutMs);
    if (!a) return null; // says nothing at all: no point asking twice more
    const text = a.tag === 0x04 ? a.value.toString("utf8").replace(/[^\x20-\x7e]/g, "").trim().slice(0, 60) : "";
    if (text) return text;
  }
  return null;
}
/** Printers on the shop's network, each with its hardware address and name where it gives them. (USB and Bluetooth printers are the Android hub app's.) */
export async function findPrinters({ myIp = lanAddress(), port = 9100, snmpPort = 161, sweepOpts = {} } = {}) {
  if (!myIp) return [];
  const hosts = await sweep(myIp, { port, ...sweepOpts });
  return Promise.all(hosts.map(async (host) => {
    const mac = await snmpMac(host, { port: snmpPort }).catch(() => null);
    const name = await snmpName(host, { port: snmpPort }).catch(() => null);
    return { kind: "network", host, port, ...(mac ? { mac } : {}), ...(name ? { name } : {}) };
  }));
}

// ---- the relay: orders between the shop's own devices when the internet is down ---------------------------------------------
export const RELAY_PORT = 8791;
/** Orders older than this are dropped from the relay: by then every device has long since reached the shop's server. */
const RELAY_KEEP_MS = 48 * 3600 * 1000;
const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type, x-relay-key", "access-control-allow-methods": "GET, POST, OPTIONS", "access-control-allow-private-network": "true", "access-control-max-age": "600" };

/**
 * Start the relay. `key` is the outlet's relay key (from the shop's server); a call without it is refused. `file` keeps what was handed
 * in. Returns the server, its port and close().
 *   GET  /relay/hello            is it there (no key needed; says nothing about the shop)
 *   POST /relay/push  {events}   hand in order events; each is kept once (by its id)
 *   GET  /relay/pull?after=N     events handed in after number N, by any device
 *   POST /relay/print {host, port, payloadBase64, handshake}
 *                                print a ticket a till made itself because the shop's server cannot be reached. Only to a printer on the
 *                                shop's own network. Answers { ok, acknowledged } or { ok: false, error, ambiguous, needsPerson }.
 */
const PRINTER_HOST = /^(127\.0\.0\.1|localhost|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})$/;
export async function startRelay({ port = RELAY_PORT, host = "0.0.0.0", key, file = null, name = "Hub", now = () => Date.now(), send = sendRaw }) {
  if (!key) throw new Error("the relay needs the outlet's key");
  /** @type {Array<{seq:number, at:number, event:any}>} */
  let log = [];
  const ids = new Set();
  let seq = 0;
  if (file && existsSync(file)) {
    for (const line of readFileSync(file, "utf8").split("\n")) {
      if (!line) continue;
      try { const r = JSON.parse(line); if (r?.event?.id && !ids.has(r.event.id)) { ids.add(r.event.id); log.push(r); seq = Math.max(seq, r.seq); } } catch { /* a line cut short by a power loss */ }
    }
  }
  const trim = () => {
    const cut = now() - RELAY_KEEP_MS;
    if (!log.length || log[0].at >= cut) return;
    log = log.filter((r) => r.at >= cut);
    ids.clear(); for (const r of log) ids.add(r.event.id);
    if (file) writeFileSync(file, log.map((r) => JSON.stringify(r)).join("\n") + (log.length ? "\n" : ""), { mode: 0o600 });
  };
  trim();
  const send_ = (res, status, body) => { res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", ...CORS }); res.end(JSON.stringify(body)); };
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://relay");
    if (req.method === "OPTIONS") { res.writeHead(204, CORS); return res.end(); }
    if (req.method === "GET" && url.pathname === "/relay/hello") return send_(res, 200, { ok: true, relay: "rezein", name, version: VERSION });
    if (req.headers["x-relay-key"] !== key) return send_(res, 401, { error: "wrong_key" });
    if (req.method === "GET" && url.pathname === "/relay/pull") {
      const after = Number(url.searchParams.get("after")) || 0;
      // A device that remembers a number this relay never reached (the relay's file was lost) starts again from the beginning.
      const from = after > seq ? 0 : after;
      return send_(res, 200, { events: log.filter((r) => r.seq > from).slice(0, 2000).map((r) => ({ seq: r.seq, event: r.event })), latestSeq: seq });
    }
    if (req.method === "POST" && url.pathname === "/relay/print") {
      const chunks = []; let size = 0;
      req.on("data", (c) => { size += c.length; if (size > 4_000_000) req.destroy(); else chunks.push(c); });
      req.on("end", async () => {
        let j;
        try { j = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { return send_(res, 400, { error: "bad_json" }); }
        const p = Number(j?.port);
        if (typeof j?.host !== "string" || !PRINTER_HOST.test(j.host) || !Number.isInteger(p) || p < 1 || p > 65535 || typeof j.payloadBase64 !== "string") return send_(res, 400, { error: "a printer on the shop's own network, a port and the ticket are needed" });
        try {
          const r = await send(j.host, p, Buffer.from(j.payloadBase64, "base64"), { handshake: j.handshake === true });
          send_(res, 200, { ok: true, ...(r && j.handshake === true ? { acknowledged: r.acknowledged } : {}) });
        } catch (err) {
          send_(res, 200, { ok: false, error: err instanceof Error ? err.message : String(err), ...(err instanceof AmbiguousDelivery ? { ambiguous: true } : {}), ...(err instanceof PrinterNotReady ? { needsPerson: true } : {}) });
        }
      });
      return;
    }
    if (req.method === "POST" && url.pathname === "/relay/push") {
      const chunks = []; let size = 0;
      req.on("data", (c) => { size += c.length; if (size > 4_000_000) req.destroy(); else chunks.push(c); });
      req.on("end", () => {
        let events;
        try { events = JSON.parse(Buffer.concat(chunks).toString("utf8")).events; } catch { return send_(res, 400, { error: "bad_json" }); }
        if (!Array.isArray(events)) return send_(res, 400, { error: "events must be a list" });
        trim();
        let added = 0;
        for (const e of events) {
          if (!e || typeof e.id !== "string" || typeof e.orderId !== "string" || typeof e.type !== "string" || ids.has(e.id)) continue;
          const r = { seq: ++seq, at: now(), event: e };
          ids.add(e.id); log.push(r); added++;
          if (file) appendFileSync(file, JSON.stringify(r) + "\n", { mode: 0o600 });
        }
        send_(res, 200, { added, latestSeq: seq });
      });
      return;
    }
    send_(res, 404, { error: "not_found" });
  });
  await new Promise((ok, bad) => { server.once("error", bad); server.listen(port, host, ok); });
  return { server, port: server.address().port, close: () => new Promise((ok) => server.close(() => ok())) };
}

/** This device's address on the shop's network (the first private IPv4 address it has). */
export function lanAddress() {
  for (const list of Object.values(networkInterfaces())) for (const a of list ?? []) {
    if (a.family === "IPv4" && !a.internal && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address)) return a.address;
  }
  return null;
}

/** Tell the shop's server where the relay is; the answer is the outlet's key. */
export async function announceRelay({ baseUrl, token, lanUrl }) {
  const res = await fetch(`${baseUrl}/api/hub/relay`, { method: "POST", headers: { "content-type": "application/json", "x-device-token": token }, body: JSON.stringify({ lanUrl }) });
  if (!res.ok) throw new Error(`the server answered ${res.status}`);
  return (await res.json()).key;
}

const readConfig = () => (existsSync(CONFIG_FILE) ? JSON.parse(readFileSync(CONFIG_FILE, "utf8")) : null);

async function setup([address, code, ...nameParts]) {
  if (!address || !code) return console.error('Usage: node hub.mjs setup <shop-address> <enrollment-code> ["Kitchen tablet"]');
  const baseUrl = address.replace(/\/+$/, "").replace(/^(?!https?:\/\/)/, "https://");
  const name = nameParts.join(" ") || `Hub ${hostname()}`;
  const res = await fetch(`${baseUrl}/api/devices/enroll`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: code.trim(), name }) }).catch((e) => ({ ok: false, status: 0, error: e }));
  if (!res.ok) {
    const why = res.status === 401 ? "the code is wrong, used already, or expired (they last a short time: ask for a new one)" : res.status === 429 ? "too many tries; wait a few minutes" : res.status === 0 ? `could not reach ${baseUrl}` : `the server answered ${res.status}`;
    return console.error(`Setup failed: ${why}.`);
  }
  const { token, deviceId } = await res.json();
  writeFileSync(CONFIG_FILE, JSON.stringify({ baseUrl, token, deviceId, name }, null, 2), { mode: 0o600 });
  console.log(`Linked as "${name}". Saved to ${CONFIG_FILE}.\nNow start it with:  node hub.mjs run`);
}

async function status() {
  const c = readConfig();
  if (!c) return console.log("Not linked yet. Run:  node hub.mjs setup <shop-address> <enrollment-code>");
  console.log(`Linked as "${c.name}" to ${c.baseUrl}`);
  try {
    const r = await fetch(`${c.baseUrl}/api/health`);
    console.log(r.ok ? "The shop's server is reachable." : `The shop's server answered ${r.status}.`);
  } catch (e) {
    console.log(`Cannot reach the shop's server: ${e.message}`);
  }
}

async function test([host, port]) {
  if (!host) return console.error("Usage: node hub.mjs test <printer-ip> [port]");
  try {
    await sendRaw(host, Number(port) || 9100, testPage());
    console.log(`Sent a test page to ${host}. Check the printer: paper should come out and cut.`);
  } catch (e) {
    console.error(`Could not print to ${host}: ${e.message}\nCheck the printer is on, on the same network as this device, and that the IP address is right.`);
  }
}

async function run() {
  const c = readConfig();
  if (!c) return console.error("Not linked yet. Run:  node hub.mjs setup <shop-address> <enrollment-code>");
  process.on("uncaughtException", (e) => { console.error("crashed:", e); process.exit(1); }); // the restart script brings it back
  process.on("unhandledRejection", (e) => { console.error("crashed:", e); process.exit(1); });
  log(`Rezein ${VERSION} running as "${c.name}" for ${c.baseUrl}. Leave this open.`);
  // The relay for the shop's own devices. Its key comes from the shop's server and is kept, so the relay also starts with no internet.
  let relay = null;
  let announced = 0;
  const relayUp = async () => {
    const ip = lanAddress();
    if (ip && Date.now() - announced > 60_000) {
      try {
        const key = await announceRelay({ baseUrl: c.baseUrl, token: c.token, lanUrl: `http://${ip}:${RELAY_PORT}` });
        announced = Date.now();
        if (key !== c.relayKey) { c.relayKey = key; writeFileSync(CONFIG_FILE, JSON.stringify(c, null, 2), { mode: 0o600 }); if (relay) { await relay.close(); relay = null; } }
      } catch { /* no internet: the key kept from last time is used */ }
    }
    if (!relay && c.relayKey) {
      try { relay = await startRelay({ key: c.relayKey, file: `${CONFIG_FILE}.relay`, name: c.name }); log(`relay for the shop's devices on port ${relay.port}`); }
      catch (e) { log(`!! the relay could not start: ${e.message}`); }
    }
  };
  let online = null;
  let wait = 0;
  for (;;) {
    await relayUp();
    try {
      const r = await runOnce({ baseUrl: c.baseUrl, token: c.token });
      if (online !== true) log("connected to the shop");
      online = true;
      wait = 0;
      if (r.failed) await sleep(3000); // the server retries failed jobs on its own schedule; do not hammer the printer
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (online !== false) log(`!! cannot reach the shop: ${msg}. Will keep trying; nothing is lost.`);
      online = false;
      wait = err?.removed ? 60_000 : Math.min(wait ? wait * 2 : 2000, 30_000);
      await sleep(wait);
      continue;
    }
    await sleep(2000);
  }
}

const [cmd = "run", ...rest] = process.argv.slice(2);
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const table = { setup, test, status, run };
  if (!table[cmd]) console.error("Commands: setup, test, run, status");
  else await table[cmd](rest);
}
