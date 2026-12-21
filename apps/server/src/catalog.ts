import { randomBytes } from "node:crypto";
import { BARCODES_MAX, tidyBarcodes, SET_PACKAGING, setPackagingOf, type SetPackaging, CELL_SEP, PART_SEP, optionPriceKey, subcategoryKey, validateCatalog, variantAxes, withComboAvailability, type BuilderSpec, type Catalog, type Channel, type ChannelKind, type OptionGroup, type PricebookAssignment, type PriceChange, type PriceOverride, type PriceZone, type Product, type TaxGroup, type TaxRule, validateTax, type ProductStock, type Promotion, validatePromotion } from "@pos/core";
import { MAX_IMAGE_BYTES, sniffImage } from "./brand.js";
import type pg from "pg";
import type { Db } from "./db/pool.js";

export interface CatalogStore {
  load(): Promise<Catalog>;
  /** Just the version number: one small query, for devices to ask "has the menu changed?" */
  version(): Promise<number>;
}

export class StaticCatalogStore implements CatalogStore {
  constructor(private readonly catalog: Catalog) {}
  async load() {
    return this.catalog;
  }
  async version() {
    return this.catalog.version;
  }
}

export type ChangeResult = { ok: true; version: number; detail: Record<string, unknown> } | { ok: false; problems: string[] };

const shortId = (prefix: string) => `${prefix}-${randomBytes(4).toString("hex")}`;

/**
 * Postgres catalog for one merchant. Every change runs in one transaction that locks the catalog,
 * applies the edit, re-validates the whole result, and bumps the version. A change that would leave
 * the catalog inconsistent is rolled back and reported, never half-applied.
 */
/** The most dining options (channels) one shop can have. */
export const MAX_CHANNELS = 8;

/** Put the category's default container on one item (only where a default is set and the container still exists as one). */
const CATEGORY_PACK_SQL = `UPDATE products p SET packaging_product_id = d.packaging_product_id, containers_per_unit = d.containers_per_unit
  FROM category_packaging d
  WHERE p.merchant_id=$1 AND p.id=$2 AND NOT p.system_managed AND d.merchant_id = p.merchant_id AND d.category = p.category
    AND EXISTS (SELECT 1 FROM products b WHERE b.merchant_id = p.merchant_id AND b.id = d.packaging_product_id AND b.system_managed)`;

export class PgCatalogStore implements CatalogStore {
  constructor(
    private readonly db: Db,
    private readonly merchantId: string,
  ) {}

  /** Load a starting catalog (and photos, if given) the first time a merchant has none. */
  async ensureSeeded(seed: Catalog, images?: ReadonlyMap<string, { bytes: Buffer; type: string }>): Promise<void> {
    const client = await this.db.connect();
    try {
      await client.query("BEGIN");
      const ins = await client.query(
        "INSERT INTO catalog_meta (merchant_id, version, default_pricebook_id) VALUES ($1,1,$2) ON CONFLICT DO NOTHING RETURNING 1",
        [this.merchantId, seed.defaultPricebookId],
      );
      if (ins.rowCount) {
        const m = this.merchantId;
        for (const p of seed.products) {
          const img = images?.get(p.id);
          await client.query(
            "INSERT INTO products (merchant_id,id,name,category,sold_out,points_exempt,description,alt_name,options,image_version,bcrs,names,builder,tax_inclusive,tax_group) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13::jsonb,$14,$15)",
            [m, p.id, p.name, p.category, !!p.soldOut, !!p.pointsExempt, p.description ?? null, p.altName ?? null, p.options ? JSON.stringify(p.options) : null, img ? 1 : 0, !!p.bcrs, p.names && Object.keys(p.names).length ? JSON.stringify(p.names) : null, p.builder ? JSON.stringify(p.builder) : null, p.taxInclusive ?? null, p.taxGroup ?? null],
          );
          if (img) await client.query("INSERT INTO product_images (merchant_id,product_id,bytes,type,version) VALUES ($1,$2,$3,$4,1)", [m, p.id, img.bytes, img.type]);
        }
        for (const b of seed.pricebooks) {
          await client.query("INSERT INTO pricebooks (merchant_id,id,name,missing) VALUES ($1,$2,$3,$4)", [m, b.id, b.name, b.missing]);
          for (const [pid, cents] of Object.entries(b.prices))
            await client.query("INSERT INTO pricebook_prices (merchant_id,pricebook_id,product_id,price_cents) VALUES ($1,$2,$3,$4)", [m, b.id, pid, cents]);
        }
        for (const c of seed.channels)
          await client.query("INSERT INTO channels (merchant_id,id,name,kind,service_charge,active) VALUES ($1,$2,$3,$4,$5,$6)", [m, c.id, c.name, c.kind, c.serviceCharge, c.active]);
        for (const a of seed.assignments)
          await client.query("INSERT INTO pricebook_assignments (merchant_id,pricebook_id,outlet_id,channel_id) VALUES ($1,$2,$3,$4)", [m, a.pricebookId, a.outletId ?? null, a.channelId ?? null]);
      }
      await client.query("COMMIT");
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  }

  async load(): Promise<Catalog> {
    return withComboAvailability(await this.read(this.db));
  }

  async version(): Promise<number> {
    const r = await this.db.query("SELECT version FROM catalog_meta WHERE merchant_id=$1", [this.merchantId]);
    return Number(r.rows[0]?.version ?? 0);
  }

  private async read(q: Pick<pg.Pool, "query">): Promise<Catalog> {
    const m = this.merchantId;
    const [meta, products, books, prices, channels, assigns, offs, catNames, zoneRows, zoneOutlets, zoneBooks, overrideRows, changeRows, promoRows, outletDates, taxGroupRows, taxRuleRows, optionPriceRows] = await Promise.all([
      q.query("SELECT version, default_pricebook_id FROM catalog_meta WHERE merchant_id=$1", [m]),
      q.query("SELECT barcode,more_barcodes,id,name,category,subcategory,sold_out,points_exempt,description,alt_name,options,image_version,bcrs,bcrs_units,names,builder,tax_inclusive,tax_group,stock,by_weight,packaging_product_id,containers_per_unit,system_managed,set_packaging,open_price,notice,extract(epoch from sell_from)*1000 AS sell_from_ms,extract(epoch from sell_until)*1000 AS sell_until_ms FROM products WHERE merchant_id=$1 ORDER BY sort", [m]),
      q.query("SELECT id,name,missing FROM pricebooks WHERE merchant_id=$1 ORDER BY name", [m]),
      q.query("SELECT pricebook_id, product_id, price_cents, member_price_cents FROM pricebook_prices WHERE merchant_id=$1", [m]),
      q.query("SELECT id,name,kind,service_charge,active,commission_rate_pct,packaging FROM channels WHERE merchant_id=$1 ORDER BY sort", [m]),
      q.query("SELECT pricebook_id, outlet_id, channel_id FROM pricebook_assignments WHERE merchant_id=$1", [m]),
      q.query("SELECT pricebook_id, product_id FROM pricebook_off WHERE merchant_id=$1", [m]),
      q.query("SELECT category, names FROM category_names WHERE merchant_id=$1", [m]),
      q.query("SELECT id, name FROM price_zones WHERE merchant_id=$1 ORDER BY name", [m]),
      q.query("SELECT outlet_id, zone_id FROM price_zone_outlets WHERE merchant_id=$1 ORDER BY outlet_id", [m]),
      q.query("SELECT zone_id, channel_id, pricebook_id FROM price_zone_books WHERE merchant_id=$1", [m]),
      q.query("SELECT id, title, product_id, pricebook_id, price_cents, starts_at, ends_at FROM price_overrides WHERE merchant_id=$1 ORDER BY starts_at, id", [m]),
      q.query("SELECT id, product_id, pricebook_id, price_cents, extract(epoch from effective_at)*1000 AS from_ms FROM price_changes WHERE merchant_id=$1 ORDER BY effective_at, id", [m]),
      q.query("SELECT data FROM promotions WHERE merchant_id=$1 ORDER BY created_at, id", [m]),
      q.query("SELECT product_id, outlet_id, extract(epoch from sell_from)*1000 AS from_ms, extract(epoch from sell_until)*1000 AS until_ms FROM product_outlet_dates WHERE merchant_id=$1", [m]),
      q.query("SELECT id, name, rate FROM tax_groups WHERE merchant_id=$1 ORDER BY name, id", [m]),
      q.query("SELECT id, pricebook_id, channel_id, product_id, category, tax_group FROM tax_rules WHERE merchant_id=$1 ORDER BY sort, id", [m]),
      q.query("SELECT pricebook_id, product_id, group_id, choice_id, price_cents FROM pricebook_option_prices WHERE merchant_id=$1", [m]),
    ]);
    const liveCategories = new Set(products.rows.map((p) => p.category as string));
    for (const p of products.rows) if (p.subcategory) liveCategories.add(subcategoryKey(p.category as string, p.subcategory as string)); // a subcategory's names sit beside its category's
    const categoryNames: Record<string, Record<string, string>> = {};
    for (const r of catNames.rows) if (liveCategories.has(r.category as string) && r.names && Object.keys(r.names).length) categoryNames[r.category as string] = r.names as Record<string, string>;
    const offBy = new Map<string, string[]>();
    for (const r of offs.rows) offBy.set(r.pricebook_id as string, [...(offBy.get(r.pricebook_id as string) ?? []), r.product_id as string]);
    if (!meta.rows[0]) throw new Error("catalog not initialised");
    const pb = new Map<string, Record<string, number>>(books.rows.map((b) => [b.id as string, {}]));
    const memberBy = new Map<string, Record<string, number>>();
    // Option prices of a price list (handout 1.6). One for an option the item no longer has is passed over, so editing an item's options never fails on it.
    const has = new Set<string>();
    for (const p of products.rows) for (const g of (p.options as OptionGroup[] | null) ?? []) for (const ch of g.choices ?? []) has.add(optionPriceKey(p.id as string, g.id, ch.id));
    // And each combination of an item's two variant axes (the two choices' ids joined, under the first axis).
    for (const p of products.rows) { const ax = variantAxes((p.options as OptionGroup[] | null) ?? undefined); if (ax) for (const x of ax[0].choices) for (const y of ax[1].choices) has.add(optionPriceKey(p.id as string, ax[0].id, `${x.id}${CELL_SEP}${y.id}`)); }
    const optionBy = new Map<string, Record<string, number>>();
    for (const r of optionPriceRows.rows) {
      const key = optionPriceKey(r.product_id as string, r.group_id as string, r.choice_id as string);
      if (!has.has(key)) continue;
      const ob = optionBy.get(r.pricebook_id as string) ?? {};
      ob[key] = Number(r.price_cents);
      optionBy.set(r.pricebook_id as string, ob);
    }
    for (const r of prices.rows) {
      const book = pb.get(r.pricebook_id as string);
      if (book) book[r.product_id as string] = Number(r.price_cents);
      if (book && r.member_price_cents !== null && r.member_price_cents !== undefined) { const mb = memberBy.get(r.pricebook_id as string) ?? {}; mb[r.product_id as string] = Number(r.member_price_cents); memberBy.set(r.pricebook_id as string, mb); }
    }
    const datesBy = new Map<string, Record<string, { from?: number; until?: number }>>();
    for (const r of outletDates.rows) {
      const m2 = datesBy.get(r.product_id as string) ?? {};
      m2[r.outlet_id as string] = { ...(r.from_ms !== null ? { from: Number(r.from_ms) } : {}), ...(r.until_ms !== null ? { until: Number(r.until_ms) } : {}) };
      datesBy.set(r.product_id as string, m2);
    }
    return {
      version: Number(meta.rows[0].version),
      defaultPricebookId: meta.rows[0].default_pricebook_id,
      products: products.rows.map(
        (p): Product => ({
          id: p.id,
          name: p.name,
          category: p.category,
          ...(p.subcategory ? { subcategory: p.subcategory as string } : {}),
          soldOut: p.sold_out || undefined,
          pointsExempt: p.points_exempt || undefined,
          bcrs: p.bcrs || undefined,
          ...(p.bcrs && Number(p.bcrs_units) > 1 ? { bcrsUnits: Number(p.bcrs_units) } : {}),
          ...(p.barcode ? { barcode: p.barcode as string } : {}),
          ...((p.more_barcodes as string[] | null)?.length ? { moreBarcodes: p.more_barcodes as string[] } : {}),
          description: p.description ?? undefined,
          altName: p.alt_name ?? undefined,
          ...(p.names && Object.keys(p.names).length ? { names: p.names as Record<string, string> } : {}),
          imageVersion: p.image_version || undefined,
          options: (p.options as OptionGroup[] | null) ?? undefined,
          ...(p.builder ? { builder: p.builder as BuilderSpec } : {}),
          ...(p.tax_inclusive !== null && p.tax_inclusive !== undefined ? { taxInclusive: p.tax_inclusive as boolean } : {}),
          ...(p.tax_group ? { taxGroup: p.tax_group as string } : {}),
          ...(p.stock ? { stock: p.stock as ProductStock } : {}),
          ...(p.by_weight ? { byWeight: true } : {}),
          ...(p.packaging_product_id ? { packagingProductId: p.packaging_product_id as string, ...(Number(p.containers_per_unit) > 1 ? { containersPerUnit: Number(p.containers_per_unit) } : {}) } : {}),
          ...(p.system_managed ? { systemManaged: true } : {}),
          ...(p.open_price ? { openPrice: true } : {}),
          ...(p.notice ? { notice: p.notice as string } : {}),
          ...(setPackagingOf(p.set_packaging) !== "set" ? { setPackaging: setPackagingOf(p.set_packaging) } : {}),
          ...(p.sell_from_ms !== null && p.sell_from_ms !== undefined ? { sellFrom: Number(p.sell_from_ms) } : {}),
          ...(p.sell_until_ms !== null && p.sell_until_ms !== undefined ? { sellUntil: Number(p.sell_until_ms) } : {}),
          ...(datesBy.get(p.id) ? { outletSell: datesBy.get(p.id)! } : {}),
        }),
      ),
      pricebooks: books.rows.map((b) => ({ id: b.id, name: b.name, missing: b.missing, prices: pb.get(b.id)!, ...(offBy.get(b.id)?.length ? { off: offBy.get(b.id)! } : {}), ...(memberBy.get(b.id) ? { memberPrices: memberBy.get(b.id)! } : {}), ...(optionBy.get(b.id) ? { optionPrices: optionBy.get(b.id)! } : {}) })),
      channels: channels.rows.map((c): Channel => ({ id: c.id, name: c.name, kind: c.kind as ChannelKind, serviceCharge: c.service_charge, active: c.active, ...(typeof c.packaging === "boolean" ? { packaging: c.packaging } : {}), ...(c.commission_rate_pct !== null && c.commission_rate_pct !== undefined ? { commission: { ratePct: Number(c.commission_rate_pct) } } : {}) })),
      assignments: assigns.rows.map((a): PricebookAssignment => ({ pricebookId: a.pricebook_id, outletId: a.outlet_id ?? undefined, channelId: a.channel_id ?? undefined })),
      ...(zoneRows.rows.length
        ? {
            zones: zoneRows.rows.map((z): PriceZone => ({
              id: z.id,
              name: z.name,
              outletIds: zoneOutlets.rows.filter((o) => o.zone_id === z.id).map((o) => o.outlet_id as string),
              books: zoneBooks.rows.filter((b) => b.zone_id === z.id).map((b) => ({ ...(b.channel_id ? { channelId: b.channel_id as string } : {}), pricebookId: b.pricebook_id as string })),
            })),
          }
        : {}),
      ...(changeRows.rows.length ? { priceChanges: changeRows.rows.map((r): PriceChange => ({ id: r.id, productId: r.product_id, pricebookId: r.pricebook_id, priceCents: Number(r.price_cents), from: Number(r.from_ms) })) } : {}),
      ...(overrideRows.rows.length
        ? { overrides: overrideRows.rows.map((o): PriceOverride => ({ id: o.id, title: o.title, productId: o.product_id, ...(o.pricebook_id ? { pricebookId: o.pricebook_id as string } : {}), priceCents: Number(o.price_cents), startsAt: new Date(o.starts_at).getTime(), endsAt: new Date(o.ends_at).getTime() })) }
        : {}),
      ...(Object.keys(categoryNames).length ? { categoryNames } : {}),
      ...(promoRows.rows.length ? { promotions: promoRows.rows.map((r) => r.data as Promotion) } : {}),
      ...(taxGroupRows.rows.length ? { taxGroups: Object.fromEntries(taxGroupRows.rows.map((g) => [g.id as string, { name: g.name as string, rate: Number(g.rate) }])) } : {}),
      ...(taxRuleRows.rows.length
        ? { taxRules: taxRuleRows.rows.map((r): TaxRule => ({ id: r.id, ...(r.pricebook_id ? { pricebookId: r.pricebook_id as string } : {}), ...(r.channel_id ? { channelId: r.channel_id as string } : {}), ...(r.product_id ? { productId: r.product_id as string } : {}), ...(r.category ? { category: r.category as string } : {}), taxGroup: r.tax_group })) }
        : {}),
    };
  }

  /** Lock, edit, validate the result, bump the version. */
  private async change(edit: (c: pg.PoolClient) => Promise<Record<string, unknown>>): Promise<ChangeResult> {
    const client = await this.db.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT 1 FROM catalog_meta WHERE merchant_id=$1 FOR UPDATE", [this.merchantId]);
      // A fault already in the menu (an item saved before a rule existed) must not stop every other change: only a problem this
      // change brings is refused. The old fault still shows when that item itself is next saved, since saving it re-states it.
      const already = new Set(validateCatalog(await this.read(client)));
      const detail = await edit(client);
      const problems = validateCatalog(await this.read(client)).filter((x) => !already.has(x));
      if (problems.length) {
        await client.query("ROLLBACK");
        return { ok: false, problems };
      }
      const v = await client.query("UPDATE catalog_meta SET version = version + 1 WHERE merchant_id=$1 RETURNING version", [this.merchantId]);
      await client.query("COMMIT");
      return { ok: true, version: Number(v.rows[0].version), detail };
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      if (e instanceof ChangeError) return { ok: false, problems: [e.message] };
      throw e;
    } finally {
      client.release();
    }
  }

  /**
   * An item's barcodes or SKUs (each 3 to 40 letters, digits, dots or dashes): as many as it needs, the first being its main one, which a
   * receipt prints. An empty list takes them all off. The same code may be on other items too (the till then asks which one): `alsoOn`
   * names them, so whoever saved it sees that and can decide whether it was meant.
   */
  setBarcodes(productId: string, barcodes: readonly unknown[]) {
    return this.change((c) => this.putBarcodes(c, productId, barcodes));
  }

  /** The item's main barcode alone (what this call always did): the given code becomes the main one, or null takes the main one off. Its other codes stay. */
  setBarcode(productId: string, barcode: string | null) {
    return this.change(async (c) => {
      const row = (await c.query("SELECT more_barcodes FROM products WHERE merchant_id=$1 AND id=$2", [this.merchantId, productId])).rows[0];
      if (!row) throw new ChangeError("item not found");
      return this.putBarcodes(c, productId, [...(barcode === null ? [] : [barcode]), ...((row.more_barcodes as string[] | null) ?? [])]);
    });
  }

  private async putBarcodes(c: pg.PoolClient, productId: string, barcodes: readonly unknown[]): Promise<Record<string, unknown>> {
    const m = this.merchantId;
    if (!(await c.query("SELECT 1 FROM products WHERE merchant_id=$1 AND id=$2", [m, productId])).rowCount) throw new ChangeError("item not found");
    const { codes, bad } = tidyBarcodes(barcodes);
    if (bad !== undefined) throw new ChangeError(`"${bad.slice(0, 60)}" is not a barcode: a barcode is 3 to 40 letters, digits, dots or dashes`);
    if (codes.length > BARCODES_MAX) throw new ChangeError(`an item can carry at most ${BARCODES_MAX} barcodes`);
    await c.query("UPDATE products SET barcode=$3, more_barcodes=$4 WHERE merchant_id=$1 AND id=$2", [m, productId, codes[0] ?? null, codes.slice(1)]);
    const lower = codes.map((x) => x.toLowerCase());
    const others = lower.length
      ? (await c.query("SELECT name, barcode, more_barcodes FROM products WHERE merchant_id=$1 AND id<>$2 AND (lower(barcode) = ANY($3) OR EXISTS (SELECT 1 FROM unnest(more_barcodes) b WHERE lower(b) = ANY($3))) ORDER BY name", [m, productId, lower])).rows
      : [];
    const alsoOn = others.flatMap((o) => [o.barcode as string | null, ...((o.more_barcodes as string[] | null) ?? [])].filter((b): b is string => !!b && lower.includes(b.toLowerCase())).map((code) => ({ code, name: o.name as string })));
    return { productId, barcode: codes[0] ?? null, barcodes: codes, alsoOn };
  }

  /** Set a product's price in a pricebook, or remove it (null) so it falls through to the next book. */
  setPrice(pricebookId: string, productId: string, priceCents: number | null) {
    return this.change(async (c) => {
      const m = this.merchantId;
      const old = await c.query("SELECT price_cents FROM pricebook_prices WHERE merchant_id=$1 AND pricebook_id=$2 AND product_id=$3", [m, pricebookId, productId]);
      const previous = old.rows[0] ? Number(old.rows[0].price_cents) : null;
      if (priceCents === null) {
        await c.query("DELETE FROM pricebook_prices WHERE merchant_id=$1 AND pricebook_id=$2 AND product_id=$3", [m, pricebookId, productId]);
      } else {
        if (!(await c.query("SELECT 1 FROM pricebooks WHERE merchant_id=$1 AND id=$2", [m, pricebookId])).rowCount) throw new ChangeError("pricebook not found");
        if (!(await c.query("SELECT 1 FROM products WHERE merchant_id=$1 AND id=$2", [m, productId])).rowCount) throw new ChangeError("product not found");
        await c.query(
          `INSERT INTO pricebook_prices (merchant_id,pricebook_id,product_id,price_cents) VALUES ($1,$2,$3,$4)
           ON CONFLICT (merchant_id,pricebook_id,product_id) DO UPDATE SET price_cents=EXCLUDED.price_cents`,
          [m, pricebookId, productId, priceCents],
        );
      }
      return { pricebookId, productId, previous, priceCents };
    });
  }

  /** Switch an item off (or back on) in one pricebook. It keeps its price there. */
  setOff(pricebookId: string, productId: string, off: boolean) {
    return this.change(async (c) => {
      const m = this.merchantId;
      if (!(await c.query("SELECT 1 FROM pricebooks WHERE merchant_id=$1 AND id=$2", [m, pricebookId])).rowCount) throw new ChangeError("pricebook not found");
      if (!(await c.query("SELECT 1 FROM products WHERE merchant_id=$1 AND id=$2", [m, productId])).rowCount) throw new ChangeError("product not found");
      if (off) await c.query("INSERT INTO pricebook_off (merchant_id,pricebook_id,product_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING", [m, pricebookId, productId]);
      else await c.query("DELETE FROM pricebook_off WHERE merchant_id=$1 AND pricebook_id=$2 AND product_id=$3", [m, pricebookId, productId]);
      return { pricebookId, productId, off };
    });
  }

  /**
   * Change many items in one pricebook in one step: a price in cents (0 is a real price), null to remove the price, and/or
   * on or off. Either everything is applied or nothing is.
   */
  /**
   * Prices in several pricebooks at once, from the price table (every item, a column per pricebook): all of them go in, or none.
   * A price of null takes the item's price out of that pricebook. Member prices left above a lowered price are refused.
   */
  bulkPrices(books: Record<string, Record<string, number | null>>) {
    return this.change(async (c) => {
      const m = this.merchantId;
      const known = new Set((await c.query("SELECT id FROM products WHERE merchant_id=$1", [m])).rows.map((r) => r.id as string));
      const ids = new Set((await c.query("SELECT id FROM pricebooks WHERE merchant_id=$1", [m])).rows.map((r) => r.id as string));
      let priced = 0, cleared = 0;
      for (const [book, prices] of Object.entries(books)) {
        if (!ids.has(book)) throw new ChangeError(`pricebook ${book} not found`);
        for (const [pid, cents] of Object.entries(prices)) {
          if (!known.has(pid)) throw new ChangeError(`unknown item ${pid}`);
          if (cents === null) { await c.query("DELETE FROM pricebook_prices WHERE merchant_id=$1 AND pricebook_id=$2 AND product_id=$3", [m, book, pid]); cleared++; continue; }
          if (!Number.isSafeInteger(cents) || cents < 0 || cents > 10_000_000) throw new ChangeError(`invalid price for ${pid}`);
          const r = await c.query(
            `INSERT INTO pricebook_prices (merchant_id,pricebook_id,product_id,price_cents) VALUES ($1,$2,$3,$4)
             ON CONFLICT (merchant_id,pricebook_id,product_id) DO UPDATE SET price_cents=EXCLUDED.price_cents RETURNING member_price_cents`,
            [m, book, pid, cents],
          );
          const member = r.rows[0]?.member_price_cents;
          if (member !== null && member !== undefined && Number(member) > cents) throw new ChangeError(`${pid}: its member price is above the new price; lower the member price first`);
          priced++;
        }
      }
      return { priced, cleared };
    });
  }

  bulkUpdate(pricebookId: string, edits: { prices?: Record<string, number | null>; off?: Record<string, boolean>; memberPrices?: Record<string, number | null>; /** Keyed by `optionPriceKey`; null puts the option back on its own price. */ optionPrices?: Record<string, number | null> }) {
    return this.change(async (c) => {
      const m = this.merchantId;
      if (!(await c.query("SELECT 1 FROM pricebooks WHERE merchant_id=$1 AND id=$2", [m, pricebookId])).rowCount) throw new ChangeError("pricebook not found");
      const known = new Set((await c.query("SELECT id FROM products WHERE merchant_id=$1", [m])).rows.map((r) => r.id as string));
      let priced = 0, cleared = 0, switched = 0;
      for (const [pid, cents] of Object.entries(edits.prices ?? {})) {
        if (!known.has(pid)) throw new ChangeError(`unknown item ${pid}`);
        if (cents === null) {
          await c.query("DELETE FROM pricebook_prices WHERE merchant_id=$1 AND pricebook_id=$2 AND product_id=$3", [m, pricebookId, pid]);
          cleared++;
        } else {
          if (!Number.isSafeInteger(cents) || cents < 0) throw new ChangeError(`invalid price for ${pid}`);
          await c.query(
            `INSERT INTO pricebook_prices (merchant_id,pricebook_id,product_id,price_cents) VALUES ($1,$2,$3,$4)
             ON CONFLICT (merchant_id,pricebook_id,product_id) DO UPDATE SET price_cents=EXCLUDED.price_cents`,
            [m, pricebookId, pid, cents],
          );
          priced++;
        }
      }
      // A member price sits on an item that has a price here, and is never above it (it only ever lowers what a member pays).
      for (const [pid, cents] of Object.entries(edits.memberPrices ?? {})) {
        if (!known.has(pid)) throw new ChangeError(`unknown item ${pid}`);
        const row = await c.query("SELECT price_cents FROM pricebook_prices WHERE merchant_id=$1 AND pricebook_id=$2 AND product_id=$3", [m, pricebookId, pid]);
        if (cents === null) { await c.query("UPDATE pricebook_prices SET member_price_cents=NULL WHERE merchant_id=$1 AND pricebook_id=$2 AND product_id=$3", [m, pricebookId, pid]); continue; }
        if (!row.rows[0]) throw new ChangeError(`give ${pid} a price before a member price`);
        if (!Number.isSafeInteger(cents) || cents < 0 || cents > Number(row.rows[0].price_cents)) throw new ChangeError(`the member price for ${pid} must be between 0 and its price`);
        await c.query("UPDATE pricebook_prices SET member_price_cents=$4 WHERE merchant_id=$1 AND pricebook_id=$2 AND product_id=$3", [m, pricebookId, pid, cents]);
        priced++;
      }
      // An option's price on this list (handout 1.6). It must be an option the item has.
      for (const [key, cents] of Object.entries(edits.optionPrices ?? {})) {
        const [pid, gid, cid, more] = key.split(PART_SEP);
        if (!pid || !gid || !cid || more !== undefined || !known.has(pid)) throw new ChangeError(`unknown option ${key}`);
        const groups = ((await c.query("SELECT options FROM products WHERE merchant_id=$1 AND id=$2", [m, pid])).rows[0]?.options as OptionGroup[] | null) ?? [];
        // An option of the item, or a combination of its two variant axes (the two choices' ids joined, held on the first axis).
        const axes = variantAxes(groups);
        const [ca, cb, cmore] = cid.split(CELL_SEP);
        const isCell = !!axes && cb !== undefined && cmore === undefined && axes[0].id === gid && axes[0].choices.some((x) => x.id === ca) && axes[1].choices.some((x) => x.id === cb);
        if (!isCell && !groups.find((g) => g.id === gid)?.choices.some((x) => x.id === cid)) throw new ChangeError(`unknown option ${key}`);
        if (cents === null) { await c.query("DELETE FROM pricebook_option_prices WHERE merchant_id=$1 AND pricebook_id=$2 AND product_id=$3 AND group_id=$4 AND choice_id=$5", [m, pricebookId, pid, gid, cid]); cleared++; continue; }
        if (!Number.isSafeInteger(cents) || cents < 0) throw new ChangeError(`invalid option price for ${key}`);
        await c.query(
          `INSERT INTO pricebook_option_prices (merchant_id,pricebook_id,product_id,group_id,choice_id,price_cents) VALUES ($1,$2,$3,$4,$5,$6)
           ON CONFLICT (merchant_id,pricebook_id,product_id,group_id,choice_id) DO UPDATE SET price_cents=EXCLUDED.price_cents`,
          [m, pricebookId, pid, gid, cid, cents],
        );
        priced++;
      }
      for (const [pid, off] of Object.entries(edits.off ?? {})) {
        if (!known.has(pid)) throw new ChangeError(`unknown item ${pid}`);
        if (off) await c.query("INSERT INTO pricebook_off (merchant_id,pricebook_id,product_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING", [m, pricebookId, pid]);
        else await c.query("DELETE FROM pricebook_off WHERE merchant_id=$1 AND pricebook_id=$2 AND product_id=$3", [m, pricebookId, pid]);
        switched++;
      }
      return { pricebookId, priced, cleared, switched };
    });
  }

  /**
   * Make a new pricebook that is a copy of another (the default, "Dine in", unless told otherwise): every price and every
   * on/off switch. It also makes a new channel with the new name, copied from the channel that uses the source book
   * (its kind and service charge, or the kind asked for), and points that channel at the new book.
   */
  clonePricebook(name: string, o: { fromPricebookId?: string; kind?: ChannelKind } = {}) {
    return this.change(async (c) => {
      const m = this.merchantId;
      const from = o.fromPricebookId ?? ((await c.query("SELECT default_pricebook_id FROM catalog_meta WHERE merchant_id=$1", [m])).rows[0].default_pricebook_id as string);
      const src = await c.query("SELECT missing FROM pricebooks WHERE merchant_id=$1 AND id=$2", [m, from]);
      if (!src.rows[0]) throw new ChangeError("pricebook to copy not found");
      const id = shortId("pb");
      await c.query("INSERT INTO pricebooks (merchant_id,id,name,missing) VALUES ($1,$2,$3,$4)", [m, id, name, src.rows[0].missing]);
      const prices = await c.query("INSERT INTO pricebook_prices (merchant_id,pricebook_id,product_id,price_cents,member_price_cents) SELECT merchant_id, $3, product_id, price_cents, member_price_cents FROM pricebook_prices WHERE merchant_id=$1 AND pricebook_id=$2", [m, from, id]);
      await c.query("INSERT INTO pricebook_option_prices (merchant_id,pricebook_id,product_id,group_id,choice_id,price_cents) SELECT merchant_id, $3, product_id, group_id, choice_id, price_cents FROM pricebook_option_prices WHERE merchant_id=$1 AND pricebook_id=$2", [m, from, id]);
      await c.query("INSERT INTO pricebook_off (merchant_id,pricebook_id,product_id) SELECT merchant_id, $3, product_id FROM pricebook_off WHERE merchant_id=$1 AND pricebook_id=$2", [m, from, id]);
      // The channel to copy: the one that uses the source book, else a dine-in channel, else any.
      const srcChannel = (
        await c.query(
          `SELECT ch.* FROM channels ch
            WHERE ch.merchant_id=$1 AND (ch.id IN (SELECT channel_id FROM pricebook_assignments WHERE merchant_id=$1 AND pricebook_id=$2 AND channel_id IS NOT NULL) OR ch.kind='dine_in')
            ORDER BY (ch.id IN (SELECT channel_id FROM pricebook_assignments WHERE merchant_id=$1 AND pricebook_id=$2 AND channel_id IS NOT NULL)) DESC, ch.sort LIMIT 1`,
          [m, from],
        )
      ).rows[0];
      const channelId = shortId("ch");
      const kind = (o.kind ?? srcChannel?.kind ?? "dine_in") as ChannelKind;
      await c.query("INSERT INTO channels (merchant_id,id,name,kind,service_charge,active) VALUES ($1,$2,$3,$4,$5,true)", [m, channelId, name, kind, o.kind && srcChannel && o.kind !== srcChannel.kind ? kind === "dine_in" : !!srcChannel?.service_charge]);
      await c.query("INSERT INTO pricebook_assignments (merchant_id,pricebook_id,outlet_id,channel_id) VALUES ($1,$2,NULL,$3)", [m, id, channelId]);
      return { id, name, channelId, kind, copiedPrices: prices.rowCount ?? 0 };
    });
  }

  createPricebook(name: string, missing: "show" | "hide") {
    return this.change(async (c) => {
      const id = shortId("pb");
      await c.query("INSERT INTO pricebooks (merchant_id,id,name,missing) VALUES ($1,$2,$3,$4)", [this.merchantId, id, name, missing]);
      return { id, name, missing };
    });
  }

  updatePricebook(id: string, patch: { name?: string; missing?: "show" | "hide" }) {
    return this.change(async (c) => {
      const r = await c.query(
        "UPDATE pricebooks SET name=COALESCE($3,name), missing=COALESCE($4,missing) WHERE merchant_id=$1 AND id=$2 RETURNING id",
        [this.merchantId, id, patch.name ?? null, patch.missing ?? null],
      );
      if (!r.rowCount) throw new ChangeError("pricebook not found");
      return { ...patch, id };
    });
  }

  /** `commission`: undefined keeps what is there, null stops recording commission for the channel, { ratePct } starts it. */
  upsertChannel(ch: { id?: string; name: string; kind: ChannelKind; serviceCharge: boolean; active: boolean; commission?: { ratePct: number } | null; /** undefined keeps what is there. */ packaging?: boolean }) {
    return this.change(async (c) => {
      const id = ch.id ?? shortId("ch");
      // A shop has up to 8 dining options, each with its own pricebook (decisions Q15 and Q19). Changing an existing one is always allowed.
      const have = (await c.query("SELECT id FROM channels WHERE merchant_id=$1", [this.merchantId])).rows.map((r) => r.id as string);
      if (!have.includes(id) && have.length >= MAX_CHANNELS) throw new ChangeError(`a shop can have up to ${MAX_CHANNELS} dining options; switch one off or rename it instead`);
      await c.query(
        `INSERT INTO channels (merchant_id,id,name,kind,service_charge,active,commission_rate_pct,packaging) VALUES ($1,$2,$3,$4,$5,$6,$7,$9)
         ON CONFLICT (merchant_id,id) DO UPDATE SET name=EXCLUDED.name, kind=EXCLUDED.kind, service_charge=EXCLUDED.service_charge, active=EXCLUDED.active,
           commission_rate_pct = CASE WHEN $8 THEN EXCLUDED.commission_rate_pct ELSE channels.commission_rate_pct END,
           packaging = CASE WHEN $10 THEN EXCLUDED.packaging ELSE channels.packaging END`,
        [this.merchantId, id, ch.name, ch.kind, ch.serviceCharge, ch.active, ch.commission ? ch.commission.ratePct : null, ch.commission !== undefined, ch.packaging ?? null, ch.packaging !== undefined],
      );
      return { ...ch, id };
    });
  }

  assign(pricebookId: string, outletId?: string, channelId?: string) {
    return this.change(async (c) => {
      await c.query(
        `INSERT INTO pricebook_assignments (merchant_id,pricebook_id,outlet_id,channel_id) VALUES ($1,$2,$3,$4)
         ON CONFLICT (merchant_id, COALESCE(outlet_id,''), COALESCE(channel_id,'')) DO UPDATE SET pricebook_id=EXCLUDED.pricebook_id`,
        [this.merchantId, pricebookId, outletId ?? null, channelId ?? null],
      );
      return { pricebookId, outletId: outletId ?? null, channelId: channelId ?? null };
    });
  }

  /** Create or replace a Price Zone: its name, its outlets (taken from any other zone) and its pricebook per channel. HQ only (the route checks). */
  /** The merchant's tax rates and the rules that say where each applies, replaced as one set. */
  saveTax(groups: Record<string, TaxGroup>, rules: Array<Omit<TaxRule, "id">>) {
    return this.change(async (c) => {
      const m = this.merchantId;
      const problems = validateTax(await this.read(c), groups, rules.map((r, i) => ({ ...r, id: `r${i + 1}` })));
      if (problems.length) throw new ChangeError(problems.join("; "));
      await c.query("DELETE FROM tax_rules WHERE merchant_id=$1", [m]);
      await c.query("DELETE FROM tax_groups WHERE merchant_id=$1", [m]);
      for (const [id, g] of Object.entries(groups)) await c.query("INSERT INTO tax_groups (merchant_id,id,name,rate) VALUES ($1,$2,$3,$4)", [m, id, g.name.trim(), g.rate]);
      let i = 0;
      for (const r of rules) { i += 1; await c.query("INSERT INTO tax_rules (merchant_id,id,sort,pricebook_id,channel_id,product_id,category,tax_group) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)", [m, `r${i}`, i, r.pricebookId ?? null, r.channelId ?? null, r.productId ?? null, r.category ?? null, r.taxGroup]); }
      return { rates: Object.keys(groups).length, rules: rules.length };
    });
  }

  saveZone(z: { id?: string; name: string; outletIds: string[]; books: Array<{ channelId?: string; pricebookId: string }> }) {
    return this.change(async (c) => {
      const m = this.merchantId;
      const id = z.id?.trim() || z.name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || `zone-${Date.now().toString(36)}`;
      await c.query("INSERT INTO price_zones (merchant_id,id,name) VALUES ($1,$2,$3) ON CONFLICT (merchant_id,id) DO UPDATE SET name=EXCLUDED.name", [m, id, z.name.trim()]);
      await c.query("DELETE FROM price_zone_outlets WHERE merchant_id=$1 AND (zone_id=$2 OR outlet_id = ANY($3::text[]))", [m, id, z.outletIds]);
      for (const o of [...new Set(z.outletIds)]) await c.query("INSERT INTO price_zone_outlets (merchant_id,outlet_id,zone_id) VALUES ($1,$2,$3)", [m, o, id]);
      await c.query("DELETE FROM price_zone_books WHERE merchant_id=$1 AND zone_id=$2", [m, id]);
      for (const b of z.books) await c.query("INSERT INTO price_zone_books (merchant_id,zone_id,channel_id,pricebook_id) VALUES ($1,$2,$3,$4)", [m, id, b.channelId ?? null, b.pricebookId]);
      return { id };
    });
  }

  /** Create or replace a promotional price. */
  saveOverride(o: { id?: string; title: string; productId: string; pricebookId?: string; priceCents: number; startsAt: number; endsAt: number }) {
    return this.change(async (c) => {
      const id = o.id?.trim() || shortId("promo");
      await c.query(
        `INSERT INTO price_overrides (merchant_id,id,title,product_id,pricebook_id,price_cents,starts_at,ends_at) VALUES ($1,$2,$3,$4,$5,$6,to_timestamp($7/1000.0),to_timestamp($8/1000.0))
         ON CONFLICT (merchant_id,id) DO UPDATE SET title=EXCLUDED.title, product_id=EXCLUDED.product_id, pricebook_id=EXCLUDED.pricebook_id, price_cents=EXCLUDED.price_cents, starts_at=EXCLUDED.starts_at, ends_at=EXCLUDED.ends_at`,
        [this.merchantId, id, o.title.trim(), o.productId, o.pricebookId ?? null, o.priceCents, o.startsAt, o.endsAt],
      );
      return { id };
    });
  }

  /** Create or replace a promotion. Its rules are checked first; the items it names must exist. */
  savePromotion(p: Promotion) {
    return this.change(async (c) => {
      const m = this.merchantId;
      const problems = validatePromotion(p);
      if (problems.length) throw new ChangeError(problems.join(" "));
      const ids = [...(p.target?.productIds ?? []), ...(p.target?.exceptProductIds ?? []), ...(p.mechanic.kind === "bxgy" && p.mechanic.namedProductId ? [p.mechanic.namedProductId] : [])];
      if (ids.length) {
        const known = new Set((await c.query("SELECT id FROM products WHERE merchant_id=$1 AND id = ANY($2)", [m, ids])).rows.map((r) => r.id as string));
        const gone = ids.filter((x) => !known.has(x));
        if (gone.length) throw new ChangeError(`These items are not on the menu: ${gone.join(", ")}`);
      }
      // The version goes up by one each time the promotion itself changes (not when it is saved unchanged, nor when it is marked used up).
      const was = (await c.query("SELECT data FROM promotions WHERE merchant_id=$1 AND id=$2", [m, p.id])).rows[0]?.data as (Promotion & { version?: number }) | undefined;
      const canon = (v: unknown): unknown => (Array.isArray(v) ? v.map(canon) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, canon((v as Record<string, unknown>)[k])])) : v);
      const bare = (x: object) => { const { version: _v, usedUp: _u, ...rest } = x as Record<string, unknown>; return JSON.stringify(canon(rest)); };
      const version = !was ? 1 : bare(was) === bare(p) ? (was.version ?? 1) : (was.version ?? 1) + 1;
      p = { ...p, version };
      await c.query("INSERT INTO promotions (merchant_id,id,data) VALUES ($1,$2,$3::jsonb) ON CONFLICT (merchant_id,id) DO UPDATE SET data=EXCLUDED.data, updated_at=now()", [m, p.id, JSON.stringify(p)]);
      return { id: p.id, name: p.name, status: p.status };
    });
  }

  /** The server's own switch: a promotion that reached its total limit stops firing (and starts again if the limit is raised or orders are voided). */
  setPromotionUsedUp(id: string, usedUp: boolean) {
    return this.change(async (c) => {
      await c.query("UPDATE promotions SET data = CASE WHEN $3 THEN data || '{\"usedUp\":true}'::jsonb ELSE data - 'usedUp' END, updated_at=now() WHERE merchant_id=$1 AND id=$2", [this.merchantId, id, usedUp]);
      return { id, usedUp };
    });
  }

  deletePromotion(id: string) {
    return this.change(async (c) => {
      if (!(await c.query("DELETE FROM promotions WHERE merchant_id=$1 AND id=$2", [this.merchantId, id])).rowCount) throw new ChangeError("promotion not found");
      return { id };
    });
  }

  deleteOverride(id: string) {
    return this.change(async (c) => {
      await c.query("DELETE FROM price_overrides WHERE merchant_id=$1 AND id=$2", [this.merchantId, id]);
      return { id };
    });
  }

  deleteZone(id: string) {
    return this.change(async (c) => {
      const m = this.merchantId;
      await c.query("DELETE FROM price_zone_books WHERE merchant_id=$1 AND zone_id=$2", [m, id]);
      await c.query("DELETE FROM price_zone_outlets WHERE merchant_id=$1 AND zone_id=$2", [m, id]);
      await c.query("DELETE FROM price_zones WHERE merchant_id=$1 AND id=$2", [m, id]);
      return { id };
    });
  }

  unassign(outletId?: string, channelId?: string) {
    return this.change(async (c) => {
      await c.query(
        "DELETE FROM pricebook_assignments WHERE merchant_id=$1 AND COALESCE(outlet_id,'')=COALESCE($2,'') AND COALESCE(channel_id,'')=COALESCE($3,'')",
        [this.merchantId, outletId ?? null, channelId ?? null],
      );
      return { outletId: outletId ?? null, channelId: channelId ?? null };
    });
  }

  setDefaultPricebook(id: string) {
    return this.change(async (c) => {
      await c.query("UPDATE catalog_meta SET default_pricebook_id=$2 WHERE merchant_id=$1", [this.merchantId, id]);
      return { id };
    });
  }

  /**
   * Add a product (with its price in the default pricebook) or edit an existing one. Fields that are not
   * sent are left as they are, so a quick "mark sold out" can never wipe a description or its options.
   * To clear one, send an empty string (text) or an empty list (options).
   */
  /** A category's default container: every item in the category that is not itself a container is packed in it (null = none). The merchant then confirms or changes each item. */
  setCategoryPackaging(category: string, packagingProductId: string | null, containersPerUnit = 1) {
    return this.change(async (c) => {
      if (!Number.isInteger(containersPerUnit) || containersPerUnit < 1 || containersPerUnit > 20) throw new ChangeError("containers in each must be a whole number from 1 to 20");
      const link = (packagingProductId ?? "").trim() || null;
      const r = await c.query("UPDATE products SET packaging_product_id=$3, containers_per_unit=$4 WHERE merchant_id=$1 AND category=$2 AND NOT system_managed", [this.merchantId, category, link, link ? containersPerUnit : 1]);
      // Kept as the category's default, so an item added to it later starts with the same container.
      if (link) await c.query("INSERT INTO category_packaging (merchant_id, category, packaging_product_id, containers_per_unit) VALUES ($1,$2,$3,$4) ON CONFLICT (merchant_id, category) DO UPDATE SET packaging_product_id=EXCLUDED.packaging_product_id, containers_per_unit=EXCLUDED.containers_per_unit", [this.merchantId, category, link, containersPerUnit]);
      else await c.query("DELETE FROM category_packaging WHERE merchant_id=$1 AND category=$2", [this.merchantId, category]);
      return { changed: r.rowCount ?? 0 };
    });
  }

  upsertProduct(p: { id?: string; name: string; category: string; subcategory?: string | null; soldOut?: boolean; pointsExempt?: boolean; bcrs?: boolean; priceCents?: number; description?: string; altName?: string; names?: Record<string, string>; builder?: BuilderSpec | null; taxInclusive?: boolean | null; taxGroup?: string | null; stock?: ProductStock | null; options?: OptionGroup[]; byWeight?: boolean; bcrsUnits?: number; sellFrom?: number | null; sellUntil?: number | null; /** Take-away packaging: the container this item is packed in (null = none), how many go with one, and whether this product is itself a container. */ packagingProductId?: string | null; containersPerUnit?: number; systemManaged?: boolean; /** A set: its own container, its parts' containers, or both. */ setPackaging?: SetPackaging; /** The cashier types the price at each sale. */ openPrice?: boolean; /** Notice-only: the text shown when it is tapped (null or blank = an ordinary item again). */ notice?: string | null }) {
    return this.change(async (c) => {
      const m = this.merchantId;
      const id = p.id ?? shortId("item");
      const existing = await c.query("SELECT name FROM products WHERE merchant_id=$1 AND id=$2", [m, id]);
      if (!existing.rowCount && p.priceCents === undefined) throw new ChangeError("a new product needs a price");
      const text = (v: string | undefined) => (v === undefined ? [false, null] : [true, v.trim() === "" ? null : v.trim()]);
      const [descGiven, desc] = text(p.description);
      const [altGiven, alt] = text(p.altName);
      const optsGiven = p.options !== undefined;
      // Names in other languages: sent = the whole list is replaced (a blank one is dropped); not sent = left as it is.
      const namesGiven = p.names !== undefined;
      const cleanNames = Object.fromEntries(Object.entries(p.names ?? {}).map(([k, v]) => [k, String(v ?? "").trim()]).filter(([k, v]) => /^[a-z]{2,3}$/.test(k as string) && v));
      // A NEW item whose name says BCRS gets the container deposit switched on (handover 8); for an existing item, not sent = left as it is,
      // so a rename or a sold-out toggle never switches the deposit off. (An explicit true/false always wins.)
      // The same when an existing item is renamed INTO a BCRS name (standing rule 3). An item already named BCRS that was switched off by hand
      // stays off: only gaining the word switches it on.
      const autoBcrs = p.bcrs === undefined && /bcrs/i.test(p.name) && (!existing.rowCount || !/bcrs/i.test(String(existing.rows[0]!.name ?? "")));
      const bcrsGiven = p.bcrs !== undefined || autoBcrs;
      // A builder spec sent replaces the old one (null removes it); not sent = left as it is. Its rules are checked with the whole catalogue before it is kept.
      const builderGiven = p.builder !== undefined;
      // Tax: sent = set (null clears back to the merchant default), not sent = left as it is.
      const taxGiven = p.taxInclusive !== undefined;
      const groupGiven = p.taxGroup !== undefined;
      // Sold out and points-exempt: sent (true or false) = set, not sent = left as it is, so a price change or a rename never puts a
      // sold-out item back on sale.
      // Stock basis: sent = set (null stops tracking), not sent = left as it is.
      const stockGiven = p.stock !== undefined;
      await c.query(
        `INSERT INTO products (merchant_id,id,name,category,sold_out,points_exempt,description,alt_name,options,bcrs,names,builder,tax_inclusive,tax_group,stock) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$13,$15::jsonb,$17::jsonb,$19,$21,$23::jsonb)
         ON CONFLICT (merchant_id,id) DO UPDATE SET name=EXCLUDED.name, category=EXCLUDED.category,
           sold_out      = CASE WHEN $25 THEN EXCLUDED.sold_out      ELSE products.sold_out      END,
           points_exempt = CASE WHEN $26 THEN EXCLUDED.points_exempt ELSE products.points_exempt END,
           description = CASE WHEN $10 THEN EXCLUDED.description ELSE products.description END,
           alt_name    = CASE WHEN $11 THEN EXCLUDED.alt_name    ELSE products.alt_name    END,
           options     = CASE WHEN $12 THEN EXCLUDED.options     ELSE products.options     END,
           bcrs        = CASE WHEN $14 THEN EXCLUDED.bcrs        ELSE products.bcrs        END,
           names       = CASE WHEN $16 THEN EXCLUDED.names       ELSE products.names       END,
           builder     = CASE WHEN $18 THEN EXCLUDED.builder     ELSE products.builder     END,
           tax_inclusive = CASE WHEN $20 THEN EXCLUDED.tax_inclusive ELSE products.tax_inclusive END,
           tax_group   = CASE WHEN $22 THEN EXCLUDED.tax_group   ELSE products.tax_group   END,
           stock       = CASE WHEN $24 THEN EXCLUDED.stock       ELSE products.stock       END`,
        [m, id, p.name, p.category, !!p.soldOut, !!p.pointsExempt, desc, alt, optsGiven && p.options?.length ? JSON.stringify(p.options) : null, descGiven, altGiven, optsGiven, !!(p.bcrs ?? autoBcrs), bcrsGiven, Object.keys(cleanNames).length ? JSON.stringify(cleanNames) : null, namesGiven, p.builder ? JSON.stringify(p.builder) : null, builderGiven, p.taxInclusive ?? null, taxGiven, (p.taxGroup ?? "").trim() || null, groupGiven, p.stock ? JSON.stringify(p.stock) : null, stockGiven, p.soldOut !== undefined, p.pointsExempt !== undefined],
      );
      // Subcategory: sent = set (blank or null puts the item straight under its category), not sent = left as it is.
      if (p.subcategory !== undefined) await c.query("UPDATE products SET subcategory=$3 WHERE merchant_id=$1 AND id=$2", [m, id, (p.subcategory ?? "").replace(/\s+/g, " ").trim().slice(0, 60) || null]);
      // Sold by weight: sent = set, not sent = left as it is.
      if (p.byWeight !== undefined) await c.query("UPDATE products SET by_weight=$3 WHERE merchant_id=$1 AND id=$2", [m, id, !!p.byWeight]);
      if (p.openPrice !== undefined) await c.query("UPDATE products SET open_price=$3 WHERE merchant_id=$1 AND id=$2", [m, id, !!p.openPrice]);
      // Notice-only: sent = set (blank or null makes it an ordinary item again), not sent = left as it is.
      if (p.notice !== undefined) await c.query("UPDATE products SET notice=$3 WHERE merchant_id=$1 AND id=$2", [m, id, (p.notice ?? "").replace(/\s+/g, " ").trim().slice(0, 300) || null]);
      // Containers per item (a 6-pack = 6): sent = set, not sent = left as it is.
      if (p.bcrsUnits !== undefined) {
        if (!Number.isInteger(p.bcrsUnits) || p.bcrsUnits < 1 || p.bcrsUnits > 99) throw new ChangeError("containers per item must be a whole number from 1 to 99");
        await c.query("UPDATE products SET bcrs_units=$3 WHERE merchant_id=$1 AND id=$2", [m, id, p.bcrsUnits]);
      }
      // A new item starts with its category's default container (the merchant then confirms or changes it on the item).
      if (!existing.rowCount && p.packagingProductId === undefined && !p.systemManaged) await c.query(CATEGORY_PACK_SQL, [m, id]);
      // Take-away packaging: sent = set (null = no container), not sent = left as it is. The whole catalogue is checked afterwards (the link must point at a container).
      if (p.systemManaged !== undefined) await c.query("UPDATE products SET system_managed=$3 WHERE merchant_id=$1 AND id=$2", [m, id, !!p.systemManaged]);
      if (p.packagingProductId !== undefined) await c.query("UPDATE products SET packaging_product_id=$3 WHERE merchant_id=$1 AND id=$2", [m, id, (p.packagingProductId ?? "").trim() || null]);
      if (p.containersPerUnit !== undefined) {
        if (!Number.isInteger(p.containersPerUnit) || p.containersPerUnit < 1 || p.containersPerUnit > 20) throw new ChangeError("containers in each must be a whole number from 1 to 20");
        await c.query("UPDATE products SET containers_per_unit=$3 WHERE merchant_id=$1 AND id=$2", [m, id, p.containersPerUnit]);
      }
      if (p.setPackaging !== undefined) {
        if (!SET_PACKAGING.includes(p.setPackaging)) throw new ChangeError("a set carries its own container (set), its parts' containers (parts), or both");
        await c.query("UPDATE products SET set_packaging=$3 WHERE merchant_id=$1 AND id=$2", [m, id, p.setPackaging]);
      }
      // Seasonal dates: sent = set (null clears), not sent = left as they are. The end must come after the start.
      if (p.sellFrom !== undefined) await c.query("UPDATE products SET sell_from=$3 WHERE merchant_id=$1 AND id=$2", [m, id, p.sellFrom === null ? null : new Date(p.sellFrom)]);
      if (p.sellUntil !== undefined) await c.query("UPDATE products SET sell_until=$3 WHERE merchant_id=$1 AND id=$2", [m, id, p.sellUntil === null ? null : new Date(p.sellUntil)]);
      if (p.sellFrom !== undefined || p.sellUntil !== undefined) {
        const d = (await c.query("SELECT sell_from < sell_until AS ok, sell_from IS NULL OR sell_until IS NULL AS open FROM products WHERE merchant_id=$1 AND id=$2", [m, id])).rows[0];
        if (d && !d.open && !d.ok) throw new ChangeError("the item's last day of sale must come after its first");
      }
      if (p.priceCents !== undefined) {
        const def = (await c.query("SELECT default_pricebook_id FROM catalog_meta WHERE merchant_id=$1", [m])).rows[0].default_pricebook_id as string;
        await c.query(
          `INSERT INTO pricebook_prices (merchant_id,pricebook_id,product_id,price_cents) VALUES ($1,$2,$3,$4)
           ON CONFLICT (merchant_id,pricebook_id,product_id) DO UPDATE SET price_cents=EXCLUDED.price_cents`,
          [m, def, id, p.priceCents],
        );
      }
      return { id, created: !existing.rowCount, name: p.name, category: p.category };
    });
  }

  /**
   * Many items in one change (bulk import): each is added, or an existing one is given its new name, category and price. The whole
   * menu is checked once at the end, not once per item, and either every item goes in or none does. A barcode is set where given;
   * `tracked` items get a finished-stock link to the stock item of the same id (made by the caller).
   */
  importProducts(list: ReadonlyArray<{ id: string; name: string; category: string; subcategory?: string; priceCents: number; barcode?: string; moreBarcodes?: string[]; tracked?: boolean; description?: string; options?: OptionGroup[]; bookPrices?: Record<string, number>; /** A size's own price in another price list; null = back to the size's usual step. */ optionPrices?: Array<{ pricebookId: string; groupId: string; choiceId: string; cents: number | null }>; /** The cashier types the price at each sale. */ openPrice?: boolean; byWeight?: boolean; bcrsUnits?: number; /** Set the container deposit on an item already here (a rename brought "BCRS" in, or the importer chose to turn it off). Missing = left as it is. */ bcrs?: boolean }>) {
    return this.change(async (c) => {
      const m = this.merchantId;
      const def = (await c.query("SELECT default_pricebook_id FROM catalog_meta WHERE merchant_id=$1", [m])).rows[0].default_pricebook_id as string;
      let created = 0;
      for (const p of list) {
        const r = await c.query(
          `INSERT INTO products (merchant_id,id,name,category,bcrs) VALUES ($1,$2,$3,$4,$5)
           ON CONFLICT (merchant_id,id) DO UPDATE SET name=EXCLUDED.name, category=EXCLUDED.category RETURNING (xmax = 0) AS fresh`,
          [m, p.id, p.name, p.category, /bcrs/i.test(p.name)],
        );
        if (r.rows[0]?.fresh) { created++; await c.query(CATEGORY_PACK_SQL, [m, p.id]); } // a new item starts with its category's default container
        // A subcategory in the file is set; a file without one leaves the item where it is.
        if (p.subcategory) await c.query("UPDATE products SET subcategory=$3 WHERE merchant_id=$1 AND id=$2", [m, p.id, p.subcategory]);
        await c.query(
          `INSERT INTO pricebook_prices (merchant_id,pricebook_id,product_id,price_cents) VALUES ($1,$2,$3,$4)
           ON CONFLICT (merchant_id,pricebook_id,product_id) DO UPDATE SET price_cents=EXCLUDED.price_cents`,
          [m, def, p.id, p.priceCents],
        );
        if (p.barcode) {
          // The file's first code becomes the item's main one; its other codes are ADDED to what the item already carries (a second
          // supplier's file never takes the first supplier's codes off).
          const had = (await c.query("SELECT barcode, more_barcodes FROM products WHERE merchant_id=$1 AND id=$2", [m, p.id])).rows[0];
          const { codes } = tidyBarcodes([p.barcode, ...(p.moreBarcodes ?? []), ...(had?.barcode ? [had.barcode as string] : []), ...((had?.more_barcodes as string[] | null) ?? [])]);
          if (codes.length > BARCODES_MAX) throw new ChangeError(`${p.name}: an item can carry at most ${BARCODES_MAX} barcodes`);
          await c.query("UPDATE products SET barcode=$3, more_barcodes=$4 WHERE merchant_id=$1 AND id=$2", [m, p.id, codes[0], codes.slice(1)]);
        }
        // Given = written; not in the file = left as it is.
        if (p.description !== undefined) await c.query("UPDATE products SET description=$3 WHERE merchant_id=$1 AND id=$2", [m, p.id, p.description]);
        if (p.byWeight !== undefined) await c.query("UPDATE products SET by_weight=$3 WHERE merchant_id=$1 AND id=$2", [m, p.id, p.byWeight]);
        // A pack of containers (a 6-pack): the deposit is on each of them, so the item carries the deposit.
        if (p.bcrs !== undefined && !r.rows[0]?.fresh) await c.query("UPDATE products SET bcrs=$3 WHERE merchant_id=$1 AND id=$2", [m, p.id, p.bcrs]);
        if (p.bcrsUnits !== undefined) await c.query("UPDATE products SET bcrs=true, bcrs_units=$3 WHERE merchant_id=$1 AND id=$2", [m, p.id, p.bcrsUnits]);
        if (p.options !== undefined) await c.query("UPDATE products SET options=$3 WHERE merchant_id=$1 AND id=$2", [m, p.id, JSON.stringify(p.options)]);
        for (const [book, cents] of Object.entries(p.bookPrices ?? {})) {
          await c.query(
            `INSERT INTO pricebook_prices (merchant_id,pricebook_id,product_id,price_cents) VALUES ($1,$2,$3,$4)
             ON CONFLICT (merchant_id,pricebook_id,product_id) DO UPDATE SET price_cents=EXCLUDED.price_cents`,
            [m, book, p.id, cents],
          );
        }
        for (const o of p.optionPrices ?? []) {
          if (o.cents === null) await c.query("DELETE FROM pricebook_option_prices WHERE merchant_id=$1 AND pricebook_id=$2 AND product_id=$3 AND group_id=$4 AND choice_id=$5", [m, o.pricebookId, p.id, o.groupId, o.choiceId]);
          else await c.query(
            `INSERT INTO pricebook_option_prices (merchant_id,pricebook_id,product_id,group_id,choice_id,price_cents) VALUES ($1,$2,$3,$4,$5,$6)
             ON CONFLICT (merchant_id,pricebook_id,product_id,group_id,choice_id) DO UPDATE SET price_cents=EXCLUDED.price_cents`,
            [m, o.pricebookId, p.id, o.groupId, o.choiceId, o.cents],
          );
        }
        if (p.openPrice) await c.query("UPDATE products SET open_price=true WHERE merchant_id=$1 AND id=$2", [m, p.id]);
        if (p.tracked) await c.query("UPDATE products SET stock=$3::jsonb WHERE merchant_id=$1 AND id=$2 AND stock IS NULL", [m, p.id, JSON.stringify({ basis: "finished", itemId: p.id })]);
      }
      return { count: list.length, created };
    });
  }

  /** A price change for one item in one price list, from a later moment (core PriceChange). Replaces one already set for the same moment. */
  schedulePriceChange(x: { productId: string; pricebookId: string; priceCents: number; from: number; by?: string }) {
    return this.change(async (c) => {
      const m = this.merchantId;
      if (!(await c.query("SELECT 1 FROM products WHERE merchant_id=$1 AND id=$2", [m, x.productId])).rowCount) throw new ChangeError("product not found");
      if (!(await c.query("SELECT 1 FROM pricebooks WHERE merchant_id=$1 AND id=$2", [m, x.pricebookId])).rowCount) throw new ChangeError("pricebook not found");
      if (!Number.isSafeInteger(x.priceCents) || x.priceCents < 0 || x.priceCents > 10_000_000) throw new ChangeError("invalid price");
      if (!Number.isFinite(x.from) || x.from <= Date.now()) throw new ChangeError("the date must be in the future (for a change now, edit the price)");
      await c.query("DELETE FROM price_changes WHERE merchant_id=$1 AND product_id=$2 AND pricebook_id=$3 AND effective_at=$4", [m, x.productId, x.pricebookId, new Date(x.from)]);
      const id = shortId("pc");
      await c.query("INSERT INTO price_changes (merchant_id,id,product_id,pricebook_id,price_cents,effective_at,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)", [m, id, x.productId, x.pricebookId, x.priceCents, new Date(x.from), x.by ?? null]);
      return { id };
    });
  }
  cancelPriceChange(id: string) {
    return this.change(async (c) => {
      if (!(await c.query("DELETE FROM price_changes WHERE merchant_id=$1 AND id=$2", [this.merchantId, id])).rowCount) throw new ChangeError("price change not found");
      return { id };
    });
  }
  /**
   * Price changes whose moment has passed are written into their price lists and dropped (devices already priced by them, also offline;
   * this makes the price lists themselves show the new price). Nothing due = nothing changes (no new menu version).
   */
  async applyDuePriceChanges(now = Date.now()): Promise<number> {
    const due = (await this.db.query("SELECT 1 FROM price_changes WHERE merchant_id=$1 AND effective_at <= $2 LIMIT 1", [this.merchantId, new Date(now)])).rowCount;
    if (!due) return 0;
    const r = await this.change(async (c) => {
      const m = this.merchantId;
      // Oldest first, so the latest one that has started is what stays.
      const rows = (await c.query("DELETE FROM price_changes WHERE merchant_id=$1 AND effective_at <= $2 RETURNING product_id, pricebook_id, price_cents, effective_at", [m, new Date(now)])).rows.sort((a, b) => +a.effective_at - +b.effective_at);
      for (const x of rows) {
        await c.query(
          `INSERT INTO pricebook_prices (merchant_id,pricebook_id,product_id,price_cents) VALUES ($1,$2,$3,$4)
           ON CONFLICT (merchant_id,pricebook_id,product_id) DO UPDATE SET price_cents=EXCLUDED.price_cents,
             member_price_cents = CASE WHEN pricebook_prices.member_price_cents > EXCLUDED.price_cents THEN NULL ELSE pricebook_prices.member_price_cents END`,
          [m, x.pricebook_id, x.product_id, x.price_cents],
        );
      }
      return { applied: rows.length };
    });
    return r.ok ? Number(r.detail.applied ?? 0) : 0;
  }

  /**
   * A copy of an item under a new name and price (Prices > Clone): everything comes with it (options and modifiers, category,
   * description, photo, tax, deposit, sold by weight, recipe stock, cost, each outlet's switches and time windows, and its price in every
   * price list), except what makes an item itself: its barcode or SKU (and its variants'), its names in other languages, its dated
   * promotions. The main price becomes `priceCents`; every other price list moves by the same amount, so a takeaway premium stays.
   */
  /**
   * Delete an item from the menu, with its prices and settings in every price list. Orders already taken keep their own copy of the
   * line, and a small record of the name and category stays behind for past reports. Refused while something else still needs the
   * item: a set meal that has it as a part, an item packed in it, or a promotion that names it.
   */
  removeProduct(productId: string) {
    return this.change(async (c) => {
      const m = this.merchantId;
      const row = (await c.query("SELECT name, category, system_managed FROM products WHERE merchant_id=$1 AND id=$2", [m, productId])).rows[0];
      if (!row) throw new ChangeError("item not found");
      const before = await this.read(c);
      const sets = before.products.filter((p) => p.id !== productId && p.options?.some((g) => g.choices.some((ch) => ch.productId === productId)));
      if (sets.length) throw new ChangeError(`${row.name} is part of ${sets.map((p) => p.name).join(", ")}: take it out of there first`);
      const packed = before.products.filter((p) => p.id !== productId && p.packagingProductId === productId);
      if (packed.length) throw new ChangeError(`${row.name} is the take-away container of ${packed.slice(0, 5).map((p) => p.name).join(", ")}${packed.length > 5 ? ` and ${packed.length - 5} more` : ""}: give those another container first`);
      if ((await c.query("SELECT 1 FROM category_packaging WHERE merchant_id=$1 AND packaging_product_id=$2", [m, productId])).rowCount) throw new ChangeError(`${row.name} is a category's take-away container: change that category's container first`);
      if ((before.promotions ?? []).some((x) => JSON.stringify(x).includes(JSON.stringify(productId)))) throw new ChangeError(`${row.name} is named in a promotion: take it out of the promotion first`);
      for (const t of ["pricebook_prices", "pricebook_off", "pricebook_option_prices", "price_overrides", "price_changes", "product_outlet_dates", "outlet_menu_overrides", "product_images", "product_costs", "tax_rules"]) {
        await c.query(`DELETE FROM ${t} WHERE merchant_id=$1 AND product_id=$2`, [m, productId]);
      }
      await c.query("DELETE FROM products WHERE merchant_id=$1 AND id=$2", [m, productId]);
      await c.query(
        "INSERT INTO removed_products (merchant_id,id,name,category) VALUES ($1,$2,$3,$4) ON CONFLICT (merchant_id,id) DO UPDATE SET name=EXCLUDED.name, category=EXCLUDED.category, removed_at=now()",
        [m, productId, row.name, row.category]);
      return { productId, name: row.name as string, category: row.category as string };
    });
  }

  /** The category of every item deleted from the menu, by id: past sales still carry those ids. */
  async removedCategories(): Promise<Record<string, string>> {
    const r = await this.db.query("SELECT id, category FROM removed_products WHERE merchant_id=$1", [this.merchantId]);
    return Object.fromEntries(r.rows.map((x) => [x.id as string, x.category as string]));
  }

  /**
   * One outlet's own sale dates for an item (ms; `until` excluded). They replace the brand's dates at that outlet. `null` for both puts the
   * outlet back to following the brand; a start with no end means sold there with no end.
   */
  setOutletSellDates(productId: string, outletId: string, from: number | null, until: number | null) {
    return this.change(async (c) => {
      const m = this.merchantId;
      if (!(await c.query("SELECT 1 FROM products WHERE merchant_id=$1 AND id=$2", [m, productId])).rowCount) throw new ChangeError("item not found");
      if (from !== null && until !== null && until <= from) throw new ChangeError("the item's last day of sale must come after its first");
      if (from === null && until === null) await c.query("DELETE FROM product_outlet_dates WHERE merchant_id=$1 AND product_id=$2 AND outlet_id=$3", [m, productId, outletId]);
      else
        await c.query(
          "INSERT INTO product_outlet_dates (merchant_id,product_id,outlet_id,sell_from,sell_until) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (merchant_id,product_id,outlet_id) DO UPDATE SET sell_from=EXCLUDED.sell_from, sell_until=EXCLUDED.sell_until",
          [m, productId, outletId, from === null ? null : new Date(from), until === null ? null : new Date(until)],
        );
      return { productId, outletId };
    });
  }

  cloneProduct(fromId: string, name: string, priceCents: number) {
    return this.change(async (c) => {
      const m = this.merchantId;
      const src = (await c.query("SELECT * FROM products WHERE merchant_id=$1 AND id=$2", [m, fromId])).rows[0];
      if (!src) throw new ChangeError("product not found");
      const id = shortId("item");
      const def = (await c.query("SELECT default_pricebook_id FROM catalog_meta WHERE merchant_id=$1", [m])).rows[0].default_pricebook_id as string;
      const options = (src.options as OptionGroup[] | null)?.map((g) => ({ ...g, choices: g.choices.map(({ barcode: _b, moreBarcodes: _mb, cells, ...ch }) => ({ ...ch, ...(cells ? { cells: Object.fromEntries(Object.entries(cells).map(([k, { barcode: _cb, moreBarcodes: _cm, ...cell }]) => [k, cell])) } : {}) })) })) ?? null;
      // Stock: a recipe's ingredients come with it; an item counted as itself (its own stock item) starts uncounted.
      const stock = src.stock && (src.stock as ProductStock).basis !== "finished" ? src.stock : null;
      await c.query(
        `INSERT INTO products (merchant_id,id,name,category,sold_out,points_exempt,sort,description,options,image_version,bcrs,builder,tax_inclusive,tax_group,stock,by_weight,sell_from,sell_until,bcrs_units,subcategory,packaging_product_id,containers_per_unit,system_managed,set_packaging)
         VALUES ($1,$2,$3,$4,false,$5,$6,$7,$8::jsonb,$9,$10,$11::jsonb,$12,$13,$14::jsonb,$15,$16,$17,$18,$19,$20,$21,$22,$23)`,
        [m, id, name, src.category, src.points_exempt, src.sort, src.description, options ? JSON.stringify(options) : null, src.image_version, src.bcrs, src.builder ? JSON.stringify(src.builder) : null, src.tax_inclusive, src.tax_group, stock ? JSON.stringify(stock) : null, src.by_weight, src.sell_from, src.sell_until, src.bcrs_units ?? 1, src.subcategory ?? null, src.packaging_product_id ?? null, src.containers_per_unit ?? 1, src.system_managed ?? false, src.set_packaging ?? "set"],
      );
      if (src.image_version) await c.query("INSERT INTO product_images (merchant_id,product_id,bytes,type,version) SELECT merchant_id,$3,bytes,type,version FROM product_images WHERE merchant_id=$1 AND product_id=$2", [m, fromId, id]);
      const prices = (await c.query("SELECT pricebook_id, price_cents, member_price_cents FROM pricebook_prices WHERE merchant_id=$1 AND product_id=$2", [m, fromId])).rows;
      const oldMain = prices.find((r) => r.pricebook_id === def);
      const delta = oldMain ? priceCents - Number(oldMain.price_cents) : 0;
      if (!oldMain) await c.query("INSERT INTO pricebook_prices (merchant_id,pricebook_id,product_id,price_cents) VALUES ($1,$2,$3,$4)", [m, def, id, priceCents]);
      for (const r of prices) {
        const price = r.pricebook_id === def ? priceCents : Math.max(0, Number(r.price_cents) + delta);
        const member = r.member_price_cents === null ? null : Math.min(price, Math.max(0, Number(r.member_price_cents) + delta));
        await c.query("INSERT INTO pricebook_prices (merchant_id,pricebook_id,product_id,price_cents,member_price_cents) VALUES ($1,$2,$3,$4,$5)", [m, r.pricebook_id, id, price, member]);
      }
      await c.query("INSERT INTO pricebook_off (merchant_id,pricebook_id,product_id) SELECT merchant_id,pricebook_id,$3 FROM pricebook_off WHERE merchant_id=$1 AND product_id=$2", [m, fromId, id]);
      await c.query("INSERT INTO product_costs (merchant_id,product_id,cost_cents) SELECT merchant_id,$3,cost_cents FROM product_costs WHERE merchant_id=$1 AND product_id=$2", [m, fromId, id]);
      await c.query("INSERT INTO product_outlet_dates (merchant_id,product_id,outlet_id,sell_from,sell_until) SELECT merchant_id,$3,outlet_id,sell_from,sell_until FROM product_outlet_dates WHERE merchant_id=$1 AND product_id=$2", [m, fromId, id]);
      // Each outlet's switches for it (off there, sold out there...) and its own time windows.
      const touched = (await c.query("INSERT INTO outlet_menu_overrides (merchant_id,outlet_id,product_id,data) SELECT merchant_id,outlet_id,$3,data FROM outlet_menu_overrides WHERE merchant_id=$1 AND product_id=$2 RETURNING outlet_id", [m, fromId, id])).rows.map((r) => r.outlet_id as string);
      for (const o of (await c.query("SELECT id, windows FROM outlets WHERE merchant_id=$1 AND windows IS NOT NULL", [m])).rows) {
        const w = o.windows as { products?: Record<string, unknown> } | null;
        if (!w?.products?.[fromId]) continue;
        await c.query("UPDATE outlets SET windows=$3::jsonb WHERE merchant_id=$1 AND id=$2", [m, o.id, JSON.stringify({ ...w, products: { ...w.products, [id]: w.products[fromId] } })]);
        touched.push(o.id as string);
      }
      if (touched.length) await c.query("UPDATE outlets SET menu_version = menu_version + 1 WHERE merchant_id=$1 AND id = ANY($2::text[])", [m, [...new Set(touched)]]);
      return { id, from: fromId, name };
    });
  }

  /** Rename a category: every item in it moves, and printers that list it keep printing it. Naming an existing category merges the two. */
  renameCategory(from: string, to: string, names?: Record<string, string>) {
    return this.change(async (c) => {
      const m = this.merchantId;
      const r = await c.query("UPDATE products SET category=$3 WHERE merchant_id=$1 AND category=$2", [m, from, to]);
      if (!r.rowCount) throw new ChangeError("category not found");
      await c.query("UPDATE printers SET categories = array_replace(categories, $3, $2) WHERE merchant_id=$1 AND $3 = ANY(categories)", [m, to, from]);
      if (from !== to) {
        // The default container follows the category (one it is merged into keeps its own).
        await c.query("INSERT INTO category_packaging (merchant_id, category, packaging_product_id, containers_per_unit) SELECT merchant_id, $3, packaging_product_id, containers_per_unit FROM category_packaging WHERE merchant_id=$1 AND category=$2 ON CONFLICT (merchant_id, category) DO NOTHING", [m, from, to]);
        await c.query("DELETE FROM category_packaging WHERE merchant_id=$1 AND category=$2", [m, from]);
        // The names follow the category; merging into an existing one keeps that one's own names where both have the same language.
        const old = (await c.query("DELETE FROM category_names WHERE merchant_id=$1 AND category=$2 RETURNING names", [m, from])).rows[0]?.names as Record<string, string> | undefined;
        if (old) {
          const there = (await c.query("SELECT names FROM category_names WHERE merchant_id=$1 AND category=$2", [m, to])).rows[0]?.names as Record<string, string> | undefined;
          await c.query("INSERT INTO category_names (merchant_id, category, names) VALUES ($1,$2,$3::jsonb) ON CONFLICT (merchant_id, category) DO UPDATE SET names=EXCLUDED.names", [m, to, JSON.stringify({ ...old, ...(there ?? {}) })]);
        }
      }
      // Its subcategories' names are kept under the category's name, so they move with it (the merged-into category's own win, as above).
      if (from !== to) {
        const subs = await c.query("DELETE FROM category_names WHERE merchant_id=$1 AND starts_with(category, $2::text) RETURNING category, names", [m, subcategoryKey(from, "")]);
        for (const s of subs.rows) await c.query("INSERT INTO category_names (merchant_id, category, names) VALUES ($1,$2,$3::jsonb) ON CONFLICT (merchant_id, category) DO NOTHING", [m, subcategoryKey(to, (s.category as string).slice(subcategoryKey(from, "").length)), JSON.stringify(s.names)]);
      }
      // Names sent with the rename replace the whole list (a blank one is dropped); not sent = left as they are.
      if (names !== undefined) {
        const clean = Object.fromEntries(Object.entries(names).map(([k, v]) => [k, String(v ?? "").trim()]).filter(([k, v]) => /^[a-z]{2,3}$/.test(k as string) && v));
        if (Object.keys(clean).length) await c.query("INSERT INTO category_names (merchant_id, category, names) VALUES ($1,$2,$3::jsonb) ON CONFLICT (merchant_id, category) DO UPDATE SET names=EXCLUDED.names", [m, to, JSON.stringify(clean)]);
        else await c.query("DELETE FROM category_names WHERE merchant_id=$1 AND category=$2", [m, to]);
      }
      return { from, to, items: r.rowCount };
    });
  }

  /**
   * Rename a subcategory inside one category: every item in it moves, and its names in other languages follow. Naming another
   * subcategory of that category merges the two. A blank new name removes the subcategory: its items sit straight under the category.
   */
  renameSubcategory(category: string, from: string, to: string, names?: Record<string, string>) {
    return this.change(async (c) => {
      const m = this.merchantId;
      const r = await c.query("UPDATE products SET subcategory=$4 WHERE merchant_id=$1 AND category=$2 AND subcategory=$3", [m, category, from, to || null]);
      if (!r.rowCount) throw new ChangeError("subcategory not found");
      const oldKey = subcategoryKey(category, from), newKey = to ? subcategoryKey(category, to) : null;
      if (from !== to) {
        const old = (await c.query("DELETE FROM category_names WHERE merchant_id=$1 AND category=$2 RETURNING names", [m, oldKey])).rows[0]?.names as Record<string, string> | undefined;
        if (old && newKey) {
          const there = (await c.query("SELECT names FROM category_names WHERE merchant_id=$1 AND category=$2", [m, newKey])).rows[0]?.names as Record<string, string> | undefined;
          await c.query("INSERT INTO category_names (merchant_id, category, names) VALUES ($1,$2,$3::jsonb) ON CONFLICT (merchant_id, category) DO UPDATE SET names=EXCLUDED.names", [m, newKey, JSON.stringify({ ...old, ...(there ?? {}) })]);
        }
      }
      if (names !== undefined && newKey) {
        const clean = Object.fromEntries(Object.entries(names).map(([k, v]) => [k, String(v ?? "").trim()]).filter(([k, v]) => /^[a-z]{2,3}$/.test(k as string) && v));
        if (Object.keys(clean).length) await c.query("INSERT INTO category_names (merchant_id, category, names) VALUES ($1,$2,$3::jsonb) ON CONFLICT (merchant_id, category) DO UPDATE SET names=EXCLUDED.names", [m, newKey, JSON.stringify(clean)]);
        else await c.query("DELETE FROM category_names WHERE merchant_id=$1 AND category=$2", [m, newKey]);
      }
      return { category, from, to, items: r.rowCount };
    });
  }

  /** Replace an item's photo. PNG, JPEG or WebP up to 300 KB, checked by content, not by the label. */
  setImage(productId: string, bytes: Buffer) {
    return this.change(async (c) => {
      if (!bytes.length) throw new ChangeError("empty file");
      if (bytes.length > MAX_IMAGE_BYTES) throw new ChangeError("photo must be 300 KB or smaller");
      const type = sniffImage(bytes);
      if (!type) throw new ChangeError("photo must be a PNG, JPEG or WebP image");
      if (!(await c.query("SELECT 1 FROM products WHERE merchant_id=$1 AND id=$2", [this.merchantId, productId])).rowCount) throw new ChangeError("product not found");
      const v = await c.query(
        `INSERT INTO product_images (merchant_id,product_id,bytes,type,version) VALUES ($1,$2,$3,$4,1)
         ON CONFLICT (merchant_id,product_id) DO UPDATE SET bytes=EXCLUDED.bytes, type=EXCLUDED.type, version=product_images.version+1 RETURNING version`,
        [this.merchantId, productId, bytes, type],
      );
      await c.query("UPDATE products SET image_version=$3 WHERE merchant_id=$1 AND id=$2", [this.merchantId, productId, v.rows[0].version]);
      return { productId, bytes: bytes.length, imageVersion: v.rows[0].version };
    });
  }

  async getImage(productId: string): Promise<{ bytes: Buffer; type: string } | null> {
    const r = await this.db.query("SELECT bytes, type FROM product_images WHERE merchant_id=$1 AND product_id=$2", [this.merchantId, productId]);
    return r.rows[0] ? { bytes: r.rows[0].bytes, type: r.rows[0].type } : null;
  }
}

class ChangeError extends Error {}
