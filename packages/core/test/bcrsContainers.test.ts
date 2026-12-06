import { describe, expect, it } from "vitest";
import {
  DEFAULT_PRICING, PRESETS, containersPer, depositContainers, newId, payMineShares, plainText, priceOrder, receipt, reduceOrder, tabTotals, tabUnits, toDisplayState,
  type OrderEvent,
} from "../src/index.js";

// TengSern, 5 Dec 2026: a Red Bull 6-pack carries six container deposits (6 × S$0.10), not one.
describe("BCRS deposit on packs (containers per item)", () => {
  it("charges the deposit on every container of every pack", () => {
    const r = priceOrder({ lines: [{ name: "Red Bull 6-pack", unitCents: 1200, qty: 2, bcrs: true, bcrsUnits: 6 }, { name: "Coke can", unitCents: 250, qty: 1, bcrs: true }], fulfilment: "takeaway", config: DEFAULT_PRICING });
    expect(r.bcrs).toBe(130); // 2 packs × 6 + 1 can = 13 containers
    expect(r.total).toBe(2650 + 130 + r.gst);
  });

  it("no deposit without the setting, whatever the count; a bad count is 1", () => {
    expect(depositContainers({ name: "Chips", qty: 3, bcrs: false, bcrsUnits: 6 })).toBe(0);
    expect(containersPer(0)).toBe(1);
    expect(containersPer(2.5)).toBe(1);
    expect(containersPer(100)).toBe(1);
    expect(containersPer("6")).toBe(1);
    expect(containersPer(24)).toBe(24);
  });

  it("tabs and Pay mine charge each person for the containers on their own items", () => {
    const lines = [
      { id: "1", name: "Red Bull 6-pack", unitCents: 1200, qty: 1, owner: "a", bcrs: true, bcrsUnits: 6 },
      { id: "2", name: "Coke can", unitCents: 250, qty: 2, owner: "b", bcrs: true },
    ];
    expect(tabTotals(lines, { serviceCharge: false }).bcrs).toBe(80);
    const shares = payMineShares(lines, { serviceCharge: false });
    expect(shares.a!.bcrs).toBe(60);
    expect(shares.b!.bcrs).toBe(20);
    const units = tabUnits([{ lineId: "l1", round: 1, name: "Red Bull 6-pack", unitCents: 1200, qty: 2, ownerId: "a", bcrs: true, bcrsUnits: 6 }], { serviceCharge: false } as never);
    expect(units.map((u) => u.deposit)).toEqual([60, 60]);
  });

  const config = PRESETS.fastServe("b", "B", "O");
  function order(bcrsUnits?: number) {
    const orderId = newId();
    const base = { orderId, deviceId: "A" };
    const ev: OrderEvent[] = [
      { ...base, id: "e1", ts: 1, seq: 1, type: "OrderOpened", fulfilment: "takeaway", channelId: "take", channelName: "Take away", serviceCharge: false },
      { ...base, id: "e2", ts: 2, seq: 2, type: "ItemAdded", lineId: "l1", productId: "rb6", name: "Red Bull 6-pack", unitCents: 1200, qty: 2, bcrs: true, ...(bcrsUnits !== undefined ? { bcrsUnits } : {}) },
    ];
    return reduceOrder(orderId, ev)!;
  }

  it("the order line keeps the count it was sold with, and the receipt and customer display show the containers", () => {
    const o = order(6);
    expect(o.lines[0]!.bcrsUnits).toBe(6);
    const text = plainText(receipt(o, config, { merchantName: "B", outletName: "O", now: Date.UTC(2026, 11, 5, 4) }), 42).join("\n");
    expect(text).toMatch(/BCRS Deposit Charge x12\s+S\$1\.20 Z/);
    expect(text).toMatch(/Total BCRS Deposit x12\s+S\$1\.20 Z/);
    const d = toDisplayState(o, config);
    expect(d.lines[0]).toMatchObject({ deposit: true, containers: 12 });
  });

  it("an order from before this setting (no count) is unchanged: one container per unit", () => {
    const o = order();
    expect(o.lines[0]!.bcrsUnits).toBeUndefined();
    expect(plainText(receipt(o, config, { merchantName: "B", outletName: "O", now: Date.UTC(2026, 11, 5, 4) }), 42).join("\n")).toMatch(/BCRS Deposit Charge x2\s+S\$0\.20 Z/);
  });
});
