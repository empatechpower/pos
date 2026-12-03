import { audit } from "./auth.js";
import type { Db } from "./db/pool.js";
import { allPaynowConfigs } from "./paynow.js";

/**
 * A PayNow alert mailbox that stops signing in. Payments are confirmed from the bank's emails, so a mailbox that cannot be read means
 * payments are not confirmed by themselves, and nobody would know until a customer stood at the counter waiting. (The boss turning on
 * two-step sign-in, a changed or deleted app password, or Microsoft access taken away all do this.)
 *
 * Every read of a mailbox is noted here, and so is a quiet sign-in check every 15 minutes while no QR is showing (paynowMatcher.ts).
 * After 3 failed reads in a row over at least 2 minutes (so one slow moment says nothing), managers are told once, in plain words: which
 * mailbox, since when, why, whether the other mailbox of the pair still covers payments, and what to do. They are told once more when
 * it works again. While it is down, the till shows a warning for the outlets it serves (mailboxProblems).
 */
export const FAILS_BEFORE_ALERT = 3;
export const MIN_DOWN_MS = 2 * 60_000;
export const CHECK_EVERY_MS = 15 * 60_000;

/** What went wrong, for the owner rather than for an engineer. */
export function plainMailboxFault(message: string): string {
  const m = message.toLowerCase();
  if (/authenticationfailed|invalid credentials|auth.*fail|login failed|535|application-specific password|invalid_grant|unauthorized|401|consent|revoked|expired/.test(m)) return "the sign-in was refused: the password or app password was changed or deleted, two-step sign-in was turned on, or Rezein's access was removed";
  if (/secret key|cannot be opened/.test(m)) return "the saved password cannot be opened on this server";
  if (/timed? ?out|etimedout|econnrefused|enotfound|eai_again|ehostunreach|network|socket/.test(m)) return "the mail server could not be reached";
  return message.slice(0, 160) || "it could not be read";
}

const hm = (t: number) => new Date(t).toLocaleTimeString("en-SG", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Singapore" });

export interface MailboxHealthDeps { db: Db; merchantId: string; env: NodeJS.ProcessEnv; notify: (text: string) => Promise<void> }

/** Which PayNow setups read this mailbox, and the other mailbox of its pair (when it has one) with whether that one is working. */
async function servedBy(d: MailboxHealthDeps, key: string): Promise<{ shops: string[]; partner: { label: string; ok: boolean } | null }> {
  const uses = (await allPaynowConfigs(d.db, d.merchantId, d.env)).filter((x) => x.config.mailboxId === key || x.config.backupMailboxId === key);
  const shops = [...new Set(uses.map((x) => x.config.displayName))];
  const otherId = uses.map((x) => (x.config.mailboxId === key ? x.config.backupMailboxId : x.config.mailboxId)).find((x): x is string => !!x);
  if (!otherId) return { shops, partner: null };
  const o = (await d.db.query("SELECT label, last_error, alerted_at FROM mailboxes WHERE merchant_id=$1 AND id=$2", [d.merchantId, otherId])).rows[0];
  return { shops, partner: o ? { label: String(o.label), ok: !o.last_error && !o.alerted_at } : null };
}

/** Note one read (or sign-in check) of a saved mailbox. Tells managers when it has been failing long enough, and when it works again. */
export async function noteMailboxLook(d: MailboxHealthDeps, key: string, result: { ok: true } | { ok: false; error: string }, nowMs: number): Promise<void> {
  if (key === "default") return; // the server's own Gmail (first merchant only) is watched in its logs
  const at = new Date(nowMs);
  if (result.ok) {
    const r = await d.db.query(
      `UPDATE mailboxes m SET last_ok_at=$3, last_error=NULL, failing_since=NULL, fail_count=0, alerted_at=NULL
         FROM (SELECT alerted_at FROM mailboxes WHERE merchant_id=$1 AND id=$2) o
        WHERE m.merchant_id=$1 AND m.id=$2 RETURNING o.alerted_at, m.label, m.username`, [d.merchantId, key, at]);
    const row = r.rows[0];
    if (row?.alerted_at) {
      await audit(d.db, d.merchantId, null, "paynow.mailbox_back", { mailbox: key, label: row.label });
      await d.notify(`PayNow alert mailbox "${row.label}" (${row.username}) is working again. Payments are confirmed by themselves again.`).catch(() => undefined);
    }
    return;
  }
  const r = await d.db.query(
    `UPDATE mailboxes SET last_error=$3, failing_since=COALESCE(failing_since, $4), fail_count=fail_count+1
      WHERE merchant_id=$1 AND id=$2 RETURNING fail_count, failing_since, alerted_at, label, username`, [d.merchantId, key, result.error.slice(0, 300), at]);
  const row = r.rows[0];
  if (!row || row.alerted_at || row.fail_count < FAILS_BEFORE_ALERT || nowMs - new Date(row.failing_since).getTime() < MIN_DOWN_MS) return;
  // Told once: only the read that sets alerted_at says it.
  const claimed = await d.db.query("UPDATE mailboxes SET alerted_at=$3 WHERE merchant_id=$1 AND id=$2 AND alerted_at IS NULL RETURNING id", [d.merchantId, key, at]);
  if (!claimed.rowCount) return;
  const since = new Date(row.failing_since).getTime();
  const cause = plainMailboxFault(result.error);
  const { shops, partner } = await servedBy(d, key);
  const where = shops.length ? ` (PayNow for ${shops.join(", ")})` : "";
  const effect = partner?.ok
    ? `Payments are still confirmed from the other mailbox, "${partner.label}", but there is no spare until this is fixed.`
    : "PayNow payments are NOT being confirmed by themselves: before handing anything over, staff must see the payment as successful on the customer's phone.";
  const fix = /refused/.test(cause) ? " To fix: make a new app password (Gmail) or sign Rezein in again (Outlook), enter it for this mailbox, and press Test connection." : "";
  await audit(d.db, d.merchantId, null, "paynow.mailbox_down", { mailbox: key, label: row.label, since: new Date(since).toISOString(), cause, error: result.error.slice(0, 300) });
  await d.notify(`PayNow alert mailbox "${row.label}" (${row.username})${where} cannot be read since ${hm(since)}: ${cause}. ${effect}${fix}`).catch(() => undefined);
}

/** `base`: the shop-wide PayNow setup reads it (every outlet without a setup of its own); `outlets`: outlets whose own setup reads it. */
export interface MailboxProblem { mailboxId: string; label: string; since: number; cause: string; covered: boolean; base: boolean; outlets: string[] }

/**
 * Mailboxes managers have been told about and that are still down, with whose payments they serve and whether the other mailbox of
 * the pair still covers them.
 */
export async function mailboxProblems(db: Db, merchantId: string, env: NodeJS.ProcessEnv): Promise<MailboxProblem[]> {
  const rows = (await db.query("SELECT id, label, failing_since, last_error FROM mailboxes WHERE merchant_id=$1 AND alerted_at IS NOT NULL ORDER BY failing_since", [merchantId])).rows;
  if (!rows.length) return [];
  const configs = await allPaynowConfigs(db, merchantId, env);
  const down = new Set(rows.map((r) => r.id as string));
  return rows.map((r) => {
    const uses = configs.filter((x) => x.config.mailboxId === r.id || x.config.backupMailboxId === r.id);
    const covered = uses.length > 0 && uses.every((x) => { const other = x.config.mailboxId === r.id ? x.config.backupMailboxId : x.config.mailboxId; return !!other && !down.has(other); });
    return { mailboxId: r.id, label: r.label, since: new Date(r.failing_since).getTime(), cause: plainMailboxFault(String(r.last_error ?? "")), covered, base: uses.some((x) => x.outletId === null), outlets: uses.map((x) => x.outletId).filter((x): x is string => !!x) };
  });
}

/** Whether a problem concerns the payments of this outlet. `own` = the outlets that have a PayNow setup of their own. */
export const problemAtOutlet = (p: MailboxProblem, outletId: string, own: ReadonlySet<string>): boolean => p.outlets.includes(outletId) || (p.base && !own.has(outletId));
