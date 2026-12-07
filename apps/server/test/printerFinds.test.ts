import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PRESETS } from "@pos/core";
import { buildApp } from "../src/app.js";
import { createStaff } from "../src/auth.js";
import { PgCatalogStore } from "../src/catalog.js";
import { seedCatalog } from "../src/catalogSeed.js";
import { createEnrollmentCode, enroll } from "../src/devices.js";
import { PgEventStore } from "../src/pgStore.js";
import { PrintStore } from "../src/print.js";
import { cleanFound } from "../src/printerFinds.js";
import { startTestDb } from "./pg.js";
import type { Db } from "../src/db/pool.js";

let db: Db; let stop: () => Promise<void>; let app: Awaited<ReturnType<typeof buildApp>>; let base = "";
let till = { token: "", id: "" }; let hub = { token: "", id: "" }; let mgr = "";

async function call(url: string, o: { method?: string; body?: object; device?: string; staff?: string } = {}) {
  const res = await fetch(base + url, { method: o.method ?? (o.body ? "POST" : "GET"), headers: { ...(o.body ? { "content-type": "application/json" } : {}), ...(o.device ? { "x-device-token": o.device } : {}), ...(o.staff ? { authorization: `Bearer ${o.staff}` } : {}) }, body: o.body ? JSON.stringify(o.body) : undefined });
  const text = await res.text(); let json: any = null; try { json = JSON.parse(text); } catch {}
  return { status: res.status, json };
}
const newDevice = async (name: string) => { const c = await createEnrollmentCode(db, { merchantId: "bp", outletId: "EV", createdBy: null }); const e = (await enroll(db, "bp", c.code, name))!; return { token: e.token, id: e.device.id }; };
const save = (id: string, body: object) => call(`/api/printers/${id}`, { method: "PUT", body: { name: id, language: "escpos", roles: ["receipt"], ...body }, staff: mgr, device: till.token });
const asM = { get staff() { return mgr; }, get device() { return till.token; } };
const claim = () => call("/api/print/claim", { body: { limit: 10 }, device: hub.token });
const printer = async (id: string) => (await call("/api/printers", asM)).json.printers.find((p: any) => p.id === id);

beforeAll(async () => {
  ({ db, stop } = await startTestDb());
  const cat = new PgCatalogStore(db, "bp");
  await cat.ensureSeeded(seedCatalog());
  app = await buildApp({ config: PRESETS.fastServe("bp", "Bailey & Patch", "EV"), db, logger: false, store: new PgEventStore(db, "bp", "EV"), catalog: cat, catalogAdmin: cat, print: new PrintStore(db, "bp") });
  await app.listen({ port: 0, host: "127.0.0.1" });
  base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
  till = await newDevice("Till"); hub = await newDevice("Tablet hub");
  await createStaff(db, { merchantId: "bp", code: "MGR", name: "Max", role: "manager", pin: "222222" });
  mgr = (await call("/api/auth/login", { body: { code: "MGR", pin: "222222" }, device: till.token })).json.token;
  await db.query("UPDATE printers SET active=false");
}, 120_000);
afterAll(async () => { await app?.close(); await stop?.(); });

describe("how a printer is connected", () => {
  it("a USB or Bluetooth printer is named by what it is, belongs to one hub, and is handed to the hub as such", async () => {
    expect((await save("usb1", { connection: { kind: "usb", host: "04b8:0e15", port: 0 } })).status).toBe(400); // no hub named
    expect((await save("usb1", { connection: { kind: "usb", host: "not-a-usb-id", port: 0 }, agentDeviceId: hub.id })).status).toBe(400);
    expect((await save("usb1", { connection: { kind: "usb", host: "04B8:0E15", port: 0 }, agentDeviceId: hub.id })).status).toBe(200);
    expect((await save("bt1", { connection: { kind: "bluetooth", host: "00:11:22:aa:bb:cc", port: 0 }, agentDeviceId: hub.id })).status).toBe(200);
    expect((await save("bt2", { connection: { kind: "bluetooth", host: "192.168.1.5", port: 9100 }, agentDeviceId: hub.id })).status).toBe(400);
    expect((await save("x", { connection: { kind: "serial", host: "a", port: 1 } })).status).toBe(400);
    expect((await printer("usb1")).connection).toEqual({ kind: "usb", host: "04b8:0e15", port: 0 });
    expect((await printer("bt1")).connection).toEqual({ kind: "bluetooth", host: "00:11:22:AA:BB:CC", port: 0 });
    expect((await call("/api/printers/usb1/test", { body: {}, ...asM })).status).toBe(200);
    const jobs = (await claim()).json.jobs;
    expect(jobs).toHaveLength(1);
    expect(jobs[0].printer).toMatchObject({ id: "usb1", via: "usb", host: "04b8:0e15" });
    await call(`/api/print/jobs/${jobs[0].id}/done`, { body: {}, device: hub.token });
  });

  it("a Star-compatible printer gets Star's picture commands, never ESC/POS, and is not asked to confirm in ESC/POS", async () => {
    expect((await save("star1", { language: "star", connection: { host: "192.168.1.60", port: 9100 } })).status).toBe(200);
    expect((await save("lab", { language: "star", roles: ["label"], labelWidthMm: 40, labelHeightMm: 30, connection: { host: "192.168.1.61", port: 9100 } })).status).toBe(400);
    expect((await call("/api/printers/star1/test", { body: {}, ...asM })).status).toBe(200);
    const job = (await claim()).json.jobs.find((j: any) => j.printer.id === "star1");
    expect(job.handshake).toBe(false);
    expect(job.printer.via).toBe("network");
    const bytes = Buffer.from(job.payloadBase64, "base64");
    expect([...bytes.subarray(0, 4)]).toEqual([0x1b, 0x2a, 0x72, 0x41]); // enter raster mode
    expect([...bytes.subarray(bytes.length - 4)]).toEqual([0x1b, 0x2a, 0x72, 0x42]); // leave it
    expect(bytes.includes(Buffer.from([0x1b, 0x0c, 0x04]))).toBe(true); // end of document: cut
    expect(bytes.includes(Buffer.from([0x1d, 0x56]))).toBe(false); // no ESC/POS cut
    await call(`/api/print/jobs/${job.id}/done`, { body: {}, device: hub.token });
  });
});

describe("finding printers", () => {
  it("the hub is asked only after a manager asks, reports what it sees, and the screen shows it", async () => {
    expect((await claim()).json.find).toBeUndefined();
    expect((await call("/api/printers/find", { body: {}, device: till.token })).status).toBe(401); // not signed in
    const asked = await call("/api/printers/find", { body: {}, ...asM });
    expect(asked.json).toMatchObject({ looking: true, found: [] });
    expect((await claim()).json.find).toBe(true);
    const r = await call("/api/print/found", { device: hub.token, body: { printers: [
      { kind: "network", host: "192.168.1.50", port: 9100, mac: "00-11-22-33-44-55", name: "TM-T82X" },
      { kind: "network", host: "192.168.1.60", port: 9100 },
      { kind: "network", host: "8.8.8.8", port: 9100 }, // not on a shop's network
      { kind: "usb", host: "04B8:0E15", name: "EPSON TM-T20" },
      { kind: "bluetooth", host: "00:11:22:aa:bb:cc", name: "Printer001" },
      { kind: "carrier-pigeon", host: "x" },
    ] } });
    expect(r.json).toMatchObject({ ok: true, found: 4, moved: 0 });
    expect((await claim()).json.find).toBeUndefined(); // answered
    const seen = (await call("/api/printers/found", asM)).json;
    expect(seen.looking).toBe(false);
    expect(seen.hubName).toBe("Tablet hub");
    expect(seen.found).toEqual([
      { kind: "network", host: "192.168.1.50", port: 9100, mac: "00:11:22:33:44:55", name: "TM-T82X", printerId: null },
      { kind: "network", host: "192.168.1.60", port: 9100, printerId: "star1" },
      { kind: "usb", host: "04b8:0e15", port: 0, name: "EPSON TM-T20", printerId: "usb1" },
      { kind: "bluetooth", host: "00:11:22:AA:BB:CC", port: 0, name: "Printer001", printerId: "bt1" },
    ]);
  });

  it("a printer known by its hardware address is followed when the network gives it another address", async () => {
    expect((await save("kitchen", { roles: ["kitchen"], connection: { host: "192.168.1.50", port: 9100, mac: "00:11:22:33:44:55" } })).status).toBe(200);
    expect((await save("nomac", { connection: { host: "192.168.1.70", port: 9100 } })).status).toBe(200);
    const r = await call("/api/print/found", { device: hub.token, body: { printers: [{ kind: "network", host: "192.168.1.87", port: 9100, mac: "00:11:22:33:44:55" }, { kind: "network", host: "192.168.1.71", port: 9100 }] } });
    expect(r.json.moved).toBe(1);
    expect((await printer("kitchen")).connection).toEqual({ kind: "network", host: "192.168.1.87", port: 9100, mac: "00:11:22:33:44:55" });
    expect((await printer("nomac")).connection.host).toBe("192.168.1.70"); // no hardware address known: never guessed
    const log = (await db.query("SELECT detail FROM audit_log WHERE merchant_id='bp' AND action='printer.address_followed'")).rows;
    expect(log).toHaveLength(1);
    expect(log[0].detail).toMatchObject({ id: "kitchen", from: "192.168.1.50", to: "192.168.1.87" });
    // Found where it already is: nothing changes.
    expect((await call("/api/print/found", { device: hub.token, body: { printers: [{ kind: "network", host: "192.168.1.87", port: 9100, mac: "00:11:22:33:44:55" }] } })).json.moved).toBe(0);
  });

  it("a hub that cannot reach such a printer is asked to look for it, with nobody pressing anything", async () => {
    await db.query("UPDATE printers SET active = (id='kitchen') WHERE merchant_id='bp'");
    expect((await call("/api/printers/kitchen/test", { body: {}, ...asM })).status).toBe(200);
    const c = (await claim()).json;
    expect(c.find).toBeUndefined();
    const job = c.jobs.find((j: any) => j.printer.id === "kitchen");
    await call(`/api/print/jobs/${job.id}/failed`, { body: { error: "could not reach 192.168.1.87:9100 (timeout)" }, device: hub.token });
    expect((await claim()).json.find).toBe(true);
  });

  it("throws out what is not a printer on the shop's own network", () => {
    expect(cleanFound({ printers: [{ kind: "network", host: "10.0.0.9", port: 70000 }, { kind: "network", host: "10.0.0.9", port: 9100, mac: "zz" }, { kind: "network", host: "10.0.0.9", port: 9100 }, null, 5] })).toEqual([{ kind: "network", host: "10.0.0.9", port: 9100 }]);
    expect(cleanFound(null)).toEqual([]);
  });
});
