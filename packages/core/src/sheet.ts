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

export type ItemField = "name" | "variant" | "category" | "price" | "barcode" | "sku" | "cost" | "stock" | "low" | "unit";
/** What each kind of column is called in the exports merchants have. Compared with spaces, case and punctuation taken out. */
const HEADINGS: Record<ItemField, RegExp> = {
  name: /^(name|itemname|item|productname|product|description|title)$/,
  variant: /^(variationname|variantname|variant|variation|option1value|size)$/,
  category: /^(category|categories|categoryname|department|group|reportingcategory)$/,
  price: /^(price|variationprice|sellingprice|retailprice|defaultprice|unitprice|saleprice|price.*)$/,
  barcode: /^(barcode|ean|upc|gtin|barcodenumber)$/,
  sku: /^(sku|variationsku|itemcode|code|productcode|plu)$/,
  cost: /^(cost|costprice|unitcost|purchaseprice|buyingprice|cost.*)$/,
  stock: /^(instock|stock|quantity|qty|onhand|stockonhand|currentstock|instock.*)$/,
  low: /^(lowstock|lowstockalert|reorderlevel|reorderpoint|minstock|minimumstock|lowstock.*)$/,
  unit: /^(unit|uom|unitofmeasure)$/,
};
const ORDER: ItemField[] = ["name", "variant", "category", "low", "stock", "cost", "price", "barcode", "sku", "unit"];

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

export interface ImportItem {
  /** The row in the file, counting the heading as row 1, for telling the merchant where a problem is. */
  row: number;
  name: string;
  category: string;
  priceCents: number;
  barcode?: string;
  costCents?: number;
  /** How many are in stock now. Given = the item is counted. */
  stockQty?: number;
  /** Warn when stock is at or below this. */
  lowLevel?: number;
  unit?: string;
}
export interface ImportProblem { row: number; text: string }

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

/**
 * Each row as an item, or a problem said in plain words. `cents`: the price and cost columns are already in cents. A row with a
 * variation ("Half Pint") becomes its own item, named "Asahi Beer (Half Pint)": this import makes plain items, not items with sizes.
 */
export function rowsToItems(table: readonly (readonly string[])[], cols: Partial<Record<ItemField, number>>, o: { cents: boolean }): { items: ImportItem[]; problems: ImportProblem[] } {
  const items: ImportItem[] = [];
  const problems: ImportProblem[] = [];
  if (cols.name === undefined) return { items, problems: [{ row: 1, text: "No column for the item's name was found. Name the column \"Name\"." }] };
  if (cols.price === undefined) return { items, problems: [{ row: 1, text: "No column for the price was found. Name the column \"Price\"." }] };
  const money = (v: string | undefined) => { const n = num(v); return n === null ? null : Math.round(o.cents ? n : n * 100); };
  const get = (r: readonly string[], f: ItemField) => (cols[f] === undefined ? "" : String(r[cols[f]!] ?? "").trim());
  for (let i = 1; i < table.length; i++) {
    const r = table[i]!;
    const row = i + 1;
    const bad = (text: string) => void problems.push({ row, text });
    const base = get(r, "name");
    if (!base) { if (r.some((c) => String(c ?? "").trim() !== "")) bad("No name."); continue; }
    const variant = get(r, "variant");
    const name = (variant && !/^(default|regular|standard|none|-)$/i.test(variant) ? `${base} (${variant})` : base).replace(/\s+/g, " ").slice(0, 80);
    const priceCents = money(get(r, "price"));
    if (priceCents === null) { bad(`${name}: the price "${get(r, "price")}" is not a number.`); continue; }
    if (priceCents < 0 || priceCents > 10_000_000) { bad(`${name}: the price is out of range.`); continue; }
    const item: ImportItem = { row, name, category: get(r, "category").replace(/\s+/g, " ").slice(0, 60) || "Other", priceCents };
    // A barcode column wins; a SKU is used as the code to scan when there is no barcode.
    const code = (get(r, "barcode") || get(r, "sku")).replace(/\s+/g, "");
    if (code && code !== "0") {
      if (!/^[A-Za-z0-9._-]{3,40}$/.test(code)) { bad(`${name}: the barcode "${code}" must be 3 to 40 letters, digits, dots or dashes.`); continue; }
      item.barcode = code;
    }
    if (get(r, "cost") !== "") { const c = money(get(r, "cost")); if (c === null || c < 0 || c > 10_000_000) { bad(`${name}: the cost "${get(r, "cost")}" is not a number.`); continue; } item.costCents = c; }
    if (get(r, "stock") !== "") { const q = num(get(r, "stock")); if (q === null || !Number.isInteger(q) || q < 0 || q > 100_000_000) { bad(`${name}: the stock "${get(r, "stock")}" must be a whole number of zero or more.`); continue; } item.stockQty = q; }
    if (get(r, "low") !== "") { const q = num(get(r, "low")); if (q === null || !Number.isInteger(q) || q < 0 || q > 100_000_000) { bad(`${name}: the low-stock level "${get(r, "low")}" must be a whole number.`); continue; } item.lowLevel = q; }
    if (get(r, "unit")) item.unit = get(r, "unit").slice(0, 12);
    items.push(item);
  }
  return { items, problems };
}
