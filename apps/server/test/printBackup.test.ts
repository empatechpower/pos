import { createServer, type Server } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PRESETS, newId } from "@pos/core";
import { buildApp } from "../src/app.js";
import { createStaff } from "../src/auth.js";
import { PgCatalogStore, StaticCatalogStore } from "../src/catalog.js";
import { seedCatalog } from "../src/catalogSeed.js";
import { createEnrollmentCode, enroll } from "../src/devices.js";
import { PgEventStore } from "../src/pgStore.js";
import { MAX_ATTEMPTS, PrintStore } from "../src/print.js";
import { runAgentOnce, sendRaw, type Sender } from "../src/printAgent.js";
import { canvasRenderer } from "../src/rasterFont.js";
import { startTestDb } from "./pg.js";
import { migrate } from "../src/db/pool.js";
import type { Db } from "../src/db/pool.js";

let db: Db;
let stop: () => Promise<void>;
let app: Awaited<ReturnType<typeof buildApp>>;
let base = "";
let till = { token: "", id: "" };
let hub = { token: "", id: "" };
let mgr = "";
let cashier = "";
const alerts: string[] = [];
const queue = () => { const q = new PrintStore(db, "bp"); q.onAlert = (t) => void alerts.push(t); return q; };

async function call(url: string, o: { method?: string; body?: object; device?: string; staff?: string; root?: string } = {}) {
  const res = await fetch((o.root ?? base) + url, {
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

let n = 0;
/** Events for one order, as the till would push them. */
function orderEvents(items: Array<{ id: string; name: string; qty: number }>, o: { queue?: string; pay?: "cash" | "credit"; orderId?: string; channel?: boolean } = {}) {
  const orderId = o.orderId ?? newId();
  const mk = (extra: object) => ({ id: `pe${++n}`, orderId, deviceId: till.id, ts: n, seq: n, ...extra });
  const ev: any[] = [mk({ type: "OrderOpened", fulfilment: "takeaway", channelId: "take-away", channelName: "Take away", serviceCharge: false, queueNumber: o.queue ?? "A007" })];
  for (const it of items) ev.push(mk({ type: "ItemAdded", lineId: `l-${it.id}-${n}`, productId: it.id, name: it.name, unitCents: 200, qty: it.qty }));
  if (o.pay) ev.push(mk({ type: "PaymentRecorded", paymentId: `pay-${n}`, method: o.pay, amountCents: items.reduce((s, i) => s + 200 * i.qty, 0), confirmed: true }));
  return { orderId, events: ev, mk };
}
const push = (events: any[], root = base) => call("/api/sync/push", { body: { events }, device: till.token, root });
const jobs = async (status?: string) => (await call(`/api/print/jobs${status ? `?status=${status}` : ""}`, { staff: mgr, device: till.token })).json.jobs as Array<{ id: string; printer_id: string; doc_type: string; order_id: string; status: string; attempts: number; last_error: string | null }>;
const jobsFor = async (orderId: string) => (await jobs()).filter((j) => j.order_id === orderId);

/** A sender that records what each printer received instead of using a network. */
function capture() {
  const got: Array<{ host: string; port: number; text: string; bytes: Buffer }> = [];
  const send: Sender = async (host, port, bytes) => void got.push({ host, port, bytes, text: bytes.toString("latin1") });
  return { got, send };
}
// (The queue number is off unless a printer asks for it, so most of these tests ask for it, to look at it.
const printerBody = (o: object) => ({ name: "Printer", language: "escpos", roles: ["receipt"], showQueue: true, connection: { host: "10.0.0.5", port: 9100 }, ...o });
const setPrinter = (id: string, body: object) => call(`/api/printers/${id}`, { method: "PUT", body, staff: mgr, device: till.token });
const agent = (send: Sender, deviceToken = hub.token) => runAgentOnce({ baseUrl: base, deviceToken, send });

beforeAll(async () => {
  ({ db, stop } = await startTestDb());
  const cat = new PgCatalogStore(db, "bp");
  await cat.ensureSeeded(seedCatalog());
  const store = new PgEventStore(db, "bp", "EV");
  const common = { db, logger: false, store, catalog: cat, catalogAdmin: cat, print: queue() };
  app = await buildApp({ config: PRESETS.fastServe("bp", "Bailey & Patch", "EV"), ...common });
  await app.listen({ port: 0, host: "127.0.0.1" });
  base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
  till = await newDevice("Till");
  hub = await newDevice("Hub");
  await createStaff(db, { merchantId: "bp", code: "MGR", name: "Max", role: "manager", pin: "222222" });
  await createStaff(db, { merchantId: "bp", code: "C1", name: "Cat", role: "cashier", pin: "3333" });
  mgr = (await call("/api/auth/login", { body: { code: "MGR", pin: "222222" }, device: till.token })).json.token;
  cashier = (await call("/api/auth/login", { body: { code: "C1", pin: "3333" }, device: till.token })).json.token;
}, 120_000);
afterAll(async () => {
  await app?.close();
  await stop?.();
});


const K1 = { host: "10.0.0.1", port: 9100 };
const kitchen = (o: object) => printerBody({ roles: ["kitchen"], ...o });
/** Fails every send to the first kitchen printer, delivers everything else. */
const brokenK1 = (got: string[]): Sender => async (host, _port, bytes) => { if (host === K1.host) throw new Error("connect ECONNREFUSED"); got.push(`${host}:${bytes.length}`); };
const due = () => db.query("UPDATE print_jobs SET next_attempt_at = now() WHERE status='queued'");
const jobsOf = async (orderId: string) => (await db.query("SELECT printer_id, status, attempts, rerouted_to, last_error FROM print_jobs WHERE merchant_id='bp' AND order_id=$1 AND doc_type='kitchen' ORDER BY created_at", [orderId])).rows;
const place = async (queueNo: string) => { const o = orderEvents([{ id: "kopi", name: "Coffee", qty: 1 }], { queue: queueNo, pay: "cash" }); await push(o.events); return o.orderId; };

describe("a ticket that cannot print waits for the cashier (TengSern, 1 Dec 2026; replaces the automatic backup of C-4)", () => {
  beforeAll(async () => {
    await db.query("UPDATE printers SET active=false");
    // The second printer only takes what the cashier sends to it: it is limited to a category nothing normally uses.
    await setPrinter("k2", kitchen({ name: "Bar printer", connection: { host: "10.0.0.2", port: 9100 }, categories: ["Backup only"] }));
  });

  it("a backup must be a real, different kitchen printer at the same outlet with the same paper width and mode", async () => {
    expect((await setPrinter("k1", kitchen({ name: "Kitchen printer", connection: K1, backupPrinterId: "k1" }))).status).toBe(400);
    expect((await setPrinter("k1", kitchen({ name: "Kitchen printer", connection: K1, backupPrinterId: "nope" }))).status).toBe(400);
    await setPrinter("k3", kitchen({ name: "Narrow", connection: { host: "10.0.0.3", port: 9100 }, widthChars: 32 }));
    expect((await setPrinter("k1", kitchen({ name: "Kitchen printer", connection: K1, backupPrinterId: "k3" }))).status).toBe(400);
    await setPrinter("rc", printerBody({ name: "Receipt", roles: ["receipt"], connection: { host: "10.0.0.4", port: 9100 } }));
    expect((await setPrinter("k1", kitchen({ name: "Kitchen printer", connection: K1, backupPrinterId: "rc" }))).status).toBe(400);
    expect((await setPrinter("k1", kitchen({ name: "Kitchen printer", connection: K1, backupPrinterId: "k2" }))).status).toBe(200);
    await db.query("UPDATE printers SET active=false WHERE id IN ('k3','rc')");
  });

  const inbox = async (staff = cashier) => (await call("/api/print/inbox", { staff, device: till.token })).json.alerts as Array<{ id: string; jobId: string; detail: string; state: string; printerName: string; snoozeUntil: number | null; destinations: Array<{ id: string; name: string; backup: boolean }> }>;
  const decide = (id: string, action: string, body: object = {}) => call(`/api/print/inbox/${id}/${action}`, { body, staff: cashier, device: till.token });
  const auditOf = async (action: string) => (await db.query("SELECT detail FROM audit_log WHERE merchant_id='bp' AND action=$1 ORDER BY id", [action])).rows.map((r) => r.detail);

  it("after a few quick tries the ticket stops and waits for the cashier: nothing moves to the backup by itself", async () => {
    const orderId = await place("B101");
    const got: string[] = [];
    alerts.length = 0;
    for (let i = 0; i < 2; i++) { await due(); await agent(brokenK1(got)); }
    expect((await jobsOf(orderId)).find((x) => x.printer_id === "k1")!.status).toBe("queued"); // still trying by itself
    expect(await inbox()).toHaveLength(0);
    await due(); await agent(brokenK1(got));
    let j = await jobsOf(orderId);
    expect(j).toHaveLength(1);
    expect(j[0]).toMatchObject({ printer_id: "k1", status: "failed", attempts: 3 });
    expect(got).toHaveLength(0); // nothing printed anywhere
    for (let i = 0; i < 3; i++) { await due(); await agent(brokenK1(got)); }
    expect((await jobsOf(orderId))[0]).toMatchObject({ status: "failed", attempts: 3 }); // and no more tries until a person decides
    const box = await inbox();
    expect(box).toHaveLength(1);
    expect(box[0]).toMatchObject({ state: "failed", printerName: "Kitchen printer", snoozeUntil: null });
    expect(box[0]!.detail).toBe("Kitchen ticket B101 did not print on Kitchen printer: the printer could not be reached (is it switched on and on the network?).");
    expect(box[0]!.destinations).toEqual([{ id: "k2", name: "Bar printer", backup: true }]); // the named backup is offered, not used
    expect(alerts.filter((a) => a.includes("B101"))).toHaveLength(1); // managers are told once
    expect(alerts[0]).toContain("The till is asking the cashier what to do");
  });

  it("Retry prints it again on the same printer; if that fails the alert comes back; when the printer takes it the alert closes itself", async () => {
    const got: string[] = [];
    const [a] = await inbox();
    expect((await decide(a!.id, "retry")).status).toBe(200);
    expect((await inbox())[0]!.snoozeUntil).toBeGreaterThan(Date.now()); // not interrupting while it tries
    await due(); await agent(brokenK1(got)); await due(); await agent(brokenK1(got)); await due(); await agent(brokenK1(got));
    let box = await inbox();
    expect(box).toHaveLength(1); // the same alert, not a second one
    expect(box[0]).toMatchObject({ id: a!.id, state: "failed", snoozeUntil: null });
    await decide(a!.id, "retry");
    await due(); await agent(async (host, _p, bytes) => void got.push(`${host}:${bytes.length}`)); // the printer is back
    expect(await inbox()).toHaveLength(0);
    expect(got.filter((g) => g.startsWith("10.0.0.1"))).toHaveLength(1);
    expect((await auditOf("print.decision_retry")).length).toBe(2);
  });

  it("Ignore keeps it in the inbox without interrupting for a few minutes; Send prints the same ticket on the printer the cashier chose, once", async () => {
    const orderId = await place("B102");
    const got: string[] = [];
    for (let i = 0; i < 3; i++) { await due(); await agent(brokenK1(got)); }
    const [a] = await inbox();
    const ig = await decide(a!.id, "ignore");
    expect(ig.json).toMatchObject({ ok: true, minutes: 5 });
    const snoozed = (await inbox())[0]!;
    expect(snoozed.snoozeUntil! - Date.now()).toBeGreaterThan(4 * 60_000);
    expect((await jobsOf(orderId))[0]!.status).toBe("failed"); // ignoring changes nothing about the ticket
    expect((await decide(a!.id, "send", { printerId: "nowhere" })).status).toBe(404);
    alerts.length = 0;
    expect((await decide(a!.id, "send", { printerId: "k2" })).json).toEqual({ ok: true, to: "Bar printer" });
    expect(await inbox()).toHaveLength(0);
    await due(); await agent(brokenK1(got)); await due(); await agent(brokenK1(got));
    const j = await jobsOf(orderId);
    expect(j.find((x) => x.printer_id === "k1")).toMatchObject({ status: "rerouted", rerouted_to: "k2" });
    expect(j.find((x) => x.printer_id === "k2")!.status).toBe("done");
    expect(got.filter((g) => g.startsWith("10.0.0.2"))).toHaveLength(1);
    expect((await auditOf("print.decision_send")).at(-1)).toMatchObject({ printer: "Kitchen printer", to: "Bar printer" });
    expect(alerts.join(" ")).toMatch(/Cat sent it to Bar printer/);
    expect(JSON.stringify((await call(`/api/print/order-status?ids=${orderId}`, { staff: mgr, device: till.token })).json)).toContain("printed");
  });

  it("a ticket the printer may already have is never tried again by itself, and Clear closes it for good", async () => {
    const orderId = await place("B103");
    const broke: Sender = async () => { throw Object.assign(new Error("connection reset"), { ambiguous: true }); };
    await due(); await agent(Object.assign(async (...a: Parameters<Sender>) => { const { AmbiguousDelivery } = await import("../src/printAgent.js"); void a; throw new AmbiguousDelivery("connection reset"); }) as Sender);
    void broke;
    expect((await jobsOf(orderId))[0]).toMatchObject({ status: "unconfirmed", attempts: 1 });
    const [a] = await inbox();
    expect(a).toMatchObject({ state: "unconfirmed" });
    expect((await decide(a!.id, "clear")).status).toBe(200);
    expect(await inbox()).toHaveLength(0);
    expect((await jobsOf(orderId))[0]!.status).toBe("dismissed");
    expect((await decide(a!.id, "clear")).status).toBe(404); // already closed
    expect((await auditOf("print.decision_clear")).at(-1)).toMatchObject({ printer: "Kitchen printer" });
    // The decision alerts also show to managers on the Printers page until dealt with.
    await place("B104");
    const got: string[] = [];
    for (let i = 0; i < 3; i++) { await due(); await agent(brokenK1(got)); }
    const open = (await call("/api/print/alerts", { staff: mgr, device: till.token })).json.alerts as Array<{ kind: string }>;
    expect(open.filter((x) => x.kind === "needs_decision")).toHaveLength(1);
  });

  it("an alert can be marked as dealt with, and only managers can see them", async () => {
    expect((await call("/api/print/alerts", { staff: cashier, device: till.token })).status).toBe(403);
    const list = (await call("/api/print/alerts", { staff: mgr, device: till.token })).json.alerts as Array<{ id: string }>;
    expect((await call(`/api/print/alerts/${list[0]!.id}/resolve`, { method: "POST", body: {}, staff: mgr, device: till.token })).status).toBe(200);
    expect(((await call("/api/print/alerts", { staff: mgr, device: till.token })).json.alerts as unknown[]).length).toBe(list.length - 1);
  });

  it("the server starts again with tickets in every state on record (the migrations all run at each start)", async () => {
    const states = (await db.query("SELECT DISTINCT status FROM print_jobs")).rows.map((r) => r.status as string);
    expect(states).toEqual(expect.arrayContaining(["rerouted", "dismissed"]));
    await expect(migrate(db)).resolves.toBeUndefined();
  });
});
