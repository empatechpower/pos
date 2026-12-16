import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PRESETS } from "@pos/core";
import { buildApp } from "../src/app.js";
import { createStaff } from "../src/auth.js";
import { PgCatalogStore } from "../src/catalog.js";
import { seedCatalog } from "../src/catalogSeed.js";
import { createEnrollmentCode, enroll } from "../src/devices.js";
import { PgEventStore } from "../src/pgStore.js";
import { MemberStore, couponWorth } from "../src/members.js";
import { startTestDb } from "./pg.js";
import type { Db } from "../src/db/pool.js";

// The loyalty rules a merchant sets for itself (TengSern, 17 Nov 2026): points with a minimum purchase and an expiry, stamp cards tied
// to items and with an expiry, vouchers good for named items only.
const config = PRESETS.fastServe("bp", "Bailey & Patch", "EV");
config.rewards = { ...config.rewards, pointsEnabled: true, earnPointsPerDollar: 1, welcomePoints: 0, welcomeVoucherCents: 0 };
let db: Db;
let stop: () => Promise<void>;
let app: Awaited<ReturnType<typeof buildApp>>;
let base = "";
let till = { token: "", id: "" };
let owner = "";
let ip = 0;
let n = 0;

async function call(url: string, o: { method?: string; body?: unknown; bearer?: string; device?: string } = {}) {
  const res = await fetch(base + url, {
    method: o.method ?? (o.body !== undefined ? "POST" : "GET"),
    headers: { "x-forwarded-for": `198.51.100.${(++ip % 250) + 1}`, ...(o.body !== undefined ? { "content-type": "application/json" } : {}), ...(o.bearer ? { authorization: `Bearer ${o.bearer}` } : {}), ...(o.device ? { "x-device-token": o.device } : {}) },
    body: o.body !== undefined ? JSON.stringify(o.body) : undefined,
  });
  let json: any = null;
  try { json = await res.json(); } catch {}
  return { status: res.status, json };
}
const signIn = async (email: string) => {
  const s = await call("/api/shop/auth/email/start", { body: { email } });
  return (await call("/api/shop/auth/email/verify", { body: { email, code: s.json.devCode } })).json as { token: string; member: { id: string } };
};
const me = async (t: string) => (await call("/api/shop/me", { bearer: t })).json;
const place = (items: Array<{ productId: string; qty: number }>, bearer: string, more: object = {}) => call("/api/shop/orders", { body: { channelId: "take-away", items, customerPhone: "9123 4567", ...more }, bearer });
const pay = (orderId: string, amountCents: number) => { const id = `lp${++n}`; return call("/api/sync/push", { body: { events: [{ id, orderId, deviceId: till.id, ts: Date.now(), seq: 7, type: "PaymentRecorded", paymentId: id, method: "cash", amountCents, confirmed: true }] }, device: till.token }); };
const setRules = (body: object) => call("/api/settings/rewards", { method: "PUT", body, bearer: owner, device: till.token });
const backdate = (sql: string, memberId: string, days: number) => db.query(sql, [memberId, days]);

beforeAll(async () => {
  ({ db, stop } = await startTestDb());
  await db.query("ALTER TABLE points_entries DISABLE TRIGGER points_entries_append_only"); // these tests make entries older, which the shop can never do
  const cat = new PgCatalogStore(db, "bp");
  await cat.ensureSeeded(seedCatalog());
  app = await buildApp({ config, db, logger: false, store: new PgEventStore(db, "bp", "EV"), catalog: cat, catalogAdmin: cat, trustProxy: true });
  await app.listen({ port: 0, host: "127.0.0.1" });
  base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
  const c = await createEnrollmentCode(db, { merchantId: "bp", outletId: "EV", createdBy: null });
  const e = (await enroll(db, "bp", c.code, "Till"))!;
  till = { token: e.token, id: e.device.id };
  await createStaff(db, { merchantId: "bp", code: "OWN", name: "Olive", role: "owner", pin: "555555" });
  await createStaff(db, { merchantId: "bp", code: "CAT", name: "Cat", role: "cashier", pin: "3333" });
  owner = (await call("/api/auth/login", { body: { code: "OWN", pin: "555555" }, device: till.token })).json.token;
}, 120_000);
afterAll(async () => { await app?.close(); await stop?.(); });

describe("the shop's own rewards settings", () => {
  it("the owner saves them and they apply at once; a cashier cannot", async () => {
    const cashier = (await call("/api/auth/login", { body: { code: "CAT", pin: "3333" }, device: till.token })).json.token;
    expect((await call("/api/settings/rewards", { method: "PUT", body: { pointsMinSpendCents: 500 }, bearer: cashier, device: till.token })).status).toBe(403);
    const r = await setRules({ pointsMinSpendCents: 500 });
    expect(r.status).toBe(200);
    expect(r.json.rewards.pointsMinSpendCents).toBe(500);
    expect(config.rewards.pointsMinSpendCents).toBe(500);
    const saved = await db.query("SELECT value FROM merchant_settings WHERE merchant_id='bp' AND key='rewards'");
    expect(saved.rows[0].value.pointsMinSpendCents).toBe(500);
    expect((await db.query("SELECT 1 FROM audit_log WHERE merchant_id='bp' AND action='settings.rewards'")).rowCount).toBe(1);
  });
  it("refuses what makes no sense, and an item that is not on the menu", async () => {
    expect((await setRules({ pointsValidDays: -3 })).status).toBe(400);
    const r = await setRules({ stampCard: { enabled: true, target: 3, rewardCents: 200, productIds: ["no-such-item"] } });
    expect(r.status).toBe(400);
    expect(r.json.error).toBe("unknown_item");
  });
});

describe("points: minimum purchase and expiry", () => {
  it("an order below the minimum purchase earns nothing; one that reaches it earns", async () => {
    await setRules({ pointsMinSpendCents: 500, pointsValidDays: 0 });
    const u = await signIn("pia@example.com");
    const a = await place([{ productId: "kaya-toast", qty: 2 }], u.token); // S$4.00
    await pay(a.json.orderId, 400);
    expect((await me(u.token)).member.pointsBalance).toBe(0);
    const b = await place([{ productId: "kaya-toast", qty: 3 }], u.token); // S$6.00
    await pay(b.json.orderId, 600);
    expect((await me(u.token)).member.pointsBalance).toBe(6);
  });
  it("points not topped up within the days allowed are written off, once, and cannot be spent", async () => {
    await setRules({ pointsMinSpendCents: 0, pointsValidDays: 30 });
    const u = await signIn("quin@example.com");
    const store = new MemberStore(db, "bp", 0, 0, () => config.rewards);
    await store.post(u.member.id, "earn", 40, "q-earn");
    const at = (await me(u.token)).pointsExpireAt;
    expect(Math.round((new Date(at).getTime() - Date.now()) / 86_400_000)).toBe(30);
    expect(await store.expirePoints(u.member.id)).toBe(0); // still good
    await backdate("UPDATE points_entries SET created_at = now() - make_interval(days => $2) WHERE member_id=$1", u.member.id, 31);
    expect(await store.post(u.member.id, "redeem", -10, "q-spend")).toBeNull(); // lapsed points cannot be spent
    expect((await store.byId(u.member.id))!.pointsBalance).toBe(0);
    expect(await store.expirePoints(u.member.id)).toBe(0); // nothing to write off twice
    const h = await store.history(u.member.id);
    expect(h.filter((x) => x.kind === "expire")).toHaveLength(1);
    expect(h.find((x) => x.kind === "expire")!.points).toBe(-40);
  });
  it("earning again keeps the older points alive; with no expiry set nothing lapses", async () => {
    const u = await signIn("rae@example.com");
    const store = new MemberStore(db, "bp", 0, 0, () => config.rewards);
    await store.post(u.member.id, "earn", 40, "r-earn");
    await backdate("UPDATE points_entries SET created_at = now() - make_interval(days => $2) WHERE member_id=$1", u.member.id, 29);
    await store.post(u.member.id, "earn", 5, "r-earn-2");
    await backdate("UPDATE points_entries SET created_at = created_at - make_interval(days => $2) WHERE member_id=$1 AND idempotency_key='r-earn'", u.member.id, 10);
    expect((await store.sweepExpiredPoints()).members).toBe(0);
    expect((await store.byId(u.member.id))!.pointsBalance).toBe(45);
    await setRules({ pointsValidDays: 0 });
    await backdate("UPDATE points_entries SET created_at = now() - make_interval(days => $2) WHERE member_id=$1", u.member.id, 900);
    expect((await store.sweepExpiredPoints()).members).toBe(0);
    expect((await me(u.token)).pointsExpireAt).toBeNull();
  });
  it("the hourly check writes off every member whose points lapsed", async () => {
    await setRules({ pointsValidDays: 30 });
    const store = new MemberStore(db, "bp", 0, 0, () => config.rewards);
    const r = await store.sweepExpiredPoints();
    expect(r.members).toBeGreaterThanOrEqual(1); // rae's, 900 days old
    expect((await store.sweepExpiredPoints()).members).toBe(0);
    await setRules({ pointsValidDays: 0 });
  });
});

describe("stamp cards tied to items, with an expiry", () => {
  it("each named item bought is a stamp; other items are not; a card can fill more than once in one order", async () => {
    expect((await setRules({ stampCard: { enabled: true, target: 3, minPaidCents: 0, rewardTitle: "Free toast", rewardCents: 200, productIds: ["kaya-toast"], categories: [], validDays: 0, rewardForItems: true } })).status).toBe(200);
    const u = await signIn("sol@example.com");
    const cat = (await call("/api/shop/menu?channel=take-away")).json;
    const other = (cat.items ?? cat.menu ?? []).find((x: any) => x.id !== "kaya-toast" && !x.soldOut && !(x.options?.length) && !x.builder)?.id as string | undefined;
    if (other) {
      const o = await place([{ productId: other, qty: 1 }], u.token);
      if (o.status === 200) { await pay(o.json.orderId, o.json.totalCents); expect((await me(u.token)).stamps.count).toBe(0); }
    }
    const a = await place([{ productId: "kaya-toast", qty: 2 }], u.token);
    await pay(a.json.orderId, a.json.totalCents);
    expect((await me(u.token)).stamps).toMatchObject({ count: 2, target: 3, byItem: true });
    const b = await place([{ productId: "kaya-toast", qty: 5 }], u.token); // 2 + 5 = 7: two full cards, one stamp over
    await pay(b.json.orderId, b.json.totalCents);
    const m = await me(u.token);
    expect(m.stamps).toMatchObject({ count: 1, completed: 2 });
    const won = m.coupons.filter((c: any) => c.title === "Free toast");
    expect(won).toHaveLength(2);
    expect(won[0].productIds).toEqual(["kaya-toast"]);
  });
  it("a card left alone longer than allowed starts again from nothing", async () => {
    await setRules({ stampCard: { validDays: 60 } });
    const u = await signIn("tao@example.com");
    const a = await place([{ productId: "kaya-toast", qty: 2 }], u.token);
    await pay(a.json.orderId, a.json.totalCents);
    expect((await me(u.token)).stamps.count).toBe(2);
    expect((await me(u.token)).stamps.expiresAt).toBeTruthy();
    await backdate("UPDATE member_stamps SET last_at = now() - make_interval(days => $2) WHERE member_id=$1", u.member.id, 61);
    expect((await me(u.token)).stamps.count).toBe(0); // shown as empty
    const b = await place([{ productId: "kaya-toast", qty: 1 }], u.token);
    await pay(b.json.orderId, b.json.totalCents);
    const m = await me(u.token);
    expect(m.stamps).toMatchObject({ count: 1, completed: 0 }); // not 3: the old two were gone
    expect(m.coupons.some((c: any) => c.title === "Free toast")).toBe(false);
  });
});

describe("a refunded bill takes back what it gave (contract addendum 6.5)", () => {
  const voidIt = (orderId: string) => call(`/api/orders/${orderId}/void`, { body: { reason: "Customer returned it" }, bearer: owner, device: till.token });
  it("the points it earned and the stamps it gave go; a reward voucher those stamps won goes too if unused", async () => {
    await setRules({ pointsMinSpendCents: 0, pointsValidDays: 0, stampCard: { enabled: true, target: 3, validDays: 0 } });
    const u = await signIn("uma@example.com");
    const a = await place([{ productId: "kaya-toast", qty: 2 }], u.token);
    await pay(a.json.orderId, a.json.totalCents);
    const b = await place([{ productId: "kaya-toast", qty: 2 }], u.token); // 2 + 2 = 4: one full card, one stamp over
    await pay(b.json.orderId, b.json.totalCents);
    let m = await me(u.token);
    expect(m.stamps).toMatchObject({ count: 1, completed: 1 });
    expect(m.coupons.filter((c: any) => c.title === "Free toast")).toHaveLength(1);
    const before = m.member.pointsBalance;
    expect(before).toBeGreaterThan(0);

    expect((await voidIt(b.json.orderId)).status).toBe(200);
    m = await me(u.token);
    expect(m.stamps).toMatchObject({ count: 2, completed: 0 }); // back to where the first bill left it
    expect(m.coupons.filter((c: any) => c.title === "Free toast")).toHaveLength(0);
    expect(m.member.pointsBalance).toBe(before - Math.floor(b.json.totalCents / 100));

    // Once only: nothing more comes off when the same bill is looked at again.
    await app.inject({ method: "GET", url: "/api/health" });
    expect((await voidIt(b.json.orderId)).status).toBe(409);
    expect((await me(u.token)).stamps).toMatchObject({ count: 2, completed: 0 });
  });
  it("a reward already used stays used: the card just empties", async () => {
    const u = await signIn("vik@example.com");
    const a = await place([{ productId: "kaya-toast", qty: 3 }], u.token); // fills the card
    await pay(a.json.orderId, a.json.totalCents);
    expect((await me(u.token)).stamps).toMatchObject({ count: 0, completed: 1 });
    await db.query("UPDATE member_coupons SET used_order_id='some-other-order' WHERE member_id=$1 AND source_key LIKE 'stamp:%'", [u.member.id]);
    expect((await voidIt(a.json.orderId)).status).toBe(200);
    expect((await me(u.token)).stamps).toMatchObject({ count: 0, completed: 1 });
  });
});

describe("a voucher good for named items only", () => {
  it("is worth what those items cost on the bill, and nothing when none is on it", () => {
    const v = { amountCents: 500, productIds: ["latte"], categories: ["Cake"] };
    expect(couponWorth(v, [{ productId: "latte", category: "Coffee", cents: 450 }, { productId: "toast", category: "Food", cents: 900 }])).toEqual({ amountCents: 450, limited: true });
    expect(couponWorth(v, [{ productId: "slice", category: "Cake", cents: 700 }, { productId: "latte", category: "Coffee", cents: 450 }])).toEqual({ amountCents: 500, limited: true });
    expect(couponWorth(v, [{ productId: "toast", category: "Food", cents: 900 }])).toEqual({ amountCents: 0, limited: true });
    expect(couponWorth({ amountCents: 500, productIds: [], categories: [] }, [{ productId: "toast", cents: 100 }])).toEqual({ amountCents: 500, limited: false });
  });
  it("online: it comes off its items only, and is refused on an order without them", async () => {
    const u = await signIn("uma@example.com");
    const store = new MemberStore(db, "bp", 0, 0);
    await store.grantCoupon(u.member.id, "toast-only", { title: "S$5 off toast", amountCents: 500, minSpendCents: 0, productIds: ["kaya-toast"] });
    const id = (await me(u.token)).coupons.find((c: any) => c.title === "S$5 off toast").id;
    const one = await place([{ productId: "kaya-toast", qty: 1 }], u.token, { couponId: id }); // toast is S$2.00: the voucher takes off S$2.00, not S$5.00
    expect(one.status).toBe(200);
    expect(one.json.couponDiscountCents).toBe(200);
    const v = await signIn("vic@example.com");
    await store.grantCoupon(v.member.id, "cake-only", { title: "S$5 off cake", amountCents: 500, minSpendCents: 0, categories: ["No Such Category"] });
    const vid = (await me(v.token)).coupons.find((c: any) => c.title === "S$5 off cake").id;
    const none = await place([{ productId: "kaya-toast", qty: 3 }], v.token, { couponId: vid });
    expect(none.status).toBe(400);
    expect(none.json.error).toBe("coupon_not_for_these_items");
    expect((await me(v.token)).coupons.some((c: any) => c.id === vid)).toBe(true); // still theirs
  });
});

describe("staff give a member a voucher by hand", () => {
  const staff = (url: string, o: { method?: string; body?: unknown; as?: string } = {}) => call(url, { ...o, bearer: o.as ?? owner, device: till.token });
  it("an owner gives one for a named item; the member sees it and it works on that item only; a cashier cannot give", async () => {
    const u = await signIn("wes@example.com");
    const cashier = (await call("/api/auth/login", { body: { code: "CAT", pin: "3333" }, device: till.token })).json.token;
    const body = { title: "Sorry about the wait", amountCents: 300, validDays: 30, productIds: ["kaya-toast"], note: "Long wait on Friday", idempotencyKey: "gv-1" };
    expect((await staff(`/api/members/${u.member.id}/vouchers`, { body, as: cashier })).status).toBe(403);
    expect((await staff(`/api/members/${u.member.id}/vouchers`, { body: { ...body, note: "" } })).status).toBe(400);
    expect((await staff(`/api/members/${u.member.id}/vouchers`, { body: { ...body, productIds: ["nope"] } })).json.error).toBe("unknown_item");
    const made = await staff(`/api/members/${u.member.id}/vouchers`, { body });
    expect(made.status).toBe(200);
    expect((await staff(`/api/members/${u.member.id}/vouchers`, { body })).json.replayed).toBe(true); // the same press twice is one voucher
    const mine = (await me(u.token)).coupons.filter((c: any) => c.title === "Sorry about the wait");
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ amountCents: 300, productIds: ["kaya-toast"] });
    expect(Math.round((new Date(mine[0].expiresAt).getTime() - Date.now()) / 86_400_000)).toBe(30);
    expect((await db.query("SELECT 1 FROM audit_log WHERE merchant_id='bp' AND action='member.voucher'")).rowCount).toBe(1);
    const o = await place([{ productId: "kaya-toast", qty: 1 }, { productId: "kopi", qty: 2 }], u.token, { couponId: mine[0].id });
    expect(o.status).toBe(200);
    expect(o.json.couponDiscountCents).toBe(200); // the toast's S$2.00, not S$3.00
  });
  it("an unused voucher can be taken back; a used one cannot", async () => {
    const u = await signIn("xan@example.com");
    const made = await staff(`/api/members/${u.member.id}/vouchers`, { body: { amountCents: 100, note: "Prize", idempotencyKey: "gv-2" } });
    const v = made.json.vouchers[0];
    expect(v.title).toBe("Voucher S$1.00 off");
    expect((await staff(`/api/members/${u.member.id}/vouchers/${v.id}`, { method: "DELETE" })).status).toBe(200);
    expect((await me(u.token)).coupons).toHaveLength(0);
    const again = (await staff(`/api/members/${u.member.id}/vouchers`, { body: { amountCents: 100, note: "Prize", idempotencyKey: "gv-3" } })).json.vouchers[0];
    expect((await place([{ productId: "kaya-toast", qty: 1 }], u.token, { couponId: again.id })).status).toBe(200);
    expect((await staff(`/api/members/${u.member.id}/vouchers/${again.id}`, { method: "DELETE" })).status).toBe(404);
  });
  it("a cashier spends a member's voucher at the till: once, for one order; a payment given up hands it back", async () => {
    const u = await signIn("yui@example.com");
    const made = await staff(`/api/members/${u.member.id}/vouchers`, { body: { title: "Event S$5", amountCents: 500, minSpendCents: 1000, note: "Event", idempotencyKey: "gv-4" } });
    const v = made.json.vouchers.find((x: any) => x.title === "Event S$5");
    const listed = async () => (await staff(`/api/members/${u.member.id}/summary`)).json.vouchers.filter((x: any) => x.id === v.id);
    expect(await listed()).toMatchObject([{ amountCents: 500, minSpendCents: 1000 }]); // the till sees it on the member
    const use = (orderId: string, itemsCents = 2000) => staff(`/api/members/${u.member.id}/vouchers/${v.id}/use`, { body: { orderId, itemsCents } });
    expect((await use("till-o1", 900)).json.error).toBe("below_minimum");
    expect((await use("till-o1")).json).toMatchObject({ ok: true, replayed: false, amountCents: 500 });
    expect((await use("till-o1")).json.replayed).toBe(true); // pressing Done again is the same use
    expect((await use("till-o2")).json.error).toBe("voucher_not_available"); // never on two orders
    expect(await listed()).toHaveLength(0);
    expect((await staff(`/api/members/${u.member.id}/vouchers/${v.id}/release`, { body: { orderId: "till-o2" } })).status).toBe(200); // another order's name frees nothing
    expect(await listed()).toHaveLength(0);
    expect((await staff(`/api/members/${u.member.id}/vouchers/${v.id}/release`, { body: { orderId: "till-o1" } })).status).toBe(200);
    expect(await listed()).toHaveLength(1); // back with the member
    expect((await use("till-o2")).json.ok).toBe(true);
  });
});

describe("the platform's switch for a shop's rewards, while the server runs", () => {
  it("off: nothing earns and the rules cannot be changed; on again: the owner's saved rules are back", async () => {
    const sw = (app as unknown as { setRewardsAllowed: (on: boolean) => Promise<void> }).setRewardsAllowed;
    await setRules({ pointsMinSpendCents: 700 });
    await sw(false);
    expect(config.rewards.pointsEnabled).toBe(false);
    expect(config.rewards.stampCard.enabled).toBe(false);
    expect((await setRules({ pointsMinSpendCents: 0 })).status).toBe(409);
    expect((await call("/api/settings/rewards", { bearer: owner, device: till.token })).json.allowed).toBe(false);
    await sw(true);
    expect(config.rewards).toMatchObject({ pointsEnabled: true, pointsMinSpendCents: 700 });
    expect((await setRules({ pointsMinSpendCents: 0 })).status).toBe(200);
  });
});
