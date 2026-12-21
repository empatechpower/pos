import { describe, expect, it } from "vitest";
import { DEFAULT_PRICING, blockedFor, fulfilmentOf, menuFor, newId, orderTotals, pricebookChain, reduceOrder, resolvePrice, validateCatalog, PRESETS, type Catalog, type OrderEvent } from "../src/index.js";

/** The McDonald's example from the client: same cone, S$1.70 at Regal, S$2.20 at LIDO. */
const catalog = (): Catalog => ({
  version: 1,
  defaultPricebookId: "std",
  products: [
    { id: "cone", name: "Hershey's Cone", category: "Dessert" },
    { id: "burger", name: "Burger", category: "Mains" },
    { id: "shake", name: "Shake", category: "Drinks" },
  ],
  pricebooks: [
    { id: "std", name: "Standard", missing: "show", prices: { cone: 170, burger: 500, shake: 300 } },
    { id: "lido", name: "LIDO", missing: "show", prices: { cone: 220 } },
    { id: "grab", name: "Grab", missing: "show", prices: { cone: 250, burger: 650 } },
    { id: "event", name: "Movie event", missing: "hide", prices: { cone: 100 } },
  ],
  channels: [
    { id: "dine", name: "Dine in", kind: "dine_in", serviceCharge: true, active: true },
    { id: "take", name: "Take away", kind: "takeaway", serviceCharge: false, active: true },
    { id: "grab", name: "Grab", kind: "delivery", serviceCharge: false, active: true },
    { id: "movie", name: "Movie Event", kind: "other", serviceCharge: false, active: true },
  ],
  assignments: [
    { pricebookId: "lido", outletId: "LIDO" },
    { pricebookId: "grab", channelId: "grab" },
    { pricebookId: "event", channelId: "movie" },
  ],
});

const price = (c: Catalog, product: string, outletId: string, channelId: string) => resolvePrice(c, product, { outletId, channelId })?.priceCents ?? null;

describe("resolvePrice", () => {
  it("the same item costs S$1.70 at Regal and S$2.20 at LIDO", () => {
    const c = catalog();
    expect(price(c, "cone", "Regal", "take")).toBe(170);
    expect(price(c, "cone", "LIDO", "take")).toBe(220);
  });

  it("an item missing from the winning pricebook is not sold: no fallback to another book (A-1)", () => {
    expect(price(catalog(), "burger", "LIDO", "take")).toBeNull();
    expect(price(catalog(), "cone", "LIDO", "take")).toBe(220);
  });

  it("blockedFor lists unpriced items only when the book says show", () => {
    const c = catalog();
    expect(blockedFor(c, { outletId: "LIDO", channelId: "take" }).map((p) => p.id).sort()).toEqual(["burger", "shake"]);
    expect(blockedFor(c, { outletId: "Regal", channelId: "movie" })).toEqual([]); // movie is set to hide
  });

  it("a channel pricebook applies at every outlet", () => {
    const c = catalog();
    expect(price(c, "burger", "Regal", "grab")).toBe(650);
    expect(price(c, "burger", "LIDO", "grab")).toBe(650);
    expect(price(c, "shake", "Regal", "grab")).toBeNull(); // grab has no shake price
  });

  it("channel beats outlet when only one is set", () => {
    // LIDO prices the cone at 220, but Grab (channel) says 250 everywhere
    expect(price(catalog(), "cone", "LIDO", "grab")).toBe(250);
  });

  it("outlet + channel together beat channel alone and outlet alone", () => {
    const c = catalog();
    c.pricebooks.push({ id: "lido-grab", name: "LIDO Grab", missing: "show", prices: { cone: 275 } });
    c.assignments.push({ pricebookId: "lido-grab", outletId: "LIDO", channelId: "grab" });
    expect(price(c, "cone", "LIDO", "grab")).toBe(275);
    expect(price(c, "cone", "Regal", "grab")).toBe(250); // other outlets unaffected
  });

  it("a pricebook set to hide removes products it does not price (not sold in that channel)", () => {
    const c = catalog();
    expect(price(c, "cone", "Regal", "movie")).toBe(100);
    expect(price(c, "burger", "Regal", "movie")).toBeNull();
    expect(menuFor(c, { outletId: "Regal", channelId: "movie" }).map((m) => m.id)).toEqual(["cone"]);
  });

  it("changing the default pricebook changes what unassigned contexts pay", () => {
    const c = catalog();
    c.defaultPricebookId = "grab";
    expect(price(c, "burger", "Regal", "take")).toBe(650);
  });

  it("a price of 0 is a real price, not a missing one", () => {
    const c = catalog();
    c.pricebooks[0]!.prices.shake = 0;
    expect(price(c, "shake", "Regal", "take")).toBe(0);
  });

  it("unknown products and unknown contexts do not throw", () => {
    const c = catalog();
    expect(price(c, "nope", "Regal", "take")).toBeNull();
    expect(price(c, "cone", "Nowhere", "no-such-channel")).toBe(170);
  });

  it("the chain lists most specific first, once each", () => {
    const c = catalog();
    expect(pricebookChain(c, { outletId: "LIDO", channelId: "grab" }).map((b) => b.id)).toEqual(["grab", "lido", "std"]);
    expect(pricebookChain(c, { outletId: "Regal", channelId: "take" }).map((b) => b.id)).toEqual(["std"]);
  });
});

describe("menuFor", () => {
  it("lists the whole menu with the context's prices", () => {
    const m = menuFor(catalog(), { outletId: "LIDO", channelId: "take" });
    expect(Object.fromEntries(m.map((x) => [x.id, x.priceCents]))).toEqual({ cone: 220 });
  });
});

describe("validateCatalog", () => {
  it("accepts a good catalog", () => expect(validateCatalog(catalog())).toEqual([]));

  it("rejects broken references and bad prices", () => {
    const c = catalog();
    c.defaultPricebookId = "ghost";
    c.assignments.push({ pricebookId: "ghost", channelId: "take" }, { pricebookId: "std" });
    c.pricebooks[0]!.prices.cone = -5;
    c.pricebooks[0]!.prices.burger = 4.5;
    c.pricebooks[0]!.prices.unknown = 100;
    expect(validateCatalog(c).length).toBeGreaterThanOrEqual(6);
  });

});

describe("channels on orders", () => {
  const reduce = (events: OrderEvent[]) => reduceOrder(events[0]!.orderId, events)!;
  const open = (extra: Partial<Extract<OrderEvent, { type: "OrderOpened" }>>): OrderEvent[] => {
    const orderId = newId();
    const base = { orderId, deviceId: "A", ts: 1, seq: 1 };
    return [
      { ...base, id: "e1", type: "OrderOpened", fulfilment: "takeaway", ...extra } as OrderEvent,
      { ...base, id: "e2", seq: 2, ts: 2, type: "ItemAdded", lineId: "l1", productId: "burger", name: "Burger", unitCents: 1000, qty: 1 } as OrderEvent,
    ];
  };
  const config = PRESETS.fastServe("b", "B", "O");

  it("a channel can switch the service charge on regardless of fulfilment", () => {
    const order = reduce(open({ channelId: "movie", channelName: "Movie Event", serviceCharge: true }));
    expect(order.channelName).toBe("Movie Event");
    expect(orderTotals(order, config).service).toBe(80);
  });

  it("a channel can switch it off even for dine-in", () => {
    const order = reduce(open({ fulfilment: "dine_in", channelId: "x", serviceCharge: false }));
    expect(orderTotals(order, config).service).toBe(0);
  });

  it("orders from before channels still follow the old dine-in rule", () => {
    const dine = reduce(open({ fulfilment: "dine_in" }));
    const take = reduce(open({ fulfilment: "takeaway" }));
    expect(orderTotals(dine, config).service).toBe(80);
    expect(orderTotals(take, config).service).toBe(0);
    expect(DEFAULT_PRICING.serviceRate).toBe(0.08);
  });

  it("other channels are recorded as take-away for older screens", () => {
    expect(fulfilmentOf("other")).toBe("takeaway");
    expect(fulfilmentOf("dine_in")).toBe("dine_in");
  });
});

describe("member prices", () => {
  const cat = (extra: object = {}): import("../src/catalog.js").Catalog => ({
    version: 1, defaultPricebookId: "std",
    products: [{ id: "kaya", name: "Kaya Toast", category: "Toast" }, { id: "tea", name: "Tea", category: "Drinks" }],
    pricebooks: [{ id: "std", name: "Standard", missing: "hide", prices: { kaya: 200, tea: 150 }, memberPrices: { kaya: 180 } }],
    channels: [{ id: "dine", name: "Dine in", kind: "dine_in", serviceCharge: false, active: true }],
    assignments: [], ...extra,
  } as import("../src/catalog.js").Catalog);
  it("an item with a member price says so; one without does not", async () => {
    const { menuFor, basePriceFor } = await import("../src/catalog.js");
    const menu = menuFor(cat(), { outletId: "o", channelId: "dine" });
    const kaya = menu.find((m) => m.id === "kaya")!, tea = menu.find((m) => m.id === "tea")!;
    expect(kaya).toMatchObject({ priceCents: 200, memberPriceCents: 180 });
    expect(tea.memberPriceCents).toBeUndefined();
    expect(basePriceFor(kaya, true)).toBe(180);
    expect(basePriceFor(kaya, false)).toBe(200);
    expect(basePriceFor(tea, true)).toBe(150);
  });
  it("priced for a member, the menu and an order both use the member price and keep the usual one beside it", async () => {
    const { menuFor } = await import("../src/catalog.js");
    const { quoteOrder } = await import("../src/shop.js");
    const { PRESETS } = await import("../src/config.js");
    const kaya = menuFor(cat(), { outletId: "o", channelId: "dine", member: true }).find((m) => m.id === "kaya")!;
    expect(kaya).toMatchObject({ priceCents: 180, listPriceCents: 200 });
    const guest = menuFor(cat(), { outletId: "o", channelId: "dine" }).find((m) => m.id === "kaya")!;
    expect(guest.priceCents).toBe(200);
    expect(guest.listPriceCents).toBeUndefined();
    const config = PRESETS.fastServe("m", "Shop", "o");
    config.pricing = { ...config.pricing, serviceOn: false };
    const items = [{ productId: "kaya", qty: 2 }, { productId: "tea", qty: 1 }];
    const asMember = quoteOrder(cat(), config, { outletId: "o", channelId: "dine", member: true }, items);
    const asGuest = quoteOrder(cat(), config, { outletId: "o", channelId: "dine" }, items);
    expect(asMember.ok && asMember.priced.subtotal).toBe(510);
    expect(asGuest.ok && asGuest.priced.subtotal).toBe(550);
  });
  it("a promotion already below the member price wins: the member price never raises what anyone pays", async () => {
    const { menuFor, basePriceFor } = await import("../src/catalog.js");
    const now = Date.now();
    const promo = cat({ overrides: [{ id: "p1", title: "Happy hour", productId: "kaya", priceCents: 150, startsAt: now - 1000, endsAt: now + 100000 }] });
    const kaya = menuFor(promo, { outletId: "o", channelId: "dine" }).find((m) => m.id === "kaya")!;
    expect(kaya.priceCents).toBe(150);
    expect(kaya.memberPriceCents).toBeUndefined();
    expect(basePriceFor(kaya, true)).toBe(150);
  });
});

describe("a barcode on each variant", () => {
  const cat = (): import("../src/catalog.js").Catalog => ({
    version: 1, defaultPricebookId: "std",
    products: [
      { id: "coffee", name: "Coffee", category: "Drinks", barcode: "9000000000001", options: [
        { id: "size", name: "Size", kind: "single", required: true, variant: true, choices: [{ id: "s", name: "Small", priceCents: 0, default: true, barcode: "9000000000011" }, { id: "l", name: "Large", priceCents: 100, barcode: "9000000000012" }] },
        { id: "extra", name: "Extras", kind: "multi", required: false, choices: [{ id: "shot", name: "Extra shot", priceCents: 80 }] },
      ] },
      { id: "tea", name: "Tea", category: "Drinks" },
    ],
    pricebooks: [{ id: "std", name: "Standard", missing: "hide", prices: { coffee: 300, tea: 200 } }],
    channels: [{ id: "dine", name: "Dine in", kind: "dine_in", serviceCharge: false, active: true }],
    assignments: [],
  } as import("../src/catalog.js").Catalog);
  it("a variant's code finds the item as that variant, with the usual defaults for the rest; the item's own code finds the item", async () => {
    const { findByBarcode, menuFor } = await import("../src/catalog.js");
    const menu = menuFor(cat(), { outletId: "o", channelId: "dine" });
    const large = findByBarcode(menu, "9000000000012")!;
    expect(large.item.id).toBe("coffee");
    expect(large.variant).toEqual([{ groupId: "size", choiceId: "l" }]);
    expect(findByBarcode(menu, "9000000000001")).toMatchObject({ item: { id: "coffee" } });
    expect(findByBarcode(menu, "9000000000001")!.variant).toBeUndefined();
    expect(findByBarcode(menu, "nope")).toBeNull();
  });
  it("an item carries as many barcodes as it needs, and any of them finds it", async () => {
    const { findAllByBarcode, codesOf, tidyBarcodes, splitBarcodes } = await import("../src/catalog.js");
    const c = cat();
    // A drink bought from 50 origins: 50 codes on the one item.
    const fifty = Array.from({ length: 50 }, (_, i) => `88800000${String(i).padStart(5, "0")}`);
    c.products[0]!.moreBarcodes = fifty;
    c.products[0]!.options![0]!.choices[1]!.moreBarcodes = ["LARGE-MY", "LARGE-TH"];
    expect(validateCatalog(c)).toEqual([]);
    const menu = menuFor(c, { outletId: "o", channelId: "dine" });
    expect(codesOf(menu.find((m) => m.id === "coffee"))).toHaveLength(51);
    for (const code of [fifty[0]!, fifty[49]!, "9000000000001"]) expect(findAllByBarcode(menu, code).map((x) => x.item.id)).toEqual(["coffee"]);
    expect(findAllByBarcode(menu, "large-th")[0]).toMatchObject({ item: { id: "coffee" }, code: "LARGE-TH", variant: [{ groupId: "size", choiceId: "l" }] });
    expect(findAllByBarcode(menu, "nope")).toEqual([]);
    // A list as typed or read from a sheet: blanks and repeats go, the order stays; something that is not a barcode is named.
    expect(tidyBarcodes(splitBarcodes("888001, 888002;888001 | 888003\n888002"))).toEqual({ codes: ["888001", "888002", "888003"] });
    expect(tidyBarcodes(["888001", "a b"])).toEqual({ codes: ["888001"], bad: "a b" });
  });
  it("the same barcode may be on several items: all of them are found, for the cashier to choose", async () => {
    const { findAllByBarcode, findByBarcode } = await import("../src/catalog.js");
    const c = cat();
    c.products[1]!.barcode = "9000000000012"; // also the Large coffee's own code
    c.products[1]!.moreBarcodes = ["9000000000001"]; // also the coffee's own code
    expect(validateCatalog(c)).toEqual([]);
    const menu = menuFor(c, { outletId: "o", channelId: "dine" });
    const both = findAllByBarcode(menu, "9000000000012");
    expect(both.map((x) => x.item.id).sort()).toEqual(["coffee", c.products[1]!.id].sort());
    expect(both.find((x) => x.item.id === "coffee")!.variant).toEqual([{ groupId: "size", choiceId: "l" }]);
    expect(findAllByBarcode(menu, "9000000000001")).toHaveLength(2);
    expect(findByBarcode(menu, "9000000000012")).not.toBeNull(); // the old single answer is the first of them
  });
  it("inside one item a code still means one thing, and only a variant carries one", async () => {
    const { validateCatalog } = await import("../src/catalog.js");
    expect(validateCatalog(cat())).toEqual([]);
    const clash = cat();
    clash.products[0]!.moreBarcodes = ["9000000000012"]; // the item itself and its Large size
    expect(validateCatalog(clash).join(" ")).toContain("is on both");
    const wrong = cat();
    wrong.products[0]!.options![1]!.choices[0]!.barcode = "9000000000099";
    expect(validateCatalog(wrong).join(" ")).toContain("only a variant has one");
  });
});
