import { describe, expect, it } from "vitest";
import { bySubcategory, mapItemColumns, rowsToItems } from "@pos/core";

describe("subcategories (Category -> Subcategory -> Item)", () => {
  it("lists a category's own items first, then each subcategory together, with a heading on its first item", () => {
    const items = [
      { id: "a", subcategory: "Hot" }, { id: "b" }, { id: "c", subcategory: "Iced" }, { id: "d", subcategory: "Hot" }, { id: "e" },
    ];
    expect(bySubcategory(items).map((x) => `${x.item.id}${x.head ? `[${x.head}]` : ""}`)).toEqual(["b", "e", "a[Hot]", "d", "c[Iced]"]);
  });
  it("leaves a category with no subcategories exactly as it was", () => {
    const items = [{ id: "a" }, { id: "b" }];
    expect(bySubcategory(items)).toEqual([{ item: items[0] }, { item: items[1] }]);
  });
  it("reads a Subcategory column from an import file without taking it for the category", () => {
    const cols = mapItemColumns(["Name", "Category", "Subcategory", "Price"]);
    expect(cols.category).toBe(1);
    expect(cols.subcategory).toBe(2);
    const { items } = rowsToItems([["Name", "Category", "Subcategory", "Price"], ["Latte", "Drinks", "Hot", "4.50"], ["Cake", "Bakes", "", "6"]], cols, { cents: false });
    expect(items.map((i) => [i.name, i.category, i.subcategory])).toEqual([["Latte", "Drinks", "Hot"], ["Cake", "Bakes", undefined]]);
  });
});

import { afterAll, beforeAll } from "vitest";
import { subcategoryKey } from "@pos/core";
import { PgCatalogStore } from "../src/catalog.js";
import { seedCatalog } from "../src/catalogSeed.js";
import { startTestDb } from "./pg.js";
import type { Db } from "../src/db/pool.js";

describe("renaming a subcategory, and its names in other languages", () => {
  let db: Db; let stop: () => Promise<void>; let cat: PgCatalogStore;
  const subs = async () => (await cat.load()).products.filter((p) => p.subcategory).map((p) => `${p.id}:${p.category}>${p.subcategory}`).sort();
  beforeAll(async () => {
    ({ db, stop } = await startTestDb());
    cat = new PgCatalogStore(db, "bp");
    await cat.ensureSeeded(seedCatalog());
    for (const [id, name, sub] of [["kopi", "Coffee", "Hot"], ["teh", "Milk Tea", "Hot"], ["barley", "Barley Water", "Cold"]] as const) expect((await cat.upsertProduct({ id, name, category: "Drinks", subcategory: sub })).ok).toBe(true);
  }, 120_000);
  afterAll(async () => { await stop?.(); });

  it("moves every item in it and carries its names; a name is kept per category", async () => {
    expect((await cat.renameSubcategory("Drinks", "Hot", "Hot drinks", { zh: "热饮", xx1: "bad", ms: " " })).ok).toBe(true);
    expect(await subs()).toEqual(["barley:Drinks>Cold", "kopi:Drinks>Hot drinks", "teh:Drinks>Hot drinks"]);
    expect((await cat.load()).categoryNames?.[subcategoryKey("Drinks", "Hot drinks")]).toEqual({ zh: "热饮" });
    expect((await cat.renameSubcategory("Rice", "Hot drinks", "x")).ok).toBe(false); // no such subcategory in that category
  });
  it("follows its category when the category is renamed", async () => {
    expect((await cat.renameCategory("Drinks", "Beverages")).ok).toBe(true);
    const c = await cat.load();
    expect(c.categoryNames?.[subcategoryKey("Beverages", "Hot drinks")]).toEqual({ zh: "热饮" });
    expect(c.categoryNames?.[subcategoryKey("Drinks", "Hot drinks")]).toBeUndefined();
  });
  it("merges into another subcategory, and a blank name puts its items straight under the category", async () => {
    expect((await cat.renameSubcategory("Beverages", "Cold", "Hot drinks")).ok).toBe(true);
    expect(await subs()).toEqual(["barley:Beverages>Hot drinks", "kopi:Beverages>Hot drinks", "teh:Beverages>Hot drinks"]);
    expect((await cat.renameSubcategory("Beverages", "Hot drinks", "")).ok).toBe(true);
    expect(await subs()).toEqual([]);
    expect(Object.keys((await cat.load()).categoryNames ?? {}).filter((k) => k.includes("›"))).toEqual([]);
  });
});
