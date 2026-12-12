import { describe, expect, it } from "vitest";
import { consumptionPlan, kitchenCuts, kitchenTicket, linePacks, orderTotals, packNotes, planOrderPrints, productMix, quoteOrder, receipt, reduceOrder, replacementSaleBodies, simulateReturn, splitComboLine, validateCatalog, withoutPacks, type BusinessConfig, type Catalog, type OrderEvent, type SetPackaging } from "../src/index.js";
import { PRESETS } from "../src/config.js";

// Set meals (TengSern, 12 Dec 2026): each set says whose containers it carries on take-away: its own only (default), its parts' only, or both.

const catalog = (setPackaging?: SetPackaging) => ({
  version: 1, defaultPricebookId: "main",
  products: [
    { id: "meal", name: "Burger Meal", category: "Sets", packagingProductId: "bag", ...(setPackaging ? { setPackaging } : {}), options: [
      { id: "main", name: "Main", kind: "single", required: true, choices: [{ id: "b", name: "Burger", priceCents: 0, productId: "burger" }] },
      { id: "side", name: "Sides", kind: "qty", min: 2, max: 2, choices: [{ id: "f", name: "Fries", priceCents: 0, productId: "fries" }, { id: "s", name: "Salad", priceCents: 0, productId: "salad" }] },
      { id: "drink", name: "Drink", kind: "single", required: true, choices: [{ id: "k", name: "Coke", priceCents: 0, productId: "coke" }] },
    ] },
    { id: "burger", name: "Burger", category: "Hot", packagingProductId: "box", options: [{ id: "x", name: "Extras", kind: "multi", choices: [{ id: "egg", name: "Extra egg", priceCents: 100 }] }] },
    { id: "fries", name: "Fries", category: "Fry", packagingProductId: "cup" },
    { id: "salad", name: "Salad", category: "Cold" },
    { id: "coke", name: "Coke", category: "Drinks" },
    { id: "bag", name: "Set Box", category: "Packaging", systemManaged: true, stock: { basis: "finished", itemId: "bag" } },
    { id: "box", name: "Burger Box", category: "Packaging", systemManaged: true, stock: { basis: "finished", itemId: "box" } },
    { id: "cup", name: "Fries Cup", category: "Packaging", systemManaged: true, stock: { basis: "finished", itemId: "cup" } },
  ],
  pricebooks: [{ id: "main", name: "Main", missing: "hide", prices: { meal: 1000, burger: 700, fries: 300, salad: 300, coke: 200, bag: 50, box: 30, cup: 20 } }],
  channels: [
    { id: "dine", name: "Dine in", kind: "dine_in", serviceCharge: false, active: true },
    { id: "ta", name: "Take away", kind: "takeaway", serviceCharge: false, active: true },
    { id: "del", name: "Delivery", kind: "delivery", serviceCharge: false, active: true },
  ],
  assignments: [],
}) as unknown as Catalog;
const base = PRESETS.fastServe("b", "Shop", "o1");
const config: BusinessConfig = { ...base, paymentTiming: "postpay", pricing: { ...base.pricing, gstOn: false, serviceOn: false } };
const pick = [{ groupId: "main", choiceId: "b" }, { groupId: "side", choiceId: "f", qty: 2 }, { groupId: "drink", choiceId: "k" }];
const quote = (cat: Catalog, channelId: string, item: object) => { const q = quoteOrder(cat, config, { outletId: "o1", channelId }, [{ productId: "meal", qty: 1, options: pick, ...item }]); if (!q.ok) throw new Error(q.error); return q; };
const text = (doc: { blocks: Array<{ t: string; text?: string; left?: string; right?: string }> }) => doc.blocks.map((b) => b.text ?? `${b.left ?? ""} ${b.right ?? ""}`).join("\n");
let seq = 0;
const ev = (body: object) => ({ id: `s${++seq}`, orderId: "o", deviceId: "d", ts: 1000 + seq, ...body }) as unknown as OrderEvent;
const opened = (cat: Catalog, item: object, more: object[] = [], channelId = "ta") => {
  const l = quote(cat, channelId, item).lines[0]!;
  return reduceOrder("o", [ev({ type: "OrderOpened", fulfilment: channelId === "del" ? "delivery" : "takeaway", channelId, channelName: channelId, serviceCharge: false, queueNumber: "007" }), ev({ type: "ItemAdded", lineId: "l0", productId: l.productId, name: l.name, unitCents: l.unitCents, qty: l.qty, bcrs: false, ...(l.pack ? { pack: l.pack } : {}), options: l.options }), ...more.map(ev)])!;
};
const print = { merchantName: "M", outletName: "O", now: 0, timeZone: "Asia/Singapore" } as never;

describe("packaging on set meals", () => {
  it("the set's own container only is the default", () => {
    for (const c of [catalog(), catalog("set")]) {
      const q = quote(c, "ta", { qty: 2 });
      expect(q.priced.subtotal).toBe(2 * 1000 + 2 * 50);
      expect(packNotes(q.lines[0]!)).toEqual(["Set Box x2"]);
    }
  });
  it("the parts' containers only: each part by its own, a part with no container has none", () => {
    const q = quote(catalog("parts"), "ta", { qty: 2 });
    expect(q.priced.subtotal).toBe(2 * 1000 + 2 * 30 + 4 * 20);
    expect(packNotes(q.lines[0]!)).toEqual(["Burger: Burger Box x2", "Fries: Fries Cup x4"]);
  });
  it("both", () => {
    const q = quote(catalog("both"), "ta", { qty: 1 });
    expect(q.priced.subtotal).toBe(1000 + 50 + 30 + 40);
    expect(packNotes(q.lines[0]!)).toEqual(["Set Box x1", "Burger: Burger Box x1", "Fries: Fries Cup x2"]);
  });
  it("what the customer picks on a part is charged as ever, whatever the setting (C3.14)", () => {
    const egg = { options: [...pick, { groupId: "main>b>x", choiceId: "egg" }] };
    expect(quote(catalog(), "ta", egg).priced.subtotal).toBe(1000 + 100 + 50);
    expect(quote(catalog("parts"), "ta", egg).priced.subtotal).toBe(1000 + 100 + 30 + 40);
  });
  it("dine-in carries none; delivery carries all and takes no bring-your-own", () => {
    expect(linePacks(quote(catalog("both"), "dine", {}).lines[0]!)).toEqual([]);
    const q = quote(catalog("both"), "del", { ownContainers: 1, ownContainerParts: { "side:f": 2 } });
    expect(q.priced.subtotal).toBe(1000 + 50 + 30 + 40);
    expect(packNotes(q.lines[0]!).join()).not.toContain("Bring");
  });
  it("bring-your-own takes containers off one item at a time, never more than its units", () => {
    const q = quote(catalog("both"), "ta", { qty: 2, ownContainers: 1, ownContainerParts: { "side:f": 3, "main:b": 99, nope: 5 } });
    expect(packNotes(q.lines[0]!)).toEqual(["Set Box x1", "Bring your own container x1", "Burger: Bring your own container x2", "Fries: Fries Cup x1", "Fries: Bring your own container x3"]);
    expect(q.priced.subtotal).toBe(2000 + 50 + 20);
  });
  it("two identical lines merge and their own-container counts add up", () => {
    const one = { productId: "meal", qty: 1, options: pick, ownContainerParts: { "side:f": 1 } };
    const q = quoteOrder(catalog("parts"), config, { outletId: "o1", channelId: "ta" }, [one, one]);
    expect(q.ok && packNotes(q.lines[0]!)).toEqual(["Burger: Burger Box x2", "Fries: Fries Cup x2", "Fries: Bring your own container x2"]);
  });
  it("the order keeps it: total, stock, receipt and reports all agree", () => {
    const c = catalog("both"), o = opened(c, { ownContainerParts: { "side:f": 1 } });
    expect(orderTotals(o, config).subtotal).toBe(1000 + 50 + 30 + 20);
    expect(Object.fromEntries(consumptionPlan(c, o.lines[0]!).map((u) => [u.itemId, u.qty]))).toEqual({ bag: 1, box: 1, cup: 1 });
    expect(consumptionPlan(c, withoutPacks(o.lines[0]!))).toEqual([]);
    expect(productMix([o], () => "").filter((x) => x.category === "Packaging").map((x) => [x.name, x.qty, x.cents])).toEqual(expect.arrayContaining([["Set Box", 1, 50], ["Burger Box", 1, 30], ["Fries Cup", 1, 20]]));
    const r = text(receipt(o, config, print));
    expect(r).toContain("PACKAGING - FRIES CUP");
    expect(r).toContain("Fries: Bring your own container x1");
  });
  it("in the kitchen each part carries its own container, and the set's own is there once", () => {
    const cuts = kitchenCuts(opened(catalog("both"), { qty: 2, ownContainers: 1, ownContainerParts: { "side:f": 1 } }).lines.flatMap(splitComboLine), "grouped", () => "").map((c) => text(kitchenTicket(opened(catalog("both"), {}), print, { lines: c.lines })));
    expect(cuts.length).toBe(3);
    expect(cuts[0]).toContain("- Burger Box x2");
    expect(cuts[0]).toContain("- Burger Meal: Set Box x1");
    expect(cuts[0]).toContain("- Burger Meal: Bring your own container x1");
    expect(cuts[1]).toContain("- Fries Cup x3");
    expect(cuts[1]).toContain("- Bring your own container x1");
    expect(cuts.slice(1).join()).not.toContain("Set Box");
    expect(cuts[2]).not.toContain("x1");
    // the default: the set's own container is not repeated on every part
    expect(opened(catalog(), {}).lines.flatMap(splitComboLine).flatMap(packNotes)).toEqual(["Burger Meal: Set Box x1"]);
    // one cut a unit: every container and every own container is still there exactly once
    const unit = kitchenCuts(opened(catalog("both"), { qty: 2, ownContainers: 1, ownContainerParts: { "side:f": 1 } }).lines.flatMap(splitComboLine), "unit", () => "").flatMap((c) => c.lines.flatMap(packNotes));
    expect(unit.filter((x) => x === "Burger Meal: Set Box x1").length).toBe(1);
    expect(unit.filter((x) => x === "Burger Meal: Bring your own container x1").length).toBe(1);
    expect(unit.filter((x) => x === "Fries Cup x1").length).toBe(3);
    expect(unit.filter((x) => x === "Bring your own container x1").length).toBe(1);
  });
  it("cancelling one part's own container before payment puts its container back and corrects that part's station only", () => {
    const c = catalog("parts"), start = { ownContainerParts: { "side:f": 2 } };
    const targets = [{ id: "fry", roles: ["kitchen"], categories: ["Fry"], cutMode: "grouped", showQueue: true }, { id: "hot", roles: ["kitchen"], categories: [], cutMode: "grouped", showQueue: true }] as never;
    const x = (sent: string[]) => ({ config, print, categoryOf: (id: string) => c.products.find((p) => p.id === id)?.category ?? "", hash: (s: string) => s, sent: { kitchen: new Set(sent), label: new Set<string>() } }) as never;
    const first = planOrderPrints(opened(c, start), targets, x([]));
    const marks = first.marks.map((m) => m.lineId);
    const changed = opened(c, start, [{ type: "OwnContainersSet", lineId: "l0", part: "side:f", units: 1 }]);
    expect(orderTotals(changed, config).subtotal).toBe(1000 + 30 + 20);
    const again = planOrderPrints(changed, targets, x(marks));
    expect(again.jobs.map((j) => j.printerId)).toEqual(["fry"]);
    const fry = again.jobs.find((j) => j.printerId === "fry")!;
    expect(text((fry as unknown as { doc: { blocks: [] } }).doc)).toMatch(/CONTAINERS UPDATED[\s\S]*2 x Fries[\s\S]*Fries Cup x1[\s\S]*Bring your own container x1/);
    expect(planOrderPrints(changed, targets, x([...marks, ...again.marks.map((m) => m.lineId)])).jobs).toEqual([]);
    // a set's own container, and a part that is not there, are left alone
    expect(orderTotals(opened(c, start, [{ type: "OwnContainersSet", lineId: "l0", units: 1 }, { type: "OwnContainersSet", lineId: "l0", part: "nope", units: 1 }]), config).subtotal).toBe(1030);
  });
  it("a return re-rings the kept sets with today's setting, keeping each part's own count", () => {
    const o = opened(catalog("parts"), { qty: 3, ownContainerParts: { "side:f": 5 } }, [{ type: "PaymentRecorded", paymentId: "p", method: "cash", amountCents: 3000 + 90 + 20, confirmed: true }]);
    const back = (c: Catalog) => { const r = simulateReturn(o, [{ lineId: "l0", qty: 1 }], c, config, { outletId: "o1", at: 5000 }); if (!r.ok) throw new Error(r.error); return r.sim; };
    const sim = back(catalog("parts"));
    expect(sim.newTotalCents).toBe(2000 + 60);
    expect(packNotes(sim.kept[0]!)).toEqual(["Burger: Burger Box x2", "Fries: Bring your own container x4"]);
    const added = replacementSaleBodies(o, sim, { key: "k", gstOn: false, serviceRate: 0, carry: [] }).find((b) => b.type === "ItemAdded") as never;
    expect(packNotes(added)).toEqual(packNotes(sim.kept[0]!));
    expect(packNotes(back(catalog("set")).kept[0]!)).toEqual(["Set Box x2"]);
    expect(packNotes(back(catalog("both")).kept[0]!)[0]).toBe("Set Box x2");
  });
  it("an unknown setting is refused", () => {
    expect(validateCatalog(catalog("some" as never)).join()).toContain("a set carries");
    expect(validateCatalog(catalog("both"))).toEqual([]);
  });
});
