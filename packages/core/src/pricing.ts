import { type Cents, percentOf } from "./money.js";
import { roundTotal, type ComboTax, type RoundingRule } from "./taxPacks.js";
import { comboAllocation, isComboPart, type ChosenOption } from "./options.js";
import { packLines, type LinePack } from "./packaging.js";

/**
 * Price engine. Ported from the Bailey & Patch prototype rules (all in integer cents).
 * 100 points = S$1, so 1 point = 1 cent.
 */

export interface PricingConfig {
  /** Dine-in only. 0.09 = 9%. */
  serviceRate: number;
  /** The owner can switch the service charge off for the whole brand (most quick-service shops have none). Missing means on. */
  serviceOn?: boolean;
  gstRate: number;
  gstOn: boolean;
  /** Charged per container (each unit times its containers per item) of any line flagged bcrs (an item setting; very old lines with no flag fall back to "BCRS" in the name). */
  bcrsDepositCents: Cents;
  /** Ruling 4 (Promotion Engine handbook): a split bill may divide one promotion's set across checks, each check carrying its lines' shares. Missing or false: the set stays whole on one check. */
  splitSharePromo?: boolean;
  /** The printed receipt shows each item's take-away containers under the item. Missing or false: one packaging line for the bill (the default). */
  packagingByItem?: boolean;
  /** Which bill components points are allowed to pay for. */
  pointsDeduct: {
    /** "all" = every item, "eligible" = exclude lines flagged pointsExempt. */
    items: "all" | "eligible";
    service: boolean;
    tax: boolean;
    deposit: boolean;
  };
  /** Can a coupon/voucher and points be used on the same order? */
  stackable: boolean;
  /** Smallest points redemption when points are applied. */
  minPointsRedeem: number;
  /** Prices already include tax (the default for every line that does not say otherwise). Missing = tax is added on top, as before. */
  taxInclusive?: boolean;
  /** Tax groups beyond the default GST rate: id -> { name, rate }. A line names its group; a line with none uses `gstRate` as "GST". */
  taxGroups?: Record<string, { name: string; rate: number }>;
  /** From the outlet's country tax pack (taxPacks.ts), never set by hand: the country, what the tax is called, how totals are rounded, and whether staff may take the tax off an order. */
  country?: string;
  taxName?: string;
  rounding?: RoundingRule;
  taxRemovable?: boolean;
  /** From the country's pack: a set meal taxed as one supply ("single", also when missing) or part by part ("components"). */
  comboTax?: ComboTax;
  /** From the country's pack: the steps an outlet may round a payment to. And the outlet's own choice by tender: { cash: 5 }. */
  roundingSteps?: number[];
  tenderRounding?: Record<string, number>;
}

export const DEFAULT_PRICING: PricingConfig = {
  serviceRate: 0.08,
  gstRate: 0.09,
  gstOn: false,
  bcrsDepositCents: 10,
  // Usable points are capped at the items + service charge (handover 12.2): the container deposit is refundable cash, never payable in points.
  pointsDeduct: { items: "all", service: true, tax: true, deposit: false },
  stackable: true,
  minPointsRedeem: 100,
};

export interface PricedLine {
  name: string;
  unitCents: Cents;
  qty: number;
  /** Carries the deposit. Set from the item at the moment of sale. Only lines from before this setting existed have it unset, and they keep the old name rule so past orders do not change. */
  bcrs?: boolean;
  /** Containers in one of this item (a 6-pack = 6), each charged the deposit. Missing = 1. Set from the item at the moment of sale. */
  bcrsUnits?: number;
  /** This line's own share of the promotions (its allocation). Tax is worked out on the line less this, so a line taxed at another rate carries exactly its own discount. Part of `promoCents`, never added to it. */
  promoCents?: Cents;
  pointsExempt?: boolean;
  /** This line's price already includes its tax. Overrides the merchant default. */
  taxInclusive?: boolean;
  /** Which tax group this line belongs to (see `taxGroups`). Default: the GST rate. */
  taxGroup?: string;
  /** The line's chosen options. Only read for a set meal where the country taxes it part by part: each part's share and tax group come from here. */
  options?: readonly ChosenOption[];
  /**
   * Set on a line sold through another dining channel than the order's (one item take away on a dine-in order): whether THAT channel
   * carries the service charge. Missing = the line follows the order. (Handout section 6: service charge on service channels only.)
   */
  serviceCharge?: boolean;
  /** Take-away packaging the system attached (packaging.ts): the shop's containers for this line, priced and taxed as the container product. */
  pack?: LinePack;
  /** Each container's own share of the promotions, by its place on the line (packaging.ts `promoShares`). Part of `promoCents` on the order, like a line's own share. */
  packPromo?: Record<string, Cents>;
}

export interface CouponInput {
  amountCents: Cents;
  /** Minimum spend, counted on the ITEMS subtotal only (before service, tax, deposit). */
  minSpendCents: Cents;
}

export interface PointsInput {
  balance: number;
  /** null = redeem the maximum usable. */
  requested: number | null;
}

export interface PriceInput {
  lines: PricedLine[];
  fulfilment: "dine_in" | "takeaway" | "delivery";
  /** Overrides the default (service charge on dine-in only) when the channel says otherwise. */
  serviceCharge?: boolean;
  coupon?: CouponInput | null;
  /** What promotions took off the items (promotions.ts), already worked out in cents. It comes off first: a coupon's minimum spend and staff discounts are judged on what is left. */
  promoCents?: Cents;
  /** Vouchers redeemed on this order (bounce-back vouchers), in cents. They come off after promotions and any coupon, never below zero. */
  voucherCents?: Cents;
  /** Discounts staff gave on lines or the bill, already worked out in cents. They come off the items before service charge and tax, like a coupon. */
  discountCents?: Cents;
  /** A fee staff added to the whole order (already worked out in cents). It is charged like the service charge: after discounts, and taxed with it. */
  feeCents?: Cents;
  points?: PointsInput | null;
  /** Staff took the tax off this order (Add/Remove Tax): none is added, and the tax inside tax-inclusive prices comes off the total. */
  taxRemoved?: boolean;
  /** Rounding already applied when the order was paid (by the tender's rule): added to the total and shown as its own line. */
  roundingCents?: Cents;
  config?: PricingConfig;
}

export interface PriceResult {
  subtotal: Cents;
  service: Cents;
  /** A fee staff added to the order. */
  fee: Cents;
  gst: Cents;
  bcrs: Cents;
  couponDiscount: Cents;
  /** What promotions took off the items. */
  promoDiscount: Cents;
  /** What redeemed vouchers took off. */
  voucherDiscount: Cents;
  /** What staff discounts took off (line and bill). */
  discountCents: Cents;
  pointsUsed: number;
  pointsDiscount: Cents;
  total: Cents;
  /** Which reward was dropped because promotions are not stackable. */
  ignored?: "points";
  /** Coupon given but items subtotal below its minimum spend. */
  couponIneligible?: boolean;
  /** The tax portion already INSIDE the total (for tax-inclusive prices); never added on top. */
  taxIncluded: Cents;
  /** Every tax, per group, said plainly: charged on top (`added`, part of `gst`) or already inside the prices (`included`). */
  taxes: TaxLine[];
  /** Tax taken off the order by staff: what would have been charged, and the part of it that was inside the prices and so came off the total. Only set when tax was removed. */
  taxRemoved?: { cents: Cents; offTotal: Cents; name: string };
  /** What rounding the total added (positive) or took off (negative), by the country's rule. Only set when it is not zero. */
  rounding?: Cents;
  /** Take-away containers charged on this bill (already inside `subtotal`): how many, and what they come to. Only set when there are any. */
  packaging?: { units: number; cents: Cents };
}

export interface TaxLine {
  group: string;
  name: string;
  rate: number;
  basis: "added" | "included";
  cents: Cents;
}

const DEFAULT_TAX_GROUP = "default";

/** Containers in one of an item (a 6-pack = 6). Anything missing or not a whole number 1-99 counts as 1. */
export function containersPer(units: unknown): number {
  return typeof units === "number" && Number.isInteger(units) && units >= 1 && units <= 99 ? units : 1;
}

/** How many containers one line carries the deposit on: its quantity times the containers in each (0 when no deposit applies). */
export function depositContainers(l: { name: string; qty: number; bcrs?: boolean; bcrsUnits?: number }): number {
  return (l.bcrs ?? /bcrs/i.test(l.name)) ? l.qty * containersPer(l.bcrsUnits) : 0;
}

/**
 * Tax, per group. Prices that EXCLUDE tax have it added on top (rate x base). Prices that INCLUDE tax contain it already: the tax portion is
 * gross x rate / (1 + rate), shown but never added (S$30.00 including 9% GST holds S$2.48 of tax). The deposit is never taxed: it is not
 * a tax and is never part of the taxable amount, for a single item or a set. The bill
 * discount and the service charge are shared between the lines in proportion to what each line is worth, so every cent is accounted for.
 */
/**
 * The amounts one line is taxed on, by tax group. Almost always one piece: the whole line under its own group. A set meal in a country that
 * taxes sets part by part ("components") gives one piece per part: the part's allocated share of what the set was charged (`comboAllocation`,
 * which adds up exactly to the line) under the tax group that part's own item is sold under. A part with no group kept at the sale (sold
 * before this existed) stays under the set's group. Whether the price includes tax is the set's own: it is one price.
 */
function taxPieces(l: PricedLine, cfg: PricingConfig): Array<{ group: string; cents: Cents }> {
  const whole = [{ group: l.taxGroup ?? DEFAULT_TAX_GROUP, cents: l.unitCents * l.qty }];
  if (cfg.comboTax !== "components" || !l.options?.some(isComboPart) || l.unitCents * l.qty <= 0) return whole;
  const parts = l.options.filter(isComboPart);
  const shares = comboAllocation(l);
  if (shares.length !== parts.length) return whole;
  return parts.map((o, i) => ({ group: o.taxGroup ?? l.taxGroup ?? DEFAULT_TAX_GROUP, cents: shares[i]!.cents }));
}

function taxOf(lines: PricedLine[], subtotal: Cents, service: Cents, discount: Cents, cfg: PricingConfig): { added: Cents; included: Cents; taxes: TaxLine[] } {
  if (!cfg.gstOn || subtotal <= 0) return { added: 0, included: 0, taxes: [] };
  const buckets = new Map<string, { group: string; inclusive: boolean; gross: Cents; own: Cents }>();
  for (const l of lines) {
    const inclusive = l.taxInclusive ?? cfg.taxInclusive ?? false;
    const gross = l.unitCents * l.qty;
    const own = Math.min(Math.max(0, Math.round(l.promoCents ?? 0)), gross);
    let ownLeft = own;
    const pieces = taxPieces(l, cfg);
    pieces.forEach((piece, i) => {
      const key = `${piece.group}|${inclusive ? "i" : "x"}`;
      const b = buckets.get(key) ?? { group: piece.group, inclusive, gross: 0, own: 0 };
      // The line's own promotion share follows its parts by value; the last part takes the rounding remainder.
      const mine = i === pieces.length - 1 ? ownLeft : gross > 0 ? Math.min(ownLeft, Math.round((own * piece.cents) / gross)) : 0;
      ownLeft -= mine;
      b.gross += piece.cents;
      b.own += mine;
      buckets.set(key, b);
    });
  }
  // Share the discount and the service charge across the buckets by value; the last bucket takes the rounding remainder.
  const list = [...buckets.values()];
  // Promotion shares allocated to lines stay with their own bucket (handbook 6: tax reads the allocated figures); only the rest of the
  // discount (a coupon, a staff discount) is shared by what is left of each bucket.
  const ownAll = Math.min(discount, list.reduce((n, b) => n + b.own, 0));
  const exact = ownAll === list.reduce((n, b) => n + b.own, 0);
  const shared = discount - (exact ? ownAll : 0);
  const sharedBase = exact ? subtotal - ownAll : subtotal;
  let discLeft = shared;
  let svcLeft = service;
  let added = 0;
  let included = 0;
  const taxes: TaxLine[] = [];
  list.forEach((b, i) => {
    const last = i === list.length - 1;
    const mine = exact ? b.own : 0;
    const part = last ? discLeft : sharedBase > 0 ? Math.round((shared * (b.gross - mine)) / sharedBase) : 0;
    const d = mine + part;
    const sv = last ? svcLeft : Math.round((service * b.gross) / subtotal);
    discLeft -= part;
    svcLeft -= sv;
    const base = Math.max(0, b.gross - d) + sv;
    const g = b.group === DEFAULT_TAX_GROUP ? undefined : cfg.taxGroups?.[b.group];
    const rate = g?.rate ?? cfg.gstRate;
    const name = g?.name ?? cfg.taxName ?? "GST";
    const cents = b.inclusive ? Math.round((base * rate) / (1 + rate)) : percentOf(base, rate);
    if (b.inclusive) included += cents;
    else added += cents;
    const same = taxes.find((t) => t.group === b.group && t.basis === (b.inclusive ? "included" : "added"));
    if (same) same.cents += cents;
    else taxes.push({ group: b.group, name, rate, basis: b.inclusive ? "included" : "added", cents });
  });
  return { added, included, taxes: taxes.filter((t) => t.cents > 0) };
}

/** What a receipt or the checkout shows, in order, with the basis said plainly: "Taxes (included)" is inside the total, "GST" is added to it. */
export interface TotalsLine {
  key: "subtotal" | "promo" | "coupon" | "voucher" | "discount" | "service" | "fee" | "tax_added" | "tax_included" | "tax_removed" | "deposit" | "points" | "rounding" | "total";
  label: string;
  cents: Cents;
  /** Money taken off (a coupon or points). */
  negative?: boolean;
  /** The deposit is refundable cash and is never taxed. */
  taxable?: boolean;
  /** For tax lines: the group and rate, so the basis is never hidden. */
  group?: string;
  rate?: number;
}

export function totalsLines(r: PriceResult): TotalsLine[] {
  const out: TotalsLine[] = [{ key: "subtotal", label: "Subtotal", cents: r.subtotal }];
  if (r.promoDiscount > 0) out.push({ key: "promo", label: "Promotions", cents: r.promoDiscount, negative: true });
  if (r.couponDiscount > 0) out.push({ key: "coupon", label: "Coupon", cents: r.couponDiscount, negative: true });
  if (r.voucherDiscount > 0) out.push({ key: "voucher", label: "Vouchers", cents: r.voucherDiscount, negative: true });
  if (r.discountCents > 0) out.push({ key: "discount", label: "Discount", cents: r.discountCents, negative: true });
  if (r.service > 0) out.push({ key: "service", label: "Service charge", cents: r.service });
  if (r.fee > 0) out.push({ key: "fee", label: "Service fee", cents: r.fee });
  for (const t of r.taxes) out.push({ key: t.basis === "added" ? "tax_added" : "tax_included", label: t.basis === "added" ? t.name : `${t.name} (included)`, cents: t.cents, group: t.group, rate: t.rate });
  if (r.taxRemoved) out.push({ key: "tax_removed", label: `${r.taxRemoved.name} removed`, cents: r.taxRemoved.offTotal, negative: true });
  if (r.bcrs > 0) out.push({ key: "deposit", label: "Deposit", cents: r.bcrs, taxable: false });
  if (r.pointsDiscount > 0) out.push({ key: "points", label: "Points", cents: r.pointsDiscount, negative: true });
  if (r.rounding) out.push({ key: "rounding", label: "Rounding", cents: Math.abs(r.rounding), ...(r.rounding < 0 ? { negative: true } : {}) });
  out.push({ key: "total", label: "Total", cents: r.total });
  return out;
}

export function priceOrder(input: PriceInput): PriceResult {
  const cfg = input.config ?? DEFAULT_PRICING;
  // A line's containers are a product line of their own for every total: the container's price, its own tax class, the line's channel.
  const packs: PricedLine[] = [];
  for (const l of input.lines) {
    for (const s of packLines(l)) {
      packs.push({ name: s.name, unitCents: s.unitCents, qty: s.qty, bcrs: false, ...(l.packPromo?.[s.id] ? { promoCents: l.packPromo[s.id] } : {}), ...(s.pack.pointsExempt ? { pointsExempt: true } : {}), ...(s.pack.taxInclusive !== undefined ? { taxInclusive: s.pack.taxInclusive } : {}), ...(s.pack.taxGroup ? { taxGroup: s.pack.taxGroup } : {}), ...(l.serviceCharge !== undefined ? { serviceCharge: l.serviceCharge } : {}) });
    }
  }
  const lines = [...input.lines.filter((l) => l.qty > 0), ...packs];
  const packaging = packs.length ? { units: packs.reduce((n, l) => n + l.qty, 0), cents: packs.reduce((n, l) => n + l.unitCents * l.qty, 0) } : undefined;

  const subtotal = lines.reduce((n, l) => n + l.unitCents * l.qty, 0);
  const exempt = lines.reduce((n, l) => (l.pointsExempt ? n + l.unitCents * l.qty : n), 0);
  const bcrs = lines.reduce((n, l) => n + depositContainers(l), 0) * cfg.bcrsDepositCents;
  let coupon = input.coupon ?? null;
  let points = input.points ?? null;
  let ignored: PriceResult["ignored"];
  if (!cfg.stackable && coupon && points) {
    points = null;
    ignored = "points";
  }

  // The bill discount (a coupon or voucher) comes off the items first, and the minimum spend is judged on the items before it.
  // Promotions come off first (handbook 6: vouchers are judged after them).
  const promoDiscount = Math.min(Math.max(0, Math.round(input.promoCents ?? 0)), subtotal);
  const afterPromo = subtotal - promoDiscount;
  const couponEligible = !!coupon && afterPromo >= coupon.minSpendCents;
  const couponDiscount = coupon && couponEligible ? Math.min(coupon.amountCents, afterPromo) : 0;

  // What staff took off comes off after the coupon, and never more than is left.
  const voucherDiscount = Math.min(Math.max(0, Math.round(input.voucherCents ?? 0)), Math.max(0, afterPromo - couponDiscount));
  const discountCents = Math.min(Math.max(0, Math.round(input.discountCents ?? 0)), Math.max(0, afterPromo - couponDiscount - voucherDiscount));
  const allDiscount = promoDiscount + couponDiscount + voucherDiscount + discountCents;

  // Service charge: dine-in only, on the items AFTER the bill discount, never on the deposit (owner rule, 16 Nov 2026).
  // Points are paid like money at the end, so they do not lower it.
  // A line sold through another channel follows that channel: a take-away item on a dine-in order pays none, and the discount is shared
  // between the lines by value so only the charged lines' part of it lowers the charge.
  const orderCharges = input.serviceCharge ?? input.fulfilment === "dine_in";
  const chargedBase = lines.reduce((n, l) => ((l.serviceCharge ?? orderCharges) ? n + l.unitCents * l.qty : n), 0);
  const chargedAfterDiscount = chargedBase === subtotal ? subtotal - allDiscount : chargedBase - (subtotal > 0 ? Math.round((allDiscount * chargedBase) / subtotal) : 0);
  const service = cfg.serviceOn !== false && chargedBase > 0 ? percentOf(Math.max(0, chargedAfterDiscount), cfg.serviceRate) : 0;

  // GST is never charged on the deposit. For points, it is fixed on the full items + service.
  const taxDiscount = points ? 0 : allDiscount;
  const fee = Math.max(0, Math.round(input.feeCents ?? 0));
  const worked = taxOf(lines, subtotal, service + fee, taxDiscount, cfg);
  // Tax taken off by staff: nothing is added, and what was inside tax-inclusive prices comes off the total.
  const removed = !!input.taxRemoved && cfg.gstOn && worked.added + worked.included > 0;
  const { added: gst, taxes, included: taxIncluded } = removed ? { added: 0, taxes: [] as TaxLine[], included: 0 } : worked;
  const taxOffTotal = removed ? worked.included : 0;

  let pointsUsed = 0;
  let pointsDiscount = 0;
  if (points) {
    // The tax that is added on top of the items and the service charge, each tax rate on its own items. Tax already inside the prices is
    // part of the items, so it is not counted a second time.
    const taxPart = removed ? 0 : taxOf(lines, subtotal, service, 0, cfg).added;
    const deductibleBase =
      (cfg.pointsDeduct.items === "eligible" ? subtotal - exempt : subtotal) +
      (cfg.pointsDeduct.service ? service : 0) +
      (cfg.pointsDeduct.tax ? taxPart : 0) +
      (cfg.pointsDeduct.deposit ? bcrs : 0);
    const room = Math.max(0, deductibleBase - allDiscount);
    const max = Math.max(0, Math.min(points.balance, room));
    if (max > 0) {
      pointsUsed =
        points.requested == null
          ? max
          : Math.max(Math.min(cfg.minPointsRedeem, max), Math.min(points.requested, max));
      pointsDiscount = Math.min(pointsUsed, room);
    }
  }

  const exact = Math.max(0, subtotal + service + fee + gst + bcrs - allDiscount - pointsDiscount - taxOffTotal);
  const total = Math.max(0, roundTotal(exact, cfg.rounding) + Math.round(input.roundingCents ?? 0));
  return {
    subtotal,
    service,
    fee,
    gst,
    bcrs,
    couponDiscount,
    promoDiscount,
    voucherDiscount,
    discountCents,
    pointsUsed,
    pointsDiscount,
    total,
    ignored,
    couponIneligible: coupon ? !couponEligible : undefined,
    taxIncluded,
    taxes,
    ...(removed ? { taxRemoved: { cents: worked.added + worked.included, offTotal: taxOffTotal, name: worked.taxes[0]?.name ?? cfg.taxName ?? "GST" } } : {}),
    ...(total !== exact ? { rounding: total - exact } : {}),
    ...(packaging ? { packaging } : {}),
  };
}

/** A fee on the whole order, as staff chose it: a percentage of the items (after discounts) or a fixed amount. */
export interface OrderFee { id: string; kind: "percent" | "amount"; value: number; label: string }
export const feeCentsOf = (fees: readonly Pick<OrderFee, "kind" | "value">[], baseCents: Cents): Cents =>
  fees.reduce((n, f) => n + (f.kind === "percent" ? Math.round((Math.max(0, baseCents) * f.value) / 100) : Math.round(f.value)), 0);
