import { audit } from "./auth.js";
import type { Db } from "./db/pool.js";

/**
 * Retention (owner, 8 Dec 2026).
 *
 * (a) Audit records: never deleted (the database refuses it, see 113_retention.sql). The past five years are active in the system;
 *     older records are to be archived to safe storage and stay retrievable.
 * (b) All other storage and documents, the text read from delivery slips included: kept six months by default. A review once a month
 *     deletes whatever is older, unless the merchant is on a higher storage tier (a longer period, set by Rezein).
 *
 * Orders, payments, refunds and the credit, points and stock ledgers are the shop's books, not documents: the review never touches them.
 */
export const DEFAULT_KEEP_MONTHS = 6;
export const MAX_KEEP_MONTHS = 120;
export const AUDIT_ACTIVE_YEARS = 5;
const KEY = "retention.months";

/** The documents the monthly review covers: a name for people, and how to delete one merchant's rows older than a moment. */
export const DOCUMENT_KINDS: ReadonlyArray<{ key: string; label: string; purge: string }> = [
  { key: "delivery_slips", label: "Delivery slips (the text read from a photo; the photo itself is never stored)", purge: "DELETE FROM delivery_slips WHERE merchant_id=$1 AND created_at < $2" },
];

export const cleanKeepMonths = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) && v >= DEFAULT_KEEP_MONTHS && v <= MAX_KEEP_MONTHS ? v : null);

/** How many months this merchant's documents are kept: six, or more on a higher storage tier. */
export async function keepMonths(db: Db, merchantId: string): Promise<number> {
  const r = await db.query("SELECT value FROM merchant_settings WHERE merchant_id=$1 AND key=$2", [merchantId, KEY]);
  return cleanKeepMonths(r.rows[0]?.value) ?? DEFAULT_KEEP_MONTHS;
}

export async function setKeepMonths(db: Db, merchantId: string, months: number): Promise<void> {
  await db.query("INSERT INTO merchant_settings (merchant_id, key, value) VALUES ($1,$2,$3::jsonb) ON CONFLICT (merchant_id, key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()", [merchantId, KEY, JSON.stringify(months)]);
}

const monthOf = (d: Date) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
export function cutoffFor(now: Date, months: number): Date {
  const c = new Date(now);
  c.setUTCMonth(c.getUTCMonth() - months);
  return c;
}

export interface Review { month: string; keepMonths: number; cutoff: string; deleted: Record<string, number>; ranAt?: string }

/**
 * This month's review for one merchant. It runs once a month however often it is asked: the first call of the month deletes what is past
 * the period and writes down what it removed (in the review list and in the audit log); later calls that month do nothing and return null.
 */
export async function runMonthlyReview(db: Db, merchantId: string, now = new Date()): Promise<Review | null> {
  const months = await keepMonths(db, merchantId);
  const cutoff = cutoffFor(now, months);
  const month = monthOf(now);
  const claimed = await db.query("INSERT INTO retention_reviews (merchant_id, month, keep_months, cutoff) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING month", [merchantId, month, months, cutoff]);
  if (!claimed.rows.length) return null;
  const deleted: Record<string, number> = {};
  for (const k of DOCUMENT_KINDS) deleted[k.key] = (await db.query(k.purge, [merchantId, cutoff])).rowCount ?? 0;
  await db.query("UPDATE retention_reviews SET deleted=$3::jsonb WHERE merchant_id=$1 AND month=$2", [merchantId, month, JSON.stringify(deleted)]);
  await audit(db, merchantId, null, "retention.review", { month, keepMonths: months, cutoff: cutoff.toISOString(), deleted });
  return { month, keepMonths: months, cutoff: cutoff.toISOString(), deleted };
}

/** What is kept and for how long, with the last reviews: for the merchant's own settings page and for Rezein. */
export async function retentionView(db: Db, merchantId: string): Promise<{ keepMonths: number; defaultMonths: number; auditActiveYears: number; documents: Array<{ key: string; label: string }>; reviews: Review[] }> {
  const rows = (await db.query("SELECT month, keep_months, cutoff, deleted, ran_at FROM retention_reviews WHERE merchant_id=$1 ORDER BY month DESC LIMIT 12", [merchantId])).rows;
  return {
    keepMonths: await keepMonths(db, merchantId), defaultMonths: DEFAULT_KEEP_MONTHS, auditActiveYears: AUDIT_ACTIVE_YEARS,
    documents: DOCUMENT_KINDS.map(({ key, label }) => ({ key, label })),
    reviews: rows.map((r) => ({ month: r.month as string, keepMonths: Number(r.keep_months), cutoff: new Date(r.cutoff).toISOString(), deleted: r.deleted as Record<string, number>, ranAt: new Date(r.ran_at).toISOString() })),
  };
}
