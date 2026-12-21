import { describe, expect, it } from "vitest";
import { consumptionPlan, defaultSelection, findByBarcode, fixVariantPair, menuFor, optionPriceKey, cellChoiceId, priceRange, resolveOptions, validateCatalog, validateOptions, variantAxes, variantDead, type Catalog, type OptionGroup, type Product } from "../src/index.js";

/**
 * The variant grid (kickoff specification C3.2 and C3.3, LOCKED; Event Build handout 1.2): at most 2 axes, and each combination of one
 * choice from each is ONE variant with its own price, barcode, stock and cost.
 */
const size: OptionGroup = {
  id: "size", name: "Size", kind: "single", required: true, variant: true,
  choices: [
    { id: "m", name: "Medium", priceCents: 0, default: true, costCents: 40, uses: [{ itemId: "cup-m", qty: 1 }], cells: {
      iced: { priceCents: 80, barcode: "COF-M-ICED", costCents: 95, uses: [{ itemId: "cup-m-cold", qty: 1 }, { itemId: "ice", qty: 120 }] },
    } },
    { id: "l", name: "Large", priceCents: 100, costCents: 60, uses: [{ itemId: "cup-l", qty: 1 }], cells: {
      iced: { priceCents: 150, barcode: "COF-L-ICED" },
      hot: { off: true },
    } },
  ],
};
const temp: OptionGroup = { id: "temp", name: "Temperature", kind: "single", required: true, variant: true, choices: [{ id: "hot", name: "Hot", priceCents: 0, default: true, costCents: 5 }, { id: "iced", name: "Iced", priceCents: 50, costCents: 20, uses: [{ itemId: "ice", qty: 100 }] }] };
const extras: OptionGroup = { id: "x", name: "Extras", kind: "multi", required: false, choices: [{ id: "shot", name: "Extra shot", priceCents: 70 }] };
const groups = [size, temp, extras];
const pick = (a: string, b: string, more: Array<{ groupId: string; choiceId: string }> = []) => [{ groupId: "size", choiceId: a }, { groupId: "temp", choiceId: b }, ...more];

describe("the variant grid", () => {
  it("knows the two axes, and only when there are exactly two", () => {
    expect(variantAxes(groups)!.map((g) => g.id)).toEqual(["size", "temp"]);
    expect(variantAxes([size, extras])).toBeNull();
    expect(variantAxes(undefined)).toBeNull();
  });

  it("a combination with nothing set is the two choices added together, as before", () => {
    const r = resolveOptions(groups, pick("m", "hot"));
    expect(r).toMatchObject({ ok: true, extraCents: 0 });
    if (r.ok) expect(r.options.map((o) => [o.name, o.priceCents, o.costCents, o.uses?.length])).toEqual([["Medium", 0, 40, 1], ["Hot", 0, 5, undefined]]);
  });

  it("a combination's own price, cost and stock stand in place of the two choices' own", () => {
    const r = resolveOptions(groups, pick("m", "iced", [{ groupId: "x", choiceId: "shot" }]));
    expect(r).toMatchObject({ ok: true, extraCents: 80 + 70 }); // not 0 + 50
    if (!r.ok) return;
    const [m, iced, shot] = r.options;
    expect(m).toMatchObject({ name: "Medium", priceCents: 80, costCents: 95, variant: true, uses: [{ itemId: "cup-m-cold", qty: 1 }, { itemId: "ice", qty: 120 }] });
    expect(iced).toMatchObject({ name: "Iced", priceCents: 0, variant: true });
    expect(iced!.costCents).toBeUndefined();
    expect(iced!.uses).toBeUndefined();
    expect(shot).toMatchObject({ priceCents: 70 });
    // What is charged is always the sum of the lines.
    expect(r.options.reduce((n, o) => n + o.priceCents * o.qty, 0)).toBe(r.extraCents);
    // Only the price is set for Large Iced: its cost and stock stay the two choices' own.
    const l = resolveOptions(groups, pick("l", "iced"));
    expect(l).toMatchObject({ ok: true, extraCents: 150 });
    if (l.ok) expect(l.options.map((o) => [o.priceCents, o.costCents])).toEqual([[150, 60], [0, 20]]);
  });

  it("a combination that is not sold cannot be ordered, and the screens move to one that is", () => {
    expect(resolveOptions(groups, pick("l", "hot"))).toMatchObject({ ok: false, error: "option_sold_out", groupId: "temp" });
    // Tapping Large while on Hot moves the temperature to Iced; tapping Hot while on Large moves the size to Medium.
    expect(fixVariantPair(groups, pick("l", "hot"), "size")).toEqual([{ groupId: "size", choiceId: "l" }, { groupId: "temp", choiceId: "iced" }]);
    expect(fixVariantPair(groups, pick("l", "hot"), "temp")).toEqual([{ groupId: "temp", choiceId: "hot" }, { groupId: "size", choiceId: "m" }]);
    expect(fixVariantPair(groups, pick("m", "hot"), "size")).toEqual(pick("m", "hot")); // nothing to fix
    expect(variantDead(groups, size, "l")).toBe(false);
    // With Large Iced sold out as well, no Large can be sold: the Large button shows as sold out.
    const noLarge = [{ ...size, choices: size.choices.map((c) => (c.id === "l" ? { ...c, cells: { ...c.cells, iced: { soldOut: true } } } : c)) }, temp];
    expect(variantDead(noLarge, size, "l")).toBe(true);
    expect(variantDead(noLarge, temp, "iced")).toBe(false);
  });

  it("starts on a combination that is sold, and the card's lowest price is the cheapest combination sold", () => {
    expect(defaultSelection(groups)).toEqual(pick("m", "hot"));
    const largeFirst = [{ ...size, choices: size.choices.map((c) => ({ ...c, default: c.id === "l" ? true : undefined })) }, temp];
    expect(defaultSelection(largeFirst)).toEqual([{ groupId: "size", choiceId: "l" }, { groupId: "temp", choiceId: "iced" }]);
    // Medium Hot 0, Medium Iced 80, Large Iced 150; Large Hot is not sold.
    expect(priceRange(300, groups)).toEqual([300, 450]);
  });

  it("a combination's barcode adds the item as exactly that variant", () => {
    const coffee: Product = { id: "coffee", name: "Coffee", category: "Drinks", options: groups };
    const hit = findByBarcode([coffee], "cof-l-iced");
    expect(hit?.item.id).toBe("coffee");
    expect(hit?.variant).toEqual(expect.arrayContaining([{ groupId: "size", choiceId: "l" }, { groupId: "temp", choiceId: "iced" }]));
    expect(resolveOptions(groups, hit!.variant)).toMatchObject({ ok: true, extraCents: 150 });
    expect(findByBarcode([coffee], "nope")).toBeNull();
  });

  it("a price list can price a combination on its own", () => {
    const coffee: Product = { id: "coffee", name: "Coffee", category: "Drinks", options: groups };
    const catalog: Catalog = {
      version: 1, products: [coffee], channels: [], assignments: [], defaultPricebookId: "base",
      pricebooks: [{ id: "base", name: "Standard", prices: { coffee: 300 }, optionPrices: { [optionPriceKey("coffee", "size", cellChoiceId("m", "iced"))]: 60, [optionPriceKey("coffee", "size", cellChoiceId("l", "iced"))]: 150, [optionPriceKey("coffee", "size", cellChoiceId("m", "hot"))]: 20 } }],
    } as unknown as Catalog;
    const entry = menuFor(catalog, { outletId: "", channelId: "" }).find((m) => m.id === "coffee")!;
    expect(resolveOptions(entry.options, pick("m", "iced"))).toMatchObject({ ok: true, extraCents: 60 });
    expect(resolveOptions(entry.options, pick("l", "iced"))).toMatchObject({ ok: true, extraCents: 150 });
    // Medium Hot has nothing set on the item itself, and the price list still gives it its own price.
    expect(resolveOptions(entry.options, pick("m", "hot"))).toMatchObject({ ok: true, extraCents: 20 });
    expect(validateCatalog(catalog)).toEqual([]);
  });

  it("stock comes down by what the combination uses, once", () => {
    const coffee: Product = { id: "coffee", name: "Coffee", category: "Drinks", options: groups, stock: { basis: "recipe", recipe: [{ itemId: "beans", qty: 18 }] } };
    const r = resolveOptions(groups, pick("m", "iced"));
    if (!r.ok) throw new Error("should resolve");
    expect(consumptionPlan({ products: [coffee] }, { productId: "coffee", qty: 2, options: r.options })).toEqual([{ itemId: "beans", qty: 36 }, { itemId: "cup-m-cold", qty: 2 }, { itemId: "ice", qty: 240 }]);
  });

  it("is checked when saved", () => {
    expect(validateOptions("coffee", groups)).toEqual([]);
    const withCells = (cells: unknown, on: "size" | "temp" = "size") => [size, temp].map((g) => (g.id === on ? { ...g, choices: g.choices.map((c, i) => (i === 0 ? { ...c, cells } : c)) } : g)) as OptionGroup[];
    expect(validateOptions("coffee", withCells({ cold: { priceCents: 10 } })).join()).toContain("names a choice that is not in");
    expect(validateOptions("coffee", withCells({ iced: { priceCents: -1 } })).join()).toContain("the price must be an amount of 0 or more");
    expect(validateOptions("coffee", withCells({ iced: { barcode: "x" } })).join()).toContain("a barcode is 3 to 40");
    expect(validateOptions("coffee", withCells({ m: { priceCents: 10 } }, "temp")).join()).toContain("only the first of an item's two variant groups holds the combinations");
    // Three variant groups are never allowed (at most 2 axes).
    expect(validateOptions("coffee", [size, temp, { ...temp, id: "milk", name: "Milk" }]).join()).toContain("at most 2 variant axes");
    // Every combination switched off leaves nothing to sell.
    const allOff = [{ ...size, choices: size.choices.map((c) => ({ ...c, cells: { hot: { off: true }, iced: { off: true } } })) }, temp];
    expect(validateOptions("coffee", allOff).join()).toContain("every combination");
    // Inside one item a code means one thing, combinations included (another item may share it: the till then asks which).
    const twice: Catalog = { version: 1, products: [{ id: "coffee", name: "Coffee", category: "Drinks", barcode: "COF-M-ICED", options: groups }, { id: "tea", name: "Tea", category: "Drinks", barcode: "COF-M-ICED" }], channels: [], assignments: [], defaultPricebookId: "base", pricebooks: [{ id: "base", name: "Standard", prices: { coffee: 300, tea: 200 } }] } as unknown as Catalog;
    expect(validateCatalog(twice).join()).toContain("the barcode COF-M-ICED is on both");
  });
});
