import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { priceBuild, resolveOptions, validateBuilderSpec, validateOptions } from "@pos/core";
import { PgCatalogStore } from "../src/catalog.js";
import { seedCatalog } from "../src/catalogSeed.js";
import { addSampleBowl, addSampleSplit, removeSampleBowl, removeSampleSplit, SAMPLE_BOWL, SAMPLE_BOWL_ID, SAMPLE_BOWL_SPEC, SAMPLE_SPLIT } from "../src/sampleBowl.js";
import { startTestDb } from "./pg.js";
import type { Db } from "../src/db/pool.js";

describe("the sample build-your-own bowl", () => {
  let db: Db; let stop: () => Promise<void>;
  beforeAll(async () => { ({ db, stop } = await startTestDb()); await new PgCatalogStore(db, "bp").ensureSeeded(seedCatalog()); }, 120_000);
  afterAll(async () => { await stop?.(); });
  const pick = (groupId: string, optionId: string, qty?: number) => ({ groupId, optionId, ...(qty ? { qty } : {}) });

  it("has rules that hold together, and the handout's figures come out right", () => {
    expect(validateBuilderSpec(SAMPLE_BOWL_SPEC, "sample")).toEqual([]);
    const basics = [pick("base", "quinoa"), pick("dressing", "sesame")];
    const regular = priceBuild(SAMPLE_BOWL_SPEC, { variantId: "regular", picks: [...basics, pick("protein", "salmon"), pick("supp", "broccoli"), pick("supp", "brussels"), pick("supp", "carrots")] }, SAMPLE_BOWL.priceCents);
    expect(regular.ok && regular.unitCents).toBe(1650); // Salmon S$7.50 on a S$4.50 allowance = S$3.00 on a S$13.50 bowl
    const doubled = priceBuild(SAMPLE_BOWL_SPEC, { variantId: "regular", picks: [...basics, pick("protein", "salmon"), pick("supp", "broccoli", 2), pick("supp", "brussels"), pick("supp", "carrots")] }, SAMPLE_BOWL.priceCents);
    expect(doubled.ok && doubled.unitCents).toBe(1800);
    expect(priceBuild(SAMPLE_BOWL_SPEC, { variantId: "large", picks: [...basics, pick("protein", "salmon"), pick("supp", "broccoli"), pick("supp", "brussels"), pick("supp", "carrots")] }, SAMPLE_BOWL.priceCents).ok).toBe(false); // Large needs 2 proteins
    expect(priceBuild(SAMPLE_BOWL_SPEC, { variantId: "noprotein", picks: [...basics, pick("supp", "broccoli", 2), pick("supp", "brussels", 2), pick("supp", "carrots", 2)] }, SAMPLE_BOWL.priceCents).ok).toBe(true);
  });

  it("the sample pizza and cake for split modifiers hold together, are added and are removed", async () => {
    const [pizza, cake] = SAMPLE_SPLIT;
    expect(validateOptions("pizza", pizza!.options)).toEqual([]);
    expect(validateOptions("cake", cake!.options)).toEqual([]);
    const half = resolveOptions(pizza!.options, [{ groupId: "size", choiceId: "reg" }, { groupId: "top", choiceId: "pep", parts: [1] }]);
    expect(half.ok && half.extraCents).toBe(25); // Revel's example: a S$0.50 topping on half the pizza
    const small = resolveOptions(cake!.options, [{ groupId: "size", choiceId: "small" }, { groupId: "flav", choiceId: "choc", parts: [1, 2] }, { groupId: "flav", choiceId: "durian", parts: [3] }, { groupId: "flav", choiceId: "van", parts: [4] }]);
    expect(small.ok && small.extraCents).toBe(200 + 400);
    expect(resolveOptions(cake!.options, [{ groupId: "size", choiceId: "small" }, { groupId: "flav", choiceId: "choc", parts: [5] }])).toMatchObject({ ok: false, error: "bad_split" });
    expect(await addSampleSplit(db, "bp")).toEqual([]);
    const c = await new PgCatalogStore(db, "bp").load();
    expect(c.products.find((x) => x.id === "sample-cake")?.options?.find((g) => g.id === "flav")?.split).toEqual({ parts: 8 });
    expect(c.products.find((x) => x.id === "sample-cake")?.options?.[0]?.choices.map((x) => x.splitParts)).toEqual([4, 8]);
    expect(await removeSampleSplit(db, "bp")).toBe(2);
  });

  it("is added to the menu priced in every pricebook, added twice without harm, and removed again", async () => {
    const cat = new PgCatalogStore(db, "bp");
    const before = (await cat.load()).version;
    expect(await addSampleBowl(db, "bp")).toEqual([]);
    expect(await addSampleBowl(db, "bp")).toEqual([]);
    const c = await cat.load();
    expect(c.version).toBeGreaterThan(before);
    const p = c.products.find((x) => x.id === SAMPLE_BOWL_ID)!;
    expect(p.builder?.variants?.map((v) => v.name)).toEqual(["Regular", "Petite", "Large", "No Protein"]);
    const books = Number((await db.query("SELECT count(*) FROM pricebooks WHERE merchant_id='bp'")).rows[0].count);
    expect(Number((await db.query("SELECT count(*) FROM pricebook_prices WHERE merchant_id='bp' AND product_id=$1 AND price_cents=1350", [SAMPLE_BOWL_ID])).rows[0].count)).toBe(books);
    expect(await removeSampleBowl(db, "bp")).toBe(true);
    expect((await cat.load()).products.some((x) => x.id === SAMPLE_BOWL_ID)).toBe(false);
    expect(await removeSampleBowl(db, "bp")).toBe(false);
  });
});

describe("a fault already in the menu", () => {
  let db: Db; let stop: () => Promise<void>;
  beforeAll(async () => { ({ db, stop } = await startTestDb()); await new PgCatalogStore(db, "bp").ensureSeeded(seedCatalog()); }, 120_000);
  afterAll(async () => { await stop?.(); });

  it("does not stop other items being added, and is still refused when it is the thing being saved", async () => {
    // An item with three variant groups, as one saved before the two-variant rule (the demo's p129, 1 Dec 2026).
    const axis = (id: string) => ({ id, name: id, kind: "single", required: true, variant: true, choices: [{ id: `${id}1`, name: "One", priceCents: 0, default: true }, { id: `${id}2`, name: "Two", priceCents: 0 }] });
    await db.query("UPDATE products SET options=$2::jsonb WHERE merchant_id='bp' AND id=$1", ["kopi", JSON.stringify([axis("a"), axis("b"), axis("c")])]);
    const cat = new PgCatalogStore(db, "bp");
    expect(validateOptions("kopi", (await cat.load()).products.find((p) => p.id === "kopi")?.options)).toEqual(["kopi: a product has at most 2 variant axes"]);
    expect(await addSampleBowl(db, "bp")).toEqual([]);
    expect(await addSampleSplit(db, "bp")).toEqual([]);
    // A new fault is still refused.
    const bad = await cat.upsertProduct({ ...SAMPLE_SPLIT[0]!, id: "sample-bad", options: [axis("a"), axis("b"), axis("c")] as never });
    expect(bad).toMatchObject({ ok: false, problems: ["sample-bad: a product has at most 2 variant axes"] });
  });
});
