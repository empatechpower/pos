import { confirmedPaid, formatMoney, orderTotals, reduceOrder, type BusinessConfig, type OrderEvent } from "@pos/core";
import { audit } from "./auth.js";
import type { Db } from "./db/pool.js";
import { orderIdFromRef, queryYeahpayPayment, queryYeahpayRefund, refundYeahpay, type Integrations } from "./integrations.js";
import type { EventStore } from "./store.js";

const FIRST_LOOK_MS = 45_000;
const GIVE_UP_MS = 24 * 3_600_000;
/** Asked often while the customer is likely still there, then less. */
const wait = (age: number) => (age < 15 * 60_000 ? 60_000 : age < 2 * 3_600_000 ? 10 * 60_000 : 3_600_000);

/** Remember to ask YeahPay how this ended, in case its message never comes. */
export async function watchYeahpay(db: Db, merchantId: string, now: number, w: { kind: "pay" | "refund"; ref: string; orderId?: string | null; leshuaId?: string; refundId?: string; amountCents?: number }): Promise<void> {
  await db.query(
    "INSERT INTO yeahpay_watch (merchant_id, kind, ref, order_id, leshua_id, refund_id, amount_cents, created_at, next_at) VALUES ($1,$2,$3,$4,$5,$6,$7,to_timestamp($8/1000.0),to_timestamp($9/1000.0)) ON CONFLICT DO NOTHING",
    [merchantId, w.kind, w.ref, w.orderId ?? null, w.leshuaId ?? null, w.refundId ?? null, w.amountCents ?? null, now, now + FIRST_LOOK_MS]);
}

export interface YeahpayPaid { leshuaOrderId?: string; amount?: string | number; currency?: string; payWay?: string; attach?: string; thirdOrderId?: string; merchantReferenceNumber?: string }

export function yeahpayDesk(d: {
  db: Db; merchantId: string; integ: Integrations; store: EventStore; now: () => number;
  ingest: (events: OrderEvent[], outletId?: string) => Promise<unknown>;
  rulesOf: (orderId: string) => Promise<BusinessConfig>; outletOf: (orderId: string) => Promise<string>;
  tell: (text: string, outletId?: string | null) => Promise<void>;
}) {
  const { db, merchantId, integ } = d;
  const finish = (kind: string, ref: string, how: string) => db.query("UPDATE yeahpay_watch SET done=$4 WHERE merchant_id=$1 AND kind=$2 AND ref=$3 AND done IS NULL", [merchantId, kind, ref, how]);

  /** The order a payment is for. Our own record of the reference is surest; a note or reference that leads nowhere is passed over for the next one. */
  async function orderFor(n: YeahpayPaid) {
    const kept = n.thirdOrderId ? (await db.query("SELECT order_id FROM yeahpay_watch WHERE merchant_id=$1 AND kind='pay' AND ref=$2", [merchantId, n.thirdOrderId])).rows[0]?.order_id as string | undefined : undefined;
    for (const id of new Set([kept, n.attach, orderIdFromRef(n.thirdOrderId ?? ""), n.merchantReferenceNumber])) {
      if (!id || id.length > 100) continue;
      const events = await d.store.eventsForOrder(id), o = events.length ? reduceOrder(id, events) : null;
      if (o?.source === "online") return o;
    }
    return null;
  }

  async function take(n: YeahpayPaid): Promise<void> {
    if (!n.leshuaOrderId) return;
    const order = await orderFor(n), paymentId = `yeahpay:${n.leshuaOrderId}`, paid = Number(n.amount);
    if (!order?.payments.some((p) => p.paymentId === paymentId)) {
      const due = order ? orderTotals(order, await d.rulesOf(order.orderId)).total - confirmedPaid(order) : 0;
      if (order && order.stage !== "cancelled" && !order.voided && (!n.currency || n.currency === "SGD") && paid === due) {
        await d.ingest([{ id: `yeahpay-${n.leshuaOrderId}`, orderId: order.orderId, deviceId: "shop", ts: d.now(), seq: d.now(), type: "PaymentRecorded", paymentId, method: /paynow/i.test(n.payWay ?? "") ? "paynow" : "card", amountCents: paid, confirmed: true } as unknown as OrderEvent], await d.outletOf(order.orderId));
      } else {
        // It fits no order as it stands (cancelled, already paid, another amount): the customer gets it back, and managers hear if that does not work.
        const key = `refund${n.leshuaOrderId}`, back = await refundYeahpay(integ, { leshuaOrderId: n.leshuaOrderId, key });
        console.error(`[yeahpay] payment ${n.leshuaOrderId} for order ${order?.orderId ?? "?"} not applied (amount ${n.amount} ${n.currency}, due ${due}); refund ${back}`);
        if (back === "pending") await watchYeahpay(db, merchantId, d.now(), { kind: "refund", ref: key, orderId: order?.orderId, leshuaId: n.leshuaOrderId, amountCents: Number.isFinite(paid) ? paid : undefined });
        if (back === "failed") await refundFailed({ orderId: order?.orderId ?? null, leshuaId: n.leshuaOrderId, amountCents: paid });
      }
    }
    if (n.thirdOrderId) await finish("pay", n.thirdOrderId, "paid");
  }

  // One at a time: YeahPay's message and our own question may bring the same payment at the same moment.
  let queue: Promise<unknown> = Promise.resolve();
  const apply = (n: YeahpayPaid): Promise<void> => { const r = queue.then(() => take(n), () => take(n)); queue = r.catch(() => undefined); return r; };

  async function refundFailed(w: { orderId: string | null; leshuaId: string; amountCents: number | null; refundId?: string | null }) {
    const outlet = w.orderId ? await d.outletOf(w.orderId) : null, o = w.orderId ? reduceOrder(w.orderId, await d.store.eventsForOrder(w.orderId)) : null;
    if (o && w.refundId && o.refunds?.some((r) => r.refundId === w.refundId)) {
      await d.ingest([{ id: `refund-failed-${w.refundId}`, orderId: o.orderId, deviceId: "server", ts: d.now(), seq: d.now(), type: "RefundFailed", refundId: w.refundId } as unknown as OrderEvent], outlet ?? undefined);
    }
    await audit(db, merchantId, null, "yeahpay.refund_failed", { orderId: w.orderId, leshuaOrderId: w.leshuaId, amountCents: w.amountCents }).catch(() => undefined);
    await d.tell(`YeahPay could not refund ${w.amountCents ? formatMoney(w.amountCents) : "a payment"}${o ? ` on order ${o.queueNumber ?? o.orderId.slice(0, 8)}` : ""}. The customer has not got this money back. Please refund it in the YeahPay portal, or another way. YeahPay order ${w.leshuaId}.`, outlet).catch(() => undefined);
  }

  /** Ask about everything that is due. Returns how many were settled. */
  async function check(): Promise<number> {
    if (!integ.yeahpay) return 0;
    const at = d.now();
    const rows = (await db.query("SELECT kind, ref, order_id, leshua_id, refund_id, amount_cents, created_at FROM yeahpay_watch WHERE merchant_id=$1 AND done IS NULL AND next_at <= to_timestamp($2/1000.0) ORDER BY next_at LIMIT 20", [merchantId, at])).rows as Array<{ kind: "pay" | "refund"; ref: string; order_id: string | null; leshua_id: string | null; refund_id: string | null; amount_cents: number | null; created_at: Date }>;
    let settled = 0;
    for (const w of rows) {
      const age = at - w.created_at.getTime();
      await db.query("UPDATE yeahpay_watch SET next_at=to_timestamp($4/1000.0) WHERE merchant_id=$1 AND kind=$2 AND ref=$3", [merchantId, w.kind, w.ref, at + wait(age)]);
      try {
        if (w.kind === "pay") {
          const p = await queryYeahpayPayment(integ, w.ref), s = String(p?.status ?? "");
          if (s === "2" && p?.leshuaOrderId) { await apply({ ...p, thirdOrderId: w.ref }); settled++; continue; }
          if (["6", "8", "10", "11", "12"].includes(s)) { await finish("pay", w.ref, `status ${s}`); settled++; continue; }
          if (age > GIVE_UP_MS) { await finish("pay", w.ref, "never paid"); settled++; }
        } else {
          const s = await queryYeahpayRefund(integ, { leshuaOrderId: w.leshua_id!, key: w.ref });
          if (s === "done") { await finish("refund", w.ref, "refunded"); settled++; continue; }
          if (s === "failed") { await refundFailed({ orderId: w.order_id, leshuaId: w.leshua_id!, amountCents: w.amount_cents, refundId: w.refund_id }); await finish("refund", w.ref, "failed"); settled++; continue; }
          if (age > 3 * GIVE_UP_MS) {
            await finish("refund", w.ref, "no answer"); settled++;
            await d.tell(`YeahPay has not confirmed a refund of ${w.amount_cents ? formatMoney(w.amount_cents) : "a payment"} after 3 days. Please check it in the YeahPay portal. YeahPay order ${w.leshua_id}.`, w.order_id ? await d.outletOf(w.order_id) : null).catch(() => undefined);
          }
        }
      } catch (e) { console.error(`[yeahpay] could not settle ${w.kind} ${w.ref}:`, (e as Error).message); }
    }
    return settled;
  }
  return { apply, check };
}
