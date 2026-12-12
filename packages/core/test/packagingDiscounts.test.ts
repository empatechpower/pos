import { describe, expect, it } from "vitest";
import { cleanPromotion, couponLines, couponWorth, orderTotals, placeQuote, promotionLevel, proposeTarget, quoteOrder, receipt, recommendMechanic, reduceOrder, replacementSaleBodies, simulateReturn, validatePromotion, type BusinessConfig, type Catalog, type OrderEvent, type Promotion } from "../src/index.js";
import { PRESETS } from "../src/config.js";

// Discounts and the container (TengSern, 12 Dec 2026): the container is a product line like any other. A bill discount covers it; a
// promotion covers it or not by its own conditions, and a promotion skips it when its category is on the exclusion list.

const promo = (over: Partial<Promotion>): Promotion => ({ id: "p", name: "Promo", mechanic: { kind: "discount", scope: "bill", percent: 10 }, stackable: true, funder: { kind: "merchant" }, startsAt: 0, status: "active", ...over });
const catalog = (promotions: Promotion[] = []) => ({
  version: 1, defaultPricebookId: "main",
  products: [
    { id: "laksa", name: "Laksa", category: "Noodles", packagingProductId: "tub" },
    { id: "tea", name: "Tea", category: "Drinks" },
    { id: "tub", name: "Round Tub", category: "Packaging", systemManaged: true, stock: { basis: "finished", itemId: "tub" } },
  ],
  pricebooks: [{ id: "main", name: "Main", missing: "hide", prices: { laksa: 600, tea: 200, tub: 30 } }],
  channels: [{ id: "dine", name: "Dine in", kind: "dine_in", serviceCharge: false, active: true }, { id: "ta", name: "Take away", kind: "takeaway", serviceCharge: false, active: true }],
  assignments: [], promotions,
}) as unknown as Catalog;
const base = PRESETS.fastServe("b", "Shop", "o1");
const config: BusinessConfig = { ...base, paymentTiming: "postpay", pricing: { ...base.pricing, gstOn: false, serviceOn: false } };
const quote = (cat: Catalog, items: object[], cfg = config) => { const q = quoteOrder(cat, cfg, { outletId: "o1", channelId: "ta" }, items as never); if (!q.ok) throw new Error(q.error); return q; };
let seq = 0;
const ev = (body: object) => ({ id: `d${++seq}`, orderId: "o", deviceId: "d", ts: 1000 + seq, ...body }) as unknown as OrderEvent;
/** The quote written as an order, as the online shop and kiosk do. */
const placed = (cat: Catalog, items: object[], more: object[] = [], cfg = config) => {
  const p = placeQuote(quote(cat, items, cfg));
  return reduceOrder("o", [ev({ type: "OrderOpened", fulfilment: "takeaway", channelId: "ta", channelName: "Take away", serviceCharge: false, queueNumber: "007" }), ...p.lines.map((l) => ev({ type: "ItemAdded", ...l })), ...(p.promos.length ? [ev({ type: "PromotionsApplied", applied: p.promos })] : []), ...more.map(ev)])!;
};
const text = (doc: { blocks: Array<{ t: string; text?: string; left?: string; right?: string }> }) => doc.blocks.map((b) => b.text ?? `${b.left ?? ""} ${b.right ?? ""}`).join("\n");
const print = { merchantName: "M", outletName: "O", now: 0, timeZone: "Asia/Singapore" } as never;

describe("discounts on the container", () => {
  it("a staff discount on the bill covers it; one on the item does not", () => {
    const bill = placed(catalog(), [{ productId: "laksa", qty: 2 }], [{ type: "DiscountApplied", discountId: "x", scope: "bill", kind: "percent", value: 10, reason: "Other" }]);
    expect(orderTotals(bill, config)).toMatchObject({ subtotal: 1260, discountCents: 126, total: 1134 });
    const line = placed(catalog(), [{ productId: "laksa", qty: 2 }]);
    const on = reduceOrder("o", [ev({ type: "OrderOpened", fulfilment: "takeaway", channelId: "ta" }), ev({ type: "ItemAdded", ...line.lines[0] }), ev({ type: "DiscountApplied", discountId: "y", scope: "line", lineId: line.lines[0]!.lineId, kind: "percent", value: 10, reason: "Other" })])!;
    expect(orderTotals(on, config)).toMatchObject({ subtotal: 1260, discountCents: 120 });
  });

  it("10% off the bill covers it, and the order comes to what was quoted", () => {
    const cat = catalog([promo({})]);
    expect(quote(cat, [{ productId: "laksa", qty: 2 }]).priced).toMatchObject({ subtotal: 1260, promoDiscount: 126, total: 1134 });
    const o = placed(cat, [{ productId: "laksa", qty: 2 }]);
    expect(orderTotals(o, config)).toMatchObject({ promoDiscount: 126, total: 1134 });
    expect(o.promos![0]!.lines.map((l) => l.cents).sort((a, b) => a - b)).toEqual([6, 120]);
    // The customer brings one container: it is neither charged nor discounted.
    expect(quote(cat, [{ productId: "laksa", qty: 2, ownContainers: 1 }]).priced).toMatchObject({ subtotal: 1230, promoDiscount: 123 });
  });

  it("a promotion on other categories leaves it alone; one on Packaging covers it only", () => {
    expect(quote(catalog([promo({ mechanic: { kind: "discount", scope: "item", percent: 10 }, target: { categories: ["Noodles"] } })]), [{ productId: "laksa", qty: 1 }]).priced.promoDiscount).toBe(60);
    expect(quote(catalog([promo({ mechanic: { kind: "discount", scope: "item", percent: 100 }, target: { categories: ["Packaging"] } })]), [{ productId: "laksa", qty: 2 }]).priced).toMatchObject({ promoDiscount: 60, total: 1200 });
  });

  it("an item-level promotion skips what is on its exclusion list, Packaging like any other category", () => {
    const out = { exceptCategories: ["Packaging"] };
    const ten = { kind: "discount", scope: "item", percent: 10 } as const;
    const off = (p: Partial<Promotion>, items: object[] = [{ productId: "laksa", qty: 2 }]) => quote(catalog([promo(p)]), items).priced.promoDiscount;
    expect(off({ mechanic: ten })).toBe(126);
    expect(off({ mechanic: ten, target: out })).toBe(120);
    expect(off({ mechanic: ten, target: { exceptCategories: ["Noodles", "Packaging"] } }, [{ productId: "laksa", qty: 1 }, { productId: "tea", qty: 1 }])).toBe(20);
    expect(off({ mechanic: ten, target: { exceptProductIds: ["tub"] } })).toBe(120);
    // Buy 1 get 1 free on every item: the container is an item, until it is excluded.
    const free = { kind: "bxgy", buy: 1, get: 1, percentOff: 100, freeRule: "cheapest" } as const;
    expect(off({ mechanic: free }, [{ productId: "laksa", qty: 1 }])).toBe(30);
    expect(off({ mechanic: free, target: out }, [{ productId: "laksa", qty: 1 }])).toBe(0);
    // Spend on OTHER items to unlock tea: what is excluded does not count as another item.
    const pwp = { kind: "pwp", thresholdCents: 620, priceCents: 100 } as const;
    const basket = [{ productId: "laksa", qty: 1 }, { productId: "tea", qty: 1 }];
    expect(off({ mechanic: pwp, target: { categories: ["Drinks"] } }, basket)).toBe(100);
    expect(off({ mechanic: pwp, target: { categories: ["Drinks"], ...out } }, basket)).toBe(0);
  });

  it("item level and bill level are never mixed: a bill-level promotion chooses no items, but has an exclusion list", () => {
    const spend = { kind: "spend", thresholdCents: 1250, amountCents: 100 } as const;
    const voucher = { kind: "voucher", thresholdCents: 1250, voucherCents: 100, validAfterDays: 1, validDays: 14 } as const;
    const out = { exceptCategories: ["Packaging"] };
    for (const mechanic of [{ kind: "discount", scope: "bill", percent: 10 } as const, spend, voucher]) {
      expect(promotionLevel(mechanic)).toBe("bill");
      expect(validatePromotion(promo({ mechanic }))).toEqual([]);
      expect(validatePromotion(promo({ mechanic, target: out }))).toEqual([]);
      expect(validatePromotion(promo({ mechanic, target: { categories: ["Noodles"] } })).join()).toMatch(/cannot choose items/);
      expect(validatePromotion(promo({ mechanic, target: { categories: ["Noodles"] }, status: "disabled" }))).toEqual([]);
    }
    expect(promotionLevel({ kind: "discount", scope: "item", percent: 10 })).toBe("item");
    const two = (p: Partial<Promotion>) => quote(catalog([promo(p)]), [{ productId: "laksa", qty: 2 }]);
    // The example on the promotion screen and in the sample given to the boss: $12.00 of food and $0.60 of containers.
    expect(two({}).priced).toMatchObject({ subtotal: 1260, promoDiscount: 126, total: 1134 });
    expect(two({ target: out }).priced).toMatchObject({ subtotal: 1260, promoDiscount: 120, total: 1140 });
    // A spend counts the whole bill less what is excluded.
    expect(two({ mechanic: spend }).priced.promoDiscount).toBe(100);
    expect(two({ mechanic: spend, target: out }).priced.promoDiscount).toBe(0);
    expect(two({ mechanic: voucher }).promos).toHaveLength(1);
    expect(two({ mechanic: voucher, target: out }).promos).toHaveLength(0);
    // Drinks excluded: two Laksa, two containers and a Tea ($14.60), 10% of the $12.60 that is left.
    expect(quote(catalog([promo({ target: { exceptCategories: ["Drinks"] } })]), [{ productId: "laksa", qty: 2 }, { productId: "tea", qty: 1 }]).priced).toMatchObject({ subtotal: 1460, promoDiscount: 126, total: 1334 });
  });

  it("stackable: an item-level and a bill-level promotion both apply only when both are stackable", () => {
    const both = (stackable: boolean) => quote(catalog([promo({ id: "i", mechanic: { kind: "discount", scope: "item", percent: 10 }, target: { categories: ["Noodles"] }, stackable }), promo({ id: "b", target: { exceptCategories: ["Packaging"] }, stackable })]), [{ productId: "laksa", qty: 2 }]).priced;
    expect(both(true)).toMatchObject({ promoDiscount: 120 + 108, total: 1032 });
    expect(both(false)).toMatchObject({ promoDiscount: 120, total: 1140 });
  });

  it("in the merchant's own words, what follows \"except\" goes on the exclusion list", () => {
    const menu = catalog().products as never;
    expect(recommendMechanic("10% off the whole bill except packaging")?.mechanic).toMatchObject({ kind: "discount", scope: "bill", percent: 10 });
    expect(proposeTarget("10% off the whole bill except packaging", menu)).toEqual({ target: { exceptCategories: ["Packaging"] }, names: [], exceptNames: ["Packaging"] });
    expect(proposeTarget("20% off noodles excluding laksa", menu)).toEqual({ target: { categories: ["Noodles"], exceptProductIds: ["laksa"] }, names: ["Noodles"], exceptNames: ["Laksa"] });
    expect(proposeTarget("10% off everything except nothing known", menu)).toBeNull();
  });

  it("the exclusion list is kept when saved, and the same category cannot be both chosen and excluded", () => {
    const p = cleanPromotion({ ...promo({ mechanic: { kind: "discount", scope: "item", percent: 10 } }), target: { exceptCategories: ["Packaging", "Packaging", 4], exceptProductIds: [] } })!;
    expect(p.target).toEqual({ exceptCategories: ["Packaging"] });
    expect(validatePromotion(p)).toEqual([]);
    expect(validatePromotion({ ...p, target: { categories: ["Drinks"], exceptCategories: ["Drinks"] } }).join()).toMatch(/both chosen and on the exclusion list/);
  });

  it("the container's share of a promotion lowers its own tax, under its own tax group", () => {
    const cfg: BusinessConfig = { ...config, pricing: { ...config.pricing, gstOn: true, taxInclusive: false, taxGroups: { zero: { name: "Zero", rate: 0 } } } };
    const cat = catalog([promo({ mechanic: { kind: "discount", scope: "item", percent: 100 }, target: { categories: ["Packaging"] } })]);
    (cat.products.find((p) => p.id === "laksa") as { taxGroup?: string }).taxGroup = "zero";
    // The food is taxed at 0 and the free containers at nothing, so no tax is left.
    expect(quote(cat, [{ productId: "laksa", qty: 2 }], cfg).priced).toMatchObject({ gst: 0, total: 1200 });
    expect(orderTotals(placed(cat, [{ productId: "laksa", qty: 2 }], [], cfg), cfg)).toMatchObject({ gst: 0, total: 1200 });
    expect(quote({ ...cat, promotions: [] }, [{ productId: "laksa", qty: 2 }], cfg).priced.gst).toBe(5);
  });

  it("a container at a promotion price is listed on the receipt at what was charged", () => {
    const cat = catalog([promo({ mechanic: { kind: "reprice", priceCents: 10 }, target: { categories: ["Packaging"] } })]);
    const o = placed(cat, [{ productId: "laksa", qty: 2 }]);
    expect(orderTotals(o, config).total).toBe(1220);
    for (const byItem of [false, true]) {
      const r = text(receipt(o, { ...config, pricing: { ...config.pricing, packagingByItem: byItem } }, print));
      expect(r).toMatch(/0\.20/);
      expect(r).not.toMatch(/0\.60/);
    }
  });

  it("a voucher for particular items covers containers only when it names them", () => {
    const cat = catalog();
    const lines = couponLines(quote(cat, [{ productId: "laksa", qty: 2 }]).lines, cat);
    expect(couponWorth({ amountCents: 5000, categories: ["Noodles"] }, lines).amountCents).toBe(1200);
    expect(couponWorth({ amountCents: 5000, categories: ["Noodles", "Packaging"] }, lines).amountCents).toBe(1260);
  });

  it("a return works the new bill out the same way", () => {
    const cat = catalog([promo({})]);
    const o = placed(cat, [{ productId: "laksa", qty: 2 }], [{ type: "PaymentRecorded", paymentId: "pay", method: "cash", amountCents: 1134, confirmed: true }]);
    const r = simulateReturn(o, [{ lineId: o.lines[0]!.lineId, qty: 1 }], cat, config, { outletId: "o1", at: Date.now() });
    if (!r.ok) throw new Error(r.error);
    expect(r.sim.newTotalCents).toBe(567);
    const again = reduceOrder("o", replacementSaleBodies(o, r.sim, { key: "k", gstOn: false, serviceRate: 0, carry: [] }).map(ev))!;
    expect(orderTotals(again, config).total).toBe(567);
  });
});
