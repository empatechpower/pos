import { hasPack, lineIdOfKey, promoShares, rekeyLine, ownUnits, packCents, packSummary, withOwn, type LinePack } from "./packaging.js";
import { menuFor, type Catalog } from "./catalog.js";
import type { BusinessConfig } from "./config.js";
import { confirmedPaid, newId, orderTotals, type OrderLine, type OrderPromo, type OrderState } from "./events.js";
import { formatMoney, type Cents } from "./money.js";
import { containersPer, priceOrder, type PriceResult } from "./pricing.js";
import type { ChosenOption, OptionGroup } from "./options.js";
import { promotionsForBasket, rekeyPromos, toOrderPromos } from "./promotions.js";
import type { Block, Doc } from "./print/doc.js";

/**
 * Refunds: void-and-re-ring (Promotion Engine handbook, section 7 and Ruling 3). A return never recalculates the old bill's promotions line
 * by line. The old bill is voided whole; the items the customer keeps are rung up as a new sale at today's prices with today's promotions;
 * the difference is what the customer tops up or gets back. This file works that out and commits NOTHING: the simulation is printed, the
 * customer signs it, and only then does the server execute it (and refuses if the figures have changed since).
 */

export interface ReturnAsk { lineId: string; qty: number }

export interface ReturnKeptLine {
  /** The line of the old bill it comes from (a free product added fresh has none). */
  fromLineId?: string;
  productId: string;
  name: string;
  qty: number;
  unitCents: Cents;
  /** What it rang at on the old bill, when today's price differs. */
  wasUnitCents?: Cents;
  /** A free product a promotion adds at 0 on the new bill. */
  promoGift?: string;
  /** Its key in the new bill's promotions. */
  key: string;
  /** Take-away packaging on the new bill: worked out afresh from today's menu, keeping the bring-your-own count (never more than the units kept). */
  pack?: LinePack;
  /** The line's choices, a set's parts with their containers worked out afresh in the same way. */
  options?: ChosenOption[];
}

export interface ReturnSimulation {
  orderId: string;
  /** The old bill: what it came to, and what the customer has paid on it and not had back (the simulated refund). */
  oldTotalCents: Cents;
  refundCents: Cents;
  returned: Array<{ lineId: string; name: string; qty: number }>;
  /** The proposed new bill for the kept items. Empty for a full refund (void only, no new sale). */
  kept: ReturnKeptLine[];
  promos: OrderPromo[];
  priced: PriceResult | null;
  newTotalCents: Cents;
  /** One of these is 0: what the customer pays on top, or what goes back to the customer. */
  topUpCents: Cents;
  refundDueCents: Cents;
  /** Changes whenever any figure changes: the server executes only the simulation the customer signed. */
  fingerprint: string;
}

export type ReturnProblem = "nothing_returned" | "bad_quantity" | "order_voided" | "order_on_tab" | "not_paid";

/** Today's price for a line kept on the new bill. A build, a weighed item, a price set by hand, or an item no longer sold keeps what it rang at. */
function freshUnit(l: OrderLine, entry: { priceCents: Cents } | undefined): Cents {
  if (!entry || l.build || l.weight || l.override) return l.unitCents;
  return entry.priceCents + (l.options ?? []).reduce((n, o) => n + o.priceCents * o.qty, 0);
}

export function simulateReturn(order: OrderState, asks: readonly ReturnAsk[], catalog: Catalog, config: BusinessConfig, ctx: { outletId: string; at: number }): { ok: true; sim: ReturnSimulation } | { ok: false; error: ReturnProblem } {
  if (order.voided || order.stage === "cancelled") return { ok: false, error: "order_voided" };
  if (order.onTab) return { ok: false, error: "order_on_tab" };
  const live = order.lines.filter((l) => l.qty > 0);
  const back = new Map<string, number>();
  for (const a of asks) {
    const l = live.find((x) => x.lineId === a.lineId && !x.promoGift);
    if (!l || !Number.isInteger(a.qty) || a.qty < 1 || (back.get(a.lineId) ?? 0) + a.qty > l.qty) return { ok: false, error: "bad_quantity" };
    back.set(a.lineId, (back.get(a.lineId) ?? 0) + a.qty);
  }
  if (!back.size) return { ok: false, error: "nothing_returned" };
  const refundCents = Math.max(0, confirmedPaid(order) - (order.refunds ?? []).reduce((n, r) => n + r.amountCents, 0));
  if (refundCents <= 0 && orderTotals(order, config).total > 0) return { ok: false, error: "not_paid" };

  // The kept items, priced fresh. A free product the old bill's promotion added is dropped: the new bill earns its own, or none.
  const member = !!order.memberId;
  const menus = new Map<string, Map<string, { priceCents: Cents; name: string; category: string; soldOut?: boolean; byWeight?: boolean; bcrs?: boolean; bcrsUnits?: number; pack?: LinePack; options?: OptionGroup[] }>>();
  const menuOf = (channelId: string) => {
    let m = menus.get(channelId);
    if (!m) { m = new Map(menuFor(catalog, { outletId: ctx.outletId, channelId, at: ctx.at, member }).map((e) => [e.id, e])); menus.set(channelId, m); }
    return m;
  };
  const home = order.channelId ?? "";
  const kept: Array<ReturnKeptLine & { line: OrderLine }> = [];
  for (const l of live) {
    if (l.promoGift) continue;
    const qty = l.qty - (back.get(l.lineId) ?? 0);
    if (qty <= 0) continue;
    const entry = menuOf(l.channelId ?? home).get(l.productId);
    const unit = freshUnit(l, entry);
    // Packaging is worked out afresh on the new sale: today's container and price, for the units kept. An item no longer on the menu keeps what it had.
    const box = entry ? entry.pack : l.pack;
    const own = box && !box.fixed ? Math.min(ownUnits(l), qty) : 0;
    const pack = box ? withOwn(box, own) : undefined;
    // A set's parts: the container each is packed in today, under the set's own setting as it is now.
    const options = l.options?.map(({ pack: was, ...o }) => {
      const g = entry && o.productId && !o.partOf ? entry.options?.find((x) => x.name === o.group && x.choices.some((c) => c.productId === o.productId && c.name === o.name)) : undefined;
      const c = g?.choices.find((x) => x.productId === o.productId && x.name === o.name);
      const now = entry ? (c?.pack ? { ...c.pack, part: `${g!.id}:${c.id}` } : undefined) : was;
      return now ? { ...o, pack: withOwn(now, Math.min(was ? ownUnits({ qty: l.qty * Math.max(1, o.qty), pack: was }) : 0, qty * Math.max(1, o.qty))) } : o;
    });
    kept.push({ fromLineId: l.lineId, productId: l.productId, name: l.name, qty, unitCents: unit, ...(pack ? { pack } : {}), ...(options ? { options } : {}), ...(unit !== l.unitCents ? { wasUnitCents: l.unitCents } : {}), key: `k${kept.length}`, line: l });
  }
  const promo = promotionsForBasket(kept.map((k) => ({ lineId: k.key, productId: k.productId, unitCents: k.unitCents, qty: k.qty, pack: k.pack, options: k.options })), catalog.promotions, (id) => catalog.products.find((p) => p.id === id)?.category, {
    at: ctx.at, member, priceOf: (id) => { const e = menuOf(home).get(id); return e && !e.soldOut && !e.byWeight ? e.priceCents : undefined; },
    // A discount the cashier placed on a line stays on that line, if the customer keeps it.
    picks: Object.fromEntries((order.promos ?? []).flatMap((p) => { const k = p.pickedLineId ? kept.find((x) => x.fromLineId === lineIdOfKey(p.pickedLineId!)) : undefined; return k ? [[p.promotionId, rekeyLine(p.pickedLineId!, () => k.key)] as const] : []; })),
  });
  const gifts: ReturnKeptLine[] = kept.length ? promo.gifts.flatMap((g, i) => { const e = menuOf(home).get(g.productId); return e ? [{ productId: g.productId, name: e.name, qty: g.qty, unitCents: 0, promoGift: g.promotionId, key: `g${i}` }] : []; }) : [];
  const priced = kept.length
    ? priceOrder({
        lines: [
          ...kept.map((k) => ({ name: k.name, unitCents: k.unitCents, qty: k.qty, ...promoShares((x) => promo.lines[x]?.savingCents, k.key, k), pointsExempt: k.line.pointsExempt, bcrs: k.line.bcrs, bcrsUnits: k.line.bcrsUnits, taxInclusive: k.line.taxInclusive, taxGroup: k.line.taxGroup, ...(k.pack ? { pack: k.pack } : {}), ...(k.options ? { options: k.options } : {}), ...(k.line.serviceCharge !== undefined ? { serviceCharge: k.line.serviceCharge } : {}) })),
          ...gifts.map((g) => { const e = menuOf(home).get(g.productId); return { name: g.name, unitCents: 0, qty: g.qty, pointsExempt: true, bcrs: !!e?.bcrs, ...(e?.bcrs && containersPer(e.bcrsUnits) > 1 ? { bcrsUnits: containersPer(e.bcrsUnits) } : {}) }; }),
        ],
        fulfilment: order.fulfilment, serviceCharge: order.serviceCharge, promoCents: promo.savingCents, config: config.pricing,
      })
    : null;
  const newTotalCents = priced?.total ?? 0;
  const oldTotalCents = orderTotals(order, config).total;
  const lines: ReturnKeptLine[] = [...kept.map(({ line: _l, ...k }) => k), ...gifts];
  const promos = kept.length ? toOrderPromos(promo, catalog.promotions ?? []) : [];
  const returned = [...back].map(([lineId, qty]) => ({ lineId, name: live.find((l) => l.lineId === lineId)!.name, qty }));
  const fingerprint = [order.orderId, refundCents, newTotalCents, ...returned.map((r) => `${r.lineId}x${r.qty}`), ...lines.map((k) => `${k.productId}:${k.qty}@${k.unitCents}${hasPack(k) ? `+${packCents(k)}` : ""}`), ...promos.map((p) => `${p.promotionId}-${p.savingCents}`)].join("|");
  return { ok: true, sim: { orderId: order.orderId, oldTotalCents, refundCents, returned, kept: lines, promos, priced, newTotalCents, topUpCents: Math.max(0, newTotalCents - refundCents), refundDueCents: Math.max(0, refundCents - newTotalCents), fingerprint } };
}

/** A short code for a simulation, printed on the slip the customer signs and recorded when it is executed. */
export function simulationCode(fingerprint: string): string {
  let h = 2166136261;
  for (let i = 0; i < fingerprint.length; i++) { h ^= fingerprint.charCodeAt(i); h = Math.imul(h, 16777619); }
  return `SIM-${(h >>> 0).toString(36).toUpperCase().padStart(7, "0")}`;
}

/** The slip the customer signs. It says SIMULATION at the top and the foot: it is not a receipt and is in no report or total. */
export function returnSimulationDoc(sim: ReturnSimulation, ctx: { merchantName: string; outletName: string; now: number; timeZone?: string; billNo?: string }): Doc {
  const money = (c: number) => formatMoney(c);
  const mark: Block = { t: "text", text: "*** SIMULATION - NOT A RECEIPT ***", align: "center", bold: true };
  const b: Block[] = [
    mark,
    { t: "text", text: ctx.merchantName.toUpperCase(), align: "center", bold: true },
    { t: "text", text: ctx.outletName, align: "center" },
    { t: "text", text: new Date(ctx.now).toLocaleString("en-SG", { timeZone: ctx.timeZone ?? "Asia/Singapore", dateStyle: "medium", timeStyle: "short" }), align: "center" },
    { t: "rule" },
    { t: "text", text: `Return on bill ${ctx.billNo ?? sim.orderId.slice(0, 8)}`, bold: true },
    { t: "text", text: "Nothing has been refunded or charged yet." },
    { t: "rule" },
    { t: "text", text: "RETURNED", bold: true },
    ...sim.returned.map((r): Block => ({ t: "text", text: `  ${r.qty} x ${r.name}` })),
    { t: "cols", left: "Refund of the original bill", right: money(sim.refundCents) },
    { t: "rule" },
  ];
  if (sim.kept.length) {
    b.push({ t: "text", text: "NEW BILL FOR THE ITEMS KEPT", bold: true }, { t: "text", text: "Priced at today's prices and promotions" });
    for (const k of sim.kept) {
      b.push({ t: "cols", left: `${k.qty} x ${k.name}`.slice(0, 30), right: k.promoGift ? "FREE" : money(k.unitCents * k.qty) });
      if (k.wasUnitCents !== undefined) b.push({ t: "text", text: `  now ${money(k.unitCents)} each (was ${money(k.wasUnitCents)})` });
    }
    for (const p of sim.promos) if (p.savingCents > 0) b.push({ t: "cols", left: p.name.slice(0, 28), right: `${money(p.savingCents)}-` });
    for (const pk of packSummary(sim.kept)) b.push({ t: "cols", left: `${pk.units} x ${pk.name}`.slice(0, 30), right: money(pk.cents) });
    const t = sim.priced!;
    if (t.service) b.push({ t: "cols", left: "Service charge", right: money(t.service) });
    for (const x of t.taxes) if (x.basis === "added") b.push({ t: "cols", left: x.name, right: money(x.cents) });
    if (t.bcrs) b.push({ t: "cols", left: "BCRS deposit", right: money(t.bcrs) });
    b.push({ t: "cols", left: "New bill total", right: money(sim.newTotalCents), bold: true });
  } else {
    b.push({ t: "text", text: "FULL REFUND: no new bill", bold: true });
  }
  b.push(
    { t: "rule", ch: "=" },
    sim.topUpCents > 0 ? { t: "cols", left: "YOU PAY (top-up)", right: money(sim.topUpCents), bold: true } : { t: "cols", left: "REFUNDED TO YOU", right: money(sim.refundDueCents), bold: true },
    { t: "cols", left: sim.topUpCents > 0 ? "Refunded to you" : "Top-up", right: money(0) },
    { t: "rule", ch: "=" },
    { t: "text", text: "I agree to the return above: the original bill is voided and the new bill replaces it." },
    { t: "feed", n: 2 },
    { t: "text", text: "Customer's signature: ____________________" },
    { t: "text", text: `Ref ${simulationCode(sim.fingerprint)}` },
    mark,
    { t: "cut" },
  );
  return { blocks: b };
}

/** Money already taken on the voided bill that stays in the till and is carried onto the new sale. */
export interface CarriedPayment { paymentId: string; method: string; tender?: string; tenderName?: string; cents: number; shiftId?: string; /** A gift card's code: a later refund of the new sale goes back onto that card. */ reference?: string; /** Keep the payment's own id on the new sale (a card payment the provider knows by it, so it can still be refunded there). */ sameId?: boolean }

/**
 * The new sale for the items kept (handbook section 7, step 5), as the bodies of its events in order: the server stamps them when a return
 * is executed, and a till in training mode writes the same ones into its practice store. The kitchen already made these items, so they are
 * carried over, not sent again.
 */
export function replacementSaleBodies(order: OrderState, sim: ReturnSimulation, o: { key: string; gstOn: boolean; serviceRate: number; carry: readonly CarriedPayment[] }): Array<Record<string, unknown>> {
  const { key, carry } = o;
  const cfg = { pricing: { gstOn: o.gstOn, serviceRate: o.serviceRate } };
  const idOf = new Map(sim.kept.map((k) => [k.key, newId()]));
  const lineOf = new Map(order.lines.map((l) => [l.lineId, l]));
  return [
        ({ type: "OrderOpened", replacesOrderId: order.orderId, fulfilment: order.fulfilment, channelId: order.channelId, channelName: order.channelName, serviceCharge: order.serviceCharge, taxOn: cfg.pricing.gstOn, serviceRate: cfg.pricing.serviceRate, ...(order.spot ? { spot: order.spot } : {}), ...(order.queueNumber ? { queueNumber: order.queueNumber } : {}), ...(order.customerName ? { customerName: order.customerName } : {}), ...(order.customerPhone ? { customerPhone: order.customerPhone } : {}) }),
        // The kitchen already made these: they are carried over, not sent again.
        ...sim.kept.map((k) => { const l = k.fromLineId ? lineOf.get(k.fromLineId) : undefined; return ({ type: "ItemAdded", lineId: idOf.get(k.key)!, productId: k.productId, name: k.name, unitCents: k.unitCents, qty: k.qty, carried: true, ...(k.pack ? { pack: k.pack } : {}), ...(k.promoGift ? { promoGift: k.promoGift, pointsExempt: true } : {}), ...(l ? { ...(l.sku ? { sku: l.sku } : {}), pointsExempt: l.pointsExempt, bcrs: l.bcrs, ...(l.bcrsUnits ? { bcrsUnits: l.bcrsUnits } : {}), ...(l.taxInclusive !== undefined ? { taxInclusive: l.taxInclusive } : {}), ...(l.taxGroup ? { taxGroup: l.taxGroup } : {}), ...(k.options ? { options: k.options } : {}), ...(l.build ? { build: l.build } : {}), ...(l.weight ? { weight: l.weight } : {}), ...(l.channelId ? { channelId: l.channelId, ...(l.channelName ? { channelName: l.channelName } : {}), ...(l.serviceCharge !== undefined ? { serviceCharge: l.serviceCharge } : {}) } : {}) } : {}) }); }),
        ...(sim.promos.length ? [({ type: "PromotionsApplied", applied: rekeyPromos(sim.promos, (k) => idOf.get(k)).map((p) => ({ ...p, ...(p.pickedLineId ? { ...(order.promos?.find((x) => x.promotionId === p.promotionId)?.pickedByName ? { pickedByName: order.promos.find((x) => x.promotionId === p.promotionId)!.pickedByName } : {}) } : {}) })) })] : []),
        ...(order.memberId ? [({ type: "MemberAttached", memberId: order.memberId })] : []),
        ...carry.map((c) => ({ type: "PaymentRecorded", paymentId: c.sameId ? c.paymentId : `carry-${key}-${c.paymentId}`.replace(/[^A-Za-z0-9-]/g, "").slice(0, 80), method: c.method, ...(c.reference ? { reference: c.reference } : {}), ...(c.tender ? { tender: c.tender } : {}), ...(c.tenderName ? { tenderName: c.tenderName } : {}), amountCents: c.cents, confirmed: true, note: `Carried from voided bill ${order.queueNumber ?? order.orderId.slice(0, 8)}`, ...(c.shiftId ? { shiftId: c.shiftId } : {}) })),
        ...(order.stage !== "open" && order.stage !== "cancelled" ? [({ type: "StageSet", stage: order.stage })] : []),
  ];
}
