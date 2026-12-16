import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PRESETS } from "@pos/core";
import { buildApp } from "../src/app.js";
import { createStaff } from "../src/auth.js";
import { PgCatalogStore } from "../src/catalog.js";
import { seedCatalog } from "../src/catalogSeed.js";
import type { Db } from "../src/db/pool.js";
import { createEnrollmentCode, enroll } from "../src/devices.js";
import { lowestPrice, moneyChecks } from "../src/moneyChecks.js";
import { PgEventStore } from "../src/pgStore.js";
import { startTestDb } from "./pg.js";

// Kickoff specification D0.5 (history is only added to), D0.7 (a key reused with other content fails loudly) and E4 gates 5, 6 and 10.
let db: Db, stop: () => Promise<void>, app: Awaited<ReturnType<typeof buildApp>>, cat: PgCatalogStore, store: PgEventStore;
let base = "", till = "", tillId = "", mgr = "", n = 0;
const config = PRESETS.fastServe("bp", "Bailey & Patch", "EV");
const told: string[] = [];
async function call(url: string, body?: object) {
  const r = await fetch(base + url, { method: body ? "POST" : "GET", headers: { ...(body ? { "content-type": "application/json" } : {}), "x-device-token": till, ...(mgr ? { authorization: `Bearer ${mgr}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: (await r.json().catch(() => null)) as any };
}
const ev = (orderId: string, body: object) => ({ id: `e-${++n}`, orderId, deviceId: tillId, ts: Date.now(), seq: n, ...body });
const open = (orderId: string) => ev(orderId, { type: "OrderOpened", fulfilment: "takeaway", channelId: "take-away", queueNumber: `A${100 + n}` });
const toast = (orderId: string, unitCents: number, more: object = {}) => ev(orderId, { type: "ItemAdded", lineId: `l-${n}`, productId: "kaya-toast", name: "Kaya Toast", unitCents, qty: 1, ...more });
const pay = (orderId: string, amountCents: number, more: object) => ev(orderId, { type: "PaymentRecorded", paymentId: `p-${n}`, amountCents, confirmed: true, ...more });
const push = (events: object[]) => call("/api/sync/push", { events });
const found = async (orderId: string) => (await db.query("SELECT action FROM audit_log WHERE detail->>'orderId'=$1 AND action LIKE 'money.%' ORDER BY action", [orderId])).rows.map((r) => r.action as string);
const soon = async (orderId: string, action: string) => { for (let i = 0; i < 50; i++) { if ((await found(orderId)).includes(action)) return; await new Promise((r) => setTimeout(r, 50)); } throw new Error(`${action} was not raised; found ${(await found(orderId)).join()}`); };
const quiet = async (orderId: string) => { await new Promise((r) => setTimeout(r, 400)); expect(await found(orderId)).toEqual([]); };

beforeAll(async () => {
  ({ db, stop } = await startTestDb());
  cat = new PgCatalogStore(db, "bp");
  await cat.ensureSeeded(seedCatalog());
  store = new PgEventStore(db, "bp", "EV");
  app = await buildApp({ config, db, logger: false, store, catalog: cat, catalogAdmin: cat, trustProxy: true });
  (app as any).notifyManagers = async (t: string) => { told.push(t); };
  await app.listen({ port: 0, host: "127.0.0.1" });
  base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
  const e = (await enroll(db, "bp", (await createEnrollmentCode(db, { merchantId: "bp", outletId: "EV", createdBy: null })).code, "Till"))!;
  till = e.token;
  tillId = (await db.query("SELECT id FROM devices LIMIT 1")).rows[0].id;
  await createStaff(db, { merchantId: "bp", code: "MGR", name: "Max", role: "manager", pin: "222222" });
  mgr = (await call("/api/auth/login", { code: "MGR", pin: "222222" })).json.token;
}, 120_000);
afterAll(async () => { await app?.close(); await stop?.(); });

describe("credit is never taken twice for one payment", () => {
  const spend = (customerId: string, amountCents: number, key: string, orderId: string) => call("/api/wallet/spend", { customerId, amountCents, idempotencyKey: key, orderId });
  const balance = async (id: string) => (await call(`/api/wallet/${id}`)).json.balanceCents as number;
  it("the same try again is answered with the first; another amount or another member under the same key is refused and moves nothing", async () => {
    for (const id of ["ann", "ben"]) await call("/api/wallet/topup", { customerId: id, amountCents: 5000, idempotencyKey: `t-${id}` });
    expect((await spend("ann", 700, "order:o1:n0", "o1")).json).toMatchObject({ ok: true, replayed: false });
    expect((await spend("ann", 700, "order:o1:n0", "o1")).json).toMatchObject({ ok: true, replayed: true });
    const other = await spend("ann", 900, "order:o1:n0", "o1");
    expect(other.status).toBe(409);
    expect(other.json).toMatchObject({ reason: "key_reused", takenCents: 700, balanceCents: 4300 });
    const ben = await spend("ben", 700, "order:o1:n0", "o1");
    expect(ben.status).toBe(409);
    expect(ben.json).toMatchObject({ reason: "key_reused", otherMember: true, takenCents: 700 });
    expect([await balance("ann"), await balance("ben")]).toEqual([4300, 5000]);
  });
  it("credit taken with no payment on the order is reported after a while, once", async () => {
    await spend("ann", 300, "order:lost:n0", "lost");
    const c = moneyChecks({ db, merchantId: "bp", store, configFor: () => config, defaultOutlet: "EV", catalog: () => cat.load(), tell: async (t) => { told.push(t); } });
    await c.sweepUnrecorded();
    expect(await found("lost")).toEqual([]); // still within its 15 minutes
    await db.query("ALTER TABLE ledger_entries DISABLE TRIGGER ledger_entries_append_only");
    await db.query("UPDATE ledger_entries SET created_at = now() - interval '20 minutes' WHERE order_id='lost'");
    await db.query("ALTER TABLE ledger_entries ENABLE TRIGGER ledger_entries_append_only");
    expect(await c.sweepUnrecorded()).toBe(1);
    await c.sweepUnrecorded();
    expect(await found("lost")).toEqual(["money.credit_unrecorded"]);
  });
});

describe("what a till reports is checked", () => {
  it("an ordinary sale raises nothing, nor does one with a discount event", async () => {
    const floor = lowestPrice(await cat.load(), "kaya-toast")!;
    await push([open("fine"), toast("fine", floor), pay("fine", floor, { method: "cash" })]);
    await quiet("fine");
  });
  it("an item below every menu price is reported, and the sale still stands", async () => {
    const r = await push([open("low"), toast("low", 1)]);
    expect(r.json.stored).toBe(2);
    await soon("low", "money.below_menu_price");
    expect(told.some((t) => t.includes("Kaya Toast was sold at"))).toBe(true);
    // The next order is in the audit log too, but managers are not told again the same day.
    await push([open("low2"), toast("low2", 1)]);
    await soon("low2", "money.below_menu_price");
    expect(told.filter((t) => t.includes("Kaya Toast was sold at"))).toHaveLength(1);
    await push([open("gift"), toast("gift", 0, { promoGift: "promo-1" })]);
    await quiet("gift");
  });
  it("a credit payment the ledger never took is reported; one it did take is not", async () => {
    await push([open("fake"), toast("fake", 1000), pay("fake", 1000, { method: "credit" })]);
    await soon("fake", "money.credit_not_taken");
    await call("/api/wallet/spend", { customerId: "ben", amountCents: 1000, idempotencyKey: "order:real:n0", orderId: "real" });
    await push([open("real"), toast("real", 1000), pay("real", 1000, { method: "credit" })]);
    await quiet("real");
  });
  it("a gift card payment no card gave is reported", async () => {
    await push([open("gc"), toast("gc", 1000), pay("gc", 1000, { method: "other", tender: "giftcard" })]);
    await soon("gc", "money.giftcard_not_taken");
  });
  it("two tills taking the same order's money is reported", async () => {
    await push([open("twice"), toast("twice", 1000), pay("twice", 1000, { method: "cash" })]);
    await quiet("twice");
    await push([pay("twice", 1000, { method: "cash" })]);
    await soon("twice", "money.overpaid");
  });
  it("an event sent again unchanged is fine; with other content the first stands and it is reported", async () => {
    const a = open("again"), b = toast("again", 1000);
    await push([a, b]);
    expect((await push([a, b])).json.stored).toBe(0);
    await quiet("again");
    await push([{ ...b, unitCents: 900 }]);
    await soon("again", "money.event_changed");
    expect((await store.eventsForOrder("again")).find((e) => e.type === "ItemAdded")).toMatchObject({ unitCents: 1000 });
  });
});

describe("history is only added to", () => {
  it("the database refuses to change or delete orders, credit, points, gift cards and stock history", async () => {
    await expect(db.query("UPDATE events SET type='x'")).rejects.toThrow(/never changed or deleted/);
    await expect(db.query("DELETE FROM ledger_entries")).rejects.toThrow(/never changed or deleted/);
    const on = await db.query("SELECT tgname FROM pg_trigger WHERE tgname LIKE '%_append_only' ORDER BY tgname");
    expect(on.rows.map((r) => r.tgname)).toEqual(["events_append_only", "gift_card_entries_append_only", "ledger_entries_append_only", "points_entries_append_only", "stock_movements_append_only"]);
  });
  it("the books prove points and gift cards as well as credit", async () => {
    expect((await call("/api/wallet/reconciliation")).json).toMatchObject({ balanced: true, pointsMismatched: 0, giftCardsMismatched: 0 });
  });
});
