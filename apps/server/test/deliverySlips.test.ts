import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PRESETS } from "@pos/core";
import { buildApp } from "../src/app.js";
import { createStaff } from "../src/auth.js";
import { PgCatalogStore } from "../src/catalog.js";
import { seedCatalog } from "../src/catalogSeed.js";
import { createEnrollmentCode, enroll } from "../src/devices.js";
import { claudeSlipReader, matchLine, tidyRead, type SlipRead } from "../src/deliverySlips.js";
import { PgEventStore } from "../src/pgStore.js";
import { PrintStore } from "../src/print.js";
import { startTestDb } from "./pg.js";
import type { Db } from "../src/db/pool.js";

/**
 * Delivery orders from a photo (Q&A H-2; contract addendum L6 and L7). The reading service is stood in for here: what matters is what
 * happens to what it returns. A slip waits for a till, a person checks it, and the same order number is never entered twice unnoticed.
 */
let db: Db; let stop: () => Promise<void>;
let app: Awaited<ReturnType<typeof buildApp>>; let off: Awaited<ReturnType<typeof buildApp>>;
let base = ""; let offBase = "";
let pos = { token: "", id: "" }; let pos2 = { token: "", id: "" };
let cashier = ""; let cashier2 = "";
let next: SlipRead | null = null;
let seen: Array<{ bytes: number; mime: string }> = [];
const PHOTO = Buffer.alloc(4000, 7).toString("base64");

async function call(url: string, o: { method?: string; body?: object; device?: string; staff?: string; at?: string } = {}) {
  const res = await fetch((o.at ?? base) + url, { method: o.method ?? (o.body ? "POST" : "GET"), headers: { ...(o.body ? { "content-type": "application/json" } : {}), ...(o.device ? { "x-device-token": o.device } : {}), ...(o.staff ? { authorization: `Bearer ${o.staff}` } : {}) }, ...(o.body ? { body: JSON.stringify(o.body) } : {}) });
  let json: any = null; try { json = await res.json(); } catch {}
  return { status: res.status, json };
}
const newDevice = async (name: string, outlet = "EV") => { const c = await createEnrollmentCode(db, { merchantId: "bp", outletId: outlet, createdBy: null }); const e = (await enroll(db, "bp", c.code, name))!; return { token: e.token, id: e.device.id }; };
const snap = (o: { device?: string; staff?: string } = {}) => call("/api/delivery/slips", { body: { image: PHOTO, mime: "image/jpeg" }, device: o.device ?? pos.token, staff: o.staff ?? cashier });
const grab = (reference: string, lines: SlipRead["lines"]): SlipRead => ({ readable: true, platform: "GrabFood", reference, lines, totalCents: 1234 });

beforeAll(async () => {
  ({ db, stop } = await startTestDb());
  const cat = new PgCatalogStore(db, "bp");
  await cat.ensureSeeded(seedCatalog());
  const common = { config: PRESETS.fastServe("bp", "Bailey & Patch", "EV"), db, logger: false as const, store: new PgEventStore(db, "bp", "EV"), catalog: cat, catalogAdmin: cat, print: new PrintStore(db, "bp"), env: {} };
  app = await buildApp({ ...common, slipReader: async (image, mime) => { seen.push({ bytes: image.length, mime }); return next; } });
  await app.listen({ port: 0, host: "127.0.0.1" });
  base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
  off = await buildApp({ ...common }); // no reader given and no key in its settings: the feature is off
  await off.listen({ port: 0, host: "127.0.0.1" });
  offBase = `http://127.0.0.1:${(off.server.address() as { port: number }).port}`;
  pos = await newDevice("POS 1");
  await createStaff(db, { merchantId: "bp", code: "C1", name: "Cat", role: "cashier", pin: "3333" });
  cashier = (await call("/api/auth/login", { body: { code: "C1", pin: "3333" }, device: pos.token })).json.token;
  await call("/api/outlets/B2", { method: "PUT", body: { name: "Second shop" }, device: pos.token, staff: cashier });
}, 120_000);
afterAll(async () => { await app?.close(); await off?.close(); await stop?.(); });

describe("matching what a slip says to the shop's own items", () => {
  const menu = [{ id: "kaya", name: "Kaya Toast" }, { id: "kopi", name: "Coffee", names: { zh: "咖啡" } }, { id: "rice1", name: "Chicken Karaage Tornado Rice" }, { id: "rice2", name: "Egg Fried Rice" }, { id: "teh", name: "Milk Tea" }];
  const line = (name: string) => ({ name, qty: 1, options: [] });
  it("takes the same name whatever its case or punctuation, and a name in another language the merchant wrote", () => {
    expect(matchLine(line("KAYA  TOAST."), menu).productId).toBe("kaya");
    expect(matchLine(line("咖啡"), menu).productId).toBe("kopi");
  });
  it("takes a name that is nearly all there, when no other item is close", () => {
    expect(matchLine(line("Chicken Karaage Tornado Rice (Regular)"), menu).productId).toBe("rice1");
  });
  it("leaves a doubtful name for the cashier, with the near misses to pick from", () => {
    const m = matchLine(line("Fried Rice"), menu);
    expect(m.productId).toBeNull();
    expect(m.suggestions.map((s) => s.id)).toContain("rice2");
    expect(matchLine(line("Lobster Thermidor"), menu)).toMatchObject({ productId: null, suggestions: [] });
  });
  it("drops what cannot be a real line, and a slip with nothing left is not readable", () => {
    const r = tidyRead({ readable: true, platform: " GrabFood ", reference: "GF-1", lines: [{ name: "Kaya Toast", qty: 2, options: [" Extra butter ", ""] }, { name: "", qty: 1, options: [] }, { name: "Coffee", qty: 0, options: [] }, { name: "Tea", qty: 500, options: [] }], totalCents: -5 });
    expect(r).toEqual({ readable: true, platform: "GrabFood", reference: "GF-1", lines: [{ name: "Kaya Toast", qty: 2, options: ["Extra butter"] }], totalCents: null });
    expect(tidyRead({ readable: true, platform: null, reference: null, lines: [], totalCents: null }).readable).toBe(false);
  });
});

describe("a photo of a delivery slip, taken at the till", () => {
  it("is off, and says so, on a server with no reading service", async () => {
    expect(claudeSlipReader({})).toBeNull();
    expect((await call("/api/delivery/slips", { device: pos.token, staff: cashier, at: offBase })).json).toEqual({ ready: false, slips: [] });
    expect((await call("/api/delivery/slips", { body: { image: PHOTO, mime: "image/jpeg" }, device: pos.token, staff: cashier, at: offBase })).status).toBe(409);
  });

  it("needs a signed-in cashier, and a real photo", async () => {
    expect((await call("/api/delivery/slips", { body: { image: PHOTO, mime: "image/jpeg" }, device: pos.token })).status).toBe(401);
    expect((await call("/api/delivery/slips", { body: { image: PHOTO, mime: "application/pdf" }, device: pos.token, staff: cashier })).status).toBe(400);
    expect((await call("/api/delivery/slips", { body: { image: "", mime: "image/jpeg" }, device: pos.token, staff: cashier })).status).toBe(400);
  });

  it("is read, matched to the menu and left waiting; nothing is rung up and the photo is not kept", async () => {
    next = grab("GF-123", [{ name: "kaya toast", qty: 2, options: [] }, { name: "Coffee", qty: 1, options: ["Iced"], note: "less sugar" }, { name: "Mystery Bun", qty: 1, options: [] }]);
    const orders = Number((await db.query("SELECT count(*)::int AS n FROM events")).rows[0].n);
    const r = await snap();
    expect(r.status).toBe(200);
    expect(seen.at(-1)).toEqual({ bytes: 4000, mime: "image/jpeg" });
    expect(r.json.again).toBe(false);
    expect(r.json.slip).toMatchObject({ source: "pos", platform: "GrabFood", reference: "GF-123", totalCents: 1234, byName: "Cat" });
    expect(r.json.slip.lines.map((l: any) => [l.name, l.qty, l.productId])).toEqual([["kaya toast", 2, "kaya-toast"], ["Coffee", 1, "kopi"], ["Mystery Bun", 1, null]]);
    expect(r.json.slip.lines[1]).toMatchObject({ options: ["Iced"], note: "less sugar" });
    expect((await call("/api/delivery/slips", { device: pos.token, staff: cashier })).json).toMatchObject({ ready: true, slips: [{ id: r.json.slip.id }] });
    expect(Number((await db.query("SELECT count(*)::int AS n FROM events")).rows[0].n)).toBe(orders); // no order was made
    // Only what was read is kept: no picture, and nothing about the customer.
    const row = (await db.query("SELECT * FROM delivery_slips WHERE id=$1", [r.json.slip.id])).rows[0];
    expect(Object.keys(row.read).sort()).toEqual(["lines", "platform", "readable", "reference", "totalCents"]);
    expect(JSON.stringify(row).length).toBeLessThan(2000);
  });

  it("the same slip photographed again is the one already waiting, not a second one", async () => {
    const r = await snap();
    expect(r.json.again).toBe(true);
    expect((await call("/api/delivery/slips", { device: pos.token, staff: cashier })).json.slips).toHaveLength(1);
  });

  it("another outlet's till does not see it, and cannot take it", async () => {
    pos2 = await newDevice("POS at B2", "B2");
    cashier2 = (await call("/api/auth/login", { body: { code: "C1", pin: "3333" }, device: pos2.token })).json.token;
    const id = (await call("/api/delivery/slips", { device: pos.token, staff: cashier })).json.slips[0].id;
    expect((await call("/api/delivery/slips", { device: pos2.token, staff: cashier2 })).json.slips).toEqual([]);
    expect((await call(`/api/delivery/slips/${id}/used`, { body: { orderId: "o1" }, device: pos2.token, staff: cashier2 })).status).toBe(409);
  });

  it("once loaded into an order it stops waiting, and the same order number later comes with a warning", async () => {
    const id = (await call("/api/delivery/slips", { device: pos.token, staff: cashier })).json.slips[0].id;
    expect((await call(`/api/delivery/slips/${id}/used`, { body: { orderId: "order-1" }, device: pos.token, staff: cashier })).json).toEqual({ ok: true });
    expect((await call(`/api/delivery/slips/${id}/used`, { body: { orderId: "order-2" }, device: pos.token, staff: cashier })).status).toBe(409); // only once
    expect((await call("/api/delivery/slips", { device: pos.token, staff: cashier })).json.slips).toEqual([]);
    // The platform prints the number a little differently on its screen: still the same order.
    next = grab("gf 123", [{ name: "Kaya Toast", qty: 2, options: [] }]);
    const again = await snap();
    expect(again.json.again).toBe(false);
    expect(again.json.slip.usedBefore).toMatchObject({ orderId: "order-1" });
    // The cashier throws it away.
    expect((await call(`/api/delivery/slips/${again.json.slip.id}/dismiss`, { body: {}, device: pos.token, staff: cashier })).json).toEqual({ ok: true });
    expect((await call("/api/delivery/slips", { device: pos.token, staff: cashier })).json.slips).toEqual([]);
    expect((await db.query("SELECT action FROM audit_log WHERE action LIKE 'delivery.%' ORDER BY action")).rows.map((x) => x.action)).toEqual(["delivery.slip_dismissed", "delivery.slip_read", "delivery.slip_read", "delivery.slip_used"]);
  });

  it("a photo that is not a delivery order, or that the service will not read, leaves nothing behind", async () => {
    next = { readable: false, platform: null, reference: null, lines: [], totalCents: null };
    expect((await snap()).status).toBe(422);
    next = null;
    expect((await snap()).json).toEqual({ error: "unreadable" });
    expect((await call("/api/delivery/slips", { device: pos.token, staff: cashier })).json.slips).toEqual([]);
  });
});
