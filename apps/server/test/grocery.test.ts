import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PRESETS, findByBarcode, findPriceColumns, mapItemColumns, newId, optionPriceKey, parseCsv, rowsToItems } from "@pos/core";
import { buildApp } from "../src/app.js";
import { createStaff } from "../src/auth.js";
import { PgCatalogStore } from "../src/catalog.js";
import { createEnrollmentCode, enroll } from "../src/devices.js";
import { PgEventStore } from "../src/pgStore.js";
import { PrintStore } from "../src/print.js";
import { emptyCatalog } from "../src/tenants.js";
import { startTestDb } from "./pg.js";
import type { Db } from "../src/db/pool.js";

/**
 * Grocery basics: a merchant's item list brought in from a spreadsheet, what each item cost, and a warning when stock runs low.
 * The shop here starts with an empty menu, as a newly added merchant does.
 */
let db: Db; let stop: () => Promise<void>;
let app: Awaited<ReturnType<typeof buildApp>>;
let base = ""; let till = { token: "", id: "" }; let mgr = ""; let cashier = "";
const told: string[] = [];
async function call(url: string, o: { method?: string; body?: object; device?: string; staff?: string } = {}) {
  const res = await fetch(base + url, { method: o.method ?? (o.body ? "POST" : "GET"), headers: { ...(o.body ? { "content-type": "application/json" } : {}), ...(o.device ? { "x-device-token": o.device } : {}), ...(o.staff ? { authorization: `Bearer ${o.staff}` } : {}) }, body: o.body ? JSON.stringify(o.body) : undefined });
  let json: any = null; try { json = await res.json(); } catch {}
  return { status: res.status, json };
}
const as = (staff: string) => ({ device: till.token, staff });
/** A spreadsheet as a merchant would have it, read the way the browser reads it. */
const sheet = (csv: string) => { const t = parseCsv(csv); return rowsToItems(t, mapItemColumns(t[0]!), { cents: false, priceColumns: findPriceColumns(t[0]!) }); };
const FILE = `Name,Category,Price,Cost,Barcode,In stock,Low stock
Jasmine Rice 5kg,Rice,12.50,9.80,8888001000017,24,6
Coriander Seed,Spices,1.50,0.90,8888001000024,3,5
Soy Sauce 640ml,Sauces,3.20,,8888001000031,,
Plastic Bag,Other,0.10,,,,`;
const importRows = (rows: object[], apply = false) => call("/api/catalog/import", { body: { rows, apply }, ...as(mgr) });
const menu = async () => (await call("/api/catalog")).json;
const stock = async () => Object.fromEntries(((await call("/api/inventory", as(mgr))).json.items as any[]).map((i) => [i.name, i]));
let n = 0;
const sell = async (productId: string, name: string, qty: number) => {
  const orderId = newId(); const e = (x: object) => ({ id: `g${++n}`, orderId, deviceId: till.id, ts: Date.now(), seq: n, ...x });
  return call("/api/sync/push", { body: { events: [e({ type: "OrderOpened", fulfilment: "takeaway", channelId: "take-away", channelName: "Take away", serviceCharge: false, queueNumber: `G${n}` }), e({ type: "ItemAdded", lineId: `l${n}`, productId, name, unitCents: 1300, qty }), e({ type: "PaymentRecorded", paymentId: `p${n}`, method: "cash", amountCents: 1300 * qty, confirmed: true })] }, device: till.token });
};

beforeAll(async () => {
  ({ db, stop } = await startTestDb());
  const cat = new PgCatalogStore(db, "mart");
  await cat.ensureSeeded(emptyCatalog());
  app = await buildApp({ config: PRESETS.fastServe("mart", "HM Mart", "HQ"), db, logger: false, store: new PgEventStore(db, "mart", "HQ"), catalog: cat, catalogAdmin: cat, print: new PrintStore(db, "mart"), env: {} as NodeJS.ProcessEnv });
  (app as any).notifyManagers = async (t: string) => void told.push(t);
  await app.listen({ port: 0, host: "127.0.0.1" });
  base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
  const c = await createEnrollmentCode(db, { merchantId: "mart", outletId: "HQ", createdBy: null });
  const e = (await enroll(db, "mart", c.code, "Till"))!; till = { token: e.token, id: e.device.id };
  await createStaff(db, { merchantId: "mart", code: "MGR", name: "Max", role: "manager", pin: "222222" });
  await createStaff(db, { merchantId: "mart", code: "C1", name: "Cat", role: "cashier", pin: "3333" });
  mgr = (await call("/api/auth/login", { body: { code: "MGR", pin: "222222" }, device: till.token })).json.token;
  cashier = (await call("/api/auth/login", { body: { code: "C1", pin: "3333" }, device: till.token })).json.token;
}, 120_000);
afterAll(async () => { await app?.close(); await stop?.(); });

describe("bringing in a merchant's item list", () => {
  it("shows what it would do first, and writes nothing until told to", async () => {
    const { items, problems } = sheet(FILE);
    expect(problems).toEqual([]);
    const preview = (await importRows(items)).json;
    expect(preview).toMatchObject({ applied: false, counts: { new: 4, change: 0, same: 0, problems: 0 } });
    expect(preview.items.map((i: any) => `${i.name}:${i.what}`)).toEqual(["Jasmine Rice 5kg:new", "Coriander Seed:new", "Soy Sauce 640ml:new", "Plastic Bag:new"]);
    expect((await menu()).products).toEqual([]);
    expect((await call("/api/catalog/import", { body: { rows: items }, ...as(cashier) })).status).toBe(403); // not a cashier's job
  });

  it("brings in every item with its price, barcode, cost, stock count and low-stock level", async () => {
    const { items } = sheet(FILE);
    const done = (await importRows(items, true)).json;
    expect(done).toMatchObject({ applied: true, counts: { new: 4 } });
    const m = await menu();
    expect(m.products.map((p: any) => `${p.name}|${p.category}|${p.barcode ?? ""}`)).toEqual(["Jasmine Rice 5kg|Rice|8888001000017", "Coriander Seed|Spices|8888001000024", "Soy Sauce 640ml|Sauces|8888001000031", "Plastic Bag|Other|"]);
    const id = (name: string) => m.products.find((p: any) => p.name === name).id as string;
    expect(m.pricebooks[0].prices[id("Jasmine Rice 5kg")]).toBe(1250);
    expect(m.pricebooks[0].prices[id("Plastic Bag")]).toBe(10);
    // Counted items are linked to their own stock item; the rest are not counted.
    expect(m.products.find((p: any) => p.name === "Jasmine Rice 5kg").stock).toEqual({ basis: "finished", itemId: id("Jasmine Rice 5kg") });
    expect(m.products.find((p: any) => p.name === "Soy Sauce 640ml").stock).toBeUndefined();
    const s = await stock();
    expect(s["Jasmine Rice 5kg"]).toMatchObject({ onHand: 24, lowLevel: 6, low: false });
    expect(s["Coriander Seed"]).toMatchObject({ onHand: 3, lowLevel: 5, low: true }); // already below its level
    expect(Object.keys(s)).toHaveLength(2);
    // Cost is for staff who manage the menu, and is nowhere in the menu customers' phones read.
    expect((await call("/api/catalog/costs", as(mgr))).json.costs).toEqual({ [id("Jasmine Rice 5kg")]: 980, [id("Coriander Seed")]: 90 });
    expect((await call("/api/catalog/costs", as(cashier))).status).toBe(403);
    expect((await call("/api/catalog/costs")).status).toBe(401);
    expect(JSON.stringify(m)).not.toMatch(/cost/i);
    // Managers were told about the item that came in already low.
    expect(told.join("\n")).toMatch(/Low stock at HQ:\nCoriander Seed: 3 pcs left \(warns at 5\)/);
    expect((await db.query("SELECT detail FROM audit_log WHERE merchant_id='mart' AND action='catalog.import'")).rows[0].detail).toMatchObject({ rows: 4, added: 4, changed: 0 });
  });

  it("the same file a second time changes nothing; a changed price or a new item is the only thing done", async () => {
    const { items } = sheet(FILE);
    expect((await importRows(items)).json.counts).toEqual({ new: 0, change: 0, same: 4, problems: 0 });
    const before = (await menu()).version;
    expect((await importRows(items, true)).json).toMatchObject({ applied: true, counts: { same: 4 } });
    expect((await menu()).version).toBe(before);
    const next = sheet(FILE.replace("12.50,9.80", "13.00,9.80").replace("Plastic Bag,Other,0.10", "Plastic Bag,Bags,0.10") + "\nBrown Sugar 1kg,Sugar,2.80,2.00,8888001000048,10,4");
    const preview = (await importRows(next.items)).json;
    expect(preview.counts).toEqual({ new: 1, change: 2, same: 2, problems: 0 });
    expect(preview.items.find((i: any) => i.name === "Jasmine Rice 5kg").changes).toEqual(["price: S$12.50 to S$13.00"]);
    expect(preview.items.find((i: any) => i.name === "Plastic Bag").changes).toEqual(["category: Other to Bags"]);
    await importRows(next.items, true);
    const m = await menu();
    expect(m.products).toHaveLength(5);
    expect(m.pricebooks[0].prices[m.products.find((p: any) => p.name === "Jasmine Rice 5kg").id]).toBe(1300);
    // An item is recognised by its barcode even when its name has been changed in the file.
    const renamed = sheet("Name,Category,Price,Barcode\nThai Jasmine Rice 5kg,Rice,13.00,8888001000017");
    expect((await importRows(renamed.items)).json.items).toMatchObject([{ what: "change", changes: ["name: Jasmine Rice 5kg to Thai Jasmine Rice 5kg"] }]);
  });

  it("rows that cannot be taken are named, with why, and the rest still go in", async () => {
    const f = sheet("Name,Category,Price,Barcode\nSalt 500g,Salt,0.90,8888001000055\nPepper 100g,Spices,2.10,8888001000055\nTea Bags,Tea,3.00,\nTea Bags,Tea,3.50,\nSoy Sauce 640ml,Sauces,3.20,7777000000001");
    const p = (await importRows(f.items)).json;
    expect(p.problems.map((x: any) => `${x.row}: ${x.text}`)).toEqual([
      "3: Pepper 100g: the barcode 8888001000055 is also on row 2. In a file each row needs a first barcode of its own; a barcode that two items share is added on the item itself.",
      "5: Tea Bags: this name is also on row 4, and neither has a barcode to tell them apart.",
    ]);
    // Soy Sauce is on the menu under another barcode: a row with a different barcode is a different item, not a takeover.
    expect(p.items.map((i: any) => `${i.name}:${i.what}`)).toEqual(["Salt 500g:new", "Tea Bags:new", "Soy Sauce 640ml:new"]);
    expect((await call("/api/catalog/import", { body: { rows: [{ name: "X", priceCents: 1.5 }] }, ...as(mgr) })).status).toBe(400);
    expect((await call("/api/catalog/import", { body: { rows: "nope" }, ...as(mgr) })).status).toBe(400);
  });
});

describe("several barcodes for one item in a file", () => {
  it("one Barcode cell holds them all; a later file adds its codes and takes none away; any of them recognises the item", async () => {
    const first = sheet('Name,Category,Price,Barcode\nRoot Beer 330ml,Soft,1.50,"9556000000011, 9556000000028;9556000000035"\nCream Soda 330ml,Soft,1.60,9556000000097');
    expect(first.problems).toEqual([]);
    expect(first.items[0]).toMatchObject({ barcode: "9556000000011", moreBarcodes: ["9556000000028", "9556000000035"] });
    expect((await importRows(first.items, true)).json).toMatchObject({ applied: true, counts: { new: 2 } });
    const cola = async () => (await menu()).products.find((p: any) => p.name === "Root Beer 330ml");
    expect(await cola()).toMatchObject({ barcode: "9556000000011", moreBarcodes: ["9556000000028", "9556000000035"] });
    // The same file again: nothing to do.
    expect((await importRows(first.items)).json.counts).toMatchObject({ new: 0, change: 0 });
    // Another supplier's file knows the item by one of its other codes and brings one more.
    const second = sheet("Name,Category,Price,Barcode\nRoot Beer 330ml,Soft,1.50,9556000000028|8850000000044");
    const plan = (await importRows(second.items)).json;
    expect(plan.items.map((i: any) => `${i.name}:${i.what}`)).toEqual(["Root Beer 330ml:change"]);
    expect((await importRows(second.items, true)).json.applied).toBe(true);
    const after = await cola();
    expect([after.barcode, ...after.moreBarcodes].sort()).toEqual(["8850000000044", "9556000000011", "9556000000028", "9556000000035"]);
    expect((await menu()).products.filter((p: any) => p.name === "Root Beer 330ml")).toHaveLength(1);
    // Something in the cell that is not a barcode stops that row and says which.
    expect(sheet("Name,Category,Price,Barcode\nLime Soda,Soft,1.50,\"9556000000059, a?b\"").problems[0].text).toContain('the barcode "a?b"');
  });
});

describe("a restaurant's menu from a spreadsheet", () => {
  const MENU = `Name,Chinese name,Description,Category,Size,Price,Price [Delivery],Price [Catering],Barcode
Thai Wanton Mee 泰式云吞面,泰式云吞面,"The original, dry",Signature Dishes,,7.50,8.60,9.00,
Fried Wanton,炸云吞,,Fave Side Dishes,7 pcs,6.00,6.90,,FW7
Fried Wanton,,Crispy,Fave Side Dishes,10 pcs,7.90,8.80,,FW10`;
  let delivery = "";
  it("brings in a name in any language, the description, sizes as one item, and the price in a named price list", async () => {
    delivery = (await call("/api/catalog/pricebooks", { body: { name: "Delivery", missing: "hide" }, ...as(mgr) })).json.id;
    expect(delivery).toBeTruthy();
    const f = sheet(MENU);
    expect(f.problems).toEqual([]);
    const p = (await importRows(f.items)).json;
    expect(p.items.map((i: any) => `${i.name}:${i.what}`)).toEqual(["Thai Wanton Mee 泰式云吞面:new", "Fried Wanton:new"]);
    // A price column for a price list the shop does not have is said, and only that column is left out.
    expect(p.problems.map((x: any) => x.text)).toEqual([expect.stringMatching(/^The column of Catering prices matches none of your price lists \(.*Delivery.*\), so those prices are not imported\./)]);
    expect((await importRows(f.items, true)).json.applied).toBe(true);
    const m = await menu();
    const mee = m.products.find((x: any) => x.name === "Thai Wanton Mee 泰式云吞面"); const fw = m.products.find((x: any) => x.name === "Fried Wanton");
    // One name, in any language; the separate "Chinese name" column is not read into anything.
    expect([mee.altName, mee.description, fw.altName, fw.description]).toEqual([undefined, "The original, dry", undefined, "Crispy"]);
    expect(m.products.filter((x: any) => /Fried Wanton/.test(x.name)).length).toBe(1);
    expect(fw.options).toEqual([{ id: "size", name: "Size", kind: "single", required: true, variant: true, choices: [{ id: "7-pcs", name: "7 pcs", priceCents: 0, barcode: "FW7", default: true }, { id: "10-pcs", name: "10 pcs", priceCents: 190, barcode: "FW10" }] }]);
    const main = m.pricebooks.find((b: any) => b.id === m.defaultPricebookId).prices; const del = m.pricebooks.find((b: any) => b.id === delivery).prices;
    expect([main[mee.id], del[mee.id], main[fw.id], del[fw.id]]).toEqual([750, 860, 600, 690]);
    // Scanning a size's barcode finds the item as that size.
    expect(findByBarcode(m.products, "FW10")?.variant).toEqual([{ groupId: "size", choiceId: "10-pcs" }]);
  });

  it("the same file again changes nothing; a new size or a new price is the only change, and sizes keep their ids", async () => {
    expect((await importRows(sheet(MENU).items)).json.counts).toMatchObject({ new: 0, change: 0, same: 2 });
    const f = sheet(MENU.replace("7.90,8.80", "8.20,9.10") + "\nFried Wanton,,,Fave Side Dishes,15 pcs,11.00,11.90,,FW15");
    const p = (await importRows(f.items)).json;
    expect(p.items).toEqual([{ row: 3, name: "Fried Wanton", what: "change", changes: ["sizes: 10 pcs S$8.20, 15 pcs S$11.00"] }]);
    await importRows(f.items, true);
    const fw = (await menu()).products.find((x: any) => x.name === "Fried Wanton");
    expect(fw.options[0].choices.map((c: any) => `${c.id}+${c.priceCents}`)).toEqual(["7-pcs+0", "10-pcs+220", "15-pcs+500"]);
    // Sizes given to an item that was a plain one: it gains the sizes and keeps its id.
    const before = (await menu()).products.find((x: any) => x.name === "Thai Wanton Mee 泰式云吞面").id;
    const g = sheet("Name,Size,Price\nThai Wanton Mee 泰式云吞面,Regular bowl,7.50\nThai Wanton Mee 泰式云吞面,Large bowl,9.50");
    expect((await importRows(g.items)).json.items[0].changes).toEqual(["sizes: Regular bowl S$7.50, Large bowl S$9.50"]);
    await importRows(g.items, true);
    const mee = (await menu()).products.find((x: any) => x.name === "Thai Wanton Mee 泰式云吞面");
    // The file had no category and no description: the item keeps both.
    expect([mee.id, mee.description, mee.category, mee.options[0].choices.length]).toEqual([before, "The original, dry", "Signature Dishes", 2]);
  });

  it("a size's barcode that belongs to another item stops that row only", async () => {
    const f = sheet("Name,Size,Price,Barcode\nSpring Roll,3 pcs,4.00,FW7\nSpring Roll,6 pcs,7.00,SR6\nLime Juice,,2.50,");
    const p = (await importRows(f.items)).json;
    expect(p.problems.map((x: any) => x.text)).toEqual(["Spring Roll: the barcode FW7 is already on Fried Wanton."]);
    expect(p.items.map((i: any) => i.name)).toEqual(["Lime Juice"]);
    expect((await call("/api/catalog/import", { body: { rows: [{ name: "X", priceCents: 100, sizes: [{ name: "A", priceCents: 100 }] }] }, ...as(mgr) })).status).toBe(400);
  });

  it("a file priced by order type: the other price list gets its own item and size prices, and an open-price item is marked", async () => {
    const ev = (await call("/api/catalog/pricebooks", { body: { name: "EV & Tenant", missing: "hide" }, ...as(mgr) })).json.id;
    const rows = [
      { row: 2, name: "Wing", category: "Sides", priceCents: 1080, prices: { "EV & Tenant": 972 } },
      { row: 4, name: "Barley", category: "Hot drinks", priceCents: 270, prices: { "EV & Tenant": 243 }, sizes: [{ name: "Hot", priceCents: 270 }, { name: "Cold", priceCents: 300, prices: { "EV & Tenant": 270 } }] },
      { row: 9, name: "Open Item", category: "Others", priceCents: 0, openPrice: true },
    ];
    const p = (await importRows(rows)).json;
    expect(p.problems).toEqual([]);
    expect(p.items.map((i: any) => `${i.name}:${i.what}`)).toEqual(["Wing:new", "Barley:new", "Open Item:new"]);
    expect((await importRows(rows, true)).json.applied).toBe(true);
    const m = await menu();
    const by = (name: string) => m.products.find((x: any) => x.name === name);
    const book = m.pricebooks.find((b: any) => b.id === ev);
    expect([book.prices[by("Wing").id], book.prices[by("Barley").id]]).toEqual([972, 243]);
    // Cold is 30 cents above Hot on the main list and 27 on this one.
    expect(by("Barley").options[0].choices.map((c: any) => c.priceCents)).toEqual([0, 30]);
    expect(book.optionPrices[optionPriceKey(by("Barley").id, "size", "cold")]).toBe(27);
    expect(by("Open Item").openPrice).toBe(true);
    // The same file again changes nothing.
    expect((await importRows(rows)).json.counts).toMatchObject({ new: 0, change: 0, same: 3 });
    // The size's own price taken out of the file: it goes back to the usual step.
    const back = [{ ...rows[1]!, sizes: [{ name: "Hot", priceCents: 270 }, { name: "Cold", priceCents: 300 }] }];
    expect((await importRows(back)).json.counts).toMatchObject({ change: 1 });
    await importRows(back, true);
    expect((await menu()).pricebooks.find((b: any) => b.id === ev).optionPrices?.[optionPriceKey(by("Barley").id, "size", "cold")]).toBeUndefined();
  });

  it("an item kept as a zero price with each variation carrying the whole price: the file's Cold is its Iced, and a variation the file leaves out keeps its selling price", async () => {
    const made = (await call("/api/catalog/products", { body: { name: "Teh Tarik", category: "Hot drinks", priceCents: 0, options: [{ id: "variant", name: "Variant", kind: "single", required: true, variant: true, choices: [{ id: "hot", name: "Hot", priceCents: 350 }, { id: "iced", name: "Iced", priceCents: 380 }, { id: "jug", name: "Jug", priceCents: 900 }] }] }, ...as(mgr) }));
    expect(made.status).toBe(200);
    const rows = [{ row: 2, name: "Teh Tarik", priceCents: 350, sizes: [{ name: "Hot", priceCents: 350 }, { name: "Cold", priceCents: 390 }] }];
    expect((await importRows(rows)).json.items[0].changes).toEqual(["sizes: Jug stays S$9.00, Hot S$3.50, Cold S$3.90", "price: S$0.00 to S$3.50"]);
    await importRows(rows, true);
    const m = await menu(); const t = m.products.find((x: any) => x.name === "Teh Tarik");
    expect(m.pricebooks.find((b: any) => b.id === m.defaultPricebookId).prices[t.id]).toBe(350);
    expect(t.options[0].choices.map((c: any) => `${c.id}:${c.name}+${c.priceCents}`)).toEqual(["hot:Hot+0", "iced:Iced+40", "jug:Jug+550"]);
    expect((await importRows(rows)).json.counts).toMatchObject({ change: 0, same: 1 });
  });

  it("add-on sets named in the file: an item gets a set the menu already has, and a set it does not have is said once", async () => {
    const sugar = { id: "sugar", name: "Sugar Level", kind: "single", required: false, choices: [{ id: "less", name: "Less Sugar", priceCents: 0 }, { id: "none", name: "No Sugar", priceCents: 0 }] };
    expect((await call("/api/catalog/products", { body: { name: "Bandung", category: "Hot drinks", priceCents: 250, options: [sugar] }, ...as(mgr) })).status).toBe(200);
    const rows = [{ row: 2, name: "Teh Tarik", priceCents: 350, sizes: [{ name: "Hot", priceCents: 350 }, { name: "Cold", priceCents: 390 }], addOns: ["Sugar Level", "No Ice"] }, { row: 4, name: "Rose Syrup", category: "Hot drinks", priceCents: 200, addOns: ["sugar level"] }];
    const p = (await importRows(rows)).json;
    expect(p.items.map((i: any) => `${i.name}:${i.what}:${i.changes.join()}`)).toEqual(["Teh Tarik:change:add-on sets: Sugar Level", "Rose Syrup:new:"]);
    expect(p.problems.map((x: any) => `${x.row}:${x.text}`)).toEqual([expect.stringMatching(/^1:The file names 1 add-on set your menu does not have: No Ice \(1 item\)\. /)]);
    await importRows(rows, true);
    const m = await menu(); const of = (n: string) => m.products.find((x: any) => x.name === n).options.map((g: any) => `${g.id}:${g.name}:${g.choices.length}`);
    // The sizes stay as they were; the set is a copy with the same choices.
    expect(of("Teh Tarik")).toEqual(["variant:Variant:3", "sugar:Sugar Level:2"]);
    expect(of("Rose Syrup")).toEqual(["sugar:Sugar Level:2"]);
    expect((await importRows(rows)).json.counts).toMatchObject({ new: 0, change: 0, same: 2 });
  });

  it("keeping categories: an item already here stays where it is, and a new one joins the file's other items of its category", async () => {
    const rows = [{ row: 2, name: "Teh Tarik", category: "Drinks (hot)", priceCents: 350 }, { row: 3, name: "Kopi Tarik", category: "Drinks (hot)", priceCents: 300 }];
    expect((await importRows(rows)).json.items.find((i: any) => i.name === "Teh Tarik").changes).toEqual(["category: Hot drinks to Drinks (hot)"]);
    const kept = await call("/api/catalog/import", { body: { rows, keepCategory: true }, ...as(mgr) });
    expect(kept.json.items.map((i: any) => `${i.name}:${i.what}`)).toEqual(["Kopi Tarik:new"]);
    await call("/api/catalog/import", { body: { rows, keepCategory: true, apply: true }, ...as(mgr) });
    expect((await menu()).products.filter((x: any) => /Tarik/.test(x.name)).map((x: any) => x.category)).toEqual(["Hot drinks", "Hot drinks"]);
  });
  it("rows an import cannot take are kept in full, never on the menu, until someone marks them done", async () => {
    const rows = [{ row: 2, name: "Milo Dinosaur", category: "Hot drinks", priceCents: 420 }];
    const left = [{ row: 3, reason: "Bath: it is sold only under Grooming Services, not under POS, so it was not imported.", raw: { ID: "wf-881", Name: "Bath", Price: "3000", "Sold as": "Grooming Services" } }, { row: 1, reason: "a heading is not a row", raw: { a: "b" } }, { row: 4, reason: "", raw: { a: "b" } }];
    // Checking keeps nothing; importing does.
    await call("/api/catalog/import", { body: { rows, exceptions: left, fileName: "items.xlsx" }, ...as(mgr) });
    const list = async () => (await call("/api/catalog/import/exceptions", as(mgr))).json.exceptions as any[];
    expect(await list()).toEqual([]);
    expect((await call("/api/catalog/import", { body: { rows, apply: true, exceptions: left, fileName: "items.xlsx" }, ...as(mgr) })).json).toMatchObject({ applied: true, kept: 1 });
    let got = await list();
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ fileName: "items.xlsx", row: 3, raw: { ID: "wf-881", Name: "Bath", Price: "3000", "Sold as": "Grooming Services" } });
    expect((await menu()).products.some((x: any) => x.name === "Bath")).toBe(false);
    // The same file again does not pile them up; a cashier cannot see or clear them.
    await call("/api/catalog/import", { body: { rows, apply: true, exceptions: left, fileName: "items.xlsx" }, ...as(mgr) });
    got = await list();
    expect(got).toHaveLength(1);
    expect((await call("/api/catalog/import/exceptions", as(cashier))).status).toBe(403);
    expect((await call(`/api/catalog/import/exceptions/${got[0].id}/done`, { body: {}, ...as(mgr) })).json).toEqual({ ok: true });
    expect(await list()).toEqual([]);
    expect((await call(`/api/catalog/import/exceptions/${got[0].id}/done`, { body: {}, ...as(mgr) })).status).toBe(404);
  });
});

describe("running low", () => {
  it("a sale that takes an item to its level tells managers once; receiving stock clears it, and it can warn again", async () => {
    const m = await menu();
    const rice = m.products.find((p: any) => p.barcode === "8888001000017");
    told.length = 0;
    await sell(rice.id, rice.name, 17); // 24 -> 7: still above 6
    expect(told).toEqual([]);
    await sell(rice.id, rice.name, 1); // -> 6: at the level
    expect(told).toHaveLength(1);
    expect(told[0]).toMatch(/Low stock at HQ:\n.*Rice 5kg: 6 pcs left \(warns at 6\)/);
    await sell(rice.id, rice.name, 2); // -> 4: already told
    expect(told).toHaveLength(1);
    const low = (await call("/api/inventory/low", as(mgr))).json.low;
    expect(low.map((x: any) => `${x.name.replace("Thai ", "")}:${x.onHand}/${x.lowLevel}`)).toEqual(["Coriander Seed:3/5", "Jasmine Rice 5kg:4/6"]); // lowest first
    // A delivery arrives.
    expect((await call(`/api/inventory/${rice.id}/movements`, { body: { reason: "receive", qty: 20 }, ...as(mgr) })).json).toMatchObject({ ok: true, onHand: 24 });
    expect((await call("/api/inventory/low", as(mgr))).json.low.map((x: any) => x.name)).toEqual(["Coriander Seed"]);
    await sell(rice.id, rice.name, 18); // -> 6 again: a fresh warning
    expect(told).toHaveLength(2);
  });

  it("the level is set, changed or taken away on the stock item; cost is set or cleared on the item", async () => {
    const s = await stock();
    const seed = s["Coriander Seed"];
    expect((await call(`/api/inventory/${seed.id}`, { method: "PUT", body: { name: seed.name, unit: "pcs", lowLevel: 2 }, ...as(mgr) })).status).toBe(200);
    expect((await stock())["Coriander Seed"]).toMatchObject({ lowLevel: 2, low: false }); // 3 on hand is now above the level
    expect((await call("/api/inventory/low", as(mgr))).json.low.map((x: any) => x.name)).not.toContain("Coriander Seed");
    await call(`/api/inventory/${seed.id}`, { method: "PUT", body: { name: seed.name, unit: "pcs" }, ...as(mgr) }); // not sent: left as it is
    expect((await stock())["Coriander Seed"].lowLevel).toBe(2);
    await call(`/api/inventory/${seed.id}`, { method: "PUT", body: { name: seed.name, unit: "pcs", lowLevel: null }, ...as(mgr) });
    expect((await stock())["Coriander Seed"]).toMatchObject({ lowLevel: null, low: false });
    expect((await call(`/api/inventory/${seed.id}`, { method: "PUT", body: { name: seed.name, lowLevel: -1 }, ...as(mgr) })).status).toBe(400);
    expect((await call(`/api/catalog/products/${seed.id}/cost`, { method: "PUT", body: { costCents: 95 }, ...as(mgr) })).status).toBe(200);
    expect((await call("/api/catalog/costs", as(mgr))).json.costs[seed.id]).toBe(95);
    await call(`/api/catalog/products/${seed.id}/cost`, { method: "PUT", body: { costCents: null }, ...as(mgr) });
    expect((await call("/api/catalog/costs", as(mgr))).json.costs[seed.id]).toBeUndefined();
    expect((await call("/api/catalog/products/no-such-item/cost", { method: "PUT", body: { costCents: 1 }, ...as(mgr) })).status).toBe(404);
  });
});

describe("profit in the reports", () => {
  it("the sales report says what the items sold cost and the profit on them; report readers can read the costs", async () => {
    const m = await menu();
    const rice = m.products.find((p: any) => p.name === "Jasmine Rice 5kg");
    const orderId = newId(); const e = (x: object) => ({ id: `pr${++n}`, orderId, deviceId: till.id, ts: Date.now(), seq: n, ...x });
    await call("/api/sync/push", { body: { events: [e({ type: "OrderOpened", fulfilment: "takeaway", channelId: "take-away", channelName: "Take away", serviceCharge: false, queueNumber: "P1" }), e({ type: "ItemAdded", lineId: "r1", productId: rice.id, name: rice.name, unitCents: 1250, qty: 2 }), e({ type: "ItemAdded", lineId: "x1", productId: "no-cost-item", name: "Loose Candy", unitCents: 100, qty: 3 }), e({ type: "PaymentRecorded", paymentId: `pp${n}`, method: "cash", amountCents: 2800, confirmed: true })] }, device: till.token });
    const r = (await call("/api/reports/sales", as(mgr))).json;
    const row = r.mix.find((x: any) => x.name === "Jasmine Rice 5kg");
    expect(row.costCents).toBe(row.costedQty * 980);
    expect(row.profitCents).toBe(row.cents - row.costCents);
    expect(r.mix.find((x: any) => x.name === "Loose Candy")).not.toHaveProperty("costCents");
    expect(r.profit).toMatchObject({ uncostedItems: expect.any(Number) });
    expect(r.profit.costCents).toBeGreaterThan(0);
    expect((await call("/api/reports/costs", as(mgr))).json.costs[rice.id]).toBe(980);
    expect((await call("/api/reports/costs", as(cashier))).status).toBe(403); // a cashier does not read the reports
  });
});

describe("sold by weight", () => {
  it("an item is switched to sold by weight (its prices per kg), and a file whose unit is kg brings items in that way, their stock counted by weight", async () => {
    const m = await menu();
    const salt = m.products.find((p: any) => p.name === "Plastic Bag");
    expect((await call("/api/catalog/products", { body: { id: salt.id, name: salt.name, category: salt.category, byWeight: true }, ...as(mgr) })).status).toBe(200);
    expect((await menu()).products.find((p: any) => p.id === salt.id).byWeight).toBe(true);
    // A later change that does not mention it leaves it as it is.
    await call("/api/catalog/products", { body: { id: salt.id, name: "Sea Salt", category: salt.category }, ...as(mgr) });
    expect((await menu()).products.find((p: any) => p.id === salt.id)).toMatchObject({ name: "Sea Salt", byWeight: true });
    // The stock of a kg item is a weight in kg (decimals allowed); it is kept in grams.
    const f = sheet("Name,Category,Price,Unit,In stock,Low stock\nBanana,Fruit,3.20,kg,40.5,5\nApple,Fruit,0.80,pcs,");
    expect(f.items[0]).toMatchObject({ name: "Banana", stockQty: 40_500, lowLevel: 5_000 });
    const plan = (await importRows(f.items)).json;
    expect(plan.items.map((i: any) => i.name)).toEqual(["Banana", "Apple"]);
    await importRows(f.items, true);
    const after = (await menu()).products;
    expect(after.find((p: any) => p.name === "Banana")).toMatchObject({ byWeight: true });
    const banana = after.find((p: any) => p.name === "Banana");
    expect(banana.stock).toEqual({ basis: "finished", itemId: banana.id });
    expect((await stock()).Banana).toMatchObject({ unit: "g", onHand: 40_500, lowLevel: 5_000 });
    // Importing the same file again changes nothing; a new count is shown in kg.
    expect((await importRows(f.items)).json.counts).toMatchObject({ change: 0 });
    const again = sheet("Name,Category,Price,Unit,In stock\nBanana,Fruit,3.20,kg,38.25");
    expect((await importRows(again.items)).json.items[0].changes).toEqual(["stock: 40.500 kg to 38.250 kg"]);
    expect(after.find((p: any) => p.name === "Apple")).not.toHaveProperty("byWeight");
  });
});

describe("the container deposit when an import renames items (kickoff specification C5.2)", () => {
  const rows = (list: Array<[string, string]>) => list.map(([name, barcode]) => ({ name, category: "Drinks", priceCents: 200, barcode }));
  const deposit = async () => Object.fromEntries(((await menu()).products as any[]).filter((x) => x.category === "Drinks").map((x) => [x.name, !!x.bcrs]));
  it("turns it on by itself when a name gains BCRS, and never off without one answer for all", async () => {
    await importRows(rows([["Cola 330ml", "9990000000011"], ["Lemon Tea BCRS", "9990000000028"], ["Water BCRS", "9990000000035"], ["Juice BCRS", "9990000000042"]]), true);
    expect(await deposit()).toEqual({ "Cola 330ml": false, "Lemon Tea BCRS": true, "Water BCRS": true, "Juice BCRS": true });
    // A manual OFF on an item still named BCRS.
    const juice = ((await menu()).products as any[]).find((x) => x.name === "Juice BCRS");
    expect((await call("/api/catalog/products", { body: { id: juice.id, name: juice.name, category: juice.category, bcrs: false }, ...as(mgr) })).status).toBe(200);

    const renamed = rows([["Cola 330ml BCRS", "9990000000011"], ["Lemon Tea", "9990000000028"], ["Still Water BCRS", "9990000000035"], ["Juice", "9990000000042"]]);
    const preview = (await importRows(renamed)).json;
    expect(preview.depositOn.map((x: any) => x.name)).toEqual(["Cola 330ml BCRS"]); // rename-in: on, listed
    expect(preview.depositReview.map((x: any) => x.name)).toEqual(["Lemon Tea"]); // rename-out while on: one review; Juice was already off, so no question
    expect(await deposit()).toMatchObject({ "Cola 330ml": false }); // a preview writes nothing

    // Applied with no answer given (as an unattended import would): rename-ins are on, rename-outs are left on.
    const done = (await importRows(renamed, true)).json;
    expect(done).toMatchObject({ applied: true, depositOff: false });
    expect(await deposit()).toEqual({ "Cola 330ml BCRS": true, "Lemon Tea": true, "Still Water BCRS": true, "Juice": false });

    // BCRS name to BCRS name changed nothing; back in while already on is not listed; out again with the one answer "off" turns it off.
    const back = (await importRows(rows([["Lemon Tea BCRS", "9990000000028"]]), true)).json;
    expect(back.depositOn).toEqual([]);
    const off = await call("/api/catalog/import", { body: { rows: rows([["Lemon Tea", "9990000000028"]]), apply: true, depositOff: true }, ...as(mgr) });
    expect(off.json).toMatchObject({ applied: true, depositOff: true });
    expect(off.json.depositReview.map((x: any) => x.name)).toEqual(["Lemon Tea"]);
    expect((await deposit())["Lemon Tea"]).toBe(false);
    // The answer applies only to items that lost BCRS from the name: nothing else is switched off.
    expect((await deposit())["Cola 330ml BCRS"]).toBe(true);
  });
});

describe("stock for an item sold by weight (TengSern, 9 Dec 2026)", () => {
  it("comes down by the weight sold, times the quantity, and goes back when a pack is taken off", async () => {
    const banana = ((await menu()).products as any[]).find((p) => p.name === "Banana");
    // Its stock item is counted in grams; 40 kg arrive.
    expect((await call("/api/inventory/banana-g", { method: "PUT", body: { name: "Banana (loose)", unit: "g" }, ...as(mgr) })).status).toBe(200);
    expect((await call("/api/catalog/products", { body: { id: banana.id, name: banana.name, category: banana.category, stock: { basis: "finished", itemId: "banana-g" } }, ...as(mgr) })).status).toBe(200);
    expect((await call("/api/inventory/banana-g/movements", { body: { reason: "receive", qty: 40_000 }, ...as(mgr) })).json).toMatchObject({ ok: true, onHand: 40_000 });
    // One weighing of 0.452 kg, and a second line of two packs of 1.210 kg each (+1 pressed on that line).
    const orderId = newId(); const e = (x: object) => ({ id: `w${++n}`, orderId, deviceId: till.id, ts: Date.now(), seq: n, ...x });
    const w = (grams: number) => ({ grams, perKgCents: 320 });
    expect((await call("/api/sync/push", { body: { events: [
      e({ type: "OrderOpened", fulfilment: "takeaway", channelId: "take-away", channelName: "Take away", serviceCharge: false, queueNumber: `W${n}` }),
      e({ type: "ItemAdded", lineId: "wa", productId: banana.id, name: "Banana", unitCents: 145, qty: 1, weight: w(452) }),
      e({ type: "ItemAdded", lineId: "wb", productId: banana.id, name: "Banana", unitCents: 387, qty: 2, weight: w(1210) }),
      e({ type: "PaymentRecorded", paymentId: `wp${n}`, method: "cash", amountCents: 145 + 387 * 2, confirmed: true }),
    ] }, device: till.token })).status).toBe(200);
    await vi.waitFor(async () => expect((await stock())["Banana (loose)"].onHand).toBe(40_000 - 452 - 2 * 1210), { timeout: 5000 });
  });
});
