import { createHash } from "node:crypto";
import type { Db } from "./db/pool.js";
import type { TgUpdate } from "./telegram.js";

/**
 * One shared Rezein bot for every merchant (QA E-3, TengSern 10 Nov 2026): Telegram sends every message to one address, and this decides
 * which merchant's bot logic answers it. It only picks who answers: each merchant's handler still checks, for every message and every
 * button, that the person is linked to one of ITS staff (telegram.ts), so choosing the wrong merchant here could never act on another
 * merchant's data (Production Contract Addendum 8.1: "group/thread routing is message organisation, not the security boundary").
 *
 *  - a one-time code says whose it is: /link CODE (a person), /linkgroup CODE (a group), /start till_CODE (signing in at a till);
 *  - a group goes to the merchant that linked it;
 *  - a person goes to the merchant they are linked to; linked to several, to the one they chose with /shop (else the latest linked).
 *  - anyone else goes to the server's first merchant, as before.
 */
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

export type Route = { merchantId: string } | { shopChoice: { chatId: number; telegramId: number; pick?: string; callbackId?: string } };

export async function routeTelegramUpdate(db: Db, u: TgUpdate, firstId: string): Promise<Route> {
  const msg = u.message ?? u.callback_query?.message;
  const from = u.message?.from ?? u.callback_query?.from;
  const chat = msg?.chat;
  if (!chat || !from) return { merchantId: firstId };
  const text = (u.message?.text ?? "").trim();
  const word = text.split(/\s+/)[0] ?? "";
  const cmd = word.split("@")[0]!.toLowerCase();
  const arg = text.slice(word.length).trim();
  const byCode = async (code: string, kind: string) =>
    (await db.query("SELECT merchant_id FROM telegram_codes WHERE code_hash=$1 AND kind=$2 AND used_at IS NULL AND expires_at > now()", [sha256(code.toUpperCase().replace(/[^A-Z0-9]/g, "")), kind])).rows[0]?.merchant_id as string | undefined;

  if (chat.type !== "private") {
    if (cmd === "/linkgroup" && arg) { const m = await byCode(arg, "group"); if (m) return { merchantId: m }; }
    const g = (await db.query("SELECT merchant_id FROM telegram_groups WHERE chat_id=$1 ORDER BY created_at DESC LIMIT 1", [chat.id])).rows[0]?.merchant_id as string | undefined;
    return { merchantId: g ?? firstId };
  }
  if (cmd === "/link" && arg) { const m = await byCode(arg, "link"); if (m) return { merchantId: m }; }
  if (cmd === "/start" && /^till_[A-Za-z0-9_-]{16,64}$/.test(arg)) {
    const m = (await db.query("SELECT merchant_id FROM telegram_till_logins WHERE nonce_hash=$1", [sha256(arg.slice(5))])).rows[0]?.merchant_id as string | undefined;
    if (m) return { merchantId: m };
  }
  if (cmd === "/shop") return { shopChoice: { chatId: chat.id, telegramId: from.id } };
  const data = u.callback_query?.data ?? "";
  if (data.startsWith("shop:")) return { shopChoice: { chatId: chat.id, telegramId: from.id, pick: data.slice(5), callbackId: u.callback_query!.id } };
  const linked = await linkedMerchants(db, from.id);
  if (!linked.length) return { merchantId: firstId };
  if (linked.length === 1) return { merchantId: linked[0]!.id };
  const cur = (await db.query("SELECT merchant_id FROM telegram_current WHERE telegram_id=$1", [from.id])).rows[0]?.merchant_id as string | undefined;
  return { merchantId: linked.some((m) => m.id === cur) ? cur! : linked[0]!.id };
}

/** The merchants a Telegram account is linked to (through an active staff login), latest linked first, with their names. */
export async function linkedMerchants(db: Db, telegramId: number): Promise<Array<{ id: string; name: string }>> {
  const r = await db.query(
    `SELECT l.merchant_id AS id, COALESCE(m.name, l.merchant_id) AS name, max(l.created_at) AS at
       FROM telegram_links l JOIN staff s ON s.id=l.staff_id AND s.active LEFT JOIN merchants m ON m.id=l.merchant_id
      WHERE l.telegram_id=$1 GROUP BY l.merchant_id, m.name ORDER BY at DESC`, [telegramId]);
  return r.rows.map((x) => ({ id: x.id as string, name: x.name as string }));
}

/**
 * /shop: which shop this person is talking to. Lists the shops they are linked to as buttons; a button press makes that one current.
 * `firstName` names the server's first merchant, which has no row in the merchants table.
 */
export async function chooseShop(db: Db, c: { chatId: number; telegramId: number; pick?: string; callbackId?: string }, o: { firstId: string; firstName: string; api: (method: string, body: object) => Promise<unknown> }): Promise<void> {
  const shops = (await linkedMerchants(db, c.telegramId)).map((s) => (s.id === o.firstId ? { ...s, name: o.firstName } : s));
  if (c.callbackId) await o.api("answerCallbackQuery", { callback_query_id: c.callbackId });
  if (c.pick) {
    const shop = shops.find((s) => s.id === c.pick);
    if (!shop) { await o.api("sendMessage", { chat_id: c.chatId, text: "You are not linked to that shop." }); return; }
    await db.query("INSERT INTO telegram_current (telegram_id, merchant_id) VALUES ($1,$2) ON CONFLICT (telegram_id) DO UPDATE SET merchant_id=EXCLUDED.merchant_id, updated_at=now()", [c.telegramId, shop.id]);
    await o.api("sendMessage", { chat_id: c.chatId, text: `You are now working on ${shop.name}. Send /help to see what you can do.` });
    return;
  }
  if (shops.length < 2) {
    await o.api("sendMessage", { chat_id: c.chatId, text: shops.length ? `You are linked to one shop only: ${shops[0]!.name}.` : "You are not linked to any shop yet. Ask your manager for a code and send it with /link CODE." });
    return;
  }
  const cur = (await db.query("SELECT merchant_id FROM telegram_current WHERE telegram_id=$1", [c.telegramId])).rows[0]?.merchant_id as string | undefined;
  const now = shops.some((s) => s.id === cur) ? cur : shops[0]!.id;
  await o.api("sendMessage", { chat_id: c.chatId, text: "Which shop do you want to work on?", reply_markup: { inline_keyboard: shops.map((s) => [{ text: `${s.id === now ? "✓ " : ""}${s.name}`, callback_data: `shop:${s.id}` }]) } });
}

/**
 * What the first merchant's webhook calls for each update (index.ts): routes it, answers /shop itself, and hands it to the merchant it
 * is for. False = it is the first merchant's own (or its merchant is not running here), so the first merchant answers it.
 */
export function telegramDispatcher(db: Db, first: { id: string; name: string }, handlers: ReadonlyMap<string, (u: TgUpdate) => Promise<void>>, api: (method: string, body: object) => Promise<unknown>): (u: TgUpdate) => Promise<boolean> {
  return async (u) => {
    const r = await routeTelegramUpdate(db, u, first.id);
    if ("shopChoice" in r) { await chooseShop(db, r.shopChoice, { firstId: first.id, firstName: first.name, api }); return true; }
    if (r.merchantId === first.id) return false;
    const h = handlers.get(r.merchantId);
    if (!h) return false;
    await h(u);
    return true;
  };
}
