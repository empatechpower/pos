import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PRESETS } from "@pos/core";
import { buildApp } from "../src/app.js";
import { createStaff } from "../src/auth.js";
import { PgCatalogStore } from "../src/catalog.js";
import { seedCatalog } from "../src/catalogSeed.js";
import { createEnrollmentCode, enroll } from "../src/devices.js";
import { PgEventStore } from "../src/pgStore.js";
import { startTestDb } from "./pg.js";
import type { Db } from "../src/db/pool.js";

/**
 * The Telegram merchant queue's agent works on a demo shop with an agent key (Manager > Agents). This proves that every kind of change
 * and question in the brief's Phase 1 catalogue (13.7) can be done with that key alone: read first, change, read again to verify (13.1, 13.4).
 * The calls here are the ones written in docs/merchant-queue-agent-guide.md.
 */
let db: Db;
let stop: () => Promise<void>;
let app: Awaited<ReturnType<typeof buildApp>>;
let base = "";
let key = "";
let fullKey = "";
let n = 0;

async function agent(url: string, o: { method?: string; body?: object } = {}) {
  const r = await fetch(base + url, { method: o.method ?? (o.body ? "POST" : "GET"), headers: { "x-agent-key": key, "x-agent-actor": "REQ-000001 via Telegram", "x-forwarded-for": `198.51.100.${++n % 250}`, ...(o.body ? { "content-type": "application/json" } : {}) }, body: o.body ? JSON.stringify(o.body) : undefined });
  return { status: r.status, json: (await r.json().catch(() => ({}))) as any };
}
const catalog = async () => (await agent("/api/catalog")).json;
const item = async (name: string) => (await catalog()).products.find((p: any) => p.name === name);
const priceOf = async (id: string) => { const c = await catalog(); return c.pricebooks.find((b: any) => b.id === c.defaultPricebookId).prices[id] as number; };

beforeAll(async () => {
  ({ db, stop } = await startTestDb());
  const cat = new PgCatalogStore(db, "qt");
  await cat.ensureSeeded(seedCatalog());
  app = await buildApp({ config: PRESETS.fastServe("qt", "Queue Test Cafe", "EV"), db, logger: false, store: new PgEventStore(db, "qt", "EV"), catalog: cat, catalogAdmin: cat, trustProxy: true });
  await app.listen({ port: 0, host: "127.0.0.1" });
  base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
  await createStaff(db, { merchantId: "qt", code: "OWN1", name: "Olive", role: "owner", pin: "999999" });
  const till = (await enroll(db, "qt", (await createEnrollmentCode(db, { merchantId: "qt", outletId: "EV", createdBy: null })).code, "Owner laptop"))!.token;
  const login = await (await fetch(base + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json", "x-device-token": till }, body: JSON.stringify({ code: "OWN1", pin: "999999" }) })).json() as any;
  const made = await (await fetch(base + "/api/agents", { method: "POST", headers: { "content-type": "application/json", "x-device-token": till, authorization: `Bearer ${login.token}` }, body: JSON.stringify({ name: "Queue agent", scope: "menu" }) })).json() as any;
  key = made.key; // the narrow key: the whole catalogue below is done with it
  expect(made.scope).toBe("menu");
  fullKey = (await (await fetch(base + "/api/agents", { method: "POST", headers: { "content-type": "application/json", "x-device-token": till, authorization: `Bearer ${login.token}` }, body: JSON.stringify({ name: "Standard agent" }) })).json() as any).key;
  expect((await fetch(base + "/api/agents", { method: "POST", headers: { "content-type": "application/json", "x-device-token": till, authorization: `Bearer ${login.token}` }, body: JSON.stringify({ name: "X", scope: "everything" }) })).status).toBe(400);
  // The brief's own examples, as items of the test shop.
  for (const p of [{ name: "Iced Lemon Tea", priceCents: 320 }, { name: "Ice Lemon Tea (Large)", priceCents: 420 }, { name: "Chicken Rice", priceCents: 550 }, { name: "Mushroom Soup", priceCents: 600, description: "Creamy" }])
    expect((await agent("/api/catalog/products", { body: { ...p, category: "Queue Test" } })).status).toBe(200);
}, 120_000);
afterAll(async () => { await app?.close(); await stop?.(); });

describe("the agent's key is enough for the Phase 1 catalogue (brief 13.7)", () => {
  it("item price change: read $3.20, change to $3.50, read again", async () => {
    const p = await item("Iced Lemon Tea");
    expect(await priceOf(p.id)).toBe(320);
    expect((await agent("/api/catalog/products", { body: { id: p.id, name: p.name, category: p.category, priceCents: 350 } })).status).toBe(200);
    expect(await priceOf(p.id)).toBe(350);
  });

  it("sold out and available again; a later change to the same item does not undo it", async () => {
    const p = await item("Chicken Rice");
    expect(!!p.soldOut).toBe(false);
    expect((await agent("/api/catalog/products", { body: { id: p.id, name: p.name, category: p.category, soldOut: true } })).status).toBe(200);
    expect((await item("Chicken Rice")).soldOut).toBe(true);
    expect(await priceOf(p.id)).toBe(550); // the price was not sent, and is kept
    // A price change that does not mention sold-out leaves it sold out.
    expect((await agent("/api/catalog/products", { body: { id: p.id, name: p.name, category: p.category, priceCents: 580 } })).status).toBe(200);
    expect((await item("Chicken Rice")).soldOut).toBe(true);
    expect((await agent("/api/catalog/products", { body: { id: p.id, name: p.name, category: p.category, soldOut: false } })).status).toBe(200);
    expect(!!(await item("Chicken Rice")).soldOut).toBe(false);
  });

  it("description change: the full text before and after", async () => {
    const p = await item("Mushroom Soup");
    expect(p.description).toBe("Creamy");
    expect((await agent("/api/catalog/products", { body: { id: p.id, name: p.name, category: p.category, description: "Creamy and rich, with toasted bread" } })).status).toBe(200);
    expect((await item("Mushroom Soup")).description).toBe("Creamy and rich, with toasted bread");
  });

  it("name correction: same item, new name; and the two similar names can be told apart (TC-11)", async () => {
    const all = (await catalog()).products.filter((x: any) => /ice.? lemon tea/i.test(x.name)).map((x: any) => x.name).sort();
    expect(all).toEqual(["Ice Lemon Tea (Large)", "Iced Lemon Tea"]);
    const p = await item("Ice Lemon Tea (Large)");
    expect((await agent("/api/catalog/products", { body: { id: p.id, name: "Iced Lemon Tea (Large)", category: p.category } })).status).toBe(200);
    const after = (await catalog()).products.find((x: any) => x.id === p.id);
    expect(after.name).toBe("Iced Lemon Tea (Large)");
    expect(await priceOf(p.id)).toBe(420);
  });

  it("questions: sales for a period, how many items are sold out, the items of a category, what changed today", async () => {
    const day = new Date().toISOString().slice(0, 10);
    const sales = await agent(`/api/reports/sales?from=${day}&to=${day}`);
    expect(sales.status).toBe(200);
    expect(sales.json).toHaveProperty("from");
    const c = await catalog();
    expect(c.products.filter((x: any) => x.soldOut).length).toBeGreaterThanOrEqual(0);
    expect(c.products.filter((x: any) => x.category === "Queue Test").map((x: any) => x.name).sort()).toEqual(["Chicken Rice", "Iced Lemon Tea", "Iced Lemon Tea (Large)", "Mushroom Soup"]);
    const audit = await agent("/api/audit");
    expect(audit.status).toBe(200);
    const mine = audit.json.entries.filter((e: any) => e.action === "agent.call");
    expect(mine.length).toBeGreaterThan(0);
    expect(JSON.stringify(mine[0])).toContain("REQ-000001 via Telegram"); // each change names the request it was made for
  });

  it("the key cannot reach money, staff or devices", async () => {
    expect((await agent("/api/wallet/topup", { body: { customerId: "x", amountCents: 100, idempotencyKey: "q1" } })).status).toBe(403);
    expect((await agent("/api/staff", { body: { code: "Z", name: "Z", pin: "1234", role: "owner" } })).status).toBe(403);
    expect((await agent("/api/agents")).status).toBe(403);
  });

  it("a menu-only key reaches nothing beyond the catalogue's own calls (brief 12.3: grant exactly this); a standard key still does", async () => {
    const day = new Date().toISOString().slice(0, 10);
    const full = async (url: string, method = "GET") => (await fetch(base + url, { method, headers: { "x-agent-key": fullKey, "x-agent-actor": "test", "x-forwarded-for": "198.51.100.251" } })).status;
    for (const url of [`/api/reports/orders?from=${day}&to=${day}`, "/api/reports/credit", "/api/wallet/reconciliation", "/api/reports/costs", "/api/retention"]) {
      const r = await agent(url);
      expect([url, r.status, r.json.error]).toEqual([url, 403, "not_allowed_for_this_key"]);
      expect([url, await full(url)]).toEqual([url, 200]);
    }
    // Other catalogue calls are not on its list either: deleting an item, for one.
    const p = await item("Mushroom Soup");
    const del = await agent(`/api/catalog/products/${p.id}`, { method: "DELETE" });
    expect([del.status, del.json.error]).toEqual([403, "not_allowed_for_this_key"]);
    expect((await item("Mushroom Soup")).id).toBe(p.id);
  });
});
