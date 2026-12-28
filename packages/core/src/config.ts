import { DEFAULT_PRICING, type PricingConfig } from "./pricing.js";

/**
 * Per-business configuration. One order engine, many behaviours:
 *  - prepay   : fast serve  – pay first, then wait for a queue number
 *  - postpay  : restaurant  – eat first, pay later (open tab)
 *  - deferred : delivery    – order now, payment settled later, progress tracked
 */
export type PaymentTiming = "prepay" | "postpay" | "deferred";

export interface BusinessConfig {
  businessId: string;
  name: string;
  /** The outlet's code (its id: part of its web address and of every order). Shown to people only when it has no name. */
  outletName: string;
  /** The outlet's own name as the owner wrote it (Manager > Outlets), for screens and printouts. */
  outletLabel?: string;
  paymentTiming: PaymentTiming;
  orderTypes: Array<"dine_in" | "takeaway" | "delivery">;
  modules: {
    queue: boolean;
    kitchen: boolean;
    /** Not built yet – flags exist so the data model and UI can be gated from day one. */
    splitBill: boolean;
    combineBill: boolean;
    delivery: boolean;
    /** Night-club allocation ledger. Off everywhere; see docs/open-questions.md. */
    allocation: boolean;
  };
  /** Each till puts its own letter in front of its queue numbers (A001). Off unless the outlet asks for it: the outlet then has one 3-digit number, given by the server. */
  queuePrefix?: boolean;
  /** How this outlet serves, when it has been chosen: quick service, table service, or retail (sells by scanning; no tables or kitchen). A till is sent its own outlet's. */
  serviceMode?: "qsr" | "tsr" | "retail";
  pricing: PricingConfig;
  /** Points programme. Rates are merchant settings, not constants (addendum 6.6). */
  rewards: RewardsConfig;
}

export interface RewardsConfig {
  /** The points module can be off until the merchant switches it on. */
  pointsEnabled: boolean;
  /** Points earned per S$1 actually paid. Reference example: 1. */
  earnPointsPerDollar: number;
  /** An order earns points only when what was paid reaches this (0 = every order). TengSern, 17 Nov 2026: "x% of the total, with a minimum purchase of $y". */
  pointsMinSpendCents?: number;
  /** Points lapse this many days after the member last earned any (0 or missing = they never expire). */
  pointsValidDays?: number;
  /** Credited once when a member account is created. */
  welcomePoints: number;
  /** A voucher with no minimum spend, given once with the welcome points. 0 = none. */
  welcomeVoucherCents: number;
  stampCard: StampCardConfig;
}

/**
 * A stamp card: a full card turns into a voucher. Off until the merchant sets one up. With no items named, one stamp per paid order that
 * reaches the minimum. With items or categories named (TengSern, 17 Nov 2026: "tied to a group of products or specific items"), one stamp
 * for each of those items bought on a paid order.
 */
export interface StampCardConfig {
  enabled: boolean;
  /** Stamps to fill the card. */
  target: number;
  /** An order earns a stamp only when what was paid reaches this (0 = every order). */
  minPaidCents: number;
  rewardTitle: string;
  rewardCents: number;
  /** Only these items earn stamps (each one bought is a stamp). Empty or missing, with no categories = every order earns one stamp. */
  productIds?: string[];
  /** Only items in these categories earn stamps. */
  categories?: string[];
  /** A card not stamped for this many days starts again from nothing (0 or missing = stamps never expire). */
  validDays?: number;
  /** The reward voucher is good only for the card's own items (the "tenth one free" card). Means nothing when no items are named. */
  rewardForItems?: boolean;
}

/** Is the card tied to particular items (one stamp per item bought), or to orders (one stamp per order)? */
export const stampCardByItem = (card: Pick<StampCardConfig, "productIds" | "categories">): boolean => !!(card.productIds?.length || card.categories?.length);

/**
 * How many stamps one paid order earns. `lines` are the order's lines that were not voided; `categoryOf` gives an item's category.
 * Nothing when the card is off, nothing was paid, or the minimum was not reached.
 */
export function stampsForOrder(card: StampCardConfig, paidCents: number, lines: ReadonlyArray<{ productId?: string; qty: number }>, categoryOf: (productId: string) => string | undefined): number {
  if (!card.enabled || card.target < 1 || paidCents <= 0 || paidCents < card.minPaidCents) return 0;
  if (!stampCardByItem(card)) return 1;
  const ids = new Set(card.productIds ?? []), cats = new Set(card.categories ?? []);
  let n = 0;
  for (const l of lines) {
    if (!l.productId || !(l.qty > 0)) continue;
    const c = categoryOf(l.productId);
    if (ids.has(l.productId) || (c !== undefined && cats.has(c))) n += Math.floor(l.qty);
  }
  return n;
}

/**
 * How much of a bill a member's voucher can take off. A voucher for named items comes off those items only, so it is worth at most what
 * they cost on this bill; nothing when none of them is on it. `lines` carry what each line costs.
 */
export function couponWorth(c: { amountCents: number; productIds?: readonly string[]; categories?: readonly string[] }, lines: ReadonlyArray<{ productId?: string; category?: string; cents: number }>): { amountCents: number; limited: boolean } {
  const ids = c.productIds ?? [], cats = c.categories ?? [];
  if (!ids.length && !cats.length) return { amountCents: c.amountCents, limited: false };
  const on = lines.filter((l) => (l.productId && ids.includes(l.productId)) || (l.category !== undefined && cats.includes(l.category))).reduce((n, l) => n + Math.max(0, l.cents), 0);
  return { amountCents: Math.min(c.amountCents, on), limited: true };
}

/** The points one payment earns under the shop's rules: nothing below the minimum purchase. */
export const pointsForPaid = (r: Pick<RewardsConfig, "pointsEnabled" | "earnPointsPerDollar" | "pointsMinSpendCents">, paidCents: number): number =>
  !r.pointsEnabled || paidCents <= 0 || paidCents < (r.pointsMinSpendCents ?? 0) ? 0 : Math.floor((paidCents / 100) * r.earnPointsPerDollar);

/**
 * A shop's rewards settings as sent by its owner, checked. Anything not sent keeps its present value. Returns the problems in plain words
 * when something is not right.
 */
export function cleanRewards(v: unknown, base: RewardsConfig): { ok: true; rewards: RewardsConfig } | { ok: false; problems: string[] } {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const s = (o.stampCard && typeof o.stampCard === "object" ? o.stampCard : {}) as Record<string, unknown>;
  const problems: string[] = [];
  const int = (x: unknown, was: number, name: string, max: number): number => {
    if (x === undefined) return was;
    if (!Number.isInteger(x) || (x as number) < 0 || (x as number) > max) { problems.push(`${name} is a whole number from 0 to ${max}`); return was; }
    return x as number;
  };
  const num = (x: unknown, was: number, name: string, max: number): number => {
    if (x === undefined) return was;
    if (typeof x !== "number" || !Number.isFinite(x) || x < 0 || x > max) { problems.push(`${name} is a number from 0 to ${max}`); return was; }
    return Math.round(x * 100) / 100;
  };
  const bool = (x: unknown, was: boolean, name: string): boolean => { if (x === undefined) return was; if (typeof x !== "boolean") { problems.push(`${name} is on or off`); return was; } return x; };
  const list = (x: unknown, was: string[] | undefined, name: string): string[] | undefined => {
    if (x === undefined) return was;
    if (!Array.isArray(x) || x.some((y) => typeof y !== "string") || x.length > 500) { problems.push(`${name} is a list of up to 500 names`); return was; }
    return [...new Set((x as string[]).map((y) => y.trim()).filter(Boolean))];
  };
  const card = base.stampCard;
  const title = s.rewardTitle === undefined ? card.rewardTitle : typeof s.rewardTitle === "string" && s.rewardTitle.trim() ? s.rewardTitle.trim().slice(0, 60) : (problems.push("the stamp card's reward needs a name"), card.rewardTitle);
  const productIds = list(s.productIds, card.productIds, "the stamp card's items"), categories = list(s.categories, card.categories, "the stamp card's categories");
  const stampCard: StampCardConfig = {
    enabled: bool(s.enabled, card.enabled, "the stamp card"),
    target: int(s.target, card.target, "stamps to fill the card", 100),
    minPaidCents: int(s.minPaidCents, card.minPaidCents, "the stamp card's minimum", 100_000_000),
    rewardTitle: title,
    rewardCents: int(s.rewardCents, card.rewardCents, "the stamp card's reward", 100_000_000),
    ...(productIds?.length ? { productIds } : {}),
    ...(categories?.length ? { categories } : {}),
    validDays: int(s.validDays, card.validDays ?? 0, "days a stamp card lasts", 3660),
    rewardForItems: bool(s.rewardForItems, card.rewardForItems ?? false, "the reward for the card's items only") && !!(productIds?.length || categories?.length),
  };
  if (stampCard.enabled && stampCard.target < 1) problems.push("a stamp card needs at least 1 stamp to fill it");
  if (stampCard.enabled && stampCard.rewardCents < 1) problems.push("a stamp card needs a reward amount");
  const rewards: RewardsConfig = {
    pointsEnabled: bool(o.pointsEnabled, base.pointsEnabled, "points"),
    earnPointsPerDollar: num(o.earnPointsPerDollar, base.earnPointsPerDollar, "points per dollar", 10_000),
    pointsMinSpendCents: int(o.pointsMinSpendCents, base.pointsMinSpendCents ?? 0, "the minimum purchase for points", 100_000_000),
    pointsValidDays: int(o.pointsValidDays, base.pointsValidDays ?? 0, "days points last", 3660),
    welcomePoints: int(o.welcomePoints, base.welcomePoints, "welcome points", 1_000_000),
    welcomeVoucherCents: int(o.welcomeVoucherCents, base.welcomeVoucherCents, "the welcome voucher", 100_000_000),
    stampCard,
  };
  return problems.length ? { ok: false, problems } : { ok: true, rewards };
}

export const DEFAULT_STAMP_CARD: StampCardConfig = { enabled: false, target: 7, minPaidCents: 0, rewardTitle: "Stamp card reward", rewardCents: 500 };

export const DEFAULT_REWARDS: RewardsConfig = { pointsEnabled: true, earnPointsPerDollar: 1, welcomePoints: 500, welcomeVoucherCents: 200, stampCard: { ...DEFAULT_STAMP_CARD } };

const base = (): Omit<BusinessConfig, "businessId" | "name" | "outletName" | "paymentTiming" | "orderTypes" | "modules"> => ({
  pricing: { ...DEFAULT_PRICING },
  rewards: { ...DEFAULT_REWARDS, stampCard: { ...DEFAULT_STAMP_CARD } },
});

export const PRESETS = {
  fastServe: (businessId: string, name: string, outletName: string): BusinessConfig => ({
    businessId,
    name,
    outletName,
    paymentTiming: "prepay",
    orderTypes: ["dine_in", "takeaway"],
    modules: { queue: true, kitchen: true, splitBill: false, combineBill: false, delivery: false, allocation: false },
    ...base(),
  }),
  restaurant: (businessId: string, name: string, outletName: string): BusinessConfig => ({
    businessId,
    name,
    outletName,
    paymentTiming: "postpay",
    orderTypes: ["dine_in", "takeaway"],
    modules: { queue: true, kitchen: true, splitBill: true, combineBill: true, delivery: false, allocation: false },
    ...base(),
  }),
  delivery: (businessId: string, name: string, outletName: string): BusinessConfig => ({
    businessId,
    name,
    outletName,
    paymentTiming: "deferred",
    orderTypes: ["delivery", "takeaway"],
    modules: { queue: false, kitchen: true, splitBill: false, combineBill: false, delivery: true, allocation: false },
    ...base(),
  }),
} as const;
