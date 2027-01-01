import { timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { Db } from "./db/pool.js";
import { QUEUE_DAY_ZONE, VOICE_MAX_BYTES, VOICE_MAX_SECONDS, WATCH_PREFIX, takesMore, type MerchantQueue, type QueueEntry } from "./merchantQueue.js";

/**
 * The Telegram side of the merchant queue (Developer Brief v1, sections 6.2, 7 and 11): the bot service.
 *
 * It is deliberately dumb. It takes a message from Telegram, asks the queue whether the sender is on the allowlist, writes the request
 * into the queue and says "Received" at once. It holds no AI, decides nothing about what a request means, and never speaks to the agent:
 * it knows the queue only through the queue's API, with the bot's token, exactly as any other bot service would.
 * Nothing is kept in memory between messages, so a restart loses nothing: Telegram sends again whatever was not answered, the queue
 * refuses to make the same request twice, and what the bot has already said is on record (mq_bot_messages).
 *
 * Phase 1 uses a bot of its own (QUEUE_TELEGRAM_BOT_TOKEN), separate from the shops' shared Rezein bot.
 */

interface TgUser { id: number; is_bot?: boolean; first_name?: string; username?: string }
interface TgMessage { message_id: number; chat: { id: number; type: string }; from?: TgUser; text?: string; reply_to_message?: { message_id: number }; voice?: { file_id: string; duration: number; mime_type?: string; file_size?: number } }
export interface QueueTgUpdate { update_id: number; message?: TgMessage; edited_message?: TgMessage; callback_query?: { id: string; from: TgUser; message?: TgMessage; data?: string } }
/** One call to Telegram's bot API. Rejects when Telegram cannot be reached; resolves with Telegram's own answer otherwise. */
export type TgCall = (method: string, body: object) => Promise<{ ok?: boolean; result?: { message_id?: number; file_path?: string } | boolean; description?: string }>;
/** Fetches a voice note's recording from Telegram by its file id. Null when Telegram has none, or it is larger than is taken. */
export type VoiceFetch = (fileId: string) => Promise<Buffer | null>;
/** One call to the queue's API with the bot's token. */
export type QueueCall = (method: "GET" | "POST", path: string, body?: object) => Promise<{ status: number; json: any }>;

/** The kinds of message a person can send that carry no text of their own. */
const SENT_WITHOUT_TEXT = ["photo", "voice", "audio", "video", "video_note", "document", "sticker", "animation", "contact", "location", "venue", "poll", "dice"];

// The brief's wordings (11.3), as shortened by the Message Style Addendum (TengSern, 25 Dec 2026): the merchant's message is never
// quoted back, the answer comes first, and each step is one short message. Every one names the request by its reference (R1225023).
/** What a request is called in front of the merchant: its reference; for a request from before the addendum, its old number. */
export const refOf = (e: { reference?: string | null; request_id: string }): string => e.reference || e.request_id;
export const T0 = 'Hello, this is the Rezein Assistant. Tell me what you need in plain words — for example "What were my total sales yesterday?" or "Change Iced Lemon Tea to $3.50". For changes, I will always show you a summary and wait for your confirmation before anything is changed.';
export const T1 = (ref: string) => `✅ ${ref} received — working on it, reply coming here.`;
export const T6 = "Sorry, this assistant is only available to registered Rezein merchants. Please contact Rezein support if you believe this is a mistake.";
export const HELP = 'I can answer questions about your shop and make changes for you. Just write what you need, for example "How many items are sold out right now?" or "Mark Chicken Rice sold out". For a change I show you a summary first and wait for you to confirm. Send /status to see your requests of the last 24 hours.';
export const LIMIT = (n: number) => `You have reached the limit of ${n} requests in an hour, so this one was not taken. Please try again later.`;
export const TEXT_ONLY = "I can only read text messages for now. Please type what you need.";
export const TEXT_OR_VOICE = "I can only take text and voice notes for now. Please type or say what you need.";
export const VOICE_TOO_LONG = `Please keep a voice note under ${VOICE_MAX_SECONDS / 60} minutes, or type what you need.`;
export const VOICE_NOT_TAKEN = "I could not take that voice note. Please send it again, or type what you need.";
export const UNREADABLE = "I could not take that message. Please send it again as a shorter text.";
/**
 * How long after the agent's question a plain message (one that is not a Reply to it) is still taken as its answer. The brief has the
 * answer come "in that thread" (7.3), which is a Reply; a plain message straight after the one question is the same thing to a person
 * on a phone. Later than this, or with more than one fresh question, a plain message is a new request: nothing ever blocks the chat.
 */
export const ANSWER_WINDOW_MS = 30 * 60_000;
/** Sent once, when the agent has picked a request up, so the merchant sees it moving while the answer is prepared (TengSern, 24 Dec 2026). */
export const PREPARING = (ref: string) => `${ref} — preparing your answer…`;
/** How long the bot keeps showing "typing…" for a request with no answer yet, and keeps the right to say PREPARING for one. */
const SHOWN_WAITING_MS = 10 * 60_000;
/**
 * The high-risk alert for the admin channel (brief v1.3, 13.9): the request, the merchant, the full request text, the triggers and where
 * the request stands. It highlights only; nothing is held back because of it. Never sent to the chat of the merchant as such.
 */
export const ALERT = (e: QueueEntry & { merchant_name?: string }) => [
  `High-risk request ${refOf(e)}${e.reference ? ` (${e.request_id})` : ""}`,
  `Merchant: ${e.merchant_name ? `${e.merchant_name} (${e.merchant_id})` : e.merchant_id}`,
  `Request: "${e.message_text}"${e.heard ? ` (heard: "${e.heard}")` : ""}`,
  ...e.followups.map((f) => `Then: "${f.text}"`),
  ...(e.category ? [`Category: ${e.category}`] : []),
  `Why flagged: ${(e.risk_reasons ?? []).join("; ")}`,
  `Status now: ${e.status}${e.type === "change_request" ? `, ${e.phase} pass` : ""}`,
  "This alert only highlights. The request is not held.",
].join("\n").slice(0, 3900);
/** The admin channel's chat, from QUEUE_ADMIN_CHAT_ID (a group's number is negative). Null: no alert is sent, and flagged requests wait for it. */
export const preparingLineOn = (env: NodeJS.ProcessEnv): boolean => (env.QUEUE_PREPARING_LINE ?? "").trim().toLowerCase() === "on";
export const adminChat = (env: NodeJS.ProcessEnv): number | null => { const n = Number((env.QUEUE_ADMIN_CHAT_ID ?? "").trim() || NaN); return Number.isSafeInteger(n) && n !== 0 ? n : null; };
export const T4 = (ref: string) => `${ref} cancelled — nothing was changed.`;
// "Expired" read as a roll-back to TengSern (25 Dec 2026): nothing had been changed, the summary was simply not confirmed in time.
export const T5 = (ref: string) => `${ref} was not confirmed in time — nothing was changed. Send it again if you still want it.`;
export const T7 = (ref: string, question: string) => `${ref} — ${question.trim()}`;

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const stop = (s: string) => (/[.!?…]$/.test(s.trim()) ? s.trim() : `${s.trim()}.`);
/**
 * T2: the summary the merchant confirms, on one line after the reference. Everything in it is the agent's proposal as the queue holds
 * it; the bot adds nothing of its own. D8 stays: if the summary does not itself show a value before and after, that change is listed
 * under it, so "from what, to what" is always there, and the impact and the time left to confirm share one last short line.
 */
export function proposalText(e: QueueEntry, now: Date): string {
  const p = e.proposal!;
  const minutes = Math.max(1, Math.round((new Date(e.confirmation_expires_at!).getTime() - now.getTime()) / 60_000));
  const missing = p.changes.filter((c) => !(p.summary.includes(c.current_value) && p.summary.includes(c.new_value)));
  return [
    `<b>${esc(refOf(e))}</b> — ${esc(p.summary.trim())}`,
    ...missing.map((c) => `${esc(c.field)}: ${esc(c.current_value || "(empty)")} → ${esc(c.new_value || "(empty)")}`),
    `${esc(stop(p.impact))} Confirm within ${minutes} min.`,
  ].join("\n");
}
/** T3 (a change, done and checked) or the answer to a question: the agent's own words, with the request's reference in front. */
export function doneText(e: QueueEntry): string {
  const words = (e.result?.text ?? "").trim();
  if (e.type !== "change_request") return `${refOf(e)} — ${words}`;
  const said = words.replace(/^done\s*[—–:.,-]*\s*/i, "");
  return `✅ ${refOf(e)} done — ${stop(said.charAt(0).toUpperCase() + said.slice(1))}`;
}
/**
 * A failure that is ours and not the merchant's: the queue gave up after its tries (15.5), the agent marked it so ("our_side": the
 * shop could not be reached, a tool broke), or it failed with no reason at all. Its details are not for the merchant.
 */
export const ourSide = (e: QueueEntry): boolean => e.status === "failed" && (e.result?.error === "attempts_exhausted" || e.result?.error === "our_side" || !e.result?.text?.trim());
/** What TengSern and CJ are told of such a failure in the admin channel (15.5: "for TengSern/CJ to review"; 17: "surface it to TengSern/CJ"). */
export const FAULT = (e: QueueEntry, merchantName?: string) => [
  `Problem on our side: ${refOf(e)}${e.reference ? ` (${e.request_id})` : ""}`,
  `Merchant: ${merchantName ? `${merchantName} (${e.merchant_id})` : e.merchant_id}`,
  `Request: "${e.message_text}"${e.heard ? ` (heard: "${e.heard}")` : ""}`,
  `Why: ${e.result?.text?.trim() || "no reason given"}${e.result?.error ? ` [${e.result.error}]` : ""}`,
  `Failed in the ${e.phase} pass${e.type === "change_request" && e.phase === "execute" ? ": the change may be partly made, please check the shop" : ""}, after ${e.attempts} attempt${e.attempts === 1 ? "" : "s"}.`,
  "The merchant was told it is a problem on our side.",
].join("\n").slice(0, 3900);
/**
 * How long a request may wait to be picked up before TengSern and CJ are told (brief 17: a stuck request must be visible to them).
 * The agent claims within seconds while its machine is awake, and otherwise at its next wake; longer than that means its machine is down or not waking.
 */
/** Minutes from the environment (1 to 720), else the default: these two waits follow how often the agent wakes, which is set in Muse, not here. */
const minutesFrom = (name: string, byDefault: number): number => { const n = Number(process.env[name]); return (Number.isInteger(n) && n >= 1 && n <= 720 ? n : byDefault) * 60_000; };
/** A request is picked up within seconds once the agent's machine is awake or woken; minutes of nothing means the wake did not reach it. QUEUE_WAIT_ALERT_MINUTES changes it. */
export const WAIT_ALERT_MS = minutesFrom("QUEUE_WAIT_ALERT_MINUTES", 3);
const clockOf = (at: Date) => new Intl.DateTimeFormat("en-GB", { timeZone: QUEUE_DAY_ZONE, hour: "2-digit", minute: "2-digit", hour12: false }).format(at);
export const WAITING = (r: { request_id: string; reference?: string | null; merchant_id: string; merchant_name?: string; phase: string; queued_at: Date }, now: Date) => [
  `Not picked up for ${Math.floor((now.getTime() - r.queued_at.getTime()) / 60_000)} min: ${refOf(r)}${r.reference ? ` (${r.request_id})` : ""}`,
  `Merchant: ${r.merchant_name ? `${r.merchant_name} (${r.merchant_id})` : r.merchant_id}`,
  `Waiting since ${clockOf(r.queued_at)} (Singapore) ${r.phase === "execute" ? "for the confirmed change to be made" : "for its answer"}.`,
  "The agent has not claimed it. Please check that Muse is up. Nothing is lost: it is worked as soon as the agent wakes.",
].join("\n");
export const PICKED_UP = (r: { request_id: string; reference?: string | null }) => `Picked up now: ${refOf(r)}${r.reference ? ` (${r.request_id})` : ""}.`;
/**
 * The watcher's heartbeat (TengSern, 27 Dec 2026): the agent's watcher asks for the queue's number every 10 seconds, so each ask is a
 * check-in. No check-in for this long means its machine is down or being replaced, and TengSern and CJ are told at once, whether or
 * not a request is waiting.
 */
/** QUEUE_WATCHER_SILENT_MINUTES changes it, for a watcher that is not expected to ask all the time. */
export const WATCHER_SILENT_MS = minutesFrom("QUEUE_WATCHER_SILENT_MINUTES", 2);
const minutes = (ms: number) => Math.max(1, Math.round(ms / 60_000));
export const WATCHER_SILENT = (last: Date, now: Date, waiting: number) => [
  `Muse watcher: no check-in for ${minutes(now.getTime() - last.getTime())} min (last at ${clockOf(last)} Singapore).`,
  `Requests are not picked up until it is back. Nothing is lost. Waiting now: ${waiting}.`,
].join("\n");
export const WATCHER_BACK = (last: Date, back: Date) => `Muse watcher is back: checked in at ${clockOf(back)} Singapore, after ${minutes(back.getTime() - last.getTime())} min of silence.`;
/**
 * T8. The agent's plain reason is passed on as it is. When the queue itself gave up (the agent never finished), or the agent marks
 * the failure as ours (error "our_side"), it is a problem on our side and is said so in the addendum's own words. "Nothing was changed" is said only where that is certain: a change that had not been confirmed yet.
 */
export function failedText(e: QueueEntry): string {
  const untouched = e.type === "change_request" && e.phase === "prepare" ? " Nothing was changed." : "";
  if (ourSide(e)) return `Sorry — ${refOf(e)} hit a problem on our side.${e.phase === "prepare" ? " Nothing was changed." : ""} We're looking at it.`;
  return `${refOf(e)} — ${stop(e.result!.text)}${untouched}`;
}

const STATE: Record<QueueEntry["status"], string> = {
  queued: "being worked on", processing: "being worked on", needs_info: "waiting for your answer", awaiting_confirmation: "waiting for your confirmation",
  done: "done", delivered: "done", cancelled: "cancelled", expired: "confirmation expired", failed: "could not be completed",
};

export function createQueueBot(d: { api: QueueCall; send: TgCall; db: Db; ratePerHour: number; now: () => Date; /** Where high-risk alerts go (brief v1.3, 13.9). */ adminChat?: number | null; /** Given, voice notes are taken (TengSern, 24 Dec 2026); not given, the bot reads text only. */ voice?: VoiceFetch }) {
  /** Says something on Telegram; throws when Telegram did not take it, so that whoever asked can try again. Returns the message's number. */
  async function say(chatId: number, text: string, replyTo?: number, more: object = {}): Promise<number> {
    const r = await d.send("sendMessage", { chat_id: chatId, text, ...(replyTo ? { reply_parameters: { message_id: replyTo, allow_sending_without_reply: true } } : {}), link_preview_options: { is_disabled: true }, ...more });
    const id = typeof r.result === "object" ? r.result?.message_id : undefined;
    if (!r.ok || !id) throw new Error(`Telegram did not take the message: ${r.description ?? "no answer"}`);
    return id;
  }
  /** Things that only tidy up (a button's little notice, taking buttons off an old message): tried once, never worth failing over. */
  const quietly = (method: string, body: object) => d.send(method, body).then(() => undefined, () => undefined);
  /** Has the bot already sent this for the request? */
  const sent = async (requestId: string, kind: string, seq = 0) => !!(await d.db.query("SELECT 1 FROM mq_bot_messages WHERE request_id=$1 AND kind=$2 AND seq=$3", [requestId, kind, seq])).rows[0];
  const record = (requestId: string, kind: string, seq: number, chatId: number, messageId: number) =>
    d.db.query("INSERT INTO mq_bot_messages (request_id, kind, seq, telegram_chat_id, telegram_message_id) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING", [requestId, kind, seq, chatId, messageId]);

  /** The acknowledgement (T1), once per request, as a reply to the merchant's own message. */
  async function acknowledge(e: QueueEntry): Promise<void> {
    if (await sent(e.request_id, "ack")) return;
    const id = await say(e.telegram_chat_id, T1(refOf(e)), e.telegram_message_id);
    await record(e.request_id, "ack", 0, e.telegram_chat_id, id);
  }

  /** Takes the Confirm / Cancel buttons off the proposals already sent for a request, so that only the current one can be pressed. */
  async function closeButtons(requestId: string, beforeSeq: number): Promise<void> {
    const rows = (await d.db.query("SELECT telegram_chat_id, telegram_message_id FROM mq_bot_messages WHERE request_id=$1 AND kind='awaiting_confirmation' AND seq < $2 AND NOT buttons_off", [requestId, beforeSeq])).rows;
    for (const r of rows) {
      await quietly("editMessageReplyMarkup", { chat_id: Number(r.telegram_chat_id), message_id: Number(r.telegram_message_id), reply_markup: { inline_keyboard: [] } });
      await d.db.query("UPDATE mq_bot_messages SET buttons_off=true WHERE request_id=$1 AND kind='awaiting_confirmation' AND telegram_message_id=$2", [requestId, r.telegram_message_id]);
    }
  }

  /**
   * Tell the merchant what the queue now holds for one request: the proposal to confirm, the agent's question, the result, or that it
   * was cancelled, expired or could not be done. Sent as a reply to the merchant's own message, then reported to the queue as sent.
   * What was already sent (before a restart, say) is not sent again, only reported.
   */
  async function deliver(e: QueueEntry): Promise<void> {
    const seq = e.notify_seq;
    if (!(await sent(e.request_id, e.status, seq))) {
      const text = e.status === "awaiting_confirmation" ? proposalText(e, d.now()) : e.status === "needs_info" ? T7(refOf(e), e.result?.text ?? "")
        : e.status === "done" ? doneText(e) : e.status === "failed" ? failedText(e) : e.status === "cancelled" ? T4(refOf(e)) : e.status === "expired" ? T5(refOf(e)) : null;
      if (text === null) {
        // It has already moved on (the merchant answered or confirmed before this look): there is nothing to say for this state, and
        // whatever comes next has a number of its own. Recorded as dealt with, so it is not looked at again.
        await d.api("POST", `/queue/requests/${e.request_id}/delivered`, { seq });
        return;
      }
      const buttons = e.status === "awaiting_confirmation"
        ? { parse_mode: "HTML", reply_markup: { inline_keyboard: [[{ text: "Confirm", callback_data: `mq:c:${e.request_id}:${seq}` }, { text: "Cancel", callback_data: `mq:x:${e.request_id}:${seq}` }]] } }
        : {};
      await closeButtons(e.request_id, seq);
      if (ourSide(e) && d.adminChat && !(await sent(e.request_id, "fault", seq))) {
        // Told to us as well as to the merchant; if the admin channel cannot be reached, the merchant is still told.
        try {
          const name = (await d.db.query("SELECT display_name FROM mq_merchants WHERE merchant_id=$1", [e.merchant_id])).rows[0]?.display_name as string | undefined;
          await record(e.request_id, "fault", seq, d.adminChat, await say(d.adminChat, FAULT(e, name)));
        } catch (err) { console.error(`[queue bot] fault notice for ${e.request_id} not sent: ${(err as Error).message}`); }
      }
      // What the agent heard in a voice note is not quoted back (addendum, rule 1): the summary shows what was understood, and the
      // transcript stays on the request and in the audit log.
      const id = await say(e.telegram_chat_id, text, e.telegram_message_id, buttons);
      await record(e.request_id, e.status, seq, e.telegram_chat_id, id);
    }
    const r = await d.api("POST", `/queue/requests/${e.request_id}/delivered`, { seq });
    if (r.status !== 200) throw new Error(`queue answered ${r.status} to "delivered" for ${e.request_id}`);
  }

  let looking = false;
  /** One look at the queue for anything a merchant has not been told yet (every 10 seconds, brief 10.5). One failure does not hold up the rest. */
  async function deliverPending(): Promise<number> {
    if (looking) return 0;
    looking = true;
    try {
      const r = await d.api("GET", "/queue/requests?status=awaiting_delivery");
      if (r.status !== 200) throw new Error(`queue answered ${r.status} to the look for results`);
      let n = 0;
      for (const e of r.json.requests as QueueEntry[]) {
        try { await deliver(e); n++; } catch (err) { console.error(`[queue bot] ${e.request_id} not delivered yet: ${(err as Error).message}`); }
      }
      return n;
    } finally { looking = false; }
  }

  /** A press on Confirm or Cancel. The queue decides whether it counts (the person, the state, the expiry, and which proposal it was for). */
  async function pressed(q: NonNullable<QueueTgUpdate["callback_query"]>): Promise<void> {
    const m = /^mq:([cx]):(REQ-\d+):(\d+)$/.exec(q.data ?? "");
    const notice = (text: string, alert = false) => quietly("answerCallbackQuery", { callback_query_id: q.id, text, show_alert: alert });
    if (!m) return notice("");
    const decision = m[1] === "c" ? "confirmed" : "cancelled", id = m[2]!, seq = Number(m[3]);
    const r = await d.api("POST", `/queue/requests/${id}/decision`, { decision, telegram_user_id: q.from.id, seq });
    if (r.status === 403) return notice("Only the person who asked, or the shop's owner, can decide on this.", true);
    if (r.status === 404) return notice("I cannot find that request.", true);
    if (r.status !== 200) throw new Error(`queue answered ${r.status} to a decision on ${id}`);
    const e = r.json as QueueEntry & { changed: boolean; stale?: boolean };
    // Whatever came of it, this message's buttons have done their work.
    if (q.message) {
      await quietly("editMessageReplyMarkup", { chat_id: q.message.chat.id, message_id: q.message.message_id, reply_markup: { inline_keyboard: [] } });
      await d.db.query("UPDATE mq_bot_messages SET buttons_off=true WHERE request_id=$1 AND telegram_message_id=$2", [id, q.message.message_id]);
    }
    if (!e.changed) return notice(e.stale ? "That was an earlier summary. Please use the newest one." : e.status === "expired" ? "This confirmation has expired. Nothing was changed." : "Already recorded.", e.status === "expired");
    await notice(decision === "confirmed" ? "Confirmed" : "Cancelled");
    // After Confirm nothing more is said until the change is done (addendum, rule 3: received, proposal, done; brief 7.2 has no message
    // here either). The tap shows its own "Confirmed" notice, the buttons go, and the chat shows "typing…" while the change is made.
    if (decision === "cancelled") await deliver(e); // "cancelled, nothing was changed", without waiting for the next look
  }

  /**
   * Does this message belong to a request that exists already? It does when it is a Reply to a request that can still take more
   * words (one waiting for the merchant's answer, 7.3, or one waiting or being prepared: TengSern, 31 Dec 2026), or when it comes
   * straight after the only question just asked. `dealt` then says it was added there. Anything else is a new request; when it is
   * a Reply to an earlier request, `about` names that request so the new one carries it as context.
   */
  async function answered(m: TgMessage, user: number, said: { text: string } | { voice: object }): Promise<{ dealt: boolean; about?: string }> {
    const list = await d.api("GET", `/queue/requests?telegram_user_id=${user}`);
    if (list.status !== 200) throw new Error(`queue answered ${list.status} to the look for open questions`);
    const mine = (list.json.requests as QueueEntry[]).filter((e) => e.telegram_chat_id === m.chat.id);
    const followupAck = async (e: QueueEntry) => { if (!(await sent(e.request_id, "followup_ack", m.message_id))) await record(e.request_id, "followup_ack", m.message_id, m.chat.id, await say(m.chat.id, T1(refOf(e)), m.message_id)); };
    // Telegram delivering the same message again: it is already part of a request, and must not become a new one.
    const already = mine.find((e) => e.followups.some((f) => f.telegram_message_id === m.message_id));
    if (already) { await followupAck(already); return { dealt: true }; }
    let target: QueueEntry | undefined, about: string | undefined;
    if (m.reply_to_message) {
      // What was replied to: one of the bot's own messages about a request, or the merchant's own message that made or added to one.
      const to = m.reply_to_message.message_id;
      about = ((await d.db.query("SELECT request_id FROM mq_bot_messages WHERE telegram_chat_id=$1 AND telegram_message_id=$2", [m.chat.id, to])).rows[0]?.request_id as string | undefined)
        ?? mine.find((e) => e.telegram_message_id === to || e.followups.some((f) => f.telegram_message_id === to))?.request_id;
      target = mine.find((e) => e.request_id === about && takesMore(e));
      if (!target) return { dealt: false, about }; // answered or closed, or not this person's: a new request, with the earlier one as context
    } else {
      // Not a Reply: it answers the question just asked, if there is exactly one such. Otherwise it is a new request (ANSWER_WINDOW_MS).
      const fresh = mine.filter((e) => e.status === "needs_info" && d.now().getTime() - new Date(e.updated_at).getTime() <= ANSWER_WINDOW_MS);
      if (fresh.length !== 1) return { dealt: false };
      target = fresh[0];
    }
    const r = await d.api("POST", `/queue/requests/${target!.request_id}/followup`, { telegram_user_id: user, telegram_message_id: m.message_id, ...said });
    if (r.status === 403) return { dealt: false, about };
    if (r.status !== 200) throw new Error(`queue answered ${r.status} to a follow-up on ${target!.request_id}`);
    // The request moved on in the meantime (it was answered a moment ago) and took nothing: the message must not be lost, so it is a new request.
    if (r.json?.changed === false && !(r.json.followups as QueueEntry["followups"]).some((f) => f.telegram_message_id === m.message_id)) return { dealt: false, about };
    await followupAck(target!);
    return { dealt: true };
  }

  /** Not on the allowlist: the neutral refusal, every time, with nothing about what is behind the bot (7.4). The queue has logged the attempt. */
  const refuse = async (chatId: number, _first?: unknown) => { await say(chatId, T6); };

  /**
   * One update from Telegram. It throws when something could not be finished (the queue or Telegram did not answer): the caller then
   * tells Telegram so, and Telegram sends the update again. Doing an update twice is safe.
   */
  async function handleUpdate(u: QueueTgUpdate): Promise<void> {
    if (u.callback_query) return pressed(u.callback_query);
    const m = u.message;
    if (!m?.from || m.from.is_bot || !Number.isSafeInteger(u.update_id)) return; // edits, channel posts and the like are not requests
    const user = m.from.id, chat = m.chat.id;
    const text = (m.text ?? "").trim();
    // Telegram's own notices in a group (someone was added, the group was made or renamed, a message was pinned) are not something a
    // person sent to the bot: they get no reply at all. Only a real message without text (a photo, a voice note) is asked to be typed.
    if (!text && !SENT_WITHOUT_TEXT.some((k) => k in m)) return;
    const cmd = text.startsWith("/") ? text.split(/\s+/)[0]!.split("@")[0]!.toLowerCase() : "";

    if (!text || cmd) {
      // A command, or something that is not text (a photo, a voice note): never a request, but the allowlist is checked all the same.
      const who = await d.api("POST", "/queue/senders/check", { telegram_user_id: user, telegram_chat_id: chat });
      if (who.status === 403) return refuse(chat, who.json?.first);
      if (who.status !== 200) throw new Error(`queue answered ${who.status} to the allowlist check`);
      if (!text && m.voice && d.voice) return spoke(u.update_id, m, user, chat);
      if (!text) return void (await say(chat, d.voice ? TEXT_OR_VOICE : TEXT_ONLY, m.message_id));
      if (cmd === "/start") return void (await say(chat, T0));
      if (cmd === "/status") return void (await say(chat, await statusOf(user)));
      return void (await say(chat, HELP)); // /help, and any command the bot does not have
    }

    const was = await answered(m, user, { text });
    if (was.dealt) return;
    return made(await d.api("POST", "/queue/requests", { source: "telegram", telegram_user_id: user, telegram_chat_id: chat, telegram_message_id: m.message_id, telegram_update_id: u.update_id, message_text: text, ...(was.about ? { reply_to_request_id: was.about } : {}) }), m, chat);
  }
  /** What the queue said to a new request, told to the person. */
  async function made(r: { status: number; json: any }, m: TgMessage, chat: number): Promise<void> {
    if (r.status === 201 || r.status === 200) return acknowledge(r.json as QueueEntry);
    if (r.status === 403 && r.json?.error === "not_allowlisted") return refuse(chat, r.json.first);
    if (r.status === 429) { if (r.json?.first === true) await say(chat, LIMIT(d.ratePerHour), m.message_id); return; }
    if (r.status === 400) return void (await say(chat, m.voice ? VOICE_NOT_TAKEN : UNREADABLE, m.message_id));
    throw new Error(`queue answered ${r.status} to a new request`);
  }
  /**
   * A voice note from someone on the allowlist (the caller has checked). The bot does not listen to it and decides nothing about it:
   * it fetches the recording and puts it in the queue as the request, or as the answer to a question that is waiting, exactly where
   * typed words would have gone. The agent turns it into text.
   */
  async function spoke(updateId: number, m: TgMessage, user: number, chat: number): Promise<void> {
    const v = m.voice!;
    if (!Number.isSafeInteger(v.duration) || v.duration > VOICE_MAX_SECONDS || (v.file_size ?? 0) > VOICE_MAX_BYTES) return void (await say(chat, VOICE_TOO_LONG, m.message_id));
    const bytes = await d.voice!(v.file_id);
    if (!bytes?.length) return void (await say(chat, VOICE_NOT_TAKEN, m.message_id));
    if (bytes.length > VOICE_MAX_BYTES) return void (await say(chat, VOICE_TOO_LONG, m.message_id));
    const mime = /^audio\/[a-z0-9.+-]{1,40}$/.test(v.mime_type ?? "") ? v.mime_type! : "audio/ogg";
    const voice = { mime, duration_seconds: Math.max(1, v.duration), data_base64: bytes.toString("base64") };
    const was = await answered(m, user, { voice });
    if (was.dealt) return;
    return made(await d.api("POST", "/queue/requests", { source: "telegram", telegram_user_id: user, telegram_chat_id: chat, telegram_message_id: m.message_id, telegram_update_id: updateId, voice, ...(was.about ? { reply_to_request_id: was.about } : {}) }), m, chat);
  }

  /** /status: the person's own requests of the last 24 hours, read from the queue. */
  async function statusOf(user: number): Promise<string> {
    const r = await d.api("GET", `/queue/requests?telegram_user_id=${user}`);
    if (r.status !== 200) throw new Error(`queue answered ${r.status} to /status`);
    const list = (r.json.requests as QueueEntry[]).slice(0, 20);
    if (!list.length) return "You have no requests in the last 24 hours.";
    // The merchant's words are not quoted back (addendum, rule 1): the reference, where it stands, and when it was sent.
    const at = (iso: string) => new Intl.DateTimeFormat("en-GB", { timeZone: QUEUE_DAY_ZONE, hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(iso));
    return ["Your requests in the last 24 hours:", ...list.map((e) => `${refOf(e)} — ${STATE[e.status]} — sent ${at(e.created_at)}`)].join("\n");
  }

  /**
   * While a request has no answer yet the chat shows the bot as "typing…" (Telegram keeps that for about 5 seconds, so this is called
   * every few seconds). Stops by itself after 10 minutes, so a request nobody picks up does not show typing for ever.
   */
  async function showWorking(): Promise<void> {
    const rows = (await d.db.query("SELECT DISTINCT telegram_chat_id FROM mq_requests WHERE status IN ('queued','processing') AND updated_at > $1 LIMIT 50", [new Date(d.now().getTime() - SHOWN_WAITING_MS)])).rows;
    await Promise.all(rows.map((r) => quietly("sendChatAction", { chat_id: Number(r.telegram_chat_id), action: "typing" })));
  }
  /** "Preparing your answer…", once per request, when the agent has picked it up to answer it. Not for the pass that carries out a confirmed change. */
  async function sayPreparing(): Promise<void> {
    const rows = (await d.db.query(
      `SELECT q.request_id, q.reference, q.telegram_chat_id, q.telegram_message_id FROM mq_requests q
       WHERE q.status='processing' AND q.phase='prepare' AND q.claimed_at > $1
         AND NOT EXISTS (SELECT 1 FROM mq_bot_messages b WHERE b.request_id=q.request_id AND b.kind='preparing') LIMIT 50`, [new Date(d.now().getTime() - SHOWN_WAITING_MS)])).rows;
    for (const r of rows) {
      // The record is written first: a line that only reassures is better lost than sent twice.
      const first = await d.db.query("INSERT INTO mq_bot_messages (request_id, kind, seq, telegram_chat_id, telegram_message_id) VALUES ($1,'preparing',0,$2,0) ON CONFLICT DO NOTHING", [r.request_id, r.telegram_chat_id]);
      if (!first.rowCount) continue;
      const id = await say(Number(r.telegram_chat_id), PREPARING(refOf(r as { reference: string | null; request_id: string })), Number(r.telegram_message_id)).catch(() => 0);
      if (id) await d.db.query("UPDATE mq_bot_messages SET telegram_message_id=$2 WHERE request_id=$1 AND kind='preparing' AND seq=0", [r.request_id, id]);
    }
  }
  /** Posts the alert for each newly flagged request to the admin channel, then records it. Posted first: an alert is better seen twice than lost. */
  async function alertPending(): Promise<number> {
    if (!d.adminChat) return 0;
    const r = await d.api("GET", "/queue/requests?status=awaiting_alert");
    if (r.status !== 200) throw new Error(`queue answered ${r.status} to the alert list`);
    let n = 0;
    for (const e of (r.json as { requests: Array<QueueEntry & { merchant_name?: string }> }).requests) {
      try {
        await say(d.adminChat, ALERT(e));
        const done = await d.api("POST", `/queue/requests/${e.request_id}/alerted`, { reasons: (e.risk_reasons ?? []).length });
        if (done.status !== 200) throw new Error(`queue answered ${done.status} to "alerted"`);
        n++;
      } catch (err) { console.error(`[queue bot] alert for ${e.request_id} not sent yet: ${(err as Error).message}`); }
    }
    return n;
  }
  /**
   * Tells the admin channel of each request the agent has not picked up for WAIT_ALERT_MS, once per wait (a new request, a Confirm and
   * a follow-up each start a wait of their own), and once more when it is picked up. Nothing is said to the merchant.
   */
  async function alertWaiting(): Promise<number> {
    if (!d.adminChat) return 0;
    const now = d.now();
    let n = 0;
    // The wait is known by the second it began, so a later wait of the same request is told of again.
    const waiting = (await d.db.query(
      `SELECT q.request_id, q.reference, q.merchant_id, q.phase, q.queued_at, m.display_name AS merchant_name, floor(extract(epoch FROM q.queued_at))::int AS mark
       FROM mq_requests q JOIN mq_merchants m ON m.merchant_id = q.merchant_id
       WHERE q.status='queued' AND q.queued_at <= $1 AND q.queued_at > $2 ORDER BY q.queued_at LIMIT 20`, [new Date(now.getTime() - WAIT_ALERT_MS), new Date(now.getTime() - 24 * 3_600_000)])).rows;
    for (const r of waiting) {
      if (await sent(r.request_id as string, "waiting", Number(r.mark))) continue;
      await record(r.request_id as string, "waiting", Number(r.mark), d.adminChat, await say(d.adminChat, WAITING({ ...r, queued_at: new Date(r.queued_at as string) } as Parameters<typeof WAITING>[0], now)));
      n++;
    }
    const picked = (await d.db.query(
      `SELECT b.request_id, b.seq, q.reference FROM mq_bot_messages b JOIN mq_requests q ON q.request_id = b.request_id
       WHERE b.kind='waiting' AND (q.status <> 'queued' OR floor(extract(epoch FROM q.queued_at))::int <> b.seq)
         AND NOT EXISTS (SELECT 1 FROM mq_bot_messages p WHERE p.request_id = b.request_id AND p.kind='picked' AND p.seq = b.seq) LIMIT 20`)).rows;
    for (const r of picked) {
      await record(r.request_id as string, "picked", Number(r.seq), d.adminChat, await say(d.adminChat, PICKED_UP(r as { request_id: string; reference: string | null })));
      n++;
    }
    return n;
  }
  return { handleUpdate, deliverPending, showWorking, sayPreparing, alertPending, alertWaiting };
}

/** The test bot's own settings. Both are needed; with neither, there is no bot and the queue's API runs without one. */
export function queueBotSettings(env: NodeJS.ProcessEnv): { token: string; secret: string } | null {
  const token = (env.QUEUE_TELEGRAM_BOT_TOKEN ?? "").trim().replace(/^bot/i, ""), secret = (env.QUEUE_TELEGRAM_WEBHOOK_SECRET ?? "").trim();
  if (!token || !/^[A-Za-z0-9_-]{24,256}$/.test(secret)) return null;
  // It must be a bot of its own: pointing the shops' shared bot at this address would take that bot away from every shop.
  if (token === (env.TELEGRAM_BOT_TOKEN ?? "").trim().replace(/^bot/i, "")) { console.error("[queue bot] QUEUE_TELEGRAM_BOT_TOKEN is the shops' own bot: the queue bot was not started. Make a separate bot in BotFather."); return null; }
  return { token, secret };
}

export const telegramCall = (token: string): TgCall => async (method, body) => {
  const r = await fetch(`https://api.telegram.org/bot${token}/${method}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000) });
  return (await r.json().catch(() => ({}))) as Awaited<ReturnType<TgCall>>;
};

/** QUEUE_VOICE_NOTES=on lets the bot take voice notes. Anything else: text only, as in brief v1.2. */
export const voiceNotesOn = (env: Record<string, string | undefined>): boolean => env.QUEUE_VOICE_NOTES?.trim().toLowerCase() === "on";
/**
 * Fetches a voice note from Telegram: getFile says where it is, then the file itself is read. The address holds the bot's token, so
 * it is never logged and never leaves this function. Larger than is taken, or not there: null.
 */
export const telegramVoice = (token: string, call: TgCall): VoiceFetch => async (fileId) => {
  const f = await call("getFile", { file_id: fileId });
  const path = typeof f.result === "object" && f.result ? f.result.file_path : undefined;
  if (!f.ok || !path || !/^[A-Za-z0-9_./-]{1,200}$/.test(path) || path.includes("..")) return null;
  const r = await fetch(`https://api.telegram.org/file/bot${token}/${path}`, { signal: AbortSignal.timeout(15_000) }).catch(() => null);
  if (!r?.ok || Number(r.headers.get("content-length") ?? 0) > VOICE_MAX_BYTES) return null;
  const bytes = Buffer.from(await r.arrayBuffer());
  return bytes.length && bytes.length <= VOICE_MAX_BYTES ? bytes : null;
};

/** The address Telegram sends the bot's messages to, added to the queue's application. Telegram proves itself with the secret it was given. */
export function registerQueueBot(app: FastifyInstance, o: { db: Db; queue: MerchantQueue; botToken: string; secret: string; send: TgCall; now?: () => Date; /** How often results are looked for; 0 for never (tests look by hand). */ everyMs?: number; /** Given, voice notes are taken. */ voice?: VoiceFetch; /** The admin channel for high-risk alerts. */ adminChat?: number | null; /** While a request has no answer: show "typing…". On unless the rounds are off. */ progress?: boolean; /** Also say "preparing your answer…" when the agent picks a request up. Off unless asked for: brief v1.3, 11.2 has the bot say nothing between the acknowledgement and the answer, so this waits for TengSern's word (QUEUE_PREPARING_LINE=on). */ preparing?: boolean; /** Look at once when the agent writes a proposal or a result, without waiting for the next round. On unless the rounds are off. */ atOnce?: boolean; /** The watcher's address is served, so its silence is told to the admin channel (WATCHER_SILENT_MS). */ watcher?: boolean }): { deliverPending: () => Promise<number>; showWorking: () => Promise<void>; sayPreparing: () => Promise<void>; alertPending: () => Promise<number>; alertWaiting: () => Promise<number>; alertWatcher: () => Promise<number> } {
  const api: QueueCall = async (method, path, body) => {
    const r = await app.inject({ method, url: path, headers: { authorization: `Bearer ${o.botToken}`, ...(body ? { "content-type": "application/json" } : {}) }, payload: body ? JSON.stringify(body) : undefined });
    let json: unknown = null;
    try { json = r.body ? JSON.parse(r.body) : null; } catch { /* not JSON: the status says enough */ }
    return { status: r.statusCode, json };
  };
  const bot = createQueueBot({ api, send: o.send, db: o.db, ratePerHour: o.queue.rules.ratePerHour, now: o.now ?? (() => new Date()), voice: o.voice, adminChat: o.adminChat ?? null });
  // The watcher's heartbeat. Each answered ask for the queue's number is a check-in. This server's own start counts as one, so a
  // deploy does not raise a false alarm; the times are kept in memory, so after a restart during a silence it is told of once more.
  const clockNow = o.now ?? (() => new Date());
  let seen = clockNow().getTime(), silentSince: number | null = null;
  async function alertWatcher(): Promise<number> {
    if (!o.watcher || !o.adminChat) return 0;
    const tell = async (text: string) => { const r = await o.send("sendMessage", { chat_id: o.adminChat, text, link_preview_options: { is_disabled: true } }); if (!r.ok) throw new Error(`Telegram did not take the message: ${r.description ?? "no answer"}`); };
    const now = clockNow().getTime();
    if (silentSince === null && now - seen >= WATCHER_SILENT_MS) {
      const last = seen;
      const waiting = Number((await o.db.query("SELECT count(*)::int AS n FROM mq_requests WHERE status='queued'")).rows[0]?.n ?? 0);
      await tell(WATCHER_SILENT(new Date(last), new Date(now), waiting));
      silentSince = last;
      return 1;
    }
    if (silentSince !== null && seen > silentSince) {
      const last = silentSince, back = seen;
      await tell(WATCHER_BACK(new Date(last), new Date(back)));
      if (silentSince === last) silentSince = null;
      return 1;
    }
    return 0;
  }
  // The bot's own look for results, every 10 seconds (brief 10.5): cheap, local, and what makes a reply prompt once a result exists.
  // One look at a time: a look asked for while another is running is made straight after it, so nothing is sent twice.
  const every = o.everyMs ?? 10_000;
  let looking = false, again = false;
  const look = async (): Promise<void> => {
    if (looking) { again = true; return; }
    looking = true;
    try { do { again = false; await bot.alertPending().catch((e) => console.error(`[queue bot] alerts not sent yet: ${(e as Error).message}`)); await bot.alertWaiting().catch((e) => console.error(`[queue bot] waiting notice not sent yet: ${(e as Error).message}`)); await alertWatcher().catch((e) => console.error(`[queue bot] watcher notice not sent yet: ${(e as Error).message}`)); await bot.deliverPending(); } while (again); }
    catch (e) { console.error(`[queue bot] look for results failed: ${(e as Error).message}`); }
    finally { looking = false; }
  };
  if (every > 0) {
    const timer = setInterval(() => void look(), every);
    timer.unref();
    app.addHook("onClose", async () => clearInterval(timer));
  }
  if (o.watcher) {
    app.addHook("onResponse", async (req, reply) => {
      if (req.method !== "GET" || reply.statusCode !== 200 || !req.url.startsWith(WATCH_PREFIX)) return;
      seen = clockNow().getTime();
      if (silentSince !== null && every > 0) setImmediate(() => void look()); // it is back: say so now, not at the next round
    });
  }
  // The merchant should not wait for the next round once the answer exists (TengSern, 24 Dec 2026): the moment the agent's proposal
  // or result is accepted, the bot looks. The 10-second round stays, and still delivers whatever this misses (Telegram down, a restart).
  if (o.atOnce ?? every > 0) {
    app.addHook("onResponse", async (req, reply) => {
      if (req.method === "POST" && reply.statusCode < 300 && /^\/queue\/requests\/[^/]+\/(proposal|result|classify)(\?|$)/.test(req.url)) setImmediate(() => void look());
    });
  }
  // The merchant sees that something is happening while they wait (TengSern, 24 Dec 2026: "We cant let customer wait too long").
  if (o.progress ?? every > 0) {
    const quiet = (what: string) => (e: unknown) => console.error(`[queue bot] ${what} failed: ${(e as Error).message}`);
    const typing = setInterval(() => void bot.showWorking().catch(quiet("typing")), 4_000);
    typing.unref();
    app.addHook("onClose", async () => clearInterval(typing));
    app.addHook("onResponse", async (req, reply) => {
      if (req.method !== "POST" || reply.statusCode >= 300) return;
      if (o.preparing && /^\/queue\/requests\/[^/]+\/claim(\?|$)/.test(req.url)) setImmediate(() => void bot.sayPreparing().catch(quiet("preparing")));
      else if (/^\/queue\/requests(\?|$)/.test(req.url)) setImmediate(() => void bot.showWorking().catch(quiet("typing"))); // a new request: typing shows straight away
    });
  }
  app.post<{ Body: QueueTgUpdate }>("/queue/telegram/webhook", async (req, reply) => {
    const got = String(req.headers["x-telegram-bot-api-secret-token"] ?? "");
    if (got.length !== o.secret.length || !timingSafeEqual(Buffer.from(got), Buffer.from(o.secret))) {
      await o.queue.authFailed({ path: "/queue/telegram/webhook", method: "POST", ip: req.ip, had_token: !!got });
      return reply.code(401).send({ error: "unauthorized" });
    }
    try {
      await bot.handleUpdate(req.body ?? ({} as QueueTgUpdate));
      return { ok: true };
    } catch (e) {
      // Telegram sends the update again; the queue makes no second request of it.
      console.error(`[queue bot] update ${req.body?.update_id ?? "?"} not finished: ${(e as Error).message}`);
      return reply.code(500).send({ error: "try_again" });
    }
  });
  return { deliverPending: bot.deliverPending, showWorking: bot.showWorking, sayPreparing: bot.sayPreparing, alertPending: bot.alertPending, alertWaiting: bot.alertWaiting, alertWatcher };
}

/** Tell Telegram where to send the test bot's messages, and what its commands are. Safe to repeat on every start. */
export async function setupQueueBotWebhook(o: { send: TgCall; secret: string; publicUrl: string }, log: (m: string) => void = console.log): Promise<void> {
  let origin = "";
  try { origin = new URL(o.publicUrl).origin; } catch { /* no address */ }
  if (!origin.startsWith("https://")) return log("[queue bot] PUBLIC_URL is not an https address, so the webhook was not set");
  for (let attempt = 1; attempt <= 5; attempt++) {
    try {
      const r = await o.send("setWebhook", { url: `${origin}/queue/telegram/webhook`, secret_token: o.secret, allowed_updates: ["message", "callback_query"] });
      if (!r.ok) return log(`[queue bot] webhook was refused: ${r.description ?? "unknown error"}`);
      await o.send("setMyCommands", { commands: [{ command: "start", description: "What this assistant does" }, { command: "status", description: "Your requests of the last 24 hours" }, { command: "help", description: "How to ask" }] }).catch(() => undefined);
      return log(`[queue bot] webhook set to ${origin}/queue/telegram/webhook`);
    } catch (e) {
      log(`[queue bot] webhook attempt ${attempt} failed: ${(e as Error).message}`);
      if (attempt < 5) await new Promise((ok) => setTimeout(ok, attempt * 4000));
    }
  }
}
