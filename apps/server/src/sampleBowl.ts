import type { BuilderGroup, BuilderSpec, OptionGroup } from "@pos/core";
import { PgCatalogStore } from "./catalog.js";
import type { Db } from "./db/pool.js";

/**
 * A build-your-own bowl to try the builder with, in the shape of the Daily Cut bowl the 20 Nov backend handout audited. Only the figures in that
 * handout are real (Regular S$13.50; protein allowance S$4.50, Salmon S$7.50; supplements S$1.50 each, allowed twice, allowance S$4.50; Petite
 * half-portion proteins with a S$2.25 allowance and 2 supplements; Large chooses 2 proteins with S$9.00; No Protein has 6 supplements with S$9.00).
 * Everything else here (the size price differences, the other choices and their prices, the Base and Dressing groups) is a placeholder, and the
 * item says so in its name and description. It is added and removed from the terminal only: `cli add-sample-bowl` / `cli remove-sample-bowl`.
 */
export const SAMPLE_BOWL_ID = "sample-bowl";
const base: BuilderGroup = { id: "base", name: "Base", minSelect: 1, maxSelect: 1, allowance: { mode: "count", value: 1 }, options: [
  { id: "brown-rice", name: "Brown Rice", priceCents: 0 }, { id: "quinoa", name: "Quinoa", priceCents: 0 }, { id: "greens", name: "Mixed Greens", priceCents: 0 },
] };
const proteins = (half: boolean): BuilderGroup["options"] => [
  { id: "salmon", name: "Salmon", priceCents: half ? 375 : 750 },
  { id: "chicken", name: "Grilled Chicken", priceCents: half ? 225 : 450 },
  { id: "tofu", name: "Tofu", priceCents: half ? 225 : 450 },
];
const supplements = (min: number, allowance: number): BuilderGroup => ({ id: "supp", name: "Supplements", minSelect: min, maxSelect: 8, allowance: { mode: "dollar", value: allowance }, options: [
  { id: "broccoli", name: "Charred Broccoli", priceCents: 150, maxQty: 2 },
  { id: "brussels", name: "Brussels Sprouts", priceCents: 150, maxQty: 2 },
  { id: "carrots", name: "Roasted Carrots", priceCents: 150, maxQty: 2 },
  { id: "corn", name: "Sweet Corn", priceCents: 150, maxQty: 2 },
  { id: "egg", name: "Soft Egg", priceCents: 200, maxQty: 2 },
  { id: "avocado", name: "Avocado", priceCents: 300, maxQty: 2 },
] });
const dressing: BuilderGroup = { id: "dressing", name: "Dressing", minSelect: 1, maxSelect: 1, allowance: { mode: "count", value: 1 }, options: [
  { id: "sesame", name: "Roasted Sesame", priceCents: 0 }, { id: "lemon", name: "Lemon Herb", priceCents: 0 }, { id: "none", name: "No Dressing", priceCents: 0 },
] };
export const SAMPLE_BOWL_SPEC: BuilderSpec = {
  variants: [
    { id: "regular", name: "Regular", priceDeltaCents: 0, groups: [base, { id: "protein", name: "Protein", minSelect: 1, maxSelect: 1, allowance: { mode: "dollar", value: 450 }, options: proteins(false) }, supplements(3, 450), dressing] },
    { id: "petite", name: "Petite", priceDeltaCents: -300, groups: [base, { id: "protein", name: "Protein", minSelect: 1, maxSelect: 1, allowance: { mode: "dollar", value: 225 }, options: proteins(true) }, supplements(2, 300), dressing] },
    { id: "large", name: "Large", priceDeltaCents: 450, groups: [base, { id: "protein", name: "Proteins", minSelect: 2, maxSelect: 2, allowance: { mode: "dollar", value: 900 }, options: proteins(false).map((o) => ({ ...o, maxQty: 2 })) }, supplements(3, 450), dressing] },
    { id: "noprotein", name: "No Protein", priceDeltaCents: 0, groups: [base, supplements(6, 900), dressing] },
  ],
};
export const SAMPLE_BOWL = { id: SAMPLE_BOWL_ID, name: "Build Your Own Bowl (sample)", category: "Sample", priceCents: 1350, description: "A sample to try the build-your-own screen. Sizes, choices and prices are placeholders, not a real menu.", builder: SAMPLE_BOWL_SPEC };

const bump = (db: Db, merchantId: string) => db.query("UPDATE catalog_meta SET version = version + 1 WHERE merchant_id=$1", [merchantId]);

/** Adds (or refreshes) the sample bowl, priced the same in every pricebook so it can be sold in every dining option. Returns problems, if any. */
export async function addSampleBowl(db: Db, merchantId: string): Promise<string[]> {
  const r = await new PgCatalogStore(db, merchantId).upsertProduct(SAMPLE_BOWL);
  if (!r.ok) return r.problems;
  await db.query(
    `INSERT INTO pricebook_prices (merchant_id,pricebook_id,product_id,price_cents) SELECT merchant_id, id, $2, $3 FROM pricebooks WHERE merchant_id=$1
     ON CONFLICT (merchant_id,pricebook_id,product_id) DO UPDATE SET price_cents=EXCLUDED.price_cents`, [merchantId, SAMPLE_BOWL_ID, SAMPLE_BOWL.priceCents]);
  await bump(db, merchantId);
  return [];
}

/** Takes the sample bowl off the menu. Orders that already carry it keep their own frozen copy of what was built. */
export async function removeSampleBowl(db: Db, merchantId: string): Promise<boolean> {
  await db.query("DELETE FROM pricebook_prices WHERE merchant_id=$1 AND product_id=$2", [merchantId, SAMPLE_BOWL_ID]);
  const r = await db.query("DELETE FROM products WHERE merchant_id=$1 AND id=$2", [merchantId, SAMPLE_BOWL_ID]);
  await bump(db, merchantId);
  return !!r.rowCount;
}

/**
 * Two items to try split modifiers with (1 Dec 2026: Revel's Split Modifiers, taken past halves). Every name and price here is a placeholder.
 *  - a pizza the way Revel builds one with modifiers: a size, then toppings that go on the whole pizza or on a half (its own example: a S$0.50
 *    topping on half rings S$0.25);
 *  - a cake cut into slices where each slice takes one flavour: 4 slices for the small one, 8 for the large. A flavour's price is what it adds
 *    for a whole cake; on some of the slices it adds that share.
 */
const pizzaOptions: OptionGroup[] = [
  { id: "size", name: "Size", kind: "single", required: true, variant: true, choices: [{ id: "reg", name: "Regular 10 inch", priceCents: 0, default: true }, { id: "large", name: "Large 13 inch", priceCents: 600 }] },
  { id: "top", name: "Toppings", kind: "multi", required: false, split: { parts: 2 }, choices: [
    { id: "pep", name: "Pepperoni", priceCents: 50 }, { id: "mush", name: "Mushroom", priceCents: 50 }, { id: "ham", name: "Ham", priceCents: 150 },
    { id: "pine", name: "Pineapple", priceCents: 100 }, { id: "olive", name: "Olives", priceCents: 100 }, { id: "cheese", name: "Extra Cheese", priceCents: 200 },
  ] },
];
const cakeOptions: OptionGroup[] = [
  { id: "size", name: "Size", kind: "single", required: true, variant: true, choices: [{ id: "small", name: "6 inch · 4 slices", priceCents: 0, splitParts: 4, default: true }, { id: "large", name: "9 inch · 8 slices", priceCents: 2400, splitParts: 8 }] },
  { id: "flav", name: "Flavour", kind: "single", required: true, split: { parts: 8 }, choices: [
    { id: "van", name: "Vanilla", priceCents: 0, default: true }, { id: "choc", name: "Chocolate", priceCents: 400 }, { id: "pandan", name: "Pandan", priceCents: 400 },
    { id: "straw", name: "Strawberry", priceCents: 800 }, { id: "durian", name: "Durian", priceCents: 1600 }, { id: "matcha", name: "Matcha", priceCents: 800 },
  ] },
];
export const SAMPLE_SPLIT = [
  { id: "sample-pizza", name: "Pizza (sample)", category: "Sample", priceCents: 1800, description: "A sample to try split modifiers: toppings on the whole pizza or on a half. Names and prices are placeholders.", options: pizzaOptions },
  { id: "sample-cake", name: "Mixed Cake (sample)", category: "Sample", priceCents: 4000, description: "A sample to try split modifiers: each slice takes one flavour. Names and prices are placeholders.", options: cakeOptions },
];

export async function addSampleSplit(db: Db, merchantId: string): Promise<string[]> {
  const store = new PgCatalogStore(db, merchantId);
  for (const p of SAMPLE_SPLIT) {
    const r = await store.upsertProduct(p);
    if (!r.ok) return r.problems;
    await db.query(
      `INSERT INTO pricebook_prices (merchant_id,pricebook_id,product_id,price_cents) SELECT merchant_id, id, $2, $3 FROM pricebooks WHERE merchant_id=$1
       ON CONFLICT (merchant_id,pricebook_id,product_id) DO UPDATE SET price_cents=EXCLUDED.price_cents`, [merchantId, p.id, p.priceCents]);
  }
  await bump(db, merchantId);
  return [];
}
export async function removeSampleSplit(db: Db, merchantId: string): Promise<number> {
  let n = 0;
  for (const p of SAMPLE_SPLIT) {
    await db.query("DELETE FROM pricebook_prices WHERE merchant_id=$1 AND product_id=$2", [merchantId, p.id]);
    n += (await db.query("DELETE FROM products WHERE merchant_id=$1 AND id=$2", [merchantId, p.id])).rowCount ?? 0;
  }
  await bump(db, merchantId);
  return n;
}
