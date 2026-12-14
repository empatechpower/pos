import { authHeader } from "./auth";

/**
 * A ticket cancelled before it was sent or paid leaves no order behind, so nothing would show that it ever existed. Kickoff C8.2 (LOCKED):
 * a void or cancel before payment records the reason and who did it. The till keeps each one here and reports it at once, or at the next
 * sync when there is no connection; the server writes it to the audit log.
 */
export interface CancelledTicket {
  /** Why, from the list, and anything typed. */
  reason: string;
  note?: string;
  /** Who was signed in. */
  byCode: string;
  byName: string;
  /** The manager who allowed it, when the person at the till may not cancel a ticket alone. */
  approvedBy?: string;
  approvedByName?: string;
  items: number;
  totalCents: number;
  orderType: string;
  table?: string;
  /** What was on it, as the ticket showed it (up to 20 lines). */
  lines: string[];
  /** Only the unsent items of an order already sent were taken off; the order itself stays. */
  unsentOnly?: boolean;
  orderId?: string;
  at: number;
}
/** The reasons offered. "Other" asks for a few words. */
export const CANCEL_REASONS = ["Wrong order", "Customer left", "Duplicate", "Other"] as const;
/** The reasons this shop offers: its own list when it has one (Settings, Discounts and price changes), else the built-in one; "Other" always last. */
export const cancelReasons = (own?: readonly string[]): string[] => (own?.length ? [...own.filter((r) => r.toLowerCase() !== "other"), "Other"] : [...CANCEL_REASONS]);

const LS = "pos.cancelLog";
const queued = (): CancelledTicket[] => { try { return JSON.parse(localStorage.getItem(LS) ?? "[]") as CancelledTicket[]; } catch { return []; } };

export function logCancelled(t: CancelledTicket): void {
  try { localStorage.setItem(LS, JSON.stringify([...queued(), t].slice(-200))); } catch { /* storage full: the ticket is still cancelled */ }
  void syncCancelLog();
}

let busy = false;
/** Report what is waiting. What the server took is dropped; the rest waits for the next sync. */
export async function syncCancelLog(): Promise<void> {
  if (busy || !authHeader().authorization) return;
  const q = queued();
  if (!q.length) return;
  busy = true;
  try {
    const r = await fetch("/api/till/cancelled", { method: "POST", headers: { "content-type": "application/json", ...authHeader() }, body: JSON.stringify({ tickets: q }) });
    if (r.ok) localStorage.setItem(LS, JSON.stringify(queued().slice(q.length)));
  } catch { /* no connection: kept for later */ } finally { busy = false; }
}
