import { describe, expect, it } from "vitest";
import { PRESETS, placeQuote, plainText, quoteOrder, reduceOrder, returnSimulationDoc, simulateReturn, simulationCode, type Catalog, type OrderEvent, type Promotion } from "../src/index.js";

// Promotion Engine handbook, section 7 and test section K: void-and-re-ring, worked out without committing anything.
const NOW = Date.UTC(2026, 11, 8, 4);
const b3: Promotion = { id: "b3", name: "Buy 2 Get 1 Free drinks", mechanic: { kind: "bxgy", buy: 2, get: 1, percentOff: 100, freeRule: "cheapest" }, target: { categories: ["Drinks"] }, stackable: true, funder: { kind: "merchant" }, startsAt: 0, status: "active" };
const half: Promotion = { id: "half", name: "50% off day", mechanic: { kind: "discount", scope: "bill", percent: 50 }, stackable: true, funder: { kind: "merchant" }, startsAt: 0, status: "active" };
const catalog = (promotions: Promotion[]): Catalog => ({
  version: 1,
  defaultPricebookId: "std",
  products: [{ id: "coffee", name: "Coffee", category: "Drinks" }, { id: "juice", name: "Juice", category: "Drinks" }, { id: "coke", name: "Coke", category: "Drinks" }],
  pricebooks: [{ id: "std", name: "Standard", missing: "show", prices: { coffee: 500, juice: 400, coke: 200 } }],
  channels: [{ id: "take", name: "Take away", kind: "takeaway", serviceCharge: false, active: true }],
  assignments: [],
  promotions,
});
const config = PRESETS.fastServe("b", "B", "O");
config.pricing.gstOn = false;

/** A paid order, placed through the same quote the shop uses. */
function paidOrder(cat: Catalog, items: string[]) {
  const q = quoteOrder(cat, config, { outletId: "O", channelId: "take", at: NOW }, items.map((productId) => ({ productId, qty: 1 })));
  if (!q.ok) throw new Error(q.error);
  const placed = placeQuote(q);
  const base = { orderId: "o1", deviceId: "A" };
  let seq = 0;
  const ev = [
    { ...base, id: "e0", ts: NOW, seq: ++seq, type: "OrderOpened", fulfilment: "takeaway", channelId: "take", channelName: "Take away", serviceCharge: false, queueNumber: "1001" },
    ...placed.lines.map((l, i) => ({ ...base, id: `i${i}`, ts: NOW, seq: ++seq, type: "ItemAdded", lineId: l.lineId, productId: l.productId, name: l.name, unitCents: l.unitCents, qty: l.qty })),
    { ...base, id: "p", ts: NOW, seq: ++seq, type: "PromotionsApplied", applied: placed.promos },
    { ...base, id: "pay", ts: NOW, seq: ++seq, type: "PaymentRecorded", paymentId: "p1", method: "cash", amountCents: q.priced.total, confirmed: true },
  ] as unknown as OrderEvent[];
  return { order: reduceOrder("o1", ev)!, paid: q.priced.total };
}
const lineOf = (o: ReturnType<typeof paidOrder>["order"], productId: string) => o.lines.find((l) => l.productId === productId)!.lineId;

describe("K. refunds: void-and-re-ring", () => {
  it("K1: a partial return re-prices the kept items fresh; 2.00 goes back, no top-up", () => {
    const cat = catalog([b3]);
    const { order, paid } = paidOrder(cat, ["coffee", "juice", "coke"]);
    expect(paid).toBe(900);
    const r = simulateReturn(order, [{ lineId: lineOf(order, "juice"), qty: 1 }], cat, config, { outletId: "O", at: NOW });
    if (!r.ok) throw new Error(r.error);
    expect(r.sim).toMatchObject({ refundCents: 900, newTotalCents: 700, refundDueCents: 200, topUpCents: 0, promos: [] });
    expect(r.sim.kept.map((k) => [k.name, k.qty, k.unitCents])).toEqual([["Coffee", 1, 500], ["Coke", 1, 200]]);
    const text = plainText(returnSimulationDoc(r.sim, { merchantName: "B", outletName: "O", now: NOW, billNo: "1001" }), 42).join("\n");
    expect(text.match(/SIMULATION - NOT A RECEIPT/g)).toHaveLength(2);
    expect(text).toMatch(/Refund of the original bill\s+S\$9\.00/);
    expect(text).toMatch(/New bill total\s+S\$7\.00/);
    expect(text).toMatch(/REFUNDED TO YOU\s+S\$2\.00/);
    expect(text).toMatch(/Top-up\s+S\$0\.00/);
    expect(text).toContain("signature");
    expect(text).toContain(simulationCode(r.sim.fingerprint));
  });

  it("K5: the promotion has ended since, so the customer tops up 0.50, and the slip says so", () => {
    const { order, paid } = paidOrder(catalog([half]), ["coffee", "juice"]);
    expect(paid).toBe(450);
    const r = simulateReturn(order, [{ lineId: lineOf(order, "juice"), qty: 1 }], catalog([]), config, { outletId: "O", at: NOW });
    if (!r.ok) throw new Error(r.error);
    expect(r.sim).toMatchObject({ refundCents: 450, newTotalCents: 500, topUpCents: 50, refundDueCents: 0 });
    expect(plainText(returnSimulationDoc(r.sim, { merchantName: "B", outletName: "O", now: NOW }), 42).join("\n")).toMatch(/YOU PAY \(top-up\)\s+S\$0\.50/);
  });

  it("a full refund has no new bill; today's price applies to what is kept; the code changes when the figures do", () => {
    const cat = catalog([b3]);
    const { order } = paidOrder(cat, ["coffee", "juice", "coke"]);
    const all = simulateReturn(order, order.lines.map((l) => ({ lineId: l.lineId, qty: 1 })), cat, config, { outletId: "O", at: NOW });
    expect(all.ok && all.sim).toMatchObject({ kept: [], newTotalCents: 0, refundDueCents: 900, priced: null });
    const dearer = catalog([b3]);
    dearer.pricebooks[0]!.prices.coffee = 550;
    const a = simulateReturn(order, [{ lineId: lineOf(order, "juice"), qty: 1 }], cat, config, { outletId: "O", at: NOW });
    const b = simulateReturn(order, [{ lineId: lineOf(order, "juice"), qty: 1 }], dearer, config, { outletId: "O", at: NOW });
    expect(b.ok && b.sim.kept[0]).toMatchObject({ unitCents: 550, wasUnitCents: 500 });
    expect(a.ok && b.ok && a.sim.fingerprint !== b.sim.fingerprint).toBe(true);
  });

  it("refuses nothing returned, more than was bought, and an order already voided", () => {
    const cat = catalog([]);
    const { order } = paidOrder(cat, ["coffee"]);
    const at = { outletId: "O", at: NOW };
    expect(simulateReturn(order, [], cat, config, at)).toEqual({ ok: false, error: "nothing_returned" });
    expect(simulateReturn(order, [{ lineId: lineOf(order, "coffee"), qty: 2 }], cat, config, at)).toEqual({ ok: false, error: "bad_quantity" });
    expect(simulateReturn({ ...order, voided: { reason: "x", approvedBy: "m", approvedByName: "M", at: 1 } }, [{ lineId: lineOf(order, "coffee"), qty: 1 }], cat, config, at)).toEqual({ ok: false, error: "order_voided" });
  });
});
