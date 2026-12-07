import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PRESETS } from "@pos/core";
import { buildApp } from "../src/app.js";
import { PgCatalogStore } from "../src/catalog.js";
import { seedCatalog } from "../src/catalogSeed.js";
import { PgEventStore } from "../src/pgStore.js";
import type { RawAlert } from "../src/paynowAlert.js";
import { GmailMailbox, type AlertMailbox } from "../src/paynowMatcher.js";
import { pushedAddress } from "../src/paynowPush.js";
import { startTestDb } from "./pg.js";
import type { Db } from "../src/db/pool.js";

const TOKEN = "a-long-random-word-for-the-test-0123456789";
const TOPIC = "projects/rezein-test/topics/paynow-alerts";
const PASS = "mx.google.com; dkim=pass header.i=@dbs.com; spf=pass smtp.mailfrom=dbs.com; dmarc=pass (p=REJECT) header.from=dbs.com";
const nudge = (emailAddress: string) => ({ message: { data: Buffer.from(JSON.stringify({ emailAddress, historyId: "9876" })).toString("base64"), messageId: "1" }, subscription: "projects/rezein-test/subscriptions/x" });

/** A mailbox that can be watched, and counts how often it is read. */
class WatchedMailbox implements AlertMailbox {
  messages: RawAlert[] = []; reads = 0; watched: string[] = [];
  async fetch() { this.reads++; return [...this.messages]; }
  async watch(topic: string) { this.watched.push(topic); return { address: "Alerts.Shop@gmail.com", expiresAt: Date.now() + 7 * 86_400_000 }; }
}

describe("PayNow alerts the moment they arrive (Gmail push)", () => {
  let db: Db; let stop: () => Promise<void>; let app: Awaited<ReturnType<typeof buildApp>>; let base = ""; let store: PgEventStore;
  const mailbox = new WatchedMailbox();
  const logs: string[] = [];
  const cfg = { proxyType: "uen", proxyValue: "201912345K", displayName: "BAILEY AND PATCH", outletCode: "B1", ttlMinutes: 3, receivingAccountEnding: "1234", alertSender: "ibanking.alert@dbs.com" };
  let ip = 0;
  const call = async (url: string, body?: unknown) => {
    const res = await fetch(base + url, { method: body !== undefined ? "POST" : "GET", headers: { "x-forwarded-for": `203.0.113.${++ip % 250}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
    const text = await res.text(); let json: any = null; try { json = JSON.parse(text); } catch {}
    return { status: res.status, json };
  };
  const paid = async (orderId: string) => (await store.eventsForOrder(orderId)).some((e: any) => e.type === "PaymentRecorded" && e.confirmed);
  const until = async (f: () => Promise<boolean> | boolean, ms = 3000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await f()) return true; await new Promise((r) => setTimeout(r, 25)); } return false; };

  beforeAll(async () => {
    process.env.PAYNOW_PROXY_TYPE = "uen"; process.env.PAYNOW_PROXY_VALUE = "201912345K"; process.env.PAYNOW_NAME = "Bailey and Patch"; process.env.PAYNOW_OUTLET_CODE = "B1"; process.env.GMAIL_PUSH_TOKEN = TOKEN;
    ({ db, stop } = await startTestDb());
    const cat = new PgCatalogStore(db, "bp");
    await cat.ensureSeeded(seedCatalog());
    store = new PgEventStore(db, "bp", "EV");
    await db.query("INSERT INTO merchant_settings (merchant_id, key, value) VALUES ('bp','paynow',$1::jsonb) ON CONFLICT (merchant_id, key) DO UPDATE SET value=EXCLUDED.value", [JSON.stringify(cfg)]);
    // Timed looks are an hour apart here, so anything read within the test was read because of the nudge.
    app = await buildApp({ config: PRESETS.fastServe("bp", "Bailey & Patch", "EV"), db, logger: false, store, catalog: cat, catalogAdmin: cat, trustProxy: true, alertMailbox: mailbox, alertWatchMs: 3_600_000, gmailPushTopic: TOPIC, gmailPushLog: (l) => logs.push(l) });
    await app.listen({ port: 0, host: "127.0.0.1" });
    base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
  }, 120_000);
  afterAll(async () => {
    for (const k of ["PAYNOW_PROXY_TYPE", "PAYNOW_PROXY_VALUE", "PAYNOW_NAME", "PAYNOW_OUTLET_CODE", "GMAIL_PUSH_TOKEN"]) delete process.env[k];
    await app?.close(); await stop?.();
  });

  it("asks the mailbox to tell us of new mail, at the topic", async () => {
    expect(await until(() => mailbox.watched.length > 0)).toBe(true);
    expect(mailbox.watched[0]).toBe(TOPIC);
    expect(logs.join("\n")).toContain("instant alerts are on for Alerts.Shop@gmail.com");
  });

  it("a nudge for our mailbox reads it at once, and the waiting order is paid", async () => {
    const o = await call("/api/shop/orders", { channelId: "take-away", items: [{ productId: "kaya-toast", qty: 2 }], customerPhone: "9123 4567" });
    expect(o.status).toBe(200);
    const q = await call(`/api/shop/orders/${o.json.orderId}/pay`, { method: "paynow", display: "qr" });
    expect(q.status).toBe(200);
    mailbox.messages.push({ id: "m-1", from: "DBS iBanking Alerts <ibanking.alert@dbs.com>", subject: "You've received a transfer", date: new Date(Date.now() + 2000).toUTCString(), authResults: PASS,
      body: `You've received a transfer. Amount: SGD ${(o.json.totalCents / 100).toFixed(2)} From: TAN AH KOW To your account ending 1234. Transaction Ref: TXN000000777` });
    await new Promise((r) => setTimeout(r, 300));
    expect(await paid(o.json.orderId)).toBe(false); // no timed look is due for an hour
    const before = mailbox.reads;
    expect((await call(`/api/paynow/gmail-push?token=${TOKEN}`, nudge("alerts.shop@gmail.com"))).status).toBe(204);
    expect(await until(() => paid(o.json.orderId))).toBe(true);
    expect(mailbox.reads).toBeGreaterThan(before);
  });

  it("a nudge about someone else's mailbox, with a wrong word, or with nonsense in it reads nothing", async () => {
    const before = mailbox.reads;
    expect((await call(`/api/paynow/gmail-push?token=${TOKEN}`, nudge("other@gmail.com"))).status).toBe(204);
    expect((await call(`/api/paynow/gmail-push?token=wrong-word-wrong-word-wrong-word-wrong-00`, nudge("alerts.shop@gmail.com"))).status).toBe(403);
    expect((await call(`/api/paynow/gmail-push`, nudge("alerts.shop@gmail.com"))).status).toBe(403);
    expect((await call(`/api/paynow/gmail-push?token=${TOKEN}`, { message: { data: "not base64 json" } })).status).toBe(204);
    await new Promise((r) => setTimeout(r, 300));
    expect(mailbox.reads).toBe(before);
    expect(pushedAddress({ message: { data: Buffer.from("{}").toString("base64") } })).toBeNull();
  });

  it("Gmail is asked the way its API wants: the topic, inbox only, then whose mailbox it is", async () => {
    const asked: Array<{ url: string; body?: string }> = [];
    const fake = (async (url: string, init?: { body?: unknown }) => {
      asked.push({ url: String(url), body: typeof init?.body === "string" ? init.body : undefined });
      const j = String(url).includes("oauth2") ? { access_token: "t", expires_in: 3600 } : String(url).endsWith("/watch") ? { historyId: "1", expiration: "1900000000000" } : { emailAddress: "shop@gmail.com" };
      return { ok: true, status: 200, json: async () => j } as Response;
    }) as unknown as typeof fetch;
    const w = await new GmailMailbox({ clientId: "c", clientSecret: "s", refreshToken: "r" }, fake).watch(TOPIC);
    expect(w).toEqual({ address: "shop@gmail.com", expiresAt: 1900000000000 });
    expect(JSON.parse(asked.find((a) => a.url.endsWith("/users/me/watch"))!.body!)).toEqual({ topicName: TOPIC, labelIds: ["INBOX"], labelFilterBehavior: "include" });
  });
});

import { EventEmitter } from "node:events";
import { ImapMailbox, type ImapLike, type ImapListener } from "../src/imapMailbox.js";
import { startMailboxListen } from "../src/paynowPush.js";

describe("a mailbox read with a password says when mail arrives (IMAP)", () => {
  /** A pretend mail server connection that can be made to speak, drop, or refuse. */
  class FakeListener extends EventEmitter implements ImapListener {
    static made: FakeListener[] = [];
    static refuse = false;
    opened: string[] = []; out = false;
    constructor() { super(); FakeListener.made.push(this); }
    async connect() { if (FakeListener.refuse) throw new Error("ECONNREFUSED"); }
    async mailboxOpen(path: string) { this.opened.push(path); return {}; }
    async logout() { this.out = true; }
  }
  const cred = { host: "imap.example.com", port: 993, user: "alerts@example.com", pass: "x" };
  const noRead = (() => { throw new Error("not read in this test"); }) as unknown as () => ImapLike;
  const until = async (f: () => boolean, ms = 2000) => { const end = Date.now() + ms; while (Date.now() < end) { if (f()) return true; await new Promise((r) => setTimeout(r, 10)); } return false; };

  it("waits on the inbox, asks for a look each time it grows, and stops when told to", async () => {
    FakeListener.made = []; FakeListener.refuse = false;
    let looks = 0;
    const stop = new ImapMailbox(cred, noRead, () => new FakeListener()).listen!(() => { looks++; });
    expect(await until(() => FakeListener.made[0]?.opened[0] === "INBOX")).toBe(true);
    expect(looks).toBe(0);
    FakeListener.made[0]!.emit("exists", { path: "INBOX", count: 5, prevCount: 4 });
    FakeListener.made[0]!.emit("exists", { path: "INBOX", count: 6, prevCount: 5 });
    expect(looks).toBe(2);
    stop();
    FakeListener.made[0]!.emit("exists", {});
    expect(looks).toBe(2);
    expect(await until(() => FakeListener.made[0]!.out)).toBe(true);
  });

  it("a dropped connection is made again, and a look is asked for then, for what arrived in between", async () => {
    FakeListener.made = []; FakeListener.refuse = false;
    let looks = 0;
    const stop = new ImapMailbox(cred, noRead, () => new FakeListener()).listen!(() => { looks++; }, { retryMs: 20 });
    expect(await until(() => FakeListener.made.length === 1 && FakeListener.made[0]!.opened.length === 1)).toBe(true);
    FakeListener.refuse = true; // the mail server is away for a while
    FakeListener.made[0]!.emit("close");
    expect(await until(() => FakeListener.made.length >= 3)).toBe(true); // it keeps trying
    expect(looks).toBe(0);
    FakeListener.refuse = false;
    expect(await until(() => looks === 1)).toBe(true);
    const live = FakeListener.made.at(-1)!;
    live.emit("exists", {});
    expect(looks).toBe(2);
    FakeListener.made[0]!.emit("exists", {}); // the old connection no longer counts
    expect(looks).toBe(2);
    stop();
    const n = FakeListener.made.length;
    live.emit("close");
    await new Promise((r) => setTimeout(r, 80));
    expect(FakeListener.made.length).toBe(n); // stopped: not made again
  });

  it("a test's stand-in mailbox never reaches out to a real mail server", () => {
    expect(new ImapMailbox(cred, noRead).listen).toBeUndefined();
    expect(typeof new ImapMailbox(cred).listen).toBe("function");
  });

  it("listens to the mailboxes in use, and stops listening to one that is no longer used", async () => {
    const log: string[] = [];
    const box = (name: string): AlertMailbox => ({ fetch: async () => [], listen: (onMail) => { log.push(`${name} on`); void onMail; return () => log.push(`${name} off`); } });
    const a = box("a"), b = box("b"), plain: AlertMailbox = { fetch: async () => [] };
    let inUse = [a, plain];
    let looks = 0;
    const stop = startMailboxListen({ targets: async () => inUse.map((mailbox, i) => ({ key: String(i), mailbox, configs: [] })), onMail: () => { looks++; }, everyMs: 20 });
    expect(await until(() => log.includes("a on"))).toBe(true);
    inUse = [b];
    expect(await until(() => log.includes("a off") && log.includes("b on"))).toBe(true);
    expect(log.filter((x) => x === "a on")).toHaveLength(1); // not opened twice while it stayed in use
    stop();
    expect(log.at(-1)).toBe("b off");
    expect(looks).toBe(0);
  });
});
