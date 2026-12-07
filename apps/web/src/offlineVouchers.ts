import { judgeKnownVoucher, newVoucherCode, voucherWindow, type KnownVoucher, type VoucherTerms } from "@pos/core";
import { authHeader } from "./auth";

/**
 * Vouchers with no connection (promotion handbook section 10: the voucher cases must also pass offline after a sync). At each sync the
 * till fetches the vouchers that can still be used; offline it judges a code from that list, with the same rules as the server, and it
 * can issue the voucher a just-paid bill earned, so the receipt carries the code. What it did goes up with the order at the next sync.
 * A voucher used at two tills while both were offline cannot be stopped here: the server sees it at the sync and tells the managers.
 */
const LS = "pos.vouchers";
const read = (): KnownVoucher[] => { try { return JSON.parse(localStorage.getItem(LS) ?? "[]") as KnownVoucher[]; } catch { return []; } };
const write = (v: KnownVoucher[]) => { try { localStorage.setItem(LS, JSON.stringify(v)); } catch { /* storage full: the till then needs the connection for vouchers */ } };

/** Things this till did to vouchers that the server has not confirmed yet: kept over a refresh, so a voucher used here stays used here. */
const LS_MINE = "pos.vouchers.mine";
interface Mine { issued: KnownVoucher[]; used: Array<{ code: string; orderId: string }> }
const mine = (): Mine => { try { return { issued: [], used: [], ...(JSON.parse(localStorage.getItem(LS_MINE) ?? "{}") as Partial<Mine>) }; } catch { return { issued: [], used: [] }; } };

export function knownVouchers(): KnownVoucher[] {
  const m = mine();
  const all = [...read(), ...m.issued.filter((i) => !read().some((v) => v.code === i.code))];
  return all.map((v) => { const u = m.used.find((x) => x.code === v.code); return u && v.status === "issued" ? { ...v, status: "used" as const, usedOrderId: u.orderId } : v; });
}

/** Online again: fetch the vouchers afresh, and forget what the server now knows about. */
let fetchedAt = 0;
export async function refreshVouchers(): Promise<void> {
  // A sync runs every few seconds; the list is fetched at most every two minutes, and at once after this till did something offline.
  if (!authHeader().authorization || (Date.now() - fetchedAt < 120_000 && !mine().issued.length && !mine().used.length)) return;
  fetchedAt = Date.now();
  try {
    const r = await fetch("/api/vouchers/known", { headers: authHeader() });
    if (!r.ok) return;
    const list = ((await r.json()) as { vouchers: KnownVoucher[] }).vouchers;
    write(list);
    const m = mine();
    localStorage.setItem(LS_MINE, JSON.stringify({ issued: m.issued.filter((i) => !list.some((v) => v.code === i.code)), used: m.used.filter((u) => list.find((v) => v.code === u.code)?.status === "issued") }));
  } catch {
    // still offline
  }
}

export const judgeOffline = (code: string, have: readonly string[], orderId?: string) => judgeKnownVoucher(knownVouchers(), code, { now: Date.now(), have, ...(orderId ? { orderId } : {}) });

/** These vouchers were taken on an order by this till while offline. */
export function markUsedOffline(codes: readonly string[], orderId: string): void {
  const m = mine();
  localStorage.setItem(LS_MINE, JSON.stringify({ ...m, used: [...m.used.filter((u) => !codes.includes(u.code)), ...codes.map((code) => ({ code, orderId }))] }));
}

/** The voucher a bill paid offline has earned: its code and dates, kept so this till can also judge it later, as the body of its event. */
export function issueOffline(p: { promotionId: string; name: string; voucher: VoucherTerms }, paidAt: number): { type: "VoucherIssued"; code: string; promotionId: string; name: string; amountCents: number; validFrom: number; validTo: number } {
  const { validFrom, validTo } = voucherWindow(paidAt, p.voucher);
  const pick = (below: number) => { const b = new Uint32Array(1); crypto.getRandomValues(b); return b[0]! % below; };
  const code = newVoucherCode(pick);
  const m = mine();
  localStorage.setItem(LS_MINE, JSON.stringify({ ...m, issued: [...m.issued, { code, promotionId: p.promotionId, name: p.name, amountCents: p.voucher.amountCents, validFrom, validTo, ...(p.voucher.maxRedeem ? { maxRedeem: p.voucher.maxRedeem } : {}), status: "issued", ...(p.voucher.supplierPct ? { supplierPct: p.voucher.supplierPct } : {}), ...(p.voucher.funderName ? { funderName: p.voucher.funderName } : {}) } satisfies KnownVoucher].slice(-500) }));
  return { type: "VoucherIssued", code, promotionId: p.promotionId, name: p.name, amountCents: p.voucher.amountCents, validFrom, validTo };
}
