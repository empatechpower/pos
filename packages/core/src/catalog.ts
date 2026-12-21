import { SET_PACKAGING, packPer, setPackagingOf, type LinePack, type SetPackaging } from "./packaging.js";
import { validateProductStock, type ProductStock } from "./stock.js";
import type { Cents } from "./money.js";
import { hasBuilder, validateBuilderSpec, type BuilderSpec } from "./builder.js";
import { CELL_SEP, OPTION_PREFIXES, PART_SEP, SPLIT_MAX_PARTS, SPLIT_MIN_PARTS, cellChoiceId, defaultSelection, isCombo, resolveOptions, variantAxes, withPartDefaults, type ChosenOptionInput, type OptionGroup } from "./options.js";
import type { Availability } from "./windows.js";
import type { Promotion } from "./promotions.js";

/**
 * Catalog: what is sold, the price lists it is sold under, and the channels (dining / fulfilment
 * options) it is sold through. One pure resolver decides the price for a given outlet + channel,
 * and it runs identically on the server and on a device with no network.
 *
 * Precedence for "which pricebook applies", most specific first:
 *   1. assigned to this outlet AND this channel   (Regal, Take away)
 *   2. assigned to this channel, any outlet       (Grab, everywhere)
 *   3. assigned to this outlet, any channel       (LIDO, everything)
 *   4. the merchant's default pricebook
 *
 * A Price Zone (HQ's thin layer, Q&A A-3) is a named group of outlets; per channel it points at one pricebook. It slots in after
 * the outlet's own assignment of the same kind: zone + channel after (1), zone for any channel after (3). Prices still live only in pricebooks.
 * Only the winning pricebook is ever consulted. A product with no price in it is NOT sold in that
 * context and no other pricebook's price is substituted (spec A-1). The pricebook's `missing`
 * setting only decides whether such a product is hidden from the menu or shown but blocked.
 */

export interface Product {
  id: string;
  name: string;
  category: string;
  /** An optional second level inside the category (Category -> Subcategory -> Item). Absent = directly in the category. */
  subcategory?: string;
  /** Its barcode or SKU: the till adds the item when this is scanned or typed. */
  barcode?: string;
  /**
   * Its other barcodes. One item can carry many (the same drink from different origins has a different code on each): there is no fixed
   * number. Any of them adds the item. The same code may also be on more than one item; the till then asks which one.
   */
  moreBarcodes?: string[];
  soldOut?: boolean;
  pointsExempt?: boolean;
  /** This item's price already includes tax (overrides the merchant default). */
  taxInclusive?: boolean;
  /** Its tax group, when it is not taxed at the default GST rate (see PricingConfig.taxGroups). */
  taxGroup?: string;
  /** Carries the container deposit (BCRS, S$0.10 each). Set on the item; never guessed from its name when it is sold. */
  bcrs?: boolean;
  /** Containers in one of this item when the deposit applies (a 6-pack of cans = 6): the deposit is charged on each. Missing = 1. */
  bcrsUnits?: number;
  /** A line or two shown under the name. */
  description?: string;
  /** The name in another language, e.g. the Chinese name. */
  altName?: string;
  /** The merchant's own name for this item in each language (code -> name), e.g. { zh: "咖椰面包" }. Never machine-translated on the fly; a language with no entry shows `name`. */
  names?: Record<string, string>;
  /** A build-your-own product: groups with rules and allowances (see builder.ts). A product has options OR a builder, not both. */
  builder?: BuilderSpec;
  /** What one unit of this product uses up: its own stock item (finished stock) or a recipe's ingredients. Absent = not tracked. */
  stock?: ProductStock;
  /** Computed for an outlet when its menu is read (never stored): orderable, available later (with the next opening), sold out. */
  availability?: Availability;
  /** 0 or absent = no photo. Changes whenever the photo does, so devices refetch it. */
  imageVersion?: number;
  /** Hot/cold, protein, extras... Prices here are deltas on top of the pricebook's price. */
  options?: OptionGroup[];
  /**
   * Sold by weight: its price in every pricebook is per kilogram, and each sale is weighed (the shop's scale, or the weight typed at the
   * till). Not sold online or at the kiosk, where nothing can be weighed. See weight.ts.
   */
  byWeight?: boolean;
  /**
   * A notice-only item: it shows on the till, and tapping it shows this text and stops. It is never sold (no price is asked for, nothing
   * goes on the order), and it is not shown online or at the kiosk. For a service the shop offers but does not ring up here yet.
   */
  notice?: string;
  /** Sold only from / until these moments (ms; until excluded): a seasonal item. Outside them it is not sold anywhere. */
  sellFrom?: number;
  sellUntil?: number;
  /**
   * An outlet's own dates for this item, by outlet id: each outlet manages its own. Where an outlet has an entry, it replaces the brand's
   * dates above at that outlet (no `until` = sold there with no end). Outlets without one follow the brand's.
   */
  outletSell?: Record<string, { from?: number; until?: number }>;
  /**
   * Take-away packaging (packaging.ts): the container product this item is packed in, and how many go with one of it (missing = 1). On a
   * take-away or delivery line the system attaches the container by itself. No link = no container and no charge.
   */
  packagingProductId?: string;
  containersPerUnit?: number;
  /** A set (combo): whose containers it carries on take-away (missing = "set", the set's own only). */
  setPackaging?: SetPackaging;
  /** A container: managed by the system, never on the selling screen or the online menu, never sold as a line of its own. */
  systemManaged?: boolean;
  /** An open-price item: it has no price of its own, the cashier types one at each sale. Till only (never online or at a kiosk). */
  openPrice?: boolean;
}

/** The dates an item is sold between at one outlet: the outlet's own when it has set them, otherwise the brand's. */
export function sellDatesAt(p: Pick<Product, "sellFrom" | "sellUntil" | "outletSell">, outletId: string | undefined): { from?: number; until?: number; own: boolean } {
  const o = outletId !== undefined ? p.outletSell?.[outletId] : undefined;
  if (o) return { ...(o.from !== undefined ? { from: o.from } : {}), ...(o.until !== undefined ? { until: o.until } : {}), own: true };
  return { ...(p.sellFrom !== undefined ? { from: p.sellFrom } : {}), ...(p.sellUntil !== undefined ? { until: p.sellUntil } : {}), own: false };
}

export interface Pricebook {
  id: string;
  name: string;
  /** productId → price in cents. A product that is absent has no price in this book. */
  prices: Record<string, Cents>;
  /** A product with no price here can never be ordered; this decides whether it is hidden or shown (blocked). */
  missing: "show" | "hide";
  /** Products switched off in this book: hidden from online ordering, greyed out on the till. They keep their price here. A price of 0 is a real price: that item is sellable. */
  off?: string[];
  /** productId → what a member pays here, for items that have a member price. It only ever lowers the price. */
  memberPrices?: Record<string, Cents>;
  /**
   * What an option costs on this price list when that differs from the option's own price (14 Nov handout 1.6: variant prices, modifier
   * prices and combo upcharges are resolved through the price list, like the item's price). Keyed by `optionPriceKey`. An option with no
   * entry here costs what it is set to on the item.
   */
  optionPrices?: Record<string, Cents>;
}

export type Fulfilment = "dine_in" | "takeaway" | "delivery";
export type ChannelKind = Fulfilment | "other";

export interface Channel {
  id: string;
  /** What staff and customers see. Editable. */
  name: string;
  kind: ChannelKind;
  /** Whether the service charge applies to orders in this channel. */
  serviceCharge: boolean;
  active: boolean;
  /**
   * Whether the system attaches take-away packaging to items sold through this order type (packaging.ts). The shop's own choice for each
   * order type; missing = every order type that is not dine-in.
   */
  packaging?: boolean;
  /** Opt-in (Q&A A-5): this merchant records commission for this channel, at this contract rate unless an order says otherwise. Absent = not recorded. */
  commission?: { ratePct: number };
}

export interface PricebookAssignment {
  pricebookId: string;
  outletId?: string;
  channelId?: string;
}

/** A named group of outlets. Per channel (or for any channel) it points at one pricebook. An outlet belongs to at most one zone. */
export interface PriceZone {
  id: string;
  name: string;
  outletIds: string[];
  books: Array<{ channelId?: string; pricebookId: string }>;
}

/**
 * A promotional price for a stretch of time (Q&A A-3: "promotions never create pricebooks; they are date-ranged overrides").
 * It replaces the pricebook price of one product while it is running, in one pricebook or in every pricebook. When several run at once the
 * one that started last wins. Prices stay in the pricebooks: ending the promotion simply puts the pricebook price back.
 */
export interface PriceOverride {
  id: string;
  title: string;
  productId: string;
  /** Absent = whichever pricebook applies. */
  pricebookId?: string;
  priceCents: Cents;
  /** ms since the epoch; the override runs from startsAt (included) to endsAt (excluded). */
  startsAt: number;
  endsAt: number;
}

export interface Catalog {
  /** Bumped on every change, so devices know when their copy is stale. */
  version: number;
  defaultPricebookId: string;
  products: Product[];
  pricebooks: Pricebook[];
  channels: Channel[];
  assignments: PricebookAssignment[];
  /** Price Zones: who uses which pricebook, assigned by HQ. Absent = no zones. */
  zones?: PriceZone[];
  /** Promotional prices that run for a stretch of time. Absent = none. */
  overrides?: PriceOverride[];
  /** Price changes that take effect at a later moment (see PriceChange). */
  priceChanges?: PriceChange[];
  /** Promotions (promotions.ts). They travel with the catalogue, so a till applies them with no network. Absent = none. */
  promotions?: Promotion[];
  /** The merchant's own name for a category in each language: category -> (language code -> name). Never machine-translated; a language with no entry shows the category as entered. */
  categoryNames?: Record<string, Record<string, string>>;
  /** Tax rates beyond the country's standard one (a reduced rate, zero-rated): id -> name and rate. Absent = only the standard rate. */
  taxGroups?: Record<string, TaxGroup>;
  /** Which tax rate applies where (see TaxRule). Absent = every item is taxed at its own rate, or the standard one. */
  taxRules?: TaxRule[];
}

/** A named tax rate. 0.055 = 5.5%; 0 = zero-rated. */
export interface TaxGroup { name: string; rate: number }
/** The id that means "the country's standard rate" wherever a tax group is named. */
export const STANDARD_TAX = "default";
/**
 * Tax that depends on where and how an item is sold (TengSern, 25 Nov 2026: items or categories can attract different tax by price list
 * and by dining option; in France eating in is taxed higher than taking away). A rule says: this item / this category / everything,
 * sold under this price list and/or through this dining option (channel), is taxed at this rate. Anything left out means "any".
 *
 * When several rules fit, the most exact one wins: a rule for the item beats one for its category, which beats one for everything; then
 * a rule naming both the price list and the dining option beats one naming only the price list, which beats one naming only the dining
 * option. Between two equally exact rules the later one wins. With no rule that fits, the item's own tax rate applies, else the standard.
 */
export interface TaxRule {
  id: string;
  pricebookId?: string;
  channelId?: string;
  productId?: string;
  category?: string;
  /** A tax group's id, or STANDARD_TAX. */
  taxGroup: string;
}

/** The tax group one item is sold under here; undefined = the standard rate. */
export function taxGroupFor(catalog: Pick<Catalog, "taxRules">, p: Pick<Product, "id" | "category" | "taxGroup">, where: { pricebookId: string; channelId: string }): string | undefined {
  let best: TaxRule | undefined;
  let bestScore = -1;
  for (const r of catalog.taxRules ?? []) {
    if (r.productId !== undefined && r.productId !== p.id) continue;
    if (r.productId === undefined && r.category !== undefined && r.category !== p.category) continue;
    if (r.pricebookId !== undefined && r.pricebookId !== where.pricebookId) continue;
    if (r.channelId !== undefined && r.channelId !== where.channelId) continue;
    const score = (r.productId !== undefined ? 8 : r.category !== undefined ? 4 : 0) + (r.pricebookId !== undefined ? 2 : 0) + (r.channelId !== undefined ? 1 : 0);
    if (score >= bestScore) { best = r; bestScore = score; }
  }
  const g = best ? best.taxGroup : p.taxGroup;
  return g && g !== STANDARD_TAX ? g : undefined;
}

/** What is wrong with a set of tax rates and rules for this catalogue, in words. Empty = fine. */
export function validateTax(c: Pick<Catalog, "products" | "pricebooks" | "channels">, groups: Record<string, TaxGroup>, rules: TaxRule[]): string[] {
  const problems: string[] = [];
  const ids = Object.keys(groups);
  if (ids.length > 20) problems.push("at most 20 tax rates");
  const names = new Set<string>();
  for (const id of ids) {
    const g = groups[id]!;
    if (!/^[a-z0-9-]{1,40}$/.test(id) || id === STANDARD_TAX) problems.push(`"${id}" cannot be used as a tax rate's id`);
    if (typeof g.name !== "string" || !g.name.trim() || g.name.length > 30) problems.push("a tax rate needs a name of up to 30 characters");
    else if (names.has(g.name.trim().toLowerCase())) problems.push(`two tax rates are called ${g.name.trim()}`);
    else names.add(g.name.trim().toLowerCase());
    if (typeof g.rate !== "number" || !Number.isFinite(g.rate) || g.rate < 0 || g.rate > 1) problems.push(`the rate of ${g.name || id} must be between 0% and 100%`);
  }
  if (rules.length > 500) problems.push("at most 500 tax rules");
  const books = new Set(c.pricebooks.map((b) => b.id)), channels = new Set(c.channels.map((x) => x.id)), products = new Set(c.products.map((x) => x.id)), cats = new Set(c.products.map((x) => x.category));
  const seen = new Set<string>();
  rules.forEach((r, i) => {
    const n = `tax rule ${i + 1}`;
    if (r.taxGroup !== STANDARD_TAX && !groups[r.taxGroup]) problems.push(`${n} names a tax rate that does not exist`);
    if (r.pricebookId !== undefined && !books.has(r.pricebookId)) problems.push(`${n} names a price list that does not exist`);
    if (r.channelId !== undefined && !channels.has(r.channelId)) problems.push(`${n} names a dining option that does not exist`);
    if (r.productId !== undefined && r.category !== undefined) problems.push(`${n} names both an item and a category: choose one`);
    if (r.productId !== undefined && !products.has(r.productId)) problems.push(`${n} names an item that does not exist`);
    if (r.category !== undefined && !cats.has(r.category)) problems.push(`${n} names a category that has no items`);
    const key = [r.productId ?? "", r.category ?? "", r.pricebookId ?? "", r.channelId ?? ""].join("|");
    if (seen.has(key)) problems.push(`${n} says the same thing as an earlier rule`);
    seen.add(key);
  });
  return problems;
}

/**
 * A price that changes for good from a moment on (a new price list price from 1 January), unlike a promotion, which ends. Until that moment
 * the price list's price applies; from it, this one, on every device, also offline. The server writes it into the price list once its
 * moment has passed and then drops it (catalog.ts, applyDuePriceChanges).
 */
export interface PriceChange { id: string; productId: string; pricebookId: string; priceCents: Cents; from: number }

export interface PriceContext {
  outletId: string;
  channelId: string;
  /** When the sale happens (ms). Default: now. Only promotional overrides care. */
  at?: number;
  /** The buyer is a signed-in member: an item with a member price is priced at it (the price everyone else pays is kept as `listPriceCents`). */
  member?: boolean;
  /** Promotions this buyer has used as often as one customer may (counted by the server). */
  promoExhausted?: readonly string[];
}

/** The old three-way fulfilment an order still records, for anything that predates channels. */
export const fulfilmentOf = (kind: ChannelKind): Fulfilment => (kind === "other" ? "takeaway" : kind);

/**
 * The price lists that belong to these outlets alone: used by at least one of them, by no other outlet, and never as a brand-wide list
 * (the default, or one a dining option uses at every outlet). These are the lists a login tied to those outlets may change prices in.
 */
export function outletPricebookIds(catalog: Catalog, outletIds: readonly string[]): string[] {
  const mine = new Set(outletIds);
  const used = new Set<string>(), shared = new Set<string>([catalog.defaultPricebookId]);
  for (const a of catalog.assignments) (a.outletId && mine.has(a.outletId) ? used : shared).add(a.pricebookId);
  for (const z of catalog.zones ?? []) {
    const all = z.outletIds.length > 0 && z.outletIds.every((o) => mine.has(o));
    for (const b of z.books) (all ? used : shared).add(b.pricebookId);
  }
  return catalog.pricebooks.map((b) => b.id).filter((id) => used.has(id) && !shared.has(id));
}

/** Pricebooks that apply in this context, most specific first, without repeats. */
export function pricebookChain(catalog: Catalog, ctx: PriceContext): Pricebook[] {
  const a = catalog.assignments;
  const zone = catalog.zones?.find((z) => z.outletIds.includes(ctx.outletId));
  const ids = [
    a.find((x) => x.outletId === ctx.outletId && x.channelId === ctx.channelId)?.pricebookId,
    zone?.books.find((x) => x.channelId === ctx.channelId)?.pricebookId,
    a.find((x) => !x.outletId && x.channelId === ctx.channelId)?.pricebookId,
    a.find((x) => x.outletId === ctx.outletId && !x.channelId)?.pricebookId,
    zone?.books.find((x) => !x.channelId)?.pricebookId,
    catalog.defaultPricebookId,
  ];
  const seen = new Set<string>();
  const chain: Pricebook[] = [];
  for (const id of ids) {
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const book = catalog.pricebooks.find((p) => p.id === id);
    if (book) chain.push(book);
  }
  return chain;
}

export interface ResolvedPrice {
  priceCents: Cents;
  pricebookId: string;
  /** What a member pays, when the item has a member price below the price everyone pays right now (a promotion can already be lower). */
  memberPriceCents?: Cents;
  /** Set when `priceCents` is the member price (the context said the buyer is a member): what everyone else pays. */
  listPriceCents?: Cents;
  /** Set when a promotional override set this price. */
  overrideId?: string;
}

/** The key of one option of one item in a price list's `optionPrices`. Ids never contain the separator. */
export const optionPriceKey = (productId: string, groupId: string, choiceId: string): string => [productId, groupId, choiceId].join(PART_SEP);

/** An item's option groups with this price list's own option prices put in. The same groups come back when the list has none for the item. */
function bookOptions(groups: OptionGroup[], productId: string, book: Pricebook | undefined): OptionGroup[] {
  const own = book?.optionPrices;
  if (!own) return groups;
  let any = false;
  const axes = variantAxes(groups);
  const out = groups.map((g) => ({ ...g, choices: g.choices.map((c) => {
    let next = c;
    const v = own[optionPriceKey(productId, g.id, c.id)];
    if (v !== undefined && v !== c.priceCents) { any = true; next = { ...next, priceCents: v }; }
    // A combination of the two variant axes has its own price on a price list too, under the two choices' ids joined (`cellChoiceId`).
    // It applies whether or not the combination has anything else set on the item.
    if (axes && g.id === axes[0].id) for (const b of axes[1].choices) {
      const cv = own[optionPriceKey(productId, g.id, cellChoiceId(c.id, b.id))];
      if (cv !== undefined && cv !== c.cells?.[b.id]?.priceCents) { any = true; next = { ...next, cells: { ...next.cells, [b.id]: { ...next.cells?.[b.id], priceCents: cv } } }; }
    }
    return next;
  }) }));
  return any ? out : groups;
}

/** The price of one product here, or null when it is not sold in this context. */
export function resolvePrice(catalog: Catalog, productId: string, ctx: PriceContext, product?: Product): ResolvedPrice | null {
  const book = pricebookChain(catalog, ctx)[0];
  if (!book || !Object.prototype.hasOwnProperty.call(book.prices, productId)) return null;
  if (book.off?.includes(productId)) return null;
  const at = ctx.at ?? Date.now();
  // A seasonal item outside its dates is not sold. An outlet's own dates for it come before the brand's.
  const p = product ?? catalog.products.find((x) => x.id === productId);
  if (p) { const d = sellDatesAt(p, ctx.outletId); if ((d.from !== undefined && at < d.from) || (d.until !== undefined && at >= d.until)) return null; }
  // The price list's price, or the latest price change for it that has taken effect.
  let base = book.prices[productId]!;
  let since = -Infinity;
  for (const c of catalog.priceChanges ?? []) if (c.productId === productId && c.pricebookId === book.id && c.from <= at && c.from > since) { base = c.priceCents; since = c.from; }
  let promo: PriceOverride | undefined;
  for (const o of catalog.overrides ?? []) {
    if (o.productId !== productId || (o.pricebookId && o.pricebookId !== book.id) || at < o.startsAt || at >= o.endsAt) continue;
    if (!promo || o.startsAt > promo.startsAt) promo = o;
  }
  const open = promo ? promo.priceCents : base;
  const mp = book.memberPrices?.[productId];
  const forMember = mp !== undefined && mp < open;
  return { priceCents: forMember && ctx.member ? mp : open, pricebookId: book.id, ...(promo ? { overrideId: promo.id } : {}), ...(forMember ? { memberPriceCents: mp } : {}), ...(forMember && ctx.member ? { listPriceCents: open } : {}) };
}

/** Products shown on the menu but not orderable here: no price in the winning book, and the book says "show". */
export function blockedFor(catalog: Catalog, ctx: PriceContext): Product[] {
  const book = pricebookChain(catalog, ctx)[0];
  if (!book || book.missing === "hide") return [];
  return catalog.products.filter((p) => !p.systemManaged && !Object.prototype.hasOwnProperty.call(book.prices, p.id) && !book.off?.includes(p.id));
}

/**
 * What a till shows: everything sellable here, and the items switched off here in their usual place, marked `off`. They carry the price
 * they keep on this list, but cannot be added to an order.
 */
export function tillMenuFor(catalog: Catalog, ctx: PriceContext, sellable: MenuEntry[] = menuFor(catalog, ctx)): MenuEntry[] {
  const book = pricebookChain(catalog, ctx)[0];
  if (!book?.off?.length) return sellable;
  const off = new Set(book.off);
  const byId = new Map(sellable.map((m) => [m.id, m]));
  const out: MenuEntry[] = [];
  for (const p of catalog.products) {
    const m = byId.get(p.id);
    if (m) out.push(m);
    else if (off.has(p.id) && !p.systemManaged && Object.prototype.hasOwnProperty.call(book.prices, p.id)) out.push({ ...p, priceCents: book.prices[p.id]!, pricebookId: book.id, off: true });
  }
  return out;
}

/** Products switched off here, for a till to show greyed out. Online ordering simply leaves them off the menu. */
export function greyedFor(catalog: Catalog, ctx: PriceContext): Product[] {
  const book = pricebookChain(catalog, ctx)[0];
  if (!book?.off?.length) return [];
  const off = new Set(book.off);
  return catalog.products.filter((p) => off.has(p.id) && !p.systemManaged);
}

/**
 * The container the system attaches to one of this item in this context: the item's packaging link, priced by the same price list
 * resolver as everything else and taxed as the container product. None on dine-in or with no link.
 */
export function packFor(catalog: Catalog, p: Pick<Product, "id" | "packagingProductId" | "containersPerUnit">, ctx: PriceContext, byId?: ReadonlyMap<string, Product>): LinePack | undefined {
  if (!p.packagingProductId || p.packagingProductId === p.id) return undefined;
  const ch = catalog.channels.find((c) => c.id === ctx.channelId), kind = ch?.kind;
  if (!ch || !kind || !(ch.packaging ?? kind !== "dine_in")) return undefined;
  const box = byId ? byId.get(p.packagingProductId) : catalog.products.find((x) => x.id === p.packagingProductId);
  if (!box?.systemManaged) return undefined;
  // The container's price on this channel's price list; a list that does not price it uses the container's own (default) price.
  // A linked container is never silently dropped (kickoff spec C3.12): the kitchen still needs to pack in it.
  const main = catalog.pricebooks.find((b) => b.id === catalog.defaultPricebookId);
  const r = resolvePrice(catalog, box.id, { ...ctx, member: false }, box) ?? (main && Object.prototype.hasOwnProperty.call(main.prices, box.id) ? { priceCents: main.prices[box.id]!, pricebookId: main.id } : null);
  if (!r) return undefined;
  const g = catalog.taxRules?.length ? taxGroupFor(catalog, box, { pricebookId: r.pricebookId, channelId: ctx.channelId }) : box.taxGroup;
  return { productId: box.id, name: box.name, unitCents: r.priceCents, per: packPer(p.containersPerUnit), ...(kind === "delivery" ? { fixed: true } : {}), ...(box.taxInclusive !== undefined ? { taxInclusive: box.taxInclusive } : {}), ...(g ? { taxGroup: g } : {}), ...(box.pointsExempt ? { pointsExempt: true } : {}) };
}

export interface MenuEntry extends Product {
  /** The container the system adds to each unit sold here (take-away and delivery only). */
  pack?: LinePack;
  priceCents: Cents;
  pricebookId: string;
  /** What a member pays here, when that is less than the price. */
  memberPriceCents?: Cents;
  /** Set when this entry is priced for a member: what everyone else pays. */
  listPriceCents?: Cents;
  /** Switched off on this price list: a till shows it greyed out and will not add it. Never set by `menuFor`, only by `tillMenuFor`. */
  off?: boolean;
}

/** Everything sellable in this context, with its price. */
/**
 * One category's items in the order they are shown: those straight under the category first, then each subcategory in turn (in the order
 * the menu first meets it). `head` is the subcategory's name on the first item of each, so a list can print a heading there.
 */
/** Where a subcategory's names in other languages are kept in `categoryNames`: under its category, so "Hot" in Drinks and "Hot" in Soups can differ. */
export const subcategoryKey = (category: string, subcategory: string) => `${category} › ${subcategory}`;

export function bySubcategory<T extends { subcategory?: string }>(items: readonly T[]): Array<{ item: T; head?: string }> {
  const subs = [...new Set(items.map((i) => i.subcategory).filter((s): s is string => !!s))];
  const out: Array<{ item: T; head?: string }> = items.filter((i) => !i.subcategory).map((item) => ({ item }));
  for (const s of subs) items.filter((i) => i.subcategory === s).forEach((item, n) => out.push(n === 0 ? { item, head: s } : { item }));
  return out;
}

export function menuFor(catalog: Catalog, ctx: PriceContext): MenuEntry[] {
  const out: MenuEntry[] = [];
  let byId: Map<string, Product> | undefined;
  let books: Map<string, Pricebook> | undefined;
  for (const p of catalog.products) {
    if (p.systemManaged) continue;
    const r = resolvePrice(catalog, p.id, ctx, p);
    if (!r) continue;
    const e: MenuEntry = { ...p, ...r };
    // A set carries its own container, its parts' containers, or both: the merchant's choice for each set.
    const boxes = isCombo(p.options) ? setPackagingOf(p.setPackaging) : "set";
    if (p.packagingProductId && boxes !== "parts") { const pack = packFor(catalog, p, ctx, (byId ??= new Map(catalog.products.map((x) => [x.id, x])))); if (pack) e.pack = pack; }
    // Options are priced by the same price list as the item (handout 1.6).
    const book = (books ??= new Map(catalog.pricebooks.map((b) => [b.id, b]))).get(r.pricebookId);
    if (p.options && book?.optionPrices) e.options = bookOptions(p.options, p.id, book);
    // Tax can depend on the price list and the dining option: the entry carries the rate this item is sold under here.
    if (catalog.taxRules?.length) { const g = taxGroupFor(catalog, p, { pricebookId: r.pricebookId, channelId: ctx.channelId }); if (g) e.taxGroup = g; else delete e.taxGroup; }
    // A combo's parts as they are sold here (14 Nov handout 1.5): what each sells for alone on this price list, kept on the order line so
    // the combo's price can be shared back to its parts, and the part's own options, which are chosen inside the combo.
    if (p.options?.some((g) => g.choices.some((c) => c.productId))) {
      byId ??= new Map(catalog.products.map((x) => [x.id, x]));
      e.options = (e.options ?? p.options).map((g) => (g.choices.some((c) => c.productId) ? { ...g, choices: g.choices.map((c) => {
        const part = c.productId ? byId!.get(c.productId) : undefined;
        if (!part) return c;
        const partPrice = resolvePrice(catalog, part.id, ctx, part);
        const alone = partPrice?.priceCents;
        // The part's own options, at the prices of the list the part itself is sold under here. An item cut into parts (a pizza in halves) is not split inside a combo.
        const own = bookOptions(part.options ?? [], part.id, partPrice ? books!.get(partPrice.pricebookId) : book).filter((x) => !x.split);
        // The tax group the part's own item is sold under here, for countries that tax a set part by part.
        const partTax = taxGroupFor(catalog, part, { pricebookId: partPrice?.pricebookId ?? r.pricebookId, channelId: ctx.channelId }) ?? STANDARD_TAX;
        const partPack = boxes === "set" ? undefined : packFor(catalog, part, ctx, byId);
        return { ...c, ...(alone !== undefined ? { aloneCents: alone } : {}), ...(own.length ? { partOptions: own } : {}), taxGroup: partTax, ...(partPack ? { pack: partPack } : {}) };
      }) } : g));
    }
    out.push(e);
  }
  return out;
}

/** What one unit of a menu item costs before options: the member price for a member when there is one, else the price everyone pays. */
export const basePriceFor = (m: { priceCents: Cents; memberPriceCents?: Cents }, member: boolean): Cents => (member && m.memberPriceCents !== undefined ? m.memberPriceCents : m.priceCents);

/** What a barcode or SKU may be: 3 to 40 letters, digits, dots or dashes. */
export const BARCODE = /^[A-Za-z0-9._-]{3,40}$/;
/** The most barcodes one item (or one variant) may carry. Far above any real need; it only stops a runaway list. */
export const BARCODES_MAX = 500;

/** Every barcode of an item, a variant choice or a combination: its main one first, then the others. */
export const codesOf = (x: { barcode?: string; moreBarcodes?: readonly string[] } | undefined): string[] => (x ? [...(x.barcode ? [x.barcode] : []), ...(x.moreBarcodes ?? [])] : []);

/**
 * A list of barcodes as typed, scanned or read from a sheet, made tidy: blanks dropped, and a code given twice (in any letter case) kept
 * once, in the order given. `bad` is the first one that is not a barcode at all, when there is one.
 */
export function tidyBarcodes(list: readonly unknown[]): { codes: string[]; bad?: string } {
  const codes: string[] = [], seen = new Set<string>();
  for (const v of list) {
    const code = String(v ?? "").trim();
    if (!code) continue;
    if (!BARCODE.test(code)) return { codes, bad: code };
    if (seen.has(code.toLowerCase())) continue;
    seen.add(code.toLowerCase());
    codes.push(code);
  }
  return { codes };
}

/** Several barcodes written in one box or one cell of a sheet: separated by commas, semicolons, bars, spaces or new lines. */
export const splitBarcodes = (text: string): string[] => text.split(/[\s,;|]+/).filter(Boolean);

export interface BarcodeMatch<M> { item: M; variant?: ChosenOptionInput[]; /** The code as the item carries it. */ code: string }

/**
 * Everything on this menu that a scanned or typed code means: an item, or an item as one of its variants (with the choices that makes:
 * that variant, plus the usual defaults for the rest). One code can be on several items; an item appears once, as its first match.
 */
export function findAllByBarcode<M extends Product>(menu: readonly M[], code: string): BarcodeMatch<M>[] {
  const want = code.trim().toLowerCase();
  if (!want) return [];
  const has = (x: { barcode?: string; moreBarcodes?: readonly string[] } | undefined) => codesOf(x).find((c) => c.toLowerCase() === want);
  const out: BarcodeMatch<M>[] = [];
  for (const m of menu) {
    const own = has(m);
    if (own) { out.push({ item: m, code: own }); continue; }
    let found: BarcodeMatch<M> | undefined;
    for (const g of m.options ?? []) {
      if (!g.variant) continue;
      for (const c of g.choices) {
        const hit = has(c);
        if (hit) { found = { item: m, code: hit, variant: [...defaultSelection(m.options).filter((s) => s.groupId !== g.id), { groupId: g.id, choiceId: c.id }] }; break; }
      }
      if (found) break;
    }
    // A combination's own code (Medium + Iced) picks both axes at once.
    const ax = found ? null : variantAxes(m.options);
    if (ax) outer: for (const a of ax[0].choices) for (const [bId, cell] of Object.entries(a.cells ?? {})) {
      const hit = has(cell);
      if (hit && ax[1].choices.some((b) => b.id === bId)) { found = { item: m, code: hit, variant: [...defaultSelection(m.options).filter((s) => s.groupId !== ax[0].id && s.groupId !== ax[1].id), { groupId: ax[0].id, choiceId: a.id }, { groupId: ax[1].id, choiceId: bId }] }; break outer; }
    }
    if (found) out.push(found);
  }
  return out;
}

/** The first thing on this menu that carries the code, or null. Where a code may be on several items, use findAllByBarcode. */
export function findByBarcode<M extends Product>(menu: readonly M[], code: string): { item: M; variant?: ChosenOptionInput[] } | null {
  const first = findAllByBarcode(menu, code)[0];
  return first ? { item: first.item, ...(first.variant ? { variant: first.variant } : {}) } : null;
}

export const channelById = (catalog: Catalog, id: string): Channel | undefined => catalog.channels.find((c) => c.id === id);

/** Problems that would make a catalog misbehave. Empty means fine. Used before accepting any change. */
export function validateCatalog(c: Catalog): string[] {
  const problems: string[] = [];
  const books = new Set(c.pricebooks.map((p) => p.id));
  const channels = new Set(c.channels.map((x) => x.id));
  const products = new Set(c.products.map((p) => p.id));
  const byId = new Map(c.products.map((p) => [p.id, p]));
  if (!books.has(c.defaultPricebookId)) problems.push("default pricebook does not exist");
  // A code may be on more than one item (the till then asks which one). Inside ONE item a code still means one thing: the item itself
  // or exactly one of its variants.
  for (const p of c.products) {
    const lists: Array<[string, { barcode?: string; moreBarcodes?: readonly string[] }]> = [[p.name, p], ...(p.options ?? []).flatMap((g) => g.choices.flatMap((x): Array<[string, { barcode?: string; moreBarcodes?: readonly string[] }]> => [[`${p.name} (${x.name})`, x], ...Object.entries(x.cells ?? {}).map(([bId, cell]): [string, { barcode?: string; moreBarcodes?: readonly string[] }] => [`${p.name} (${x.name} + ${(p.options ?? []).flatMap((h) => h.choices).find((y) => y.id === bId)?.name ?? bId})`, cell])]))];
    const codes = new Map<string, string>();
    for (const [what, x] of lists) {
      const mine = codesOf(x);
      if (mine.length > BARCODES_MAX) problems.push(`${what}: at most ${BARCODES_MAX} barcodes`);
      for (const code of mine) { const k = code.toLowerCase(); if (codes.has(k) && codes.get(k) !== what) problems.push(`the barcode ${code} is on both ${codes.get(k)} and ${what}`); else codes.set(k, what); }
    }
  }
  for (const p of c.products) {
    if (p.containersPerUnit !== undefined && packPer(p.containersPerUnit) !== p.containersPerUnit) problems.push(`${p.name}: containers in each must be a whole number from 1 to 20`);
    if (p.setPackaging !== undefined && !SET_PACKAGING.includes(p.setPackaging)) problems.push(`${p.name}: a set carries its own container, its parts' containers, or both`);
    if (p.packagingProductId === undefined) continue;
    const box = byId.get(p.packagingProductId);
    if (p.systemManaged) problems.push(`${p.name} is a container, so it cannot be packed in another container`);
    else if (!box) problems.push(`${p.name} is packed in a container that does not exist`);
    else if (!box.systemManaged) problems.push(`${p.name} is packed in ${box.name}, which is not set up as a container`);
  }
  for (const o of c.overrides ?? []) {
    if (!products.has(o.productId)) problems.push(`promotion ${o.id} prices unknown product ${o.productId}`);
    if (o.pricebookId && !books.has(o.pricebookId)) problems.push(`promotion ${o.id} points at missing pricebook ${o.pricebookId}`);
    if (!Number.isSafeInteger(o.priceCents) || o.priceCents < 0) problems.push(`promotion ${o.id} has an invalid price`);
    if (!(o.endsAt > o.startsAt)) problems.push(`promotion ${o.id} must end after it starts`);
  }
  for (const ch of c.channels) {
    const r = ch.commission?.ratePct;
    if (r !== undefined && !(Number.isFinite(r) && r >= 0 && r <= 100)) problems.push(`channel ${ch.id}: the commission rate must be between 0 and 100`);
  }
  for (const a of c.assignments) {
    if (!a.outletId && !a.channelId) problems.push("an assignment needs an outlet, a channel, or both");
    if (!books.has(a.pricebookId)) problems.push(`assignment points at missing pricebook ${a.pricebookId}`);
    if (a.channelId && !channels.has(a.channelId)) problems.push(`assignment points at missing channel ${a.channelId}`);
  }
  const inZone = new Map<string, string>();
  for (const z of c.zones ?? []) {
    if (!z.name.trim()) problems.push(`zone ${z.id} needs a name`);
    for (const o of z.outletIds) {
      if (inZone.has(o)) problems.push(`outlet ${o} is in two price zones (${inZone.get(o)} and ${z.id})`);
      inZone.set(o, z.id);
    }
    const seenCh = new Set<string>();
    for (const x of z.books) {
      if (!books.has(x.pricebookId)) problems.push(`zone ${z.id} points at missing pricebook ${x.pricebookId}`);
      if (x.channelId && !channels.has(x.channelId)) problems.push(`zone ${z.id} points at missing channel ${x.channelId}`);
      const k = x.channelId ?? "";
      if (seenCh.has(k)) problems.push(`zone ${z.id} has two pricebooks for the same channel`);
      seenCh.add(k);
    }
  }
  for (const b of c.pricebooks) {
    for (const [pid, cents] of Object.entries(b.prices)) {
      if (!products.has(pid)) problems.push(`pricebook ${b.id} prices unknown product ${pid}`);
      if (!Number.isSafeInteger(cents) || cents < 0) problems.push(`pricebook ${b.id} has an invalid price for ${pid}`);
    }
    for (const pid of b.off ?? []) if (!products.has(pid)) problems.push(`pricebook ${b.id} switches off unknown product ${pid}`);
    for (const [key, cents] of Object.entries(b.optionPrices ?? {})) if (!Number.isSafeInteger(cents) || cents < 0) problems.push(`pricebook ${b.id} has an invalid option price for ${key}`);
  }
  for (const p of c.products) {
    if (p.description && p.description.length > 200) problems.push(`${p.id}: description is too long`);
    if (p.altName && p.altName.length > 80) problems.push(`${p.id}: alternative name is too long`);
    for (const [code, n] of Object.entries(p.names ?? {})) {
      if (!/^[a-z]{2,3}$/.test(code)) problems.push(`${p.id}: "${code}" is not a language code`);
      if (typeof n !== "string" || n.length > 80) problems.push(`${p.id}: the ${code} name is too long`);
    }
    problems.push(...validateOptions(p.id, p.options));
    for (const g of p.options ?? []) {
      for (const ch of g.choices ?? []) {
        if (!ch.productId) continue;
        const part = byId.get(ch.productId);
        if (!part) problems.push(`${p.id}: combo choice "${ch.name}" points at an item that does not exist`);
        else if (part.id === p.id) problems.push(`${p.id}: a combo cannot contain itself`);
        else if (part.options?.some((og) => og.choices.some((x) => x.productId))) problems.push(`${p.id}: a combo cannot contain another combo ("${part.name}")`);
        else if (part.systemManaged) problems.push(`${p.id}: "${part.name}" is a take-away container, which the system adds by itself: it cannot be a choice or a part of a set`);
      }
    }
  }
  for (const p of c.products) {
    if (!p.builder) continue;
    if (p.options?.length) problems.push(`${p.id}: a product has options or a builder, not both`);
    problems.push(...validateBuilderSpec(p.builder, p.id, (id) => {
      const l = c.products.find((x) => x.id === id);
      return { exists: !!l, hasOptions: !!l && (!!l.options?.length || hasBuilder(l.builder)) };
    }));
  }
  for (const p of c.products) problems.push(...validateProductStock(p.stock, p.id));
  for (const [cat, names] of Object.entries(c.categoryNames ?? {})) {
    for (const [code, n] of Object.entries(names)) {
      if (!/^[a-z]{2,3}$/.test(code)) problems.push(`category ${cat}: "${code}" is not a language code`);
      if (typeof n !== "string" || n.length > 80) problems.push(`category ${cat}: the ${code} name is too long`);
    }
  }
  return problems;
}

/** Problems with one product's option groups. Empty means fine. */
export function validateOptions(productId: string, groups: readonly OptionGroup[] | undefined): string[] {
  if (!groups?.length) return [];
  const out: string[] = [];
  const at = (m: string) => out.push(`${productId}: ${m}`);
  if (groups.length > 6) at("too many option groups (6 at most)");
  if (groups.filter((g) => g.variant).length > 2) at("a product has at most 2 variant axes");
  if (new Set(groups.filter((g) => g.split).map((g) => g.split!.parts)).size > 1) at("the groups that split must all cut the item into the same number of parts");
  const gids = new Set<string>();
  // The variant grid lives on the first of exactly two variant axes, one entry per choice of the second.
  const axes = variantAxes(groups);
  for (const g of groups) {
    if (!g.id || gids.has(g.id)) at(`option group id "${g.id}" is empty or repeated`);
    if (g.id?.includes(PART_SEP) || g.choices?.some((c) => c.id?.includes(PART_SEP))) at(`option group "${g.name}": an id cannot contain "${PART_SEP}"`);
    for (const c of g.choices ?? []) {
      if (c.cells === undefined) continue;
      if (!axes || g.id !== axes[0].id || !c.cells || typeof c.cells !== "object" || Array.isArray(c.cells)) { at(`"${c.name}" in "${g.name}": only the first of an item's two variant groups holds the combinations`); continue; }
      if (c.id.includes(CELL_SEP) || axes[1].choices.some((b) => b.id.includes(CELL_SEP))) at(`option group "${g.name}": a variant choice's id cannot contain "${CELL_SEP}" when the item has combinations`);
      for (const [bId, cell] of Object.entries(c.cells)) {
        const b = axes[1].choices.find((x) => x.id === bId);
        const what = `"${c.name} + ${b?.name ?? bId}"`;
        if (!b) { at(`"${c.name}" in "${g.name}": a combination names a choice that is not in "${axes[1].name}"`); continue; }
        if (!cell || typeof cell !== "object") { at(`${what}: a combination is a set of values`); continue; }
        if (cell.priceCents !== undefined && (!Number.isSafeInteger(cell.priceCents) || cell.priceCents < 0)) at(`${what}: the price must be an amount of 0 or more`);
        if (cell.costCents !== undefined && (!Number.isSafeInteger(cell.costCents) || cell.costCents < 0)) at(`${what}: the cost must be an amount of 0 or more`);
        if (cell.barcode !== undefined && !/^[A-Za-z0-9._-]{3,40}$/.test(cell.barcode)) at(`${what}: a barcode is 3 to 40 letters, digits, dots or dashes`);
        if (cell.moreBarcodes !== undefined && (!Array.isArray(cell.moreBarcodes) || cell.moreBarcodes.length > BARCODES_MAX || cell.moreBarcodes.some((b) => typeof b !== "string" || !BARCODE.test(b)))) at(`${what}: a barcode is 3 to 40 letters, digits, dots or dashes`);
        if (cell.uses !== undefined && (!Array.isArray(cell.uses) || cell.uses.length > 20 || cell.uses.some((u) => !u || typeof u.itemId !== "string" || !u.itemId || !Number.isInteger(u.qty) || u.qty <= 0 || u.qty > 1_000_000))) at(`${what}: stock use is a list of up to 20 stock items, each a whole number above 0`);
        for (const k of ["soldOut", "off"] as const) if (cell[k] !== undefined && typeof cell[k] !== "boolean") at(`${what}: ${k} is true or false`);
      }
    }
    if (g.allocCents !== undefined) {
      if (!g.choices?.some((c) => c.productId)) at(`option group "${g.name}": only a set of a combo (choices that are menu items) has an allocation`);
      else if (!Number.isSafeInteger(g.allocCents) || g.allocCents < 0) at(`option group "${g.name}": the set's allocation must be an amount of 0 or more`);
    }
    if (g.upsell !== undefined && (typeof g.upsell !== "boolean" || (g.upsell && (g.kind !== "single" || !g.choices?.some((c) => c.productId))))) at(`option group "${g.name}": only a choose-one set of a combo (choices that are menu items) can be offered as a meal`);
    gids.add(g.id);
    if (!g.name?.trim() || g.name.length > 60) at(`option group "${g.id}" needs a name of up to 60 characters`);
    if (!["single", "multi", "qty"].includes(g.kind)) at(`option group "${g.name}" has an unknown kind`);
    if (g.variant && (g.kind !== "single" || !g.required)) at(`variant group "${g.name}" must be a required choose-one group`);
    if (g.required && g.kind !== "single") at(`only a choose-one group can be required ("${g.name}")`);
    if (!g.choices?.length || g.choices.length > 30) at(`option group "${g.name}" needs 1 to 30 choices`);
    for (const k of ["min", "free"] as const) {
      if (g[k] === undefined) continue;
      if (g.kind === "single") at(`a choose-one group cannot have a ${k === "min" ? "minimum" : "free allowance"} ("${g.name}")`);
      else if (!Number.isInteger(g[k]) || g[k]! < 0) at(`option group "${g.name}": ${k} must be a whole number of 0 or more`);
    }
    if (g.min !== undefined && g.max !== undefined && g.min > g.max) at(`option group "${g.name}": the minimum is above the maximum`);
    if (g.split) {
      if (g.kind === "qty" || g.variant) at(`option group "${g.name}": only a choose-one or choose-any group that is not a variant can be split into parts`);
      if (!Number.isInteger(g.split.parts) || g.split.parts < SPLIT_MIN_PARTS || g.split.parts > SPLIT_MAX_PARTS) at(`option group "${g.name}": an item is split into ${SPLIT_MIN_PARTS} to ${SPLIT_MAX_PARTS} parts`);
    }
    for (const c of g.choices ?? []) {
      if (c.costCents !== undefined && (!Number.isSafeInteger(c.costCents) || c.costCents < 0)) at(`"${c.name}" in "${g.name}": the cost must be an amount of 0 or more`);
      if (c.uses !== undefined) {
        if (!Array.isArray(c.uses) || c.uses.length > 20) at(`"${c.name}" in "${g.name}": stock use is a list of up to 20 stock items`);
        else for (const u of c.uses) if (!u || typeof u.itemId !== "string" || !u.itemId || !Number.isInteger(u.qty) || u.qty === 0 || Math.abs(u.qty) > 1_000_000) at(`"${c.name}" in "${g.name}": each stock use needs a stock item and a whole number that is not 0`);
      }
    }
    for (const c of g.choices ?? []) if (c.splitParts !== undefined && (!g.variant || !Number.isInteger(c.splitParts) || c.splitParts < SPLIT_MIN_PARTS || c.splitParts > SPLIT_MAX_PARTS)) at(`"${c.name}" in "${g.name}": only a size can set its own number of parts, from ${SPLIT_MIN_PARTS} to ${SPLIT_MAX_PARTS}`);
    for (const k of ["max", "maxEach"] as const) if (g[k] !== undefined && (!Number.isInteger(g[k]) || g[k]! < 1)) at(`option group "${g.name}": ${k} must be a whole number of 1 or more`);
    const cids = new Set<string>();
    let defaults = 0;
    for (const c of g.choices ?? []) {
      if (!c.id || cids.has(c.id)) at(`choice id "${c.id}" in "${g.name}" is empty or repeated`);
      cids.add(c.id);
      if (!c.name?.trim() || c.name.length > 60) at(`a choice in "${g.name}" needs a name of up to 60 characters`);
      if (!Number.isSafeInteger(c.priceCents) || c.priceCents < 0) at(`choice "${c.name}" has an invalid price`);
      if (c.prefix !== undefined && !OPTION_PREFIXES.includes(c.prefix)) at(`choice "${c.name}" has an unknown prefix`);
      if (c.barcode !== undefined && (!g.variant || !/^[A-Za-z0-9._-]{3,40}$/.test(c.barcode))) at(`choice "${c.name}": a barcode is 3 to 40 letters, digits, dots or dashes, and only a variant has one`);
      if (c.moreBarcodes !== undefined && (!g.variant || !Array.isArray(c.moreBarcodes) || c.moreBarcodes.length > BARCODES_MAX || c.moreBarcodes.some((b) => typeof b !== "string" || !BARCODE.test(b)))) at(`choice "${c.name}": a barcode is 3 to 40 letters, digits, dots or dashes, and only a variant has one`);
      if (c.maxEach !== undefined && (g.kind !== "qty" || !Number.isInteger(c.maxEach) || c.maxEach < 1)) at(`choice "${c.name}": its own most is a whole number of 1 or more, in a "how many" group only`);
      if (c.default) defaults++;
    }
    if (defaults > 1 || (defaults && g.kind !== "single")) at(`option group "${g.name}": only a choose-one group can have one default`);
    if (g.required && g.kind === "single" && !(g.choices ?? []).some((c) => !c.soldOut)) at(`"${g.name}" is required but every choice is sold out`);
  }
  if (axes && !axes[0].choices.some((a) => axes[1].choices.some((b) => !a.soldOut && !b.soldOut && !a.cells?.[b.id]?.off && !a.cells?.[b.id]?.soldOut))) at(`every combination of "${axes[0].name}" and "${axes[1].name}" is switched off or sold out`);
  return out;
}

/** One "Make it a meal?" offer for an item just chosen: the combo, where the item sits in it, and what it costs on top of the item. */
export interface UpsellOffer { combo: MenuEntry; groupId: string; choiceId: string; extraCents: Cents; selection: ChosenOptionInput[] }

/**
 * Upsell combos (kickoff specification C3.17): the combos to offer when this item is added on its own. A combo offers itself through a
 * set marked `upsell` that has the item as one of its parts. The offer starts with the item already chosen in that set and the other
 * sets at their usual parts; `extraCents` is what that meal costs over the item alone, so the screen can say "+S$4.00". Saying no is
 * always possible: the caller then adds the item as it would have. Nothing is offered for an item weighed or built to order, or for a
 * combo, a part or a price that cannot be sold here right now.
 */
export function upsellOffers(menu: readonly MenuEntry[], item: Pick<MenuEntry, "id" | "priceCents" | "byWeight" | "openPrice" | "builder" | "options"> & { notice?: string }): UpsellOffer[] {
  if (item.byWeight || item.openPrice || item.notice || hasBuilder(item.builder) || item.options?.some((g) => g.choices.some((c) => c.productId))) return [];
  const out: UpsellOffer[] = [];
  for (const combo of menu) {
    if (combo.id === item.id || combo.soldOut || combo.byWeight || combo.notice || (combo.availability && combo.availability.state !== "ORDERABLE")) continue;
    for (const g of combo.options ?? []) {
      if (!g.upsell || g.kind !== "single") continue;
      const c = g.choices.find((x) => x.productId === item.id && !x.soldOut);
      if (!c) continue;
      const selection = withPartDefaults(combo.options, [...defaultSelection(combo.options).filter((s) => s.groupId !== g.id && !s.groupId.startsWith(`${g.id}${PART_SEP}`)), { groupId: g.id, choiceId: c.id }]);
      const r = resolveOptions(combo.options, selection);
      if (!r.ok) continue;
      out.push({ combo, groupId: g.id, choiceId: c.id, extraCents: combo.priceCents + r.extraCents - item.priceCents, selection });
      break;
    }
  }
  return out;
}

/**
 * For serving: a combo choice is sold out when the item it stands for is. Done on the way out, never before
 * validation, so switching one drink off cannot make an unrelated change fail.
 */
export function withComboAvailability(c: Catalog): Catalog {
  const out = new Map(c.products.map((p) => [p.id, !!p.soldOut]));
  if (!c.products.some((p) => p.options?.some((g) => g.choices.some((x) => x.productId)))) return c;
  return {
    ...c,
    products: c.products.map((p) =>
      p.options?.some((g) => g.choices.some((x) => x.productId))
        ? { ...p, options: p.options.map((g) => ({ ...g, choices: g.choices.map((x) => (x.productId && out.get(x.productId) ? { ...x, soldOut: true } : x)) })) }
        : p,
    ),
  };
}
