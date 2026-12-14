import type { BusinessConfig } from "../config.js";
import { isFullyPaid, lineFired, visibleToKitchen, type OrderLine, type OrderState } from "../events.js";
import { splitComboLine } from "../options.js";
import { hasPack } from "../packaging.js";
import type { Doc, Label } from "./doc.js";
import { cancelSlip, itemLabel, kitchenCuts, kitchenTicket, noteSlip, packSlip, receipt, unitLines, withDrawer, type CutMode, type PrintContext } from "./templates.js";

/**
 * What an order needs printed, worked out in one place. The server uses it for every order; a till uses the same rules to print by
 * itself, through the shop's hub, when the server cannot be reached. So a ticket is the same whoever makes it.
 */
export type PrintRole = "receipt" | "kitchen" | "label";
/** As much of a printer as deciding what goes to it needs. */
export interface PrintTarget {
  id: string;
  roles: PrintRole[];
  /** Menu categories this printer takes; empty = whatever no other printer has claimed. */
  categories: string[];
  cutMode: CutMode;
  showQueue: boolean;
  labelWidthMm: number | null;
  labelHeightMm: number | null;
}
export interface PlannedJob {
  printerId: string;
  docType: PrintRole;
  /** The same key is never printed twice. */
  key: string;
  /** A receipt, kitchen ticket or note slip. */
  doc?: Doc;
  /** Item labels: one per unit, kept in a single job so a roll never gets half an order. */
  labels?: Label[];
}
export interface PrintPlan {
  jobs: PlannedJob[];
  /** Lines (and note marks) to remember as sent, so the next change to the order prints only what is new. */
  marks: Array<{ docType: "kitchen" | "label"; lineId: string }>;
}
export interface PlanInput {
  config: BusinessConfig;
  print: PrintContext;
  categoryOf: (productId: string) => string;
  /** Print the items' modifiers on the receipt. */
  printModifiers?: boolean;
  /** What has been sent before, by kind: line ids, and for the kitchen the marks of notes already sent. */
  sent: { kitchen: ReadonlySet<string>; label: ReadonlySet<string> };
  /** A short fingerprint of a text, for job keys and note marks. */
  hash: (text: string) => string;
}

/**
 * Receipts go out once the order is fully paid (a round on a Tab has none of its own). Kitchen tickets and labels carry only lines not
 * sent before, each to the printer for that kind of item; a combo prints as its parts. The order's note rides on every kitchen ticket;
 * a note changed after the order went out gets one small "note updated" slip.
 */
export function planOrderPrints(order: OrderState, targets: readonly PrintTarget[], x: PlanInput): PrintPlan {
  const jobs: PlannedJob[] = [];
  const marks: PrintPlan["marks"] = [];
  if (!targets.length || !order.lines.length) return { jobs, marks };

  if (!order.onTab && isFullyPaid(order, x.config)) {
    const cash = order.payments.some((p) => p.confirmed && p.method === "cash");
    for (const p of targets.filter((t) => t.roles.includes("receipt"))) {
      const doc = receipt(order, x.config, x.print, { showQueue: p.showQueue, printModifiers: x.printModifiers });
      jobs.push({ printerId: p.id, docType: "receipt", key: `receipt:${order.orderId}:${p.id}`, doc: cash ? withDrawer(doc) : doc });
    }
  }

  planCancelSlips(order, targets, x, jobs, marks);

  if (visibleToKitchen(order, x.config) && order.stage !== "completed" && order.stage !== "cancelled") {
    for (const docType of ["kitchen", "label"] as const) {
      const mine = targets.filter((t) => t.roles.includes(docType));
      if (!mine.length) continue;
      const sent = x.sent[docType];
      // "Sent" is tracked on the combo's own line id. Lines moved over from a merged table were already sent; a course not yet fired waits.
      const fresh = order.lines.filter((l) => l.qty > 0 && !sent.has(l.lineId) && !l.carried && lineFired(order, l)).flatMap(splitComboLine);
      const hadNote = [...sent].some((s) => s.startsWith("note:"));
      // (Ten characters, as these marks have always been kept.)
      const noteMark = docType !== "kitchen" ? null : order.note ? `note:${x.hash(order.note).slice(0, 10)}` : hadNote ? "note:cleared" : null;
      // A bring-your-own count changed after the kitchen had the item: one small correction slip, to the printers that item goes to.
      const packMark = (l: OrderLine) => `pack:${l.lineId}:${(l.pack?.rev ?? 0) + (l.setPack?.pack.rev ?? 0)}`;
      if (docType === "kitchen") {
        // A set goes to the kitchen part by part, so its correction does too: only the part that changed, to its own station.
        const changed = order.lines.filter((l) => l.qty > 0 && sent.has(l.lineId)).flatMap(splitComboLine).filter((l) => hasPack(l) && !sent.has(packMark(l)) && [...sent].some((m) => m.startsWith(`pack:${l.lineId}:`)));
        if (changed.length) {
          const specificAll = mine.filter((t) => t.categories.length);
          for (const t of mine) {
            const part = t.categories.length ? changed.filter((l) => t.categories.includes(x.categoryOf(l.productId))) : changed.filter((l) => !specificAll.some((sp) => sp.categories.includes(x.categoryOf(l.productId))));
            if (part.length) jobs.push({ printerId: t.id, docType: "kitchen", key: `kitchen:${order.orderId}:${t.id}:${x.hash(part.map(packMark).sort().join(","))}`, doc: packSlip(order, part, x.print, { showQueue: t.showQueue }) });
          }
          for (const l of changed) marks.push({ docType, lineId: packMark(l) });
        }
      }
      if (!fresh.length) {
        if (noteMark && !sent.has(noteMark) && order.lines.some((l) => sent.has(l.lineId))) {
          for (const t of mine) jobs.push({ printerId: t.id, docType: "kitchen", key: `kitchen:${order.orderId}:${t.id}:${noteMark}`, doc: noteSlip(order, x.print, { showQueue: t.showQueue }) });
          marks.push({ docType, lineId: noteMark });
        }
        continue;
      }
      const specific = mine.filter((t) => t.categories.length);
      const share = (t: PrintTarget): OrderLine[] =>
        t.categories.length
          ? fresh.filter((l) => t.categories.includes(x.categoryOf(l.productId)))
          : fresh.filter((l) => !specific.some((s) => s.categories.includes(x.categoryOf(l.productId))));
      const claimed = new Set<string>();
      for (const t of mine) {
        const lines = share(t);
        if (!lines.length) continue;
        if (docType === "kitchen") {
          // One job (one cut) for each cut the printer's setting asks for, in order.
          const cuts = kitchenCuts(lines, t.cutMode, x.categoryOf);
          cuts.forEach((cut, n) => jobs.push({
            printerId: t.id, docType, key: `${docType}:${order.orderId}:${t.id}:${x.hash(cut.lineIds.slice().sort().join(",") + "#" + n)}`,
            doc: kitchenTicket(order, x.print, { lines: cut.lines, addOn: sent.size > 0, showQueue: t.showQueue }),
          }));
        } else {
          jobs.push({
            printerId: t.id, docType, key: `${docType}:${order.orderId}:${t.id}:${x.hash(lines.map((l) => l.lineId).sort().join(","))}`,
            labels: lines.flatMap((l) => unitLines(l).map((u) => itemLabel(order, u, x.print, { widthMm: t.labelWidthMm ?? 50, heightMm: t.labelHeightMm ?? 30 }))),
          });
        }
        for (const l of lines) claimed.add(l.lineId.split("#")[0]!);
      }
      for (const id of claimed) marks.push({ docType, lineId: id });
      if (docType === "kitchen") for (const l of order.lines.filter((x) => claimed.has(x.lineId)).flatMap(splitComboLine)) if (hasPack(l)) marks.push({ docType, lineId: packMark(l) });
      if (noteMark && claimed.size) marks.push({ docType, lineId: noteMark });
      // How many of each the kitchen was told to make, so a later cancellation can say how many to stop.
      if (docType === "kitchen") for (const l of order.lines) if (claimed.has(l.lineId)) marks.push({ docType, lineId: qtyMark(l.lineId, l.qty) });
    }
  }
  return { jobs, marks };
}

const qtyMark = (lineId: string, qty: number) => `qty:${lineId}:${qty}`;
/** How long after an item was sent a cancellation still matters to the kitchen. */
const STALE_MS = 3 * 60 * 60 * 1000;

/**
 * The kitchen printer is told when something it already printed is no longer wanted: the order was voided or cancelled, an item was
 * voided or removed, or its quantity went down. (A kitchen screen simply drops it; a kitchen with only a printer would go on cooking.)
 * Each slip goes to the printers that printed the item. Nothing is printed for an order that was finished before it was voided, or
 * cancelled more than three hours after it was sent (a refund of food already eaten), nor for one merged into another table, whose items carry on there.
 */
function planCancelSlips(order: OrderState, targets: readonly PrintTarget[], x: PlanInput, jobs: PlannedJob[], marks: PrintPlan["marks"]): void {
  const mine = targets.filter((t) => t.roles.includes("kitchen"));
  const sent = x.sent.kitchen;
  if (!mine.length || !sent.size || order.mergedInto) return;
  const whole = !!order.voided || order.stage === "cancelled";
  if (order.voided && order.closedAt !== undefined && order.closedAt < order.voided.at) return;
  const gone: OrderLine[] = [];
  const told: string[] = [];
  for (const l of order.lines) {
    if (!sent.has(l.lineId) || l.carried) continue;
    // Long after it was sent the food has been made and handed over (a printer-only kitchen never marks an order finished): a refund
    // of yesterday's order must not print in the kitchen.
    const cancelledAt = whole ? order.voided?.at ?? order.closedAt : l.voided?.at, sentAt = l.sentAt ?? order.lastSentAt;
    if (cancelledAt !== undefined && sentAt !== undefined && cancelledAt - sentAt > STALE_MS) continue;
    // A voided line keeps the quantity it had; a voided order leaves its lines as they were.
    const now = whole ? 0 : l.qty;
    const before = [...sent].filter((m) => m.startsWith(`qty:${l.lineId}:`)).map((m) => Number(m.slice(m.lastIndexOf(":") + 1))).filter(Number.isFinite);
    let believed: number;
    if (before.length) believed = Math.min(...before);
    // Sent before quantities were kept: only a full cancellation can be told, with the quantity when it is known (0 = not known).
    else if (now > 0) continue;
    else believed = l.voided?.qty ?? (whole ? l.qty : 0);
    if (before.length && now >= believed) continue;
    gone.push({ ...l, qty: Math.max(0, believed - now) });
    told.push(qtyMark(l.lineId, now));
  }
  if (!gone.length) return;
  const parts = gone.flatMap((l) => (l.qty > 0 ? splitComboLine(l) : [l]));
  const specific = mine.filter((t) => t.categories.length);
  for (const t of mine) {
    const part = t.categories.length ? parts.filter((l) => t.categories.includes(x.categoryOf(l.productId))) : parts.filter((l) => !specific.some((sp) => sp.categories.includes(x.categoryOf(l.productId))));
    if (part.length) jobs.push({ printerId: t.id, docType: "kitchen", key: `kitchen:${order.orderId}:${t.id}:cancel:${x.hash(told.slice().sort().join(","))}`, doc: cancelSlip(order, part, x.print, { showQueue: t.showQueue, whole }) });
  }
  for (const m of told) marks.push({ docType: "kitchen", lineId: m });
}
