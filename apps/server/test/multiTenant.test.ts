import { createServer, request, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PRESETS, newId } from "@pos/core";
import { buildApp } from "../src/app.js";
import { createStaff } from "../src/auth.js";
import { PgCatalogStore } from "../src/catalog.js";
import { seedCatalog } from "../src/catalogSeed.js";
import { createEnrollmentCode, enroll } from "../src/devices.js";
import { loadIntegrations } from "../src/integrations.js";
import { PgEventStore } from "../src/pgStore.js";
import { PrintStore } from "../src/print.js";
import { ensureDefaultOutlet } from "../src/tenant.js";
import { cleanHost, dispatcher, emptyCatalog, listMerchants, saveMerchant, type Handler } from "../src/tenants.js";
import { startTestDb } from "./pg.js";
import type { Db } from "../src/db/pool.js";

/**
 * Two merchants on one server and one database, set up the way index.ts does it: the first merchant with the server's own settings,
 * a second one added afterwards. Production Contract Addendum 8.7: cross-tenant ids cannot read or change another merchant (tested).
 */
let db: Db;
let stop: () => Promise<void>;
let server: Server;
let port = 0;
const apps: Array<Awaited<ReturnType<typeof buildApp>>> = [];
const A = "demo.shop.test"; // the first merchant answers any address that is nobody else's
const B = "soi19.shop.test";

function call(host: string, path: string, o: { method?: string; body?: object; device?: string; staff?: string; headers?: Record<string, string> } = {}): Promise<{ status: number; json: any }> {
  return new Promise((ok, bad) => {
    const data = o.body ? JSON.stringify(o.body) : undefined;
    const req = request({ host: "127.0.0.1", port, path, method: o.method ?? (o.body ? "POST" : "GET"), headers: { host, ...(data ? { "content-type": "application/json", "content-length": Buffer.byteLength(data) } : {}), ...(o.device ? { "x-device-token": o.device } : {}), ...(o.staff ? { authorization: `Bearer ${o.staff}` } : {}), ...o.headers } }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => { let json: any = null; try { json = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch {} ok({ status: res.statusCode ?? 0, json }); });
    });
    req.on("error", bad);
    if (data) req.write(data);
    req.end();
  });
}
async function start(id: string, name: string, outlet: string, first: boolean) {
  const config = PRESETS.fastServe(id, name, outlet);
  const cat = new PgCatalogStore(db, id);
  await cat.ensureSeeded(first ? seedCatalog() : emptyCatalog());
  // The first merchant has the server's settings; the second gets none of them.
  const env = (first ? { GST_REG_NO: "M2-0000001-A", OUTLET_ADDRESS: "1 Demo Road", PAYNOW_SIMULATOR: "1", SHOP_TABLES: "1-5", PAYNOW_PROXY_TYPE: "uen", PAYNOW_PROXY_VALUE: "201912345K", PAYNOW_NAME: "BAILEY DEMO", PAYNOW_OUTLET_CODE: "B1" } : {}) as NodeJS.ProcessEnv;
  // Rezein's merchants screen is given to the first merchant only, for the people Rezein names (here, the owner with the code OWN).
  const app = await buildApp({ config, db, logger: false, store: new PgEventStore(db, id, outlet), catalog: cat, catalogAdmin: cat, print: new PrintStore(db, id), integrations: loadIntegrations({ PUBLIC_URL: `https://${first ? A : B}` } as NodeJS.ProcessEnv), env, ...(first ? { platform: { adminCodes: ["OWN"], running: (m: string) => m === "soi19", several: () => true } } : {}) });
  await app.ready();
  apps.push(app);
  return app;
}
const device = async (merchantId: string, outletId: string, name: string) => { const c = await createEnrollmentCode(db, { merchantId, outletId, createdBy: null }); const e = (await enroll(db, merchantId, c.code, name))!; return { token: e.token, id: e.device.id, code: c.code }; };
const login = async (host: string, dev: string, code: string, pin: string) => (await call(host, "/api/auth/login", { body: { code, pin }, device: dev })).json?.token as string;
const sale = (deviceId: string, queue: string) => {
  const orderId = newId(); let n = 0;
  const e = (x: object) => ({ id: `${orderId}-${++n}`, orderId, deviceId, ts: Date.now(), seq: n, ...x });
  return { orderId, events: [e({ type: "OrderOpened", fulfilment: "takeaway", channelId: "take-away", channelName: "Take away", serviceCharge: false, queueNumber: queue }), e({ type: "ItemAdded", lineId: `${orderId}-l`, productId: "kopi", name: "Coffee", unitCents: 200, qty: 1 }), e({ type: "PaymentRecorded", paymentId: `${orderId}-p`, method: "cash", amountCents: 200, confirmed: true })] };
};

let a = { token: "", id: "", code: "" }; let b = { token: "", id: "", code: "" };
let ownerA = ""; let ownerB = "";

beforeAll(async () => {
  ({ db, stop } = await startTestDb());
  const first = await start("bp", "Bailey & Patch", "EV", true);
  expect(await saveMerchant(db, { id: "soi19", name: "Soi19", outletName: "MBER", host: `https://${B}/` }, "bp")).toEqual([]);
  await ensureDefaultOutlet(db, "soi19", "MBER", "MBER");
  const second = await start("soi19", "Soi19", "MBER", false);
  const byHost = new Map<string, Handler>([[B, (req, res) => second.routing(req, res)]]);
  // Both are also reached by path: /sgd/bp/... and /sgd/soi19/... (TengSern, 3 Dec 2026: rezein.com/<currency>/<brand>/<outlet>).
  const brands = new Map([["bp", { currency: "sgd", handler: (req: any, res: any) => first.routing(req, res) }], ["soi19", { currency: "sgd", handler: (req: any, res: any) => second.routing(req, res) }]]);
  server = createServer(dispatcher(byHost, (req, res) => first.routing(req, res), false, brands));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as { port: number }).port;
  a = await device("bp", "EV", "Till A"); b = await device("soi19", "MBER", "Till B");
  // The same staff code in both shops, with different PINs: codes belong to a merchant, not to the server.
  await createStaff(db, { merchantId: "bp", code: "OWN", name: "Olive", role: "owner", pin: "111111" });
  await createStaff(db, { merchantId: "soi19", code: "OWN", name: "Somchai", role: "owner", pin: "999999" });
  ownerA = await login(A, a.token, "OWN", "111111"); ownerB = await login(B, b.token, "OWN", "999999");
}, 120_000);
afterAll(async () => { await new Promise((r) => server?.close(r)); for (const x of apps) await x.close(); await stop?.(); });

describe("several merchants on one server", () => {
  it("the web address decides the merchant; nothing the client sends can choose another", async () => {
    expect((await call(B, "/api/config", { device: b.token })).json).toMatchObject({ businessId: "soi19", name: "Soi19" });
    expect((await call(A, "/api/config", { device: a.token })).json).toMatchObject({ businessId: "bp", name: "Bailey & Patch" });
    expect((await call("anything-else.test", "/api/config", { device: a.token })).json.businessId).toBe("bp"); // nobody else's address: the first merchant
    expect((await call(`${B}:443`, "/api/config", { device: b.token })).json.businessId).toBe("soi19"); // a port makes no difference
    // A header naming another merchant, or a forwarded address the server was not told to trust, changes nothing.
    expect((await call(A, "/api/config", { device: a.token, headers: { "x-merchant": "soi19", "x-forwarded-host": B } })).json.businessId).toBe("bp");
    expect(ownerA && ownerB).toBeTruthy();
  });

  it("the path decides the merchant too: /<currency>/<brand>/<outlet>, whatever web address it came to", async () => {
    expect((await call(A, "/sgd/soi19/api/config", { device: b.token })).json).toMatchObject({ businessId: "soi19", name: "Soi19" });
    expect((await call(A, "/sgd/soi19/mber/api/config", { device: b.token })).json.businessId).toBe("soi19"); // the outlet in the address
    expect((await call(B, "/sgd/bp/api/config", { device: a.token })).json.businessId).toBe("bp"); // the path wins over B's own address
    expect((await call(A, "/SGD/Soi19/MBER/api/config", { device: b.token })).json.businessId).toBe("soi19"); // case makes no difference
    // A brand that does not exist, or the right brand in another currency, reaches no merchant at all.
    expect((await call(A, "/sgd/nobody/api/config")).status).toBe(404);
    expect((await call(A, "/myr/soi19/api/config")).status).toBe(404);
    // A's till and A's owner are refused when they come by B's path, exactly as by B's address.
    expect((await call(A, "/sgd/soi19/api/sync/pull?after=0", { device: a.token })).status).toBe(401);
    expect((await call(A, "/sgd/soi19/api/devices", { device: b.token, staff: ownerA })).status).toBe(401);
    // A merchant can be added with no web address of its own, and its first outlet cannot be named like one of the app's pages.
    expect(await saveMerchant(db, { id: "kedai", name: "Kedai", outletName: "K1", currency: "sgd" }, "bp")).toEqual([]);
    expect((await listMerchants(db)).find((m) => m.id === "kedai")).toMatchObject({ host: "", currency: "sgd" });
    expect(await saveMerchant(db, { id: "x-shop", name: "X", outletName: "POS" }, "bp")).toEqual([expect.stringMatching(/first outlet: "POS" is the name of one of the app's pages/)]);
    expect(await saveMerchant(db, { id: "y-shop", name: "Y", outletName: "Y1", currency: "abc" }, "bp")).toEqual([expect.stringMatching(/^the currency is one of/)]);
    expect((await call(A, "/api/outlets/pos", { method: "PUT", body: { name: "Till outlet" }, device: a.token, staff: ownerA })).json).toEqual({ error: expect.stringMatching(/app's pages/) });
  });

  it("a shop reached by its path shows its own logo, not the first merchant's", async () => {
    const PNG = Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010806000000" + "1f15c4890000000d4944415478da63f8ff9f0100050001ff5ca2f1b40000000049454e44ae426082", "hex");
    const put = (path: string, dev: string, staff: string) => new Promise<number>((ok, bad) => {
      const r = request({ host: "127.0.0.1", port, path, method: "PUT", headers: { host: A, "content-type": "image/png", "content-length": PNG.length, "x-device-token": dev, authorization: `Bearer ${staff}` } }, (res) => { res.resume(); res.on("end", () => ok(res.statusCode ?? 0)); });
      r.on("error", bad); r.end(PNG);
    });
    expect(await put("/sgd/soi19/api/brand/logo", b.token, ownerB)).toBe(200);
    // By its path the logo is at its path; at its own web address, as before.
    expect((await call(A, "/sgd/soi19/api/shop/info")).json.brand.logoUrl).toMatch(/^\/sgd\/soi19\/api\/brand\/logo\?v=\d+$/);
    expect((await call(A, "/sgd/soi19/mber/api/brand")).json.logoUrl).toMatch(/^\/sgd\/soi19\/api\/brand\/logo\?v=/);
    expect((await call(B, "/api/shop/info")).json.brand.logoUrl).toMatch(/^\/api\/brand\/logo\?v=/);
    // And that address gives the logo of that shop, while the first merchant (which has none) gives none.
    expect((await call(A, "/sgd/soi19/api/brand/logo")).status).toBe(200);
    expect((await call(A, "/api/brand/logo")).status).toBe(404);
    // The home-screen icon is that logo made square, in the sizes phones ask for; other sizes and a shop with no logo get none.
    const raw = (path: string) => new Promise<{ status: number; type: string; body: Buffer }>((ok, bad) => {
      request({ host: "127.0.0.1", port, path, headers: { host: A } }, (res) => { const c: Buffer[] = []; res.on("data", (x) => c.push(x)); res.on("end", () => ok({ status: res.statusCode ?? 0, type: String(res.headers["content-type"]), body: Buffer.concat(c) })); }).on("error", bad).end();
    });
    for (const size of [180, 192, 512]) {
      const icon = await raw(`/sgd/soi19/api/brand/icon/${size}?v=1`);
      expect(icon.status).toBe(200);
      expect(icon.type).toBe("image/png");
      expect([icon.body.readUInt32BE(16), icon.body.readUInt32BE(20)]).toEqual([size, size]); // PNG width and height
    }
    expect((await raw("/sgd/soi19/api/brand/icon/512?maskable=1")).status).toBe(200);
    expect((await raw("/sgd/soi19/api/brand/icon/100")).status).toBe(404);
    expect((await raw("/api/brand/icon/192")).status).toBe(404);
  });

  it("an assistant's instructions give the shop's own address, so its calls reach that shop", async () => {
    const text = (path: string, host: string) => new Promise<string>((ok, bad) => {
      request({ host: "127.0.0.1", port, path, headers: { host } }, (res) => { const c: Buffer[] = []; res.on("data", (x) => c.push(x)); res.on("end", () => ok(Buffer.concat(c).toString("utf8"))); }).on("error", bad).end();
    });
    expect(await text("/sgd/soi19/api/agent/openapi.yaml", A)).toMatch(new RegExp(`^servers:\\n  - url: https?://${A.replace(/\./g, "\\.")}/sgd/soi19$`, "m"));
    expect(await text("/api/agent/openapi.yaml", B)).toMatch(new RegExp(`^servers:\\n  - url: https?://${B.replace(/\./g, "\\.")}$`, "m"));
  });

  it("a device, an enrolment code and a sign-in belong to one merchant and are refused by the other", async () => {
    expect((await call(B, "/api/sync/pull?after=0", { device: a.token })).status).toBe(401); // A's till at B's address
    expect((await call(A, "/api/sync/pull?after=0", { device: b.token })).status).toBe(401);
    expect((await call(B, "/api/devices", { device: b.token, staff: ownerA })).status).toBe(401); // A's owner on B's till
    expect((await call(A, "/api/devices", { device: a.token, staff: ownerB })).status).toBe(401);
    // A's PIN does not sign in at B, although the staff code is the same.
    expect((await call(B, "/api/auth/login", { body: { code: "OWN", pin: "111111" }, device: b.token })).status).toBe(401);
    // An enrolment code made for A cannot add a device to B.
    const c = await createEnrollmentCode(db, { merchantId: "bp", outletId: "EV", createdBy: null });
    expect((await call(B, "/api/devices/enroll", { body: { code: c.code, name: "Stray tablet" } })).status).toBe(401);
    expect((await call(A, "/api/devices/enroll", { body: { code: c.code, name: "A's tablet" } })).status).toBe(200);
    // Each owner sees only their own devices.
    const devA = (await call(A, "/api/devices", { device: a.token, staff: ownerA })).json.devices.map((d: any) => d.name);
    const devB = (await call(B, "/api/devices", { device: b.token, staff: ownerB })).json.devices.map((d: any) => d.name);
    expect(devA).toEqual(expect.arrayContaining(["Till A", "A's tablet"])); expect(devA).not.toContain("Till B");
    expect(devB).toEqual(["Till B"]);
  });

  it("a new merchant starts with no items, and each merchant's menu, orders, reports and printers are its own", async () => {
    const menuA = (await call(A, "/api/catalog")).json; const menuB = (await call(B, "/api/catalog")).json;
    expect(menuA.products.length).toBeGreaterThan(3);
    expect(menuB.products).toEqual([]);
    expect(menuB.channels.map((c: any) => c.id)).toEqual(["dine-in", "take-away"]);
    // B adds its own item; A's menu does not change.
    expect((await call(B, "/api/catalog/products", { body: { id: "pad-thai", name: "Pad Thai", category: "Noodles", priceCents: 750 }, device: b.token, staff: ownerB })).status).toBe(200);
    expect((await call(B, "/api/catalog")).json.products.map((p: any) => p.id)).toEqual(["pad-thai"]);
    expect((await call(A, "/api/catalog")).json.products.some((p: any) => p.id === "pad-thai")).toBe(false);
    // Orders.
    const sa = sale(a.id, "A001"); const sb = sale(b.id, "B001");
    expect((await call(A, "/api/sync/push", { body: { events: sa.events }, device: a.token })).status).toBe(200);
    expect((await call(B, "/api/sync/push", { body: { events: sb.events }, device: b.token })).status).toBe(200);
    const seenA = (await call(A, "/api/sync/pull?after=0", { device: a.token })).json.events.map((e: any) => e.event.orderId);
    const seenB = (await call(B, "/api/sync/pull?after=0", { device: b.token })).json.events.map((e: any) => e.event.orderId);
    expect(new Set(seenA)).toEqual(new Set([sa.orderId])); expect(new Set(seenB)).toEqual(new Set([sb.orderId]));
    // One merchant cannot read, refund or void another's order by its id.
    expect((await call(B, `/api/orders/${sa.orderId}/trail`, { device: b.token, staff: ownerB })).status).toBe(404);
    expect((await call(B, `/api/orders/${sa.orderId}/void`, { body: { reason: "test", voidId: "v1", approverCode: "OWN", approverPin: "999999" }, device: b.token, staff: ownerB })).status).toBe(404);
    expect((await call(A, `/api/orders/${sa.orderId}/trail`, { device: a.token, staff: ownerA })).status).toBe(200);
    // Printers.
    expect((await call(A, "/api/printers/front", { method: "PUT", body: { name: "A's printer", language: "escpos", roles: ["receipt"], connection: { host: "10.0.0.5", port: 9100 } }, device: a.token, staff: ownerA })).status).toBe(200);
    expect((await call(B, "/api/printers", { device: b.token, staff: ownerB })).json.printers).toEqual([]);
    expect((await call(B, "/api/print/local", { device: b.token, staff: ownerB })).json.printers).toEqual([]);
    // The same printer id in the other shop is a different printer.
    expect((await call(B, "/api/printers/front", { method: "PUT", body: { name: "B's printer", language: "escpos", roles: ["receipt"], connection: { host: "10.0.9.9", port: 9100 } }, device: b.token, staff: ownerB })).status).toBe(200);
    expect((await call(A, "/api/printers", { device: a.token, staff: ownerA })).json.printers.map((p: any) => p.name)).toEqual(["A's printer"]);
    // Sales.
    const day = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Singapore" });
    const repB = (await call(B, `/api/reports/orders?from=${day}&to=${day}`, { device: b.token, staff: ownerB })).json;
    expect(repB.orders.map((o: any) => o.orderId)).toEqual([sb.orderId]);
  });

  it("the first merchant's server-wide settings never show in another merchant's shop", async () => {
    // The demonstration bank exists for the first merchant only.
    expect((await call(A, "/api/payments/paynow/simulate", { body: { amountCents: 500 }, device: a.token, staff: ownerA })).status).not.toBe(404);
    expect((await call(B, "/api/payments/paynow/simulate", { body: { amountCents: 500 }, device: b.token, staff: ownerB })).status).toBe(404);
    // Money: the first merchant's PayNow account, set server-wide, is never where another merchant's customers pay.
    // B has set up no PayNow of its own, so it has none: no account to show, and no QR can be made.
    expect((await call(A, "/api/settings/paynow", { device: a.token, staff: ownerA })).json.config).toMatchObject({ proxyValue: "201912345K", displayName: "BAILEY DEMO" });
    expect((await call(B, "/api/settings/paynow", { device: b.token, staff: ownerB })).json.config).toBeNull();
    const sb = sale(b.id, "B777"); sb.events.pop(); // an unpaid order at B
    await call(B, "/api/sync/push", { body: { events: sb.events }, device: b.token });
    const qrB = await call(B, "/api/payments/paynow/qr", { body: { orderId: sb.orderId }, device: b.token, staff: ownerB });
    expect(qrB.status).not.toBe(200);
    expect(JSON.stringify(qrB.json)).not.toMatch(/201912345K|BAILEY DEMO/);
    const sa2 = sale(a.id, "A777"); sa2.events.pop();
    await call(A, "/api/sync/push", { body: { events: sa2.events }, device: a.token });
    expect((await call(A, "/api/payments/paynow/qr", { body: { orderId: sa2.orderId }, device: a.token, staff: ownerA })).status).toBe(200);
    // What a till prints on a ticket: A's GST number is on A's, and not on B's.
    const ctxA = (await call(A, "/api/print/local", { device: a.token, staff: ownerA })).json.ctx;
    const ctxB = (await call(B, "/api/print/local", { device: b.token, staff: ownerB })).json.ctx;
    expect(ctxA).toMatchObject({ merchantName: "Bailey & Patch", gstRegNo: "M2-0000001-A", address: "1 Demo Road" });
    expect(ctxB.merchantName).toBe("Soi19");
    expect(JSON.stringify(ctxB)).not.toMatch(/M2-0000001-A|Demo Road|Bailey/);
    // Kitchen screens, the hub's relay key and the alert inbox are per merchant too.
    const keyA = (await call(A, "/api/hub/relay", { body: { lanUrl: "http://192.168.1.20:8791" }, device: a.token })).json.key;
    expect((await call(B, "/api/hub/relay", { device: b.token })).json).toEqual({ url: null });
    expect((await call(A, "/api/hub/relay", { device: a.token })).json.key).toBe(keyA);
    expect((await call(B, "/api/print/inbox", { device: b.token, staff: ownerB })).json.alerts).toEqual([]);
    expect((await call(B, "/api/kds/incidents", { device: b.token, staff: ownerB })).json.incidents).toEqual([]);
  });

  it("adding a merchant is checked: its id, its address, and an address already taken", async () => {
    expect(await saveMerchant(db, { id: "bp", name: "X", outletName: "X", host: "x.test" }, "bp")).toEqual(['"bp" is this server\'s first merchant already']);
    expect((await saveMerchant(db, { id: "Bad Id", name: "", outletName: "", host: "not a host" })).length).toBe(4);
    expect(await saveMerchant(db, { id: "mart", name: "HM Mart", outletName: "HQ", host: B })).toEqual([`${B} already belongs to soi19`]);
    expect(await saveMerchant(db, { id: "mart", name: "HM Mart", outletName: "HQ", host: "mart.shop.test", mode: "restaurant" })).toEqual([]);
    expect((await listMerchants(db)).map((m) => `${m.id}@${m.host}:${m.mode}`)).toEqual([`soi19@${B}:fastServe`, "kedai@:fastServe", "mart@mart.shop.test:restaurant"]);
    expect(cleanHost("HTTPS://Soi19.Rezein.com:8443/pos")).toBe("soi19.rezein.com");
  });

  it("Rezein's merchants screen: only Rezein's named people, only in Rezein's own shop, and it adds a merchant end to end", async () => {
    // In a merchant's shop it does not exist at all, even for that merchant's owner.
    expect((await call(B, "/api/platform/merchants", { device: b.token, staff: ownerB })).status).toBe(404);
    // In Rezein's shop, an owner who is not named is refused; so is a manager.
    await createStaff(db, { merchantId: "bp", code: "OTHER", name: "Another owner", role: "owner", pin: "121212" });
    const other = await login(A, a.token, "OTHER", "121212");
    expect((await call(A, "/api/platform/merchants", { device: a.token, staff: other })).json).toEqual({ error: "not_a_platform_admin" });
    expect((await call(A, "/api/platform/merchants", { device: a.token })).status).toBe(401);
    // The named owner sees the merchants, with no orders, sales or menu in what comes back.
    const seen = (await call(A, "/api/platform/merchants", { device: a.token, staff: ownerA })).json;
    expect(seen.merchants.find((m: any) => m.id === "soi19")).toMatchObject({ name: "Soi19", host: B, running: true, owners: 1, devices: 1 });
    expect(Object.keys(seen.merchants[0]).sort()).toEqual(["active", "currency", "devices", "host", "id", "keepMonths", "mode", "name", "outletName", "owners", "path", "rewards", "rewardsLive", "running", "serviceMode", "taxVerified"]); // taxVerified: who last checked its tax setup and when, nothing else of its books
    expect(seen.merchants.find((m: any) => m.id === "soi19").path).toBe("/sgd/soi19");
    // Adding one: checked, then its first outlet exists, an owner can be made, and a code for its first device.
    expect((await call(A, "/api/platform/merchants", { body: { id: "Bad Id", name: "", outletName: "", host: "x" }, device: a.token, staff: ownerA })).status).toBe(400);
    expect((await call(A, "/api/platform/merchants", { body: { id: "soi19", name: "Again", outletName: "X", host: "again.shop.test" }, device: a.token, staff: ownerA })).status).toBe(409);
    expect((await call(A, "/api/platform/merchants", { body: { id: "hm-mart", name: "HM Mart", outletName: "hq", host: "HMMart.shop.test", mode: "fastServe" }, device: a.token, staff: ownerA })).json).toMatchObject({ ok: true, merchant: { id: "hm-mart", host: "hmmart.shop.test", outletName: "HQ" }, startsByItself: true });
    expect((await db.query("SELECT id FROM outlets WHERE merchant_id='hm-mart'")).rows).toEqual([{ id: "HQ" }]);
    // Onboarding (TengSern, 30 Dec 2026): a grocery is added as retail in the same step, with its first outlet's address and UEN.
    expect((await call(A, "/api/platform/merchants", { body: { id: "grocer", name: "Grocer", outletName: "MAIN", serviceMode: "drive-through" }, device: a.token, staff: ownerA })).status).toBe(400);
    expect((await call(A, "/api/platform/merchants", { body: { id: "grocer", name: "Grocer", outletName: "MAIN", mode: "fastServe", serviceMode: "retail", address: " 1 Market Street ", uen: "202600001A" }, device: a.token, staff: ownerA })).json).toMatchObject({ ok: true, merchant: { id: "grocer", outletName: "MAIN" } });
    expect((await db.query("SELECT id, service_mode, address, uen FROM outlets WHERE merchant_id='grocer'")).rows).toEqual([{ id: "MAIN", service_mode: "retail", address: "1 Market Street", uen: "202600001A" }]);
    expect((await call(A, "/api/platform/merchants", { device: a.token, staff: ownerA })).json.merchants.map((m: any) => `${m.id}:${m.serviceMode}`)).toEqual(expect.arrayContaining(["grocer:retail", "hm-mart:null"]));
    // Shift open / close is on for every merchant unless it is added with it off (TengSern, 31 Dec 2026).
    expect((await call(A, "/api/platform/merchants", { body: { id: "noshift", name: "No Shift", outletName: "MAIN", mode: "fastServe", shiftOff: true }, device: a.token, staff: ownerA })).json).toMatchObject({ ok: true });
    expect((await db.query("SELECT merchant_id, value FROM merchant_settings WHERE key='shifts' AND merchant_id IN ('noshift','grocer','hm-mart')")).rows).toEqual([{ merchant_id: "noshift", value: { required: false } }]);
    // The first one, added with none of these, is as before.
    expect((await db.query("SELECT service_mode, address, uen FROM outlets WHERE merchant_id='hm-mart'")).rows).toEqual([{ service_mode: null, address: null, uen: null }]);
    expect((await call(A, "/api/platform/merchants/hm-mart/owner", { body: { code: "own", name: "Mart Owner", pin: "123" }, device: a.token, staff: ownerA })).status).toBe(400); // too short for an owner
    expect((await call(A, "/api/platform/merchants/hm-mart/owner", { body: { code: "own", name: "Mart Owner", pin: "654321" }, device: a.token, staff: ownerA })).json).toEqual({ ok: true, code: "OWN", name: "Mart Owner" });
    expect((await call(A, "/api/platform/merchants/hm-mart/owner", { body: { code: "own", name: "Twice", pin: "654321" }, device: a.token, staff: ownerA })).status).toBe(409);
    const code = (await call(A, "/api/platform/merchants/hm-mart/enrollment-code", { body: {}, device: a.token, staff: ownerA })).json;
    expect(code).toMatchObject({ outlet: "HQ", address: "hmmart.shop.test" });
    // The code is the new merchant's: it does not add a device to Rezein's shop or to Soi19.
    expect((await call(A, "/api/devices/enroll", { body: { code: code.code, name: "Stray" } })).status).toBe(401);
    expect((await call(B, "/api/devices/enroll", { body: { code: code.code, name: "Stray" } })).status).toBe(401);
    // Everything was written down, in Rezein's own audit log.
    const log = (await db.query("SELECT action FROM audit_log WHERE merchant_id='bp' AND action LIKE 'platform.%' ORDER BY id")).rows.map((r) => r.action);
    expect(log).toEqual(["platform.merchant_added", "platform.merchant_added", "platform.merchant_added", "platform.owner_added", "platform.device_code"]);
    // Switching one off.
    expect((await call(A, "/api/platform/merchants/hm-mart", { method: "PUT", body: { active: false }, device: a.token, staff: ownerA })).json.merchant.active).toBe(false);
  });

  it("a shop's getting-started list is judged from what the shop holds, and is its own (TengSern, 30 Dec 2026)", async () => {
    const list = (await call(B, "/api/onboarding", { device: b.token, staff: ownerB })).json;
    expect(list.steps.map((x: any) => x.id)).toEqual(["details", "tax", "items", "staff", "device", "sale"]);
    const step = (l: any, id: string) => l.steps.find((x: any) => x.id === id);
    // Soi19 here has one till and nothing else filled in: no address, no tax check.
    expect(step(list, "device")).toEqual({ id: "device", done: true, count: 1 });
    expect(step(list, "details").done).toBe(false);
    expect(step(list, "tax").done).toBe(false);
    expect(list.done).toBe(false);
    expect(list.dismissed).toBe(false);
    // Filling in the outlet's address finishes that step, with nobody ticking anything.
    await db.query("UPDATE outlets SET address='1 Test Road' WHERE merchant_id='soi19'");
    expect(step((await call(B, "/api/onboarding", { device: b.token, staff: ownerB })).json, "details").done).toBe(true);
    // A second person who can sign in finishes "staff"; a cashier cannot read or put away the list.
    const before = step(list, "staff").count;
    await createStaff(db, { merchantId: "soi19", code: "CASH9", name: "New Cashier", role: "cashier", pin: "4321" });
    expect(step((await call(B, "/api/onboarding", { device: b.token, staff: ownerB })).json, "staff")).toEqual({ id: "staff", done: true, count: before + 1 });
    const cashier = await login(B, b.token, "CASH9", "4321");
    expect((await call(B, "/api/onboarding", { device: b.token, staff: cashier })).status).toBe(403);
    expect((await call(B, "/api/onboarding", { method: "PUT", body: { dismissed: true }, device: b.token, staff: cashier })).status).toBe(403);
    // Putting it away is this shop's alone.
    expect((await call(B, "/api/onboarding", { method: "PUT", body: { dismissed: true }, device: b.token, staff: ownerB })).json.dismissed).toBe(true);
    expect((await call(A, "/api/onboarding", { device: a.token, staff: ownerA })).json.dismissed).toBe(false);
    expect((await call(B, "/api/onboarding", { method: "PUT", body: {}, device: b.token, staff: ownerB })).json.dismissed).toBe(false);
  });
});
