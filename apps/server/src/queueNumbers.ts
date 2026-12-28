import { QUEUE_STYLES, collectionNumber, runningNumber, type QueueStyle } from "@pos/core";
import type { Db } from "./db/pool.js";

/**
 * Queue numbers for customers' own orders (QR ordering, the kiosk), given by the server at the moment an order is confirmed and never
 * before (TengSern, 28 Dec 2026): an unpaid or abandoned order uses no number, so the kitchen sees the numbers in the order they were given.
 * The outlet chooses the style: a running number that restarts each day, or the last 3 digits of the customer's phone number.
 */
export const DEFAULT_QUEUE_STYLE: QueueStyle = "running";
export const queueStyleOf = (v: unknown): QueueStyle | null => (QUEUE_STYLES as readonly unknown[]).includes(v) ? (v as QueueStyle) : null;

const singaporeDay = (now = Date.now()) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Singapore" }).format(now);

export class QueueNumbers {
  private chain: Promise<unknown> = Promise.resolve();
  private memory = new Map<string, number>();
  constructor(private db: Db | undefined, private merchantId: string) {}

  /** One at a time, so two orders confirmed together never share a number. */
  serially<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.chain.then(fn, fn);
    this.chain = p.catch(() => undefined);
    return p;
  }

  async style(outletId: string): Promise<QueueStyle> {
    if (!this.db) return DEFAULT_QUEUE_STYLE;
    const r = await this.db.query("SELECT queue_style FROM outlets WHERE merchant_id=$1 AND id=$2", [this.merchantId, outletId]);
    return queueStyleOf(r.rows[0]?.queue_style) ?? DEFAULT_QUEUE_STYLE;
  }

  /** Numbers of this outlet's orders still in progress. A completed or cancelled order frees its number for the next customer. */
  private async taken(outletId: string): Promise<Set<string>> {
    if (!this.db) return new Set();
    const r = await this.db.query(
      `SELECT o.body->>'queueNumber' AS q FROM events o
       WHERE o.merchant_id=$1 AND o.outlet_id=$2 AND o.type IN ('OrderOpened','QueueNumberSet') AND o.body->>'queueNumber' IS NOT NULL
         AND o.created_at >= now() - interval '24 hours'
         AND NOT EXISTS (SELECT 1 FROM events s WHERE s.merchant_id=o.merchant_id AND s.order_id=o.order_id AND s.type='StageSet' AND s.body->>'stage' IN ('completed','cancelled'))`,
      [this.merchantId, outletId],
    );
    return new Set(r.rows.map((x) => x.q as string));
  }

  /** 001, 002… 999 and round again, for the outlet, restarting each day (Singapore). Atomic in the database. */
  private async running(outletId: string): Promise<string> {
    const day = singaporeDay();
    if (!this.db) { const k = `${outletId}:${day}`, n = (this.memory.get(k) ?? 0) + 1; this.memory.set(k, n); return runningNumber(n); }
    const r = await this.db.query(
      `INSERT INTO counters (merchant_id, name, day, value) VALUES ($1,$2,$3,1)
       ON CONFLICT (merchant_id, name, day) DO UPDATE SET value = counters.value + 1 RETURNING value`,
      [this.merchantId, `queue:${outletId}`, day],
    );
    return runningNumber(Number(r.rows[0].value));
  }

  /**
   * A temporary number for an order that was just created: U-1, U-2… for the outlet, restarting each day. It is only for finding the
   * order before it is paid, so every order takes one, and it has nothing to do with the kitchen's sequence.
   */
  async temp(outletId: string): Promise<string> {
    const day = singaporeDay();
    if (!this.db) { const k = `temp:${outletId}:${day}`, n = (this.memory.get(k) ?? 0) + 1; this.memory.set(k, n); return `U-${n}`; }
    const r = await this.db.query(
      `INSERT INTO counters (merchant_id, name, day, value) VALUES ($1,$2,$3,1)
       ON CONFLICT (merchant_id, name, day) DO UPDATE SET value = counters.value + 1 RETURNING value`,
      [this.merchantId, `temp:${outletId}`, day],
    );
    return `U-${Number(r.rows[0].value)}`;
  }

  /**
   * The next number for an order at this outlet. Phone style: the last 3 digits, with A, B… while another order in progress holds them;
   * a customer who gave no phone number gets the running number. A running number that an order in progress already shows (a phone
   * number can end in 101, and after 999 the count comes round again) is passed over. Call inside serially().
   */
  async next(outletId: string, phone: string | undefined): Promise<string> {
    const taken = await this.taken(outletId);
    if ((await this.style(outletId)) === "phone") { const n = collectionNumber(phone, taken); if (n) return n; }
    for (let i = 0; i < 999; i++) { const n = await this.running(outletId); if (!taken.has(n)) return n; }
    return this.running(outletId);
  }
}
