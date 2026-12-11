import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PRESETS } from "@pos/core";
import { buildApp } from "../src/app.js";
import { createStaff } from "../src/auth.js";
import { PgCatalogStore } from "../src/catalog.js";
import { seedCatalog } from "../src/catalogSeed.js";
import { createEnrollmentCode, enroll } from "../src/devices.js";
import { PgEventStore } from "../src/pgStore.js";
import type { TgUpdate } from "../src/telegram.js";
import { telegramDispatcher } from "../src/telegramRouter.js";
import { emptyCatalog, saveMerchant } from "../src/tenants.js";
import type { Integrations } from "../src/integrations.js";
import { startTestDb } from "./pg.js";
import type { Db } from "../src/db/pool.js";

/**
 * One shared Rezein bot for every merchant, each merchant with its own group (QA E-3, TengSern 10 Nov 2026). Telegram posts everything to
 * the first merchant's address; each update is answered by the merchant it is for.
 */
let db: Db; let stop: () => Promise<void>;
const sent: Array<{ method: string; body: any }> = [];
const fakeFetch = (async (url: string | URL, init?: RequestInit) => {
  const method = String(url).split("/").pop()!;
  sent.push({ method, body: JSON.parse(String(init?.body ?? "{}")) });
  return new Response(JSON.stringify({ ok: true, result: method === "getMe" ? { username: "rezein_bot" } : {} }));
}) as typeof fetch;
const tg = { token: "TOK", webhookSecret: "hook-secret" };
type App = Awaited<ReturnType<typeof buildApp>>;
const apps: Record<string, { app: App; base: string; device: string; mgr: string }> = {};
let ip = 0;
async function call(shop: string, method: string, url: string, o: { body?: object; staff?: string; headers?: Record<string, string> } = {}) {
  const s = apps[shop]!;
  const res = await fetch(s.base + url, { method, headers: { "x-forwarded-for": `198.51.100.${++ip % 250}`, "x-device-token": s.device, ...(o.body ? { "content-type": "application/json" } : {}), ...(o.staff ? { authorization: `Bearer ${o.staff}` } : {}), ...o.headers }, body: o.body ? JSON.stringify(o.body) : undefined });
  let json: any = null; try { json = await res.json(); } catch {}
  return { status: res.status, json };
}
let n = 0;
/** Something said to the shared bot. It always arrives at the first merchant's address. */
async function say(from: number, text: string, chat: { id?: number; type?: string; title?: string } = {}) {
  const start = sent.length;
  await call("bp", "POST", "/api/telegram/webhook", { body: { update_id: ++n, message: { message_id: n, chat: { id: chat.id ?? from, type: chat.type ?? "private", ...(chat.title ? { title: chat.title } : {}) }, from: { id: from, first_name: `U${from}` }, text } }, headers: { "x-telegram-bot-api-secret-token": "hook-secret" } });
  return sent.slice(start).filter((s) => s.method === "sendMessage").map((s) => s.body);
}
async function press(from: number, data: string) {
  const start = sent.length;
  await call("bp", "POST", "/api/telegram/webhook", { body: { update_id: ++n, callback_query: { id: `cb${n}`, from: { id: from }, message: { message_id: 1, chat: { id: from, type: "private" } }, data } }, headers: { "x-telegram-bot-api-secret-token": "hook-secret" } });
  return sent.slice(start).filter((s) => s.method === "sendMessage").map((s) => s.body);
}
const code = async (shop: string, kind: "link" | "group") => (await call(shop, "POST", kind === "link" ? "/api/telegram/link-code" : "/api/telegram/group-code", { body: {}, staff: apps[shop]!.mgr })).json.code as string;
const notify = (shop: string, text: string) => (apps[shop]!.app as unknown as { notifyManagers: (t: string) => Promise<void> }).notifyManagers(text);

beforeAll(async () => {
  ({ db, stop } = await startTestDb());
  expect(await saveMerchant(db, { id: "soi19", name: "Soi19", outletName: "MBER" }, "bp")).toEqual([]);
  for (const [id, name, first] of [["bp", "Bailey & Patch", true], ["soi19", "Soi19", false]] as const) {
    const cat = new PgCatalogStore(db, id);
    await cat.ensureSeeded(first ? seedCatalog() : emptyCatalog());
    // Every merchant has the shared bot; only the first is reached by Telegram, which is set to its address.
    const integrations: Integrations = { publicUrl: first ? "https://demo.example" : "https://demo.example/sgd/soi19", telegram: tg, fetch: fakeFetch };
    const app = await buildApp({ config: PRESETS.fastServe(id, name, first ? "EV" : "MBER"), db, logger: false, store: new PgEventStore(db, id, first ? "EV" : "MBER"), catalog: cat, catalogAdmin: cat, trustProxy: true, integrations });
    await app.listen({ port: 0, host: "127.0.0.1" });
    const c = await createEnrollmentCode(db, { merchantId: id, outletId: first ? "EV" : "MBER", createdBy: null });
    const e = (await enroll(db, id, c.code, "Till"))!;
    await createStaff(db, { merchantId: id, code: "MGR", name: first ? "Bea" : "Somchai", role: "manager", pin: "222222" });
    apps[id] = { app, base: `http://127.0.0.1:${(app.server.address() as { port: number }).port}`, device: e.token, mgr: "" };
    apps[id]!.mgr = (await call(id, "POST", "/api/auth/login", { body: { code: "MGR", pin: "222222" } })).json.token;
  }
  const handlers = new Map([["soi19", (u: TgUpdate) => (apps.soi19!.app as unknown as { telegramHandle: (u: TgUpdate) => Promise<void> }).telegramHandle(u)]]);
  (apps.bp!.app as unknown as { telegramDispatch: unknown }).telegramDispatch = telegramDispatcher(db, { id: "bp", name: "Bailey & Patch" }, handlers, (method, body) => fakeFetch(`https://api.telegram.org/botTOK/${method}`, { method: "POST", body: JSON.stringify(body) }));
}, 120_000);
afterAll(async () => { for (const s of Object.values(apps)) await s.app.close(); await stop?.(); });

describe("one shared bot for every merchant", () => {
  it("a Soi19 manager links with Soi19's code and from then on talks to Soi19, through the one bot address", async () => {
    const said = await say(9001, `/link ${await code("soi19", "link")}`);
    expect(said.map((x) => x.text).join(" ")).toMatch(/Somchai/);
    expect((await db.query("SELECT merchant_id FROM telegram_links WHERE telegram_id=9001")).rows.map((r) => r.merchant_id)).toEqual(["soi19"]);
    expect((await say(9001, "/help"))[0]?.text).toMatch(/^I manage the Soi19 menu/);
  });

  it("each shop's alerts go to its own managers and its own group, named with the shop", async () => {
    await say(9002, `/link ${await code("bp", "link")}`);
    sent.length = 0;
    await notify("soi19", "Printer alert: Kitchen is out of paper");
    expect(sent.filter((s) => s.method === "sendMessage").map((s) => `${s.body.chat_id}:${s.body.text}`)).toEqual(["9001:Soi19: Printer alert: Kitchen is out of paper"]);
    // A group: the bot is added to it, and a Soi19 manager sends Soi19's group code there.
    const linked = await say(9001, `/linkgroup ${await code("soi19", "group")}`, { id: -1001, type: "supergroup", title: "Soi19 MBER staff" });
    expect(linked[0]?.text).toBe("This group now gets Soi19's alerts (printers, kitchen screens, PayNow mailboxes, tables).");
    sent.length = 0;
    await notify("soi19", "PayNow alert mailbox cannot be read");
    expect(sent.filter((s) => s.method === "sendMessage").map((s) => s.body.chat_id).sort()).toEqual([-1001, 9001]);
    // Bailey & Patch's alert reaches neither Soi19's manager nor Soi19's group.
    sent.length = 0;
    await notify("bp", "Printer alert");
    expect(sent.filter((s) => s.method === "sendMessage").map((s) => `${s.body.chat_id}:${s.body.text}`)).toEqual(["9002:Bailey & Patch: Printer alert"]);
    expect((await call("soi19", "GET", "/api/telegram/status", { staff: apps.soi19!.mgr })).json.groups).toEqual([expect.objectContaining({ chatId: "-1001", title: "Soi19 MBER staff" })]);
  });

  it("a group for one outlet hears only that outlet's alerts; the brand's group hears everything", async () => {
    await db.query("INSERT INTO outlets (merchant_id, id, name) VALUES ('soi19','BUGIS','Soi19 Bugis') ON CONFLICT DO NOTHING");
    const made = await call("soi19", "POST", "/api/telegram/group-code", { body: { outletId: "BUGIS" }, staff: apps.soi19!.mgr });
    expect(made.status).toBe(200);
    expect((await call("soi19", "POST", "/api/telegram/group-code", { body: { outletId: "NOWHERE" }, staff: apps.soi19!.mgr })).status).toBe(400);
    const linked = await say(9001, `/linkgroup ${made.json.code}`, { id: -1005, type: "group", title: "Bugis crew" });
    expect(linked[0]?.text).toMatch(/^This group now gets the alerts for Soi19 Bugis \(Soi19\)/);
    const tell = (text: string, outletId?: string) => (apps.soi19!.app as unknown as { notifyManagers: (t: string, all?: boolean, o?: string | null) => Promise<void> }).notifyManagers(text, false, outletId ?? null);
    const heard = () => sent.filter((x) => x.method === "sendMessage").map((x) => x.body.chat_id).sort((a: number, b: number) => a - b);
    sent.length = 0;
    await tell("Low stock at BUGIS", "BUGIS");
    expect(heard()).toEqual([-1005, -1001, 9001]); // its own group, the brand's group, the manager
    sent.length = 0;
    await tell("Low stock at MBER", "MBER");
    expect(heard()).toEqual([-1001, 9001]); // another outlet's alert stays out of the Bugis group
    sent.length = 0;
    await tell("PayNow alert mailbox cannot be read"); // about no one outlet: the brand's group only
    expect(heard()).toEqual([-1001, 9001]);
    const groups = (await call("soi19", "GET", "/api/telegram/status", { staff: apps.soi19!.mgr })).json.groups;
    expect(groups).toEqual([expect.objectContaining({ chatId: "-1001", outletId: null }), expect.objectContaining({ chatId: "-1005", outletId: "BUGIS", outletName: "Soi19 Bugis" })]);
    expect((await call("soi19", "DELETE", "/api/telegram/groups/-1005", { staff: apps.soi19!.mgr })).status).toBe(200);
  });

  it("a group cannot be linked by someone who is not that shop's manager, or with another shop's code", async () => {
    expect((await say(9002, `/linkgroup ${await code("soi19", "group")}`, { id: -1002, type: "group" }))[0]?.text).toMatch(/^Only a manager or the owner of Soi19/);
    expect((await say(9001, "/linkgroup WRONGCODE", { id: -1003, type: "group" }))[0]?.text).toMatch(/^Only a manager or the owner of Bailey & Patch/);
    expect((await db.query("SELECT chat_id FROM telegram_groups WHERE chat_id IN (-1002,-1003)")).rowCount).toBe(0);
    // Anything else said in a group is not answered.
    expect(await say(9001, "/help", { id: -1001, type: "supergroup" })).toEqual([]);
  });

  it("someone linked to two shops chooses which one with /shop; nobody can act on a shop they are not linked to", async () => {
    await say(9001, `/link ${await code("bp", "link")}`);
    const asked = await say(9001, "/shop");
    expect(asked[0]?.text).toBe("Which shop do you want to work on?");
    expect(asked[0]?.reply_markup.inline_keyboard.flat().map((b: any) => b.callback_data).sort()).toEqual(["shop:bp", "shop:soi19"]);
    expect((await press(9001, "shop:soi19"))[0]?.text).toBe("You are now working on Soi19. Send /help to see what you can do.");
    expect((await say(9001, "/help"))[0]?.text).toMatch(/^I manage the Soi19 menu/);
    expect((await press(9001, "shop:bp"))[0]?.text).toMatch(/Bailey & Patch/);
    expect((await say(9001, "/help"))[0]?.text).toMatch(/^I manage the Bailey & Patch menu/);
    // Someone linked only to Bailey & Patch cannot pick Soi19.
    expect((await press(9002, "shop:soi19"))[0]?.text).toBe("You are not linked to that shop.");
    expect((await say(9002, "/help"))[0]?.text).toMatch(/^I manage the Bailey & Patch menu/);
  });

  it("signing in at a Soi19 till by its QR goes to Soi19, whoever's shop the person last chose", async () => {
    const qr = (await call("soi19", "POST", "/api/telegram/till-login")).json;
    expect(qr.url).toMatch(/^https:\/\/t\.me\/rezein_bot\?start=till_/);
    const said = await say(9001, `/start till_${qr.nonce}`);
    expect(said[0]?.text).toMatch(/^✅ Somchai, you are signed in at the till/);
  });
});
