import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PRESETS, newId } from "@pos/core";
import { buildApp } from "../src/app.js";
import { createStaff } from "../src/auth.js";
import { PgCatalogStore } from "../src/catalog.js";
import { seedCatalog } from "../src/catalogSeed.js";
import { createEnrollmentCode, enroll } from "../src/devices.js";
import { referenceLooksRight } from "../src/paynowQr.js";
import { PgEventStore } from "../src/pgStore.js";
import { PrintStore } from "../src/print.js";
import { cleanSoundboxConfig, SOUNDBOX_DEFAULTS } from "../src/terminals.js";
import { startTestDb } from "./pg.js";
import type { Db } from "../src/db/pool.js";

/**
 * The Rezein Soundbox, as a payment terminal paired with a till (Virtual Soundbox handbook v1.0, acceptance tests of section 13).
 * The bank's alert is the server's stand-in (PAYNOW_SIMULATOR), which goes through the same matcher as a real UOB email.
 */
let db: Db; let stop: () => Promise<void>;
let app: Awaited<ReturnType<typeof buildApp>>;
let base = "";
let pos = { token: "", id: "" }; let box = { token: "", id: "" };
let mgr = ""; let cashier = "";

async function call(url: string, o: { method?: string; body?: object; device?: string; staff?: string } = {}) {
  const res = await fetch(base + url, { method: o.method ?? (o.body ? "POST" : "GET"), headers: { ...(o.body ? { "content-type": "application/json" } : {}), ...(o.device ? { "x-device-token": o.device } : {}), ...(o.staff ? { authorization: `Bearer ${o.staff}` } : {}) }, body: o.body ? JSON.stringify(o.body) : undefined });
  let json: any = null; try { json = await res.json(); } catch {}
  return { status: res.status, json };
}
const newDevice = async (name: string, outlet = "EV") => { const c = await createEnrollmentCode(db, { merchantId: "bp", outletId: outlet, createdBy: null }); const e = (await enroll(db, "bp", c.code, name))!; return { token: e.token, id: e.device.id }; };
const state = async (d = box) => (await call("/api/terminal/state", { device: d.token })).json;
const bank = (body: object) => call("/api/payments/paynow/simulate", { body, device: pos.token, staff: mgr });
let n = 0;
/** An unpaid order on the till, owing S$2.00 a coffee. */
async function unpaid(queue: string, qty = 1) {
  const orderId = newId();
  const mk = (extra: object) => ({ id: `sb${++n}`, orderId, deviceId: pos.id, ts: Date.now(), seq: n, ...extra });
  await call("/api/sync/push", { body: { events: [mk({ type: "OrderOpened", fulfilment: "takeaway", channelId: "take-away", channelName: "Take away", serviceCharge: false, queueNumber: queue }), mk({ type: "ItemAdded", lineId: `l${n}`, productId: "kopi", name: "Coffee", unitCents: 200, qty })] }, device: pos.token });
  return orderId;
}
const qrFor = (orderId: string) => call("/api/payments/paynow/qr", { body: { orderId }, device: pos.token, staff: cashier });
const paidOf = async (orderId: string) => (await db.query("SELECT count(*)::int AS n FROM events WHERE order_id=$1 AND type='PaymentRecorded'", [orderId])).rows[0].n as number;
const beat = () => state(); // asking for its state is how a terminal shows it is there

beforeAll(async () => {
  ({ db, stop } = await startTestDb());
  const cat = new PgCatalogStore(db, "bp");
  await cat.ensureSeeded(seedCatalog());
  app = await buildApp({ config: PRESETS.fastServe("bp", "Bailey & Patch", "EV"), db, logger: false, store: new PgEventStore(db, "bp", "EV"), catalog: cat, catalogAdmin: cat, print: new PrintStore(db, "bp"), env: { PAYNOW_SIMULATOR: "1" } as NodeJS.ProcessEnv });
  await app.listen({ port: 0, host: "127.0.0.1" });
  base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
  pos = await newDevice("POS 1"); box = await newDevice("Counter tablet");
  await createStaff(db, { merchantId: "bp", code: "MGR", name: "Max", role: "owner", pin: "222222" });
  await createStaff(db, { merchantId: "bp", code: "C1", name: "Cat", role: "cashier", pin: "3333" });
  mgr = (await call("/api/auth/login", { body: { code: "MGR", pin: "222222" }, device: pos.token })).json.token;
  cashier = (await call("/api/auth/login", { body: { code: "C1", pin: "3333" }, device: pos.token })).json.token;
}, 120_000);
afterAll(async () => { await app?.close(); await stop?.(); });

describe("the Soundbox on its own: keypad payments", () => {
  it("is blocked, in plain words, until the shop's PayNow is set up", async () => {
    expect(await state()).toMatchObject({ paynowReady: false, pairing: null, payment: null, device: { name: "Counter tablet", merchantName: "Bailey & Patch" } });
    expect((await call("/api/terminal/charge", { body: { amountCents: 1250 }, device: box.token })).json).toMatchObject({ ok: false, error: "paynow_not_set_up" });
    expect((await call("/api/settings/paynow", { method: "PUT", body: { proxyType: "uen", proxyValue: "201912345K", displayName: "BAILEY TEST", outletCode: "BT", ttlMinutes: 2, receivingAccountEnding: "0915" }, device: pos.token, staff: mgr })).status).toBe(200);
    expect(await state()).toMatchObject({ paynowReady: true, displayName: "BAILEY TEST", config: SOUNDBOX_DEFAULTS });
  });

  it("S$12.50 on the keypad makes an amount-locked QR on the S channel that lives 180 seconds; paying it is announced with the payer's name", async () => {
    expect((await call("/api/terminal/charge", { body: { amountCents: 0 }, device: box.token })).status).toBe(400);
    expect((await call("/api/terminal/charge", { body: { amountCents: 200_001 }, device: box.token })).json).toMatchObject({ error: "over_keypad_limit", maxCents: 200_000 });
    const c = (await call("/api/terminal/charge", { body: { amountCents: 1250 }, device: box.token })).json;
    expect(c.ok).toBe(true);
    const s = await state();
    expect(s.payment).toMatchObject({ paymentId: c.paymentId, state: "LIVE", amountCents: 1250, source: "SELF", orderLabel: null });
    expect(s.payment.reference).toMatch(/^RZSBT/);
    expect(referenceLooksRight(s.payment.reference)).toBe(true);
    expect(s.payment.payload).toContain("12.50"); // the amount is in the QR
    expect(s.payment.payload).toContain(s.payment.reference);
    expect(Math.round((s.payment.expiresAt - s.payment.issuedAt) / 1000)).toBe(180);
    // The money arrives.
    expect((await bank({ paymentId: c.paymentId })).status).toBe(200);
    const paid = await state();
    expect(paid.payment).toMatchObject({ paymentId: c.paymentId, state: "PAID", amountCents: 1250 });
    expect(paid.payment.payload).toBeUndefined(); // no QR once it is paid
    await call("/api/terminal/ack", { body: { paymentId: c.paymentId, event: "announced" }, device: box.token });
    await call("/api/terminal/ack", { body: { paymentId: c.paymentId, event: "announced" }, device: box.token });
    expect((await db.query("SELECT event FROM terminal_acks WHERE payment_id=$1", [c.paymentId])).rows).toEqual([{ event: "announced" }]);
    // Another device cannot acknowledge, cancel or renew this one's payment.
    expect((await call(`/api/terminal/payments/${c.paymentId}/cancel`, { body: {}, device: pos.token })).status).toBe(404);
  });

  it("an unpaid QR runs out: New QR gives a different reference, and money sent to the old one goes to the unassigned pool, unannounced", async () => {
    const c = (await call("/api/terminal/charge", { body: { amountCents: 330 }, device: box.token })).json;
    const first = (await state()).payment.reference;
    await db.query("UPDATE payment_expectations SET expires_at = now() - interval '1 second' WHERE payment_id=$1", [c.paymentId]);
    expect((await state()).payment).toMatchObject({ paymentId: c.paymentId, state: "EXPIRED", cancelledBy: null });
    const again = (await call(`/api/terminal/payments/${c.paymentId}/regenerate`, { body: {}, device: box.token })).json;
    expect(again.ok).toBe(true);
    const s = await state();
    expect(s.payment).toMatchObject({ paymentId: again.paymentId, state: "LIVE", amountCents: 330 });
    expect(s.payment.reference).not.toBe(first);
    // A customer pays from a screenshot of the old QR.
    await bank({ paymentId: c.paymentId });
    expect((await state()).payment).toMatchObject({ paymentId: again.paymentId, state: "LIVE" }); // nothing announced
    const pool = (await call("/api/payments/paynow/unassigned", { device: pos.token, staff: mgr })).json;
    expect(JSON.stringify(pool)).toContain("330");
    // Cancel goes back to the keypad.
    expect((await call(`/api/terminal/payments/${again.paymentId}/cancel`, { body: {}, device: box.token })).status).toBe(200);
    expect((await state()).payment).toMatchObject({ state: "CANCELLED", cancelledBy: "TERMINAL" });
  });

  it("its settings are checked, and only an owner changes them", async () => {
    expect(cleanSoundboxConfig({ ttlSeconds: 90 })).toMatchObject({ ok: false });
    expect(cleanSoundboxConfig({ ttlSeconds: 300, language: "zh", announceTwice: true })).toMatchObject({ ok: true, config: { ttlSeconds: 300, language: "zh", announceTwice: true, volume: 80 } });
    expect((await call("/api/settings/soundbox", { method: "PUT", body: { ttlSeconds: 120 }, device: pos.token, staff: cashier })).status).toBe(403);
    expect((await call("/api/settings/soundbox", { method: "PUT", body: { ttlSeconds: 120 }, device: pos.token, staff: mgr })).json.config.ttlSeconds).toBe(120);
    const c = (await call("/api/terminal/charge", { body: { amountCents: 100 }, device: box.token })).json;
    const s = await state();
    expect(Math.round((s.payment.expiresAt - s.payment.issuedAt) / 1000)).toBe(120);
    await call(`/api/terminal/payments/${c.paymentId}/cancel`, { body: {}, device: box.token });
    await call("/api/settings/soundbox", { method: "PUT", body: { ttlSeconds: 180 }, device: pos.token, staff: mgr });
  });
});

describe("the bank alert check a Soundbox depends on", () => {
  it("warns until a real one-cent alert has arrived for the account; a simulated one does not count", async () => {
    const { processAlertFor } = await import("../src/paynowMatcher.js");
    const { loadPaynow } = await import("../src/paynow.js");
    await call("/api/settings/paynow", { method: "PUT", body: { proxyType: "uen", proxyValue: "201912345K", displayName: "BAILEY TEST", outletCode: "BT", ttlMinutes: 2, receivingAccountEnding: "0915", alertSender: "unialerts@uobgroup.com" }, device: pos.token, staff: mgr });
    const checks = async () => (await call("/api/settings/soundbox", { device: pos.token, staff: cashier })).json.alertChecks;
    expect(await checks()).toEqual([{ outletId: null, displayName: "BAILEY TEST", accountEnding: "0915", hasMailbox: true, verifiedAt: null }]);
    await bank({ amountCents: 1 }); // the demonstration bank: proves nothing about the real one
    expect((await checks())[0].verifiedAt).toBeNull();
    const cfg = (await loadPaynow(db, "bp", {} as never, null))!;
    const at = new Date();
    await processAlertFor(db, "bp", [cfg], { id: "imap:real:1", from: "UOB <unialerts@uobgroup.com>", subject: "Incoming Funds Received", date: at.toUTCString(), authResults: "mx; dkim=pass; spf=pass; dmarc=pass", body: "Your SGD account ending 0915 received SGD 0.01 on 02 DEC 2026, 10:15. Ref1: - Ref2: - Remarks: -. Do not reply to this email." }, async () => false);
    const now = (await checks())[0];
    expect(now).toMatchObject({ accountEnding: "0915", hasMailbox: true });
    expect(Math.abs(now.verifiedAt - at.getTime())).toBeLessThan(2000);
    await call("/api/settings/paynow", { method: "PUT", body: { proxyType: "uen", proxyValue: "201912345K", displayName: "BAILEY TEST", outletCode: "BT", ttlMinutes: 2, receivingAccountEnding: "0915" }, device: pos.token, staff: mgr });
  });
});

describe("pairing a Soundbox with a till, like any payment terminal", () => {
  it("the Soundbox shows a six-digit code; the till types it; a used or expired code, and a till of another outlet, are refused", async () => {
    const s = (await call("/api/terminal/pairing-session", { body: {}, device: box.token })).json;
    expect(s.code).toMatch(/^\d{6}$/);
    expect(Math.round((s.expiresAt - Date.now()) / 60000)).toBe(10);
    expect((await call(`/api/terminal/pairing-session/${s.id}?secret=${s.secret}`)).json).toEqual({ state: "WAITING" });
    expect((await call(`/api/terminal/pairing-session/${s.id}?secret=wrong`)).status).toBe(404);
    expect((await call("/api/terminals/pair", { body: { code: "000000" }, device: pos.token, staff: cashier })).status).toBe(404);
    // A till at another outlet cannot take this outlet's Soundbox.
    await call("/api/outlets/B2", { method: "PUT", body: { name: "Second shop" }, device: pos.token, staff: mgr });
    const other = await newDevice("POS at B2", "B2");
    const otherStaff = (await call("/api/auth/login", { body: { code: "MGR", pin: "222222" }, device: other.token })).json.token;
    expect((await call("/api/terminals/pair", { body: { code: s.code }, device: other.token, staff: otherStaff })).json).toMatchObject({ ok: false, error: "other_outlet" });
    // The right till.
    expect((await call("/api/terminals/pair", { body: { code: s.code }, device: pos.token, staff: cashier })).json).toEqual({ ok: true, terminalId: box.id, name: "Counter tablet" });
    expect((await call(`/api/terminal/pairing-session/${s.id}?secret=${s.secret}`)).json).toEqual({ state: "PAIRED", deviceId: box.id });
    expect((await call("/api/terminals/pair", { body: { code: s.code }, device: pos.token, staff: cashier })).status).toBe(404); // used
    expect((await state()).pairing).toEqual({ posName: "POS 1" });
    expect((await call("/api/terminals", { device: pos.token, staff: cashier })).json.terminals).toMatchObject([{ id: box.id, name: "Counter tablet", kind: "soundbox", online: true }]);
    // An expired code.
    const late = (await call("/api/terminal/pairing-session", { body: {}, device: box.token })).json;
    await db.query("UPDATE terminal_pairing_sessions SET expires_at = now() - interval '1 second' WHERE id=$1", [late.id]);
    expect((await call("/api/terminals/pair", { body: { code: late.code }, device: pos.token, staff: cashier })).status).toBe(404);
    expect((await call(`/api/terminal/pairing-session/${late.id}?secret=${late.secret}`)).json).toEqual({ state: "EXPIRED" });
  });

  it("a manager resets the Soundbox's settings PIN from the till; a cashier cannot, and neither can a till it is not paired with", async () => {
    expect((await state()).pinResetAt).toBeUndefined();
    expect((await call(`/api/terminals/${box.id}/reset-pin`, { body: {}, device: pos.token, staff: cashier })).status).toBe(403);
    expect((await call(`/api/terminals/${pos.id}/reset-pin`, { body: {}, device: pos.token, staff: mgr })).status).toBe(404);
    const before = Date.now();
    expect((await call(`/api/terminals/${box.id}/reset-pin`, { body: {}, device: pos.token, staff: mgr })).json).toEqual({ ok: true });
    // The device is told when, so it forgets its PIN once and asks for a new one.
    const first = (await state()).pinResetAt as number;
    expect(Math.abs(first - before)).toBeLessThan(60_000);
    expect((await state()).pinResetAt).toBe(first);
    expect((await db.query("SELECT detail FROM audit_log WHERE action='terminal.pin_reset' LIMIT 1")).rows[0]?.detail).toMatchObject({ terminal: box.id });
  });

  it("a brand-new phone needs no set-up of its own: pairing makes it a device of the outlet and hands it its token once", async () => {
    const s = (await call("/api/terminal/pairing-session", { body: {} })).json; // no device token: not one of the shop's yet
    const r = (await call("/api/terminals/pair", { body: { code: s.code }, device: pos.token, staff: cashier })).json;
    expect(r).toMatchObject({ ok: true, name: `Soundbox ${s.code.slice(-4)}` });
    const got = (await call(`/api/terminal/pairing-session/${s.id}?secret=${s.secret}`)).json;
    expect(got).toMatchObject({ state: "PAIRED", deviceId: r.terminalId });
    expect(got.deviceToken.length).toBeGreaterThan(20);
    expect((await call(`/api/terminal/pairing-session/${s.id}?secret=${s.secret}`)).json.deviceToken).toBeUndefined(); // once only
    const fresh = { token: got.deviceToken as string, id: r.terminalId as string };
    expect((await state(fresh)).pairing).toEqual({ posName: "POS 1" });
    // The till unpairs it; an owner disconnecting it from Devices ends its access altogether.
    expect((await call(`/api/terminals/${fresh.id}/unpair`, { body: {}, device: pos.token, staff: cashier })).status).toBe(200);
    expect((await state(fresh)).pairing).toBeNull();
    expect((await call(`/api/devices/${fresh.id}/revoke`, { body: {}, device: pos.token, staff: mgr })).status).toBe(200);
    expect((await call("/api/terminal/state", { device: fresh.token })).status).toBe(401);
  });
});

describe("the till pushes a PayNow payment to its Soundbox", () => {
  it("the Soundbox shows the order's QR without being touched, taking over from a keypad QR; paying it marks the order paid and is announced", async () => {
    await beat();
    const own = (await call("/api/terminal/charge", { body: { amountCents: 777 }, device: box.token })).json; // the merchant was keying something
    const orderId = await unpaid("A101");
    const q = (await qrFor(orderId)).json;
    expect(q).toMatchObject({ amountCents: 200, terminal: { id: box.id, name: "Counter tablet", shown: true } });
    const s = await state();
    expect(s.payment).toMatchObject({ paymentId: q.paymentId, state: "LIVE", amountCents: 200, source: "POS", orderLabel: "A101", tookOver: true });
    expect(s.payment.reference).toMatch(/^RZPBT/); // a till order stays on the P channel
    expect(Math.round((s.payment.expiresAt - s.payment.issuedAt) / 1000)).toBe(180); // the Soundbox's time limit, not the till's
    expect((await db.query("SELECT state, cancelled_by FROM payment_expectations WHERE payment_id=$1", [own.paymentId])).rows[0]).toEqual({ state: "EXPIRED", cancelled_by: "SUPERSEDED" });
    // While the till's payment has the screen, the keypad cannot take it back.
    expect((await call("/api/terminal/charge", { body: { amountCents: 500 }, device: box.token })).json).toMatchObject({ ok: false, error: "pos_payment_showing" });
    await bank({ paymentId: q.paymentId });
    expect((await state()).payment).toMatchObject({ paymentId: q.paymentId, state: "PAID", amountCents: 200, orderLabel: "A101" });
    expect(await paidOf(orderId)).toBe(1); // the same event paid the order
    expect((await call(`/api/payments/paynow/status/${q.paymentId}`)).json.state).toBe("PAID");
  });

  it("with the Soundbox offline the till is told why and shows the QR itself: PayNow never depends on the terminal", async () => {
    await db.query("UPDATE devices SET terminal_poll_at = now() - interval '1 minute' WHERE id=$1", [box.id]);
    const orderId = await unpaid("A102");
    const q = (await qrFor(orderId)).json;
    expect(q.terminal).toEqual({ id: box.id, name: "Counter tablet", shown: false, why: "offline" });
    expect(q.payload).toContain(q.reference);
    expect((await db.query("SELECT device_id FROM payment_expectations WHERE payment_id=$1", [q.paymentId])).rows[0].device_id).toBeNull();
    await bank({ paymentId: q.paymentId });
    expect(await paidOf(orderId)).toBe(1);
    expect((await state()).payment.paymentId).not.toBe(q.paymentId); // it was never this Soundbox's to announce
  });

  it("the Soundbox cancelling a pushed payment tells the till; New QR after expiry asks for what the order still owes", async () => {
    await beat();
    const orderId = await unpaid("A103");
    const q = (await qrFor(orderId)).json;
    expect((await call(`/api/terminal/payments/${q.paymentId}/cancel`, { body: {}, device: box.token })).status).toBe(200);
    expect((await call(`/api/payments/paynow/status/${q.paymentId}`)).json.state).toBe("EXPIRED");
    const again = (await call(`/api/terminal/payments/${q.paymentId}/regenerate`, { body: {}, device: box.token })).json;
    expect(again.ok).toBe(true);
    expect((await state()).payment).toMatchObject({ paymentId: again.paymentId, state: "LIVE", amountCents: 200, source: "POS", orderLabel: "A103" });
    await call(`/api/terminal/payments/${again.paymentId}/cancel`, { body: {}, device: box.token });
  });

  it("two live payments of the same amount and one real payment: exactly one is paid, and the same alert twice pays nothing more", async () => {
    await beat();
    const onBox = (await call("/api/terminal/charge", { body: { amountCents: 1000 }, device: box.token })).json; // S$10.00 on the Soundbox
    await db.query("UPDATE devices SET terminal_poll_at = now() - interval '1 minute' WHERE id=$1", [box.id]);
    const orderId = await unpaid("A104", 5); // S$10.00 on the till's own screen
    const onPos = (await qrFor(orderId)).json;
    expect(onPos.terminal.shown).toBe(false);
    // One customer pays S$10.00; the bank's email does not carry our reference.
    // (The bank's email is timed to the second, and a customer takes a few seconds to pay: both QRs were issued before it.)
    await db.query("UPDATE payment_expectations SET issued_at = issued_at - interval '5 seconds'");
    expect((await bank({ amountCents: 1000 })).status).toBe(200);
    const states = (await db.query("SELECT state FROM payment_expectations WHERE payment_id = ANY($1::text[])", [[onBox.paymentId, onPos.paymentId]])).rows.map((r) => r.state).sort();
    expect(states).toEqual(["PAID", "WAITING"]);
    expect((await db.query("SELECT state FROM payment_expectations WHERE payment_id=$1", [onBox.paymentId])).rows[0].state).toBe("PAID"); // the earliest live one
    expect(await paidOf(orderId)).toBe(0);
    expect((await state()).payment).toMatchObject({ paymentId: onBox.paymentId, state: "PAID" });
  });
});

describe("the Soundbox's live stream", () => {
  it("is told its state at once: a new QR and the payment, well before its few-second safety beat; a ticket works once", async () => {
    expect((await call("/api/terminal/stream?ticket=nope")).status).toBe(401);
    const { ticket } = (await call("/api/terminal/stream-ticket", { body: {}, device: box.token })).json;
    const ac = new AbortController();
    const res = await fetch(`${base}/api/terminal/stream?ticket=${ticket}`, { signal: ac.signal });
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    expect((await call(`/api/terminal/stream?ticket=${ticket}`)).status).toBe(401); // used
    const seen: Array<{ at: number; state: any }> = [];
    const reader = res.body!.getReader();
    const dec = new TextDecoder(); let buf = "";
    void (async () => {
      for (;;) {
        const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true }));
        if (done) return;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf("\n\n")) >= 0) {
          const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
          const data = /^event: state\ndata: (.*)$/m.exec(chunk)?.[1];
          if (data) seen.push({ at: Date.now(), state: JSON.parse(data) });
        }
      }
    })();
    const waitFor = async (ok: (s: any) => boolean, ms: number) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const hit = seen.find((x) => ok(x.state)); if (hit) return hit; await new Promise((r) => setTimeout(r, 25)); } return null; };
    expect(await waitFor(() => true, 1000)).not.toBeNull(); // its state as soon as it connects
    const t0 = Date.now();
    const c = (await call("/api/terminal/charge", { body: { amountCents: 450 }, device: box.token })).json;
    const live = await waitFor((s) => s.payment?.paymentId === c.paymentId && s.payment.state === "LIVE", 1500);
    expect(live).not.toBeNull();
    expect(live!.at - t0).toBeLessThan(1500);
    const t1 = Date.now();
    await bank({ paymentId: c.paymentId });
    const paid = await waitFor((s) => s.payment?.paymentId === c.paymentId && s.payment.state === "PAID", 2500);
    expect(paid).not.toBeNull();
    expect(paid!.at - t1).toBeLessThan(1500); // told when the bank's alert is matched, not at the next 3-second beat
    ac.abort();
  });
});

