import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PgCatalogStore } from "../src/catalog.js";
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
