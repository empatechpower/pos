import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PRESETS } from "@pos/core";
import { buildApp } from "../src/app.js";
import { createStaff } from "../src/auth.js";
import { PgCatalogStore } from "../src/catalog.js";
import { seedCatalog } from "../src/catalogSeed.js";
import { createEnrollmentCode, enroll } from "../src/devices.js";
import { PgEventStore } from "../src/pgStore.js";
import { cleanProvider } from "../src/providerKeys.js";
import type { Integrations } from "../src/integrations.js";
import { startTestDb } from "./pg.js";
import type { Db } from "../src/db/pool.js";

// A merchant's own accounts with outside services, typed in by its owner: kept encrypted, never sent back, in use at once.
const config = PRESETS.fastServe("bp", "Bailey & Patch", "EV");
const env = { NODE_ENV: "test", SECRETS_KEY: "cd".repeat(32) } as NodeJS.ProcessEnv;
const integ: Integrations = { publicUrl: "https://rezein.example/sgd/bp", mail: { apiKey: "server-mail-key", from: "server@example.com" } };
let db: Db;
let stop: () => Promise<void>;
let app: Awaited<ReturnType<typeof buildApp>>;
let base = "";
let device = "";
let owner = "";
let manager = "";
let cat: PgCatalogStore;

async function call(url: string, o: { method?: string; body?: unknown; bearer?: string } = {}) {
  const res = await fetch(base + url, { method: o.method ?? (o.body !== undefined ? "POST" : "GET"), headers: { ...(o.body !== undefined ? { "content-type": "application/json" } : {}), "x-device-token": device, ...(o.bearer ? { authorization: `Bearer ${o.bearer}` } : {}) }, body: o.body !== undefined ? JSON.stringify(o.body) : undefined });
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, json, text };
}
const of = (j: any, id: string) => j.providers.find((p: any) => p.id === id);

beforeAll(async () => {
  ({ db, stop } = await startTestDb());
  cat = new PgCatalogStore(db, "bp");
  await cat.ensureSeeded(seedCatalog());
  app = await buildApp({ config, db, logger: false, store: new PgEventStore(db, "bp", "EV"), catalog: cat, catalogAdmin: cat, integrations: integ, env });
  await app.listen({ port: 0, host: "127.0.0.1" });
  base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
  const c = await createEnrollmentCode(db, { merchantId: "bp", outletId: "EV", createdBy: null });
  device = (await enroll(db, "bp", c.code, "Till"))!.token;
  await createStaff(db, { merchantId: "bp", code: "OWN", name: "Olive", role: "owner", pin: "555555" });
  await createStaff(db, { merchantId: "bp", code: "MGR", name: "Max", role: "manager", pin: "444444" });
  owner = (await call("/api/auth/login", { body: { code: "OWN", pin: "555555" } })).json.token;
  manager = (await call("/api/auth/login", { body: { code: "MGR", pin: "444444" } })).json.token;
}, 120_000);
afterAll(async () => { await app?.close(); await stop?.(); });

describe("what the owner types is checked", () => {
  it("every box is needed, keys have no spaces, and the sender is an address", () => {
    expect(cleanProvider("google", { clientId: "abc.apps", clientSecret: "s3cret" })).toEqual({ clientId: "abc.apps", clientSecret: "s3cret" });
    expect(cleanProvider("google", { clientId: "abc.apps" })).toBeNull();
    expect(cleanProvider("stripe", { secretKey: "sk test", webhookSecret: "whsec" })).toBeNull();
    expect(cleanProvider("mail", { apiKey: "re_1", from: "Soi19 <hello@soi19.example>" })).toEqual({ apiKey: "re_1", from: "Soi19 <hello@soi19.example>" });
    expect(cleanProvider("mail", { apiKey: "re_1", from: "not an address" })).toBeNull();
    expect(cleanProvider("yeahpay", { appId: "a", merchantId: "m", apiKey: "k", mode: "sandbox" })).toBeNull();
  });
});

describe("a merchant's own services", () => {
  it("starts with the server's own where there is one, and nothing else", async () => {
    const j = (await call("/api/settings/providers", { bearer: owner })).json;
    expect(j.canSave).toBe(true);
    expect(of(j, "mail").state).toBe("server");
    expect(of(j, "google").state).toBe("none");
    expect(j.addresses.google).toBe("https://rezein.example/sgd/bp/api/shop/auth/oauth/google/callback");
    expect(j.addresses.yeahpay).toBe("https://rezein.example/sgd/bp/api/shop/yeahpay/notify");
  });
  it("only an owner saves; what is saved is in use at once, encrypted in the database, and never sent back", async () => {
    const body = { clientId: "shop-google-id", clientSecret: "TOP-SECRET-VALUE" };
    expect((await call("/api/settings/providers/google", { method: "PUT", body, bearer: manager })).status).toBe(403);
    expect((await call("/api/settings/providers/google", { method: "PUT", body: { clientId: "x" }, bearer: owner })).status).toBe(400);
    expect((await call("/api/settings/providers/nope", { method: "PUT", body, bearer: owner })).status).toBe(404);
    const r = await call("/api/settings/providers/google", { method: "PUT", body, bearer: owner });
    expect(r.status).toBe(200);
    expect(of(r.json, "google")).toMatchObject({ state: "own", shown: { clientId: "shop-google-id" } });
    expect(r.text).not.toContain("TOP-SECRET-VALUE");
    expect((await call("/api/settings/providers", { bearer: owner })).text).not.toContain("TOP-SECRET-VALUE");
    expect(integ.google).toEqual({ clientId: "shop-google-id", clientSecret: "TOP-SECRET-VALUE" });
    const row = await db.query("SELECT value::text AS v FROM merchant_settings WHERE merchant_id='bp' AND key='providers'");
    expect(row.rows[0].v).not.toContain("TOP-SECRET-VALUE");
    expect(row.rows[0].v).not.toContain("shop-google-id");
    const log = await db.query("SELECT detail::text AS d FROM audit_log WHERE merchant_id='bp' AND action='settings.provider_saved'");
    expect(log.rowCount).toBe(1);
    expect(log.rows[0].d).not.toContain("TOP-SECRET-VALUE");
    // the customer's sign-in switch now reports Google as ready
    expect((await call("/api/settings/signin", { bearer: owner })).json.ready.google).toBe(true);
  });
  it("the merchant's own takes the place of the server's, and removing it brings the server's back", async () => {
    const r = await call("/api/settings/providers/mail", { method: "PUT", body: { apiKey: "shop-mail-key", from: "hello@shop.example" }, bearer: owner });
    expect(of(r.json, "mail")).toMatchObject({ state: "own", shown: { from: "hello@shop.example" } });
    expect(integ.mail).toEqual({ apiKey: "shop-mail-key", from: "hello@shop.example" });
    const d = await call("/api/settings/providers/mail", { method: "DELETE", bearer: owner });
    expect(of(d.json, "mail").state).toBe("server");
    expect(integ.mail).toEqual({ apiKey: "server-mail-key", from: "server@example.com" });
    const g = await call("/api/settings/providers/google", { method: "DELETE", bearer: owner });
    expect(of(g.json, "google").state).toBe("none");
    expect(integ.google).toBeUndefined();
  });
  it("what was saved is there again after a restart; with a different server key it is reported unreadable, not used", async () => {
    await call("/api/settings/providers/yeahpay", { method: "PUT", body: { appId: "app1", merchantId: "m1", apiKey: "yp-key", mode: "test" }, bearer: owner });
    const again: Integrations = { publicUrl: "https://rezein.example/sgd/bp" };
    const app2 = await buildApp({ config: PRESETS.fastServe("bp", "Bailey & Patch", "EV"), db, logger: false, store: new PgEventStore(db, "bp", "EV"), catalog: cat, catalogAdmin: cat, integrations: again, env });
    expect(again.yeahpay).toMatchObject({ appId: "app1", merchantId: "m1", apiKey: "yp-key" });
    expect(again.yeahpay!.baseUrl).toContain("lepass");
    await app2.close();
    const other: Integrations = { publicUrl: "https://rezein.example/sgd/bp" };
    const app3 = await buildApp({ config: PRESETS.fastServe("bp", "Bailey & Patch", "EV"), db, logger: false, store: new PgEventStore(db, "bp", "EV"), catalog: cat, catalogAdmin: cat, integrations: other, env: { NODE_ENV: "test", SECRETS_KEY: "ef".repeat(32) } as NodeJS.ProcessEnv });
    expect(other.yeahpay).toBeUndefined();
    await app3.close();
  });
});
