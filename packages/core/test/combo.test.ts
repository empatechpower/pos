import { describe, expect, it } from "vitest";
import { upsellOffers, menuFor, optionPriceKey, consumptionPlan, productMix, variantMix, optionLines, shownGroups, withPartDefaults, comboAllocation, comboPartsMix, comboSaving, defaultSelection, isCombo, resolveOptions, splitComboLine, validateCatalog, withComboAvailability, type Catalog, type OptionGroup, type OrderState } from "../src/index.js";

const slot = (id: string, name: string, choices: Array<[string, string, number, boolean?]>): OptionGroup => ({
  id, name, kind: "single", required: true,
  choices: choices.map(([pid, n, extra, d]) => ({ id: pid, name: n, priceCents: extra, productId: pid, ...(d ? { default: true } : {}) })),
});
// A $5 chicken burger combo: burger fixed, fries by default (other sides cost more), coke by default.
const combo: OptionGroup[] = [
  slot("main", "Main", [["chicken-burger", "Chicken Burger", 0, true]]),
  slot("side", "Side", [["fries", "Fries", 0, true], ["nuggets", "Nuggets", 150]]),
  slot("drink", "Drink", [["coke", "Coke", 0, true], ["sprite", "Sprite", 0], ["latte", "Latte", 200]]),
];
const cat = (): Catalog => ({
  version: 1, defaultPricebookId: "std",
  products: [
    { id: "chicken-burger", name: "Chicken Burger", category: "Burgers" },
    { id: "fries", name: "Fries", category: "Sides" }, { id: "nuggets", name: "Nuggets", category: "Sides" },
    { id: "coke", name: "Coke", category: "Drinks" }, { id: "sprite", name: "Sprite", category: "Drinks" }, { id: "latte", name: "Latte", category: "Drinks" },
    { id: "cb-combo", name: "Chicken Burger Combo", category: "Combos", options: combo },
  ],
  pricebooks: [{ id: "std", name: "Standard", missing: "hide", prices: { "chicken-burger": 450, fries: 250, nuggets: 400, coke: 220, sprite: 220, latte: 400, "cb-combo": 500 } }],
  channels: [], assignments: [],
});

describe("combos", () => {
  it("is a combo when its choices stand for menu items", () => {
    expect(isCombo(combo)).toBe(true);
    expect(isCombo([{ id: "t", name: "Temp", kind: "single", required: true, choices: [{ id: "h", name: "Hot", priceCents: 0 }] }])).toBe(false);
  });

  it("starts from the default of every slot, and a fixed part needs no choosing", () => {
    const r = resolveOptions(combo, defaultSelection(combo));
    expect(r).toMatchObject({ ok: true, extraCents: 0 });
    expect(r.ok && r.options.map((o) => o.name)).toEqual(["Chicken Burger", "Fries", "Coke"]);
    expect(r.ok && r.options.map((o) => o.productId)).toEqual(["chicken-burger", "fries", "coke"]);
  });

  it("charges the top-up for a swapped side and drink", () => {
    const r = resolveOptions(combo, [{ groupId: "main", choiceId: "chicken-burger" }, { groupId: "side", choiceId: "nuggets" }, { groupId: "drink", choiceId: "latte" }]);
    expect(r).toMatchObject({ ok: true, extraCents: 350 });
  });

  it("works out the saving against buying the default parts alone", () => {
    const price = (id: string) => cat().pricebooks[0]!.prices[id] ?? null;
    expect(comboSaving(500, combo, price)).toBe(450 + 250 + 220 - 500); // 420
    expect(comboSaving(500, combo, () => null)).toBe(0); // unknown part price: no claim
    expect(comboSaving(2000, combo, price)).toBe(0); // never negative
  });

  it("a choice follows its item: switching Sprite off marks the choice sold out, but only when serving", () => {
    const c = cat();
    c.products.find((p) => p.id === "sprite")!.soldOut = true;
    expect(validateCatalog(c)).toEqual([]); // validation is not tripped by it
    const served = withComboAvailability(c).products.find((p) => p.id === "cb-combo")!.options!.find((g) => g.id === "drink")!;
    expect(served.choices.find((x) => x.id === "sprite")!.soldOut).toBe(true);
    expect(served.choices.find((x) => x.id === "coke")!.soldOut).toBeUndefined();
    expect(c.products.find((p) => p.id === "cb-combo")!.options![2]!.choices[1]!.soldOut).toBeUndefined(); // the stored catalog is not changed
    // A catalog with no combo comes back as is.
    const plain = { ...cat(), products: cat().products.filter((p) => p.id !== "cb-combo") };
    expect(withComboAvailability(plain)).toBe(plain);
  });

  it("refuses a combo that points at nothing, itself, or another combo", () => {
    const point = (productId: string, id = "cb-combo") => {
      const c = cat();
      c.products.push({ id: "cb2", name: "Another", category: "Combos", options: [slot("x", "X", [["coke", "Coke", 0, true]])] });
      c.products.find((p) => p.id === id)!.options = [slot("x", "X", [[productId, "Part", 0, true]])];
      return validateCatalog(c).join();
    };
    expect(point("ghost")).toMatch(/does not exist/);
    expect(point("cb-combo")).toMatch(/cannot contain itself/);
    expect(point("cb2")).toMatch(/cannot contain another combo/);
    expect(point("coke")).toBe("");
  });

  it("splits into one line per part, each with its own item, keeping extras with the first part", () => {
    const r = resolveOptions([...combo, { id: "ice", name: "Ice", kind: "single", required: false, choices: [{ id: "none", name: "No ice", priceCents: 0 }] }], [
      { groupId: "main", choiceId: "chicken-burger" }, { groupId: "side", choiceId: "nuggets" }, { groupId: "drink", choiceId: "coke" }, { groupId: "ice", choiceId: "none" },
    ]);
    if (!r.ok) throw new Error("should resolve");
    const line = { lineId: "L1", productId: "cb-combo", name: "Chicken Burger Combo", qty: 2, unitCents: 650, options: r.options };
    const parts = splitComboLine(line);
    expect(parts.map((p) => [p.lineId, p.productId, p.name, p.qty])).toEqual([["L1#0", "chicken-burger", "Chicken Burger", 2], ["L1#1", "nuggets", "Nuggets", 2], ["L1#2", "coke", "Coke", 2]]);
    expect(parts[0]!.options!.map((o) => o.name)).toEqual(["Chicken Burger Combo", "No ice"]);
    expect(parts[1]!.options!.map((o) => o.name)).toEqual(["Chicken Burger Combo"]);
    const plain = { lineId: "L2", productId: "coke", name: "Coke", qty: 1, unitCents: 220 };
    expect(splitComboLine(plain)).toEqual([plain]);
  });
  // 14 Nov handout 1.5: the charged total is allocated back to the parts, pro-rata by what each sells for alone, by largest remainder.
  describe("sharing what was charged back to the parts", () => {
    const alone = (id: string) => cat().pricebooks[0]!.prices[id] ?? null;
    const lineOf = (side: string, drink: string, qty = 1) => {
      const r = resolveOptions(combo, [{ groupId: "main", choiceId: "chicken-burger" }, { groupId: "side", choiceId: side }, { groupId: "drink", choiceId: drink }]);
      if (!r.ok) throw new Error("should resolve");
      return { lineId: "L1", productId: "cb-combo", name: "Chicken Burger Combo", qty, unitCents: 500 + r.extraCents, options: r.options };
    };

    it("the shares add up exactly to what was charged, in proportion to each part's own price", () => {
      const parts = comboAllocation(lineOf("fries", "coke"), alone); // $5.00 for parts worth $4.50 + $2.50 + $2.20 = $9.20
      expect(parts.map((p) => [p.productId, p.cents])).toEqual([["chicken-burger", 245], ["fries", 136], ["coke", 119]]);
      expect(parts.reduce((n, p) => n + p.cents, 0)).toBe(500);
    });

    it("an upgrade and the quantity are in the shares too", () => {
      const parts = comboAllocation(lineOf("nuggets", "latte", 3), alone); // 3 x $8.50
      expect(parts.reduce((n, p) => n + p.cents, 0)).toBe(2550);
      expect(parts.map((p) => p.qty)).toEqual([3, 3, 3]);
    });

    it("parts with no price of their own share equally, and a plain item has no parts", () => {
      const parts = comboAllocation(lineOf("fries", "coke"), () => null);
      expect(parts.map((p) => p.cents)).toEqual([167, 167, 166]);
      expect(comboAllocation({ qty: 1, unitCents: 220 }, alone)).toEqual([]);
    });

    it("the report lists each part once with its total, and leaves out cancelled orders", () => {
      const order = (id: string, stage: string, lines: unknown[]) => ({ orderId: id, stage, openedAt: Date.UTC(2026, 10, 14, 4), fulfilment: "takeaway", lines } as unknown as OrderState);
      const rows = comboPartsMix([
        order("a", "completed", [lineOf("fries", "coke"), { lineId: "L9", productId: "coke", name: "Coke", qty: 1, unitCents: 220 }]),
        order("b", "completed", [lineOf("fries", "sprite", 2)]),
        order("c", "cancelled", [lineOf("fries", "coke")]),
      ], (id) => cat().products.find((p) => p.id === id)?.category ?? "", alone);
      expect(rows.find((r) => r.productId === "chicken-burger")).toMatchObject({ name: "Chicken Burger", category: "Burgers", qty: 3 });
      expect(rows.find((r) => r.productId === "coke")).toMatchObject({ qty: 1, cents: 119 }); // the Coke sold alone is not a combo part
      expect(rows.reduce((n, r) => n + r.cents, 0)).toBe(1500);
    });
  });
  // 14 Nov handout 1.5, the worked example: Burger Meal S$12; the default Beef Burger, Salad instead of Fries (+0), a Large Iced Tea
  // (+S$1), and Extra Cheese on the burger (+S$1.50). Total S$14.50; the parts' own prices are never added.
  describe("the handout's Burger Meal: sets with their own figure, and a part with options of its own", () => {
    const set = (id: string, name: string, allocCents: number | undefined, choices: Array<[string, string, number, boolean?]>): OptionGroup => ({ ...slot(id, name, choices), ...(allocCents === undefined ? {} : { allocCents }) });
    const meal = (alloc: [number?, number?, number?] = [700, 300, 200]): Catalog => ({
      version: 1, defaultPricebookId: "std",
      products: [
        { id: "beef", name: "Beef Burger", category: "Burgers", options: [
          { id: "addons", name: "Add-ons", kind: "multi", required: false, choices: [{ id: "cheese", name: "Extra Cheese", priceCents: 150 }, { id: "bacon", name: "Bacon", priceCents: 200 }] },
          { id: "done", name: "Doneness", kind: "single", required: true, choices: [{ id: "med", name: "Medium", priceCents: 0, default: true }, { id: "well", name: "Well done", priceCents: 0 }] },
        ] },
        { id: "chicken", name: "Chicken Burger", category: "Burgers" },
        { id: "fries", name: "Fries", category: "Sides" }, { id: "salad", name: "Salad", category: "Sides" },
        { id: "coke", name: "Coke", category: "Drinks" }, { id: "tea", name: "Large Iced Tea", category: "Drinks" },
        { id: "meal", name: "Burger Meal", category: "Combos", options: [
          set("main", "Main", alloc[0], [["beef", "Beef Burger", 0, true], ["chicken", "Chicken Burger", 100]]),
          set("side", "Side", alloc[1], [["fries", "Fries", 0, true], ["salad", "Salad", 0]]),
          set("drink", "Drink", alloc[2], [["coke", "Coke", 0, true], ["tea", "Large Iced Tea", 100]]),
        ] },
      ],
      pricebooks: [{ id: "std", name: "Standard", missing: "hide", prices: { beef: 900, chicken: 950, fries: 300, salad: 350, coke: 250, tea: 350, meal: 1200 } }],
      channels: [], assignments: [],
    });
    const served = (c = meal()) => menuFor(c, { outletId: "EV", channelId: "" }).find((m) => m.id === "meal")!;
    const order = [{ groupId: "main", choiceId: "beef" }, { groupId: "side", choiceId: "salad" }, { groupId: "drink", choiceId: "tea" }, { groupId: "main>beef>addons", choiceId: "cheese" }, { groupId: "main>beef>done", choiceId: "med" }];

    it("the menu carries each part's own price and its own options, and saves neither", () => {
      const m = served();
      const beef = m.options![0]!.choices[0]!;
      expect(beef.aloneCents).toBe(900);
      expect(beef.partOptions!.map((g) => g.name)).toEqual(["Add-ons", "Doneness"]);
      expect(m.options![0]!.choices[1]!.partOptions).toBeUndefined();
      expect(validateCatalog(meal())).toEqual([]);
    });

    it("starts with the burger's must-answer choice already made, and shows its groups only while the burger is chosen", () => {
      const m = served();
      const start = defaultSelection(m.options);
      expect(start).toContainEqual({ groupId: "main>beef>done", choiceId: "med" });
      expect(shownGroups(m.options, start).map((g) => g.name)).toEqual(["Main", "Beef Burger: Add-ons", "Beef Burger: Doneness", "Side", "Drink"]);
      const swapped = [...start.filter((x) => x.groupId !== "main"), { groupId: "main", choiceId: "chicken" }];
      expect(shownGroups(m.options, swapped).map((g) => g.name)).toEqual(["Main", "Side", "Drink"]);
      expect(resolveOptions(m.options, swapped).ok).toBe(true); // what was chosen for the burger is passed over, not an error
      expect(withPartDefaults(m.options, [{ groupId: "main", choiceId: "beef" }])).toContainEqual({ groupId: "main>beef>done", choiceId: "med" });
    });

    it("charges S$14.50: the meal, the drink's upgrade and the burger's cheese", () => {
      const r = resolveOptions(served().options, order);
      if (!r.ok) throw new Error("should resolve");
      expect(1200 + r.extraCents).toBe(1450);
      expect(r.options.map((o) => [o.group, o.name])).toEqual([["Main", "Beef Burger"], ["Beef Burger: Add-ons", "Extra Cheese"], ["Beef Burger: Doneness", "Medium"], ["Side", "Salad"], ["Drink", "Large Iced Tea"]]);
      expect(r.options[0]).toMatchObject({ productId: "beef", aloneCents: 900, setCents: 700 });
      expect(r.options[1]).toMatchObject({ partOf: "beef" });
      expect(r.options[1]!.productId).toBeUndefined();
    });

    it("a part's own must-answer group has to be answered, and its limits hold", () => {
      const m = served();
      expect(resolveOptions(m.options, order.filter((x) => x.groupId !== "main>beef>done"))).toMatchObject({ ok: false, error: "missing_required", groupId: "main>beef>done" });
      expect(resolveOptions(m.options, [...order, { groupId: "main>beef>addons", choiceId: "nope" }])).toMatchObject({ ok: false, error: "unknown_option" });
    });

    it("each set first gets its own figure, and the difference is spread by the parts' own prices, to the cent", () => {
      const r = resolveOptions(served().options, order);
      if (!r.ok) throw new Error("should resolve");
      const line = { qty: 1, unitCents: 1450, options: r.options };
      // Sets: 700 + 300 + 200 = 1200. The S$2.50 over that is spread by 900 : 350 : 350.
      const parts = comboAllocation(line);
      expect(parts.map((p) => [p.name, p.cents])).toEqual([["Beef Burger", 840], ["Salad", 355], ["Large Iced Tea", 255]]);
      expect(parts.reduce((n, p) => n + p.cents, 0)).toBe(1450);
      // The figures are the ones kept at the sale: a later price change does not move them.
      expect(comboAllocation(line, () => 1)).toEqual(parts);
      expect(comboAllocation({ ...line, qty: 2 }).reduce((n, p) => n + p.cents, 0)).toBe(2900);
    });

    it("with no figures the price is shared by the parts' own prices; figures above the price fall back to that too", () => {
      const share = (c: Catalog) => { const r = resolveOptions(served(c).options, order); if (!r.ok) throw new Error("should resolve"); return comboAllocation({ qty: 1, unitCents: 1450, options: r.options }).map((p) => p.cents); };
      expect(share(meal([undefined, undefined, undefined]))).toEqual([816, 317, 317]);
      const high = share(meal([5000, 300, 200]));
      expect(high.reduce((n, x) => n + x, 0)).toBe(1450);
      expect(high.every((x) => x >= 0)).toBe(true);
    });

    it("the kitchen gets the burger's own choices with the burger", () => {
      const r = resolveOptions(served().options, order);
      if (!r.ok) throw new Error("should resolve");
      const parts = splitComboLine({ lineId: "L1", productId: "meal", name: "Burger Meal", qty: 1, unitCents: 1450, options: r.options });
      expect(parts.map((p) => p.name)).toEqual(["Beef Burger", "Salad", "Large Iced Tea"]);
      expect(parts[0]!.options!.map((o) => [o.group, o.name])).toEqual([["Combo", "Burger Meal"], ["Add-ons", "Extra Cheese"], ["Doneness", "Medium"]]);
      expect(parts[1]!.options!.map((o) => o.name)).toEqual(["Burger Meal"]);
      expect(optionLines(parts[0]!.options)).toEqual(["Burger Meal", "Extra Cheese", "Medium"]);
      // On the receipt, where the meal is one line, a part's own choice says which part it is for.
      expect(optionLines(r.options)).toEqual(["Beef Burger", "Extra Cheese (Beef Burger)", "Medium (Beef Burger)", "Salad", "Large Iced Tea"]);
    });

    it("refuses a set figure that is not an amount, one on a group that is not a set, and an id with the separator in it", () => {
      const bad = meal();
      bad.products.find((p) => p.id === "meal")!.options![0]!.allocCents = -1;
      bad.products.find((p) => p.id === "beef")!.options![0]!.allocCents = 100;
      bad.products.find((p) => p.id === "beef")!.options![1]!.id = "a>b";
      const problems = validateCatalog(bad).join(" | ");
      expect(problems).toContain("the set's allocation must be an amount");
      expect(problems).toContain("only a set of a combo");
      expect(problems).toContain('an id cannot contain ">"');
    });
  });
  // 14 Nov handout 1.6: variant prices, modifier prices and combo upcharges are resolved through the price list, like the item's price.
  describe("an option's price follows the price list", () => {
    const shop = (): Catalog => ({
      version: 1, defaultPricebookId: "std",
      products: [
        { id: "kopi", name: "Coffee", category: "Drinks", options: [{ id: "temp", name: "Hot or iced", kind: "single", required: true, variant: true, choices: [{ id: "hot", name: "Hot", priceCents: 0, default: true }, { id: "iced", name: "Iced", priceCents: 80 }] }] },
        { id: "toast", name: "Toast", category: "Food" },
        { id: "set", name: "Set", category: "Combos", options: [
          { id: "main", name: "Main", kind: "single", required: true, choices: [{ id: "toast", name: "Toast", priceCents: 0, productId: "toast", default: true }] },
          { id: "drink", name: "Drink", kind: "single", required: true, choices: [{ id: "kopi", name: "Coffee", priceCents: 50, productId: "kopi", default: true }] },
        ] },
      ],
      pricebooks: [
        { id: "std", name: "Dine in", missing: "hide", prices: { kopi: 220, toast: 250, set: 400 } },
        { id: "grab", name: "Grab", missing: "hide", prices: { kopi: 260, toast: 300, set: 480 }, optionPrices: { [optionPriceKey("kopi", "temp", "iced")]: 100, [optionPriceKey("set", "drink", "kopi")]: 70, [optionPriceKey("kopi", "temp", "gone")]: 999 } },
      ],
      channels: [{ id: "dine", name: "Dine in", kind: "dine_in", serviceCharge: false, active: true }, { id: "grab", name: "Grab", kind: "delivery", serviceCharge: false, active: true }],
      assignments: [{ pricebookId: "grab", channelId: "grab" }],
    });
    const on = (channelId: string, id: string) => menuFor(shop(), { outletId: "EV", channelId }).find((m) => m.id === id)!;
    const iced = [{ groupId: "temp", choiceId: "iced" }];

    it("Iced costs 80c more eaten in and S$1 more on Grab; an option with no price of its own there keeps the item's", () => {
      const a = resolveOptions(on("dine", "kopi").options, iced), b = resolveOptions(on("grab", "kopi").options, iced);
      expect(a.ok && a.extraCents).toBe(80);
      expect(b.ok && b.extraCents).toBe(100);
      const hot = resolveOptions(on("grab", "kopi").options, [{ groupId: "temp", choiceId: "hot" }]);
      expect(hot.ok && hot.extraCents).toBe(0);
      expect(validateCatalog(shop())).toEqual([]);
    });

    it("a combo's upcharge, and the options of a part inside it, follow the same list", () => {
      const pick = [{ groupId: "main", choiceId: "toast" }, { groupId: "drink", choiceId: "kopi" }, { groupId: "drink>kopi>temp", choiceId: "iced" }];
      const a = resolveOptions(on("dine", "set").options, pick), b = resolveOptions(on("grab", "set").options, pick);
      expect(a.ok && a.extraCents).toBe(50 + 80);
      expect(b.ok && b.extraCents).toBe(70 + 100);
    });

    it("refuses an option price that is not an amount", () => {
      const bad = shop();
      bad.pricebooks[1]!.optionPrices![optionPriceKey("kopi", "temp", "iced")] = -1;
      expect(validateCatalog(bad).join(" ")).toContain("invalid option price");
    });
  });
  // 14 Nov handout 1.2 and 1.3: a variant has its own cost and stock (Large uses more of the same ingredients), each modifier option has
  // its own cost, an option touches stock only when mapped to an ingredient, and reports break an item down by variant.
  describe("a choice's own cost and stock, and sales by variant", () => {
    const soup: Catalog = {
      version: 1, defaultPricebookId: "std",
      products: [{ id: "soup", name: "Soup", category: "Food", stock: { basis: "recipe", recipe: [{ itemId: "broth", qty: 200 }, { itemId: "onion", qty: 10 }] }, options: [
        { id: "size", name: "Size", kind: "single", required: true, variant: true, choices: [{ id: "s", name: "Small", priceCents: 0, default: true }, { id: "m", name: "Medium", priceCents: 200, costCents: 60, uses: [{ itemId: "broth", qty: 100 }] }] },
        { id: "extra", name: "Extras", kind: "multi", required: false, choices: [{ id: "egg", name: "Egg", priceCents: 100, costCents: 30, uses: [{ itemId: "egg", qty: 1 }] }, { id: "noonion", name: "Onion", priceCents: 0, prefix: "no", uses: [{ itemId: "onion", qty: -25 }] }, { id: "spicy", name: "Spicy", priceCents: 0 }] },
      ] }],
      pricebooks: [{ id: "std", name: "Standard", missing: "hide", prices: { soup: 400 } }], channels: [], assignments: [],
    };
    const sold = (sel: Array<[string, string]>, qty = 1) => {
      const r = resolveOptions(soup.products[0]!.options, sel.map(([groupId, choiceId]) => ({ groupId, choiceId })));
      if (!r.ok) throw new Error("should resolve");
      return { lineId: `L${qty}${sel.length}`, productId: "soup", name: "Soup", qty, unitCents: 400 + r.extraCents, options: r.options };
    };

    it("a larger size and a mapped add-on use their own stock; a No leaves its ingredient out, never below nothing", () => {
      const use = (l: ReturnType<typeof sold>) => Object.fromEntries(consumptionPlan(soup, l).map((u) => [u.itemId, u.qty]));
      expect(use(sold([["size", "s"]]))).toEqual({ broth: 200, onion: 10 });
      expect(use(sold([["size", "m"], ["extra", "egg"]], 2))).toEqual({ broth: 600, onion: 20, egg: 2 });
      expect(use(sold([["size", "s"], ["extra", "noonion"], ["extra", "spicy"]]))).toEqual({ broth: 200 }); // -25 against 10: nothing used, nothing given back
      expect(validateCatalog(soup)).toEqual([]);
    });

    it("profit counts the cost of the size and the add-ons chosen; the report breaks the item down by variant", () => {
      const order = (id: string, lines: unknown[]) => ({ orderId: id, stage: "completed", openedAt: Date.UTC(2026, 10, 14, 4), fulfilment: "takeaway", lines } as unknown as OrderState);
      const orders = [order("a", [sold([["size", "s"]], 3)]), order("b", [sold([["size", "m"], ["extra", "egg"]], 2)])];
      const row = productMix(orders, () => "Food", {}, () => 150)[0]!;
      expect(row).toMatchObject({ name: "Soup", qty: 5 }); // rolls up to the item
      expect(row.costCents).toBe(3 * 150 + 2 * (150 + 60 + 30));
      expect(variantMix(orders, "Soup")).toEqual([{ variant: "Small", qty: 3, cents: 1200 }, { variant: "Medium", qty: 2, cents: 1400 }]);
    });

    it("refuses a cost that is not an amount and a stock use of nothing", () => {
      const bad = structuredClone(soup);
      bad.products[0]!.options![0]!.choices[1]!.costCents = -1;
      bad.products[0]!.options![1]!.choices[0]!.uses = [{ itemId: "egg", qty: 0 }];
      const problems = validateCatalog(bad).join(" | ");
      expect(problems).toContain("the cost must be an amount");
      expect(problems).toContain("each stock use needs a stock item");
    });
  });
});

describe("combo allocation: a set whose parts have no price of their own (kickoff specification C3.15)", () => {
  it("splits that set's allocation equally between its parts, and still adds up exactly", () => {
    const line = { qty: 1, unitCents: 1000, options: [
      { group: "Main", name: "Burger", qty: 1, priceCents: 0, productId: "burger", aloneCents: 900, setCents: 700 },
      { group: "Sides", name: "Sauce", qty: 1, priceCents: 0, productId: "sauce", aloneCents: 0, setCents: 301 },
      { group: "Sides", name: "Dip", qty: 1, priceCents: 0, productId: "dip", aloneCents: 0, setCents: 301 },
    ] };
    // Main 700, Sides 301 split 151 / 150 (the earlier part wins the odd cent); the 1 cent short of 1000 goes by standalone price, to the burger.
    expect(comboAllocation(line).map((p) => p.cents)).toEqual([699, 151, 150]);
  });
});

describe("upsell combos: Make it a meal? (kickoff specification C3.17)", () => {
  const shop = (over: Partial<OptionGroup> = {}): Catalog => ({
    version: 1, defaultPricebookId: "std",
    products: [
      { id: "beef", name: "Beef Burger", category: "Burgers" }, { id: "chicken", name: "Chicken Burger", category: "Burgers", options: [{ id: "x", name: "Extras", kind: "multi", required: false, choices: [{ id: "ch", name: "Cheese", priceCents: 100 }] }] },
      { id: "fries", name: "Fries", category: "Sides" }, { id: "coke", name: "Coke", category: "Drinks" },
      { id: "meal", name: "Burger Meal", category: "Combos", options: [
        { id: "main", name: "Main", kind: "single", required: true, upsell: true, choices: [{ id: "b", name: "Beef Burger", priceCents: 0, productId: "beef", default: true }, { id: "c", name: "Chicken Burger", priceCents: 50, productId: "chicken" }], ...over },
        { id: "side", name: "Side", kind: "single", required: true, choices: [{ id: "f", name: "Fries", priceCents: 0, productId: "fries" }] },
        { id: "drink", name: "Drink", kind: "single", required: true, choices: [{ id: "k", name: "Coke", priceCents: 0, productId: "coke" }] },
      ] },
    ],
    pricebooks: [{ id: "std", name: "Standard", missing: "hide", prices: { beef: 900, chicken: 950, fries: 300, coke: 250, meal: 1300 } }],
    channels: [], assignments: [],
  });
  const menu = (c = shop()) => menuFor(withComboAvailability(c), { outletId: "EV", channelId: "" });
  const item = (id: string, c = shop()) => menu(c).find((m) => m.id === id)!;

  it("offers the meal for an item in the marked set, with the item already chosen and the price on top", () => {
    const [o, ...rest] = upsellOffers(menu(), item("beef"));
    expect(rest).toEqual([]);
    expect(o!.combo.id).toBe("meal");
    expect(o!.extraCents).toBe(400); // 13.00 for the meal, 9.00 for the burger alone
    expect(o!.selection).toEqual(expect.arrayContaining([{ groupId: "main", choiceId: "b" }, { groupId: "side", choiceId: "f" }, { groupId: "drink", choiceId: "k" }]));
  });

  it("chooses the item that was tapped, not the set's usual one, and counts its upcharge", () => {
    const [o] = upsellOffers(menu(), item("chicken"));
    expect(o!.selection).toContainEqual({ groupId: "main", choiceId: "c" });
    expect(o!.selection).not.toContainEqual({ groupId: "main", choiceId: "b" });
    expect(o!.extraCents).toBe(1300 + 50 - 950);
    expect(resolveOptions(o!.combo.options, o!.selection).ok).toBe(true);
  });

  it("offers nothing for an item in a set that is not marked, or for the combo itself", () => {
    expect(upsellOffers(menu(), item("fries"))).toEqual([]);
    expect(upsellOffers(menu(), item("meal"))).toEqual([]);
  });

  it("offers nothing when the set is not marked at all", () => {
    const c = shop({ upsell: undefined });
    expect(upsellOffers(menu(c), item("beef", c))).toEqual([]);
  });

  it("offers nothing when the combo is sold out, or the item is sold out inside it", () => {
    const a = shop(); a.products.find((p) => p.id === "meal")!.soldOut = true;
    expect(upsellOffers(menu(a), item("beef", a))).toEqual([]);
    const b = shop(); b.products.find((p) => p.id === "coke")!.soldOut = true; // the only drink: the meal cannot be made
    expect(upsellOffers(menu(b), item("beef", b))).toEqual([]);
  });

  it("only a choose-one set of a combo can be marked", () => {
    const c = shop();
    c.products.find((p) => p.id === "chicken")!.options![0]!.upsell = true;
    expect(validateCatalog(c).join(" ")).toMatch(/can be offered as a meal/);
    expect(validateCatalog(shop())).toEqual([]);
  });
});
