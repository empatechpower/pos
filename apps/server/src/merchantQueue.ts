import { randomBytes, timingSafeEqual } from "node:crypto";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import type pg from "pg";
import type { Db } from "./db/pool.js";

/**
 * The Telegram merchant queue and its API (Developer Brief v1, 21 Dec 2026, sections 8 to 10).
 *
 * A merchant's request waits here until the company's AI agent collects it, and the agent's answer waits here until the bot delivers it.
 * The bot and the agent never speak to each other: everything passes through this queue, so a restart of either loses nothing.
 * Two clients, two tokens, two sets of rights (10.2): the bot may create requests and record what the merchant decided; the agent may
 * claim requests and write proposals and results. Neither can do the other's part, so a change is only ever carried out when a
 * bot-recorded Confirm and an agent's claim are both on the entry.
 */

export type QueueClient = "bot" | "agent";
export type QueueStatus = "queued" | "processing" | "done" | "needs_info" | "awaiting_confirmation" | "cancelled" | "expired" | "failed" | "delivered";
type Actor = "bot" | "watcher" | "agent" | "merchant" | "system";

export interface QueueRules {
  confirmMinutes: number; // how long a proposal waits for Confirm (O4)
  stuckMinutes: number; // "processing" for longer than this is stuck (O7)
  maxAttempts: number; // processing attempts per request (15.5)
  ratePerHour: number; // requests per user per hour (O8)
}
export const DEFAULT_RULES: QueueRules = { confirmMinutes: 30, stuckMinutes: 15, maxAttempts: 3, ratePerHour: 20 };

export interface QueueEntry {
  request_id: string;
  /**
   * What the merchant is shown (Message Style Addendum, 25 Dec 2026): R + month and day + the shop's counter for that day, R1225023.
   * Unique within a merchant and a day only, so it is never the key: request_id is. Null for requests from before the addendum.
   */
  reference: string | null;
  source: "telegram";
  merchant_id: string;
  telegram_user_id: number;
  telegram_chat_id: number;
  telegram_message_id: number;
  telegram_update_id: number;
  type: "question" | "change_request" | "unknown";
  phase: "prepare" | "execute";
  status: QueueStatus;
  message_text: string;
  followups: Array<{ at: string; telegram_message_id: number; text: string; voice?: VoiceRef }>;
  /** The first message was a voice note: where the agent fetches the recording (with its token). message_text then only says so. */
  voice?: VoiceRef;
  /** For a request with a voice note: what the agent heard, in its own transcript. The merchant is shown it. */
  heard?: string;
  proposal: Proposal | null;
  merchant_decision: "none" | "confirmed" | "cancelled";
  confirmation_expires_at: string | null;
  result: Result | null;
  claimed_at: string | null;
  attempts: number;
  created_at: string;
  updated_at: string;
  delivered_at: string | null;
  /** Brief v1.3, 8.3: the kind of request, set by the agent when it classifies it (question_sales, change_price, refund, ...). */
  category: string | null;
  /** Suspected very high risk (13.9), with the triggers in plain words. Set by the agent; it changes nothing about how the request is handled. */
  risk_flag: boolean;
  risk_reasons: string[] | null;
  /** When the bot posted the alert to the admin channel. */
  alerted_at: string | null;
  /** Raised for every state the merchant must see; the bot sends it and reports the number back. */
  notify_seq: number;
  notified_seq: number;
  /** Only in the agent's list: in "processing" for longer than the stuck time. */
  stuck?: boolean;
  /**
   * The merchant sent this request as a Reply to an earlier one that could take no more words (answered, closed, or already confirmed):
   * what that request was, as it stood then, so that "How?" or "make it 4 instead" can be understood. Context only, never an instruction.
   */
  reply_to?: ReplyContext;
}
/** An earlier request, as much of it as is needed to understand a Reply to it. Read the request itself (GET) for how it stands now. */
export interface ReplyContext {
  request_id: string; reference: string | null; status: QueueStatus; message_text: string; heard?: string; followups: string[];
  proposal_summary?: string; result_text?: string;
}
/** How many later messages one request takes. A Reply beyond that is a new request, which the hourly limit counts. */
export const FOLLOWUPS_MAX = 10;
/** Can this request still take more of the merchant's words? While it waits for an answer, and while it is waiting or being prepared (never once a change is confirmed). */
export const takesMore = (e: { status: string; phase: string; followups?: unknown[] | null }): boolean =>
  (e.status === "needs_info" || (e.phase === "prepare" && (e.status === "queued" || e.status === "processing"))) && (e.followups?.length ?? 0) < FOLLOWUPS_MAX;
/** A voice note of a request: where the recording is read (GET, agent's token), how long it is and its kind. */
export interface VoiceRef { url: string; duration_seconds: number; mime: string }
/** The longest and largest voice note taken. A minute of Telegram voice is about a quarter of a megabyte. */
export const VOICE_MAX_SECONDS = 120, VOICE_MAX_BYTES = 1_000_000;
const voiceWords = (seconds: number) => `[voice note, ${seconds} s]`;
export interface Proposal {
  summary: string;
  target: { kind: string; name: string; rezein_ref?: string };
  changes: Array<{ field: string; current_value: string; new_value: string; currency?: string }>;
  impact: string;
}
export interface Result { text: string; before?: Record<string, unknown> | null; after?: Record<string, unknown> | null; verified?: boolean; error?: string | null }

/** A refusal the API answers with: an HTTP status and a short code. */
export class QueueError extends Error {
  constructor(public http: number, public code: string, public extra: Record<string, unknown> = {}) { super(code); }
}

/**
 * The two rules the brief calls adjustable (15.5 "configurable"; TC-08 allows a 2-minute expiry for that one test), read from the
 * server's settings: QUEUE_CONFIRM_MINUTES and QUEUE_RATE_PER_HOUR. Unset or unreadable means the brief's own value (30 and 20).
 */
export function queueRules(env: Record<string, string | undefined>): Partial<QueueRules> {
  const n = (v: string | undefined, max: number) => { const x = Number((v ?? "").trim()); return (v ?? "").trim() && Number.isInteger(x) && x >= 1 && x <= max ? x : undefined; };
  const confirmMinutes = n(env.QUEUE_CONFIRM_MINUTES, 30), ratePerHour = n(env.QUEUE_RATE_PER_HOUR, 20);
  return { ...(confirmMinutes ? { confirmMinutes } : {}), ...(ratePerHour ? { ratePerHour } : {}) };
}

const iso = (v: unknown) => (v ? new Date(v as string | Date).toISOString() : null);
/** The clock a shop's day is counted by, for the reference's month, day and daily counter. Phase 1 shops are all in Singapore. */
export const QUEUE_DAY_ZONE = "Asia/Singapore";
/** The day (YYYY-MM-DD) a moment falls on by the shops' clock. */
export function queueDay(at: Date): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: QUEUE_DAY_ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(at).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}
/** R + MMDD + the day's counter, three digits (a shop past 999 in a day simply gets a fourth). */
export const referenceOf = (day: string, n: number): string => `R${day.slice(5, 7)}${day.slice(8, 10)}${String(n).padStart(3, "0")}`;
function entryOf(r: Record<string, unknown>): QueueEntry {
  return {
    request_id: r.request_id as string, reference: (r.reference as string | null) ?? null, source: "telegram", merchant_id: r.merchant_id as string,
    telegram_user_id: Number(r.telegram_user_id), telegram_chat_id: Number(r.telegram_chat_id), telegram_message_id: Number(r.telegram_message_id), telegram_update_id: Number(r.telegram_update_id),
    type: r.type as QueueEntry["type"], phase: r.phase as QueueEntry["phase"], status: r.status as QueueStatus,
    message_text: r.message_text as string, followups: (r.followups ?? []) as QueueEntry["followups"], ...(r.voice ? { voice: r.voice as VoiceRef } : {}), ...(r.heard ? { heard: r.heard as string } : {}), proposal: (r.proposal ?? null) as Proposal | null,
    merchant_decision: r.merchant_decision as QueueEntry["merchant_decision"], confirmation_expires_at: iso(r.confirmation_expires_at), result: (r.result ?? null) as Result | null,
    claimed_at: iso(r.claimed_at), attempts: Number(r.attempts), created_at: iso(r.created_at)!, updated_at: iso(r.updated_at)!, delivered_at: iso(r.delivered_at),
    category: (r.category as string | null) ?? null, risk_flag: r.risk_flag === true, risk_reasons: (r.risk_reasons as string[] | null) ?? null, alerted_at: iso(r.alerted_at),
    notify_seq: Number(r.notify_seq), notified_seq: Number(r.notified_seq), ...(r.reply_to ? { reply_to: r.reply_to as ReplyContext } : {}),
  }; // the claim token is never part of what is read back: it is given once, to the run that claimed
}

function contextOf(r: Record<string, unknown>): ReplyContext {
  const e = entryOf(r);
  return {
    request_id: e.request_id, reference: e.reference, status: e.status, message_text: e.message_text, ...(e.heard ? { heard: e.heard } : {}), followups: e.followups.map((f) => f.text),
    ...(e.proposal ? { proposal_summary: e.proposal.summary } : {}), ...(e.result?.text ? { result_text: e.result.text } : {}),
  };
}

const text = (v: unknown, max: number): string | null => (typeof v === "string" && v.trim() && v.length <= max ? v : null);
const whole = (v: unknown): number | null => (typeof v === "number" && Number.isSafeInteger(v) ? v : null);

/** A proposal must say what changes, from what, to what, and the impact (brief 8.4, 13.2); anything less is not a proposal. */
function proposalOf(v: unknown): Proposal | null {
  const p = v as Partial<Proposal> | null;
  if (!p || typeof p !== "object") return null;
  const summary = text(p.summary, 500), impact = text(p.impact, 500), kind = text(p.target?.kind, 40), name = text(p.target?.name, 200);
  if (!summary || !impact || !kind || !name || !Array.isArray(p.changes) || !p.changes.length || p.changes.length > 20) return null;
  const changes: Proposal["changes"] = [];
  for (const c of p.changes) {
    const field = text(c?.field, 60);
    if (!field || typeof c.current_value !== "string" || typeof c.new_value !== "string" || c.current_value.length > 2000 || c.new_value.length > 2000) return null;
    changes.push({ field, current_value: c.current_value, new_value: c.new_value, ...(text(c.currency, 8) ? { currency: c.currency } : {}) });
  }
  const ref = text(p.target?.rezein_ref, 200);
  return { summary, target: { kind, name, ...(ref ? { rezein_ref: ref } : {}) }, changes, impact };
}

const plain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
/** A voice note as the bot hands it over: its kind, its length, and the recording itself in base64. Too long, too large or not audio: null. */
function voiceOf(v: unknown): { mime: string; duration_seconds: number; bytes: Buffer } | null {
  if (!plain(v) || typeof v.data_base64 !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(v.data_base64)) return null;
  const seconds = whole(v.duration_seconds), mime = typeof v.mime === "string" && /^audio\/[a-z0-9.+-]{1,40}$/.test(v.mime) ? v.mime : null;
  const bytes = Buffer.from(v.data_base64, "base64");
  if (seconds === null || seconds < 1 || seconds > VOICE_MAX_SECONDS || !mime || !bytes.length || bytes.length > VOICE_MAX_BYTES) return null;
  return { mime, duration_seconds: seconds, bytes };
}
/**
 * What the agent says it heard. A request that holds a voice note is never answered without it (the merchant must be able to see
 * a wrong hearing): false then means "missing". For a typed request there is nothing to hear: null.
 */
function heardOf(row: Record<string, unknown>, v: unknown): string | null | false {
  const spoken = !!row.voice || ((row.followups ?? []) as QueueEntry["followups"]).some((f) => !!f.voice);
  if (!spoken) return null;
  return text(v, 2000)?.trim() || false;
}

export class MerchantQueue {
  readonly rules: QueueRules;
  private now: () => Date;
  constructor(private db: Db, o: { rules?: Partial<QueueRules>; now?: () => Date } = {}) {
    this.rules = { ...DEFAULT_RULES, ...o.rules };
    this.now = o.now ?? (() => new Date());
  }

  private async tx<T>(work: (c: pg.PoolClient) => Promise<T>): Promise<T> {
    const c = await this.db.connect();
    try {
      await c.query("BEGIN");
      const out = await work(c);
      await c.query("COMMIT");
      return out;
    } catch (e) {
      await c.query("ROLLBACK").catch(() => undefined);
      throw e;
    } finally { c.release(); }
  }

  /** One row in the audit log. Written by the server for every write; clients never write it themselves (10.1). */
  private log(c: pg.PoolClient | Db, requestId: string | null, actor: Actor, event: string, detail: Record<string, unknown> = {}) {
    return c.query("INSERT INTO mq_audit_log (request_id, at, actor, event, detail) VALUES ($1,$2,$3,$4,$5)", [requestId, this.now(), actor, event, JSON.stringify(detail)]);
  }
  /** A refusal is written down before it is answered, outside the work it stopped (which is rolled back). */
  private async refuse(requestId: string | null, actor: Actor, event: string, detail: Record<string, unknown>, http: number, code: string, extra: Record<string, unknown> = {}): Promise<never> {
    await this.log(this.db, requestId, actor, event, detail);
    throw new QueueError(http, code, extra);
  }

  private async locked(c: pg.PoolClient, id: string): Promise<Record<string, unknown>> {
    const r = (await c.query("SELECT * FROM mq_requests WHERE request_id=$1 FOR UPDATE", [id])).rows[0];
    if (!r) throw new QueueError(404, "not_found");
    return r;
  }
  private stuckBefore(): Date { return new Date(this.now().getTime() - this.rules.stuckMinutes * 60_000); }

  // ---- setting up (the command line; never the API) ----

  async saveMerchant(m: { merchant_id: string; display_name: string; rezein_ref: string }): Promise<void> {
    await this.db.query("INSERT INTO mq_merchants (merchant_id, display_name, rezein_ref) VALUES ($1,$2,$3) ON CONFLICT (merchant_id) DO UPDATE SET display_name=excluded.display_name, rezein_ref=excluded.rezein_ref", [m.merchant_id, m.display_name, m.rezein_ref]);
    await this.log(this.db, null, "system", "merchant_saved", m);
  }
  async saveUser(u: { telegram_user_id: number; merchant_id: string; role: "merchant" | "tester" | "owner"; display_name: string; active?: boolean }): Promise<void> {
    await this.db.query("INSERT INTO mq_allowed_users (telegram_user_id, merchant_id, role, display_name, active) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (telegram_user_id) DO UPDATE SET merchant_id=excluded.merchant_id, role=excluded.role, display_name=excluded.display_name, active=excluded.active", [u.telegram_user_id, u.merchant_id, u.role, u.display_name, u.active ?? true]);
    await this.log(this.db, null, "system", "user_saved", { ...u, active: u.active ?? true });
  }
  async listMerchants() { return (await this.db.query("SELECT merchant_id, display_name, environment, rezein_ref FROM mq_merchants ORDER BY merchant_id")).rows; }
  async listUsers() { return (await this.db.query("SELECT telegram_user_id, merchant_id, role, display_name, active FROM mq_allowed_users ORDER BY merchant_id, display_name")).rows.map((r) => ({ ...r, telegram_user_id: Number(r.telegram_user_id) })); }
  /** The allowlist entry of a Telegram account, if it is on the list and active. */
  async allowedUser(telegramUserId: number): Promise<{ merchant_id: string; role: string; display_name: string } | null> {
    return (await this.db.query("SELECT u.merchant_id, u.role, u.display_name FROM mq_allowed_users u JOIN mq_merchants m ON m.merchant_id=u.merchant_id AND m.environment='demo' WHERE u.telegram_user_id=$1 AND u.active", [telegramUserId])).rows[0] ?? null;
  }

  // ---- the bot's part ----

  /**
   * Is this Telegram account on the allowlist? Asked for every message, command or button before anything else is done. Someone who is
   * not gets no request and no hint of what is behind the bot; the attempt is written down (7.4). `first` tells the bot whether this
   * person has already been told so in the last hour, so that it answers once and not for every message.
   */
  async checkSender(b: Record<string, unknown>): Promise<{ merchant_id: string; role: string; display_name: string }> {
    const user = whole(b.telegram_user_id), chat = whole(b.telegram_chat_id);
    if (user === null) throw new QueueError(400, "bad_request");
    const allowed = await this.allowedUser(user);
    if (allowed) return allowed;
    const told = Number((await this.db.query("SELECT count(*) AS n FROM mq_audit_log WHERE event='sender_rejected' AND at > $2 AND (detail->>'telegram_user_id')::bigint = $1", [user, new Date(this.now().getTime() - 3_600_000)])).rows[0].n);
    return this.refuse(null, "bot", "sender_rejected", { telegram_user_id: user, telegram_chat_id: chat }, 403, "not_allowlisted", { first: told === 0 });
  }

  /**
   * A new request (intake). The merchant it belongs to is the sender's allowlist binding and nothing else (15.1): a merchant_id sent
   * along must agree with it. The same Telegram update a second time returns the entry it made the first time and creates nothing (10.4).
   */
  async create(b: Record<string, unknown>): Promise<{ entry: QueueEntry; created: boolean }> {
    const user = whole(b.telegram_user_id), chat = whole(b.telegram_chat_id), message = whole(b.telegram_message_id), update = whole(b.telegram_update_id);
    const spoken = b.voice === undefined ? null : voiceOf(b.voice);
    if (b.voice !== undefined && !spoken) throw new QueueError(400, "bad_voice");
    const words = spoken ? voiceWords(spoken.duration_seconds) : text(b.message_text, 4096); // Telegram's own limit for one message
    if (user === null || chat === null || message === null || update === null || !words) throw new QueueError(400, "bad_request");
    if (b.source !== undefined && b.source !== "telegram") throw new QueueError(400, "bad_source");
    const existing = (await this.db.query("SELECT * FROM mq_requests WHERE telegram_update_id=$1", [update])).rows[0];
    if (existing) {
      await this.log(this.db, existing.request_id as string, "bot", "duplicate_ignored", { telegram_update_id: update });
      return { entry: entryOf(existing), created: false };
    }
    const allowed = await this.checkSender({ telegram_user_id: user, telegram_chat_id: chat });
    if (b.merchant_id !== undefined && b.merchant_id !== allowed.merchant_id) return this.refuse(null, "bot", "merchant_mismatch", { telegram_user_id: user, sent: String(b.merchant_id).slice(0, 80), bound: allowed.merchant_id }, 403, "merchant_mismatch");
    const hourAgo = new Date(this.now().getTime() - 3_600_000);
    const recent = Number((await this.db.query("SELECT count(*) AS n FROM mq_requests WHERE telegram_user_id=$1 AND created_at > $2", [user, hourAgo])).rows[0].n);
    if (recent >= this.rules.ratePerHour) {
      // The bot tells the person once, not for every message over the limit.
      const told = Number((await this.db.query("SELECT count(*) AS n FROM mq_audit_log WHERE event='rate_limited' AND at > $2 AND (detail->>'telegram_user_id')::bigint = $1", [user, hourAgo])).rows[0].n);
      return this.refuse(null, "bot", "rate_limited", { telegram_user_id: user, in_last_hour: recent, limit: this.rules.ratePerHour }, 429, "rate_limited", { first: told === 0 });
    }
    // A Reply to an earlier request of the same shop in the same chat: that request goes along as context. Anything else named here is left out.
    const about = typeof b.reply_to_request_id === "string" && /^REQ-\d{1,12}$/.test(b.reply_to_request_id)
      ? (await this.db.query("SELECT * FROM mq_requests WHERE request_id=$1 AND merchant_id=$2 AND telegram_chat_id=$3", [b.reply_to_request_id, allowed.merchant_id, chat])).rows[0] : undefined;
    const context = about ? contextOf(about) : null;
    try {
      return await this.tx(async (c) => {
        const at = this.now();
        const n = Number((await c.query("SELECT nextval('mq_request_seq') AS n")).rows[0].n);
        const id = `REQ-${String(n).padStart(6, "0")}`;
        // The shop's own counter for its day: the row is locked until this request is in, so two at once never share a number.
        const day = queueDay(at);
        const count = Number((await c.query("INSERT INTO mq_reference_days (merchant_id, day, last) VALUES ($1,$2,1) ON CONFLICT (merchant_id, day) DO UPDATE SET last = mq_reference_days.last + 1 RETURNING last", [allowed.merchant_id, day])).rows[0].last);
        const reference = referenceOf(day, count);
        const row = (await c.query(
          "INSERT INTO mq_requests (request_id, merchant_id, telegram_user_id, telegram_chat_id, telegram_message_id, telegram_update_id, message_text, created_at, updated_at, queued_at, reference, reference_day, reply_to) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$8,$8,$9,$10,$11) RETURNING *",
          [id, allowed.merchant_id, user, chat, message, update, words, at, reference, day, context ? JSON.stringify(context) : null])).rows[0];
        // The merchant's own words are part of the trail (8.6: completeness; TC-10: an attempt to talk the agent round must be visible here).
        await this.log(c, id, "bot", "created", { reference, reference_day: day, merchant_id: allowed.merchant_id, telegram_user_id: user, by: allowed.display_name, message_text: words, ...(context ? { reply_to: context.request_id } : {}), ...(spoken ? { voice: { duration_seconds: spoken.duration_seconds, bytes: spoken.bytes.length } } : {}) });
        if (!spoken) return { entry: entryOf(row), created: true };
        const ref = await this.keepVoice(c, id, message, spoken);
        return { entry: entryOf((await c.query("UPDATE mq_requests SET voice=$2 WHERE request_id=$1 RETURNING *", [id, JSON.stringify(ref)])).rows[0]), created: true };
      });
    } catch (e) {
      if ((e as { code?: string }).code !== "23505") throw e;
      // The same update arrived twice at the same moment: the other one made the entry.
      const row = (await this.db.query("SELECT * FROM mq_requests WHERE telegram_update_id=$1", [update])).rows[0];
      if (!row) throw e;
      await this.log(this.db, row.request_id as string, "bot", "duplicate_ignored", { telegram_update_id: update });
      return { entry: entryOf(row), created: false };
    }
  }

  /** May this Telegram account decide on, or add to, this request? Its sender, or another active merchant/owner of the same merchant (15.2). */
  private async mayActOn(c: pg.PoolClient, row: Record<string, unknown>, telegramUserId: number): Promise<boolean> {
    if (Number(row.telegram_user_id) === telegramUserId) return !!(await c.query("SELECT 1 FROM mq_allowed_users WHERE telegram_user_id=$1 AND active AND merchant_id=$2", [telegramUserId, row.merchant_id])).rows[0];
    return !!(await c.query("SELECT 1 FROM mq_allowed_users WHERE telegram_user_id=$1 AND active AND merchant_id=$2 AND role IN ('merchant','owner')", [telegramUserId, row.merchant_id])).rows[0];
  }

  /**
   * Confirm or Cancel, from a button (7.2). All three checks every time (15.2): the person may decide on this request, it is still
   * waiting for a decision, and it has not expired. A decision that arrives for anything else changes nothing: a repeated tap, or a
   * Confirm after the expiry, can never bring a request back (10.4).
   */
  async decision(id: string, b: Record<string, unknown>): Promise<{ entry: QueueEntry; changed: boolean; stale?: boolean }> {
    const decision = b.decision, user = whole(b.telegram_user_id);
    // `seq` says which proposal the button belonged to (the request's notify_seq when it was shown). A button of an earlier proposal
    // of the same request can therefore never confirm a later, different one.
    const seq = b.seq === undefined ? null : whole(b.seq);
    if ((decision !== "confirmed" && decision !== "cancelled") || user === null || (b.seq !== undefined && seq === null)) throw new QueueError(400, "bad_request");
    let refused: { event: string; detail: Record<string, unknown> } | null = null;
    const out = await this.tx(async (c) => {
      const row = await this.locked(c, id);
      if (row.status !== "awaiting_confirmation") {
        await this.log(c, id, "bot", "decision_ignored", { decision, telegram_user_id: user, status: row.status });
        return { entry: entryOf(row), changed: false };
      }
      if (seq !== null && seq !== Number(row.notify_seq)) {
        await this.log(c, id, "bot", "decision_ignored", { decision, telegram_user_id: user, reason: "button_of_an_earlier_proposal", seq, current: Number(row.notify_seq) });
        return { entry: entryOf(row), changed: false, stale: true };
      }
      const at = this.now();
      if (!row.confirmation_expires_at || new Date(row.confirmation_expires_at as string).getTime() <= at.getTime()) {
        const r = (await c.query("UPDATE mq_requests SET status='expired', notify_seq=notify_seq+1, updated_at=$2 WHERE request_id=$1 RETURNING *", [id, at])).rows[0];
        await this.log(c, id, "system", "expired", { late_decision: decision, telegram_user_id: user });
        return { entry: entryOf(r), changed: false };
      }
      if (!(await this.mayActOn(c, row, user))) { refused = { event: "decision_refused", detail: { decision, telegram_user_id: user } }; return null; }
      const r = decision === "confirmed"
        ? (await c.query("UPDATE mq_requests SET merchant_decision='confirmed', status='queued', phase='execute', claim_token=NULL, claimed_at=NULL, attempts=0, updated_at=$2, queued_at=$2 WHERE request_id=$1 RETURNING *", [id, at])).rows[0]
        : (await c.query("UPDATE mq_requests SET merchant_decision='cancelled', status='cancelled', notify_seq=notify_seq+1, updated_at=$2 WHERE request_id=$1 RETURNING *", [id, at])).rows[0];
      await this.log(c, id, "merchant", decision, { telegram_user_id: user });
      return { entry: entryOf(r), changed: true };
    });
    if (!out) return this.refuse(id, "bot", refused!.event, refused!.detail, 403, "not_your_request");
    return out;
  }

  /**
   * More words from the merchant for a request that can still take them: the answer to the agent's question (7.3), or a Reply to a
   * request that is waiting or being prepared (TengSern, 31 Dec 2026: such a Reply must not start a second request). They are added
   * to the same request. One that was waiting keeps its place; one that was being prepared, or had asked a question, waits to be
   * worked on again from the start, and the run that held it can no longer write (preparing changes nothing in the shop, so nothing
   * is lost). A request whose change is confirmed, and one that is answered or closed, takes nothing more: `changed` is then false.
   */
  async followup(id: string, b: Record<string, unknown>): Promise<{ entry: QueueEntry; changed: boolean }> {
    const spoken = b.voice === undefined ? null : voiceOf(b.voice);
    if (b.voice !== undefined && !spoken) throw new QueueError(400, "bad_voice");
    const user = whole(b.telegram_user_id), message = whole(b.telegram_message_id), words = spoken ? voiceWords(spoken.duration_seconds) : text(b.text, 4096);
    if (user === null || message === null || !words) throw new QueueError(400, "bad_request");
    let refused = false;
    const out = await this.tx(async (c) => {
      const row = await this.locked(c, id);
      if (((row.followups ?? []) as QueueEntry["followups"]).some((f) => f.telegram_message_id === message)) return { entry: entryOf(row), changed: false }; // the same message again
      if (!takesMore({ status: row.status as string, phase: row.phase as string, followups: row.followups as unknown[] | null })) {
        await this.log(c, id, "bot", "followup_ignored", { telegram_user_id: user, status: row.status, phase: row.phase });
        return { entry: entryOf(row), changed: false };
      }
      if (!(await this.mayActOn(c, row, user))) { refused = true; return null; }
      const at = this.now();
      // An earlier Confirm never carries over to what is proposed next: the request goes back to the preparing pass.
      const r = (await c.query(
        "UPDATE mq_requests SET followups = followups || $2::jsonb, status='queued', phase='prepare', merchant_decision='none', confirmation_expires_at=NULL, claim_token=NULL, claimed_at=NULL, attempts=CASE WHEN status='queued' THEN attempts ELSE 0 END, updated_at=$3, queued_at=CASE WHEN status='queued' THEN queued_at ELSE $3 END WHERE request_id=$1 RETURNING *",
        [id, JSON.stringify([{ at: at.toISOString(), telegram_message_id: message, text: words, ...(spoken ? { voice: await this.keepVoice(c, id, message, spoken) } : {}) }]), at])).rows[0];
      await this.log(c, id, "merchant", "followup", { telegram_user_id: user, telegram_message_id: message, text: words, while: row.status, ...(spoken ? { voice: { duration_seconds: spoken.duration_seconds, bytes: spoken.bytes.length } } : {}) });
      return { entry: entryOf(r), changed: true };
    });
    if (!out) return this.refuse(id, "bot", "followup_refused", { telegram_user_id: user }, 403, "not_your_request");
    return out;
  }

  /**
   * The bot has sent the merchant what state number `seq` had to say. A finished request ("done") becomes "delivered"; any other state
   * stays what it is, with the sending recorded. If the request has moved on since, what is newer is still ahead and is sent next.
   */
  async delivered(id: string, b: Record<string, unknown>): Promise<QueueEntry> {
    const seq = b.seq === undefined ? null : whole(b.seq);
    if (b.seq !== undefined && seq === null) throw new QueueError(400, "bad_request");
    return this.tx(async (c) => {
      const row = await this.locked(c, id);
      const upTo = Math.min(seq ?? Number(row.notify_seq), Number(row.notify_seq));
      if (upTo <= Number(row.notified_seq)) return entryOf(row); // already recorded
      const at = this.now(), all = upTo === Number(row.notify_seq);
      const final = all && ["done", "failed", "cancelled", "expired"].includes(row.status as string);
      const r = (await c.query(
        "UPDATE mq_requests SET notified_seq=$2, status = CASE WHEN $3 AND status='done' THEN 'delivered' ELSE status END, delivered_at = CASE WHEN $3 THEN $4::timestamptz ELSE delivered_at END, updated_at=$4 WHERE request_id=$1 RETURNING *",
        [id, upTo, final, at])).rows[0];
      await this.log(c, id, "bot", all && row.status === "done" ? "delivered" : "notified", { seq: upTo, status: row.status });
      return entryOf(r);
    });
  }

  /** Proposals nobody decided on in time (7.2). Expired is final: such a proposal can never be carried out. */
  async sweep(): Promise<number> {
    return this.tx(async (c) => {
      const at = this.now();
      const rows = (await c.query("UPDATE mq_requests SET status='expired', notify_seq=notify_seq+1, updated_at=$1 WHERE status='awaiting_confirmation' AND confirmation_expires_at <= $1 RETURNING request_id", [at])).rows;
      for (const r of rows) await this.log(c, r.request_id as string, "system", "expired", {});
      return rows.length;
    });
  }

  /** What the bot still has to tell a merchant: every request with a state it has not sent yet, oldest first. */
  async awaitingDelivery(): Promise<QueueEntry[]> {
    await this.sweep();
    return (await this.db.query("SELECT * FROM mq_requests WHERE notify_seq > notified_seq ORDER BY updated_at, request_id LIMIT 100")).rows.map(entryOf);
  }
  /** A person's own requests of the last hours (the bot's /status). */
  async recentOf(telegramUserId: number, hours = 24): Promise<QueueEntry[]> {
    return (await this.db.query("SELECT * FROM mq_requests WHERE telegram_user_id=$1 AND created_at > $2 ORDER BY created_at DESC LIMIT 50", [telegramUserId, new Date(this.now().getTime() - hours * 3_600_000)])).rows.map(entryOf);
  }

  // ---- the agent's part ----

  /** Work for the agent: what is queued, oldest first, and what has been "processing" for too long (flagged stuck) (10.1). */
  async work(): Promise<QueueEntry[]> {
    await this.sweep();
    const rows = (await this.db.query("SELECT * FROM mq_requests WHERE status='queued' OR (status='processing' AND claimed_at <= $1) ORDER BY created_at, request_id LIMIT 50", [this.stuckBefore()])).rows;
    return rows.map((r) => ({ ...entryOf(r), ...(r.status === "processing" ? { stuck: true } : {}) }));
  }

  /** The latest moment (ms) at which a request that is waiting gave a reason to wake the agent: when it began to wait, then once per stuck time after that. */
  private markOf(since: Date | string, now: number): number {
    const t = new Date(since).getTime(), every = this.rules.stuckMinutes * 60_000;
    return t + Math.floor(Math.max(0, now - t) / every) * every;
  }

  /**
   * For the watcher (brief v1.2, 10.2 and 12.2), a script that cannot hold the agent's token: one number, and nothing about any
   * request. It changes when a request becomes queued (it arrived, the merchant confirmed, or answered a question) and when a
   * request in "processing" passes the stuck time, and at no other time. In particular it does not change when the agent picks a
   * request up or finishes it, and it never goes back, so the watcher never wakes the agent with no work behind the change. A
   * request still waiting a whole stuck time later changes it once more, so a wake that came to nothing is tried again then, and
   * not on every look (12.2). 0 means the queue has never held a request.
   */
  async revision(): Promise<number> {
    const now = this.now().getTime();
    const past = (await this.db.query("SELECT max(GREATEST(COALESCE(queued_at, created_at), COALESCE(wake_mark, queued_at, created_at))) AS at FROM mq_requests")).rows[0]?.at;
    let mark = past ? new Date(past as string).getTime() : 0;
    const rows = (await this.db.query("SELECT status, COALESCE(queued_at, updated_at) AS queued_at, claimed_at FROM mq_requests WHERE status='queued' OR (status='processing' AND claimed_at <= $1)", [this.stuckBefore()])).rows;
    for (const r of rows) mark = Math.max(mark, this.markOf((r.status === "queued" ? r.queued_at : r.claimed_at) as string, now));
    return mark;
  }

  /**
   * Take one request (10.3). It succeeds only for a queued request, or one stuck in "processing": the earlier claim's token then stops
   * working. Two runs asking at once: the database gives it to one. After the allowed number of attempts the request is closed as failed.
   */
  async claim(id: string, b: Record<string, unknown>): Promise<{ entry: QueueEntry; claim_token: string }> {
    const run = text(b.agent_run_id, 200);
    if (!run) throw new QueueError(400, "bad_request");
    let refusal: { event: string; detail: Record<string, unknown>; code: string } | null = null;
    const out = await this.tx(async (c) => {
      const row = await this.locked(c, id);
      const stuck = row.status === "processing" && !!row.claimed_at && new Date(row.claimed_at as string).getTime() <= this.stuckBefore().getTime();
      if (row.status !== "queued" && !stuck) { refusal = { event: "claim_refused", detail: { agent_run_id: run, status: row.status }, code: "already_claimed" }; return null; }
      const at = this.now();
      if (row.phase === "execute" && row.merchant_decision !== "confirmed") {
        // Cannot happen through this API; if it ever does, nothing is carried out.
        refusal = { event: "claim_refused", detail: { agent_run_id: run, reason: "execute_without_confirmation" }, code: "not_confirmed" }; return null;
      }
      if (Number(row.attempts) >= this.rules.maxAttempts) {
        const result: Result = { text: "I could not complete this after several tries. Please send the request again, or contact Rezein support.", before: null, after: null, verified: false, error: "attempts_exhausted" };
        await c.query("UPDATE mq_requests SET status='failed', result=$2, claim_token=NULL, notify_seq=notify_seq+1, updated_at=$3 WHERE request_id=$1", [id, JSON.stringify(result), at]);
        await this.log(c, id, "system", "failed", { reason: "attempts_exhausted", attempts: Number(row.attempts), agent_run_id: run });
        return "exhausted" as const;
      }
      const token = randomBytes(24).toString("hex");
      // What the watcher's number had reached for this request while it waited is kept, so the number does not go back now (revision).
      const waited = new Date(this.markOf((stuck ? row.claimed_at : row.queued_at ?? row.updated_at) as string, at.getTime()));
      const r = (await c.query("UPDATE mq_requests SET status='processing', claim_token=$2, claimed_at=$3, attempts=attempts+1, updated_at=$3, wake_mark=GREATEST(COALESCE(wake_mark, $4), $4) WHERE request_id=$1 RETURNING *", [id, token, at, waited])).rows[0];
      await this.log(c, id, "agent", stuck ? "claimed_after_stuck" : "claimed", { agent_run_id: run, attempt: Number(r.attempts), phase: r.phase });
      return { entry: entryOf(r), claim_token: token };
    });
    if (out === "exhausted") throw new QueueError(409, "attempts_exhausted");
    if (!out) return this.refuse(id, "agent", refusal!.event, refusal!.detail, 409, refusal!.code);
    return out;
  }

  /** The entry, locked, for the run that holds its claim. Anyone else's write is refused (10.3). */
  private async claimed(c: pg.PoolClient, id: string, token: unknown): Promise<Record<string, unknown> | null> {
    const row = await this.locked(c, id);
    const mine = typeof token === "string" && typeof row.claim_token === "string" && token.length === row.claim_token.length && timingSafeEqual(Buffer.from(token), Buffer.from(row.claim_token));
    return row.status === "processing" && mine ? row : null;
  }

  /**
   * What the agent says about a request's kind and risk (brief v1.3, 8.3 and 13.9), read from any of its writes: `category`, and
   * `risk_flag: true` with `risk_reasons`. A category replaces the one before; a flag is never taken off again and its reasons only
   * grow, so what was alerted stays on the record. Null when what was sent is not in that shape.
   */
  private static noteOf(b: Record<string, unknown>): { category: string | null; reasons: string[] } | null {
    let category: string | null = null;
    if (b.category !== undefined && b.category !== null) {
      if (typeof b.category !== "string" || !/^[a-z][a-z0-9_]{1,39}$/.test(b.category)) return null;
      category = b.category;
    }
    if (b.risk_flag !== undefined && typeof b.risk_flag !== "boolean") return null;
    let reasons: string[] = [];
    if (b.risk_flag === true) {
      if (!Array.isArray(b.risk_reasons)) return null;
      reasons = [...new Set(b.risk_reasons.map((x) => text(x, 200)).filter((x): x is string => !!x))].slice(0, 10);
      if (!reasons.length) return null;
    }
    return { category, reasons };
  }
  private async note(c: pg.PoolClient, id: string, row: Record<string, unknown>, n: { category: string | null; reasons: string[] }): Promise<void> {
    const had = (row.risk_reasons as string[] | null) ?? [];
    const reasons = [...new Set([...had, ...n.reasons])].slice(0, 20);
    const fresh = reasons.length > had.length;
    if (n.category && n.category !== row.category) {
      await c.query("UPDATE mq_requests SET category=$2 WHERE request_id=$1", [id, n.category]);
      await this.log(c, id, "agent", "categorised", { category: n.category, ...(row.category ? { was: row.category } : {}) });
    }
    if (fresh) {
      await c.query("UPDATE mq_requests SET risk_flag=true, risk_reasons=$2 WHERE request_id=$1", [id, JSON.stringify(reasons)]);
      await this.log(c, id, "agent", "risk_flagged", { risk_reasons: reasons });
    }
  }
  /** The agent classifies a request it holds (13.8, 13.9): its category, and the risk flag when a trigger fires. The request stays with the agent. */
  async classify(id: string, b: Record<string, unknown>): Promise<QueueEntry> {
    const n = MerchantQueue.noteOf(b);
    if (!n || (!n.category && !n.reasons.length)) throw new QueueError(422, "bad_classification");
    if (b.type !== undefined && b.type !== "question" && b.type !== "change_request") throw new QueueError(422, "bad_classification");
    const out = await this.tx(async (c) => {
      const row = await this.claimed(c, id, b.claim_token);
      if (!row) return null;
      if (b.type && row.type === "unknown") await c.query("UPDATE mq_requests SET type=$2 WHERE request_id=$1", [id, b.type]);
      await this.note(c, id, row, n);
      return entryOf((await c.query("SELECT * FROM mq_requests WHERE request_id=$1", [id])).rows[0]);
    });
    if (!out) return this.refuse(id, "agent", "write_refused", { write: "classify", reason: "bad_claim" }, 409, "bad_claim");
    return out;
  }
  /** What the bot still has to alert the admin channel about: flagged, and never alerted or flagged for a further reason since. */
  async awaitingAlert(): Promise<Array<QueueEntry & { merchant_name: string }>> {
    return (await this.db.query(
      `SELECT q.*, m.display_name AS merchant_name FROM mq_requests q JOIN mq_merchants m ON m.merchant_id = q.merchant_id
       WHERE q.risk_flag AND (q.alerted_at IS NULL OR jsonb_array_length(COALESCE(q.risk_reasons, '[]'::jsonb)) > q.alerted_reasons) ORDER BY q.updated_at, q.request_id LIMIT 50`)).rows
      .map((r) => ({ ...entryOf(r), merchant_name: r.merchant_name as string }));
  }
  /** The bot posted the alert (13.9): when, and how many reasons it showed. */
  async alerted(id: string, b: Record<string, unknown>): Promise<QueueEntry> {
    const shown = whole(b.reasons) ?? 0;
    return this.tx(async (c) => {
      const row = await this.locked(c, id);
      if (!row.risk_flag) throw new QueueError(409, "not_flagged");
      const at = this.now();
      const r = (await c.query("UPDATE mq_requests SET alerted_at=COALESCE(alerted_at, $2), alerted_reasons=GREATEST(alerted_reasons, $3) WHERE request_id=$1 RETURNING *", [id, at, shown])).rows[0];
      await this.log(c, id, "bot", "risk_alerted", { reasons_shown: shown, again: !!row.alerted_at });
      return entryOf(r);
    });
  }
  /**
   * The monthly scope report (13.8, 20): per category the volume, the outcomes, failed verifications and the shop's wrong-target
   * refusals; every flagged request in full; and what could not be classified or completed. `month` is YYYY-MM (UTC).
   */
  async scopeReport(month: string): Promise<{ month: string; total: number; categories: Array<Record<string, unknown>>; flagged: QueueEntry[]; unclassified: QueueEntry[]; not_completed: QueueEntry[] }> {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new QueueError(400, "bad_month");
    const from = new Date(`${month}-01T00:00:00Z`), to = new Date(from); to.setUTCMonth(to.getUTCMonth() + 1);
    const rows = (await this.db.query("SELECT * FROM mq_requests WHERE created_at >= $1 AND created_at < $2 ORDER BY created_at, request_id", [from, to])).rows;
    const wrong = new Map<string, number>();
    for (const r of (await this.db.query("SELECT request_id, count(*) AS n FROM mq_audit_log WHERE event='shop_change_refused' AND detail->>'reason'='wrong_item' AND at >= $1 AND at < $2 AND request_id IS NOT NULL GROUP BY request_id", [from, to])).rows) wrong.set(r.request_id as string, Number(r.n));
    const by = new Map<string, Record<string, number>>();
    for (const r of rows) {
      const k = (r.category as string | null) ?? "(not classified)";
      const c = by.get(k) ?? { requests: 0, done: 0, failed: 0, needs_info: 0, cancelled: 0, expired: 0, open: 0, verification_failures: 0, wrong_target_refusals: 0, risk_flagged: 0 };
      c.requests!++;
      const st = r.status as string, res = r.result as Result | null;
      if (st === "delivered" || st === "done") c.done!++; else if (st === "failed" || st === "needs_info" || st === "cancelled" || st === "expired") c[st]!++; else c.open!++;
      // A change that was confirmed and then did not end as done and verified.
      if (r.type === "change_request" && r.merchant_decision === "confirmed" && (st === "failed" || st === "needs_info") && res?.verified !== true) c.verification_failures!++;
      c.wrong_target_refusals! += wrong.get(r.request_id as string) ?? 0;
      if (r.risk_flag) c.risk_flagged!++;
      by.set(k, c);
    }
    return {
      month, total: rows.length,
      categories: [...by.entries()].sort((a, b) => b[1].requests! - a[1].requests!).map(([category, c]) => ({ category, ...c })),
      flagged: rows.filter((r) => r.risk_flag).map(entryOf),
      unclassified: rows.filter((r) => !r.category).map(entryOf),
      not_completed: rows.filter((r) => r.status === "failed").map(entryOf),
    };
  }

  /** The first pass of a change request (7.2): what would change, written down for the merchant to confirm. Nothing has been changed. */
  async proposal(id: string, b: Record<string, unknown>): Promise<QueueEntry> {
    const p = proposalOf(b.proposal);
    if (!p) throw new QueueError(422, "bad_proposal");
    const n = MerchantQueue.noteOf(b);
    if (!n) throw new QueueError(422, "bad_classification");
    let why = "";
    const out = await this.tx(async (c) => {
      const row = await this.claimed(c, id, b.claim_token);
      if (!row) { why = "bad_claim"; return null; }
      if (row.phase !== "prepare") { why = "wrong_phase"; return null; }
      const heard = heardOf(row, b.heard);
      if (heard === false) { why = "heard_required"; return null; }
      const at = this.now();
      const r = (await c.query(
        "UPDATE mq_requests SET type='change_request', status='awaiting_confirmation', proposal=$2, merchant_decision='none', confirmation_expires_at=$3, claim_token=NULL, notify_seq=notify_seq+1, updated_at=$4, heard=COALESCE($5, heard) WHERE request_id=$1 RETURNING *",
        [id, JSON.stringify(p), new Date(at.getTime() + this.rules.confirmMinutes * 60_000), at, heard])).rows[0];
      await this.log(c, id, "agent", "proposal", { proposal: p, ...(heard ? { heard } : {}) });
      await this.note(c, id, row, n);
      return entryOf((await c.query("SELECT * FROM mq_requests WHERE request_id=$1", [id])).rows[0] ?? r);
    });
    if (!out) return this.refuse(id, "agent", "write_refused", { write: "proposal", reason: why }, why === "heard_required" ? 422 : 409, why);
    return out;
  }

  /**
   * The agent's outcome (7.1 to 7.4): done, needs_info (one question for the merchant) or failed (a plain reason).
   * "done" for a change is accepted only in the carrying-out pass, with the merchant's Confirm on the entry, and only as verified with
   * the values before and after (13.4). In the preparing pass "done" can only be the answer to a question.
   */
  async result(id: string, b: Record<string, unknown>): Promise<QueueEntry> {
    const outcome = b.outcome, r0 = b.result as Partial<Result> | undefined;
    const words = text(r0?.text, 4000);
    if ((outcome !== "done" && outcome !== "needs_info" && outcome !== "failed") || !plain(r0) || !words) throw new QueueError(422, "bad_result");
    if (b.type !== undefined && b.type !== "question" && b.type !== "change_request") throw new QueueError(422, "bad_result");
    const n = MerchantQueue.noteOf(b);
    if (!n) throw new QueueError(422, "bad_classification");
    const code = text(r0.error, 60);
    let why = "";
    const out = await this.tx(async (c) => {
      const row = await this.claimed(c, id, b.claim_token);
      if (!row) { why = "bad_claim"; return null; }
      const executing = row.phase === "execute";
      const heard = heardOf(row, b.heard);
      if (heard === false) { why = "heard_required"; return null; }
      let type = (b.type as string | undefined) ?? (row.type as string);
      let result: Result;
      if (outcome === "done") {
        if (executing) {
          if (row.merchant_decision !== "confirmed") { why = "not_confirmed"; return null; }
          if (r0.verified !== true || !plain(r0.before) || !plain(r0.after)) { why = "not_verified"; return null; }
          type = "change_request";
          result = { text: words, before: r0.before, after: r0.after, verified: true, error: null };
        } else {
          if (type === "change_request") { why = "confirmation_required"; return null; } // a change is never "done" without the merchant's Confirm
          type = "question";
          result = { text: words, before: null, after: null, verified: r0.verified === true, error: null };
        }
      } else {
        result = { text: words, before: plain(r0.before) ? r0.before : null, after: plain(r0.after) ? r0.after : null, verified: false, error: outcome === "failed" ? code ?? "failed" : code };
      }
      const r = (await c.query(
        "UPDATE mq_requests SET status=$2, type=$3, result=$4, claim_token=NULL, notify_seq=notify_seq+1, updated_at=$5, heard=COALESCE($6, heard) WHERE request_id=$1 RETURNING *",
        [id, outcome, type, JSON.stringify(result), this.now(), heard])).rows[0];
      await this.log(c, id, "agent", outcome, { result, phase: row.phase, ...(heard ? { heard } : {}) });
      await this.note(c, id, row, n);
      return entryOf((await c.query("SELECT * FROM mq_requests WHERE request_id=$1", [id])).rows[0] ?? r);
    });
    if (!out) return this.refuse(id, "agent", "write_refused", { write: "result", outcome, reason: why }, why === "bad_claim" ? 409 : 422, why);
    return out;
  }

  /** Keeps a voice note's recording with its request, and says where the agent reads it. */
  private async keepVoice(c: pg.PoolClient, id: string, message: number, v: { mime: string; duration_seconds: number; bytes: Buffer }): Promise<VoiceRef> {
    await c.query("INSERT INTO mq_request_voice (request_id, telegram_message_id, mime, duration_seconds, bytes, created_at) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING", [id, message, v.mime, v.duration_seconds, v.bytes, this.now()]);
    return { url: `/queue/requests/${id}/voice/${message}`, duration_seconds: v.duration_seconds, mime: v.mime };
  }
  /** A voice note's recording, for the agent. */
  async voice(id: string, message: number): Promise<{ mime: string; bytes: Buffer }> {
    const r = (await this.db.query("SELECT mime, bytes FROM mq_request_voice WHERE request_id=$1 AND telegram_message_id=$2", [id, message])).rows[0];
    if (!r) throw new QueueError(404, "not_found");
    return { mime: r.mime as string, bytes: r.bytes as Buffer };
  }

  // ---- both ----

  async get(id: string): Promise<QueueEntry> {
    const r = (await this.db.query("SELECT * FROM mq_requests WHERE request_id=$1", [id])).rows[0];
    if (!r) throw new QueueError(404, "not_found");
    return entryOf(r);
  }
  /** The audit trail, oldest first: of one request, or the latest rows of everything. */
  /**
   * The requests a merchant's reference stands for, newest first. A reference repeats across shops and across years, so a look-up
   * names the merchant too where it can; the answer shows the day with its year.
   */
  async byReference(reference: string, merchantId?: string): Promise<Array<{ request_id: string; merchant_id: string; reference_day: string }>> {
    const rows = (await this.db.query("SELECT request_id, merchant_id, to_char(reference_day, 'YYYY-MM-DD') AS reference_day FROM mq_requests WHERE reference=$1 AND ($2::text IS NULL OR merchant_id=$2) ORDER BY created_at DESC LIMIT 20", [reference.toUpperCase(), merchantId ?? null])).rows;
    return rows as Array<{ request_id: string; merchant_id: string; reference_day: string }>;
  }
  async audit(requestId?: string, limit = 200): Promise<Array<{ id: number; request_id: string | null; at: string; actor: string; event: string; detail: Record<string, unknown> }>> {
    const rows = requestId
      ? (await this.db.query("SELECT * FROM mq_audit_log WHERE request_id=$1 ORDER BY id", [requestId])).rows
      : (await this.db.query("SELECT * FROM (SELECT * FROM mq_audit_log ORDER BY id DESC LIMIT $1) t ORDER BY id", [limit])).rows;
    return rows.map((r) => ({ id: Number(r.id), request_id: r.request_id, at: iso(r.at)!, actor: r.actor, event: r.event, detail: r.detail }));
  }
  /** A token used for the other client's part (10.2): refused, and written down, since it should never happen in normal running. */
  async notAllowed(client: QueueClient, detail: Record<string, unknown>): Promise<void> { await this.log(this.db, /REQ-\d+/.exec(String(detail.path))?.[0] ?? null, client, "not_allowed", detail).catch(() => undefined); }
  /** A call with no token, or a wrong one (10.2). */
  async authFailed(detail: Record<string, unknown>): Promise<void> { await this.log(this.db, null, "system", "auth_failed", detail).catch(() => undefined); }
}

/** How long the watcher's number is kept before the database is asked again. */
export const WATCH_KEEP_MS = 2_000;
/**
 * QUEUE_WATCH_PATH switches the watcher's no-token address on and is the last part of it: /queue/watcher-revision/<QUEUE_WATCH_PATH>.
 * It must be long and random (32 or more of A-Z a-z 0-9 _ -) so the address cannot be guessed (brief v1.2, 10.2). Unset, too short
 * or with other characters: the address is not served at all.
 */
export const watchSegment = (env: Record<string, string | undefined>): string | null => { const v = env.QUEUE_WATCH_PATH?.trim() ?? ""; return /^[A-Za-z0-9_-]{32,128}$/.test(v) ? v : null; };
export const WATCH_PREFIX = "/queue/watcher-revision/";

/** The two tokens, from the server's settings. Both must be set, long, and different, or the queue's API is not served at all. */
export function queueTokens(env: NodeJS.ProcessEnv): { bot: string; agent: string } | null {
  const bot = env.QUEUE_BOT_TOKEN?.trim() ?? "", agent = env.QUEUE_AGENT_TOKEN?.trim() ?? "";
  return bot.length >= 32 && agent.length >= 32 && bot !== agent ? { bot, agent } : null;
}

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** The queue's API (brief 10.1), as an application of its own: it belongs to no shop, so no shop's routes can reach it. */
export async function buildQueueApp(o: {
  queue: MerchantQueue; tokens: { bot: string; agent: string }; trustProxy?: boolean; logger?: boolean;
  /**
   * Serve the watcher's address, GET /queue/watcher-revision/<this>, which needs no token and answers one number and nothing else
   * (revision). It is the one exception to "every call carries a token" (brief v1.2, 10.2). Not given: the address is not served.
   */
  watchSegment?: string | null;
  /** How long that number is kept before the database is asked again. For tests; the default is WATCH_KEEP_MS. */
  watchKeepMs?: number;
  /** More routes of the queue's own, added before it starts: the bot's Telegram address (queueBot.ts), which Telegram calls with a secret of its own. */
  before?: (app: FastifyInstance) => void | Promise<void>;
}): Promise<FastifyInstance> {
  const { queue, tokens } = o;
  const app = Fastify({ logger: o.logger ?? false, trustProxy: o.trustProxy ?? false, bodyLimit: 64 * 1024 });
  const who = new WeakMap<FastifyRequest, QueueClient>();
  const watchUrl = o.watchSegment ? WATCH_PREFIX + o.watchSegment : null;
  const watchPath = (url: string) => !!watchUrl && same(url.split("?")[0]!, watchUrl);

  app.addHook("onRequest", async (req, reply) => {
    if (req.url.startsWith("/queue/telegram/")) return; // Telegram's own calls: checked by their own secret, where they are handled
    if (req.method === "GET" && watchPath(req.url)) return; // the watcher's number: no token, and nothing in it to protect
    const h = String(req.headers.authorization ?? "");
    const token = h.startsWith("Bearer ") ? h.slice(7).trim() : "";
    const client: QueueClient | null = token && same(token, tokens.bot) ? "bot" : token && same(token, tokens.agent) ? "agent" : null;
    if (!client) {
      await queue.authFailed({ path: req.url.split("?")[0]!.slice(0, 120), method: req.method, ip: req.ip, had_token: !!token });
      return reply.code(401).send({ error: "unauthorized" });
    }
    who.set(req, client);
  });
  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof QueueError) return reply.code(err.http).send({ error: err.code, ...err.extra });
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status >= 400 && status < 500) return reply.code(status).send({ error: "bad_request" });
    app.log.error(err);
    return reply.code(500).send({ error: "server_error" });
  });
  app.setNotFoundHandler((_req, reply) => reply.code(404).send({ error: "not_found" }));

  /** Each call is one client's and only that client's: the other's token is refused here, before anything is read or written. */
  const only = (client: QueueClient) => async (req: FastifyRequest, reply: FastifyReply) => {
    if (who.get(req) === client) return;
    await queue.notAllowed(who.get(req)!, { path: req.url.split("?")[0]!.slice(0, 120), method: req.method });
    return reply.code(403).send({ error: "not_allowed_for_this_token" });
  };
  const body = (req: FastifyRequest) => (plain(req.body) ? req.body : {});
  type Id = { Params: { id: string } };

  // A voice note travels in the body, so these two take more than the rest (the recording is at most VOICE_MAX_BYTES, in base64).
  const roomy = Math.ceil(VOICE_MAX_BYTES * 1.4) + 16 * 1024;
  app.post("/queue/requests", { preHandler: only("bot"), bodyLimit: roomy }, async (req, reply) => {
    const { entry, created } = await queue.create(body(req));
    return reply.code(created ? 201 : 200).send(entry);
  });
  app.post("/queue/senders/check", { preHandler: only("bot") }, async (req) => ({ allowed: true, ...(await queue.checkSender(body(req))) }));
  app.post<Id>("/queue/requests/:id/decision", { preHandler: only("bot") }, async (req) => {
    const { entry, changed, stale } = await queue.decision(req.params.id, body(req));
    return { ...entry, changed, ...(stale ? { stale: true } : {}) };
  });
  app.post<Id>("/queue/requests/:id/followup", { preHandler: only("bot"), bodyLimit: roomy }, async (req) => {
    const { entry, changed } = await queue.followup(req.params.id, body(req));
    return { ...entry, changed };
  });
  app.post<Id>("/queue/requests/:id/delivered", { preHandler: only("bot") }, async (req) => queue.delivered(req.params.id, body(req)));

  app.post<Id>("/queue/requests/:id/claim", { preHandler: only("agent") }, async (req) => {
    const { entry, claim_token } = await queue.claim(req.params.id, body(req));
    return { ...entry, claim_token };
  });
  // Brief v1.3: the agent's category and risk flag for a request it holds; they are also taken with a proposal or a result.
  app.post<Id>("/queue/requests/:id/classify", { preHandler: only("agent") }, async (req) => queue.classify(req.params.id, body(req)));
  app.post<Id>("/queue/requests/:id/alerted", { preHandler: only("bot") }, async (req) => queue.alerted(req.params.id, body(req)));
  app.post<Id>("/queue/requests/:id/proposal", { preHandler: only("agent") }, async (req) => queue.proposal(req.params.id, body(req)));
  app.post<Id>("/queue/requests/:id/result", { preHandler: only("agent") }, async (req) => queue.result(req.params.id, body(req)));

  // Polling. The agent asks for work (?status=queued, which includes what is stuck); the bot asks what it still has to send
  // (?status=awaiting_delivery) or for one person's recent requests (?telegram_user_id=).
  app.get<{ Querystring: { status?: string; telegram_user_id?: string } }>("/queue/requests", async (req, reply) => {
    const client = who.get(req)!, q = req.query;
    if (client === "agent") {
      if (q.status !== "queued") { await queue.notAllowed("agent", { path: "/queue/requests", method: "GET", asked: String(q.status ?? "").slice(0, 40) }); return reply.code(403).send({ error: "not_allowed_for_this_token" }); }
      return { requests: await queue.work() };
    }
    if (q.status === "awaiting_delivery") return { requests: await queue.awaitingDelivery() };
    if (q.status === "awaiting_alert") return { requests: await queue.awaitingAlert() };
    const user = Number(q.telegram_user_id);
    if (q.telegram_user_id && Number.isSafeInteger(user)) return { requests: await queue.recentOf(user) };
    return reply.code(400).send({ error: "bad_request" });
  });
  app.get<Id>("/queue/requests/:id", async (req) => queue.get(req.params.id));
  // A voice note's recording: for the agent only, with its token like every other call.
  app.get<{ Params: { id: string; message: string } }>("/queue/requests/:id/voice/:message", { preHandler: only("agent") }, async (req, reply) => {
    const n = Number(req.params.message);
    if (!Number.isSafeInteger(n)) return reply.code(404).send({ error: "not_found" });
    const v = await queue.voice(req.params.id, n);
    return reply.header("cache-control", "no-store").type(v.mime).send(v.bytes);
  });

  // The watcher's number, as plain text: the number and nothing else. Anyone who knows the address may ask, so the answer is kept
  // for a moment: a flood of calls costs one look at the database every two seconds. A GET here changes nothing.
  if (watchUrl) {
    let kept: { at: number; n: number } | null = null;
    app.get(watchUrl, async (_req, reply) => {
      if (!kept || Date.now() - kept.at >= (o.watchKeepMs ?? WATCH_KEEP_MS)) kept = { at: Date.now(), n: await queue.revision() };
      return reply.header("cache-control", "no-store").type("text/plain; charset=utf-8").send(String(kept.n));
    });
  }

  await o.before?.(app);
  return app;
}
