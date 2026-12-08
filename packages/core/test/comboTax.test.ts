import { describe, expect, it } from "vitest";
import { DEFAULT_PRICING, TAX_PACKS, menuFor, priceOrder, resolveOptions, withTaxPack, type Catalog, type ChosenOption, type PricedLine, type PricingConfig } from "../src/index.js";

/**
 * Set meals and tax (owner, 8 Dec 2026): how a set is taxed follows the country's configuration, never an item or merchant setting.
 * "single" taxes the whole set by the set's own rule; "components" taxes each part by its own item's rule on its allocated share.
 * A deposit is never part of the taxable amount.
 */
const groups = { zero: { name: "Zero-rated", rate: 0 }, high: { name: "Luxury", rate: 0.2 } };
const base: PricingConfig = { ...DEFAULT_PRICING, gstOn: true, gstRate: 0.1, taxInclusive: false, taxGroups: groups, serviceOn: false };
const single: PricingConfig = { ...base, comboTax: "single" };
const parts: PricingConfig = { ...base, comboTax: "components" };

// A S$10.00 set: a burger that sells alone for S$9.00 (standard rate) and a drink that sells alone for S$3.00 (zero-rated).
const options: ChosenOption[] = [
  { group: "Main", name: "Burger", qty: 1, priceCents: 0, productId: "burger", aloneCents: 900, taxGroup: "default" },
  { group: "Drink", name: "Tea", qty: 1, priceCents: 0, productId: "tea", aloneCents: 300, taxGroup: "zero" },
];
const set = (extra: Partial<PricedLine> = {}): PricedLine => ({ name: "Set A", unitCents: 1000, qty: 1, bcrs: false, options, ...extra });
const price = (lines: PricedLine[], config: PricingConfig, more: object = {}) => priceOrder({ lines, fulfilment: "takeaway", serviceCharge: false, points: null, coupon: null, config, ...more });

describe("a set meal's tax follows the country's configuration", () => {
  it("single supply: the whole set is taxed by the set's own rule", () => {
    expect(price([set()], single).gst).toBe(100);
    expect(price([set({ taxGroup: "zero" })], single).gst).toBe(0);
  });

  it("with no configuration given, a set is taxed as one supply, as before", () => {
    expect(price([set()], base).gst).toBe(100);
  });

  it("per component: each part is taxed by its own rule on its allocated share", () => {
    // Shares by standalone price: burger 750, tea 250. Only the burger is taxed: 75.
    const r = price([set()], parts);
    expect(r.gst).toBe(75);
    expect(r.taxes).toEqual([{ group: "default", name: "GST", rate: 0.1, basis: "added", cents: 75 }]);
  });

  it("per component: the set's own tax group does not matter, the parts' do", () => {
    expect(price([set({ taxGroup: "zero" })], parts).gst).toBe(75);
  });

  it("per component: parts at two different rates each show on their own line", () => {
    const o = [options[0]!, { ...options[1]!, taxGroup: "high" }];
    const r = price([set({ options: o })], parts);
    expect(r.taxes.map((t) => [t.group, t.cents])).toEqual([["default", 75], ["high", 50]]);
    expect(r.gst).toBe(125);
  });

  it("per component: the shares always add up to what the set was charged", () => {
    // 3 sets at S$9.99: 2997 shared 2248 / 749. Tax on the burger share only.
    const r = price([set({ unitCents: 999, qty: 3 })], parts);
    expect(r.gst).toBe(225);
  });

  it("per component: a promotion on the set comes off each part by its share", () => {
    // S$2.00 off the set: burger 750 - 150 = 600 taxed, tea 250 - 50.
    const r = price([set({ promoCents: 200 })], parts, { promoCents: 200 });
    expect(r.gst).toBe(60);
  });

  it("per component: prices that include tax hold each part's tax inside its share", () => {
    const r = price([set()], { ...parts, taxInclusive: true });
    // 750 including 10% holds 68; the zero-rated tea holds none. Nothing is added on top.
    expect(r.taxes).toEqual([{ group: "default", name: "GST", rate: 0.1, basis: "included", cents: 68 }]);
    expect(r.total).toBe(1000);
  });

  it("per component: a part with no tax group kept at the sale stays under the set's group", () => {
    const old = options.map(({ taxGroup: _t, ...o }) => o);
    expect(price([set({ options: old, taxGroup: "zero" })], parts).gst).toBe(0);
    expect(price([set({ options: old })], parts).gst).toBe(100);
  });

  it("an item that is not a set is taxed the same under both", () => {
    const plain: PricedLine = { name: "Burger", unitCents: 900, qty: 1, bcrs: false, options: [{ group: "Extras", name: "Cheese", qty: 1, priceCents: 100 }] };
    expect(price([plain], parts).gst).toBe(price([plain], single).gst);
  });

  it("the deposit is never part of the taxable amount, under either treatment", () => {
    for (const cfg of [single, parts]) {
      const without = price([set()], cfg);
      const withDeposit = price([set({ bcrs: true, bcrsUnits: 2 })], cfg);
      expect(withDeposit.bcrs).toBe(20);
      expect(withDeposit.gst).toBe(without.gst);
      expect(withDeposit.total).toBe(without.total + 20);
    }
  });
});

describe("the choice comes from the country's pack", () => {
  it("every country's pack says how a set is taxed, and the pricing rules carry it", () => {
    for (const p of Object.values(TAX_PACKS)) {
      expect(["single", "components"]).toContain(p.comboTax);
      expect(withTaxPack(DEFAULT_PRICING, p.country).comboTax).toBe(p.comboTax);
    }
  });

  it("a merchant's own settings cannot set it", () => {
    expect(withTaxPack({ ...DEFAULT_PRICING, comboTax: "components" }, "SG").comboTax).toBe(TAX_PACKS.SG!.comboTax);
  });
});

describe("the part's tax group is kept on the order line at the sale", () => {
  const catalog = {
    version: 1, defaultPricebookId: "base",
    products: [
      { id: "tea", name: "Tea", category: "Drinks", taxGroup: "zero" },
      { id: "burger", name: "Burger", category: "Food" },
      { id: "set", name: "Set A", category: "Sets", options: [
        { id: "main", name: "Main", min: 1, max: 1, choices: [{ id: "b", name: "Burger", priceCents: 0, productId: "burger" }] },
        { id: "drink", name: "Drink", min: 1, max: 1, choices: [{ id: "t", name: "Tea", priceCents: 0, productId: "tea" }] },
      ] },
    ],
    pricebooks: [{ id: "base", name: "Base", missing: "hide", prices: { tea: 300, burger: 900, set: 1000 } }],
    channels: [], assignments: [],
    taxGroups: groups,
    taxRules: [{ id: "r1", category: "Food", taxGroup: "high" }],
  } as unknown as Catalog;

  it("each part carries the group its own item is sold under here, tax rules included", () => {
    const entry = menuFor(catalog, { outletId: "o1", channelId: "" }).find((e) => e.id === "set")!;
    const r = resolveOptions(entry.options, [{ groupId: "main", choiceId: "b" }, { groupId: "drink", choiceId: "t" }]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.options.map((o) => [o.productId, o.taxGroup])).toEqual([["burger", "high"], ["tea", "zero"]]);
  });
});
