import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PRESETS, greyedFor, menuFor, resolvePrice, tillMenuFor, type Catalog } from "@pos/core";
import { buildApp } from "../src/app.js";
import { createStaff } from "../src/auth.js";
import { PgCatalogStore } from "../src/catalog.js";
import { seedCatalog } from "../src/catalogSeed.js";
import { createEnrollmentCode, enroll } from "../src/devices.js";
import { PgEventStore } from "../src/pgStore.js";
import { startTestDb } from "./pg.js";
import type { Db } from "../src/db/pool.js";

const config = PRESETS.fastServe("bp", "Bailey & Patch", "EV");
let db: Db;
let stop: () => Promise<void>;
let app: Awaited<ReturnType<typeof buildApp>>;
let cat: PgCatalogStore;
let base = "";
let device = "";
let mgr = "";
let cashier = "";

async function call(method: string, url: string, o: { body?: object; staff?: string; headers?: Record<string, string> } = {}) {
  const res = await fetch(base + url, {
    method,
    headers: { ...(o.body ? { "content-type": "application/json" } : {}), "x-device-token": device, ...(o.staff ? { authorization: `Bearer ${o.staff}` } : {}), ...o.headers },
    body: o.body ? JSON.stringify(o.body) : undefined,
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: res.status, json, etag: res.headers.get("etag") };
}
const getCatalog = async () => (await call("GET", "/api/catalog")).json as Catalog;
const put = (url: string, body: object, staff = mgr) => call("PUT", url, { body, staff });
const post = (url: string, body: object, staff = mgr) => call("POST", url, { body, staff });

beforeAll(async () => {
  ({ db, stop } = await startTestDb());
  cat = new PgCatalogStore(db, "bp");
  await cat.ensureSeeded(seedCatalog());
  app = await buildApp({ config, db, logger: false, store: new PgEventStore(db, "bp", "EV"), catalog: cat, catalogAdmin: cat });
  await app.listen({ port: 0, host: "127.0.0.1" });
  base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
  device = (await enroll(db, "bp", (await createEnrollmentCode(db, { merchantId: "bp", outletId: "EV", createdBy: null })).code, "Till"))!.token;
  await createStaff(db, { merchantId: "bp", code: "MGR", name: "Max", role: "manager", pin: "222222" });
  await createStaff(db, { merchantId: "bp", code: "C1", name: "Cat", role: "cashier", pin: "3333" });
  mgr = (await call("POST", "/api/auth/login", { body: { code: "MGR", pin: "222222" } })).json.token;
  cashier = (await call("POST", "/api/auth/login", { body: { code: "C1", pin: "3333" } })).json.token;
}, 120_000);
afterAll(async () => {
  await app?.close();
  await stop?.();
});

describe("reading the catalog", () => {
  it("is public, complete, and priced per channel", async () => {
    const c = (await fetch(`${base}/api/catalog`)).status; // no device token, no staff
    expect(c).toBe(200);
    const cat = await getCatalog();
    expect(cat.products.length).toBeGreaterThan(5);
    const kaya = (ctx: string) => resolvePrice(cat, "kaya-toast", { outletId: "EV", channelId: ctx })?.priceCents;
    expect(kaya("dine-in")).toBe(200);
    expect(kaya("grab")).toBe(230); // 200 + 15%, rounded up to 5c
  });

  it("seeding twice does not overwrite later changes", async () => {
    await put("/api/catalog/pricebooks/standard/prices/kopi", { priceCents: 999 });
    await cat.ensureSeeded(seedCatalog());
    expect(resolvePrice(await getCatalog(), "kopi", { outletId: "EV", channelId: "dine-in" })?.priceCents).toBe(999);
    await put("/api/catalog/pricebooks/standard/prices/kopi", { priceCents: 220 });
  });

  it("answers 304 for an unchanged catalog and 200 once something changes", async () => {
    const first = await call("GET", "/api/catalog");
    expect((await call("GET", "/api/catalog", { headers: { "if-none-match": first.etag! } })).status).toBe(304);
    await put("/api/catalog/pricebooks/standard/prices/teh", { priceCents: 245 });
    const after = await call("GET", "/api/catalog", { headers: { "if-none-match": first.etag! } });
    expect(after.status).toBe(200);
    expect(after.etag).not.toBe(first.etag);
  });
});

describe("who may change it", () => {
  it("refuses no session and cashiers; allows managers", async () => {
    const url = "/api/catalog/pricebooks/standard/prices/teh";
    expect((await call("PUT", url, { body: { priceCents: 250 } })).status).toBe(401);
    expect((await put(url, { priceCents: 250 }, cashier)).status).toBe(403);
    expect((await put(url, { priceCents: 250 })).status).toBe(200);
  });

  it("needs an enrolled device as well", async () => {
    const res = await fetch(`${base}/api/catalog/pricebooks/standard/prices/teh`, {
      method: "PUT",
      headers: { "content-type": "application/json", authorization: `Bearer ${mgr}` },
      body: JSON.stringify({ priceCents: 1 }),
    });
    expect(res.status).toBe(401);
  });
});

describe("price changes", () => {
  it("applies, bumps the version, and audits old → new with who did it", async () => {
    const before = (await getCatalog()).version;
    const r = await put("/api/catalog/pricebooks/standard/prices/nasi-lemak", { priceCents: 720 });
    expect(r.json.version).toBe(before + 1);
    expect(r.json.previous).toBe(690);
    const audit = (await call("GET", "/api/audit", { staff: mgr })).json.entries as Array<{ action: string; staff_code: string; detail: any }>;
    const e = audit.find((a) => a.action === "catalog.price" && a.detail.productId === "nasi-lemak");
    expect(e?.staff_code).toBe("MGR");
    expect(e?.detail).toMatchObject({ previous: 690, priceCents: 720 });
  });

  it("rejects fractional, negative and non-numeric prices without changing anything", async () => {
    const before = (await getCatalog()).version;
    for (const priceCents of [4.5, -1, "2.00", undefined]) {
      expect((await put("/api/catalog/pricebooks/standard/prices/teh", { priceCents })).status).toBe(400);
    }
    expect((await getCatalog()).version).toBe(before);
  });

  it("rejects unknown products and pricebooks", async () => {
    expect((await put("/api/catalog/pricebooks/standard/prices/ghost", { priceCents: 100 })).status).toBe(400);
    expect((await put("/api/catalog/pricebooks/nope/prices/teh", { priceCents: 100 })).status).toBe(400);
  });

  it("removing a channel price (null) makes the item unsellable there, with no fallback (A-1)", async () => {
    await put("/api/catalog/pricebooks/grab/prices/teh", { priceCents: null });
    const c = await getCatalog();
    expect(resolvePrice(c, "teh", { outletId: "EV", channelId: "grab" })).toBeNull();
  });

  it("20 simultaneous changes: none lost, version rises by exactly 20", async () => {
    const c = await getCatalog();
    const ids = c.products.map((p) => p.id);
    const start = c.version;
    const rs = await Promise.all(Array.from({ length: 20 }, (_, i) => put(`/api/catalog/pricebooks/standard/prices/${ids[i % ids.length]}`, { priceCents: 1000 + i })));
    expect(rs.every((r) => r.status === 200)).toBe(true);
    expect((await getCatalog()).version).toBe(start + 20);
  });
});

describe("outlets, channels and pricebooks", () => {
  it("reproduces the client's example: same item, one price at Regal, another at LIDO", async () => {
    await put("/api/catalog/pricebooks/standard/prices/soft-egg", { priceCents: 170 });
    const made = (await post("/api/catalog/pricebooks", { name: "LIDO" })).json;
    await put(`/api/catalog/pricebooks/${made.id}/prices/soft-egg`, { priceCents: 220 });
    expect((await put("/api/catalog/assignments", { pricebookId: made.id, outletId: "LIDO" })).status).toBe(200);
    const c = await getCatalog();
    expect(resolvePrice(c, "soft-egg", { outletId: "Regal", channelId: "take-away" })?.priceCents).toBe(170);
    expect(resolvePrice(c, "soft-egg", { outletId: "LIDO", channelId: "take-away" })?.priceCents).toBe(220);
  });

  it("changing the default pricebook changes unassigned contexts", async () => {
    const book = (await post("/api/catalog/pricebooks", { name: "Weekend" })).json;
    for (const p of (await getCatalog()).products) await put(`/api/catalog/pricebooks/${book.id}/prices/${p.id}`, { priceCents: 111 });
    expect((await put("/api/catalog/default-pricebook", { pricebookId: book.id })).status).toBe(200);
    expect(resolvePrice(await getCatalog(), "kopi", { outletId: "EV", channelId: "dine-in" })?.priceCents).toBe(111);
    await put("/api/catalog/default-pricebook", { pricebookId: "standard" });
  });

  it("an assignment to a missing pricebook is refused and leaves everything as it was", async () => {
    const before = await getCatalog();
    const r = await put("/api/catalog/assignments", { pricebookId: "ghost", channelId: "dine-in" });
    expect(r.status).toBe(400);
    expect(r.json.problems.join(" ")).toMatch(/missing pricebook|violates|foreign/i);
    expect((await getCatalog()).version).toBe(before.version);
    expect((await getCatalog()).assignments).toEqual(before.assignments);
  });

  it("a hide-pricebook channel sells only what it prices", async () => {
    const book = (await post("/api/catalog/pricebooks", { name: "Event", missing: "hide" })).json;
    await put(`/api/catalog/pricebooks/${book.id}/prices/kopi`, { priceCents: 100 });
    const ch = (await post("/api/catalog/channels", { name: "Movie Event", kind: "other", serviceCharge: false })).json;
    await put("/api/catalog/assignments", { pricebookId: book.id, channelId: ch.id });
    const c = await getCatalog();
    expect(resolvePrice(c, "kopi", { outletId: "EV", channelId: ch.id })?.priceCents).toBe(100);
    expect(resolvePrice(c, "nasi-lemak", { outletId: "EV", channelId: ch.id })).toBeNull();
  });

  it("channels can be renamed and their service charge toggled", async () => {
    const r = await post("/api/catalog/channels", { id: "take-away", name: "Pick up", kind: "takeaway", serviceCharge: true });
    expect(r.status).toBe(200);
    const ch = (await getCatalog()).channels.find((c) => c.id === "take-away");
    expect(ch).toMatchObject({ name: "Pick up", serviceCharge: true });
    await post("/api/catalog/channels", { id: "take-away", name: "Take away", kind: "takeaway", serviceCharge: false });
  });

  it("rejects a channel with a bad kind or no name", async () => {
    expect((await post("/api/catalog/channels", { name: "X", kind: "teleport" })).status).toBe(400);
    expect((await post("/api/catalog/channels", { name: "  ", kind: "other" })).status).toBe(400);
  });

  it("removing an assignment returns that context to the default", async () => {
    expect((await post("/api/catalog/assignments/remove", { channelId: "grab" })).status).toBe(200);
    expect(resolvePrice(await getCatalog(), "kaya-toast", { outletId: "EV", channelId: "grab" })?.pricebookId).toBe("standard");
  });
});

describe("adding and editing items", () => {
  it("a new item needs a price, then appears in the default pricebook", async () => {
    expect((await post("/api/catalog/products", { name: "Teh Tarik", category: "Drinks" })).status).toBe(400);
    const r = await post("/api/catalog/products", { name: "Teh Tarik", category: "Drinks", priceCents: 260 });
    expect(r.status).toBe(200);
    expect(resolvePrice(await getCatalog(), r.json.id, { outletId: "EV", channelId: "dine-in" })?.priceCents).toBe(260);
  });

  it("marks an item sold out without touching its price", async () => {
    await post("/api/catalog/products", { id: "kopi", name: "Coffee", category: "Drinks", soldOut: true });
    const c = await getCatalog();
    expect(c.products.find((p) => p.id === "kopi")?.soldOut).toBe(true);
    expect(resolvePrice(c, "kopi", { outletId: "EV", channelId: "dine-in" })).not.toBeNull();
  });
});

describe("turning items off in a pricebook, free items, bulk edits and copying a pricebook", () => {
  const ctx = (channelId: string) => ({ outletId: "EV", channelId });
  // Each test here works on its own copy of the standard pricebook and its own channel, whatever other tests did before.
  let pb = "";
  let ch = "";
  beforeAll(async () => {
    const r = await post("/api/catalog/pricebooks/standard/clone", { name: "Off test", kind: "takeaway" });
    pb = r.json.id;
    ch = r.json.channelId;
  });

  it("an item switched off in a pricebook leaves that channel's menu but keeps its price, and comes back", async () => {
    const before = resolvePrice(await getCatalog(), "teh", ctx(ch));
    expect(before).not.toBeNull();
    expect((await put(`/api/catalog/pricebooks/${pb}/off/teh`, { off: true })).status).toBe(200);
    const c = await getCatalog();
    expect(resolvePrice(c, "teh", ctx(ch))).toBeNull();
    expect(menuFor(c, ctx(ch)).some((m) => m.id === "teh")).toBe(false);
    expect(greyedFor(c, ctx(ch)).map((p) => p.id)).toContain("teh"); // a till shows it greyed out
    const tile = tillMenuFor(c, ctx(ch)).find((m) => m.id === "teh")!;
    expect(tile.off).toBe(true); // in its usual place on the till, marked off, at the price it keeps
    expect(tile.priceCents).toBe(before!.priceCents);
    expect(tillMenuFor(c, ctx(ch)).map((m) => m.id)).toEqual(c.products.filter((p) => p.id === "teh" || menuFor(c, ctx(ch)).some((m) => m.id === p.id)).map((p) => p.id));
    expect(tillMenuFor(c, ctx("dine-in")).some((m) => m.off)).toBe(false);
    expect(resolvePrice(c, "teh", ctx("dine-in"))).not.toBeNull(); // other pricebooks are untouched
    expect(c.pricebooks.find((b) => b.id === pb)!.prices.teh).toBe(before!.priceCents); // the price is still there
    await put(`/api/catalog/pricebooks/${pb}/off/teh`, { off: false });
    expect(resolvePrice(await getCatalog(), "teh", ctx(ch))).toEqual(before);
  });

  it("a price of 0 is a real price: the item is sellable", async () => {
    expect((await put("/api/catalog/pricebooks/standard/prices/teh", { priceCents: 0 })).status).toBe(200);
    expect(resolvePrice(await getCatalog(), "teh", ctx("dine-in"))).toMatchObject({ priceCents: 0 });
    expect(menuFor(await getCatalog(), ctx("dine-in")).some((m) => m.id === "teh" && m.priceCents === 0)).toBe(true);
    await put("/api/catalog/pricebooks/standard/prices/teh", { priceCents: 200 });
  });

  it("only managers can switch things off, and only for pricebooks and items that exist", async () => {
    expect((await put(`/api/catalog/pricebooks/${pb}/off/teh`, { off: true }, cashier)).status).toBe(403);
    expect((await put(`/api/catalog/pricebooks/${pb}/off/teh`, { off: "yes" })).status).toBe(400);
    expect((await put("/api/catalog/pricebooks/nope/off/teh", { off: true })).status).toBe(400);
    expect((await put(`/api/catalog/pricebooks/${pb}/off/ghost`, { off: true })).status).toBe(400);
  });

  it("a bulk edit applies prices, removals and switches together, and bumps the version once", async () => {
    const v = (await getCatalog()).version;
    const r = await post(`/api/catalog/pricebooks/${pb}/bulk`, { prices: { teh: 333, "nasi-lemak": 0 }, off: { teh: true, "nasi-lemak": false } });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ version: v + 1, priced: 2, switched: 2 });
    const c = await getCatalog();
    const book = c.pricebooks.find((b) => b.id === pb)!;
    expect(book.prices).toMatchObject({ teh: 333, "nasi-lemak": 0 });
    expect(book.off).toContain("teh");
    await post(`/api/catalog/pricebooks/${pb}/bulk`, { off: { teh: false } });
  });

  it("a bulk edit with one bad entry changes nothing", async () => {
    const before = await getCatalog();
    expect((await post(`/api/catalog/pricebooks/${pb}/bulk`, { prices: { teh: 999, "nasi-lemak": -5 } })).status).toBe(400);
    expect((await post(`/api/catalog/pricebooks/${pb}/bulk`, { prices: { teh: 999, ghost: 100 } })).status).toBe(400);
    expect((await post(`/api/catalog/pricebooks/${pb}/bulk`, {})).status).toBe(400);
    const after = await getCatalog();
    expect(after.version).toBe(before.version);
    expect(after.pricebooks.find((b) => b.id === pb)!.prices.teh).toBe(before.pricebooks.find((b) => b.id === pb)!.prices.teh);
    expect((await post(`/api/catalog/pricebooks/${pb}/bulk`, { prices: { teh: 1 } }, cashier)).status).toBe(403);
  });

  it("copying a pricebook gives the new one every price and switch, and a new channel that uses it", async () => {
    await put("/api/catalog/pricebooks/standard/off/teh", { off: true });
    const src = (await getCatalog()).pricebooks.find((b) => b.id === "standard")!;
    const r = await post("/api/catalog/pricebooks/standard/clone", { name: "Delivery Plus", kind: "delivery" });
    expect(r.status).toBe(200);
    const { id, channelId } = r.json;
    const c = await getCatalog();
    const copy = c.pricebooks.find((b) => b.id === id)!;
    expect(copy.name).toBe("Delivery Plus");
    expect(copy.prices).toEqual(src.prices);
    expect(copy.off).toEqual(src.off);
    const ch = c.channels.find((x) => x.id === channelId)!;
    expect(ch).toMatchObject({ name: "Delivery Plus", kind: "delivery", serviceCharge: false, active: true });
    expect(c.assignments).toContainEqual({ pricebookId: id, channelId });
    expect(resolvePrice(c, "nasi-lemak", ctx(channelId))).toMatchObject({ pricebookId: id });
    // changing the copy does not touch the original
    await put(`/api/catalog/pricebooks/${id}/prices/nasi-lemak`, { priceCents: 1 });
    expect((await getCatalog()).pricebooks.find((b) => b.id === "standard")!.prices["nasi-lemak"]).toBe(src.prices["nasi-lemak"]);
    await put("/api/catalog/pricebooks/standard/off/teh", { off: false });
  });

  it("copying keeps the source's kind and service charge unless a kind is asked for, and needs a name", async () => {
    const r = await post("/api/catalog/pricebooks/standard/clone", { name: "Same As Dine In" });
    const ch = (await getCatalog()).channels.find((x) => x.id === r.json.channelId)!;
    expect(ch.kind).toBe("dine_in");
    expect(ch.serviceCharge).toBe(true);
    expect((await post("/api/catalog/pricebooks/standard/clone", { name: "  " })).status).toBe(400);
    expect((await post("/api/catalog/pricebooks/nope/clone", { name: "X" })).status).toBe(400);
    expect((await post("/api/catalog/pricebooks/standard/clone", { name: "X" }, cashier)).status).toBe(403);
  });
  it("renaming a category moves its items and the printers that list it; only managers can", async () => {
    await post("/api/catalog/products", { id: "rc1", name: "Rc One", category: "OldCat", priceCents: 100 });
    await db.query("INSERT INTO printers (merchant_id,id,name,outlet_id,language,roles,categories,width_chars,drawer,connection,active) SELECT merchant_id,'rc-p','RC','main','escpos','{kitchen}','{OldCat}',42,false,'{}'::jsonb,true FROM products WHERE id='rc1'").catch(() => {});
    expect((await post("/api/catalog/categories/rename", { from: "OldCat", to: "NewCat" }, cashier)).status).toBe(403);
    expect((await post("/api/catalog/categories/rename", { from: "Nope", to: "X" })).status).toBe(400);
    expect((await post("/api/catalog/categories/rename", { from: "OldCat", to: "NewCat" })).status).toBe(200);
    expect((await getCatalog()).products.find((p) => p.id === "rc1")!.category).toBe("NewCat");
    const pr = await db.query("SELECT categories FROM printers WHERE id='rc-p'");
    if (pr.rowCount) expect(pr.rows[0].categories).toEqual(["NewCat"]);
  });
  it("the menu version is a tiny public answer that rises with every change", async () => {
    const v1 = (await call("GET", "/api/catalog/version")).json.version;
    expect(v1).toBe((await getCatalog()).version);
    await post("/api/catalog/products", { id: "rc1", name: "Rc One Renamed", category: "NewCat" });
    expect((await call("GET", "/api/catalog/version")).json.version).toBe(v1 + 1);
  });
});

describe("price zones (HQ assigns who uses which pricebook)", () => {
  it("a zone points its outlets at a pricebook per channel; prices stay in the pricebook; removing the zone puts things back", async () => {
    const pid = "kaya-toast";
    await cat.upsertChannel({ id: "zone-ch", name: "Zone test", kind: "takeaway", serviceCharge: false, active: true });
    const book = (await cat.createPricebook("Zone book", "show")) as { ok: true; detail: { id: string } };
    await cat.setPrice(book.detail.id, pid, 4242);
    const ctx = { outletId: "EV", channelId: "zone-ch" };
    const before = resolvePrice(await getCatalog(), pid, ctx)!;
    expect(before.priceCents).not.toBe(4242);
    const saved = await put("/api/catalog/zones", { name: "Premium", outletIds: ["EV"], books: [{ channelId: "zone-ch", pricebookId: book.detail.id }] });
    expect(saved.status).toBe(200);
    const c = await getCatalog();
    expect(c.zones).toMatchObject([{ id: "premium", name: "Premium", outletIds: ["EV"], books: [{ channelId: "zone-ch", pricebookId: book.detail.id }] }]);
    expect(resolvePrice(c, pid, ctx)).toMatchObject({ pricebookId: book.detail.id, priceCents: 4242 });
    expect(resolvePrice(c, pid, { outletId: "EV", channelId: "take-away" })!.pricebookId).not.toBe(book.detail.id); // other channels unchanged
    // an outlet is in one zone: moving it to a second zone takes it out of the first
    await put("/api/catalog/zones", { name: "Second", outletIds: ["EV"], books: [] });
    const two = (await getCatalog()).zones!;
    expect(two.find((z) => z.id === "premium")!.outletIds).toEqual([]);
    expect(two.find((z) => z.id === "second")!.outletIds).toEqual(["EV"]);
    expect((await call("DELETE", "/api/catalog/zones/premium", { staff: mgr })).status).toBe(200);
    expect((await call("DELETE", "/api/catalog/zones/second", { staff: mgr })).status).toBe(200);
    expect(resolvePrice(await getCatalog(), pid, ctx)).toEqual(before);
  });
  it("refuses a missing pricebook, an unknown outlet and a cashier", async () => {
    expect((await put("/api/catalog/zones", { name: "Bad", outletIds: ["EV"], books: [{ pricebookId: "nope" }] })).status).toBe(400);
    expect((await put("/api/catalog/zones", { name: "Bad", outletIds: ["ghost"], books: [] })).status).toBe(400);
    expect((await put("/api/catalog/zones", { name: "Bad", outletIds: [], books: [] }, cashier)).status).toBe(403);
    expect((await put("/api/catalog/zones", { name: "", outletIds: [], books: [] })).status).toBe(400);
  });
});

describe("promotional prices (date-ranged overrides)", () => {
  it("replace the pricebook price only while they run; the pricebook is untouched", async () => {
    const pid = "kaya-toast";
    const ctx = { outletId: "EV", channelId: "dine-in" };
    const base = resolvePrice(await getCatalog(), pid, ctx)!;
    const now = Date.now();
    const saved = await put("/api/catalog/overrides", { title: "Happy hour", productId: pid, priceCents: 111, startsAt: now - 1000, endsAt: now + 3_600_000 });
    expect(saved.status).toBe(200);
    const c = await getCatalog();
    expect(resolvePrice(c, pid, ctx)).toMatchObject({ priceCents: 111, pricebookId: base.pricebookId });
    expect(resolvePrice(c, pid, ctx)!.overrideId).toBe(saved.json.id);
    expect(resolvePrice(c, pid, { ...ctx, at: now + 7_200_000 })!.priceCents).toBe(base.priceCents); // after it ends
    expect(resolvePrice(c, pid, { ...ctx, at: now - 60_000 })!.priceCents).toBe(base.priceCents); // before it starts
    expect(c.pricebooks.find((b) => b.id === base.pricebookId)!.prices[pid]).toBe(base.priceCents);
    // the one that started last wins; one aimed at another pricebook does not apply
    await put("/api/catalog/overrides", { title: "Flash", productId: pid, priceCents: 99, startsAt: now - 500, endsAt: now + 1_000_000 });
    await put("/api/catalog/overrides", { title: "Other book", productId: pid, pricebookId: "grab", priceCents: 5, startsAt: now - 900, endsAt: now + 1_000_000 });
    expect(resolvePrice(await getCatalog(), pid, ctx)!.priceCents).toBe(99);
    for (const o of (await getCatalog()).overrides!) expect((await call("DELETE", `/api/catalog/overrides/${o.id}`, { staff: mgr })).status).toBe(200);
    expect(resolvePrice(await getCatalog(), pid, ctx)).toEqual(base);
  });
  it("refuses a bad range, an unknown item and a cashier", async () => {
    const now = Date.now();
    expect((await put("/api/catalog/overrides", { title: "x", productId: "kaya-toast", priceCents: 1, startsAt: now, endsAt: now })).status).toBe(400);
    expect((await put("/api/catalog/overrides", { title: "x", productId: "nope", priceCents: 1, startsAt: now, endsAt: now + 1000 })).status).toBe(400);
    expect((await put("/api/catalog/overrides", { title: "x", productId: "kaya-toast", priceCents: 1, startsAt: now, endsAt: now + 1000 }, cashier)).status).toBe(403);
  });
});
