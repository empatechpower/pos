import { describe, expect, it } from "vitest";
import { consumptionPlan, kitchenTicket, menuFor, orderTotals, planOrderPrints, priceOrder, productMix, quoteOrder, receipt, reduceOrder, simulateReturn, validateCatalog, type BusinessConfig, type Catalog, type OrderEvent } from "../src/index.js";
import { PRESETS } from "../src/config.js";

/** Soi19's setup from the addendum (11 Dec 2026): one price for the food on every channel, a S$0.30 container on the items packed in one. */
const catalog: Catalog = {
  version: 1, defaultPricebookId: "main",
  products: [
    { id: "wtm", name: "Original WTM", category: "Noodles", packagingProductId: "tub", stock: { basis: "finished", itemId: "wtm" } },
    { id: "rice", name: "White Rice", category: "Rice", packagingProductId: "tub" },
    { id: "wanton", name: "Fried Wanton (7pcs)", category: "Sides" },
    { id: "tub", name: "Round Tub 500ml", category: "Packaging", systemManaged: true, stock: { basis: "finished", itemId: "tub" } },
  ],
  pricebooks: [{ id: "main", name: "Main", missing: "hide", prices: { wtm: 750, rice: 160, wanton: 600, tub: 30 } }],
  channels: [
    { id: "dine", name: "Dine in", kind: "dine_in", serviceCharge: false, active: true },
    { id: "ta", name: "Take away", kind: "takeaway", serviceCharge: false, active: true },
    { id: "del", name: "Delivery", kind: "delivery", serviceCharge: false, active: true },
  ],
  assignments: [],
} as unknown as Catalog;
const base = PRESETS.fastServe("b", "Soi19", "o1");
const config: BusinessConfig = { ...base, paymentTiming: "postpay", pricing: { ...base.pricing, gstOn: false, serviceOn: false } };
const ctx = (channelId: string) => ({ outletId: "o1", channelId });
const text = (doc: { blocks: Array<{ t: string; text?: string; left?: string; right?: string }> }) => doc.blocks.map((b) => b.text ?? `${b.left ?? ""} ${b.right ?? ""}`).join("\n");

let seq = 0;
const ev = (orderId: string, body: Record<string, unknown>): OrderEvent => ({ id: `e${++seq}`, orderId, deviceId: "d", ts: 1000 + seq, ...body }) as unknown as OrderEvent;
function order(channelId: string, lines: Array<{ productId: string; qty: number; own?: number }>, more: Array<Record<string, unknown>> = []) {
  const menu = new Map(menuFor(catalog, ctx(channelId)).map((m) => [m.id, m]));
  const kind = catalog.channels.find((c) => c.id === channelId)!.kind;
  const events = [
    ev("o", { type: "OrderOpened", fulfilment: kind, channelId, channelName: channelId, serviceCharge: false, queueNumber: "007" }),
    ...lines.map((l, i) => { const m = menu.get(l.productId)!; return ev("o", { type: "ItemAdded", lineId: `l${i}`, productId: m.id, name: m.name, unitCents: m.priceCents, qty: l.qty, bcrs: false, ...(m.pack ? { pack: { ...m.pack, ...(l.own ? { own: l.own } : {}) } } : {}) }); }),
    ...more.map((b) => ev("o", b)),
  ];
  return reduceOrder("o", events)!;
}

describe("take-away packaging (addendum of 11 Dec 2026)", () => {
  it("the menu hides containers and attaches one to linked items on take-away only", () => {
    expect(validateCatalog(catalog)).toEqual([]);
    expect(menuFor(catalog, ctx("ta")).map((m) => m.id)).toEqual(["wtm", "rice", "wanton"]);
    expect(menuFor(catalog, ctx("ta")).find((m) => m.id === "wtm")!.pack).toMatchObject({ productId: "tub", name: "Round Tub 500ml", unitCents: 30, per: 1 });
    expect(menuFor(catalog, ctx("ta")).find((m) => m.id === "wanton")!.pack).toBeUndefined();
    expect(menuFor(catalog, ctx("dine")).find((m) => m.id === "wtm")!.pack).toBeUndefined();
    expect(menuFor(catalog, ctx("del")).find((m) => m.id === "wtm")!.pack?.fixed).toBe(true);
  });

  it("1. basic: 2 x WTM take-away is 15.00 food + 2 x 0.30, and the kitchen reads the container under the item", () => {
    const o = order("ta", [{ productId: "wtm", qty: 2 }]);
    const t = orderTotals(o, config);
    expect(t.total).toBe(1560);
    expect(t.packaging).toEqual({ units: 2, cents: 60 });
    expect(text(kitchenTicket(o, { merchantName: "Soi19", outletName: "o1", now: 0 }))).toContain("- Round Tub 500ml x2");
  });

  it("2. partial bring-your-own: 3 units, 2 in the customer's own container", () => {
    const o = order("ta", [{ productId: "wtm", qty: 3, own: 2 }]);
    expect(orderTotals(o, config).total).toBe(2250 + 30);
    const k = text(kitchenTicket(o, { merchantName: "Soi19", outletName: "o1", now: 0 }));
    expect(k).toContain("- Round Tub 500ml x1");
    expect(k).toContain("- Bring your own container x2");
  });

  it("3. an unlinked item carries nothing anywhere", () => {
    const o = order("ta", [{ productId: "wanton", qty: 1 }, { productId: "rice", qty: 1 }]);
    expect(orderTotals(o, config).total).toBe(600 + 160 + 30);
    expect(o.lines[0]!.pack).toBeUndefined();
    const k = text(kitchenTicket(o, { merchantName: "Soi19", outletName: "o1", now: 0 }));
    expect(k.split("\n").filter((x) => x.includes("Round Tub"))).toEqual(["- Round Tub 500ml x1"]);
    expect(text(receipt(o, config, { merchantName: "Soi19", outletName: "o1", now: 0 }))).toContain("PACKAGING - ROUND TUB 500ML");
  });

  it("4. the containers follow the quantity; a bring-your-own count already set stays", () => {
    const o = order("ta", [{ productId: "wtm", qty: 2, own: 1 }], [{ type: "ItemQtySet", lineId: "l0", qty: 4 }]);
    expect(orderTotals(o, config).packaging).toEqual({ units: 3, cents: 90 });
  });

  it("5. delivery: bring-your-own is not offered and cannot be set", () => {
    const o = order("del", [{ productId: "wtm", qty: 3, own: 2 }], [{ type: "OwnContainersSet", lineId: "l0", units: 2 }]);
    expect(orderTotals(o, config).packaging).toEqual({ units: 3, cents: 90 });
    expect(text(kitchenTicket(o, { merchantName: "Soi19", outletName: "o1", now: 0 }))).not.toContain("Bring your own");
  });

  it("6. a container not produced at handover: the cashier cancels it for that unit, and the kitchen gets a correction", () => {
    const before = order("ta", [{ productId: "wtm", qty: 3, own: 2 }]);
    const target = [{ id: "k", roles: ["kitchen" as const], categories: [], cutMode: "grouped" as const }];
    const plan = (o: typeof before, sent: string[]) => planOrderPrints(o, target as never, { config: { ...config, paymentTiming: "postpay" } as BusinessConfig, print: { merchantName: "Soi19", outletName: "o1", now: 0 }, categoryOf: () => "Noodles", sent: { kitchen: new Set(sent), label: new Set() }, hash: (x) => x });
    const first = plan(before, []);
    expect(first.jobs).toHaveLength(1);
    const sent = first.marks.filter((m) => m.docType === "kitchen").map((m) => m.lineId);
    expect(plan(before, sent).jobs).toHaveLength(0);
    const after = order("ta", [{ productId: "wtm", qty: 3, own: 2 }], [{ type: "OwnContainersSet", lineId: "l0", units: 1 }]);
    expect(orderTotals(after, config).packaging).toEqual({ units: 2, cents: 60 });
    const fix = plan(after, sent);
    expect(fix.jobs).toHaveLength(1);
    const slip = text(fix.jobs[0]!.doc!);
    expect(slip).toContain("CONTAINERS UPDATED");
    expect(slip).toContain("- Round Tub 500ml x2");
    expect(slip).toContain("- Bring your own container x1");
    expect(plan(after, [...sent, ...fix.marks.map((m) => m.lineId)]).jobs).toHaveLength(0);
  });

  it("7. dine-in: no container, no sub-line", () => {
    const o = order("dine", [{ productId: "wtm", qty: 2 }]);
    expect(orderTotals(o, config).total).toBe(1500);
    expect(text(kitchenTicket(o, { merchantName: "Soi19", outletName: "o1", now: 0 }))).not.toContain("Round Tub");
  });

  it("8. stock: the containers come down once, by what the shop supplied", () => {
    const o = order("ta", [{ productId: "wtm", qty: 2 }]);
    expect(consumptionPlan(catalog, o.lines[0]!)).toEqual(expect.arrayContaining([{ itemId: "wtm", qty: 2 }, { itemId: "tub", qty: 2 }]));
    const own = order("ta", [{ productId: "wtm", qty: 3, own: 2 }]);
    expect(consumptionPlan(catalog, own.lines[0]!).find((u) => u.itemId === "tub")).toEqual({ itemId: "tub", qty: 1 });
  });

  it("9. a return re-rings the kept items with packaging worked out afresh", () => {
    const o = order("ta", [{ productId: "wtm", qty: 3, own: 2 }], [{ type: "PaymentRecorded", paymentId: "p1", method: "cash", amountCents: 2280, confirmed: true }]);
    const r = simulateReturn(o, [{ lineId: "l0", qty: 1 }], catalog, config, { outletId: "o1", at: Date.now() });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.sim.kept[0]!.pack).toMatchObject({ productId: "tub", own: 2 });
    expect(r.sim.newTotalCents).toBe(1500);
    expect(r.sim.refundDueCents).toBe(780);
  });

  it("the online quote attaches containers, and takes the customer's own count per item", () => {
    const q = quoteOrder(catalog, config, ctx("ta"), [{ productId: "wtm", qty: 3, ownContainers: 2 }, { productId: "wanton", qty: 1 }]);
    expect(q.ok && q.priced.total).toBe(2250 + 30 + 600);
    const d = quoteOrder(catalog, config, ctx("del"), [{ productId: "wtm", qty: 3, ownContainers: 2 }]);
    expect(d.ok && d.priced.packaging).toEqual({ units: 3, cents: 90 });
    expect(quoteOrder(catalog, config, ctx("dine"), [{ productId: "wtm", qty: 3, ownContainers: 2 }])).toMatchObject({ ok: true, priced: { total: 2250 } });
  });

  it("the container is taxed as its own product, and reported as its own sales", () => {
    const taxed = priceOrder({ lines: [{ name: "WTM", unitCents: 1000, qty: 1, taxGroup: "zero", pack: { productId: "tub", name: "Tub", unitCents: 100, per: 2 } }], fulfilment: "takeaway", config: { ...config.pricing, gstOn: true, gstRate: 0.09, taxGroups: { zero: { name: "Zero", rate: 0 } } } });
    expect(taxed.subtotal).toBe(1200);
    expect(taxed.gst).toBe(18);
    const o = order("ta", [{ productId: "wtm", qty: 3, own: 2 }, { productId: "rice", qty: 1 }]);
    const mix = productMix([{ ...o, stage: "completed" }], (id) => catalog.products.find((p) => p.id === id)!.category);
    expect(mix.find((r) => r.name === "Round Tub 500ml")).toMatchObject({ qty: 2, cents: 60, category: "Packaging" });
  });

  it("a channel whose price list does not price the container charges the container's own price, and can set its own (0 for none)", () => {
    const grab = (prices: Record<string, number>) => ({ ...catalog, pricebooks: [...catalog.pricebooks, { id: "grab", name: "Grab", missing: "hide", prices }], assignments: [{ channelId: "del", pricebookId: "grab" }] }) as unknown as Catalog;
    expect(menuFor(grab({ wtm: 900 }), ctx("del")).find((m) => m.id === "wtm")!.pack).toMatchObject({ productId: "tub", unitCents: 30, fixed: true });
    expect(menuFor(grab({ wtm: 900, tub: 0 }), ctx("del")).find((m) => m.id === "wtm")!.pack).toMatchObject({ productId: "tub", unitCents: 0 });
  });

  it("a container cannot be packed in a container, and a link must point at one", () => {
    const bad = { ...catalog, products: [...catalog.products, { id: "x", name: "X", category: "C", packagingProductId: "wanton" }] } as Catalog;
    expect(validateCatalog(bad).join(" ")).toContain("not set up as a container");
  });
});
