import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PgCatalogStore } from "../src/catalog.js";
import { loadOutletMenu, saveOutletOverride } from "../src/outletMenu.js";
import { ensureDefaultOutlet } from "../src/tenant.js";
import { seedCatalog } from "../src/catalogSeed.js";
import { startTestDb } from "./pg.js";
import type { Db } from "../src/db/pool.js";

/** The price table (TengSern, 3 Dec 2026): prices in several price lists saved in one go, all or none. */
let db: Db; let stop: () => Promise<void>; let cat: PgCatalogStore;
beforeAll(async () => { ({ db, stop } = await startTestDb()); cat = new PgCatalogStore(db, "pt"); await cat.ensureSeeded(seedCatalog()); }, 120_000);
afterAll(async () => { await stop?.(); });

describe("the price table", () => {
  it("saves prices in several price lists together, and takes a price out with null", async () => {
    const c = await cat.load();
    const [a, b] = c.products.map((p) => p.id);
    const r = await cat.bulkPrices({ standard: { [a!]: 750, [b!]: 0 }, grab: { [a!]: 860, [b!]: null } });
    expect(r).toMatchObject({ ok: true, detail: { priced: 3, cleared: 1 } });
    const now = await cat.load();
    const book = (id: string) => now.pricebooks.find((x) => x.id === id)!.prices;
    expect([book("standard")[a!], book("standard")[b!], book("grab")[a!], book("grab")[b!]]).toEqual([750, 0, 860, undefined]);
  });

  it("one bad price, an unknown list or item, or a member price left above the new price: nothing is saved", async () => {
    const c = await cat.load();
    const [a] = c.products.map((p) => p.id);
    const before = (await cat.load()).pricebooks.find((x) => x.id === "standard")!.prices[a!];
    expect(await cat.bulkPrices({ standard: { [a!]: 999 }, grab: { [a!]: -5 } })).toMatchObject({ ok: false });
    expect(await cat.bulkPrices({ standard: { [a!]: 999 }, nope: { [a!]: 100 } })).toMatchObject({ ok: false });
    expect(await cat.bulkPrices({ standard: { [a!]: 999, "no-such-item": 100 } })).toMatchObject({ ok: false });
    expect((await cat.load()).pricebooks.find((x) => x.id === "standard")!.prices[a!]).toBe(before);
    expect(await cat.bulkUpdate("standard", { memberPrices: { [a!]: 700 } })).toMatchObject({ ok: true });
    const r = await cat.bulkPrices({ standard: { [a!]: 650 } });
    expect(r).toMatchObject({ ok: false });
    expect(JSON.stringify(r)).toMatch(/member price is above the new price/);
    expect((await cat.load()).pricebooks.find((x) => x.id === "standard")!.prices[a!]).toBe(before);
  });
});

describe("cloning an item", () => {
  it("copies everything (options, other price lists moved by the same amount, cost, outlet switches) but not the barcode", async () => {
    const c = await cat.load();
    const src = c.products.find((p) => p.options?.length) ?? c.products[0]!;
    const opts = [{ id: "size", name: "Size", kind: "single" as const, required: true, variant: true, choices: [{ id: "s", name: "Small", priceCents: 0, default: true, barcode: "SKU-S-1" }, { id: "l", name: "Large", priceCents: 100, barcode: "SKU-L-1" }] }];
    expect(await cat.upsertProduct({ id: src.id, name: src.name, category: src.category, options: opts })).toMatchObject({ ok: true });
    await cat.setBarcode(src.id, "8888000111222");
    await cat.bulkUpdate("standard", { memberPrices: { [src.id]: null } }); // (an earlier test gave it a member price)
    expect(await cat.bulkPrices({ standard: { [src.id]: 500 }, grab: { [src.id]: 580 } })).toMatchObject({ ok: true });
    await db.query("INSERT INTO product_costs (merchant_id, product_id, cost_cents) VALUES ('pt',$1,210)", [src.id]);
    await ensureDefaultOutlet(db, "pt", "EV", "EV");
    await saveOutletOverride(db, "pt", "EV", src.id, { off: true });
    const r = await cat.cloneProduct(src.id, "Iced Latte", 650);
    expect(r.ok).toBe(true);
    const id = (r as { detail: { id: string } }).detail.id;
    const now = await cat.load();
    const copy = now.products.find((p) => p.id === id)!;
    expect(copy).toMatchObject({ name: "Iced Latte", category: src.category });
    expect(copy.barcode).toBeUndefined();
    expect(copy.options).toEqual([{ ...opts[0], choices: opts[0]!.choices.map(({ barcode: _b, ...ch }) => ch) }]);
    const price = (b: string) => now.pricebooks.find((x) => x.id === b)!.prices[id];
    expect([price("standard"), price("grab")]).toEqual([650, 730]); // the Grab premium (+80) stays
    expect(Number((await db.query("SELECT cost_cents FROM product_costs WHERE merchant_id='pt' AND product_id=$1", [id])).rows[0].cost_cents)).toBe(210);
    expect((await loadOutletMenu(db, "pt", "EV")).menu[id]).toEqual({ off: true });
    // The original is unchanged.
    expect(now.products.find((p) => p.id === src.id)!.barcode).toBe("8888000111222");
    expect(await cat.cloneProduct("no-such-item", "X", 100)).toMatchObject({ ok: false });
  });
});

