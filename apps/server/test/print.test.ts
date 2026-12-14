import { createServer, type Server } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PRESETS, newId } from "@pos/core";
import { buildApp } from "../src/app.js";
import { createStaff } from "../src/auth.js";
import { PgCatalogStore, StaticCatalogStore } from "../src/catalog.js";
import { seedCatalog } from "../src/catalogSeed.js";
import { createEnrollmentCode, enroll } from "../src/devices.js";
import { PgEventStore } from "../src/pgStore.js";
import { MAX_ATTEMPTS, PrintStore, backoffSeconds } from "../src/print.js";
import { runAgentOnce, sendRaw, type Sender } from "../src/printAgent.js";
import { canvasRenderer } from "../src/rasterFont.js";
import { startTestDb } from "./pg.js";
import type { Db } from "../src/db/pool.js";

let db: Db;
let stop: () => Promise<void>;
let app: Awaited<ReturnType<typeof buildApp>>;
let appR: Awaited<ReturnType<typeof buildApp>>;
let base = "";
let baseR = "";
let till = { token: "", id: "" };
let hub = { token: "", id: "" };
let other = { token: "", id: "" };
let mgr = "";
let cashier = "";
const queue = () => new PrintStore(db, "bp");

async function call(url: string, o: { method?: string; body?: object; device?: string; staff?: string; root?: string } = {}) {
  const res = await fetch((o.root ?? base) + url, {
    method: o.method ?? (o.body ? "POST" : "GET"),
    headers: { ...(o.body ? { "content-type": "application/json" } : {}), ...(o.device ? { "x-device-token": o.device } : {}), ...(o.staff ? { authorization: `Bearer ${o.staff}` } : {}) },
    body: o.body ? JSON.stringify(o.body) : undefined,
  });
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, json };
}
const newDevice = async (name: string) => {
  const c = await createEnrollmentCode(db, { merchantId: "bp", outletId: "EV", createdBy: null });
  const e = (await enroll(db, "bp", c.code, name))!;
  return { token: e.token, id: e.device.id };
};

let n = 0;
/** Events for one order, as the till would push them. */
function orderEvents(items: Array<{ id: string; name: string; qty: number }>, o: { queue?: string; pay?: "cash" | "credit"; orderId?: string; channel?: boolean } = {}) {
  const orderId = o.orderId ?? newId();
  const mk = (extra: object) => ({ id: `pe${++n}`, orderId, deviceId: till.id, ts: n, seq: n, ...extra });
  const ev: any[] = [mk({ type: "OrderOpened", fulfilment: "takeaway", channelId: "take-away", channelName: "Take away", serviceCharge: false, queueNumber: o.queue ?? "A007" })];
  for (const it of items) ev.push(mk({ type: "ItemAdded", lineId: `l-${it.id}-${n}`, productId: it.id, name: it.name, unitCents: 200, qty: it.qty }));
  if (o.pay) ev.push(mk({ type: "PaymentRecorded", paymentId: `pay-${n}`, method: o.pay, amountCents: items.reduce((s, i) => s + 200 * i.qty, 0), confirmed: true }));
  return { orderId, events: ev, mk };
}
const push = (events: any[], root = base) => call("/api/sync/push", { body: { events }, device: till.token, root });
const jobs = async (status?: string) => (await call(`/api/print/jobs${status ? `?status=${status}` : ""}`, { staff: mgr, device: till.token })).json.jobs as Array<{ id: string; printer_id: string; doc_type: string; order_id: string; status: string; attempts: number; last_error: string | null }>;
const jobsFor = async (orderId: string) => (await jobs()).filter((j) => j.order_id === orderId);

/** A sender that records what each printer received instead of using a network. */
function capture() {
  const got: Array<{ host: string; port: number; text: string; bytes: Buffer }> = [];
  const send: Sender = async (host, port, bytes) => void got.push({ host, port, bytes, text: bytes.toString("latin1") });
  return { got, send };
}
// The queue number is off unless a printer asks for it, so most of these tests ask for it, to look at it.
const printerBody = (o: object) => ({ name: "Printer", language: "escpos", roles: ["receipt"], showQueue: true, connection: { host: "10.0.0.5", port: 9100 }, ...o });
const setPrinter = (id: string, body: object) => call(`/api/printers/${id}`, { method: "PUT", body, staff: mgr, device: till.token });
const agent = (send: Sender, deviceToken = hub.token) => runAgentOnce({ baseUrl: base, deviceToken, send });

beforeAll(async () => {
  ({ db, stop } = await startTestDb());
  const cat = new PgCatalogStore(db, "bp");
  await cat.ensureSeeded(seedCatalog());
  const store = new PgEventStore(db, "bp", "EV");
  const common = { db, logger: false, store, catalog: cat, catalogAdmin: cat, print: queue() };
  app = await buildApp({ config: PRESETS.fastServe("bp", "Bailey & Patch", "EV"), ...common });
  appR = await buildApp({ config: PRESETS.restaurant("bp", "Bailey & Patch", "EV"), ...common });
  await app.listen({ port: 0, host: "127.0.0.1" });
  await appR.listen({ port: 0, host: "127.0.0.1" });
  base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
  baseR = `http://127.0.0.1:${(appR.server.address() as { port: number }).port}`;
  till = await newDevice("Till");
  hub = await newDevice("Hub");
  other = await newDevice("Other hub");
  await createStaff(db, { merchantId: "bp", code: "MGR", name: "Max", role: "manager", pin: "222222" });
  await createStaff(db, { merchantId: "bp", code: "C1", name: "Cat", role: "cashier", pin: "3333" });
  mgr = (await call("/api/auth/login", { body: { code: "MGR", pin: "222222" }, device: till.token })).json.token;
  cashier = (await call("/api/auth/login", { body: { code: "C1", pin: "3333" }, device: till.token })).json.token;
}, 120_000);
afterAll(async () => {
  await app?.close();
  await appR?.close();
  await stop?.();
});

describe("printers", () => {
  it("only managers can add printers, and a printer must be set up sensibly", async () => {
    expect((await call("/api/printers/front", { method: "PUT", body: printerBody({}), staff: cashier, device: till.token })).status).toBe(403);
    const bad = async (body: object) => (await setPrinter("p1", body)).status;
    expect(await bad(printerBody({ language: "zpl" }))).toBe(400); // receipts need escpos
    expect(await bad(printerBody({ roles: ["label"], language: "escpos" }))).toBe(400); // labels need zpl/epl
    expect(await bad(printerBody({ roles: ["label"], language: "zpl" }))).toBe(400); // no label size
    expect(await bad(printerBody({ roles: ["receipt", "label"] }))).toBe(400); // not both
    expect(await bad(printerBody({ connection: { host: "", port: 0 } }))).toBe(400);
    expect(await bad(printerBody({ widthChars: 40 }))).toBe(400);
    expect((await setPrinter("p1", printerBody({}))).status).toBe(200);
    await setPrinter("p1", printerBody({ active: false })); // park it so it does not receive later tests' jobs
  });
});

describe("what gets queued, and when", () => {
  beforeAll(async () => {
    await setPrinter("front", printerBody({ name: "Front receipt", roles: ["receipt"], drawer: true }));
    await setPrinter("pass", printerBody({ name: "Kitchen", roles: ["kitchen"], connection: { host: "10.0.0.6", port: 9100 } }));
  });

  it("fast serve: nothing prints for an unpaid order; paying prints the kitchen ticket and the receipt", async () => {
    const o = orderEvents([{ id: "kaya-toast", name: "Kaya Toast", qty: 2 }], { queue: "A101" });
    await push(o.events);
    expect(await jobsFor(o.orderId)).toHaveLength(0);
    await push([o.mk({ type: "PaymentRecorded", paymentId: "pp1", method: "cash", amountCents: 400, confirmed: true })]);
    const j = await jobsFor(o.orderId);
    expect(j.map((x) => x.doc_type).sort()).toEqual(["kitchen", "receipt"]);
  });

  it("delivers real printer bytes: queue number and items on the ticket, total on the receipt, drawer pulse for cash", async () => {
    const { got, send } = capture();
    await agent(send);
    const kitchen = got.find((g) => g.host === "10.0.0.6")!;
    const receipt = got.find((g) => g.host === "10.0.0.5")!;
    expect(kitchen.text).toContain("A101");
    expect(kitchen.text).toContain("2 x Kaya Toast");
    expect(kitchen.text).not.toContain("S$");
    expect(receipt.text).toContain("Total (SGD)");
    expect(receipt.text).toContain("S$4.00");
    expect([...receipt.bytes.subarray(0, 5)]).toEqual([0x1b, 0x40, 0x1b, 0x74, 0]); // starts with ESC @
    expect(receipt.bytes.includes(Buffer.from([0x1b, 0x70, 0]))).toBe(true); // cash drawer
    expect(kitchen.bytes.includes(Buffer.from([0x1d, 0x56, 0x42, 3]))).toBe(true); // cut
    expect((await jobs("done")).length).toBeGreaterThanOrEqual(2);
  });

  it("the receipt can be previewed as text, with the shop's GST number making it a tax invoice, and modifiers only on request", async () => {
    const o = orderEvents([{ id: "kopi", name: "Coffee", qty: 1 }], { queue: "A140", pay: "cash" });
    await push([...o.events, o.mk({ type: "ItemAdded", lineId: "mod1", productId: "teh", name: "Milk Tea", unitCents: 240, qty: 1, options: [{ group: "Extras", name: "Pearls", qty: 1, priceCents: 80 }, { group: "Ice", name: "Less ice", qty: 1, priceCents: 0 }] })]);
    const plain = (await call(`/api/orders/${o.orderId}/receipt`, { staff: mgr, device: till.token })).json.text as string;
    expect(plain).toContain("COFFEE");
    expect(plain).toContain("Total (SGD)");
    expect(plain).not.toContain("TAX Invoice");
    expect(plain).not.toContain("Pearls");
    process.env.GST_REG_NO = "M90012345X";
    try {
      const withMods = (await call(`/api/orders/${o.orderId}/receipt?modifiers=1`, { staff: mgr, device: till.token })).json.text as string;
      expect(withMods).toContain("TAX Invoice");
      expect(withMods).toContain("GST M90012345X");
      expect(withMods).toContain("Pearls");
      expect(withMods).toMatch(/Less ice/);
      expect(withMods).not.toMatch(/Less ice\s+S\$0\.00/);
    } finally { delete process.env.GST_REG_NO; }
    expect((await call("/api/orders/nope/receipt", { staff: mgr, device: till.token })).status).toBe(404);
  });

  it("a paid order's receipt can be emailed: only where mail is set up, to a real-looking address, three times at most, and audited", async () => {
    const o = orderEvents([{ id: "kopi", name: "Coffee", qty: 1 }], { queue: "A141", pay: "cash" });
    const unpaid = orderEvents([{ id: "kopi", name: "Coffee", qty: 1 }], { queue: "A142" });
    await push([...o.events, ...unpaid.events]);
    // This server has no mail set up: the till is told so, and nothing is sent.
    expect((await call(`/api/orders/${o.orderId}/receipt`, { staff: mgr, device: till.token })).json.email).toEqual({ ready: false });
    expect((await call(`/api/orders/${o.orderId}/receipt/email`, { body: { to: "amy@example.com" }, staff: mgr, device: till.token })).json.error).toBe("mail_not_set_up");
    const mails: Array<{ to: string[]; subject: string; text: string; html?: string }> = [];
    let refuse = false;
    const fakeFetch = (async (_url: unknown, init?: { body?: string }) => { if (refuse) return { ok: false } as Response; mails.push(JSON.parse(init!.body!)); return { ok: true } as Response; }) as typeof fetch;
    const mailed = await buildApp({ config: PRESETS.fastServe("bp", "Bailey & Patch", "EV"), db, logger: false, store: new PgEventStore(db, "bp", "EV"), catalog: new PgCatalogStore(db, "bp"), print: queue(), integrations: { publicUrl: "https://shop.example", mail: { apiKey: "re_key", from: "Shop <orders@shop.example>" }, fetch: fakeFetch } });
    await mailed.listen({ port: 0, host: "127.0.0.1" });
    try {
      const root = `http://127.0.0.1:${(mailed.server.address() as { port: number }).port}`;
      const send = (id: string, body: object, staff = cashier) => call(`/api/orders/${id}/receipt/email`, { body, staff, device: till.token, root });
      expect((await call(`/api/orders/${o.orderId}/receipt`, { staff: mgr, device: till.token, root })).json.email).toEqual({ ready: true });
      expect((await send(o.orderId, {})).json.error).toBe("email_required");
      expect((await send(o.orderId, { to: "not an address" })).json.error).toBe("bad_email");
      expect((await send(o.orderId, { to: "a@b.com, c@d.com" })).json.error).toBe("bad_email");
      expect((await send(unpaid.orderId, { to: "amy@example.com" })).json.error).toBe("not_paid");
      expect((await send("no-such-order", { to: "amy@example.com" })).status).toBe(404);
      refuse = true;
      expect((await send(o.orderId, { to: "amy@example.com" })).json.error).toBe("mail_refused");
      refuse = false;
      expect(mails).toHaveLength(0);
      const ok = await send(o.orderId, { to: " Amy@Example.com " });
      expect(ok.json).toEqual({ sent: "am***@example.com" });
      expect(mails[0]!.to).toEqual(["amy@example.com"]);
      expect(mails[0]!.subject).toContain("A141");
      expect(mails[0]!.text).toContain("COFFEE");
      expect(mails[0]!.html).toContain("<pre");
      await send(o.orderId, { to: "amy@example.com" });
      await send(o.orderId, { to: "amy@example.com" });
      expect((await send(o.orderId, { to: "amy@example.com" })).status).toBe(429);
      expect(mails).toHaveLength(3);
      const log = (await db.query("SELECT detail FROM audit_log WHERE merchant_id='bp' AND action='receipt.emailed' AND detail->>'orderId'=$1", [o.orderId])).rows;
      expect(log).toHaveLength(3);
      // The address itself is never kept.
      expect(JSON.stringify(log)).not.toContain("amy@");
    } finally {
      await mailed.close();
    }
  });

  it("prints a guest check for the bill or one check of a split, says it is not a receipt, and refuses what it does not know", async () => {
    const o = orderEvents([{ id: "kopi", name: "Coffee", qty: 2 }], { queue: "A150" });
    await push([...o.events, o.mk({ type: "SplitCreated", method: "even", checks: [{ id: "chk1", totalCents: 200 }, { id: "chk2", totalCents: 200 }] })]);
    expect((await call(`/api/orders/${o.orderId}/guest-check`, { body: {}, staff: mgr, device: till.token })).json.queued).toBeGreaterThan(0);
    expect((await call(`/api/orders/${o.orderId}/guest-check`, { body: { checkId: "chk2" }, staff: mgr, device: till.token })).json.queued).toBeGreaterThan(0);
    expect((await call(`/api/orders/${o.orderId}/guest-check`, { body: { checkId: "nope" }, staff: mgr, device: till.token })).status).toBe(404);
    expect((await call("/api/orders/nope/guest-check", { body: {}, staff: mgr, device: till.token })).status).toBe(404);
    const { got, send } = capture();
    await agent(send);
    const t = got.map((g) => g.text).find((x) => x.includes("GUEST CHECK") && x.includes("Check 02 of 02"));
    expect(t).toBeTruthy();
    expect(t).toContain("Not a receipt");
  });

  it("an extra item that is not on the menu syncs and prints like any other", async () => {
    const o = orderEvents([{ id: "extra:abc-123", name: "Birthday Cake Slice", qty: 1 }], { queue: "A160", pay: "cash" });
    const r = await push(o.events);
    expect(r.status).toBe(200);
    const { got, send } = capture();
    await agent(send);
    expect(got.map((g) => g.text.toLowerCase()).some((t) => t.includes("birthday cake slice"))).toBe(true);
  });

  it("a card/credit sale does not open the drawer", async () => {
    const o = orderEvents([{ id: "kopi", name: "Coffee", qty: 1 }], { queue: "A102", pay: "credit" });
    await push(o.events);
    const { got, send } = capture();
    await agent(send);
    expect(got.find((g) => g.host === "10.0.0.5")!.bytes.includes(Buffer.from([0x1b, 0x70]))).toBe(false);
  });

  it("Open drawer sends only the kick command, to printers with the drawer ticked, and is audited", async () => {
    const r = await call("/api/print/drawer", { method: "POST", body: { reason: "change" }, staff: mgr, device: till.token });
    expect(r.status).toBe(200);
    expect(r.json.queued).toBe(1);
    const { got, send } = capture();
    await agent(send);
    const hit = got.find((g) => g.host === "10.0.0.5")!;
    expect(hit.bytes.includes(Buffer.from([0x1b, 0x70, 0]))).toBe(true);
    expect(hit.text).not.toContain("TOTAL");
    expect((await call("/api/print/drawer", { method: "POST", body: {}, device: till.token })).status).toBe(401);
  });

  it("pushing the same events again, or unrelated ones, queues nothing more", async () => {
    const o = orderEvents([{ id: "kopi", name: "Coffee", qty: 1 }], { queue: "A103", pay: "cash" });
    await push(o.events);
    const before = (await jobsFor(o.orderId)).length;
    expect(before).toBe(2);
    await push(o.events); // exact duplicates
    await push([o.mk({ type: "StageSet", stage: "preparing" })]);
    expect((await jobsFor(o.orderId)).length).toBe(before);
    await agent(capture().send);
  });

  it("a push still succeeds, and the events are kept, when queuing prints fails", async () => {
    const broken = await buildApp({ config: PRESETS.fastServe("bp", "B", "EV"), db, logger: false, store: new PgEventStore(db, "bp", "EV"), catalog: { load: async () => { throw new Error("catalog down"); } }, print: queue() });
    await broken.listen({ port: 0, host: "127.0.0.1" });
    const root = `http://127.0.0.1:${(broken.server.address() as { port: number }).port}`;
    const o = orderEvents([{ id: "kopi", name: "Coffee", qty: 1 }], { queue: "A104", pay: "cash" });
    expect((await push(o.events, root)).status).toBe(200);
    expect((await call("/api/sync/pull?after=0", { device: till.token, root })).json.events.some((e: any) => e.event.orderId === o.orderId)).toBe(true);
    await broken.close();
  });
});

describe("restaurant tabs", () => {
  it("sends the kitchen ticket at once, and later additions as an ADD-ON with only the new items", async () => {
    const o = orderEvents([{ id: "nasi-lemak", name: "Nasi Lemak", qty: 1 }], { queue: "A201" });
    await push(o.events, baseR);
    expect((await jobsFor(o.orderId)).filter((j) => j.doc_type === "kitchen")).toHaveLength(1);
    await push([o.mk({ type: "ItemAdded", lineId: "late-1", productId: "teh", name: "Milk Tea", unitCents: 240, qty: 1 })], baseR);
    const k = (await jobsFor(o.orderId)).filter((j) => j.doc_type === "kitchen");
    expect(k).toHaveLength(2);
    const { got, send } = capture();
    await agent(send);
    const texts = got.map((g) => g.text);
    const add = texts.find((t) => t.includes("ADD-ON"))!;
    expect(add).toContain("Milk Tea");
    expect(add).not.toContain("Nasi Lemak");
    expect(texts.some((t) => t.includes("Nasi Lemak") && !t.includes("ADD-ON"))).toBe(true);
  });

  it("a later course waits until it is fired, and a line carried over from a merged table is not printed again", async () => {
    const o = orderEvents([{ id: "nasi-lemak", name: "Nasi Lemak", qty: 1 }], { queue: "A230" });
    await push(o.events, baseR);
    const kitchen = async () => (await jobsFor(o.orderId)).filter((j) => j.doc_type === "kitchen");
    expect(await kitchen()).toHaveLength(1);
    await push([o.mk({ type: "ItemAdded", lineId: "c-main", productId: "teh", name: "Pandan Cake", unitCents: 400, qty: 1, course: 2 })], baseR);
    expect(await kitchen()).toHaveLength(1); // the course is held
    await push([o.mk({ type: "ItemAdded", lineId: "c-moved", productId: "teh", name: "Moved Tea", unitCents: 240, qty: 1, carried: true })], baseR);
    expect(await kitchen()).toHaveLength(1); // carried over: already sent at the other table
    await push([o.mk({ type: "CourseFired", course: 2 })], baseR);
    expect(await kitchen()).toHaveLength(2);
    const { got, send } = capture();
    await agent(send);
    const texts = got.map((g) => g.text);
    expect(texts.some((t) => t.includes("Pandan Cake"))).toBe(true);
    expect(texts.some((t) => t.includes("Moved Tea"))).toBe(false);
  });

  it("a held item is not printed until it is fired by hand", async () => {
    const o = orderEvents([{ id: "nasi-lemak", name: "Nasi Lemak", qty: 1 }], { queue: "A231" });
    await push(o.events, baseR);
    const kitchen = async () => (await jobsFor(o.orderId)).filter((j) => j.doc_type === "kitchen");
    await push([o.mk({ type: "ItemAdded", lineId: "held-1", productId: "teh", name: "Held Cake", unitCents: 400, qty: 1, hold: true })], baseR);
    expect(await kitchen()).toHaveLength(1);
    await push([o.mk({ type: "LineFired", lineId: "held-1" })], baseR);
    expect(await kitchen()).toHaveLength(2);
    const { got, send } = capture();
    await agent(send);
    expect(got.map((g) => g.text).some((t) => t.includes("Held Cake"))).toBe(true);
  });

  it("the order's note is on the kitchen ticket, and a note changed after sending gets one 'note updated' slip", async () => {
    const o = orderEvents([{ id: "nasi-lemak", name: "Nasi Lemak", qty: 1 }], { queue: "A210" });
    await push([...o.events, o.mk({ type: "OrderNoted", note: "Allergy: nuts" })], baseR);
    const kitchen = async () => (await jobsFor(o.orderId)).filter((j) => j.doc_type === "kitchen");
    expect(await kitchen()).toHaveLength(1);
    // the same note again changes nothing; a different one sends a slip; the same different one again sends none
    await push([o.mk({ type: "OrderNoted", note: "Allergy: nuts" })], baseR);
    expect(await kitchen()).toHaveLength(1);
    await push([o.mk({ type: "OrderNoted", note: "Allergy: nuts and sesame" })], baseR);
    expect(await kitchen()).toHaveLength(2);
    await push([o.mk({ type: "ItemAdded", lineId: "late-n", productId: "teh", name: "Milk Tea", unitCents: 240, qty: 1 })], baseR);
    expect(await kitchen()).toHaveLength(3); // the add-on ticket carries the note, so no extra slip
    await push([o.mk({ type: "OrderNoted", note: "" })], baseR);
    expect(await kitchen()).toHaveLength(4);
    const { got, send } = capture();
    await agent(send);
    const texts = got.map((g) => g.text);
    expect(texts.filter((t) => t.includes("NOTE UPDATED"))).toHaveLength(2);
    expect(texts.some((t) => t.includes("NOTE REMOVED"))).toBe(true);
    expect(texts.some((t) => t.includes("Allergy: nuts") && t.includes("Nasi Lemak") && !t.includes("NOTE UPDATED"))).toBe(true);
  });

  it("an item, some of an item, or the whole order cancelled after it was sent: the kitchen printer gets one slip each time", async () => {
    const o = orderEvents([{ id: "nasi-lemak", name: "Nasi Lemak", qty: 3 }], { queue: "A215" });
    await push([...o.events, o.mk({ type: "ItemAdded", lineId: "tea-c", productId: "teh", name: "Milk Tea", unitCents: 240, qty: 1 })], baseR);
    const kitchen = async () => (await jobsFor(o.orderId)).filter((j) => j.doc_type === "kitchen");
    const first = (await kitchen()).length;
    const food = o.events.find((e) => e.type === "ItemAdded").lineId as string;
    await push([o.mk({ type: "ItemQtySet", lineId: food, qty: 2 })], baseR);
    expect(await kitchen()).toHaveLength(first + 1);
    await push([o.mk({ type: "LineVoided", lineId: "tea-c", reason: "Changed mind", approvedBy: "m", approvedByName: "Mia" })], baseR);
    expect(await kitchen()).toHaveLength(first + 2);
    await push([o.mk({ type: "OrderVoided", reason: "Walked out", approvedBy: "m", approvedByName: "Mia" })], baseR);
    expect(await kitchen()).toHaveLength(first + 3);
    await push([o.mk({ type: "OrderNoted", note: "late" })], baseR);
    expect(await kitchen()).toHaveLength(first + 3);
    const { got, send } = capture();
    await agent(send);
    const texts = got.map((g) => g.text);
    expect(texts.some((t) => t.includes("ITEM CANCELLED") && t.includes("1 x Nasi Lemak") && !t.includes("Milk Tea"))).toBe(true);
    expect(texts.some((t) => t.includes("ITEM CANCELLED") && t.includes("1 x Milk Tea"))).toBe(true);
    expect(texts.some((t) => t.includes("ORDER CANCELLED") && t.includes("2 x Nasi Lemak") && !t.includes("Milk Tea"))).toBe(true);
  });

  it("prints the receipt only once the tab is settled", async () => {
    const o = orderEvents([{ id: "kopi", name: "Coffee", qty: 1 }], { queue: "A202" });
    await push(o.events, baseR);
    expect((await jobsFor(o.orderId)).some((j) => j.doc_type === "receipt")).toBe(false);
    await push([o.mk({ type: "PaymentRecorded", paymentId: "tab1", method: "cash", amountCents: 200, confirmed: true })], baseR);
    expect((await jobsFor(o.orderId)).some((j) => j.doc_type === "receipt")).toBe(true);
    await agent(capture().send);
  });
});

describe("routing to several printers", () => {
  it("a bar printer takes the drinks and the kitchen printer takes the rest", async () => {
    await setPrinter("bar", printerBody({ name: "Bar", roles: ["kitchen"], categories: ["Drinks"], connection: { host: "10.0.0.7", port: 9100 } }));
    const o = orderEvents([{ id: "kaya-toast", name: "Kaya Toast", qty: 1 }, { id: "kopi", name: "Coffee", qty: 2 }], { queue: "A301" });
    await push(o.events, baseR);
    const { got, send } = capture();
    await agent(send);
    const bar = got.find((g) => g.host === "10.0.0.7")!;
    const kitchen = got.find((g) => g.host === "10.0.0.6" && g.text.includes("A301"))!;
    expect(bar.text).toContain("2 x Coffee");
    expect(bar.text).not.toContain("Kaya");
    expect(kitchen.text).toContain("Kaya Toast");
    expect(kitchen.text).not.toContain("Coffee");
    await setPrinter("bar", printerBody({ roles: ["kitchen"], categories: ["Drinks"], active: false }));
  });

  it("a combo prints as its parts: the drink to the bar, the food to the kitchen, once", async () => {
    await setPrinter("bar", printerBody({ name: "Bar", roles: ["kitchen"], categories: ["Drinks"], connection: { host: "10.0.0.7", port: 9100 } }));
    const o = orderEvents([], { queue: "A310" });
    o.events.push(o.mk({ type: "ItemAdded", lineId: "combo-line", productId: "set-a", name: "Set A", unitCents: 650, qty: 2, options: [
      { group: "Main", name: "Kaya Toast", qty: 1, priceCents: 0, productId: "kaya-toast" },
      { group: "Drink", name: "Coffee", qty: 1, priceCents: 0, productId: "kopi" },
    ] }));
    await push(o.events, baseR);
    const { got, send } = capture();
    await agent(send);
    const bar = got.find((g) => g.host === "10.0.0.7" && g.text.includes("A310"))!;
    const kitchen = got.find((g) => g.host === "10.0.0.6" && g.text.includes("A310"))!;
    expect(bar.text).toContain("2 x Coffee");
    expect(bar.text).toContain("Set A"); // the kitchen can see it belongs to a combo
    expect(bar.text).not.toContain("Kaya");
    expect(kitchen.text).toContain("2 x Kaya Toast");
    expect(kitchen.text).not.toContain("Coffee");
    // Adding to the order later does not print the combo's parts again.
    await push([o.mk({ type: "ItemAdded", lineId: "extra-line", productId: "kopi", name: "Coffee", unitCents: 200, qty: 1 })], baseR);
    const again = capture();
    await agent(again.send);
    const text = again.got.map((g) => g.text).join("\n");
    expect(text).toContain("1 x Coffee");
    expect(text).not.toContain("Kaya");
    await setPrinter("bar", printerBody({ roles: ["kitchen"], categories: ["Drinks"], active: false }));
  });

  it("one label per unit, in one job, in the printer's language", async () => {
    await setPrinter("cups", { name: "Cups", language: "zpl", roles: ["label"], labelWidthMm: 50, labelHeightMm: 30, connection: { host: "10.0.0.8", port: 9100 } });
    const o = orderEvents([{ id: "kopi", name: "Coffee", qty: 3 }], { queue: "A302" });
    await push(o.events, baseR);
    const labelJobs = (await jobsFor(o.orderId)).filter((j) => j.doc_type === "label");
    expect(labelJobs).toHaveLength(1);
    const { got, send } = capture();
    await agent(send);
    const z = got.find((g) => g.host === "10.0.0.8")!.text;
    expect(z.match(/\^XA/g)).toHaveLength(3);
    expect(z.match(/\^XZ/g)).toHaveLength(3);
    expect(z).toContain("^PW400");
    expect(z).toContain("A302");
    await setPrinter("cups", { name: "Cups", language: "zpl", roles: ["label"], labelWidthMm: 50, labelHeightMm: 30, connection: { host: "10.0.0.8", port: 9100 }, active: false });
  });

  it("a printer can be tied to one hub, and other hubs never receive its jobs", async () => {
    await setPrinter("tied", printerBody({ name: "Tied", roles: ["receipt"], connection: { host: "10.0.0.9", port: 9100 }, agentDeviceId: hub.id }));
    const o = orderEvents([{ id: "kopi", name: "Coffee", qty: 1 }], { queue: "A303", pay: "cash" });
    await push(o.events);
    const theirs = capture();
    await agent(theirs.send, other.token);
    expect(theirs.got.some((g) => g.host === "10.0.0.9")).toBe(false);
    const mine = capture();
    await agent(mine.send, hub.token);
    expect(mine.got.some((g) => g.host === "10.0.0.9")).toBe(true);
    await setPrinter("tied", printerBody({ roles: ["receipt"], active: false }));
  });
});

describe("how a kitchen printer cuts its tickets", () => {
  const withChoices = (orderId: string, queue: string, items: Array<{ id: string; name: string; qty: number; choice?: string }>) => {
    const o = orderEvents([], { orderId, queue });
    for (const it of items) {
      o.events.push(o.mk({ type: "ItemAdded", lineId: `l-${it.id}-${it.choice ?? "x"}-${Math.random()}`, productId: it.id, name: it.name, unitCents: 200, qty: it.qty, options: it.choice ? [{ group: "Temperature", name: it.choice, qty: 1, priceCents: 0 }] : undefined }));
    }
    o.events.push(o.mk({ type: "PaymentRecorded", paymentId: `pay-${Math.random()}`, method: "credit", amountCents: items.reduce((t, i) => t + 200 * i.qty, 0), confirmed: true }));
    return o;
  };
  /** Deliver everything waiting: one pass takes only a batch of jobs, and earlier tests may have left some. */
  const drain = async (send: Sender) => {
    for (let i = 0; i < 8; i++) {
      const r = await agent(send);
      if (!r.delivered && !r.failed) break;
    }
  };
  const cutsOn = async (orderId: string, printerId: string) => (await jobsFor(orderId)).filter((j) => j.printer_id === printerId && j.doc_type === "kitchen");

  it("by default 2 x Milo (iced) is one cut, and Milo (iced) with Milo (hot) is two", async () => {
    await setPrinter("cuts", printerBody({ name: "Cuts", roles: ["kitchen"], connection: { host: "10.0.0.8", port: 9100 } }));
    const same = withChoices(newId(), "A401", [{ id: "kopi", name: "Milo", qty: 2, choice: "Iced" }]);
    await push(same.events);
    expect(await cutsOn(same.orderId, "cuts")).toHaveLength(1);
    const diff = withChoices(newId(), "A402", [{ id: "kopi", name: "Milo", qty: 1, choice: "Iced" }, { id: "kopi", name: "Milo", qty: 1, choice: "Hot" }]);
    await push(diff.events);
    expect(await cutsOn(diff.orderId, "cuts")).toHaveLength(2);
    const { got, send } = capture();
    await drain(send);
    const mine = got.filter((g) => g.host === "10.0.0.8");
    expect(mine.some((g) => g.text.includes("2 x Milo") && g.text.includes("- Iced"))).toBe(true);
    expect(mine.some((g) => g.text.includes("1 x Milo") && g.text.includes("- Hot"))).toBe(true);
  });

  it("one cut for every single item, like a label", async () => {
    await setPrinter("cuts", printerBody({ name: "Cuts", roles: ["kitchen"], cutMode: "unit", connection: { host: "10.0.0.8", port: 9100 } }));
    const o = withChoices(newId(), "A403", [{ id: "kopi", name: "Milo", qty: 2, choice: "Iced" }, { id: "kaya-toast", name: "Kaya Toast", qty: 1 }]);
    await push(o.events);
    expect(await cutsOn(o.orderId, "cuts")).toHaveLength(3);
  });

  it("one cut for each category", async () => {
    await setPrinter("cuts", printerBody({ name: "Cuts", roles: ["kitchen"], cutMode: "category", connection: { host: "10.0.0.8", port: 9100 } }));
    const o = withChoices(newId(), "A404", [{ id: "kopi", name: "Milo", qty: 2, choice: "Iced" }, { id: "kopi", name: "Milo", qty: 1, choice: "Hot" }, { id: "kaya-toast", name: "Kaya Toast", qty: 1 }]);
    await push(o.events);
    const cuts = await cutsOn(o.orderId, "cuts");
    expect(cuts).toHaveLength(2); // drinks together, toast on its own
    const { got, send } = capture();
    await drain(send);
    const drinks = got.find((g) => g.host === "10.0.0.8" && g.text.includes("A404") && g.text.includes("Milo"))!;
    expect(drinks.text).toContain("2 x Milo");
    expect(drinks.text).toContain("1 x Milo");
    expect(drinks.text).not.toContain("Kaya");
  });

  it("the queue number is off by default: a printer added without the setting leaves it off, and one that asks for it prints it", async () => {
    await call("/api/printers/qdef", { method: "PUT", body: { name: "Default", language: "escpos", roles: ["kitchen"], connection: { host: "10.0.0.9", port: 9100 } }, staff: mgr, device: till.token });
    await setPrinter("qon", printerBody({ name: "Asks", roles: ["kitchen"], connection: { host: "10.0.0.10", port: 9100 } }));
    const list = (await call("/api/printers", { staff: mgr, device: till.token })).json.printers as Array<{ id: string; showQueue: boolean }>;
    expect(list.find((x) => x.id === "qdef")!.showQueue).toBe(false);
    expect(list.find((x) => x.id === "qon")!.showQueue).toBe(true);
    const o = withChoices(newId(), "A406", [{ id: "kaya-toast", name: "Kaya Toast", qty: 1 }]);
    await push(o.events);
    const { got, send } = capture();
    await drain(send);
    expect(got.find((g) => g.host === "10.0.0.9" && g.text.includes("Kaya Toast"))!.text).not.toContain("A406");
    expect(got.find((g) => g.host === "10.0.0.10" && g.text.includes("Kaya Toast"))!.text).toContain("A406");
    await setPrinter("qdef", printerBody({ name: "Default", roles: ["kitchen"], connection: { host: "10.0.0.9", port: 9100 }, active: false }));
    await setPrinter("qon", printerBody({ name: "Asks", roles: ["kitchen"], connection: { host: "10.0.0.10", port: 9100 }, active: false }));
  });

  it("a printer can be set to leave the queue number off its tickets", async () => {
    await setPrinter("cuts", printerBody({ name: "Cuts", roles: ["kitchen"], showQueue: false, connection: { host: "10.0.0.8", port: 9100 } }));
    const o = withChoices(newId(), "A405", [{ id: "kaya-toast", name: "Kaya Toast", qty: 1 }]);
    await push(o.events);
    const { got, send } = capture();
    await drain(send);
    const mine = got.find((g) => g.host === "10.0.0.8" && g.text.includes("Kaya Toast"))!;
    expect(mine.text).not.toContain("A405");
    expect(got.some((g) => g.host === "10.0.0.6" && g.text.includes("A405"))).toBe(true); // a printer that was not changed still shows it
    const list = (await call("/api/printers", { staff: mgr, device: till.token })).json.printers as Array<{ id: string; showQueue: boolean }>;
    expect(list.find((x) => x.id === "cuts")!.showQueue).toBe(false);
    await setPrinter("cuts", printerBody({ name: "Cuts", roles: ["kitchen"], cutMode: "category", connection: { host: "10.0.0.8", port: 9100 } }));
  });

  it("the setting is validated and saved, and a reprint follows it", async () => {
    expect((await setPrinter("cuts", printerBody({ roles: ["kitchen"], cutMode: "everything" }))).status).toBe(400);
    const list = (await call("/api/printers", { staff: mgr, device: till.token })).json.printers as Array<{ id: string; cutMode: string }>;
    expect(list.find((x) => x.id === "cuts")!.cutMode).toBe("category");
    await setPrinter("cuts", printerBody({ name: "Cuts", roles: ["kitchen"], connection: { host: "10.0.0.8", port: 9100 }, active: false }));
  });
});

describe("quick service: ready once the kitchen has the tickets", () => {
  const online = (items: Array<{ id: string; name: string; qty: number }>, queue: string, o: { accepted?: boolean; pay?: boolean } = {}) => {
    const x = orderEvents(items, { queue, pay: o.pay === false ? undefined : "credit" });
    x.events[0].source = "online";
    x.events[0].spot = "Table 19";
    if (o.accepted !== false) x.events.splice(1, 0, x.mk({ type: "OrderAccepted" }));
    return x;
  };
  const statusOf = async (orderId: string) => (await call(`/api/shop/orders/${orderId}`)).json.status as string;
  /** Deliver waiting jobs one at a time, the way a slow printer would, until this order is ready (or nothing is left). */
  const deliverOneByOne = async (orderId: string) => {
    const seen: string[] = [];
    for (let i = 0; i < 40; i++) {
      const claim = (await call("/api/print/claim", { body: { limit: 1 }, device: hub.token })).json.jobs as Array<{ id: string }>;
      if (!claim.length) break;
      await call(`/api/print/jobs/${claim[0]!.id}/done`, { method: "POST", body: {}, device: hub.token });
      seen.push(await statusOf(orderId));
      if (seen[seen.length - 1] === "ready") break;
    }
    return seen;
  };
  const kitchenJobs = async (orderId: string) => (await jobsFor(orderId)).filter((j) => j.doc_type === "kitchen");

  it("a paid, accepted online order goes from the queue to Ready to serve when its ticket is delivered", async () => {
    const o = online([{ id: "kaya-toast", name: "Kaya Toast", qty: 1 }], "W601");
    await push(o.events);
    expect(await statusOf(o.orderId)).toBe("queued");
    const seen = await deliverOneByOne(o.orderId);
    expect(seen[seen.length - 1]).toBe("ready");
  });

  it("stays in the queue until every kitchen ticket has been delivered", async () => {
    await setPrinter("cuts", printerBody({ name: "Cuts", roles: ["kitchen"], cutMode: "unit", connection: { host: "10.0.0.8", port: 9100 } }));
    const o = online([{ id: "kaya-toast", name: "Kaya Toast", qty: 2 }], "W602");
    await push(o.events);
    expect((await kitchenJobs(o.orderId)).length).toBeGreaterThanOrEqual(2); // one ticket per unit on the "cuts" printer, and the others
    const seen = await deliverOneByOne(o.orderId);
    expect(seen[seen.length - 1]).toBe("ready");
    expect(seen.slice(0, -1).every((x) => x === "queued")).toBe(true); // never ready while one of its tickets was still waiting
    expect((await kitchenJobs(o.orderId)).every((j) => j.status === "done")).toBe(true);
    await setPrinter("cuts", printerBody({ name: "Cuts", roles: ["kitchen"], connection: { host: "10.0.0.8", port: 9100 }, active: false }));
  });

  it("a ticket that failed keeps the order in the queue, and an order nobody has accepted is left alone", async () => {
    const o = online([{ id: "kaya-toast", name: "Kaya Toast", qty: 1 }], "W603");
    await push(o.events);
    const claim = (await call("/api/print/claim", { body: { limit: 10 }, device: hub.token })).json.jobs as Array<{ id: string }>;
    const mine = (await kitchenJobs(o.orderId)).filter((j) => claim.some((c) => c.id === j.id));
    expect(mine.length).toBeGreaterThan(0);
    await call(`/api/print/jobs/${mine[0]!.id}/failed`, { method: "POST", body: { error: "paper out" }, device: hub.token });
    for (const c of claim.filter((c) => c.id !== mine[0]!.id)) await call(`/api/print/jobs/${c.id}/done`, { method: "POST", body: {}, device: hub.token });
    expect(await statusOf(o.orderId)).toBe("queued");
    await db.query("DELETE FROM print_jobs WHERE order_id=$1", [o.orderId]); // leave the queue as it was for the next tests
    const u = online([{ id: "kaya-toast", name: "Kaya Toast", qty: 1 }], "W604", { accepted: false });
    await push(u.events);
    expect(await statusOf(u.orderId)).toBe("received");
    await db.query("DELETE FROM print_jobs WHERE order_id=$1", [u.orderId]);
  });
});

describe("delivery: retries, leases, competition", () => {
  const fresh = async () => {
    await db.query("UPDATE print_jobs SET status='done' WHERE status IN ('queued','leased')"); // clear earlier leftovers
    await setPrinter("solo", printerBody({ name: "Solo", roles: ["receipt"], connection: { host: "10.0.1.1", port: 9100 } }));
    for (const id of ["front", "pass"]) await db.query("UPDATE printers SET active=false WHERE id=$1", [id]);
  };

  it("a printer that is off: the job waits, is retried later, and prints once it is back", async () => {
    await fresh();
    const o = orderEvents([{ id: "kopi", name: "Coffee", qty: 1 }], { queue: "A401", pay: "cash" });
    await push(o.events);
    const failing: Sender = async () => { throw new Error("connect ECONNREFUSED 10.0.1.1:9100"); };
    const r = await agent(failing);
    expect(r).toEqual({ delivered: 0, failed: 1 });
    const j = (await jobsFor(o.orderId))[0]!;
    expect(j.status).toBe("queued");
    expect(j.attempts).toBe(1);
    expect(j.last_error).toContain("ECONNREFUSED");
    expect(await agent(capture().send)).toEqual({ delivered: 0, failed: 0 }); // backing off: not handed out yet
    await db.query("UPDATE print_jobs SET next_attempt_at = now() WHERE id=$1", [j.id]);
    const ok = capture();
    expect((await agent(ok.send)).delivered).toBe(1);
    expect((await jobsFor(o.orderId))[0]!.status).toBe("done");
    expect(ok.got[0]!.text).toContain("A401");
  });

  it("gives up after the maximum attempts, shows why, and can be retried by a manager", async () => {
    await fresh();
    const o = orderEvents([{ id: "kopi", name: "Coffee", qty: 1 }], { queue: "A402", pay: "cash" });
    await push(o.events);
    const failing: Sender = async () => { throw new Error("paper jam"); };
    for (let i = 0; i < MAX_ATTEMPTS; i++) {
      await db.query("UPDATE print_jobs SET next_attempt_at = now() WHERE order_id=$1 AND status='queued'", [o.orderId]);
      await agent(failing);
    }
    const j = (await jobsFor(o.orderId))[0]!;
    expect(j.status).toBe("failed");
    expect(j.attempts).toBe(MAX_ATTEMPTS);
    expect(j.last_error).toBe("paper jam");
    expect((await call(`/api/print/jobs/${j.id}/retry`, { method: "POST", body: {}, staff: cashier, device: till.token })).status).toBe(403);
    expect((await call(`/api/print/jobs/${j.id}/retry`, { method: "POST", body: {}, staff: mgr, device: till.token })).status).toBe(200);
    const ok = capture();
    expect((await agent(ok.send)).delivered).toBe(1);
  });

  it("if an agent dies mid-print, the job is parked as unconfirmed and never printed again on its own", async () => {
    await fresh();
    const o = orderEvents([{ id: "kopi", name: "Coffee", qty: 1 }], { queue: "A403", pay: "cash" });
    await push(o.events);
    const first = await queue().claim(hub.id, 5);
    expect(first).toHaveLength(1);
    expect(await queue().claim(hub.id, 5)).toHaveLength(0); // still leased: nobody else gets it
    await db.query("UPDATE print_jobs SET leased_until = now() - interval '1 second' WHERE id=$1", [first[0]!.id]);
    expect(await queue().claim(other.id, 5)).toHaveLength(0); // no silent reprint
    const parked = (await queue().listJobs("unconfirmed")).find((j) => j.id === first[0]!.id);
    expect(parked?.last_error).toMatch(/unconfirmed/);
    expect(await queue().retryFailed(first[0]!.id)).toBe(true); // a person chose to reprint
    const again = await queue().claim(other.id, 5);
    expect(again.map((j) => j.id)).toEqual([first[0]!.id]);
    await queue().markDone(again[0]!.id);
  });

  it("a printer is handed one job at a time, and left to finish printing before the next (two tickets sent back to back mix on paper)", async () => {
    await fresh();
    await db.query("UPDATE print_jobs SET updated_at = now() - interval '1 hour' WHERE status='done'"); // earlier tests' prints are long finished
    // Two tickets waiting for the same printer.
    await push(orderEvents([{ id: "kopi", name: "Coffee", qty: 1 }], { queue: "A405", pay: "cash" }).events);
    await push(orderEvents([{ id: "kopi", name: "Coffee", qty: 1 }], { queue: "A406", pay: "cash" }).events);
    const spaced = new PrintStore(db, "bp", true);
    const first = await spaced.claim(hub.id, 10);
    expect(first).toHaveLength(1); // not both at once
    expect(await spaced.claim(hub.id, 10)).toHaveLength(0); // the first is still out with the hub
    await spaced.markDone(first[0]!.id);
    expect(await spaced.claim(hub.id, 10)).toHaveLength(0); // just printed: give the printer a moment
    await db.query("UPDATE print_jobs SET updated_at = now() - interval '20 seconds' WHERE id=$1", [first[0]!.id]);
    const next = await spaced.claim(hub.id, 10);
    expect(next).toHaveLength(1);
    await spaced.markDone(next[0]!.id);
  });

  it("a failure after the printer connection was made is parked as unconfirmed, not retried", async () => {
    await fresh();
    await push(orderEvents([{ id: "kopi", name: "Coffee", qty: 1 }], { queue: "A404", pay: "cash" }).events);
    const [j] = await queue().claim(hub.id, 5);
    expect(await queue().markFailed(j!.id, "connection reset", true)).toBe("unconfirmed");
    expect(await queue().claim(hub.id, 5)).toHaveLength(0);
    await queue().retryFailed(j!.id);
    const [k] = await queue().claim(hub.id, 5);
    await queue().markDone(k!.id);
  });

  it("two agents claiming at once never receive the same job", async () => {
    await fresh();
    for (let i = 0; i < 10; i++) await push(orderEvents([{ id: "kopi", name: "Coffee", qty: 1 }], { queue: `B${i}`, pay: "cash" }).events);
    const [a, b] = await Promise.all([queue().claim(hub.id, 10), queue().claim(other.id, 10)]);
    const ids = [...a, ...b].map((j) => j.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBe(10);
    for (const j of [...a, ...b]) await queue().markDone(j.id);
  });

  it("jobs for one printer come out in the order they were made", async () => {
    await fresh();
    for (const q of ["C1", "C2", "C3"]) await push(orderEvents([{ id: "kopi", name: "Coffee", qty: 1 }], { queue: q, pay: "cash" }).events);
    const { got, send } = capture();
    await agent(send);
    expect(got.map((g) => /C[123]/.exec(g.text)![0])).toEqual(["C1", "C2", "C3"]);
  });

  it("backoff grows, then caps", () => {
    expect([1, 2, 3, 4, 5, 8].map(backoffSeconds)).toEqual([5, 15, 45, 120, 120, 120]);
  });

  it("the agent needs an enrolled device", async () => {
    expect((await call("/api/print/claim", { body: {} })).status).toBe(401);
    expect((await call("/api/print/claim", { body: {}, device: "nope" })).status).toBe(401);
  });
});

describe("raster mode", () => {
  it("the renderer draws Chinese and Tamil as real shapes, and a bitmap as wide as the paper", () => {
    for (const text of ["咖啡 Kopi", "தமிழ்"]) {
      const b = canvasRenderer.text(text, 384, { align: "center" });
      expect(b.width).toBe(384);
      expect(b.height).toBeGreaterThan(10);
      expect(b.pixels.reduce((n, v) => n + v, 0)).toBeGreaterThan(40);
    }
  });

  it("long text wraps instead of running off the paper", () => {
    const one = canvasRenderer.text("Short", 384, {});
    const many = canvasRenderer.text("A very long item name that cannot possibly fit on one line of a narrow receipt " .repeat(2), 384, {});
    expect(many.height).toBeGreaterThan(one.height * 2);
  });

  it("a raster printer's job is bitmaps (GS v 0) and not text, and the preview of a plain printer is unchanged", async () => {
    await db.query("UPDATE print_jobs SET status='done' WHERE status IN ('queued','leased')");
    for (const id of ["front", "pass", "solo"]) await db.query("UPDATE printers SET active=false WHERE id=$1", [id]);
    await setPrinter("pic", printerBody({ name: "Picture", roles: ["receipt"], raster: true, connection: { host: "10.0.2.1", port: 9100 } }));
    const o = orderEvents([{ id: "kopi", name: "Coffee", qty: 1 }], { queue: "A501", pay: "cash" });
    await push(o.events);
    const [j] = await queue().claim(hub.id, 5);
    const bytes = Array.from(j!.payload);
    expect(bytes.some((v, i) => v === 0x1d && bytes[i + 1] === 0x76 && bytes[i + 2] === 0x30)).toBe(true);
    expect(Buffer.from(bytes).toString("latin1")).not.toContain("A501"); // drawn, not sent as text
    await queue().markDone(j!.id);
    await db.query("UPDATE printers SET active=false WHERE id='pic'");
  });
});

describe("reprints and test pages", () => {
  it("any staff member can reprint a receipt, and it is a fresh job each time", async () => {
    await db.query("UPDATE printers SET active=true WHERE id='front'");
    await db.query("UPDATE printers SET active=false WHERE id='solo'");
    const o = orderEvents([{ id: "kopi", name: "Coffee", qty: 1 }], { queue: "A501", pay: "cash" });
    await push(o.events);
    const a = await call("/api/print/reprint", { body: { orderId: o.orderId, docType: "receipt" }, staff: cashier, device: till.token });
    const b = await call("/api/print/reprint", { body: { orderId: o.orderId, docType: "receipt" }, staff: cashier, device: till.token });
    expect(a.json.queued).toBe(1);
    expect(b.json.queued).toBe(1);
    expect((await jobsFor(o.orderId)).filter((j) => j.doc_type === "receipt")).toHaveLength(3);
  });

  it("rejects an unknown order, a bad document type, and no session", async () => {
    expect((await call("/api/print/reprint", { body: { orderId: "ghost", docType: "receipt" }, staff: cashier, device: till.token })).status).toBe(404);
    expect((await call("/api/print/reprint", { body: { orderId: "x", docType: "label" }, staff: cashier, device: till.token })).status).toBe(400);
    expect((await call("/api/print/reprint", { body: { orderId: "x", docType: "receipt" }, device: till.token })).status).toBe(401);
  });

  it("a test page reaches a printer so setup can be checked", async () => {
    const r = await call("/api/printers/front/test", { method: "POST", body: {}, staff: mgr, device: till.token });
    expect(r.status).toBe(200);
    const { got, send } = capture();
    await agent(send);
    expect(got.some((g) => g.text.includes("PRINTER TEST"))).toBe(true);
    expect((await call("/api/printers/nope/test", { method: "POST", body: {}, staff: mgr, device: till.token })).status).toBe(404);
  });
});

describe("the real network path", () => {
  it("writes the bytes to a TCP printer on its raw port", async () => {
    const received: Buffer[] = [];
    const srv: Server = createServer((s) => s.on("data", (d) => received.push(d)));
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const port = (srv.address() as { port: number }).port;
    await sendRaw("127.0.0.1", port, Buffer.from([0x1b, 0x40, 0x41, 0x0a]));
    await new Promise((r) => setTimeout(r, 100));
    expect(Buffer.concat(received)).toEqual(Buffer.from([0x1b, 0x40, 0x41, 0x0a]));
    srv.close();
  });

  it("reports a refused connection as an error rather than succeeding silently", async () => {
    const srv = createServer();
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const port = (srv.address() as { port: number }).port;
    await new Promise<void>((r) => srv.close(() => r()));
    await expect(sendRaw("127.0.0.1", port, Buffer.from("x"))).rejects.toThrow();
  });
});

describe("no printers configured", () => {
  it("queues nothing and does not complain", async () => {
    await db.query("UPDATE printers SET active=false");
    const before = (await jobs()).length;
    const o = orderEvents([{ id: "kopi", name: "Coffee", qty: 1 }], { queue: "A601", pay: "cash" });
    expect((await push(o.events)).status).toBe(200);
    expect((await jobs()).length).toBe(before);
  });
});
