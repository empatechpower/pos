import { randomInt } from "node:crypto";
import { voucherWindow, type OrderEvent, type OrderState } from "@pos/core";
import type { Db } from "./db/pool.js";

/**
 * Bounce-back vouchers (Promotion Engine handbook, tests I and K2). A paid order that earned one gets a voucher with a code; it is valid
 * from a later day (never the same visit) for a set number of days, is used once, and is voided if the bill that earned it is voided.
 */

export type VoucherReason = "unknown" | "voided" | "used" | "not_valid_yet" | "expired" | "limit";

export const VOUCHER_MESSAGES: Record<VoucherReason, string> = {
  unknown: "No voucher has that code.",
  voided: "This voucher was voided: the bill that earned it was refunded.",
  used: "This voucher has already been used.",
  not_valid_yet: "This voucher is not valid yet.",
  expired: "This voucher has expired.",
  limit: "No more of these vouchers can be used on one transaction.",
};

/** No 0/O or 1/I: easy to read off a receipt and to type. */
const ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const newCode = () => `V${Array.from({ length: 9 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("")}`;
export const normVoucher = (raw: unknown) => String(raw ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 24);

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

export type { OrderEvent };
