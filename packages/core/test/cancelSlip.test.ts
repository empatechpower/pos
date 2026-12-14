import { describe, expect, it } from "vitest";
import { planOrderPrints, reduceOrder, type BusinessConfig, type OrderEvent } from "../src/index.js";
import { PRESETS } from "../src/config.js";

const base = PRESETS.fastServe("b", "Shop", "o1");
const config: BusinessConfig = { ...base, paymentTiming: "postpay", pricing: { ...base.pricing, gstOn: false, serviceOn: false } };
let seq = 0;
const ev = (body: Record<string, unknown>): OrderEvent => ({ id: `e${++seq}`, orderId: "o", deviceId: "d", ts: 1000 + seq, ...body }) as unknown as OrderEvent;
const opened = () => ev({ type: "OrderOpened", fulfilment: "dine_in", channelId: "di", channelName: "Dine in", serviceCharge: false, queueNumber: "007" });
const item = (lineId: string, productId: string, name: string, qty: number) => ev({ type: "ItemAdded", lineId, productId, name, unitCents: 500, qty, bcrs: false });
const category: Record<string, string> = { laksa: "Noodles", teh: "Drinks" };
const printers = [
  { id: "hot", roles: ["kitchen" as const], categories: [], cutMode: "grouped" as const, showQueue: true, labelWidthMm: null, labelHeightMm: null },
  { id: "bar", roles: ["kitchen" as const], categories: ["Drinks"], cutMode: "grouped" as const, showQueue: true, labelWidthMm: null, labelHeightMm: null },
];
const plan = (events: OrderEvent[], sent: string[]) =>
  planOrderPrints(reduceOrder("o", events)!, printers, { config, print: { merchantName: "Shop", outletName: "o1", now: 0 }, categoryOf: (id) => category[id] ?? "", sent: { kitchen: new Set(sent), label: new Set() }, hash: (x) => x });
const text = (j: { doc?: { blocks: Array<{ t: string; text?: string }> } }) => (j.doc?.blocks ?? []).map((b) => b.text ?? "").join("\n");
const kitchenMarks = (p: ReturnType<typeof plan>) => p.marks.filter((m) => m.docType === "kitchen").map((m) => m.lineId);

describe("the kitchen printer is told when something it printed is cancelled (Kickoff C8.2)", () => {
  const start = () => [opened(), item("l0", "laksa", "Laksa", 3), item("l1", "teh", "Teh", 1)];
  const sendAll = (events: OrderEvent[]) => { const p = plan(events, []); expect(p.jobs).toHaveLength(2); return kitchenMarks(p); };

  it("remembers how many of each item the kitchen was sent", () => {
    expect(sendAll(start())).toEqual(expect.arrayContaining(["l0", "l1", "qty:l0:3", "qty:l1:1"]));
  });

  it("a voided item prints a slip only on the printer that printed it, once", () => {
    const events = start();
    const sent = sendAll(events);
    events.push(ev({ type: "LineVoided", lineId: "l1", reason: "Customer changed mind", approvedBy: "m", approvedByName: "Mia" }));
    const p = plan(events, sent);
    expect(p.jobs.map((j) => j.printerId)).toEqual(["bar"]);
    expect(text(p.jobs[0]!)).toContain("ITEM CANCELLED");
    expect(text(p.jobs[0]!)).toContain("1 x Teh");
    expect(text(p.jobs[0]!)).not.toContain("Laksa");
    expect(plan(events, [...sent, ...kitchenMarks(p)]).jobs).toHaveLength(0);
  });

  it("a quantity brought down says how many to stop, and a further cut says only the difference", () => {
    const events = start();
    let sent = sendAll(events);
    events.push(ev({ type: "ItemQtySet", lineId: "l0", qty: 2 }));
    let p = plan(events, sent);
    expect(p.jobs.map((j) => j.printerId)).toEqual(["hot"]);
    expect(text(p.jobs[0]!)).toContain("1 x Laksa");
    sent = [...sent, ...kitchenMarks(p)];
    events.push(ev({ type: "ItemQtySet", lineId: "l0", qty: 0 }));
    p = plan(events, sent);
    expect(text(p.jobs[0]!)).toContain("2 x Laksa");
    expect(plan(events, [...sent, ...kitchenMarks(p)]).jobs).toHaveLength(0);
  });

  it("a voided order tells every printer, with what each had", () => {
    const events = start();
    const sent = sendAll(events);
    events.push(ev({ type: "OrderVoided", reason: "Walked out", approvedBy: "m", approvedByName: "Mia" }));
    const p = plan(events, sent);
    expect(p.jobs.map((j) => j.printerId).sort()).toEqual(["bar", "hot"]);
    const hot = text(p.jobs.find((j) => j.printerId === "hot")!);
    expect(hot).toContain("ORDER CANCELLED");
    expect(hot).toContain("3 x Laksa");
    expect(hot).not.toContain("Teh");
    expect(plan(events, [...sent, ...kitchenMarks(p)]).jobs).toHaveLength(0);
  });

  it("an item voided first is not listed again when the order is voided later", () => {
    const events = start();
    let sent = sendAll(events);
    events.push(ev({ type: "LineVoided", lineId: "l1", reason: "x", approvedBy: "m", approvedByName: "Mia" }));
    sent = [...sent, ...kitchenMarks(plan(events, sent))];
    events.push(ev({ type: "OrderVoided", reason: "x", approvedBy: "m", approvedByName: "Mia" }));
    const p = plan(events, sent);
    expect(p.jobs.map((j) => j.printerId)).toEqual(["hot"]);
  });

  it("nothing is printed for an order that was never sent, one finished before it was voided, or one merged into another table", () => {
    const unsent = [...start(), ev({ type: "OrderVoided", reason: "x", approvedBy: "m", approvedByName: "Mia" })];
    expect(plan(unsent, []).jobs).toHaveLength(0);
    const done = start();
    const sent = sendAll(done);
    done.push(ev({ type: "StageSet", stage: "completed" }), ev({ type: "OrderVoided", reason: "Refund", approvedBy: "m", approvedByName: "Mia" }));
    expect(plan(done, sent).jobs).toHaveLength(0);
    const merged = start();
    const sent2 = sendAll(merged);
    merged.push(ev({ type: "OrderMerged", into: "o2" }));
    expect(plan(merged, sent2).jobs).toHaveLength(0);
  });

  it("a void more than three hours after the food was sent prints nothing in the kitchen", () => {
    const events = start();
    const sent = sendAll(events);
    const late = ev({ type: "OrderVoided", reason: "Refund next day", approvedBy: "m", approvedByName: "Mia" });
    expect(plan([...events, { ...late, ts: late.ts + 3 * 60 * 60 * 1000 + 60_000 }], sent).jobs).toHaveLength(0);
    expect(plan([...events, { ...late, ts: late.ts + 2 * 60 * 60 * 1000 }], sent).jobs).toHaveLength(2);
  });

  it("an order sent before quantities were kept still gets its cancellation", () => {
    const events = [...start(), ev({ type: "OrderVoided", reason: "x", approvedBy: "m", approvedByName: "Mia" })];
    const p = plan(events, ["l0", "l1"]);
    expect(text(p.jobs.find((j) => j.printerId === "hot")!)).toContain("3 x Laksa");
  });
});
