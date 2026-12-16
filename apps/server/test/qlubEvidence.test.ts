import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PRESETS, awaitingOnlinePayment, newId, orderTotals, reduceOrder, visibleToKitchen, type OrderEvent } from "@pos/core";
import { buildApp } from "../src/app.js";
import { createStaff } from "../src/auth.js";
import { PgCatalogStore } from "../src/catalog.js";
import { seedCatalog } from "../src/catalogSeed.js";
import { createEnrollmentCode, enroll } from "../src/devices.js";
import type { Integrations } from "../src/integrations.js";
import { PgEventStore } from "../src/pgStore.js";
import { qlubSignature } from "../src/qlub.js";
import { startTestDb } from "./pg.js";
import type { Db } from "../src/db/pool.js";

// The numbered checks of the list agreed before Qlub's team starts (B1 to B10), then what the document promises in section A. Every call is made the way Qlub makes it.
const base0 = PRESETS.restaurant("bp", "Bailey & Patch", "EV");
const config = { ...base0, pricing: { ...base0.pricing, gstOn: true } };
const integ: Integrations = { publicUrl: "https://shop.example" };
const env = { NODE_ENV: "test", SECRETS_KEY: "ab".repeat(32) } as NodeJS.ProcessEnv;
const KEY = "qlub-api-key", SECRET = "qlub-signing-secret", P = "/api/partner/qlub/v1";
let db: Db, stop: () => Promise<void>, app: Awaited<ReturnType<typeof buildApp>>, store: PgEventStore;
let base = "", device = "", deviceId = "", owner = "", n = 0;

async function call(url: string, o: { method?: string; body?: unknown; bearer?: string; orderKey?: string } = {}) {
  const res = await fetch(base + url, { method: o.method ?? (o.body !== undefined ? "POST" : "GET"), headers: { ...(o.body !== undefined ? { "content-type": "application/json" } : {}), "x-device-token": device, ...(o.orderKey ? { "x-order-key": o.orderKey } : {}), ...(o.bearer ? { authorization: `Bearer ${o.bearer}` } : {}) }, body: o.body !== undefined ? JSON.stringify(o.body) : undefined });
  return { status: res.status, json: (await res.json().catch(() => null)) as any };
}
async function qlub(path: string, body?: unknown, over: { key?: string; secret?: string; at?: number; signedBody?: string } = {}) {
  const raw = body === undefined ? "" : JSON.stringify(body), full = P + path, timestamp = String(over.at ?? Math.floor(Date.now() / 1000)), method = body === undefined ? "GET" : "POST";
  const signature = qlubSignature(over.secret ?? SECRET, { timestamp, method, path: full, body: over.signedBody ?? raw });
  const res = await fetch(base + full, { method, headers: { authorization: `Bearer ${over.key ?? KEY}`, "x-qlub-timestamp": timestamp, "x-qlub-signature": signature, ...(raw ? { "content-type": "application/json" } : {}) }, body: raw || undefined });
  return { status: res.status, json: (await res.json().catch(() => null)) as any };
}
const push = async (orderId: string, ...bodies: Array<Record<string, unknown>>) => {
  const r = await call("/api/sync/push", { body: { events: bodies.map((b) => ({ id: newId(), orderId, deviceId, ts: Date.now(), seq: ++n, ...b })) } });
  expect(r.status).toBe(200);
};
const item = (name: string, unitCents: number, qty = 1, more: object = {}) => ({ type: "ItemAdded", lineId: newId(), productId: "kaya-toast", name, unitCents, qty, ...more });
async function order(spot: string, release = true, items: Array<Record<string, unknown>> = [item("Chicken Rice", 1000, 2)]) {
  const id = newId();
  await push(id, { type: "OrderOpened", fulfilment: "dine_in", spot, queueNumber: "A001" }, ...items, ...(release ? [{ type: "BillReleased", byName: "Wai" }] : []));
  return id;
}
const state = async (id: string) => reduceOrder(id, (await store.eventsForOrder(id)) as OrderEvent[])!;
const read = async (id: string) => (await qlub(`/orders/${id}?country_code=sg&restaurant_code=EV`)).json;
const pay = (id: string, paymentId: string, amount: number, more: object = {}) => qlub("/payments", { payment_id: paymentId, outlet_id: "EV", order_id: id, currency: "SGD", paid_amount: amount, status: "paid", ...more });
const audits = async (action: string, orderId: string) => (await db.query("SELECT detail FROM audit_log WHERE action=$1 AND detail->>'orderId'=$2", [action, orderId])).rows.map((r) => r.detail);
const worked = (j: any) => { const sum = (xs: any[], k: string) => xs.reduce((t, x) => t + x[k], 0); return j.subtotal - sum(j.items.flatMap((i: any) => i.discounts), "discount_amount") - sum(j.discounts, "discount_amount") + sum(j.fees, "fee_amount") + sum(j.taxes.filter((t: any) => !t.included), "tax_amount"); };
const sweep = () => (app as unknown as { qlubCancelUnpaid: () => Promise<number> }).qlubCancelUnpaid();
/** A customer's own QR order, sent to the payment page. */
async function online(payOnline = true) {
  const j = (await call("/api/shop/orders", { body: { channelId: "take-away", items: [{ productId: "kaya-toast", qty: 2 }], customerPhone: "9123 4567", payOnline } })).json;
  return { id: j.orderId as string, key: j.orderKey as string };
}
/** As if the customer had been sent to the page this long ago (15 minutes to pay). */
const ago = (id: string, minutes: number) =>
  store.append([{ id: newId(), orderId: id, deviceId: "shop", ts: Date.now(), seq: Date.now(), type: "OnlinePaymentStarted", provider: "qlub", until: Date.now() + (15 - minutes) * 60_000 } as unknown as OrderEvent], "EV");

beforeAll(async () => {
  ({ db, stop } = await startTestDb());
  const cat = new PgCatalogStore(db, "bp");
  await cat.ensureSeeded(seedCatalog());
  store = new PgEventStore(db, "bp", "EV");
  app = await buildApp({ config, db, logger: false, store, catalog: cat, catalogAdmin: cat, integrations: integ, env });
  await app.listen({ port: 0, host: "127.0.0.1" });
  base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
  const c = await createEnrollmentCode(db, { merchantId: "bp", outletId: "EV", createdBy: null });
  device = (await enroll(db, "bp", c.code, "Till"))!.token;
  deviceId = (await db.query("SELECT id FROM devices WHERE merchant_id='bp'")).rows[0].id;
  await createStaff(db, { merchantId: "bp", code: "OWN", name: "Olive", role: "owner", pin: "555555" });
  owner = (await call("/api/auth/login", { body: { code: "OWN", pin: "555555" } })).json.token;
  await call("/api/settings/providers/qlub", { method: "PUT", body: { apiKey: KEY, signingSecret: SECRET, redirectKey: "pub", mode: "test" }, bearer: owner });
  await call("/api/settings/qlub/EV", { method: "PUT", body: { payAtTable: true, redirect: true }, bearer: owner });
}, 120_000);
afterAll(async () => { await app?.close(); await stop?.(); });

describe("B. test evidence", () => {
  it("B1 split bill: two part payments, the balance right after each", async () => {
    const id = await order("Table 1"), total = (await read(id)).total as number, half = Math.round(total * 50) / 100, rest = Math.round((total - half) * 100) / 100;
    expect((await pay(id, "b1-a", half)).json).toMatchObject({ amount_paid: half, amount_due: rest });
    expect(await read(id)).toMatchObject({ payment_status: "partially_paid", payable: true, amount_due: rest });
    expect((await pay(id, "b1-b", rest)).json).toMatchObject({ amount_paid: total, amount_due: 0 });
    expect(await read(id)).toMatchObject({ order_status: "closed", payment_status: "paid", payable: false, not_payable_reason: "ORDER_ALREADY_CLOSED" });
  });
  it("B2 the same payment_id twice: recorded once, 200 with the current balance", async () => {
    const id = await order("Table 1"), total = (await read(id)).total;
    await pay(id, "b2", 5);
    await pay(id, "b2-other", 3);
    const again = await pay(id, "b2", 5);
    expect(again.status).toBe(200);
    expect(again.json.amount_due).toBeCloseTo(total - 8, 5);
    expect((await state(id)).payments).toHaveLength(2);
  });
  it("B3 the same payment_id with another amount: 409 PAYMENT_CONFLICT, nothing recorded", async () => {
    const id = await order("Table 1");
    await pay(id, "b3", 5);
    expect(await pay(id, "b3", 6)).toMatchObject({ status: 409, json: { error: "PAYMENT_CONFLICT" } });
    expect((await state(id)).payments).toHaveLength(1);
  });
  it("B4 more than is owed: 409 AMOUNT_EXCEEDS_DUE, nothing recorded, managers have it in the log; also when two pay at once", async () => {
    const id = await order("Table 1"), total = (await read(id)).total;
    expect(await pay(id, "b4", Math.round(total * 100 + 1) / 100)).toMatchObject({ status: 409, json: { error: "AMOUNT_EXCEEDS_DUE" } });
    expect((await state(id)).payments).toEqual([]);
    expect(await audits("qlub.payment_refused", id)).toHaveLength(1);
    const most = Math.round(total * 80) / 100, r = await Promise.all([pay(id, "b4-x", most), pay(id, "b4-y", most)]);
    expect(r.map((x) => x.status).sort()).toEqual([200, 409]);
    expect(r.find((x) => x.status === 409)!.json.error).toBe("AMOUNT_EXCEEDS_DUE");
  });
  it("B5 a bill not released: Get order says payable false, the payment is refused, and it is payable the moment staff release it", async () => {
    const id = await order("Table 12", false);
    expect((await qlub("/tables/Table%2012/orders?restaurant_code=EV")).json.data).toEqual([]);
    expect(await qlub(`/orders/${id}?restaurant_code=EV`)).toMatchObject({ status: 200, json: { order_status: "open", payable: false, not_payable_reason: "PAYMENT_NOT_RELEASED" } });
    expect(await pay(id, "b5", 5)).toMatchObject({ status: 409, json: { error: "PAYMENT_NOT_RELEASED" } });
    expect((await state(id)).payments).toEqual([]);
    await push(id, { type: "BillReleased" });
    expect((await qlub("/tables/Table%2012/orders?restaurant_code=EV")).json.data).toMatchObject([{ order_id: id, payable: true }]);
  });
  it("B6 the bill changes after the guest opened it: locked, refused, and right again after staff release it; a discount lowers what is owed", async () => {
    const id = await order("Table 1"), before = await read(id);
    await push(id, item("Tea", 300));
    expect(await read(id)).toMatchObject({ payable: false, not_payable_reason: "PAYMENT_NOT_RELEASED" });
    expect((await pay(id, "b6", before.amount_due)).json.error).toBe("PAYMENT_NOT_RELEASED");
    await push(id, { type: "BillReleased" });
    const after = await read(id);
    expect(after.payable).toBe(true);
    expect(after.amount_due).toBeGreaterThan(before.amount_due);
    await push(id, { type: "DiscountApplied", discountId: "d", scope: "bill", kind: "percent", value: 50, reason: "Regular" });
    expect((await pay(id, "b6-1", after.amount_due)).json.error).toBe("AMOUNT_EXCEEDS_DUE");
    const now = await read(id);
    expect((await pay(id, "b6-2", now.amount_due)).json.amount_due).toBe(0);
  });
  it("B7 a closed or cancelled order: 422 ORDER_ALREADY_CLOSED", async () => {
    const paid = await order("Table 1"), off = await order("Table 1");
    await pay(paid, "b7", (await read(paid)).total);
    await push(off, { type: "StageSet", stage: "cancelled" });
    for (const [id, p] of [[paid, "b7-2"], [off, "b7-3"]] as const) expect(await pay(id, p, 1)).toMatchObject({ status: 422, json: { error: "ORDER_ALREADY_CLOSED" } });
    expect((await state(off)).payments).toEqual([]);
  });
  it("B8 a changed body, an old time, a wrong secret or a wrong key: refused", async () => {
    const id = await order("Table 1"), body = { payment_id: "b8", outlet_id: "EV", order_id: id, paid_amount: 5 };
    expect(await qlub("/payments", body, { signedBody: JSON.stringify({ ...body, paid_amount: 1 }) })).toMatchObject({ status: 403, json: { error: "INVALID_SIGNATURE" } });
    expect((await qlub("/payments", body, { at: Math.floor(Date.now() / 1000) - 301 })).status).toBe(403);
    expect((await qlub("/payments", body, { secret: "wrong" })).status).toBe(403);
    expect((await qlub("/payments", body, { key: "wrong" })).status).toBe(401);
    expect((await state(id)).payments).toEqual([]);
  });
  it("B9 QR redirection: failing, leaving, or only coming back to the return address never marks the order paid", async () => {
    const { id, key } = await online();
    const url = new URL((await call(`/api/shop/orders/${id}/pay`, { body: { method: "card" }, orderKey: key })).json.url);
    for (const u of [url.searchParams.get("success_uri")!, url.searchParams.get("failure_uri")!]) {
      await fetch(base + new URL(u).pathname + "?status=success&payment_id=fake");
      expect((await call(`/api/shop/orders/${id}`, { orderKey: key })).json).toMatchObject({ paidCents: 0, status: "received" });
    }
    expect(await pay(id, "b9-failed", 1, { status: "failed" })).toMatchObject({ status: 400 });
    expect((await state(id)).payments).toEqual([]);
    const j = (await qlub(`/orders/${id}`)).json;
    expect(j).toMatchObject({ payable: true });
    expect(j.payable_until).toMatch(/\+08:00$/);
    expect((await qlub("/payments", { transaction_id: "b9", order_id: id, amount: j.amount_due })).status).toBe(200);
    expect((await call(`/api/shop/orders/${id}`, { orderKey: key })).json).toMatchObject({ paidCents: j.total * 100, payBy: null });
  });
  it("B10 promotion, discount, service charge and GST (added and inside the price) all add up to amount_due", async () => {
    const rice = item("Chicken Rice", 1050, 2, { taxInclusive: false });
    const id = newId();
    await push(id, { type: "OrderOpened", fulfilment: "dine_in", spot: "Table 1", queueNumber: "A010", serviceCharge: true, taxOn: true, serviceRate: 0.1 }, rice,
      { type: "PromotionsApplied", applied: [{ promotionId: "p", name: "Lunch promotion", kind: "discount", savingCents: 200, merchantCents: 200, supplierCents: 0, lines: [{ lineId: rice.lineId, cents: 200 }] }] }, { type: "BillReleased" });
    const j = await read(id);
    expect(j).toMatchObject({ subtotal: 21, fees: [{ fee_name: "Service charge", fee_amount: 1.9 }], total: 22.78, amount_due: 22.78 });
    expect(j.taxes).toMatchObject([{ tax_amount: 1.88, included: false }]);
    expect(worked(j)).toBeCloseTo(22.78, 5);
    await push(id, { type: "DiscountApplied", discountId: "d", scope: "bill", kind: "percent", value: 10, reason: "Regular" });
    const k = await read(id);
    expect(k.discounts).toHaveLength(1);
    expect(worked(k)).toBeCloseTo(k.amount_due, 5);
    const inside = await order("Table 1", true, [item("Set lunch", 1090, 1, { taxInclusive: true })]), m = await read(inside);
    expect(m.taxes.some((t: any) => t.included && t.tax_amount > 0)).toBe(true);
    expect(worked(m)).toBeCloseTo(m.amount_due, 5);
    expect(Math.round(m.amount_due * 100)).toBe(orderTotals(await state(inside), config).total);
  });
});

describe("A2 an order being paid online", () => {
  it("is not for the kitchen, even accepted, until it is paid; then it is an ordinary new order", async () => {
    const { id } = await online();
    expect(awaitingOnlinePayment(await state(id), config)).toBe(true);
    await push(id, { type: "OrderAccepted" });
    expect(visibleToKitchen(await state(id), config)).toBe(false);
    await qlub("/payments", { payment_id: "a2", order_id: id, paid_amount: (await qlub(`/orders/${id}`)).json.amount_due });
    const s = await state(id);
    expect([awaitingOnlinePayment(s, config), visibleToKitchen(s, config)]).toEqual([false, true]);
  });
  it("is cancelled when it is not paid in time, and a payment after that is refused and can be refunded", async () => {
    const { id, key } = await online();
    await ago(id, 16);
    expect((await qlub(`/orders/${id}`)).json).toMatchObject({ payable: false, not_payable_reason: "PAYMENT_TIME_OVER" });
    await sweep();
    expect((await state(id)).stage).toBe("open"); // a payment on its way still has two minutes
    await ago(id, 18);
    expect(await sweep()).toBe(1);
    expect(await sweep()).toBe(0);
    expect((await call(`/api/shop/orders/${id}`, { orderKey: key })).json).toMatchObject({ status: "cancelled", cancelledUnpaid: true, payBy: null });
    expect(await qlub("/payments", { payment_id: "late", order_id: id, paid_amount: 1 })).toMatchObject({ status: 422 });
    expect((await qlub("/payments/late")).json).toMatchObject({ status: "refused", refused_reason: "ORDER_ALREADY_CLOSED", refunded_amount: 0 });
    expect((await qlub("/payments/late/refunds", { refund_id: "late-r", amount: 1 })).json).toMatchObject({ success: true, refunded_amount: 1 });
    expect((await state(id)).refunds ?? []).toEqual([]);
  });
  it("is left alone when partly paid (a manager is told once), when staff took it to the counter, or when it was never sent to pay", async () => {
    const part = await online(), counter = await online(), plain = await online(false);
    await qlub("/payments", { payment_id: "part", order_id: part.id, paid_amount: 1 });
    await ago(part.id, 30); await ago(counter.id, 30);
    await push(counter.id, { type: "OnlinePaymentEnded", byName: "Wai" });
    await sweep(); await sweep();
    for (const o of [part, counter, plain]) expect((await state(o.id)).stage).toBe("open");
    expect(await audits("qlub.part_paid", part.id)).toHaveLength(1);
  });
  it("lets the outlet choose the time to pay", async () => {
    expect((await call("/api/settings/qlub/EV", { method: "PUT", body: { payMinutes: 3 }, bearer: owner })).status).toBe(400);
    expect((await call("/api/settings/qlub/EV", { method: "PUT", body: { payMinutes: 30 }, bearer: owner })).json.outlets[0].payMinutes).toBe(30);
    const s = await state((await online()).id);
    expect(s.payOnline!.until - s.payOnline!.at).toBe(30 * 60_000);
  });
});

describe("an outlet with its own service charge", () => {
  it("the customer's page, the order and Qlub all work by that outlet's rate", async () => {
    expect((await call("/api/outlets/EV", { method: "PUT", body: { name: "EV", serviceRatePct: 10 }, bearer: owner })).status).toBe(200);
    expect((await (await fetch(`${base}/api/config?outlet=EV`)).json() as any).pricing.serviceRate).toBe(0.1);
    expect((await (await fetch(`${base}/api/config?outlet=`)).json() as any).pricing.serviceRate).toBe(0.1);
    const { id, key } = await online();
    expect((await call(`/api/shop/orders/${id}`, { orderKey: key })).json.totalCents).toBe(Math.round((await qlub(`/orders/${id}`)).json.total * 100));
    await call("/api/outlets/EV", { method: "PUT", body: { name: "EV", serviceRatePct: null }, bearer: owner });
  });
});

describe("A3, A4 changes after a payment, refunds and reconciliation", () => {
  it("tells managers to give money back when the bill is lowered below what was paid", async () => {
    const id = await order("Table 1"), total = (await read(id)).total;
    await pay(id, "a3", Math.round(total * 80) / 100);
    await push(id, { type: "DiscountApplied", discountId: "d", scope: "bill", kind: "percent", value: 50, reason: "Regular" });
    for (let i = 0; i < 40 && !(await audits("money.overpaid", id)).length; i++) await new Promise((r) => setTimeout(r, 50));
    expect(await audits("money.overpaid", id)).toHaveLength(1);
    expect(await read(id)).toMatchObject({ amount_due: 0, order_status: "closed" });
  });
  it("an item added after a part payment, or after the bill was paid: what was paid stays, and only the rest is owed after a new release", async () => {
    const id = await order("Table 1"), total = Math.round((await read(id)).total * 100);
    await pay(id, "add-1", 5);
    await push(id, item("Tea", 300));
    expect(await read(id)).toMatchObject({ payable: false, amount_paid: 5, payment_status: "partially_paid" });
    await push(id, { type: "BillReleased" });
    const more = await read(id);
    expect(Math.round(more.amount_due * 100)).toBe(Math.round(more.total * 100) - 500);
    expect(more.total * 100).toBeGreaterThan(total);
    await pay(id, "add-2", more.amount_due);
    await push(id, item("Tea", 300));
    const again = await read(id);
    expect(again).toMatchObject({ order_status: "open", payable: false, not_payable_reason: "PAYMENT_NOT_RELEASED" });
    expect(again.amount_due).toBeCloseTo(again.total - more.total, 5);
  });
  it("a till that was offline took cash for a bill Qlub was also paid for: managers are told, and Qlub's refund puts it right", async () => {
    const id = await order("Table 1"), total = Math.round((await read(id)).total * 100);
    await pay(id, "off-1", total / 100);
    await push(id, { type: "PaymentRecorded", paymentId: newId(), method: "cash", amountCents: total, confirmed: true });
    for (let i = 0; i < 40 && !(await audits("money.overpaid", id)).length; i++) await new Promise((r) => setTimeout(r, 50));
    expect(await audits("money.overpaid", id)).toMatchObject([{ totalCents: total, paidCents: total * 2 }]);
    await qlub("/payments/off-1/refunds", { refund_id: "off-r", amount: total / 100 });
    expect(await read(id)).toMatchObject({ order_status: "closed", payment_status: "paid", amount_paid: total / 100 });
  });
  it("a paid QR order staff turn down: managers are told to refund it, and the customer is not told it is refunded before it is", async () => {
    const { id, key } = await online();
    const due = (await qlub(`/orders/${id}`)).json.amount_due;
    await qlub("/payments", { payment_id: "down", order_id: id, paid_amount: due, tip_amount: 2 });
    await push(id, { type: "StageSet", stage: "cancelled" });
    for (let i = 0; i < 40 && !(await audits("money.overpaid", id)).length; i++) await new Promise((r) => setTimeout(r, 50));
    expect(await audits("money.overpaid", id)).toHaveLength(1);
    expect((await call(`/api/shop/orders/${id}`, { orderKey: key })).json.refundDue).toBe(true);
    expect(JSON.stringify((await call(`/api/orders/${id}/trail`, { bearer: owner })).json)).toMatch(/tip S?\$?2\.00, not part of the bill/);
    await qlub("/payments/down/refunds", { refund_id: "down-r", amount: due });
    expect((await call(`/api/shop/orders/${id}`, { orderKey: key })).json.refundDue).toBe(false);
  });
  it("records a refund once, part then the rest, then a chargeback; the bill stays closed", async () => {
    const id = await order("Table 1"), total = (await read(id)).total as number;
    await pay(id, "a4", total);
    const back = (refund_id: string, amount: number, type = "refund") => qlub("/payments/a4/refunds", { refund_id, amount, type, reason: "Cold food" });
    expect((await back("r1", 5)).json).toMatchObject({ refunded_amount: 5 });
    expect((await back("r1", 5)).json).toMatchObject({ refunded_amount: 5 });
    expect((await back("r1", 6)).json.error).toBe("REFUND_CONFLICT");
    expect((await back("r2", total)).json.error).toBe("AMOUNT_EXCEEDS_PAID");
    expect(await read(id)).toMatchObject({ order_status: "closed", payment_status: "partially_refunded", payable: false, amount_due: 0, refunds: [{ id: "r1", amount: 5 }] });
    expect((await back("r3", Math.round((total - 5) * 100) / 100, "chargeback")).status).toBe(200);
    expect(await read(id)).toMatchObject({ payment_status: "refunded", order_status: "closed" });
    expect((await state(id)).refunds!.reduce((t, r) => t + r.amountCents, 0)).toBe(Math.round(total * 100));
    expect((await qlub("/payments/a4")).json).toMatchObject({ status: "recorded", paid_amount: total, refunded_amount: total });
    expect((await qlub("/payments/none/refunds", { refund_id: "x", amount: 1 })).json.error).toBe("PAYMENT_NOT_FOUND");
    expect((await qlub("/payments/none")).status).toBe(404);
  });
  it("does not count twice a refund staff already wrote down", async () => {
    const id = await order("Table 1"), total = Math.round((await read(id)).total * 100);
    await pay(id, "a5", total / 100);
    await push(id, { type: "RefundRecorded", refundId: "staff", paymentId: "qlub:a5", method: "other", amountCents: total, reason: "Void", approvedBy: "x", approvedByName: "Max" });
    expect((await qlub("/payments/a5/refunds", { refund_id: "a5-r", amount: total / 100 })).status).toBe(200);
    expect((await state(id)).refunds!.reduce((t, r) => t + r.amountCents, 0)).toBe(total);
  });
});

describe("A6, A7 what Qlub tests against", () => {
  it("the worked signature in the document", () => {
    const body = '{"payment_id":"pay_1001","order_id":"ord_5001","outlet_id":"MAIN","currency":"SGD","paid_amount":22.78,"status":"paid"}';
    const sig = qlubSignature("example-signing-secret", { timestamp: "1797206400", method: "POST", path: "/sgd/example/api/partner/qlub/v1/payments", body });
    expect(sig).toBe("887beb084d4777b4fe5a718818ac37cfd0468ae854a4715c19fef1486e44847a");
    expect(qlubSignature("example-signing-secret", { timestamp: "1797206400", method: "GET", path: "/sgd/example/api/partner/qlub/v1/tables/Table%205/orders?country_code=sg&restaurant_code=MAIN&order_status=open", body: "" })).toBe("3ca087862505196d5ec638d1dec0c6e04a3a520820843eff92e4a2c7bffff2aa");
  });
  it("practice bills with nobody at a till, only with test keys", async () => {
    const b = (await qlub("/test/bills", { outlet_id: "EV", table_id: "Table 3", released: false })).json;
    expect(b).toMatchObject({ success: true, table_id: "Table 3", payable: false });
    const act = (action: string) => qlub(`/test/bills/${b.order_id}`, { action });
    expect((await act("release")).json.payable).toBe(true);
    expect((await read(b.order_id)).items[0].modifiers).toEqual([{ modifier_name: "Extra Chicken", modifier_quantity: 1 }]);
    expect((await act("add_item")).json.payable).toBe(false);
    expect((await act("release")).json.payable).toBe(true);
    expect((await act("cancel")).json.payment_status).toBe("cancelled");
    expect((await qlub(`/test/bills/${await order("Table 1")}`, { action: "cancel" })).status).toBe(404);
    expect((await qlub("/test/bills", { outlet_id: "ZZ", table_id: "Table 3" })).json.error).toBe("TABLE_NOT_FOUND");
    await call("/api/settings/providers/qlub", { method: "PUT", body: { apiKey: KEY, signingSecret: SECRET, mode: "live" }, bearer: owner });
    expect((await qlub("/test/bills", { outlet_id: "EV", table_id: "Table 3" })).status).toBe(404);
  });
});
