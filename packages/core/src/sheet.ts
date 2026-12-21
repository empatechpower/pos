/**
 * Reading a merchant's item list from a spreadsheet, for bulk import (a grocery has thousands of items; typing them one at a time is
 * not an option). Two parts, both with nothing but the language itself, so they run in the browser and in tests alike:
 *
 *  1. The file as a table of text: an Excel workbook's first sheet (.xlsx) or a CSV file.
 *  2. The table as items: which column is the name, the price, the barcode and so on, worked out from the headings of the exports
 *     merchants actually have (Loyverse, Square, or a sheet they made), and each row cleaned into an item or a stated problem.
 *
 * Nothing here decides what happens to the items; the server does that (apps/server/src/importItems.ts).
 */

// ---- 1. the file as a table ---------------------------------------------------------------------

/** CSV text as rows of cells. Quoted cells may hold commas, quotes ("") and line breaks. A leading byte-order mark is dropped. */
import { BARCODES_MAX, tidyBarcodes } from "./catalog.js";
export function parseCsv(text: string): string[][] {
  const s = text.replace(/^﻿/, "");
  // Excel in some countries saves with semicolons: taken when the first line has more of them than commas.
  const first = s.slice(0, s.search(/\r?\n/) === -1 ? s.length : s.search(/\r?\n/));
  const sep = (first.match(/;/g)?.length ?? 0) > (first.match(/,/g)?.length ?? 0) ? ";" : (first.match(/\t/g)?.length ?? 0) > (first.match(/,/g)?.length ?? 0) ? "\t" : ",";
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (quoted) {
      if (ch === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else quoted = false; }
      else cell += ch;
    } else if (ch === '"' && cell === "") quoted = true;
    else if (ch === sep) { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && s[i + 1] === "\n") i++;
      row.push(cell); cell = "";
      if (row.some((c) => c.trim() !== "")) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim() !== "")) rows.push(row);
  return rows;
}

const u16 = (b: Uint8Array, o: number) => b[o]! | (b[o + 1]! << 8);
const u32 = (b: Uint8Array, o: number) => (b[o]! | (b[o + 1]! << 8) | (b[o + 2]! << 16) | (b[o + 3]! << 24)) >>> 0;

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const ds = new DecompressionStream("deflate-raw");
  const writer = ds.writable.getWriter();
  void writer.write(data as unknown as BufferSource).then(() => writer.close()).catch(() => undefined);
  const chunks: Uint8Array[] = [];
  const reader = ds.readable.getReader();
  for (;;) { const { done, value } = await reader.read(); if (done) break; chunks.push(value as Uint8Array); }
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return out;
}

/** The named files inside a zip (an .xlsx is one), each unpacked when asked for. */
async function zipFiles(b: Uint8Array): Promise<Map<string, () => Promise<Uint8Array>>> {
  // The directory is at the end of the file; its start is named in the last 22 bytes (plus any comment).
  let end = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 66_000); i--) if (u32(b, i) === 0x06054b50) { end = i; break; }
  if (end < 0) throw new Error("not a zip file");
  const count = u16(b, end + 10);
  let at = u32(b, end + 16);
  const files = new Map<string, () => Promise<Uint8Array>>();
  const text = new TextDecoder();
  for (let n = 0; n < count && u32(b, at) === 0x02014b50; n++) {
    const method = u16(b, at + 10), size = u32(b, at + 20), nameLen = u16(b, at + 28), extraLen = u16(b, at + 30), commentLen = u16(b, at + 32), local = u32(b, at + 42);
    const name = text.decode(b.subarray(at + 46, at + 46 + nameLen));
    files.set(name, async () => {
      const start = local + 30 + u16(b, local + 26) + u16(b, local + 28);
      const raw = b.subarray(start, start + size);
      if (method === 0) return raw;
      if (method === 8) return inflateRaw(raw);
      throw new Error("this file is packed in a way that cannot be read");
    });
    at += 46 + nameLen + extraLen + commentLen;
  }
  return files;
}

const unescapeXml = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16))).replace(/&amp;/g, "&");
const cellText = (xml: string) => [...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => unescapeXml(m[1]!)).join("");
/** "C" -> 2, "AA" -> 26 */
const colIndex = (ref: string) => [...ref].reduce((n, ch) => n * 26 + (ch.charCodeAt(0) - 64), 0) - 1;

/**
 * The first sheet of an Excel workbook (.xlsx) as rows of text. Numbers come as Excel stored them ("12.5"); a date comes as Excel's
 * day number, since an item list has no need of dates. At most `maxRows` rows are read.
 */
export async function parseXlsx(bytes: Uint8Array, maxRows = 20_000): Promise<string[][]> {
  const files = await zipFiles(bytes);
  const text = new TextDecoder();
  const read = async (name: string) => { const f = files.get(name); return f ? text.decode(await f()) : null; };
  const shared = [...((await read("xl/sharedStrings.xml")) ?? "").matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => cellText(m[1]!));
  const sheetName = [...files.keys()].filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n)).sort((a, b) => Number(a.match(/\d+/)![0]) - Number(b.match(/\d+/)![0]))[0];
  const sheet = sheetName ? await read(sheetName) : null;
  if (!sheet) throw new Error("this workbook has no sheet");
  const rows: string[][] = [];
  for (const r of sheet.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)) {
    const row: string[] = [];
    for (const c of r[1]!.matchAll(/<c\s([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = c[1]!, body = c[2] ?? "";
      const ref = /\br="([A-Z]+)\d+"/.exec(attrs)?.[1];
      const type = /\bt="([^"]+)"/.exec(attrs)?.[1];
      const v = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
      const value = type === "s" ? (shared[Number(v)] ?? "") : type === "inlineStr" ? cellText(body) : type === "b" ? (v === "1" ? "TRUE" : "FALSE") : unescapeXml(v ?? "");
      const at = ref ? colIndex(ref) : row.length;
      while (row.length < at) row.push("");
      row[at] = value;
    }
    if (row.some((x) => x.trim() !== "")) rows.push(row);
    if (rows.length >= maxRows) break;
  }
  return rows;
}

// ---- 2. the table as items ----------------------------------------------------------------------

export type ItemField = "name" | "variant" | "description" | "category" | "subcategory" | "price" | "barcode" | "sku" | "cost" | "stock" | "low" | "unit" | "types" | "soldas" | "addons";
/**
 * An item has ONE name, and it takes any language (TengSern, 3 Dec 2026): "Thai Wanton Mee 泰式云吞面" is one name. There is no
 * second-name column; a column such as "Chinese name" is not read.
 */
/** What each kind of column is called in the exports merchants have. Compared with spaces, case and punctuation taken out. */
const HEADINGS: Record<ItemField, RegExp> = {
  name: /^(name|itemname|item|productname|product|title|englishname|nameenglish|nameen)$/,
  variant: /^(variationname|variantname|variant|variation|option1value|size)$/,
  description: /^(description|desc|details|itemdescription|productdescription|blurb|notes)$/,
  category: /^(category|categories|categoryname|department|group|reportingcategory)$/,
  subcategory: /^(subcategory|subcategories|subcategoryname|subgroup|subdepartment)$/,
  price: /^(price|variationprice|sellingprice|retailprice|defaultprice|unitprice|saleprice|price.*)$/,
  barcode: /^(barcode|ean|upc|gtin|barcodenumber)$/,
  sku: /^(sku|variationsku|itemcode|code|productcode|plu)$/,
  cost: /^(cost|costprice|unitcost|purchaseprice|buyingprice|cost.*)$/,
  stock: /^(instock|stock|quantity|qty|onhand|stockonhand|currentstock|instock.*)$/,
  low: /^(lowstock|lowstockalert|reorderlevel|reorderpoint|minstock|minimumstock|lowstock.*)$/,
  unit: /^(unit|uom|unitofmeasure)$/,
  // A row's own order types (Waffle's export: "POS (Dine-in)|POS (Takeaway)"): the same item is listed once for each group of order types that has its own price.
  types: /^(variationordertypes)$/,
  // The order types the item is sold under at all (Waffle's "order_types"), beside the ones a row's price is for.
  soldas: /^(ordertypes)$/,
  // The add-on sets (option groups) the item carries, by name only: the file does not say what is in them (Waffle's "add_on_sets").
  addons: /^(addonsets|addonset|modifiersets|modifiergroups|optionsets)$/,
};
const ORDER: ItemField[] = ["name", "variant", "description", "subcategory", "category", "low", "stock", "cost", "price", "barcode", "sku", "unit", "types", "soldas", "addons"];

/** Which column holds what, from the heading row. A heading that could be two things goes to the more specific one. Unknown columns are left out. */
export function mapItemColumns(header: readonly string[]): Partial<Record<ItemField, number>> {
  const out: Partial<Record<ItemField, number>> = {};
  const taken = new Set<number>();
  const clean = header.map((h) => String(h ?? "").toLowerCase().replace(/[^a-z0-9]/g, ""));
  // Exact names first (so "Price" wins over "Price [Outlet 2]"), then the looser ones.
  for (const exact of [true, false]) {
    for (const f of ORDER) {
      if (out[f] !== undefined) continue;
      const i = clean.findIndex((h, n) => !taken.has(n) && h !== "" && HEADINGS[f].test(h) && (!exact || !/\.\*/.test(HEADINGS[f].source) || new RegExp(HEADINGS[f].source.replace(/\|[a-z]+\.\*/g, "")).test(h)));
      if (i >= 0) { out[f] = i; taken.add(i); }
    }
  }
  return out;
}

/**
 * Price columns that name whose price they are: "Price [Take away]", "Price - Grab", "Price (Dine in)", "Take away price". Each is
 * a price list (pricebook) of the shop when its label matches one; the server decides that, since it knows the price lists.
 */
export function findPriceColumns(header: readonly string[]): Array<{ col: number; label: string }> {
  const out: Array<{ col: number; label: string }> = [];
  header.forEach((h, col) => {
    const t = String(h ?? "").trim();
    const m = /^price\s*[\[(:\-–]\s*(.+?)\s*[\])]?$/i.exec(t) ?? /^(.+?)\s+price$/i.exec(t);
    const label = m?.[1]?.trim();
    if (label && !/^(variation|selling|retail|default|unit|sale|cost|purchase|buying|member)$/i.test(label)) out.push({ col, label });
  });
  return out;
}

/** One size of an item (Half Pint, Full Pint): its own price, and its own barcode when it has one. */
/** A unit of kg (or "per kg") means sold by weight: the price in the file is per kg, and its stock figures are in kg. */
export const isKgUnit = (unit: string | undefined): boolean => /^(kg|kgs|kilo|kilos|kilogram|kilograms|per ?kg|\/kg)$/i.test((unit ?? "").trim());

export interface ImportSize { name: string; priceCents: number; barcode?: string; /** Its other barcodes, when the cell held several. */ moreBarcodes?: string[]; /** What this size costs in another price list, when its step up there is not the main list's. By the label. */ prices?: Record<string, number> }
export interface ImportItem {
  /** The row in the file, counting the heading as row 1, for telling the merchant where a problem is. */
  row: number;
  name: string;
  /** Blank when the file gives none: a new item then goes under "Other", and an item already on the menu stays where it is. */
  category: string;
  /** The second level inside the category, when the file has such a column. */
  subcategory?: string;
  /** The price in the main price list. For an item with sizes, the lowest of them. */
  priceCents: number;
  barcode?: string;
  /** Its other barcodes, when the cell held several (separated by commas, semicolons, bars or new lines). */
  moreBarcodes?: string[];
  costCents?: number;
  /** How many are in stock now. Given = the item is counted. */
  stockQty?: number;
  /** Warn when stock is at or below this. */
  lowLevel?: number;
  unit?: string;
  description?: string;
  /** Prices in other price lists, by the label on the column ("Take away"). */
  prices?: Record<string, number>;
  /** Rows that share a name and each give a variation are one item with these sizes. */
  sizes?: ImportSize[];
  /** The file gives no price ("VARIABLE"): an open-price item, the cashier types the price at each sale. */
  openPrice?: boolean;
  /** Add-on sets (option groups) the file names for the item. Only the names: an item gets a set the shop already has under that name. */
  addOns?: string[];
}

/** "POS (Dine-in)" and "POS (Takeaway)" are both "POS": the name before the bracket. "ALL" stays "ALL". */
const typeBase = (t: string): string => t.replace(/\s*\([^)]*\)\s*$/, "").replace(/\s+/g, " ").trim();
const typeBases = (cell: string | undefined): string[] => [...new Set(String(cell ?? "").split("|").map(typeBase).filter(Boolean))];
/**
 * A file that prices an item once for each group of order types (Waffle's export): the names of those groups, most rows first, and a
 * guess at which one holds the shop's main prices (the one on the most rows). Empty when the file has no such column.
 */
export function orderTypeGroups(table: readonly (readonly string[])[], cols: Partial<Record<ItemField, number>>): { bases: string[]; main: string | null } {
  if (cols.types === undefined) return { bases: [], main: null };
  const count = new Map<string, number>();
  for (const r of table.slice(1)) for (const b of typeBases(r[cols.types])) if (b.toUpperCase() !== "ALL") count.set(b, (count.get(b) ?? 0) + 1);
  const bases = [...count].sort((a, b) => b[1] - a[1]).map(([b]) => b);
  return { bases, main: bases[0] ?? null };
}
/** `out` on a note: the item was left out of the import (a problem always is). `rows`: every row of the file that belongs to it. */
export interface ImportProblem { row: number; text: string; out?: boolean; rows?: number[] }

/**
 * What an import could not take, kept in full so nothing is lost (Kickoff C3.19): each row left out, as the file had it (every column
 * under its own heading, the source's own ids included), with why. They are stored beside the menu and are never sellable.
 */
export interface ImportException { row: number; reason: string; raw: Record<string, string> }
export function importExceptions(table: readonly (readonly string[])[], left: readonly ImportProblem[]): ImportException[] {
  const head = (table[0] ?? []).map((h, i) => String(h ?? "").trim() || `Column ${i + 1}`);
  const out = new Map<number, ImportException>();
  for (const p of left) for (const row of p.rows ?? [p.row]) {
    const r = table[row - 1];
    if (row < 2 || !r || out.has(row)) continue;
    const raw: Record<string, string> = {};
    r.forEach((v, i) => { const t = String(v ?? "").trim(); if (t) raw[head[i] ?? `Column ${i + 1}`] = t.slice(0, 500); });
    out.set(row, { row, reason: p.text.slice(0, 300), raw });
  }
  return [...out.values()].sort((a, b) => a.row - b.row);
}

const num = (v: string | undefined): number | null => {
  const t = String(v ?? "").trim().replace(/^(S?\$|SGD|RM)\s*/i, "").replace(/,/g, "");
  if (t === "" || !/^-?\d+(\.\d+)?$/.test(t)) return null;
  return Number(t);
};

/**
 * Are the prices in this column in cents (Square writes 1000 for S$10.00) or in dollars (Loyverse writes 10.00)? A guess for the
 * merchant to confirm on screen: cents when no price has a decimal point and they are mostly 100 or more.
 */
export function pricesLookLikeCents(table: readonly (readonly string[])[], priceCol: number | undefined): boolean {
  if (priceCol === undefined) return false;
  const values = table.slice(1).map((r) => String(r[priceCol] ?? "").trim()).filter((v) => v !== "");
  if (!values.length || values.some((v) => v.includes("."))) return false;
  const nums = values.map((v) => num(v)).filter((n): n is number => n !== null && n > 0);
  return nums.length > 0 && nums.filter((n) => n >= 100).length / nums.length > 0.8;
}

const PLAIN_VARIANT = /^(default|regular|standard|normal|none|n\/a|-)?$/i;

/**
 * Each row as an item, or a problem said in plain words. `cents`: the price and cost columns are already in cents.
 *
 * Sizes: rows that share a name and each give a different variation ("Asahi Beer" with "Half Pint" and "Full Pint") are ONE item
 * with those sizes. A lone row with a variation is a plain item named "Name (Variation)". `notes` are things the merchant should
 * know about a row that is still imported.
 */
export function rowsToItems(table: readonly (readonly string[])[], cols: Partial<Record<ItemField, number>>, o: { cents: boolean; priceColumns?: ReadonlyArray<{ col: number; label: string }>; /** Where the file prices an item by order type: the order type whose rows are the main prices ("POS"). Missing = the one on the most rows. */ mainType?: string }): { items: ImportItem[]; problems: ImportProblem[]; notes: ImportProblem[] } {
  const problems: ImportProblem[] = [];
  const notes: ImportProblem[] = [];
  if (cols.name === undefined) return { items: [], notes, problems: [{ row: 1, text: "No column for the item's name was found. Name the column \"Name\"." }] };
  if (cols.price === undefined) return { items: [], notes, problems: [{ row: 1, text: "No column for the price was found. Name the column \"Price\"." }] };
  const money = (v: string | undefined) => { const n = num(v); return n === null ? null : Math.round(o.cents ? n : n * 100); };
  const get = (r: readonly string[], f: ItemField) => (cols[f] === undefined ? "" : String(r[cols[f]!] ?? "").trim());
  // The other price lists' columns: every labelled price column except the one already taken as the price.
  const extra = (o.priceColumns ?? []).filter((c) => c.col !== cols.price);
  interface Raw extends ImportItem { variant: string; types?: string[]; /** Where the item is sold at all; missing = everywhere. */ soldAs?: string[] }
  let raws: Raw[] = [];
  for (let i = 1; i < table.length; i++) {
    const r = table[i]!;
    const row = i + 1;
    const bad = (text: string) => void problems.push({ row, text });
    const base = get(r, "name").replace(/\s+/g, " ");
    if (!base) { if (r.some((c) => String(c ?? "").trim() !== "")) bad("No name."); continue; }
    const variant = get(r, "variant").replace(/\s+/g, " ");
    const label = variant && !PLAIN_VARIANT.test(variant) ? `${base} (${variant})` : base;
    // "VARIABLE" (Waffle) or "open": the item has no price of its own, the cashier types it at each sale.
    const open = /^(variable|open|open price)$/i.test(get(r, "price"));
    const priceCents = open ? 0 : money(get(r, "price"));
    if (priceCents === null) { bad(`${label}: the price "${get(r, "price")}" is not a number.`); continue; }
    if (priceCents < 0 || priceCents > 10_000_000) { bad(`${label}: the price is out of range.`); continue; }
    const item: Raw = { row, name: base.slice(0, 80), variant: PLAIN_VARIANT.test(variant) ? "" : variant.slice(0, 40), category: get(r, "category").replace(/\s+/g, " ").slice(0, 60), priceCents };
    if (open) item.openPrice = true;
    if (cols.types !== undefined) item.types = typeBases(r[cols.types]);
    if (cols.addons !== undefined) { const a = [...new Set(String(r[cols.addons] ?? "").split("|").map((x) => x.replace(/\s+/g, " ").trim().slice(0, 60)).filter(Boolean))].slice(0, 20); if (a.length) item.addOns = a; }
    if (cols.soldas !== undefined) { const b = typeBases(r[cols.soldas]); if (b.length && !b.some((t) => t.toUpperCase() === "ALL")) item.soldAs = b; }
    const sub = get(r, "subcategory").replace(/\s+/g, " ").slice(0, 60);
    if (sub) item.subcategory = sub;
    // A barcode column wins; a SKU is used as the code to scan when there is no barcode.
    // One cell may hold several codes for the one item (the same drink from different origins): separated by commas, semicolons, bars
    // or new lines. The first is the item's main code. Spaces inside a code are dropped, as before.
    const cell = (get(r, "barcode") || get(r, "sku")).split(/[,;|\n]+/).map((x) => x.replace(/\s+/g, "")).filter((x) => x && x !== "0");
    if (cell.length) {
      const { codes, bad: wrong } = tidyBarcodes(cell);
      if (wrong !== undefined) { bad(`${label}: the barcode "${wrong}" must be 3 to 40 letters, digits, dots or dashes.`); continue; }
      if (codes.length > BARCODES_MAX) { bad(`${label}: at most ${BARCODES_MAX} barcodes on one item.`); continue; }
      item.barcode = codes[0]!;
      if (codes.length > 1) item.moreBarcodes = codes.slice(1);
    }
    if (get(r, "cost") !== "") { const c = money(get(r, "cost")); if (c === null || c < 0 || c > 10_000_000) { bad(`${label}: the cost "${get(r, "cost")}" is not a number.`); continue; } item.costCents = c; }
    if (get(r, "unit")) item.unit = get(r, "unit").slice(0, 12);
    // An item sold by weight is counted by weight: its stock and low-stock level are read in kg (up to 3 decimals) and kept in grams.
    const kg = isKgUnit(item.unit);
    const count = (col: "stock" | "low", what: string): number | null | undefined => {
      if (get(r, col) === "") return undefined;
      const q = num(get(r, col));
      const whole = q === null ? NaN : kg ? Math.round(q * 1000) : q;
      if (q === null || q < 0 || !Number.isInteger(whole) || Math.abs(whole - (kg ? q * 1000 : q)) > 1e-6 || whole > 100_000_000) { bad(`${label}: the ${what} "${get(r, col)}" must be ${kg ? "a weight in kg of zero or more, with up to 3 decimals" : "a whole number of zero or more"}.`); return null; }
      return whole;
    };
    const stock = count("stock", "stock"); if (stock === null) continue; if (stock !== undefined) item.stockQty = stock;
    const low = count("low", "low-stock level"); if (low === null) continue; if (low !== undefined) item.lowLevel = low;
    if (get(r, "description")) item.description = get(r, "description").replace(/\s+/g, " ").slice(0, 300);
    let wrong = false;
    for (const c of extra) {
      const v = String(r[c.col] ?? "").trim();
      if (v === "") continue;
      const cents = money(v);
      if (cents === null || cents < 0 || cents > 10_000_000) { bad(`${label}: the ${c.label} price "${v}" is not a number.`); wrong = true; break; }
      (item.prices ??= {})[c.label] = cents;
    }
    if (!wrong) raws.push(item);
  }
  // Add-on sets belong to the item: every row of it carries the ones named on any of its rows.
  if (cols.addons !== undefined) {
    const all = new Map<string, string[]>();
    for (const r of raws) { const k = r.name.toLowerCase(); const a = all.get(k) ?? []; for (const x of r.addOns ?? []) if (!a.some((y) => y.toLowerCase() === x.toLowerCase())) a.push(x); all.set(k, a); }
    for (const r of raws) { const a = all.get(r.name.toLowerCase())!; if (a.length) r.addOns = a.slice(0, 20); }
  }
  // Priced by order type: the rows of one item and size are folded into one. The main order type's row gives the price; the row of
  // another order type gives the price in the price list of that name ("EV & Tenant"). An item listed once is that price wherever it is sold.
  if (cols.types !== undefined) {
    const main = (o.mainType ?? orderTypeGroups(table, cols).main ?? "").toLowerCase();
    const isAll = (x: Raw) => !x.types?.length || x.types.some((t) => t.toUpperCase() === "ALL");
    const sold = (x: Raw, b: string) => !x.soldAs || x.soldAs.some((t) => t.toLowerCase() === b.toLowerCase());
    const has = (x: Raw, b: string) => sold(x, b) && (isAll(x) || x.types!.some((t) => t.toLowerCase() === b.toLowerCase()));
    // Some files give the other order type's price as a variation of its own, named after it ("Hot EV" beside "Hot", or just "EV"
    // beside the plain item). Such a row is the same variation, priced for that order type.
    const words = (t: string) => t.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
    const perItem = new Map<string, Raw[]>();
    for (const r of raws) { const k = r.name.toLowerCase(); perItem.set(k, [...(perItem.get(k) ?? []), r]); }
    for (const g of perItem.values()) {
      const mains = g.filter((x) => has(x, main));
      for (const x of g) {
        if (mains.includes(x) || isAll(x) || mains.some((m) => m.variant.toLowerCase() === x.variant.toLowerCase())) continue;
        const drop = new Set(x.types!.flatMap(words));
        const left = words(x.variant).filter((w) => !drop.has(w)).join(" ");
        if (left === words(x.variant).join(" ")) continue;
        const m = mains.find((y) => words(y.variant).join(" ") === left);
        if (m) x.variant = m.variant;
      }
    }
    const same = new Map<string, Raw[]>();
    for (const r of raws) { const k = `${r.name.toLowerCase()}\u0000${r.variant.toLowerCase()}`; same.set(k, [...(same.get(k) ?? []), r]); }
    // The order types that have prices of their own somewhere in the file: each is a price list.
    const lists = new Set<string>();
    for (const g of same.values()) { const m = g.find((x) => has(x, main)); for (const x of g) if (x !== m && !isAll(x)) for (const t of x.types!) if (m && !has(m, t)) lists.add(t); }
    const folded: Raw[] = [];
    for (const g of same.values()) {
      const m = g.find((x) => has(x, main));
      if (!m) {
        const mainName = o.mainType ?? orderTypeGroups(table, cols).main;
        const only = [...new Set(g.flatMap((x) => (sold(x, main) ? x.types ?? [] : x.soldAs ?? [])))].join(", ");
        const text = `${g[0]!.name}: ${g.some((x) => sold(x, main)) ? `the file has a price for it only under ${only}` : `it is sold only under ${only}`}, not under ${mainName}, so it was not imported.`;
        // One note for the item, however many sizes it has; every one of its rows is remembered, so all of them are kept.
        const said = notes.find((n) => n.text === text);
        if (said) said.rows = [...(said.rows ?? []), ...g.map((x) => x.row)].sort((p, q) => p - q);
        else notes.push({ row: g[0]!.row, text, out: true, rows: g.map((x) => x.row) });
        continue;
      }
      for (const x of g) if (x !== m) for (const t of x.types ?? []) if (lists.has(t) && !x.openPrice) (m.prices ??= {})[t] = x.priceCents;
      // Sold under that order type at the one price: the price list gets it too, or the item would not be sold there at all.
      if (!m.openPrice) for (const t of lists) if (m.prices?.[t] === undefined && has(m, t)) (m.prices ??= {})[t] = m.priceCents;
      folded.push(m);
    }
    raws = folded.sort((a, b) => a.row - b.row);
  }
  // Rows that share a name: sizes of one item when every one of them names a different variation.
  const groups = new Map<string, Raw[]>();
  for (const r of raws) { const k = r.name.toLowerCase(); groups.set(k, [...(groups.get(k) ?? []), r]); }
  const items: ImportItem[] = [];
  const done = new Set<Raw>();
  for (const r of raws) {
    if (done.has(r)) continue;
    const g = groups.get(r.name.toLowerCase())!;
    const sized = g.length > 1 && g.every((x) => x.variant) && new Set(g.map((x) => x.variant.toLowerCase())).size === g.length && g.length <= 30;
    if (!sized) {
      const { variant, types: _t, soldAs: _s, ...plain } = r;
      items.push(variant ? { ...plain, name: `${r.name} (${variant})`.slice(0, 80) } : plain);
      done.add(r);
      continue;
    }
    for (const x of g) done.add(x);
    const first = g[0]!;
    const { variant: _v, barcode: _b, moreBarcodes: _mb, prices: _p, stockQty, lowLevel, unit: _u, types: _ty, soldAs: _sa, ...head } = first;
    const item: ImportItem = {
      ...head,
      priceCents: Math.min(...g.map((x) => x.priceCents)),
      ...(g.find((x) => x.description) ? { description: g.find((x) => x.description)!.description } : {}),
      sizes: g.map((x) => ({ name: x.variant, priceCents: x.priceCents, ...(x.barcode ? { barcode: x.barcode } : {}), ...(x.moreBarcodes?.length ? { moreBarcodes: x.moreBarcodes } : {}) })),
    };
    // Another price list holds one price for the item: what its cheapest size costs there. A size whose step up is different in that
    // list keeps its own price there (the price list's own price for that size).
    for (const label of new Set(g.flatMap((x) => Object.keys(x.prices ?? {})))) {
      const priced = g.filter((x) => x.prices?.[label] !== undefined);
      if (priced.length !== g.length) { notes.push({ row: first.row, text: `${first.name}: not every size has a ${label} price, so its ${label} prices were not imported.` }); continue; }
      const base = Math.min(...g.map((x) => x.prices![label]!));
      (item.prices ??= {})[label] = base;
      g.forEach((x, n) => { if (x.prices![label]! - base !== x.priceCents - item.priceCents) (item.sizes![n]!.prices ??= {})[label] = x.prices![label]!; });
    }
    // Stock is counted per item here, not per size, so a sheet's stock figures for sizes cannot be used.
    if (g.some((x) => x.stockQty !== undefined || x.lowLevel !== undefined) || stockQty !== undefined || lowLevel !== undefined) notes.push({ row: first.row, text: `${first.name}: it has sizes, so its stock figures were not imported. Set its stock up on the Stock screen.` });
    if (new Set(g.map((x) => x.costCents)).size > 1) notes.push({ row: first.row, text: `${first.name}: its sizes have different costs; the cost of ${first.variant} was kept for the item.` });
    items.push(item);
  }
  return { items, problems, notes };
}
