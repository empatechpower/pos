import { formatMoney } from "./money.js";

/**
 * Sold by weight (grocery: rice, vegetables, nuts; a cake by the kilo). The item's price is per kilogram; each weighing is its own line
 * whose unit price is the weight times that, rounded to the cent, and the line keeps the weight and the price per kg so the receipt, the
 * kitchen and the reports can say "0.452 kg x S$3.20/kg". The weight is its own value on the line, never the quantity (TengSern, 9 Dec
 * 2026): the quantity is how many identical packs of that weight there are. It is 1 unless staff press +1 on the line; two weighings are
 * never grouped by themselves. So every total, refund and report works as for any item, and stock comes down by weight x quantity.
 * The weight comes from the shop's scale (an IP scale through the hub, TengSern 30 Nov 2026), or is typed at the till: that is marked.
 */
export interface LineWeight {
  /** Whole grams (0.452 kg = 452). */
  grams: number;
  /** The price per kilogram it was sold at. */
  perKgCents: number;
  /** Typed at the till rather than read from a scale. */
  manual?: boolean;
}
export const MAX_GRAMS = 1_000_000; // a tonne: anything more is a typing slip
export const weighedPrice = (grams: number, perKgCents: number): number => Math.round((grams * perKgCents) / 1000);
export const kg = (grams: number): string => (grams / 1000).toFixed(3);
/** "0.452 kg x S$3.20/kg" (with "typed" when it was not read from a scale); "2 x 0.452 kg x S$3.20/kg" for two packs of that weight. */
export const weightText = (w: LineWeight, qty = 1): string => `${qty > 1 ? `${qty} x ` : ""}${kg(w.grams)} kg x ${formatMoney(w.perKgCents)}/kg${w.manual ? " (typed)" : ""}`;
/** A weight as sent by a till: whole grams within reason, and a price per kg in cents. Null when it is not. */
export function cleanWeight(v: unknown): LineWeight | null {
  const w = v as Partial<LineWeight> | null | undefined;
  if (!w || !Number.isInteger(w.grams) || w.grams! < 1 || w.grams! > MAX_GRAMS || !Number.isInteger(w.perKgCents) || w.perKgCents! < 0) return null;
  return { grams: w.grams!, perKgCents: w.perKgCents!, ...(w.manual ? { manual: true } : {}) };
}
/** Read a weight typed in kilograms ("0.452", "1.2", "0,45") as whole grams; null when it is not a weight. */
export function parseKg(text: string): number | null {
  const t = text.trim().replace(",", ".");
  if (!/^\d{0,4}(\.\d{0,3})?$/.test(t) || t === "" || t === ".") return null;
  const g = Math.round(Number(t) * 1000);
  return g >= 1 && g <= MAX_GRAMS ? g : null;
}
