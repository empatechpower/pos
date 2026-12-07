import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PRESETS, menuFor, orderTotals, reduceOrder, type BusinessConfig, type Catalog } from "@pos/core";
import { buildApp } from "../src/app.js";
import { createStaff } from "../src/auth.js";
import { PgCatalogStore } from "../src/catalog.js";
import { seedCatalog } from "../src/catalogSeed.js";
import { createEnrollmentCode, enroll } from "../src/devices.js";
import { PgEventStore } from "../src/pgStore.js";
import { startTestDb } from "./pg.js";
import type { Db } from "../src/db/pool.js";

// Tax that differs by price list and by dining option (TengSern, 25 Nov 2026: "items or categories can attract different tax by
// pricebook, and by dining option"; in France eating in is taxed higher than taking away).
const config = PRESETS.fastServe("bp", "Bailey & Patch", "EV");
config.pricing.gstOn = true;
let db: Db;
let stop: () => Promise<void>;
let app: Awaited<ReturnType<typeof buildApp>>;
let store: PgEventStore;
let base = "";
let till = "";
let owner = "";
let cashier = "";
let ip = 0;

async function call(url: string, o: { method?: string; body?: unknown; bearer?: string } = {}) {
  const res = await fetch(base + url, {
    method: o.method ?? (o.body !== undefined ? "POST" : "GET"),
    headers: { "x-forwarded-for": `198.51.100.${(++ip % 250) + 1}`, "x-device-token": till, ...(o.body !== undefined ? { "content-type": "application/json" } : {}), ...(o.bearer ? { authorization: `Bearer ${o.bearer}` } : {}) },
    body: o.body !== undefined ? JSON.stringify(o.body) : undefined,
  });
  let json: any = null;
  try { json = await res.json(); } catch {}
  return { status: res.status, json };
}
const saveTax = (body: object, bearer = owner) => call("/api/catalog/tax", { method: "PUT", body, bearer });
const menu = async (channelId: string) => menuFor((await call("/api/catalog")).json as Catalog, { outletId: "EV", channelId });
const taxOfOrder = async (channelId: string) => {
  const o = await call("/api/shop/orders", { body: { channelId, items: [{ productId: "kaya-toast", qty: 1 }], customerName: "T", customerPhone: "9123 4567" } });
  expect(o.status).toBe(200);
  const cfg = (await call("/api/config")).json as BusinessConfig;
  return orderTotals(reduceOrder(o.json.orderId, await store.eventsForOrder(o.json.orderId))!, cfg).taxes;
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
  till = (await enroll(db, "bp", c.code, "Till"))!.token;
  await createStaff(db, { merchantId: "bp", code: "OWN", name: "Olive", role: "owner", pin: "555555" });
  await createStaff(db, { merchantId: "bp", code: "CAT", name: "Cat", role: "cashier", pin: "3333" });
  owner = (await call("/api/auth/login", { body: { code: "OWN", pin: "555555" } })).json.token;
  cashier = (await call("/api/auth/login", { body: { code: "CAT", pin: "3333" } })).json.token;
}, 120_000);
afterAll(async () => { await app?.close(); await stop?.(); });

describe("tax by price list and dining option", () => {
  it("with nothing set up, everything is taxed at the country's standard rate", async () => {
    expect((await menu("take-away")).find((m) => m.id === "kaya-toast")!.taxGroup).toBeUndefined();
    const t = await taxOfOrder("take-away");
    expect(t).toHaveLength(1);
    expect(t[0]).toMatchObject({ group: "default", rate: 0.09 });
  });

  it("only someone who manages the menu saves it, and what makes no sense is refused", async () => {
    expect((await saveTax({ groups: {}, rules: [] }, cashier)).status).toBe(403);
    const unknown = await saveTax({ groups: {}, rules: [{ channelId: "take-away", taxGroup: "reduced" }] });
    expect(unknown.status).toBe(400);
    expect(unknown.json.problems.join(" ")).toContain("a tax rate that does not exist");
    expect((await saveTax({ groups: { reduced: { name: "Reduced", rate: 5.5 } }, rules: [] })).status).toBe(400); // 5.5 is 550%: the rate is a fraction
    expect((await saveTax({ groups: { reduced: { name: "Reduced", rate: 0.055 } }, rules: [{ pricebookId: "no-such-list", taxGroup: "reduced" }] })).status).toBe(400);
    expect((await saveTax({ groups: { reduced: { name: "Reduced", rate: 0.055 } }, rules: [{ channelId: "take-away", taxGroup: "reduced" }, { channelId: "take-away", taxGroup: "default" }] })).json.problems.join(" ")).toContain("same thing as an earlier rule");
    expect((await call("/api/catalog")).json.taxRules).toBeUndefined();
  });

  it("the same item is taxed differently eaten in, taken away, and under another price list", async () => {
    const before = (await call("/api/catalog")).json.version as number;
    const r = await saveTax({
      groups: { reduced: { name: "Reduced rate", rate: 0.055 }, zero: { name: "Zero-rated", rate: 0 } },
      rules: [
        { channelId: "take-away", taxGroup: "reduced" }, // everything taken away
        { productId: "kaya-toast", pricebookId: "grab", taxGroup: "zero" }, // one item under one price list
      ],
    });
    expect(r.status).toBe(200);
    const cat = (await call("/api/catalog")).json as Catalog;
    expect(cat.version).toBeGreaterThan(before); // tills fetch the menu again
    expect(cat.taxRules).toHaveLength(2);
    const group = async (ch: string) => (await menu(ch)).find((m) => m.id === "kaya-toast")!.taxGroup;
    expect(await group("dine-in")).toBeUndefined();
    expect(await group("take-away")).toBe("reduced");
    expect(await group("grab")).toBe("zero");
    // The till's pricing rules know the new rates by name.
    expect((await call("/api/config")).json.pricing.taxGroups).toMatchObject({ reduced: { name: "Reduced rate", rate: 0.055 } });

    const away = await taxOfOrder("take-away");
    expect(away).toEqual([expect.objectContaining({ group: "reduced", name: "Reduced rate", rate: 0.055 })]);
    const here = await taxOfOrder("dine-in");
    expect(here).toEqual([expect.objectContaining({ group: "default", rate: 0.09 })]);
    expect(away[0]!.cents).toBeLessThan(here[0]!.cents);
  });

  it("the most exact rule wins: the item over its category over everything", async () => {
    const cat = (await call("/api/catalog")).json as Catalog;
    const toast = cat.products.find((p) => p.id === "kaya-toast")!;
    const other = cat.products.find((p) => p.category === toast.category && p.id !== toast.id);
    expect((await saveTax({
      groups: { reduced: { name: "Reduced rate", rate: 0.055 }, zero: { name: "Zero-rated", rate: 0 } },
      rules: [
        { productId: "kaya-toast", taxGroup: "default" }, // this one item stays at the standard rate everywhere
        { category: toast.category, taxGroup: "zero" },
        { taxGroup: "reduced" },
      ],
    })).status).toBe(200);
    const m = await menu("take-away");
    expect(m.find((x) => x.id === "kaya-toast")!.taxGroup).toBeUndefined();
    if (other) expect(m.find((x) => x.id === other.id)!.taxGroup).toBe("zero");
    const outside = m.find((x) => x.category !== toast.category);
    if (outside) expect(outside.taxGroup).toBe("reduced");
  });

  it("taking the rules away puts everything back on the standard rate", async () => {
    expect((await saveTax({ groups: {}, rules: [] })).status).toBe(200);
    expect((await call("/api/catalog")).json.taxRules).toBeUndefined();
    expect((await call("/api/config")).json.pricing.taxGroups).toBeUndefined();
    expect((await taxOfOrder("take-away"))[0]).toMatchObject({ group: "default", rate: 0.09 });
  });
});

// Contract Addendum 2.5: the merchant's accounting or tax adviser verifies the tax setup, and the platform records who and when.
describe("who verified the tax setup, and when", () => {
  const record = (body: object, bearer = owner) => call("/api/tax/verifications", { body, bearer });

  it("starts with nothing recorded", async () => {
    expect((await call("/api/tax/verifications", { bearer: owner })).json).toEqual({ verifications: [], changedSince: false });
  });

  it("needs the adviser's name and a real date that is not in the future, from someone who manages the menu", async () => {
    expect((await record({ verifiedBy: "Tan Wei", verifiedOn: "2026-11-30" }, cashier)).status).toBe(403);
    expect((await record({ verifiedBy: "  ", verifiedOn: "2026-11-30" })).status).toBe(400);
    expect((await record({ verifiedBy: "Tan Wei", verifiedOn: "30 Nov" })).status).toBe(400);
    expect((await record({ verifiedBy: "Tan Wei", verifiedOn: "2026-02-31" })).status).toBe(400);
    expect((await record({ verifiedBy: "Tan Wei", verifiedOn: "2999-01-01" })).status).toBe(400);
    expect((await call("/api/tax/verifications", { bearer: owner })).json.verifications).toHaveLength(0);
  });

  it("keeps who verified, when, and who wrote it down; a later check is added, never written over", async () => {
    const a = await record({ verifiedBy: "Tan Wei", firm: "Tan & Co", verifiedOn: "2025-11-30", note: "9% GST, prices before tax" });
    expect(a.status).toBe(200);
    expect(a.json.verifications[0]).toMatchObject({ verifiedBy: "Tan Wei", firm: "Tan & Co", verifiedOn: "2025-11-30", note: "9% GST, prices before tax", recordedBy: "Olive" });
    expect(a.json.changedSince).toBe(false);
    const b = await record({ verifiedBy: "Lim Hui", verifiedOn: "2025-12-05" });
    expect(b.json.verifications.map((v: { verifiedBy: string }) => v.verifiedBy)).toEqual(["Lim Hui", "Tan Wei"]);
    expect(b.json.verifications[0]).toMatchObject({ firm: null, note: null });
  });

  it("says so when the tax rates or rules are changed after the last check", async () => {
    expect((await saveTax({ groups: { zero: { name: "Zero-rated", rate: 0 } }, rules: [] })).status).toBe(200);
    expect((await call("/api/tax/verifications", { bearer: owner })).json.changedSince).toBe(true);
    expect((await record({ verifiedBy: "Lim Hui", verifiedOn: "2025-12-06" })).json.changedSince).toBe(false);
    expect((await saveTax({ groups: {}, rules: [] })).status).toBe(200);
  });
});
