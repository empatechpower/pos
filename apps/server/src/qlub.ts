import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  confirmedPaid, kg, optionLines, orderTotals, packLineKey, packLines, reduceOrder,
  type BusinessConfig, type OrderEvent, type OrderState,
} from "@pos/core";
import { audit, type Permission } from "./auth.js";
import type { Db } from "./db/pool.js";
import { savedTables } from "./floor.js";
import type { Integrations } from "./integrations.js";
import { FailureLimiter } from "./rateLimit.js";
import type { EventStore } from "./store.js";
import { listOutlets, type Outlet } from "./tenant.js";
import { SHOP_BASE_HEADER } from "./tenants.js";

/**
 * Qlub: guests pay from their own phone. Two ways, each switched on outlet by outlet and off until then:
 *  - Pay at Table: staff key in the order and release the bill; the guest scans the code on the table, Qlub reads the bill from here,
 *    takes the payment and tells us. Nothing is offered or accepted before staff release it (kickoff specification C4, LOCKED).
 *  - QR redirection: a customer who ordered on our own page is sent to Qlub's page to pay, and comes back to the order.
 *
 * The interface is the one sent to Qlub ("Rezein POS API for Qlub"). Every call carries the merchant's API key and a signature over the
 * time, the method, the address and the body. A payment is recorded once per payment id, however often it is sent; a tip never counts
 * towards the bill.
 */
export const QLUB_PREFIX = "/api/partner/qlub/v1";
const SETTING = "qlub";
const SKEW_SECONDS = 300;
/** How far back a released bill is looked for. */
const LOOK_BACK_MS = 2 * 86_400_000;

export interface QlubOutlet { payAtTable: boolean; redirect: boolean; /** Qlub's own code for this restaurant, when it is not our outlet code. */ code?: string }
const OFF: QlubOutlet = { payAtTable: false, redirect: false };
type Settings = Record<string, QlubOutlet>;

async function loadSettings(db: Db, merchantId: string): Promise<Settings> {
  const v = (await db.query("SELECT value FROM merchant_settings WHERE merchant_id=$1 AND key=$2", [merchantId, SETTING])).rows[0]?.value as { outlets?: Settings } | undefined;
  return v?.outlets && typeof v.outlets === "object" ? v.outlets : {};
}
export async function qlubOutlet(db: Db, merchantId: string, outletId: string | null | undefined): Promise<QlubOutlet> {
  return outletId ? { ...OFF, ...(await loadSettings(db, merchantId))[outletId] } : OFF;
}
/** Does this outlet send its online customers to Qlub's page to pay? */
export async function qlubRedirects(db: Db | undefined, integ: Integrations, merchantId: string, outletId: string): Promise<boolean> {
  return !!db && !!integ.qlub?.redirectKey && (await qlubOutlet(db, merchantId, outletId)).redirect;
}

/** Qlub's payment page for an order. Both ways back lead to the customer's order page, which shows whether it is paid. */
export function qlubRedirectUrl(integ: Integrations, o: { country: string; code: string; orderId: string }): string {
  const back = `${integ.publicUrl}/shop/order/${o.orderId}`;
  return `${integ.qlub!.baseUrl}/v1/menu/redirect/${encodeURIComponent(o.country.toLowerCase())}/${encodeURIComponent(o.code)}?${new URLSearchParams({ key: integ.qlub!.redirectKey!, id: o.orderId, success_uri: back, failure_uri: back })}`;
}

/** The signature of a call: hex HMAC-SHA256 over the time, the method, the address as sent, and the body's hash. */
export const qlubSignature = (secret: string, o: { timestamp: string; method: string; path: string; body: string | Buffer }): string =>
  createHmac("sha256", secret).update(`${o.timestamp}\n${o.method.toUpperCase()}\n${o.path}\n${createHash("sha256").update(o.body).digest("hex")}`).digest("hex");

const same = (a: string, b: string) => timingSafeEqual(createHash("sha256").update(a).digest(), createHash("sha256").update(b).digest());
const money = (cents: number) => Math.round(cents) / 100;
/** An amount as sent: a number or text with at most two decimal places. Null when it is not one. */
export function readMoney(v: unknown): number | null {
  const t = typeof v === "number" ? String(v) : typeof v === "string" ? v.trim() : "";
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(t)) return null;
  return Math.round(Number(t) * 100);
}
const CURRENCY: Record<string, string> = { SG: "SGD", MY: "MYR", ID: "IDR", TH: "THB", PH: "PHP", VN: "VND", BN: "BND", HK: "HKD", TW: "TWD", CN: "CNY", JP: "JPY", KR: "KRW", IN: "INR", AU: "AUD", NZ: "NZD", US: "USD", GB: "GBP" };
const ZONE: Record<string, string> = { SG: "+08:00", MY: "+08:00", PH: "+08:00", BN: "+08:00", HK: "+08:00", TW: "+08:00", CN: "+08:00", TH: "+07:00", VN: "+07:00" };
/** The time with the outlet's zone ("2026-12-16T12:30:00+08:00"), or in UTC where the country has no single zone here. */
function iso(ms: number, country: string): string {
  const z = ZONE[country];
  return z ? `${new Date(ms + Number(z.slice(1, 3)) * 3_600_000).toISOString().slice(0, 19)}${z}` : `${new Date(ms).toISOString().slice(0, 19)}Z`;
}

/** Is this bill ours to offer at a table: keyed in for a table, and not part of a shared tab, a merge or a split into checks? */
const atTable = (o: OrderState) => o.source !== "online" && o.fulfilment === "dine_in" && !!o.spot && !o.onTab && !o.mergedInto;
const viaRedirect = (o: OrderState) => o.source === "online" && !o.onTab && !o.mergedInto;

interface Bill { order: OrderState; totalCents: number; paidCents: number; dueCents: number; status: "open" | "closed"; payment: "unpaid" | "partially_paid" | "paid" | "cancelled"; updatedAt: number; closedAt: number | null }
function billOf(order: OrderState, events: readonly OrderEvent[], cfg: BusinessConfig): Bill {
  const totalCents = orderTotals(order, cfg).total, paidCents = confirmedPaid(order), dueCents = Math.max(0, totalCents - paidCents);
  const cancelled = order.stage === "cancelled" || !!order.voided;
  const updatedAt = events.reduce((n, e) => Math.max(n, e.ts), order.openedAt);
  const lastPaid = events.filter((e) => e.type === "PaymentRecorded" || e.type === "PaymentConfirmed").reduce((n, e) => Math.max(n, e.ts), 0);
  const closed = cancelled || dueCents <= 0;
  return {
    order, totalCents, paidCents, dueCents, status: closed ? "closed" : "open",
    payment: cancelled ? "cancelled" : dueCents <= 0 ? "paid" : paidCents > 0 ? "partially_paid" : "unpaid",
    updatedAt, closedAt: !closed ? null : cancelled ? order.closedAt ?? updatedAt : lastPaid || updatedAt,
  };
}

function summary(b: Bill, outlet: Outlet, code: string) {
  const o = b.order;
  return {
    country_code: outlet.country.toLowerCase(), restaurant_code: code,
    order_id: o.orderId, order_number: o.queueNumber ?? "", table_id: o.spot ?? null, table_name: o.spot ?? null,
    order_status: b.status, payment_status: b.payment, currency: CURRENCY[outlet.country] ?? "SGD",
    total: money(b.totalCents), amount_paid: money(b.paidCents), amount_due: money(b.dueCents),
    created_at: iso(o.openedAt, outlet.country), updated_at: iso(b.updatedAt, outlet.country), closed_at: b.closedAt === null ? null : iso(b.closedAt, outlet.country),
  };
}

/** The whole bill, so that: subtotal - every discount + fees + taxes not included (+ rounding) = total. */
export function qlubOrder(b: Bill, outlet: Outlet, code: string, cfg: BusinessConfig) {
  const o = b.order, p = orderTotals(o, cfg);
  const live = o.lines.filter((l) => l.qty > 0);
  type Row = { key: string; name: string; qty: number; unit: number; modifiers: string[] };
  const rows: Row[] = live.flatMap((l) => [
    { key: l.lineId, name: l.weight ? `${l.name} (${kg(l.weight.grams)} kg)` : l.name, qty: l.qty, unit: l.unitCents, modifiers: optionLines(l.options) },
    ...packLines(l).map((k) => ({ key: packLineKey(l.lineId, k.id), name: k.name, qty: k.qty, unit: k.unitCents, modifiers: [] as string[] })),
  ]);
  // Promotions are shown on the items they came from, each item never below zero (the same rule the totals use).
  const left = new Map(rows.map((r) => [r.key, r.unit * r.qty]));
  const off = new Map<string, Array<{ discount_name: string; discount_amount: number }>>();
  for (const promo of o.promos ?? []) for (const s of promo.lines) {
    const take = Math.min(Math.max(0, s.cents), left.get(s.lineId) ?? 0);
    if (!take) continue;
    left.set(s.lineId, left.get(s.lineId)! - take);
    off.set(s.lineId, [...(off.get(s.lineId) ?? []), { discount_name: promo.name, discount_amount: money(take) }]);
  }
  const named = (list: Array<[string, number]>) => list.filter(([, c]) => c > 0);
  return {
    ...summary(b, outlet, code),
    items: rows.map((r) => ({
      item_name: r.name, item_quantity: r.qty, item_unit_price: money(r.unit), item_total_price: money(r.unit * r.qty),
      modifiers: r.modifiers.map((m) => ({ modifier_name: m, modifier_quantity: 1 })), discounts: off.get(r.key) ?? [],
    })),
    subtotal: money(p.subtotal),
    discounts: named([[o.coupon?.title || "Coupon", p.couponDiscount], ["Vouchers", p.voucherDiscount], ["Discount", p.discountCents], ["Points", p.pointsDiscount], [`${p.taxRemoved?.name ?? "Tax"} removed`, p.taxRemoved?.offTotal ?? 0]]).map(([n, c]) => ({ discount_name: n, discount_amount: money(c) })),
    fees: named([["Service charge", p.service], ["Service fee", p.fee], ["Container deposit", p.bcrs]]).map(([n, c]) => ({ fee_name: n, fee_amount: money(c) })),
    taxes: p.taxes.filter((t) => t.cents > 0).map((t) => ({ tax_name: t.name, tax_amount: money(t.cents), included: t.basis === "included" })),
    payments: o.payments.filter((x) => x.confirmed).map((x) => ({ id: x.paymentId.replace(/^qlub:/, ""), payment_method: x.tenderName ?? x.tender ?? x.method, paid: money(x.amountCents), source: x.paymentId.startsWith("qlub:") ? "qlub" : "pos" })),
  };
}

export interface QlubDeps {
  db: Db; merchantId: string; integ: Integrations; store: EventStore; configFor: (outletId: string | null | undefined) => BusinessConfig;
  ingest: (events: OrderEvent[], outletId?: string) => Promise<unknown>;
  tellManagers: (text: string, outletId?: string | null) => Promise<void>;
  needs: (p: Permission) => (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
  brandWide: (req: FastifyRequest) => Promise<boolean>;
  now?: () => number;
}

class Refused extends Error { constructor(readonly status: number, readonly code: string, message: string) { super(message); } }
const bad = (message: string) => new Refused(400, "INVALID_REQUEST", message);

export function registerQlub(app: FastifyInstance, d: QlubDeps) {
  const { db, merchantId, integ } = d;
  const now = d.now ?? Date.now;

  // ---- settings: which outlets use it ---------------------------------------------------------------------------------------
  const view = async () => {
    const s = await loadSettings(db, merchantId);
    return {
      ready: !!integ.qlub, redirectReady: !!integ.qlub?.redirectKey, address: `${integ.publicUrl}${QLUB_PREFIX}`,
      outlets: (await listOutlets(db, merchantId)).filter((o) => o.active).map((o) => ({ id: o.id, name: o.name, ...OFF, ...s[o.id] })),
    };
  };
  app.get("/api/settings/qlub", { preHandler: d.needs("staff.manage") }, async (req, reply) => ((await d.brandWide(req)) ? view() : reply.code(403).send({ error: "brand_only" })));
  app.put<{ Params: { outlet: string }; Body: { payAtTable?: unknown; redirect?: unknown; code?: unknown } | undefined }>("/api/settings/qlub/:outlet", { preHandler: d.needs("staff.manage") }, async (req, reply) => {
    if (!(await d.brandWide(req))) return reply.code(403).send({ error: "brand_only" });
    const outlets = await listOutlets(db, merchantId), id = req.params.outlet, b = req.body ?? {};
    if (!outlets.some((o) => o.id === id)) return reply.code(404).send({ error: "unknown_outlet" });
    if ([b.payAtTable, b.redirect].some((v) => v !== undefined && typeof v !== "boolean")) return reply.code(400).send({ error: "payAtTable and redirect are true or false" });
    const all = await loadSettings(db, merchantId);
    const next: QlubOutlet = { ...OFF, ...all[id], ...(typeof b.payAtTable === "boolean" ? { payAtTable: b.payAtTable } : {}), ...(typeof b.redirect === "boolean" ? { redirect: b.redirect } : {}) };
    if (b.code !== undefined) {
      const code = String(b.code ?? "").trim();
      if (code && !/^[A-Za-z0-9][A-Za-z0-9 _.-]{0,59}$/.test(code)) return reply.code(400).send({ error: "bad_code", message: "A restaurant code is letters, digits, dashes, dots or underscores." });
      if (code && outlets.some((o) => o.id !== id && [o.id, all[o.id]?.code].some((c) => c?.toLowerCase() === code.toLowerCase()))) return reply.code(409).send({ error: "code_taken", message: "Another outlet already uses that code." });
      if (code) next.code = code; else delete next.code;
    }
    all[id] = next;
    await db.query("INSERT INTO merchant_settings (merchant_id, key, value) VALUES ($1,$2,$3::jsonb) ON CONFLICT (merchant_id, key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()", [merchantId, SETTING, JSON.stringify({ outlets: all })]);
    await audit(db, merchantId, req.staff!.id, "settings.qlub", { outletId: id, ...next });
    return view();
  });

  // ---- what Qlub calls --------------------------------------------------------------------------------------------------------
  const failures = new FailureLimiter(60, 5 * 60_000);
  const calls = new FailureLimiter(600, 60_000);

  /** The outlet Qlub means by its restaurant code: the code saved for it, or our own outlet code. */
  async function outletByCode(code: string): Promise<{ outlet: Outlet; code: string; on: QlubOutlet } | null> {
    const s = await loadSettings(db, merchantId), c = code.trim().toLowerCase();
    const all = (await listOutlets(db, merchantId)).filter((o) => o.active);
    const outlet = all.find((o) => s[o.id]?.code?.toLowerCase() === c) ?? all.find((o) => o.id.toLowerCase() === c);
    return outlet ? { outlet, code: s[outlet.id]?.code ?? outlet.id, on: { ...OFF, ...s[outlet.id] } } : null;
  }
  const text = (v: unknown, max = 200): string => (typeof v === "string" || typeof v === "number" ? String(v).trim().slice(0, max + 1) : "");

  /** One order with its outlet, checked against what the call says about it. An order that is not for Qlub is "not found", whatever it is. */
  async function find(orderId: string, o: { code: string; country: string }) {
    const none = new Refused(404, "ORDER_NOT_FOUND", "No such order at this outlet.");
    if (!orderId || orderId.length > 100) throw none;
    const events = await d.store.eventsForOrder(orderId);
    const order = events.length ? reduceOrder(orderId, events) : null;
    const outletId = order ? await d.store.outletOfOrder?.(orderId) : null;
    if (!order || !outletId || !(atTable(order) || viaRedirect(order))) throw none;
    const own = await outletByCode((await qlubOutlet(db, merchantId, outletId)).code ?? outletId);
    if (!own || own.outlet.id !== outletId || !(atTable(order) ? own.on.payAtTable : own.on.redirect)) throw none;
    // At a table the outlet must be named; an order being paid by redirection is known by its id alone.
    if (atTable(order) && !o.code) throw bad("The outlet (restaurant_code or outlet_id) is missing.");
    if (o.code && (await outletByCode(o.code))?.outlet.id !== outletId) throw none;
    if (o.country && o.country.toUpperCase() !== own.outlet.country) throw none;
    const cfg = d.configFor(outletId);
    return { ...own, cfg, bill: billOf(order, events, cfg) };
  }
  const released = (b: Bill) => !atTable(b.order) || (!!b.order.releasedAt && !b.order.split);
  const notReleased = () => new Refused(409, "PAYMENT_NOT_RELEASED", "Staff have not released this bill for payment.");

  async function ordersAt(tableId: string, q: Record<string, unknown>) {
    const at = await outletByCode(text(q.restaurant_code));
    const status = text(q.order_status) || "open";
    if (!text(q.restaurant_code)) throw bad("restaurant_code is missing.");
    if (status !== "open" && status !== "closed") throw bad("order_status is open or closed.");
    const noTable = new Refused(404, "TABLE_NOT_FOUND", "No such table at this outlet.");
    if (!at || !at.on.payAtTable || (text(q.country_code) && text(q.country_code).toUpperCase() !== at.outlet.country)) throw noTable;
    const table = tableId.trim().toLowerCase();
    const rows = (await db.query(
      "SELECT order_id, max(server_seq) AS s FROM (SELECT order_id, server_seq FROM events WHERE merchant_id=$1 AND outlet_id=$2 AND type='BillReleased' AND created_at > to_timestamp($3/1000.0) ORDER BY server_seq DESC LIMIT 2000) r GROUP BY order_id ORDER BY s DESC",
      [merchantId, at.outlet.id, now() - LOOK_BACK_MS])).rows;
    const cfg = d.configFor(at.outlet.id), found: Bill[] = [];
    if (rows.length) {
      const all = (await db.query("SELECT body FROM events WHERE merchant_id=$1 AND outlet_id=$2 AND order_id = ANY($3) ORDER BY server_seq", [merchantId, at.outlet.id, rows.map((r) => r.order_id)])).rows.map((r) => r.body as OrderEvent);
      const byOrder = new Map<string, OrderEvent[]>();
      for (const e of all) byOrder.set(e.orderId, [...(byOrder.get(e.orderId) ?? []), e]);
      for (const [id, events] of byOrder) {
        const order = reduceOrder(id, events);
        if (!order || !atTable(order) || order.spot!.trim().toLowerCase() !== table || !order.lines.some((l) => l.qty > 0)) continue;
        const b = billOf(order, events, cfg);
        if (b.status === status && (status === "closed" || released(b))) found.push(b);
      }
    }
    if (!found.length) {
      // A table name that is nowhere on the saved floor is a wrong code, not an empty table.
      const known = await savedTables(db, merchantId, at.outlet.id);
      if (known && !known.some((t) => t.toLowerCase() === table)) throw noTable;
    }
    return { data: found.sort((a, b) => a.order.openedAt - b.order.openedAt).slice(0, 50).map((b) => summary(b, at.outlet, at.code)) };
  }

  // One payment at a time: two guests paying the same balance at the same moment are judged one after the other, so the second is told
  // what is left. The database lock does the same between two servers (while a new version takes over from the old one).
  let queue: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(fn: () => Promise<T>): Promise<T> => { const r = queue.then(fn, fn); queue = r.catch(() => undefined); return r; };

  async function recordPayment(b: Record<string, unknown>) {
    const paymentId = text(b.payment_id ?? b.transaction_id, 100), orderId = text(b.order_id, 100);
    if (!paymentId || paymentId.length > 100 || /[\u0000-\u001f\u007f]/.test(paymentId)) throw bad("payment_id is missing or too long.");
    if (!orderId) throw bad("order_id is missing.");
    const amount = readMoney(b.paid_amount ?? b.amount), tip = b.tip_amount === undefined || b.tip_amount === null || b.tip_amount === "" ? 0 : readMoney(b.tip_amount);
    if (amount === null || amount <= 0) throw bad("paid_amount is an amount above 0 with at most two decimal places.");
    if (tip === null) throw bad("tip_amount is an amount with at most two decimal places.");
    if (b.status !== undefined && b.status !== null && text(b.status).toLowerCase() !== "paid") throw bad("Only successful payments (status paid) are recorded.");
    const { outlet, code, cfg } = await find(orderId, { code: text(b.outlet_id ?? b.restaurant_code), country: text(b.country_code) });
    if (text(b.currency) && text(b.currency).toUpperCase() !== (CURRENCY[outlet.country] ?? "SGD")) throw bad("The currency is not the order's.");

    return inTurn(async () => {
      const client = await db.connect();
      let refusal: Refused | null = null;
      try {
        await client.query("BEGIN");
        await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`qlub/${merchantId}`]);
        const read = async () => { const ev = await d.store.eventsForOrder(orderId); return billOf(reduceOrder(orderId, ev)!, ev, cfg); };
        let bill = await read();
        const seen = (await client.query("SELECT order_id, amount_cents, tip_cents, refused FROM qlub_payments WHERE merchant_id=$1 AND payment_id=$2", [merchantId, paymentId])).rows[0] as { order_id: string; amount_cents: number; tip_cents: number; refused: string | null } | undefined;
        const onOrder = bill.order.payments.find((p) => p.paymentId === `qlub:${paymentId}`);
        if ((seen && (seen.order_id !== orderId || seen.amount_cents !== amount || seen.tip_cents !== tip)) || (onOrder && onOrder.amountCents !== amount)) throw new Refused(409, "PAYMENT_CONFLICT", "This payment_id was already used with different details.");
        if (!onOrder) {
          if (bill.status === "closed") refusal = new Refused(422, "ORDER_ALREADY_CLOSED", bill.payment === "cancelled" ? "This order was cancelled." : "This order is already paid.");
          else if (!released(bill)) refusal = notReleased();
          else if (amount > bill.dueCents) refusal = new Refused(409, "AMOUNT_EXCEEDS_DUE", `Only ${(bill.dueCents / 100).toFixed(2)} is still owed on this order.`);
        }
        await client.query(
          `INSERT INTO qlub_payments (merchant_id, payment_id, order_id, outlet_id, amount_cents, tip_cents, refused) VALUES ($1,$2,$3,$4,$5,$6,$7)
           ON CONFLICT (merchant_id, payment_id) DO UPDATE SET refused=EXCLUDED.refused`, [merchantId, paymentId, orderId, outlet.id, amount, tip, refusal?.code ?? null]);
        if (!refusal && !onOrder) {
          const at = now();
          await d.ingest([{ id: `qlub-${merchantId}-${paymentId}`, orderId, deviceId: "server", ts: at, seq: at, type: "PaymentRecorded", paymentId: `qlub:${paymentId}`, method: "other", tender: "ct-qlub", tenderName: "Qlub", reference: paymentId.slice(0, 40), amountCents: amount, confirmed: true, byName: "Qlub" } as unknown as OrderEvent], outlet.id);
          bill = await read();
        }
        await client.query("COMMIT");
        const label = `${bill.order.spot ? `${bill.order.spot}, ` : ""}order ${bill.order.queueNumber ?? orderId.slice(0, 8)}`;
        if (refusal) {
          // The guest has paid and the bill could not take it: someone has to know, once, however often Qlub sends it.
          if (seen?.refused !== refusal.code) {
            await audit(db, merchantId, null, "qlub.payment_refused", { orderId, paymentId, amountCents: amount, tipCents: tip, reason: refusal.code }).catch(() => undefined);
            await d.tellManagers(`Qlub took ${(amount / 100).toFixed(2)} for ${label}, but it was not put on the bill: ${refusal.message} Please check it with the guest and refund it in Qlub if needed. Payment ${paymentId}.`, outlet.id).catch(() => undefined);
          }
          throw refusal;
        }
        if (!onOrder) await audit(db, merchantId, null, "qlub.payment", { orderId, paymentId, amountCents: amount, ...(tip ? { tipCents: tip } : {}) }).catch(() => undefined);
        return {
          success: true, error_message: "", payment_id: paymentId, outlet_id: code, table_id: bill.order.spot ?? null, order_id: orderId,
          paid_amount: money(amount), tip_amount: money(tip), status: "paid", payment_method: "qlub",
          total: money(bill.totalCents), amount_paid: money(bill.paidCents), amount_due: money(bill.dueCents),
        };
      } catch (e) {
        await client.query("ROLLBACK").catch(() => undefined); // nothing to undo once committed
        throw e;
      } finally {
        client.release();
      }
    });
  }

  app.register(async (scope) => {
    scope.addContentTypeParser("application/json", { parseAs: "buffer", bodyLimit: 64 * 1024 }, (_r, body, done) => done(null, body));
    scope.setErrorHandler((err: Error & { statusCode?: number }, req, reply) => {
      const e = err instanceof Refused ? err : err.statusCode && err.statusCode < 500 ? bad("The request could not be read.") : null;
      if (!e) req.log.error({ err }, "qlub call failed");
      return reply.code(e?.status ?? 500).send({ success: false, error: e?.code ?? "INTERNAL_ERROR", message: e?.message ?? "Temporary fault. Please try again." });
    });
    // Who is calling: the key, then the signature. Checked before anything is looked up.
    scope.addHook("preHandler", async (req) => {
      const at = now();
      if (failures.blocked(req.ip, at) || calls.blocked("all", at)) throw new Refused(429, "TOO_MANY_REQUESTS", "Slow down.");
      const q = integ.qlub, key = req.headers.authorization?.replace(/^Bearer\s+/i, "") ?? "";
      if (!q || !key || !same(key, q.apiKey)) { failures.fail(req.ip, at); throw new Refused(401, "UNAUTHORIZED", "The API key is missing or wrong."); }
      const stamp = String(req.headers["x-qlub-timestamp"] ?? ""), given = String(req.headers["x-qlub-signature"] ?? "").toLowerCase();
      const base = req.headers[SHOP_BASE_HEADER];
      const path = `${typeof base === "string" ? base : ""}${req.raw.url ?? ""}`;
      const body = Buffer.isBuffer(req.body) ? req.body : "";
      if (!/^\d{10}$/.test(stamp) || Math.abs(at / 1000 - Number(stamp)) > SKEW_SECONDS || !same(given, qlubSignature(q.signingSecret, { timestamp: stamp, method: req.method, path, body }))) {
        failures.fail(req.ip, at);
        throw new Refused(403, "INVALID_SIGNATURE", "The signature is wrong or the timestamp is too old.");
      }
      calls.fail("all", at);
    });
    const json = (req: FastifyRequest): Record<string, unknown> => {
      try { const v = JSON.parse((req.body as Buffer).toString("utf8")); if (v && typeof v === "object" && !Array.isArray(v)) return v; } catch { /* said below */ }
      throw bad("The body is not a JSON object.");
    };
    type Q = { Querystring: Record<string, unknown> };
    scope.get<Q & { Params: { table: string } }>(`${QLUB_PREFIX}/tables/:table/orders`, async (req) => ordersAt(req.params.table, req.query));
    scope.get<Q>(`${QLUB_PREFIX}/orders`, async (req) => { if (!text(req.query.table_id)) throw bad("table_id is missing."); return ordersAt(text(req.query.table_id), req.query); });
    scope.get<Q & { Params: { id: string } }>(`${QLUB_PREFIX}/orders/:id`, async (req) => {
      const f = await find(req.params.id, { code: text(req.query.restaurant_code), country: text(req.query.country_code) });
      // A bill staff have locked again (something was added) is not shown as payable, so the guest is not charged for it.
      if (f.bill.status === "open" && !released(f.bill)) throw notReleased();
      return qlubOrder(f.bill, f.outlet, f.code, f.cfg);
    });
    scope.post(`${QLUB_PREFIX}/payments`, async (req) => recordPayment(json(req)));
    scope.post<{ Params: { id: string } }>(`${QLUB_PREFIX}/orders/:id/close`, async (req) => {
      const b = json(req);
      if (text(b.order_id) && text(b.order_id) !== req.params.id) throw bad("order_id is not the order in the address.");
      const f = await find(req.params.id, { code: text(b.outlet_id ?? b.restaurant_code), country: text(b.country_code) });
      if (f.bill.payment === "cancelled") throw new Refused(422, "ORDER_ALREADY_CLOSED", "This order was cancelled.");
      if (f.bill.status === "open") throw new Refused(409, "NOT_FULLY_PAID", `${(f.bill.dueCents / 100).toFixed(2)} is still owed on this order.`);
      return { success: true, error_message: "", outlet_id: f.code, table_id: f.bill.order.spot ?? null, order_id: f.bill.order.orderId, paid_amount: money(readMoney(b.paid_amount) ?? f.bill.paidCents), tip_amount: money(readMoney(b.tip_amount) ?? 0), order_status: "closed" };
    });
  });
}
