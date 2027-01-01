import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { COURSE_NAMES, cleanPack, formatMoney, packLineKey, recordedTender, reduceOrder, type OrderEvent } from "@pos/core";
import { audit, type Permission } from "./auth.js";
import type { Db } from "./db/pool.js";
import type { EventStore } from "./store.js";

export interface TrailEntry { at: number; kind: string; text: string; who: string }

const METHOD: Record<string, string> = { cash: "cash", credit: "member credit", card: "card", paynow: "PayNow" };

/** One plain line for each thing that happened to an order, with who did it where the record says. */
export function eventTrail(events: readonly OrderEvent[], deviceName: (id: string) => string): TrailEntry[] {
  const out: TrailEntry[] = [];
  const lineName = new Map<string, string>();
  /** The cashier's last choice per promotion, so the same choice is listed once. */
  const placed = new Map<string, string>();
  for (const e of events) {
    if (e.type === "ItemAdded") {
      lineName.set(e.lineId, e.name);
      // A container is a line of its own for promotions.
      const pack = cleanPack(e.pack);
      if (pack) lineName.set(packLineKey(e.lineId, "pack"), pack.name);
      for (const o of e.options ?? []) if (o.pack?.part) lineName.set(packLineKey(e.lineId, o.pack.part), o.pack.name);
    }
    const x = e as OrderEvent & Record<string, any>;
    const dev = deviceName(e.deviceId);
    const add = (kind: string, text: string, who = dev) => out.push({ at: e.ts, kind, text, who });
    switch (e.type) {
      case "OrderOpened": add("opened", x.source === "online" ? "Order placed online" : "Order opened", x.source === "online" ? "Customer" : dev); break;
      case "ItemAdded": add("item", `Added ${x.qty} × ${x.name}${x.channelName ? ` (${x.channelName})` : ""}${x.hold ? " · held" : ""}`); break;
      case "OwnContainersSet": add("item", x.units > 0 ? `Bring your own container · ${x.units} unit${x.units === 1 ? "" : "s"}` : "Bring your own container cancelled", x.byName ?? dev); break;
      case "ItemQtySet": add("item", x.qty === 0 ? "Removed an item" : `Changed an item's quantity to ${x.qty}`); break;
      case "PaymentRecorded": add("payment", `Payment ${formatMoney(x.amountCents)} by ${recordedTender(x.tender)?.label.toLowerCase() ?? (x.tenderName ? String(x.tenderName) : undefined) ?? METHOD[x.method] ?? x.method}${x.reference ? ` · ref ${x.reference}` : ""}${x.confirmed ? "" : " (waiting for confirmation)"}${x.note ? ` · ${x.note}` : ""}${x.tipCents > 0 ? ` · tip ${formatMoney(x.tipCents)}, not part of the bill` : ""}`); break;
      case "PaymentConfirmed": add("payment", "Payment confirmed"); break;
      case "RefundRecorded": add("refund", `Refunded ${formatMoney(x.amountCents)} ${METHOD[x.method] ?? x.method} · ${x.reason}`, `${x.approvedByName} (approved)`); break;
      case "RefundFailed": add("refund", "Refund failed: the payment company did not give the money back"); break;
      case "LineVoided": add("void", `Item voided · ${x.reason}`, `${x.byName ?? dev}${x.approvedByName ? `, approved by ${x.approvedByName}` : ""}`); break;
      case "OrderVoided": add("void", `Order voided · ${x.reason}`, `${x.approvedByName} (approved)`); break;
      case "DiscountApplied": add("discount", `Discount ${x.kind === "percent" ? `${x.value}%` : formatMoney(x.value)} on ${x.scope === "bill" ? "the bill" : "an item"} · ${x.reason}`, `${x.byName ?? dev}${x.approvedByName ? `, approved by ${x.approvedByName}` : ""}`); break;
      case "DiscountRemoved": add("discount", "Discount removed", x.byName ?? dev); break;
      // "Cashier selects" promotions (Addendum 1): which item the cashier put the discount on.
      case "PromotionsApplied":
        for (const p of (Array.isArray(x.applied) ? x.applied : []) as Array<{ promotionId: string; name: string; pickedLineId?: string; pickedByName?: string }>) {
          if (!p?.pickedLineId || placed.get(p.promotionId) === p.pickedLineId) continue;
          placed.set(p.promotionId, p.pickedLineId);
          add("discount", `${p.name}: discount placed on ${lineName.get(p.pickedLineId) ?? "an item"} (cashier's choice)`, p.pickedByName || x.byName || dev);
        }
        break;
      case "LinePriceOverridden": add("price", `Price set to ${formatMoney(x.unitCents)} · ${x.reason}`, `${x.byName ?? dev}${x.approvedByName ? `, approved by ${x.approvedByName}` : ""}`); break;
      case "TaxRemovalSet": add("tax", x.removed ? `Tax removed · ${x.reason}` : "Tax put back", `${x.byName ?? dev}${x.approvedByName ? `, approved by ${x.approvedByName}` : ""}`); break;
      case "LinesReady": add("kitchen", `Kitchen finished ${x.lineIds?.length ?? 0} item${x.lineIds?.length === 1 ? "" : "s"}${x.station ? ` · ${x.station}` : ""}`, x.byName ?? dev); break;
      case "LinesStarted": add("kitchen", `Started ${x.lineIds?.length ?? 0} item${x.lineIds?.length === 1 ? "" : "s"}${x.station ? ` · ${x.station}` : ""}`, x.byName ?? dev); break;
      case "LinesRecalled": add("kitchen", `Recalled ${x.lineIds?.length ?? 0} item${x.lineIds?.length === 1 ? "" : "s"} to the kitchen${x.station ? ` · ${x.station}` : ""}`, x.byName ?? dev); break;
      case "LinesServed": add("kitchen", `Served ${x.lineIds?.length ?? 0} item${x.lineIds?.length === 1 ? "" : "s"}`, x.byName ?? dev); break;
      case "OrderTakenOver": add("takeover", `Took over from ${x.from}`, x.byName ?? dev); break;
      case "OrderHandedOver": add("handover", `Handed to ${x.to}${x.ref ? ` (${x.ref})` : ""}`, x.byName ?? dev); break;
      case "OrderNoted": add("note", x.note ? `Order note: ${x.note}` : "Order note removed", x.byName ?? dev); break;
      case "StageSet": add("stage", x.stage === "cancelled" ? (x.reason === "unpaid" ? "Cancelled by the system: not paid online in time" : "Order cancelled") : `Marked ${x.stage}`); break;
      case "OnlinePaymentStarted": add("payment", "Customer sent to the payment page", "Customer"); break;
      case "OnlinePaymentEnded": if (x.byName) add("payment", "Customer will pay at the counter", x.byName); break;
      case "OrderAccepted": add("stage", "Order accepted"); break;
      case "OrderFired": add("stage", "Sent to the kitchen"); break;
      case "TableChanged": add("table", `Moved to ${x.to}`); break;
      case "CourseFired": add("stage", `Course fired · ${COURSE_NAMES[x.course] ?? `Course ${x.course}`}`, x.byName ?? dev); break;
      case "FeeApplied": add("discount", `Fee added: ${x.label} ${x.kind === "percent" ? `${x.value}%` : formatMoney(x.value)}`, x.byName ?? dev); break;
      case "FeeRemoved": add("discount", "Fee removed", x.byName ?? dev); break;
      case "LineFired": add("stage", "An item was sent to the kitchen", x.byName ?? dev); break;
      case "GuestsChanged": add("note", `Guests changed to ${x.pax}`, x.byName ?? dev); break;
      case "PrioritySet": add("note", x.urgent ? "Marked Urgent" : "Back to Normal", x.byName ?? dev); break;
      case "BillRequested": add("stage", "Guest check printed", x.byName ?? dev); break;
      case "BillReleased": add("payment", "Bill released for payment at the table", x.byName ?? dev); break;
      case "BillLocked": add("payment", "Payment at the table locked again", x.byName ?? dev); break;
      case "TableCleared": add("table", "Table cleared", x.byName ?? dev); break;
      case "OrderMerged": add("table", `Merged into ${x.intoSpot ?? "another table"}`, x.byName ?? dev); break;
      case "MergeReceived": add("table", `${x.fromSpot ?? "Another table"} merged in · ${x.lines?.length ?? 0} item line${x.lines?.length === 1 ? "" : "s"}`, x.byName ?? dev); break;
      case "MergeReturned": add("table", "Merge undone · the items that came in went back to their table", `${x.byName ?? dev}${x.approvedByName ? `, approved by ${x.approvedByName}` : ""}`); break;
      case "MergeUndone": add("table", "Merge undone · this table is open again", `${x.byName ?? dev}${x.approvedByName ? `, approved by ${x.approvedByName}` : ""}`); break;
      case "SplitCreated": add("payment", `Bill split into ${x.checks?.length ?? 0} checks (${x.method})`, x.byName ?? dev); break;
      case "SplitCleared": add("payment", "Split bill cleared", x.byName ?? dev); break;
      case "CouponApplied": add("discount", `Coupon · ${x.title}`); break;
      case "PointsRedeemed": add("discount", `${x.points} points redeemed`); break;
      case "CommissionRecorded": add("commission", `Commission recorded ${formatMoney(x.cents)}`); break;
      default: break;
    }
  }
  return out;
}

/**
 * Who opened which order, and when. Every opening is written, even when nothing was changed (a shop cannot quietly look at an order).
 * A till that was offline reports its openings later with the time they really happened.
 */
export function registerOrderTrail(app: FastifyInstance, d: { db: Db; merchantId: string; store: EventStore; needs: (p: Permission) => (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>; kds?: { receipts: (orderId: string) => Promise<Array<{ at: number; deviceName: string; delayMs: number | null }>> } | null; print?: { trailForOrder: (orderId: string) => Promise<Array<{ at: number; text: string; who: string }>> } | null }) {
  const { db, merchantId, store, needs } = d;

  app.post<{ Params: { id: string }; Body: { seenIn?: string; at?: number } }>("/api/orders/:id/viewed", { preHandler: needs("wallet.spend") }, async (req, reply) => {
    const events = await store.eventsForOrder(req.params.id);
    if (!events.length) return reply.code(404).send({ error: "order_not_found" });
    const now = Date.now();
    const claimed = Number(req.body?.at);
    // The time a till says it happened is believed only within the last week and never in the future.
    const at = Number.isFinite(claimed) && claimed > now - 7 * 86_400_000 && claimed <= now + 60_000 ? claimed : now;
    const s = req.staff!;
    // The same person opening the same order from the same place a few seconds apart (a screen redrawing) is one opening.
    const seenIn = String(req.body?.seenIn ?? "").slice(0, 40);
    const dup = await db.query("SELECT 1 FROM order_views WHERE merchant_id=$1 AND order_id=$2 AND staff_id=$3 AND seen_in=$4 AND viewed_at > to_timestamp($5/1000.0) - interval '10 seconds' LIMIT 1", [merchantId, req.params.id, s.id, seenIn, at]);
    if (dup.rowCount) return { ok: true, repeated: true };
    await db.query("INSERT INTO order_views (merchant_id, order_id, staff_id, staff_name, staff_role, device_id, seen_in, viewed_at) VALUES ($1,$2,$3,$4,$5,$6,$7,to_timestamp($8/1000.0))", [merchantId, req.params.id, s.id, s.name, s.role, req.device?.id ?? null, seenIn, at]);
    return { ok: true };
  });

  /** The whole story of one order for a manager: what happened to it, and who opened it. */
  app.get<{ Params: { id: string } }>("/api/orders/:id/trail", { preHandler: needs("audit.read") }, async (req, reply) => {
    const events = await store.eventsForOrder(req.params.id);
    if (!events.length || !reduceOrder(req.params.id, events)) return reply.code(404).send({ error: "order_not_found" });
    const names = new Map((await db.query("SELECT id, name FROM devices WHERE merchant_id=$1", [merchantId])).rows.map((r) => [r.id as string, r.name as string]));
    const trail = eventTrail(events, (id) => (id === "server" ? "System" : id === "shop" ? "Customer" : names.get(id) ?? "A till"));
    const views = (await db.query("SELECT staff_name, staff_role, seen_in, extract(epoch from viewed_at)*1000 AS at FROM order_views WHERE merchant_id=$1 AND order_id=$2 ORDER BY viewed_at", [merchantId, req.params.id])).rows
      .map((v): TrailEntry => ({ at: Number(v.at), kind: "viewed", text: `Opened${v.seen_in ? ` in ${v.seen_in}` : ""}`, who: `${v.staff_name} (${v.staff_role})` }));
    await audit(db, merchantId, req.staff!.id, "order.trail_read", { orderId: req.params.id });
    // When the order reached each kitchen screen, and how long after the server had it.
    const shown = ((await d.kds?.receipts(req.params.id)) ?? []).map((r): TrailEntry => ({
      at: r.at, kind: "kitchen", who: r.deviceName,
      text: `Shown on the kitchen screen${r.delayMs === null ? "" : r.delayMs < 1500 ? " · within a second" : ` · ${r.delayMs < 90_000 ? `${Math.round(r.delayMs / 1000)} seconds` : `${Math.round(r.delayMs / 60_000)} minutes`} after it was sent`}`,
    }));
    // Each ticket: when it went to its printer, and whether the printer confirmed it.
    const tickets = ((await d.print?.trailForOrder(req.params.id)) ?? []).map((t): TrailEntry => ({ at: t.at, kind: "print", text: t.text, who: t.who }));
    return { entries: [...trail, ...views, ...shown, ...tickets].sort((a, b) => a.at - b.at) };
  });
}
