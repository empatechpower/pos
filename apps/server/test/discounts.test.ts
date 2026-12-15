import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PRESETS, orderTotals, reduceOrder } from "@pos/core";
import { buildApp } from "../src/app.js";
import { PgCatalogStore } from "../src/catalog.js";
import { seedCatalog } from "../src/catalogSeed.js";
import { createStaff } from "../src/auth.js";
import { createEnrollmentCode, enroll } from "../src/devices.js";
import { PgEventStore } from "../src/pgStore.js";
import { startTestDb } from "./pg.js";
import type { Db } from "../src/db/pool.js";

describe("discount rules and approvals", () => {
  const config = PRESETS.fastServe("bp", "Bailey & Patch", "EV");
  let db: Db;
  let stop: () => Promise<void>;
  let app: Awaited<ReturnType<typeof buildApp>>;
  let base = "";
  let store: PgEventStore;
  let till = { token: "", id: "" };
  let tok: Record<string, string> = {};
  let ip = 0;
  let n = 0;

  const call = async (url: string, o: { body?: unknown; bearer?: string; method?: string } = {}) => {
    const res = await fetch(base + url, {
      method: o.method ?? (o.body !== undefined ? "POST" : "GET"),
      headers: { "x-forwarded-for": `203.0.113.${++ip % 250}`, "x-device-token": till.token, ...(o.body !== undefined ? { "content-type": "application/json" } : {}), ...(o.bearer ? { authorization: `Bearer ${o.bearer}` } : {}) },
      body: o.body !== undefined ? JSON.stringify(o.body) : undefined,
    });
    const text = await res.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch {}
    return { status: res.status, json };
  };

  beforeAll(async () => {
    ({ db, stop } = await startTestDb());
    const cat = new PgCatalogStore(db, "bp");
    await cat.ensureSeeded(seedCatalog());
    store = new PgEventStore(db, "bp", "EV");
    app = await buildApp({ config, db, logger: false, store, catalog: cat, catalogAdmin: cat, trustProxy: true });
    await app.listen({ port: 0, host: "127.0.0.1" });
    base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
    const c = await createEnrollmentCode(db, { merchantId: "bp", outletId: "EV", createdBy: null });
    const e = (await enroll(db, "bp", c.code, "Till"))!;
    till = { token: e.token, id: e.device.id };
    for (const [code, name, role, pin] of [["C1", "Cat Cashier", "cashier", "3333"], ["M1", "Max Manager", "manager", "222222"]] as const) {
      await createStaff(db, { merchantId: "bp", code, name, role, pin });
      tok[code] = (await call("/api/auth/login", { body: { code, pin } })).json.token;
    }
  }, 120_000);
  afterAll(async () => { await app?.close(); await stop?.(); });

  it("the shop keeps its own list of discount reasons: tidied, kept when the limits change, and cleared by an empty list", async () => {
    const put = (body: object) => call("/api/settings/discounts", { bearer: tok.M1, method: "PUT", body: { cashierMaxPercent: 10, cashierMaxAmountCents: 500, ...body } });
    const set = await put({ reasons: ["  Staff meal ", "Birthday", "birthday", "", "Other", "Opening week"] });
    expect(set.json.reasons).toEqual(["Staff meal", "Birthday", "Opening week"]); // blanks, repeats and "Other" (always offered) dropped
    expect((await call("/api/settings/discounts", { bearer: tok.C1 })).json.reasons).toEqual(["Staff meal", "Birthday", "Opening week"]);
    expect((await put({})).json.reasons).toEqual(["Staff meal", "Birthday", "Opening week"]); // changing the limits leaves the list alone
    expect((await put({ reasons: "anything" })).status).toBe(400);
    expect((await put({ reasons: [] })).json.reasons).toBeUndefined(); // back to the built-in list
  });
  it("a reason can be a set discount with its own percentage; the percentages follow the list", async () => {
    const put = (body: object) => call("/api/settings/discounts", { bearer: tok.M1, method: "PUT", body: { cashierMaxPercent: 10, cashierMaxAmountCents: 500, ...body } });
    const set = await put({ reasons: ["EV10", "Discount", "PARTY PACKAGE"], fixed: { ev10: 10, "PARTY PACKAGE": 100, Discount: 0, Gone: 20, EV10x: 5 } });
    expect(set.json.fixed).toEqual({ EV10: 10, "PARTY PACKAGE": 100 }); // only reasons on the list, only 1 to 100; the name is the list's own spelling
    expect((await call("/api/settings/discounts", { bearer: tok.C1 })).json.fixed).toEqual({ EV10: 10, "PARTY PACKAGE": 100 });
    expect((await put({})).json.fixed).toEqual({ EV10: 10, "PARTY PACKAGE": 100 }); // changing the limits leaves them alone
    expect((await put({ reasons: ["EV10", "Discount"] })).json.fixed).toEqual({ EV10: 10 }); // a reason taken off the list takes its percentage with it
    expect((await put({ reasons: [] })).json.fixed).toBeUndefined();
  });
  it("the shop keeps its own reasons for cancelling a ticket; saving other rules leaves them alone", async () => {
    const put = (body: object) => call("/api/settings/discounts", { bearer: tok.M1, method: "PUT", body: { cashierMaxPercent: 10, cashierMaxAmountCents: 500, ...body } });
    expect((await put({ cancelReasons: [" Walked  out ", "walked out", "Other", "Kitchen closed"] })).json.cancelReasons).toEqual(["Walked out", "Kitchen closed"]);
    expect((await put({})).json.cancelReasons).toEqual(["Walked out", "Kitchen closed"]);
    expect((await call("/api/settings/discounts", { bearer: tok.C1 })).json.cancelReasons).toEqual(["Walked out", "Kitchen closed"]);
    expect((await put({ cancelReasons: "no" })).status).toBe(400);
    expect((await put({ cancelReasons: [] })).json.cancelReasons).toBeUndefined();
  });
  it("a ticket cancelled before it was sent is recorded with its reason and who did it", async () => {
    const send = (tickets: unknown, bearer = tok.C1) => call("/api/till/cancelled", { bearer, method: "POST", body: { tickets } });
    expect((await send("no")).status).toBe(400);
    const r = await send([{ reason: "Customer left", byCode: "C1", byName: "Cat Cashier", items: 2, totalCents: 1544, orderType: "Dine in", table: "Q", lines: ["1x Wing", "1x Lemon Tea"], at: 1, approvedBy: "m-1", approvedByName: "Mia Manager" }, { reason: "", items: 1 }, { reason: "Other", note: "rang up twice", unsentOnly: true, orderId: "o-1", items: 1, totalCents: 350, orderType: "Dine in", lines: ["1x Tea"], at: 2 }]);
    expect(r.json).toEqual({ ok: true, recorded: 2 }); // one with no reason is not a record
    const rows = (await db.query("SELECT action, detail FROM audit_log WHERE merchant_id='bp' AND action IN ('order.cancelled_unsent','order.unsent_items_removed') ORDER BY id")).rows;
    expect(rows.map((x) => x.action)).toEqual(["order.cancelled_unsent", "order.unsent_items_removed"]);
    expect(rows[0].detail).toMatchObject({ reason: "Customer left", byName: "Cat Cashier", items: 2, totalCents: 1544, table: "Q", lines: ["1x Wing", "1x Lemon Tea"], approvedBy: "m-1", approvedByName: "Mia Manager" });
    expect(rows[1].detail).toMatchObject({ reason: "Other", note: "rang up twice", orderId: "o-1" });
    // The manager's report reads them back, newest first; a cashier cannot.
    const rep = await call("/api/reports/cancelled", { bearer: tok.M1 });
    expect(rep.json.tickets.map((t: any) => `${t.reason}|${t.unsentOnly}|${t.totalCents}`)).toEqual(["Other|true|350", "Customer left|false|1544"]);
    expect(rep.json.tickets[1]).toMatchObject({ byName: "Cat Cashier", approvedByName: "Mia Manager", table: "Q", lines: ["1x Wing", "1x Lemon Tea"], at: 1 });
    expect((await call("/api/reports/cancelled", { bearer: tok.C1 })).status).toBe(403);
  });

  it("parked orders carried into the next shift are recorded with who allowed it", async () => {
    expect((await call("/api/till/parked-carried", { bearer: tok.C1, method: "POST", body: { orders: [] } })).status).toBe(400);
    expect((await call("/api/till/parked-carried", { bearer: tok.C1, method: "POST", body: { approvedBy: "m-1", approvedByName: "Mia Manager", orders: [{ savedAt: 5, totalCents: 378, items: 1, orderType: "Dine in", table: "32" }] } })).json).toEqual({ ok: true, recorded: 1 });
    const row = (await db.query("SELECT detail FROM audit_log WHERE merchant_id='bp' AND action='order.parked_carried'")).rows[0];
    expect(row.detail).toMatchObject({ approvedByName: "Mia Manager", orders: [{ parkedAt: 5, totalCents: 378, items: 1, orderType: "Dine in", table: "32" }] });
  });

  it("starts with sensible limits a cashier may use alone, and only a manager changes them", async () => {
    expect((await call("/api/settings/discounts", { bearer: tok.C1 })).json).toEqual({ cashierMaxPercent: 10, cashierMaxAmountCents: 500, overrideNeedsManager: true, openPriceMaxCents: 5000 });
    expect((await call("/api/settings/discounts", { bearer: tok.C1, method: "PUT", body: { cashierMaxPercent: 50, cashierMaxAmountCents: 0 } })).status).toBe(403);
    expect((await call("/api/settings/discounts", { bearer: tok.M1, method: "PUT", body: { cashierMaxPercent: 101, cashierMaxAmountCents: 0 } })).status).toBe(400);
    const set = await call("/api/settings/discounts", { bearer: tok.M1, method: "PUT", body: { cashierMaxPercent: 15, cashierMaxAmountCents: 300, overrideNeedsManager: true } });
    expect(set.json).toEqual({ cashierMaxPercent: 15, cashierMaxAmountCents: 300, overrideNeedsManager: true, openPriceMaxCents: 5000 });
    expect((await call("/api/settings/discounts", { bearer: tok.C1 })).json.cashierMaxPercent).toBe(15);
  });

  it("a notice-only item: its text is kept on the item, a customer can never order it, and clearing the text makes it ordinary again", async () => {
    const mark = (notice: string | null) => call("/api/catalog/products", { bearer: tok.M1, body: { id: "kaya-toast", name: "Kaya Toast", category: "Toast", notice } });
    const product = async () => ((await call("/api/catalog")).json.products as any[]).find((x) => x.id === "kaya-toast");
    expect((await mark("  Ask the groomer:   no price here yet. ")).status).toBe(200);
    expect((await product()).notice).toBe("Ask the groomer: no price here yet.");
    const o = await call("/api/shop/orders", { body: { channelId: "take-away", items: [{ productId: "kaya-toast", qty: 1 }] } });
    expect(o.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(o.json)).toContain("unavailable");
    // Saving something else about the item leaves the notice alone.
    expect((await call("/api/catalog/products", { bearer: tok.M1, body: { id: "kaya-toast", name: "Kaya Toast", category: "Toast" } })).status).toBe(200);
    expect((await product()).notice).toBe("Ask the groomer: no price here yet.");
    expect((await mark(null)).status).toBe(200);
    expect(await product()).not.toHaveProperty("notice");
    expect((await call("/api/shop/orders", { body: { channelId: "take-away", items: [{ productId: "kaya-toast", qty: 1 }] } })).status).toBe(200);
  });

  it("deleting an item: only someone who manages the menu may, it leaves the menu with its prices, and an item that does not exist is refused", async () => {
    const add = await call("/api/catalog/products", { bearer: tok.M1, body: { name: "Rabbit", category: "Pet Grooming", priceCents: 0 } });
    expect(add.status).toBe(200);
    const id = ((await call("/api/catalog")).json.products as any[]).filter((x) => x.name === "Rabbit").at(-1).id as string;
    expect((await call(`/api/catalog/products/${id}`, { bearer: tok.C1, method: "DELETE" })).status).toBe(403);
    const gone = await call(`/api/catalog/products/${id}`, { bearer: tok.M1, method: "DELETE" });
    expect(gone.status).toBe(200);
    const after = (await call("/api/catalog")).json;
    expect((after.products as any[]).some((x) => x.id === id)).toBe(false);
    expect((after.pricebooks as any[]).some((b) => b.prices && id in b.prices)).toBe(false);
    const again = await call(`/api/catalog/products/${id}`, { bearer: tok.M1, method: "DELETE" });
    expect(again.status).toBe(400);
    expect(JSON.stringify(again.json)).toContain("item not found");
  });

  it("an open-price item: marked on the item, never orderable by a customer, and the cashier's limit is the shop's to set", async () => {
    const mark = (on: boolean) => call("/api/catalog/products", { bearer: tok.M1, body: { id: "kaya-toast", name: "Kaya Toast", category: "Toast", openPrice: on } });
    const product = async () => ((await call("/api/catalog")).json.products as any[]).find((x) => x.id === "kaya-toast");
    expect((await mark(true)).status).toBe(200);
    expect((await product()).openPrice).toBe(true);
    const o = await call("/api/shop/orders", { body: { channelId: "take-away", items: [{ productId: "kaya-toast", qty: 1 }] } });
    expect(o.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(o.json)).toContain("unavailable");
    expect((await mark(false)).status).toBe(200);
    expect(await product()).not.toHaveProperty("openPrice");
    // The limit: kept when not sent, set when sent, refused when it is not a whole number of cents.
    const put = (body: object) => call("/api/settings/discounts", { bearer: tok.M1, method: "PUT", body: { cashierMaxPercent: 15, cashierMaxAmountCents: 300, ...body } });
    expect((await put({ openPriceMaxCents: 2000 })).json.openPriceMaxCents).toBe(2000);
    expect((await put({})).json.openPriceMaxCents).toBe(2000);
    expect((await put({ openPriceMaxCents: -1 })).status).toBe(400);
    expect((await put({ openPriceMaxCents: 5000 })).json.openPriceMaxCents).toBe(5000);
  });

  it("a cashier gets a manager's approval by typing the manager's code and PIN; wrong or non-manager PINs are refused", async () => {
    expect((await call("/api/approvals", { bearer: tok.C1, body: {} })).json.error).toBe("manager_approval_needed");
    expect((await call("/api/approvals", { bearer: tok.C1, body: { approverCode: "M1", approverPin: "000000" } })).json.error).toBe("approval_refused");
    expect((await call("/api/approvals", { bearer: tok.C1, body: { approverCode: "C1", approverPin: "3333" } })).json.error).toBe("approver_cannot_approve");
    const ok = await call("/api/approvals", { bearer: tok.C1, body: { approverCode: "M1", approverPin: "222222", purpose: "discount" } });
    expect(ok.json).toMatchObject({ ok: true, approver: { name: "Max Manager" } });
    expect((await call("/api/approvals", { body: { approverCode: "M1", approverPin: "222222" } })).status).toBe(401);
  });

  it("discounts and price changes pushed from a till count in the order's total and are written to the audit log", async () => {
    const o = (await call("/api/shop/orders", { body: { channelId: "take-away", items: [{ productId: "kaya-toast", qty: 4 }], customerPhone: "9123 4567" } })).json;
    const line = reduceOrder(o.orderId, await store.eventsForOrder(o.orderId))!.lines[0]!.lineId;
    const push = (body: object) => call("/api/sync/push", { body: { events: [{ id: `dc${++n}`, orderId: o.orderId, deviceId: till.id, ts: Date.now() + n, seq: 7000 + n, ...body }] } });
    await push({ type: "DiscountApplied", discountId: "disc-1", scope: "line", lineId: line, kind: "percent", value: 10, reason: "Staff meal", byName: "Cat Cashier" });
    await push({ type: "LinePriceOverridden", lineId: line, unitCents: 150, reason: "Price match", byName: "Cat Cashier", approvedBy: "m", approvedByName: "Max Manager" });
    const s = reduceOrder(o.orderId, await store.eventsForOrder(o.orderId))!;
    expect(s.lines[0]).toMatchObject({ unitCents: 150, listUnitCents: 200 });
    // 4 x 1.50 = 6.00; 10% of the line = 0.60
    expect(orderTotals(s, config)).toMatchObject({ subtotal: 600, discountCents: 60 });
    const rows = (await db.query("SELECT action, detail FROM audit_log WHERE action IN ('order.discount','order.price_override') ORDER BY id")).rows;
    expect(rows.map((r) => r.action)).toEqual(["order.discount", "order.price_override"]);
    expect(rows[0].detail).toMatchObject({ reason: "Staff meal", by: "Cat Cashier", value: 10 });
    expect(rows[1].detail).toMatchObject({ reason: "Price match", approvedBy: "Max Manager", unitCents: 150 });
    // the order report carries the discount
    const rep = (await call(`/api/reports/orders`, { bearer: tok.M1 })).json;
    expect(rep.orders.find((x: any) => x.orderId === o.orderId)).toMatchObject({ discountCents: 60 });
  });
});
