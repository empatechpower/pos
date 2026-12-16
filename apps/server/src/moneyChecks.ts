import { confirmedPaid, formatMoney, orderTotals, reduceOrder, type Catalog, type BusinessConfig, type OrderEvent } from "@pos/core";
import { audit } from "./auth.js";
import type { Db } from "./db/pool.js";
import type { EventStore, StoredEvent } from "./store.js";

/**
 * The server's own look at the money a till reports (kickoff spec D0.7, E2 and E4 gate 6). A till sells with no network, so by the time its
 * events arrive the sale has happened: nothing here refuses or changes it. What does not add up is written to the audit log and told to the
 * managers, once:
 *  - a payment by member credit or gift card that the ledger never took;
 *  - an item sold below every price the menu has for it (staff discounts and changed prices are their own events, so they never show here);
 *  - an order paid more than its total, as when two tills take the same table's money while apart;
 *  - an event sent again under the same id with other content (the first one stands);
 *  - and the other way round, credit taken for an order whose payment never arrived.
 */
export interface MoneyCheckDeps {
  db: Db; merchantId: string; store: EventStore; configFor: (outletId: string) => BusinessConfig; defaultOutlet: string;
  catalog: () => Promise<Catalog>; tell: (text: string, outletId?: string | null) => Promise<void>;
}
/** Cash is rounded to the nearest 5 cents and a till may be one rounding behind: below this nothing is wrong. */
const SLACK_CENTS = 10;

/** The least this item can cost anywhere on the menu, or null when no price can be checked (open price, not on the menu). Per kg for an item sold by weight. */
export function lowestPrice(catalog: Catalog, productId: string): number | null {
  const p = catalog.products.find((x) => x.id === productId);
  if (!p || p.openPrice) return null;
  const all = [
    ...catalog.pricebooks.flatMap((b) => [b.prices[productId], b.memberPrices?.[productId]]),
    ...(catalog.overrides ?? []).filter((o) => o.productId === productId).map((o) => o.priceCents),
    ...(catalog.priceChanges ?? []).filter((c) => c.productId === productId).map((c) => c.priceCents),
  ].filter((n): n is number => typeof n === "number");
  if (!all.length) return null;
  // A choice can take money off (a smaller size): the most every group could take off is allowed for.
  const off = (p.options ?? []).reduce((n, g) => n + Math.min(0, ...g.choices.map((c) => Math.min(c.priceCents ?? 0, ...Object.values(c.cells ?? {}).map((x) => x.priceCents ?? 0), ...catalog.pricebooks.flatMap((b) => Object.entries(b.optionPrices ?? {}).filter(([k]) => k.includes(productId)).map(([, v]) => v))))), 0);
  return Math.max(0, Math.min(...all) + off);
}

export function moneyChecks(d: MoneyCheckDeps) {
  const { db, merchantId } = d;
  /** When managers were last told about an item sold below the menu. A till with an old menu does it on every order: one message a day per item is enough, the audit log has them all. */
  const toldLow = new Map<string, number>();
  /** One finding per order and kind: a second push about the same thing says nothing new. */
  async function raise(kind: string, orderId: string, outletId: string | undefined, detail: object, text: string | null) {
    const had = await db.query("SELECT 1 FROM audit_log WHERE merchant_id=$1 AND action=$2 AND detail->>'orderId'=$3 LIMIT 1", [merchantId, `money.${kind}`, orderId]);
    if (had.rowCount) return;
    await audit(db, merchantId, null, `money.${kind}`, { orderId, ...detail });
    if (text) await d.tell(text, outletId);
  }

  /** The events among these that are already stored with other content. Call it after they were appended. */
  async function changed(events: OrderEvent[], added: StoredEvent[]): Promise<OrderEvent[]> {
    const fresh = new Set(added.map((a) => a.event.id)), again = events.filter((e) => !fresh.has(e.id));
    if (!again.length) return [];
    const r = await db.query(
      `SELECT x.id FROM unnest($1::text[], $2::text[]) AS x(id, body) JOIN events e ON e.id::text = x.id WHERE e.merchant_id <> $3 OR e.body <> x.body::jsonb`,
      [again.map((e) => e.id), again.map((e) => JSON.stringify(e)), merchantId],
    );
    const ids = new Set(r.rows.map((x) => x.id as string));
    return again.filter((e) => ids.has(e.id));
  }

  async function afterPush(events: OrderEvent[], added: StoredEvent[], outletId?: string): Promise<void> {
    for (const e of await changed(events, added)) {
      await raise("event_changed", e.orderId, outletId, { eventId: e.id, type: e.type, deviceId: e.deviceId, sent: e }, `A till sent part of an order a second time with different content (${e.type}). The first version was kept. Please check the order.`);
    }
    if (!added.length) return;
    const items = added.map((a) => a.event).filter((e): e is OrderEvent & { type: "ItemAdded" } => e.type === "ItemAdded");
    const paid = new Set(added.filter((a) => a.event.type === "PaymentRecorded" || a.event.type === "PaymentConfirmed").map((a) => a.event.orderId));
    // Something already part paid was made cheaper or called off: what the guest paid may now be too much.
    const lowered = new Set(added.filter((a) => ["DiscountApplied", "LineVoided", "ItemQtySet", "LinePriceOverridden", "PromotionsApplied", "VoucherRedeemed", "CouponApplied", "TaxRemovalSet", "StageSet"].includes(a.event.type)).map((a) => a.event.orderId));
    if (!items.length && !paid.size && !lowered.size) return;
    const catalog = items.length ? await d.catalog() : null;
    const nameOf = async (orderId: string) => reduceOrder(orderId, await d.store.eventsForOrder(orderId));

    const low = new Map<string, Array<{ productId: string; name: string; soldCents: number; lowestCents: number }>>();
    for (const e of items) {
      if (e.promoGift || e.carried || e.build) continue;
      const floor = lowestPrice(catalog!, e.productId), sold = e.weight ? e.weight.perKgCents : e.unitCents;
      if (floor !== null && sold < floor) low.set(e.orderId, [...(low.get(e.orderId) ?? []), { productId: e.productId, name: e.name, soldCents: sold, lowestCents: floor }]);
    }
    for (const [orderId, lines] of low) {
      const o = await nameOf(orderId);
      const news = lines.filter((l) => Date.now() - (toldLow.get(l.productId) ?? 0) > 86_400_000);
      for (const l of news) toldLow.set(l.productId, Date.now());
      await raise("below_menu_price", orderId, outletId, { lines }, !news.length ? null : `Order ${o?.queueNumber ?? orderId.slice(0, 8)}: ${news.map((l) => `${l.name} was sold at ${formatMoney(l.soldCents)}, below its lowest menu price of ${formatMoney(l.lowestCents)}`).join("; ")}. The till may have had an old menu: please check. More sales of it today are only listed in the audit log.`);
    }

    for (const orderId of lowered) {
      const o = await nameOf(orderId), qlub = o?.payments.filter((p) => p.confirmed && p.paymentId.startsWith("qlub:")) ?? [];
      if (!o || o.voided || !qlub.length) continue;
      const total = o.stage === "cancelled" ? 0 : orderTotals(o, d.configFor(outletId ?? d.defaultOutlet)).total, got = confirmedPaid(o);
      if (got > total + SLACK_CENTS) await raise("overpaid", orderId, outletId, { totalCents: total, paidCents: got }, `Order ${o.queueNumber ?? orderId.slice(0, 8)} was ${o.stage === "cancelled" ? "cancelled" : `lowered to ${formatMoney(total)}`} after ${formatMoney(got)} had been paid. Please refund ${formatMoney(got - total)} to the guest in Qlub (payment ${qlub.map((p) => p.paymentId.slice(5)).join(", ")}).`);
    }

    for (const orderId of paid) {
      const o = await nameOf(orderId);
      if (!o || o.voided || o.stage === "cancelled") continue;
      // On a return the kept items' new order carries payments over from the old one: those were taken there.
      const own = o.replaces ? [] : o.payments.filter((p) => p.confirmed && !p.paymentId.startsWith("carry-"));
      const label = o.queueNumber ?? orderId.slice(0, 8);
      const credit = own.filter((p) => p.method === "credit").reduce((n, p) => n + p.amountCents, 0);
      const gift = own.filter((p) => p.tender === "giftcard").reduce((n, p) => n + p.amountCents, 0);
      if (credit > 0) {
        const took = Number((await db.query("SELECT COALESCE(-SUM(e.amount_cents),0) AS n FROM ledger_entries e JOIN wallets w ON w.id=e.wallet_id WHERE w.merchant_id=$1 AND e.order_id=$2 AND e.kind='spend'", [merchantId, orderId])).rows[0].n);
        if (took < credit) await raise("credit_not_taken", orderId, outletId, { recordedCents: credit, takenCents: took }, `Order ${label} shows ${formatMoney(credit)} paid with member credit, but only ${formatMoney(took)} was taken from a member. Please check the order.`);
      }
      if (gift > 0) {
        const took = Number((await db.query("SELECT COALESCE(-SUM(e.amount_cents),0) AS n FROM gift_card_entries e JOIN gift_cards g ON g.id=e.card_id WHERE g.merchant_id=$1 AND e.order_id=$2 AND e.amount_cents < 0", [merchantId, orderId])).rows[0].n);
        if (took < gift) await raise("giftcard_not_taken", orderId, outletId, { recordedCents: gift, takenCents: took }, `Order ${label} shows ${formatMoney(gift)} paid by gift card, but only ${formatMoney(took)} was taken from a card. Please check the order.`);
      }
      const total = orderTotals(o, d.configFor(outletId ?? d.defaultOutlet)).total, got = confirmedPaid(o);
      if (got > total + SLACK_CENTS) await raise("overpaid", orderId, outletId, { totalCents: total, paidCents: got }, `Order ${label} has been paid ${formatMoney(got)}, more than its total of ${formatMoney(total)}. Two tills may have taken payment for it. Please check and refund if needed.`);
    }
  }

  /** Credit a till took for an order more than 15 minutes ago with no payment on the order: the till stopped in between. */
  async function sweepUnrecorded(): Promise<number> {
    const r = await db.query(
      `SELECT e.order_id, SUM(-e.amount_cents) AS taken FROM ledger_entries e JOIN wallets w ON w.id=e.wallet_id
       WHERE w.merchant_id=$1 AND e.order_id IS NOT NULL AND e.order_id IN (
         SELECT x.order_id FROM ledger_entries x JOIN wallets y ON y.id=x.wallet_id
         WHERE y.merchant_id=$1 AND x.kind='spend' AND x.idempotency_key LIKE 'order:%' AND x.created_at BETWEEN now() - interval '3 days' AND now() - interval '15 minutes')
       GROUP BY e.order_id HAVING SUM(-e.amount_cents) > 0`, [merchantId]);
    let found = 0;
    for (const row of r.rows) {
      const orderId = row.order_id as string, taken = Number(row.taken);
      const o = reduceOrder(orderId, await d.store.eventsForOrder(orderId));
      const recorded = (o?.payments ?? []).filter((p) => p.method === "credit" && p.confirmed).reduce((n, p) => n + p.amountCents, 0);
      if (recorded >= taken) continue;
      found++;
      await raise("credit_unrecorded", orderId, undefined, { takenCents: taken, recordedCents: recorded }, `${formatMoney(taken - recorded)} of member credit was taken for order ${o?.queueNumber ?? orderId.slice(0, 8)}, but the payment is not on the order. If the till that took it is offline, connect it; otherwise refund the member.`);
    }
    return found;
  }
  return { afterPush, sweepUnrecorded };
}
