import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createCanvas } from "@napi-rs/canvas";
import { PgCatalogStore } from "../src/catalog.js";
import { loadOutletMenu } from "../src/outletMenu.js";
import { applyRewardlyPlan, fitPhoto, planFromRewardly, type RewardlyMenu } from "../src/rewardly.js";
import { emptyCatalog } from "../src/tenants.js";
import { startTestDb } from "./pg.js";
import type { Db } from "../src/db/pool.js";

/**
 * Soi19's menu brought over from Rewardly (TengSern, 3 Dec 2026: "Recipe same, you can get from here"). The menus below are cut down
 * from what Rewardly's ordering page reads for Soi19's two outlets, in the same shape.
 */
const value = (name: string, price: number, max = 1, isActive = true) => ({ name: { en_US: name }, price: { dine_in: price, takeout: price }, max_quantity: max, isActive });
const wtm = (active: boolean) => ({ _id: "a1", name: { en_US: "Original WTM" }, description: { en_US: " " }, price: { dine_in: 7.5, takeout: 7.8 }, is_takeout: true, image: "img1",
  modifier_list: [
    { name: { en_US: "Add-On" }, type: "multiple", min_quantity: 0, max_quantity: 10, modifier_value_list: [value("Add Noodle", 1.5, 1), value("Add CharSiew", 2, 2), value("Add Fried Egg", 1.5, 2, active)] },
    { name: { en_US: "No" }, type: "multiple", min_quantity: 0, max_quantity: 10, modifier_value_list: [value("No Spring Onion", 0), value("No Lard", 0)] },
  ] });
const MBER: RewardlyMenu = { category_list: [
  { name: { en_US: "Thai Wonton Noodle" }, product_list: [wtm(false)] },
  { name: { en_US: "Rice." }, product_list: [{ _id: "a2", name: { en_US: "White Rice" }, price: { dine_in: 1.3, takeout: 1.5 } }] },
  { name: { en_US: "Sides Dishes." }, product_list: [{ _id: "a2", name: { en_US: "White Rice" }, price: { dine_in: 1.3, takeout: 1.5 } }] },
  { name: { en_US: "Handcrafted Beverages." }, product_list: [{ _id: "a3", name: { en_US: "Kopi O" }, price: { dine_in: 2.3, takeout: 2.3 } }] },
  { name: { en_US: "Canned Beverages" }, product_list: [{ _id: "a4", name: { en_US: "Sprite" }, price: { dine_in: 2.5, takeout: 2.5 }, is_takeout: false }] },
] };
const METRO: RewardlyMenu = { category_list: [
  { name: { en_US: "Thai Wonton Noodle" }, product_list: [{ ...wtm(true), _id: "b1" }] },
  { name: { en_US: "Rice" }, product_list: [{ _id: "b2", name: { en_US: "White Rice" }, price: { dine_in: 1.3, takeout: 1.5 } }] },
  { name: { en_US: "Beer" }, product_list: [{ _id: "b5", name: { en_US: "Heineken Silver" }, price: { dine_in: 7, takeout: 7 } }] },
] };

let db: Db; let stop: () => Promise<void>;
beforeAll(async () => { ({ db, stop } = await startTestDb()); }, 120_000);
afterAll(async () => { await stop?.(); });

describe("Soi19's menu from Rewardly", () => {
  it("one menu for both outlets: each item once, its takeaway price, its add-ons, and which outlet sells it", () => {
    const plan = planFromRewardly([{ outlet: "MBER", menu: MBER }, { outlet: "METRO", menu: METRO }], { products: [] });
    expect(plan.products.map((p) => `${p.category}/${p.name} ${p.dineCents}/${p.takeCents ?? "-"} @${p.outlets.join("+")}`)).toEqual([
      "Thai Wonton Noodle/Original WTM 750/780 @MBER+METRO", "Rice/White Rice 130/150 @MBER+METRO", "Handcrafted Beverages/Kopi O 230/230 @MBER",
      "Canned Beverages/Sprite 250/- @MBER", "Beer/Heineken Silver 700/700 @METRO",
    ]);
    const o = plan.products[0]!.options;
    // An add-on switched on at either outlet is offered; one that may be taken twice makes the group a "how many" group.
    expect(o.map((g) => `${g.name}:${g.kind}:${g.choices.map((c) => `${c.name}+${c.priceCents}`).join(",")}`)).toEqual(["Add-On:qty:Add Noodle+150,Add CharSiew+200,Add Fried Egg+150", "No:multi:No Spring Onion+0,No Lard+0"]);
    expect(o[0]).toMatchObject({ maxEach: 2, max: 10, required: false });
    // Each add-on keeps its own most, as on Rewardly: Add Noodle once, the others twice.
    expect(o[0]!.choices.map((c) => c.maxEach)).toEqual([1, undefined, undefined]);
    expect(plan.products[0]!.description).toBeUndefined(); // a blank description is no description
    expect(plan.notes).toEqual([
      "White Rice is under both Rice and Sides Dishes on Rewardly; an item here has one category, so it is under Rice.",
    ]);
  });

  it("the same menu at every outlet, except a category kept to some outlets (Soi19: beer at Metropolis only)", () => {
    const plan = planFromRewardly([{ outlet: "MBER", menu: MBER }, { outlet: "METROPOLIS", menu: METRO }], { products: [] }, { sameMenu: true, onlyAt: { Beer: ["METROPOLIS"], Wine: ["MBER"] } });
    expect(plan.products.map((p) => `${p.name}@${p.outlets.join("+")}`)).toEqual(["Original WTM@MBER+METROPOLIS", "White Rice@MBER+METROPOLIS", "Kopi O@MBER+METROPOLIS", "Sprite@MBER+METROPOLIS", "Heineken Silver@METROPOLIS"]);
    expect(plan.notes).toContain('There is no category "wine" on the menu, so no outlet rule was set for it.');
  });

  it("loads into the merchant: a Take away price list, the items, each outlet's switched-off items, and the photos; a second run changes nothing", async () => {
    const store = new PgCatalogStore(db, "soi19");
    await store.ensureSeeded(emptyCatalog());
    const plan = planFromRewardly([{ outlet: "MBER", menu: MBER }, { outlet: "METRO", menu: METRO }], await store.load());
    const png = createCanvas(4, 4).toBuffer("image/png");
    const said = await applyRewardlyPlan(db, "soi19", store, plan, { outletNames: { MBER: "MBER", METRO: "The Metropolis" }, getImage: async () => png });
    expect(said).toEqual([
      'made the price list "Take away" (items not sold for takeaway are hidden there)', 'the dining option "Take away" now uses the Take away prices',
      "5 items in 5 categories (5 new)", "1 item switched off at MBER, which does not sell it", "2 items switched off at METRO, which does not sell them", "1 photo",
    ]);
    const cat = await store.load();
    const take = cat.pricebooks.find((b) => b.name === "Take away")!;
    const id = (n: string) => cat.products.find((p) => p.name === n)!.id;
    expect([cat.pricebooks.find((b) => b.id === cat.defaultPricebookId)!.prices[id("Original WTM")], take.prices[id("Original WTM")], take.prices[id("Sprite")]]).toEqual([750, 780, undefined]);
    expect(cat.assignments).toContainEqual({ pricebookId: take.id, channelId: "take-away" });
    expect(Object.keys((await loadOutletMenu(db, "soi19", "METRO")).menu).sort()).toEqual([id("Kopi O"), id("Sprite")].sort());
    expect((await loadOutletMenu(db, "soi19", "MBER")).menu).toEqual({ [id("Heineken Silver")]: { off: true } });
    // Again: nothing new, nothing switched, the photo already there is kept.
    const again = await applyRewardlyPlan(db, "soi19", store, planFromRewardly([{ outlet: "MBER", menu: MBER }, { outlet: "METRO", menu: METRO }], await store.load()), { outletNames: { MBER: "MBER", METRO: "The Metropolis" }, getImage: async () => png });
    expect(again).toEqual(["5 items in 5 categories (0 new)"]);
  });

  it("a photo too large for the menu is made smaller, not left out", async () => {
    // Noise does not compress: a 700 px square of it is well over 300 KB as a PNG, like Soi19's largest photos.
    const c = createCanvas(700, 700); const g = c.getContext("2d");
    const px = g.createImageData(700, 700); const noise = randomBytes(px.data.length);
    for (let i = 0; i < px.data.length; i++) px.data[i] = i % 4 === 3 ? 255 : noise[i]!;
    g.putImageData(px, 0, 0);
    const big = c.toBuffer("image/png");
    expect(big.length).toBeGreaterThan(300 * 1024);
    const small = (await fitPhoto(big))!;
    expect(small.length).toBeLessThanOrEqual(300 * 1024);
    expect(small.subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff])); // a JPEG
    expect(await fitPhoto(Buffer.from("not a picture".repeat(40000)))).toBeNull();
  });
});
