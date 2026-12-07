import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PRESETS } from "@pos/core";
import { buildApp } from "../src/app.js";
import { PgCatalogStore } from "../src/catalog.js";
import { seedCatalog } from "../src/catalogSeed.js";
import { PgEventStore } from "../src/pgStore.js";
import { startTestDb } from "./pg.js";
import type { Db } from "../src/db/pool.js";

// Specification section 17: a customer's order opens with its id and its key together, never the id alone. A signed-in member opens
// their own orders without the key. The other tests run with the check off (vitest.config.ts); this one runs with it on.

let db: Db;
let stop: () => Promise<void>;
let app: Awaited<ReturnType<typeof buildApp>>;
let base = "";
let ip = 0;
const config = PRESETS.fastServe("bp", "Bailey & Patch", "EV");

async function call(url: string, o: { method?: string; body?: unknown; key?: string; member?: string } = {}) {
  const res = await fetch(base + url, {
    method: o.method ?? (o.body !== undefined ? "POST" : "GET"),
    headers: { "x-forwarded-for": `198.51.100.${++ip % 250}`, ...(o.body !== undefined ? { "content-type": "application/json" } : {}), ...(o.key ? { "x-order-key": o.key } : {}), ...(o.member ? { authorization: `Bearer ${o.member}` } : {}) },
    body: o.body !== undefined ? JSON.stringify(o.body) : undefined,
  });
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, json };
}
const productId = "kaya-toast";
const place = (member?: string) => call("/api/shop/orders", { body: { channelId: "take-away", items: [{ productId, qty: 1 }], customerName: "T", customerPhone: "" }, member });
const signIn = async (email: string) => {
  const start = await call("/api/shop/auth/email/start", { body: { email } });
  return (await call("/api/shop/auth/email/verify", { body: { email, code: start.json.devCode, name: "M" } })).json.token as string;
};

beforeAll(async () => {
  ({ db, stop } = await startTestDb());
  const cat = new PgCatalogStore(db, "bp");
  await cat.ensureSeeded(seedCatalog());
  app = await buildApp({ config, db, logger: false, store: new PgEventStore(db, "bp", "EV"), catalog: cat, catalogAdmin: cat, trustProxy: true, env: { ...process.env, SHOP_ORDER_KEYS: "on" } });
  await app.listen({ port: 0, host: "127.0.0.1" });
  base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
}, 120_000);
afterAll(async () => {
  await app?.close();
  await stop?.();
});

describe("a customer's order needs its key", () => {
  it("opens with the id and key together, and with neither the id alone nor a wrong key", async () => {
    const o = await place();
    expect(o.status).toBe(200);
    expect(typeof o.json.orderKey).toBe("string");
    expect(o.json.orderKey.length).toBeGreaterThanOrEqual(20);
    expect((await call(`/api/shop/orders/${o.json.orderId}`)).status).toBe(404);
    expect((await call(`/api/shop/orders/${o.json.orderId}`, { key: "x".repeat(24) })).status).toBe(404);
    const ok = await call(`/api/shop/orders/${o.json.orderId}`, { key: o.json.orderKey });
    expect(ok.status).toBe(200);
    expect(ok.json.orderId).toBe(o.json.orderId);
    // Only the key's hash is in the table.
    const row = (await db.query("SELECT key_hash FROM shop_order_keys WHERE order_id=$1", [o.json.orderId])).rows[0];
    expect(row.key_hash).not.toContain(o.json.orderKey);
  });

  it("one order's key does not open another order", async () => {
    const a = await place();
    const b = await place();
    expect((await call(`/api/shop/orders/${b.json.orderId}`, { key: a.json.orderKey })).status).toBe(404);
  });

  it("cancelling, changing table and paying are refused without the key", async () => {
    const o = await place();
    expect((await call(`/api/shop/orders/${o.json.orderId}/cancel`, { method: "POST" })).status).toBe(404);
    expect((await call(`/api/shop/orders/${o.json.orderId}/table`, { body: { spot: "5" } })).status).toBe(404);
    expect((await call(`/api/shop/orders/${o.json.orderId}/pay`, { body: { method: "card" } })).status).toBe(404);
    // Still open and untouched.
    expect((await call(`/api/shop/orders/${o.json.orderId}`, { key: o.json.orderKey })).json.status).not.toBe("cancelled");
    const done = await call(`/api/shop/orders/${o.json.orderId}/cancel`, { method: "POST", key: o.json.orderKey });
    expect(done.status).toBe(200);
    expect(done.json.status).toBe("cancelled");
  });

  it("a signed-in member opens their own order without the key, and nobody else's", async () => {
    const amy = await signIn("amy@example.com");
    const ben = await signIn("ben@example.com");
    const o = await place(amy);
    expect(o.status).toBe(200);
    expect((await call(`/api/shop/orders/${o.json.orderId}`, { member: amy })).status).toBe(200);
    expect((await call(`/api/shop/orders/${o.json.orderId}`, { member: ben })).status).toBe(404);
    const guest = await place();
    expect((await call(`/api/shop/orders/${guest.json.orderId}`, { member: amy })).status).toBe(404);
  });

  it("an order placed before keys existed still opens by its id", async () => {
    const o = await place();
    await db.query("DELETE FROM shop_order_keys WHERE order_id=$1", [o.json.orderId]);
    expect((await call(`/api/shop/orders/${o.json.orderId}`)).status).toBe(200);
  });
});
