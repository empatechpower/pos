import { generateKeyPairSync } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PRESETS, checkStanding, confirmedPaid, orderTotals, reduceOrder } from "@pos/core";
import { buildApp } from "../src/app.js";
import { createStaff } from "../src/auth.js";
import { createEnrollmentCode, enroll } from "../src/devices.js";
import { PgCatalogStore } from "../src/catalog.js";
import { seedCatalog } from "../src/catalogSeed.js";
import { PgEventStore } from "../src/pgStore.js";
import { YEAHPAY_LIVE, type Integrations } from "../src/integrations.js";
import { MISPOS_LIVE, cleanPem, open, paymentOutcome, refundOutcome, seal, signOf, sorted, type Json } from "../src/yeahpayMispos.js";
import { startTestDb } from "./pg.js";
import type { Db } from "../src/db/pool.js";

/**
 * Card terminals (cardTerminals.ts) against a pretend YeahPay: it opens what the server sends with "YeahPay's" private key, checks the
 * signature with the terminal's salt, and answers sealed to our public key, the way the real gateway did on 22 Dec 2026.
 */
const config = PRESETS.fastServe("bp", "Bailey & Patch", "EV");
const pair = () => generateKeyPairSync("rsa", { modulusLength: 2048, publicKeyEncoding: { type: "spki", format: "pem" }, privateKeyEncoding: { type: "pkcs8", format: "pem" } });
const OURS = pair(), THEIRS = pair();
const SN = "P3Z5269WJ0249", SALT = "S4ltS4ltS4ltS4ltS4ltS4ltS4ltS4lt", APP = "mispos00624678";

let db: Db;
let stop: () => Promise<void>;
let app: Awaited<ReturnType<typeof buildApp>>;
let base = "";
let store: PgEventStore;
let clock = Date.now();
let ip = 0;

type Fields = Record<string, string>;
/** The pretend YeahPay. `card`, `wallet`, `voidCard` say how the next request of that kind ends. */
const yp = {
  seen: [] as Array<{ action: string; fields: Fields; appId: string; deviceSn: string; url: string }>,
  orders: new Map<string, { paid: boolean; data: Record<string, Json>; refunds: Map<string, Record<string, Json>> }>(),
  card: "approve" as "approve" | "decline" | "lost-but-paid" | "lost" | "hang" | "busy" | "not-bound",
  wallet: "approve" as "approve" | "closed",
  voidCard: "ok" as "ok" | "settled" | "lost",
  refundQr: "ok" as "ok" | "refuse",
  release: null as null | ((how: "cancelled" | "approve") => void),
  n: 0,
};
const tradeSent: Array<{ url: string; body: any }> = [];
const cardData = (f: Fields, id: string): Record<string, Json> => ({ action: "TRADE.CARD.CONSUME", success: "true", amount: f.amount!, bizOrderId: f.bizOrderId!, orderId: id, payWay: "VISA", payWayCode: "VISA", cardNo: "483196****7630", currency: "SGD", deviceSn: SN });

async function gateway(url: string, init?: RequestInit): Promise<Response> {
  const m = JSON.parse(String(init?.body)) as { key: string; data: string; securityTrailer: { nonce: string; sign: string }; messageHeader: { action: string; deviceSn: string } };
  const headers = new Headers(init?.headers);
  if (headers.get("AppId") !== APP) return new Response(JSON.stringify({ code: 401, msg: "Authentication failed" }), { status: 401 });
  if (m.messageHeader.deviceSn !== SN) return new Response(JSON.stringify({ code: 40002, msg: "Collection terminal not bound to merchant" }), { status: 400 });
  let got: { body: Json; signed: boolean };
  try { got = open(m, THEIRS.privateKey, SALT); } catch { return new Response(JSON.stringify({ code: 401, msg: "Authentication failed" }), { status: 401 }); }
  if (!got.signed) return new Response(JSON.stringify({ code: 40001, msg: "Signature failed" }), { status: 400 });
  const action = m.messageHeader.action, fields = Object.values(got.body as Record<string, Fields>)[0]!;
  yp.seen.push({ action, fields, appId: headers.get("AppId")!, deviceSn: m.messageHeader.deviceSn, url });
  const answer = (body: Record<string, Json>) => new Response(JSON.stringify({ ...seal(body, OURS.publicKey, SALT), messageHeader: { ...m.messageHeader, messageType: "Response" } }));
  const ok = (name: string, data: Record<string, Json>) => answer({ code: 0, msg: "success", traceId: "t", [name]: data });
  const biz = fields.bizOrderId!;

  if (action === "TRADE.CARD.CONSUME") {
    const id = `YP${++yp.n}`, data = cardData(fields, id);
    if (yp.card === "not-bound") return new Response(JSON.stringify({ code: 40003, msg: "Cloud payment switch not enabled for the collection terminal" }), { status: 400 });
    if (yp.card === "busy") return answer({ code: -1001, msg: "Transaction in progress, please wait" });
    if (yp.card === "decline") { yp.orders.set(biz, { paid: false, data: { ...data, success: "false", errorMsg: "Declined" }, refunds: new Map() }); return answer({ code: -2004, msg: "Card consumption failed" }); }
    if (yp.card === "lost") throw new Error("socket hang up");
    if (yp.card === "lost-but-paid") { yp.orders.set(biz, { paid: true, data, refunds: new Map() }); throw new Error("socket hang up"); }
    if (yp.card === "hang") {
      const how = await new Promise<"cancelled" | "approve">((r) => { yp.release = r; });
      yp.release = null;
      if (how === "cancelled") return answer({ code: -1027, msg: "Transaction cancelled" });
    }
    yp.orders.set(biz, { paid: true, data, refunds: new Map() });
    return ok("tradeCardResponse", data);
  }
  if (action.startsWith("TRADE.QRCODE.")) {
    const id = `YP${++yp.n}`, way = action.slice("TRADE.QRCODE.".length);
    const data: Record<string, Json> = { action, status: yp.wallet === "approve" ? 2 : 3, orderAmount: fields.amount!, receiveAmount: fields.amount!, bizOrderId: biz, orderId: id, payWay: way === "GrabPay" ? "GrabPay" : way, payWayCode: way, receiveCurrency: "SGD", message: yp.wallet === "approve" ? "" : "closed" };
    yp.orders.set(biz, { paid: yp.wallet === "approve", data, refunds: new Map() });
    return ok("tradeScanPaymentResponse", data);
  }
  if (action === "TRADE.QUERY.ORDER") {
    const o = yp.orders.get(biz);
    if (!o) return answer({ code: 40004, msg: "Order number does not exist" });
    if (fields.bizRefundId) { const r = o.refunds.get(fields.bizRefundId); return r ? ok(r.refundStatus !== undefined ? "tradeScanRefundResponse" : "tradeCardResponse", r) : answer({ code: 40004, msg: "Order number does not exist" }); }
    return ok(o.data.status !== undefined ? "tradeScanPaymentResponse" : "tradeCardResponse", o.data);
  }
  if (action === "TRADE.CANCEL.ORDER") { yp.release?.("cancelled"); return answer({ code: 0, msg: "success" }); }
  if (action === "TRADE.CARD.CANCEL" || action === "TRADE.CARD.REFUND") {
    const o = yp.orders.get(biz)!;
    if (action === "TRADE.CARD.CANCEL" && fields.amount !== undefined) return answer({ code: 40010, msg: "Amount parameter invalid during void" });
    if (action === "TRADE.CARD.CANCEL" && yp.voidCard === "settled") return answer({ code: -2005, msg: "Card cancellation failed" });
    const data: Record<string, Json> = { action, success: "true", amount: `-${o.data.amount}`, bizOrderId: biz, bizRefundId: fields.bizRefundId!, orderId: String(o.data.orderId) };
    o.refunds.set(fields.bizRefundId!, data);
    if (yp.voidCard === "lost") throw new Error("socket hang up");
    return ok("tradeCardResponse", data);
  }
  if (action === "TRADE.SCAN.REFUND") {
    const o = yp.orders.get(biz)!;
    const data: Record<string, Json> = { action, refundStatus: yp.refundQr === "ok" ? "11" : "12", refundAmount: fields.amount!, bizOrderId: biz, bizRefundId: fields.bizRefundId!, orderId: String(o.data.orderId), message: yp.refundQr === "ok" ? "" : "refused" };
    o.refunds.set(fields.bizRefundId!, data);
    return ok("tradeScanRefundResponse", data);
  }
  return answer({ code: 40006, msg: "Operation not supported" });
}
const fakeFetch = (async (url: string | URL, init?: RequestInit) => {
  const u = String(url);
  if (u.startsWith(MISPOS_LIVE)) return gateway(u, init);
  tradeSent.push({ url: u, body: JSON.parse(String(init?.body ?? "{}")) });
  if (u.endsWith("/unified/reversalOperation")) return new Response(JSON.stringify({ code: 0, message: "Success", data: { status: "2" } }));
  return new Response(JSON.stringify({ code: 1002, message: "no" }));
}) as typeof fetch;
const integrations: Integrations = { publicUrl: "https://shop.example", yeahpay: { appId: "1000122333", apiKey: "k3y", merchantId: "4569329268", baseUrl: YEAHPAY_LIVE }, fetch: fakeFetch };

let headers: Record<string, string> = {};
async function call(url: string, o: { body?: unknown; method?: string; headers?: Record<string, string> } = {}) {
  const res = await fetch(base + url, {
    method: o.method ?? (o.body !== undefined ? "POST" : "GET"),
    headers: { "x-forwarded-for": `203.0.113.${++ip % 250}`, ...(o.body !== undefined ? { "content-type": "application/json" } : {}), ...(o.headers ?? headers) },
    body: o.body !== undefined ? JSON.stringify(o.body) : undefined,
  });
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, json, text };
}
const place = async () => { const r = await call("/api/shop/orders", { body: { channelId: "take-away", items: [{ productId: "kaya-toast", qty: 5 }], customerPhone: "9123 4567" }, headers: {} }); return { id: r.json.orderId as string, cents: r.json.totalCents as number }; };
const orderState = async (id: string) => reduceOrder(id, await store.eventsForOrder(id))!;
// The test's clock stands still unless moved; a payment is always later than the order it pays.
const charge = (orderId: string, method = "card", terminalId?: string) => (clock += 1000, call("/api/payments/terminal/charge", { body: { orderId, method, ...(terminalId ? { terminalId } : {}) } }));
const status = async (paymentId: string) => (await call(`/api/payments/terminal/status/${paymentId}`)).json as { state: string; message?: string; payWay?: string };
/** Ask the way the till does, until the payment leaves `while`. */
async function until(paymentId: string, leave: string[] = ["waiting", "checking"]): Promise<{ state: string; message?: string }> {
  for (let i = 0; i < 200; i++) { const s = await status(paymentId); if (!leave.includes(s.state)) return s; await new Promise((r) => setTimeout(r, 25)); }
  throw new Error(`payment ${paymentId} never left ${leave.join("/")}`);
}
const row = async (paymentId: string) => (await db.query("SELECT * FROM card_terminal_payments WHERE payment_id=$1", [paymentId])).rows[0];
const refund = (o: { id: string; cents: number }, providerId: string) => call(`/api/orders/${o.id}/refund`, { body: { paymentId: `yeahpay:${providerId}`, amountCents: o.cents, reason: "Wrong order" } });
let terminalId = "", tillId = "";

beforeAll(async () => {
  ({ db, stop } = await startTestDb());
  const cat = new PgCatalogStore(db, "bp");
  await cat.ensureSeeded(seedCatalog());
  store = new PgEventStore(db, "bp", "EV");
  app = await buildApp({ config, db, logger: false, store, catalog: cat, catalogAdmin: cat, trustProxy: true, integrations, now: () => clock, env: { ...process.env, SECRETS_KEY: "ab".repeat(32) } });
  await app.listen({ port: 0, host: "127.0.0.1" });
  base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
  const c = await createEnrollmentCode(db, { merchantId: "bp", outletId: "EV", createdBy: null });
  await createStaff(db, { merchantId: "bp", code: "OWN", name: "Olive", role: "owner", pin: "555555" });
  await createStaff(db, { merchantId: "bp", code: "MGR", name: "Mina", role: "manager", pin: "444444" });
  const enrolled = (await enroll(db, "bp", c.code, "Till"))!;
  const device = enrolled.token;
  tillId = enrolled.device.id;
  const login = await call("/api/auth/login", { body: { code: "OWN", pin: "555555" }, headers: { "x-device-token": device } });
  headers = { "x-device-token": device, authorization: `Bearer ${login.json.token}` };
}, 120_000);
afterAll(async () => { yp.release?.("cancelled"); await app?.close(); await stop?.(); });
beforeEach(() => { yp.card = "approve"; yp.wallet = "approve"; yp.voidCard = "ok"; yp.refundQr = "ok"; yp.seen.length = 0; tradeSent.length = 0; clock = Date.now(); });

describe("YeahPay Cloud MISPOS: the protocol", () => {
  it("signs as YeahPay's own sample code does, and sorts as their document shows", () => {
    const example = { paymentRequest: { bizOrderId: "TEST202409031556502E2BA85A", amount: "0.01" } };
    expect(JSON.stringify(sorted(example))).toBe('{"paymentRequest":{"amount":"0.01","bizOrderId":"TEST202409031556502E2BA85A"}}');
    expect(signOf("I9MQ2VJBOIKMQTIM8CORD5DVVHEUMIR1", example)).toBe("5efa645672e716a68807fc979f1e1ff78a76fcc4c8a27ddb8795482c4775dcc4");
    expect(JSON.stringify(sorted({ b: "", d: null, c: { b: "", a: "" }, a: "" }))).toBe('{"a":"","b":"","c":{"a":"","b":""}}');
  });
  it("a sealed message opens only with the right key, and a wrong salt is caught", () => {
    const body = { paymentRequest: { amount: "0.02", bizOrderId: "RZ0000000000000001" } };
    expect(open(seal(body, THEIRS.publicKey, SALT), THEIRS.privateKey, SALT)).toEqual({ body, signed: true });
    expect(open(seal(body, THEIRS.publicKey, SALT), THEIRS.privateKey, "another-salt").signed).toBe(false);
    expect(() => open(seal(body, THEIRS.publicKey, SALT), OURS.privateKey, SALT)).toThrow();
  });
  it("takes a pasted key only when it is a whole one of the right kind", () => {
    expect(cleanPem(OURS.privateKey.replace(/\n/g, "\r\n") + "\r\n", "private")).toBe(OURS.privateKey.trim());
    expect(cleanPem(OURS.publicKey, "private")).toBeNull();
    expect(cleanPem(OURS.privateKey, "public")).toBeNull();
    expect(cleanPem(OURS.privateKey.split("\n").slice(0, 5).join("\n"), "private")).toBeNull();
    expect(cleanPem("hello", "public")).toBeNull();
  });
  it("no answer is never read as a failed payment", () => {
    expect(paymentOutcome({ kind: "silent", why: "timeout" }).state).toBe("unknown");
    expect(paymentOutcome({ kind: "refused", code: 50003, msg: "Timeout, please query", http: 400 }).state).toBe("unknown");
    expect(paymentOutcome({ kind: "answer", code: 0, msg: "success", data: { success: "unknow" } }).state).toBe("unknown");
    expect(paymentOutcome({ kind: "answer", code: 0, msg: "success", data: { status: 1 } }).state).toBe("unknown");
    expect(paymentOutcome({ kind: "answer", code: 0, msg: "success", data: null }).state).toBe("unknown");
    expect(paymentOutcome({ kind: "answer", code: 0, msg: "success", data: { success: "true", orderId: "Y" } }).state).toBe("paid");
    expect(paymentOutcome({ kind: "answer", code: 0, msg: "success", data: { status: 2, orderId: "Y" } }).state).toBe("paid");
    expect(paymentOutcome({ kind: "answer", code: -2004, msg: "Card consumption failed", data: null }).state).toBe("failed");
    expect(paymentOutcome({ kind: "refused", code: 40003, msg: "off", http: 400 }).state).toBe("failed");
    expect(refundOutcome({ kind: "answer", code: 0, msg: "", data: { refundStatus: "11" } }).state).toBe("done");
    expect(refundOutcome({ kind: "answer", code: 0, msg: "", data: { refundStatus: "10" } }).state).toBe("unknown");
    expect(refundOutcome({ kind: "silent", why: "x" }).state).toBe("unknown");
  });
});

describe("card terminal setup", () => {
  it("with nothing set up the till is offered nothing, and a payment cannot be sent", async () => {
    expect((await call("/api/payments/terminal/options")).json).toEqual({ terminals: [], methods: [] });
    const o = await place();
    expect((await charge(o.id)).json.error).toBe("no_terminal");
  });

  it("only an owner saves the keys; a key that is not whole is refused; nothing secret ever comes back", async () => {
    const device = headers["x-device-token"]!;
    const mgr = await call("/api/auth/login", { body: { code: "MGR", pin: "444444" }, headers: { "x-device-token": device } });
    const asManager = { "x-device-token": device, authorization: `Bearer ${mgr.json.token}` };
    const good = { appId: APP, privateKeyPem: OURS.privateKey, serverPublicPem: THEIRS.publicKey, mode: "live" };
    expect((await call("/api/settings/card-terminals/keys", { method: "PUT", body: good, headers: asManager })).status).toBe(403);
    expect((await call("/api/settings/card-terminals", { headers: asManager })).status).toBe(403);
    expect((await call("/api/settings/card-terminals/keys", { method: "PUT", body: { ...good, privateKeyPem: "-----BEGIN PRIVATE KEY-----" } })).status).toBe(400);
    expect((await call("/api/settings/card-terminals/keys", { method: "PUT", body: { ...good, serverPublicPem: OURS.privateKey } })).status).toBe(400);
    expect((await call("/api/settings/card-terminals/keys", { method: "PUT", body: { ...good, appId: "has space" } })).status).toBe(400);
    const saved = await call("/api/settings/card-terminals/keys", { method: "PUT", body: good });
    expect(saved.status).toBe(200);
    expect(saved.json.keys).toMatchObject({ appId: APP, mode: "live" });
    expect(saved.json.provider).toBe("YeahPay");

    expect((await call("/api/settings/card-terminals/terminals", { body: { name: "Counter", outletId: "EV", deviceSn: "bad sn!", salt: SALT } })).status).toBe(400);
    expect((await call("/api/settings/card-terminals/terminals", { body: { name: "Counter", outletId: "NOPE", deviceSn: SN, salt: SALT } })).status).toBe(400);
    expect((await call("/api/settings/card-terminals/terminals", { body: { name: "Counter", outletId: "EV", deviceSn: SN, salt: "short" } })).status).toBe(400);
    const added = await call("/api/settings/card-terminals/terminals", { body: { name: "Counter terminal", outletId: "EV", deviceSn: SN.toLowerCase(), salt: SALT } });
    expect(added.status).toBe(200);
    expect(added.json.terminals).toMatchObject([{ name: "Counter terminal", outletId: "EV", deviceSn: SN }]);
    terminalId = added.json.terminals[0].id;
    expect((await call("/api/settings/card-terminals/terminals", { body: { name: "Again", outletId: "EV", deviceSn: SN, salt: SALT } })).status).toBe(409);

    const everything = (await call("/api/settings/card-terminals")).text + (await db.query("SELECT value::text AS v FROM merchant_settings WHERE key='card_terminals'")).rows[0].v + JSON.stringify((await db.query("SELECT detail FROM audit_log WHERE action LIKE 'settings.card_terminal%'")).rows);
    expect(everything).not.toContain(SALT);
    expect(everything).not.toContain("PRIVATE KEY");
    expect(everything).not.toContain(OURS.privateKey.split("\n")[1]!);
  });

  it("the shop chooses which ways of paying go to the terminal; card is the only one until it says otherwise", async () => {
    expect((await call("/api/payments/terminal/options")).json).toEqual({ terminals: [{ id: terminalId, name: "Counter terminal" }], methods: [{ id: "card", label: "Card" }] });
    const o = await place();
    expect((await charge(o.id, "grabpay")).json.error).toBe("method_not_offered");
    expect((await call("/api/settings/card-terminals/options", { method: "PUT", body: { methods: ["grabpay", "card", "bitcoin"] } })).status).toBe(400);
    const set = await call("/api/settings/card-terminals/options", { method: "PUT", body: { methods: ["grabpay", "card", "wechat"] } });
    expect(set.json.methods).toEqual(["card", "wechat", "grabpay"]);
    expect((await call("/api/payments/terminal/options")).json.methods).toEqual([{ id: "card", label: "Card" }, { id: "wechat", label: "WeChat Pay" }, { id: "grabpay", label: "GrabPay" }]);
  });

  it("Test connection asks about an order that never was: no money moves, and a wrong secret is found out", async () => {
    const good = await call(`/api/settings/card-terminals/terminals/${terminalId}/test`, { body: {} });
    expect(good.json).toMatchObject({ ok: true });
    expect(yp.seen).toMatchObject([{ action: "TRADE.QUERY.ORDER", appId: APP, deviceSn: SN }]);
    expect(yp.seen[0]!.url).toBe(`${MISPOS_LIVE}/sync`);
    await call(`/api/settings/card-terminals/terminals/${terminalId}`, { method: "PUT", body: { salt: "the-wrong-secret-1234" } });
    const bad = await call(`/api/settings/card-terminals/terminals/${terminalId}/test`, { body: {} });
    expect(bad.json.ok).toBe(false);
    expect(bad.json.message).toMatch(/keys are not right/);
    await call(`/api/settings/card-terminals/terminals/${terminalId}`, { method: "PUT", body: { salt: SALT } });
    expect((await call(`/api/settings/card-terminals/terminals/${terminalId}/test`, { body: {} })).json.ok).toBe(true);
  });
});

describe("paying on the card terminal", () => {
  it("a card the terminal approves pays the order: the amount is what the server says is owed, and the payment says what was used", async () => {
    const o = await place();
    const c = await charge(o.id);
    expect(c.status).toBe(200);
    expect(c.json).toMatchObject({ orderId: o.id, method: "card", amountCents: o.cents, terminal: { id: terminalId, name: "Counter terminal" } });
    expect(c.json.paymentId).toMatch(/^[A-Za-z0-9]{16,64}$/);
    expect((await until(c.json.paymentId)).state).toBe("paid");
    expect(yp.seen[0]).toMatchObject({ action: "TRADE.CARD.CONSUME", fields: { amount: (o.cents / 100).toFixed(2), bizOrderId: c.json.paymentId }, appId: APP, deviceSn: SN });
    const s = await orderState(o.id);
    expect(s.payments).toMatchObject([{ paymentId: `yeahpay:YP${yp.n}`, method: "card", tender: "card", amountCents: o.cents, confirmed: true, reference: "VISA ····7630" }]);
    expect(orderTotals(s, config).total - confirmedPaid(s)).toBe(0);
    expect(await row(c.json.paymentId)).toMatchObject({ state: "PAID", applied: true, pay_way: "VISA", provider: "yeahpay" });
    // Paid already: nothing more to send.
    expect((await charge(o.id)).json.error).toBe("nothing_to_pay");
  });

  it("a declined card leaves the order unpaid and says so; the cashier can send it again", async () => {
    const o = await place();
    yp.card = "decline";
    const c = await charge(o.id);
    const s = await until(c.json.paymentId, ["waiting", "checking"]);
    expect(s.state).toBe("failed");
    expect(s.message).toMatch(/did not go through/);
    expect((await orderState(o.id)).payments).toEqual([]);
    // The terminal's "failed" was checked with an order query before it was believed.
    expect(yp.seen.map((x) => x.action)).toEqual(["TRADE.CARD.CONSUME", "TRADE.QUERY.ORDER"]);
    yp.card = "approve";
    const again = await charge(o.id);
    expect(again.json.paymentId).not.toBe(c.json.paymentId);
    expect((await until(again.json.paymentId)).state).toBe("paid");
  });

  it("a refusal at the gateway is told in plain words", async () => {
    const o = await place();
    yp.card = "not-bound";
    const s = await until((await charge(o.id)).json.paymentId);
    expect(s).toMatchObject({ state: "failed" });
    expect(s.message).toMatch(/Cloud Payment is switched off/);
  });

  it("no answer is not a failure: the server asks YeahPay, and a payment that did go through pays the order", async () => {
    const o = await place();
    yp.card = "lost-but-paid";
    const c = await charge(o.id);
    expect((await until(c.json.paymentId, ["waiting", "checking"])).state).toBe("paid");
    expect(yp.seen.map((x) => x.action)).toEqual(["TRADE.CARD.CONSUME", "TRADE.QUERY.ORDER"]);
    expect((await orderState(o.id)).payments).toMatchObject([{ method: "card", amountCents: o.cents, confirmed: true }]);
  });

  it("no answer, and YeahPay never heard of it: still 'checking' at first, then not paid", async () => {
    const o = await place();
    yp.card = "lost";
    const c = await charge(o.id);
    await new Promise((r) => setTimeout(r, 150));
    expect((await status(c.json.paymentId)).state).toBe("checking");
    expect((await orderState(o.id)).payments).toEqual([]);
    clock += 25_000;
    const s = await until(c.json.paymentId, ["waiting", "checking"]);
    expect(s.state).toBe("failed");
    expect(s.message).toMatch(/never reached the terminal/);
    expect((await orderState(o.id)).payments).toEqual([]);
  });

  it("a terminal that is busy at YeahPay's end is not a failed payment until YeahPay says so", async () => {
    const o = await place();
    yp.card = "busy";
    const c = await charge(o.id);
    await new Promise((r) => setTimeout(r, 150));
    expect((await status(c.json.paymentId)).state).toBe("checking");
    clock += 25_000;
    expect((await until(c.json.paymentId, ["waiting", "checking"])).state).toBe("failed");
  });

  it("one terminal takes one payment at a time; the same order asked again is shown the payment it already has; Cancel ends it", async () => {
    const a = await place(), b = await place();
    yp.card = "hang";
    const first = await charge(a.id);
    expect(first.status).toBe(200);
    await new Promise((r) => setTimeout(r, 100));
    expect((await status(first.json.paymentId)).state).toBe("waiting");
    const second = await charge(b.id);
    expect(second.status).toBe(409);
    expect(second.json.error).toBe("terminal_busy");
    const same = await charge(a.id);
    expect(same.json).toMatchObject({ paymentId: first.json.paymentId, resumed: true });
    const cancelled = await call(`/api/payments/terminal/${first.json.paymentId}/cancel`, { body: {} });
    expect(cancelled.json.state).toBe("failed");
    expect(cancelled.json.message).toMatch(/cancelled/);
    expect(yp.seen.some((x) => x.action === "TRADE.CANCEL.ORDER" && x.fields.bizOrderId === first.json.paymentId)).toBe(true);
    expect((await orderState(a.id)).payments).toEqual([]);
    // The terminal is free again.
    yp.card = "approve";
    expect((await until((await charge(b.id)).json.paymentId)).state).toBe("paid");
  });

  it("an order may be paid by several methods: the terminal takes a part, and later the rest (TengSern, 23 Dec 2026)", async () => {
    const o = await place();
    const part = 200;
    for (const bad of [0, -5, 1.5, o.cents + 1]) expect((await call("/api/payments/terminal/charge", { body: { orderId: o.id, method: "card", amountCents: bad } })).json.error).toBe("bad_amount");
    clock += 1000;
    const c = await call("/api/payments/terminal/charge", { body: { orderId: o.id, method: "card", amountCents: part } });
    expect(c.json).toMatchObject({ amountCents: part });
    expect((await until(c.json.paymentId)).state).toBe("paid");
    expect(yp.seen[0]).toMatchObject({ action: "TRADE.CARD.CONSUME", fields: { amount: (part / 100).toFixed(2) } });
    let s = await orderState(o.id);
    expect(s.payments).toMatchObject([{ method: "card", amountCents: part, confirmed: true }]);
    expect(orderTotals(s, config).total - confirmedPaid(s)).toBe(o.cents - part);
    // Some of the rest in cash, recorded by the till, and the terminal is sent only what is still owed.
    await call("/api/sync/push", { body: { events: [{ id: `cash-${o.id}`, orderId: o.id, deviceId: tillId, ts: clock + 500, seq: 8, type: "PaymentRecorded", paymentId: `cash-${o.id}`, method: "cash", amountCents: 100, confirmed: true }] } });
    const rest = await charge(o.id);
    expect(rest.json).toMatchObject({ amountCents: o.cents - part - 100 });
    expect((await until(rest.json.paymentId)).state).toBe("paid");
    s = await orderState(o.id);
    expect(s.payments.map((x) => x.amountCents)).toEqual([part, 100, o.cents - part - 100]);
    expect(orderTotals(s, config).total - confirmedPaid(s)).toBe(0);
  });

  it("each check of a split bill goes to the terminal as a payment of its own, for that check's amount (TengSern, 23 Dec 2026)", async () => {
    const o = await place();
    const a = 300, b = o.cents - a;
    await call("/api/sync/push", { body: { events: [{ id: `split-${o.id}`, orderId: o.id, deviceId: tillId, ts: clock + 500, seq: 8, type: "SplitCreated", method: "manual", checks: [{ id: "chk-a", totalCents: a }, { id: "chk-b", totalCents: b }] }] } });
    expect((await orderState(o.id)).split?.checks.length).toBe(2);
    clock += 1000;
    expect((await call("/api/payments/terminal/charge", { body: { orderId: o.id, method: "card", checkId: "no-such-check" } })).json.error).toBe("check_not_found");
    expect((await call("/api/payments/terminal/charge", { body: { orderId: o.id, method: "card", checkId: "chk-a", amountCents: a + 1 } })).json.error).toBe("bad_amount");
    const first = await call("/api/payments/terminal/charge", { body: { orderId: o.id, method: "card", checkId: "chk-a" } });
    expect(first.json).toMatchObject({ amountCents: a, checkId: "chk-a" });
    expect((await until(first.json.paymentId)).state).toBe("paid");
    let s = await orderState(o.id);
    expect(s.payments).toMatchObject([{ method: "card", amountCents: a, checkId: "chk-a", confirmed: true }]);
    expect(checkStanding(s, "chk-a")?.dueCents).toBe(0);
    expect(checkStanding(s, "chk-b")?.dueCents).toBe(b);
    // The check that is paid has nothing more to send; the other is mixed: part on the terminal, the rest in cash.
    clock += 1000;
    expect((await call("/api/payments/terminal/charge", { body: { orderId: o.id, method: "card", checkId: "chk-a" } })).json.error).toBe("nothing_to_pay");
    const second = await call("/api/payments/terminal/charge", { body: { orderId: o.id, method: "card", checkId: "chk-b", amountCents: b - 100 } });
    expect((await until(second.json.paymentId)).state).toBe("paid");
    s = await orderState(o.id);
    expect(checkStanding(s, "chk-b")?.dueCents).toBe(100);
    expect(orderTotals(s, config).total - confirmedPaid(s)).toBe(100);
    expect(yp.seen.filter((x) => x.action === "TRADE.CARD.CONSUME").map((x) => x.fields.amount)).toEqual([(a / 100).toFixed(2), ((b - 100) / 100).toFixed(2)]);
  });

  it("a payment that arrives for an order cancelled meanwhile is never put on it: it is given straight back", async () => {
    const o = await place();
    yp.card = "hang";
    const c = await charge(o.id);
    await new Promise((r) => setTimeout(r, 100));
    await call("/api/sync/push", { body: { events: [{ id: `cancel-${o.id}`, orderId: o.id, deviceId: tillId, ts: clock + 500, seq: 7, type: "StageSet", stage: "cancelled" }] } });
    expect((await orderState(o.id)).stage).toBe("cancelled");
    yp.release!("approve");
    const s = await until(c.json.paymentId, ["waiting", "checking"]);
    expect(s.state).toBe("failed");
    expect(s.message).toMatch(/given back/);
    expect((await orderState(o.id)).payments).toEqual([]);
    expect(yp.seen.map((x) => x.action)).toContain("TRADE.CARD.CANCEL");
    expect(await row(c.json.paymentId)).toMatchObject({ state: "PAID", applied: false, refund_state: "DONE" });
    expect((await db.query("SELECT detail FROM audit_log WHERE action='card_terminal.paid_not_applied'")).rows[0].detail).toMatchObject({ orderId: o.id, givenBack: "done" });
  });

  it("a wallet payment is filed under the wallet's own name, with no provider named", async () => {
    const o = await place();
    const c = await charge(o.id, "grabpay");
    expect((await until(c.json.paymentId)).state).toBe("paid");
    expect(yp.seen[0]).toMatchObject({ action: "TRADE.QRCODE.GrabPay" });
    expect((await orderState(o.id)).payments).toMatchObject([{ method: "other", tender: "ct-ypgrabpay", tenderName: "GrabPay", amountCents: o.cents, confirmed: true }]);
    yp.wallet = "closed";
    const p = await place();
    expect((await until((await charge(p.id, "wechat")).json.paymentId, ["waiting", "checking"])).state).toBe("failed");
    expect((await orderState(p.id)).payments).toEqual([]);
  });
});

describe("giving a terminal payment back", () => {
  const paidBy = async (method = "card") => { const o = await place(); const c = await charge(o.id, method); expect((await until(c.json.paymentId)).state).toBe("paid"); return { ...o, paymentId: c.json.paymentId as string, providerId: `YP${yp.n}` }; };

  it("a card payment is voided through the terminal, with no amount on the void; only in full", async () => {
    const o = await paidBy();
    yp.seen.length = 0;
    expect((await refund({ id: o.id, cents: o.cents - 100 }, o.providerId)).json.error).toBe("whole_payment_only");
    const r = await refund(o, o.providerId);
    expect(r.json.ok).toBe(true);
    expect(yp.seen).toMatchObject([{ action: "TRADE.CARD.CANCEL", fields: { bizOrderId: o.paymentId } }]);
    expect(yp.seen[0]!.fields.amount).toBeUndefined();
    expect(yp.seen[0]!.fields.bizRefundId).toMatch(/^[A-Za-z0-9]{16,64}$/);
    expect(tradeSent).toEqual([]);
    expect((await orderState(o.id)).refunds).toMatchObject([{ paymentId: `yeahpay:${o.providerId}`, amountCents: o.cents }]);
    expect(await row(o.paymentId)).toMatchObject({ refund_state: "DONE" });
  });

  it("once the day is settled a void is refused, so the card is refunded instead", async () => {
    const o = await paidBy();
    yp.seen.length = 0; yp.voidCard = "settled";
    expect((await refund(o, o.providerId)).json.ok).toBe(true);
    expect(yp.seen.map((x) => x.action)).toEqual(["TRADE.CARD.CANCEL", "TRADE.CARD.REFUND"]);
    expect(yp.seen[1]!.fields).toMatchObject({ amount: (o.cents / 100).toFixed(2), bizOrderId: o.paymentId });
  });

  it("a wallet payment is refunded with its amount; a refusal records no refund", async () => {
    const o = await paidBy("grabpay");
    yp.seen.length = 0; yp.refundQr = "refuse";
    expect((await refund(o, o.providerId)).json.error).toBe("payment_provider_refused_the_refund");
    expect((await orderState(o.id)).refunds ?? []).toEqual([]);
    yp.refundQr = "ok";
    expect((await refund(o, o.providerId)).json.ok).toBe(true);
    expect(yp.seen.at(-1)).toMatchObject({ action: "TRADE.SCAN.REFUND", fields: { amount: (o.cents / 100).toFixed(2), bizOrderId: o.paymentId } });
  });

  it("a void with no answer is asked about until YeahPay confirms it", async () => {
    const o = await paidBy();
    yp.voidCard = "lost";
    expect((await refund(o, o.providerId)).json.ok).toBe(true);
    expect(await row(o.paymentId)).toMatchObject({ refund_state: "PENDING" });
    clock += 20_000;
    for (let i = 0; i < 400 && (await row(o.paymentId)).refund_state === "PENDING"; i++) await new Promise((r) => setTimeout(r, 50));
    expect(await row(o.paymentId)).toMatchObject({ refund_state: "DONE" });
  }, 30_000);

  it("a shop that gives terminal payments back through its YeahPay online account uses that account's reversal, not the terminal", async () => {
    await call("/api/settings/card-terminals/options", { method: "PUT", body: { refundVia: "account" } });
    const o = await paidBy();
    yp.seen.length = 0;
    expect((await refund(o, o.providerId)).json.ok).toBe(true);
    expect(yp.seen).toEqual([]);
    expect(tradeSent.at(-1)!.url).toMatch(/\/unified\/reversalOperation$/);
    expect(tradeSent.at(-1)!.body).toMatchObject({ leshuaOrderId: o.providerId });
    await call("/api/settings/card-terminals/options", { method: "PUT", body: { refundVia: "terminal" } });
  });
});
