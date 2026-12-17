import { ownPartsOf, productLines, promoShares, withOwnParts, type LinePack } from "./packaging.js";
import type { BusinessConfig } from "./config.js";
import { channelById, menuFor, fulfilmentOf, type Catalog, type Channel, type PriceContext } from "./catalog.js";
import { isFullyPaid, visibleToKitchen, type OrderState } from "./events.js";
import { resolveOptions, type ChosenOption, type ChosenOptionInput, type OptionError } from "./options.js";
import { groupedBuild, hasBuilder, priceBuild, type BuildInput, type BuildValidation, type StoredBuild } from "./builder.js";
import { promotionsForBasket, rekeyPromos, toOrderPromos } from "./promotions.js";
import { newId, type OrderPromo } from "./events.js";
import type { Cents } from "./money.js";
import { containersPer, priceOrder, type CouponInput, type PointsInput, type PriceResult } from "./pricing.js";

/**
 * Customer ordering. The customer's device proposes (channel, items, quantities); the SERVER decides
 * the prices. This one function is used by both: the app to show a live total, the server to compute
 * what is actually charged. Prices sent by a client are never trusted: only product ids and quantities.
 */

export const MAX_LINES = 30;
export const MAX_QTY = 20;

export interface QuoteItem {
  productId: string;
  qty: number;
  options?: ChosenOptionInput[];
  /** A free-text request for the kitchen ("no onions"). Costs nothing; it is printed on the ticket. */
  note?: string;
  /** Take-away: units of this item the customer brings their own container for (packaging.ts). Ignored where no container applies. */
  ownContainers?: number;
  /** The same for the parts of a set that carry containers of their own, by part ("group:choice"). */
  ownContainerParts?: Record<string, number>;
  /** What the customer picked on a build-your-own product (ids only; names and prices come from the menu). */
  build?: BuildInput;
  /**
   * This one item through another order type than the order's (one dish of a dine-in order to take away): it takes that order type's
   * price, container and service charge (TengSern, 14 Dec 2026). Missing, or the order's own = it follows the order.
   */
  channelId?: string;
}

export const MAX_NOTE = 140;

/** One tidy line of at most 140 characters: control characters and line breaks become spaces. Empty when there is nothing to say. */
export function cleanNote(raw: unknown): string {
  if (typeof raw !== "string") return "";
  // eslint-disable-next-line no-control-regex
  return raw.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim().slice(0, MAX_NOTE);
}

export type QuoteError = "unknown_channel" | "channel_off" | "empty" | "too_many_items" | "bad_quantity" | "unavailable" | "build_invalid" | OptionError;

export interface QuoteLine {
  productId: string;
  name: string;
  /** Price of one, including options. */
  unitCents: number;
  qty: number;
  /** The container the system attached (take-away and delivery), with the bring-your-own count. */
  pack?: LinePack;
  /** Sold through another order type than the order's: which, and whether that one carries the service charge. */
  channelId?: string;
  channelName?: string;
  serviceCharge?: boolean;
  pointsExempt?: boolean;
  taxInclusive?: boolean;
  taxGroup?: string;
  /** The item's deposit setting at the moment of sale, frozen on the order line. */
  bcrs: boolean;
  /** Containers in one (a 6-pack = 6), frozen with the deposit setting. Missing = 1. */
  bcrsUnits?: number;
  /** Its place in the quote ("q0", "q1"...): what the quote's promotions refer to. */
  key?: string;
  /** A free product a promotion added at 0: the promotion's id. */
  promoGift?: string;
  options: ChosenOption[];
  /** Build-your-own: the structured build with every selection's allocation frozen (full price, covered by allowance, charged). */
  build?: StoredBuild;
}

export type Quote =
  | {
      ok: true;
      channel: Channel;
      fulfilment: ReturnType<typeof fulfilmentOf>;
      lines: QuoteLine[];
      priced: PriceResult;
      /** The promotions that applied; their line ids are the quote lines' keys. */
      promos: OrderPromo[];
    }
  | { ok: false; error: QuoteError; productId?: string; validation?: BuildValidation };

export function quoteOrder(catalog: Catalog, config: BusinessConfig, ctx: PriceContext, items: readonly QuoteItem[], points?: PointsInput | null, coupon?: CouponInput | null, /** Bounce-back vouchers used on this order: they come off after promotions and the coupon. */ voucherCents?: number): Quote {
  const channel = channelById(catalog, ctx.channelId);
  if (!channel) return { ok: false, error: "unknown_channel" };
  if (!channel.active) return { ok: false, error: "channel_off" };
  if (!items.length) return { ok: false, error: "empty" };
  if (items.length > MAX_LINES) return { ok: false, error: "too_many_items" };

  const menu = new Map(menuFor(catalog, ctx).map((m) => [m.id, m]));
  // The same product with different options is a different line; the same product and options merge.
  const merged = new Map<string, QuoteLine>();
  // An item moved to another order type is read from that order type's menu (its price list), never from the order's.
  const otherMenus = new Map<string, Map<string, ReturnType<typeof menuFor>[number]>>();
  for (const it of items) {
    if (!Number.isInteger(it.qty) || it.qty < 1 || it.qty > MAX_QTY) return { ok: false, error: "bad_quantity", productId: it.productId };
    const own = it.channelId && it.channelId !== channel.id ? channelById(catalog, it.channelId) : undefined;
    if (it.channelId && it.channelId !== channel.id && !own) return { ok: false, error: "unknown_channel", productId: it.productId };
    if (own && !own.active) return { ok: false, error: "channel_off", productId: it.productId };
    if (own && !otherMenus.has(own.id)) otherMenus.set(own.id, new Map(menuFor(catalog, { ...ctx, channelId: own.id }).map((x) => [x.id, x])));
    const m = (own ? otherMenus.get(own.id)! : menu).get(it.productId);
    // Sold by weight: weighed at the till only (nothing can be weighed online or at a kiosk). An open-price item is priced by the cashier.
    if (!m || m.soldOut || m.byWeight || m.openPrice || m.notice) return { ok: false, error: "unavailable", productId: it.productId };
    let built: StoredBuild | undefined;
    let r: { ok: true; options: ChosenOption[]; extraCents: number; key: string };
    if (hasBuilder(m.builder)) {
      // A build-your-own product is priced by its rule set and allowances; an incomplete or invalid build is refused with the per-group reasons.
      const pb = priceBuild(m.builder, it.build ?? { picks: [] }, m.priceCents, { ruleVersion: catalog.version });
      if (!pb.ok) return { ok: false, error: "build_invalid", productId: it.productId, validation: pb.validation };
      built = pb;
      const grouped = groupedBuild(pb).flatMap((g) => g.items.map((i) => ({ group: g.group, name: i.name, qty: i.qty, priceCents: i.chargedCents })));
      const options = [...(pb.variantName ? [{ group: "Choice", name: pb.variantName, qty: 1, priceCents: pb.variantDeltaCents }] : []), ...grouped];
      r = { ok: true, options, extraCents: pb.unitCents - m.priceCents, key: JSON.stringify(it.build ?? {}) };
    } else {
      const ro = resolveOptions(m.options, it.options);
      if (!ro.ok) return { ok: false, error: ro.error, productId: it.productId };
      r = ro as typeof r;
    }
    const note = cleanNote(it.note);
    const key = `${it.productId}#${r.key}#${note}${own ? `#${own.id}` : ""}`;
    const have = merged.get(key);
    const qty = (have?.qty ?? 0) + it.qty;
    if (qty > MAX_QTY) return { ok: false, error: "bad_quantity", productId: it.productId };
    // The system attaches the item's container on take-away and delivery; the units the customer brings their own for carry none.
    const ownAsk = m.pack && !m.pack.fixed && Number.isInteger(it.ownContainers) && it.ownContainers! > 0 ? Math.min(it.ownContainers!, it.qty) : 0;
    const ownCount = (have?.pack?.own ?? 0) + ownAsk;
    // In a set whose parts have containers, the same for each part; a line that merges into another adds its counts to it.
    if (r.options.some((o) => o.pack)) {
      const mine = ownPartsOf(withOwnParts(r.options, it.qty, it.ownContainerParts)) ?? {}, before = ownPartsOf(have?.options) ?? {};
      const sum = Object.fromEntries([...new Set([...Object.keys(mine), ...Object.keys(before)])].map((k) => [k, (mine[k] ?? 0) + (before[k] ?? 0)]));
      r = { ...r, options: withOwnParts(r.options, qty, sum) };
    }
    merged.set(key, { productId: it.productId, name: m.name, unitCents: m.priceCents + r.extraCents, qty, ...(m.pack ? { pack: { ...m.pack, ...(ownCount > 0 ? { own: ownCount } : {}) } } : {}), ...(own ? { channelId: own.id, channelName: own.name, serviceCharge: own.serviceCharge } : {}), pointsExempt: m.pointsExempt, bcrs: !!m.bcrs, ...(m.bcrs && containersPer(m.bcrsUnits) > 1 ? { bcrsUnits: containersPer(m.bcrsUnits) } : {}), ...(m.taxInclusive !== undefined ? { taxInclusive: m.taxInclusive } : {}), ...(m.taxGroup ? { taxGroup: m.taxGroup } : {}), ...(built ? { build: built } : {}), options: note ? [...r.options, { group: "Special request", name: `Note: ${note}`, qty: 1, priceCents: 0 }] : r.options });
  }
  const lines = [...merged.values()].map((l, i) => ({ ...l, key: `q${i}` }));
  if (lines.length > MAX_LINES) return { ok: false, error: "too_many_items" };
  // Promotions, on the basket as ordered. A named free product is added at 0 when it can be sold here.
  const at = ctx.at ?? Date.now();
  const promo = promotionsForBasket(lines.map((l) => ({ lineId: l.key, productId: l.productId, unitCents: l.unitCents, qty: l.qty, pack: l.pack, options: l.options })), catalog.promotions, (id) => menu.get(id)?.category ?? catalog.products.find((p) => p.id === id)?.category, { at, member: !!ctx.member, ...(ctx.promoExhausted?.length ? { exhausted: new Set(ctx.promoExhausted) } : {}), priceOf: (id) => { const g = menu.get(id); return g && !g.soldOut && !g.byWeight ? g.priceCents : undefined; } });
  const promos = toOrderPromos(promo, catalog.promotions ?? []);
  for (const g of promo.gifts) {
    const m = menu.get(g.productId);
    if (m) lines.push({ productId: m.id, name: m.name, unitCents: 0, qty: g.qty, ...(m.pack ? { pack: m.pack } : {}), pointsExempt: true, bcrs: !!m.bcrs, ...(m.bcrs && containersPer(m.bcrsUnits) > 1 ? { bcrsUnits: containersPer(m.bcrsUnits) } : {}), key: `q${lines.length}`, promoGift: g.promotionId, options: [] });
  }
  const fulfilment = fulfilmentOf(channel.kind);
  const priced = priceOrder({ lines: lines.map((l) => ({ name: l.name, unitCents: l.unitCents, qty: l.qty, ...promoShares((k) => promo.lines[k]?.savingCents, l.key, l), pointsExempt: l.pointsExempt, bcrs: l.bcrs, bcrsUnits: l.bcrsUnits, taxInclusive: l.taxInclusive, taxGroup: l.taxGroup, options: l.options, pack: l.pack, ...(l.channelId ? { serviceCharge: l.serviceCharge } : {}) })), fulfilment, serviceCharge: channel.serviceCharge, points: points ?? null, coupon: coupon ?? null, promoCents: promo.savingCents, ...(voucherCents ? { voucherCents } : {}), config: config.pricing });
  return { ok: true, channel, fulfilment, lines, priced, promos };
}

/** A quote's items (containers included) as a voucher for particular items reads them: product, category, and what each comes to. */
export const couponLines = (lines: readonly QuoteLine[], catalog: Pick<Catalog, "products">): Array<{ productId: string; category?: string; cents: Cents }> =>
  productLines(lines.map((l, i) => ({ lineId: l.key ?? `q${i}`, productId: l.productId, unitCents: l.unitCents, qty: l.qty, pack: l.pack, options: l.options }))).map((l) => ({ productId: l.productId, category: catalog.products.find((p) => p.id === l.productId)?.category, cents: l.unitCents * l.qty }));

// ---- what the customer is told ----------------------------------------------------------------

export type ShopStatus = "received" | "awaiting_payment" | "scheduled" | "queued" | "preparing" | "ready" | "completed" | "cancelled";

/** One plain status for a customer's order, from the order's real state. */
export function shopStatus(order: OrderState, config: BusinessConfig): ShopStatus {
  if (order.stage === "cancelled") return "cancelled";
  if (order.stage === "completed") return "completed";
  if (order.source === "online" && !order.acceptedAt) return "received";
  if (config.paymentTiming === "prepay" && !order.onTab && !order.refunds?.length && !isFullyPaid(order, config)) return "awaiting_payment";
  if (order.fireAt !== undefined && order.firedAt === undefined) return "scheduled";
  if (order.stage === "ready") return "ready";
  if (order.stage === "preparing") return "preparing";
  return "queued";
}

// ---- brand colours ----------------------------------------------------------------------------

export const isHexColor = (s: unknown): s is string => typeof s === "string" && /^#[0-9a-fA-F]{6}$/.test(s);

/** Can words and icons in this colour be read on the shop's white pages? */
export const readableOnWhite = (hex: string): boolean => isHexColor(hex) && 1.05 / (luminance(hex) + 0.05) >= 3;

const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};

/** WCAG contrast ratio between two colours, 1 (none) to 21 (black on white). */
export const contrastRatio = (a: string, b: string): number => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};

/**
 * White text when it reaches a 3:1 contrast (the accessibility minimum for bold or large text, which is what
 * buttons are), otherwise near-black. Preferring white when it is acceptable keeps typical brand reds and
 * oranges looking the way designers draw them; light colours such as yellow get dark text.
 */
export const readableOn = (bg: string): "#ffffff" | "#21252a" => (contrastRatio(bg, "#ffffff") >= 3 ? "#ffffff" : "#21252a");

// ---- the customer's own place in the queue ------------------------------------------------------

export interface QueueView {
  /** Orders that reached the kitchen before this one and are not ready yet. */
  ahead: number;
  /** A guess in whole minutes, from how long recent orders really took. Null until there is enough to go on. */
  etaMinutes: number | null;
}

const MIN = 60_000;
/** When an order joined the kitchen's queue: opened, accepted by staff, and (if the shop takes payment first) paid. */
const joinedAt = (o: OrderState) => Math.max(o.openedAt, o.acceptedAt ?? 0, o.paidAt ?? 0);

/**
 * Where is this order in line, and about how long is it? The wait is learned from the last few hours of real orders
 * (how long each took to be marked ready, and how many came out in the last half hour), never from a fixed number.
 * With fewer than 3 finished orders to learn from it gives no time, rather than a made-up one, unless the merchant has set a typical minutes-per-order figure. Null if the order is not
 * in the kitchen's queue (not accepted or paid yet, already ready, collected or cancelled).
 */
export function queueView(orders: readonly OrderState[], mine: OrderState, config: BusinessConfig, now: number, fallbackMinutes?: number): QueueView | null {
  const status = shopStatus(mine, config);
  if ((status !== "queued" && status !== "preparing") || !visibleToKitchen(mine, config)) return null;
  const myAt = joinedAt(mine);
  const waiting = (o: OrderState) => o.orderId !== mine.orderId && (o.stage === "open" || o.stage === "preparing") && visibleToKitchen(o, config) && o.lines.some((l) => l.qty > 0);
  const ahead = orders.filter((o) => waiting(o) && (joinedAt(o) < myAt || (joinedAt(o) === myAt && o.orderId < mine.orderId))).length;

  const took = orders
    .filter((o) => o.readyAt !== undefined && o.readyAt >= now - 180 * MIN)
    .map((o) => o.readyAt! - joinedAt(o))
    .filter((d) => d > 0 && d <= 90 * MIN)
    .sort((a, b) => a - b);
  if (took.length < 3) {
    // Not enough finished orders to learn from. Only if the merchant has said how long one order usually takes do we show a time (that figure per order in line, this one included).
    const per = fallbackMinutes && fallbackMinutes > 0 ? fallbackMinutes : null;
    return { ahead, etaMinutes: per === null ? null : Math.min(120, Math.max(1, Math.ceil(per * (ahead + 1)))) };
  }
  const mid = Math.floor(took.length / 2);
  const typical = took.length % 2 ? took[mid]! : (took[mid - 1]! + took[mid]!) / 2;
  const lastHalfHour = orders.filter((o) => o.readyAt !== undefined && o.readyAt >= now - 30 * MIN).length;
  let wait: number | null = null;
  if (ahead === 0) wait = typical;
  else if (lastHalfHour >= 3) wait = Math.max(typical, ((ahead + 1) / lastHalfHour) * 30 * MIN);
  return { ahead, etaMinutes: wait === null ? null : Math.min(120, Math.max(1, Math.ceil(wait / MIN))) };
}

/** A quote's lines with their order line ids, and its promotions pointing at those ids: what the order's events are written from. */
export function placeQuote(quote: Extract<Quote, { ok: true }>): { lines: Array<QuoteLine & { lineId: string }>; promos: OrderPromo[] } {
  const lines = quote.lines.map((l) => ({ ...l, lineId: newId() }));
  const idOf = new Map(lines.map((l) => [l.key, l.lineId]));
  return { lines, promos: rekeyPromos(quote.promos, (k) => idOf.get(k)) };
}
