import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { audit, canDo, checkStaffPin, type Permission } from "./auth.js";
import type { Db } from "./db/pool.js";

/** What a cashier may do alone. Anything beyond it needs a manager's PIN. Managers and owners are not limited. */
export interface DiscountPolicy {
  /** The largest percentage a cashier may take off alone (0 = none). */
  cashierMaxPercent: number;
  /** The largest fixed amount, in cents, a cashier may take off alone (0 = none). */
  cashierMaxAmountCents: number;
  /** Changing a line's price by hand always needs a manager (the safe default). */
  overrideNeedsManager: boolean;
  /** An open-price item: the highest price a cashier may type alone. Above it a manager approves. */
  openPriceMaxCents: number;
  /** The shop's own list of reasons a discount can be given for (reason codes). Missing = the built-in list. "Other" is always offered after them. */
  reasons?: string[];
  /** Reasons that are a set discount: the reason's name and the percentage it always takes off the bill (1 to 100), e.g. "EV10" = 10. A reason not named here asks for the amount. */
  fixed?: Record<string, number>;
  /** The shop's own reasons for cancelling a ticket (Kickoff C8: a merchant-editable list plus free text). Missing = the built-in list. "Other" (typed) is always offered after them. */
  cancelReasons?: string[];
}
/** The set percentages, kept only for reasons on the list and only whole numbers from 1 to 100. */
export function cleanFixed(v: unknown, reasons: readonly string[]): Record<string, number> {
  const out: Record<string, number> = {};
  if (!v || typeof v !== "object" || Array.isArray(v)) return out;
  for (const [k, n] of Object.entries(v as Record<string, unknown>)) {
    const name = reasons.find((r) => r.toLowerCase() === k.replace(/\s+/g, " ").trim().toLowerCase());
    if (name && Number.isInteger(n) && (n as number) >= 1 && (n as number) <= 100) out[name] = n as number;
  }
  return out;
}
/** Up to 12 reasons, each a short line; blanks and repeats are dropped. Null when it is not a list of text. */
export function cleanReasons(v: unknown): string[] | null {
  if (!Array.isArray(v) || v.length > 30 || !v.every((x) => typeof x === "string")) return null;
  const out: string[] = [];
  for (const x of v as string[]) { const t = x.replace(/\s+/g, " ").trim().slice(0, 40); if (t && t.toLowerCase() !== "other" && !out.some((o) => o.toLowerCase() === t.toLowerCase())) out.push(t); }
  return out.slice(0, 12);
}

export const DEFAULT_POLICY: DiscountPolicy = { cashierMaxPercent: 10, cashierMaxAmountCents: 500, overrideNeedsManager: true, openPriceMaxCents: 5000 };

export async function loadPolicy(db: Db | null, merchantId: string): Promise<DiscountPolicy> {
  const r = db ? (await db.query("SELECT value FROM merchant_settings WHERE merchant_id=$1 AND key='discounts'", [merchantId])).rows[0] : undefined;
  const v = r?.value ?? {};
  const int = (x: unknown, d: number, max: number) => (Number.isInteger(x) && (x as number) >= 0 ? Math.min(x as number, max) : d);
  return { cashierMaxPercent: int(v.cashierMaxPercent, DEFAULT_POLICY.cashierMaxPercent, 100), cashierMaxAmountCents: int(v.cashierMaxAmountCents, DEFAULT_POLICY.cashierMaxAmountCents, 1_000_000), overrideNeedsManager: v.overrideNeedsManager === undefined ? DEFAULT_POLICY.overrideNeedsManager : !!v.overrideNeedsManager, openPriceMaxCents: int(v.openPriceMaxCents, DEFAULT_POLICY.openPriceMaxCents, 10_000_000), ...(cleanReasons(v.reasons)?.length ? { reasons: cleanReasons(v.reasons)!, ...(Object.keys(cleanFixed(v.fixed, cleanReasons(v.reasons)!)).length ? { fixed: cleanFixed(v.fixed, cleanReasons(v.reasons)!) } : {}) } : {}), ...(cleanReasons(v.cancelReasons)?.length ? { cancelReasons: cleanReasons(v.cancelReasons)! } : {}) };
}

/**
 * The shop's rules for discounts and price changes, and a way for a cashier's till to get a manager's approval (their staff code and PIN,
 * checked with the same lockout as signing in). The till stamps the approval onto the discount, so the order itself records who allowed it.
 */
export function registerDiscountPolicy(app: FastifyInstance, d: { db: Db; merchantId: string; needs: (p: Permission) => (req: FastifyRequest, reply: FastifyReply) => Promise<unknown> }) {
  const { db, merchantId, needs } = d;
  app.get("/api/settings/discounts", { preHandler: needs("wallet.read") }, async () => loadPolicy(db, merchantId));
  app.put<{ Body: Partial<DiscountPolicy> }>("/api/settings/discounts", { preHandler: needs("device.manage") }, async (req, reply) => {
    const b = req.body ?? {};
    const pct = Number(b.cashierMaxPercent), amt = Number(b.cashierMaxAmountCents);
    if (!Number.isInteger(pct) || pct < 0 || pct > 100 || !Number.isInteger(amt) || amt < 0 || amt > 1_000_000) return reply.code(400).send({ error: "limits_not_allowed" });
    // The list of reasons: sent = replaced (an empty list goes back to the built-in one); not sent = left as it is.
    const reasons = b.reasons === undefined ? (await loadPolicy(db, merchantId)).reasons ?? [] : cleanReasons(b.reasons);
    if (!reasons) return reply.code(400).send({ error: "reasons is a list of short lines of text" });
    // The set percentages go with the list: sent = replaced; not sent = kept for the reasons still on the list.
    const fixed = cleanFixed(b.fixed === undefined ? (await loadPolicy(db, merchantId)).fixed : b.fixed, reasons);
    // The open-price limit: sent = set; not sent = left as it is.
    const open = b.openPriceMaxCents === undefined ? (await loadPolicy(db, merchantId)).openPriceMaxCents : Number(b.openPriceMaxCents);
    if (!Number.isInteger(open) || open < 0 || open > 10_000_000) return reply.code(400).send({ error: "limits_not_allowed" });
    // The reasons for cancelling a ticket: sent = replaced (an empty list goes back to the built-in one); not sent = left as it is.
    const cancelReasons = b.cancelReasons === undefined ? (await loadPolicy(db, merchantId)).cancelReasons ?? [] : cleanReasons(b.cancelReasons);
    if (!cancelReasons) return reply.code(400).send({ error: "cancelReasons is a list of short lines of text" });
    const policy: DiscountPolicy = { cashierMaxPercent: pct, cashierMaxAmountCents: amt, overrideNeedsManager: b.overrideNeedsManager !== false, openPriceMaxCents: open, ...(reasons.length ? { reasons } : {}), ...(Object.keys(fixed).length ? { fixed } : {}), ...(cancelReasons.length ? { cancelReasons } : {}) };
    await db.query("INSERT INTO merchant_settings (merchant_id, key, value) VALUES ($1,'discounts',$2::jsonb) ON CONFLICT (merchant_id, key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()", [merchantId, JSON.stringify(policy)]);
    await audit(db, merchantId, req.staff!.id, "settings.discounts", policy);
    return policy;
  });

  // The approver must hold the permission the action needs (a discount by default; taking the tax off, cash in or out, voiding an item...).
  app.post<{ Body: { approverCode?: string; approverPin?: string; purpose?: string; permission?: string } }>("/api/approvals", { preHandler: needs("wallet.spend") }, async (req, reply) => {
    const permission = (["discount.approve", "tax.remove", "drawer.cash", "order.refund", "item.void", "order.cancel", "shift.approve"] as const).find((p) => p === (req.body?.permission ?? "discount.approve"));
    if (!permission) return reply.code(400).send({ error: "unknown_permission" });
    const code = String(req.body?.approverCode ?? "").trim(), pin = String(req.body?.approverPin ?? "");
    if (!code || !pin) return reply.code(428).send({ error: "manager_approval_needed" });
    const v = await checkStaffPin(db, merchantId, code, pin);
    if (!v.ok) return reply.code(v.reason === "locked" ? 423 : 422).send({ error: v.reason === "locked" ? "approver_locked" : "approval_refused" });
    if (!canDo(v.row, permission)) return reply.code(422).send({ error: "approver_cannot_approve" });
    await audit(db, merchantId, req.staff!.id, "approval.given", { approvedBy: v.row.id, approverName: v.row.name, permission, purpose: String(req.body?.purpose ?? "").slice(0, 60) });
    return { ok: true, approver: { id: v.row.id, name: v.row.name } };
  });

  /**
   * Approvals a till gave while it was offline (it checked the manager's PIN itself: web offlineApproval.ts), reported at its next sync so
   * they are in the audit log like any other, marked as given offline. The approver must still exist and still hold the permission;
   * one that does not is recorded as such, so a manager sees it.
   */
  app.post<{ Body: { approvals?: Array<{ approvedBy?: string; approverName?: string; permission?: string; purpose?: string; at?: number }> } }>("/api/approvals/offline", { preHandler: needs("wallet.spend") }, async (req) => {
    const list = Array.isArray(req.body?.approvals) ? req.body!.approvals!.slice(0, 200) : [];
    const staff = await approversOf(db, merchantId);
    for (const a of list) {
      const who = staff.find((s) => s.id === a?.approvedBy || s.code.toLowerCase() === String(a?.approvedBy ?? "").toLowerCase());
      const permission = String(a?.permission ?? "").slice(0, 40);
      await audit(db, merchantId, req.staff!.id, "approval.given_offline", { approvedBy: String(a?.approvedBy ?? "").slice(0, 80), approverName: who?.name ?? String(a?.approverName ?? "").slice(0, 80), permission, purpose: String(a?.purpose ?? "").slice(0, 60), at: Number.isFinite(a?.at) ? a!.at : null, device: req.device?.name ?? null, stillAllowed: !!who && who.perms.includes(permission) });
    }
    return { ok: true, recorded: list.length };
  });

  /** Who may approve what (never a PIN, or anything a PIN could be worked out from): a till uses it to forget managers who have left or lost the permission. */
  app.get("/api/approvers", { preHandler: needs("wallet.spend") }, async () => ({ approvers: (await approversOf(db, merchantId)).map((s) => ({ id: s.id, code: s.code, perms: s.perms })) }));
}

const APPROVALS = ["discount.approve", "tax.remove", "drawer.cash", "order.refund", "item.void", "order.cancel", "shift.approve"] as const;
async function approversOf(db: Db, merchantId: string): Promise<Array<{ id: string; code: string; name: string; perms: string[] }>> {
  const rows = (await db.query("SELECT * FROM staff WHERE merchant_id=$1 AND active", [merchantId])).rows;
  return rows.map((r) => ({ id: r.id as string, code: r.code as string, name: r.name as string, perms: APPROVALS.filter((p) => canDo(r, p)) })).filter((s) => s.perms.length);
}
