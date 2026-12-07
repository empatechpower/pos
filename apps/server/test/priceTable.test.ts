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

describe("effective dates", () => {
  it("a price change from a later date: kept until then, written into the price list once its moment has passed, and can be cancelled", async () => {
    const c = await cat.load();
    const item = c.products[3]!;
    const before = c.pricebooks.find((b) => b.id === "standard")!.prices[item.id];
    expect(await cat.schedulePriceChange({ productId: item.id, pricebookId: "standard", priceCents: 999, from: Date.now() - 1000 })).toMatchObject({ ok: false }); // not in the past
    const r = await cat.schedulePriceChange({ productId: item.id, pricebookId: "standard", priceCents: 999, from: Date.now() + 3_600_000 });
    expect(r.ok).toBe(true);
    let now = await cat.load();
    expect(now.priceChanges).toEqual([expect.objectContaining({ productId: item.id, pricebookId: "standard", priceCents: 999 })]);
    expect(now.pricebooks.find((b) => b.id === "standard")!.prices[item.id]).toBe(before); // not yet
    expect(await cat.applyDuePriceChanges()).toBe(0);
    // An hour later.
    expect(await cat.applyDuePriceChanges(Date.now() + 3_600_001)).toBe(1);
    now = await cat.load();
    expect(now.pricebooks.find((b) => b.id === "standard")!.prices[item.id]).toBe(999);
    expect(now.priceChanges).toBeUndefined();
    // Cancelled before its date: nothing changes.
    const again = await cat.schedulePriceChange({ productId: item.id, pricebookId: "standard", priceCents: 5, from: Date.now() + 3_600_000 });
    expect(await cat.cancelPriceChange((again as { detail: { id: string } }).detail.id)).toMatchObject({ ok: true });
    expect(await cat.applyDuePriceChanges(Date.now() + 7_200_000)).toBe(0);
    expect((await cat.load()).pricebooks.find((b) => b.id === "standard")!.prices[item.id]).toBe(999);
  });

  it("a seasonal item keeps its dates; an end before the start is refused; clearing them sells it all year", async () => {
    const item = (await cat.load()).products[4]!;
    const from = Date.parse("2026-09-01T00:00:00+08:00"), until = Date.parse("2026-10-01T00:00:00+08:00");
    expect(await cat.upsertProduct({ id: item.id, name: item.name, category: item.category, sellFrom: from, sellUntil: until })).toMatchObject({ ok: true });
    expect((await cat.load()).products.find((p) => p.id === item.id)).toMatchObject({ sellFrom: from, sellUntil: until });
    expect(await cat.upsertProduct({ id: item.id, name: item.name, category: item.category, sellUntil: from - 1 })).toMatchObject({ ok: false });
    expect(await cat.upsertProduct({ id: item.id, name: item.name, category: item.category, sellFrom: null, sellUntil: null })).toMatchObject({ ok: true });
    const p = (await cat.load()).products.find((x) => x.id === item.id)!;
    expect([p.sellFrom, p.sellUntil]).toEqual([undefined, undefined]);
  });

  it("an outlet keeps its own dates for an item; an end before the start is refused; clearing them follows the brand again; a clone keeps them", async () => {
    const item = (await cat.load()).products[5]!;
    const from = Date.parse("2026-08-15T00:00:00+08:00"), until = Date.parse("2026-10-01T00:00:00+08:00");
    const v0 = (await cat.load()).version;
    expect(await cat.setOutletSellDates(item.id, "MBER", from, null)).toMatchObject({ ok: true });
    expect(await cat.setOutletSellDates(item.id, "METRO", from, until)).toMatchObject({ ok: true });
    const now = await cat.load();
    expect(now.version).toBeGreaterThan(v0); // so every till fetches the menu again
    expect(now.products.find((p) => p.id === item.id)!.outletSell).toEqual({ MBER: { from }, METRO: { from, until } });
    expect(await cat.setOutletSellDates(item.id, "METRO", until, from)).toMatchObject({ ok: false });
    expect(await cat.setOutletSellDates("no-such-item", "MBER", from, null)).toMatchObject({ ok: false });
    const copy = await cat.cloneProduct(item.id, `${item.name} (festive)`, 500);
    expect((await cat.load()).products.find((p) => p.id === (copy as { detail: { id: string } }).detail.id)!.outletSell).toEqual({ MBER: { from }, METRO: { from, until } });
    expect(await cat.setOutletSellDates(item.id, "MBER", null, null)).toMatchObject({ ok: true });
    expect(await cat.setOutletSellDates(item.id, "METRO", null, null)).toMatchObject({ ok: true });
    expect((await cat.load()).products.find((p) => p.id === item.id)!.outletSell).toBeUndefined();
  });
});

