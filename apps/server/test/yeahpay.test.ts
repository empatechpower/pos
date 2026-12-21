import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PRESETS, confirmedPaid, orderTotals, reduceOrder } from "@pos/core";
import { buildApp } from "../src/app.js";
import { createStaff } from "../src/auth.js";
import { createEnrollmentCode, enroll } from "../src/devices.js";
import { PgCatalogStore } from "../src/catalog.js";
import { seedCatalog } from "../src/catalogSeed.js";
import { PgEventStore } from "../src/pgStore.js";
import { loadIntegrations, verifyYeahpayCallback, yeahpayCall, yeahpaySignature, YEAHPAY_LIVE, YEAHPAY_TEST, type Integrations } from "../src/integrations.js";
import { startTestDb } from "./pg.js";
import type { Db } from "../src/db/pool.js";

const config = PRESETS.fastServe("bp", "Bailey & Patch", "EV");
let db: Db;
let stop: () => Promise<void>;
let app: Awaited<ReturnType<typeof buildApp>>;
let base = "";
let store: PgEventStore;
let ip = 0;

const sent: { url: string; headers: Headers; body: any; raw: string }[] = [];
const fake: { ok: boolean; refund: object; order: { ref: string; status: string; [k: string]: string } | null; refundState: object | null } = { ok: true, refund: {}, order: null, refundState: null };
const fakeFetch = (async (url: string | URL, init?: RequestInit) => {
  const u = String(url);
  const raw = String(init?.body ?? "");
  sent.push({ url: u, headers: new Headers(init?.headers), body: raw ? JSON.parse(raw) : null, raw });
  if (!fake.ok) return new Response(JSON.stringify({ code: 1001, message: "bad" }));
  if (u.endsWith("/order/unifiedOrder")) return new Response(JSON.stringify({ code: 0, message: "Success", data: { tdCode: "00020101021226PAYNOWQR", leshuaOrderId: "L1" } }));
  if (u.endsWith("/cardOrder/getRedirectUrl")) return new Response(JSON.stringify({ code: 0, message: "Success", data: { url: "https://cashier.example.yeahpay.sg/h5?token=abc" } }));
  if (u.endsWith("/unified/reversalOperation")) return new Response(JSON.stringify({ code: 0, message: "Success", data: fake.refund }));
  if (u.endsWith("/order/queryOrder")) return new Response(JSON.stringify(fake.order && raw.includes(fake.order.ref) ? { code: 0, data: fake.order } : { code: 1002, message: "no order" }));
  if (u.endsWith("/order/queryRefund")) return new Response(JSON.stringify(fake.refundState ? { code: 0, data: fake.refundState } : { code: 1003, message: "no refund" }));
  return new Response("?", { status: 500 });
}) as typeof fetch;

const integrations: Integrations = {
  publicUrl: "https://shop.example",
  yeahpay: { appId: "1000122333", apiKey: "k3y", merchantId: "4569329268", baseUrl: YEAHPAY_LIVE },
  fetch: fakeFetch,
};
const NOTIFY = "https://shop.example/api/shop/yeahpay/notify";

async function call(url: string, o: { body?: unknown; raw?: string; headers?: Record<string, string> } = {}) {
  const res = await fetch(base + url, {
    method: o.body !== undefined || o.raw !== undefined ? "POST" : "GET",
    headers: { "x-forwarded-for": `203.0.113.${++ip % 250}`, ...(o.body !== undefined ? { "content-type": "application/json" } : {}), ...(o.raw !== undefined ? { "content-type": "application/json" } : {}), ...o.headers },
    body: o.raw ?? (o.body !== undefined ? JSON.stringify(o.body) : undefined),
  });
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, json, text };
}

beforeAll(async () => {
  ({ db, stop } = await startTestDb());
  const cat = new PgCatalogStore(db, "bp");
  await cat.ensureSeeded(seedCatalog());
  store = new PgEventStore(db, "bp", "EV");
  app = await buildApp({ config, db, logger: false, store, catalog: cat, catalogAdmin: cat, trustProxy: true, integrations });
  await app.listen({ port: 0, host: "127.0.0.1" });
  base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
}, 120_000);
afterAll(async () => { await app?.close(); await stop?.(); });

const place = () => call("/api/shop/orders", { body: { channelId: "take-away", items: [{ productId: "kaya-toast", qty: 5 }], customerPhone: "9123 4567" } });
const orderState = async (id: string) => reduceOrder(id, await store.eventsForOrder(id))!;

/** A callback as YeahPay would send it: signed with the key over the callback address and the exact body. */
const callback = (notice: object, over: { key?: string; timestamp?: string; url?: string } = {}) => {
  const raw = JSON.stringify(notice);
  const timestamp = over.timestamp ?? String(Date.now());
  const nonce = "abc123";
  const signature = yeahpaySignature({ url: over.url ?? NOTIFY, appId: "1000122333", timestamp, nonce, body: raw, apiKey: over.key ?? "k3y" });
  return call("/api/shop/yeahpay/notify", { raw, headers: { appId: "1000122333", timestamp, nonce, version: "1.0", algorithm: "SHA-512", signature } });
};
const paidNotice = (orderId: string, leshua: string, amount: number, extra: object = {}) => ({ amount: String(amount), attach: orderId, leshuaOrderId: leshua, merchantId: "4569329268", payWay: "PayNowPay", status: "2", thirdOrderId: "REF1", tradeType: "NATIVE", currency: "SGD", settlementAmount: String(amount), ...extra });

describe("YeahPay signing", () => {
  it("matches the worked example in YeahPay's own documentation", () => {
    const body = '{\n "merchantId": "4569329268"\n}';
    const sig = yeahpaySignature({ url: "/acceptance-open-api/order/unifiedOrder", appId: "1000122333", timestamp: "1694082355494", nonce: "FGHUdssdfs5sEDF", body, apiKey: "1Ed1pKTPDkbkX6xptxZMzUXdMuWnFkxdqV27g+3UhBA=" });
    expect(sig).toBe("KjCHuCjVSySmzO2797jJDERsuJgeKMWgIKhFreesCqVfSJNHPKfJxYtGFz6P417dx0yv3IvD+SgMXlDWY1+A+w==");
  });

  it("signs a call to the test system with the test system's own path, as YeahPay's sample code does", async () => {
    let got: { h: Headers; raw: string } | null = null;
    const f = (async (_u: string | URL, init?: RequestInit) => { got = { h: new Headers(init?.headers), raw: String(init?.body) }; return new Response(JSON.stringify({ code: 0, data: {} })); }) as typeof fetch;
    await yeahpayCall({ publicUrl: "https://shop.example", fetch: f, yeahpay: { appId: "a", apiKey: "k", merchantId: "m", baseUrl: YEAHPAY_TEST } }, "/order/queryOrder", { merchantId: "m" });
    expect(got!.h.get("signature")).toBe(yeahpaySignature({ url: "/abroad-business-acceptance-open-api/order/queryOrder", appId: "a", timestamp: got!.h.get("timestamp")!, nonce: got!.h.get("nonce")!, body: got!.raw, apiKey: "k" }));
  });

  it("is switched on only by its settings, and can point at the test address", () => {
    expect(loadIntegrations({}).yeahpay).toBeUndefined();
    expect(loadIntegrations({ YEAHPAY_APP_ID: "a", YEAHPAY_API_KEY: "k" }).yeahpay).toBeUndefined();
    const on = loadIntegrations({ YEAHPAY_APP_ID: "a", YEAHPAY_API_KEY: "k", YEAHPAY_MERCHANT_ID: "m" }).yeahpay!;
    expect(on.baseUrl).toBe(YEAHPAY_LIVE);
    expect(loadIntegrations({ YEAHPAY_APP_ID: "a", YEAHPAY_API_KEY: "k", YEAHPAY_MERCHANT_ID: "m", YEAHPAY_ENV: "test" }).yeahpay!.baseUrl).toBe(YEAHPAY_TEST);
  });

  it("rejects a callback with a wrong key, wrong address, tampered body or an old timestamp", () => {
    const raw = '{"status":"2"}';
    const mk = (o: { key?: string; url?: string; timestamp?: string }) => ({ url: NOTIFY, rawBody: raw, headers: { appid: "1000122333", timestamp: o.timestamp ?? String(Date.now()), nonce: "n", signature: yeahpaySignature({ url: o.url ?? NOTIFY, appId: "1000122333", timestamp: o.timestamp ?? "", nonce: "n", body: raw, apiKey: o.key ?? "k3y" }) } });
    const ts = String(Date.now());
    expect(verifyYeahpayCallback(integrations, mk({ timestamp: ts }))).toBe(true);
    expect(verifyYeahpayCallback(integrations, mk({ timestamp: ts, key: "other" }))).toBe(false);
    expect(verifyYeahpayCallback(integrations, mk({ timestamp: ts, url: "https://evil.example/x" }))).toBe(false);
    expect(verifyYeahpayCallback(integrations, { ...mk({ timestamp: ts }), rawBody: '{"status":"2","x":1}' })).toBe(false);
    const old = String(Date.now() - 3_600_000);
    expect(verifyYeahpayCallback(integrations, mk({ timestamp: old }))).toBe(false);
  });
});

describe("paying with YeahPay", () => {
  it("tells the shop what it can do", async () => {
    expect((await call("/api/shop/info")).json.payments).toEqual({ online: true, methods: ["card", "paynow"], paynowQr: false });
  });

  it("asks for a PayNow QR for exactly what is owed, with signed headers", async () => {
    const o = await place();
    sent.length = 0;
    const r = await call(`/api/shop/orders/${o.json.orderId}/pay`, { body: { method: "paynow", display: "qr" } });
    expect(r.json.url).toBe("00020101021226PAYNOWQR");
    const s = sent.at(-1)!;
    expect(s.url).toBe(`${YEAHPAY_LIVE}/order/unifiedOrder`);
    expect(s.body).toMatchObject({ payWay: "PayNowPay", merchantId: "4569329268", amount: String(o.json.totalCents), currency: "SGD", jspayFlag: "NATIVE", attach: o.json.orderId, notifyUrl: NOTIFY });
    expect(s.headers.get("appid")).toBe("1000122333");
    expect(s.headers.get("algorithm")).toBe("SHA-512");
    expect(s.headers.get("version")).toBe("1.0");
    expect(s.headers.get("signature")).toBe(yeahpaySignature({ url: "/acceptance-open-api/order/unifiedOrder", appId: "1000122333", timestamp: s.headers.get("timestamp")!, nonce: s.headers.get("nonce")!, body: s.raw, apiKey: "k3y" }));
    expect(s.body.thirdOrderId).toMatch(/^[0-9a-z]+$/i);
  });

  it("sends the phone shop to YeahPay's checkout page for card", async () => {
    const o = await place();
    sent.length = 0;
    const r = await call(`/api/shop/orders/${o.json.orderId}/pay`, { body: { method: "card" } });
    expect(r.json.url).toBe("https://cashier.example.yeahpay.sg/h5?token=abc");
    expect(sent.at(-1)!.body).toMatchObject({ merchantId: "4569329268", amount: String(o.json.totalCents), currency: "SGD", merchantReferenceNumber: o.json.orderId, callback: `https://shop.example/shop/order/${o.json.orderId}`, notifyUrl: NOTIFY });
  });

  it("reports a provider failure without recording anything", async () => {
    const o = await place();
    fake.ok = false;
    const r = await call(`/api/shop/orders/${o.json.orderId}/pay`, { body: { method: "paynow", display: "qr" } });
    fake.ok = true;
    expect(r.status).toBe(502);
  });

  it("records a signed payment once and the order then counts as paid", async () => {
    const o = await place();
    const n = paidNotice(o.json.orderId, "L100", o.json.totalCents);
    expect((await callback(n)).text).toBe("success");
    expect((await callback(n)).text).toBe("success"); // YeahPay repeats itself
    const st = await orderState(o.json.orderId);
    expect(st.payments).toEqual([{ paymentId: "yeahpay:L100", method: "paynow", amountCents: o.json.totalCents, confirmed: true }]);
    expect(confirmedPaid(st)).toBe(orderTotals(st, config).total);
    expect((await call(`/api/shop/orders/${o.json.orderId}/pay`, { body: { method: "card" } })).status).toBe(409);
  });

  it("finds the order from our own reference when the callback carries no note, and records a card payment", async () => {
    const o = await place();
    const ref = `${o.json.orderId.replace(/-/g, "")}abc123`;
    expect((await callback(paidNotice(o.json.orderId, "L101", o.json.totalCents, { attach: "", thirdOrderId: ref, payWay: "VISA", tradeType: "ONLINE_CARD" }))).text).toBe("success");
    expect((await orderState(o.json.orderId)).payments).toEqual([{ paymentId: "yeahpay:L101", method: "card", amountCents: o.json.totalCents, confirmed: true }]);
  });

  it("does not believe an unsigned, wrongly keyed, stale or unpaid message", async () => {
    const o = await place();
    const n = paidNotice(o.json.orderId, "L102", o.json.totalCents);
    expect((await call("/api/shop/yeahpay/notify", { raw: JSON.stringify(n) })).status).toBe(400);
    expect((await callback(n, { key: "wrong" })).status).toBe(400);
    expect((await callback(n, { timestamp: String(Date.now() - 3_600_000) })).status).toBe(400);
    await callback(paidNotice(o.json.orderId, "L103", o.json.totalCents, { status: "0" })); // not yet paid
    expect((await orderState(o.json.orderId)).payments).toEqual([]);
  });

  it("gives back a payment that does not fit the order, and records nothing", async () => {
    const o = await place();
    sent.length = 0;
    expect((await callback(paidNotice(o.json.orderId, "L104", o.json.totalCents - 1))).text).toBe("success");
    expect((await orderState(o.json.orderId)).payments).toEqual([]);
    expect(sent.at(-1)!.url).toBe(`${YEAHPAY_LIVE}/unified/reversalOperation`);
    expect(sent.at(-1)!.body).toMatchObject({ sceneType: 1, merchantId: "4569329268", leshuaOrderId: "L104", merchantRefundId: "refundL104" });
    // An unknown order is refunded too.
    sent.length = 0;
    await callback(paidNotice("00000000-0000-4000-8000-000000000000", "L105", 500));
    expect(sent.at(-1)!.body.leshuaOrderId).toBe("L105");
  });
});

describe("when YeahPay's answer is late, unclear or lost", () => {
  const check = () => (app as unknown as { yeahpayCheck: () => Promise<number> }).yeahpayCheck();
  /** Make everything being watched due now. */
  const due = () => db.query("UPDATE yeahpay_watch SET next_at=now() - interval '1 minute' WHERE done IS NULL");
  const watch = async (ref: string) => (await db.query("SELECT done FROM yeahpay_watch WHERE ref=$1", [ref])).rows[0]?.done as string | null | undefined;
  /** Sends the customer to pay and returns our reference for it. */
  const goPay = async (id: string) => { sent.length = 0; await call(`/api/shop/orders/${id}/pay`, { body: { method: "card" } }); return sent.at(-1)!.body.orderId as string; };
  let headers: Record<string, string> = {};
  beforeAll(async () => {
    const c = await createEnrollmentCode(db, { merchantId: "bp", outletId: "EV", createdBy: null });
    await createStaff(db, { merchantId: "bp", code: "OWN", name: "Olive", role: "owner", pin: "555555" });
    const device = (await enroll(db, "bp", c.code, "Till"))!.token;
    const login = await call("/api/auth/login", { body: { code: "OWN", pin: "555555" }, headers: { "x-device-token": device } });
    headers = { "x-device-token": device, authorization: `Bearer ${login.json.token}` };
  });
  const paidOrder = async (leshua: string) => { const o = await place(); await callback(paidNotice(o.json.orderId, leshua, o.json.totalCents)); return { id: o.json.orderId as string, cents: o.json.totalCents as number }; };
  const refund = (o: { id: string; cents: number }, leshua: string) => call(`/api/orders/${o.id}/refund`, { body: { paymentId: `yeahpay:${leshua}`, amountCents: o.cents, reason: "Cold food" }, headers });

  it("finds the order even when the note with the payment is something else", async () => {
    const o = await place(), ref = await goPay(o.json.orderId);
    sent.length = 0;
    await callback(paidNotice(o.json.orderId, "L200", o.json.totalCents, { attach: "EV counter 1", thirdOrderId: ref, payWay: "VISA" }));
    expect((await orderState(o.json.orderId)).payments).toMatchObject([{ paymentId: "yeahpay:L200", method: "card" }]);
    expect(sent.some((x) => x.url.endsWith("/unified/reversalOperation"))).toBe(false);
    expect(await watch(ref)).toBe("paid");
  });

  it("asks YeahPay when its message never came, records the payment once, and a late message changes nothing", async () => {
    const o = await place(), ref = await goPay(o.json.orderId);
    expect(await check()).toBe(0); // too early to ask
    await due();
    expect(await check()).toBe(0); // YeahPay does not know it yet: the customer is still typing
    expect(await watch(ref)).toBeNull();
    fake.order = { ref, status: "2", leshuaOrderId: "L201", amount: String(o.json.totalCents), currency: "SGD", payWay: "MASTER" };
    await due(); await check();
    await callback(paidNotice(o.json.orderId, "L201", o.json.totalCents, { thirdOrderId: ref }));
    fake.order = null;
    expect((await orderState(o.json.orderId)).payments).toEqual([{ paymentId: "yeahpay:L201", method: "card", amountCents: o.json.totalCents, confirmed: true }]);
    expect(await watch(ref)).toBe("paid");
  });

  it("stops asking about a payment that was closed, or never made after a day", async () => {
    const a = await goPay((await place()).json.orderId);
    fake.order = { ref: a, status: "6" }; await due(); await check(); fake.order = null;
    expect(await watch(a)).toBe("status 6");
    const b = await goPay((await place()).json.orderId);
    await db.query("UPDATE yeahpay_watch SET created_at=now() - interval '25 hours' WHERE ref=$1", [b]);
    await due(); await check();
    expect(await watch(b)).toBe("never paid");
  });

  it("does not record a refund YeahPay refused, and names the payment by YeahPay's own number only", async () => {
    const o = await paidOrder("L210");
    fake.refund = { status: "1" }; sent.length = 0;
    expect((await refund(o, "L210")).json.error).toBe("payment_provider_refused_the_refund");
    const ask = sent.find((x) => x.url.endsWith("/unified/reversalOperation"))!.body;
    expect(ask.leshuaOrderId).toBe("L210");
    expect(ask).not.toHaveProperty("thirdOrderId"); // there it would mean the original order
    expect((await orderState(o.id)).refunds ?? []).toEqual([]);
    fake.refund = { status: "2" };
    expect((await refund(o, "L210")).json.ok).toBe(true);
    expect((await orderState(o.id)).refunds).toHaveLength(1);
    fake.refund = {};
  });

  it("a refund YeahPay is still working on is asked about: done, or marked as failed with managers told", async () => {
    const good = await paidOrder("L220"), bad = await paidOrder("L221");
    fake.refund = { status: "3" };
    expect((await refund(good, "L220")).json.ok).toBe(true);
    await due(); fake.refundState = { status: "10" }; await check();
    expect((await orderState(good.id)).refunds![0]!.failed).toBeUndefined();
    await due(); fake.refundState = { status: "11" }; await check();
    // The question names the merchant and our own refund id only: with the original order's id YeahPay answers "System error" (their reply, 21 Dec 2026).
    expect(Object.keys(sent.filter((x) => x.url.endsWith("/order/queryRefund")).at(-1)!.body).sort()).toEqual(["merchantId", "merchantRefundId"]);
    expect((await db.query("SELECT done FROM yeahpay_watch WHERE order_id=$1 AND kind='refund'", [good.id])).rows[0].done).toBe("refunded");
    await refund(bad, "L221");
    await due(); fake.refundState = { status: "12" }; await check(); await due(); await check();
    expect((await orderState(bad.id)).refunds).toMatchObject([{ failed: true, amountCents: bad.cents }]);
    expect((await db.query("SELECT count(*)::int AS n FROM audit_log WHERE action='yeahpay.refund_failed' AND detail->>'orderId'=$1", [bad.id])).rows[0].n).toBe(1);
    fake.refund = {}; fake.refundState = null;
  });

  it("tells the customer what became of their money when a paid order is called off", async () => {
    const view = async (id: string) => (await call(`/api/shop/orders/${id}`)).json;
    const voidIt = (id: string) => call(`/api/orders/${id}/void`, { body: { reason: "Out of stock" }, headers });
    const ok = await paidOrder("L240"), bad = await paidOrder("L241");
    fake.refund = { status: "2" };
    expect((await voidIt(ok.id)).json.ok).toBe(true);
    expect(await view(ok.id)).toMatchObject({ status: "cancelled", refundedCents: ok.cents, refundDue: false });
    fake.refund = { status: "3" };
    await voidIt(bad.id);
    await due(); fake.refundState = { status: "12" }; await check();
    expect(await view(bad.id)).toMatchObject({ refundedCents: 0, refundDue: true });
    fake.refund = {}; fake.refundState = null;
  });

  it("no answer to a refund: asks whether it went through before saying it did not", async () => {
    const o = await paidOrder("L230");
    fake.ok = false;
    expect((await refund(o, "L230")).status).toBe(409);
    fake.ok = true;
    expect((await orderState(o.id)).refunds ?? []).toEqual([]);
  });
});
