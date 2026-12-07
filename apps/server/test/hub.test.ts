import { createServer, type Server } from "node:net";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PRESETS } from "@pos/core";
import { buildApp } from "../src/app.js";
import { createStaff } from "../src/auth.js";
import { PgCatalogStore } from "../src/catalog.js";
import { seedCatalog } from "../src/catalogSeed.js";
import { createEnrollmentCode, enroll } from "../src/devices.js";
import { PgEventStore } from "../src/pgStore.js";
import { PrintStore } from "../src/print.js";
import { startTestDb } from "./pg.js";
import type { Db } from "../src/db/pool.js";

/** The hub is one standalone file the shop tablet downloads; it is tested exactly as shipped. */
const hubFile = fileURLToPath(new URL("../../web/public/hub.mjs", import.meta.url));
const hubMod: any = await import(/* @vite-ignore */ hubFile);

let db: Db;
let stop: () => Promise<void>;
let app: Awaited<ReturnType<typeof buildApp>>;
let base = "";
let till = { token: "", id: "" };
let hub = { token: "", id: "" };
let mgr = "";
const listeners: Server[] = [];

async function call(url: string, o: { method?: string; body?: object; device?: string; staff?: string } = {}) {
  const res = await fetch(base + url, {
    method: o.method ?? (o.body ? "POST" : "GET"),
    headers: { ...(o.body ? { "content-type": "application/json" } : {}), ...(o.device ? { "x-device-token": o.device } : {}), ...(o.staff ? { authorization: `Bearer ${o.staff}` } : {}) },
    body: o.body ? JSON.stringify(o.body) : undefined,
  });
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, json };
}
const newDevice = async (name: string) => {
  const c = await createEnrollmentCode(db, { merchantId: "bp", outletId: "EV", createdBy: null });
  const e = (await enroll(db, "bp", c.code, name))!;
  return { token: e.token, id: e.device.id };
};
/**
 * A pretend printer: a TCP port that remembers what it was sent. Like a real receipt printer it answers status requests: "are you
 * ready" (DLE EOT 2 and 4) at once, and "tell me when you get here" (GS r 1) after the ticket. `mode` makes it an old printer that
 * answers nothing ("silent"), one with no paper ("nopaper"), or one that is ready but never confirms the ticket ("noack").
 */
async function fakePrinter(mode: "ok" | "silent" | "nopaper" | "noack" = "ok") {
  const got: Buffer[] = [];
  const srv = createServer((s) => s.on("data", (d) => {
    got.push(d);
    if (mode === "silent") return;
    if (d.includes(Buffer.from([0x10, 0x04, 0x02]))) s.write(Buffer.from([mode === "nopaper" ? 0x32 : 0x12, mode === "nopaper" ? 0x72 : 0x12]));
    if (mode !== "noack" && d.includes(Buffer.from([0x1d, 0x72, 0x01]))) s.write(Buffer.from([0x00]));
  }));
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  listeners.push(srv);
  return { port: (srv.address() as { port: number }).port, text: () => Buffer.concat(got).toString("latin1"), srv };
}
const addPrinter = (id: string, port: number) => call(`/api/printers/${id}`, { method: "PUT", body: { name: id, language: "escpos", roles: ["receipt"], connection: { host: "127.0.0.1", port } }, staff: mgr, device: till.token });
const testPrint = (id: string) => call(`/api/printers/${id}/test`, { method: "POST", body: {}, staff: mgr, device: till.token });
const run = () => hubMod.runOnce({ baseUrl: base, token: hub.token });
const lastJob = async (printerId: string) => (await db.query("SELECT status, last_error, acknowledged_at FROM print_jobs WHERE merchant_id='bp' AND printer_id=$1 ORDER BY created_at DESC LIMIT 1", [printerId])).rows[0];
const inbox = async () => (await call("/api/print/inbox", { staff: mgr, device: till.token })).json.alerts as Array<{ id: string; detail: string; state: string; printerId: string }>;

beforeAll(async () => {
  ({ db, stop } = await startTestDb());
  const cat = new PgCatalogStore(db, "bp");
  await cat.ensureSeeded(seedCatalog());
  app = await buildApp({ config: PRESETS.fastServe("bp", "Bailey & Patch", "EV"), db, logger: false, store: new PgEventStore(db, "bp", "EV"), catalog: cat, catalogAdmin: cat, print: new PrintStore(db, "bp") });
  await app.listen({ port: 0, host: "127.0.0.1" });
  base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
  till = await newDevice("Till");
  hub = await newDevice("Tablet hub");
  await createStaff(db, { merchantId: "bp", code: "MGR", name: "Max", role: "manager", pin: "222222" });
  mgr = (await call("/api/auth/login", { body: { code: "MGR", pin: "222222" }, device: till.token })).json.token;
  await db.query("UPDATE printers SET active=false");
}, 120_000);
afterAll(async () => {
  for (const s of listeners) s.close();
  await app?.close();
  await stop?.();
});

describe("the print hub (hub.mjs, as shipped)", () => {
  it("fetches a job, writes it to the printer's network port, and the server records it as printed", async () => {
    const p = await fakePrinter();
    await addPrinter("hub-a", p.port);
    await testPrint("hub-a");
    const r = await run();
    expect(r).toEqual({ delivered: 1, failed: 0 });
    expect(p.text()).toContain("PRINTER TEST");
    const jobs = (await call("/api/print/jobs?status=done", { staff: mgr, device: till.token })).json.jobs;
    expect(jobs.some((j: any) => j.printer_id === "hub-a")).toBe(true);
    expect(await run()).toEqual({ delivered: 0, failed: 0 }); // nothing is printed twice
    // and the shop can see the hub is alive
    const dev = (await call("/api/devices", { staff: mgr, device: till.token })).json.devices.find((d: any) => d.id === hub.id);
    expect(Date.now() - new Date(dev.last_print_poll_at).getTime()).toBeLessThan(20_000);
    expect((await call("/api/devices", { staff: mgr, device: till.token })).json.devices.find((d: any) => d.id === till.id).last_print_poll_at).toBeNull();
  });

  it("sends each printer its own jobs when several are waiting", async () => {
    const a = await fakePrinter();
    const b = await fakePrinter();
    await addPrinter("hub-b1", a.port);
    await addPrinter("hub-b2", b.port);
    await testPrint("hub-b1");
    await testPrint("hub-b2");
    expect(await run()).toEqual({ delivered: 2, failed: 0 });
    expect(a.text()).toContain("PRINTER TEST");
    expect(b.text()).toContain("PRINTER TEST");
  });

  it("a printer that is off loses nothing: the job fails, is queued for retry, and prints once the printer is back", async () => {
    const p = await fakePrinter();
    const port = p.port;
    await new Promise<void>((r) => p.srv.close(() => r())); // switched off
    await addPrinter("hub-off", port);
    await testPrint("hub-off");
    const first = await run();
    expect(first.failed).toBe(1);
    expect(first.delivered).toBe(0);
    const job = (await call("/api/print/jobs", { staff: mgr, device: till.token })).json.jobs.find((j: any) => j.printer_id === "hub-off");
    expect(["queued", "failed"]).toContain(job.status);
    expect(job.last_error).toBeTruthy();
    // switched back on, and the retry time reached
    const back = createServer();
    const got: Buffer[] = [];
    back.on("connection", (s) => s.on("data", (d) => got.push(d)));
    await new Promise<void>((r) => back.listen(port, "127.0.0.1", r));
    listeners.push(back);
    await db.query("UPDATE print_jobs SET next_attempt_at=now() - interval '1 second' WHERE printer_id='hub-off' AND status='queued'");
    expect((await run()).delivered).toBe(1);
    expect(Buffer.concat(got).toString("latin1")).toContain("PRINTER TEST");
  });

  it("tells each order how its tickets stand: printed, waiting, not printed or to be checked", async () => {
    const add = (order: string, status: string, doc = "kitchen", when = "now()") =>
      db.query("INSERT INTO print_jobs (merchant_id, outlet_id, printer_id, doc_type, order_id, dedupe_key, payload, status, last_error, created_at) VALUES ('bp','EV','hub-a',$1,$2,$3,'\\x00',$4,$5," + when + ")", [doc, order, `${order}:${doc}:${status}:${Math.random()}`, status, status === "failed" || status === "unconfirmed" ? "cannot reach printer" : null]);
    await add("st-done", "done");
    await add("st-wait", "queued");
    await add("st-fail", "failed");
    await add("st-unc", "unconfirmed");
    // A ticket that failed and was then reprinted fine counts as printed.
    await add("st-fixed", "failed", "kitchen", "now() - interval '1 minute'");
    await add("st-fixed", "done");
    // Any ticket failing makes the order need attention, even if its receipt printed.
    await add("st-mixed", "done", "receipt");
    await add("st-mixed", "failed", "kitchen");
    const r = await call("/api/print/order-status?ids=st-done,st-wait,st-fail,st-unc,st-fixed,st-mixed,st-none", { staff: mgr, device: till.token });
    expect(r.status).toBe(200);
    const st = r.json.statuses;
    expect(st["st-done"].state).toBe("printed");
    expect(st["st-wait"].state).toBe("waiting");
    expect(st["st-fail"]).toMatchObject({ state: "failed", error: "cannot reach printer" });
    expect(st["st-unc"].state).toBe("unconfirmed");
    expect(st["st-fixed"].state).toBe("printed");
    expect(st["st-mixed"].state).toBe("failed");
    expect(st["st-none"]).toBeUndefined();
    expect((await call("/api/print/order-status?ids=st-done", { device: till.token })).status).toBe(401);
  });

  it("accepts the 'done' report from Android, which labels an empty POST as a form", async () => {
    const p = await fakePrinter();
    await addPrinter("hub-form", p.port);
    await testPrint("hub-form");
    const claimed = (await call("/api/print/claim", { body: { limit: 25 }, device: hub.token })).json.jobs as Array<{ id: string; printer: { id: string } }>;
    const mine = claimed.find((j) => j.printer.id === "hub-form")!;
    expect(mine).toBeTruthy();
    // Exactly what the Android app sent: a POST with a form content type and nothing in it.
    const res = await fetch(`${base}/api/print/jobs/${mine.id}/done`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", "x-device-token": hub.token } });
    expect(res.status).toBe(200);
    const jobs = (await call("/api/print/jobs?status=done", { staff: mgr, device: till.token })).json.jobs as Array<{ id: string }>;
    expect(jobs.some((j) => j.id === mine.id)).toBe(true);
    for (const j of claimed.filter((x) => x.id !== mine.id)) await call(`/api/print/jobs/${j.id}/done`, { method: "POST", body: {}, device: hub.token });
  });

  it("says plainly when it has been removed from the shop's devices", async () => {
    await expect(hubMod.runOnce({ baseUrl: base, token: "not-a-real-token" })).rejects.toMatchObject({ removed: true });
  });

  it("the test page is real ESC/POS: initialise, readable text, then a paper cut", () => {
    const bytes: Buffer = hubMod.testPage();
    expect([...bytes.subarray(0, 2)]).toEqual([0x1b, 0x40]);
    expect(bytes.toString("latin1")).toContain("If you can read this, printing works.");
    expect([...bytes.subarray(bytes.length - 4)]).toEqual([0x1d, 0x56, 0x42, 0x00]);
  });

  it("is a file with no dependencies, so the tablet needs nothing installed but Node", async () => {
    const { readFileSync } = await import("node:fs");
    const imports = [...readFileSync(hubFile, "utf8").matchAll(/^import .* from "([^"]+)";$/gm)].map((m) => m[1]);
    expect(imports.length).toBeGreaterThan(0);
    expect(imports.every((i) => i!.startsWith("node:"))).toBe(true);
  });
});

describe("handshake: a ticket is printed only when the printer says so (TengSern, 1 Dec 2026)", () => {
  it("a printer that confirms: the ticket is closed, with the time the printer confirmed it", async () => {
    const p = await fakePrinter("ok");
    await addPrinter("hs-ok", p.port);
    await testPrint("hs-ok");
    expect(await run()).toEqual({ delivered: 1, failed: 0 });
    const j = await lastJob("hs-ok");
    expect(j.status).toBe("done");
    expect(j.acknowledged_at).toBeTruthy();
    expect(p.text()).toContain("PRINTER TEST");
    expect((await inbox()).filter((a) => a.printerId === "hs-ok")).toHaveLength(0);
  });

  it("a printer that is ready but never confirms the ticket: unconfirmed, and the cashier is asked", async () => {
    const p = await fakePrinter("noack");
    await addPrinter("hs-noack", p.port);
    await testPrint("hs-noack");
    await hubMod.runOnce({ baseUrl: base, token: hub.token, send: (h: string, pt: number, b: Buffer, o: object) => hubMod.sendRaw(h, pt, b, { ...o, ackMs: 400 }) });
    const j = await lastJob("hs-noack");
    expect(j.status).toBe("unconfirmed");
    expect(j.acknowledged_at).toBeNull();
    expect(p.text()).toContain("PRINTER TEST"); // it was sent
    const mine = (await inbox()).filter((a) => a.printerId === "hs-noack");
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ state: "unconfirmed" });
    expect(mine[0]!.detail).toContain("did not confirm it printed");
    // It is not sent again by itself.
    await db.query("UPDATE print_jobs SET next_attempt_at = now()");
    expect(await run()).toEqual({ delivered: 0, failed: 0 });
  });

  it("an old printer that answers nothing cannot confirm: unconfirmed, unless the shop says this printer does not do handshakes", async () => {
    const p = await fakePrinter("silent");
    await addPrinter("hs-old", p.port);
    await testPrint("hs-old");
    await run();
    expect((await lastJob("hs-old")).status).toBe("unconfirmed");
    expect((await call("/api/printers/hs-old", { method: "PUT", body: { name: "hs-old", language: "escpos", roles: ["receipt"], connection: { host: "127.0.0.1", port: p.port }, handshake: false }, staff: mgr, device: till.token })).status).toBe(200);
    await testPrint("hs-old");
    expect(await run()).toEqual({ delivered: 1, failed: 0 });
    expect(await lastJob("hs-old")).toMatchObject({ status: "done", acknowledged_at: null });
  });

  it("no paper: nothing is sent, and the cashier is asked at once, without the quiet retries", async () => {
    const p = await fakePrinter("nopaper");
    await addPrinter("hs-paper", p.port);
    await testPrint("hs-paper");
    expect(await run()).toEqual({ delivered: 0, failed: 1 });
    const j = await lastJob("hs-paper");
    expect(j.status).toBe("failed");
    expect(j.last_error).toBe("the printer is out of paper");
    expect(p.text()).not.toContain("PRINTER TEST");
    expect((await inbox()).find((a) => a.printerId === "hs-paper")!.detail).toContain("the printer is out of paper");
  });
});

describe("the hub's relay for the shop's own devices (developer package B-3)", () => {
  const ev = (id: string, orderId = "o1") => ({ id, orderId, type: "ItemAdded", deviceId: "till", ts: 1, seq: 1 });
  const relayCall = async (port: number, path: string, o: { key?: string; body?: object } = {}) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, { method: o.body ? "POST" : "GET", headers: { ...(o.key ? { "x-relay-key": o.key } : {}), ...(o.body ? { "content-type": "application/json" } : {}) }, body: o.body ? JSON.stringify(o.body) : undefined });
    return { status: res.status, json: (await res.json().catch(() => null)) as any, headers: res.headers };
  };

  it("the hub tells the server where its relay is, and the outlet's devices learn the address and one shared key", async () => {
    expect((await call("/api/hub/relay", { device: till.token })).json).toEqual({ url: null });
    expect((await call("/api/hub/relay", { body: { lanUrl: "https://evil.example.com:443" }, device: hub.token })).status).toBe(400);
    const key = await hubMod.announceRelay({ baseUrl: base, token: hub.token, lanUrl: "http://192.168.1.20:8791" });
    expect(key.length).toBeGreaterThan(20);
    expect(await hubMod.announceRelay({ baseUrl: base, token: hub.token, lanUrl: "http://192.168.1.20:8791" })).toBe(key); // the same key every time
    expect((await call("/api/hub/relay", { device: till.token })).json).toMatchObject({ url: "http://192.168.1.20:8791", key, hubName: "Tablet hub" });
    expect((await call("/api/hub/relay")).status).toBe(401); // not for a device that is not enrolled
  });

  it("keeps each order event once, hands them to any device with the key, refuses one without, and survives a restart", async () => {
    const { mkdtempSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const file = join(mkdtempSync(join(tmpdir(), "relay-")), "relay.log");
    let clock = 1_000_000;
    let relay = await hubMod.startRelay({ port: 0, host: "127.0.0.1", key: "k1", file, now: () => clock });
    expect((await relayCall(relay.port, "/relay/hello")).json).toMatchObject({ ok: true, relay: "rezein" });
    expect((await relayCall(relay.port, "/relay/pull?after=0")).status).toBe(401);
    expect((await relayCall(relay.port, "/relay/push", { key: "wrong", body: { events: [ev("a")] } })).status).toBe(401);
    expect((await relayCall(relay.port, "/relay/push", { key: "k1", body: { events: [ev("a"), ev("b"), { nonsense: true }] } })).json).toEqual({ added: 2, latestSeq: 2 });
    expect((await relayCall(relay.port, "/relay/push", { key: "k1", body: { events: [ev("b"), ev("c")] } })).json).toEqual({ added: 1, latestSeq: 3 });
    const all = await relayCall(relay.port, "/relay/pull?after=0", { key: "k1" });
    expect(all.json.events.map((x: any) => x.event.id)).toEqual(["a", "b", "c"]);
    expect(all.headers.get("access-control-allow-origin")).toBe("*");
    expect((await relayCall(relay.port, "/relay/pull?after=2", { key: "k1" })).json.events.map((x: any) => x.event.id)).toEqual(["c"]);
    // The hub restarts: what was handed in is still there, and numbering carries on.
    await relay.close();
    relay = await hubMod.startRelay({ port: 0, host: "127.0.0.1", key: "k1", file, now: () => clock });
    expect((await relayCall(relay.port, "/relay/pull?after=1", { key: "k1" })).json.events.map((x: any) => x.event.id)).toEqual(["b", "c"]);
    expect((await relayCall(relay.port, "/relay/push", { key: "k1", body: { events: [ev("a"), ev("d")] } })).json).toEqual({ added: 1, latestSeq: 4 });
    // A device that remembers a number from a relay whose file was lost starts again from the beginning.
    expect((await relayCall(relay.port, "/relay/pull?after=99", { key: "k1" })).json.events).toHaveLength(4);
    // Two days on, the old events are gone.
    clock += 49 * 3600 * 1000;
    expect((await relayCall(relay.port, "/relay/push", { key: "k1", body: { events: [ev("e")] } })).json).toEqual({ added: 1, latestSeq: 5 });
    expect((await relayCall(relay.port, "/relay/pull?after=0", { key: "k1" })).json.events.map((x: any) => x.event.id)).toEqual(["e"]);
    await relay.close();
  });
});

describe("printing with no internet: the till makes the ticket, the hub prints it, the server prints nothing twice (B-3)", () => {
  it("the hub prints a ticket handed to its relay, with the handshake, and only on the shop's own network", async () => {
    const p = await fakePrinter("ok");
    const relay = await hubMod.startRelay({ port: 0, host: "127.0.0.1", key: "k1" });
    const ask = async (body: object, key = "k1") => { const r = await fetch(`http://127.0.0.1:${relay.port}/relay/print`, { method: "POST", headers: { "content-type": "application/json", "x-relay-key": key }, body: JSON.stringify(body) }); return { status: r.status, json: (await r.json()) as any }; };
    const ticket = Buffer.from("KITCHEN TICKET A009\n").toString("base64");
    expect((await ask({ host: "127.0.0.1", port: p.port, payloadBase64: ticket, handshake: true }, "wrong")).status).toBe(401);
    expect((await ask({ host: "8.8.8.8", port: 9100, payloadBase64: ticket })).status).toBe(400); // never a printer on the internet
    expect((await ask({ host: "127.0.0.1", port: p.port, payloadBase64: ticket, handshake: true })).json).toEqual({ ok: true, acknowledged: true });
    expect(p.text()).toContain("KITCHEN TICKET A009");
    const empty = await fakePrinter("nopaper");
    expect((await ask({ host: "127.0.0.1", port: empty.port, payloadBase64: ticket, handshake: true })).json).toEqual({ ok: false, error: "the printer is out of paper", needsPerson: true });
    const off = await fakePrinter("ok"); const offPort = off.port; await new Promise((r) => off.srv.close(r));
    expect((await ask({ host: "127.0.0.1", port: offPort, payloadBase64: ticket, handshake: true })).json).toMatchObject({ ok: false });
    await relay.close();
  });

  it("what a till printed by itself comes with its orders, and the server then queues neither the kitchen ticket nor the receipt again", async () => {
    await db.query("UPDATE printers SET active=false");
    const p = await fakePrinter("ok");
    expect((await call("/api/printers/off-both", { method: "PUT", body: { name: "Counter printer", language: "escpos", roles: ["receipt", "kitchen"], connection: { host: "127.0.0.1", port: p.port } }, staff: mgr, device: till.token })).status).toBe(200);
    // The till learns its printers while online.
    const local = (await call("/api/print/local", { staff: mgr, device: till.token })).json;
    expect(local.printers).toMatchObject([{ id: "off-both", host: "127.0.0.1", port: p.port, roles: ["receipt", "kitchen"], handshake: true }]);
    expect(local.ctx.merchantName).toBe("Bailey & Patch");
    const order = (n: number, printed?: object[]) => {
      const orderId = `off-${n}-${Date.now()}`;
      const mk = (i: number, extra: object) => ({ id: `${orderId}-${i}`, orderId, deviceId: till.id, ts: Date.now(), seq: 9000 + n * 10 + i, ...extra });
      const events = [mk(1, { type: "OrderOpened", fulfilment: "takeaway", channelId: "take-away", channelName: "Take away", serviceCharge: false, queueNumber: `F00${n}` }), mk(2, { type: "ItemAdded", lineId: `${orderId}-l`, productId: "kopi", name: "Coffee", unitCents: 200, qty: 1 }), mk(3, { type: "PaymentRecorded", paymentId: `${orderId}-p`, method: "cash", amountCents: 200, confirmed: true })];
      return { orderId, body: { events, ...(printed ? { printed: printed.map((m) => ({ orderId, ...m })) } : {}) } };
    };
    const jobsOf = async (orderId: string) => (await db.query("SELECT doc_type, status, title FROM print_jobs WHERE merchant_id='bp' AND order_id=$1 ORDER BY doc_type", [orderId])).rows;
    // An order that arrives the usual way gets both tickets queued.
    const usual = order(1);
    await call("/api/sync/push", { body: usual.body, device: till.token });
    expect((await jobsOf(usual.orderId)).map((j) => `${j.doc_type}:${j.status}`)).toEqual(["kitchen:queued", "receipt:queued"]);
    // One the till printed itself: nothing is queued, and the receipt shows as printed at the till.
    const o = order(3, [{ docType: "kitchen", lineId: "PLACEHOLDER" }, { docType: "receipt", printerId: "off-both" }]);
    (o.body as any).printed[0].lineId = `${o.orderId}-l`;
    await call("/api/sync/push", { body: o.body, device: till.token });
    expect((await jobsOf(o.orderId)).map((j) => `${j.doc_type}:${j.status}:${j.title}`)).toEqual(["receipt:done:Printed at the till (no internet)"]);
    expect(JSON.stringify((await call(`/api/print/order-status?ids=${o.orderId}`, { staff: mgr, device: till.token })).json)).toContain("printed");
    // A line added afterwards, online, still prints as an add-on: only what the till printed is skipped.
    await call("/api/sync/push", { body: { events: [{ id: `${o.orderId}-9`, orderId: o.orderId, deviceId: till.id, ts: Date.now(), seq: 9999, type: "ItemAdded", lineId: `${o.orderId}-l2`, productId: "kopi", name: "Coffee", unitCents: 200, qty: 1 },
      { id: `${o.orderId}-10`, orderId: o.orderId, deviceId: till.id, ts: Date.now(), seq: 10000, type: "PaymentRecorded", paymentId: `${o.orderId}-p2`, method: "cash", amountCents: 200, confirmed: true }] }, device: till.token }); // (fast serve: the kitchen sees it once it is paid)
    expect((await jobsOf(o.orderId)).filter((j) => j.doc_type === "kitchen")).toHaveLength(1);
  });
});

describe("nothing waits in silence, and every order has one timeline (TengSern, 1 Dec 2026)", () => {
  const paid = (q: string) => {
    const orderId = `tl-${q}-${Date.now()}`;
    const mk = (i: number, extra: object) => ({ id: `${orderId}-${i}`, orderId, deviceId: till.id, ts: Date.now(), seq: 7000 + i, ...extra });
    return { orderId, events: [mk(1, { type: "OrderOpened", fulfilment: "takeaway", channelId: "take-away", channelName: "Take away", serviceCharge: false, queueNumber: q }), mk(2, { type: "ItemAdded", lineId: `${orderId}-l`, productId: "kopi", name: "Coffee", unitCents: 200, qty: 1 }), mk(3, { type: "PaymentRecorded", paymentId: `${orderId}-p`, method: "cash", amountCents: 200, confirmed: true })] };
  };

  it("tickets waiting because the hub has gone quiet raise one alert, the till is told the hub's state, and it clears itself when the hub prints", async () => {
    await db.query("UPDATE printers SET active=false"); await db.query("DELETE FROM print_alerts"); await db.query("DELETE FROM print_jobs");
    const p = await fakePrinter("ok");
    expect((await call("/api/printers/tl", { method: "PUT", body: { name: "Counter printer", language: "escpos", roles: ["receipt", "kitchen"], connection: { host: "127.0.0.1", port: p.port } }, staff: mgr, device: till.token })).status).toBe(200);
    const o = paid("T001");
    await call("/api/sync/push", { body: { events: o.events }, device: till.token });
    // Just queued, and the hub asked for work a moment ago: nothing to say.
    await db.query("UPDATE devices SET last_print_poll_at = now() WHERE id=$1", [hub.id]);
    let box = (await call("/api/print/inbox", { staff: mgr, device: till.token })).json;
    expect(box.alerts).toEqual([]);
    expect(box.hub).toMatchObject({ name: "Tablet hub", ok: true });
    // The hub goes quiet and the tickets have been due for a minute.
    await db.query("UPDATE devices SET last_print_poll_at = now() - interval '5 minutes'");
    await db.query("UPDATE print_jobs SET next_attempt_at = now() - interval '1 minute' WHERE status='queued'");
    box = (await call("/api/print/inbox", { staff: mgr, device: till.token })).json;
    expect(box.hub).toMatchObject({ name: "Tablet hub", ok: false });
    expect(box.alerts).toHaveLength(1); // one for the outlet, not one per ticket
    expect(box.alerts[0]).toMatchObject({ state: "queued" });
    expect(box.alerts[0].detail).toMatch(/is waiting to print on Counter printer: the shop's hub is not responding, so nothing can print\.$/);
    expect((await call("/api/print/inbox", { staff: mgr, device: till.token })).json.alerts).toHaveLength(1); // asked again: still one
    // The hub comes back and prints both tickets: the alert closes itself.
    await db.query("UPDATE print_jobs SET next_attempt_at = now() WHERE status='queued'");
    await run(); await run();
    box = (await call("/api/print/inbox", { staff: mgr, device: till.token })).json;
    expect(box.alerts).toEqual([]);
    expect(box.hub.ok).toBe(true);

    // The order's timeline: sent to the printer, and confirmed by it.
    const trail = ((await call(`/api/orders/${o.orderId}/trail`, { staff: mgr, device: till.token })).json.entries as Array<{ kind: string; text: string; who: string }>).filter((e) => e.kind === "print");
    expect(trail.map((e) => e.text).sort()).toEqual(["Kitchen ticket printed: confirmed by the printer", "Kitchen ticket sent to the printer", "Receipt printed: confirmed by the printer", "Receipt sent to the printer"]);
    expect(trail.every((e) => e.who === "Counter printer")).toBe(true);
  });

  it("the timeline says so when a ticket did not print and the cashier cleared it, and when the till printed it with no internet", async () => {
    const o = paid("T002");
    await call("/api/sync/push", { body: { events: o.events, printed: [{ orderId: o.orderId, docType: "receipt", printerId: "tl" }] }, device: till.token });
    const none = await fakePrinter("nopaper");
    await call("/api/printers/tl", { method: "PUT", body: { name: "Counter printer", language: "escpos", roles: ["receipt", "kitchen"], connection: { host: "127.0.0.1", port: none.port } }, staff: mgr, device: till.token });
    await db.query("UPDATE print_jobs SET next_attempt_at = now() WHERE status='queued'");
    await run();
    const [a] = (await call("/api/print/inbox", { staff: mgr, device: till.token })).json.alerts;
    expect((await call(`/api/print/inbox/${a.id}/clear`, { body: {}, staff: mgr, device: till.token })).status).toBe(200);
    const texts = ((await call(`/api/orders/${o.orderId}/trail`, { staff: mgr, device: till.token })).json.entries as Array<{ kind: string; text: string; who: string }>).filter((e) => e.kind === "print").map((e) => `${e.text} [${e.who}]`);
    expect(texts).toEqual(expect.arrayContaining(["Receipt printed by the till through the hub (no internet) [Counter printer]", "Kitchen ticket sent to the printer [Counter printer]", "Kitchen ticket cleared without printing again [Max]"]));
  });
});

describe("the hub finds printers on the shop's network (Q&A C-1)", () => {
  const tlv = (tag: number, body: Buffer) => Buffer.concat([Buffer.from([tag, body.length]), body]);
  /** A pretend printer's SNMP: answers each asked object from `answers`; silent for anything else. */
  async function snmpPrinter(answers: Record<string, { oid: number[]; tag: number; value: Buffer }>) {
    const { createSocket } = await import("node:dgram");
    const s = createSocket("udp4");
    s.on("message", (m, from) => {
      const at = m.lastIndexOf(Buffer.from([0x05, 0x00]));
      let o = at - 1; while (o > 0 && !(m[o] === 0x06 && o + 2 + m[o + 1]! === at)) o--;
      const a = answers[hubMod.parseOid(m.subarray(o + 2, at)).join(".")];
      if (!a) return;
      const one = Buffer.from([0x02, 1, 0]);
      const pdu = tlv(0xa2, Buffer.concat([Buffer.from([0x02, 1, 1]), one, one, tlv(0x30, tlv(0x30, Buffer.concat([tlv(0x06, hubMod.oidBytes(a.oid)), tlv(a.tag, a.value)])))]));
      s.send(tlv(0x30, Buffer.concat([one, tlv(0x04, Buffer.from("public")), pdu])), from.port, from.address);
    });
    await new Promise<void>((r) => s.bind(0, "127.0.0.1", r));
    return { port: s.address().port, close: () => s.close() };
  }

  it("asks in standard SNMP, and reads the hardware address and the name from the answers", async () => {
    expect([...hubMod.snmpRequest(0xa1, [1, 3, 6, 1, 2, 1, 2, 2, 1, 6], 1)]).toEqual([0x30, 0x27, 0x02, 0x01, 0x00, 0x04, 0x06, ...Buffer.from("public"), 0xa1, 0x1a, 0x02, 0x01, 0x01, 0x02, 0x01, 0x00, 0x02, 0x01, 0x00, 0x30, 0x0f, 0x30, 0x0d, 0x06, 0x09, 0x2b, 6, 1, 2, 1, 2, 2, 1, 6, 0x05, 0x00]);
    expect([...hubMod.oidBytes([1, 3, 200])]).toEqual([0x2b, 0x81, 0x48]);
    const root = "1.3.6.1.2.1.2.2.1.6";
    const snmp = await snmpPrinter({
      [root]: { oid: [1, 3, 6, 1, 2, 1, 2, 2, 1, 6, 1], tag: 0x04, value: Buffer.alloc(0) }, // a port with no address
      [`${root}.1`]: { oid: [1, 3, 6, 1, 2, 1, 2, 2, 1, 6, 2], tag: 0x04, value: Buffer.from([0x00, 0x11, 0x22, 0xaa, 0xbb, 0xcc]) },
      "1.3.6.1.2.1.25.3.2.1.3.1": { oid: [1, 3, 6, 1, 2, 1, 25, 3, 2, 1, 3, 1], tag: 0x04, value: Buffer.from("EPSON TM-T82X") },
    });
    const printer = await fakePrinter("silent");
    try {
      expect(await hubMod.snmpMac("127.0.0.1", { port: snmp.port, timeoutMs: 500 })).toBe("00:11:22:AA:BB:CC");
      // "We" are 127.0.0.2; the pretend printer listens on 127.0.0.1 only.
      expect(await hubMod.sweep("127.0.0.2", { port: printer.port, from: 1, to: 3, timeoutMs: 300 })).toEqual(["127.0.0.1"]);
      expect(await hubMod.findPrinters({ myIp: "127.0.0.2", port: printer.port, snmpPort: snmp.port, sweepOpts: { from: 1, to: 3, timeoutMs: 300 } })).toEqual([{ kind: "network", host: "127.0.0.1", port: printer.port, mac: "00:11:22:AA:BB:CC", name: "EPSON TM-T82X" }]);
    } finally { snmp.close(); }
    // A printer that says nothing by SNMP is still found, by its address alone.
    const quiet = await snmpPrinter({});
    try { expect(await hubMod.findPrinters({ myIp: "127.0.0.2", port: printer.port, snmpPort: quiet.port, sweepOpts: { from: 1, to: 1, timeoutMs: 300 } })).toEqual([{ kind: "network", host: "127.0.0.1", port: printer.port }]); } finally { quiet.close(); }
    expect(hubMod.snmpParse(Buffer.from([0x30, 0x7f, 1]))).toBeNull();
  }, 20_000);

  it("looks only when the shop asks, and the Printers screen then shows what it found", async () => {
    let looks = 0;
    const find = async () => { looks++; return [{ kind: "network", host: "192.168.1.50", port: 9100, mac: "00:11:22:AA:BB:CC", name: "EPSON TM-T82X" }]; };
    await hubMod.runOnce({ baseUrl: base, token: hub.token, find, lookPauseMs: 0 });
    expect(looks).toBe(0);
    expect((await call("/api/printers/find", { body: {}, staff: mgr, device: till.token })).json.looking).toBe(true);
    await hubMod.runOnce({ baseUrl: base, token: hub.token, find, lookPauseMs: 0 });
    let seen: any = null;
    for (let i = 0; i < 40; i++) { seen = (await call("/api/printers/found", { staff: mgr, device: till.token })).json; if (!seen.looking) break; await new Promise((r) => setTimeout(r, 50)); }
    expect(looks).toBe(1);
    expect(seen.found).toEqual([{ kind: "network", host: "192.168.1.50", port: 9100, mac: "00:11:22:AA:BB:CC", name: "EPSON TM-T82X", printerId: null }]);
    await new Promise((r) => setTimeout(r, 50));
    await hubMod.runOnce({ baseUrl: base, token: hub.token, find, lookPauseMs: 0 });
    expect(looks).toBe(1); // answered: not asked again
  });
});
