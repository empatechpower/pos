import { createHash } from "node:crypto";
import type { Db } from "./db/pool.js";
import { authenticated, parseAlert, type ParsedAlert, type RawAlert } from "./paynowAlert.js";
import type { PaynowConfig } from "./paynowQr.js";

/** Where bank alerts come from. Gmail in production, a plain list in tests. */
export interface AlertMailbox {
  fetch(o: { sender: string; afterMs: number }): Promise<RawAlert[]>;
  /** Where the provider can do it: ask to be told of new mail at once (paynowPush.ts). Gives the mailbox's address and when the asking runs out (ms). */
  watch?(topic: string): Promise<{ address: string; expiresAt: number }>;
  /** Where the mailbox can do it by itself (IMAP): call `onMail` the moment mail arrives. Returns how to stop. */
  listen?(onMail: () => void): () => void;
}

/** Records the payment against the order. False when it cannot be applied (order gone, already paid, cancelled, or the amount is no longer what is owed). */
export type ApplyPayment = (o: { orderId: string; amountCents: number; paymentId: string; payer: string; matchedBy?: "reference" | "amount" }) => Promise<boolean>;

/**
 * After a QR times out we keep watching for its payment for this long, or until the customer asks for a new QR (which retires the old one).
 * A payment whose bank email arrives inside this window still pays the order the QR was for; later than that it waits for staff.
 */
export const PAY_GRACE_MS = 120_000;

export type AlertOutcome = "claimed" | "unassigned" | "duplicate" | "unauthenticated" | "unparsed" | "wrong_sender" | "other_account";

/**
 * One alert through the rules: sender, authentication, parse, dedupe, claim. The setups are every PayNow setup that reads this mailbox (the shop's
 * and each outlet's own): the alert's receiving account ending says which one it is for, and only a QR issued under that account can claim it.
 * The earliest-issued live QR with the same amount wins; nothing live means the unassigned pool, never a guess.
 * A forged or unreadable email is never stored, so it cannot use up a real bank reference.
 */
export async function processAlertFor(db: Db, merchantId: string, cfgs: PaynowConfig[], raw: RawAlert, apply: ApplyPayment, identify?: (a: ParsedAlert) => Promise<string | null>): Promise<AlertOutcome> {
  if (!cfgs.some((c) => !c.alertSender || raw.from.toLowerCase().includes(c.alertSender))) return "wrong_sender";
  if (!authenticated(raw.authResults)) { console.error(`[paynow] alert ${raw.id} failed DKIM/SPF/DMARC; ignored`); return "unauthenticated"; }
  const a = parseAlert(raw);
  if (!a) return "unparsed";
  // A mailbox that is one of a pair names the payment itself, so the same alert read from the other mailbox is the same payment.
  if (identify) { const id = await identify(a); if (id === null) return "duplicate"; a.bankRef = id; }
  const ins = await db.query(
    "INSERT INTO payment_alerts (merchant_id, bank_ref, amount_cents, payer_name, account_ending, email_id, email_date, auth_results, remarks, status) VALUES ($1,$2,$3,$4,$5,$6,to_timestamp($7/1000.0),$8,$9,'UNASSIGNED') ON CONFLICT (bank_ref) DO NOTHING RETURNING bank_ref",
    [merchantId, a.bankRef, a.amountCents, a.payerName, a.accountEnding, a.emailId, a.emailDate, a.authResults, a.remarks],
  );
  if (!ins.rowCount) return "duplicate";
  // A real alert for one cent proves the bank does send alerts for the smallest payments to a mailbox we read (UOB's own default
  // threshold is far higher, and then small payments would never be announced). Kept per account, with the date.
  if (a.amountCents === 1 && !raw.id.startsWith("sim-")) await noteAlertVerified(db, merchantId, a.accountEnding, a.emailDate).catch(() => undefined);
  // Which setups can this alert be for: the ones whose account it landed in, else the ones that name no account.
  const mine = cfgs.filter((c) => c.receivingAccountEnding === a.accountEnding);
  if (!mine.length && !cfgs.some((c) => !c.receivingAccountEnding)) {
    await db.query("UPDATE payment_alerts SET status='RESOLVED', resolution='another account' WHERE bank_ref=$1", [a.bankRef]);
    return "other_account";
  }
  // 1. The order's reference in the bank's remarks: certain. A reference we know is never guessed past: if it cannot be applied, staff decide.
  if (a.reference) {
    const e = (await db.query(
      "SELECT payment_id, order_id, amount_cents, state, receiving_account_ending, source, (state='WAITING' AND expires_at + ($4 * interval '1 millisecond') >= to_timestamp($3/1000.0)) AS live FROM payment_expectations WHERE merchant_id=$1 AND reference=$2",
      [merchantId, a.reference, a.emailDate, PAY_GRACE_MS],
    )).rows[0];
    const note = async (text: string) => void (await db.query("UPDATE payment_alerts SET resolution=$2 WHERE bank_ref=$1", [a.bankRef, text]));
    if (!e) { await note(`reference ${a.reference} is not one of ours`); return "unassigned"; }
    if (e.receiving_account_ending && e.receiving_account_ending !== a.accountEnding) { await note(`reference ${a.reference} was paid into another account`); return "unassigned"; }
    if (e.state === "PAID") { await note(`reference ${a.reference} was already paid`); return "unassigned"; }
    if (e.amount_cents !== a.amountCents) { await note(`reference ${a.reference} asked for a different amount`); return "unassigned"; }
    // A Soundbox's own keypad payment has no order behind it: once its QR has run out or been cancelled there is nothing the money
    // can safely be put on, so it goes to the pool for staff (Virtual Soundbox handbook 6.4). It is never claimed late by itself.
    if (e.source === "STANDALONE" && !e.live) { await note(`reference ${a.reference} was a Soundbox payment whose QR had already ended`); return "unassigned"; }
    // A QR that has expired, or was replaced by a newer one, can still be paid by reference: the reference names the order.
    const got = (await db.query("UPDATE payment_expectations SET state='PAID', claimed_by_bank_ref=$2, payer_name=$3, alert_email_id=$4, matched_by='reference', updated_at=now() WHERE payment_id=$1 AND state<>'PAID' RETURNING payment_id", [e.payment_id, a.bankRef, a.payerName, a.emailId])).rows[0];
    if (got && (await apply({ orderId: e.order_id, amountCents: a.amountCents, paymentId: `paynow:${a.bankRef}`, payer: a.payerName, matchedBy: "reference" }))) {
      await db.query("UPDATE payment_alerts SET status='CLAIMED', claimed_payment_id=$2, matched_by='reference' WHERE bank_ref=$1", [a.bankRef, e.payment_id]);
      return "claimed";
    }
    if (got) {
      await db.query("UPDATE payment_expectations SET state=$2, claimed_by_bank_ref=NULL, payer_name=NULL, alert_email_id=NULL, matched_by=NULL, updated_at=now() WHERE payment_id=$1", [e.payment_id, e.state]);
      await note("the order could not take it");
    }
    return "unassigned";
  }
  // 2. No reference (the bank leaves the remarks out): the earliest live QR for the same amount and account. Probable, not certain.
  const hit = (await db.query(
    `UPDATE payment_expectations SET state='PAID', claimed_by_bank_ref=$2, payer_name=$3, alert_email_id=$4, matched_by='amount', updated_at=now()
      WHERE payment_id = (SELECT payment_id FROM payment_expectations
                           WHERE merchant_id=$1 AND state='WAITING' AND amount_cents=$5
                             AND (receiving_account_ending IS NULL OR receiving_account_ending=$7)
                             AND issued_at <= to_timestamp($6/1000.0) AND expires_at + ($8 * interval '1 millisecond') >= to_timestamp($6/1000.0)
                           ORDER BY issued_at, seq LIMIT 1 FOR UPDATE SKIP LOCKED)
      RETURNING payment_id, order_id`,
    [merchantId, a.bankRef, a.payerName, a.emailId, a.amountCents, a.emailDate, a.accountEnding, PAY_GRACE_MS],
  )).rows[0];
  if (hit && (await apply({ orderId: hit.order_id, amountCents: a.amountCents, paymentId: `paynow:${a.bankRef}`, payer: a.payerName, matchedBy: "amount" }))) {
    await db.query("UPDATE payment_alerts SET status='CLAIMED', claimed_payment_id=$2, matched_by='amount' WHERE bank_ref=$1", [a.bankRef, hit.payment_id]);
    return "claimed";
  }
  if (hit) {
    // The order could not take it (already paid elsewhere, cancelled, changed). Let the QR go and send the money to staff.
    await db.query("UPDATE payment_expectations SET state='WAITING', claimed_by_bank_ref=NULL, payer_name=NULL, alert_email_id=NULL, matched_by=NULL, updated_at=now() WHERE payment_id=$1", [hit.payment_id]);
    await db.query("UPDATE payment_alerts SET resolution='the order could not take it' WHERE bank_ref=$1", [a.bankRef]);
  }
  return "unassigned";
}

/** One setup, one alert (a shop with a single PayNow account). */
export const processAlert = (db: Db, merchantId: string, cfg: PaynowConfig, raw: RawAlert, apply: ApplyPayment): Promise<AlertOutcome> => processAlertFor(db, merchantId, [cfg], raw, apply);

export interface PoolRow { bankRef: string; amountCents: number; payerName: string; emailDate: number; note: string | null }

/** Money that arrived with no live QR to match: staff assign it to an order or settle it another way. */
export async function listUnassigned(db: Db, merchantId: string): Promise<PoolRow[]> {
  const r = await db.query("SELECT bank_ref, amount_cents, payer_name, extract(epoch from email_date)*1000 AS ts, resolution FROM payment_alerts WHERE merchant_id=$1 AND status='UNASSIGNED' ORDER BY email_date", [merchantId]);
  return r.rows.map((x) => ({ bankRef: x.bank_ref, amountCents: x.amount_cents, payerName: x.payer_name ?? "", emailDate: Number(x.ts), note: x.resolution ?? null }));
}

/** Staff put an unassigned payment on an order. The order must be able to take exactly that amount. */
export async function assignUnassigned(db: Db, merchantId: string, bankRef: string, orderId: string, apply: ApplyPayment): Promise<"ok" | "not_found" | "not_applicable"> {
  const a = (await db.query("SELECT amount_cents, payer_name FROM payment_alerts WHERE merchant_id=$1 AND bank_ref=$2 AND status='UNASSIGNED' FOR UPDATE", [merchantId, bankRef])).rows[0];
  if (!a) return "not_found";
  if (!(await apply({ orderId, amountCents: a.amount_cents, paymentId: `paynow:${bankRef}`, payer: a.payer_name ?? "" }))) return "not_applicable";
  await db.query("UPDATE payment_alerts SET status='RESOLVED', resolution=$3 WHERE merchant_id=$1 AND bank_ref=$2", [merchantId, bankRef, `assigned to order ${orderId}`]);
  await db.query("UPDATE payment_expectations SET state='PAID', claimed_by_bank_ref=$3, updated_at=now() WHERE merchant_id=$1 AND order_id=$2 AND state='WAITING'", [merchantId, orderId, bankRef]);
  return "ok";
}

/** Staff settled it another way (refunded it, or it was not for us). */
export async function dismissUnassigned(db: Db, merchantId: string, bankRef: string, note: string): Promise<boolean> {
  const r = await db.query("UPDATE payment_alerts SET status='RESOLVED', resolution=$3 WHERE merchant_id=$1 AND bank_ref=$2 AND status='UNASSIGNED'", [merchantId, bankRef, note.slice(0, 200) || "dismissed"]);
  return !!r.rowCount;
}

/**
 * Watches the mailbox: every few seconds while any QR is live (or just expired, to allow for the bank's delay), once a minute otherwise.
 * Each look reaches back a little before the last one, so a gap in watching never loses an alert; the bank reference makes repeats harmless.
 */
export function startAlertWatch(o: { db: Db; merchantId: string; mailbox: AlertMailbox; load: () => Promise<PaynowConfig | null>; apply: ApplyPayment; now: () => number; liveMs?: number; idleMs?: number }): () => void {
  const liveMs = o.liveMs ?? 5_000;
  const idleMs = o.idleMs ?? 60_000;
  let stopped = false;
  let busy = false;
  let lastLook = 0;
  let lastCheck = 0;
  const seen = new Set<string>();
  const look = async () => {
    const cfg = await o.load();
    if (!cfg?.alertSender) return;
    const now = o.now();
    const live = (await o.db.query("SELECT 1 FROM payment_expectations WHERE merchant_id=$1 AND state='WAITING' AND expires_at > to_timestamp($2/1000.0) LIMIT 1", [o.merchantId, now - 2 * 60_000])).rowCount;
    if (!live && now - lastCheck < idleMs) return;
    lastCheck = now;
    const after = lastLook ? lastLook - 2 * 60_000 : now - 24 * 3_600_000;
    const mails = await o.mailbox.fetch({ sender: cfg.alertSender, afterMs: after });
    lastLook = now;
    for (const m of mails.sort((x, y) => Date.parse(x.date) - Date.parse(y.date))) {
      if (seen.has(m.id)) continue;
      seen.add(m.id);
      await processAlert(o.db, o.merchantId, cfg, m, o.apply);
    }
  };
  const timer = setInterval(() => {
    if (busy || stopped) return;
    busy = true;
    look().catch((e) => console.error("[paynow] mailbox look failed:", e?.message ?? e)).finally(() => { busy = false; });
  }, liveMs);
  return () => { stopped = true; clearInterval(timer); };
}

/** A mailbox to read, and every PayNow setup whose alerts arrive in it. */
export interface WatchTarget {
  key: string; mailbox: AlertMailbox; configs: PaynowConfig[];
  /** Set when this mailbox is one of a pair: since when (ms), and whether it is only ever a second mailbox. */
  pair?: { since: number; backupOnly: boolean };
}

const VERIFIED_KEY = "paynow_alert_verified";
/** Which receiving accounts have had a real one-cent alert reach us, and when (ms). */
export async function alertVerified(db: Db, merchantId: string): Promise<Record<string, number>> {
  const row = (await db.query("SELECT value FROM merchant_settings WHERE merchant_id=$1 AND key=$2", [merchantId, VERIFIED_KEY])).rows[0];
  return (row?.value as Record<string, number> | undefined) ?? {};
}
async function noteAlertVerified(db: Db, merchantId: string, accountEnding: string, at: number): Promise<void> {
  const all = await alertVerified(db, merchantId);
  if (all[accountEnding]) return;
  all[accountEnding] = at;
  await db.query("INSERT INTO merchant_settings (merchant_id, key, value) VALUES ($1,$2,$3::jsonb) ON CONFLICT (merchant_id, key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()", [merchantId, VERIFIED_KEY, JSON.stringify(all)]);
}

/**
 * What to call a payment read from a mailbox that is one of a pair. An alert with the bank's own transaction number keeps it. One
 * without (UOB) is known by what it says and by which one of those it is in this mailbox: the first alert reading "account 0915
 * received S$12.50 on 02 DEC 2026, 14:05, remarks X" in the Gmail and the first in the Outlook are one payment; a second in each is a
 * second payment. Alerts from before the pair was made keep their old name from the main mailbox and are passed over in the second,
 * so nothing already counted is counted again. Null = pass it over.
 */
export async function pairedIdentity(db: Db, merchantId: string, mailboxId: string, pair: { since: number; backupOnly: boolean }, a: ParsedAlert): Promise<string | null> {
  if (!a.noBankNumber) return a.bankRef;
  if (a.emailDate < pair.since) return pair.backupOnly ? null : a.bankRef;
  const fp = createHash("sha256").update([merchantId, a.accountEnding, a.amountCents, a.bankTime ?? new Date(Math.floor(a.emailDate / 60_000) * 60_000).toISOString(), (a.remarks ?? "").toUpperCase()].join("|")).digest("hex").slice(0, 32);
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`sighting/${merchantId}/${mailboxId}/${fp}`]);
    let n = (await client.query("SELECT occurrence FROM alert_sightings WHERE merchant_id=$1 AND mailbox_id=$2 AND email_id=$3", [merchantId, mailboxId, a.emailId])).rows[0]?.occurrence as number | undefined;
    if (n === undefined) {
      n = Number((await client.query("SELECT count(*) FROM alert_sightings WHERE merchant_id=$1 AND mailbox_id=$2 AND fingerprint=$3", [merchantId, mailboxId, fp])).rows[0].count) + 1;
      await client.query("INSERT INTO alert_sightings (merchant_id, mailbox_id, email_id, fingerprint, occurrence) VALUES ($1,$2,$3,$4,$5)", [merchantId, mailboxId, a.emailId, fp, n]);
    }
    await client.query("COMMIT");
    return `UOB:x:${fp}#${n}`;
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

/**
 * Watches every mailbox in use, each as `startAlertWatch` does one: every few seconds while any QR is live (or just expired), once a minute
 * otherwise. Each mailbox is read once however many outlets share it, and each alert is routed to the outlet whose account it landed in.
 */
export function startAlertWatchMulti(o: { db: Db; merchantId: string; targets: () => Promise<WatchTarget[]>; apply: ApplyPayment; now: () => number; liveMs?: number; idleMs?: number; graceMs?: number; onError?: (key: string, e: unknown) => void;
  /** Each read of each mailbox, worked or not (mailboxHealth.ts). */
  onLook?: (key: string, result: { ok: true } | { ok: false; error: string }) => Promise<void>;
  /** While nothing is read, each mailbox is still signed in to this often (reading no mail), so a broken one is known before a customer pays. */
  checkEveryMs?: number }): (() => void) & { lookNow: () => void } {
  const liveMs = o.liveMs ?? 5_000;
  // Nothing is read while no QR is live: the mailbox is looked at from the moment a QR is made until a short while after it runs out (the bank's email can be a few seconds behind).
  const idleMs = o.idleMs ?? Number.POSITIVE_INFINITY;
  const graceMs = o.graceMs ?? PAY_GRACE_MS;
  let stopped = false;
  let busy = false;
  let lastCheck = 0;
  const lastLook = new Map<string, number>();
  const checkEveryMs = o.checkEveryMs ?? Number.POSITIVE_INFINITY;
  let lastSignIn = o.now();
  const noted = (key: string, r: { ok: true } | { ok: false; error: string }) => o.onLook?.(key, r).catch(() => undefined);
  const seen = new Map<string, Set<string>>();
  const look = async () => {
    const now = o.now();
    const live = (await o.db.query("SELECT 1 FROM payment_expectations WHERE merchant_id=$1 AND state='WAITING' AND expires_at > to_timestamp($2/1000.0) LIMIT 1", [o.merchantId, now - graceMs])).rowCount;
    if (!live && now - lastCheck < idleMs) {
      if (now - lastSignIn < checkEveryMs) return;
      lastSignIn = now;
      // A sign-in check: each mailbox is opened and asked for nothing newer than now. Nothing is read, so nothing is matched.
      for (const t of await o.targets()) {
        const sender = t.configs.map((c) => c.alertSender).find((x): x is string => !!x);
        if (!sender) continue;
        try { await t.mailbox.fetch({ sender, afterMs: now }); await noted(t.key, { ok: true }); }
        catch (e) { await noted(t.key, { ok: false, error: String((e as Error)?.message ?? e) }); }
      }
      return;
    }
    lastSignIn = now;
    lastCheck = now;
    for (const t of await o.targets()) {
      try {
        const senders = [...new Set(t.configs.map((c) => c.alertSender).filter((x): x is string => !!x))];
        if (!senders.length) continue;
        const after = lastLook.get(t.key) ? lastLook.get(t.key)! - 2 * 60_000 : now - 24 * 3_600_000;
        const done = seen.get(t.key) ?? seen.set(t.key, new Set()).get(t.key)!;
        const mails: RawAlert[] = [];
        for (const sender of senders) mails.push(...(await t.mailbox.fetch({ sender, afterMs: after })));
        lastLook.set(t.key, now);
        await noted(t.key, { ok: true });
        for (const m of mails.sort((x, y) => Date.parse(x.date) - Date.parse(y.date))) {
          if (done.has(m.id)) continue;
          done.add(m.id);
          await processAlertFor(o.db, o.merchantId, t.configs, m, o.apply, t.pair ? (a) => pairedIdentity(o.db, o.merchantId, t.key, t.pair!, a) : undefined);
        }
      } catch (e) {
        (o.onError ?? ((k, err) => console.error(`[paynow] mailbox ${k} look failed:`, (err as Error)?.message ?? err)))(t.key, e);
        await noted(t.key, { ok: false, error: String((e as Error)?.message ?? e) });
      }
    }
  };
  // A look asked for while one is running is not lost: it runs straight after (the mail it was asked for may have landed mid-look).
  let again = false;
  const run = (asked = false) => {
    if (stopped) return;
    if (busy) { if (asked) again = true; return; }
    busy = true;
    look().catch((e) => console.error("[paynow] mailbox look failed:", e?.message ?? e)).finally(() => { busy = false; if (again) { again = false; run(); } });
  };
  const timer = setInterval(run, liveMs);
  /** Look now, not at the next tick: the provider said new mail has arrived. Reads only what a timed look would (nothing while no QR is live). */
  return Object.assign(() => { stopped = true; clearInterval(timer); }, { lookNow: () => run(true) });
}

/** A mailbox that holds what it is given. For tests and for trying the screens with no bank. */
export class MemoryMailbox implements AlertMailbox {
  messages: RawAlert[] = [];
  async fetch(): Promise<RawAlert[]> { return [...this.messages]; }
}

const b64 = (s: string) => Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
const strip = (h: string) => h.replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();

type GPart = { mimeType?: string; body?: { data?: string }; parts?: GPart[] };
function gmailText(p: GPart): string {
  if (p.mimeType === "text/plain" && p.body?.data) return b64(p.body.data);
  for (const c of p.parts ?? []) { const t = gmailText(c); if (t) return t; }
  if (p.mimeType === "text/html" && p.body?.data) return strip(b64(p.body.data));
  return "";
}

/** Reads the shop's alert mailbox over Gmail's API. The refresh token lives only on the server. Not yet tried against a real mailbox. */
export class GmailMailbox implements AlertMailbox {
  private token: { value: string; until: number } | null = null;
  constructor(private cred: { clientId: string; clientSecret: string; refreshToken: string }, private doFetch: typeof fetch = fetch) {}

  private async access(): Promise<string> {
    if (this.token && this.token.until > Date.now() + 30_000) return this.token.value;
    const r = await this.doFetch("https://oauth2.googleapis.com/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ client_id: this.cred.clientId, client_secret: this.cred.clientSecret, refresh_token: this.cred.refreshToken, grant_type: "refresh_token" }) });
    if (!r.ok) throw new Error(`google sign-in refused (${r.status})`);
    const j = (await r.json()) as { access_token: string; expires_in: number };
    this.token = { value: j.access_token, until: Date.now() + j.expires_in * 1000 };
    return j.access_token;
  }

  /** Ask Gmail to post to the Pub/Sub topic whenever mail lands in the inbox. Lasts seven days; asking again renews it. */
  async watch(topic: string): Promise<{ address: string; expiresAt: number }> {
    const t = await this.access();
    const headers = { authorization: `Bearer ${t}`, "content-type": "application/json" };
    const w = await this.doFetch("https://gmail.googleapis.com/gmail/v1/users/me/watch", { method: "POST", headers, body: JSON.stringify({ topicName: topic, labelIds: ["INBOX"], labelFilterBehavior: "include" }) });
    if (!w.ok) throw new Error(`gmail refused to watch (${w.status})`);
    const expiresAt = Number(((await w.json()) as { expiration?: string }).expiration ?? 0);
    const p = await this.doFetch("https://gmail.googleapis.com/gmail/v1/users/me/profile", { headers });
    if (!p.ok) throw new Error(`gmail refused (${p.status})`);
    return { address: String(((await p.json()) as { emailAddress?: string }).emailAddress ?? ""), expiresAt };
  }

  async fetch(o: { sender: string; afterMs: number }): Promise<RawAlert[]> {
    const t = await this.access();
    const get = async (path: string) => {
      const r = await this.doFetch(`https://gmail.googleapis.com/gmail/v1/users/me/${path}`, { headers: { authorization: `Bearer ${t}` } });
      if (!r.ok) throw new Error(`gmail refused (${r.status})`);
      return r.json() as Promise<any>;
    };
    const q = encodeURIComponent(`from:${o.sender} after:${Math.floor(o.afterMs / 1000)}`);
    const list = (await get(`messages?q=${q}&maxResults=50`)).messages as { id: string }[] | undefined;
    const out: RawAlert[] = [];
    for (const m of list ?? []) {
      const full = await get(`messages/${m.id}?format=full`);
      const hs = (full.payload?.headers ?? []) as { name: string; value: string }[];
      const h = (n: string) => hs.filter((x) => x.name.toLowerCase() === n).map((x) => x.value);
      out.push({ id: m.id, from: h("from")[0] ?? "", subject: h("subject")[0] ?? "", date: h("date")[0] ?? "", authResults: h("authentication-results").join(" ; "), body: gmailText(full.payload ?? {}) });
    }
    return out;
  }
}
