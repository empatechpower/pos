import { describe, expect, it } from "vitest";
import { PRESETS, productMix, kg, parseKg, quoteOrder, receipt, reduceOrder, weighedPrice, weightText, type Catalog, type OrderEvent } from "../src/index.js";

/** Sold by weight: the price is per kg, each sale is one line of quantity 1 at the weighed price, and the line keeps the weight. */
describe("sold by weight", () => {
  it("price, typed weights and the text on a line", () => {
    expect(weighedPrice(452, 320)).toBe(145); // 0.452 kg at S$3.20/kg = S$1.4464
    expect(weighedPrice(1000, 1250)).toBe(1250);
    expect([parseKg("0.452"), parseKg("1,2"), parseKg(".5"), parseKg("2"), parseKg("abc"), parseKg("0"), parseKg("0.0001")]).toEqual([452, 1200, 500, 2000, null, null, null]);
    expect(kg(452)).toBe("0.452");
    expect(weightText({ grams: 452, perKgCents: 320 })).toBe("0.452 kg x S$3.20/kg");
    expect(weightText({ grams: 452, perKgCents: 320, manual: true })).toBe("0.452 kg x S$3.20/kg (typed)");
  });

  it("the order keeps the weight on the line, the receipt prints it, and a nonsense weight is not kept", () => {
    let n = 0;
    const ev = (b: object) => ({ id: `w${++n}`, orderId: "o", deviceId: "t", ts: 1000 + n, seq: n, ...b }) as unknown as OrderEvent;
    const o = reduceOrder("o", [
      ev({ type: "OrderOpened", fulfilment: "takeaway", queueNumber: "A1" }),
      ev({ type: "ItemAdded", lineId: "b", productId: "banana", name: "Bananas", unitCents: 145, qty: 1, weight: { grams: 452, perKgCents: 320 } }),
      ev({ type: "ItemAdded", lineId: "x", productId: "banana", name: "Bananas", unitCents: 145, qty: 1, weight: { grams: -5, perKgCents: 320 } }),
    ])!;
    expect(o.lines[0]!.weight).toEqual({ grams: 452, perKgCents: 320 });
    expect(o.lines[1]!.weight).toBeUndefined();
    const config = PRESETS.fastServe("bp", "Shop", "EV");
    const text = JSON.stringify(receipt(o, config, { merchantName: "Shop", outletName: "EV", now: 0 } as never).blocks);
    expect(text).toContain("0.452 kg x S$3.20/kg");
  });

  it("is never sold online or at the kiosk: there is nothing to weigh it on", () => {
    const catalog = { version: 1, defaultPricebookId: "std", products: [{ id: "banana", name: "Bananas", category: "Fruit", byWeight: true }, { id: "kopi", name: "Kopi", category: "Drinks" }], pricebooks: [{ id: "std", name: "Standard", missing: "show", prices: { banana: 320, kopi: 230 } }], channels: [{ id: "take-away", name: "Take away", kind: "takeaway", serviceCharge: false, active: true }], assignments: [] } as unknown as Catalog;
    const config = PRESETS.fastServe("bp", "Shop", "EV");
    expect(quoteOrder(catalog, config, { outletId: "EV", channelId: "take-away" }, [{ productId: "banana", qty: 1 }], null, null)).toMatchObject({ ok: false, error: "unavailable", productId: "banana" });
    expect(quoteOrder(catalog, config, { outletId: "EV", channelId: "take-away" }, [{ productId: "kopi", qty: 1 }], null, null).ok).toBe(true);
  });
  it("the weight is its own value on the line; the quantity is how many packs of that weight (TengSern, 9 Dec 2026)", () => {
    expect(weightText({ grams: 452, perKgCents: 320 })).toBe("0.452 kg x S$3.20/kg");
    expect(weightText({ grams: 452, perKgCents: 320 }, 1)).toBe("0.452 kg x S$3.20/kg");
    expect(weightText({ grams: 452, perKgCents: 320 }, 2)).toBe("2 x 0.452 kg x S$3.20/kg");
    expect(weightText({ grams: 452, perKgCents: 320, manual: true }, 3)).toBe("3 x 0.452 kg x S$3.20/kg (typed)");
  });
  it("the product mix adds up the weight sold: each weighing's own weight, times its packs", () => {
    let n = 0;
    const ev = (b: object) => ({ id: `m${++n}`, orderId: "o", deviceId: "t", ts: 1000 + n, seq: n, ...b }) as unknown as OrderEvent;
    const o = reduceOrder("o", [
      ev({ type: "OrderOpened", fulfilment: "takeaway", queueNumber: "A1" }),
      ev({ type: "ItemAdded", lineId: "a", productId: "banana", name: "Bananas", unitCents: 145, qty: 1, weight: { grams: 452, perKgCents: 320 } }),
      ev({ type: "ItemAdded", lineId: "b", productId: "banana", name: "Bananas", unitCents: 387, qty: 2, weight: { grams: 1210, perKgCents: 320 } }),
      ev({ type: "ItemAdded", lineId: "c", productId: "kopi", name: "Kopi", unitCents: 230, qty: 3 }),
    ]);
    const mix = productMix([o!], () => "Fruit");
    expect(mix.find((m) => m.name === "Bananas")).toMatchObject({ qty: 3, grams: 452 + 2 * 1210, cents: 145 + 2 * 387 });
    expect(mix.find((m) => m.name === "Kopi")).not.toHaveProperty("grams");
  });
});
