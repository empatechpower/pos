import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PRESETS, reduceAll, type OrderEvent } from "@pos/core";
import { buildApp } from "../src/app.js";
import { createStaff } from "../src/auth.js";
import { PgCatalogStore } from "../src/catalog.js";
import { seedCatalog } from "../src/catalogSeed.js";
import { createEnrollmentCode, enroll } from "../src/devices.js";
import { PgEventStore } from "../src/pgStore.js";
import { startTestDb } from "./pg.js";
import type { Db } from "../src/db/pool.js";

// Take-away packaging (TengSern's addendum, 11 Dec 2026): a container is a product of its own that the system attaches on take-away and
// delivery; bring-your-own takes a unit's container off; stock comes down by the containers actually supplied.

let db: Db;
let stop: () => Promise<void>;
let app: Awaited<ReturnType<typeof buildApp>>;
let base = "";
let ip = 0;
let device = "";
let owner = "";
const config = PRESETS.fastServe("bp", "Bailey & Patch", "EV");
config.pricing = { ...config.pricing, gstOn: false };

async function call(url: string, o: { method?: string; body?: unknown; staff?: string } = {}) {
  const res = await fetch(base + url, {
    method: o.method ?? (o.body !== undefined ? "POST" : "GET"),
    headers: { "x-forwarded-for": `198.51.100.${++ip % 250}`, ...(o.body !== undefined ? { "content-type": "application/json" } : {}), ...(device ? { "x-device-token": device } : {}), ...(o.staff ? { authorization: `Bearer ${o.staff}` } : {}) },
    body: o.body !== undefined ? JSON.stringify(o.body) : undefined,
  });
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, json };
}
const products = async () => (await call("/api/catalog")).json.products as any[];
const idOf = async (name: string) => (await products()).find((p) => p.name === name).id as string;
const onHand = async (id: string) => ((await call("/api/inventory?outlet=EV", { staff: owner })).json.items as Array<{ id: string; onHand: number }>).find((i) => i.id === id)?.onHand;
const order = (channelId: string, items: object[]) => call("/api/shop/orders", { body: { channelId, outletId: "EV", items, customerName: "T", customerPhone: "" } });
const stateOf = async (orderId: string) => reduceAll((await db.query("SELECT body FROM events WHERE merchant_id='bp' AND order_id=$1 ORDER BY server_seq", [orderId])).rows.map((r) => r.body as OrderEvent)).find((o) => o.orderId === orderId)!;

let tub = "";
let laksa = "";
let plain = "";

beforeAll(async () => {
  ({ db, stop } = await startTestDb());
  const cat = new PgCatalogStore(db, "bp");
  await cat.ensureSeeded(seedCatalog());
  app = await buildApp({ config, db, logger: false, store: new PgEventStore(db, "bp", "EV"), catalog: cat, catalogAdmin: cat, trustProxy: true });
  await app.listen({ port: 0, host: "127.0.0.1" });
  base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
  device = (await enroll(db, "bp", (await createEnrollmentCode(db, { merchantId: "bp", outletId: "EV", createdBy: null })).code, "Till"))!.token;
  await createStaff(db, { merchantId: "bp", code: "OWN", name: "Olive", role: "owner", pin: "999999" });
  owner = (await call("/api/auth/login", { body: { code: "OWN", pin: "999999" } })).json.token;
  await call("/api/inventory/tub", { method: "PUT", body: { name: "Round tub", unit: "pcs" }, staff: owner });
  await call("/api/inventory/tub/movements", { body: { outletId: "EV", reason: "receive", qty: 10 }, staff: owner });
  expect((await call("/api/catalog/products", { body: { name: "Round Tub 500ml", category: "Packaging", priceCents: 30, systemManaged: true, stock: { basis: "finished", itemId: "tub" } }, staff: owner })).status).toBe(200);
  tub = await idOf("Round Tub 500ml");
  expect((await call("/api/catalog/products", { body: { name: "Pack Laksa", category: "Noodles", priceCents: 600, packagingProductId: tub }, staff: owner })).status).toBe(200);
  expect((await call("/api/catalog/products", { body: { name: "Pack Plain", category: "Noodles", priceCents: 400 }, staff: owner })).status).toBe(200);
  laksa = await idOf("Pack Laksa");
  plain = await idOf("Pack Plain");
}, 120_000);
afterAll(async () => {
  await app?.close();
  await stop?.();
});

describe("take-away packaging on the server", () => {
  it("keeps the link on the item, and refuses a link to something that is not a container", async () => {
    const all = await products();
    expect(all.find((p) => p.id === tub)).toMatchObject({ systemManaged: true });
    expect(all.find((p) => p.id === laksa)).toMatchObject({ packagingProductId: tub });
    expect((await call("/api/catalog/products", { body: { id: plain, name: "Pack Plain", category: "Noodles", packagingProductId: laksa }, staff: owner })).status).toBe(400);
    expect((await call("/api/catalog/products", { body: { id: plain, name: "Pack Plain", category: "Noodles", packagingProductId: tub, containersPerUnit: 0 }, staff: owner })).status).toBe(400);
    // a save that does not mention packaging (a sold-out toggle) leaves the link as it is
    expect((await call("/api/catalog/products", { body: { id: laksa, name: "Pack Laksa", category: "Noodles", soldOut: false }, staff: owner })).status).toBe(200);
    expect((await products()).find((p) => p.id === laksa).packagingProductId).toBe(tub);
  });

  it("a container is never sold on its own", async () => {
    expect((await order("take-away", [{ productId: tub, qty: 1 }])).status).toBe(400);
  });

  it("take-away adds the container by itself; bring-your-own takes a unit's container off; stock follows", async () => {
    const r = await order("take-away", [{ productId: laksa, qty: 3, ownContainers: 1 }]);
    expect(r.status).toBe(200);
    expect(r.json.totalCents).toBe(3 * 600 + 2 * 30);
    expect(await onHand("tub")).toBe(8);
    const line = (await stateOf(r.json.orderId)).lines[0]!;
    expect(line.pack).toMatchObject({ productId: tub, name: "Round Tub 500ml", unitCents: 30, per: 1, own: 1 });
    const view = (await call(`/api/shop/orders/${r.json.orderId}`, { staff: owner })).json;
    if (view?.items) expect(view.items[0].packaging).toEqual(["Round Tub 500ml x2", "Bring your own container x1"]);
  });

  it("dine-in carries no container", async () => {
    const dine = await order("dine-in", [{ productId: laksa, qty: 1, ownContainers: 1 }]);
    expect(dine.status).toBe(200);
    expect(dine.json.totalCents).toBe(648); // the item and dine-in's service charge: no container
    expect((await stateOf(dine.json.orderId)).lines[0]!.pack).toBeUndefined();
    expect(await onHand("tub")).toBe(8);
  });

  it("a container that has run out never stops the food being sold", async () => {
    await call("/api/inventory/tub/movements", { body: { outletId: "EV", reason: "count", qty: 1 }, staff: owner });
    const r = await order("take-away", [{ productId: laksa, qty: 2 }]);
    expect(r.status).toBe(200);
    expect(r.json.totalCents).toBe(2 * 600 + 2 * 30);
    expect(await onHand("tub")).toBe(-1);
  });

  it("a category's default goes onto each of its items, which can then be changed one by one", async () => {
    const r = await call("/api/catalog/categories/packaging", { body: { category: "Noodles", packagingProductId: tub, containersPerUnit: 2 }, staff: owner });
    expect(r.status).toBe(200);
    const all = await products();
    expect(all.find((p) => p.id === plain)).toMatchObject({ packagingProductId: tub, containersPerUnit: 2 });
    expect((await call("/api/catalog/products", { body: { id: plain, name: "Pack Plain", category: "Noodles", packagingProductId: null }, staff: owner })).status).toBe(200);
    expect((await products()).find((p) => p.id === plain).packagingProductId).toBeUndefined();
    expect((await products()).find((p) => p.id === laksa).containersPerUnit).toBe(2);
    // an item added to the category later starts with the same container
    expect((await call("/api/catalog/products", { body: { name: "Pack Later", category: "Noodles", priceCents: 500 }, staff: owner })).status).toBe(200);
    expect((await products()).find((p) => p.name === "Pack Later")).toMatchObject({ packagingProductId: tub, containersPerUnit: 2 });
    // and one in a category with no default starts with none
    expect((await call("/api/catalog/products", { body: { name: "Pack Drink", category: "PackDrinks", priceCents: 200 }, staff: owner })).status).toBe(200);
    expect((await products()).find((p) => p.name === "Pack Drink").packagingProductId).toBeUndefined();
  });

  it("a set says whose containers it carries: its own (default), its parts', or both, and own containers are kept on the part", async () => {
    const made = await call("/api/catalog/products", { body: { name: "Pack Set", category: "Sets", priceCents: 900, packagingProductId: tub, options: [{ id: "main", name: "Main", kind: "single", required: true, choices: [{ id: "a", name: "Laksa", priceCents: 0, productId: laksa }] }] }, staff: owner });
    expect(made.status).toBe(200);
    const set = await idOf("Pack Set");
    expect((await products()).find((p) => p.id === set).setPackaging).toBeUndefined();
    await call("/api/catalog/products", { body: { id: laksa, name: "Pack Laksa", category: "Noodles", packagingProductId: tub, containersPerUnit: 1 }, staff: owner });
    const total = async (more: object = {}) => { const r = await order("take-away", [{ productId: set, qty: 2, options: [{ groupId: "main", choiceId: "a" }], ...more }]); expect(r.status).toBe(200); return r.json as { orderId: string; totalCents: number }; };
    const save = (setPackaging: string) => call("/api/catalog/products", { body: { id: set, name: "Pack Set", category: "Sets", setPackaging }, staff: owner });
    expect((await total()).totalCents).toBe(1800 + 60);
    expect((await save("some")).status).toBe(400);
    expect((await save("both")).status).toBe(200);
    // a save that does not mention it leaves it as it is
    await call("/api/catalog/products", { body: { id: set, name: "Pack Set", category: "Sets", soldOut: false }, staff: owner });
    expect((await products()).find((p) => p.id === set)).toMatchObject({ setPackaging: "both" });
    expect((await total()).totalCents).toBe(1800 + 120);
    expect((await save("parts")).status).toBe(200);
    const before = (await onHand("tub"))!;
    const r = await total({ ownContainerParts: { "main:a": 1, x: "2" } });
    expect(r.totalCents).toBe(1800 + 30);
    expect(await onHand("tub")).toBe(before - 1);
    const line = (await stateOf(r.orderId)).lines[0]!;
    expect(line.pack).toBeUndefined();
    expect(line.options![0]!.pack).toMatchObject({ productId: tub, part: "main:a", own: 1 });
  });

  it("a promotion off the whole bill covers the container ; with Packaging on its exclusion list it does not", async () => {
    const promotion = { name: "Ten off", mechanic: { kind: "discount", scope: "bill", percent: 10 }, stackable: true, funder: { kind: "merchant" }, startsAt: Date.now() - 60_000, status: "active" };
    const save = (body: object) => call("/api/catalog/promotions", { method: "PUT", body, staff: owner });
    expect((await save(promotion)).status).toBe(200);
    const saved = (await call("/api/catalog")).json.promotions.find((p: any) => p.name === "Ten off");
    const on = (await order("take-away", [{ productId: laksa, qty: 1 }])).json;
    const promos = (await stateOf(on.orderId)).promos!;
    expect(promos[0]!.savingCents).toBe(63);
    expect(promos[0]!.lines).toHaveLength(2);
    // The levels are never mixed: the whole bill chooses no items, but it has an exclusion list.
    expect((await save({ ...saved, target: { categories: ["Noodles"] } })).status).toBe(400);
    expect((await save({ ...saved, target: { exceptCategories: ["Packaging"] } })).status).toBe(200);
    expect((await call("/api/catalog")).json.promotions.find((p: any) => p.id === saved.id).target).toEqual({ exceptCategories: ["Packaging"] });
    const off = (await order("take-away", [{ productId: laksa, qty: 1 }])).json;
    expect((await stateOf(off.orderId)).promos![0]!.savingCents).toBe(60);
    expect((await save({ ...saved, target: { exceptProductIds: ["nothing-here"] } })).status).toBe(400);
    expect((await call(`/api/catalog/promotions/${saved.id}`, { method: "DELETE", staff: owner })).status).toBe(200);
  });
  it("one item of a dine-in order can be take-away: it alone gets the container and no service charge; other mixes are refused", async () => {
    const r = await order("dine-in", [{ productId: laksa, qty: 1 }, { productId: laksa, qty: 1, channelId: "take-away" }]);
    expect(r.status).toBe(200);
    expect(r.json.totalCents).toBe(648 + 600 + 30); // dine-in: the item and its service charge; take-away: the item and its container
    const lines = (await stateOf(r.json.orderId)).lines;
    expect(lines.map((l) => [!!l.pack, l.serviceCharge])).toEqual([[false, undefined], [true, false]]);
    const back = await order("take-away", [{ productId: laksa, qty: 1, channelId: "dine-in" }]);
    expect(back.status).toBe(400);
    expect(back.json.error).toBe("item_order_type_not_allowed");
    expect((await order("dine-in", [{ productId: laksa, qty: 1, channelId: "nowhere" }])).status).toBe(400);
  });
  it("packaging is the shop's choice for each order type: off on take-away drops the container, on for dine-in adds it", async () => {
    const chs = (await call("/api/catalog")).json.channels as any[];
    const ta = chs.find((c) => c.id === "take-away"), dine = chs.find((c) => c.id === "dine-in");
    expect((await call("/api/catalog/channels", { body: { ...ta, packaging: false }, staff: owner })).status).toBe(200);
    expect((await order("take-away", [{ productId: laksa, qty: 1 }])).json.totalCents).toBe(600);
    expect((await call("/api/catalog/channels", { body: { ...dine, packaging: true }, staff: owner })).status).toBe(200);
    expect((await order("dine-in", [{ productId: laksa, qty: 1 }])).json.totalCents).toBe(648 + 30 + 2); // the item, its container, and service charge on both
    // Saving an order type without naming the choice keeps it.
    await call("/api/catalog/channels", { body: { id: ta.id, name: ta.name, kind: ta.kind, serviceCharge: ta.serviceCharge, active: true }, staff: owner });
    expect(((await call("/api/catalog")).json.channels as any[]).find((c) => c.id === "take-away").packaging).toBe(false);
    await call("/api/catalog/channels", { body: { ...ta, packaging: true }, staff: owner });
    await call("/api/catalog/channels", { body: { ...dine, packaging: false }, staff: owner });
  });
});
