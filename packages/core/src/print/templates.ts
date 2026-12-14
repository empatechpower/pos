import { nameOfKey, type LinePack, ownUnits, packEntries, packNotes, packSummary, withOwn } from "../packaging.js";
import { kg, weightText } from "../weight.js";
import type { BusinessConfig } from "../config.js";
import type { OrderLine, OrderState } from "../events.js";
import { confirmedPaid, orderTotals } from "../events.js";
import { formatMoney } from "../money.js";
import { depositContainers } from "../pricing.js";
import { customTenderName, recordedTender } from "../tenders.js";
import { optionLines } from "../options.js";
import { buildTicketLines } from "../builder.js";
import type { Block, Doc, Label } from "./doc.js";

export interface PrintContext {
  merchantName: string;
  outletName: string;
  /** Print time, ms since epoch. Passed in so output is reproducible. */
  now: number;
  timeZone?: string;
  /** Shown at the foot of a receipt, e.g. "Thank you". */
  footer?: string[];
  /** The outlet's address, and (when the shop is GST registered) its GST and business registration numbers. Without a GST number the receipt is not a tax invoice. */
  address?: string;
  gstRegNo?: string;
  uen?: string;
  customerService?: string;
  /** Each item's category, by product id: printed under an item that has no variant (decision Q44). */
  categoryOf?: Record<string, string>;
  /** Which till, who took the payment, and the member's last four digits, for the POSID line and the Member ID line. */
  posId?: string;
  cashier?: string;
  memberLast4?: string;
}

const METHOD: Record<string, string> = { cash: "Cash", card: "Card", paynow: "PayNow", credit: "Store credit", other: "Other" };

export const stamp = (ms: number, timeZone = "Asia/Singapore") =>
  new Intl.DateTimeFormat("en-GB", { timeZone, day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false })
    .format(new Date(ms))
    .replace(",", "");

/** "Printed at: 13/11/2026, 5:19:34 PM": the date and time down to the second, shown at the bottom of a ticket. */
export const printedAt = (ms: number, timeZone = "Asia/Singapore"): string => {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", { timeZone, day: "2-digit", month: "2-digit", year: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit", hourCycle: "h23" })
      .formatToParts(new Date(ms))
      .map((p) => [p.type, p.value]),
  ) as Record<string, string>;
  const h = Number(parts.hour) % 24;
  return `Printed at: ${parts.day}/${parts.month}/${parts.year}, ${h % 12 === 0 ? 12 : h % 12}:${parts.minute}:${parts.second} ${h < 12 ? "AM" : "PM"}`;
};

const where = (o: OrderState) => (o.fulfilment === "dine_in" ? o.spot ?? o.channelName : o.channelName) ?? (o.fulfilment === "takeaway" ? "Take away" : "Delivery");
const liveLines = (o: OrderState) => o.lines.filter((l) => l.qty > 0);

/** "Cashier selects" promotions (Addendum 1): the ticket says which item the cashier put the discount on, and who chose. */
function pickedNote(order: Pick<OrderState, "lines">, p: { pickedLineId?: string; pickedByName?: string }): string | null {
  if (!p.pickedLineId) return null;
  const name = nameOfKey(order.lines, p.pickedLineId);
  return name ? `  on ${name.slice(0, 22)}${p.pickedByName ? `, chosen by ${p.pickedByName.slice(0, 16)}` : ""}` : null;
}

/**
 * Customer receipt, laid out like the 7-Eleven Singapore receipt (TengSern, Q44): outlet name and address, TAX Invoice and GST lines when the
 * shop is GST registered, a line per item in capitals, a BCRS deposit line under each deposit item, the total (and GST amount), what was paid
 * and any change, a BCRS summary, the member, a barcode of the transaction, and the POSID line. Prices come from the order itself (frozen when
 * it was placed), never today's catalog. Modifiers print only when asked for (`printModifiers`): priced ones with their amount, free ones by name.
 */
export function receipt(order: OrderState, config: BusinessConfig, ctx: PrintContext, opts: { showQueue?: boolean; printModifiers?: boolean } = {}): Doc {
  const t = orderTotals(order, config);
  const packagingByItem = !!config.pricing.packagingByItem;
  const gstOn = !!ctx.gstRegNo;
  const money = (c: number) => formatMoney(c);
  const b: Block[] = [{ t: "text", text: ctx.merchantName.toUpperCase(), align: "center", bold: true, size: 2 }, { t: "text", text: ctx.outletName, align: "center" }];
  if (ctx.address) b.push({ t: "text", text: ctx.address, align: "center" });
  if (gstOn) b.push({ t: "text", text: "TAX Invoice", align: "center", bold: true }, { t: "text", text: `GST ${ctx.gstRegNo}${ctx.uen ? ` BIZ ${ctx.uen}` : ""}`, align: "center" });
  // Quick service: the number the customer collects by, as on the reference receipt ("Collection #007").
  if (config.paymentTiming === "prepay" && order.queueNumber && opts.showQueue !== false) b.push({ t: "text", text: `Collection #${order.queueNumber}`, align: "center", bold: true });
  b.push({ t: "rule" }, { t: "cols", left: order.queueNumber && opts.showQueue !== false ? `Order ${order.queueNumber}` : "Order", right: where(order) }, { t: "rule" });
  let depositUnits = 0;
  const rp = repriced(order);
  for (const l of liveLines(order)) {
    // Two lines an item, as on the reference receipt (decision Q44): its SKU and NAME, then what it is (its variant, else its category),
    // the quantity and the amount.
    b.push({ t: "text", text: `${l.sku ? `${l.sku} ` : ""}${l.name.toUpperCase()}` });
    const what = (l.options ?? []).filter((o) => o.variant).map((o) => o.name).join(" ") || ctx.categoryOf?.[l.productId] || "";
    b.push({ t: "cols", left: `  ${what}`.trimEnd() || " ", right: `${String(l.qty).padStart(3)}  ${money(l.unitCents * l.qty - (rp.byLine.get(l.lineId) ?? 0)).padStart(9)}` });
    if (rp.byLine.get(l.lineId)) b.push({ t: "text", text: `  Promotion price (usual ${money(l.unitCents)} each)` });
    if (l.weight) b.push({ t: "text", text: `  ${weightText(l.weight, l.qty)}` });
    if (opts.printModifiers) {
      // Options sit under the item, marked with a dash (leading spaces would be collapsed when wrapping). Free ones print by name, never as S$0.00.
      if (l.build) {
        for (const o of buildTicketLines(l.build, true, formatMoney)) b.push({ t: "text", text: o.startsWith("  ") ? `- ${o.trim()}` : o });
      } else for (const o of l.options ?? []) { const paid = o.priceCents * ((o.qty || 1) - (o.freeQty ?? 0)); b.push(paid > 0 ? { t: "cols", left: `- ${optionLines([o])[0]}`, right: `+${money(paid)}` } : { t: "text", text: `- ${optionLines([o])[0]}` }); } // units inside the free allowance cost nothing
    } else if (l.build) {
      for (const o of optionLines(l.options).filter((x) => x.startsWith("Note: "))) b.push({ t: "text", text: `- ${o}` });
    } else for (const o of optionLines(l.options).filter((x) => x.startsWith("Note: "))) b.push({ t: "text", text: `- ${o}` });
    for (const e of packEntries(l, rp.byLine)) { if (e.own) b.push({ t: "text", text: `  ${e.text}` }); else if (packagingByItem) b.push({ t: "cols", left: `  ${e.text}`, right: money(e.cents).padStart(9) }); }
    if (l.bcrs) { const n = depositContainers(l); depositUnits += n; b.push({ t: "cols", left: `  BCRS Deposit Charge x${n}`, right: `${money(n * config.pricing.bcrsDepositCents)} Z` }); }
  }
  // Packaging: one line for each kind of container (the merchant's default), or under each item when the shop asks for that.
  if (!packagingByItem) for (const pk of packSummary(liveLines(order), rp.byLine)) { b.push({ t: "text", text: `PACKAGING - ${pk.name.toUpperCase()}` }); b.push({ t: "cols", left: `  ${money(pk.unitCents)} each`, right: `${String(pk.units).padStart(3)}  ${money(pk.cents).padStart(9)}` }); }
  if (order.note) b.push({ t: "text", text: `Note: ${order.note}` });
  // The subtotal is printed only when something is added to or taken off it; otherwise it would just repeat the total.
  const adjusted = !!(t.promoDiscount - rp.total || t.voucherDiscount || t.couponDiscount || t.discountCents || t.pointsDiscount || t.service || t.fee || t.gst || t.taxRemoved || t.rounding);
  b.push({ t: "rule" });
  if (adjusted) b.push({ t: "cols", left: "Subtotal", right: money(t.subtotal - rp.total) });
  // Money taken off reads as a trailing minus, as on the 7-Eleven receipt.
  for (const p of order.promos ?? []) { const c = p.kind === "reprice" ? 0 : Math.min(p.savingCents, t.promoDiscount); if (c > 0) { b.push({ t: "cols", left: p.name.slice(0, 28), right: `${money(p.savingCents)}-` }); const on = pickedNote(order, p); if (on) b.push({ t: "text", text: on }); } }
  if (t.couponDiscount) b.push({ t: "cols", left: "Coupon", right: `${money(t.couponDiscount)}-` });
  if (t.voucherDiscount) b.push({ t: "cols", left: `Voucher${(order.vouchersRedeemed?.length ?? 0) > 1 ? `s x${order.vouchersRedeemed!.length}` : ""}`, right: `${money(t.voucherDiscount)}-` });
  if (t.discountCents) b.push({ t: "cols", left: "Discount", right: `${money(t.discountCents)}-` });
  if (t.pointsDiscount) b.push({ t: "cols", left: "Points", right: `${money(t.pointsDiscount)}-` });
  if (t.service) b.push({ t: "cols", left: `Service charge (${Math.round(config.pricing.serviceRate * 100)}%)`, right: money(t.service) });
  if (t.fee) b.push({ t: "cols", left: "Service fee", right: money(t.fee) });
  const tax = config.pricing.taxName ?? "GST";
  if (t.gst) b.push({ t: "cols", left: tax, right: money(t.gst) });
  if (t.taxRemoved) b.push({ t: "cols", left: `${tax} removed`, right: t.taxRemoved.offTotal ? `${money(t.taxRemoved.offTotal)}-` : "" });
  // Rounding by the country's rule is its own line, so the total can be checked against the lines above it.
  if (t.rounding) b.push({ t: "cols", left: "Rounding", right: t.rounding < 0 ? `${money(-t.rounding)}-` : money(t.rounding) });
  b.push({ t: "rule", ch: "=" }, { t: "cols", left: gstOn && !t.taxRemoved ? `Total (SGD) INCL. ${tax}` : "Total (SGD)", right: money(t.total), bold: true });
  if (gstOn && !t.taxRemoved) {
    // With the tax engine on, the amount is what the engine charged (added on top, or inside the prices). A registered shop whose engine is
    // off still shows the tax held in the total, less the deposit, which is never taxed.
    const rate = Math.round(config.pricing.gstRate * 100);
    b.push({ t: "cols", left: `${tax} AMT`, right: money(config.pricing.gstOn ? t.gst + t.taxIncluded : Math.round(((t.total - t.bcrs) * rate) / (100 + rate))) });
  }
  // What was paid: a split bill lists each check with its payments; cash shows what was handed over and the change.
  const paid = order.payments.filter((x) => x.confirmed && !x.paymentId.startsWith("refund:"));
  const checkNo = new Map((order.split?.checks ?? []).map((c) => [c.id, c.no]));
  for (const p of paid) {
    const label = recordedTender(p.tender)?.label ?? customTenderName(p) ?? METHOD[p.method] ?? p.method;
    b.push({ t: "cols", left: p.checkId && checkNo.has(p.checkId) ? `Check ${String(checkNo.get(p.checkId)).padStart(2, "0")} ${label}` : label, right: money(p.amountCents) });
    if (p.reference) b.push({ t: "text", text: `  Ref ${p.reference}` });
    if (p.tenderedCents) b.push({ t: "cols", left: "  Cash tendered", right: money(p.tenderedCents) }, { t: "cols", left: "  Change", right: money(p.tenderedCents - p.amountCents) });
  }
  for (const r of order.refunds ?? []) b.push({ t: "cols", left: `Refund ${METHOD[r.method] ?? r.method}`, right: `${money(r.amountCents)}-` });
  if (order.voided) b.push({ t: "text", text: "*** VOIDED ***", align: "center", bold: true });
  const owing = order.voided ? 0 : t.total - confirmedPaid(order);
  if (owing > 0) b.push({ t: "cols", left: "Balance due", right: money(owing), bold: true });
  if (t.bcrs) b.push({ t: "rule" }, { t: "cols", left: `Total BCRS Deposit x${depositUnits}`, right: `${money(t.bcrs)} Z` });
  // A bounce-back voucher this order earned: its code and the dates it can be used (never today).
  for (const v of order.vouchersIssued ?? []) {
    const day = (ms: number) => new Date(ms).toLocaleDateString("en-SG", { timeZone: ctx.timeZone ?? "Asia/Singapore", day: "numeric", month: "short", year: "numeric" });
    b.push({ t: "rule" }, { t: "text", text: `VOUCHER ${money(v.amountCents)}`, align: "center", bold: true, size: 2 }, { t: "text", text: `Code ${v.code}`, align: "center", bold: true }, { t: "text", text: `Valid ${day(v.validFrom)} to ${day(v.validTo - 1)}`, align: "center" }, { t: "text", text: "Not valid today. One use only.", align: "center" }, { t: "barcode", data: v.code }, { t: "rule" });
  }
  if (ctx.memberLast4) b.push({ t: "text", text: `Member ID: ***${ctx.memberLast4}` });
  if (order.queueNumber && opts.showQueue !== false) b.push({ t: "text", text: order.queueNumber, align: "center", bold: true, size: 3 });
  for (const f of ctx.footer ?? ["Thank you"]) b.push({ t: "text", text: f, align: "center" });
  if (ctx.customerService) b.push({ t: "text", text: `Customer Service: ${ctx.customerService}`, align: "center" });
  // The transaction code: the date (DDMMYYYY) and the order's number, as a barcode and in words.
  const code = transactionCode(order, ctx);
  b.push({ t: "rule" }, { t: "barcode", data: code }, { t: "text", text: code, align: "center" });
  b.push({ t: "text", text: "Please retain and present this Receipt for any refund or replacement of Products", align: "center" });
  // The till, who served, when the sale was made, and the transaction number, on one line as on the reference receipt.
  const at = new Intl.DateTimeFormat("en-GB", { timeZone: ctx.timeZone ?? "Asia/Singapore", hour: "2-digit", minute: "2-digit", second: "2-digit", day: "2-digit", month: "2-digit", year: "numeric", hour12: false }).formatToParts(new Date(order.paidAt ?? ctx.now));
  const part = (k: string) => at.find((x) => x.type === k)?.value ?? "";
  b.push({ t: "text", text: `POSID:${ctx.posId ?? "001"}${ctx.cashier ? ` C:${ctx.cashier}` : ""} ${part("hour")}:${part("minute")}:${part("second")} ${part("day")}-${part("month")}-${part("year")} TR${code.slice(8)}` });
  b.push({ t: "text", text: "Terms and Conditions apply." }, { t: "rule" }, { t: "text", text: printedAt(ctx.now, ctx.timeZone) });
  b.push({ t: "feed", n: 3 }, { t: "cut" });
  return { blocks: b };
}

/**
 * The guest check: what the table is asked to pay, printed before payment. It is not a receipt (no tender, no tax invoice wording).
 * For a split bill it can be one check: its number, what it carries, its total, and what is still due on it.
 */
export function guestCheck(order: OrderState, config: BusinessConfig, ctx: PrintContext, opts: { checkId?: string } = {}): Doc {
  const t = orderTotals(order, config);
  const money = (c: number) => formatMoney(c);
  const check = opts.checkId ? order.split?.checks.find((c) => c.id === opts.checkId) : undefined;
  const b: Block[] = [{ t: "text", text: ctx.merchantName.toUpperCase(), align: "center", bold: true, size: 2 }, { t: "text", text: ctx.outletName, align: "center" }];
  if (ctx.address) b.push({ t: "text", text: ctx.address, align: "center" });
  b.push({ t: "rule" }, { t: "text", text: "GUEST CHECK", align: "center", bold: true, size: 2 }, { t: "text", text: "Not a receipt", align: "center" });
  b.push({ t: "cols", left: order.queueNumber ? `Order ${order.queueNumber}` : "Order", right: where(order) });
  if (order.pax) b.push({ t: "cols", left: "Guests", right: String(order.pax) });
  if (check) b.push({ t: "cols", left: `Check ${String(check.no).padStart(2, "0")} of ${String(order.split!.checks.length).padStart(2, "0")}`, right: check.seat ? `Seat ${check.seat}` : "" });
  b.push({ t: "rule" });
  const byId = new Map(liveLines(order).map((l) => [l.lineId, l]));
  const rp2 = repriced(order);
  if (check?.shares) for (const sh of check.shares) { const l = byId.get(sh.lineId); if (l) b.push({ t: "cols", left: `${sh.qty} x ${l.name.toUpperCase()}`, right: money(l.unitCents * sh.qty) }); }
  else if (check) b.push({ t: "text", text: order.split!.method === "even" ? "An equal share of the bill" : "An amount of the bill" });
  else {
    for (const l of liveLines(order)) { b.push({ t: "cols", left: `${l.qty} x ${l.name.toUpperCase()}`, right: money(l.unitCents * l.qty - (rp2.byLine.get(l.lineId) ?? 0)) }); for (const e of packEntries(l)) if (e.own) b.push({ t: "text", text: `  ${e.text}` }); }
    // Take-away containers, so the lines add up to the subtotal: one line for each kind of container.
    for (const pk of packSummary(liveLines(order), rp2.byLine)) b.push({ t: "cols", left: `${pk.units} x PACKAGING - ${pk.name.toUpperCase()}`, right: money(pk.cents) });
  }
  if (!check && order.note) b.push({ t: "text", text: `Note: ${order.note}` });
  b.push({ t: "rule" });
  if (check) {
    const paid = order.payments.filter((p) => p.checkId === check.id && p.confirmed).reduce((n, p) => n + p.amountCents, 0);
    b.push({ t: "cols", left: "Check total", right: money(check.totalCents), bold: true });
    if (paid) b.push({ t: "cols", left: "Paid", right: money(paid) });
    b.push({ t: "cols", left: "Balance due", right: money(Math.max(0, check.totalCents - paid)), bold: true });
  } else {
    b.push({ t: "cols", left: "Subtotal", right: money(t.subtotal - rp2.total) });
    for (const p of order.promos ?? []) { const c = p.kind === "reprice" ? 0 : Math.min(p.savingCents, t.promoDiscount); if (c > 0) { b.push({ t: "cols", left: p.name.slice(0, 28), right: `${money(p.savingCents)}-` }); const on = pickedNote(order, p); if (on) b.push({ t: "text", text: on }); } }
    if (t.couponDiscount) b.push({ t: "cols", left: "Coupon", right: `${money(t.couponDiscount)}-` });
    if (t.discountCents) b.push({ t: "cols", left: "Discount", right: `${money(t.discountCents)}-` });
    if (t.pointsDiscount) b.push({ t: "cols", left: "Points", right: `${money(t.pointsDiscount)}-` });
    if (t.service) b.push({ t: "cols", left: `Service charge (${Math.round(config.pricing.serviceRate * 100)}%)`, right: money(t.service) });
    if (t.fee) b.push({ t: "cols", left: "Service fee", right: money(t.fee) });
    if (t.gst) b.push({ t: "cols", left: "GST", right: money(t.gst) });
    if (t.bcrs) b.push({ t: "cols", left: "BCRS deposit", right: money(t.bcrs) });
    b.push({ t: "rule", ch: "=" }, { t: "cols", left: "Total (SGD)", right: money(t.total), bold: true });
    const paid = confirmedPaid(order);
    if (paid > 0) b.push({ t: "cols", left: "Paid so far", right: money(paid) }, { t: "cols", left: "Balance due", right: money(Math.max(0, t.total - paid)), bold: true });
  }
  b.push({ t: "rule" }, { t: "text", text: "Please pay at the counter.", align: "center" }, { t: "text", text: printedAt(ctx.now, ctx.timeZone) }, { t: "feed", n: 3 }, { t: "cut" });
  return { blocks: b };
}

/** DDMMYYYY then the order's number (the digits of its queue number, six places; or a short code from its id). */
/**
 * The order someone means when they scan a bag's receipt barcode or type what is on it: the receipt's transaction code, the queue number
 * ("A012", or just "12"), or the start of the order's id. Newest first, so today's A012 wins over last week's. Null when nothing matches.
 */
export function findOrderByCode(orders: readonly OrderState[], typed: string, ctx: Pick<PrintContext, "now" | "timeZone">): OrderState | null {
  const code = typed.trim().toUpperCase();
  if (!code || (code.length < 2 && !/^\d$/.test(code))) return null;
  const newest = [...orders].filter((o) => o.lines.some((l) => l.qty > 0)).sort((a, b) => b.openedAt - a.openedAt);
  const digits = /^\d+$/.test(code) ? String(Number(code)) : null;
  return newest.find((o) => transactionCode(o, ctx) === code)
    ?? newest.find((o) => (o.queueNumber ?? "").toUpperCase() === code)
    ?? (digits ? newest.find((o) => o.queueNumber && String(Number(o.queueNumber.replace(/\D/g, "") || "-1")) === digits) : undefined)
    ?? (code.length >= 6 ? newest.find((o) => o.orderId.toUpperCase().startsWith(code)) : undefined)
    ?? null;
}

export function transactionCode(order: OrderState, ctx: Pick<PrintContext, "now" | "timeZone">): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: ctx.timeZone ?? "Asia/Singapore", day: "2-digit", month: "2-digit", year: "numeric" }).formatToParts(new Date(order.openedAt)).map((x) => [x.type, x.value])) as Record<string, string>;
  const digits = (order.queueNumber ?? "").replace(/\D/g, "");
  const n = digits || String(parseInt(order.orderId.replace(/[^0-9a-f]/gi, "").slice(0, 6) || "0", 16) % 1_000_000);
  return `${p.day}${p.month}${p.year}${n.slice(-6).padStart(6, "0")}`;
}

/** What a tab payment's receipt shows. It reproduces the quote the payment was taken against, so quote, payment and receipt reconcile exactly. */
export interface TabReceiptInput {
  /** "Table 12", or null for a bar tab. */
  spot: string | null;
  code: string;
  payer: string;
  /** Set when the payer paid someone else's share. */
  forName?: string | null;
  /** Set only for a payment a staff member recorded (cash at the counter, a manual fallback). */
  recordedBy?: string | null;
  method: string;
  reference?: string | null;
  at: number;
  lines: Array<{ name: string; units: number; items: number; deposit: number }>;
  itemsCents: number;
  discountCents: number;
  serviceCents: number;
  taxCents: number;
  depositCents: number;
  /** Value already paid toward the bill that reduced this share. */
  creditAppliedCents: number;
  pointsUsed: number;
  /** The cash this payment took. */
  amountCents: number;
  tab: { totalCents: number; paidCents: number; remainingCents: number };
}

/**
 * A receipt for one payment on a tab (Addendum 2.4, 5.1): the share's lines and components as quoted, who the item owner was, who actually paid, and who
 * (if anyone) recorded it. The tab's own position follows, so the table can see what is left.
 */
export function tabPaymentReceipt(r: TabReceiptInput, ctx: PrintContext): Doc {
  const b: Block[] = [
    { t: "text", text: ctx.merchantName, align: "center", bold: true, size: 2 },
    { t: "text", text: ctx.outletName, align: "center" },
    { t: "rule" },
    { t: "cols", left: r.spot ? `Tab ${r.spot}` : "Bar tab", right: r.code },
    { t: "cols", left: "Paid by", right: r.payer },
    ...(r.forName ? [{ t: "cols", left: "For", right: r.forName } as Block] : []),
    { t: "text", text: stamp(r.at, ctx.timeZone) },
    { t: "rule" },
  ];
  for (const l of r.lines) b.push({ t: "cols", left: `${l.units} x ${l.name}`, right: formatMoney(l.items) });
  if (!r.lines.length) b.push({ t: "cols", left: "Toward the bill", right: formatMoney(r.amountCents + r.pointsUsed) });
  else b.push({ t: "rule" }, { t: "cols", left: "Items", right: formatMoney(r.itemsCents) });
  if (r.discountCents) b.push({ t: "cols", left: "Coupon (your part)", right: "-" + formatMoney(r.discountCents) });
  if (r.serviceCents) b.push({ t: "cols", left: "Service charge", right: formatMoney(r.serviceCents) });
  if (r.taxCents) b.push({ t: "cols", left: "GST", right: formatMoney(r.taxCents) });
  if (r.depositCents) b.push({ t: "cols", left: "BCRS deposit", right: formatMoney(r.depositCents) });
  if (r.creditAppliedCents) b.push({ t: "cols", left: "Already paid toward the bill", right: "-" + formatMoney(r.creditAppliedCents) });
  if (r.pointsUsed) b.push({ t: "cols", left: `Points (${r.pointsUsed})`, right: "-" + formatMoney(r.pointsUsed) });
  b.push({ t: "rule", ch: "=" }, { t: "cols", left: "PAID", right: formatMoney(r.amountCents), bold: true }, { t: "cols", left: METHOD[r.method] ?? (r.method === "counter" ? "At the counter" : r.method === "manual" ? "Manual payment" : r.method), right: "" });
  if (r.reference) b.push({ t: "cols", left: "Reference", right: r.reference });
  if (r.recordedBy) b.push({ t: "cols", left: "Recorded by", right: r.recordedBy });
  b.push({ t: "rule" }, { t: "cols", left: "Tab total", right: formatMoney(r.tab.totalCents) }, { t: "cols", left: "Paid so far", right: formatMoney(r.tab.paidCents) }, { t: "cols", left: "Remaining", right: formatMoney(r.tab.remainingCents), bold: r.tab.remainingCents > 0 });
  for (const f of ctx.footer ?? ["Thank you"]) b.push({ t: "text", text: f, align: "center" });
  b.push({ t: "rule" }, { t: "text", text: printedAt(ctx.now, ctx.timeZone) }, { t: "feed", n: 3 }, { t: "cut" });
  return { blocks: b };
}

/** Add `drawer` first so a cash sale opens the till as the receipt prints. */
export const withDrawer = (doc: Doc): Doc => ({ blocks: [{ t: "drawer" }, ...doc.blocks] });

export interface KitchenOptions {
  /** Only these lines (a printer's share, or the lines not printed before). Defaults to all. */
  lines?: OrderLine[];
  /** True when this ticket adds to an order already sent to the kitchen. */
  addOn?: boolean;
  /** Print the big queue number at the top. On unless set to false. */
  showQueue?: boolean;
}

/** Kitchen/bar ticket: big queue number and big items, no prices. */
export function kitchenTicket(order: OrderState, ctx: PrintContext, opts: KitchenOptions = {}): Doc {
  const lines = (opts.lines ?? liveLines(order)).filter((l) => l.qty > 0);
  const b: Block[] = [];
  if (opts.addOn) b.push({ t: "text", text: "*** ADD-ON ***", align: "center", bold: true });
  if (opts.showQueue !== false) b.push({ t: "text", text: order.queueNumber ?? "-", align: "center", bold: true, size: 3 });
  b.push({ t: "text", text: where(order), align: "center", bold: true, size: 2 });
  // Who the order is for (by name), so the runner can find that person even if they have moved tables.
  // The phone number is never printed. The name is printed only when there is one, otherwise the line is left out.
  if (order.customerName) b.push({ t: "text", text: order.customerName, align: "center", bold: true });
  // A note on the whole order stays big and bold so it is not missed.
  if (order.note) b.push({ t: "rule" }, { t: "text", text: `NOTE: ${order.note}`, bold: true, size: 2 });
  b.push({ t: "rule" });
  for (const l of lines) {
    // The item is big and bold. Its choices (Hot, Iced, Big) are plain and smaller. A customer's special request stays big and bold so it is not missed.
    b.push({ t: "text", text: `${l.qty} x ${l.name}`, bold: true, size: 2 });
    if (l.weight) b.push({ t: "text", text: `- ${kg(l.weight.grams)} kg${l.qty > 1 ? " each" : ""}`, size: 1.4 });
    if (l.build) {
      for (const o of buildTicketLines(l.build, false, formatMoney)) b.push({ t: "text", text: o.startsWith("  ") ? `- ${o.trim()}` : o, size: 1.4 });
      for (const o of optionLines(l.options).filter((x) => x.startsWith("Note: "))) b.push({ t: "text", text: `- ${o}`, bold: true, size: 2 });
      b.push(...packBlocks(l));
      continue;
    }
    for (const o of optionLines(l.options)) b.push(o.startsWith("Note: ") ? { t: "text", text: `- ${o}`, bold: true, size: 2 } : { t: "text", text: `- ${o}`, size: 1.4 });
    b.push(...packBlocks(l));
  }
  b.push({ t: "rule" }, { t: "text", text: printedAt(ctx.now, ctx.timeZone) }, { t: "feed", n: 3 }, { t: "cut" });
  return { blocks: b };
}

/**
 * Take-away packaging under its own item, never at order level: which of the shop's containers and how many, and the bring-your-own count
 * as a plain instruction at least as prominent (the kitchen acts on it; a missing container line is not an instruction).
 */
function packBlocks(l: OrderLine): Block[] {
  return packEntries(l).map((e) => ({ t: "text", text: `- ${e.text}`, bold: true, size: e.own ? 2 : 1.4 }) as Block);
}

/** A small slip for the kitchen when the bring-your-own count of items already sent was changed (a container the customer did not bring after all). */
export function packSlip(order: OrderState, lines: readonly OrderLine[], ctx: PrintContext, opts: { showQueue?: boolean } = {}): Doc {
  const b: Block[] = [{ t: "text", text: "*** CONTAINERS UPDATED ***", align: "center", bold: true }];
  if (opts.showQueue !== false) b.push({ t: "text", text: order.queueNumber ?? "-", align: "center", bold: true, size: 3 });
  b.push({ t: "text", text: where(order), align: "center", bold: true, size: 2 }, { t: "rule" });
  for (const l of lines) {
    b.push({ t: "text", text: `${l.qty} x ${l.name}`, bold: true, size: 2 }, ...packBlocks(l));
    if (!packEntries(l).some((e) => e.own)) b.push({ t: "text", text: `- No own container`, bold: true, size: 2 });
  }
  b.push({ t: "rule" }, { t: "text", text: printedAt(ctx.now, ctx.timeZone) }, { t: "feed", n: 3 }, { t: "cut" });
  return { blocks: b };
}

/** A small slip for the kitchen when the order's note was added or changed after the order was already sent. */
export function noteSlip(order: OrderState, ctx: PrintContext, opts: { showQueue?: boolean } = {}): Doc {
  const b: Block[] = [{ t: "text", text: "*** NOTE UPDATED ***", align: "center", bold: true }];
  if (opts.showQueue !== false) b.push({ t: "text", text: order.queueNumber ?? "-", align: "center", bold: true, size: 3 });
  b.push({ t: "text", text: where(order), align: "center", bold: true, size: 2 }, { t: "rule" });
  b.push({ t: "text", text: order.note ? `NOTE: ${order.note}` : "NOTE REMOVED", bold: true, size: 2 });
  b.push({ t: "rule" }, { t: "text", text: printedAt(ctx.now, ctx.timeZone) }, { t: "feed", n: 3 }, { t: "cut" });
  return { blocks: b };
}

/**
 * A small slip for the kitchen when something it was already sent is no longer wanted: the whole order, an item, or some of an item.
 * `lines` carry the quantity to stop making (0 = how many is not known: stop all of it).
 */
export function cancelSlip(order: OrderState, lines: readonly OrderLine[], ctx: PrintContext, opts: { showQueue?: boolean; whole?: boolean } = {}): Doc {
  const b: Block[] = [{ t: "text", text: opts.whole ? "ORDER CANCELLED" : "ITEM CANCELLED", align: "center", bold: true, size: 2 }];
  if (opts.showQueue !== false) b.push({ t: "text", text: order.queueNumber ?? "-", align: "center", bold: true, size: 3 });
  b.push({ t: "text", text: where(order), align: "center", bold: true, size: 2 });
  if (order.customerName) b.push({ t: "text", text: order.customerName, align: "center", bold: true });
  b.push({ t: "rule" }, { t: "text", text: "DO NOT MAKE:", bold: true });
  for (const l of lines) {
    b.push({ t: "text", text: l.qty > 0 ? `${l.qty} x ${l.name}` : `ALL ${l.name}`, bold: true, size: 2 });
    if (l.build) for (const o of buildTicketLines(l.build, false, formatMoney)) b.push({ t: "text", text: o.startsWith("  ") ? `- ${o.trim()}` : o, size: 1.4 });
    else for (const o of optionLines(l.options).filter((x) => !x.startsWith("Note: "))) b.push({ t: "text", text: `- ${o}`, size: 1.4 });
  }
  b.push({ t: "rule" }, { t: "text", text: printedAt(ctx.now, ctx.timeZone) }, { t: "feed", n: 3 }, { t: "cut" });
  return { blocks: b };
}

export type CutMode = "grouped" | "unit" | "category";
export interface Cut {
  /** What is printed on this cut. */
  lines: OrderLine[];
  /** Every order line this cut covers (several, when identical items were added together). */
  lineIds: string[];
}

/**
 * How a kitchen printer splits an order into cuts (separate tickets).
 * Identical items (same product, same modifiers) are always added together: 2 x Milo (iced) is one line. Milo (iced) and Milo (hot)
 * are different items and never share a line.
 *   grouped  (default) one cut for each different item, so 2 x Milo (iced) is one cut and Milo (iced) + Milo (hot) are two
 *   unit     one cut for every single item, like a label: 2 x Milo (iced) is two cuts
 *   category one cut for each category, listing its items
 */
export function kitchenCuts(lines: readonly OrderLine[], mode: CutMode, categoryOf: (productId: string) => string): Cut[] {
  const merged: Array<{ line: OrderLine; ids: string[] }> = [];
  const at = new Map<string, number>();
  for (const l of lines) {
    if (l.qty <= 0) continue;
    const key = `${l.productId}\u0000${optionLines(l.options).slice().sort().join("\u0001")}\u0000${[l.pack, l.setPack?.pack].map((k) => (k ? `${k.productId}x${k.per}${k.fixed ? "f" : ""}` : "")).join("/")}${l.options?.some((o) => o.pack) ? `#${l.lineId}` : ""}`; // (a set not split into its parts keeps its own line)
    const i = at.get(key);
    if (i === undefined) {
      at.set(key, merged.length);
      merged.push({ line: { ...l }, ids: [l.lineId] });
    } else {
      const was = merged[i]!.line, own = ownUnits(was) + ownUnits(l);
      const set = was.setPack && l.setPack ? { ...was.setPack, qty: was.setPack.qty + l.setPack.qty, pack: withOwn(was.setPack.pack, ownUnits(was.setPack) + ownUnits(l.setPack)) } : was.setPack;
      merged[i]!.line = { ...was, qty: was.qty + l.qty, ...(was.pack ? { pack: withOwn(was.pack, own) } : {}), ...(set ? { setPack: set } : {}) };
      merged[i]!.ids.push(l.lineId);
    }
  }
  if (mode === "category") {
    const groups = new Map<string, Cut>();
    for (const m of merged) {
      const c = categoryOf(m.line.productId);
      const g = groups.get(c) ?? { lines: [], lineIds: [] };
      g.lines.push(m.line);
      g.lineIds.push(...m.ids);
      groups.set(c, g);
    }
    return [...groups.values()];
  }
  if (mode === "unit") return merged.flatMap((m) => unitLines(m.line).map((line) => ({ lines: [line], lineIds: m.ids })));
  return merged.map((m) => ({ lines: [m.line], lineIds: m.ids }));
}

/** A line as one line for each unit (a cut or a label each): the units in the shop's containers first, then the ones for the customer's own. */
export function unitLines(l: OrderLine): OrderLine[] {
  const share = (pack: { qty: number; pack: LinePack }, n: number): LinePack => withOwn(pack.pack, n >= pack.qty - ownUnits(pack) ? 1 : 0);
  const { pack, setPack, ...rest } = l;
  // The set's own container goes with the first unit of each set (two drinks in a set: the first of the two).
  const step = setPack && setPack.qty > 0 ? Math.max(1, Math.round(l.qty / setPack.qty)) : 1;
  return Array.from({ length: l.qty }, (_, n) => ({
    ...rest, qty: 1,
    ...(pack ? { pack: share({ qty: l.qty, pack }, n) } : {}),
    ...(setPack && n % step === 0 && n / step < setPack.qty ? { setPack: { ...setPack, qty: 1, pack: share(setPack, n / step) } } : {}),
    ...(l.options ? { options: l.options.map((o) => (o.pack ? { ...o, pack: withOwn(o.pack, Math.max(0, Math.min(o.qty, ownUnits({ qty: l.qty * o.qty, pack: o.pack }) - (l.qty - 1 - n) * o.qty))) } : o)) } : {}),
  }));
}

/** The label sizes the contract names (Addendum L3, Q&A C-2), and the one this started with. Any other size in mm works too. */
export const LABEL_SIZES = [{ widthMm: 40, heightMm: 30 }, { widthMm: 50, heightMm: 30 }, { widthMm: 60, heightMm: 40 }] as const;

/**
 * One sticky label per unit (cup, bag), so each item is identifiable on the pass. The layout follows the label's size: the text grows
 * or shrinks with it, and each line is cut to what the width holds, so 40 x 30 mm loses nothing off the edge and 60 x 40 mm is not left
 * half empty. A name too long for its line carries on to a second line when the label is tall enough for one.
 */
export function itemLabel(order: OrderState, line: OrderLine, ctx: PrintContext, size: { widthMm: number; heightMm: number } = { widthMm: 50, heightMm: 30 }): Label {
  // Sized against the 50 x 30 mm label this was first drawn for, by whichever side is the tighter.
  const k = Math.min(1.6, Math.max(0.6, Math.min(size.heightMm / 30, size.widthMm / 50)));
  const margin = 3;
  // A printed letter is about half as wide as it is tall (Zebra's scalable font; the fixed fonts of older printers are close to it).
  const fits = (heightMm: number) => Math.max(6, Math.floor((size.widthMm - margin * 2) / (heightMm * 0.5)));
  const r = (n: number) => Math.round(n * 10) / 10;
  const hQueue = r(9 * k), hName = r(4.5 * k), hOpt = r(3.5 * k), hFoot = r(3 * k);
  const gap = r(1.5 * k);
  const fields: Label["fields"] = [];
  let y = r(2 * k);
  const put = (text: string, heightMm: number) => { fields.push({ t: "text", xMm: margin, yMm: r(y), text: text.slice(0, fits(heightMm)), heightMm }); y += heightMm + gap; };
  put(order.queueNumber ?? "-", hQueue);
  const foot = `${where(order)}  ${stamp(ctx.now, ctx.timeZone)}`;
  // The container this item is packed in, and any bring-your-own units, read with its options.
  const opts = [...optionLines(line.options), ...packNotes(line)].join(", ") || where(order);
  // Room for a second line of the name: what is left after the queue number, the name, the options and the foot.
  const spare = size.heightMm - (y + hName + gap + hOpt + gap + hFoot + 1);
  const nameFits = fits(hName);
  if (line.name.length > nameFits && spare + 0.05 >= hName + gap) {
    const cut = line.name.lastIndexOf(" ", nameFits);
    const at = cut > nameFits / 2 ? cut : nameFits;
    put(line.name.slice(0, at).trim(), hName);
    put(line.name.slice(at).trim(), hName);
  } else put(line.name, hName);
  put(opts, hOpt);
  put(foot, hFoot);
  return { ...size, copies: 1, fields };
}

/**
 * Items a promotion re-priced (handbook A3): the receipt shows them at the new price, never as a discount line. What each line has had
 * taken off by re-pricing, and the total of it.
 */
function repriced(order: OrderState): { byLine: Map<string, number>; total: number } {
  const byLine = new Map<string, number>();
  for (const p of order.promos ?? []) if (p.kind === "reprice") for (const l of p.lines) byLine.set(l.lineId, (byLine.get(l.lineId) ?? 0) + l.cents);
  return { byLine, total: [...byLine.values()].reduce((n, c) => n + c, 0) };
}
