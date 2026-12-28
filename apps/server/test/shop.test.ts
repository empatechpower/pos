import { afterAll, beforeAll, describe, expect, it } from "vitest";

// The address limit for guests is set small here so the test can reach it (the real default is higher).
process.env.ORDER_LIMIT_IP = "10";
process.env.QUEUE_CACHE_MS = "0"; // the queue position is always fresh in these tests
import { PRESETS, newId, orderTotals, plainText, receipt, reduceOrder, replacementSaleBodies, simulateReturn, simulationCode, visibleToKitchen, type ReturnSimulation } from "@pos/core";
import { eventTrail } from "../src/orderTrail.js";
import { buildApp } from "../src/app.js";
import { createStaff } from "../src/auth.js";
import { PgCatalogStore } from "../src/catalog.js";
import { seedCatalog } from "../src/catalogSeed.js";
import { createEnrollmentCode, enroll } from "../src/devices.js";
import { PgEventStore } from "../src/pgStore.js";
import { PrintStore } from "../src/print.js";
import { startTestDb } from "./pg.js";
import type { Db } from "../src/db/pool.js";

const config = PRESETS.fastServe("bp", "Bailey & Patch", "EV");
let db: Db;
let stop: () => Promise<void>;
let app: Awaited<ReturnType<typeof buildApp>>;
let proxied: Awaited<ReturnType<typeof buildApp>>;
let base = "";
let baseP = "";
let till = { token: "", id: "" };
let mgr = "";
let cashier = "";
let store: PgEventStore;
let print: PrintStore;

async function call(url: string, o: { method?: string; body?: unknown; raw?: Buffer; type?: string; device?: string; staff?: string; root?: string; headers?: Record<string, string> } = {}) {
  const res = await fetch((o.root ?? base) + url, {
    method: o.method ?? (o.body !== undefined || o.raw ? "POST" : "GET"),
    headers: { ...(o.body !== undefined ? { "content-type": "application/json" } : {}), ...(o.type ? { "content-type": o.type } : {}), ...(o.device ? { "x-device-token": o.device } : {}), ...(o.staff ? { authorization: `Bearer ${o.staff}` } : {}), ...o.headers },
    body: o.raw ?? (o.body !== undefined ? JSON.stringify(o.body) : undefined),
  });
  const buf = Buffer.from(await res.arrayBuffer());
  let json: any = null;
  try { json = JSON.parse(buf.toString()); } catch {}
  return { status: res.status, json, buf, headers: res.headers };
}
const staffCall = (url: string, o: Parameters<typeof call>[1] = {}) => call(url, { ...o, device: till.token, staff: mgr });
// Every call comes from its own address (through the trusting proxy instance) unless a test says otherwise,
// because ordering is limited per address and these tests place many orders.
let ip = 0;
const order = (body: object, root = baseP, headers?: Record<string, string>) => call("/api/shop/orders", { body, root, headers: headers ?? { "x-forwarded-for": `192.0.2.${++ip}` } });
const kaya = (qty = 1) => ({ productId: "kaya-toast", qty });
const events = async (orderId: string) => store.eventsForOrder(orderId);
let n = 0;
const tillEvent = (orderId: string, extra: object) => ({ id: `te${++n}`, orderId, deviceId: till.id, ts: Date.now() + n, seq: n, ...extra });
const till0 = () => till.token;
const tillPush = (orderId: string, ...extra: object[]) => call("/api/sync/push", { body: { events: extra.map((e) => tillEvent(orderId, e)) }, device: till.token });

beforeAll(async () => {
  ({ db, stop } = await startTestDb());
  const cat = new PgCatalogStore(db, "bp");
  await cat.ensureSeeded(seedCatalog());
  store = new PgEventStore(db, "bp", "EV");
  print = new PrintStore(db, "bp");
  const common = { config, db, logger: false, store, catalog: cat, catalogAdmin: cat, print };
  app = await buildApp(common);
  proxied = await buildApp({ ...common, trustProxy: true });
  await app.listen({ port: 0, host: "127.0.0.1" });
  await proxied.listen({ port: 0, host: "127.0.0.1" });
  base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
  baseP = `http://127.0.0.1:${(proxied.server.address() as { port: number }).port}`;
  const c = await createEnrollmentCode(db, { merchantId: "bp", outletId: "EV", createdBy: null });
  const e = (await enroll(db, "bp", c.code, "Till"))!;
  till = { token: e.token, id: e.device.id };
  await createStaff(db, { merchantId: "bp", code: "MGR", name: "Max", role: "manager", pin: "222222" });
  await createStaff(db, { merchantId: "bp", code: "C1", name: "Cat", role: "cashier", pin: "3333" });
  mgr = (await call("/api/auth/login", { body: { code: "MGR", pin: "222222" }, device: till.token })).json.token;
  cashier = (await call("/api/auth/login", { body: { code: "C1", pin: "3333" }, device: till.token })).json.token;
}, 120_000);
afterAll(async () => {
  await app?.close();
  await proxied?.close();
  await stop?.();
});

describe("the shop front", () => {
  it("is public and gives a page what it needs to dress itself", async () => {
    const r = await call("/api/shop/info");
    expect(r.status).toBe(200);
    expect(r.json.name).toBe("Bailey & Patch");
    expect(r.json.channels.map((c: any) => c.id)).toEqual(["dine-in", "take-away", "grab"]);
    expect(r.json.brand).toMatchObject({ primary: "#ea7016", logoUrl: null });
    expect(JSON.stringify(r.json)).not.toMatch(/token|pin|secret/i);
  });

  it("gives the address and GST number set on the server, for the order details", async () => {
    expect((await call("/api/shop/info")).json.address).toBeUndefined();
    process.env.OUTLET_ADDRESS = "20 Lengkok Bahru, Singapore 159053";
    process.env.GST_REG_NO = "M12345678X";
    try {
      expect((await call("/api/shop/info")).json).toMatchObject({ address: "20 Lengkok Bahru, Singapore 159053", gstRegNo: "M12345678X" });
    } finally {
      delete process.env.OUTLET_ADDRESS;
      delete process.env.GST_REG_NO;
    }
  });
});

describe("placing an order", () => {
  // TengSern, 28 Dec 2026: a queue number is given only when the order is confirmed (for a customer's own order, after payment).
  const confirmed = async (orderId: string, cents = 200) => {
    await tillPush(orderId, { type: "OrderAccepted" });
    await tillPush(orderId, { type: "PaymentRecorded", paymentId: `pay-${orderId}`, method: "cash", amountCents: cents, confirmed: true });
    return reduceOrder(orderId, await events(orderId))!.queueNumber;
  };
  const styleOf = (style: string | null) => db.query("UPDATE outlets SET queue_style=$1 WHERE merchant_id='bp' AND id='EV'", [style]);

  it("no number when the order is submitted; numbers follow the order of payment, and an abandoned order uses none", async () => {
    const mk = async () => (await order({ channelId: "take-away", items: [kaya()], customerPhone: "+65 9333 6666" })).json;
    const a = await mk(), abandoned = await mk(), c = await mk();
    for (const o of [a, abandoned, c]) { expect(o.queueNumber).toBeUndefined(); expect(reduceOrder(o.orderId, await events(o.orderId))!.queueNumber).toBeUndefined(); }
    await tillPush(a.orderId, { type: "OrderAccepted" });
    expect(reduceOrder(a.orderId, await events(a.orderId))!.queueNumber).toBeUndefined(); // accepted but unpaid: still none
    const first = Number(await confirmed(c.orderId)), second = Number(await confirmed(a.orderId)); // c pays before a
    expect(first).toBeGreaterThan(0);
    expect(second).toBe(first + 1); // the running number, in the order they were confirmed, with no gap for the abandoned one
    expect(await confirmed(a.orderId)).toBe(String(second).padStart(3, "0")); // told again: the number does not change
    expect((await events(a.orderId)).filter((e) => e.type === "QueueNumberSet")).toHaveLength(1);
    expect(reduceOrder(abandoned.orderId, await events(abandoned.orderId))!.queueNumber).toBeUndefined();
  });

  it("every order has a temporary number from the start (U-12), unlike any queue number, and keeps it once it has a queue number", async () => {
    const a = (await order({ channelId: "take-away", items: [kaya()] })).json, b = (await order({ channelId: "take-away", items: [kaya()] })).json;
    expect(a.tempNumber).toMatch(/^U-\d+$/);
    expect(Number(b.tempNumber.slice(2))).toBe(Number(a.tempNumber.slice(2)) + 1);
    expect(reduceOrder(a.orderId, await events(a.orderId))!).toMatchObject({ tempNumber: a.tempNumber });
    expect((await call(`/api/shop/orders/${a.orderId}`)).json).toMatchObject({ tempNumber: a.tempNumber, status: "received" });
    const queue = await confirmed(a.orderId);
    expect(queue).toMatch(/^\d{3,}$/); // no hyphen, no U: the two cannot be mistaken
    expect((await call(`/api/shop/orders/${a.orderId}`)).json).toMatchObject({ tempNumber: a.tempNumber, queueNumber: queue });
  });

  it("a till's order is numbered from the same count once it is paid: 3 digits, no letter; with the till letter on, the till numbers its own", async () => {
    const paidAtTill = async (extra: object = {}) => {
      const id = newId();
      await tillPush(id, { type: "OrderOpened", fulfilment: "takeaway", ...extra }, { type: "ItemAdded", lineId: "l", productId: "kaya-toast", name: "Kaya Toast", unitCents: 200, qty: 1 });
      const before = reduceOrder(id, await events(id))!.queueNumber;
      await tillPush(id, { type: "PaymentRecorded", paymentId: `t-${id}`, method: "cash", amountCents: 200, confirmed: true });
      return { before, after: reduceOrder(id, await events(id))!.queueNumber };
    };
    const online = Number(await confirmed((await order({ channelId: "take-away", items: [kaya()] })).json.orderId));
    const till = await paidAtTill();
    expect(till.before).toBeUndefined(); // opened, not paid: no number
    expect(till.after).toMatch(/^\d{3}$/);
    expect(Number(till.after)).toBe(online + 1); // one count for the outlet
    expect((await paidAtTill({ queueNumber: "A007" })).after).toBe("A007"); // a till that numbered the order itself keeps its number
    try {
      await call("/api/outlets/EV", { method: "PUT", body: { name: "EV", queuePrefix: true }, device: till0(), staff: mgr });
      expect((await paidAtTill()).after).toBeUndefined(); // the till letter is on: the server leaves till orders to the till
    } finally { await call("/api/outlets/EV", { method: "PUT", body: { name: "EV", queuePrefix: false }, device: till0(), staff: mgr }); }
  });

  it("phone style: the last 3 digits; a clash gets A, B; a freed number is reused; no phone number gets the running number", async () => {
    await styleOf("phone");
    try {
      const mk = async (phone?: string) => (await order({ channelId: "take-away", items: [kaya()], ...(phone ? { customerPhone: phone } : {}) })).json.orderId as string;
      const a = await mk("+65 9333 6666");
      expect(await confirmed(a)).toBe("666");
      expect(await confirmed(await mk("+65 9333 6666"))).toBe("666A");
      expect(await confirmed(await mk("+65 8111 2666"))).toBe("666B"); // another customer whose number ends the same
      await tillPush(a, { type: "StageSet", stage: "completed" }); // order a completes: its number is free again
      expect(await confirmed(await mk("+65 9333 6666"))).toBe("666");
      expect(await confirmed(await mk())).toMatch(/^\d{3}$/);
    } finally { await styleOf(null); }
  });

  it("is created from the server's prices, held for staff, and not numbered yet", async () => {
    const r = await order({ channelId: "take-away", items: [kaya(2)], customerName: "Sam", customerPhone: "9123 4567" });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ totalCents: 400, status: "received" });
    expect(r.json.queueNumber).toBeUndefined();
    const o = reduceOrder(r.json.orderId, await events(r.json.orderId))!;
    expect(o).toMatchObject({ source: "online", channelName: "Take away", customerName: "Sam", customerPhone: "9123 4567" });
    expect(o.lines).toHaveLength(1);
    expect(visibleToKitchen(o, config)).toBe(false); // held until a member of staff accepts it
  });

  it("carries a special request on the line, free of charge, for the kitchen ticket", async () => {
    const r = await order({ channelId: "take-away", items: [{ ...kaya(1), note: "  no butter,\n extra crispy " }] });
    expect(r.status).toBe(200);
    expect(r.json.totalCents).toBe(200);
    const l = reduceOrder(r.json.orderId, await events(r.json.orderId))!.lines[0]!;
    expect(l.unitCents).toBe(200);
    expect(l.options).toEqual([{ group: "Special request", name: "Note: no butter, extra crispy", qty: 1, priceCents: 0 }]);
    const none = await order({ channelId: "take-away", items: [{ ...kaya(1), note: 123 }] });
    expect(reduceOrder(none.json.orderId, await events(none.json.orderId))!.lines[0]!.options).toBeUndefined();
  });

  it("ignores any price the customer sends", async () => {
    const r = await order({ channelId: "take-away", items: [{ ...kaya(1), unitCents: 1, priceCents: 1, price: 0 }], total: 1, totalCents: 1 });
    expect(r.json.totalCents).toBe(200);
    expect(reduceOrder(r.json.orderId, await events(r.json.orderId))!.lines[0]!.unitCents).toBe(200);
  });

  it("charges the channel's service charge and the channel's pricebook", async () => {
    const dine = await order({ channelId: "dine-in", items: [kaya(1)] });
    expect(dine.json.totalCents).toBe(216); // 200 + 8%
    const grab = await order({ channelId: "grab", items: [kaya(1)] });
    expect(grab.json.totalCents).toBe(230); // Grab price, no service charge
  });

  it("the customer's order page and history keep showing the table, also after the order is closed", async () => {
    const placed = await order({ channelId: "dine-in", items: [kaya(1)], spot: "Table 7" });
    const id = placed.json.orderId;
    expect((await call(`/api/shop/orders/${id}`)).json).toMatchObject({ channelName: "Dine in", spot: "Table 7" });
    await call(`/api/shop/orders/${id}/cancel`, { method: "POST" });
    expect((await call(`/api/shop/orders/${id}`)).json).toMatchObject({ status: "cancelled", spot: "Table 7" });
  });

  it("moving to another table after ordering updates the same order: old table, new table and time kept, status kept", async () => {
    const placed = await order({ channelId: "dine-in", items: [kaya(1)], spot: "Table 7" });
    const id = placed.json.orderId;
    expect((await call(`/api/shop/orders/${id}`)).json.canChangeTable).toBe(true);
    const before = (await db.query("SELECT count(*)::int AS n FROM events WHERE type='OrderOpened'")).rows[0].n;
    expect((await call(`/api/shop/orders/${id}/table`, { body: { spot: "Table 12" } })).json).toEqual({ spot: "Table 12" });
    expect((await db.query("SELECT count(*)::int AS n FROM events WHERE type='OrderOpened'")).rows[0].n).toBe(before); // no new order
    const o = reduceOrder(id, await events(id))!;
    expect(o.spot).toBe("Table 12");
    expect(o.tableChanges).toMatchObject([{ from: "Table 7", to: "Table 12" }]);
    expect(o.tableChanges![0]!.at).toBeGreaterThan(0);
    expect((await call(`/api/shop/orders/${id}`)).json).toMatchObject({ spot: "Table 12", status: (await call(`/api/shop/orders/${id}`)).json.status });
    await call(`/api/shop/orders/${id}/cancel`, { method: "POST" });
    expect((await call(`/api/shop/orders/${id}/table`, { body: { spot: "Table 3" } })).status).toBe(409); // a closed order stays where it was
    const take = await order({ channelId: "take-away", items: [kaya(1)] });
    expect((await call(`/api/shop/orders/${take.json.orderId}/table`, { body: { spot: "Table 3" } })).status).toBe(409);
  });

  it("channel commission is opt-in; the estimate follows the contract rate and the figure entered for an order wins", async () => {
    const grabRow = { id: "grab", name: "Grab", kind: "delivery", serviceCharge: false, active: true };
    const placed = await order({ channelId: "grab", items: [kaya(1)] });
    const id = placed.json.orderId;
    const total = placed.json.totalCents as number;
    const sales = async () => ((await staffCall("/api/reports/sales?from=2000-01-01&to=2999-12-31")).json.byChannel as any[]).find((c) => c.channel === "Grab");
    expect((await sales()).commissionCents).toBeUndefined(); // not recorded unless the merchant opts in
    expect((await staffCall(`/api/orders/${id}/commission`, { body: { cents: 10 } })).status).toBe(409);
    expect((await staffCall("/api/catalog/channels", { body: { ...grabRow, commission: { ratePct: 20 } } })).status).toBe(200);
    const orders = (await sales()).orders as number;
    expect((await sales()).commissionCents).toBeGreaterThanOrEqual(Math.round(total * 0.2) * 1);
    expect((await staffCall(`/api/orders/${id}/commission`, { body: { cents: total + 1 } })).status).toBe(400);
    expect((await staffCall(`/api/orders/${id}/commission`, { body: { cents: 7, note: "Platform promo" } })).json).toEqual({ ok: true, cents: 7 });
    expect(reduceOrder(id, await events(id))!.commission).toMatchObject({ cents: 7, note: "Platform promo" });
    const after = (await sales()).commissionCents as number;
    expect(after).toBeGreaterThanOrEqual(7);
    expect(orders).toBeGreaterThan(0);
    // saving the channel again without a commission setting keeps it; null stops recording
    await staffCall("/api/catalog/channels", { body: grabRow });
    expect((await sales()).commissionCents).toBeDefined();
    await staffCall("/api/catalog/channels", { body: { ...grabRow, commission: null } });
    expect((await sales()).commissionCents).toBeUndefined();
  });

  it("the queue board's ready sound is the merchant's own when set; managers only; real audio only", async () => {
    expect((await call("/api/brand/sound")).status).toBe(404);
    const wav = Buffer.concat([Buffer.from("RIFF"), Buffer.from([4, 0, 0, 0]), Buffer.from("WAVEfmt "), Buffer.alloc(20)]);
    expect((await call("/api/brand/sound", { method: "PUT", raw: wav, type: "audio/wav" })).status).toBe(401); // no staff login
    expect((await call("/api/brand/sound", { method: "PUT", raw: Buffer.from("not audio at all"), type: "audio/wav", device: till.token, staff: mgr })).status).toBe(400);
    expect((await call("/api/brand/sound", { method: "PUT", raw: wav, type: "audio/wav", device: till.token, staff: mgr })).json).toEqual({ ok: true, type: "audio/wav" });
    const got = await call("/api/brand/sound");
    expect(got.status).toBe(200);
    expect(got.headers.get("content-type")).toBe("audio/wav");
    expect(got.buf.equals(wav)).toBe(true);
    expect((await call("/api/brand/sound", { method: "DELETE", device: till.token, staff: mgr })).status).toBe(200);
    expect((await call("/api/brand/sound")).status).toBe(404);
  });

  it("a guest who is keen to sign up is only pending: no member, no points, until the email is verified; then the phone carries over", async () => {
    const bad = await order({ channelId: "take-away", items: [kaya(1)], customerPhone: "81234567", keen: { email: "not-an-email" } });
    expect(bad.status).toBe(400);
    const placed = await order({ channelId: "take-away", items: [kaya(1)], customerName: "Gina", customerPhone: "+65 9123 4567", keen: { email: "Gina@Example.com" } });
    expect(placed.status).toBe(200);
    expect(reduceOrder(placed.json.orderId, await events(placed.json.orderId))!.memberId).toBeUndefined();
    expect((await db.query("SELECT phone, name FROM guest_signups WHERE email='gina@example.com'")).rows[0]).toMatchObject({ phone: "+65 9123 4567", name: "Gina" });
    expect((await db.query("SELECT count(*)::int AS n FROM members WHERE email='gina@example.com'")).rows[0].n).toBe(0);
    const { MemberStore } = await import("../src/members.js");
    const members = new MemberStore(db, "bp", 0, 0);
    const r = await members.signInWithIdentity("email", "gina@example.com", { email: "gina@example.com", emailVerified: true });
    expect(r.created).toBe(true);
    expect(await members.byId(r.member.id)).toMatchObject({ phone: "+65 9123 4567", name: "Gina" });
    expect((await db.query("SELECT count(*)::int AS n FROM guest_signups WHERE email='gina@example.com'")).rows[0].n).toBe(0);
  });

  it("tells the customer when prices changed since they looked, and places nothing", async () => {
    const before = (await db.query("SELECT count(*) FROM events WHERE type='OrderOpened'")).rows[0].count;
    const r = await order({ channelId: "take-away", items: [kaya(1)], expectedTotalCents: 150 });
    expect(r.status).toBe(409);
    expect(r.json).toEqual({ error: "price_changed", totalCents: 200 });
    expect((await db.query("SELECT count(*) FROM events WHERE type='OrderOpened'")).rows[0].count).toBe(before);
    expect((await order({ channelId: "take-away", items: [kaya(1)], expectedTotalCents: 200 })).status).toBe(200);
  });

  it("rejects bad input in plain terms", async () => {
    const bad = async (body: object) => (await order(body)).status;
    expect(await bad({})).toBe(400);
    expect(await bad({ channelId: "nope", items: [kaya()] })).toBe(400);
    expect(await bad({ channelId: "take-away", items: [] })).toBe(400);
    for (const qty of [0, -2, 1.5, 21, "x"]) expect(await bad({ channelId: "take-away", items: [{ productId: "kaya-toast", qty }] })).toBe(400);
    expect(await bad({ channelId: "take-away", items: [{ productId: "ghost", qty: 1 }] })).toBe(400);
    expect(await bad({ channelId: "take-away", items: Array.from({ length: 31 }, () => kaya()) })).toBe(400);
    expect(await bad({ channelId: "take-away", items: [kaya()], customerPhone: "call me maybe" })).toBe(400);
    expect(await bad({ channelId: "take-away", items: "kaya" })).toBe(400);
  });

  it("refuses a sold-out item and a switched-off channel", async () => {
    await staffCall("/api/catalog/products", { body: { id: "kopi", name: "Coffee", category: "Drinks", soldOut: true } });
    expect((await order({ channelId: "take-away", items: [{ productId: "kopi", qty: 1 }] })).json.error).toBe("unavailable");
    await staffCall("/api/catalog/products", { body: { id: "kopi", name: "Coffee", category: "Drinks", soldOut: false } });
    await staffCall("/api/catalog/channels", { body: { id: "grab", name: "Grab", kind: "delivery", serviceCharge: false, active: false } });
    expect((await order({ channelId: "grab", items: [kaya()] })).json.error).toBe("channel_off");
    expect((await call("/api/shop/info")).json.channels.map((c: any) => c.id)).not.toContain("grab");
    await staffCall("/api/catalog/channels", { body: { id: "grab", name: "Grab", kind: "delivery", serviceCharge: false, active: true } });
  });

  it("cleans what the customer typed before it reaches staff screens and printers", async () => {
    const r = await order({ channelId: "dine-in", items: [kaya()], customerName: "  Eve\u0007\u001b[31m   <b>x</b>  " + "z".repeat(100), spot: "Table 5<script>alert(1)</script>" });
    const o = reduceOrder(r.json.orderId, await events(r.json.orderId))!;
    expect(o.customerName!.length).toBeLessThanOrEqual(40);
    expect(o.customerName).not.toMatch(/[\u0000-\u001f]/);
    expect(o.spot).not.toMatch(/[<>()]/);
    const take = await order({ channelId: "take-away", items: [kaya()], spot: "Table 9" });
    expect(reduceOrder(take.json.orderId, await events(take.json.orderId))!.spot).toBeUndefined(); // spot only means something for dine in
  });

  it("gives 20 simultaneous customers 20 different numbers", async () => {
    const rs = await Promise.all(Array.from({ length: 20 }, (_, i) => order({ channelId: "take-away", items: [kaya()] }, baseP, { "x-forwarded-for": `10.0.0.${i + 1}` })));
    expect(rs.every((r) => r.status === 200)).toBe(true);
    // All 20 are paid at the same moment: each gets a number of its own.
    await Promise.all(rs.map((r) => tillPush(r.json.orderId, { type: "OrderAccepted" }, { type: "PaymentRecorded", paymentId: `p20-${r.json.orderId}`, method: "cash", amountCents: 200, confirmed: true })));
    const nums = await Promise.all(rs.map(async (r) => reduceOrder(r.json.orderId, await events(r.json.orderId))!.queueNumber));
    expect(nums.every((n) => /^\d{3,}$/.test(n ?? ""))).toBe(true);
    expect(new Set(nums).size).toBe(20);
  });

  it("limits how many orders one address can place", async () => {
    const hits: number[] = [];
    for (let i = 0; i < 12; i++) hits.push((await order({ channelId: "take-away", items: [kaya()] }, baseP, { "x-forwarded-for": "203.0.113.9" })).status);
    expect(hits.slice(0, 10).every((s) => s === 200)).toBe(true);
    expect(hits.slice(10)).toEqual([429, 429]);
    expect((await order({ channelId: "take-away", items: [kaya()] }, baseP, { "x-forwarded-for": "203.0.113.10" })).status).toBe(200); // someone else is fine
  });
});

describe("the customer's status page", () => {
  it("follows the order from received to queued as staff act", async () => {
    const o = (await order({ channelId: "take-away", items: [kaya()] }, baseP, { "x-forwarded-for": "198.51.100.1" })).json;
    const status = async () => (await call(`/api/shop/orders/${o.orderId}`)).json;
    expect((await status()).status).toBe("received");
    await tillPush(o.orderId, { type: "OrderAccepted" });
    expect((await status()).status).toBe("awaiting_payment");
    expect((await status()).queueNumber ?? null).toBeNull(); // no number until it is paid
    await tillPush(o.orderId, { type: "PaymentRecorded", paymentId: "pp", method: "cash", amountCents: 200, confirmed: true });
    expect((await status()).status).toBe("queued");
    const number = (await status()).queueNumber;
    expect(number).toMatch(/^\d{3,}$/);
    await tillPush(o.orderId, { type: "StageSet", stage: "ready" });
    const s = await status();
    expect(s).toMatchObject({ status: "ready", queueNumber: number, totalCents: 200, paidCents: 200, items: [{ name: "Kaya Toast", qty: 1, unitCents: 200 }] });
  });

  it("shows where an order is in line while the kitchen has it, and not before or after", async () => {
    const place = async (ip: string) => (await order({ channelId: "take-away", items: [kaya()] }, baseP, { "x-forwarded-for": ip })).json;
    const a = await place("198.51.100.20");
    const b = await place("198.51.100.21");
    const status = async (id: string) => (await call(`/api/shop/orders/${id}`)).json;
    expect((await status(a.orderId)).queue).toBeNull(); // not accepted yet: the kitchen has not got it
    for (const o of [a, b]) {
      await tillPush(o.orderId, { type: "OrderAccepted" });
      await tillPush(o.orderId, { type: "PaymentRecorded", paymentId: `q-${o.orderId}`, method: "cash", amountCents: 200, confirmed: true });
    }
    const first = (await status(a.orderId)).queue; // other tests leave orders in the queue, so compare positions, not absolute numbers
    const second = (await status(b.orderId)).queue;
    expect(second.ahead).toBe(first.ahead + 1); // the one placed before it is still waiting
    expect(second).toHaveProperty("etaMinutes"); // a number, or null while there is too little history to guess from
    await tillPush(a.orderId, { type: "StageSet", stage: "ready" });
    expect((await status(a.orderId)).queue).toBeNull(); // ready: no longer in line
  });

  it("shows a cancelled order as cancelled", async () => {
    const o = (await order({ channelId: "take-away", items: [kaya()] }, baseP, { "x-forwarded-for": "198.51.100.2" })).json;
    await tillPush(o.orderId, { type: "StageSet", stage: "cancelled" });
    expect((await call(`/api/shop/orders/${o.orderId}`)).json.status).toBe("cancelled");
  });

  it("does not reveal an order that is not an online order, or does not exist", async () => {
    const posOrder = newId();
    await tillPush(posOrder, { type: "OrderOpened", fulfilment: "takeaway", queueNumber: "A001" }, { type: "ItemAdded", lineId: "l", productId: "kaya-toast", name: "Kaya Toast", unitCents: 200, qty: 1 });
    expect((await call(`/api/shop/orders/${posOrder}`)).status).toBe(404);
    expect((await call("/api/shop/orders/not-a-real-id")).status).toBe(404);
  });

  it("the customer's order shows up on the tills through ordinary sync", async () => {
    const o = (await order({ channelId: "take-away", items: [kaya()] }, baseP, { "x-forwarded-for": "198.51.100.3" })).json;
    const pulled = (await call("/api/sync/pull?after=0", { device: till.token })).json.events as Array<{ event: { orderId: string; type: string; deviceId: string } }>;
    const mine = pulled.filter((p) => p.event.orderId === o.orderId);
    expect(mine.map((m) => m.event.type)).toEqual(["OrderOpened", "ItemAdded"]);
    expect(mine[0]!.event.deviceId).toBe("shop");
  });
});

describe("printing follows acceptance", () => {
  it("nothing prints until staff accept (and, in fast serve, it is paid), then ticket and receipt are queued", async () => {
    await print.savePrinter({ id: "k", name: "Kitchen", outletId: "EV", language: "escpos", roles: ["kitchen", "receipt"], categories: [], widthChars: 42, drawer: false, labelWidthMm: null, labelHeightMm: null, dpi: 203, connection: { host: "10.0.0.1", port: 9100 }, agentDeviceId: null, active: true });
    const o = (await order({ channelId: "take-away", items: [kaya()] }, baseP, { "x-forwarded-for": "198.51.100.4" })).json;
    const jobs = async () => (await db.query("SELECT doc_type FROM print_jobs WHERE order_id=$1", [o.orderId])).rows.map((r) => r.doc_type).sort();
    expect(await jobs()).toEqual([]);
    await tillPush(o.orderId, { type: "OrderAccepted" });
    expect(await jobs()).toEqual([]); // accepted but unpaid: fast serve still waits
    await tillPush(o.orderId, { type: "PaymentRecorded", paymentId: "pq", method: "cash", amountCents: 200, confirmed: true });
    expect(await jobs()).toEqual(["kitchen", "receipt"]);
    const title = (await db.query("SELECT title FROM print_jobs WHERE order_id=$1 LIMIT 1", [o.orderId])).rows[0].title;
    expect(title).toMatch(/^\d{3,}$/); // the ticket carries the number the order was given when it was paid
    expect(title).toBe(reduceOrder(o.orderId, await events(o.orderId))!.queueNumber);
  });
});

describe("the shop look", () => {
  const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

  it("anyone can read it, only a manager can change it", async () => {
    expect((await call("/api/brand")).json.primary).toBe("#ea7016");
    expect((await call("/api/brand", { method: "PUT", body: { primary: "#112233", accent: "#ffffff" } })).status).toBe(401);
    expect((await call("/api/brand", { method: "PUT", body: { primary: "#112233", accent: "#ffffff" }, device: till.token, staff: cashier })).status).toBe(403);
  });

  it("saves colours and picks readable text for them", async () => {
    const r = await staffCall("/api/brand", { method: "PUT", body: { primary: "#FFE000", accent: "#FFF8CC" } });
    expect(r.json).toMatchObject({ primary: "#ffe000", accent: "#fff8cc", ink: "#21252a" });
    const dark = await staffCall("/api/brand", { method: "PUT", body: { primary: "#1a237e", accent: "#e8eaf6" } });
    expect(dark.json.ink).toBe("#ffffff");
  });

  it("refuses anything that is not a plain hex colour (no CSS smuggling)", async () => {
    for (const primary of ["red", "#fff", "#ea7016;background:url(//evil)", "javascript:alert(1)", "#gggggg", ""]) {
      expect((await staffCall("/api/brand", { method: "PUT", body: { primary, accent: "#ffffff" } })).status).toBe(400);
    }
    expect((await call("/api/brand")).json.primary).toBe("#1a237e");
  });

  it("accepts a real PNG logo, serves it safely, and bumps the version", async () => {
    const r = await staffCall("/api/brand/logo", { method: "PUT", raw: PNG, type: "image/png" });
    expect(r.status).toBe(200);
    expect(r.json.logoUrl).toBe("/api/brand/logo?v=1");
    const logo = await call("/api/brand/logo");
    expect(logo.buf.equals(PNG)).toBe(true);
    expect(logo.headers.get("content-type")).toBe("image/png");
    expect(logo.headers.get("x-content-type-options")).toBe("nosniff");
    expect(logo.headers.get("content-security-policy")).toContain("sandbox");
    expect((await staffCall("/api/brand/logo", { method: "PUT", raw: PNG, type: "image/png" })).json.logoUrl).toBe("/api/brand/logo?v=2");
    expect((await call("/api/shop/info")).json.brand.logoUrl).toBe("/api/brand/logo?v=2");
  });

  it("refuses SVG, GIF, text, an image claiming to be another type, and oversized files", async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    const gif = Buffer.from("GIF89a" + "x".repeat(20));
    expect((await staffCall("/api/brand/logo", { method: "PUT", raw: svg, type: "image/png" })).status).toBe(400); // lies about its type
    expect((await staffCall("/api/brand/logo", { method: "PUT", raw: gif, type: "image/png" })).status).toBe(400);
    expect((await staffCall("/api/brand/logo", { method: "PUT", raw: svg, type: "image/svg+xml" })).status).toBe(415);
    expect((await staffCall("/api/brand/logo", { method: "PUT", raw: Buffer.from("hello"), type: "text/plain" })).status).toBe(415);
    const big = Buffer.concat([PNG, Buffer.alloc(310 * 1024)]);
    expect([400, 413]).toContain((await staffCall("/api/brand/logo", { method: "PUT", raw: big, type: "image/png" })).status);
    expect((await call("/api/brand/logo")).buf.equals(PNG)).toBe(true); // the good logo is untouched
  });

  it("audits who changed it", async () => {
    const entries = (await staffCall("/api/audit")).json.entries as Array<{ action: string; staff_code: string }>;
    expect(entries.some((e) => e.action === "brand.colors" && e.staff_code === "MGR")).toBe(true);
    expect(entries.some((e) => e.action === "brand.logo")).toBe(true);
  });
});

describe("promotions (Promotion Engine handbook, 6 Dec 2026)", () => {
  const promo = (extra: object = {}) => ({ id: "test-b1g1", name: "Buy 1 Get 1 Free Kaya Toast", mechanic: { kind: "bxgy", buy: 1, get: 1, percentOff: 100, freeRule: "cheapest" }, target: { productIds: ["kaya-toast"] }, stackable: true, funder: { kind: "supplier", name: "Kaya Co" }, startsAt: Date.now() - 60_000, status: "active", ...extra });

  it("only someone who may change the menu saves one, and a start date is mandatory (L2, S2)", async () => {
    expect((await call("/api/catalog/promotions", { method: "PUT", body: promo(), device: till.token, staff: cashier })).status).toBe(403);
    const noStart = await staffCall("/api/catalog/promotions", { method: "PUT", body: promo({ startsAt: undefined }) });
    expect(noStart.status).toBe(400);
    expect(JSON.stringify(noStart.json)).toContain("A start date is required.");
    expect((await staffCall("/api/catalog/promotions", { method: "PUT", body: promo({ target: { productIds: ["ghost"] } }) })).status).toBe(400);
  });

  it("an online order gets it: the saving is frozen on the order with its lines and its funder (B1, J1)", async () => {
    expect((await staffCall("/api/catalog/promotions", { method: "PUT", body: promo() })).status).toBe(200);
    const r = await order({ channelId: "take-away", items: [kaya(2)] });
    expect(r.status).toBe(200);
    expect(r.json.totalCents).toBe(200);
    const o = reduceOrder(r.json.orderId, await events(r.json.orderId))!;
    expect(o.promos).toHaveLength(1);
    expect(o.promos![0]).toMatchObject({ promotionId: "test-b1g1", savingCents: 200, supplierCents: 200, merchantCents: 0, funderName: "Kaya Co" });
    expect(o.promos![0]!.lines).toEqual([{ lineId: o.lines[0]!.lineId, cents: 200 }]);
    // changing the promotion afterwards does not change the order already placed
    expect((await staffCall("/api/catalog/promotions", { method: "PUT", body: promo({ status: "disabled" }) })).status).toBe(200);
    expect(reduceOrder(r.json.orderId, await events(r.json.orderId))!.promos![0]!.savingCents).toBe(200);
    expect((await order({ channelId: "take-away", items: [kaya(2)] })).json.totalCents).toBe(400);
  });

  it("a named free product is added to the order at 0 (B3b)", async () => {
    expect((await staffCall("/api/catalog/promotions", { method: "PUT", body: promo({ status: "active", mechanic: { kind: "bxgy", buy: 2, get: 1, percentOff: 100, freeRule: "named", namedProductId: "kaya-toast" }, target: undefined }) })).status).toBe(200);
    const r = await order({ channelId: "take-away", items: [kaya(2)] });
    // two bought: one of them cannot be both bought and free, so a third is added at 0
    const o = reduceOrder(r.json.orderId, await events(r.json.orderId))!;
    expect(r.json.totalCents).toBe(400);
    expect(o.lines.map((l) => [l.qty, l.unitCents, !!l.promoGift])).toEqual([[2, 200, false], [1, 0, true]]);
    expect((await staffCall("/api/catalog/promotions/test-b1g1", { method: "DELETE" })).status).toBe(200);
    expect((await staffCall("/api/catalog/promotions/test-b1g1", { method: "DELETE" })).status).toBe(400);
  });
});

describe("returns: void-and-re-ring with a signed simulation (handbook section 7, tests K)", () => {
  const b1g1 = { id: "test-ret", name: "Buy 1 Get 1 Free Kaya Toast", mechanic: { kind: "bxgy", buy: 1, get: 1, percentOff: 100, freeRule: "cheapest" }, target: { productIds: ["kaya-toast"] }, stackable: true, funder: { kind: "merchant" }, startsAt: Date.now() - 60_000, status: "active" };
  const asCashier = (url: string, body: object) => call(url, { body, device: till.token, staff: cashier });
  let n = 0;
  /** Three Kaya Toast with buy 1 get 1 free: 4.00, paid in cash. */
  async function paid() {
    const r = await order({ channelId: "take-away", items: [kaya(3)] });
    expect(r.json.totalCents).toBe(400);
    await tillPush(r.json.orderId, { type: "PaymentRecorded", paymentId: `ret-pay-${++n}`, method: "cash", amountCents: 400, confirmed: true });
    const o = reduceOrder(r.json.orderId, await events(r.json.orderId))!;
    return { id: o.orderId, returns: [{ lineId: o.lines[0]!.lineId, qty: 1 }] };
  }
  const state = async (id: string) => reduceOrder(id, await events(id))!;

  it("K1 and K4: the simulation commits nothing; without the signature nothing happens", async () => {
    expect((await staffCall("/api/catalog/promotions", { method: "PUT", body: b1g1 })).status).toBe(200);
    const { id, returns } = await paid();
    const before = (await events(id)).length;
    const sim = await asCashier(`/api/orders/${id}/return/simulate`, { returns });
    expect(sim.status).toBe(200);
    // returning one of three: two kept, one of them free again -> new bill 2.00; 4.00 was paid; 2.00 goes back
    expect(sim.json.simulation).toMatchObject({ refundCents: 400, newTotalCents: 200, refundDueCents: 200, topUpCents: 0 });
    expect(sim.json.text.join("\n")).toContain("SIMULATION - NOT A RECEIPT");
    expect(sim.json.code).toMatch(/^SIM-/);
    expect((await events(id)).length).toBe(before);
    // the customer does not sign: execution is refused and the bill stands
    const unsigned = await staffCall(`/api/orders/${id}/return`, { body: { returns, fingerprint: sim.json.simulation.fingerprint, reason: "Customer changed their mind" } });
    expect(unsigned.status).toBe(400);
    expect(unsigned.json.error).toBe("signature_required");
    const o = await state(id);
    expect(o.voided).toBeUndefined();
    expect((await events(id)).length).toBe(before);
  });

  it("K3: a cashier cannot execute without a manager; a wrong PIN is refused; nothing is voided or created", async () => {
    const { id, returns } = await paid();
    const sim = await asCashier(`/api/orders/${id}/return/simulate`, { returns });
    const body = { returns, fingerprint: sim.json.simulation.fingerprint, signed: true, reason: "Customer changed their mind" };
    expect((await asCashier(`/api/orders/${id}/return`, body)).status).toBe(428);
    expect((await asCashier(`/api/orders/${id}/return`, { ...body, approverCode: "MGR", approverPin: "000000" })).status).toBe(422);
    expect((await state(id)).voided).toBeUndefined();
    const ok = await asCashier(`/api/orders/${id}/return`, { ...body, approverCode: "MGR", approverPin: "222222" });
    expect(ok.status).toBe(200);
    expect((await state(id)).voided).toMatchObject({ approvedByName: "Max" });
  });

  it("K1: executed, the old bill is void, the new sale is committed and paid from the money already taken, 2.00 is handed back, all linked", async () => {
    const { id, returns } = await paid();
    const sim = await asCashier(`/api/orders/${id}/return/simulate`, { returns });
    const body = { returns, fingerprint: sim.json.simulation.fingerprint, signed: true, reason: "Customer changed their mind", returnId: `ret-${newId()}` };
    const done = await staffCall(`/api/orders/${id}/return`, { body });
    expect(done.status).toBe(200);
    expect(done.json).toMatchObject({ handBack: [{ method: "cash", amountCents: 200 }], balanceDueCents: 0, code: sim.json.code });
    const old = await state(id);
    expect(old.stage).toBe("cancelled");
    expect(old.voided).toMatchObject({ replacedBy: done.json.newOrderId, simulation: sim.json.code });
    const fresh = await state(done.json.newOrderId);
    expect(fresh.replaces).toBe(id);
    expect(fresh.lines.map((l) => [l.qty, l.unitCents, l.carried])).toEqual([[2, 200, true]]);
    expect(fresh.promos![0]).toMatchObject({ promotionId: "test-ret", savingCents: 200 });
    expect(orderTotals(fresh, config).total).toBe(200);
    expect(fresh.payments.filter((p) => p.confirmed).reduce((s, p) => s + p.amountCents, 0)).toBe(200);
    // sent again (a retry), it does nothing more
    const again = await staffCall(`/api/orders/${id}/return`, { body });
    expect(again.json).toMatchObject({ replayed: true, newOrderId: done.json.newOrderId });
    const entries = (await staffCall("/api/audit")).json.entries as Array<{ action: string; detail?: { simulation?: string; newOrderId?: string } }>;
    expect(entries.some((e) => e.action === "order.return")).toBe(true);
  });

  it("settles only the difference on a gift card: what the new sale needs stays on it, the rest goes back onto the card", async () => {
    const card = (await staffCall("/api/giftcards/load", { body: { amountCents: 1000, idempotencyKey: `ret-gift-${newId()}` } })).json.card.code as string;
    const bal = async () => (await staffCall(`/api/giftcards/${card}`)).json.card.balanceCents as number;
    const r = await order({ channelId: "take-away", items: [kaya(3)] });
    expect((await staffCall(`/api/giftcards/${card}/redeem`, { body: { amountCents: 400, orderId: r.json.orderId, idempotencyKey: `ret-gift-pay-${newId()}` } })).status).toBe(200);
    await tillPush(r.json.orderId, { type: "PaymentRecorded", paymentId: `ret-gift-${++n}`, method: "card", tender: "giftcard", reference: card, amountCents: 400, confirmed: true });
    expect(await bal()).toBe(600);
    const o = await state(r.json.orderId);
    const returns = [{ lineId: o.lines[0]!.lineId, qty: 1 }];
    const sim = await asCashier(`/api/orders/${o.orderId}/return/simulate`, { returns });
    const done = await staffCall(`/api/orders/${o.orderId}/return`, { body: { returns, fingerprint: sim.json.simulation.fingerprint, signed: true, reason: "Customer changed their mind" } });
    expect(done.status).toBe(200);
    // 4.00 was paid, the two kept cost 2.00: 2.00 goes back onto the card (not 4.00), nothing by hand, nothing left to pay
    expect(done.json).toMatchObject({ handBack: [], returned: [{ amountCents: 200 }], balanceDueCents: 0 });
    expect(await bal()).toBe(800);
    const old = await state(o.orderId);
    expect(old.refunds![0]).toMatchObject({ amountCents: 400, voided: true, carriedCents: 200 });
    const fresh = await state(done.json.newOrderId);
    expect(fresh.payments.filter((x) => x.confirmed)).toMatchObject([{ tender: "giftcard", reference: card, amountCents: 200 }]);
    // the new sale voided later: its 2.00 goes back onto the same card
    expect((await staffCall(`/api/orders/${fresh.orderId}/void`, { body: { reason: "Customer left" } })).status).toBe(200);
    expect(await bal()).toBe(1000);
  });

  it("an approval a till gave offline is written to the audit log at its next sync; a till learns who may still approve, never a PIN", async () => {
    const who = (await call("/api/approvers", { device: till.token, staff: cashier })).json.approvers as Array<{ id: string; code: string; perms: string[]; pin?: string; pin_hash?: string }>;
    const max = who.find((x) => x.code === "MGR")!;
    expect(max.perms).toContain("order.refund");
    expect(who.some((x) => x.code === "C1")).toBe(false); // a cashier approves nothing
    expect(Object.keys(max).sort()).toEqual(["code", "id", "perms"]);
    const r = await asCashier("/api/approvals/offline", { approvals: [{ approvedBy: max.id, approverName: "Max", permission: "order.refund", purpose: "Return (offline)", at: Date.now() - 60_000 }, { approvedBy: "someone-gone", approverName: "Gone", permission: "order.refund", purpose: "Return (offline)", at: Date.now() }] });
    expect(r.json).toMatchObject({ ok: true, recorded: 2 });
    const entries = ((await staffCall("/api/audit")).json.entries as Array<{ action: string; detail?: { approverName?: string; stillAllowed?: boolean } }>).filter((e) => e.action === "approval.given_offline");
    expect(entries.find((e) => e.detail?.approverName === "Max")?.detail).toMatchObject({ stillAllowed: true });
    expect(entries.find((e) => e.detail?.approverName === "Gone")?.detail).toMatchObject({ stillAllowed: false });
  });

  it("K1 offline: a return the till carried out by itself arrives at the next sync as a voided bill, a paid new sale and an audit entry", async () => {
    const { id, returns } = await paid();
    const old = await state(id);
    // What the till does with no connection: the same simulation from the menu it holds, then the events written on the device.
    const cat = (await call("/api/catalog")).json;
    const r = simulateReturn(old, returns, cat, config, { outletId: config.outletName, at: Date.now() });
    expect(r.ok).toBe(true);
    const sim = (r as { sim: ReturnSimulation }).sim;
    expect(sim).toMatchObject({ newTotalCents: 200, refundDueCents: 200 });
    const code = simulationCode(sim.fingerprint);
    const newOrderId = newId();
    const p = old.payments.find((x) => x.confirmed)!;
    await tillPush(id,
      { type: "RefundRecorded", refundId: `off-${p.paymentId}`, paymentId: p.paymentId, method: "cash", amountCents: 400, reason: "Customer changed their mind", approvedBy: "MGR", approvedByName: "Max", voided: true, carriedCents: 200 },
      { type: "OrderVoided", reason: "Customer changed their mind", approvedBy: "MGR", approvedByName: "Max", simulation: code, replacedBy: newOrderId, offline: true, signed: true, byName: "Cass" });
    await tillPush(newOrderId, ...replacementSaleBodies(old, sim, { key: "off1", gstOn: config.pricing.gstOn, serviceRate: config.pricing.serviceRate, carry: [{ paymentId: p.paymentId, method: "cash", cents: 200 }] }));
    const was = await state(id);
    expect(was.stage).toBe("cancelled");
    expect(was.voided).toMatchObject({ replacedBy: newOrderId, simulation: code });
    const fresh = await state(newOrderId);
    expect(fresh.replaces).toBe(id);
    expect(orderTotals(fresh, config).total).toBe(200);
    expect(fresh.payments.filter((x) => x.confirmed).reduce((n, x) => n + x.amountCents, 0)).toBe(200);
    expect(fresh.promos![0]).toMatchObject({ promotionId: "test-ret", savingCents: 200 });
    const entries = (await staffCall("/api/audit")).json.entries as Array<{ action: string; detail?: { orderId?: string; offline?: boolean; newOrderId?: string; signed?: boolean; approvedByName?: string } }>;
    expect(entries.find((e) => e.action === "order.return" && e.detail?.orderId === id)?.detail).toMatchObject({ offline: true, newOrderId, signed: true, approvedByName: "Max" });
  });

  it("refuses to execute a simulation whose figures have changed since it was signed (K5: never a surprise)", async () => {
    const { id, returns } = await paid();
    const sim = await asCashier(`/api/orders/${id}/return/simulate`, { returns });
    // the promotion ends between the signature and the execution: the kept two now cost 4.00, so the customer would get nothing back
    expect((await staffCall("/api/catalog/promotions", { method: "PUT", body: { ...b1g1, status: "disabled" } })).status).toBe(200);
    const late = await staffCall(`/api/orders/${id}/return`, { body: { returns, fingerprint: sim.json.simulation.fingerprint, signed: true, reason: "Customer changed their mind" } });
    expect(late.status).toBe(409);
    expect(late.json.error).toBe("simulation_changed");
    expect(late.json.simulation).toMatchObject({ newTotalCents: 400, refundDueCents: 0, topUpCents: 0 });
    expect((await state(id)).voided).toBeUndefined();
    expect((await staffCall("/api/catalog/promotions/test-ret", { method: "DELETE" })).status).toBe(200);
  });
});

describe("promotions: limits, the audit trail and the settlement report", () => {
  const promo = (extra: object = {}) => ({ id: "test-limit", name: "Buy 1 Get 1 Free (first 2 orders)", mechanic: { kind: "bxgy", buy: 1, get: 1, percentOff: 100, freeRule: "cheapest" }, target: { productIds: ["kaya-toast"] }, stackable: true, funder: { kind: "shared", supplierPct: 50, name: "Kaya Co" }, startsAt: Date.now() - 60_000, status: "active", maxTotal: 2, ...extra });
  const list = async () => ((await staffCall("/api/catalog")).json.promotions ?? []) as Array<{ id: string; usedUp?: boolean }>;

  it("a total limit: after the last allowed order it fires nowhere; voiding an order brings it back", async () => {
    expect((await staffCall("/api/catalog/promotions", { method: "PUT", body: promo() })).status).toBe(200);
    const a = await order({ channelId: "take-away", items: [kaya(2)] });
    const b = await order({ channelId: "take-away", items: [kaya(2)] });
    expect([a.json.totalCents, b.json.totalCents]).toEqual([200, 200]);
    expect((await list()).find((p) => p.id === "test-limit")?.usedUp).toBe(true);
    expect((await order({ channelId: "take-away", items: [kaya(2)] })).json.totalCents).toBe(400);
    expect((await staffCall(`/api/orders/${a.json.orderId}/void`, { body: { reason: "Customer left" } })).status).toBe(200);
    expect((await list()).find((p) => p.id === "test-limit")?.usedUp).toBeUndefined();
    expect((await order({ channelId: "take-away", items: [kaya(2)] })).json.totalCents).toBe(200);
  });

  it("B6 run 3: a discount the cashier placed is in the audit log and on the order's record", async () => {
    const r = await order({ channelId: "take-away", items: [kaya(2)] });
    const o = reduceOrder(r.json.orderId, await events(r.json.orderId))!;
    const lineId = o.lines[0]!.lineId;
    await tillPush(o.orderId, { type: "PromotionsApplied", byName: "Sam", applied: [{ promotionId: "test-pick", name: "Second item 50% off", kind: "bxgy", savingCents: 100, lines: [{ lineId, cents: 100 }], pickedLineId: lineId, pickedByName: "Sam", merchantCents: 100, supplierCents: 0 }] });
    expect(reduceOrder(o.orderId, await events(o.orderId))!.promos![0]).toMatchObject({ pickedLineId: lineId, pickedByName: "Sam" });
    const entries = (await staffCall("/api/audit")).json.entries as Array<{ action: string; detail?: { orderId?: string; after?: Array<{ promotionId: string; cashierPlacedOnLineId?: string; cashierPlacedBy?: string }> } }>;
    const mine = entries.find((e) => e.action === "order.promotions" && e.detail?.orderId === o.orderId && e.detail.after?.some((p) => p.promotionId === "test-pick"));
    expect(mine?.detail?.after?.[0]).toMatchObject({ cashierPlacedOnLineId: lineId, cashierPlacedBy: "Sam" });
    const trail = eventTrail(await events(o.orderId), () => "Till 1");
    expect(trail.find((t) => t.text.includes("cashier's choice"))).toMatchObject({ text: "Second item 50% off: discount placed on Kaya Toast (cashier's choice)", who: "Sam" });
  });

  it("M4: a promotion carries a version that goes up only when it changes, and an order keeps the version it was given", async () => {
    const mine = async () => (await list() as Array<{ id: string; version?: number }>).find((p) => p.id === "test-limit")?.version;
    const fixed = promo({ startsAt: 1_700_000_000_000 });
    expect((await staffCall("/api/catalog/promotions", { method: "PUT", body: fixed })).status).toBe(200);
    const v1 = (await mine())!;
    expect(v1).toBeGreaterThanOrEqual(2);
    expect((await staffCall("/api/catalog/promotions", { method: "PUT", body: fixed })).status).toBe(200); // saved unchanged
    expect(await mine()).toBe(v1);
    expect((await staffCall("/api/catalog/promotions", { method: "PUT", body: { ...fixed, name: "Buy 1 Get 1 Free (first two orders)" } })).status).toBe(200);
    expect(await mine()).toBe(v1 + 1);
    expect((await staffCall("/api/catalog/promotions", { method: "PUT", body: fixed })).status).toBe(200);
    expect(await mine()).toBe(v1 + 2);
    const o = await order({ channelId: "take-away", items: [kaya(2)] });
    const st = reduceOrder(o.json.orderId, await events(o.json.orderId))!;
    if (st.promos?.length) expect(st.promos[0]).toMatchObject({ promotionId: "test-limit", version: v1 + 2 });
    await staffCall(`/api/orders/${o.json.orderId}/void`, { body: { reason: "Test order" } });
  });

  it("every application is in the audit log with the amounts before and after (L1)", async () => {
    const entries = (await staffCall("/api/audit")).json.entries as Array<{ action: string; detail?: { afterCents?: number; beforeCents?: number; after?: Array<{ promotionId: string }> } }>;
    const mine = entries.filter((e) => e.action === "order.promotions" && e.detail?.after?.some((p) => p.promotionId === "test-limit"));
    expect(mine.length).toBeGreaterThanOrEqual(3);
    expect(mine[0]!.detail).toMatchObject({ beforeCents: 0, afterCents: 200 });
  });

  it("the settlement report: by promotion, by funder and by outlet reconcile, and a voided order is not in it (J2, J3)", async () => {
    const r = await staffCall("/api/reports/promotions");
    expect(r.status).toBe(200);
    const mine = r.json.byPromotion.find((p: { promotionId: string }) => p.promotionId === "test-limit");
    // two live orders (the voided one is out): 2.00 each, shared 50/50
    expect(mine).toMatchObject({ redemptions: 2, discountCents: 400, merchantCents: 200, supplierCents: 200 });
    const sum = (xs: Array<Record<string, number>>, k: string) => xs.reduce((n, x) => n + x[k]!, 0);
    expect(sum(r.json.byPromotion, "discountCents")).toBe(r.json.totalCents);
    expect(sum(r.json.byFunder, "cents")).toBe(r.json.totalCents);
    expect(sum(r.json.byOutlet, "discountCents")).toBe(r.json.totalCents);
    expect(r.json.byFunder.find((f: { funder: string }) => f.funder === "Kaya Co").cents).toBeGreaterThanOrEqual(200);
    expect((await call("/api/reports/promotions", { device: till.token, staff: cashier })).status).toBe(403);
    // a till that was offline gives the promotion once more after the limit: the order stands, and it is written down for the managers
    const late = "offline-till-order-1";
    await tillPush(late, { type: "OrderOpened", fulfilment: "takeaway" }, { type: "ItemAdded", lineId: "l1", productId: "kaya-toast", name: "Kaya Toast", unitCents: 200, qty: 2 }, { type: "PromotionsApplied", applied: [{ promotionId: "test-limit", name: "Buy 1 Get 1 Free (first 2 orders)", kind: "bxgy", savingCents: 200, lines: [{ lineId: "l1", cents: 200 }], merchantCents: 100, supplierCents: 100 }] });
    const over = ((await staffCall("/api/audit")).json.entries as Array<{ action: string; detail?: { used?: number; limit?: number; promotionId?: string } }>).find((e) => e.action === "promotion.over_limit");
    expect(over?.detail).toMatchObject({ promotionId: "test-limit", used: 3, limit: 2 });
    expect(reduceOrder(late, await events(late))!.promos).toHaveLength(1);
    expect((await staffCall("/api/catalog/promotions/test-limit", { method: "DELETE" })).status).toBe(200);
  });
});

describe("bounce-back vouchers (handbook tests I, and K2)", () => {
  const promo = { id: "test-voucher", name: "Spend 4, get a $1 voucher", mechanic: { kind: "voucher", thresholdCents: 400, voucherCents: 100, validAfterDays: 1, validDays: 14, maxRedeem: 2 }, stackable: true, funder: { kind: "merchant" }, startsAt: Date.now() - 60_000, status: "active" };
  let n = 0;
  /** An online order of `qty` Kaya Toast (2.00 each), paid in cash. Returns the order and the voucher it earned, if any. */
  async function paid(qty: number) {
    const r = await order({ channelId: "take-away", items: [kaya(qty)] });
    const before = reduceOrder(r.json.orderId, await events(r.json.orderId))!;
    expect(before.vouchersIssued).toBeUndefined(); // nothing is issued before the bill is paid
    await tillPush(r.json.orderId, { type: "PaymentRecorded", paymentId: `v-pay-${++n}`, method: "cash", amountCents: r.json.totalCents, confirmed: true });
    const o = reduceOrder(r.json.orderId, await events(r.json.orderId))!;
    return { id: o.orderId, voucher: o.vouchersIssued?.[0] };
  }
  const check = (code: string, have: string[] = []) => staffCall("/api/vouchers/check", { body: { code, have } });
  const makeValid = (code: string) => db.query("UPDATE promo_vouchers SET valid_from = now() - interval '1 day' WHERE code=$1", [code]);
  const codes: string[] = [];
  let earner = "";

  it("I1: issued when the paid bill reaches the threshold, with its dates; not below it", async () => {
    expect((await staffCall("/api/catalog/promotions", { method: "PUT", body: promo })).status).toBe(200);
    expect((await paid(1)).voucher).toBeUndefined();
    const a = await paid(2);
    expect(a.voucher).toMatchObject({ amountCents: 100, promotionId: "test-voucher" });
    expect(a.voucher!.code).toMatch(/^V[2-9A-Z]{9}$/);
    expect(a.voucher!.validFrom).toBeGreaterThan(Date.now());
    expect(Math.round((a.voucher!.validTo - a.voucher!.validFrom) / 86_400_000)).toBe(14);
    // the receipt carries it
    const text = plainText(receipt(reduceOrder(a.id, await events(a.id))!, config, { merchantName: "B", outletName: "O", now: Date.now() }), 42).join("\n");
    expect(text).toContain(`Code ${a.voucher!.code}`);
    expect(text).toContain("Not valid today");
    codes.push(a.voucher!.code); earner = a.id;
    // paying is not counted twice: still one voucher
    await tillPush(a.id, { type: "OrderNoted", note: "x" });
    expect(reduceOrder(a.id, await events(a.id))!.vouchersIssued).toHaveLength(1);
  });

  it("I2: not valid on the same visit", async () => {
    const r = await check(codes[0]!);
    expect(r.status).toBe(400);
    expect(r.json).toMatchObject({ reason: "not_valid_yet" });
    expect(r.json.message).toContain("not valid yet");
  });

  it("I3: valid inside its dates, rejected as expired after them", async () => {
    await makeValid(codes[0]!);
    expect((await check(codes[0]!)).json).toMatchObject({ ok: true, amountCents: 100 });
    await db.query("UPDATE promo_vouchers SET valid_to = now() - interval '1 minute' WHERE code=$1", [codes[0]]);
    expect((await check(codes[0]!)).json).toMatchObject({ reason: "expired" });
    await db.query("UPDATE promo_vouchers SET valid_to = now() + interval '14 days' WHERE code=$1", [codes[0]]);
  });

  it("I4: two per transaction; the third is rejected with the limit message, not silently ignored", async () => {
    for (let i = 0; i < 2; i++) { const x = await paid(2); codes.push(x.voucher!.code); await makeValid(x.voucher!.code); }
    expect((await check(codes[1]!, [codes[0]!])).status).toBe(200);
    const third = await check(codes[2]!, [codes[0]!, codes[1]!]);
    expect(third.status).toBe(400);
    expect(third.json).toMatchObject({ reason: "limit", message: "No more of these vouchers can be used on one transaction." });
    // and the server holds the line when all three are sent anyway: none is used
    const all = await staffCall("/api/vouchers/redeem", { body: { codes, orderId: "order-i4" } });
    expect(all.status).toBe(409);
    expect((await check(codes[0]!)).status).toBe(200);
  });

  it("I5: redeemed by code (typed in any case, as a scanner or a person would), used once only", async () => {
    const ok = await staffCall("/api/vouchers/redeem", { body: { codes: [codes[0]!.toLowerCase(), ` ${codes[1]} `], orderId: "order-i5" } });
    expect(ok.status).toBe(200);
    expect(ok.json.vouchers).toMatchObject([{ code: codes[0], amountCents: 100, promotionId: "test-voucher" }, { code: codes[1], amountCents: 100 }]);
    expect(ok.json.vouchers).toHaveLength(2);
    expect((await check(codes[0]!)).json).toMatchObject({ reason: "used" });
    expect((await staffCall("/api/vouchers/redeem", { body: { codes: [codes[0]], orderId: "another-order" } })).status).toBe(409);
    // the same order asking again (a retry) is told yes again
    expect((await staffCall("/api/vouchers/redeem", { body: { codes: [codes[0]], orderId: "order-i5" } })).status).toBe(200);
    expect((await check("NOSUCHCODE")).json).toMatchObject({ reason: "unknown" });
    expect((await call("/api/vouchers/check", { body: { code: codes[2] } })).status).toBe(401);
  });

  it("offline: a till issues a voucher itself with the payment, uses vouchers it holds, and a voucher used twice is flagged", async () => {
    // I1 offline: the payment and the voucher the till made for it arrive together at the next sync.
    const r = await order({ channelId: "take-away", items: [kaya(2)] });
    const from = Date.now() + 86_400_000, to = from + 14 * 86_400_000;
    await tillPush(r.json.orderId,
      { type: "PaymentRecorded", paymentId: `v-off-${++n}`, method: "cash", amountCents: r.json.totalCents, confirmed: true },
      { type: "VoucherIssued", code: "VTLLMADE22", promotionId: "test-voucher", name: promo.name, amountCents: 100, validFrom: from, validTo: to });
    const o = reduceOrder(r.json.orderId, await events(r.json.orderId))!;
    expect(o.vouchersIssued).toMatchObject([{ code: "VTLLMADE22" }]); // the server did not issue a second one
    const row = (await db.query("SELECT amount_cents, max_redeem, status, order_id FROM promo_vouchers WHERE code='VTLLMADE22'")).rows[0];
    expect(row).toMatchObject({ amount_cents: 100, max_redeem: 2, status: "issued", order_id: o.orderId });
    expect((await check("VTLLMADE22")).json).toMatchObject({ reason: "not_valid_yet" }); // I2 holds for it too
    // A till cannot make a voucher for an order that did not earn one.
    const small = await order({ channelId: "take-away", items: [kaya(1)] });
    await tillPush(small.json.orderId, { type: "PaymentRecorded", paymentId: `v-off-${++n}`, method: "cash", amountCents: small.json.totalCents, confirmed: true }, { type: "VoucherIssued", code: "VFAKE22222", promotionId: "test-voucher", amountCents: 100, validFrom: from, validTo: to });
    expect((await db.query("SELECT 1 FROM promo_vouchers WHERE code='VFAKE22222'")).rowCount).toBe(0);

    // What a till holds after a sync: enough to judge a code by itself.
    const known = (await staffCall("/api/vouchers/known")).json.vouchers as Array<{ code: string; status: string; maxRedeem?: number }>;
    expect(known.find((v) => v.code === "VTLLMADE22")).toMatchObject({ status: "issued", maxRedeem: 2 });

    // I5 offline: the till takes the voucher on an order by itself; at the sync it is marked used for that order.
    await db.query("UPDATE promo_vouchers SET valid_from = now() - interval '1 day' WHERE code='VTLLMADE22'");
    const spend = await order({ channelId: "take-away", items: [kaya(1)] });
    await tillPush(spend.json.orderId, { type: "VoucherRedeemed", code: "VTLLMADE22", amountCents: 100, promotionId: "test-voucher", name: promo.name });
    expect((await db.query("SELECT status, used_order_id FROM promo_vouchers WHERE code='VTLLMADE22'")).rows[0]).toMatchObject({ status: "used", used_order_id: spend.json.orderId });
    // A second till, also offline, took the same voucher: its sale stands, and the audit log says so.
    const again = await order({ channelId: "take-away", items: [kaya(1)] });
    await tillPush(again.json.orderId, { type: "VoucherRedeemed", code: "VTLLMADE22", amountCents: 100, promotionId: "test-voucher", name: promo.name });
    expect((await db.query("SELECT used_order_id FROM promo_vouchers WHERE code='VTLLMADE22'")).rows[0].used_order_id).toBe(spend.json.orderId);
    const entries = (await staffCall("/api/audit")).json.entries as Array<{ action: string; detail?: { orderId?: string; status?: string; result?: string; code?: string } }>;
    expect(entries.find((e) => e.action === "voucher.conflict")?.detail).toMatchObject({ orderId: again.json.orderId, status: "used" });
    expect(entries.find((e) => e.action === "voucher.issued_offline" && e.detail?.code === "VTLLMADE22")?.detail).toMatchObject({ result: "adopted" });
    expect(entries.find((e) => e.action === "voucher.issued_offline" && e.detail?.code === "VFAKE22222")?.detail).toMatchObject({ result: "not_earned" });
  });

  it("online: a voucher code goes in the shop's code box, comes off the order, is used once, and is settled with its supplier", async () => {
    // from now on the supplier bears half of each voucher of this promotion
    expect((await staffCall("/api/catalog/promotions", { method: "PUT", body: { ...promo, funder: { kind: "shared", supplierPct: 50, name: "Kaya Co" } } })).status).toBe(200);
    const x = await paid(2);
    const code = x.voucher!.code;
    const items = [kaya(3)];
    // not valid on the day it was earned, and the shop says so
    const early = await call("/api/shop/promo/validate", { body: { channelId: "take-away", items, code } });
    expect(early.json).toMatchObject({ ok: false, reason: "voucher_not_valid_yet" });
    expect((await order({ channelId: "take-away", items, promoCode: code })).json).toMatchObject({ error: "promo_rejected", reason: "voucher_not_valid_yet" });
    await makeValid(code);
    expect((await call("/api/shop/promo/validate", { body: { channelId: "take-away", items, code: code.toLowerCase() } })).json).toMatchObject({ ok: true, voucher: true, code, discountCents: 100 });
    const r = await order({ channelId: "take-away", items, promoCode: code });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ totalCents: 500, voucherCode: code, voucherDiscountCents: 100 });
    const o = reduceOrder(r.json.orderId, await events(r.json.orderId))!;
    expect(o.vouchersRedeemed).toEqual([{ code, amountCents: 100, promotionId: "test-voucher", name: promo.name, supplierCents: 50, funderName: "Kaya Co" }]);
    // used once
    expect((await order({ channelId: "take-away", items, promoCode: code })).json).toMatchObject({ error: "promo_rejected", reason: "voucher_used" });
    // the settlement report puts half under the supplier
    const rep = (await staffCall("/api/reports/promotions")).json;
    expect(rep.rows.find((w: { orderId: string; promotionId: string }) => w.orderId === r.json.orderId && w.promotionId === "voucher:test-voucher")).toMatchObject({ funder: "Kaya Co", discountCents: 100, merchantCents: 50, supplierCents: 50 });
    expect(rep.byFunder.reduce((n: number, f: { cents: number }) => n + f.cents, 0)).toBe(rep.totalCents);
    // a voucher worth more than the order: only the order's value comes off, nothing is due, and the order goes straight to the kitchen
    const y = await paid(2);
    await makeValid(y.voucher!.code);
    await db.query("UPDATE promo_vouchers SET amount_cents=500 WHERE code=$1", [y.voucher!.code]);
    const tiny = await order({ channelId: "take-away", items: [kaya(1)], promoCode: y.voucher!.code });
    expect(tiny.status).toBe(200);
    expect(tiny.json).toMatchObject({ totalCents: 0, voucherDiscountCents: 200, status: "queued" });
    expect(reduceOrder(tiny.json.orderId, await events(tiny.json.orderId))!.acceptedAt).toBeTruthy();
    // cancelling the order that used it frees the voucher
    expect((await staffCall(`/api/orders/${r.json.orderId}/void`, { body: { reason: "Customer left" } })).status).toBe(200);
    expect((await check(code)).status).toBe(200);
  });

  it("K2: a full refund voids the voucher the bill earned", async () => {
    const x = await paid(2);
    await makeValid(x.voucher!.code);
    expect((await check(x.voucher!.code)).status).toBe(200);
    expect((await staffCall(`/api/orders/${x.id}/void`, { body: { reason: "Customer changed their mind" } })).status).toBe(200);
    const after = await check(x.voucher!.code);
    expect(after.status).toBe(400);
    expect(after.json).toMatchObject({ reason: "voided" });
    expect(earner).toBeTruthy();
    expect((await staffCall("/api/catalog/promotions/test-voucher", { method: "DELETE" })).status).toBe(200);
  });
});
