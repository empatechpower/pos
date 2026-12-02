import { randomBytes } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Catalog, ImportItem, ImportProblem } from "@pos/core";
import { audit, type Permission } from "./auth.js";
import type { PgCatalogStore } from "./catalog.js";
import type { Db } from "./db/pool.js";
import { onHandAt } from "./stock.js";

/**
 * Bringing in a merchant's item list in one go, and the two figures a grocery needs beside the price: what an item cost, and the
 * stock level to warn at. The spreadsheet is read in the browser (packages/core sheet.ts); what arrives here is the cleaned rows.
 *
 * The import is always shown before it is done: how many items are new, how many change, how many stay as they are, and every row
 * that cannot be taken, with why. Nothing is written until the merchant says so, and then every item goes in or none does. An item
 * already on the menu is recognised by its barcode, else by its exact name, so importing the same file twice changes nothing.
 * Nothing is ever deleted by an import.
 */
export const IMPORT_MAX = 10_000;

export interface PlannedItem extends ImportItem { id: string; what: "new" | "change" | "same"; changes: string[] }
export interface ImportPlan { items: PlannedItem[]; problems: ImportProblem[]; counts: { new: number; change: number; same: number; problems: number } }

const slug = (name: string) => (name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 26) || "item");
const money = (c: number) => `S$${(c / 100).toFixed(2)}`;

/** What importing these rows would do to this menu. Pure: nothing is read or written. */
export function planImport(rows: readonly ImportItem[], catalog: Pick<Catalog, "products" | "pricebooks" | "defaultPricebookId">, have: { costs: Record<string, number>; onHand: Map<string, number>; lowLevels: Map<string, number | null> }, newId: (name: string) => string = (n) => `${slug(n)}-${randomBytes(3).toString("hex")}`): ImportPlan {
  const problems: ImportProblem[] = [];
  const items: PlannedItem[] = [];
  const prices = catalog.pricebooks.find((b) => b.id === catalog.defaultPricebookId)?.prices ?? {};
  const byCode = new Map(catalog.products.filter((p) => p.barcode).map((p) => [p.barcode!, p]));
  const byName = new Map<string, (typeof catalog.products)[number] | null>();
  for (const p of catalog.products) { const k = p.name.trim().toLowerCase(); byName.set(k, byName.has(k) ? null : p); } // null = two items share the name
  const seenCode = new Map<string, number>(); const seenName = new Map<string, number>(); const seenId = new Map<string, number>();
  for (const r of rows.slice(0, IMPORT_MAX)) {
    const bad = (text: string) => void problems.push({ row: r.row, text });
    const key = r.name.trim().toLowerCase();
    if (r.barcode && seenCode.has(r.barcode)) { bad(`${r.name}: the barcode ${r.barcode} is also on row ${seenCode.get(r.barcode)}. One barcode belongs to one item.`); continue; }
    if (!r.barcode && seenName.has(key)) { bad(`${r.name}: this name is also on row ${seenName.get(key)}, and neither has a barcode to tell them apart.`); continue; }
    let existing = r.barcode ? byCode.get(r.barcode) : undefined;
    if (!existing) {
      const n = byName.get(key);
      if (n === null) { bad(`${r.name}: two items on the menu already have this name, so it is not clear which one this row is. Give it a barcode.`); continue; }
      // A row with a barcode never takes over an item that already carries a different barcode.
      if (n && !(r.barcode && n.barcode && n.barcode !== r.barcode)) existing = n;
    }
    if (existing && seenId.has(existing.id)) { bad(`${r.name}: this is the same item as row ${seenId.get(existing.id)}.`); continue; }
    if (r.barcode) seenCode.set(r.barcode, r.row);
    seenName.set(key, r.row);
    const id = existing?.id ?? newId(r.name);
    seenId.set(id, r.row);
    const changes: string[] = [];
    if (existing) {
      if (existing.name !== r.name) changes.push(`name: ${existing.name} to ${r.name}`);
      if (existing.category !== r.category) changes.push(`category: ${existing.category} to ${r.category}`);
      if (prices[id] !== r.priceCents) changes.push(`price: ${prices[id] === undefined ? "none" : money(prices[id]!)} to ${money(r.priceCents)}`);
      if (r.barcode && existing.barcode !== r.barcode) changes.push(`barcode: ${existing.barcode ?? "none"} to ${r.barcode}`);
      if (r.costCents !== undefined && have.costs[id] !== r.costCents) changes.push(`cost: ${have.costs[id] === undefined ? "none" : money(have.costs[id]!)} to ${money(r.costCents)}`);
      if (r.stockQty !== undefined && (have.onHand.get(id) ?? (existing.stock ? 0 : undefined)) !== r.stockQty) changes.push(`stock: ${have.onHand.get(id) ?? "not counted"} to ${r.stockQty}`);
      if (r.lowLevel !== undefined && (have.lowLevels.get(id) ?? null) !== r.lowLevel) changes.push(`low-stock level: ${have.lowLevels.get(id) ?? "none"} to ${r.lowLevel}`);
      // An item whose stock is a recipe's ingredients is not turned into a counted item by a spreadsheet.
      if ((r.stockQty !== undefined || r.lowLevel !== undefined) && existing.stock && !(existing.stock.basis === "finished" && existing.stock.itemId === id)) { bad(`${r.name}: its stock is already set up another way (a recipe, or another stock item), so the stock figures on this row cannot be used. Leave them blank.`); continue; }
    }
    items.push({ ...r, id, what: !existing ? "new" : changes.length ? "change" : "same", changes });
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
      if (!name || price === undefined || [price, cost, stock, low].some((v) => Number.isNaN(v)) || (barcode !== undefined && !/^[A-Za-z0-9._-]{3,40}$/.test(barcode))) return null;
      out.push({ row: Number(x.row) || out.length + 2, name, category: String(x.category ?? "").replace(/\s+/g, " ").trim().slice(0, 60) || "Other", priceCents: price, ...(barcode ? { barcode } : {}), ...(cost !== undefined ? { costCents: cost } : {}), ...(stock !== undefined ? { stockQty: stock } : {}), ...(low !== undefined ? { lowLevel: low } : {}), ...(x.unit ? { unit: String(x.unit).slice(0, 12) } : {}) });
    }
    return out;
  };
  const plan = async (rows: ImportItem[], outlet: string) => {
    const lows = new Map((await db.query("SELECT id, low_level FROM inventory_items WHERE merchant_id=$1", [merchantId])).rows.map((r) => [r.id as string, r.low_level as number | null]));
    return planImport(rows, await d.catalog.load(), { costs: await costsOf(db, merchantId), onHand: await onHandAt(db, merchantId, outlet), lowLevels: lows });
  };

  /**
   * Show what an import would do (`apply` not set), or do it. Doing it re-works the plan from the menu as it is now, so what is
   * applied is what would be shown at that moment. Rows with problems are left out; the rest go in together or not at all.
   */
  app.post<{ Body: { rows?: unknown; apply?: boolean; outletId?: string } | undefined }>("/api/catalog/import", { ...manage, bodyLimit: 8 * 1024 * 1024 }, async (req, reply) => {
    const rows = clean(req.body?.rows);
    if (!rows) return reply.code(400).send({ error: "rows must be a list of items with a name and a price in whole cents" });
    const outlet = await d.outletOf(req.body?.outletId);
    const p = await plan(rows, outlet);
    const sample = { ...p, items: p.items.filter((i) => i.what !== "same").slice(0, 200).map((i) => ({ row: i.row, name: i.name, what: i.what, changes: i.changes })) };
    if (req.body?.apply !== true) return { applied: false, outletId: outlet, ...sample };
    const todo = p.items.filter((i) => i.what !== "same");
    if (!todo.length) return { applied: true, outletId: outlet, ...sample };
    // Stock items first (a tracked product must point at one that exists), then the menu in one change, then costs and counts.
    const tracked = todo.filter((i) => i.stockQty !== undefined || i.lowLevel !== undefined);
    for (const i of tracked) {
      await db.query(
        `INSERT INTO inventory_items (merchant_id, id, name, unit, low_level) VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (merchant_id, id) DO UPDATE SET name=EXCLUDED.name, low_level = COALESCE(EXCLUDED.low_level, inventory_items.low_level)`,
        [merchantId, i.id, i.name, i.unit ?? "pcs", i.lowLevel ?? null]);
    }
    const r = await d.catalogAdmin.importProducts(todo.map((i) => ({ id: i.id, name: i.name, category: i.category, priceCents: i.priceCents, barcode: i.barcode, tracked: tracked.includes(i) })));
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
    await audit(db, merchantId, req.staff!.id, "catalog.import", { rows: rows.length, added: p.counts.new, changed: p.counts.change, unchanged: p.counts.same, leftOut: p.counts.problems, outlet });
    return { applied: true, outletId: outlet, version: r.version, ...sample };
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
