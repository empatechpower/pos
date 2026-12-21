import type { LinePack } from "./packaging.js";
import type { Cents } from "./money.js";

/**
 * Item options: "Hot or cold", "Choose a protein", "Extras (+S$2.00 each)". A choice adds a price DELTA to
 * the item's base price, so the base price stays the lowest variant and a price range is computed, not stored.
 */
export interface OptionChoice {
  id: string;
  name: string;
  /** Added to the item's price (0 for "included"). */
  priceCents: Cents;
  soldOut?: boolean;
  /** A variant's own barcode or SKU (14 Nov handout 1.2: each variant is its own SKU). Scanning it adds the item as this variant. */
  barcode?: string;
  /** Its other barcodes: the same variant from another origin or supplier carries a different code. Any of them adds this variant. No fixed number. */
  moreBarcodes?: string[];
  /** Pre-selected for required single-choice groups. */
  default?: boolean;
  /** Combos: the menu item this choice stands for. Its sold-out state follows that item, and a kitchen ticket prints it as its own item. */
  productId?: string;
  /** An instruction about the item's standard ingredients (14 Nov handout 1.3): No = leave it out, Side = serve it separately, Only = only this one, Lite = less of it. Preparation only: it never changes stock unless mapped in setup. */
  prefix?: OptionPrefix;
  /**
   * "How many" groups: the most of this one choice, when it is fewer than the group's own (Add Noodle once, Add Char Siew twice, in a
   * group where each may otherwise be taken twice). Absent = the group's.
   */
  maxEach?: number;
  /**
   * What this choice costs the shop, on top of the item's own cost (14 Nov handout 1.2 and 1.3: a variant has its own cost, and each
   * modifier option has its own extra price and cost). For reports only.
   */
  costCents?: Cents;
  /**
   * Stock this choice uses on top of the item's own (handout 1.2: Large uses more of the same ingredients; 1.3: an option affects stock
   * only when it has been mapped to an ingredient in setup). Whole numbers in each stock item's own unit. A negative number leaves that
   * much of an ingredient out ("No onion" mapped to the onion it saves); an item's use never goes below zero.
   */
  uses?: Array<{ itemId: string; qty: number }>;
  /**
   * Combos, filled in when the menu is served (never saved with the item): what the part sells for alone on this price list, and the
   * part's own options, which are chosen inside the combo (14 Nov handout 1.5).
   */
  aloneCents?: Cents;
  partOptions?: OptionGroup[];
  /** Combos, filled in when the menu is served: the tax group the part's own item is sold under here ("default" = the standard rate). */
  taxGroup?: string;
  /** Combos, filled in when the menu is served: the container this part is packed in on take-away, when the set is set to use its parts' containers. */
  pack?: LinePack;
  /** In a variant group (a size): how many parts an item of this size is cut into, when it differs from the split group's own number (a small cake in 4, a large one in 8). */
  splitParts?: number;
  /**
   * The variant grid (kickoff specification C3.2 and C3.3; Event Build handout 1.2): an item has at most two variant groups (axes), and
   * each combination of one choice from each is ONE variant with its own price, barcode, cost and stock. The combinations are kept on the
   * choices of the item's FIRST variant group, by the id of the choice in the second ("Medium" holds { iced: ..., hot: ... }). A
   * combination with nothing set here behaves as the two choices added together, as before the grid existed.
   */
  cells?: Record<string, VariantCell>;
}

/** One combination of the two variant axes (Medium + Iced). Whatever is set here stands in place of the two choices' own values added together. */
export interface VariantCell {
  /** What this combination adds to the item's price, in place of the two choices' own top-ups. */
  priceCents?: Cents;
  /** This combination's own barcode or SKU: scanning it adds the item as exactly this variant. */
  barcode?: string;
  /** This combination's other barcodes (see OptionChoice.moreBarcodes). */
  moreBarcodes?: string[];
  /** What this combination costs the shop on top of the item's own cost, in place of the two choices' costs. */
  costCents?: Cents;
  /** The stock this combination uses on top of the item's own, in place of the two choices' own use. */
  uses?: Array<{ itemId: string; qty: number }>;
  soldOut?: boolean;
  /** This combination is not sold at all (there is no Large Hot). */
  off?: boolean;
}

/** Between the two choices of a combination, where one id is needed for it (its price on a price list). Never in an id an editor makes. */
export const CELL_SEP = "+";
export const cellChoiceId = (firstChoiceId: string, secondChoiceId: string): string => `${firstChoiceId}${CELL_SEP}${secondChoiceId}`;

/** The item's two variant axes, when it has exactly two: the first holds the grid. Null for no variants, one axis, or (never valid) more. */
export function variantAxes(groups: readonly OptionGroup[] | undefined): [OptionGroup, OptionGroup] | null {
  const v = (groups ?? []).filter((g) => g.variant && g.kind === "single" && !g.partOf);
  return v.length === 2 ? [v[0]!, v[1]!] : null;
}
/** What is set for one combination, if anything. */
export function variantCell(groups: readonly OptionGroup[] | undefined, firstChoiceId: string, secondChoiceId: string): VariantCell | undefined {
  return variantAxes(groups)?.[0].choices.find((c) => c.id === firstChoiceId)?.cells?.[secondChoiceId];
}
/** Whether a combination can be sold now: both choices and the combination itself are available. */
export function variantPairOpen(groups: readonly OptionGroup[] | undefined, firstChoiceId: string, secondChoiceId: string): boolean {
  const ax = variantAxes(groups);
  if (!ax) return true;
  const a = ax[0].choices.find((c) => c.id === firstChoiceId), b = ax[1].choices.find((c) => c.id === secondChoiceId);
  const cell = a?.cells?.[secondChoiceId];
  return !!a && !!b && !a.soldOut && !b.soldOut && !cell?.off && !cell?.soldOut;
}
/** A variant choice that no combination can be sold with right now (every Large is off or sold out): the screens show it as sold out. */
export function variantDead(groups: readonly OptionGroup[] | undefined, group: Pick<OptionGroup, "id">, choiceId: string): boolean {
  const ax = variantAxes(groups);
  if (!ax || (group.id !== ax[0].id && group.id !== ax[1].id)) return false;
  const first = group.id === ax[0].id;
  return !ax[first ? 1 : 0].choices.some((o) => (first ? variantPairOpen(groups, choiceId, o.id) : variantPairOpen(groups, o.id, choiceId)));
}
/**
 * After one variant axis was picked: if the combination with the other axis's choice is not sold, the other axis moves to its first
 * choice that is (its usual starting choice when that one is), so a tap on "Large" never leaves the customer on a combination that
 * does not exist. The selection is returned unchanged when the combination is fine or nothing else fits.
 */
export function fixVariantPair(groups: readonly OptionGroup[] | undefined, sel: readonly ChosenOptionInput[], pickedGroupId: string): ChosenOptionInput[] {
  const ax = variantAxes(groups);
  const out = [...sel];
  if (!ax || (pickedGroupId !== ax[0].id && pickedGroupId !== ax[1].id)) return out;
  const first = pickedGroupId === ax[0].id;
  const mine = sel.find((s) => s.groupId === pickedGroupId)?.choiceId;
  const other = ax[first ? 1 : 0];
  const theirs = sel.find((s) => s.groupId === other.id)?.choiceId;
  if (!mine) return out;
  const open = (o: string) => (first ? variantPairOpen(groups, mine, o) : variantPairOpen(groups, o, mine));
  if (theirs && open(theirs)) return out;
  const pick = other.choices.find((c) => c.default && open(c.id)) ?? other.choices.find((c) => open(c.id));
  if (!pick) return out;
  return [...out.filter((s) => s.groupId !== other.id), { groupId: other.id, choiceId: pick.id }];
}

export type OptionPrefix = "no" | "side" | "only" | "lite";
export const OPTION_PREFIXES: readonly OptionPrefix[] = ["no", "side", "only", "lite"];
export const PREFIX_LABEL: Record<OptionPrefix, string> = { no: "No", side: "Side", only: "Only", lite: "Lite" };

export interface OptionGroup {
  id: string;
  name: string;
  /** single: pick one. multi: pick any, each at most once. qty: pick any, each several times. */
  kind: "single" | "multi" | "qty";
  /** single groups: exactly one must be chosen. */
  required: boolean;
  /** The item's own variation (Hot/Iced, Small/Big), as opposed to an add-on. Each variant is its own bag line. */
  variant?: boolean;
  /** Most units in total in this group (single is always 1). Defaults: multi = all choices, qty = 10. */
  max?: number;
  /** qty groups: most of any one choice. Default 5. */
  maxEach?: number;
  /** multi / qty groups: fewest units in total (counting quantities). A group with a minimum above 0 must be filled in before the item can be added. */
  min?: number;
  /** multi / qty groups: the first N units picked, in the order they were picked, are free; every later unit pays its own price (handout 1.3). Live: remove a free unit and the earliest paid one becomes free. */
  free?: number;
  /**
   * Split modifiers (Revel's "Allow Split Modifiers", taken past halves): the item is cut into `parts` equal parts (2 = halves, 8 = eight slices) and
   * a choice in this group can go on some of them instead of the whole item. One order line then carries several flavours or toppings.
   *  - a choose-one group: each part takes exactly one choice (flavours of a cake). Required = every part must be given one.
   *  - a choose-any group: a choice goes on the whole item or on any parts (toppings of a pizza); two choices may share a part.
   * Price: a choice on k of n parts costs k/n of its price, unless `fullPrice` (Revel's "Charge Full Price for Split Modifiers") is set.
   * Not for quantity groups or variant groups.
   */
  split?: { parts: number; fullPrice?: boolean };
  /**
   * Combos: this set's allocation (14 Nov handout 1.5), the part of the combo's price that belongs to this set (Main S$7, Side S$3). For
   * reports only: it never changes what the customer pays. Without one, the combo's price is shared by what the parts sell for alone.
   */
  allocCents?: Cents;
  /**
   * Combos: offer this combo when one of this set's items is added on its own (kickoff specification C3.17, "Make it a Meal?"). The
   * customer or cashier may always say no and keep the single item.
   */
  upsell?: boolean;
  /** Set by `shownGroups` on a combo part's own group: the part it belongs to. */
  partOf?: string;
  choices: OptionChoice[];
}

/** Between the ids of a combo's set, the part chosen in it, and one of that part's own option groups. Never in an id an editor makes. */
export const PART_SEP = ">";

/**
 * The groups to show and to price for a selection: the item's own, and under each combo part that is chosen, that part's own option
 * groups (extra cheese on the burger of a meal). A part's group gets an id made of the set, the part and the group, and is named after
 * the part, so a selection, a bag line and a receipt can tell the burger's cheese from anything else. A part's variation (Hot / Iced)
 * is an ordinary choice here: the combo is one bag line whatever its parts are.
 */
export function shownGroups(groups: readonly OptionGroup[] | undefined, sel: readonly ChosenOptionInput[] = []): OptionGroup[] {
  const out: OptionGroup[] = [];
  for (const g of groups ?? []) {
    out.push(g);
    for (const c of g.choices) {
      if (!c.partOptions?.length || !sel.some((s) => s.groupId === g.id && s.choiceId === c.id)) continue;
      for (const sub of c.partOptions) {
        const { variant: _v, split: _s, allocCents: _a, upsell: _u, ...rest } = sub;
        out.push({ ...rest, id: [g.id, c.id, sub.id].join(PART_SEP), name: `${c.name}: ${sub.name}`, partOf: c.productId ?? c.id, choices: sub.choices.map(({ partOptions: _p, aloneCents: _c, taxGroup: _t, ...x }) => x) });
      }
    }
  }
  return out;
}

/**
 * A selection made whole after a change: a newly chosen combo part gets the usual starting choice in each of its own groups that must be
 * answered. Choices made for a part that is no longer chosen are left alone: they are not priced, and come back if the part does.
 */
export function withPartDefaults(groups: readonly OptionGroup[] | undefined, sel: readonly ChosenOptionInput[]): ChosenOptionInput[] {
  const out = [...sel];
  for (const g of shownGroups(groups, sel)) {
    if (!g.partOf || g.kind !== "single" || !g.required || out.some((s) => s.groupId === g.id)) continue;
    const c = g.choices.find((x) => x.default && !x.soldOut) ?? g.choices.find((x) => !x.soldOut);
    if (c) out.push({ groupId: g.id, choiceId: c.id });
  }
  return out;
}

/** The fewest and most parts an item can be cut into. */
export const SPLIT_MIN_PARTS = 2;
export const SPLIT_MAX_PARTS = 16;

/** What the customer or till picks. Only ids and counts: names and prices are filled in by whoever prices the order. */
export interface ChosenOptionInput {
  groupId: string;
  choiceId: string;
  qty?: number;
  /** Split modifiers: the parts this choice is on, numbered from 1 (first half = [1] of 2; slices 1 to 3 of 8 = [1,2,3]). Left out = the whole item. */
  parts?: number[];
}

/** A chosen option with its name and price frozen, as stored on an order line. */
export interface ChosenOption {
  group: string;
  name: string;
  qty: number;
  priceCents: Cents;
  /** Combos: the menu item chosen for this part. */
  productId?: string;
  /** Combos, kept as they were at the sale: what this part sold for alone, and its set's allocation. The combo's price is shared back to the parts from these (`comboAllocation`). */
  aloneCents?: Cents;
  setCents?: Cents;
  /** Combos, kept as it was at the sale: the tax group this part's own item was sold under ("default" = the standard rate). Used where the country taxes a set part by part. */
  taxGroup?: string;
  /** Combos: the container this part is packed in on take-away, with the units of it the customer brings their own for. */
  pack?: LinePack;
  /** A choice made for one part of a combo (the burger's extra cheese): that part's item. */
  partOf?: string;
  /** Kept as they were at the sale: what this choice cost the shop, and the stock it used, for one unit of it. */
  costCents?: Cents;
  uses?: Array<{ itemId: string; qty: number }>;
  /** How many of `qty` fell inside the group's free allowance (charged 0). */
  freeQty?: number;
  prefix?: OptionPrefix;
  /** The item's own variation (Hot / Iced, Small / Large), not an add-on: the receipt prints it under the item's name. */
  variant?: boolean;
  /** Split modifiers: the parts it is on and how many parts the item has. `priceCents` is then what was charged for that share, already worked out. */
  parts?: number[];
  ofParts?: number;
}

/** bad_split: parts given where the group does not split, a part that does not exist, two choose-one choices on the same part, or (required) a part left without a choice. */
export type OptionError = "unknown_option" | "option_sold_out" | "missing_required" | "too_many_options" | "too_few_options" | "bad_option_quantity" | "bad_split";

export const MAX_EACH_DEFAULT = 5;
/** The most of one choice in a "how many" group: its own limit, else the group's, else 5. */
export const eachLimit = (g: Pick<OptionGroup, "maxEach">, c?: Pick<OptionChoice, "maxEach">): number => c?.maxEach ?? g.maxEach ?? MAX_EACH_DEFAULT;
export const QTY_MAX_DEFAULT = 10;

export type Resolved = { ok: true; options: ChosenOption[]; extraCents: Cents; key: string } | { ok: false; error: OptionError; groupId?: string };

/** How many parts a split group's item is cut into for this selection: the chosen size's own number when it has one, else the group's. */
export function splitPartsFor(groups: readonly OptionGroup[] | undefined, group: OptionGroup, input: readonly ChosenOptionInput[] = []): number {
  for (const g of groups ?? []) {
    if (!g.variant) continue;
    const c = g.choices.find((x) => x.splitParts && input.some((s) => s.groupId === g.id && s.choiceId === x.id));
    if (c?.splitParts) return c.splitParts;
  }
  return group.split?.parts ?? 1;
}

/**
 * What each split choice in one group costs: k of n parts is k/n of the price. Shares rarely divide into whole cents, so the group's shares are
 * rounded together by largest remainder: they add up to the rounded total of the exact shares, and no share is more than a cent from its own.
 * (The same method as combo allocation: money is whole cents and the parts must add up.) Earlier picks win a tie.
 */
export function splitShares(items: ReadonlyArray<{ priceCents: Cents; parts: number; ofParts: number }>): Cents[] {
  const exact = items.map((i) => (i.priceCents * i.parts) / i.ofParts);
  const out = exact.map((x) => Math.floor(x + 1e-9));
  let left = Math.round(exact.reduce((n, x) => n + x, 0)) - out.reduce((n, x) => n + x, 0);
  const order = exact.map((x, i) => ({ i, frac: x - Math.floor(x + 1e-9) })).filter((x) => x.frac > 1e-9).sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (const o of order) { if (left <= 0) break; out[o.i]! += 1; left -= 1; }
  return out;
}

/**
 * Check a selection against the item's option groups and price it. The same call runs on the server
 * (what is charged) and in the app (the live total), so they cannot disagree.
 */
export function resolveOptions(groups: readonly OptionGroup[] | undefined, input: readonly ChosenOptionInput[] = []): Resolved {
  if (!groups?.some((g) => g.choices.some((c) => c.partOptions?.length))) return resolveFlat(groups, input);
  // A combo whose parts have options of their own: those groups count while their part is chosen, and are passed over while it is not.
  const shown = shownGroups(groups, input);
  const ids = new Set(shown.map((g) => g.id));
  return resolveFlat(shown, input.filter((s) => ids.has(s.groupId) || !s.groupId.includes(PART_SEP)));
}

function resolveFlat(groups: readonly OptionGroup[] | undefined, input: readonly ChosenOptionInput[] = []): Resolved {
  const byGroup = new Map<string, Map<string, number>>();
  const freeBy = new Map<string, Map<string, number>>(); // group -> choice -> units that fell inside the free allowance
  const freeLeft = new Map<string, number>();
  const partsBy = new Map<string, Map<string, number[]>>(); // group -> choice -> the parts it is on (split choices only)
  for (const sel of input) {
    const group = groups?.find((g) => g.id === sel.groupId);
    const choice = group?.choices.find((c) => c.id === sel.choiceId);
    if (!group || !choice) return { ok: false, error: "unknown_option", groupId: sel.groupId };
    const qty = sel.qty ?? 1;
    if (!Number.isInteger(qty) || qty < 1) return { ok: false, error: "bad_option_quantity", groupId: group.id };
    if (choice.soldOut) return { ok: false, error: "option_sold_out", groupId: group.id };
    if (sel.parts !== undefined) {
      const n = group.split && group.kind !== "qty" && !group.variant ? splitPartsFor(groups, group, input) : 0;
      const ps = [...new Set(sel.parts)];
      if (!n || qty !== 1 || !ps.length || ps.length !== sel.parts.length || ps.some((x) => !Number.isInteger(x) || x < 1 || x > n)) return { ok: false, error: "bad_split", groupId: group.id };
      const pm = partsBy.get(group.id) ?? new Map<string, number[]>();
      const have = pm.get(choice.id);
      // The same choice named twice with different parts is one choice on all of them; naming a part twice is a mistake.
      if (have?.some((x) => ps.includes(x))) return { ok: false, error: "bad_split", groupId: group.id };
      pm.set(choice.id, [...(have ?? []), ...ps].sort((a, b) => a - b));
      partsBy.set(group.id, pm);
      if (have) continue; // already counted as one unit of this group
    } else if (partsBy.get(group.id)?.has(choice.id)) return { ok: false, error: "bad_split", groupId: group.id }; // on the whole item AND on some parts
    const m = byGroup.get(group.id) ?? new Map<string, number>();
    if (sel.parts === undefined && m.has(choice.id) && partsBy.get(group.id)?.has(choice.id)) return { ok: false, error: "bad_split", groupId: group.id };
    m.set(choice.id, (m.get(choice.id) ?? 0) + qty);
    byGroup.set(group.id, m);
    // The free allowance is used up in the order the units were picked, one unit at a time.
    if (group.kind !== "single" && (group.free ?? 0) > 0) {
      const left = freeLeft.get(group.id) ?? group.free!;
      const used = Math.min(left, qty);
      freeLeft.set(group.id, left - used);
      if (used > 0) {
        const f = freeBy.get(group.id) ?? new Map<string, number>();
        f.set(choice.id, (f.get(choice.id) ?? 0) + used);
        freeBy.set(group.id, f);
      }
    }
  }

  const options: ChosenOption[] = [];
  const made = new Map<string, ChosenOption>(); // "group\u0000choice" -> the line it became
  const keyParts: string[] = [];
  let extra = 0;
  for (const g of groups ?? []) {
    const picked = byGroup.get(g.id);
    const split = partsBy.get(g.id);
    const n = split ? splitPartsFor(groups, g, input) : 0;
    // A choice on every part is simply on the whole item.
    if (split) for (const [cid, ps] of [...split]) if (ps.length === n) split.delete(cid);
    const total = picked ? [...picked.values()].reduce((x, q) => x + q, 0) : 0;
    if (g.kind === "single") {
      if (split?.size) {
        // Each part takes one choice: nothing on the whole item beside them, no part given twice, and (required) no part left empty.
        if (total !== split.size) return { ok: false, error: "bad_split", groupId: g.id };
        const all = [...split.values()].flat();
        if (new Set(all).size !== all.length) return { ok: false, error: "bad_split", groupId: g.id };
        if (g.required && all.length !== n) return { ok: false, error: "missing_required", groupId: g.id };
      } else {
        if (total > 1) return { ok: false, error: "too_many_options", groupId: g.id };
        if (total === 0 && g.required) return { ok: false, error: "missing_required", groupId: g.id };
      }
    } else {
      const max = g.max ?? (g.kind === "multi" ? g.choices.length : QTY_MAX_DEFAULT);
      if (total > max) return { ok: false, error: "too_many_options", groupId: g.id };
      if (total < (g.min ?? 0)) return { ok: false, error: "too_few_options", groupId: g.id };
      for (const [cid, q] of picked ?? []) {
        if (g.kind === "multi" && q > 1) return { ok: false, error: "bad_option_quantity", groupId: g.id };
        if (g.kind === "qty" && q > eachLimit(g, g.choices.find((c) => c.id === cid))) return { ok: false, error: "bad_option_quantity", groupId: g.id };
      }
    }
    // What each split choice is charged: its share of the price, the group's shares rounded together (unless the shop charges the full price).
    const splitChoices = g.choices.filter((c) => picked?.get(c.id) && split?.has(c.id));
    const shares = g.split?.fullPrice ? splitChoices.map((c) => c.priceCents) : splitShares(splitChoices.map((c) => ({ priceCents: c.priceCents, parts: split!.get(c.id)!.length, ofParts: n })));
    for (const c of g.choices) {
      const q = picked?.get(c.id);
      if (!q) continue;
      const free = freeBy.get(g.id)?.get(c.id) ?? 0;
      const ps = split?.get(c.id);
      const price = ps ? shares[splitChoices.indexOf(c)]! : c.priceCents;
      options.push({ group: g.name, name: c.name, qty: q, priceCents: price, ...(c.productId ? { productId: c.productId } : {}), ...(c.productId && !g.partOf && c.aloneCents !== undefined ? { aloneCents: c.aloneCents } : {}), ...(c.productId && !g.partOf && g.allocCents !== undefined ? { setCents: g.allocCents } : {}), ...(c.productId && !g.partOf && c.taxGroup ? { taxGroup: c.taxGroup } : {}), ...(c.productId && !g.partOf && c.pack ? { pack: { ...c.pack, part: `${g.id}:${c.id}` } } : {}), ...(g.partOf ? { partOf: g.partOf } : {}), ...(c.costCents ? { costCents: c.costCents } : {}), ...(c.uses?.length ? { uses: c.uses } : {}), ...(free ? { freeQty: free } : {}), ...(c.prefix ? { prefix: c.prefix } : {}), ...(g.variant ? { variant: true } : {}), ...(ps ? { parts: ps, ofParts: n } : {}) });
      made.set(`${g.id}\u0000${c.id}`, options[options.length - 1]!);
      extra += price * (q - free);
      keyParts.push(`${g.id}:${c.id}:${q}${ps ? `@${ps.join(".")}/${n}` : ""}`);
    }
  }
  // The variant grid: one choice from each of the two axes is ONE variant. What is set for that combination stands in place of the two
  // choices' own values: it is carried on the first axis's line, and the second's line then carries none, so sums are right everywhere.
  const axes = variantAxes(groups);
  if (axes) {
    const pickOf = (g: OptionGroup) => { const m = byGroup.get(g.id); return m?.size === 1 ? g.choices.find((c) => m.has(c.id)) : undefined; };
    const a = pickOf(axes[0]), b = pickOf(axes[1]);
    const cell = a && b ? a.cells?.[b.id] : undefined;
    const oa = a && made.get(`${axes[0].id}\u0000${a.id}`), ob = b && made.get(`${axes[1].id}\u0000${b.id}`);
    if (cell && oa && ob) {
      if (cell.off || cell.soldOut) return { ok: false, error: "option_sold_out", groupId: axes[1].id };
      if (cell.priceCents !== undefined) { extra += cell.priceCents - oa.priceCents - ob.priceCents; oa.priceCents = cell.priceCents; ob.priceCents = 0; }
      if (cell.costCents !== undefined) { if (cell.costCents) oa.costCents = cell.costCents; else delete oa.costCents; delete ob.costCents; }
      if (cell.uses !== undefined) { if (cell.uses.length) oa.uses = cell.uses; else delete oa.uses; delete ob.uses; }
    }
  }
  return { ok: true, options, extraCents: extra, key: keyParts.join("|") };
}

const allParts = (n: number) => Array.from({ length: n }, (_, i) => i + 1);
const tidy = (parts: number[]) => [...new Set(parts)].sort((a, b) => a - b);

/**
 * A screen's tap on a choice in a split group, with the parts picked on the diagram (`active`; none = the whole item). Returns the new selection.
 *  - choose-one group (flavours): the choice takes those parts, and whatever was on them gives them up. On the whole item it replaces everything
 *    (or, already there and not required, comes off).
 *  - choose-any group (toppings): the choice goes on those parts, or comes off them if it was already on all of them. On the whole item it toggles.
 * The choice keeps its place in the selection, so a free allowance still follows the order things were first picked.
 */
export function pickSplit(groups: readonly OptionGroup[] | undefined, sel: readonly ChosenOptionInput[], group: OptionGroup, choiceId: string, active: readonly number[]): ChosenOptionInput[] {
  const n = splitPartsFor(groups, group, sel);
  const want = tidy(active.filter((p) => Number.isInteger(p) && p >= 1 && p <= n));
  const whole = want.length === 0 || want.length === n;
  const isMine = (s: ChosenOptionInput) => s.groupId === group.id && s.choiceId === choiceId;
  const mine = sel.find(isMine);
  const entry = (parts: number[]): ChosenOptionInput => ({ groupId: group.id, choiceId, ...(parts.length === n ? {} : { parts }) });
  const place = (list: ChosenOptionInput[], e: ChosenOptionInput | null): ChosenOptionInput[] => {
    const at = sel.findIndex(isMine);
    const before = at < 0 ? list.length : sel.slice(0, at).filter((s) => list.includes(s)).length;
    const out = [...list];
    if (e) out.splice(Math.min(before, out.length), 0, e);
    return out;
  };
  if (group.kind === "single") {
    const outside = sel.filter((s) => s.groupId !== group.id);
    if (whole) return mine && !mine.parts && !group.required ? outside : [...outside, entry(allParts(n))];
    // The other choices of this group give up the parts being taken; one left with none comes off.
    const kept = sel.flatMap((s): ChosenOptionInput[] => {
      if (s.groupId !== group.id) return [s];
      if (isMine(s)) return [];
      const left = (s.parts ?? allParts(n)).filter((p) => !want.includes(p));
      return left.length ? [{ groupId: s.groupId, choiceId: s.choiceId, ...(left.length === n ? {} : { parts: left }) }] : [];
    });
    return [...kept, entry(tidy([...(mine ? mine.parts ?? allParts(n) : []), ...want]))];
  }
  const others = sel.filter((s) => !isMine(s));
  if (whole) return mine && !mine.parts ? others : place(others, entry(allParts(n)));
  const have = mine ? mine.parts ?? allParts(n) : [];
  const parts = want.every((p) => have.includes(p)) ? have.filter((p) => !want.includes(p)) : tidy([...have, ...want]);
  return place(others, parts.length ? entry(parts) : null);
}

/** After the size changes: choices placed on parts are dropped when the new size is cut into a different number of parts (their part numbers no longer mean the same). */
export function keepValidSplits(groups: readonly OptionGroup[] | undefined, before: readonly ChosenOptionInput[], after: readonly ChosenOptionInput[]): ChosenOptionInput[] {
  return after.filter((s) => {
    if (!s.parts) return true;
    const g = groups?.find((x) => x.id === s.groupId);
    return !!g && splitPartsFor(groups, g, before) === splitPartsFor(groups, g, after);
  });
}

/** Which choice each part of a choose-one split group has so far (part number -> choice id); a part with nothing is left out. */
export function partsMap(groups: readonly OptionGroup[] | undefined, sel: readonly ChosenOptionInput[], group: OptionGroup): Map<number, string[]> {
  const n = splitPartsFor(groups, group, sel);
  const out = new Map<number, string[]>();
  for (const s of sel) if (s.groupId === group.id) for (const p of s.parts ?? allParts(n)) out.set(p, [...(out.get(p) ?? []), s.choiceId]);
  return out;
}

/** The selection a customer starts with: the default (or first available) choice of each required single group. */
export function defaultSelection(groups: readonly OptionGroup[] | undefined): ChosenOptionInput[] {
  const out: ChosenOptionInput[] = [];
  for (const g of groups ?? []) {
    if (g.kind !== "single" || !g.required) continue;
    const c = g.choices.find((x) => x.default && !x.soldOut) ?? g.choices.find((x) => !x.soldOut);
    if (c) out.push({ groupId: g.id, choiceId: c.id });
  }
  // Two variant axes: start on a combination that is sold (the first axis's starting choice, with the nearest choice of the second that goes with it).
  const ax = variantAxes(groups);
  if (ax) {
    const fixed = fixVariantPair(groups, out, ax[0].id);
    const a = fixed.find((s) => s.groupId === ax[0].id)?.choiceId, b = fixed.find((s) => s.groupId === ax[1].id)?.choiceId;
    if (a && b && variantPairOpen(groups, a, b)) return withPartDefaults(groups, fixed);
    for (const x of ax[0].choices) for (const y of ax[1].choices) if (variantPairOpen(groups, x.id, y.id)) return withPartDefaults(groups, [...out.filter((s) => s.groupId !== ax[0].id && s.groupId !== ax[1].id), { groupId: ax[0].id, choiceId: x.id }, { groupId: ax[1].id, choiceId: y.id }]);
  }
  return withPartDefaults(groups, out);
}

/** Lowest and highest price from the required single-choice groups (e.g. Hot S$2.20 to Cold S$3.00). Extras are not counted. */
export function priceRange(baseCents: Cents, groups: readonly OptionGroup[] | undefined): [Cents, Cents] {
  let lo = baseCents;
  let hi = baseCents;
  // Two variant axes are one choice of a combination: the range is over the combinations that are sold, each at its own price.
  const ax = variantAxes(groups);
  if (ax) {
    const pairs = ax[0].choices.flatMap((a) => ax[1].choices.filter((b) => variantPairOpen(groups, a.id, b.id)).map((b) => a.cells?.[b.id]?.priceCents ?? a.priceCents + b.priceCents));
    if (pairs.length) { lo += Math.min(...pairs); hi += Math.max(...pairs); }
  }
  for (const g of groups ?? []) {
    if (g.kind !== "single" || !g.required || (ax && (g.id === ax[0].id || g.id === ax[1].id))) continue;
    const deltas = g.choices.filter((c) => !c.soldOut).map((c) => c.priceCents);
    if (!deltas.length) continue;
    lo += Math.min(...deltas);
    hi += Math.max(...deltas);
  }
  return [lo, hi];
}

/** Short lines describing a line's options, for tickets and receipts: "Cold", "Sunny Side Egg x2". */
export function optionLines(options: readonly ChosenOption[] | undefined): string[] {
  return (options ?? []).map((o) => {
    const name = `${o.prefix ? `${PREFIX_LABEL[o.prefix]} ${o.name}` : o.name}${o.parts && o.ofParts ? ` (${partsLabel(o.parts, o.ofParts)})` : ""}`;
    // A choice made for one part of a combo says which part: "Extra Cheese (Beef Burger)".
    const of = o.partOf && o.group.includes(": ") ? ` (${o.group.slice(0, o.group.indexOf(": "))})` : "";
    return `${o.qty > 1 ? `${name} x${o.qty}` : name}${of}`;
  });
}

/**
 * Which parts a split choice is on, in words: "1st half" / "2nd half" for an item cut in two (Revel's wording); otherwise the part numbers with
 * runs joined, out of how many: "1-3 of 8", "1, 3, 5-6 of 8". The kitchen reads this to know where each flavour goes.
 */
export function partsLabel(parts: readonly number[], ofParts: number): string {
  const ps = [...parts].sort((a, b) => a - b);
  if (ofParts === 2 && ps.length === 1) return ps[0] === 1 ? "1st half" : "2nd half";
  const runs: string[] = [];
  for (let i = 0; i < ps.length; i++) {
    let j = i;
    while (j + 1 < ps.length && ps[j + 1] === ps[j]! + 1) j++;
    runs.push(j > i ? `${ps[i]}-${ps[j]}` : `${ps[i]}`);
    i = j;
  }
  return `${runs.join(", ")} of ${ofParts}`;
}

/** A combo is an item whose choices stand for other menu items (a main, a side, a drink). */
export const isCombo = (groups: readonly OptionGroup[] | undefined): boolean => !!groups?.some((g) => g.choices.some((c) => c.productId));

/**
 * What a combo costs if each part were bought alone, against the combo's price: the saving shown to customers.
 * `priceOf` gives an item's own price (null if it has none). Parts with a surcharge count at their own price too,
 * so the saving is measured on the default choices.
 */
export function comboSaving(baseCents: Cents, groups: readonly OptionGroup[] | undefined, priceOf: (productId: string) => Cents | null): Cents {
  let alone = 0;
  let paid = baseCents;
  for (const g of groups ?? []) {
    if (g.kind !== "single" || !g.required || !g.choices.some((c) => c.productId)) continue;
    const c = g.choices.find((x) => x.default && !x.soldOut) ?? g.choices.find((x) => !x.soldOut);
    const own = c?.productId ? priceOf(c.productId) : null;
    if (!c || own === null) return 0;
    alone += own;
    paid += c.priceCents;
  }
  return Math.max(0, alone - paid);
}

/** A chosen option that is one of a combo's parts (not a choice made for a part). */
export const isComboPart = (o: Pick<ChosenOption, "productId" | "partOf">): boolean => !!o.productId && !o.partOf;

/**
 * Combo allocation (14 Nov handout 1.5, the one method): what was charged for a combo line, shared back to its parts for reporting.
 *  - Each set first receives its set allocation, split inside the set by what its chosen parts sell for alone (equally when none of
 *    them has a price: kickoff specification C3.15).
 *  - Any difference from what was charged (upgrades, the parts' own options, a combo price that differs from the sets' figures) is
 *    spread over all the parts by what they sell for alone.
 *  - Shares are whole cents rounded by largest remainder, so they add up exactly to the charge. Earlier parts win a tie.
 * A set that was skipped has no part here, so it gets nothing. The figures are the ones kept on the line at the sale; for a line sold
 * before they were kept, `aloneOf` gives the part's price as it is now. With no prices at all the parts share equally. A share is never
 * below zero: if the sets' figures come to more than was charged, the charge is simply shared by the parts' own prices. A line that is
 * not a combo gives an empty list.
 */
export function comboAllocation(line: { qty: number; unitCents: Cents; options?: readonly ChosenOption[] }, aloneOf: (productId: string) => Cents | null = () => null): Array<{ productId: string; name: string; qty: number; cents: Cents }> {
  const parts = (line.options ?? []).filter(isComboPart);
  if (!parts.length) return [];
  const charged = Math.max(0, line.unitCents * line.qty);
  let weights = parts.map((o) => Math.max(0, o.aloneCents ?? aloneOf(o.productId!) ?? 0) * Math.max(1, o.qty));
  if (weights.every((w) => w === 0)) weights = parts.map((o) => Math.max(1, o.qty));
  const all = weights.reduce((n, w) => n + w, 0);
  // Each set's figure (for every unit of the line), split inside the set by the parts' own prices.
  const sets = new Map<string, { cents: Cents; weight: number; units: number }>();
  parts.forEach((o, i) => {
    if (o.setCents === undefined) return;
    const x = sets.get(o.group) ?? { cents: Math.max(0, o.setCents) * line.qty, weight: 0, units: 0 };
    x.weight += weights[i]!;
    x.units += Math.max(1, o.qty);
    sets.set(o.group, x);
  });
  const first = parts.map((o, i) => { const x = o.setCents === undefined ? undefined : sets.get(o.group); return x ? (x.weight > 0 ? (x.cents * weights[i]!) / x.weight : (x.cents * Math.max(1, o.qty)) / x.units) : 0; });
  const difference = charged - first.reduce((n, x) => n + x, 0);
  let exact = first.map((x, i) => x + (difference * weights[i]!) / all);
  if (exact.some((x) => x < 0)) exact = weights.map((w) => (charged * w) / all);
  const cents = exact.map((x) => Math.floor(x + 1e-9));
  let left = charged - cents.reduce((n, x) => n + x, 0);
  const order = exact.map((x, i) => ({ i, frac: x - Math.floor(x + 1e-9) })).sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (const o of order) { if (left <= 0) break; cents[o.i]! += 1; left -= 1; }
  return parts.map((o, i) => ({ productId: o.productId!, name: o.name, qty: line.qty * Math.max(1, o.qty), cents: cents[i]! }));
}

/**
 * Split a combo order line into one line per part, so each part goes to the printer for its own kind of item
 * (the drink to the drink printer, the burger to the kitchen). Choices that are not parts (a "no ice" note) stay with the first part.
 * A line that is not a combo comes back unchanged. Part line ids are the combo's id plus "#n".
 */
export function splitComboLine<L extends { lineId: string; productId: string; name: string; qty: number; unitCents: Cents; options?: ChosenOption[]; pack?: LinePack; setPack?: { name: string; qty: number; pack: LinePack } }>(line: L): L[] {
  const parts = (line.options ?? []).filter(isComboPart);
  if (!parts.length) return [line];
  // A choice made for one part goes to the kitchen with that part, under its own group's name; the rest stay with the first part.
  const own = (o: ChosenOption) => (line.options ?? []).filter((x) => x.partOf === o.productId && x.group.startsWith(`${o.name}: `)).map(({ partOf: _p, ...x }) => ({ ...x, group: x.group.slice(o.name.length + 2) }));
  const taken = new Set(parts.flatMap((o) => (line.options ?? []).filter((x) => x.partOf === o.productId && x.group.startsWith(`${o.name}: `))));
  const others = (line.options ?? []).filter((o) => !isComboPart(o) && !taken.has(o));
  // Packaging: each part goes with its own container; the set's own container is there once, with the first part.
  const { pack: setPack, setPack: _s, ...rest } = line;
  return parts.map((o, i) => ({
    ...(rest as L),
    ...(o.pack ? { pack: o.pack } : {}),
    ...(setPack && i === 0 ? { setPack: { name: line.name, qty: line.qty, pack: setPack } } : {}),
    lineId: `${line.lineId}#${i}`,
    productId: o.productId!,
    name: o.name,
    qty: line.qty * o.qty,
    unitCents: 0,
    options: [{ group: "Combo", name: line.name, qty: 1, priceCents: 0 }, ...own(o), ...(i === 0 ? others : [])],
  }));
}
