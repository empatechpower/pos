import type { Cents } from "./money.js";

/**
 * Takeaway packaging (TengSern's addendum of 11 Dec 2026, extending kickoff spec C3.11).
 *
 * A container is a real product the merchant creates, prices and stocks. An item that is packed in one names it as its packaging link, and
 * on a take-away or delivery line the system attaches it by itself: nobody keys it. Its quantity is always worked out from the line
 * (quantity x containers in each), less the units the customer brings their own container for. "Bring your own container" is an
 * instruction on the line, with no price and no stock: those units are charged the item's price alone, and the kitchen is told.
 */
export interface LinePack {
  /** The container product, and its name as the merchant named it (the kitchen picks the physical container by it). */
  productId: string;
  name: string;
  /** What one container cost on the line's channel when the line was sold. */
  unitCents: Cents;
  /** Containers in one of the item. */
  per: number;
  /** Units of the item the customer brings their own container for. Never more than the line's quantity. */
  own?: number;
  /** Delivery: a rider cannot carry food in the customer's container, so bring-your-own is not offered. */
  fixed?: boolean;
  /** The container product's own tax treatment and points rule, frozen at the sale. */
  taxInclusive?: boolean;
  taxGroup?: string;
  pointsExempt?: boolean;
}

export const BYO_LABEL = "Bring your own container";

/** Containers in one of an item: a whole number 1-20, else 1. */
export const packPer = (n: unknown): number => (typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= 20 ? n : 1);

/** Units of a line the customer brings their own container for: 0 on delivery, never more than the quantity. */
export function ownUnits(l: { qty: number; pack?: Pick<LinePack, "own" | "fixed"> }): number {
  const own = l.pack && !l.pack.fixed && typeof l.pack.own === "number" && Number.isInteger(l.pack.own) ? l.pack.own : 0;
  return Math.max(0, Math.min(own, Math.max(0, l.qty)));
}

/** How many containers the shop supplies for a line. */
export function packUnits(l: { qty: number; pack?: Pick<LinePack, "own" | "fixed" | "per"> }): number {
  return l.pack && l.qty > 0 ? (l.qty - ownUnits(l)) * packPer(l.pack.per) : 0;
}

/** What a line's containers come to. */
export const packCents = (l: { qty: number; pack?: Pick<LinePack, "own" | "fixed" | "per" | "unitCents"> }): Cents => (l.pack ? packUnits(l) * Math.max(0, l.pack.unitCents) : 0);

/** A stored pack, cleaned: null when it is not a usable one. */
export function cleanPack(p: unknown): LinePack | null {
  const x = p as Partial<LinePack> | null | undefined;
  if (!x || typeof x !== "object" || typeof x.productId !== "string" || !x.productId || typeof x.name !== "string" || !x.name.trim()) return null;
  if (typeof x.unitCents !== "number" || !Number.isInteger(x.unitCents) || x.unitCents < 0) return null;
  return {
    productId: x.productId, name: x.name.trim().slice(0, 80), unitCents: x.unitCents, per: packPer(x.per),
    ...(x.fixed ? { fixed: true } : typeof x.own === "number" && Number.isInteger(x.own) && x.own > 0 ? { own: x.own } : {}),
    ...(typeof x.taxInclusive === "boolean" ? { taxInclusive: x.taxInclusive } : {}), ...(typeof x.taxGroup === "string" && x.taxGroup ? { taxGroup: x.taxGroup } : {}), ...(x.pointsExempt ? { pointsExempt: true } : {}),
  };
}

/**
 * What the kitchen reads under the item (never at order level): the container by the merchant's own name with how many, and the
 * bring-your-own count stated as an instruction. The two always add up to the line's quantity (times the containers in each).
 */
export function packNotes(l: { qty: number; pack?: LinePack }): string[] {
  if (!l.pack || !(l.qty > 0)) return [];
  const units = packUnits(l), own = ownUnits(l);
  return [...(units > 0 ? [`${l.pack.name} x${units}`] : []), ...(own > 0 ? [`${BYO_LABEL} x${own}`] : [])];
}

/** One receipt line for all the packaging on a bill, per container product: "Round Tub 500ml 2 x 0.30". */
export function packSummary(lines: ReadonlyArray<{ qty: number; pack?: LinePack }>): Array<{ productId: string; name: string; units: number; unitCents: Cents; cents: Cents }> {
  const out = new Map<string, { productId: string; name: string; units: number; unitCents: Cents; cents: Cents }>();
  for (const l of lines) {
    const units = packUnits(l);
    if (!l.pack || units <= 0) continue;
    const key = `${l.pack.productId}|${l.pack.unitCents}`;
    const row = out.get(key) ?? { productId: l.pack.productId, name: l.pack.name, units: 0, unitCents: l.pack.unitCents, cents: 0 };
    row.units += units; row.cents += units * l.pack.unitCents;
    out.set(key, row);
  }
  return [...out.values()];
}
