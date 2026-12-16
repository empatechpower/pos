import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PRESETS, newId, orderTotals, reduceOrder, type OrderEvent } from "@pos/core";
import { createServer } from "node:http";
import { buildApp } from "../src/app.js";
import { createStaff } from "../src/auth.js";
import { PgCatalogStore } from "../src/catalog.js";
import { seedCatalog } from "../src/catalogSeed.js";
import { createEnrollmentCode, enroll } from "../src/devices.js";
import type { Integrations } from "../src/integrations.js";
import { PgEventStore } from "../src/pgStore.js";
import { qlubSignature, readMoney } from "../src/qlub.js";
import { dispatcher } from "../src/tenants.js";
import { startTestDb } from "./pg.js";
import type { Db } from "../src/db/pool.js";

// Qlub reads a released bill, takes the guest's payment and tells us: only a signed call, once per payment id, never before staff release it.
const config = PRESETS.restaurant("bp", "Bailey & Patch", "EV");
const env = { NODE_ENV: "test", SECRETS_KEY: "ab".repeat(32) } as NodeJS.ProcessEnv;
const integ: Integrations = { publicUrl: "https://shop.example" };
const KEY = "qlub-api-key", SECRET = "qlub-signing-secret", P = "/api/partner/qlub/v1";
let db: Db, stop: () => Promise<void>, app: Awaited<ReturnType<typeof buildApp>>, store: PgEventStore;
let base = "", device = "", deviceId = "", owner = "", manager = "", n = 0;

async function call(url: string, o: { method?: string; body?: unknown; bearer?: string; orderKey?: string } = {}) {
  const res = await fetch(base + url, { method: o.method ?? (o.body !== undefined ? "POST" : "GET"), headers: { ...(o.body !== undefined ? { "content-type": "application/json" } : {}), "x-device-token": device, ...(o.orderKey ? { "x-order-key": o.orderKey } : {}), ...(o.bearer ? { authorization: `Bearer ${o.bearer}` } : {}) }, body: o.body !== undefined ? JSON.stringify(o.body) : undefined });
  return { status: res.status, json: (await res.json().catch(() => null)) as any };
}
/** A call as Qlub makes it. `over` spoils one part of it. */
async function qlub(path: string, body?: unknown, over: { key?: string; secret?: string; at?: number; signedPath?: string; signedBody?: string; origin?: string; prefix?: string } = {}) {
  const raw = body === undefined ? "" : JSON.stringify(body), full = `${over.prefix ?? ""}${P}${path}`, timestamp = String(over.at ?? Math.floor(Date.now() / 1000));
  const signature = qlubSignature(over.secret ?? SECRET, { timestamp, method: body === undefined ? "GET" : "POST", path: over.signedPath ?? full, body: over.signedBody ?? raw });
  const res = await fetch((over.origin ?? base) + full, { method: body === undefined ? "GET" : "POST", headers: { authorization: `Bearer ${over.key ?? KEY}`, "x-qlub-timestamp": timestamp, "x-qlub-signature": signature, ...(raw ? { "content-type": "application/json" } : {}) }, body: raw || undefined });
  return { status: res.status, json: (await res.json().catch(() => null)) as any };
}
const push = async (orderId: string, ...bodies: Array<Record<string, unknown>>) => {
  const r = await call("/api/sync/push", { body: { events: bodies.map((b) => ({ id: newId(), orderId, deviceId, ts: Date.now(), seq: ++n, ...b })) } });
  expect(r.status).toBe(200);
};
const item = (name: string, unitCents: number, qty = 1) => ({ type: "ItemAdded", lineId: newId(), productId: "kaya-toast", name, unitCents, qty });
async function order(spot: string, release = true, ...items: ReturnType<typeof item>[]) {
  const id = newId();
  await push(id, { type: "OrderOpened", fulfilment: "dine_in", spot, queueNumber: "A001" }, ...(items.length ? items : [item("Chicken Rice", 1000, 2)]), ...(release ? [{ type: "BillReleased", byName: "Wai" }] : []));
  return id;
}
const state = async (id: string) => reduceOrder(id, (await store.eventsForOrder(id)) as OrderEvent[])!;
const pay = (id: string, paymentId: string, amount: unknown, more: Record<string, unknown> = {}) => qlub("/payments", { payment_id: paymentId, outlet_id: "EV", table_id: "1", order_id: id, currency: "SGD", paid_amount: amount, tip_amount: 0, payment_method: "qlub", status: "paid", ...more });
const list = (table: string, status = "open", code = "EV") => qlub(`/tables/${encodeURIComponent(table)}/orders?country_code=sg&restaurant_code=${code}&order_status=${status}`);
const read = (id: string) => qlub(`/orders/${id}?country_code=sg&restaurant_code=EV`);

beforeAll(async () => {
  ({ db, stop } = await startTestDb());
  const cat = new PgCatalogStore(db, "bp");
  await cat.ensureSeeded(seedCatalog());
  store = new PgEventStore(db, "bp", "EV");
  app = await buildApp({ config, db, logger: false, store, catalog: cat, catalogAdmin: cat, integrations: integ, env });
  await app.listen({ port: 0, host: "127.0.0.1" });
  base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
  const c = await createEnrollmentCode(db, { merchantId: "bp", outletId: "EV", createdBy: null });
  const e = (await enroll(db, "bp", c.code, "Till"))!;
  device = e.token;
  deviceId = (await db.query("SELECT id FROM devices WHERE merchant_id='bp'")).rows[0].id;
  await createStaff(db, { merchantId: "bp", code: "OWN", name: "Olive", role: "owner", pin: "555555" });
  await createStaff(db, { merchantId: "bp", code: "MGR", name: "Max", role: "manager", pin: "444444" });
  owner = (await call("/api/auth/login", { body: { code: "OWN", pin: "555555" } })).json.token;
  manager = (await call("/api/auth/login", { body: { code: "MGR", pin: "444444" } })).json.token;
}, 120_000);
afterAll(async () => { await app?.close(); await stop?.(); });

describe("switching it on", () => {
  it("is off until the keys are saved and the outlet switches it on; the till is told", async () => {
    expect((await qlub("/orders/x")).status).toBe(401);
    expect((await call("/api/settings/floor", { bearer: manager })).json.payAtTable).toBe(false);
    expect((await call("/api/settings/providers/qlub", { method: "PUT", body: { apiKey: KEY, signingSecret: SECRET, mode: "test" }, bearer: owner })).status).toBe(200);
    expect((await list("Table 1")).json.error).toBe("TABLE_NOT_FOUND");
    const r = await call("/api/settings/qlub/EV", { method: "PUT", body: { payAtTable: true }, bearer: owner });
    expect(r.json).toMatchObject({ ready: true, redirectReady: false, address: `https://shop.example${P}`, outlets: [{ id: "EV", payAtTable: true, redirect: false }] });
    expect(JSON.stringify(r.json)).not.toContain(SECRET);
    expect((await call("/api/settings/floor", { bearer: manager })).json.payAtTable).toBe(true);
    expect((await call("/api/settings/qlub/NOPE", { method: "PUT", body: {}, bearer: owner })).status).toBe(404);
  });
});

describe("who may call", () => {
  it("needs the key and a fresh signature over the address and the body", async () => {
    const id = await order("Table 1");
    const q = `/orders/${id}?country_code=sg&restaurant_code=EV`;
    expect((await qlub(q)).status).toBe(200);
    expect((await qlub(q, undefined, { key: "wrong" })).json.error).toBe("UNAUTHORIZED");
    expect((await qlub(q, undefined, { secret: "wrong" })).status).toBe(403);
    expect((await qlub(q, undefined, { at: Math.floor(Date.now() / 1000) - 400 })).json.error).toBe("INVALID_SIGNATURE");
    expect((await qlub(q, undefined, { signedPath: `${P}/orders/${id}` })).status).toBe(403);
    expect((await qlub("/payments", { payment_id: "x", order_id: id, outlet_id: "EV", paid_amount: 1 }, { signedBody: "{}" })).status).toBe(403);
    expect((await state(id)).payments).toEqual([]);
  });
  it("is signed over the whole address where the shop is reached by a path", async () => {
    const front = createServer(dispatcher(new Map(), (_q, s) => { s.end(); }, false, new Map([["bp", { currency: "sgd", handler: (q, s) => void app.server.emit("request", q, s) }]])));
    await new Promise<void>((r) => front.listen(0, "127.0.0.1", r));
    const origin = `http://127.0.0.1:${(front.address() as { port: number }).port}`, id = await order("Table 1");
    const q = `/orders/${id}?country_code=sg&restaurant_code=EV`;
    expect((await qlub(q, undefined, { origin, prefix: "/sgd/bp" })).status).toBe(200);
    expect((await qlub(q, undefined, { origin, prefix: "/sgd/bp", signedPath: P + q })).status).toBe(403);
    await new Promise((r) => front.close(r));
  });
});

describe("the bill", () => {
  it("is listed only once released, and locked again when something is added", async () => {
    const id = await order("Table 2", false);
    expect((await list("Table 2")).json).toEqual({ data: [] });
    expect((await read(id)).json).toMatchObject({ payable: false, not_payable_reason: "PAYMENT_NOT_RELEASED" });
    expect((await pay(id, "early", 5)).json.error).toBe("PAYMENT_NOT_RELEASED");
    await push(id, { type: "BillReleased" });
    expect((await list("table 2")).json.data).toMatchObject([{ order_id: id, order_number: "A001", table_id: "Table 2", order_status: "open", payment_status: "unpaid", currency: "SGD", closed_at: null }]);
    await push(id, item("Tea", 200));
    expect((await list("Table 2")).json.data).toEqual([]);
    expect((await read(id)).json.payable).toBe(false);
    await push(id, { type: "BillReleased" });
    await push(id, { type: "BillLocked" });
    expect((await state(id)).releasedAt).toBeUndefined();
  });
  it("adds up to the total, with discounts and charges named", async () => {
    const rice = item("Chicken Rice", 1050, 2), id = await order("Table 3", false, rice, item("Tea", 300));
    await push(id, { type: "PromotionsApplied", applied: [{ promotionId: "p", name: "Lunch deal", kind: "discount", savingCents: 200, merchantCents: 200, supplierCents: 0, lines: [{ lineId: rice.lineId, cents: 200 }] }] },
      { type: "DiscountApplied", discountId: "d1", scope: "bill", kind: "percent", value: 10, reason: "Regular customer" }, { type: "BillReleased" });
    const j = (await read(id)).json, sum = (xs: any[], k: string) => xs.reduce((t, x) => t + x[k], 0);
    expect(j.items[0]).toMatchObject({ item_name: "Chicken Rice", item_quantity: 2, item_unit_price: 10.5, item_total_price: 21, discounts: [{ discount_name: "Lunch deal", discount_amount: 2 }] });
    const worked = j.subtotal - sum(j.items.flatMap((i: any) => i.discounts), "discount_amount") - sum(j.discounts, "discount_amount") + sum(j.fees, "fee_amount") + sum(j.taxes.filter((t: any) => !t.included), "tax_amount");
    expect(worked).toBeCloseTo(j.total, 5);
    expect(Math.round(j.total * 100)).toBe(orderTotals(await state(id), config).total);
    expect(j.created_at).toMatch(/\+08:00$/);
  });
  it("refuses what it cannot place: no outlet, a wrong outlet or country, an unknown order, a list with no table", async () => {
    const id = await order("Table 4");
    expect((await qlub(`/orders/${id}`)).status).toBe(400);
    expect((await qlub(`/orders/${id}?restaurant_code=ZZ`)).status).toBe(404);
    expect((await qlub(`/orders/${id}?restaurant_code=EV&country_code=my`)).status).toBe(404);
    expect((await read("nope")).json).toMatchObject({ success: false, error: "ORDER_NOT_FOUND" });
    expect((await qlub("/orders?restaurant_code=EV")).status).toBe(400);
    expect((await qlub("/orders?restaurant_code=EV&table_id=Table%204")).json.data).toHaveLength(1);
  });
  it("never offers a shared table tab or a bill split at the till", async () => {
    const id = newId();
    await push(id, { type: "OrderOpened", fulfilment: "dine_in", spot: "Table 5", onTab: true }, item("Tea", 300), { type: "BillReleased" });
    const split = await order("Table 5", false);
    await push(split, { type: "SplitCreated", method: "even", checks: [{ id: "a", totalCents: 1000 }, { id: "b", totalCents: 1000 }] }, { type: "BillReleased" });
    expect((await list("Table 5")).json.data).toEqual([]);
    expect((await pay(id, "tab-1", 3)).status).toBe(404);
  });
});

describe("payments", () => {
  it("records each part once, closes the bill when it is paid, and keeps a tip apart", async () => {
    const id = await order("Table 6"), total = orderTotals(await state(id), config).total, first = 500;
    expect((await qlub(`/orders/${id}/close`, { outlet_id: "EV" })).json.error).toBe("NOT_FULLY_PAID");
    expect((await pay(id, "p1", "5.00")).json).toMatchObject({ success: true, paid_amount: 5, amount_paid: 5, amount_due: (total - first) / 100 });
    expect((await pay(id, "p1", 5)).json).toMatchObject({ success: true, amount_paid: 5 });
    expect((await pay(id, "p1", 6)).json.error).toBe("PAYMENT_CONFLICT");
    expect((await read(id)).json).toMatchObject({ order_status: "open", payment_status: "partially_paid", payments: [{ id: "p1", payment_method: "Qlub", paid: 5, source: "qlub" }] });
    expect((await pay(id, "p2", (total - first) / 100 + 1)).json.error).toBe("AMOUNT_EXCEEDS_DUE");
    expect((await pay(id, "p3", (total - first) / 100, { tip_amount: 2 })).json).toMatchObject({ amount_due: 0, tip_amount: 2 });
    expect((await state(id)).payments.reduce((t, p) => t + p.amountCents, 0)).toBe(total);
    expect((await db.query("SELECT payment_id, tip_cents, refused FROM qlub_payments WHERE order_id=$1 ORDER BY payment_id", [id])).rows).toEqual([{ payment_id: "p1", tip_cents: 0, refused: null }, { payment_id: "p2", tip_cents: 0, refused: "AMOUNT_EXCEEDS_DUE" }, { payment_id: "p3", tip_cents: 200, refused: null }]);
    expect((await qlub(`/orders/${id}/close`, { outlet_id: "EV", paid_amount: total / 100, tip_amount: 2 })).json).toMatchObject({ success: true, order_status: "closed" });
    expect((await pay(id, "p4", 1)).json.error).toBe("ORDER_ALREADY_CLOSED");
    expect((await pay(id, "p3", (total - first) / 100, { tip_amount: 2 })).status).toBe(200);
    expect((await list("Table 6")).json.data).toEqual([]);
    expect((await list("Table 6", "closed")).json.data).toMatchObject([{ order_id: id, payment_status: "paid" }]);
  });
  it("two guests paying the whole bill at the same moment: one is taken, the other is told", async () => {
    const id = await order("Table 7"), total = orderTotals(await state(id), config).total / 100;
    const r = await Promise.all([pay(id, "s1", total), pay(id, "s2", total), pay(id, "s1", total)]);
    expect(r.map((x) => x.status).filter((s) => s === 422)).not.toHaveLength(0);
    expect((await state(id)).payments).toHaveLength(1);
  });
  it("refuses amounts and statuses that are not a payment, and a cancelled order", async () => {
    const id = await order("Table 8");
    for (const bad of [0, -1, 1.234, "abc", null]) expect((await pay(id, "b1", bad)).status).toBe(400);
    expect((await pay(id, "b1", 5, { status: "failed" })).status).toBe(400);
    expect((await pay(id, "b1", 5, { currency: "MYR" })).status).toBe(400);
    expect((await pay(id, "", 5)).status).toBe(400);
    await push(id, { type: "StageSet", stage: "cancelled" });
    expect((await pay(id, "b1", 5)).status).toBe(422);
    expect(readMoney("20.52")).toBe(2052);
  });
});

describe("QR redirection", () => {
  it("sends an online customer to Qlub's page, and records what Qlub says was paid", async () => {
    const placed = (await call("/api/shop/orders", { body: { channelId: "take-away", items: [{ productId: "kaya-toast", qty: 2 }], customerPhone: "9123 4567" } })).json;
    const id = placed.orderId as string;
    expect(placed.orderId).toBeTruthy();
    const go = () => call(`/api/shop/orders/${id}/pay`, { body: { method: "card" }, orderKey: placed.orderKey });
    expect((await go()).json.error).toBe("online_payment_not_available");
    await call("/api/settings/providers/qlub", { method: "PUT", body: { apiKey: KEY, signingSecret: SECRET, redirectKey: "pub", mode: "test" }, bearer: owner });
    expect((await go()).json.error).toBe("online_payment_not_available");
    await call("/api/settings/qlub/EV", { method: "PUT", body: { redirect: true, code: "bp-ev" }, bearer: owner });
    expect((await call("/api/shop/info?outlet=EV")).json.payments.online).toBe(true);
    const u = new URL((await go()).json.url);
    expect(u.origin + u.pathname).toBe("https://api-staging.qlub.cloud/v1/menu/redirect/sg/bp-ev");
    expect(Object.fromEntries(u.searchParams)).toEqual({ key: "pub", id, success_uri: `https://shop.example/shop/order/${id}`, failure_uri: `https://shop.example/shop/order/${id}` });
    const j = (await qlub(`/orders/${id}`)).json;
    expect(j).toMatchObject({ order_id: id, restaurant_code: "bp-ev", table_id: null, order_status: "open" });
    expect((await qlub("/payments", { transaction_id: "t1", order_id: id, amount: j.amount_due })).json).toMatchObject({ success: true, payment_id: "t1", amount_due: 0 });
    expect((await qlub(`/orders/${id}`)).json.payment_status).toBe("paid");
  });
  it("finds the outlet by Qlub's code or our own", async () => {
    const id = await order("Table 9");
    expect((await list("Table 9", "open", "bp-ev")).json.data[0]).toMatchObject({ order_id: id, restaurant_code: "bp-ev" });
    expect((await list("Table 9")).json.data).toHaveLength(1);
  });
});
