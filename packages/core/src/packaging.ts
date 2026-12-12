import type { Cents } from "./money.js";
import type { ChosenOption } from "./options.js";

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
  /** On a part of a set: which part it is ("group:choice"), so the customer's own containers are recorded under the item they belong to. */
  part?: string;
  /** How many times its bring-your-own count was changed after the sale was keyed: a change after the kitchen has it prints a correction. */
  rev?: number;
}

/**
 * Which containers a set (combo) carries on take-away: the merchant's choice for each set (TengSern, 12 Dec 2026). "set" = the set's own
 * container only (the default), "parts" = each part's own container, "both" = all of them. Packaging only: what the customer picks on a
 * part (an extra egg) is charged as ever (C3.14).
 */
export type SetPackaging = "set" | "parts" | "both";
export const SET_PACKAGING: readonly SetPackaging[] = ["set", "parts", "both"];
export const setPackagingOf = (v: unknown): SetPackaging => (v === "parts" || v === "both" ? v : "set");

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

/** A line that can carry containers: its own, and (a set) those of its parts. */
export interface PackedLine {
  qty: number;
  pack?: LinePack;
  options?: readonly ChosenOption[];
  /** Kitchen tickets only, where a set is printed part by part: the set's own container, carried once by its first part. */
  setPack?: { name: string; qty: number; pack: LinePack };
}
/** One item on a line with the container it is packed in. `item` names a set's part (or, on a part's ticket, the set); `qty` is that item's units. */
export interface PackSlot { /** Which container of the line it is: "pack" for the line's own, else the part of the set. */ id: string; item?: string; qty: number; pack: LinePack }

/** Every container a line carries, each with the item it belongs to. `packUnits` and `ownUnits` read one slot. */
export function linePacks(l: PackedLine): PackSlot[] {
  if (!(l.qty > 0)) return [];
  return [
    ...(l.setPack ? [{ id: "set", item: l.setPack.name, qty: l.setPack.qty, pack: l.setPack.pack }] : []),
    ...(l.pack ? [{ id: "pack", qty: l.qty, pack: l.pack }] : []),
    ...(l.options ?? []).flatMap((o, i) => (o.pack ? [{ id: o.pack.part ?? `part${i}`, item: o.name, qty: l.qty * Math.max(1, o.qty), pack: o.pack }] : [])),
  ];
}
/**
 * The containers the shop supplies for a line, as the product lines they are (TengSern, 12 Dec 2026: the container is a product, treated
 * like any other line by every discount). Each has a line key of its own, made from the line it belongs to.
 */
export const packLines = (l: PackedLine): Array<{ id: string; productId: string; name: string; unitCents: Cents; qty: number; pack: LinePack }> =>
  linePacks(l).flatMap((s) => { const qty = packUnits(s); return qty > 0 ? [{ id: s.id, productId: s.pack.productId, name: s.pack.name, unitCents: Math.max(0, s.pack.unitCents), qty, pack: s.pack }] : []; });
const KEY_SEP = "~";
export const packLineKey = (lineId: string, id: string): string => `${lineId}${KEY_SEP}${id}`;
/** The order line a key is about: itself, or the line a container belongs to. */
export const lineIdOfKey = (key: string): string => key.split(KEY_SEP)[0]!;
/** The same key under the line's new id (a bag or quote line that became an order line). */
export const rekeyLine = (key: string, idOf: (lineId: string) => string | undefined): string => { const id = lineIdOfKey(key); return (idOf(id) ?? id) + key.slice(id.length); };
/** What a key's line is called: the item, or the container of one. */
export function nameOfKey(lines: ReadonlyArray<PackedLine & { lineId: string; name: string }>, key: string): string | undefined {
  const l = lines.find((x) => x.lineId === lineIdOfKey(key));
  return !l || l.lineId === key ? l?.name : linePacks(l).find((s) => packLineKey(l.lineId, s.id) === key)?.pack.name;
}
/** A line and its containers, each a product line with its own key. */
export const productLines = <L extends PackedLine & { lineId: string; productId: string; unitCents: Cents }>(lines: readonly L[]): Array<{ lineId: string; productId: string; unitCents: Cents; qty: number }> =>
  lines.flatMap((l) => [{ lineId: l.lineId, productId: l.productId, unitCents: l.unitCents, qty: l.qty }, ...packLines(l).map((p) => ({ lineId: packLineKey(l.lineId, p.id), productId: p.productId, unitCents: p.unitCents, qty: p.qty }))]);
/** What the promotions took off a line and off each of its containers, as the price engine reads it. */
export function promoShares(offOf: (key: string) => Cents | undefined, lineId: string, l: PackedLine): { promoCents?: Cents; packPromo?: Record<string, Cents> } {
  const own = offOf(lineId), packs = packLines(l).flatMap((p) => { const c = offOf(packLineKey(lineId, p.id)); return c ? [[p.id, c] as const] : []; });
  return { ...(own ? { promoCents: own } : {}), ...(packs.length ? { packPromo: Object.fromEntries(packs) } : {}) };
}

export const hasPack = (l: PackedLine): boolean => linePacks(l).length > 0;

/** A pack with its bring-your-own count set (none on delivery, or at 0). */
export function withOwn(pack: LinePack, units: number | undefined): LinePack {
  const { own: _own, ...rest } = pack;
  return !pack.fixed && units !== undefined && Number.isInteger(units) && units > 0 ? { ...rest, own: units } : rest;
}

/** A set's chosen parts with the customer's own containers on them, by part. Never more than the units of that part; a part not named has none. */
export function withOwnParts(options: readonly ChosenOption[], lineQty: number, own: Readonly<Record<string, number>> | undefined): ChosenOption[] {
  return options.map((o) => (o.pack ? { ...o, pack: withOwn(o.pack, Math.min(own?.[o.pack.part ?? ""] ?? 0, lineQty * Math.max(1, o.qty))) } : o));
}
/** The bring-your-own counts on a set's parts, by part: the other way round. Undefined when there are none. */
export function ownPartsOf(options: readonly ChosenOption[] | undefined): Record<string, number> | undefined {
  const out = Object.fromEntries((options ?? []).flatMap((o) => (o.pack?.part && o.pack.own ? [[o.pack.part, o.pack.own] as const] : [])));
  return Object.keys(out).length ? out : undefined;
}

/** A line without its containers (they never decide whether the food can be sold). */
export function withoutPacks<L extends { pack?: LinePack; options?: ChosenOption[] }>(l: L): L {
  const { pack: _pack, ...rest } = l;
  return { ...rest, ...(l.options ? { options: l.options.map(({ pack: _p, ...o }) => o) } : {}) } as L;
}

/** What a line's containers come to, a set's parts included. */
export const packCents = (l: PackedLine): Cents => linePacks(l).reduce((n, s) => n + packUnits(s) * Math.max(0, s.pack.unitCents), 0);

/** A stored pack, cleaned: null when it is not a usable one. */
export function cleanPack(p: unknown): LinePack | null {
  const x = p as Partial<LinePack> | null | undefined;
  if (!x || typeof x !== "object" || typeof x.productId !== "string" || !x.productId || typeof x.name !== "string" || !x.name.trim()) return null;
  if (typeof x.unitCents !== "number" || !Number.isInteger(x.unitCents) || x.unitCents < 0) return null;
  return {
    productId: x.productId, name: x.name.trim().slice(0, 80), unitCents: x.unitCents, per: packPer(x.per),
    ...(x.fixed ? { fixed: true } : typeof x.own === "number" && Number.isInteger(x.own) && x.own > 0 ? { own: x.own } : {}),
    ...(typeof x.taxInclusive === "boolean" ? { taxInclusive: x.taxInclusive } : {}), ...(typeof x.taxGroup === "string" && x.taxGroup ? { taxGroup: x.taxGroup } : {}), ...(x.pointsExempt ? { pointsExempt: true } : {}), ...(typeof x.part === "string" && x.part ? { part: x.part.slice(0, 200) } : {}),
  };
}

/**
 * What the kitchen reads under the item (never at order level): the container by the merchant's own name with how many, and the
 * bring-your-own count stated as an instruction. The two always add up to the line's quantity (times the containers in each).
 */
export function packNotes(l: PackedLine): string[] {
  return packEntries(l).map((e) => e.text);
}
/** The same, one entry at a time: whether it is the bring-your-own instruction (shown at least as prominently), and what its containers come to. In a set, each says which item it is for. */
export function packEntries(l: PackedLine & { lineId?: string }, /** What a promotion price took off, by line key (receipts). */ off?: ReadonlyMap<string, Cents>): Array<{ text: string; own: boolean; cents: Cents }> {
  return linePacks(l).flatMap((s) => {
    const units = packUnits(s), own = ownUnits(s), of = s.item ? `${s.item}: ` : "";
    return [...(units > 0 ? [{ text: `${of}${s.pack.name} x${units}`, own: false, cents: units * Math.max(0, s.pack.unitCents) - (off?.get(packLineKey(l.lineId ?? "", s.id)) ?? 0) }] : []), ...(own > 0 ? [{ text: `${of}${BYO_LABEL} x${own}`, own: true, cents: 0 }] : [])];
  });
}

/** One receipt line for all the packaging on a bill, per container product: "Round Tub 500ml 2 x 0.30". */
export function packSummary(lines: ReadonlyArray<PackedLine & { lineId?: string }>, /** What a promotion price took off, by line key: those containers are listed at what they were charged. */ off?: ReadonlyMap<string, Cents>): Array<{ productId: string; name: string; units: number; unitCents: Cents; cents: Cents }> {
  const out = new Map<string, { productId: string; name: string; units: number; unitCents: Cents; cents: Cents }>();
  for (const l of lines) for (const p of packLines(l)) {
    const key = `${p.productId}|${p.unitCents}`;
    const row = out.get(key) ?? { productId: p.productId, name: p.name, units: 0, unitCents: p.unitCents, cents: 0 };
    row.units += p.qty; row.cents += p.qty * p.unitCents - (off?.get(packLineKey(l.lineId ?? "", p.id)) ?? 0);
    out.set(key, row);
  }
  return [...out.values()];
}
