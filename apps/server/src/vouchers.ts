import { randomInt } from "node:crypto";
import { VOUCHER_MESSAGES, newVoucherCode, normVoucherCode, voucherWindow, type KnownVoucher, type OrderEvent, type OrderState, type VoucherReason } from "@pos/core";
import type { Db } from "./db/pool.js";

/**
 * Bounce-back vouchers (Promotion Engine handbook, tests I and K2). A paid order that earned one gets a voucher with a code; it is valid
 * from a later day (never the same visit) for a set number of days, is used once, and is voided if the bill that earned it is voided.
 */

export { VOUCHER_MESSAGES, type VoucherReason };
const newCode = () => newVoucherCode((n) => randomInt(n));
export const normVoucher = normVoucherCode;

interface Row { code: string; promotion_id: string; name: string | null; order_id: string; amount_cents: number; valid_from: Date; valid_to: Date; max_redeem: number | null; status: string; used_order_id: string | null; supplier_pct: string | number | null; funder_name: string | null }

/** The vouchers a just-paid order has earned and not been given yet, written to the table, as the events that put them on the order. */
export async function issueVouchers(db: Db, merchantId: string, order: OrderState, paidAt: number, timeZone?: string): Promise<Array<Record<string, unknown>>> {
  const out: Array<Record<string, unknown>> = [];
  for (const p of order.promos ?? []) {
    if (!p.voucher || order.vouchersIssued?.some((v) => v.promotionId === p.promotionId)) continue;
    const { validFrom, validTo } = voucherWindow(paidAt, p.voucher, timeZone);
    const code = newCode();
    const r = await db.query(
      `INSERT INTO promo_vouchers (merchant_id,code,promotion_id,name,order_id,amount_cents,valid_from,valid_to,max_redeem,supplier_pct,funder_name) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       ON CONFLICT (merchant_id,order_id,promotion_id) DO NOTHING RETURNING code`,
      [merchantId, code, p.promotionId, p.name, order.orderId, p.voucher.amountCents, new Date(validFrom), new Date(validTo), p.voucher.maxRedeem ?? null, p.voucher.supplierPct ?? null, p.voucher.funderName ?? null],
    );
    // Already issued for this order (the event did not reach the order): put the same voucher on it again, never a second one.
    const row = r.rowCount ? null : ((await db.query("SELECT code, valid_from, valid_to, amount_cents FROM promo_vouchers WHERE merchant_id=$1 AND order_id=$2 AND promotion_id=$3", [merchantId, order.orderId, p.promotionId])).rows[0] as Pick<Row, "code" | "valid_from" | "valid_to" | "amount_cents"> | undefined);
    out.push({ type: "VoucherIssued", code: row?.code ?? code, promotionId: p.promotionId, name: p.name, amountCents: row ? Number(row.amount_cents) : p.voucher.amountCents, validFrom: row ? row.valid_from.getTime() : validFrom, validTo: row ? row.valid_to.getTime() : validTo });
  }
  return out;
}

/** A voided or cancelled bill: the vouchers it earned are voided with it (Ruling 3), and vouchers used on it can be used again. */
export async function voidVouchersOf(db: Db, merchantId: string, orderId: string): Promise<void> {
  await db.query("UPDATE promo_vouchers SET status='voided' WHERE merchant_id=$1 AND order_id=$2 AND status='issued'", [merchantId, orderId]);
  await db.query("UPDATE promo_vouchers SET status='issued', used_order_id=NULL, used_at=NULL WHERE merchant_id=$1 AND used_order_id=$2 AND status='used'", [merchantId, orderId]);
}

export type VoucherVerdict = { ok: true; code: string; amountCents: number; validTo: number; title: string; promotionId: string; supplierCents: number; funderName?: string } | { ok: false; reason: VoucherReason; validFrom?: number };

/** Whether a voucher can go on a transaction that already carries the vouchers in `have`. */
export async function judgeVoucher(db: Db, merchantId: string, raw: unknown, ctx: { now: number; have?: readonly string[]; orderId?: string }): Promise<VoucherVerdict> {
  const code = normVoucher(raw);
  const v = code ? ((await db.query("SELECT * FROM promo_vouchers WHERE merchant_id=$1 AND code=$2", [merchantId, code])).rows[0] as Row | undefined) : undefined;
  if (!v) return { ok: false, reason: "unknown" };
  if (v.status === "voided") return { ok: false, reason: "voided" };
  if (v.status === "used" && v.used_order_id !== ctx.orderId) return { ok: false, reason: "used" };
  if (ctx.now < v.valid_from.getTime()) return { ok: false, reason: "not_valid_yet", validFrom: v.valid_from.getTime() };
  if (ctx.now >= v.valid_to.getTime()) return { ok: false, reason: "expired" };
  const others = [...new Set((ctx.have ?? []).map(normVoucher).filter((c) => c && c !== code))];
  if (v.max_redeem && others.length) {
    const same = Number((await db.query("SELECT count(*)::int AS n FROM promo_vouchers WHERE merchant_id=$1 AND promotion_id=$2 AND code = ANY($3)", [merchantId, v.promotion_id, others])).rows[0].n);
    if (same >= v.max_redeem) return { ok: false, reason: "limit" };
  }
  return { ok: true, code, amountCents: Number(v.amount_cents), validTo: v.valid_to.getTime(), title: v.name ?? "Voucher", promotionId: v.promotion_id, supplierCents: Math.round((Number(v.amount_cents) * Math.min(100, Math.max(0, Number(v.supplier_pct ?? 0)))) / 100), ...(v.funder_name ? { funderName: v.funder_name } : {}) };
}

/** A voucher as it is written onto the order it is used on (the VoucherRedeemed event). */
export interface RedeemedVoucher { code: string; amountCents: number; promotionId: string; name: string; supplierCents?: number; funderName?: string }

/** Use vouchers on an order: all of them or none. A voucher is used once; the same order asking again is told yes again. */
export async function redeemVouchers(db: Db, merchantId: string, codes: readonly unknown[], orderId: string, now: number): Promise<{ ok: true; vouchers: RedeemedVoucher[] } | { ok: false; code: string; reason: VoucherReason }> {
  const list = [...new Set(codes.map(normVoucher).filter(Boolean))];
  const done: RedeemedVoucher[] = [];
  const undo = async () => { for (const d of done) await db.query("UPDATE promo_vouchers SET status='issued', used_order_id=NULL, used_at=NULL WHERE merchant_id=$1 AND code=$2 AND used_order_id=$3", [merchantId, d.code, orderId]); };
  for (const code of list) {
    const verdict = await judgeVoucher(db, merchantId, code, { now, have: list.filter((c) => c !== code && list.indexOf(c) < list.indexOf(code)), orderId });
    if (!verdict.ok) { await undo(); return { ok: false, code, reason: verdict.reason }; }
    const r = await db.query("UPDATE promo_vouchers SET status='used', used_order_id=$3, used_at=now() WHERE merchant_id=$1 AND code=$2 AND (status='issued' OR (status='used' AND used_order_id=$3)) RETURNING amount_cents", [merchantId, code, orderId]);
    if (!r.rowCount) { await undo(); return { ok: false, code, reason: "used" }; }
    done.push({ code, amountCents: Number(r.rows[0].amount_cents), promotionId: verdict.promotionId, name: verdict.title, ...(verdict.supplierCents ? { supplierCents: verdict.supplierCents } : {}), ...(verdict.funderName ? { funderName: verdict.funderName } : {}) });
  }
  return { ok: true, vouchers: done };
}

/** The vouchers a till needs to judge codes by itself while offline: every one that can still be used, and those that ended in the last week (so a used or voided one is refused with its reason). */
export async function knownVouchers(db: Db, merchantId: string, now: number): Promise<KnownVoucher[]> {
  const rows = (await db.query("SELECT * FROM promo_vouchers WHERE merchant_id=$1 AND valid_to > $2 ORDER BY valid_to DESC LIMIT 5000", [merchantId, new Date(now - 7 * 86_400_000)])).rows as Row[];
  return rows.map((v) => ({ code: v.code, promotionId: v.promotion_id, ...(v.name ? { name: v.name } : {}), amountCents: Number(v.amount_cents), validFrom: v.valid_from.getTime(), validTo: v.valid_to.getTime(), ...(v.max_redeem ? { maxRedeem: Number(v.max_redeem) } : {}), status: v.status as KnownVoucher["status"], ...(v.used_order_id ? { usedOrderId: v.used_order_id } : {}), ...(v.supplier_pct ? { supplierPct: Number(v.supplier_pct) } : {}), ...(v.funder_name ? { funderName: v.funder_name } : {}) }));
}

/**
 * A voucher a till issued by itself while offline (its receipt already carries the code). It is written to the table only if the order
 * really earned it: the promotion on the order has voucher terms and nothing was issued for it yet. Says what happened.
 */
export async function adoptTillVoucher(db: Db, merchantId: string, order: OrderState, e: { code?: unknown; promotionId?: unknown; validFrom?: unknown; validTo?: unknown }): Promise<"adopted" | "already" | "replaced" | "not_earned"> {
  const code = normVoucherCode(e.code);
  const p = (order.promos ?? []).find((x) => x.promotionId === e.promotionId && x.voucher);
  if (!p?.voucher || !/^V[A-Z0-9]{9}$/.test(code) || !Number.isFinite(e.validFrom) || !Number.isFinite(e.validTo) || (e.validTo as number) <= (e.validFrom as number)) return "not_earned";
  const r = await db.query(
    `INSERT INTO promo_vouchers (merchant_id,code,promotion_id,name,order_id,amount_cents,valid_from,valid_to,max_redeem,supplier_pct,funder_name) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
     ON CONFLICT DO NOTHING RETURNING code`,
    [merchantId, code, p.promotionId, p.name, order.orderId, p.voucher.amountCents, new Date(e.validFrom as number), new Date(e.validTo as number), p.voucher.maxRedeem ?? null, p.voucher.supplierPct ?? null, p.voucher.funderName ?? null],
  );
  if (r.rowCount) return "adopted";
  const was = (await db.query("SELECT code, status FROM promo_vouchers WHERE merchant_id=$1 AND order_id=$2 AND promotion_id=$3", [merchantId, order.orderId, p.promotionId])).rows[0] as { code: string; status: string } | undefined;
  if (!was || was.code === code) return was ? "already" : "not_earned";
  // The server issued one for this order before the till's own arrived. The customer holds the till's receipt, so its code is the one that counts.
  if (was.status !== "issued") return "already";
  const moved = await db.query("UPDATE promo_vouchers SET code=$4 WHERE merchant_id=$1 AND order_id=$2 AND promotion_id=$3 AND status='issued' AND NOT EXISTS (SELECT 1 FROM promo_vouchers x WHERE x.merchant_id=$1 AND x.code=$4)", [merchantId, order.orderId, p.promotionId, code]);
  return moved.rowCount ? "replaced" : "already";
}

/**
 * A voucher a till used on an order while offline (it judged the code from the vouchers it held). Marked used for that order if it still
 * can be. False = it could not: used on another order meanwhile, voided, or unknown. The sale stands; a manager is told.
 */
export async function settleTillRedemption(db: Db, merchantId: string, rawCode: unknown, orderId: string): Promise<{ ok: boolean; status?: string; usedOrderId?: string | null }> {
  const code = normVoucherCode(rawCode);
  const r = await db.query("UPDATE promo_vouchers SET status='used', used_order_id=$3, used_at=now() WHERE merchant_id=$1 AND code=$2 AND (status='issued' OR (status='used' AND used_order_id=$3)) RETURNING code", [merchantId, code, orderId]);
  if (r.rowCount) return { ok: true };
  const was = (await db.query("SELECT status, used_order_id FROM promo_vouchers WHERE merchant_id=$1 AND code=$2", [merchantId, code])).rows[0] as { status: string; used_order_id: string | null } | undefined;
  return { ok: false, status: was?.status ?? "unknown", usedOrderId: was?.used_order_id ?? null };
}

export type { OrderEvent };
