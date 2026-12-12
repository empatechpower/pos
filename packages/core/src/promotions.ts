import type { Cents } from "./money.js";
import { productLines, rekeyLine, type PackedLine } from "./packaging.js";
import { DEFAULT_TIME_ZONE, localParts, zonedToEpoch } from "./windows.js";

/**
 * Promotion engine (Rezein Promotion Engine handbook, 6 Dec 2026). One promotion = conditions x reward. Pure: the same basket and the same
 * promotions give the same result on the server and on a till with no network.
 *
 * Fixed order (handbook 6): 1 multi-buy and pools, 2 item discounts, 3 spend thresholds (judged on the running total at that step),
 * 4 whole-bill discounts. Vouchers, service charge and tax come after, in the price engine.
 *
 * Every saving is allocated back onto the lines it came from in whole cents: proportional to line value, each share rounded, the
 * remainder on the largest line, never below zero, and the shares of one promotion sum exactly to its saving.
 *
 * Stacking (Ruling 2): promotions marked stackable apply together. A non-stackable promotion applies alone. When several ways qualify,
 * the one that saves the customer most applies: each non-stackable promotion competes with the others and with the whole stackable set.
 */

/**
 * Which items a promotion is about. Nothing listed = every item. Items and categories left out (`except...`) are not part of the promotion
 * at all: they are not discounted, do not count towards a set, and do not count towards a spend.
 */
export interface PromoTarget { productIds?: string[]; categories?: string[]; exceptProductIds?: string[]; exceptCategories?: string[] }

/** Which item a "buy X get Y at % off" discount lands on (Addendum 1). */
export type DiscountOn = "dearest" | "added" | "cheapest" | "cashier";
export const DISCOUNT_ON: readonly DiscountOn[] = ["dearest", "added", "cheapest", "cashier"];
/** The rule in force for a promotion: only a percentage reward has the choice; a free unit follows Ruling 1 (cheapest, or a named product). */
export const discountOnOf = (m: PromoMechanic): DiscountOn | null => (m.kind === "bxgy" && m.freeRule === "cheapest" && m.percentOff < 100 ? (m.discountOn ?? "cheapest") : null);

export type PromoMechanic =
  /** Percentage or amount off: on each qualifying item (an amount is per unit), or on the bill. */
  | { kind: "discount"; scope: "item" | "bill"; percent?: number; amountCents?: Cents }
  /** Qualifying items ring at a set price. */
  | { kind: "reprice"; priceCents: Cents }
  /**
   * Buy `buy`, get `get` at `percentOff` (100 = free). `freeRule` (Ruling 1): "cheapest" = the cheapest qualifying units in the basket are
   * the reward; "named" = `namedProductId` is given free (one already in the basket becomes free, otherwise it is added at 0).
   * `discountOn` (Addendum 1, 7 Dec 2026): when the reward is a percentage off, not free, which item of the set carries it is the
   * merchant's choice: the dearest, the one added last (the upsell), the cheapest, or the line the cashier taps. Missing = cheapest.
   */
  | { kind: "bxgy"; buy: number; get: number; percentOff: number; freeRule: "cheapest" | "named"; namedProductId?: string; discountOn?: DiscountOn }
  /** Any `qty` from the pool for `priceCents`. Applies to a set only when that is cheaper than the set's normal prices. */
  | { kind: "pool"; qty: number; priceCents: Cents }
  /** Spend `thresholdCents` or more in one order (on the running total), get a percentage or an amount off. */
  | { kind: "spend"; thresholdCents: Cents; percent?: number; amountCents?: Cents }
  /**
   * Purchase-with-purchase: spending `thresholdCents` or more in one order on OTHER items unlocks the target items at `priceCents` each,
   * up to `maxPerOrder` of them. Below the threshold they ring at their normal price.
   */
  | { kind: "pwp"; thresholdCents: Cents; priceCents: Cents }
  /**
   * Bounce-back voucher: an order of `thresholdCents` or more (after promotions) earns a voucher of `voucherCents` when it is paid. The
   * voucher is never valid on the same visit: it starts `validAfterDays` days later (1 = the next day) and runs for `validDays` days.
   * At most `maxRedeem` of these vouchers can be used on one later transaction.
   */
  | { kind: "voucher"; thresholdCents: Cents; voucherCents: Cents; validAfterDays: number; validDays: number; maxRedeem?: number };

/** What an earned voucher will be, frozen on the order that earned it. */
export interface VoucherTerms {
  amountCents: Cents; validAfterDays: number; validDays: number; maxRedeem?: number;
  /** Who bears the voucher when it is used: the supplier's share in percent (100 = all of it), and the supplier's name. None: the merchant. */
  supplierPct?: number; funderName?: string;
}

export type PromoFunder = { kind: "merchant" } | { kind: "supplier"; name?: string } | { kind: "shared"; supplierPct: number; name?: string };

export interface Promotion {
  id: string;
  name: string;
  /** Internal code. */
  code?: string;
  mechanic: PromoMechanic;
  /** The qualifying items (the pool, for multi-buy). */
  target?: PromoTarget;
  /** Only for an order with a member attached. */
  memberOnly?: boolean;
  /** The most reward units (free or reduced units, or pool sets) one order can earn. */
  maxPerOrder?: number;
  /** Counted by the server across orders; the engine is told which promotions have run out. */
  maxPerCustomer?: number;
  maxTotal?: number;
  stackable: boolean;
  funder: PromoFunder;
  /** Mandatory. ms since the epoch. */
  startsAt: number;
  /** Missing = Ongoing. Excluded: the promotion runs up to, not including, this instant. */
  endsAt?: number;
  /** Days of the week it runs on (0 = Sunday). Missing or empty = every day. */
  days?: number[];
  /** Time of day it runs, minutes from midnight on the outlet's clock: from (included) to (excluded). */
  fromMin?: number;
  toMin?: number;
  status: "draft" | "active" | "disabled";
  /** Set by the server when the total redemption limit is reached: it no longer fires anywhere. Cleared when the limit is raised. */
  usedUp?: boolean;
  /** Set by the server: 1 when created, one more each time the promotion is changed. A till shows the version it holds, and an order keeps the version that was applied to it. */
  version?: number;
}

export type PromoStatus = "draft" | "disabled" | "scheduled" | "active" | "ongoing" | "expired" | "used_up";

/** What the back office shows: Scheduled before its start, Expired after its end, Ongoing when it has no end. */
export function promotionStatus(p: Pick<Promotion, "status" | "startsAt" | "endsAt" | "usedUp">, at: number): PromoStatus {
  if (p.status !== "active") return p.status;
  if (p.usedUp) return "used_up";
  if (at < p.startsAt) return "scheduled";
  if (p.endsAt !== undefined && at >= p.endsAt) return "expired";
  return p.endsAt === undefined ? "ongoing" : "active";
}

/** Whether it can fire at this instant: active, inside its dates, on one of its days, inside its hours. */
export function promotionRuns(p: Promotion, at: number, timeZone: string = DEFAULT_TIME_ZONE): boolean {
  const s = promotionStatus(p, at);
  if (s !== "active" && s !== "ongoing") return false;
  const needClock = (p.days && p.days.length > 0) || p.fromMin !== undefined || p.toMin !== undefined;
  if (!needClock) return true;
  const local = localParts(at, timeZone);
  if (p.days && p.days.length > 0 && !p.days.includes(local.day)) return false;
  const from = p.fromMin ?? 0, to = p.toMin ?? 1440;
  return from <= to ? local.minutes >= from && local.minutes < to : local.minutes >= from || local.minutes < to;
}

const whole = (n: unknown, lo: number, hi: number) => typeof n === "number" && Number.isInteger(n) && n >= lo && n <= hi;
const MAX_CENTS = 100_000_000;

/**
 * Every promotion is on one level, never a mix (TengSern, 12 Dec 2026). Bill level: the whole bill (a discount off the bill, a spend
 * threshold, a bounce-back voucher); it chooses no items. Item level: the items it names. Either may have an exclusion list: what is on it
 * is neither discounted nor counted towards a spend.
 */
export const promotionLevel = (m: PromoMechanic): "item" | "bill" => (m.kind === "spend" || m.kind === "voucher" || (m.kind === "discount" && m.scope === "bill") ? "bill" : "item");
const choosesItems = (t: PromoTarget | undefined) => !!(t?.productIds?.length || t?.categories?.length);

/** Why a promotion cannot be saved, in plain words. Empty = fine. */
export function validatePromotion(p: Promotion): string[] {
  // One saved before the levels were kept apart can still be switched off.
  const mixed = p.status !== "disabled" && !!p.mechanic && promotionLevel(p.mechanic) === "bill" && choosesItems(p.target);
  return [...(mixed ? ["This promotion is on the whole bill, so it cannot choose items. Clear the chosen items, or use an item-level promotion. (It can still have an exclusion list.)"] : []), ...ruleProblems(p)];
}

/** What stops a promotion from working at all. (One already running keeps running as it was saved, until it is next edited.) */
function ruleProblems(p: Promotion): string[] {
  const out: string[] = [];
  if (!p.name?.trim()) out.push("Give the promotion a name.");
  if (!Number.isFinite(p.startsAt)) out.push("A start date is required.");
  if (p.endsAt !== undefined && (!Number.isFinite(p.endsAt) || p.endsAt <= p.startsAt)) out.push("The end date must be after the start date. Leave it empty for an ongoing promotion.");
  if (p.days && p.days.some((d) => !whole(d, 0, 6))) out.push("Days of the week are 0 (Sunday) to 6 (Saturday).");
  for (const t of [p.fromMin, p.toMin]) if (t !== undefined && !whole(t, 0, 1440)) out.push("Times of day are minutes from midnight, 0 to 1440.");
  if (p.maxPerOrder !== undefined && !whole(p.maxPerOrder, 1, 9999)) out.push("The limit per order must be a whole number, 1 or more.");
  if (p.maxPerCustomer !== undefined && !whole(p.maxPerCustomer, 1, 999999)) out.push("The limit per customer must be a whole number, 1 or more.");
  if (p.maxTotal !== undefined && !whole(p.maxTotal, 1, 99999999)) out.push("The total limit must be a whole number, 1 or more.");
  if (p.funder?.kind === "shared" && !(typeof p.funder.supplierPct === "number" && p.funder.supplierPct > 0 && p.funder.supplierPct < 100)) out.push("For shared funding, state the supplier's share as a percentage between 0 and 100.");
  if (!p.funder || !["merchant", "supplier", "shared"].includes(p.funder.kind)) out.push("Say who funds the promotion: the merchant, the supplier, or shared.");
  const t = p.target;
  if (t?.categories?.some((c) => t.exceptCategories?.includes(c)) || t?.productIds?.some((c) => t.exceptProductIds?.includes(c))) out.push("The same item or category is both chosen and on the exclusion list. Keep it in one place.");
  const m = p.mechanic;
  const rate = (pct: unknown) => typeof pct === "number" && pct > 0 && pct <= 100;
  const money = (c: unknown, min = 1) => whole(c, min, MAX_CENTS);
  const oneOf = (pct: unknown, amt: unknown) => (pct !== undefined) !== (amt !== undefined) && (pct !== undefined ? rate(pct) : money(amt));
  switch (m?.kind) {
    case "discount":
      if (m.scope !== "item" && m.scope !== "bill") out.push("Choose item level or whole bill.");
      if (!oneOf(m.percent, m.amountCents)) out.push("Give either a percentage (up to 100) or an amount off.");
      break;
    case "reprice":
      if (!money(m.priceCents, 0)) out.push("Give the set price.");
      break;
    case "bxgy":
      if (!whole(m.buy, 1, 99) || !whole(m.get, 1, 99)) out.push("Buy and get quantities must be whole numbers, 1 or more.");
      if (!rate(m.percentOff)) out.push("The reward is a percentage off, up to 100 (100 = free).");
      if (m.freeRule !== "cheapest" && m.freeRule !== "named") out.push("Choose the free-unit rule: cheapest free, or a named free product.");
      if (m.freeRule === "named" && !m.namedProductId) out.push("Choose the product that is given free.");
      if (m.freeRule === "named" && m.percentOff !== 100) out.push("A named product is given free (100% off).");
      if (m.discountOn !== undefined && !DISCOUNT_ON.includes(m.discountOn)) out.push("Choose which item the discount lands on.");
      break;
    case "pool":
      if (!whole(m.qty, 2, 99)) out.push("A pool needs a quantity of 2 or more.");
      if (!money(m.priceCents, 0)) out.push("Give the price for the set.");
      break;
    case "spend":
      if (!money(m.thresholdCents)) out.push("Give the amount to spend.");
      if (!oneOf(m.percent, m.amountCents)) out.push("Give either a percentage (up to 100) or an amount off.");
      break;
    case "voucher":
      if (!money(m.thresholdCents)) out.push("Give the amount to spend.");
      if (!money(m.voucherCents)) out.push("Give the value of the voucher.");
      if (!whole(m.validAfterDays, 1, 365)) out.push("A voucher is never valid on the same visit: it starts 1 or more days later.");
      if (!whole(m.validDays, 1, 3650)) out.push("Say for how many days the voucher is valid.");
      if (m.maxRedeem !== undefined && !whole(m.maxRedeem, 1, 99)) out.push("The most vouchers per transaction must be a whole number, 1 or more.");
      break;
    case "pwp":
      if (!money(m.thresholdCents)) out.push("Give the amount to spend.");
      if (!money(m.priceCents, 0)) out.push("Give the special price.");
      if (!(p.target?.productIds?.length || p.target?.categories?.length)) out.push("Choose the items that are unlocked at the special price.");
      break;
    default:
      out.push("Choose what the promotion does.");
  }
  return out;
}

export interface PromoLine {
  /** Any stable key for the line (its line id). */
  key: string;
  productId: string;
  category?: string;
  unitCents: Cents;
  qty: number;
}

export interface PromoContext {
  at: number;
  timeZone?: string;
  /** A member is attached to the order. */
  member?: boolean;
  /** The normal price of a product here, for a named free product that is not in the basket. Missing = it is not sold here, so it is not given. */
  priceOf?: (productId: string) => Cents | undefined;
  /** Promotions that reached a redemption limit (counted by the server). */
  exhausted?: ReadonlySet<string>;
  /** "Cashier selects" promotions: the line the cashier chose to carry the discount, by promotion id. Without one it lands on the dearest item. */
  picks?: Readonly<Record<string, string>>;
}

export interface PromoApplied {
  promotionId: string;
  name: string;
  kind: PromoMechanic["kind"];
  /** What it took off lines already in the basket. Equals the sum of `lines`. */
  savingCents: Cents;
  /** The saving, allocated onto the lines it came from. */
  lines: Array<{ key: string; cents: Cents }>;
  /** Multi-buy and pools: every line of the qualifying set (the units bought and the units rewarded). A split bill keeps them on one check unless the merchant allows sharing. */
  set?: string[];
  /** "Cashier selects" (Addendum 1): the lines the cashier may put the discount on, and the one they chose, if they have. */
  choice?: { keys: string[]; picked?: string };
  /** A bounce-back voucher this order earns when it is paid (it takes nothing off this order). */
  voucher?: VoucherTerms;
  /** Named free products added at 0, with what they would have cost. */
  gifts?: Array<{ productId: string; qty: number; valueCents: Cents }>;
  /** Re-price: the lines ring at this unit price (the receipt shows the price, not a discount line). */
  repriceTo?: Cents;
  /** Who bears the saving (gifts included): the merchant's part and the supplier's part. */
  merchantCents: Cents;
  supplierCents: Cents;
}

export interface PromoResult {
  applied: PromoApplied[];
  /** Taken off the lines in the basket. */
  savingCents: Cents;
  /** The value of free products added at 0. */
  giftCents: Cents;
  /** Per line key: its saving, and what is left of it. */
  lines: Record<string, { savingCents: Cents; netCents: Cents }>;
  /** Items after promotions (free added products are 0, so they change nothing). */
  itemsCents: Cents;
  /** Promotions that qualified but did not apply because another way saved the customer more. */
  lost: Array<{ promotionId: string; name: string; savingCents: Cents }>;
  /** Purchase-with-purchase the basket has unlocked and not fully taken: what the cashier can offer. Nothing below the threshold. */
  offers: Array<{ promotionId: string; name: string; priceCents: Cents; left: number | null; productIds: string[]; categories: string[] }>;
}

/**
 * Share `total` across `weights` in whole cents: proportional, each share rounded, the remainder on the largest weight, no share above its
 * weight when `cap` is set. The shares sum exactly to `total` (or to the sum of the weights when that is less and `cap` is set).
 */
export function allocate(total: Cents, weights: readonly number[], cap = true): number[] {
  const sum = weights.reduce((n, w) => n + Math.max(0, w), 0);
  if (sum <= 0 || total <= 0) return weights.map(() => 0);
  const t = cap ? Math.min(total, sum) : total;
  const out = weights.map((w) => (w > 0 ? Math.round((t * w) / sum) : 0));
  let largest = 0;
  for (let i = 1; i < weights.length; i++) if (weights[i]! > weights[largest]!) largest = i;
  out[largest]! += t - out.reduce((n, v) => n + v, 0);
  if (cap) {
    // A rounding cent can push a share over its line: move the excess to lines with room.
    let excess = 0;
    for (let i = 0; i < out.length; i++) { const over = out[i]! - Math.max(0, weights[i]!); if (over > 0) { out[i]! -= over; excess += over; } if (out[i]! < 0) { excess += out[i]!; out[i] = 0; } }
    for (let i = 0; i < out.length && excess !== 0; i++) {
      const room = Math.max(0, weights[i]!) - out[i]!;
      const move = excess > 0 ? Math.min(room, excess) : Math.max(-out[i]!, excess);
      out[i]! += move; excess -= move;
    }
  }
  return out;
}

interface Unit { key: string; productId: string; value: number; used: boolean }
interface Work { lines: PromoLine[]; net: Map<string, number>; units: Unit[] }
type Fired = Omit<PromoApplied, "merchantCents" | "supplierCents">;

const leftOut = (t: PromoTarget | undefined, l: { productId: string; category?: string }) =>
  !!t?.exceptProductIds?.includes(l.productId) || (l.category !== undefined && !!t?.exceptCategories?.includes(l.category));
/** Whether a promotion covers an item. */
export const qualifies = (t: PromoTarget | undefined, l: { productId: string; category?: string }) => {
  if (leftOut(t, l)) return false;
  const ids = t?.productIds ?? [], cats = t?.categories ?? [];
  if (!ids.length && !cats.length) return true;
  return ids.includes(l.productId) || (l.category !== undefined && cats.includes(l.category));
};

const STEP: Record<string, number> = { bxgy: 1, pool: 1, "discount:item": 2, reprice: 2, spend: 3, pwp: 3, "discount:bill": 4 };
const stepOf = (p: Promotion) => STEP[p.mechanic.kind === "discount" ? `discount:${p.mechanic.scope}` : p.mechanic.kind] ?? 9;

const byKey = (shares: Array<{ key: string; cents: number }>) => {
  const m = new Map<string, number>();
  for (const s of shares) if (s.cents > 0) m.set(s.key, (m.get(s.key) ?? 0) + s.cents);
  return [...m].map(([key, cents]) => ({ key, cents }));
};

/** What one multi-buy promotion would do with the units not yet in another set. Nothing is changed; `take` marks the units it uses. */
function multiBuy(p: Promotion, w: Work, ctx: PromoContext): { fired: Fired; take: Unit[] } | null {
  const m = p.mechanic;
  const pool = w.units.filter((u) => !u.used && u.value > 0 && qualifies(p.target, { productId: u.productId, category: w.lines.find((l) => l.key === u.key)?.category }));
  const cap = p.maxPerOrder ?? Infinity;
  const base = { promotionId: p.id, name: p.name, kind: m.kind };
  if (m.kind === "pool") {
    const sorted = [...pool].sort((a, b) => b.value - a.value);
    const shares: Array<{ key: string; cents: number }> = [];
    const take: Unit[] = [];
    for (let i = 0, sets = 0; i + m.qty <= sorted.length && sets < cap; i += m.qty, sets++) {
      const set = sorted.slice(i, i + m.qty);
      const sum = set.reduce((n, u) => n + u.value, 0);
      if (sum <= m.priceCents) break; // sorted by price: no later set is dearer
      allocate(sum - m.priceCents, set.map((u) => u.value)).forEach((c, j) => shares.push({ key: set[j]!.key, cents: c }));
      take.push(...set);
    }
    const lines = byKey(shares);
    const saving = lines.reduce((n, s) => n + s.cents, 0);
    return saving > 0 ? { fired: { ...base, savingCents: saving, lines }, take } : null;
  }
  if (m.kind !== "bxgy") return null;
  const asc = [...pool].sort((a, b) => a.value - b.value);
  if (m.freeRule === "cheapest") {
    // Sets are made from the dearest units down, and the cheapest of EACH set is the reward. Adding an item can then never make the
    // bill worse (taking the cheapest units of the whole basket would let a few cheap extras replace dear free ones).
    // A percentage reward lands where the merchant chose (Addendum 1): the dearest of each set, the units added last, the cheapest, or
    // the line the cashier tapped (the dearest until they have).
    const desc = [...asc].reverse();
    const size = m.buy + m.get;
    const on = discountOnOf(m) ?? "cheapest";
    let rewarded: Unit[] = [], bought: Unit[] = [];
    let choice: Fired["choice"];
    for (let i = 0; i + size <= desc.length && rewarded.length < cap; i += size) {
      const set = desc.slice(i, i + size);
      const n = Math.min(m.get, cap - rewarded.length);
      const give = on === "cheapest" ? set.slice(m.buy).slice(-n) : set.slice(0, n);
      rewarded.push(...give);
      bought.push(...set.filter((u) => !give.includes(u)));
    }
    if (rewarded.length && (on === "added" || on === "cashier")) {
      const all = [...rewarded, ...bought];
      const pick = on === "cashier" ? ctx.picks?.[p.id] : undefined;
      const picked = pick !== undefined && pool.some((u) => u.key === pick) ? pick : undefined;
      // The preferred units first: the ones added last, or the cashier's line; then the dearest, as before.
      const first = on === "added" ? [...pool].sort((x, y) => w.units.indexOf(y) - w.units.indexOf(x)) : picked ? pool.filter((u) => u.key === picked) : [];
      const want = [...first, ...all.filter((u) => !first.includes(u))].slice(0, rewarded.length);
      // The set keeps its size: the units paid in full are the dearest of the rest.
      const rest = [...pool].filter((u) => !want.includes(u)).sort((x, y) => y.value - x.value).slice(0, bought.length);
      rewarded = want; bought = rest;
      if (on === "cashier") choice = { keys: [...new Set(pool.map((u) => u.key))], ...(picked ? { picked } : {}) };
    }
    if (!rewarded.length) return null;
    const lines = byKey(rewarded.map((u) => ({ key: u.key, cents: Math.round((u.value * m.percentOff) / 100) })));
    const saving = lines.reduce((n, s) => n + s.cents, 0);
    return saving > 0 ? { fired: { ...base, savingCents: saving, lines, ...(choice ? { choice } : {}) }, take: [...rewarded, ...bought] } : null;
  }
  // Named free product: one already in the basket becomes free; otherwise it is added at 0.
  const named = m.namedProductId!;
  const have = w.units.filter((u) => !u.used && u.value > 0 && u.productId === named).sort((a, b) => a.value - b.value);
  const price = have[0]?.value ?? ctx.priceOf?.(named);
  if (price === undefined) return null;
  for (let g = Math.min(Math.floor(pool.length / m.buy) * m.get, cap); g >= 1; g--) {
    const sets = Math.ceil(g / m.get);
    // A unit made free does not also count as bought. Make as many of the customer's own named units free as leaves enough paid units;
    // the rest of the gifts are added at 0.
    for (let e = Math.min(g, have.length); e >= 0; e--) {
      const fromBasket = have.slice(0, e);
      const buyers = pool.filter((u) => !fromBasket.includes(u));
      if (buyers.length < sets * m.buy) continue;
      const lines = byKey(fromBasket.map((u) => ({ key: u.key, cents: u.value })));
      const added = g - e;
      const bought = [...buyers].sort((a, b) => b.value - a.value).slice(0, sets * m.buy);
      return {
        fired: { ...base, savingCents: lines.reduce((n, s) => n + s.cents, 0), lines, ...(added > 0 ? { gifts: [{ productId: named, qty: added, valueCents: added * price }] } : {}) },
        take: [...fromBasket, ...bought],
      };
    }
  }
  return null;
}

const worth = (f: Fired) => f.savingCents + (f.gifts ?? []).reduce((n, g) => n + g.valueCents, 0);

/** Run a set of promotions that may apply together through the fixed order. */
function run(promos: readonly Promotion[], lines: readonly PromoLine[], ctx: PromoContext): Fired[] {
  const live = lines.filter((l) => l.qty > 0 && l.unitCents >= 0);
  const w: Work = {
    lines: [...live],
    net: new Map(live.map((l) => [l.key, l.unitCents * l.qty])),
    units: live.flatMap((l) => Array.from({ length: l.qty }, () => ({ key: l.key, productId: l.productId, value: l.unitCents, used: false }))),
  };
  const out: Fired[] = [];
  const apply = (f: Fired) => {
    for (const s of f.lines) w.net.set(s.key, Math.max(0, (w.net.get(s.key) ?? 0) - s.cents));
    out.push(f);
  };
  const ordered = [...promos].sort((a, b) => stepOf(a) - stepOf(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  // Step 1: multi-buy and pools. A unit belongs to one set only; the promotion that saves most takes its units first.
  const multi = ordered.filter((p) => stepOf(p) === 1);
  for (let left = [...multi]; left.length; ) {
    let best: { p: Promotion; r: NonNullable<ReturnType<typeof multiBuy>> } | null = null;
    for (const p of left) {
      const r = multiBuy(p, w, ctx);
      if (r && (!best || worth(r.fired) > worth(best.r.fired))) best = { p, r };
    }
    if (!best) break;
    for (const u of best.r.take) u.used = true;
    apply({ ...best.r.fired, set: [...new Set(best.r.take.map((u) => u.key))] });
    left = left.filter((p) => p !== best!.p);
  }

  for (const p of ordered.filter((x) => stepOf(x) > 1)) {
    const m = p.mechanic;
    const base = { promotionId: p.id, name: p.name, kind: m.kind };
    const mine = w.lines.filter((l) => qualifies(p.target, l) && (w.net.get(l.key) ?? 0) > 0);
    if (!mine.length) continue;
    if (m.kind === "pwp") {
      // The spend is counted on everything else in the order, as it stands at this step; the unlocked items never count towards it.
      const spent = w.lines.filter((l) => !qualifies(p.target, l) && !leftOut(p.target, l)).reduce((n, l) => n + (w.net.get(l.key) ?? 0), 0);
      if (spent < m.thresholdCents) continue;
      let left = p.maxPerOrder ?? Infinity;
      const alloc: Array<{ key: string; cents: number }> = [];
      for (const l of mine) {
        const n = Math.min(l.qty, left);
        if (n <= 0) break;
        const cents = Math.max(0, Math.round((w.net.get(l.key)! * n) / l.qty) - m.priceCents * n);
        if (cents > 0) { alloc.push({ key: l.key, cents }); left -= n; }
      }
      const saving = alloc.reduce((n, s) => n + s.cents, 0);
      if (saving > 0) apply({ ...base, savingCents: saving, lines: alloc, repriceTo: m.priceCents });
      continue;
    }
    const nets = mine.map((l) => w.net.get(l.key)!);
    const running = nets.reduce((n, v) => n + v, 0);
    let shares: number[] = [];
    if (m.kind === "reprice") {
      shares = mine.map((l, i) => Math.max(0, nets[i]! - m.priceCents * l.qty));
    } else if (m.kind === "discount" && m.scope === "item") {
      shares = mine.map((l, i) => Math.min(nets[i]!, m.percent !== undefined ? Math.round((nets[i]! * m.percent) / 100) : (m.amountCents ?? 0) * l.qty));
    } else if (m.kind === "spend" || (m.kind === "discount" && m.scope === "bill")) {
      if (m.kind === "spend" && running < m.thresholdCents) continue;
      const off = m.percent !== undefined ? Math.round((running * m.percent) / 100) : (m.amountCents ?? 0);
      shares = allocate(off, nets);
    }
    const alloc = mine.map((l, i) => ({ key: l.key, cents: shares[i] ?? 0 })).filter((s) => s.cents > 0);
    const saving = alloc.reduce((n, s) => n + s.cents, 0);
    if (saving > 0) apply({ ...base, savingCents: saving, lines: alloc, ...(m.kind === "reprice" ? { repriceTo: m.priceCents } : {}) });
  }
  return out;
}

/** Which promotions fire on a basket, what each takes off which line, and what is left. */
export function evaluatePromotions(lines: readonly PromoLine[], promotions: readonly Promotion[], ctx: PromoContext): PromoResult {
  const can = promotions.filter((p) => promotionRuns(p, ctx.at, ctx.timeZone) && (!p.memberOnly || ctx.member) && !ctx.exhausted?.has(p.id) && ruleProblems(p).length === 0);
  const total = (fs: Fired[]) => fs.reduce((n, f) => n + worth(f), 0);
  // The stackable set together, against each non-stackable promotion alone: the larger saving applies (Ruling 2). On a tie the stackable set stays.
  // A voucher promotion takes nothing off this order, so it never competes with the discounts: it is judged afterwards.
  const earners = can.filter((p) => p.mechanic.kind === "voucher");
  const discounts = can.filter((p) => p.mechanic.kind !== "voucher");
  let best = run(discounts.filter((p) => p.stackable), lines, ctx);
  const tried: Fired[][] = [best];
  for (const p of discounts.filter((x) => !x.stackable).sort((a, b) => (a.id < b.id ? -1 : 1))) {
    const alone = run([p], lines, ctx);
    tried.push(alone);
    if (total(alone) > total(best)) best = alone;
  }
  const lost = tried.filter((t) => t !== best).flat().filter((f) => worth(f) > 0).map((f) => ({ promotionId: f.promotionId, name: f.name, savingCents: worth(f) }));
  const funderOf = new Map(promotions.map((p) => [p.id, p.funder]));
  const applied: PromoApplied[] = best.map((f) => {
    const fund = funderOf.get(f.promotionId) ?? { kind: "merchant" as const };
    const all = worth(f);
    const supplierCents = fund.kind === "supplier" ? all : fund.kind === "shared" ? Math.round((all * fund.supplierPct) / 100) : 0;
    return { ...f, merchantCents: all - supplierCents, supplierCents };
  });
  const out: PromoResult["lines"] = {};
  for (const l of lines) if (l.qty > 0) out[l.key] = { savingCents: 0, netCents: l.unitCents * l.qty };
  for (const a of applied) for (const s of a.lines) { const o = out[s.key]; if (o) { o.savingCents += s.cents; o.netCents -= s.cents; } }
  const savingCents = applied.reduce((n, a) => n + a.savingCents, 0);
  // Bounce-back vouchers: the qualifying spend is what is left of the qualifying items after every promotion on this order.
  for (const p of earners) {
    const m = p.mechanic;
    if (m.kind !== "voucher") continue;
    const spent = lines.filter((l) => l.qty > 0 && qualifies(p.target, l)).reduce((n, l) => n + (out[l.key]?.netCents ?? 0), 0);
    if (spent >= m.thresholdCents) applied.push({ promotionId: p.id, name: p.name, kind: "voucher", savingCents: 0, lines: [], voucher: { amountCents: m.voucherCents, validAfterDays: m.validAfterDays, validDays: m.validDays, ...(m.maxRedeem ? { maxRedeem: m.maxRedeem } : {}), ...(p.funder.kind === "supplier" ? { supplierPct: 100 } : p.funder.kind === "shared" ? { supplierPct: p.funder.supplierPct } : {}), ...(p.funder.kind !== "merchant" && p.funder.name?.trim() ? { funderName: p.funder.name.trim() } : {}) }, merchantCents: 0, supplierCents: 0 });
  }
  return {
    applied,
    savingCents,
    giftCents: applied.reduce((n, a) => n + (a.gifts ?? []).reduce((k, g) => k + g.valueCents, 0), 0),
    lines: out,
    itemsCents: Object.values(out).reduce((n, o) => n + o.netCents, 0),
    lost,
    offers: can.flatMap((p) => {
      if (p.mechanic.kind !== "pwp" || (!p.stackable && best.length > 0 && !best.some((f) => f.promotionId === p.id))) return [];
      const live = lines.filter((l) => l.qty > 0);
      const spent = live.filter((l) => !qualifies(p.target, l) && !leftOut(p.target, l)).reduce((n, l) => n + (out[l.key]?.netCents ?? 0), 0);
      const taken = live.filter((l) => qualifies(p.target, l)).reduce((n, l) => n + l.qty, 0);
      const left = p.maxPerOrder === undefined ? null : Math.max(0, p.maxPerOrder - taken);
      return spent >= p.mechanic.thresholdCents && left !== 0 ? [{ promotionId: p.id, name: p.name, priceCents: p.mechanic.priceCents, left, productIds: p.target?.productIds ?? [], categories: p.target?.categories ?? [] }] : [];
    }),
  };
}

/** One promotion as it is frozen on an order (events.ts OrderPromo), from the engine's result. */
export function toOrderPromos(r: PromoResult, promotions: readonly Promotion[]): Array<{ promotionId: string; name: string; kind: string; savingCents: Cents; lines: Array<{ lineId: string; cents: Cents }>; setLineIds?: string[]; pickedLineId?: string; giftCents?: Cents; repriceTo?: Cents; voucher?: VoucherTerms; merchantCents: Cents; supplierCents: Cents; funderName?: string; version?: number }> {
  return r.applied.map((a) => {
    const def = promotions.find((p) => p.id === a.promotionId);
    const f = def?.funder;
    const gift = (a.gifts ?? []).reduce((n, g) => n + g.valueCents, 0);
    const name = f && f.kind !== "merchant" ? f.name?.trim() : undefined;
    return { promotionId: a.promotionId, name: a.name, kind: a.kind, savingCents: a.savingCents, lines: a.lines.map((l) => ({ lineId: l.key, cents: l.cents })), ...(a.set?.length ? { setLineIds: a.set } : {}), ...(a.choice?.picked ? { pickedLineId: a.choice.picked } : {}), ...(gift ? { giftCents: gift } : {}), ...(a.repriceTo !== undefined ? { repriceTo: a.repriceTo } : {}), ...(a.voucher ? { voucher: a.voucher } : {}), merchantCents: a.merchantCents, supplierCents: a.supplierCents, ...(name ? { funderName: name } : {}), ...(def?.version ? { version: def.version } : {}) };
  });
}

/**
 * The promotions for a basket of order or bag lines. A free product a promotion added (`promoGift`) is left out of the basket, so it never
 * earns anything itself; `gifts` says which free products the basket should now carry. A line's take-away containers are product lines too,
 * with their own product, category and price, so each promotion's own conditions decide about them (keys: packaging.ts `packLineKey`).
 */
export function promotionsForBasket(
  lines: ReadonlyArray<PackedLine & { lineId: string; productId: string; unitCents: Cents; promoGift?: string }>,
  promotions: readonly Promotion[] | undefined,
  categoryOf: (productId: string) => string | undefined,
  ctx: PromoContext,
): PromoResult & { gifts: Array<{ promotionId: string; productId: string; qty: number }> } {
  const basket = productLines(lines.filter((l) => !l.promoGift && l.qty > 0)).map((l) => ({ key: l.lineId, productId: l.productId, category: categoryOf(l.productId), unitCents: l.unitCents, qty: l.qty }));
  const r = evaluatePromotions(basket, promotions ?? [], ctx);
  return { ...r, gifts: r.applied.flatMap((a) => (a.gifts ?? []).map((g) => ({ promotionId: a.promotionId, productId: g.productId, qty: g.qty }))) };
}

/** Order promotions whose line keys follow the lines to their order ids (a bag or quote that became an order). */
export const rekeyPromos = <P extends { lines: Array<{ lineId: string; cents: Cents }>; setLineIds?: string[]; pickedLineId?: string }>(promos: readonly P[], idOf: (lineId: string) => string | undefined): P[] =>
  promos.map((p) => ({ ...p, lines: p.lines.map((s) => ({ lineId: rekeyLine(s.lineId, idOf), cents: s.cents })), ...(p.setLineIds ? { setLineIds: p.setLineIds.map((k) => rekeyLine(k, idOf)) } : {}), ...(p.pickedLineId ? { pickedLineId: rekeyLine(p.pickedLineId, idOf) } : {}) }));

/** A promotion from untrusted input, with only the fields the engine knows. Null when it has no usable shape; `validatePromotion` then says what is wrong with the rest. */
export function cleanPromotion(x: unknown): Promotion | null {
  if (!x || typeof x !== "object") return null;
  const b = x as Record<string, unknown>;
  const m = b.mechanic as Record<string, unknown> | undefined;
  if (typeof b.id !== "string" || !m || typeof m !== "object") return null;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
  const strs = (v: unknown) => (Array.isArray(v) ? [...new Set(v.filter((s): s is string => typeof s === "string" && !!s.trim()).map((s) => s.trim()))].slice(0, 500) : []);
  const opt = <K extends string>(k: K, v: number | undefined) => (v !== undefined ? ({ [k]: v } as Record<K, number>) : ({} as Record<K, number>));
  let mechanic: PromoMechanic;
  switch (m.kind) {
    case "discount": mechanic = { kind: "discount", scope: m.scope === "bill" ? "bill" : "item", ...opt("percent", num(m.percent)), ...opt("amountCents", num(m.amountCents)) }; break;
    case "reprice": mechanic = { kind: "reprice", priceCents: num(m.priceCents) ?? -1 }; break;
    case "bxgy": mechanic = { kind: "bxgy", buy: num(m.buy) ?? 0, get: num(m.get) ?? 0, percentOff: num(m.percentOff) ?? 100, freeRule: m.freeRule === "named" ? "named" : "cheapest", ...(m.freeRule === "named" && typeof m.namedProductId === "string" ? { namedProductId: m.namedProductId } : {}), ...(m.freeRule !== "named" && DISCOUNT_ON.includes(m.discountOn as DiscountOn) ? { discountOn: m.discountOn as DiscountOn } : {}) }; break;
    case "pool": mechanic = { kind: "pool", qty: num(m.qty) ?? 0, priceCents: num(m.priceCents) ?? -1 }; break;
    case "voucher": mechanic = { kind: "voucher", thresholdCents: num(m.thresholdCents) ?? 0, voucherCents: num(m.voucherCents) ?? 0, validAfterDays: num(m.validAfterDays) ?? 1, validDays: num(m.validDays) ?? 14, ...opt("maxRedeem", num(m.maxRedeem)) }; break;
    case "pwp": mechanic = { kind: "pwp", thresholdCents: num(m.thresholdCents) ?? 0, priceCents: num(m.priceCents) ?? -1 }; break;
    case "spend": mechanic = { kind: "spend", thresholdCents: num(m.thresholdCents) ?? 0, ...opt("percent", num(m.percent)), ...opt("amountCents", num(m.amountCents)) }; break;
    default: return null;
  }
  const t = (b.target ?? {}) as Record<string, unknown>;
  const target = Object.fromEntries((["productIds", "categories", "exceptProductIds", "exceptCategories"] as const).flatMap((k) => { const v = strs(t[k]); return v.length ? [[k, v]] : []; })) as PromoTarget;
  const f = (b.funder ?? {}) as Record<string, unknown>;
  const fname = typeof f.name === "string" && f.name.trim() ? { name: f.name.trim().slice(0, 80) } : {};
  const funder: PromoFunder = f.kind === "supplier" ? { kind: "supplier", ...fname } : f.kind === "shared" ? { kind: "shared", supplierPct: num(f.supplierPct) ?? 0, ...fname } : { kind: "merchant" };
  const days = Array.isArray(b.days) ? [...new Set(b.days.filter((d): d is number => typeof d === "number"))].sort() : [];
  return {
    id: b.id,
    name: String(b.name ?? "").trim().slice(0, 80),
    ...(typeof b.code === "string" && b.code.trim() ? { code: b.code.trim().slice(0, 40) } : {}),
    mechanic,
    ...(Object.keys(target).length ? { target } : {}),
    ...(b.memberOnly === true ? { memberOnly: true } : {}),
    ...opt("maxPerOrder", num(b.maxPerOrder)), ...opt("maxPerCustomer", num(b.maxPerCustomer)), ...opt("maxTotal", num(b.maxTotal)),
    stackable: b.stackable !== false,
    funder,
    startsAt: num(b.startsAt) ?? NaN,
    ...opt("endsAt", num(b.endsAt)),
    ...(days.length ? { days } : {}),
    ...opt("fromMin", num(b.fromMin)), ...opt("toMin", num(b.toMin)),
    status: b.status === "active" || b.status === "disabled" ? b.status : "draft",
    ...(b.usedUp === true ? { usedUp: true } : {}),
  };
}

/** The real examples the setup opens from (handbook 4.2). */
export const PROMO_EXAMPLES: ReadonlyArray<{ id: string; title: string; hint: string; mechanic: PromoMechanic; days?: number[]; fromMin?: number; toMin?: number }> = [
  { id: "b2g1", title: "Buy 2 Get 1 Free on drinks", hint: "Buy X Get Y", mechanic: { kind: "bxgy", buy: 2, get: 1, percentOff: 100, freeRule: "cheapest" } },
  { id: "pool", title: "Any 3 for $10", hint: "Mix and match", mechanic: { kind: "pool", qty: 3, priceCents: 1000 } },
  { id: "happy", title: "3 to 7 pm, 20% off", hint: "Scheduled discount", mechanic: { kind: "discount", scope: "item", percent: 20 }, fromMin: 900, toMin: 1140 },
  { id: "spend", title: "Spend $50, get $5 off", hint: "Spend threshold", mechanic: { kind: "spend", thresholdCents: 5000, amountCents: 500 } },
  { id: "bill", title: "10% off the whole bill on Tuesdays", hint: "Bill discount", mechanic: { kind: "discount", scope: "bill", percent: 10 }, days: [2] },
  { id: "voucher", title: "Spend $50, get a $5 voucher for next visit", hint: "Bounce-back voucher", mechanic: { kind: "voucher", thresholdCents: 5000, voucherCents: 500, validAfterDays: 1, validDays: 14, maxRedeem: 2 } },
  { id: "pwp", title: "Spend $25, get a Storage Box for $9.90", hint: "Purchase with purchase", mechanic: { kind: "pwp", thresholdCents: 2500, priceCents: 990 } },
  { id: "price", title: "Nasi Lemak at $6 this week", hint: "Set price", mechanic: { kind: "reprice", priceCents: 600 } },
];

/**
 * The merchant describes a promotion in their own words; this suggests the mechanism that fits, with the numbers it could read. A
 * suggestion only: the merchant confirms every choice in the guided steps. Null when nothing fits.
 */
/**
 * The items a description points at (handbook S4: "buy 2 drinks get 1 free" proposes the drinks pool): the menu's categories whose name
 * shares a word with the description (drink and beverage count as the same word), and products named in full. Proposed only; the merchant
 * confirms them. What follows "except" or "excluding" is proposed for the exclusion list instead ("10% off the whole bill except packaging").
 */
export function proposeTarget(text: string, menu: ReadonlyArray<{ id: string; name: string; category?: string }>): { target: PromoTarget; names: string[]; exceptNames?: string[] } | null {
  const cut = /\b(?:except(?:\s+for)?|excluding|excludes?|but\s+not|not\s+including)\b/i.exec(text);
  if (cut) {
    const on = proposeTarget(text.slice(0, cut.index), menu), out = proposeTarget(text.slice(cut.index + cut[0].length), menu);
    if (!out) return on;
    const { productIds, categories } = out.target;
    return { target: { ...on?.target, ...(productIds ? { exceptProductIds: productIds } : {}), ...(categories ? { exceptCategories: categories } : {}) }, names: on?.names ?? [], exceptNames: out.names };
  }
  const SAME: Record<string, string> = { beverage: "drink", bev: "drink", snack: "snack", dessert: "dessert", sweet: "dessert" };
  const SKIP = new Set(["buy", "get", "free", "off", "for", "the", "and", "any", "half", "price", "spend", "from", "with", "bill", "whole", "each", "every", "percent", "all", "item", "items", "order", "one", "two", "three", "day", "pm", "am"]);
  const stem = (w: string) => { const s = w.length > 3 && w.endsWith("s") ? w.slice(0, -1) : w; return SAME[s] ?? s; };
  const words = (s: string) => s.toLowerCase().split(/[^a-z\u00c0-\uffff]+/).filter((w) => w.length > 2 && !SKIP.has(w)).map(stem);
  const said = new Set(words(text));
  const low = text.toLowerCase();
  const productIds = menu.filter((p) => p.name.trim().length > 2 && low.includes(p.name.trim().toLowerCase())).map((p) => p.id);
  const categories = [...new Set(menu.map((p) => p.category).filter((c): c is string => !!c))].filter((c) => words(c).some((w) => said.has(w)));
  if (!productIds.length && !categories.length) return null;
  // A product named outright is more exact than its category.
  const target: PromoTarget = productIds.length ? { productIds } : { categories };
  return { target, names: productIds.length ? menu.filter((p) => productIds.includes(p.id)).map((p) => p.name) : categories };
}

export function recommendMechanic(text: string): { mechanic: PromoMechanic; why: string } | null {
  const t = text.toLowerCase().replace(/[,]/g, "");
  const money = (s: string | undefined) => (s ? Math.round(Number(s) * 100) : undefined);
  const pct = /(\d{1,3})\s*(%|percent)/.exec(t)?.[1];
  let m: RegExpExecArray | null;
  // "Second item half price", "2nd one 30% off": buy 1, get 1 at a percentage off, on the dearer item unless the merchant says otherwise (Addendum 1).
  if (/\b(second|2nd)\b/.test(t) && (/half/.test(t) || pct) && !/buy\s+\d+/.test(t)) {
    return { mechanic: { kind: "bxgy", buy: 1, get: 1, percentOff: /half/.test(t) ? 50 : Number(pct), freeRule: "cheapest", discountOn: "dearest" }, why: "You described a second item at a lower price: that is Buy 1 Get 1 at a percentage off. Next you choose which item the discount lands on." };
  }
  if ((m = /buy\s+(\d+).*?get\s+(\d+)/.exec(t)) || (m = /buy\s+(\d+).*?(free|half)/.exec(t))) {
    const get = /^\d+$/.test(m[2] ?? "") ? Number(m[2]) : 1;
    const half = /half|50\s*%/.test(t);
    return { mechanic: { kind: "bxgy", buy: Number(m[1]), get, percentOff: half ? 50 : pct && !/free/.test(t) ? Number(pct) : 100, freeRule: "cheapest", ...(half || (pct && !/free/.test(t)) ? { discountOn: "dearest" as const } : {}) }, why: "You described buying some to get more free or cheaper: that is Buy X Get Y." };
  }
  if ((m = /(?:any\s+)?(\d+)\s+(?:\w+\s+){0,3}?for\s+\$?\s*(\d+(?:\.\d{1,2})?)/.exec(t))) return { mechanic: { kind: "pool", qty: Number(m[1]), priceCents: money(m[2])! }, why: "You described a number of items for one price: that is a mix-and-match pool." };
  if ((m = /spend\s+\$?\s*(\d+(?:\.\d{1,2})?)/.exec(t))) {
    const off = /(?:get|save|less)?\s*\$\s*(\d+(?:\.\d{1,2})?)\s*(?:off|discount)/.exec(t.slice(m.index + m[0].length))?.[1];
    return { mechanic: { kind: "spend", thresholdCents: money(m[1])!, ...(pct ? { percent: Number(pct) } : { amountCents: money(off) ?? 500 }) }, why: "You described a reward for spending an amount in one order: that is a spend threshold." };
  }
  if (pct) return { mechanic: { kind: "discount", scope: /bill|everything|storewide|total|whole/.test(t) ? "bill" : "item", percent: Number(pct) }, why: "You described a percentage off: that is a discount." };
  if ((m = /\$\s*(\d+(?:\.\d{1,2})?)\s*off/.exec(t))) return { mechanic: { kind: "discount", scope: /each|every|per/.test(t) ? "item" : "bill", amountCents: money(m[1])! }, why: "You described an amount off: that is a discount." };
  if ((m = /(?:at|for|to)\s+\$\s*(\d+(?:\.\d{1,2})?)/.exec(t))) return { mechanic: { kind: "reprice", priceCents: money(m[1])! }, why: "You described an item at a set price: that is a re-price." };
  return null;
}

/** One redemption: a promotion on one order, with who bears it. Every row traces to a transaction and a funder (handbook test J3). */
export interface PromoSettlementRow { orderId: string; billNo?: string; at: number; outletId: string; promotionId: string; name: string; funder: string; discountCents: Cents; merchantCents: Cents; supplierCents: Cents }
export interface PromoSettlement {
  rows: PromoSettlementRow[];
  totalCents: Cents;
  merchantCents: Cents;
  supplierCents: Cents;
  byPromotion: Array<{ promotionId: string; name: string; redemptions: number; discountCents: Cents; merchantCents: Cents; supplierCents: Cents }>;
  /** What each funder bears: "Merchant", and each supplier by name. A shared promotion appears under both. */
  byFunder: Array<{ funder: string; cents: Cents }>;
  byOutlet: Array<{ outletId: string; redemptions: number; discountCents: Cents }>;
}

/**
 * The discount report and funder settlement, from what is frozen on each order. A cancelled or voided order counts for nothing. The
 * discount given is the saving on the lines plus the value of free products added; the three views sum to the same total.
 */
export function promoSettlement(orders: ReadonlyArray<{ orderId: string; openedAt: number; queueNumber?: string; stage?: string; voided?: unknown; promos?: ReadonlyArray<{ promotionId: string; name: string; savingCents: Cents; giftCents?: Cents; merchantCents: Cents; supplierCents: Cents; funderName?: string }>; vouchersRedeemed?: ReadonlyArray<{ code: string; amountCents: Cents; promotionId?: string; name?: string; supplierCents?: Cents; funderName?: string }> }>, outletOf: (orderId: string) => string): PromoSettlement {
  const rows: PromoSettlementRow[] = [];
  for (const o of orders) {
    if (o.stage === "cancelled" || o.voided) continue;
    for (const p of o.promos ?? []) {
      const discountCents = p.savingCents + (p.giftCents ?? 0);
      if (discountCents <= 0) continue;
      rows.push({ orderId: o.orderId, ...(o.queueNumber ? { billNo: o.queueNumber } : {}), at: o.openedAt, outletId: outletOf(o.orderId), promotionId: p.promotionId, name: p.name, funder: p.supplierCents > 0 ? (p.funderName ?? "Supplier") : "Merchant", discountCents, merchantCents: p.merchantCents, supplierCents: p.supplierCents });
    }
  }
  // A voucher costs something on the order it is USED on (the order that earned it gave nothing away). It is borne as its promotion says.
  for (const o of orders) {
    if (o.stage === "cancelled" || o.voided) continue;
    for (const v of o.vouchersRedeemed ?? []) rows.push({ orderId: o.orderId, ...(o.queueNumber ? { billNo: o.queueNumber } : {}), at: o.openedAt, outletId: outletOf(o.orderId), promotionId: v.promotionId ? `voucher:${v.promotionId}` : "voucher-redeemed", name: v.name ? `${v.name}: voucher redeemed (${v.code})` : `Voucher redeemed (${v.code})`, funder: (v.supplierCents ?? 0) > 0 ? (v.funderName ?? "Supplier") : "Merchant", discountCents: v.amountCents, merchantCents: v.amountCents - Math.min(v.amountCents, v.supplierCents ?? 0), supplierCents: Math.min(v.amountCents, v.supplierCents ?? 0) });
  }
  const sum = <T,>(xs: T[], f: (x: T) => number) => xs.reduce((n, x) => n + f(x), 0);
  const group = <K extends string>(key: (r: PromoSettlementRow) => K) => { const m = new Map<K, PromoSettlementRow[]>(); for (const r of rows) m.set(key(r), [...(m.get(key(r)) ?? []), r]); return [...m]; };
  const funders = new Map<string, number>();
  for (const r of rows) {
    if (r.merchantCents) funders.set("Merchant", (funders.get("Merchant") ?? 0) + r.merchantCents);
    if (r.supplierCents) funders.set(r.funder, (funders.get(r.funder) ?? 0) + r.supplierCents);
  }
  return {
    rows,
    totalCents: sum(rows, (r) => r.discountCents),
    merchantCents: sum(rows, (r) => r.merchantCents),
    supplierCents: sum(rows, (r) => r.supplierCents),
    byPromotion: group((r) => r.promotionId).map(([promotionId, rs]) => ({ promotionId, name: promotionId === "voucher-redeemed" ? "Vouchers redeemed" : promotionId.startsWith("voucher:") ? `${rs[rs.length - 1]!.name.split(": voucher redeemed")[0]}: vouchers redeemed` : rs[rs.length - 1]!.name, redemptions: rs.length, discountCents: sum(rs, (r) => r.discountCents), merchantCents: sum(rs, (r) => r.merchantCents), supplierCents: sum(rs, (r) => r.supplierCents) })).sort((a, b) => b.discountCents - a.discountCents),
    byFunder: [...funders].map(([funder, cents]) => ({ funder, cents })).sort((a, b) => b.cents - a.cents),
    byOutlet: group((r) => r.outletId).map(([outletId, rs]) => ({ outletId, redemptions: rs.length, discountCents: sum(rs, (r) => r.discountCents) })).sort((a, b) => b.discountCents - a.discountCents),
  };
}

/**
 * When a voucher earned by an order paid at `paidAt` can be used: from the start of the day `validAfterDays` days later (never the same
 * visit) for `validDays` whole days, on the outlet's own calendar. `validTo` is excluded.
 */
export function voucherWindow(paidAt: number, terms: Pick<VoucherTerms, "validAfterDays" | "validDays">, timeZone: string = DEFAULT_TIME_ZONE): { validFrom: number; validTo: number } {
  const d = localParts(paidAt, timeZone);
  const validFrom = zonedToEpoch(d.y, d.m, d.d + Math.max(1, terms.validAfterDays), 0, timeZone);
  const f = localParts(validFrom, timeZone);
  return { validFrom, validTo: zonedToEpoch(f.y, f.m, f.d + Math.max(1, terms.validDays), 0, timeZone) };
}

// ---- vouchers a till can judge by itself (handbook section 10: the voucher cases must also pass offline after a sync) ----

/** A voucher as a till knows it from its last sync (or because it issued it itself while offline). */
export interface KnownVoucher { code: string; promotionId: string; name?: string; amountCents: Cents; validFrom: number; validTo: number; maxRedeem?: number; status: "issued" | "used" | "voided"; usedOrderId?: string; supplierPct?: number; funderName?: string }
export type VoucherReason = "unknown" | "voided" | "used" | "not_valid_yet" | "expired" | "limit";
export const VOUCHER_MESSAGES: Record<VoucherReason, string> = {
  unknown: "No voucher has that code.",
  voided: "This voucher was voided: the bill that earned it was refunded.",
  used: "This voucher has already been used.",
  not_valid_yet: "This voucher is not valid yet.",
  expired: "This voucher has expired.",
  limit: "No more of these vouchers can be used on one transaction.",
};
export const normVoucherCode = (raw: unknown) => String(raw ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 24);
/** No 0/O or 1/I: easy to read off a receipt and to type. */
const VOUCHER_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
/** A new voucher code: V and nine characters. `random` gives whole numbers below its argument (a cryptographic source where there is one). */
export const newVoucherCode = (random: (below: number) => number): string => `V${Array.from({ length: 9 }, () => VOUCHER_ALPHABET[random(VOUCHER_ALPHABET.length)]).join("")}`;

/** The same judgement the server makes (vouchers.ts), over the vouchers a till holds: can this one go on a transaction that carries `have`? */
export function judgeKnownVoucher(known: readonly KnownVoucher[], raw: unknown, ctx: { now: number; have?: readonly string[]; orderId?: string }): { ok: true; voucher: KnownVoucher; supplierCents: number } | { ok: false; reason: VoucherReason; validFrom?: number } {
  const code = normVoucherCode(raw);
  const v = code ? known.find((x) => x.code === code) : undefined;
  if (!v) return { ok: false, reason: "unknown" };
  if (v.status === "voided") return { ok: false, reason: "voided" };
  if (v.status === "used" && (!ctx.orderId || v.usedOrderId !== ctx.orderId)) return { ok: false, reason: "used" };
  if (ctx.now < v.validFrom) return { ok: false, reason: "not_valid_yet", validFrom: v.validFrom };
  if (ctx.now >= v.validTo) return { ok: false, reason: "expired" };
  const others = [...new Set((ctx.have ?? []).map(normVoucherCode).filter((c) => c && c !== code))];
  if (v.maxRedeem && others.filter((c) => known.find((x) => x.code === c)?.promotionId === v.promotionId).length >= v.maxRedeem) return { ok: false, reason: "limit" };
  return { ok: true, voucher: v, supplierCents: Math.round((v.amountCents * Math.min(100, Math.max(0, v.supplierPct ?? 0))) / 100) };
}
