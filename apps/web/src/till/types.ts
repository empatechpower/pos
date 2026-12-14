import { linePacks, withOwn, withOwnParts, type BuildInput, type ChosenOption, type ChosenOptionInput, type LinePack, type MenuEntry, type PackSlot, type StoredBuild } from "@pos/core";

export interface BagLine {
  /** The item and its chosen options: the same item with different options is a different line. */
  key: string;
  /** Sold by weight: the grams weighed (one line per weighing, quantity 1, at the weighed price) and whether they were typed. */
  weight?: { grams: number; manual?: boolean };
  item: MenuEntry;
  qty: number;
  /** A free product a promotion added at 0 (already on the order): the promotion's id. */
  promoGift?: string;
  selection: ChosenOptionInput[];
  options: ChosenOption[];
  /**
   * Build-your-own: what was picked (ids and quantities, in the order picked) and the priced, frozen result that goes on the order.
   * `options` then holds the same picks as lines for the ticket only; the order records the build, not those lines.
   */
  build?: BuildInput;
  stored?: StoredBuild;
  /** One unit, options included. */
  unitCents: number;
  /** Priced at the item's member price, because a member is attached to the order. */
  memberPriced?: boolean;
  /** A price set by hand for this line (the list price stays in `unitCents`), and discounts given on it. */
  override?: { unitCents: number; reason: string; approver?: { id: string; name: string } };
  discounts?: Array<{ id: string; kind: "percent" | "amount"; value: number; reason: string; approver?: { id: string; name: string }; existing?: boolean }>;
  /** Take-away: units of this line the customer brings their own container for (no container is charged or used for them). */
  own?: number;
  /** The same for a set's parts that carry containers of their own, by part. */
  ownParts?: Record<string, number>;
  /** A note for the kitchen on this item ("no ice"). */
  note?: string;
  /** Table service: 1 Starter, 2 Main, 3 Dessert; and the seat it is for (split by seat). */
  course?: number;
  seat?: number;
  /** Sold through another dining channel than the order's (its price came from that channel's pricebook). */
  channelId?: string;
  channelName?: string;
  /** Held back from the kitchen until it is fired by hand. */
  hold?: boolean;
  /** An item that is not on the menu, added by a manager with a name and price of their own. */
  extra?: boolean;
  /** Already sent to the kitchen as this line of the open order: it cannot be changed here, only added to. */
  sent?: { lineId: string };
}
/** A fee on the whole order (a percentage of the items, or a fixed amount). `existing` = already on the order. */
export type TillFee = { id: string; kind: "percent" | "amount"; value: number; label: string; existing?: boolean };
export type BillDiscount = { id: string; kind: "percent" | "amount"; value: number; reason: string; approver?: { id: string; name: string }; existing?: boolean };
export const effUnit = (b: BagLine) => b.override?.unitCents ?? b.unitCents;
/** The take-away container the system puts on a line (nobody keys it): the item's own, on its channel, less the units the customer brings a container for. */
export const packOf = (b: BagLine): LinePack | undefined => {
  if (b.extra || !b.item.pack) return undefined;
  return withOwn(b.item.pack, Math.min(b.own ?? 0, b.qty));
};
/** The line's choices, a set's parts with the customer's own containers counted on them. */
export const optionsOf = (b: BagLine): ChosenOption[] => (b.options.some((o) => o.pack) ? withOwnParts(b.options, b.qty, b.ownParts) : b.options);
/** Every container on a line with the item it belongs to: the item's (or set's) own, then its parts'. */
export const packsOf = (b: BagLine): PackSlot[] => linePacks({ qty: b.qty, pack: packOf(b), options: optionsOf(b) });

/** An order put aside ("held") so another can be taken; it comes back exactly as it was. */
/** The tax taken off an order at the till (Add/Remove Tax), with why. `existing` = already written to the order. */
export interface TaxOff { reason: string; existing?: boolean; /** Who allowed it, when the person at the till may not take the tax off on their own. */ approver?: { id: string; name: string } }

export interface HeldOrder {
  taxOff?: TaxOff | null;
  id: string;
  savedAt: number;
  bag: BagLine[];
  billDiscounts: BillDiscount[];
  orderNote: string;
  channelId: string;
  spot: string;
  pax: number;
  customerId: string;
  /** The open order this was taken from, when it is changes to a sent order. */
  orderId?: string;
  fees?: TillFee[];
  /** A promo code or a member's voucher chosen for this order (nothing is used up until it is paid). */
  coupon?: { code: string; title: string; kind: "percent" | "amount"; value: number; minSpendCents: number; memberVoucher?: { id: string; productIds: string[]; categories: string[] } };
}

/**
 * A held (parked) order left from an earlier day: how long it has waited, in words, or nothing for one parked today. Parked orders must
 * not age unnoticed (Kickoff C2.10: expiry warning; the Waffle recording showed orders parked for weeks).
 */
export function heldSince(savedAt: number, now = Date.now()): string | null {
  const day = (ms: number) => { const d = new Date(ms); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };
  const days = Math.round((day(now) - day(savedAt)) / 86_400_000);
  if (days < 1) return null;
  return `since ${new Date(savedAt).toLocaleDateString("en-GB", { day: "numeric", month: "short" })} · ${days === 1 ? "yesterday" : `${days} days`}`;
}
