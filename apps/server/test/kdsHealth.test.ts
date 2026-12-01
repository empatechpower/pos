import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PRESETS, newId } from "@pos/core";
import { buildApp } from "../src/app.js";
import { createStaff } from "../src/auth.js";
import { PgCatalogStore } from "../src/catalog.js";
import { seedCatalog } from "../src/catalogSeed.js";
import { createEnrollmentCode, enroll } from "../src/devices.js";
import { endOfToday, type Kds } from "../src/kds.js";
import { PgEventStore } from "../src/pgStore.js";
import { PrintStore } from "../src/print.js";
import { startTestDb } from "./pg.js";
import type { Db } from "../src/db/pool.js";

let db: Db;
let stop: () => Promise<void>;
let app: Awaited<ReturnType<typeof buildApp>>;
let base = "";
let till = { token: "", id: "" };
let screen = { token: "", id: "" };
let screen2 = { token: "", id: "" };
let mgr = "";
let cashier = "";
let kds: Kds;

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
let n = 0;
/** A paid take-away order, as the till pushes it. Returns its id and the time a kitchen screen would quote back. */
async function place(queue: string) {
  const orderId = newId();
  const t0 = Date.now() + ++n;
  const mk = (extra: object) => ({ id: `ke${++n}`, orderId, deviceId: till.id, ts: t0, seq: n, ...extra });
  const events = [
    mk({ type: "OrderOpened", fulfilment: "takeaway", channelId: "take-away", channelName: "Take away", serviceCharge: false, queueNumber: queue }),
    mk({ type: "ItemAdded", lineId: `l-${n}`, productId: "kopi", name: "Coffee", unitCents: 200, qty: 1 }),
    mk({ type: "PaymentRecorded", paymentId: `pay-${n}`, method: "cash", amountCents: 200, confirmed: true }),
  ];
  expect((await call("/api/sync/push", { body: { events }, device: till.token })).status).toBe(200);
  const row = (await db.query("SELECT sent_ms FROM kds_pending WHERE order_id=$1", [orderId])).rows[0];
  return { orderId, sentAt: Number(row?.sent_ms), lineId: (events[1] as any).lineId as string, mk };
}
const beat = (d: { token: string }, body: object = { kds: { station: "", seen: [] } }) => call("/api/device/beat", { body, device: d.token });
const silence = (d: { id: string }, secs = 120) => db.query("UPDATE devices SET kds_beat_at = now() - make_interval(secs => $2) WHERE id=$1", [d.id, secs]);
const watch = async () => (await call("/api/kds/watch", { staff: cashier, device: till.token })).json as { incidents: any[]; diverts: any[] };
const auditOf = async (action: string) => (await db.query("SELECT detail FROM audit_log WHERE merchant_id='bp' AND action=$1 ORDER BY id", [action])).rows.map((r) => r.detail);
const kitchenJobs = async (orderId: string) => (await db.query("SELECT printer_id, dedupe_key FROM print_jobs WHERE merchant_id='bp' AND order_id=$1 AND doc_type='kitchen'", [orderId])).rows;
const alerts: string[] = [];

beforeAll(async () => {
  ({ db, stop } = await startTestDb());
  const cat = new PgCatalogStore(db, "bp");
  await cat.ensureSeeded(seedCatalog());
  app = await buildApp({ config: PRESETS.fastServe("bp", "Bailey & Patch", "EV"), db, logger: false, store: new PgEventStore(db, "bp", "EV"), catalog: cat, catalogAdmin: cat, print: new PrintStore(db, "bp") });
  (app as any).notifyManagers = async (t: string) => void alerts.push(t);
  await app.listen({ port: 0, host: "127.0.0.1" });
  base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
  kds = (app as any).kds;
  till = await newDevice("Till");
  screen = await newDevice("Kitchen screen");
  screen2 = await newDevice("Bar screen");
  await createStaff(db, { merchantId: "bp", code: "MGR", name: "Max", role: "manager", pin: "222222" });
  await createStaff(db, { merchantId: "bp", code: "C1", name: "Cat", role: "cashier", pin: "3333" });
  mgr = (await call("/api/auth/login", { body: { code: "MGR", pin: "222222" }, device: till.token })).json.token;
  cashier = (await call("/api/auth/login", { body: { code: "C1", pin: "3333" }, device: till.token })).json.token;
  // A receipt printer only: this shop's kitchen works from the screen.
  expect((await call("/api/printers/front", { method: "PUT", body: { name: "Front printer", language: "escpos", roles: ["receipt"], connection: { host: "10.0.0.5", port: 9100 } }, staff: mgr, device: till.token })).status).toBe(200);
}, 120_000);
afterAll(async () => { await app?.close(); await stop?.(); });

describe("kitchen screens: proof of display, a silent screen, and instructions to a device", () => {
  it("records when a screen first had an order, once, and shows it in the order's trail", async () => {
    const o = await place("K001");
    expect(Number.isFinite(o.sentAt)).toBe(true);
    await beat(screen, { kds: { station: "", seen: [{ orderId: o.orderId, sentAt: o.sentAt }] } });
    await beat(screen, { kds: { station: "", seen: [{ orderId: o.orderId, sentAt: o.sentAt }] } });
    const rows = (await db.query("SELECT delay_ms FROM kds_receipts WHERE order_id=$1", [o.orderId])).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0].delay_ms).toBeGreaterThanOrEqual(0);
    const trail = (await call(`/api/orders/${o.orderId}/trail`, { staff: mgr, device: till.token })).json.entries as Array<{ kind: string; text: string; who: string }>;
    expect(trail.find((e) => e.text.startsWith("Shown on the kitchen screen"))).toMatchObject({ who: "Kitchen screen" });
    // Finished: the order no longer waits for anyone.
    await call("/api/sync/push", { body: { events: [o.mk({ type: "LinesReady", lineIds: [o.lineId] })] }, device: till.token });
    expect((await db.query("SELECT 1 FROM kds_pending WHERE order_id=$1", [o.orderId])).rowCount).toBe(0);
  });

  it("a silent screen with nothing waiting is not an incident; with an order waiting it is logged and managers are told", async () => {
    await beat(screen);
    await silence(screen);
    expect(await kds.sweep()).toBe(0);
    const o = await place("K002");
    alerts.length = 0;
    expect(await kds.sweep()).toBe(1);
    expect(await kds.sweep()).toBe(0); // one incident, not one per sweep
    const w = await watch();
    expect(w.incidents).toHaveLength(1);
    expect(w.incidents[0]).toMatchObject({ deviceName: "Kitchen screen", waiting: 1, unshown: 1, retries: 0 });
    expect(w.incidents[0].destinations).toEqual([{ kind: "printer", id: "front", name: "Front printer" }]);
    expect(alerts.join("\n")).toMatch(/Kitchen screen "Kitchen screen" has stopped responding.*1 order is waiting.*nothing has been sent elsewhere/s);
    expect((await auditOf("kds.silent")).at(-1)).toMatchObject({ name: "Kitchen screen", waiting: 1, neverShown: 1 });
    // Nothing was printed for the kitchen by itself.
    expect(await kitchenJobs(o.orderId)).toHaveLength(0);
  });

  it("the cashier cannot send the orders elsewhere before a retry; after one, the chosen printer gets what is waiting and what comes next", async () => {
    const id = (await watch()).incidents[0].id as string;
    expect((await call(`/api/kds/incidents/${id}/divert`, { body: { kind: "printer", id: "front", permanent: false }, staff: cashier, device: till.token })).json).toEqual({ error: "retry_first" });
    expect((await kds.retry(id, { id: (await db.query("SELECT id FROM staff WHERE code='C1'")).rows[0].id, name: "Cat" }, 0))).toEqual({ back: false });
    expect((await call(`/api/kds/incidents/${id}/divert`, { body: { kind: "printer", id: "nowhere" }, staff: cashier, device: till.token })).json).toEqual({ error: "bad_target" });
    alerts.length = 0;
    const r = await call(`/api/kds/incidents/${id}/divert`, { body: { kind: "printer", id: "front", permanent: false }, staff: cashier, device: till.token });
    expect(r.json).toMatchObject({ ok: true, printed: 1, targetName: "Front printer" });
    expect(r.json.until).toBe(endOfToday(Date.now()).getTime());
    expect(alerts.join("\n")).toMatch(/Cat sent the orders of kitchen screen "Kitchen screen" to printer "Front printer", for today only/);
    expect((await auditOf("kds.divert")).at(-1)).toMatchObject({ to: "Front printer", permanent: false, printed: 1 });
    const w = await watch();
    expect(w.incidents).toHaveLength(0);
    expect(w.diverts).toMatchObject([{ deviceName: "Kitchen screen", targetName: "Front printer", screenBack: false }]);
    // The next order prints there too, once.
    const next = await place("K003");
    expect((await kitchenJobs(next.orderId)).map((j) => j.printer_id)).toEqual(["front"]);
    await call("/api/sync/push", { body: { events: [next.mk({ type: "OrderNoted", note: "less sugar" })] }, device: till.token });
    expect(await kitchenJobs(next.orderId)).toHaveLength(1);
    // While its orders go elsewhere, the silent screen does not open a second incident.
    expect(await kds.sweep()).toBe(0);
  });

  it("the screen coming back is noted, and the divert stays until the cashier stops it or the day ends", async () => {
    await beat(screen);
    expect((await watch()).diverts[0]).toMatchObject({ screenBack: true });
    await db.query("UPDATE kds_diverts SET until = now() - interval '1 minute' WHERE merchant_id='bp'");
    await kds.sweep();
    expect((await watch()).diverts).toHaveLength(0);
    expect((await auditOf("kds.divert_ended")).at(-1)).toMatchObject({ why: "today only" });
    const after = await place("K004");
    expect(await kitchenJobs(after.orderId)).toHaveLength(0);
  });

  it("Retry finds a screen that came back; another live screen can take the orders, permanently, and is told so", async () => {
    await beat(screen); await beat(screen2);
    await silence(screen);
    await place("K005");
    expect(await kds.sweep()).toBe(1);
    let w = await watch();
    const id = w.incidents[0].id as string;
    expect(w.incidents[0].destinations).toEqual([{ kind: "printer", id: "front", name: "Front printer" }, { kind: "screen", id: screen2.id, name: "Bar screen" }]);
    // It comes back while the cashier is retrying.
    alerts.length = 0;
    await beat(screen);
    expect((await call(`/api/kds/incidents/${id}/retry`, { body: {}, staff: cashier, device: till.token })).json).toEqual({ back: true });
    expect((await watch()).incidents).toHaveLength(0);
    expect(alerts.join("\n")).toMatch(/is responding again/);
    // Silent again: this time the cashier sends its orders to the other screen, until stopped.
    await silence(screen);
    expect(await kds.sweep()).toBe(1);
    w = await watch();
    const id2 = w.incidents[0].id as string;
    await call(`/api/kds/incidents/${id2}/retry`, { body: {}, staff: cashier, device: till.token }).catch(() => undefined);
    await beat(screen2);
    const r = await call(`/api/kds/incidents/${id2}/divert`, { body: { kind: "screen", id: screen2.id, permanent: true }, staff: cashier, device: till.token });
    expect(r.json).toMatchObject({ ok: true, until: null, targetName: "Bar screen" });
    expect((await beat(screen2)).json.covering).toEqual([{ deviceName: "Kitchen screen", station: null }]);
    expect((await call(`/api/kds/diverts/${screen.id}/stop`, { body: {}, staff: cashier, device: till.token })).json).toEqual({ ok: true });
    expect((await beat(screen2)).json.covering).toEqual([]);
    const log = (await call("/api/kds/incidents", { staff: mgr, device: till.token })).json;
    expect(log.incidents.map((i: any) => i.status).sort()).toEqual(["diverted", "diverted", "recovered"]);
  }, 30_000);

  it("a screen that says it is closing the kitchen view is not expected back", async () => {
    await beat(screen);
    await beat(screen, { kds: { closed: true } });
    await place("K006");
    expect(await kds.sweep()).toBe(0);
  });

  it("a manager tells a device to reload; the device learns of it when it checks in and says when it has done it", async () => {
    expect((await call(`/api/devices/${screen.id}/command`, { body: { command: "reload" }, staff: cashier, device: till.token })).status).toBe(403);
    expect((await call(`/api/devices/${screen.id}/command`, { body: { command: "format" }, staff: mgr, device: till.token })).status).toBe(400);
    expect((await call(`/api/devices/${screen.id}/command`, { body: { command: "reload" }, staff: mgr, device: till.token })).json).toEqual({ ok: true });
    expect((await beat(till, {})).json.command).toBeNull(); // another device is not told
    expect((await beat(screen, {})).json.command).toBe("reload");
    let row = (await call("/api/devices", { staff: mgr, device: till.token })).json.devices.find((d: any) => d.id === screen.id);
    expect(row).toMatchObject({ command: "reload", command_by: "Max" });
    expect(row.command_seen_at).toBeTruthy();
    expect((await beat(screen, { done: "reload" })).json.command).toBeNull();
    row = (await call("/api/devices", { staff: mgr, device: till.token })).json.devices.find((d: any) => d.id === screen.id);
    expect(row).toMatchObject({ command: null, command_last: "reload" });
    expect((await auditOf("device.command_done")).at(-1)).toMatchObject({ command: "reload", name: "Kitchen screen" });
  });
});
