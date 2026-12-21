import { randomBytes } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { BARCODE, BARCODES_MAX, codesOf, tidyBarcodes, isKgUnit, optionPriceKey, type Catalog, type ImportItem, type ImportProblem, type OptionGroup } from "@pos/core";
import { audit, type Permission } from "./auth.js";
import type { PgCatalogStore } from "./catalog.js";
import type { Db } from "./db/pool.js";
import { onHandAt } from "./stock.js";

/** A row's other barcodes as sent by the screen: a list of barcodes, or nothing. Null when it is neither. */
const moreOf = (v: unknown): string[] | null => {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > BARCODES_MAX || v.some((x) => typeof x !== "string" || !BARCODE.test(x))) return null;
  return tidyBarcodes(v).codes;
};

/**
 * Bringing in a merchant's item list in one go, and the two figures a grocery needs beside the price: what an item cost, and the
 * stock level to warn at. The spreadsheet is read in the browser (packages/core sheet.ts); what arrives here is the cleaned rows.
 *
 * The import is always shown before it is done: how many items are new, how many change, how many stay as they are, and every row
 * that cannot be taken, with why. Nothing is written until the merchant says so, and then every item goes in or none does. An item
 * already on the menu is recognised by its barcode, else by its exact name, so importing the same file twice changes nothing.
 * Nothing is ever deleted by an import.
 *
 * It is for any shop's menu, not only a grocery's: a row may carry a description (the name is one field that takes any language); rows that
 * share a name and each give a size are one item with those sizes; and a price column that names a price list ("Price [Take
 * away]") sets the price there. A size is the item's own variation (a required choose-one group): the item's price is its cheapest
 * size and each size adds the difference, the same in every price list, because that is how the menu holds sizes.
 */
export const IMPORT_MAX = 10_000;

export interface PlannedItem extends ImportItem {
  id: string; what: "new" | "change" | "same"; changes: string[];
  /** The item's whole list of option groups after the import, when the row has sizes and they differ from what is there. */
  options?: OptionGroup[];
  /** Prices to set in other price lists, by the price list's id. */
  bookPrices?: Record<string, number>;
  /** Sold by weight (the file's unit is kg). */
  byWeight?: boolean;
  /** A size's own price in another price list (the option's price there), when its step up differs from the main list's. Null = back to the size's usual step. */
  optionPrices?: Array<{ pricebookId: string; groupId: string; choiceId: string; cents: number | null }>;
  /**
   * The container deposit when the file renames an item (kickoff specification C5.2). "on": the new name says BCRS, so the deposit is
   * switched on by itself. "review": the name no longer says BCRS while the deposit is on. It is never switched off by itself: it stays
   * on unless the person importing chooses, once for all such items, to turn it off.
   */
  deposit?: "on" | "review";
}
export interface ImportPlan { items: PlannedItem[]; problems: ImportProblem[]; counts: { new: number; change: number; same: number; problems: number } }

const slug = (name: string) => (name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 26) || "item");
const money = (c: number) => `S$${(c / 100).toFixed(2)}`;
const plain = (t: string) => t.toLowerCase().replace(/[^a-z0-9]/g, "");
type Existing = Catalog["products"][number];
/** Two size names that mean the same size: the same letters and digits, or "Iced" and "Cold" (one till says one, one the other). */
const cold = (t: string) => { const k = plain(t); return k === "iced" || k === "ice" ? "cold" : k; };
const sameSize = (a: string, b: string) => cold(a) === cold(b);

/**
 * The item's option groups with these sizes in them, or why they cannot go in. Sizes already there keep their ids (orders and
 * kitchen tickets know them by id) and anything else set on them; a size not in the file stays. Null = already as in the file.
 */
function withSizes(existing: Existing | undefined, r: ImportItem, oldBase?: number): { options: OptionGroup[] | null; text?: string } | { problem: string } {
  const groups = existing?.options ?? [];
  const variants = groups.filter((g) => g.variant);
  let g = variants.find((v) => v.choices.some((c) => r.sizes!.some((z) => sameSize(c.name, z.name))));
  if (!g && variants.length === 1 && !existing) g = variants[0];
  if (!g && variants.length) return { problem: `${r.name}: it already has variations (${variants.map((v) => v.name).join(", ")}) and none of them has these sizes, so it is not clear where the sizes go. Change it on the Prices screen.` };
  const used = new Set((g?.choices ?? []).map((c) => c.id));
  const fresh = (name: string) => { const b = slug(name).slice(0, 20); let id = b; for (let n = 2; used.has(id); n++) id = `${b}-${n}`; used.add(id); return id; };
  const choices = (g?.choices ?? []).map((c) => ({ ...c }));
  let changed = !g;
  const said: string[] = [];
  // A size the file does not list stays at the price it sells for: its step is counted from the item's price, so it moves with it.
  const shift = oldBase === undefined ? 0 : oldBase - r.priceCents;
  if (shift) for (const c of choices) if (!r.sizes!.some((z) => sameSize(c.name, z.name))) { c.priceCents = Math.max(0, c.priceCents + shift); changed = true; said.push(`${c.name} stays ${money(r.priceCents + c.priceCents)}`); }
  for (const z of r.sizes!) {
    const add = z.priceCents - r.priceCents;
    const c = choices.find((x) => sameSize(x.name, z.name));
    if (!c) { choices.push({ id: fresh(z.name), name: z.name, priceCents: add, ...(z.barcode ? { barcode: z.barcode } : {}), ...(z.moreBarcodes?.length ? { moreBarcodes: z.moreBarcodes } : {}), ...(!g && add === 0 && !choices.some((x) => x.default) ? { default: true } : {}) }); changed = true; said.push(`${z.name} ${money(z.priceCents)}`); continue; }
    if (c.priceCents !== add || (z.barcode && c.barcode !== z.barcode)) { changed = true; said.push(`${z.name} ${money(z.priceCents)}`); }
    c.priceCents = add;
    if (z.barcode) {
      // The file's first code is the size's main one; the others are added to what the size already carries.
      const all = tidyBarcodes([z.barcode, ...(z.moreBarcodes ?? []), ...codesOf(c)]).codes.slice(0, BARCODES_MAX);
      if (all.length !== codesOf(c).length) changed = true;
      c.barcode = all[0]!;
      if (all.length > 1) c.moreBarcodes = all.slice(1); else delete c.moreBarcodes;
    }
  }
  if (!changed) return { options: null };
  const group: OptionGroup = g ? { ...g, choices } : { id: groups.some((x) => x.id === "size") ? `size-${randomBytes(2).toString("hex")}` : "size", name: "Size", kind: "single", required: true, variant: true, choices };
  return { options: g ? groups.map((x) => (x === g ? group : x)) : [group, ...groups], text: `sizes: ${said.join(", ")}` };
}

/** What importing these rows would do to this menu. Pure: nothing is read or written. */
export function planImport(rows: readonly ImportItem[], catalog: Pick<Catalog, "products" | "pricebooks" | "defaultPricebookId">, have: { costs: Record<string, number>; onHand: Map<string, number>; lowLevels: Map<string, number | null> }, newId: (name: string) => string = (n) => `${slug(n)}-${randomBytes(3).toString("hex")}`, opts: { /** Items already on the menu stay in their present category, and a new item goes where the file's other items of its category already are. */ keepCategory?: boolean } = {}): ImportPlan {
  const problems: ImportProblem[] = [];
  const items: PlannedItem[] = [];
  const prices = catalog.pricebooks.find((b) => b.id === catalog.defaultPricebookId)?.prices ?? {};
  // Any of an item's barcodes recognises it. (Where one code is on several items, the first of them.)
  const byCode = new Map<string, (typeof catalog.products)[number]>();
  for (const p of catalog.products) for (const code of codesOf(p)) if (!byCode.has(code)) byCode.set(code, p);
  const byName = new Map<string, (typeof catalog.products)[number] | null>();
  for (const p of catalog.products) { const k = p.name.trim().toLowerCase(); byName.set(k, byName.has(k) ? null : p); } // null = two items share the name
  // Which item each size's barcode is on.
  const bySizeCode = new Map(catalog.products.flatMap((p) => (p.options ?? []).filter((g) => g.variant).flatMap((g) => g.choices.flatMap((c) => codesOf(c).map((code) => [code, p] as const)))));
  // The other price lists, by the label a column may carry: the list's name or its id.
  const books = new Map(catalog.pricebooks.flatMap((b) => [[plain(b.name), b], [plain(b.id), b]] as const));
  const noBook = new Set<string>();
  // Add-on sets the menu already has, by name (the first item that carries one gives its choices), and the ones the file names that it has not.
  const sets = new Map<string, OptionGroup>();
  for (const p of catalog.products) for (const g of p.options ?? []) if (!g.variant && !sets.has(plain(g.name))) sets.set(plain(g.name), g);
  const noSet = new Map<string, number>();
  const seenCode = new Map<string, number>(); const seenName = new Map<string, number>(); const seenId = new Map<string, number>();
  // Keeping categories: where the items of each of the file's categories are today (the category most of them are in).
  const home = new Map<string, string>();
  if (opts.keepCategory) {
    const tally = new Map<string, Map<string, number>>();
    for (const r of rows.slice(0, IMPORT_MAX)) { const e = (r.barcode ? byCode.get(r.barcode) : undefined) ?? byName.get(r.name.trim().toLowerCase()); if (!e || !r.category) continue; const t = tally.get(r.category) ?? new Map<string, number>(); t.set(e.category, (t.get(e.category) ?? 0) + 1); tally.set(r.category, t); }
    for (const [c, t] of tally) home.set(c, [...t].sort((a, b) => b[1] - a[1])[0]![0]);
  }
  for (const row of rows.slice(0, IMPORT_MAX)) {
    let r = row;
    const bad = (text: string) => void problems.push({ row: r.row, text });
    const key = r.name.trim().toLowerCase();
    const codes = [...(r.barcode ? [r.barcode] : []), ...(r.sizes ?? []).flatMap((z) => (z.barcode ? [z.barcode] : []))];
    const twice = codes.find((c, n) => seenCode.has(c) || codes.indexOf(c) !== n);
    if (twice) { bad(`${r.name}: the barcode ${twice} is also on ${seenCode.has(twice) ? `row ${seenCode.get(twice)}` : "another of its sizes"}. In a file each row needs a first barcode of its own; a barcode that two items share is added on the item itself.`); continue; }
    if (!r.barcode && seenName.has(key)) { bad(`${r.name}: this name is also on row ${seenName.get(key)}, and neither has a barcode to tell them apart.`); continue; }
    let existing = r.barcode ? byCode.get(r.barcode) : undefined;
    if (r.sizes) {
      // Sizes: the item is found by its name only. A barcode that belongs to some other item stops the row, never takes that item over.
      const n = byName.get(key);
      if (n === null) { bad(`${r.name}: two items on the menu already have this name, so it is not clear which one this row is.`); continue; }
      existing = n ?? undefined;
      const clash = codes.map((c) => [c, byCode.get(c) ?? bySizeCode.get(c)] as const).find(([, p]) => p && p.id !== existing?.id);
      if (clash) { bad(`${r.name}: the barcode ${clash[0]} is already on ${clash[1]!.name}.`); continue; }
    } else if (!existing) {
      const n = byName.get(key);
      if (n === null) { bad(`${r.name}: two items on the menu already have this name, so it is not clear which one this row is. Give it a barcode.`); continue; }
      // A row with a barcode never takes over an item that already carries a different barcode.
      if (n && !(r.barcode && n.barcode && !codesOf(n).includes(r.barcode))) existing = n;
    }
    if (existing && seenId.has(existing.id)) { bad(`${r.name}: this is the same item as row ${seenId.get(existing.id)}.`); continue; }
    for (const c of codes) seenCode.set(c, r.row);
    seenName.set(key, r.row);
    const id = existing?.id ?? newId(r.name);
    seenId.set(id, r.row);
    // No category in the file: an item already here stays in its category, a new one goes under Other.
    if (opts.keepCategory && r.category) r = { ...r, category: existing?.category ?? home.get(r.category) ?? r.category };
    if (!r.category) r = { ...r, category: existing?.category ?? "Other" };
    const changes: string[] = [];
    const extra: Pick<PlannedItem, "options" | "bookPrices" | "byWeight" | "deposit" | "optionPrices"> = {};
    if (r.sizes) {
      const z = withSizes(existing, r, existing ? prices[existing.id] : undefined);
      if ("problem" in z) { bad(z.problem); continue; }
      if (z.options) { extra.options = z.options; if (existing) changes.push(z.text!); }
    }
    // The sizes as they will be on the item: the variation group that holds them, to find each size's id.
    if (r.addOns?.length) {
      // The file only names the sets. One the menu already has (on any item) is copied onto this item; one it has not is said once, below.
      const now = extra.options ?? existing?.options ?? [];
      const add: OptionGroup[] = [];
      for (const n of r.addOns) {
        if ([...now, ...add].some((g) => !g.variant && plain(g.name) === plain(n))) continue;
        const src = sets.get(plain(n));
        if (!src) { noSet.set(n, (noSet.get(n) ?? 0) + 1); continue; }
        const ids = new Set([...now, ...add].map((g) => g.id));
        let gid = src.id; for (let k = 2; ids.has(gid); k++) gid = `${src.id}-${k}`;
        add.push({ ...src, id: gid, choices: src.choices.map(({ barcode: _b, ...c }) => ({ ...c })) });
      }
      if (add.length) { extra.options = [...now, ...add]; if (existing) changes.push(`add-on sets: ${add.map((g) => g.name).join(", ")}`); }
    }
    const sizeGroup = r.sizes ? (extra.options ?? existing?.options ?? []).find((g) => g.variant && r.sizes!.every((z) => g.choices.some((c) => sameSize(c.name, z.name)))) : undefined;
    for (const [label, cents] of Object.entries(r.prices ?? {})) {
      const b = books.get(plain(label));
      if (!b) { noBook.add(label); continue; }
      if (b.id === catalog.defaultPricebookId) continue; // the Price column is the main list's price
      if (b.prices[existing?.id ?? ""] !== cents) { (extra.bookPrices ??= {})[b.id] = cents; if (existing) changes.push(`${b.name} price: ${b.prices[existing.id] === undefined ? "none" : money(b.prices[existing.id]!)} to ${money(cents)}`); }
      // A size whose step up in this price list is its own: the price list's own price for that size. One back in step loses it.
      if (sizeGroup) for (const z of r.sizes!) {
        const c = sizeGroup.choices.find((x) => sameSize(x.name, z.name))!;
        const want = z.prices?.[label] === undefined ? null : z.prices[label]! - cents;
        const have = b.optionPrices?.[optionPriceKey(id, sizeGroup.id, c.id)];
        if ((want ?? undefined) === have || (want === c.priceCents && have === undefined)) continue;
        if (want !== null && want < 0) continue;
        (extra.optionPrices ??= []).push({ pricebookId: b.id, groupId: sizeGroup.id, choiceId: c.id, cents: want === c.priceCents ? null : want });
        if (existing) changes.push(`${b.name} price of ${z.name}: ${money(cents + (want ?? c.priceCents))}`);
      }
    }
    if (r.openPrice && !existing?.openPrice) { if (existing) changes.push("open price: the cashier types the price at each sale"); }
    if (existing) {
      if (r.description !== undefined && (existing.description ?? "") !== r.description) changes.push(`description: ${existing.description ? "changed" : "added"}`);
      if (existing.name !== r.name) changes.push(`name: ${existing.name} to ${r.name}`);
      // The deposit follows the name one way only: a name that gains "BCRS" switches it on; a name that loses it never switches it off by itself.
      const was = /bcrs/i.test(existing.name), now = /bcrs/i.test(r.name);
      if (!was && now && !existing.bcrs) { extra.deposit = "on"; changes.push("container deposit: turned ON, because the name now says BCRS"); }
      if (was && !now && existing.bcrs) { extra.deposit = "review"; changes.push("the name no longer says BCRS: the container deposit stays ON unless you choose to turn it off"); }
      if (existing.category !== r.category) changes.push(`category: ${existing.category} to ${r.category}`);
      if (prices[id] !== r.priceCents && !r.openPrice) changes.push(`price: ${prices[id] === undefined ? "none" : money(prices[id]!)} to ${money(r.priceCents)}`);
      if (r.barcode) {
        const had = codesOf(existing), fresh = [r.barcode, ...(r.moreBarcodes ?? [])].filter((code) => !had.some((h) => h.toLowerCase() === code.toLowerCase()));
        if (existing.barcode !== r.barcode && !existing.barcode) changes.push(`barcode: none to ${r.barcode}`);
        else if (existing.barcode !== r.barcode) changes.push(`main barcode: ${existing.barcode} to ${r.barcode}`);
        if (fresh.filter((code) => code !== r.barcode || existing.barcode).length) changes.push(`${fresh.length} more barcode${fresh.length === 1 ? "" : "s"}`);
      }
      if (r.costCents !== undefined && have.costs[id] !== r.costCents) changes.push(`cost: ${have.costs[id] === undefined ? "none" : money(have.costs[id]!)} to ${money(r.costCents)}`);
      // A weighed item's stock is kept in grams and shown in kg.
      const amount = (n: number | null | undefined, none = ""): string => (n === undefined || n === null ? none : isKgUnit(r.unit) ? `${(n / 1000).toFixed(3)} kg` : String(n));
      if (r.stockQty !== undefined && (have.onHand.get(id) ?? (existing.stock ? 0 : undefined)) !== r.stockQty) changes.push(`stock: ${amount(have.onHand.get(id), "not counted")} to ${amount(r.stockQty)}`);
      if (r.lowLevel !== undefined && (have.lowLevels.get(id) ?? null) !== r.lowLevel) changes.push(`low-stock level: ${amount(have.lowLevels.get(id), "none")} to ${amount(r.lowLevel)}`);
      // An item whose stock is a recipe's ingredients is not turned into a counted item by a spreadsheet.
      if ((r.stockQty !== undefined || r.lowLevel !== undefined) && existing.stock && !(existing.stock.basis === "finished" && existing.stock.itemId === id)) { bad(`${r.name}: its stock is already set up another way (a recipe, or another stock item), so the stock figures on this row cannot be used. Leave them blank.`); continue; }
    }
    // A unit of kg (or "per kg") means sold by weight: the price in the file is per kg, and the till weighs each sale.
    const byWeight = isKgUnit(r.unit) ? true : undefined;
    if (byWeight) extra.byWeight = true;
    if (existing && byWeight && !existing.byWeight) changes.push("sold by weight (price per kg)");
    items.push({ ...r, id, ...extra, what: !existing ? "new" : changes.length ? "change" : "same", changes });
  }
  const lists = catalog.pricebooks.map((b) => b.name).join(", ");
  for (const label of noBook) problems.push({ row: 1, text: `The column of ${label} prices matches none of your price lists (${lists}), so those prices are not imported. Name the column "Price [the price list's name]".` });
  if (noSet.size) {
    const names = [...noSet].sort((a, b) => b[1] - a[1]).map(([n, k]) => `${n} (${k} item${k === 1 ? "" : "s"})`);
    problems.push({ row: 1, text: `The file names ${noSet.size} add-on set${noSet.size === 1 ? "" : "s"} your menu does not have: ${names.slice(0, 12).join(", ")}${names.length > 12 ? ` and ${names.length - 12} more` : ""}. The file does not say what is in them, so they are not added. Make a set once on any item (Prices), then import this file again: every item the file names gets it.` });
  }
  if (rows.length > IMPORT_MAX) problems.push({ row: IMPORT_MAX + 2, text: `Only the first ${IMPORT_MAX} rows are read. Import the rest as a second file.` });
  const n = (w: string) => items.filter((i) => i.what === w).length;
  return { items, problems, counts: { new: n("new"), change: n("change"), same: n("same"), problems: problems.length } };
}

export interface ImportDeps {
  db: Db; merchantId: string;
  needs: (p: Permission) => (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
  catalog: { load: () => Promise<Catalog> };
  catalogAdmin: Pick<PgCatalogStore, "importProducts">;
  outletOf: (asked: unknown) => Promise<string>;
  /** Stock changed at an outlet: look again at which items are low. */
  stockChanged: (outletId: string, itemIds: string[]) => Promise<void>;
}

export async function costsOf(db: Db, merchantId: string): Promise<Record<string, number>> {
  return Object.fromEntries((await db.query("SELECT product_id, cost_cents FROM product_costs WHERE merchant_id=$1", [merchantId])).rows.map((r) => [r.product_id as string, Number(r.cost_cents)]));
}

export function registerImport(app: FastifyInstance, d: ImportDeps) {
  const { db, merchantId } = d;
  const manage = { preHandler: d.needs("catalog.manage") };
  const clean = (raw: unknown): ImportItem[] | null => {
    if (!Array.isArray(raw) || raw.length > IMPORT_MAX + 1) return null;
    const out: ImportItem[] = [];
    for (const x of raw as Array<Record<string, unknown>>) {
      const int = (v: unknown, lo: number, hi: number) => (v === undefined || v === null ? undefined : Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi ? (v as number) : NaN);
      const name = String(x?.name ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
      const price = int(x?.priceCents, 0, 10_000_000), cost = int(x?.costCents, 0, 10_000_000), stock = int(x?.stockQty, 0, 100_000_000), low = int(x?.lowLevel, 0, 100_000_000);
      const barcode = x?.barcode === undefined || x.barcode === null || x.barcode === "" ? undefined : String(x.barcode);
      const more = moreOf(x?.moreBarcodes);
      if (!name || price === undefined || [price, cost, stock, low].some((v) => Number.isNaN(v)) || (barcode !== undefined && !/^[A-Za-z0-9._-]{3,40}$/.test(barcode)) || more === null || (more.length && !barcode)) return null;
      const text = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.replace(/\s+/g, " ").trim().slice(0, max) : undefined);
      const description = text(x.description, 300);
      // Prices in other price lists: label to whole cents.
      let prices: Record<string, number> | undefined;
      if (x.prices !== undefined && x.prices !== null) {
        if (typeof x.prices !== "object" || Array.isArray(x.prices) || Object.keys(x.prices).length > 20) return null;
        for (const [k, v] of Object.entries(x.prices as Record<string, unknown>)) { if (!k.trim() || k.length > 60 || Number.isNaN(int(v, 0, 10_000_000)) || v === null) return null; (prices ??= {})[k.trim()] = v as number; }
      }
      let sizes: ImportItem["sizes"];
      if (x.sizes !== undefined && x.sizes !== null) {
        if (!Array.isArray(x.sizes) || x.sizes.length < 2 || x.sizes.length > 30) return null;
        sizes = [];
        for (const z of x.sizes as Array<Record<string, unknown>>) {
          const zn = text(z?.name, 40), zp = int(z?.priceCents, 0, 10_000_000);
          const zb = z?.barcode === undefined || z.barcode === null || z.barcode === "" ? undefined : String(z.barcode);
          const zmore = moreOf(z?.moreBarcodes);
          if (!zn || zp === undefined || Number.isNaN(zp) || (zb !== undefined && !/^[A-Za-z0-9._-]{3,40}$/.test(zb)) || zmore === null || (zmore.length && !zb)) return null;
          let zprices: Record<string, number> | undefined;
          if (z.prices !== undefined && z.prices !== null) {
            if (typeof z.prices !== "object" || Array.isArray(z.prices) || Object.keys(z.prices).length > 20) return null;
            for (const [k, v] of Object.entries(z.prices as Record<string, unknown>)) { if (!k.trim() || k.length > 60 || v === null || Number.isNaN(int(v, 0, 10_000_000))) return null; (zprices ??= {})[k.trim()] = v as number; }
          }
          sizes.push({ name: zn, priceCents: zp, ...(zb ? { barcode: zb } : {}), ...(zmore.length ? { moreBarcodes: zmore } : {}), ...(zprices ? { prices: zprices } : {}) });
        }
        if (new Set(sizes.map((z) => z.name.toLowerCase())).size !== sizes.length) return null;
      }
      // An item with sizes costs what its cheapest size costs; stock is not counted per size, so it carries no stock figures.
      const addOns = Array.isArray(x.addOns) ? [...new Set((x.addOns as unknown[]).filter((v): v is string => typeof v === "string").map((v) => v.replace(/\s+/g, " ").trim().slice(0, 60)).filter(Boolean))].slice(0, 20) : [];
      const sized = sizes ? { sizes, priceCents: Math.min(...sizes.map((z) => z.priceCents)) } : {};
      out.push({ row: Number(x.row) || out.length + 2, name, category: String(x.category ?? "").replace(/\s+/g, " ").trim().slice(0, 60), priceCents: price, ...(typeof x.subcategory === "string" && x.subcategory.trim() ? { subcategory: x.subcategory.replace(/\s+/g, " ").trim().slice(0, 60) } : {}), ...(barcode && !sizes ? { barcode } : {}), ...(barcode && !sizes && more.length ? { moreBarcodes: more } : {}), ...(cost !== undefined ? { costCents: cost } : {}), ...(stock !== undefined && !sizes ? { stockQty: stock } : {}), ...(low !== undefined && !sizes ? { lowLevel: low } : {}), ...(x.unit ? { unit: String(x.unit).slice(0, 12) } : {}), ...(description ? { description } : {}), ...(prices ? { prices } : {}), ...(x.openPrice === true ? { openPrice: true } : {}), ...(addOns.length ? { addOns } : {}), ...sized });
    }
    return out;
  };
  const plan = async (rows: ImportItem[], outlet: string, keepCategory = false) => {
    const lows = new Map((await db.query("SELECT id, low_level FROM inventory_items WHERE merchant_id=$1", [merchantId])).rows.map((r) => [r.id as string, r.low_level as number | null]));
    return planImport(rows, await d.catalog.load(), { costs: await costsOf(db, merchantId), onHand: await onHandAt(db, merchantId, outlet), lowLevels: lows }, undefined, { keepCategory });
  };

  /**
   * Keep the rows an import left out (Kickoff C3.19): in full, with why. Importing the same file again replaces what it left out before
   * and nobody has dealt with, so a corrected file clears its own list. Returns how many are kept from this import.
   */
  const keepExceptions = async (list: unknown, file: unknown, staffId: string): Promise<number> => {
    if (!Array.isArray(list)) return 0;
    const fileName = String(file ?? "").replace(/\s+/g, " ").trim().slice(0, 120);
    const rows = list.slice(0, IMPORT_MAX).flatMap((x) => {
      const e = x as { row?: unknown; reason?: unknown; raw?: unknown } | null;
      const row = Number(e?.row), reason = String(e?.reason ?? "").replace(/\s+/g, " ").trim().slice(0, 300);
      if (!Number.isSafeInteger(row) || row < 2 || !reason || !e?.raw || typeof e.raw !== "object" || Array.isArray(e.raw)) return [];
      const raw = Object.fromEntries(Object.entries(e.raw as Record<string, unknown>).slice(0, 80).map(([k, v]) => [k.slice(0, 80), String(v ?? "").slice(0, 500)]));
      return Object.keys(raw).length ? [{ row, reason, raw }] : [];
    });
    await db.query("DELETE FROM import_exceptions WHERE merchant_id=$1 AND file_name=$2 AND cleared_at IS NULL", [merchantId, fileName]);
    for (const e of rows) await db.query("INSERT INTO import_exceptions (merchant_id, file_name, row_no, reason, raw, created_by) VALUES ($1,$2,$3,$4,$5::jsonb,$6)", [merchantId, fileName, e.row, e.reason, JSON.stringify(e.raw), staffId]);
    if (rows.length) await audit(db, merchantId, staffId, "catalog.import_exceptions_kept", { fileName, rows: rows.length });
    return rows.length;
  };

  /**
   * Show what an import would do (`apply` not set), or do it. Doing it re-works the plan from the menu as it is now, so what is
   * applied is what would be shown at that moment. Rows with problems are left out; the rest go in together or not at all.
   */
  app.post<{ Body: { rows?: unknown; apply?: boolean; outletId?: string; /** Turn the deposit off for every item whose new name no longer says BCRS (one answer for all of them). Anything else leaves it on. */ depositOff?: boolean; /** Leave items already on the menu in their present category. */ keepCategory?: boolean; /** The rows left out, as the file had them, to be kept (C3.19), and the file's name. */ exceptions?: unknown; fileName?: unknown } | undefined }>("/api/catalog/import", { ...manage, bodyLimit: 8 * 1024 * 1024 }, async (req, reply) => {
    const rows = clean(req.body?.rows);
    if (!rows) return reply.code(400).send({ error: "rows must be a list of items with a name and a price in whole cents" });
    const outlet = await d.outletOf(req.body?.outletId);
    const p = await plan(rows, outlet, req.body?.keepCategory === true);
    // Every item whose deposit the import touches or leaves for review is listed in full, however long the file (the report of the operation).
    const dep = (w: "on" | "review") => p.items.filter((i) => i.deposit === w).map((i) => ({ row: i.row, name: i.name }));
    const sample = { ...p, items: p.items.filter((i) => i.what !== "same").slice(0, 200).map((i) => ({ row: i.row, name: i.name, what: i.what, changes: i.changes })), depositOn: dep("on"), depositReview: dep("review") };
    const depositOff = req.body?.depositOff === true;
    if (req.body?.apply !== true) return { applied: false, outletId: outlet, ...sample };
    const todo = p.items.filter((i) => i.what !== "same");
    const kept = await keepExceptions(req.body?.exceptions, req.body?.fileName, req.staff!.id);
    if (!todo.length) return { applied: true, outletId: outlet, ...sample, kept };
    // Stock items first (a tracked product must point at one that exists), then the menu in one change, then costs and counts.
    // Stock is counted per unit sold. An item sold by weight is counted in grams (its figures in the file are kg, already turned into
    // grams by the reader), and a sale takes its weight off.
    const tracked = todo.filter((i) => i.stockQty !== undefined || i.lowLevel !== undefined);
    for (const i of tracked) {
      await db.query(
        `INSERT INTO inventory_items (merchant_id, id, name, unit, low_level) VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (merchant_id, id) DO UPDATE SET name=EXCLUDED.name, low_level = COALESCE(EXCLUDED.low_level, inventory_items.low_level),
           unit = CASE WHEN $6 THEN EXCLUDED.unit ELSE inventory_items.unit END`,
        [merchantId, i.id, i.name, i.byWeight ? "g" : i.unit ?? "pcs", i.lowLevel ?? null, !!i.byWeight]);
    }
    const r = await d.catalogAdmin.importProducts(todo.map((i) => ({ id: i.id, name: i.name, category: i.category, ...(i.subcategory ? { subcategory: i.subcategory } : {}), priceCents: i.priceCents, barcode: i.barcode, ...(i.moreBarcodes?.length ? { moreBarcodes: i.moreBarcodes } : {}), tracked: tracked.includes(i), description: i.description, options: i.options, bookPrices: i.bookPrices, ...(i.optionPrices ? { optionPrices: i.optionPrices } : {}), ...(i.openPrice ? { openPrice: true } : {}), ...(i.byWeight ? { byWeight: true } : {}), ...(i.deposit === "on" ? { bcrs: true } : i.deposit === "review" && depositOff ? { bcrs: false } : {}) })));
    if (!r.ok) return reply.code(409).send({ error: "not_imported", problems: r.problems.slice(0, 20) });
    for (const i of todo) if (i.costCents !== undefined) await db.query("INSERT INTO product_costs (merchant_id, product_id, cost_cents) VALUES ($1,$2,$3) ON CONFLICT (merchant_id, product_id) DO UPDATE SET cost_cents=EXCLUDED.cost_cents, updated_at=now()", [merchantId, i.id, i.costCents]);
    // The stock figure in the file is a count: recorded as a movement of the difference, like any stocktake.
    const have = await onHandAt(db, merchantId, outlet);
    for (const i of tracked) {
      if (i.stockQty === undefined) continue;
      const delta = i.stockQty - (have.get(i.id) ?? 0);
      if (delta) await db.query("INSERT INTO stock_movements (merchant_id, item_id, outlet_id, delta, reason, note, staff_id) VALUES ($1,$2,$3,$4,'count','imported from a spreadsheet',$5)", [merchantId, i.id, outlet, delta, req.staff!.id]);
    }
    await d.stockChanged(outlet, tracked.map((i) => i.id)).catch(() => undefined);
    await audit(db, merchantId, req.staff!.id, "catalog.import", { rows: rows.length, added: p.counts.new, changed: p.counts.change, unchanged: p.counts.same, leftOut: p.counts.problems, outlet, ...(sample.depositOn.length ? { depositTurnedOn: sample.depositOn.map((x) => x.name).slice(0, 200) } : {}), ...(sample.depositReview.length ? { [depositOff ? "depositTurnedOff" : "depositLeftOn"]: sample.depositReview.map((x) => x.name).slice(0, 200) } : {}) });
    return { applied: true, outletId: outlet, version: r.version, ...sample, depositOff, kept };
  });

  // What imports could not take and nobody has dealt with yet, oldest first; and marking one as dealt with (it is kept, never deleted).
  app.get("/api/catalog/import/exceptions", manage, async () => ({
    exceptions: (await db.query("SELECT id, file_name, row_no, reason, raw, extract(epoch from created_at)*1000 AS at FROM import_exceptions WHERE merchant_id=$1 AND cleared_at IS NULL ORDER BY created_at, row_no LIMIT 500", [merchantId])).rows
      .map((r) => ({ id: r.id as string, fileName: r.file_name as string, row: r.row_no as number, reason: r.reason as string, raw: r.raw as Record<string, string>, at: Math.round(Number(r.at)) })),
  }));
  app.post<{ Params: { id: string } }>("/api/catalog/import/exceptions/:id/done", manage, async (req, reply) => {
    if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) return reply.code(404).send({ error: "not_found" });
    const r = await db.query("UPDATE import_exceptions SET cleared_at=now(), cleared_by=$3 WHERE merchant_id=$1 AND id=$2 AND cleared_at IS NULL RETURNING file_name, row_no, reason", [merchantId, req.params.id, req.staff!.id]);
    if (!r.rows[0]) return reply.code(404).send({ error: "not_found" });
    await audit(db, merchantId, req.staff!.id, "catalog.import_exception_done", { fileName: r.rows[0].file_name, row: r.rows[0].row_no, reason: r.rows[0].reason });
    return { ok: true };
  });

  // What each item cost the shop: for staff who manage the menu, never part of the menu customers' phones read.
  app.get("/api/catalog/costs", manage, async () => ({ costs: await costsOf(db, merchantId) }));
  app.put<{ Params: { id: string }; Body: { costCents?: number | null } | undefined }>("/api/catalog/products/:id/cost", manage, async (req, reply) => {
    const exists = (await d.catalog.load()).products.some((p) => p.id === req.params.id);
    if (!exists) return reply.code(404).send({ error: "product_not_found" });
    const c = req.body?.costCents;
    if (c === null || c === undefined) await db.query("DELETE FROM product_costs WHERE merchant_id=$1 AND product_id=$2", [merchantId, req.params.id]);
    else if (!Number.isInteger(c) || c < 0 || c > 10_000_000) return reply.code(400).send({ error: "costCents is whole cents of zero or more, or null" });
    else await db.query("INSERT INTO product_costs (merchant_id, product_id, cost_cents) VALUES ($1,$2,$3) ON CONFLICT (merchant_id, product_id) DO UPDATE SET cost_cents=EXCLUDED.cost_cents, updated_at=now()", [merchantId, req.params.id, c]);
    await audit(db, merchantId, req.staff!.id, "catalog.cost", { productId: req.params.id, costCents: c ?? null });
    return { ok: true };
  });
}
