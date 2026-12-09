import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Small order limits so the limiter can be exercised: per member, and per address for guests.
process.env.ORDER_LIMIT_MEMBER = "4";
process.env.ORDER_LIMIT_IP = "3";
import { PRESETS, comboAllocation, reduceOrder } from "@pos/core";
import { buildApp } from "../src/app.js";
import { createStaff } from "../src/auth.js";
import { PgCatalogStore } from "../src/catalog.js";
import { seedCatalog } from "../src/catalogSeed.js";
import { createEnrollmentCode, enroll } from "../src/devices.js";
import { normalisePhone } from "../src/members.js";
import { PgEventStore } from "../src/pgStore.js";
import { startTestDb } from "./pg.js";
import type { Db } from "../src/db/pool.js";

let db: Db;
let stop: () => Promise<void>;
let app: Awaited<ReturnType<typeof buildApp>>;
let base = "";
let till = "";
let tillId = "";
let mgr = "";
let cashier = "";
let owner = "";
let ip = 0;

async function call(url: string, o: { method?: string; body?: object; staff?: string; device?: string } = {}) {
  const res = await fetch(base + url, {
    method: o.method ?? (o.body ? "POST" : "GET"),
    headers: { "x-forwarded-for": `198.51.100.${++ip % 250}`, ...(o.body ? { "content-type": "application/json" } : {}), ...(o.device !== "" ? { "x-device-token": o.device ?? till } : {}), ...(o.staff ? { authorization: `Bearer ${o.staff}` } : {}) },
    body: o.body ? JSON.stringify(o.body) : undefined,
  });
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, json };
}
const signUp = async (email: string, name: string) => {
  const s = await call("/api/shop/auth/email/start", { body: { email }, device: "" });
  const v = await call("/api/shop/auth/email/verify", { body: { email, code: s.json.devCode, name }, device: "" });
  return v.json.member as { id: string; pointsBalance: number };
};
const list = (q = "", staff = mgr) => call(`/api/members${q ? `?q=${encodeURIComponent(q)}` : ""}`, { staff });

beforeAll(async () => {
  ({ db, stop } = await startTestDb());
  // These tests are about other things and use small sums: the shop's minimum top-up (S$10 by default) is switched off here.
  await db.query("INSERT INTO merchant_settings (merchant_id, key, value) VALUES ($1,'credit',$2::jsonb) ON CONFLICT (merchant_id, key) DO UPDATE SET value=EXCLUDED.value", ["bp", JSON.stringify({ minTopupCents: 0 })]);
  const cat = new PgCatalogStore(db, "bp");
  await cat.ensureSeeded(seedCatalog());
  app = await buildApp({ config: PRESETS.fastServe("bp", "Bailey & Patch", "EV"), db, logger: false, store: new PgEventStore(db, "bp", "EV"), catalog: cat, catalogAdmin: cat, trustProxy: true });
  await app.listen({ port: 0, host: "127.0.0.1" });
  base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
  const c = await createEnrollmentCode(db, { merchantId: "bp", outletId: "EV", createdBy: null });
  const e = (await enroll(db, "bp", c.code, "Manager laptop"))!;
  till = e.token;
  tillId = e.device.id;
  await createStaff(db, { merchantId: "bp", code: "MGR", name: "Max", role: "manager", pin: "222222" });
  await createStaff(db, { merchantId: "bp", code: "C1", name: "Cat", role: "cashier", pin: "3333" });
  await createStaff(db, { merchantId: "bp", code: "OWN1", name: "Olive", role: "owner", pin: "999999" });
  owner = (await call("/api/auth/login", { body: { code: "OWN1", pin: "999999" } })).json.token;
  mgr = (await call("/api/auth/login", { body: { code: "MGR", pin: "222222" } })).json.token;
  cashier = (await call("/api/auth/login", { body: { code: "C1", pin: "3333" } })).json.token;
}, 120_000);
afterAll(async () => {
  await app?.close();
  await stop?.();
});

describe("managing members: points and prepaid credit", () => {
  it("lists members with their points and credit, and searches by name, email or phone", async () => {
    const a = await signUp("ann@example.com", "Ann Tan");
    await signUp("bob@example.com", "Bob Lim");
    await call("/api/shop/me", { method: "PATCH", body: { phone: "+65 9123 4567" }, staff: undefined, device: "" }).catch(() => undefined);
    const all = await list();
    expect(all.json.total).toBeGreaterThanOrEqual(2);
    const ann = all.json.members.find((m: any) => m.id === a.id);
    expect(ann).toMatchObject({ name: "Ann Tan", email: "ann@example.com", points: 500, creditCents: 0 });
    expect((await list("bob@")).json.members.map((m: any) => m.name)).toEqual(["Bob Lim"]);
    expect((await list("tan")).json.members.map((m: any) => m.id)).toContain(a.id);
    expect((await list("zzz-nobody")).json.members).toEqual([]);
  });

  it("needs a signed-in staff member on an enrolled device", async () => {
    expect((await call("/api/members", {})).status).toBe(401);
    expect((await call("/api/members", { staff: mgr, device: "" })).status).toBe(401);
  });

  it("tops up a member's credit through the wallet, and the list shows the balance", async () => {
    const m = await signUp("credit@example.com", "Cara");
    const r = await call("/api/wallet/topup", { body: { customerId: m.id, amountCents: 5000, idempotencyKey: "t1" }, staff: cashier });
    expect(r.json.ok).toBe(true);
    await call("/api/wallet/topup", { body: { customerId: m.id, amountCents: 5000, idempotencyKey: "t1" }, staff: cashier }); // a retry
    expect((await list("credit@")).json.members[0].creditCents).toBe(5000);
  });

  it("a member's credit history lists each movement, newest first, with who made it", async () => {
    const m = await signUp("hist@example.com", "Hana");
    await call("/api/wallet/topup", { body: { customerId: m.id, amountCents: 700, idempotencyKey: "h1" }, staff: mgr });
    await call("/api/wallet/topup", { body: { customerId: m.id, amountCents: 60, idempotencyKey: "h2" }, staff: cashier });
    const h = await call(`/api/members/${m.id}/credit-history`, { staff: mgr });
    expect(h.status).toBe(200);
    expect(h.json.entries.map((e: any) => [e.amountCents, e.balanceAfterCents])).toEqual([[60, 760], [700, 700]]);
    expect(h.json.entries[0].by).toBeTruthy();
    expect((await call(`/api/members/${m.id}/credit-history`, {})).status).toBe(401);
  });

  it("a manager can add or take points with a reason, once per request, and it is recorded", async () => {
    const m = await signUp("pts@example.com", "Pia");
    const add = await call(`/api/members/${m.id}/points`, { body: { points: 100, note: "Apology for a late order", idempotencyKey: "p1" }, staff: mgr });
    expect(add.json).toMatchObject({ balance: 600, replayed: false });
    const again = await call(`/api/members/${m.id}/points`, { body: { points: 100, note: "Apology for a late order", idempotencyKey: "p1" }, staff: mgr });
    expect(again.json).toMatchObject({ balance: 600, replayed: true }); // pressed twice: counted once
    const take = await call(`/api/members/${m.id}/points`, { body: { points: -50, note: "Entered by mistake", idempotencyKey: "p2" }, staff: mgr });
    expect(take.json.balance).toBe(550);
    const me = (await list("pts@")).json.members[0];
    expect(me.points).toBe(550);
    const audit = await db.query("SELECT detail FROM audit_log WHERE action='member.points' ORDER BY id DESC LIMIT 1");
    expect(audit.rows[0].detail).toMatchObject({ memberId: m.id, points: -50, note: "Entered by mistake" });
  });

  it("refuses points changes that are not allowed", async () => {
    const m = await signUp("nope@example.com", "Ned");
    const body = (o: object) => ({ body: { points: 10, note: "x", idempotencyKey: `k${Math.random()}`, ...o }, staff: mgr });
    expect((await call(`/api/members/${m.id}/points`, { body: { points: 10, note: "x", idempotencyKey: "c1" }, staff: cashier })).status).toBe(403);
    expect((await call(`/api/members/${m.id}/points`, body({ note: "" }))).status).toBe(400); // a reason is required
    expect((await call(`/api/members/${m.id}/points`, body({ points: 0 }))).status).toBe(400);
    expect((await call(`/api/members/${m.id}/points`, body({ points: 1.5 }))).status).toBe(400);
    expect((await call(`/api/members/${m.id}/points`, body({ points: -100000 }))).status).toBe(409); // more than they have
    expect((await call(`/api/members/00000000-0000-0000-0000-000000000000/points`, body({}))).status).toBe(404);
    expect((await list("nope@")).json.members[0].points).toBe(500);
  });
});

const createMember = (body: object, staff = mgr) => call("/api/members", { body, staff });
const importRows = (rows: object[], staff = mgr) => call("/api/members/import", { body: { rows }, staff });
const emailIn = async (email: string) => {
  const s = await call("/api/shop/auth/email/start", { body: { email }, device: "" });
  return (await call("/api/shop/auth/email/verify", { body: { email, code: s.json.devCode }, device: "" })).json as { token: string; member: { id: string } };
};
const credit = async (memberId: string) => (await call(`/api/members?q=${encodeURIComponent(memberId.slice(0, 8))}`, { staff: mgr })).json;

describe("phone numbers", () => {
  it("are put in one form so a person is found however it was typed", () => {
    expect(normalisePhone("9123 4567")).toBe("+6591234567");
    expect(normalisePhone("+65 9123-4567")).toBe("+6591234567");
    expect(normalisePhone("6591234567")).toBe("+6591234567");
    expect(normalisePhone("0060 12 345 6789")).toBe("+60123456789");
    expect(normalisePhone("12345")).toBeNull();
    expect(normalisePhone("abc")).toBeNull();
    expect(normalisePhone("")).toBeNull();
  });
});

describe("adding members by hand", () => {
  it("creates a member with opening credit, and finds them by phone", async () => {
    const r = await createMember({ name: "Mei Lin", phone: "9000 1111", creditCents: 5000 });
    expect(r.json).toMatchObject({ created: true, member: { name: "Mei Lin", phone: "+659000111" + "1" }, creditCents: 5000 });
    const found = (await list("90001111")).json.members;
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ phone: "+65900011" + "11", creditCents: 5000, points: 500 }); // the welcome gift is whatever the shop has set; with rewards off it is zero
  });

  it("does not make a second member, or add credit again, for someone already there", async () => {
    const a = await createMember({ name: "Dee", email: "dee@example.com", phone: "9000 2222", creditCents: 1000 });
    const again = await createMember({ name: "Dee T", email: "DEE@example.com", creditCents: 9999 });
    expect(again.json).toMatchObject({ created: false, creditCents: 1000 });
    expect(again.json.member.id).toBe(a.json.member.id);
    const byPhone = await createMember({ phone: "+65 9000 2222", creditCents: 777 });
    expect(byPhone.json).toMatchObject({ created: false, creditCents: 1000 });
  });

  it("refuses what cannot work", async () => {
    expect((await createMember({ name: "Nobody" })).status).toBe(400); // no way to sign in
    expect((await createMember({ phone: "12" })).status).toBe(400);
    expect((await createMember({ email: "not-an-email" })).status).toBe(400);
    expect((await createMember({ phone: "9000 3333", creditCents: -5 })).status).toBe(400);
    expect((await createMember({ phone: "9000 3333", creditCents: 25_000 }, cashier)).status).toBe(403); // over the cashier limit
    expect((await call("/api/members", { body: { phone: "9000 3333" } })).status).toBe(401);
  });

  it("a member made here signs in by email and finds their credit waiting", async () => {
    await createMember({ name: "Zed", email: "zed@example.com", creditCents: 3000 });
    const s = await emailIn("zed@example.com");
    const me = await call("/api/shop/me", { staff: s.token, device: "" });
    expect(me.json.member.name).toBe("Zed");
    expect(me.json.creditCents).toBe(3000);
  });
});

describe("importing a list of members", () => {
  it("creates the new ones with credit, skips people already there, and says what was wrong with the rest", async () => {
    await createMember({ name: "Existing", email: "existing@example.com", creditCents: 100 });
    const r = await importRows([
      { name: "Ann", email: "ann.import@example.com", credit: "20" },
      { name: "Ben", phone: "9000 4444", credit: 12.5 },
      { name: "Existing", email: "existing@example.com", credit: 999 },
      { name: "Nobody" },
      { name: "Bad phone", phone: "7" },
      { name: "Bad credit", email: "bc@example.com", credit: "lots" },
    ]);
    expect(r.json).toMatchObject({ created: 2, existed: 1, invalid: 3, creditedCents: 3250 });
    expect(r.json.results.map((x: any) => x.status)).toEqual(["created", "created", "exists", "invalid", "invalid", "invalid"]);
    expect((await list("ann.import")).json.members[0].creditCents).toBe(2000);
    expect((await list("90004444")).json.members[0].creditCents).toBe(1250);
    expect((await list("existing@")).json.members[0].creditCents).toBe(100); // untouched
    // the same file again changes nothing
    const again = await importRows([{ name: "Ann", email: "ann.import@example.com", credit: "20" }, { name: "Ben", phone: "9000 4444", credit: 12.5 }]);
    expect(again.json).toMatchObject({ created: 0, existed: 2, creditedCents: 0 });
    expect((await list("ann.import")).json.members[0].creditCents).toBe(2000);
  });

  it("is for managers, and refuses an empty or huge file", async () => {
    expect((await importRows([{ email: "x@example.com" }], cashier)).status).toBe(403);
    expect((await importRows([])).status).toBe(400);
    expect((await importRows(Array.from({ length: 1001 }, (_, i) => ({ email: `m${i}@example.com` })))).status).toBe(400);
  });
});

describe("paying for an order with member credit", () => {
  const order = (token: string | undefined, o: object = {}) => call("/api/shop/orders", { staff: token, device: "", body: { channelId: "take-away", items: [{ productId: "kaya-toast", qty: 2 }], customerPhone: "9123 4567", ...((o as { payWithCredit?: boolean }).payWithCredit ? { idempotencyKey: `k-${++ip}-${Math.random().toString(36).slice(2)}` } : {}), ...o } });
  const creditOf = async (email: string) => (await list(email)).json.members[0].creditCents as number;

  it("sells a combo: the base price plus the top-up for a swapped part, and a part that is off cannot be picked", async () => {
    const part = (g: string, id: string, name: string, extra = 0, d = false) => ({ id, name, priceCents: extra, productId: id, ...(d ? { default: true } : {}) });
    const made = await call("/api/catalog/products", { staff: mgr, body: { id: "set-a", name: "Set A", category: "Combos", priceCents: 300, options: [
      { id: "main", name: "Main", kind: "single", required: true, choices: [part("main", "kaya-toast", "Kaya Toast", 0, true)] },
      { id: "drink", name: "Drink", kind: "single", required: true, choices: [part("drink", "teh", "Teh", 0, true), part("drink", "kopi", "Coffee", 50)] },
    ] } });
    expect(made.status).toBe(200);
    // A combo cannot point at an item that does not exist.
    expect((await call("/api/catalog/products", { staff: mgr, body: { id: "set-bad", name: "Bad", category: "Combos", priceCents: 300, options: [{ id: "m", name: "Main", kind: "single", required: true, choices: [part("m", "ghost", "Ghost", 0, true)] }] } })).status).toBe(400);

    await createMember({ name: "Dee", email: "dee@example.com", creditCents: 5000 });
    const s = await emailIn("dee@example.com");
    const pick = (drink: string) => [{ productId: "set-a", qty: 1, options: [{ groupId: "main", choiceId: "kaya-toast" }, { groupId: "drink", choiceId: drink }] }];
    const plain = await order(s.token, { items: pick("teh") });
    expect(plain.status).toBe(200);
    expect(plain.json.totalCents).toBe(300);
    const swapped = await order(s.token, { items: pick("kopi") });
    expect(swapped.json.totalCents).toBe(350); // base 3.00 + 0.50 for coffee

    // Switch Teh off (sold out): the choice follows it, and the order is refused.
    expect((await call("/api/catalog/products", { staff: mgr, body: { id: "teh", name: (await call("/api/catalog")).json.products.find((p: any) => p.id === "teh").name, category: (await call("/api/catalog")).json.products.find((p: any) => p.id === "teh").category, soldOut: true } })).status).toBe(200);
    const served = (await call("/api/catalog")).json.products.find((p: any) => p.id === "set-a").options.find((g: any) => g.id === "drink");
    expect(served.choices.find((c: any) => c.id === "teh").soldOut).toBe(true);
    expect((await order(s.token, { items: pick("teh") })).status).toBe(400);
    expect((await order(s.token, { items: pick("kopi") })).status).toBe(200);
    // Put it back.
    const teh = (await call("/api/catalog")).json.products.find((p: any) => p.id === "teh");
    await call("/api/catalog/products", { staff: mgr, body: { id: "teh", name: teh.name, category: teh.category, soldOut: false } });
  });

  // Kickoff specification C3.17: a combo can offer itself when one of a set's items is chosen on its own ("Make it a meal?").
  it("an upsell combo: the setting is saved with the set, served to the shop, and refused on a group that is not a set", async () => {
    const part = (id: string, name: string) => ({ id, name, priceCents: 0, productId: id, default: true });
    const made = await call("/api/catalog/products", { staff: mgr, body: { id: "set-up", name: "Toast Set", category: "Combos", priceCents: 400, options: [
      { id: "main", name: "Main", kind: "single", required: true, upsell: true, choices: [part("kaya-toast", "Kaya Toast")] },
      { id: "drink", name: "Drink", kind: "single", required: true, choices: [part("kopi", "Coffee")] },
    ] } });
    expect(made.status).toBe(200);
    const served = ((await call("/api/catalog")).json.products as any[]).find((p) => p.id === "set-up");
    expect(served.options.map((g: any) => [g.id, g.upsell ?? false])).toEqual([["main", true], ["drink", false]]);
    const wrong = await call("/api/catalog/products", { staff: mgr, body: { id: "plain-up", name: "Plain", category: "Food", priceCents: 300, options: [{ id: "x", name: "Extras", kind: "multi", required: false, upsell: true, choices: [{ id: "egg", name: "Egg", priceCents: 50 }] }] } });
    expect(wrong.status).toBe(400);
    expect((await call("/api/catalog/products/set-up", { method: "DELETE", staff: mgr })).status).toBeLessThan(500);
  });

  // Kickoff specification C3.2 and C3.3: two variant axes, and each combination is one variant with its own price and barcode.
  it("a variant grid: combinations are saved with the item, priced on a price list, and refused when they name no real choice", async () => {
    const options = (cells: object) => [
      { id: "size", name: "Size", kind: "single", required: true, variant: true, choices: [{ id: "m", name: "Medium", priceCents: 0, default: true, cells }, { id: "l", name: "Large", priceCents: 100 }] },
      { id: "temp", name: "Temperature", kind: "single", required: true, variant: true, choices: [{ id: "hot", name: "Hot", priceCents: 0, default: true }, { id: "iced", name: "Iced", priceCents: 50 }] },
    ];
    const save = (cells: object) => call("/api/catalog/products", { staff: mgr, body: { id: "grid-coffee", name: "Grid Coffee", category: "Drinks", priceCents: 300, options: options(cells) } });
    expect((await save({ cold: { priceCents: 80 } })).status).toBe(400); // "cold" is not a temperature
    expect((await save({ iced: { priceCents: 80, barcode: "GRID-M-ICED" } })).status).toBe(200);
    const served = ((await call("/api/catalog")).json.products as any[]).find((p) => p.id === "grid-coffee");
    expect(served.options[0].choices[0].cells).toEqual({ iced: { priceCents: 80, barcode: "GRID-M-ICED" } });
    // The combination's own price on a price list, under the two choices' ids joined.
    const bookId = (await call("/api/catalog")).json.defaultPricebookId;
    const bulk = (optionPrices: object) => call(`/api/catalog/pricebooks/${bookId}/bulk`, { staff: mgr, body: { optionPrices } });
    expect((await bulk({ "grid-coffee>size>m+cold": 60 })).status).toBe(400);
    expect((await bulk({ "grid-coffee>temp>m+iced": 60 })).status).toBe(400); // the first variant group holds the grid
    expect((await bulk({ "grid-coffee>size>m+iced": 60 })).status).toBe(200);
    expect((await call("/api/catalog")).json.pricebooks.find((b: any) => b.id === bookId).optionPrices["grid-coffee>size>m+iced"]).toBe(60);
    expect((await bulk({ "grid-coffee>size>m+iced": null })).status).toBe(200);
    expect((await call("/api/catalog/products/grid-coffee", { method: "DELETE", staff: mgr })).status).toBeLessThan(500);
  });

  // 14 Nov handout 1.5: a part's own options are chosen inside the combo and charged on top; each set can carry its own figure; and what
  // each part sold for alone is kept on the order, so the combo's price can be shared back to its parts.
  it("a combo part with options of its own: chosen inside the combo, charged, and the shares kept with the order", async () => {
    const products = async () => (await call("/api/catalog")).json.products as any[];
    const kopi = (await products()).find((p) => p.id === "kopi");
    const withOptions = await call("/api/catalog/products", { staff: mgr, body: { id: "kopi", name: kopi.name, category: kopi.category, options: [
      { id: "temp", name: "Hot or iced", kind: "single", required: true, choices: [{ id: "hot", name: "Hot", priceCents: 0, default: true }, { id: "iced", name: "Iced", priceCents: 80 }] },
      { id: "extra", name: "Extras", kind: "multi", required: false, choices: [{ id: "shot", name: "Extra shot", priceCents: 100 }] },
    ] } });
    expect(withOptions.status).toBe(200);
    const part = (id: string, name: string, extra = 0, d = false) => ({ id, name, priceCents: extra, productId: id, ...(d ? { default: true } : {}) });
    const made = await call("/api/catalog/products", { staff: mgr, body: { id: "set-b", name: "Set B", category: "Combos", priceCents: 400, options: [
      { id: "main", name: "Main", kind: "single", required: true, allocCents: 250, choices: [part("kaya-toast", "Kaya Toast", 0, true)] },
      { id: "drink", name: "Drink", kind: "single", required: true, allocCents: 150, choices: [part("kopi", "Coffee", 0, true)] },
    ] } });
    expect(made.status).toBe(200);
    // A figure that is not an amount is refused.
    expect((await call("/api/catalog/products", { staff: mgr, body: { id: "set-c", name: "Set C", category: "Combos", priceCents: 400, options: [{ id: "main", name: "Main", kind: "single", required: true, allocCents: -5, choices: [part("kaya-toast", "Kaya Toast", 0, true)] }] } })).status).toBe(400);

    await createMember({ name: "Eve", email: "eve.combo@example.com", creditCents: 5000 });
    const s = await emailIn("eve.combo@example.com");
    const pick = (extra: object[]) => [{ productId: "set-b", qty: 1, options: [{ groupId: "main", choiceId: "kaya-toast" }, { groupId: "drink", choiceId: "kopi" }, ...extra] }];
    // The coffee's hot-or-iced must be answered inside the combo.
    expect((await order(s.token, { items: pick([]) })).status).toBe(400);
    const o = await order(s.token, { items: pick([{ groupId: "drink>kopi>temp", choiceId: "iced" }, { groupId: "drink>kopi>extra", choiceId: "shot" }]) });
    expect(o.status).toBe(200);
    expect(o.json.totalCents).toBe(580); // 4.00 + 0.80 iced + 1.00 extra shot; the coffee's own 2.20 is never added

    const state = reduceOrder(o.json.orderId, await new PgEventStore(db, "bp", "EV").eventsForOrder(o.json.orderId))!;
    const line = state.lines[0]!;
    expect(line.options!.map((x) => [x.group, x.name])).toEqual([["Main", "Kaya Toast"], ["Drink", "Coffee"], ["Coffee: Hot or iced", "Iced"], ["Coffee: Extras", "Extra shot"]]);
    expect(line.options![1]).toMatchObject({ productId: "kopi", aloneCents: 220, setCents: 150 });
    expect(line.options![2]).toMatchObject({ partOf: "kopi" });
    const shares = comboAllocation(line);
    expect(shares.reduce((n, x) => n + x.cents, 0)).toBe(580);
    expect(shares.map((x) => x.productId)).toEqual(["kaya-toast", "kopi"]);
    expect(shares.every((x) => x.cents > 0)).toBe(true);

    // Handout 1.6: an option's price follows the price list. On the list take-away orders use here, Iced is S$1.00, not 80c.
    const cat = (await call("/api/catalog")).json;
    const bookId = (cat.assignments.find((a: any) => a.channelId === "take-away" && !a.outletId) ?? cat.assignments.find((a: any) => a.channelId === "take-away"))?.pricebookId ?? cat.defaultPricebookId;
    const bulk = (optionPrices: object, staff = mgr) => call(`/api/catalog/pricebooks/${bookId}/bulk`, { staff, body: { optionPrices } });
    expect((await bulk({ "kopi>temp>nope": 100 })).status).toBe(400); // not an option this item has
    expect((await bulk({ "kopi>temp>iced": -1 })).status).toBe(400);
    expect((await bulk({ "kopi>temp>iced": 100 }, cashier)).status).toBe(403);
    expect((await bulk({ "kopi>temp>iced": 100 })).status).toBe(200);
    expect((await call("/api/catalog")).json.pricebooks.find((b: any) => b.id === bookId).optionPrices).toEqual({ "kopi>temp>iced": 100 });
    const dearer = await order(s.token, { items: pick([{ groupId: "drink>kopi>temp", choiceId: "iced" }]) });
    expect(dearer.json.totalCents).toBe(500); // 4.00 + 1.00
    expect((await bulk({ "kopi>temp>iced": null })).status).toBe(200);
    expect((await order(s.token, { items: pick([{ groupId: "drink>kopi>temp", choiceId: "iced" }]) })).json.totalCents).toBe(480);

    // Put the coffee back as it was, so it is a plain part again.
    expect((await call("/api/catalog/products", { staff: mgr, body: { id: "kopi", name: kopi.name, category: kopi.category, options: [] } })).status).toBe(200);
  });

  it("charges the container deposit for an item set to carry it, and a rename does not switch it off", async () => {
    await createMember({ name: "Quin", email: "quin.deposit@example.com", creditCents: 3000 });
    const s = await emailIn("quin.deposit@example.com");
    const cat = async () => (await call("/api/catalog")).json.products.find((p: any) => p.id === "teh");
    const t = await cat();
    const price = (await call("/api/catalog")).json.pricebooks.find((b: any) => b.id === "standard").prices.teh as number;
    await call("/api/catalog/products", { staff: mgr, body: { id: "teh", name: t.name, category: t.category, bcrs: true } });
    expect((await cat()).bcrs).toBe(true);
    // A rename, or a sold-out toggle, sends no deposit setting: it must stay on.
    await call("/api/catalog/products", { staff: mgr, body: { id: "teh", name: t.name + " Special", category: t.category } });
    expect((await cat()).bcrs).toBe(true);
    const placed = await order(s.token, { items: [{ productId: "teh", qty: 2 }], payWithCredit: false });
    expect(placed.json.totalCents).toBe(price * 2 + 20); // take-away: no service charge; 10c deposit for each of the 2
    await call("/api/catalog/products", { staff: mgr, body: { id: "teh", name: t.name, category: t.category, bcrs: false } });
    expect((await cat()).bcrs).toBeUndefined();
  });

  it("takes the credit, marks the order paid and accepted, and it is ready for the kitchen", async () => {
    await createMember({ name: "Cy", email: "cy@example.com", creditCents: 2000 });
    const s = await emailIn("cy@example.com");
    const quote = await order(s.token, { payWithCredit: true });
    expect(quote.status).toBe(200);
    const total = quote.json.totalCents;
    expect(quote.json).toMatchObject({ paidWithCreditCents: total, status: "queued", creditBalanceCents: 2000 - total });
    expect(await creditOf("cy@")).toBe(2000 - total);
    const st = (await call(`/api/shop/orders/${quote.json.orderId}`, { device: "" })).json;
    expect(st).toMatchObject({ status: "queued", paidCents: total, canCancel: false });
  });

  it("frozen credit cannot be spent online or by staff, balances stay, and unfreezing restores it", async () => {
    await createMember({ name: "Fay", email: "fay@example.com", creditCents: 2000 });
    const s = await emailIn("fay@example.com");
    expect((await call("/api/credit/freeze", { staff: mgr })).json.frozen).toBe(false);
    expect((await call("/api/credit/freeze", { body: { frozen: true }, staff: cashier, method: "PUT" })).status).toBe(403);
    expect((await call("/api/credit/freeze", { body: { frozen: true }, staff: mgr, method: "PUT" })).json.frozen).toBe(true);
    expect((await call("/api/shop/info", { device: "" })).json.creditFrozen).toBe(true);
    const r = await order(s.token, { payWithCredit: true });
    expect(r.status).toBe(403);
    expect(r.json.error).toBe("credit_frozen");
    expect(await creditOf("fay@")).toBe(2000);
    await call("/api/credit/freeze", { body: { frozen: false }, staff: mgr, method: "PUT" });
    expect((await order(s.token, { payWithCredit: true })).status).toBe(200);
  });

  it("the credit report separates opening credit from later top-ups and spending, and matches the balance", async () => {
    await createMember({ name: "Rae", email: "rae@example.com", creditCents: 1000 });
    const m = (await call("/api/members?q=rae@", { staff: mgr })).json.members[0];
    await call("/api/wallet/topup", { body: { customerId: m.id, amountCents: 119, idempotencyKey: "rep1" }, staff: mgr });
    const sess = await emailIn("rae@example.com");
    await order(sess.token, { payWithCredit: true });
    const rep = (await call("/api/reports/credit", { staff: mgr })).json.members.find((x: any) => x.id === m.id);
    expect(rep.openingCents).toBe(1000);
    expect(rep.topupsCents).toBe(119);
    expect(rep.spentCents).toBeGreaterThan(0);
    expect(rep.openingCents + rep.topupsCents - rep.spentCents + rep.refundsCents + rep.adjustmentsCents).toBe(rep.balanceCents);
    expect((await call("/api/reports/credit", {})).status).toBe(401);
  });

  it("a member on the allowed list can still spend while credit is frozen; others cannot", async () => {
    await createMember({ name: "Gus", email: "gus@example.com", creditCents: 3000 });
    await createMember({ name: "Hal", email: "hal@example.com", creditCents: 3000 });
    const gus = (await call("/api/members?q=gus@", { staff: mgr })).json.members[0];
    const sg = await emailIn("gus@example.com");
    const sh = await emailIn("hal@example.com");
    await call("/api/credit/freeze", { body: { frozen: true }, staff: mgr, method: "PUT" });
    expect((await call(`/api/credit/freeze/members/${gus.id}`, { body: { allowed: true }, staff: cashier, method: "PUT" })).status).toBe(403);
    expect((await call(`/api/credit/freeze/members/${gus.id}`, { body: { allowed: true }, staff: mgr, method: "PUT" })).json.allowed).toBe(true);
    expect((await call("/api/shop/me", { device: "", staff: undefined } as any)).status).toBe(401);
    expect((await order(sh.token, { payWithCredit: true })).json.error).toBe("credit_frozen");
    expect((await order(sg.token, { payWithCredit: true })).status).toBe(200);
    await call(`/api/credit/freeze/members/${gus.id}`, { body: { allowed: false }, staff: mgr, method: "PUT" });
    expect((await order(sg.token, { payWithCredit: true })).json.error).toBe("credit_frozen");
    await call("/api/credit/freeze", { body: { frozen: false }, staff: mgr, method: "PUT" });
  });

  it("order limits count a signed-in member on their own, and an address only for guests", async () => {
    await createMember({ name: "Ivy", email: "ivy@example.com", creditCents: 0 });
    await createMember({ name: "Jay", email: "jay@example.com", creditCents: 0 });
    const ivy = await emailIn("ivy@example.com");
    const jay = await emailIn("jay@example.com");
    for (let i = 0; i < 4; i++) expect((await order(ivy.token)).status).toBe(200); // each call comes from a different address
    expect((await order(ivy.token)).status).toBe(429); // the member's own limit, whatever the address
    expect((await order(jay.token)).status).toBe(200); // another member is not held up by it
    const guest = (ip: string) => fetch(base + "/api/shop/orders", { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": ip }, body: JSON.stringify({ channelId: "take-away", items: [{ productId: "kaya-toast", qty: 1 }], customerPhone: "9123 4567" }) });
    for (let i = 0; i < 3; i++) expect((await guest("203.0.113.9")).status).toBe(200);
    expect((await guest("203.0.113.9")).status).toBe(429); // a guest address has its own ceiling
    expect((await guest("203.0.113.10")).status).toBe(200); // another address is fine
  });

  it("stops, and changes nothing, when there is not enough credit", async () => {
    await createMember({ name: "Di", email: "di@example.com", creditCents: 50 });
    const s = await emailIn("di@example.com");
    const r = await order(s.token, { payWithCredit: true });
    expect(r.status).toBe(409);
    expect(r.json).toMatchObject({ error: "not_enough_credit", balanceCents: 50 });
    expect(await creditOf("di@")).toBe(50);
  });

  it("needs a signed-in member", async () => {
    expect((await order(undefined, { payWithCredit: true })).status).toBe(401);
  });

  it("an order placed without credit is still held for staff and takes nothing", async () => {
    await createMember({ name: "Ed", email: "ed@example.com", creditCents: 1000 });
    const s = await emailIn("ed@example.com");
    const r = await order(s.token);
    expect(r.json.status).toBe("received");
    expect(await creditOf("ed@")).toBe(1000);
  });

  it("gives the credit back, once, when staff cancel the order", async () => {
    await createMember({ name: "Flo", email: "flo@example.com", creditCents: 2000 });
    const s = await emailIn("flo@example.com");
    const r = await order(s.token, { payWithCredit: true });
    const total = r.json.totalCents;
    expect(await creditOf("flo@")).toBe(2000 - total);
    const cancel = (id: string) => call("/api/sync/push", { body: { events: [{ id, orderId: r.json.orderId, deviceId: tillId, ts: Date.now(), seq: Math.floor(Math.random() * 1e6), type: "StageSet", stage: "cancelled" }] } });
    await cancel("cancel-1");
    expect(await creditOf("flo@")).toBe(2000);
    await cancel("cancel-2"); // pressed again
    expect(await creditOf("flo@")).toBe(2000);
  });
});

describe("agents: limited access for an AI helper or script", () => {
  const withKey = (url: string, key: string, o: { method?: string; body?: object } = {}) =>
    fetch(base + url, { method: o.method ?? (o.body ? "POST" : "GET"), headers: { "x-agent-key": key, "x-forwarded-for": `198.51.100.${++ip % 250}`, ...(o.body ? { "content-type": "application/json" } : {}) }, body: o.body ? JSON.stringify(o.body) : undefined }).then(async (r) => ({ status: r.status, json: await r.json().catch(() => ({})) as any }));

  it("only the owner can make or revoke an agent, and the key is shown once", async () => {
    expect((await call("/api/agents", { body: { name: "Muse" }, staff: mgr })).status).toBe(403);
    const made = await call("/api/agents", { body: { name: "Muse" }, staff: owner });
    expect(made.status).toBe(200);
    expect(made.json.key).toMatch(/^agt_/);
    const list = (await call("/api/agents", { staff: owner })).json.agents;
    expect(list).toHaveLength(1);
    expect(JSON.stringify(list)).not.toContain(made.json.key); // the key is never listed again
    const key = made.json.key as string;

    // It can read and change the menu...
    expect((await withKey("/api/members?q=", key)).status).toBe(200);
    expect((await withKey("/api/audit", key)).status).toBe(200);
    const products = (await call("/api/catalog", { device: "" })).json.products;
    expect((await withKey("/api/catalog/products", key, { body: { id: products[0].id, name: products[0].name, category: products[0].category } })).status).toBe(200);
    // ...but cannot move money, freeze credit, or manage devices or staff.
    expect((await withKey("/api/wallet/topup", key, { body: { customerId: "x", amountCents: 100, idempotencyKey: "a1" } })).status).toBe(403);
    expect((await withKey("/api/credit/freeze", key, { method: "PUT", body: { frozen: true } })).status).toBe(403);
    expect((await withKey("/api/agents", key)).status).toBe(403);
    expect((await withKey("/api/staff", key, { body: { code: "Z", name: "Z", pin: "1234", role: "owner" } })).status).toBe(403);
    // A wrong key is refused.
    expect((await withKey("/api/members?q=", "agt_nope")).status).toBe(401);
    // Its actions are named in the audit log.
    expect((await call("/api/audit", { staff: owner })).json.entries.some((e: any) => e.action === "agent.create")).toBe(true);

    // Revoking stops it at once.
    expect((await call(`/api/agents/${made.json.id}`, { method: "DELETE", staff: owner })).status).toBe(200);
    expect((await withKey("/api/members?q=", key)).status).toBe(401);
  });

  it("an agent connects with a one-time code, reads data for analysis, and its changes are logged with who it acted for", async () => {
    expect((await call("/api/agents/connect-code", { body: {}, staff: mgr })).status).toBe(403); // only the owner
    const c = (await call("/api/agents/connect-code", { body: {}, staff: owner })).json;
    expect(c.code).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    const join = (code: string) => fetch(base + "/api/agents/connect", { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": `198.51.100.${++ip % 250}` }, body: JSON.stringify({ code, name: "Muse" }) }).then(async (r) => ({ status: r.status, json: await r.json() as any }));
    const linked = await join(c.code.toLowerCase());
    expect(linked.status).toBe(200);
    expect(linked.json.key).toMatch(/^agt_/);
    expect((await join(c.code)).status).toBe(401); // a code works once
    expect((await join("ZZZZ-ZZZZ")).status).toBe(401);
    const key = linked.json.key as string;

    const sales = await withKey("/api/reports/sales", key);
    expect(sales.status).toBe(200);
    const ord = await withKey("/api/reports/orders?from=2000-01-01&to=2100-01-01", key);
    expect(ord.status).toBe(200);
    expect(ord.json.count).toBeGreaterThan(0);
    const all = await withKey("/api/reports/sales?from=2000-01-01&to=2100-01-01", key);
    expect(all.json.orders).toBe(ord.json.count);
    expect(all.json.grossCents).toBe(ord.json.orders.reduce((n: number, o: any) => n + o.totalCents, 0));
    expect(all.json.byDay.reduce((n: number, d: any) => n + d.orders, 0)).toBe(all.json.orders);
    // Sales Summary, Hourly Sales and Product Mix are built on the same orders.
    expect(all.json.summary.orders).toBe(all.json.orders);
    expect(all.json.summary.netCents + all.json.summary.serviceCents + all.json.summary.gstCents + all.json.summary.liabilitiesCents).toBe(all.json.summary.netToAccountForCents);
    expect(all.json.hourly.reduce((n: number, h: any) => n + h.orders, 0)).toBe(all.json.orders);
    expect(all.json.mix.reduce((n: number, m: any) => n + m.qty, 0)).toBe(all.json.items);
    expect(ord.json.orders[0]).toHaveProperty("gstCents");
    expect(ord.json.orders[0]).toHaveProperty("closedAt");

    const products = (await call("/api/catalog", { device: "" })).json.products;
    const rename = await fetch(base + "/api/catalog/products", { method: "POST", headers: { "x-agent-key": key, "x-agent-actor": "Sam via Telegram", "content-type": "application/json", "x-forwarded-for": "198.51.100.77" }, body: JSON.stringify({ id: products[0].id, name: products[0].name, category: products[0].category }) });
    expect(rename.status).toBe(200);
    const audit = (await call("/api/audit", { staff: owner })).json.entries;
    const entry = audit.find((e: any) => e.action === "agent.call");
    expect(entry.detail).toMatchObject({ actor: "Sam via Telegram", method: "POST", path: "/api/catalog/products", status: 200 });
  });
});

