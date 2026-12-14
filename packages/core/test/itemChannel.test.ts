import { describe, expect, it } from "vitest";
import { quoteOrder, type BusinessConfig, type Catalog } from "../src/index.js";
import { PRESETS } from "../src/config.js";

// One item through another order type than the order's (TengSern, 14 Dec 2026): price follows the channel strictly, so the item takes
// that channel's price list, container and service charge; everything else follows the order.

const catalog = () => ({
  version: 1, defaultPricebookId: "main",
  products: [
    { id: "laksa", name: "Laksa", category: "Noodles", packagingProductId: "tub" },
    { id: "tea", name: "Tea", category: "Drinks" },
    { id: "tub", name: "Round Tub", category: "Packaging", systemManaged: true },
  ],
  pricebooks: [{ id: "main", name: "Main", missing: "hide", prices: { laksa: 600, tea: 200, tub: 30 } }, { id: "away", name: "Away", missing: "hide", prices: { laksa: 650, tub: 30 } }],
  channels: [{ id: "dine", name: "Dine in", kind: "dine_in", serviceCharge: true, active: true }, { id: "ta", name: "Take away", kind: "takeaway", serviceCharge: false, active: true }, { id: "old", name: "Old", kind: "takeaway", serviceCharge: false, active: false }],
  assignments: [{ channelId: "ta", pricebookId: "away" }],
}) as unknown as Catalog;
const base = PRESETS.fastServe("b", "Shop", "o1");
const config: BusinessConfig = { ...base, pricing: { ...base.pricing, gstOn: false, serviceOn: true, serviceRate: 0.1 } };
const quote = (items: object[]) => quoteOrder(catalog(), config, { outletId: "o1", channelId: "dine" }, items as never);

describe("an item with its own order type", () => {
  it("takes the other order type's price, container and service charge; the rest follows the order", () => {
    const q = quote([{ productId: "laksa", qty: 1 }, { productId: "laksa", qty: 2, channelId: "ta" }]);
    if (!q.ok) throw new Error(q.error);
    expect(q.lines.map((l) => [l.unitCents, l.qty, l.channelId, l.channelName, l.serviceCharge, l.pack?.name])).toEqual([[600, 1, undefined, undefined, undefined, undefined], [650, 2, "ta", "Take away", false, "Round Tub"]]);
    // 600 dine-in + 10% service on it; two at the take-away price with two containers, no service charge.
    expect(q.priced.service).toBe(60);
    expect(q.priced.total).toBe(600 + 60 + 2 * 650 + 2 * 30);
    expect(q.channel.id).toBe("dine");
  });

  it("naming the order's own type changes nothing, and the same item on both types stays two lines", () => {
    const q = quote([{ productId: "laksa", qty: 1, channelId: "dine" }, { productId: "laksa", qty: 1 }]);
    if (!q.ok) throw new Error(q.error);
    expect(q.lines).toHaveLength(1);
    expect(q.lines[0]).toMatchObject({ qty: 2, unitCents: 600 });
  });

  it("refuses an order type that does not exist, is switched off, or does not sell the item", () => {
    expect(quote([{ productId: "laksa", qty: 1, channelId: "nope" }])).toMatchObject({ ok: false, error: "unknown_channel", productId: "laksa" });
    expect(quote([{ productId: "laksa", qty: 1, channelId: "old" }])).toMatchObject({ ok: false, error: "channel_off" });
    expect(quote([{ productId: "tea", qty: 1, channelId: "ta" }])).toMatchObject({ ok: false, error: "unavailable", productId: "tea" });
  });
});
