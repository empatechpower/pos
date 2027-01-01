import { cloneElement, isValidElement, useEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from "react";
import { issueOffline, judgeOffline, markUsedOffline } from "../offlineVouchers";
import { getSyncStatus } from "../sync";
import { askConfirm, askText } from "../proto/confirm";
import { ProtoDialog, ProtoModal } from "../proto/ProtoDialog";
import { lookOf } from "../looks";
import { GridMerge, GridPax, GridSplitOptions, GridVoid, GridCash, GridCredit, GridDaily, GridPending, GridScheduled, GridStockMore, GridFulfilled, GridSettings, GridSettlement, GridHome, GridPreSettlement, GridStock, GridOrders, GridServing, TillShell, type ActiveOrder, type OrderRow } from "../till/GridTill";
import { statusOf } from "./Orders";
import { WaffleDiscounts, type WaffleRow, WaffleRetrieve, WaffleMember } from "../till/WaffleTill";
import { WaffleMemberCard, WaffleVoid } from "../till/WaffleDialogs";
import { cachedPolicy, loadDiscountPolicy, needsApproval } from "../discountPolicy";
import { WaffleOptions } from "../till/WaffleOptions";
import QRCode from "qrcode";
import { nextRunningOffline, queueNumberDue, lineIdOfKey, nameOfKey, packCents, promoShares, qualifies, rekeyLine, rekeyPromos, ownPartsOf, ownUnits, promotionsForBasket, toOrderPromos, weighedPrice, confirmedPaid, formatMoney, formatQueueNumber, newId, nextQueueCounter, orderTotals, splitEqual, priceOrder, fulfilmentOf, checkStanding, paymentKey, paymentLabel, nextCourse, reduceOrder, COURSE_NAMES, menuFor, optionLines, findByBarcode, findAllByBarcode, type BarcodeMatch, roundTotal, findOrderByCode, totalsLines, basePriceFor, RECORDED_TENDERS, recordedTender, comboSaving, isCombo, priceRange, resolveOptions, staffDiscountCents, feeCentsOf, type StaffDiscount, type BusinessConfig, type ChosenOption, type ChosenOptionInput, type Catalog, type MenuEntry, type PaymentMethod, type OrderState, type OrderEventBody, VOUCHER_MESSAGES } from "@pos/core";
import { hasPerm, staffFetch, useStaff } from "../auth";
import { allEvents, deviceId, getDeviceCode, record, unsynced } from "../db";
import { useOrders } from "../hooks";
import { TillOptions } from "../till/TillOptions";
import { creditKey, getBalance, spend } from "../wallet";
import { syncNow } from "../sync";
import { shiftSettings, useShift, useShiftRequired } from "../shift";
import { DrawerDialog } from "../till/DrawerDialog";
import { DiscountSheet, type DiscountChoice } from "./DiscountSheet";
import { NoteSheet } from "./NoteSheet";
import "../till/till.css";
import { effUnit, heldSince, optionsOf, packOf, packsOf, type BagLine, type BillDiscount, type HeldOrder, type TaxOff, type TillFee } from "../till/types";
import { askManager } from "../managerOk";
import { WeighDialog } from "../till/WeighDialog";
import { TicketPanel } from "../till/TicketPanel";
import { ReportsDialog } from "../till/ReportsDialog";
import { TillMenu } from "../till/TillMenu";
import { ActionStrip, type Action } from "../till/ActionStrip";
import { DeliverySlipDialog, slipTitle, type Slip, type SlipPick } from "../till/DeliverySlipDialog";
import { PayPanel, type Tender, type TenderOption } from "../till/PayPanel";
import { ManageItem } from "../till/ManageItem";
import { CancelOrderDialog, OpenPriceDialog, CustomerDialog, GiftCardDialog, DiningDialog, DoneDialog, ExtraItemDialog, FeeDialog, GuestsDialog, HeldDialog, QuantityDialog, TaxDialog, loadMember, BarcodeDialog, BarcodeChoiceDialog, CouponDialog, HandoverDialog, InvoiceDialog, couponCents, memberVoucherCoupon, type HandoverOrder, type MemberSummary, type TillCoupon , type TillVoucher } from "../till/Dialogs";
import { TEXT_SCALE, loadPrefs, setLayout, usePrefs } from "../prefs";
import { arrange, arrangeAll, loadTillSettings, openCustomAction, saveTill, useTillSettings, actionsPref, tendersPref, ACTION_POOL } from "../till/tillSettings";
import { go, onRouteChange, queryParams } from "../nav";
import { isTraining } from "../training";
import { cancelReasons, logCancelled } from "../cancelLog";
import { loadFloor, saveFloor, tableNames, useFloor } from "../floor";
import { TableMap } from "../till/TableMap";
import { ChecksBoard, SplitDialog } from "../till/Split";
import { askForBill, courseProgress, fireNextCourse, isSeatedOrder, mergeTables, setBillReleased, tableInfo, transferTable, unmergeProblem, unmergeTables } from "../till/tableOps";
import { RefundPanel } from "./RefundPanel";
import { BuilderSheet } from "./BuilderSheet";
import { couponWorth, kitchenLines, orderLabel, tillMenuFor, type OrderLine, groupedBuild, hasBuilder, priceBuild, upsellOffers, type BuildInput, type StoredBuild, type UpsellOffer } from "@pos/core";
import { simulatePayment, usePaySound } from "../paySound";

const startOfDay = () => new Date().setHours(0, 0, 0, 0);

interface PosProps {
  config: BusinessConfig;
  catalog: Catalog;
  online: boolean;
  customerId: string;
  setCustomerId: (id: string) => void;
  /** The till header (the bare <header>), which the order screen places inside the prototype's ".app". */
  header?: ReactNode;
}

/**
 * A build as the ticket's detail lines: the size first, then each pick under its group with what it was charged (nothing when the allowance
 * covered it). Written so the ticket's own arithmetic (price x paid units) shows exactly the charged amount.
 */
function builtLines(b: Pick<StoredBuild, "selections" | "variantName">): ChosenOption[] {
  const out: ChosenOption[] = b.variantName ? [{ group: "Size", name: b.variantName, qty: 1, priceCents: 0 }] : [];
  for (const g of groupedBuild(b)) for (const i of g.items) out.push({ group: g.group, name: i.name, qty: i.qty, priceCents: i.chargedCents, ...(i.qty > 1 ? { freeQty: i.qty - 1 } : {}) });
  return out;
}

export function Pos({ config, catalog, online, customerId, setCustomerId, header }: PosProps) {
  const orders = useOrders();
  // The order being built stays on the device: a lock, a reload or a different cashier signing in finds it where it was.
  const [saved] = useState(() => { try { return JSON.parse(localStorage.getItem(isTraining() ? "pos.bag.practice" : "pos.bag") ?? "null") as { bag: BagLine[]; billDiscounts: BillDiscount[]; orderNote: string; orderId?: string; fees?: TillFee[]; taxOff?: TaxOff | null; /** The order type the ticket was on. */ channelId?: string } | null; } catch { return null; } });
  const [bag, setBag] = useState<BagLine[]>(() => saved?.bag ?? []);
  const [billDiscounts, setBillDiscounts] = useState<BillDiscount[]>(() => saved?.billDiscounts ?? []);
  const [sheet, setSheet] = useState<null | { scope: "line"; key: string } | { scope: "bill" }>(null);
  const [orderNote, setOrderNote] = useState(() => saved?.orderNote ?? "");
  /** Fees on the whole order (a service fee, say). */
  const [fees, setFees] = useState<TillFee[]>(() => saved?.fees ?? []);
  /** Add/Remove Tax: the tax is taken off this order (only where the country's tax pack allows it). */
  const [taxOff, setTaxOff] = useState<TaxOff | null>(() => saved?.taxOff ?? null);
  /** The open order on screen, when this is a table's bill that was already sent (the sent lines are locked; new ones are added to it). */
  const [orderId, setOrderId] = useState<string | null>(() => saved?.orderId ?? null);
  const [view, setView] = useState<"order" | "tables" | "checks">(() => (queryParams().get("view") === "tables" ? "tables" : "order"));
  const [payCheckId, setPayCheckId] = useState<string | null>(null);
  const urgentRef = useRef(false);
  const [splitOpen, setSplitOpen] = useState(false);
  const [clearAsk, setClearAsk] = useState(false);
  const [clearMsg, setClearMsg] = useState("");
  const [clearCode, setClearCode] = useState("");
  const [clearPin, setClearPin] = useState("");
  const [clearBusy, setClearBusy] = useState(false);
  const [cancelAsk, setCancelAsk] = useState(false);
  /** The W-Template look: the ticket line being changed in the item window (its key). */
  const [waffleLine, setWaffleLine] = useState<string | null>(null);
  /** A notice-only item was tapped: its notice is on screen, and nothing goes on the order. */
  const [noticeItem, setNoticeItem] = useState<MenuEntry | null>(null);
  /** The held order someone asked to discard: the reason is asked for first. */
  const [dropAsk, setDropAsk] = useState<string | null>(null);
  const [refundOpen, setRefundOpen] = useState(false);
  const [noteFor, setNoteFor] = useState<null | { scope: "line"; key: string } | { scope: "order" }>(null);
  // A ticket kept across a reload comes back on the order type it was on (its prices follow the order type), never on the first one by default.
  const [chosenChannel, setChosenChannel] = useState<string>(() => (saved?.bag?.length && saved.channelId && catalog.channels.some((c) => c.active && c.id === saved.channelId) ? saved.channelId : catalog.channels.find((c) => c.active)?.id ?? ""));
  useEffect(() => { try { localStorage.setItem(isTraining() ? "pos.bag.practice" : "pos.bag", JSON.stringify({ bag, billDiscounts, orderNote, orderId, fees, taxOff, channelId: chosenChannel })); } catch { /* storage full: the order simply is not kept */ } }, [bag, billDiscounts, orderNote, orderId, fees, taxOff, chosenChannel]);
  const channels = catalog.channels.filter((c) => c.active);
  // If the chosen channel was removed or switched off while the app was open, use the first one.
  const channel = channels.find((c) => c.id === chosenChannel) ?? channels[0]!;
  const channelId = channel.id;
  const fulfilment = fulfilmentOf(channel.kind);
  const floor = useFloor();
  const [spot, setSpot] = useState("");
  const prefs = usePrefs();
  const till = useTillSettings();
  useEffect(() => { void loadPrefs(); void loadFloor(); void loadTillSettings(); }, [useStaff()?.code]);
  const [editLayoutAt, setEditLayoutAt] = useState(0);
  const [managing, setManaging] = useState<MenuEntry | null>(null);
  const [pax, setPax] = useState(1);
  const [payView, setPayView] = useState(false);
  const [dialog, setDialog] = useState<null | "dining" | "guests" | "qty" | "held" | "customer" | "tabs" | "shift" | "table" | "line" | "seat" | "fee" | "extra" | "reports" | "tax" | "coupon" | "barcode" | "invoice" | "handover" | "giftcards" | "slips">(null);
  const [lineKey, setLineKey] = useState<string | null>(null);
  const [pendingQty, setPendingQty] = useState(1);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [done, setDone] = useState<null | { orderId?: string; queue?: string; change: number; total: number }>(null);
  const heldKey = isTraining() ? "pos.held.practice" : "pos.held";
  const [held, setHeld] = useState<HeldOrder[]>(() => { try { return JSON.parse(localStorage.getItem(heldKey) ?? "[]") as HeldOrder[]; } catch { return []; } });
  useEffect(() => { try { localStorage.setItem(heldKey, JSON.stringify(held)); } catch { /* not kept */ } }, [held]);
  const [flash, setFlash] = useState<string | null>(null);
  const staff = useStaff();
  const [balance, setBalance] = useState<number | null>(null);
  /** The member attached to this order (their points and last orders), and whether their points pay for part of it. */
  const [memberInfo, setMemberInfo] = useState<MemberSummary | null>(null);
  /** Vouchers taken as part of the payment being made: each lowers what is left to pay, and all are recorded with the payment that completes the sale. Leaving the payment screen forgets them. */
  const [preTenders, setPreTenders] = useState<Array<{ tender: string; tenderName: string; amountCents: number; /** A part payment in cash or by a recorded method (a split payment); a voucher has none. */ method?: PaymentMethod }>>([]);
  /** W-Template: the cashier left the number pad for the usual member screen (search by name). */
  const [memberByName, setMemberByName] = useState(false);
  useEffect(() => { if (dialog !== "customer") setMemberByName(false); }, [dialog]);
  const [usePoints, setUsePoints] = useState(false);
  /** A promo code scanned or typed onto this order (Scan Coupon). */
  const [coupon, setCoupon] = useState<TillCoupon | null>(null);
  /** Bounce-back vouchers on this ticket, not yet used: they are marked used on the server when the order is paid. */
  const [vouchers, setVouchers] = useState<TillVoucher[]>([]);
  /** "Cashier selects" promotions (Addendum 1): the line the cashier tapped to carry the discount, by promotion id, and who tapped. */
  const [promoPicks, setPromoPicks] = useState<Record<string, { key?: string; lineId?: string; byName: string }>>({});
  const [paying, setPaying] = useState(false);
  const shift = useShift();
  const shiftRequired = useShiftRequired();
  const training = isTraining();
  const mustOpenShift = shiftRequired && !shift && !training; // the shop wants a shift open before any payment
  const payLock = useRef(false); // set synchronously, so a fast double-tap cannot start two charges

  // Direct PayNow QR: the order goes to the server first, then the server issues a QR for what is owed and confirms it from the bank's alert.
  const [qrReady, setQrReady] = useState(false);
  const [qrPay, setQrPay] = useState<null | { orderId: string; keep?: boolean; paymentId: string; img: string; expiresAt: number; amountCents: number; name: string; paid: boolean; /** The paired Soundbox this payment was sent to, and whether it is showing it. */ terminal?: { name: string; shown: boolean } | null; ended?: boolean; /** Vouchers already recorded on the order before this QR: the order is kept if the QR is abandoned. */ held?: string[] }>(null);
  const [qrBusy, setQrBusy] = useState(false);
  const paySound = usePaySound();
  const [clock, setClock] = useState(Date.now());
  useEffect(() => {
    if (!staff || !online || training) { setQrReady(false); return; }
    let alive = true;
    void staffFetch("/api/settings/paynow").then(async (r) => { if (alive && "res" in r && r.res.ok) setQrReady(!!((await r.res.json()) as { config: unknown }).config); });
    return () => { alive = false; };
  }, [staff, online]);
  useEffect(() => {
    if (!qrPay || qrPay.paid) return;
    const tick = window.setInterval(() => setClock(Date.now()), 1000);
    const poll = window.setInterval(async () => {
      const res = await fetch(`/api/payments/paynow/status/${qrPay.paymentId}`).catch(() => null);
      const st = res?.ok ? ((await res.json()) as { state: string }).state : "";
      if (st === "PAID") { setQrPay((q) => (q ? { ...q, paid: true } : q)); void syncNow(); }
      // Cancelled on the Soundbox, or it ran out there: this QR is no longer live either. The order stays unpaid.
      else if (st === "EXPIRED") setQrPay((q) => (q && !q.ended ? { ...q, ended: true, expiresAt: Math.min(q.expiresAt, Date.now()) } : q));
    }, 2000);
    return () => { window.clearInterval(tick); window.clearInterval(poll); };
  }, [qrPay?.paymentId, qrPay?.paid]);

  async function askQr(orderId: string, keep = qrPay?.orderId === orderId ? !!qrPay.keep : false, held: string[] = qrPay?.orderId === orderId ? qrPay.held ?? [] : []): Promise<boolean> {
    // The server works out the amount from the order as it has it. A QR is never asked for while part of this order (a voucher, a
    // discount) is still on this till only: the QR would be for the wrong amount.
    if ((await unsynced()).some((e) => e.orderId === orderId)) await syncNow();
    if ((await unsynced()).some((e) => e.orderId === orderId)) { notify("This order has not reached the server yet, so a PayNow QR would show the wrong amount. Check the connection and try again."); return false; }
    let r = await staffFetch("/api/payments/paynow/qr", { method: "POST", body: { orderId } });
    // The order may still be on its way to the server: send it again and retry once.
    if ("res" in r && r.res.status === 404) { await syncNow(); r = await staffFetch("/api/payments/paynow/qr", { method: "POST", body: { orderId } }); }
    if (!("res" in r) || !r.res.ok) { notify("Could not get a PayNow QR. Check the connection and the PayNow settings."); return false; }
    const j = (await r.res.json()) as { paymentId: string; payload: string; expiresAt: number; amountCents: number; displayName: string; terminal?: { name: string; shown: boolean } | null };
    setQrPay({ orderId, keep, ...(held.length ? { held } : {}), paymentId: j.paymentId, img: await QRCode.toDataURL(j.payload, { margin: 4, width: 520 }), expiresAt: j.expiresAt, amountCents: j.amountCents, name: j.displayName, paid: false, terminal: j.terminal ?? null });
    return true;
  }
  /** oid: the order the points and coupon were already spent against (cancelling it gives them back). */
  async function payWithQr(oid = orderId ?? newId()) {
    if (!bag.length || qrBusy || payLock.current) return;
    payLock.current = true; setQrBusy(true);
    // Vouchers taken first are recorded on the order before the QR is asked for, so the QR is for what is left.
    const pre = preTenders;
    // A table's bill stays open if the QR is abandoned; so does an order that already holds vouchers (they are payments on it).
    const keep = !!orderId || pre.length > 0;
    const placed = await place(null, oid, true);
    if (placed) for (const v of pre) await record(oid, { type: "PaymentRecorded", paymentId: newId(), method: v.method ?? "other", ...(v.method === "cash" ? {} : { tender: v.tender, tenderName: v.tenderName }), amountCents: v.amountCents, confirmed: true });
    await syncNow();
    if (placed) await askQr(oid, keep, pre.map((v) => v.tenderName));
    setPayView(false);
    payLock.current = false; setQrBusy(false);
  }
  /** The customer is not paying by QR after all: cancel the order, or take cash instead. */
  async function closeQr(how: "cancel" | "back" | "cash" | "paynow" | "done") {
    if (!qrPay) return;
    if (how === "paynow" && !(await askConfirm({ title: "PayNow received?", message: `Have you seen ${formatMoney(qrPay.amountCents)} arrive in the bank account?`, ok: "Yes, received", cancel: "Not yet" }))) return;
    if (how === "cancel" && !qrPay.keep) await record(qrPay.orderId, { type: "StageSet", stage: "cancelled" });
    // Backing out of a payment returns to the ticket as it was (Kickoff C6.3): an order that stays open comes back on screen, vouchers and all.
    // "Back to the order" does the same for a new order: it stays open and unpaid, to be paid another way or added to.
    if (how === "back" || (how === "cancel" && qrPay.keep)) {
      const o = orders.find((x) => x.orderId === qrPay.orderId);
      if (o && o.orderId !== orderId) loadOrder(o);
      notify(qrPay.held?.length ? `Back on the order. ${qrPay.held.join(", ")} ${qrPay.held.length === 1 ? "is" : "are"} already on it: take the rest another way, or void the order and hand the voucher${qrPay.held.length === 1 ? "" : "s"} back.` : "Back on the order. Nothing on it has changed.");
    }
    if (how === "paynow") await record(qrPay.orderId, { type: "PaymentRecorded", paymentId: newId(), method: "paynow", amountCents: qrPay.amountCents, confirmed: true });
    if (how === "cash") await record(qrPay.orderId, { type: "PaymentRecorded", paymentId: newId(), method: "cash", amountCents: qrPay.amountCents, confirmed: true });
    setQrPay(null);
    if (how !== "done") void syncNow();
  }

  // The card terminal (cardTerminals.ts on the server): what this outlet has, and the ways of paying the shop sends to it. The till
  // sends the order to the server first, the server sends the amount to the terminal, and the till waits for the server's word.
  const [tpOptions, setTpOptions] = useState<{ terminals: Array<{ id: string; name: string }>; methods: Array<{ id: string; label: string }> }>({ terminals: [], methods: [] });
  const [tpPay, setTpPay] = useState<null | { orderId: string; keep: boolean; held: string[]; method: string; label: string; /** One check of a split bill. */ checkId?: string; /** A part of what is owed; the rest is paid another way. */ partCents?: number; /** What the order still owes once this is paid. */ leftCents?: number; paymentId?: string; amountCents?: number; terminal?: string; state: "sending" | "choose" | "waiting" | "checking" | "paid" | "failed" | "unknown"; message?: string }>(null);
  const tpPart = useRef<number | null>(null);
  useEffect(() => {
    if (!staff || !online || training) { setTpOptions({ terminals: [], methods: [] }); return; }
    let alive = true;
    void staffFetch("/api/payments/terminal/options").then(async (r) => { if (alive && "res" in r && r.res.ok) setTpOptions((await r.res.json()) as typeof tpOptions); });
    return () => { alive = false; };
  }, [staff, online, training]);
  /** The terminal's way of paying behind a tender on the payment panel, if the outlet's terminal takes it. */
  const terminalMethod = (t: Tender): { id: string; label: string } | null => tpOptions.methods.find((m) => (t === "card" ? m.id === "card" : t === `tp-${m.id}`)) ?? null;
  useEffect(() => {
    if (!tpPay?.paymentId || (tpPay.state !== "waiting" && tpPay.state !== "checking")) return;
    const id = tpPay.paymentId;
    const poll = window.setInterval(async () => {
      const r = await staffFetch(`/api/payments/terminal/status/${id}`);
      if (!("res" in r) || !r.res.ok) return; // no answer from our own server: keep waiting, the payment is not lost
      const j = (await r.res.json()) as { state: "waiting" | "checking" | "paid" | "failed" | "unknown"; message?: string; leftCents?: number };
      if (j.state === "paid") await syncNow(); // the payment is on the order at the server: fetch it before the till goes on
      setTpPay((p) => (p && p.paymentId === id ? { ...p, state: j.state, message: j.message, leftCents: j.leftCents } : p));
    }, 1500);
    return () => window.clearInterval(poll);
  }, [tpPay?.paymentId, tpPay?.state]);
  // A payment the terminal took ends like any other. One that settles the order: the completion window, with the receipt. A part of
  // an order, or one check of a split bill with others still to pay: back to where the rest is paid (TengSern, 23 Dec 2026).
  useEffect(() => {
    if (tpPay?.state !== "paid") return;
    const o = orders.find((x) => x.orderId === tpPay.orderId), left = tpPay.leftCents ?? 0, paid = formatMoney(tpPay.amountCents ?? 0);
    if (left <= 0) {
      if (tpPay.checkId) { setPayView(false); setPayCheckId(null); resetOrder(); setView("order"); }
      setDone({ orderId: tpPay.orderId, queue: o?.queueNumber ?? undefined, change: 0, total: tpPay.checkId && o ? orderTotals(o, config).total : tpPay.amountCents ?? 0 });
    } else if (tpPay.checkId) {
      setPayView(false); setPayCheckId(null); setView("checks");
      notify(`${tpPay.label} ${paid} paid on this check.`);
    } else {
      if (o && o.orderId !== orderId) loadOrder(o);
      setPayView(true);
      notify(`${tpPay.label} ${paid} paid. ${formatMoney(left)} left to pay.`);
    }
    setTpPay(null);
  }, [tpPay?.state]);

  async function askTerminal(orderId: string, method: { id: string; label: string }, keep: boolean, held: string[], terminalId?: string, of: { checkId?: string; partCents?: number } = {}): Promise<void> {
    const base = { orderId, keep, held, method: method.id, label: method.label, ...of };
    setTpPay({ ...base, state: "sending" });
    // The server works out the amount from the order as it has it, so everything on this order must have reached it first.
    if ((await unsynced()).some((e) => e.orderId === orderId)) await syncNow();
    if ((await unsynced()).some((e) => e.orderId === orderId)) return setTpPay({ ...base, state: "failed", message: "This order has not reached the server yet, so the terminal would be sent the wrong amount. Check the connection and try again." });
    const chosen = terminalId ?? (tpOptions.terminals.length > 1 ? (localStorage.getItem("pos.cardTerminal") ?? undefined) : undefined);
    const send = () => staffFetch("/api/payments/terminal/charge", { method: "POST", body: { orderId, method: method.id, ...(of.checkId ? { checkId: of.checkId } : {}), ...(of.partCents ? { amountCents: of.partCents } : {}), ...(chosen && tpOptions.terminals.some((t) => t.id === chosen) ? { terminalId: chosen } : {}) } });
    let r = await send();
    if ("res" in r && r.res.status === 404) { await syncNow(); r = await send(); }
    if (!("res" in r)) return setTpPay({ ...base, state: "failed", message: "Could not reach the server, so nothing was sent to the terminal. Check the connection and try again." });
    const j = (await r.res.json().catch(() => ({}))) as { error?: string; message?: string; paymentId?: string; amountCents?: number; state?: "waiting" | "checking" | "paid" | "failed" | "unknown"; terminal?: { id: string; name: string } };
    if (r.res.ok && j.paymentId) {
      if (j.terminal?.id && tpOptions.terminals.length > 1) localStorage.setItem("pos.cardTerminal", j.terminal.id);
      return setTpPay({ ...base, paymentId: j.paymentId, amountCents: j.amountCents, terminal: j.terminal?.name, state: j.state ?? "waiting", message: j.message });
    }
    if (j.error === "choose_terminal") return setTpPay({ ...base, state: "choose" });
    if (j.error === "bad_amount") { void syncNow(); return setTpPay({ ...base, state: "failed", message: j.message ?? "That amount is more than what is owed." }); }
    if (j.error === "nothing_to_pay") { void syncNow(); return setTpPay({ ...base, state: "failed", message: "This order has nothing left to pay." }); }
    setTpPay({ ...base, state: "failed", message: j.message ?? (j.error === "no_terminal" || j.error === "terminal_not_set_up" ? "This outlet's card terminal is not set up. A manager does it in Settings." : j.error === "method_not_offered" ? "The shop does not take this on the terminal." : "The payment could not be sent to the terminal. Try again.") });
  }
  /** oid: the order the points and coupon were already spent against (cancelling it gives them back). */
  async function payWithTerminal(method: { id: string; label: string }, oid = orderId ?? newId()) {
    // A part of the bill (Split payment): the terminal takes this much, and the cashier is brought back to pay the rest.
    const partCents = tpPart.current ?? undefined;
    tpPart.current = null;
    if (!bag.length || qrBusy || payLock.current) return;
    payLock.current = true; setQrBusy(true);
    // Vouchers and part payments taken first are recorded on the order before the terminal is asked, so the terminal takes what is left.
    const pre = preTenders;
    // A table's bill stays open if the payment is given up; so does an order that already holds payments.
    const keep = !!orderId || pre.length > 0;
    const placed = await place(null, oid, true);
    if (placed) for (const v of pre) await record(oid, { type: "PaymentRecorded", paymentId: newId(), method: v.method ?? "other", ...(v.method === "cash" ? {} : { tender: v.tender, tenderName: v.tenderName }), amountCents: v.amountCents, confirmed: true });
    await syncNow();
    if (placed) await askTerminal(oid, method, keep, pre.map((v) => v.tenderName), undefined, partCents ? { partCents } : {});
    setPayView(false);
    payLock.current = false; setQrBusy(false);
  }
  /** Ask the terminal to drop a payment the customer has not made yet. It is over only when the server says so. */
  async function cancelTerminal() {
    if (!tpPay?.paymentId) return;
    const id = tpPay.paymentId;
    const r = await staffFetch(`/api/payments/terminal/${id}/cancel`, { method: "POST", body: {} });
    if (!("res" in r) || !r.res.ok) return notify("Could not reach the server to cancel. If the customer has not paid, press Cancel on the terminal itself.");
    const j = (await r.res.json()) as { state: "waiting" | "checking" | "paid" | "failed" | "unknown"; message?: string };
    setTpPay((p) => (p && p.paymentId === id ? { ...p, state: j.state, message: j.message } : p));
    if (j.state === "waiting" && j.message) notify(j.message);
  }
  /** Leave a payment that did not go through: back to the order as it was, or cancel a new order outright. */
  async function closeTerminal(how: "back" | "cancel") {
    if (!tpPay) return;
    if (tpPay.checkId) { setTpPay(null); void syncNow(); return; } // still on the check's payment screen: nothing on it has changed
    if (how === "cancel" && !tpPay.keep) await record(tpPay.orderId, { type: "StageSet", stage: "cancelled" });
    if (how === "back" || tpPay.keep) {
      const o = orders.find((x) => x.orderId === tpPay.orderId);
      if (o && o.orderId !== orderId) loadOrder(o);
      notify(tpPay.held.length ? `Back on the order. ${tpPay.held.join(", ")} ${tpPay.held.length === 1 ? "is" : "are"} already on it: take the rest another way.` : "Back on the order. Nothing on it has changed.");
    }
    setTpPay(null);
    void syncNow();
  }

  useEffect(() => {
    let alive = true;
    if (!customerId || !online || !staff) setBalance(null);
    else void getBalance(customerId).then((b) => alive && setBalance(b));
    if (!customerId || !online || !staff) { setMemberInfo(null); setUsePoints(false); }
    else void loadMember(customerId, orderId ?? pendingId.current).then((m) => { if (alive) { setMemberInfo(m); if (!m) setUsePoints(false); } });
    return () => {
      alive = false;
    };
  }, [customerId, online, staff]);

  const notify = (text: string) => {
    setFlash(text);
    window.setTimeout(() => setFlash(null), 4000);
  };

  // Prices come from the catalog for this outlet + channel, resolved on the device (works offline).
  const menu = useMemo(() => menuFor(catalog, { outletId: config.outletName, channelId }), [catalog, config.outletName, channelId]);
  // What the tiles show: the same, plus the items switched off on this price list, greyed out.
  const tillMenu = useMemo(() => tillMenuFor(catalog, { outletId: config.outletName, channelId }, menu), [catalog, config.outletName, channelId, menu]);

  // Switching channel (or a price change arriving) reprices the bag; items the channel doesn't sell are dropped.
  useEffect(() => {
    setBag((cur) => {
      const soldOutOptions: string[] = [];
      const next = cur.flatMap((l) => {
        if (l.sent || l.extra) return [l];
        const e = (l.channelId ? menuFor(catalog, { outletId: config.outletName, channelId: l.channelId }) : menu).find((m) => m.id === l.item.id);
        if (l.build) { const b = e && hasBuilder(e.builder) ? priceBuild(e.builder, l.build, e.priceCents, { ruleVersion: catalog.version }) : null; return e && b?.ok ? [{ ...l, item: e, stored: b, options: builtLines(b), unitCents: b.unitCents }] : []; }
        const r = e ? resolveOptions(e.options, l.selection) : null;
        // An option on this line was just marked sold out: say which, so the cashier can offer something else.
        if (e && r && !r.ok && r.error === "option_sold_out") {
          const gone = l.selection.flatMap((x) => { const c = e.options?.find((g) => g.id === x.groupId)?.choices.find((y) => y.id === x.choiceId); return c?.soldOut ? [c.name] : []; });
          soldOutOptions.push(`${e.name}${gone.length ? ` (${gone.join(", ")} sold out)` : " (an option is sold out)"}`);
        }
        if (e && l.weight) return e.byWeight ? [{ ...l, item: e, unitCents: weighedPrice(l.weight.grams, e.priceCents) }] : [];
        return e && r?.ok ? [{ ...l, item: e, options: r.options, unitCents: e.priceCents + r.extraCents }] : [];
      });
      const dropped = cur.length - next.length - soldOutOptions.length;
      if (soldOutOptions.length) notify(`Taken off the ticket: ${soldOutOptions.join("; ")}. Add it again with another choice.`);
      if (dropped > 0) notify(`${dropped} item(s) removed: not sold in ${channel.name}.`);
      return next.length === cur.length && next.every((l, i) => l.unitCents === cur[i]!.unitCents && l.item.pricebookId === cur[i]!.item.pricebookId && l.item.taxGroup === cur[i]!.item.taxGroup && JSON.stringify(l.item.pack ?? null) === JSON.stringify(cur[i]!.item.pack ?? null) && JSON.stringify(l.options.map((o) => o.pack ?? null)) === JSON.stringify(cur[i]!.options.map((o) => o.pack ?? null))) ? cur : next;
    });
  }, [menu]);

  /**
   * The cashier changes the order type of the whole order: every item follows it, the ones moved to another order type on their own included
   * (TengSern, 14 Dec 2026: price follows the channel strictly; changing the main channel resets all items to it). Items already sent stay as sold.
   */
  const changeOrderChannel = (id: string) => {
    if (id === channelId) return;
    const moved = bag.filter((l) => !l.sent && !l.extra && l.channelId).length;
    if (moved) setBag((cur) => cur.map((l) => (!l.sent && !l.extra && l.channelId ? { ...l, channelId: undefined, channelName: undefined } : l)));
    setChosenChannel(id);
    if (moved) notify(`${moved} item(s) that had their own order type now follow ${channels.find((c) => c.id === id)?.name ?? "the order"}.`);
  };

  // Discounts staff gave: on a line (tied to its bag key) or on the whole bill.
  const staffDiscounts: StaffDiscount[] = [
    ...bag.flatMap((b) => (b.discounts ?? []).map((d): StaffDiscount => ({ id: d.id, scope: "line", lineId: b.key, kind: d.kind, value: d.value, reason: d.reason, at: 0 }))),
    ...billDiscounts.map((d): StaffDiscount => ({ id: d.id, scope: "bill", kind: d.kind, value: d.value, reason: d.reason, at: 0 })),
  ];
  // Opening the member panel reads their credit, points and orders afresh.
  useEffect(() => { if (dialog === "customer" && customerId && online && staff) void loadMember(customerId, orderId ?? pendingId.current).then((m) => m && setMemberInfo(m)); }, [dialog]); // eslint-disable-line react-hooks/exhaustive-deps
  const openedOrder = orderId ? orders.find((o) => o.orderId === orderId) : undefined;
  const openedTax = openedOrder?.taxOn;
  // Points already spent on this order stay as they are; otherwise the attached member's points are used when staff asked for them.
  const pointsIn = openedOrder?.pointsRedeemed ? { balance: openedOrder.pointsRedeemed, requested: openedOrder.pointsRedeemed } : usePoints && memberInfo?.rewards.pointsEnabled && !openedOrder?.split ? { balance: memberInfo.member.points, requested: null } : null;
  /** A line sold through another dining channel follows that channel's service charge, not the order's. */
  const lineService = (b: BagLine): { serviceCharge?: boolean } => { const c = b.channelId && b.channelId !== channelId ? catalog.channels.find((x) => x.id === b.channelId) : undefined; return c ? { serviceCharge: c.serviceCharge } : {}; };
  /** Lines not yet sent whose item has since been marked sold out. */
  const soldOutNow = bag.filter((l) => !l.sent && !l.extra && menu.find((m) => m.id === l.item.id)?.soldOut);
  // Promotions on the bag as it stands, worked out on the device (so they apply with no network). A free product a promotion already added is left out.
  const pickedKeys = Object.fromEntries(Object.entries(promoPicks).flatMap(([id, pk]) => { const b = bag.find((x) => (pk.key !== undefined && x.key === lineIdOfKey(pk.key)) || (pk.lineId !== undefined && x.sent?.lineId === lineIdOfKey(pk.lineId))); return b ? [[id, rekeyLine(pk.key ?? pk.lineId!, () => b.key)] as const] : []; }));
  // Promotions this ticket may not have: the member's used-up ones, and, on a till that is offline where the shop chose to hold them,
  // every promotion with a total limit (the till cannot count what other tills gave).
  const promoHeld = [
    ...(memberInfo && customerId === memberInfo.member.id ? memberInfo.promoExhausted ?? [] : []),
    ...(!online && shiftSettings().offlineLimitedPromos === "hold" ? (catalog.promotions ?? []).filter((p) => p.maxTotal !== undefined).map((p) => p.id) : []),
  ];
  const promo = promotionsForBasket(
    bag.map((b) => ({ lineId: b.key, productId: b.item.id, unitCents: effUnit(b), qty: b.qty, pack: packOf(b), options: optionsOf(b), ...(b.promoGift ? { promoGift: b.promoGift } : {}) })),
    catalog.promotions,
    (id) => catalog.products.find((x) => x.id === id)?.category,
    { at: Date.now(), picks: pickedKeys, member: !!memberInfo && customerId === memberInfo.member.id, ...(promoHeld.length ? { exhausted: new Set(promoHeld) } : {}), priceOf: (id) => { const m = menu.find((x) => x.id === id); return m && !m.soldOut && !m.byWeight ? m.priceCents : undefined; } },
  );
  // A purchase-with-purchase price that was on the ticket and no longer is while its items still are (H3): say so, once.
  const pwpOn = promo.applied.filter((a) => a.kind === "pwp").map((a) => a.promotionId).join(",");
  const pwpWas = useRef("");
  useEffect(() => {
    const gone = pwpWas.current.split(",").filter((id) => id && !pwpOn.split(",").includes(id));
    pwpWas.current = pwpOn;
    for (const id of gone) {
      const p = (catalog.promotions ?? []).find((x) => x.id === id);
      const still = p && bag.some((b) => qualifies(p.target, { productId: b.item.id, category: b.item.category }));
      if (p && still && p.mechanic.kind === "pwp") notify(`${p.name}: the special price was withdrawn because the order is now below ${formatMoney(p.mechanic.thresholdCents)}. The items are back at their normal price.`);
    }
  }, [pwpOn]);
  /** Free products the bag should carry that are not on the order yet, and ones on the order that are no longer earned. */
  const giftsOnOrder = (promotionId: string, productId: string) => bag.filter((b) => b.promoGift === promotionId && b.item.id === productId).reduce((n, b) => n + b.qty, 0);
  const giftsToAdd = promo.gifts.map((g) => ({ ...g, qty: g.qty - giftsOnOrder(g.promotionId, g.productId) })).filter((g) => g.qty > 0);
  // For a split bill: each line's promotion share, and the sets that stay on one check when sharing is off (Ruling 4). By order line id.
  const orderLineId = (key: string) => bag.find((b) => b.key === key)?.sent?.lineId ?? key;
  const promoByLine = new Map<string, number>();
  for (const [key, v] of Object.entries(promo.lines)) { const id = orderLineId(lineIdOfKey(key)); promoByLine.set(id, (promoByLine.get(id) ?? 0) + v.savingCents); }
  const promoSets = promo.applied.filter((a) => a.set && a.set.length > 0).map((a) => ({ name: a.name, lineIds: [...new Set([...a.set!.map((k) => orderLineId(lineIdOfKey(k))), ...bag.filter((b) => b.promoGift === a.promotionId).map((b) => b.sent?.lineId ?? b.key)])] })).filter((k) => k.lineIds.length > 1);
  /** A member's voucher that is good for certain items only is worth at most what those items cost on this ticket. */
  const rewardLimited = (c: TillCoupon): TillCoupon => (c.memberVoucher && (c.memberVoucher.productIds.length || c.memberVoucher.categories.length)
    ? { ...c, value: couponWorth({ amountCents: c.value, productIds: c.memberVoucher.productIds, categories: c.memberVoucher.categories }, bag.map((b) => ({ productId: b.item.id, category: b.item.category, cents: effUnit(b) * b.qty }))).amountCents }
    : c);
  const priceInput = {
    lines: bag.map((b) => ({ name: b.item.name, unitCents: effUnit(b), qty: b.qty, ...promoShares((k) => promo.lines[k]?.savingCents, b.key, { qty: b.qty, pack: packOf(b), options: optionsOf(b) }), pointsExempt: b.item.pointsExempt, bcrs: !!b.item.bcrs, bcrsUnits: b.item.bcrsUnits, taxInclusive: b.item.taxInclusive, taxGroup: b.item.taxGroup, options: optionsOf(b), pack: packOf(b), ...lineService(b) })),
    fulfilment,
    serviceCharge: channel.serviceCharge,
    promoCents: promo.savingCents,
    voucherCents: (openedOrder?.vouchersRedeemed ?? []).reduce((n, v) => n + v.amountCents, 0) + vouchers.reduce((n, v) => n + v.amountCents, 0),
    discountCents: staffDiscountCents(bag.map((b) => ({ lineId: b.key, unitCents: effUnit(b), qty: b.qty, pack: packOf(b), options: optionsOf(b) })), staffDiscounts).totalCents,
    ...(taxOff ? { taxRemoved: true } : {}),
    points: pointsIn,
    // A coupon already on the order stays as it was applied; one just scanned is worked out on the items as they stand.
    coupon: openedOrder?.coupon ? { amountCents: openedOrder.coupon.amountCents, minSpendCents: openedOrder.coupon.minSpendCents } : coupon ? { amountCents: couponCents(rewardLimited(coupon), Math.max(0, bag.reduce((n, b) => n + effUnit(b) * b.qty + packCents({ qty: b.qty, pack: packOf(b), options: optionsOf(b) }), 0) - promo.savingCents)), minSpendCents: coupon.minSpendCents } : null,
    // An order already opened keeps the tax answer it was opened with, even if the outlet's setting has changed since.
    config: (openedTax === undefined || openedTax === config.pricing.gstOn) && (openedOrder?.serviceRate === undefined || openedOrder.serviceRate === config.pricing.serviceRate) ? config.pricing : { ...config.pricing, ...(openedTax !== undefined ? { gstOn: openedTax } : {}), ...(openedOrder?.serviceRate !== undefined ? { serviceRate: openedOrder.serviceRate } : {}) },
  };
  // A fee on the whole order: a percentage is of the items left after discounts.
  const unfeed = priceOrder(priceInput);
  const feeCents = fees.length ? feeCentsOf(fees, unfeed.subtotal - unfeed.promoDiscount - unfeed.couponDiscount - unfeed.voucherDiscount - unfeed.discountCents) : 0;
  const priced = feeCents ? priceOrder({ ...priceInput, feeCents }) : unfeed;

  /** A discount or price change the staff member chose (and a manager approved when needed). */
  function applyChoice(c: DiscountChoice) {
    const target = sheet;
    setSheet(null);
    if (!target) return;
    const mk = { id: newId(), reason: c.reason, ...(c.approver ? { approver: c.approver } : {}) };
    if (c.kind === "price") {
      if (target.scope === "line") { const o = { unitCents: c.value, reason: c.reason, ...(c.approver ? { approver: c.approver } : {}) }; setBag((cur) => cur.map((l) => (l.key === target.key ? { ...l, override: o } : l))); }
      return;
    }
    const d = { ...mk, kind: c.kind, value: c.value };
    if (target.scope === "bill") setBillDiscounts((cur) => [...cur, d]);
    else setBag((cur) => cur.map((l) => (l.key === target.key ? { ...l, discounts: [...(l.discounts ?? []), d] } : l)));
  }

  /** The F-Template's line panel: other choices for a line still on the till. The same choices as a line already there become one line. */
  const gridOptions = (old: BagLine, selection: ChosenOptionInput[]) => {
    if (splitLocked()) return notify(SPLIT_LOCKED);
    const r = resolveOptions(old.item.options, selection);
    if (!r.ok) return;
    const key = `${old.item.id}#${r.key}`;
    if (key === old.key) return;
    setBag((cur) => (cur.some((l) => l.key === key)
      ? cur.filter((l) => l.key !== old.key).map((l) => (l.key === key ? { ...l, qty: l.qty + old.qty } : l))
      : cur.map((l) => (l.key === old.key ? { ...l, key, selection, options: r.options, ...unitOf(l.item, r.extraCents), override: undefined } : l))));
    return key;
  };
  const [picking, setPicking] = useState<MenuEntry | null>(null);
  /** A scanned code that is on more than one item, waiting for the cashier to say which. */
  const [codeChoice, setCodeChoice] = useState<{ code: string; matches: BarcodeMatch<MenuEntry>[] } | null>(null);
  // "Make it a meal?": the combos offered for an item just tapped, and the choices a chosen meal starts from.
  const [meal, setMeal] = useState<{ item: MenuEntry; offers: UpsellOffer[] } | null>(null);
  const [pickStart, setPickStart] = useState<ChosenOptionInput[] | undefined>(undefined);
  /** The bag line whose choices are being changed (hot to iced, an extra added). */
  const [editing, setEditing] = useState<BagLine | null>(null);

  /** A member is attached, so items with a member price sell at it. */
  const isMember = !!memberInfo && customerId === memberInfo.member.id;
  const unitOf = (item: MenuEntry, extraCents: number) => ({ unitCents: basePriceFor(item, isMember) + extraCents, ...(isMember && item.memberPriceCents !== undefined ? { memberPriced: true } : { memberPriced: undefined }) });
  // Attaching or removing the member reprices what has not been sent yet. A price set by hand stays as it was set.
  useEffect(() => {
    setBag((cur) => {
      let touched = false;
      const next = cur.map((l) => {
        if (l.sent || l.extra || l.item.memberPriceCents === undefined) return l;
        if (l.build) { const f = builtFields(l.item, l.build); if (!f || (f.unitCents === l.unitCents && !!f.memberPriced === !!l.memberPriced)) return l; touched = true; return { ...l, ...f }; }
        const r = resolveOptions(l.item.options, l.selection);
        if (!r.ok) return l;
        const u0 = unitOf(l.item, r.extraCents);
        const u = l.weight ? { ...u0, unitCents: weighedPrice(l.weight.grams, u0.unitCents) } : u0;
        if (u.unitCents === l.unitCents && !!u.memberPriced === !!l.memberPriced) return l;
        touched = true;
        return { ...l, ...u };
      });
      return touched ? next : cur;
    });
  }, [isMember]); // eslint-disable-line react-hooks/exhaustive-deps
  /** Sell one line through another dining channel: it takes that channel's price (options included). A price set by hand is dropped. */
  const setLineChannel = (old: BagLine, chId: string) => {
    const e = menuFor(catalog, { outletId: config.outletName, channelId: chId }).find((x) => x.id === old.item.id);
    const back = chId === channelId;
    const name = channels.find((c) => c.id === chId)?.name;
    if (old.build) {
      const f = e ? builtFields(e, old.build) : null;
      if (!e || !f) return;
      setBag((cur) => cur.map((x) => (x.key === old.key ? { ...x, item: e, ...f, override: undefined, ...(back ? { channelId: undefined, channelName: undefined } : { channelId: chId, channelName: name }) } : x)));
      if (old.override) notify("The price you set was taken off, because the channel changed.");
      return;
    }
    const r = e ? resolveOptions(e.options, old.selection) : null;
    if (!e || !r?.ok) return;
    // An open-price item keeps the price the cashier typed: it has no other.
    if (e.openPrice) return setBag((cur) => cur.map((x) => (x.key === old.key ? { ...x, item: e, ...(back ? { channelId: undefined, channelName: undefined } : { channelId: chId, channelName: name }) } : x)));
    setBag((cur) => cur.map((x) => (x.key === old.key ? { ...x, item: e, options: r.options, ...unitOf(e, r.extraCents), override: undefined, ...(back ? { channelId: undefined, channelName: undefined } : { channelId: chId, channelName: name }) } : x)));
    if (old.override) notify("The price you set was taken off, because the channel changed.");
  };
  // Taking over: someone else's order was left on this till (it locked, or they stepped away) and this person carries it on. It is written to the audit log.
  useEffect(() => {
    if (!staff) return;
    const KEY = isTraining() ? "pos.bagOwner.practice" : "pos.bagOwner";
    try {
      if (!bag.length) return void localStorage.removeItem(KEY);
      const owner = JSON.parse(localStorage.getItem(KEY) ?? "null") as { code: string; name: string } | null;
      if (owner && owner.code !== staff.code) {
        notify(`You took over ${owner.name}'s order.`);
        if (!isTraining()) void staffFetch("/api/auth/takeover", { body: { from: owner.name, orderId, items: bag.length } });
        // An order already sent has its own trail: the takeover is written there too (a new, unsent order has no trail yet).
        if (orderId) void record(orderId, { type: "OrderTakenOver", from: owner.name, byName: staff.name });
      }
      if (!owner || owner.code !== staff.code) localStorage.setItem(KEY, JSON.stringify({ code: staff.code, name: staff.name }));
    } catch { /* storage not available: nothing to note */ }
  }, [staff?.code, bag.length > 0]); // eslint-disable-line react-hooks/exhaustive-deps
  /** Press and hold a line: sell it through the next dining channel that sells it (decision Q5: one item take away on a dine-in order). */
  const cycleLineChannel = (key: string) => {
    const l = bag.find((x) => x.key === key);
    if (!l || l.sent || l.extra) return;
    const cur = l.channelId ?? channelId, at = channels.findIndex((c) => c.id === cur);
    for (let i = 1; i < channels.length; i++) {
      const c = channels[(at + i) % channels.length]!;
      if (!menuFor(catalog, { outletId: config.outletName, channelId: c.id }).some((x) => x.id === l.item.id)) continue;
      setLineChannel(l, c.id);
      return notify(`${l.item.name}: ${c.name}`);
    }
    notify(`${l.item.name} is not sold in another dining option.`);
  };
  /** Enter Barcode: the item with this barcode or SKU goes onto the order (its options are asked for when it has any). */
  /** The channel a delivery slip is rung up on: the one named like its platform (Grab for GrabFood), else the shop's first delivery channel, else the one in use. */
  const slipChannel = (platform: string | null) => {
    const flat = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
    const p = flat(platform ?? "");
    return (p ? channels.find((c) => flat(c.name) && (p.includes(flat(c.name)) || flat(c.name).includes(p))) : undefined) ?? channels.find((c) => c.kind === "delivery") ?? channel;
  };
  /**
   * A delivery slip read from a photo goes on the ticket as a new order for the cashier to check (Q&A H-2). Plain items go on with their
   * quantity; the slip's options and notes ride along as the line's kitchen note. An item that needs choices, is weighed, is sold out or
   * is not sold on that channel is not guessed at: it is named back for the cashier to add by hand.
   */
  const loadSlip = (slip: Slip, picks: SlipPick[]): string[] => {
    const ch = slipChannel(slip.platform);
    const sold = menuFor(catalog, { outletId: config.outletName, channelId: ch.id });
    const byHand: string[] = [];
    const lines: BagLine[] = [];
    for (const { line, productId } of picks) {
      const said = `${line.qty} × ${line.name}${line.options.length ? ` (${line.options.join(", ")})` : ""}`;
      if (!productId) { byHand.push(`${said}: no item was chosen for it`); continue; }
      const item = sold.find((m) => m.id === productId);
      if (!item) { byHand.push(`${said}: not sold in ${ch.name}`); continue; }
      if (item.soldOut) { byHand.push(`${said}: ${item.name} is marked sold out`); continue; }
      if (item.byWeight || item.openPrice || hasBuilder(item.builder)) { byHand.push(`${said}: ${item.name} is ${item.byWeight ? "sold by weight" : item.openPrice ? "priced at the till" : "built to order"}`); continue; }
      const r = resolveOptions(item.options, []);
      if (!r.ok) { byHand.push(`${said}: ${item.name} needs its options chosen`); continue; }
      const note = [...line.options, ...(line.note ? [line.note] : [])].join("; ").slice(0, 140);
      const key = `${item.id}#${r.key}${note ? `#slip${lines.length}` : ""}`;
      const same = lines.find((l) => l.key === key);
      if (same) same.qty += line.qty;
      else lines.push({ key, item, qty: line.qty, selection: [], options: r.options, ...unitOf(item, r.extraCents), ...(note ? { note } : {}) });
    }
    resetOrder();
    setChosenChannel(ch.id);
    setBag(lines);
    setOrderNote(`${slipTitle(slip)}${slip.totalCents !== null ? ` · slip total ${formatMoney(slip.totalCents)}` : ""}`.slice(0, 200));
    return byHand;
  };
  /** What a variant's own code picked, in words: "Large Iced". Empty for the item itself. */
  const variantWords = (found: BarcodeMatch<MenuEntry>): string => { const r = found.variant ? resolveOptions(found.item.options, found.variant) : null; return r?.ok ? r.options.filter((o) => o.variant).map((o) => o.name).join(" ") : ""; };
  const addByBarcode = (code: string): string => {
    // A scan while the cashier is still choosing for the one before would be lost, or worse, taken as the answer: it waits.
    if (codeChoice) return "Choose which item the last scan was first.";
    const all = findAllByBarcode(menu, code);
    if (!all.length) return findByBarcode(catalog.products, code) ? `That item is not sold in ${channel.name}.` : `No item has the code ${code}.`;
    // The same code on more than one item: the cashier says which one is in their hand.
    if (all.length > 1) { setDialog(null); setCodeChoice({ code: code.trim(), matches: all }); return ""; }
    return addFound(all[0]!);
  };
  /** One item found by its code goes onto the order (its options, weight or price are asked for when it needs them). */
  const addFound = (found: BarcodeMatch<MenuEntry>): string => {
    const hit = found.item;
    if (hit.soldOut) return `${hit.name} is sold out.`;
    // A variant's own code says exactly which one: it goes straight in when nothing else has to be chosen.
    if (found.variant) {
      const r = resolveOptions(hit.options, found.variant);
      if (r.ok) { addWith(hit, found.variant); return `Added ${hit.name} (${r.options.filter((o) => o.variant).map((o) => o.name).join(" ")}).`; }
    }
    if (hit.notice) { setDialog(null); setNoticeItem(hit); return ""; }
    if (hit.byWeight) { setDialog(null); setWeighing(hit); return ""; }
    if (hit.options?.length || hasBuilder(hit.builder)) { setDialog(null); setPicking(hit); return ""; }
    addWith(hit, []);
    return `Added ${hit.name}.`;
  };
  // Retail: a barcode scanner types the code quickly and presses Enter. When that happens with no box being typed in, the item is added
  // straight away. Slow typing (a person) is ignored, so the keyboard can still be used for everything else.
  const scanAdd = useRef(addByBarcode);
  scanAdd.current = addByBarcode;
  useEffect(() => {
    if (config.serviceMode !== "retail" || view !== "order" || payView || dialog) return;
    let buf = "", last = 0;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable)) return;
      const now = Date.now();
      if (now - last > 80) buf = "";
      last = now;
      if (e.key === "Enter") { if (buf.length >= 4) { const said = scanAdd.current(buf); if (said) notify(said); e.preventDefault(); } buf = ""; return; }
      if (e.key.length === 1 && /[A-Za-z0-9._-]/.test(e.key)) buf += e.key;
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [config.serviceMode, view, payView, dialog]);
  /** Hand Over: the order a scanned or typed code means, as the dialog shows it. */
  const findForHandover = (code: string): HandoverOrder | null => {
    const o = findOrderByCode(orders, code, { now: Date.now() });
    if (!o) return null;
    const t = orderTotals(o, config), paid = confirmedPaid(o), live = o.lines.filter((l) => l.qty > 0);
    return {
      orderId: o.orderId, number: o.queueNumber ?? o.spot ?? o.orderId.slice(0, 6).toUpperCase(), where: o.channelName ?? o.fulfilment, customer: o.customerName ?? "",
      when: new Date(o.openedAt).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Singapore" }),
      items: live.map((l) => ({ qty: l.qty, name: l.name, detail: optionLines(l.options ?? []).join(" · ") })), itemCount: live.reduce((n, l) => n + l.qty, 0),
      total: formatMoney(t.total), owing: formatMoney(Math.max(0, t.total - paid)), paid: paid >= t.total, ready: o.stage === "ready" || o.stage === "completed",
      cancelled: o.stage === "cancelled" || !!o.voided, handedTo: o.handover ? `${o.handover.to} at ${new Date(o.handover.at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Singapore" })}` : "",
    };
  };
  /** Record who took the order; an order that was waiting to be collected is finished by this. */
  const handOver = async (id: string, to: string, ref: string) => {
    const o = orders.find((x) => x.orderId === id);
    await record(id, { type: "OrderHandedOver", to, ...(ref ? { ref } : {}), ...(staff ? { byName: staff.name } : {}) });
    if (o && o.stage !== "completed" && o.stage !== "cancelled" && confirmedPaid(o) >= orderTotals(o, config).total) await record(id, { type: "StageSet", stage: "completed" });
  };
  /** Print Invoice: the order as it stands, as plain lines. */
  const invoiceLines = (): string[] => {
    const pad = (left: string, right: string) => (left.length + right.length >= 40 ? `${left}\n${" ".repeat(Math.max(0, 40 - right.length))}${right}` : left + " ".repeat(40 - left.length - right.length) + right);
    return [
      config.name.toUpperCase(), config.outletLabel ?? config.outletName, new Date().toLocaleString("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Singapore" }),
      `${channel.name}${channel.kind === "dine_in" && spot ? ` · ${spot}` : ""}${linked?.queueNumber ? ` · Order ${linked.queueNumber}` : ""}`, "-".repeat(40),
      ...bag.flatMap((l) => [pad(`${l.qty} x ${l.item.name}`, formatMoney(effUnit(l) * l.qty)), ...optionLines(l.options).map((o) => `   ${o}`)]),
      "-".repeat(40),
      ...totalsLines(priced).map((t) => pad(t.label, `${t.negative ? "-" : ""}${formatMoney(t.cents)}`)),
      ...(paidSoFar > 0 ? [pad("Paid", formatMoney(paidSoFar)), pad("Balance due", formatMoney(due))] : []),
      "", "This is not a receipt.",
    ];
  };
  /** Put an item in the bag with its chosen options (none for a plain item). */
  /**
   * A bill split into checks is locked (decision Q41): the checks' amounts were fixed when it was split, so nothing on the ticket may change
   * until the split is cleared. Otherwise the checks would stop adding up to the order, and the order could never close.
   */
  const SPLIT_LOCKED = "This bill is split into checks. Clear the split to change items.";
  const splitLocked = () => !!(orderId && orders.find((o) => o.orderId === orderId)?.split);
  const addWith = (item: MenuEntry, selection: ChosenOptionInput[]) => {
    if (splitLocked()) return notify(SPLIT_LOCKED);
    const r = resolveOptions(item.options, selection);
    if (!r.ok) return;
    const key = `${item.id}#${r.key}`;
    const q = pendingQty;
    setPendingQty(1);
    setBag((cur) => {
      const found = cur.find((l) => l.key === key);
      return found ? cur.map((l) => (l === found ? { ...l, qty: l.qty + q } : l)) : [...cur, { key, item, qty: q, selection, options: r.options, ...unitOf(item, r.extraCents) }];
    });
  };
  /**
   * Change the choices on a line already in the bag. It keeps its quantity, note and discounts, takes the new price, and joins another line
   * if it now matches one. A price set by hand is dropped (the extras changed, so the manager's price no longer fits).
   */
  const changeChoices = (old: BagLine, selection: ChosenOptionInput[]) => {
    const r = resolveOptions(old.item.options, selection);
    if (!r.ok) return;
    const key = `${old.item.id}#${r.key}`;
    const dropped = !!old.override && r.key !== old.key.split("#").slice(1).join("#");
    setBag((cur) => {
      const rest = cur.filter((x) => x.key !== old.key);
      const same = rest.find((x) => x.key === key);
      if (same) return rest.map((x) => (x.key === key ? { ...x, qty: x.qty + old.qty } : x));
      return cur.map((x) => (x.key === old.key ? { ...x, key, selection, options: r.options, ...unitOf(x.item, r.extraCents), ...(dropped ? { override: undefined } : {}) } : x));
    });
    if (dropped) notify("The price you set no longer fits the new choices, so it was taken off.");
  };
  /**
   * Build-your-own (a bowl with groups, allowances and sizes): the same screen and the same pricing as the kiosk and the phone shop (event handout 1.8:
   * one flow for customer and cashier). The priced build is frozen onto the line; the order records it as the kiosk's orders do.
   */
  const priceBuilt = (item: MenuEntry, build: BuildInput): (StoredBuild & { memberPriced?: boolean }) | null => {
    if (!hasBuilder(item.builder)) return null;
    const r = priceBuild(item.builder, build, basePriceFor(item, isMember), { ruleVersion: catalog.version });
    return r.ok ? { ...r, ...(isMember && item.memberPriceCents !== undefined ? { memberPriced: true } : {}) } : null;
  };
  const builtKey = (item: MenuEntry, build: BuildInput, note: string) => `${item.id}#b:${JSON.stringify(build)}${note ? `#${note}` : ""}`;
  const builtFields = (item: MenuEntry, build: BuildInput) => {
    const r = priceBuilt(item, build);
    if (!r) return null;
    const { memberPriced, ...stored } = r;
    return { build, stored: stored as StoredBuild, options: builtLines(stored as StoredBuild), unitCents: stored.unitCents, memberPriced: memberPriced ? true : undefined };
  };
  const addBuilt = (item: MenuEntry, build: BuildInput, rawNote: string) => {
    if (splitLocked()) return notify(SPLIT_LOCKED);
    const f = builtFields(item, build);
    if (!f) return notify(`${item.name} could not be added: a choice is missing or sold out.`);
    const note = rawNote.trim().slice(0, 140);
    const key = builtKey(item, build, note);
    const q = pendingQty;
    setPendingQty(1);
    setBag((cur) => {
      const found = cur.find((l) => l.key === key);
      return found ? cur.map((l) => (l === found ? { ...l, qty: l.qty + q } : l)) : [...cur, { key, item, qty: q, selection: [], ...f, ...(note ? { note } : {}) }];
    });
  };
  /** Change a built line already on the ticket: same line, new picks and price; it joins another line if it now matches one. A price set by hand is dropped. */
  const changeBuilt = (old: BagLine, build: BuildInput, rawNote: string) => {
    const f = builtFields(old.item, build);
    if (!f) return notify(`${old.item.name} could not be changed: a choice is missing or sold out.`);
    const note = rawNote.trim().slice(0, 140);
    const key = builtKey(old.item, build, note);
    const dropped = !!old.override && JSON.stringify(build) !== JSON.stringify(old.build);
    setBag((cur) => {
      const rest = cur.filter((x) => x.key !== old.key);
      const same = rest.find((x) => x.key === key);
      if (same) return rest.map((x) => (x.key === key ? { ...x, qty: x.qty + old.qty } : x));
      return cur.map((x) => (x.key === old.key ? { ...x, key, ...f, note: note || undefined, ...(dropped ? { override: undefined } : {}) } : x));
    });
    if (dropped) notify("The price you set no longer fits the new choices, so it was taken off.");
  };
  // An item with options (hot or cold, extras...) or a build-your-own item asks first; a plain one goes straight in.
  // An item sold by weight is weighed first (its price is per kg); anything else as before.
  const [weighing, setWeighing] = useState<MenuEntry | null>(null);
  // In the W-Template every item opens its dialog (quantity, item discount, note), as on Waffle; elsewhere a plain item goes straight on.
  /** An open-price item waiting for the cashier to type its price. */
  const [pricing, setPricing] = useState<MenuEntry | null>(null);
  /** An open-price sale: its own line, at the price typed, recorded as a price set by hand. Above the shop's limit a manager approves it. */
  const addOpenPrice = async (item: MenuEntry, cents: number, note: string) => {
    if (splitLocked()) return notify(SPLIT_LOCKED);
    // The price dialog closes first, so the manager's prompt is not hidden behind it.
    setPricing(null);
    const a = !hasPerm(staff, "discount.approve") && cents > cachedPolicy().openPriceMaxCents ? await askManager("discount.approve", "price", `${item.name} at ${formatMoney(cents)}`) : undefined;
    if (a === null) return;
    setBag((cur) => [...cur, { key: `${item.id}#p${newId()}`, item, qty: 1, selection: [], options: [], ...unitOf(item, 0), override: { unitCents: cents, reason: "Open price", ...(a ? { approver: a } : {}) }, ...(note ? { note } : {}) }]);
    setPricing(null);
  };
  /**
   * An item that is not on the menu: a name and a price typed at the till (Kickoff C2.11). The price is set by hand, so whoever may not
   * do that alone asks someone who may (never a dead button), and it is recorded with both names. Reported under its own heading.
   */
  const addOpenItem = async (name: string, cents: number, qty: number) => {
    if (splitLocked()) return notify(SPLIT_LOCKED);
    const a = hasPerm(staff, "discount.approve") ? undefined : await askManager("discount.approve", "price", `${name} at ${formatMoney(cents)}, not on the menu`);
    if (a === null) return;
    const id = `extra:${newId()}`;
    const item = { id, name, category: "Extra", priceCents: cents, pricebookId: "" } as unknown as MenuEntry;
    setBag((cur) => [...cur, { key: `${id}#`, item, qty, selection: [], options: [], unitCents: cents, extra: true, override: { unitCents: cents, reason: "Open item", ...(a ? { approver: a } : {}) } }]);
  };
  const addAsItIs = (item: MenuEntry) => { setPickStart(undefined); if (item.notice) return setNoticeItem(item); return item.openPrice ? setPricing(item) : item.byWeight ? setWeighing(item) : item.options?.length || hasBuilder(item.builder) || waffle ? setPicking(item) : addWith(item, []); };
  /** The W-Template's dialog: the choices, how many, a discount on this item and a note, in one save. The price, the cashier's discount limit and the manager's approval are the till's own. */
  const waffleAdd = async (item: MenuEntry, selection: ChosenOptionInput[], x: { qty: number; note: string; discount: { name: string; percent: number } | null }) => {
    if (splitLocked()) return notify(SPLIT_LOCKED);
    const r = resolveOptions(item.options, selection);
    if (!r.ok) return;
    let approver: { id: string; name: string } | undefined;
    if (x.discount) {
      const a = needsApproval(hasPerm(staff, "discount.approve"), cachedPolicy(), { kind: "percent", value: x.discount.percent }) ? await askManager("discount.approve", "discount", `${x.discount.name}: ${x.discount.percent}% off ${item.name}`) : undefined;
      if (a === null) return;
      approver = a;
    }
    // The choices print under the item in the order they were tapped (Waffle shows protein, side, garnish, then the base chosen last).
    const tapped = (o: { group: string; name: string }) => { const i = selection.findIndex((s) => { const g = item.options?.find((q) => q.id === s.groupId); return g?.name === o.group && g.choices.find((c) => c.id === s.choiceId)?.name === o.name; }); return i < 0 ? 999 : i; };
    const options = [...r.options].sort((a, b) => tapped(a) - tapped(b));
    const key = `${item.id}#${r.key}`;
    const discounts = x.discount ? [{ id: newId(), kind: "percent" as const, value: x.discount.percent, reason: x.discount.name, ...(approver ? { approver } : {}) }] : undefined;
    setBag((cur) => {
      const found = cur.find((l) => l.key === key);
      const more = { ...(x.note ? { note: x.note } : {}), ...(discounts ? { discounts } : {}) };
      return found ? cur.map((l) => (l === found ? { ...l, qty: l.qty + x.qty, ...more } : l)) : [...cur, { key, item, qty: x.qty, selection, options, ...unitOf(item, r.extraCents), ...more }];
    });
    setPicking(null);
  };
  /** The W-Template look: a line on the ticket changed in the item window (quantity, choices, one discount, note). */
  const waffleChange = async (old: BagLine, selection: ChosenOptionInput[], x: { qty: number; note: string; discount: { name: string; percent: number } | null }) => {
    if (splitLocked()) return notify(SPLIT_LOCKED);
    const r = resolveOptions(old.item.options, selection);
    if (!r.ok) return;
    const was = old.discounts?.[0];
    const same = (!x.discount && !was) || (!!x.discount && !!was && was.kind === "percent" && was.value === x.discount.percent && was.reason === x.discount.name);
    let discounts = old.discounts;
    if (!same) {
      let approver: { id: string; name: string } | undefined;
      if (x.discount) {
        const a = needsApproval(hasPerm(staff, "discount.approve"), cachedPolicy(), { kind: "percent", value: x.discount.percent }) ? await askManager("discount.approve", "discount", `${x.discount.name}: ${x.discount.percent}% off ${old.item.name}`) : undefined;
        if (a === null) return;
        approver = a;
      }
      discounts = x.discount ? [{ id: newId(), kind: "percent" as const, value: x.discount.percent, reason: x.discount.name, ...(approver ? { approver } : {}) }] : undefined;
    }
    const key = `${old.item.id}#${r.key}`;
    const choicesChanged = key !== old.key;
    setBag((cur) => {
      const twin = choicesChanged ? cur.find((l) => l.key === key) : undefined;
      // The same item with the same choices is already on the ticket: the two become one line.
      if (twin) return cur.filter((l) => l.key !== old.key).map((l) => (l.key === key ? { ...l, qty: l.qty + x.qty } : l));
      return cur.map((l) => (l.key === old.key ? { ...l, qty: x.qty, note: x.note || undefined, discounts, ...(choicesChanged ? { key, selection, options: r.options, ...unitOf(l.item, r.extraCents), override: undefined } : {}) } : l));
    });
    setWaffleLine(null);
  };
  // An item that a combo offers itself for is first asked about ("Make it a meal?"); saying no adds the item as usual.
  const add = (item: MenuEntry) => { if (splitLocked()) return notify(SPLIT_LOCKED); const offers = upsellOffers(menu, item); return offers.length ? setMeal({ item, offers }) : addAsItIs(item); };
  /** A weighed item: its own line (weighings are never grouped, even at the same weight), quantity 1, at the weight times the price per kg. */
  const addWeighed = (item: MenuEntry, grams: number, manual: boolean) => {
    if (splitLocked()) return notify(SPLIT_LOCKED);
    const u = unitOf(item, 0);
    setBag((cur) => [...cur, { key: `${item.id}#w${newId()}`, item, qty: 1, selection: [], options: [], weight: { grams, ...(manual ? { manual: true } : {}) }, ...u, unitCents: weighedPrice(grams, u.unitCents) }]);
  };
  const change = (key: string, d: number) => {
    if (splitLocked()) return notify(SPLIT_LOCKED);
    // A weighed line: +1 means another pack of exactly that weight (TengSern, 9 Dec 2026). A different weight is weighed as its own line.
    setBag((cur) => cur.map((l) => (l.key === key ? { ...l, qty: l.qty + d } : l)).filter((l) => l.qty > 0));
  };

  /** The open order on screen, as the log knows it, and what is still owed on it (nothing has been paid on a new order). */
  const linked = orderId ? orders.find((o) => o.orderId === orderId) ?? null : null;
  const paidSoFar = linked ? confirmedPaid(linked) : 0;
  const due = Math.max(0, priced.total - paidSoFar);
  /** Points this payment still has to take from the member (none once the order already carries them). */
  const pointsToTake = !openedOrder?.pointsRedeemed && pointsIn ? priced.pointsUsed : 0;
  const checkDue = linked && payCheckId ? checkStanding(linked, payCheckId) : null;

  /**
   * Put what is on screen into the local log. A new order is opened; a table's open order gets only the lines not yet sent (the sent ones are
   * already there), plus any change to guests, the note, or discounts. Nothing here needs the network.
   */
  async function place(payment: { method: PaymentMethod; tender?: string; tenderName?: string; reference?: string; confirmed: boolean; amountCents?: number; roundingCents?: number; checkId?: string; tenderedCents?: number } | null, existingOrderId?: string, /** Paying by QR: no payment yet, but the points and coupon are spent on this order. */ settling = false): Promise<{ queue?: string; orderId: string; /** Ticket line key to the id it was placed under. */ lineIds: Map<string, string> } | undefined> {
    if (!bag.length) return undefined;
    // An item that sold out while it sat on the ticket (M3): the order is not sent or paid until that line is dealt with.
    if (soldOutNow.length) { notify(`Sold out: ${soldOutNow.map((l) => l.item.name).join(", ")}. Remove ${soldOutNow.length === 1 ? "it" : "them"} from the ticket before sending or paying.`); return undefined; }
    const id = orderId ?? existingOrderId ?? newId();
    let queueNumber = linked?.queueNumber;
    if (!orderId) {
      const code = getDeviceCode();
      const todays = orders.filter((o) => o.openedAt >= startOfDay()).map((o) => o.queueNumber ?? "");
      // With the till letter on, the till counts for itself (A001). Without it (the default; TengSern, 28 Dec 2026) the outlet has one
      // 3-digit number given by the server once the order is confirmed, so the order is opened without one (queueFor, below).
      queueNumber = config.modules.queue && config.queuePrefix ? formatQueueNumber(code, nextQueueCounter(code, todays)) : undefined;
      await record(id, {
        type: "OrderOpened",
        ...(staff ? { byName: staff.name } : {}),
        fulfilment,
        channelId,
        channelName: channel.name,
        serviceCharge: channel.serviceCharge,
        taxOn: config.pricing.gstOn,
        serviceRate: config.pricing.serviceRate,
        spot: channel.kind === "dine_in" ? spot : undefined,
        ...(channel.kind === "dine_in" && pax > 0 ? { pax } : {}),
        queueNumber,
      });
      if (urgentRef.current) await record(id, { type: "PrioritySet", urgent: true, ...(staff ? { byName: staff.name } : {}) });
    } else if (linked && channel.kind === "dine_in" && pax > 0 && pax !== linked.pax) {
      await record(id, { type: "GuestsChanged", pax, ...(staff ? { byName: staff.name } : {}) });
    }
    const fresh = bag.filter((l) => !l.sent);
    const lineIds = new Map(bag.map((l) => [l.key, l.sent?.lineId ?? newId()]));
    for (const l of fresh) {
      await record(id, {
        type: "ItemAdded",
        lineId: lineIds.get(l.key)!,
        productId: l.item.id,
        name: l.item.name,
        ...(skuOf(l) ? { sku: skuOf(l)! } : {}),
        unitCents: l.unitCents,
        qty: l.qty,
        pointsExempt: l.item.pointsExempt,
        bcrs: !!l.item.bcrs,
        ...(l.item.bcrs && (l.item.bcrsUnits ?? 1) > 1 ? { bcrsUnits: l.item.bcrsUnits } : {}),
        ...(l.item.taxInclusive !== undefined ? { taxInclusive: l.item.taxInclusive } : {}),
        ...(l.item.taxGroup ? { taxGroup: l.item.taxGroup } : {}),
        ...(l.course ? { course: l.course } : {}),
        ...(l.seat ? { seat: l.seat } : {}),
        ...(l.channelId && l.channelId !== channelId ? { channelId: l.channelId, ...(l.channelName ? { channelName: l.channelName } : {}), ...lineService(l) } : {}),
        ...(l.hold ? { hold: true } : {}),
        // Take-away: the container the system attached, and the units the customer brings their own for.
        ...(packOf(l) ? { pack: packOf(l)! } : {}),
        // Sold by weight: the weight and the price per kg it was sold at.
        ...(l.weight ? { weight: { grams: l.weight.grams, perKgCents: l.memberPriced && l.item.memberPriceCents !== undefined ? l.item.memberPriceCents : l.item.priceCents, ...(l.weight.manual ? { manual: true } : {}) } } : {}),
        // A built item records its build (as the kiosk's orders do); the ticket's own lines for it are not written a second time.
        ...(l.stored ? { build: l.stored } : {}),
        options: (l.stored ? false : l.options.length) || l.note ? [...(l.stored ? [] : optionsOf(l)), ...(l.note ? [{ group: "Special request", name: `Note: ${l.note}`, qty: 1, priceCents: 0 }] : [])] : undefined,
      });
    }
    // Promotions: a named free product is added at 0; one no longer earned comes off; and what the promotions come to is frozen on the order.
    for (const g of giftsToAdd) {
      const m = menu.find((x) => x.id === g.productId);
      if (m) await record(id, { type: "ItemAdded", lineId: newId(), productId: m.id, name: m.name, unitCents: 0, qty: g.qty, promoGift: g.promotionId, pointsExempt: true, bcrs: !!m.bcrs, ...(m.bcrs && (m.bcrsUnits ?? 1) > 1 ? { bcrsUnits: m.bcrsUnits } : {}), ...(m.pack ? { pack: m.pack } : {}) });
    }
    for (const b of bag.filter((x) => x.promoGift && x.sent)) {
      const earned = promo.gifts.find((g) => g.promotionId === b.promoGift && g.productId === b.item.id)?.qty ?? 0;
      const before = bag.filter((x) => x.promoGift === b.promoGift && x.item.id === b.item.id && x.sent && bag.indexOf(x) < bag.indexOf(b)).reduce((n, x) => n + x.qty, 0);
      const keep = Math.max(0, Math.min(b.qty, earned - before));
      if (keep !== b.qty) await record(id, { type: "ItemQtySet", lineId: b.sent!.lineId, qty: keep });
    }
    const promosNow = rekeyPromos(toOrderPromos(promo, catalog.promotions ?? []), (k) => lineIds.get(k)).map((p) => ({ ...p, ...(p.pickedLineId ? { pickedByName: promoPicks[p.promotionId]?.byName ?? staff?.name ?? "" } : {}) }));
    // The lines now have their order ids: the cashier's choices follow them.
    if (Object.keys(promoPicks).length) setPromoPicks((cur) => Object.fromEntries(Object.entries(cur).map(([pid, pk]) => [pid, { ...pk, ...(pk.key !== undefined && lineIds.get(lineIdOfKey(pk.key)) ? { lineId: rekeyLine(pk.key, (k) => lineIds.get(k)) } : {}) }])));
    if (JSON.stringify(promosNow) !== JSON.stringify(linked?.promos ?? [])) await record(id, { type: "PromotionsApplied", applied: promosNow, ...(staff ? { byName: staff.name } : {}) });
    const note = orderNote.trim();
    if (note !== (linked?.note ?? "")) await record(id, { type: "OrderNoted", note, ...(staff ? { byName: staff.name } : {}) });
    // Prices changed by hand and discounts given, each with who gave it and who approved it. (Ones already on the order are not written twice.)
    const who = (a?: { id: string; name: string }) => ({ ...(staff ? { byName: staff.name } : {}), ...(a ? { approvedBy: a.id, approvedByName: a.name } : {}) });
    for (const l of bag) {
      const lid = lineIds.get(l.key)!;
      if (l.override) await record(id, { type: "LinePriceOverridden", lineId: lid, unitCents: l.override.unitCents, reason: l.override.reason, ...who(l.override.approver) });
      for (const d of l.discounts ?? []) if (!d.existing) await record(id, { type: "DiscountApplied", discountId: d.id, scope: "line", lineId: lid, kind: d.kind, value: d.value, reason: d.reason, ...who(d.approver) });
    }
    for (const d of billDiscounts) if (!d.existing) await record(id, { type: "DiscountApplied", discountId: d.id, scope: "bill", kind: d.kind, value: d.value, reason: d.reason, ...who(d.approver) });
    for (const f of fees) if (!f.existing) await record(id, { type: "FeeApplied", feeId: f.id, kind: f.kind, value: f.value, label: f.label, ...(staff ? { byName: staff.name } : {}) });
    if (taxOff && !taxOff.existing) await record(id, { type: "TaxRemovalSet", removed: true, reason: taxOff.reason, ...(staff ? { byName: staff.name, approvedBy: taxOff.approver?.id ?? staff.code, approvedByName: taxOff.approver?.name ?? staff.name } : {}) });
    if (!taxOff && linked?.taxRemoved) await record(id, { type: "TaxRemovalSet", removed: false, reason: "", ...(staff ? { byName: staff.name } : {}) });
    for (const f of linked?.fees ?? []) if (!fees.some((x) => x.id === f.id)) await record(id, { type: "FeeRemoved", feeId: f.id, ...(staff ? { byName: staff.name } : {}) });
    for (const d of linked?.discounts ?? []) {
      const kept = d.scope === "bill" ? billDiscounts.some((x) => x.id === d.id) : bag.some((b) => b.discounts?.some((x) => x.id === d.id));
      if (!kept) await record(id, { type: "DiscountRemoved", discountId: d.id, ...(staff ? { byName: staff.name } : {}) });
    }
    // Table service: the first Send fires only the lowest course; a later course waits for Fire Course.
    if (channel.kind === "dine_in" && floor.courses && !(linked?.firedCourses?.length)) {
      const courses = [...new Set([...(linked?.lines.filter((q) => q.qty > 0 && q.course).map((q) => q.course as number) ?? []), ...fresh.filter((l) => l.course).map((l) => l.course as number)])].sort((a, b) => a - b);
      if (courses.length) await record(id, { type: "CourseFired", course: courses[0]!, ...(staff ? { byName: staff.name } : {}) });
    }
    // The member the order belongs to: written once, and again only if it changed.
    const memberNow = memberInfo && customerId === memberInfo.member.id ? memberInfo.member.id : "";
    if (memberNow !== (linked?.memberId ?? "")) await record(id, { type: "MemberAttached", memberId: memberNow, ...(staff ? { byName: staff.name } : {}) });
    // Points already taken from the member (payDone did that first) are written onto the order, so its total says the same as the till.
    const paying = !!payment || settling;
    if (paying && pointsToTake > 0) await record(id, { type: "PointsRedeemed", points: pointsToTake });
    // The coupon (already counted as used by payDone) is written onto the order with what it took off.
    if (paying && coupon && !linked?.coupon && priced.couponDiscount > 0) await record(id, { type: "CouponApplied", title: `${coupon.code} · ${coupon.title}`.slice(0, 80), amountCents: priced.couponDiscount, minSpendCents: coupon.minSpendCents });
    // Vouchers (already marked used by payDone) are written onto the order.
    if (paying) for (const v of vouchers) await record(id, { type: "VoucherRedeemed", code: v.code, amountCents: v.amountCents, name: v.title, ...(v.promotionId ? { promotionId: v.promotionId } : {}), ...(v.supplierCents ? { supplierCents: v.supplierCents } : {}), ...(v.funderName ? { funderName: v.funderName } : {}), ...(staff ? { byName: staff.name } : {}) });
    if (payment?.roundingCents) await record(id, { type: "RoundingApplied", cents: payment.roundingCents, tender: payment.tender ?? payment.method, ...(staff ? { byName: staff.name } : {}) });
    // No connection, and this payment settles a bill that earned a voucher: the till issues it itself, before the payment, so the receipt
    // it prints carries the code. Online, the server issues it when the payment reaches it.
    if (payment && payment.confirmed && !training && !getSyncStatus().reachable && (payment.amountCents ?? due) >= due) {
      for (const p of promosNow) if (p.voucher && !linked?.vouchersIssued?.some((v) => v.promotionId === p.promotionId)) await record(id, issueOffline({ promotionId: p.promotionId, name: p.name, voucher: p.voucher }, Date.now()) as unknown as OrderEventBody);
    }
    if (payment) {
      // Vouchers taken first are recorded first, each under its own name; the payment that completes the sale is for what was left.
      const pre = payment.checkId ? [] : preTenders;
      for (const v of pre) await record(id, { type: "PaymentRecorded", paymentId: newId(), method: v.method ?? "other", ...(v.method === "cash" ? {} : { tender: v.tender, tenderName: v.tenderName }), amountCents: v.amountCents, confirmed: true });
      if (pre.length && payment.amountCents === undefined) payment = { ...payment, amountCents: Math.max(0, due - pre.reduce((n, v) => n + v.amountCents, 0)) };
      const paymentId = newId();
      await record(id, { type: "PaymentRecorded", paymentId, method: payment.method, ...(payment.tender ? { tender: payment.tender } : {}), ...(payment.tenderName ? { tenderName: payment.tenderName } : {}), ...(payment.reference ? { reference: payment.reference } : {}), amountCents: payment.amountCents ?? due, confirmed: payment.confirmed, ...(payment.checkId ? { checkId: payment.checkId } : {}), ...(payment.tenderedCents ? { tenderedCents: payment.tenderedCents } : {}) });
      if (!payment.confirmed) {
        // MOCK gateway: stands in for the YeahPay callback until real credentials exist.
        window.setTimeout(() => void record(id, { type: "PaymentConfirmed", paymentId }), 1500);
      }
    }
    setBag([]);
    setBillDiscounts([]);
    setOrderNote("");
    setPax(1);
    setOrderId(null);
    // The member belongs to the order that just went, not to whoever is served next.
    if (memberInfo) { setCustomerId(""); setUsePoints(false); }
    if (paying) { claimedReward.current = null; setCoupon(null); setVouchers([]); pendingId.current = newId(); }
    return { queue: await queueFor(id, queueNumber), orderId: id, lineIds };
  }

  /**
   * The order's queue number, for an outlet without the till letter. It is due only once the order is confirmed (paid, where the shop
   * takes payment first; sent, where it does not), and the server gives it as the order reaches it, so this sends the order and reads
   * the answer. With no answer (no internet, or practice mode) the till goes on from the newest number it knows, so the queue never stops.
   */
  async function queueFor(id: string, already?: string): Promise<string | undefined> {
    if (already || !config.modules.queue || config.queuePrefix) return already;
    const look = async () => reduceOrder(id, (await allEvents()).filter((e) => e.orderId === id));
    let o = await look();
    if (!o || o.queueNumber || !queueNumberDue(o, config)) return o?.queueNumber;
    if (!training && getSyncStatus().reachable) {
      for (let i = 0; i < 2 && !o?.queueNumber; i++) { await Promise.race([syncNow(), new Promise((r) => window.setTimeout(r, 2500))]); o = await look(); }
      if (o?.queueNumber) return o.queueNumber;
    }
    const todays = orders.filter((x) => x.openedAt >= startOfDay() && x.orderId !== id).sort((a, b) => b.openedAt - a.openedAt);
    const inUse = new Set(todays.filter((x) => x.queueNumber && x.stage !== "completed" && x.stage !== "cancelled").map((x) => x.queueNumber!));
    const mine = nextRunningOffline(todays.find((x) => /^\d{3}$/.test(x.queueNumber ?? ""))?.queueNumber, inUse);
    await record(id, { type: "QueueNumberSet", queueNumber: mine });
    return mine;
  }

  /**
   * Charge prepaid credit first, then record the order. The order id doubles as the idempotency
   * key, so a retry after a dropped connection never charges the customer twice.
   */
  async function payWithCredit(oid = orderId ?? newId()) {
    if (!bag.length || !customerId || payLock.current) return;
    if (training) return notify("Member credit is not charged in training mode.");
    payLock.current = true;
    setPaying(true);
    // Vouchers already taken on the payment screen come off first: credit pays what is left.
    const before = preTenders.reduce((n, v) => n + v.amountCents, 0);
    const owed = Math.max(0, due - before);
    const r = await spend(customerId, owed, creditKey(oid, orders.find((o) => o.orderId === oid)?.payments.length ?? 0), oid, deviceId());
    payLock.current = false;
    setPaying(false);
    if (r.ok) {
      setBalance(r.balanceCents);
      const placed = await place({ method: "credit", confirmed: true }, oid);
      setPayView(false);
      setDone({ orderId: placed?.orderId, queue: placed?.queue, change: 0, total: owed });
    } else if (r.reason === "already_taken") {
      const took = takenBefore(r, owed);
      if (took) { await place({ method: "credit", confirmed: true, amountCents: took }, oid); setPayView(false); }
    } else if (r.reason === "insufficient_funds") {
      setBalance(r.balanceCents);
      notify(`Not enough credit: ${formatMoney(r.balanceCents)} available, ${formatMoney(owed)} needed.`);
    } else {
      notify(failText(r));
    }
  }

  /**
   * An earlier try did take credit for this payment, but its answer was lost. What it took is recorded on the order, never taken again.
   * Returns the amount to record, or null when a person has to put it right first.
   */
  function takenBefore(r: { takenCents: number; sameMember: boolean }, owed: number): number | null {
    const took = formatMoney(r.takenCents);
    if (!r.sameMember) { notify(`${took} was already taken from another member's credit for this order. Choose that member again to finish it.`); return null; }
    if (r.takenCents > owed) { notify(`${took} of credit was already taken for this order, more than it now costs. Put back what was removed and pay again, or call a manager.`); return null; }
    notify(`${took} of credit had already been taken for this order, so it was not taken again. Still to pay: ${formatMoney(owed - r.takenCents)}.`);
    return r.takenCents;
  }

  /** Settle an open tab from credit. */
  async function settleTabWithCredit(o: OrderState, amountCents: number) {
    if (!customerId || payLock.current) return;
    payLock.current = true;
    setPaying(true);
    const paymentId = newId();
    const r = await spend(customerId, amountCents, creditKey(o.orderId, o.payments.length), o.orderId, deviceId());
    payLock.current = false;
    setPaying(false);
    if (r.ok) {
      setBalance(r.balanceCents);
      await record(o.orderId, { type: "PaymentRecorded", paymentId, method: "credit", amountCents, confirmed: true });
    } else if (r.reason === "already_taken") {
      const took = takenBefore(r, amountCents);
      if (took) await record(o.orderId, { type: "PaymentRecorded", paymentId, method: "credit", amountCents: took, confirmed: true });
    } else if (r.reason === "insufficient_funds") {
      notify(`Not enough credit: ${formatMoney(r.balanceCents)} available.`);
    } else {
      notify(failText(r));
    }
  }

  const creditBlocked = !staff ? "Staff sign-in required" : !customerId ? "Enter a customer to use credit" : !online ? "Credit needs a connection" : "";

  /** Open tab being split: how many people are still to pay, and a custom amount being typed. */
  const [split, setSplit] = useState<{ orderId: string; n: number; custom: string } | null>(null);
  const payShare = async (o: OrderState, cents: number, method: "cash" | "credit") => {
    if (cents <= 0) return;
    if (method === "credit") await settleTabWithCredit(o, cents);
    else await record(o.orderId, { type: "PaymentRecorded", paymentId: newId(), method: "cash", amountCents: cents, confirmed: true });
    setSplit((cur) => (cur && cur.orderId === o.orderId ? { ...cur, n: Math.max(1, cur.n - 1), custom: "" } : cur));
  };

  const openTabs = orders.filter((o) => o.stage !== "cancelled" && o.stage !== "completed" && !isSettled(o, config));
  const prepay = config.paymentTiming === "prepay";

  async function openDrawer() {
    const r = await staffFetch("/api/print/drawer", { body: { reason: "no sale" } });
    notify("res" in r && r.res.ok ? "Drawer opening." : "res" in r && r.res.status === 409 ? "No receipt printer has the cash drawer switched on. Ask a manager." : "Could not open the drawer.");
  }

  // ---- the order on screen: holding, recalling, opening a table's bill ----
  const dineChannel = channels.find((c) => c.kind === "dine_in");
  /** Table service: postpay shops with a dine-in channel get the Table Map, open bills and courses. */
  // What this person may do on the till, as the shop set it for their role: approve a price set by hand, and change the shop's set-up.
  const mayApprove = hasPerm(staff, "discount.approve"), maySetUp = hasPerm(staff, "device.manage");
  /** Remove Tax: someone who may not do it alone asks a manager first (code and PIN on this till); putting the tax back needs no one. */
  const [taxApprover, setTaxApprover] = useState<{ id: string; name: string } | null>(null);
  const removeTax = async () => {
    if (taxOff || hasPerm(staff, "tax.remove")) { setTaxApprover(null); return setDialog("tax"); }
    const a = await askManager("tax.remove", "remove tax", `Taking the ${config.pricing.taxName ?? "GST"} off this order`);
    if (!a) return;
    setTaxApprover(a); setDialog("tax");
  };
  /**
   * Void an item the kitchen already has (Revel's Void Items): with a reason, and a manager's code and PIN for someone who may not void.
   * Not on an order already paid: that is a refund, from Orders. Recorded on the order (its trail) at once.
   */
  const voidSent = async (key: string) => {
    const l = bag.find((x) => x.key === key);
    if (!l?.sent || !orderId) return;
    const o = linked ? orders.find((x) => x.orderId === linked.orderId) : undefined;
    if (o && o.payments.some((p) => p.confirmed)) return notify("This order has payments. Refund the item from Orders instead.");
    const reason = await askText({ title: `Void ${l.qty}× ${l.item.name}?`, message: "It is taken off the order and off the kitchen screen. Say why.", label: "Reason", ok: "Void it" });
    if (!reason) return;
    const approver = hasPerm(staff, "item.void") || hasPerm(staff, "order.refund") ? { id: staff!.code, name: staff!.name } : await askManager("item.void", "void an item", `Voiding ${l.item.name}`);
    if (!approver) return;
    await record(orderId, { type: "LineVoided", lineId: l.sent.lineId, reason, approvedBy: approver.id, approvedByName: approver.name, ...(staff ? { byName: staff.name } : {}) });
    setBag((cur) => cur.filter((x) => x.key !== key));
    notify(`${l.item.name} voided.`);
  };
  /** The F-Template's VOID: the ticked items go, with one reason. Unsent ones simply leave the cart; ones the kitchen has are voided with who allowed it. */
  const gridVoidDone = async (keys: string[], reason: string) => {
    const chosen = bag.filter((l) => keys.includes(l.key));
    if (!chosen.length) return;
    // The whole of a ticket never sent: the shop's own cancel (its record, and a manager where this cashier may not).
    if (!orderId && chosen.length === bag.length) return void doCancelOrder(reason, "");
    const sentOnes = chosen.filter((l) => l.sent);
    if (sentOnes.length && orderId) {
      if (!staff) return notify("Sign in first.");
      const approver = hasPerm(staff, "item.void") || hasPerm(staff, "order.refund") ? { id: staff.code, name: staff.name } : await askManager("item.void", "void an item", `Voiding ${sentOnes.map((l) => l.item.name).join(", ")}`);
      if (!approver) return notify("Nothing was voided.");
      for (const l of sentOnes) await record(orderId, { type: "LineVoided", lineId: l.sent!.lineId, reason, approvedBy: approver.id, approvedByName: approver.name, byName: staff.name });
    }
    setBag((cur) => cur.filter((l) => !keys.includes(l.key)));
    notify(`${chosen.length} item${chosen.length === 1 ? "" : "s"} voided.`);
  };
  /** Retail: a shop that sells by scanning. No tables, no kitchen; a scan anywhere on the selling screen adds the item. */
  const retail = config.serviceMode === "retail";
  const tableService = !prepay && !!dineChannel && !retail;
  const unsent = bag.some((l) => !l.sent) || (!orderId && bag.length > 0);
  const resetOrder = () => { setBag([]); setBillDiscounts([]); setFees([]); setTaxOff(null); setUsePoints(false); setCoupon(null); setVouchers([]); setPromoPicks({}); setOrderNote(""); setPax(1); setPendingQty(1); setPayView(false); setSheetOpen(false); setOrderId(null); setPayCheckId(null); };
  /** Put what is on screen aside as a draft (a table's bill with unsent items stays with the table). */
  const parkCurrent = () => {
    if (!unsent) return false;
    setHeld((h) => [...h, { id: newId(), savedAt: Date.now(), bag, billDiscounts, orderNote, channelId, spot, pax, customerId, ...(coupon && !claimedReward.current ? { coupon } : {}), ...(orderId ? { orderId } : {}), ...(fees.length ? { fees } : {}), ...(taxOff ? { taxOff } : {}) }]);
    return true;
  };
  const holdCurrent = () => {
    if (!bag.length) return;
    if (parkCurrent()) notify(waffle ? "Order parked. Find it under Retrieve Orders." : "Order held. Find it under Held orders.");
    resetOrder();
  };
  const recall = (id: string) => {
    const h = held.find((x) => x.id === id);
    if (!h) return;
    // Whatever is on screen is held first, so nothing is lost.
    const mine = unsent ? [{ id: newId(), savedAt: Date.now(), bag, billDiscounts, orderNote, channelId, spot, pax, customerId, ...(orderId ? { orderId } : {}), ...(fees.length ? { fees } : {}), ...(taxOff ? { taxOff } : {}) } as HeldOrder] : [];
    setHeld((cur) => [...cur.filter((x) => x.id !== id), ...mine]);
    setBag(h.bag); setBillDiscounts(h.billDiscounts); setOrderNote(h.orderNote); setChosenChannel(h.channelId); setSpot(h.spot); setPax(h.pax); setCustomerId(h.customerId); setCoupon(h.coupon ?? null); setOrderId(h.orderId ?? null); setFees(h.fees ?? []); setTaxOff(h.taxOff ?? null); setPayView(false); setFlash(null); setView("order");
  };
  const heldTotal = (h: HeldOrder) => priceOrder({ lines: h.bag.map((b) => ({ name: b.item.name, unitCents: effUnit(b), qty: b.qty, pointsExempt: b.item.pointsExempt, bcrs: !!b.item.bcrs, bcrsUnits: b.item.bcrsUnits, taxInclusive: b.item.taxInclusive, taxGroup: b.item.taxGroup, options: optionsOf(b), pack: packOf(b) })), fulfilment: fulfilmentOf((channels.find((c) => c.id === h.channelId) ?? channel).kind), serviceCharge: (channels.find((c) => c.id === h.channelId) ?? channel).serviceCharge, config: config.pricing }).total;
  const cancelOrder = () => {
    if (splitLocked()) return notify("This bill is split into checks. Refund any payments and clear the split before cancelling.");
    if (orderId) {
      if (bag.some((l) => !l.sent)) setCancelAsk(true);
      else notify("This order was already sent. To cancel it, a manager voids it from Orders.");
      return;
    }
    if (bag.length) setCancelAsk(true);
  };
  /** "Cancel Order" in that dialog: a new order starts; on an order already sent, only its unsent items go. */
  const doCancelOrder = async (reason: string, note: string, /** A manager who already allowed it in the same window (the W-Template's Void Order). */ given?: { id: string; name: string } | null) => {
    // What went, why and who: a ticket never sent leaves no order behind, so this record is its only trace (not in practice mode).
    const gone = orderId ? bag.filter((l) => !l.sent) : bag;
    // A whole ticket goes only with someone who may cancel one (handover §5: manager PIN + reason); anyone else asks a manager, on this till.
    // Taking the unsent items off an order already sent is not gated: each could be removed one by one anyway.
    const alone = !!orderId || hasPerm(staff, "order.cancel") || hasPerm(staff, "order.refund");
    const approver = alone ? null : given ?? await askManager("order.cancel", "cancel a ticket", `Cancelling this ticket (${gone.reduce((n, l) => n + l.qty, 0)} item${gone.reduce((n, l) => n + l.qty, 0) === 1 ? "" : "s"}, ${formatMoney(priced.total)})`);
    if (!alone && !approver) return notify("The ticket was not cancelled.");
    if (gone.length && staff && !training) logCancelled({
      reason, ...(note ? { note } : {}), byCode: staff.code, byName: staff.name, ...(approver ? { approvedBy: approver.id, approvedByName: approver.name } : {}), items: gone.reduce((n, l) => n + l.qty, 0),
      totalCents: orderId ? gone.reduce((n, l) => n + effUnit(l) * l.qty, 0) : priced.total, orderType: channel.name, ...(spot ? { table: spot } : {}),
      lines: gone.slice(0, 20).map((l) => `${l.qty}x ${l.item.name}`), ...(orderId ? { unsentOnly: true, orderId } : {}), at: Date.now(),
    });
    if (orderId) return setBag((cur) => cur.filter((l) => l.sent));
    resetOrder(); if (waffle) setSpot("");
  };
  /**
   * Discard a held order (the standard look): the same as cancelling a ticket, so it takes a reason, the person and, for someone who
   * may not cancel alone, a manager (Kickoff C8.2; handover §5). A held order is never dropped without a trace.
   */
  const dropHeld = async (id: string, reason: string, note: string) => {
    const h = held.find((x) => x.id === id);
    if (!h) return;
    const gone = h.orderId ? h.bag.filter((l) => !l.sent) : h.bag, items = gone.reduce((n, l) => n + l.qty, 0);
    const alone = !!h.orderId || hasPerm(staff, "order.cancel") || hasPerm(staff, "order.refund");
    const approver = alone ? null : await askManager("order.cancel", "cancel a ticket", `Discarding a held order (${items} item${items === 1 ? "" : "s"}, ${formatMoney(heldTotal(h))})`);
    if (!alone && !approver) return notify("The held order was kept.");
    if (gone.length && staff && !training) logCancelled({
      reason, ...(note ? { note } : {}), byCode: staff.code, byName: staff.name, ...(approver ? { approvedBy: approver.id, approvedByName: approver.name } : {}), items,
      totalCents: h.orderId ? gone.reduce((n, l) => n + effUnit(l) * l.qty, 0) : heldTotal(h), orderType: channels.find((c) => c.id === h.channelId)?.name ?? "", ...(h.spot ? { table: h.spot } : {}),
      lines: gone.slice(0, 20).map((l) => `${l.qty}x ${l.item.name}`), ...(h.orderId ? { unsentOnly: true, orderId: h.orderId } : {}), at: Date.now(),
    });
    setHeld((cur) => cur.filter((x) => x.id !== id));
  };
  /** Start a fresh order (the one on screen is parked if it has unsent items). */
  const newOrder = () => { parkCurrent(); resetOrder(); setView("order"); };

  /** Put a table's sent bill on screen. Its sent lines are locked; anything added is sent to the same order. */
  function loadOrder(o: OrderState) {
    const lines: BagLine[] = o.lines.filter((l) => l.qty > 0).map((l) => {
      const m = menu.find((x) => x.id === l.productId);
      const item = { ...(m ?? ({ id: l.productId, name: l.name, priceCents: l.unitCents, pricebookId: "" } as unknown as MenuEntry)), name: l.name, bcrs: l.bcrs, bcrsUnits: l.bcrsUnits, pointsExempt: l.pointsExempt, taxInclusive: l.taxInclusive, taxGroup: l.taxGroup, pack: l.pack } as MenuEntry; // the container is the one the line was sold with, not today's
      return {
        key: `sent:${l.lineId}`, item, qty: l.qty, ...(l.promoGift ? { promoGift: l.promoGift } : {}), selection: [], options: l.build ? [...builtLines(l.build), ...(l.options ?? [])] : l.options ?? [], unitCents: l.unitCents, sent: { lineId: l.lineId }, ...(l.pack?.own ? { own: l.pack.own } : {}), ...(ownPartsOf(l.options) ? { ownParts: ownPartsOf(l.options)! } : {}),
        ...(l.course ? { course: l.course } : {}), ...(l.seat ? { seat: l.seat } : {}), ...(l.channelId ? { channelId: l.channelId, ...(l.channelName ? { channelName: l.channelName } : {}) } : {}), ...(l.held ? { hold: true } : {}),
        discounts: (o.discounts ?? []).filter((d) => d.scope === "line" && d.lineId === l.lineId).map((d) => ({ id: d.id, kind: d.kind, value: d.value, reason: d.reason, existing: true })),
      };
    });
    setBag(lines);
    setPromoPicks(Object.fromEntries((o.promos ?? []).flatMap((p) => (p.pickedLineId ? [[p.promotionId, { lineId: p.pickedLineId, byName: p.pickedByName ?? "" }] as const] : []))));
    setBillDiscounts((o.discounts ?? []).filter((d) => d.scope === "bill").map((d) => ({ id: d.id, kind: d.kind, value: d.value, reason: d.reason, existing: true })));
    setOrderNote(o.note ?? "");
    setFees((o.fees ?? []).map((f) => ({ ...f, existing: true })));
    setTaxOff(o.taxRemoved ? { reason: o.taxRemoved.reason, existing: true } : null);
    if (o.memberId) setCustomerId(o.memberId); // the order's own member comes back with it
    setOrderId(o.orderId);
    if (o.channelId) setChosenChannel(o.channelId);
    setSpot(o.spot ?? ""); setPax(o.pax ?? 1); setPayView(false); setPayCheckId(null); setPendingQty(1);
    setView(o.split ? "checks" : "order");
  }
  /** Tap a table: its bill opens; a table with only a draft reopens the draft; a free one starts a new order there. */
  function openTable(name: string) {
    const info = tableInfo(name, orders, held, config, floor, Date.now());
    if (info.order && info.order.orderId === orderId) { setView(info.order.split ? "checks" : "order"); return; }
    if (info.draft && info.draft.id) { recall(info.draft.id); return; }
    parkCurrent(); resetOrder();
    if (info.order) return loadOrder(info.order);
    if (dineChannel) setChosenChannel(dineChannel.id);
    setSpot(name); setPax(1); setView("order"); setDialog("guests");
  }
  function startTab(name: string) {
    const existing = tableInfo(name, orders, held, config, floor, Date.now());
    if (existing.state !== "available") return openTable(name);
    parkCurrent(); resetOrder();
    if (dineChannel) setChosenChannel(dineChannel.id);
    setSpot(name); setPax(1); setView("order");
  }
  // An order opened from the Orders screen arrives here: its bill goes on the till, with sent lines locked.
  useEffect(() => {
    const id = localStorage.getItem("pos.openOrder");
    if (!id) return;
    const o = orders.find((x) => x.orderId === id);
    if (!o) return;
    localStorage.removeItem("pos.openOrder");
    parkCurrent(); resetOrder(); loadOrder(o);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orders]);
  // The header's Drawer, Reports and Table Map buttons work by address (/pos?dialog=shift): act on it at first load, and whenever it changes while the till is open.
  const navTables = useRef<() => void>(() => undefined);
  useEffect(() => {
    const act = (first: boolean) => {
      const q = queryParams(), d = q.get("dialog");
      if (d === "shift" || d === "reports") setDialog(d);
      if (!first && q.get("view") === "tables") navTables.current();
      if (!first && q.get("view") === "order") setView("order");
      // Settings → Station → "Edit my menu layout" lands here: the till opens with its layout ready to arrange.
      if (q.get("edit") === "layout") { setView("order"); setEditLayoutAt((n) => n + 1); }
    };
    act(true);
    return onRouteChange(() => act(false));
  }, []);
  function goTables() {
    // The bill on screen goes back to the map: unsent items stay with the table as a draft.
    parkCurrent(); resetOrder(); setView("tables");
  }
  navTables.current = goTables;
  const changeTable = async (name: string) => {
    const info = tableInfo(name, orders, held, config, floor, Date.now());
    if (info.state !== "available") return notify(`${name} already has an order. Use Merge tables on the Table Map.`);
    if (linked) await transferTable(linked, name);
    setSpot(name);
    setDialog(null);
  };

  /** Print the guest check (the whole bill, or one check). The table shows Bill asked. The order must have reached the server. */
  async function printGuestCheck(checkId?: string) {
    if (!linked) return;
    if (training) return notify("Nothing prints in training mode.");
    await askForBill(linked, staff?.name);
    await syncNow();
    const r = await staffFetch(`/api/orders/${linked.orderId}/guest-check`, { method: "POST", body: checkId ? { checkId } : {} });
    if (!("res" in r)) return notify(r.problem);
    if (r.res.ok) return notify(checkId ? "Check sent to the printer." : "Guest check sent to the printer.");
    const code = ((await r.res.json().catch(() => ({}))) as { error?: string }).error;
    notify(code === "no_printer_for_this" ? "No receipt printer is set up. Ask a manager." : code === "order_not_found" ? "The server does not have this order yet. Wait for it to sync, then try again." : "Could not print the check.");
  }

  /** Let the guests pay this bill from the table on their own phone, or lock it again. Adding anything to the bill locks it by itself. */
  async function releaseBill(o: OrderState, on: boolean) {
    if (training) return notify("Guests cannot pay in training mode.");
    if (on && o.orderId === linked?.orderId && bag.some((l) => !l.sent)) return notify("Send the new items first, then release the bill.");
    const bad = await setBillReleased(o, on, staff?.name);
    if (bad) return notify(bad);
    notify(on ? `${o.spot ?? "The bill"}: the guests can scan the table's QR and pay now.${online ? "" : " No connection: it starts once this till is back online."}` : `${o.spot ?? "The bill"} is locked. The guests can no longer pay at the table.`);
    await syncNow();
  }

  /** Every check of a split bill, one after the other. */
  async function printAllChecks() {
    for (const c of linked?.split?.checks ?? []) await printGuestCheck(c.id);
  }

  // ---- split bill: the order is sent first if it has not been, then divided into checks ----
  async function createSplit(method: "even" | "manual" | "item" | "seat", plan: import("@pos/core").CheckPlan[]) {
    setSplitOpen(false);
    let id = orderId;
    if (!id || bag.some((l) => !l.sent)) {
      const placed = await place(null, id ?? undefined);
      if (!placed) return;
      id = placed.orderId;
      // The split was drawn up against the ticket's lines; placing the order gave the unsent ones their real ids. Each check must name those, or its card and its guest check carry no items.
      const real = placed.lineIds;
      plan = plan.map((c) => (c.shares ? { ...c, shares: c.shares.map((sh) => ({ ...sh, lineId: real.get(sh.lineId) ?? sh.lineId })) } : c));
    }
    await record(id, { type: "SplitCreated", method, checks: plan.map((c) => ({ id: newId(), totalCents: c.totalCents, ...(c.seat ? { seat: c.seat } : {}), ...(c.shares ? { shares: c.shares } : {}) })), ...(staff ? { byName: staff.name } : {}) });
    const st = reduceOrder(id, await allEvents());
    if (st) loadOrder(st);
    setView("checks");
  }
  /** Record a payment against one check. Cash may part-pay it; the order closes when every check is paid. */
  async function payCheck(t: Tender, received: number, reference?: string) {
    if (!linked || !payCheckId || !checkDue) return;
    if (mustOpenShift) return notify("Open your shift first.");
    if (payLock.current) return;
    // The card terminal takes what this check still owes, as a payment of its own. The server records it against the check.
    const onTerminal = terminalMethod(t);
    // Less than the check owes is a part: the rest of the check is then paid another way (cash, or the terminal again).
    if (onTerminal) { await syncNow(); return void askTerminal(linked.orderId, onTerminal, true, [], undefined, { checkId: payCheckId, ...(received > 0 && received < checkDue.exactDueCents ? { partCents: received } : {}) }); }
    payLock.current = true;
    // Rounding by tender, per check: what is asked for is this check's remaining amount rounded by the outlet's rule for the tender (cash first).
    // It is set again by whichever payment settles the check, so a check refunded and then paid by card is charged to the cent.
    const exact = checkDue.exactDueCents;
    const step = config.pricing.tenderRounding?.[t] ?? 0;
    const owed = step >= 2 ? roundTotal(exact, { stepCents: step, mode: "nearest" }) : exact;
    // A voucher worth less than what the check still owes is a part payment of its own value; the rest of the check is still to pay.
    const slip = (till.customTenders ?? []).find((x) => x.id === t && x.voucher);
    const worth = slip ? slip.valueCents ?? received : 0;
    const part = !!slip && worth > 0 && worth < exact;
    const applied = part ? worth : t === "cash" ? Math.min(received, owed) : owed;
    const settles = applied >= owed;
    try {
      const paymentId = newId();
      if (settles && owed - exact !== checkDue.roundingCents) await record(linked.orderId, { type: "RoundingApplied", cents: owed - exact, tender: t, checkId: payCheckId, ...(staff ? { byName: staff.name } : {}) });
      if (t === "credit") {
        if (!customerId) return notify("Enter a customer to use credit.");
        const r = await spend(customerId, owed, creditKey(linked.orderId, linked.payments.length, payCheckId), linked.orderId, deviceId());
        if (!r.ok && r.reason === "already_taken") {
          const took = takenBefore(r, owed);
          if (took) { await record(linked.orderId, { type: "PaymentRecorded", paymentId, method: "credit", amountCents: took, confirmed: true, checkId: payCheckId }); setPayView(false); setPayCheckId(null); setView("checks"); }
          return;
        }
        if (!r.ok) return notify(r.reason === "insufficient_funds" ? `Not enough credit: ${formatMoney(r.balanceCents)} available.` : failText(r));
        setBalance(r.balanceCents);
        await record(linked.orderId, { type: "PaymentRecorded", paymentId, method: "credit", amountCents: owed, confirmed: true, checkId: payCheckId });
      } else if (recordedAs(t)) {
        if (t === "giftcard") { const bad = await spendGiftCard(reference, owed, `${linked.orderId}:${payCheckId}`); if (bad) return notify(bad); }
        await record(linked.orderId, { type: "PaymentRecorded", paymentId, ...recordedAs(t)!, ...(reference ? { reference } : {}), amountCents: applied, confirmed: true, checkId: payCheckId });
      } else {
        const method: PaymentMethod = t === "cash" ? "cash" : "paynow";
        await record(linked.orderId, { type: "PaymentRecorded", paymentId, method, amountCents: applied, confirmed: t === "cash", checkId: payCheckId, ...(t === "cash" && received > applied ? { tenderedCents: received } : {}) });
        if (t !== "cash") window.setTimeout(() => void record(linked.orderId, { type: "PaymentConfirmed", paymentId }), 1500);
      }
      // The order's total moves with the rounding just kept against this check.
      const total = orderTotals(linked, config).total + (settles ? owed - exact - checkDue.roundingCents : 0);
      const settled = paidSoFar + applied >= total;
      const change = t === "cash" ? Math.max(0, received - owed) : 0;
      setPayView(false); setPayCheckId(null);
      if (settled) { resetOrder(); setView("order"); setDone({ orderId: linked.orderId, queue: linked.queueNumber, change, total }); }
      else { setView("checks"); notify(applied < owed ? `Part payment of ${formatMoney(applied)} taken. ${formatMoney(owed - applied)} still due on this check.` : "Check paid."); }
    } finally { payLock.current = false; }
  }
  const clearSplit = async () => {
    if (!linked?.split) return;
    setClearMsg(""); setClearCode(""); setClearPin("");
    setClearAsk(true);
  };
  /** What each check payment still holds after any refunds: what clearing the split has to give back. */
  const checkPaymentsLeft = () => !linked ? [] : linked.payments.filter((p) => p.checkId && p.confirmed && p.amountCents > 0 && !p.paymentId.startsWith("refund:"))
    .map((p) => ({ p, left: p.amountCents - (linked.refunds ?? []).filter((r) => r.paymentId === p.paymentId).reduce((n, r) => n + r.amountCents, 0) }))
    .filter((x) => x.left > 0);
  /**
   * Payments were taken on the checks (decision Q41, prototype clearSplitAsk): clearing refunds every one of them and puts everything back on
   * one bill, in one step, approved by a manager. Each refund goes back the way it was paid (credit and gift cards straight back; cash, card
   * and the rest by hand, which the message lists). If any refund fails, the split stays and nothing else changes.
   */
  const refundAndClear = async () => {
    if (!linked?.split) return;
    setClearBusy(true); setClearMsg("");
    const approval = hasPerm(staff, "order.refund") ? {} : { approverCode: clearCode.trim(), approverPin: clearPin };
    const byHand: string[] = [];
    for (const { p, left } of checkPaymentsLeft()) {
      const r = await staffFetch(`/api/orders/${linked.orderId}/refund`, { body: { paymentId: p.paymentId, amountCents: left, reason: "Split bill cleared", refundId: newId(), ...approval } });
      if (!("res" in r)) { setClearBusy(false); return setClearMsg(r.problem); }
      const j = (await r.res.json().catch(() => ({}))) as { error?: string; manual?: boolean; method?: string; tender?: string; amountCents?: number };
      if (!r.res.ok) {
        setClearBusy(false);
        return setClearMsg(j.error === "manager_approval_needed" ? "A manager has to approve this. Enter their code and PIN." : j.error === "approval_refused" ? "That manager code or PIN is not right." : j.error === "payment_not_found" ? "The server does not have one of the payments yet. Wait a few seconds and try again." : "A payment could not be refunded. The split is unchanged; try again.");
      }
      if (j.manual) byHand.push(`${formatMoney(j.amountCents ?? left)} ${paymentLabel(paymentKey(p)).toLowerCase()}`);
    }
    await record(linked.orderId, { type: "SplitCleared", ...(staff ? { byName: staff.name } : {}) });
    setClearBusy(false); setClearAsk(false); setView("order");
    notify(`Split cleared — one bill again.${byHand.length ? ` Give back ${byHand.join(" and ")} by hand.` : ""}`);
  };
  /** "Clear split" in that dialog: everything goes back on one bill. */
  const doClearSplit = async () => {
    setClearAsk(false);
    if (!linked?.split) return;
    await record(linked.orderId, { type: "SplitCleared", ...(staff ? { byName: staff.name } : {}) });
    setView("order");
    notify("Split cleared — one bill again.");
  };

  const allTenders: TenderOption[] = [
    { id: "cash", label: "Cash" },
    { id: "credit", label: "Member credit", group: "integrated", disabled: !!creditBlocked || paying, why: creditBlocked || undefined },
    { id: "qr", label: "PayNow QR", group: "integrated", disabled: !qrReady || qrBusy || !!payCheckId, why: payCheckId ? "A QR pays the whole bill: use Cash or credit on a check." : !qrReady ? "PayNow is not set up. A manager does it in Devices." : undefined },
    // Recorded tenders: taken on a card terminal or by hand, and confirmed by the cashier.
    // Card is sent to the outlet's card terminal where it has one (the button then carries the card marks). One check of a split bill
    // is sent as a payment of its own, for that check's amount.
    ...RECORDED_TENDERS.map((t) => (t.id === "card" && tpOptions.methods.some((m) => m.id === "card")
      ? { id: "card" as Tender, label: t.label, group: "integrated" as const, terminal: true, marks: "cards" as const, disabled: qrBusy, ...(!online ? { disabled: true, why: "The card terminal needs a connection." } : {}) }
      : { id: t.id as Tender, label: t.label, group: "custom" as const, ...(t.optional ? { optional: true } : {}) })),
    // The wallets the shop takes on the terminal. The cashier sees the wallet's name only; who processes it is in the manager's setup.
    ...tpOptions.methods.filter((m) => m.id !== "card").map((m) => ({ id: `tp-${m.id}` as Tender, label: m.label, group: "integrated" as const, terminal: true, disabled: qrBusy || !online, why: !online ? "The card terminal needs a connection." : undefined })),
    // The shop's own tenders (a delivery platform, a gift certificate): recorded under the shop's name for them.
    ...(till.customTenders ?? []).map((t) => ({ id: t.id as Tender, label: t.name, group: t.voucher ? "voucher" as const : "custom" as const, ...(t.voucher && t.valueCents ? { valueCents: t.valueCents } : {}) })),
    ...(training ? [{ id: "mock" as Tender, label: "Card (practice)", group: "integrated" as const }] : []),
  ];
  /** How a recorded tender is written on a payment: a built-in one by its id, the shop's own with its name too. */
  const recordedAs = (t: Tender): { method: PaymentMethod; tender: string; tenderName?: string } | null => {
    const built = recordedTender(t);
    if (built) return { method: built.method, tender: t };
    const own = (till.customTenders ?? []).find((x) => x.id === t);
    return own ? { method: "other", tender: own.id, tenderName: own.name } : null;
  };
  const arrangedTenders = arrange(allTenders, tendersPref(till));
  const tenders = arrangedTenders.length ? arrangedTenders : allTenders;
  /** The id a new order will get, fixed while it is being paid so a coupon, points and the order itself all name the same order. */
  const pendingId = useRef(newId());
  /**
   * A member's voucher already marked used for the order being paid. If that payment is given up and the voucher is taken off (or the
   * member changes, or the ticket is cleared) before the order is paid, the voucher is handed back so the member does not lose it.
   */
  const claimedReward = useRef<{ memberId: string; voucherId: string; orderId: string } | null>(null);
  useEffect(() => {
    const c = claimedReward.current;
    if (!c || coupon?.memberVoucher?.id === c.voucherId) return;
    claimedReward.current = null;
    void staffFetch(`/api/members/${c.memberId}/vouchers/${c.voucherId}/release`, { body: { orderId: c.orderId } });
  }, [coupon]);
  // A member's voucher belongs to that member: it leaves the order when the member does.
  useEffect(() => { if (coupon?.memberVoucher && !customerId) setCoupon(null); }, [customerId]); // eslint-disable-line react-hooks/exhaustive-deps
  /**
   * Take an amount from a gift card. Gives null when it went through, else what to tell the cashier. The key is the order (or check) and the
   * amount, so pressing Done again for the same payment finds the first spend and never takes the money twice.
   */
  async function spendGiftCard(code: string | undefined, cents: number, forWhat: string): Promise<string | null> {
    if (!code?.trim()) return "Scan or type the gift card's code first.";
    if (!online) return "A gift card needs a connection: its balance is kept on the server.";
    const r = await staffFetch(`/api/giftcards/${encodeURIComponent(code.trim())}/redeem`, { body: { amountCents: cents, orderId: forWhat.split(":")[0], idempotencyKey: `pay-${forWhat}-${cents}`.replace(/[^A-Za-z0-9:_-]/g, "").slice(0, 80) } });
    if (!("res" in r)) return r.problem;
    if (r.res.ok) return null;
    const j = (await r.res.json().catch(() => ({}))) as { error?: string; balanceCents?: number };
    return j.error === "insufficient_funds" ? `This card holds ${formatMoney(j.balanceCents ?? 0)}: not enough for ${formatMoney(cents)}. Split the bill to use the card for part of it.`
      : j.error === "unknown_card" || j.error === "bad_code" ? "No gift card has that code. Check it and try again."
      : j.error === "card_inactive" ? "This gift card has been switched off. Ask a manager."
      : "The gift card could not be used. Check the connection and try again.";
  }
  /** What is left to pay after the vouchers already taken on this payment screen. */
  const dueLeft = Math.max(0, due - preTenders.reduce((n, v) => n + v.amountCents, 0));
  useEffect(() => { if (!payView) setPreTenders([]); }, [payView]);
  useEffect(() => { setPreTenders([]); }, [due]);
  /** A voucher is taken as part of the payment: one worth less than what is left lowers it; one that covers the rest completes the sale (no change is given on a voucher). */
  function takeVoucher(t: Tender, cents: number) {
    const own = (till.customTenders ?? []).find((x) => x.id === t && x.voucher);
    if (!own || cents <= 0) return;
    if (payCheckId) return void payDone(t, cents);
    if (cents >= dueLeft) return void payDone(t, dueLeft, undefined, true);
    setPreTenders((cur) => [...cur, { tender: own.id, tenderName: own.name, amountCents: cents }]);
    notify(`${own.name} taken: ${formatMoney(dueLeft - cents)} left to pay.`);
  }
  /**
   * Split payment (W-Template handover §5): part of the bill is taken in cash or by a recorded method, and the rest is paid another way.
   * Like a voucher taken first, the part is written on the order under its own method when the sale is completed.
   */
  function takePart(t: Tender, cents: number) {
    if (payCheckId || cents <= 0) return;
    if (cents >= dueLeft) return notify(`A part payment is less than what is left (${formatMoney(dueLeft)}). To pay it all, choose the method itself.`);
    // A part on the card terminal is taken now, at the terminal; the cashier then comes back here for the rest.
    // (The amount is handed over for this one payment only, so a payment that stops early can never leave it behind for the next.)
    if (terminalMethod(t)) { tpPart.current = cents; return void payDone(t, cents).finally(() => { tpPart.current = null; }); }
    const as = t === "cash" ? { method: "cash" as PaymentMethod, tender: "cash", tenderName: "Cash" } : recordedAs(t);
    if (!as) return;
    const name = as.tenderName ?? tenders.find((x) => x.id === t)?.label ?? "Payment";
    setPreTenders((cur) => [...cur, { tender: as.tender, tenderName: name, amountCents: cents, method: as.method }]);
    notify(`${name} ${formatMoney(cents)} taken: ${formatMoney(dueLeft - cents)} left to pay.`);
  }
  async function payDone(t: Tender, received: number, reference?: string, /** A voucher that covers the rest: recorded for what was left. */ covering = false) {
    // A gift card's code is kept the way the server keeps it (capitals, no spaces), however it was typed or scanned.
    if (t === "giftcard" && reference) reference = reference.toUpperCase().replace(/[\s-]/g, "");
    if (payCheckId) return void payCheck(t, received, reference);
    if (mustOpenShift) return notify("Open your shift first.");
    // A voucher with a face value smaller than what is left: it is taken, and the rest is still to pay.
    const voucher = (till.customTenders ?? []).find((x) => x.id === t && x.voucher);
    const worth = voucher ? voucher.valueCents ?? received : 0;
    if (!covering && worth > 0 && worth < dueLeft) return takeVoucher(t, worth);
    // Rounding by tender (the outlet's choice, cash first): what is asked for is the rounded amount, and the difference is kept on the order.
    const step = config.pricing.tenderRounding?.[t] ?? 0;
    const owed = step >= 2 ? roundTotal(dueLeft, { stepCents: step, mode: "nearest" }) : dueLeft;
    const rounding = owed - dueLeft;
    // Member credit is checked before the coupon or points are used, so a short balance takes nothing. (A failed spend is retried
    // against the same order id; points and the coupon are never taken twice. An abandoned QR cancels the order, which gives them back.)
    if (t === "credit" && training) return notify("Member credit is not charged in training mode.");
    if (t === "credit" && balance !== null && balance < dueLeft) return notify(`Not enough credit: ${formatMoney(balance)} available, ${formatMoney(dueLeft)} needed.`);
    // A coupon is counted as used for this order first. If the code is no longer good, nothing is recorded.
    // (In training mode nothing real is used up: a code, a voucher and points are only checked, never taken.)
    if (coupon?.memberVoucher && !openedOrder?.coupon && priced.couponDiscount > 0 && !training) {
      // A member's own voucher: marked used for this order (once; pressing again is the same use). It needs the connection.
      if (!isMember) { setCoupon(null); return notify("That voucher belongs to a member who is no longer on this order. It was taken off."); }
      const oid = orderId ?? pendingId.current, mid = memberInfo!.member.id;
      const r = await staffFetch(`/api/members/${mid}/vouchers/${coupon.memberVoucher.id}/use`, { body: { orderId: oid, itemsCents: priced.subtotal - priced.promoDiscount } });
      if (!("res" in r)) return notify(r.offline ? "A member's voucher needs the connection. Take it off to pay now, or try again when the till is online." : r.problem);
      if (!r.res.ok) { const j = (await r.res.json().catch(() => ({}))) as { message?: string }; setCoupon(null); return notify(`${j.message ?? "That voucher can no longer be used."} It was taken off the order.`); }
      claimedReward.current = { memberId: mid, voucherId: coupon.memberVoucher.id, orderId: oid };
    } else if (coupon && !openedOrder?.coupon && priced.couponDiscount > 0 && !training) {
      const r = await staffFetch("/api/promos/claim", { body: { code: coupon.code, orderId: orderId ?? pendingId.current, subtotalCents: priced.subtotal - priced.promoDiscount, memberId: isMember ? memberInfo!.member.id : null } });
      if (!("res" in r)) return notify(r.problem);
      if (!r.res.ok) { const j = (await r.res.json().catch(() => ({}))) as { message?: string }; setCoupon(null); return notify(`${j.message ?? "That coupon can no longer be used."} It was taken off the order.`); }
      const j = (await r.res.json()) as { discountCents: number };
      if (j.discountCents !== priced.couponDiscount) return notify("The coupon's value changed. Check the total and press Done again.");
    }
    // Vouchers are marked used for this order first, all or none. If one is no longer good, nothing is recorded and it is taken off.
    if (vouchers.length && !training) {
      const r = await staffFetch("/api/vouchers/redeem", { body: { codes: vouchers.map((v) => v.code), orderId: orderId ?? pendingId.current } });
      if (!("res" in r)) {
        if (!r.offline) return notify(r.problem);
        // No connection: each voucher is judged again from the ones this till holds, and marked used here. The server settles it at the next sync.
        const oidNow = orderId ?? pendingId.current;
        for (const v of vouchers) {
          const j = judgeOffline(v.code, vouchers.filter((x) => x !== v && vouchers.indexOf(x) < vouchers.indexOf(v)).map((x) => x.code), oidNow);
          if (!j.ok) { setVouchers((cur) => cur.filter((x) => x.code !== v.code)); return notify(`${VOUCHER_MESSAGES[j.reason]} Voucher ${v.code} was taken off the order. Check the total and pay again.`); }
        }
        markUsedOffline(vouchers.map((v) => v.code), oidNow);
      } else if (!r.res.ok) { const j = (await r.res.json().catch(() => ({}))) as { message?: string; code?: string }; setVouchers((cur) => cur.filter((v) => v.code !== j.code)); return notify(`${j.message ?? "A voucher can no longer be used."} It was taken off the order. Check the total and pay again.`); }
    }
    // Points are taken from the member first. If that fails, nothing is recorded and the order stays as it is.
    const oid = orderId ?? pendingId.current;
    if (pointsToTake > 0 && !training) {
      const r = await staffFetch(`/api/members/${memberInfo!.member.id}/redeem`, { body: { points: pointsToTake, orderId: oid } });
      if (!("res" in r)) return notify(r.problem);
      if (!r.res.ok) { void loadMember(customerId).then(setMemberInfo); return notify(r.res.status === 409 ? "The member does not have enough points any more. Their balance has been refreshed." : "The points could not be used. Check the connection and try again."); }
    }
    // A gift card is spent on the server before the payment is recorded: the whole amount or nothing.
    if (t === "giftcard") { const bad = await spendGiftCard(reference, owed, oid); if (bad) return notify(bad); }
    if (t === "cash") { const p = await place({ method: "cash", confirmed: true, tenderedCents: received, ...(rounding ? { amountCents: owed, roundingCents: rounding } : {}) }, oid); setPayView(false); setDone({ orderId: p?.orderId, queue: p?.queue, change: Math.max(0, received - owed), total: owed }); }
    else if (t === "credit") await payWithCredit(oid);
    else if (t === "qr") await payWithQr(oid);
    else if (terminalMethod(t)) {
      // An amount below what is left is a part for the terminal; the cashier is brought back to pay the rest another way.
      if (received > 0 && received < dueLeft) tpPart.current = received;
      await payWithTerminal(terminalMethod(t)!, oid);
    }
    else if (recordedAs(t)) { const p = await place({ ...recordedAs(t)!, ...(reference ? { reference } : {}), confirmed: true }, oid); setPayView(false); setDone({ orderId: p?.orderId, queue: p?.queue, change: 0, total: owed }); }
    else { const p = await place({ method: "paynow", confirmed: false }); setPayView(false); setDone({ orderId: p?.orderId, queue: p?.queue, change: 0, total: owed }); }
  }
  const sendOrder = async () => {
    const dineIn = channel.kind === "dine_in";
    const placed = await place(null);
    notify(placed?.queue ? `Order sent · queue number ${placed.queue}` : "Order sent");
    if (dineIn && tableService) setView("tables");
  };

  const line = lineKey ? bag.find((b) => b.key === lineKey) : undefined;
  const qtyOf = (id: string) => bag.filter((l) => l.item.id === id).reduce((n, l) => n + l.qty, 0);
  const itemCount = bag.reduce((n, l) => n + l.qty, 0);
  const dineIn = channel.kind === "dine_in";
  const fire = linked ? courseProgress(linked) : null;
  const allActions: Action[] = [
    { id: "cancel", label: "Cancel Order", icon: "✕", onClick: cancelOrder, disabled: !bag.length },
    { id: "hold", label: "Hold Order", icon: "‖", onClick: holdCurrent, disabled: !unsent },
    { id: "send", label: "Send Order", icon: "▶", onClick: () => void sendOrder(), disabled: !bag.some((l) => !l.sent) || prepay, title: prepay ? "This shop is paid up front: use Pay" : undefined },
    { id: "qty", label: "Quantity", icon: "#", onClick: () => setDialog("qty"), badge: pendingQty > 1 ? pendingQty : undefined },
    ...(tableService ? [{ id: "tables", label: "Table Map", icon: "▦", onClick: goTables }] : []),
    ...(tableService && floor.courses && fire ? [{ id: "fire", label: `Fire Course (${fire.index} of ${fire.of})`, icon: "🔥", onClick: () => void fireNextCourse(linked!, staff?.name).then(() => notify(`${COURSE_NAMES[fire.course] ?? "Course"} fired.`)) }] : []),
    { id: "fee", label: "Service Fee", icon: "＋", onClick: () => setDialog("fee"), disabled: !staff || !bag.length || !!linked?.split, title: !staff ? "Sign in to add a fee" : undefined },
    { id: "extra", label: "Add Extra Item", icon: "＋", onClick: () => setDialog("extra"), disabled: !staff || !!linked?.split, title: !staff ? "Sign in first" : undefined },
    { id: "discount", label: "Discount Order", icon: "%", onClick: () => setSheet({ scope: "bill" }), disabled: !staff || !bag.length || !!linked?.split, title: !staff ? "Sign in to give a discount" : undefined },
    // Add/Remove Tax shows only where the country's tax pack lets staff take the tax off, and the shop charges tax at all.
    ...(config.pricing.taxRemovable && config.pricing.gstOn ? [{ id: "tax", label: taxOff ? "Add Tax" : "Remove Tax", icon: "§", onClick: () => void removeTax(), disabled: !staff || !bag.length || !!linked?.split, title: !staff ? "Sign in first" : !hasPerm(staff, "tax.remove") ? "A manager allows it with their code and PIN" : undefined }] : []),
    { id: "dining", label: "Dining Option", icon: "⑂", onClick: () => (orderId ? notify("This order was already sent. The dining option can no longer change.") : setDialog("dining")) },
    { id: "note", label: "Order Note", icon: "✎", onClick: () => setNoteFor({ scope: "order" }), disabled: !bag.length },
    { id: "guests", label: "Guest Count", icon: "👥", onClick: () => setDialog("guests"), disabled: !dineIn },
    ...(tableService && linked ? [{ id: "bill", label: "Guest Check", icon: "🧾", onClick: () => void printGuestCheck() }] : []),
    ...(tableService && linked && linked.source !== "online" && floor.payAtTable && isSeatedOrder(linked, config) ? [{ id: "release", label: linked.releasedAt ? "Lock Bill" : "Release Bill", icon: linked.releasedAt ? "🔒" : "📱", onClick: () => void releaseBill(linked, !linked.releasedAt), disabled: !staff || !!linked.split, title: !staff ? "Sign in first" : linked.split ? "This bill is split into checks: take each payment at the till" : undefined }] : []),
    { id: "held", label: "Held Orders", icon: "☰", onClick: () => setDialog("held"), badge: held.length || undefined },
    { id: "member", label: "Loyalty", icon: "★", onClick: () => setDialog("customer") },
    { id: "barcode", label: "Enter Barcode", icon: "▥", onClick: () => setDialog("barcode"), disabled: !!linked?.split },
    { id: "slips", label: "Delivery Slips", icon: "📷", onClick: () => setDialog("slips"), disabled: !staff || !online || training, title: !staff ? "Sign in first" : !online ? "Reading a slip needs a connection" : undefined },
    { id: "coupon", label: "Scan Coupon", icon: "⌗", onClick: () => setDialog("coupon"), disabled: !staff || !bag.length || !!linked?.split || !!linked?.coupon, title: linked?.coupon ? "This order already has a coupon" : !online ? "No connection: a voucher this till knows can still be used; a promo code needs the connection" : undefined },
    { id: "invoice", label: "Print Invoice", icon: "⎙", onClick: () => setDialog("invoice"), disabled: !bag.length },
    { id: "handover", label: "Hand Over", icon: "⇪", onClick: () => setDialog("handover"), disabled: !staff, title: !staff ? "Sign in first" : undefined },
    { id: "giftcards", label: "Gift Cards", icon: "🎁", onClick: () => setDialog("giftcards"), disabled: !staff || !online, title: !staff ? "Sign in first" : !online ? "Gift cards need a connection" : undefined },
    { id: "drawer", label: "Open Cash Drawer", icon: "▭", onClick: () => void openDrawer(), disabled: !staff || !online || training },
    // The shop's own buttons: each opens its web address in a new tab.
    ...(till.customActions ?? []).filter((a) => a.where !== "dashboard").map((a) => ({ id: a.id, label: a.label, icon: a.icon, onClick: () => openCustomAction(a) })),
    ...(!prepay ? [{ id: "tabs", label: "Open Tabs", icon: "▤", onClick: () => setDialog("tabs" as const), badge: openTabs.length || undefined }] : []),
  ];
  // The manager's choice of which buttons show, and in what order (the pool's natural order is the starting point).
  const poolRank = (id: string) => { const i = ACTION_POOL.findIndex((x) => x.id === id); return i < 0 ? 999 : i; }; // the shop's own buttons come after the built-in ones until arranged
  // Retail has no tables or kitchen: those buttons are left off whatever the lists say.
  const RETAIL_OFF = new Set(["send", "tables", "fire", "guests", "bill", "release", "tabs", "dining"]);
  const actions = arrange([...allActions].filter((a) => !retail || !RETAIL_OFF.has(a.id)).sort((a, b) => poolRank(a.id) - poolRank(b.id)), actionsPref(till));

  const row = (k: string, v: string, neg = false) => <div className="row"><span>{k}</span><span>{neg ? "−" : ""}{v}</span></div>;
  // The markup and class names are the prototype's own (totalsHTML).
  const totals = (
    <div className="totals">
      <div className="totals-details">
        {row("Sub Total", formatMoney(priced.subtotal))}
        {soldOutNow.map((l) => <div className="row" key={`so:${l.key}`} role="alert"><span style={{ color: "#c62828", fontWeight: 700 }}>Sold out: {l.item.name}. Remove it to continue.</span></div>)}
        {promo.applied.map((a) => (a.savingCents > 0 ? <div className="row" key={a.promotionId}><span>{a.name}{(() => { const v = (catalog.promotions ?? []).find((x) => x.id === a.promotionId)?.version; return v ? <small className="muted" title="The version of this promotion this till holds"> v{v}</small> : null; })()}</span><span>−{formatMoney(a.savingCents)}</span></div> : null))}
        {promo.applied.filter((a) => a.savingCents > 0 && a.choice && a.choice.keys.length > 1).map((a) => (
          <div className="row promo-pick" key={`pick:${a.promotionId}`} role="group" aria-label={`${a.name}: which item carries the discount`} style={{ flexWrap: "wrap", gap: 6, justifyContent: "flex-start" }}>
            <small className="muted">Discount on{a.choice!.picked ? "" : " (tap to choose)"}:</small>
            {a.choice!.keys.map((k) => { const b = bag.find((x) => x.key === lineIdOfKey(k)); const label = b && nameOfKey([{ lineId: b.key, name: b.item.name, qty: b.qty, pack: packOf(b), options: optionsOf(b) }], k); const on = a.lines.some((l) => l.key === k); return b ? <button key={k} className={on ? "primary sm" : "secondary sm"} style={{ padding: "3px 10px", fontSize: 12, minHeight: 0, height: "auto", lineHeight: 1.4, boxShadow: "none" }} aria-pressed={on} disabled={!staff} onClick={() => setPromoPicks((cur) => ({ ...cur, [a.promotionId]: { key: k, ...(b.sent ? { lineId: rekeyLine(k, () => b.sent!.lineId) } : {}), byName: staff?.name ?? "" } }))}>{label}</button> : null; })}
          </div>
        ))}
        {promo.offers.map((o) => <div className="row" key={`offer:${o.promotionId}`}><span>Unlocked: {o.name} · {formatMoney(o.priceCents)} each{o.left !== null ? ` (${o.left} more)` : ""}</span></div>)}
        {giftsToAdd.map((g) => <div className="row" key={`${g.promotionId}:${g.productId}`}><span>Free: {menu.find((x) => x.id === g.productId)?.name ?? "item"} ×{g.qty}</span><span>{formatMoney(0)}</span></div>)}
        {row("Discounts", formatMoney(priced.discountCents), priced.discountCents > 0)}
        {priced.fee > 0 && row("Service fee", formatMoney(priced.fee))}
        {priced.service > 0 && row(`Service charge (${Math.round(config.pricing.serviceRate * 100)}%)`, formatMoney(priced.service))}
        {priced.couponDiscount > 0 && <div className="row"><span>Coupon{coupon ? ` ${coupon.code}` : ""} · −{formatMoney(priced.couponDiscount)}</span>{coupon && !linked?.coupon && <span className="unlink" role="button" tabIndex={0} onClick={() => setCoupon(null)}>remove</span>}</div>}
        {vouchers.map((v) => <div className="row" key={v.code}><span>Voucher {v.code} <span className="unlink" role="button" tabIndex={0} onClick={() => setVouchers((cur) => cur.filter((x) => x.code !== v.code))}>Remove</span></span><span>−{formatMoney(v.amountCents)}</span></div>)}
        {(openedOrder?.vouchersRedeemed ?? []).map((v) => <div className="row" key={v.code}><span>Voucher {v.code}</span><span>−{formatMoney(v.amountCents)}</span></div>)}
        {coupon && priced.couponIneligible && <div className="row"><span>Coupon {coupon.code}: needs {formatMoney(coupon.minSpendCents)} of items</span><span className="unlink" role="button" tabIndex={0} onClick={() => setCoupon(null)}>remove</span></div>}
        {priced.pointsDiscount > 0 && row(`Points (${priced.pointsUsed})`, `−${formatMoney(priced.pointsDiscount)}`)}
        {priced.gst > 0 && row(config.pricing.taxName ?? "GST", formatMoney(priced.gst))}
        {priced.taxRemoved && <div className="row"><span>{priced.taxRemoved.name} removed{priced.taxRemoved.offTotal ? ` · −${formatMoney(priced.taxRemoved.offTotal)}` : ""} · {taxOff?.reason}</span>{!linked?.split && mayApprove && <span className="unlink" role="button" tabIndex={0} onClick={() => setTaxOff(null)}>add back</span>}</div>}
        {priced.rounding ? row("Rounding", `${priced.rounding < 0 ? "−" : ""}${formatMoney(Math.abs(priced.rounding))}`) : null}
        {priced.bcrs > 0 && row("BCRS deposits", formatMoney(priced.bcrs))}
        {fees.map((f) => <div className="row" key={f.id}><span>{f.label} · {f.kind === "percent" ? `${f.value}%` : formatMoney(f.value)}</span><span className="unlink" role="button" tabIndex={0} onClick={() => setFees((cur) => cur.filter((x) => x.id !== f.id))}>remove</span></div>)}
        {billDiscounts.map((d) => <div className="row" key={d.id}><span>{d.kind === "percent" ? `${d.value}% off bill` : `${formatMoney(d.value)} off bill`} · {d.reason}</span><span className="unlink" role="button" tabIndex={0} onClick={() => setBillDiscounts((cur) => cur.filter((x) => x.id !== d.id))}>remove</span></div>)}
      </div>
      <div className="totals-major">
        <div className="row total"><span>TOTAL</span><strong>{formatMoney(priced.total)}</strong></div>
        {paidSoFar > 0 && <div className="row"><span>{linked?.split ? "Paid on checks" : "Paid"}</span><span>{formatMoney(paidSoFar)}</span></div>}
        <div className="row balance"><span>Balance Due</span><strong>{formatMoney(due)}</strong></div>
      </div>
    </div>
  );
  /** The number this order will get when it is sent, shown in its title like the prototype's "Order #0001". */
  const nextQueue = !orderId && config.modules.queue && config.queuePrefix ? formatQueueNumber(getDeviceCode(), nextQueueCounter(getDeviceCode(), orders.filter((o) => o.openedAt >= startOfDay()).map((o) => o.queueNumber ?? ""))) : undefined;
  const chips = (
    <>
      {mustOpenShift && <button className="selected" onClick={() => setDialog("shift")}>Open your shift</button>}
      {/* A retail outlet has no tables or guests (onboarding, 30 Dec 2026: a grocery's till showed both). */}
      {dineIn && !retail && <button onClick={() => setDialog("table")}>{spot || "Select table"}</button>}
      {dineIn && !retail && <button onClick={() => setDialog("guests")}>{pax} guest{pax === 1 ? "" : "s"}</button>}
      <button className={customerId ? "selected" : ""} aria-label="Attach member" onClick={() => setDialog("customer")}>{customerId ? `👤 ${memberInfo ? memberInfo.member.name?.split(" ")[0] || `···· ${(memberInfo.member.phone ?? "").slice(-4)}` : `···· ${customerId.slice(-4)}`}${balance !== null ? ` · ${formatMoney(balance)}` : ""}${memberInfo?.rewards.pointsEnabled ? ` · ${memberInfo.member.points} pts` : ""}` : "👤 Member"}</button>
    </>
  );
  const strip = <ActionStrip actions={actions} everything={arrangeAll([...allActions].sort((a, b) => poolRank(a.id) - poolRank(b.id)), actionsPref(till))} pref={actionsPref(till)} canArrange={maySetUp} onArrange={(next) => void saveTill(till.thisTill?.actions ? { thisTill: { ...till.thisTill, actions: next } } : { actions: next })} payLabel={`Pay ${formatMoney(priced.total)}`} onPay={() => { setSheetOpen(false); if (linked?.split) setView("checks"); else setPayView(true); }} payDisabled={!bag.length} />;

  const payPanelFor = (startTender?: Tender) => (payView && bag.length ? (
          <PayPanel key={startTender ?? "cash"} startTender={startTender}
            totalCents={payCheckId && checkDue ? checkDue.exactDueCents : dueLeft}
            title={payCheckId && linked?.split ? `Check #${String(linked.split.checks.find((c) => c.id === payCheckId)?.no ?? 0).padStart(2, "0")}` : linked?.queueNumber ? `Order ${linked.queueNumber}` : nextQueue ? `Order ${nextQueue}` : retail ? "" : channel.name}
            venue={`${config.name}${dineIn && spot ? ` · ${spot}` : ""}`}
            tenders={tenders} busy={paying || qrBusy} partial={!!payCheckId} rounding={config.pricing.tenderRounding} taken={payCheckId ? undefined : preTenders.map((v) => ({ label: v.tenderName, cents: v.amountCents }))}
            onBack={async () => { if (preTenders.length && !payCheckId && !(await askConfirm({ title: "Go back to the order?", message: `This will remove existing payments made on this order (${preTenders.map((v) => v.tenderName).join(", ")}). Hand the vouchers back to the customer.`, ok: "Remove payments and go back", cancel: "Stay" }))) return; setPayView(false); if (payCheckId) { setPayCheckId(null); setView("checks"); } }}
            onDone={(t, r, ref) => void payDone(t, r, ref)}
          onSplit={!payCheckId && floor.splitBill && bag.length > 0 && !linked?.split ? () => setSplitOpen(true) : undefined}
          />
  ) : null);
  const payPanel = payPanelFor();
  const waffle = lookOf(prefs.look) === "orange-waffle";
  // The F-Template: its own layout over the same till. `shell` is either of the two looks that draw the whole order screen themselves.
  const grid = lookOf(prefs.look) === "blue-grid", shell = waffle || grid;
  // The W-Template's discount list (the shop's own reasons), and whether the usual discount screen was asked for from it ("Variable").
  const [waffleReasons, setWaffleReasons] = useState<string[]>(() => cachedPolicy().reasons ?? []);
  const [waffleFixed, setWaffleFixed] = useState<Record<string, number>>(() => cachedPolicy().fixed ?? {});
  const [waffleVariable, setWaffleVariable] = useState(false);
  // Read in every look: the shop's limits and its reasons (for a discount, for cancelling a ticket) are kept on the till from here.
  useEffect(() => { void loadDiscountPolicy().then((p) => { setWaffleReasons(p.reasons ?? []); setWaffleFixed(p.fixed ?? {}); }); }, [waffle]);
  // Waffle asks for the table on every order: a paid one leaves none behind for the next.
  useEffect(() => { if (waffle && done) setSpot(""); }, [waffle, done]);
  // A PayNow QR the bank has confirmed ends like any other payment: the same completion window, with the receipt and Print receipt.
  useEffect(() => {
    if (!qrPay?.paid) return;
    setDone({ orderId: qrPay.orderId, queue: orders.find((o) => o.orderId === qrPay.orderId)?.queueNumber ?? undefined, change: 0, total: qrPay.amountCents });
    setQrPay(null);
  }, [qrPay?.paid]);
  const wafflePercent = async (name: string, percent: number) => {
    // One bill discount at a time, as in Waffle. Past the cashier's limit a manager allows it, exactly as on the usual screen.
    const approver = needsApproval(hasPerm(staff, "discount.approve"), cachedPolicy(), { kind: "percent", value: percent }) ? await askManager("discount.approve", "discount", `${name}: ${percent}% off the bill`) : undefined;
    if (approver === null) return;
    setBillDiscounts((cur) => cur.filter((d) => d.existing));
    applyChoice({ kind: "percent", value: percent, reason: name, ...(approver ? { approver } : {}) });
  };
  // The F-Template's "Add Discount" box: the shop's own named discounts (Manager > Discounts), given to the whole bill (one only) or
  // to the lines the cashier ticks. The sums, the cashier's limit and the manager's approval are the till's own.
  const gridFixed = !grid ? [] : Object.entries(waffleFixed).filter(([, pc]) => pc > 0 && pc <= 100).map(([name, percent]) => ({ name, percent }));
  const gridDisc = !grid ? undefined : {
    list: gridFixed,
    bill: billDiscounts.find((d) => !d.existing && d.kind === "percent" && waffleFixed[d.reason] === d.value)?.reason ?? null,
    item: Object.fromEntries(gridFixed.map((f) => [f.name, bag.filter((l) => l.discounts?.some((d) => !d.existing && d.reason === f.name)).map((l) => l.key)] as const).filter(([, keys]) => keys.length)) as Record<string, string[]>,
  };
  const gridApply = async (bill: string | null, item: Record<string, string[]>, account?: { id: string; name: string }) => {
    if (splitLocked()) return notify(SPLIT_LOCKED);
    const top = Math.max(0, bill ? waffleFixed[bill] ?? 0 : 0, ...Object.keys(item).map((n) => waffleFixed[n] ?? 0));
    // "Select Account": the person who typed their code and PIN there gives the discount, so nobody is asked again.
    const approver = account ? account : top > 0 && needsApproval(hasPerm(staff, "discount.approve"), cachedPolicy(), { kind: "percent", value: top }) ? await askManager("discount.approve", "discount", `${bill ?? Object.keys(item)[0]}: ${top}% off`) : undefined;
    if (approver === null) return;
    const by = approver ? { approver } : {};
    const names = new Set(gridFixed.map((f) => f.name));
    // One bill discount at a time: choosing one here replaces any other the cashier gave on this screen.
    setBillDiscounts((cur) => [...cur.filter((d) => d.existing || (!bill && !names.has(d.reason))), ...(bill ? [{ id: newId(), kind: "percent" as const, value: waffleFixed[bill]!, reason: bill, ...by }] : [])]);
    setBag((cur) => cur.map((l) => {
      const kept = (l.discounts ?? []).filter((d) => d.existing || !names.has(d.reason));
      const add = Object.entries(item).filter(([, keys]) => keys.includes(l.key)).map(([n]) => ({ id: newId(), kind: "percent" as const, value: waffleFixed[n]!, reason: n, ...by }));
      return add.length || kept.length !== (l.discounts?.length ?? 0) ? { ...l, discounts: [...kept, ...add] } : l;
    }));
  };
  // A closed order opened from its ORDER LIST, and the till's own Return or Void box opened from its REFUND button.
  const [gridPaid, setGridPaid] = useState<string | null>(null);
  const [gridRefund, setGridRefund] = useState<string | null>(null);
  /** The look's own boxes: VOID's pick-the-items box, Split Options (and the method it chose), MERGE. */
  const [gridVoid, setGridVoid] = useState(false);
  const [gridSplit, setGridSplit] = useState<null | "ask" | "even" | "item">(null);
  const [gridMerge, setGridMerge] = useState(false);
  /** After COMBINE ORDERS: the cart is read again once the combined order has arrived (this many merges on it). */
  const [mergeWait, setMergeWait] = useState<number | null>(null);
  useEffect(() => { if (mergeWait === null || !linked) return; if ((linked.mergedFrom?.length ?? 0) >= mergeWait) { setMergeWait(null); loadOrder(linked); } }, [mergeWait, linked]); // eslint-disable-line react-hooks/exhaustive-deps
  const gridCombine = async (ids: string[]): Promise<string | null> => {
    if (!linked) return "Send this order first.";
    let into = linked;
    for (const id of ids) {
      const from = orders.find((o) => o.orderId === id);
      if (!from) continue;
      const bad = await mergeTables(from, into, staff?.name);
      if (bad) return bad;
      // The next one adds to what this one left (guests and note), not to what the order had before.
      into = { ...into, ...(from.pax || into.pax ? { pax: (from.pax ?? 0) + (into.pax ?? 0) } : {}), ...(from.note ? { note: [into.note, from.note].filter(Boolean).join(" | ").slice(0, 200) } : {}) };
    }
    setMergeWait((linked.mergedFrom?.length ?? 0) + ids.length);
    notify("Orders combined into this order.");
    return null;
  };
  // The "queue" chip: Normal or Urgent. On an order not yet opened it is remembered and recorded when the order opens.
  const [urgentPick, setUrgentPick] = useState(false);
  const urgentNow = linked ? !!linked.urgent : urgentPick;
  urgentRef.current = grid && !linked && urgentPick;
  // The choice is for one order: once that order exists (or its cart is emptied) the next one starts as Normal.
  useEffect(() => { if (orderId || !bag.length) setUrgentPick(false); }, [orderId, bag.length]);
  const toggleUrgent = () => { if (linked) void record(linked.orderId, { type: "PrioritySet", urgent: !linked.urgent, ...(staff ? { byName: staff.name } : {}) }); else setUrgentPick((x) => !x); };
  useEffect(() => { if (!bag.length && !orderId) setUrgentPick(false); }, [bag.length, orderId]);
  // An order voided from that box while it is on the till: the till lets go of it and goes back to HOME.
  const gridGone = grid && !!orderId && !!orders.find((o) => o.orderId === orderId)?.voided;
  useEffect(() => { if (!gridGone) return; setGridRefund(null); setPayView(false); setPayCheckId(null); resetOrder(); if (tableService) goTables(); else setView("tables"); notify("Order voided."); }, [gridGone]); // eslint-disable-line react-hooks/exhaustive-deps
  // SERVE: the same record the kitchen screen's "Served" makes, so the two always agree. A line the kitchen had not marked made is
  // marked made by it; once everything is served, an order that is not a table's open bill is finished, exactly as on the kitchen screen.
  const [gridServe, setGridServe] = useState<string | null>(null);
  const serveLines = async (o: OrderState, ids: string[]) => {
    if (!ids.length) return;
    await record(o.orderId, { type: "LinesServed", lineIds: ids, ...(staff ? { byName: staff.name } : {}) });
    const k = kitchenLines(o);
    if ([...k.toMake, ...k.ready].every((l) => ids.includes(l.lineId))) {
      if (o.stage === "open" || o.stage === "preparing") await record(o.orderId, { type: "StageSet", stage: "ready" });
      if (o.stage !== "completed" && o.stage !== "cancelled" && (o.fulfilment !== "dine_in" || config.paymentTiming === "prepay")) await record(o.orderId, { type: "StageSet", stage: "completed" });
    }
  };
  const canServe = (id?: string | null) => { const o = id ? orders.find((x) => x.orderId === id) : undefined; if (!o || o.voided || o.stage === "cancelled") return false; const k = kitchenLines(o); return k.toMake.length + k.ready.length + k.served.length > 0; };
  // Its side menu, the same on its three screens.
  const gridMenu = { staff: staff?.name ?? "", config, onHome: () => { setGridList(false); if (tableService) goTables(); else setView("tables"); }, onList: () => setGridList(true), onFulfilled: () => setGridPage("fulfilled"), onPre: staff ? () => setGridPage("pre") : undefined, onStock: staff ? () => setGridPage("stock") : undefined, onBalance: staff ? () => setGridPage("cash") : undefined, onSettle: staff ? () => setGridPage("settle") : undefined, onDaily: staff ? () => setGridPage("daily") : undefined, onSettings: staff ? () => setGridPage("settings") : undefined, onPage: staff ? (pg: "credit" | "pending" | "scheduled" | "stockhistory" | "stocktaking" | "stocktakinghistory") => setGridPage(pg) : undefined, onCash: staff ? () => setDialog("shift") : undefined, onReports: staff ? () => setDialog("reports") : undefined };
  // Its ORDER LIST: every order this till knows, newest first.
  const [gridPage, setGridPage] = useState<null | "list" | "fulfilled" | "pre" | "stock" | "cash" | "settle" | "daily" | "settings" | "credit" | "pending" | "scheduled" | "stockhistory" | "stocktaking" | "stocktakinghistory">(null);
  const gridList = gridPage === "list", setGridList = (on: boolean) => setGridPage(on ? "list" : null);
  const gridRows: OrderRow[] = !grid || !(gridList || gridPage === "credit" || gridPage === "scheduled") ? [] : [...orders].filter((o) => o.lines.length > 0).sort((a, b) => b.openedAt - a.openedAt).slice(0, 300).map((o) => {
    const st = statusOf(o, config), total = orderTotals(o, config).total, got = confirmedPaid(o);
    return { id: o.orderId, no: orderLabel(o), dest: o.spot ? `Table ${o.spot.replace(/^table\s+/i, "")}` : o.channelName ?? (o.fulfilment === "dine_in" ? "Dine In" : o.fulfilment === "delivery" ? "Delivery" : "Takeaway"),
      status: st === "open" ? (got > 0 ? "Part Paid" : "Open") : st === "paid" ? "Paid" : st === "refunded" ? "Refunded" : st === "voided" ? "Voided" : "Cancelled", tone: st === "paid" ? "green" : st === "open" ? "" : "red", active: st === "open",
      ...(o.customerName ? { customer: o.customerName } : {}), ...(o.payments.some((x) => x.confirmed && x.method === "credit") ? { storeCents: o.payments.reduce((n, x) => n + (x.confirmed && x.method === "credit" ? x.amountCents : 0), 0) } : {}),
      ...(o.scheduledFor ? { scheduledFor: o.scheduledFor, items: o.lines.filter((l) => l.qty > 0).map((l) => ({ name: l.name, qty: l.qty })) } : {}),
      by: o.openedByName ?? (o.source === "online" ? "Customer" : "-"), ...(o.urgent ? { urgent: true } : {}), src: o.source === "online" ? "Online" : "POS", cents: total, media: o.payments.filter((x) => x.confirmed).map((x) => `${(x.tenderName ?? x.method).toUpperCase()} (${formatMoney(x.amountCents)})`).join(" · "), balCents: st === "open" ? Math.max(0, total - got) : 0,
      type: o.fulfilment === "dine_in" ? "di" : o.fulfilment === "delivery" ? "dl" : "ta" };
  });
  // Its "Fulfilled Order" page: what today's orders asked the kitchen for, what is made, and what is still to do, by category and by item.
  const gridFulfilled = !grid || gridPage !== "fulfilled" ? [] : (() => {
    const day = new Date(); day.setHours(0, 0, 0, 0);
    const catOf = new Map(tillMenu.map((m) => [m.id, m.category]));
    return orders.filter((o) => o.openedAt >= day.getTime() && !o.voided && o.stage !== "cancelled" && !o.mergedInto).flatMap((o) => { const k = kitchenLines(o); return [...k.toMake.map((l) => ({ l, done: false })), ...k.ready.map((l) => ({ l, done: true })), ...k.served.map((l) => ({ l, done: true }))]; })
      .map(({ l, done }) => ({ category: catOf.get(l.productId) ?? "Other", item: l.name, qty: l.qty, done: done ? l.qty : 0 }));
  })();
  // Its HOME screen's "Active Orders": the outlet's orders that still have something to pay, newest first.
  const gridActive: ActiveOrder[] = !grid || view !== "tables" ? [] : orders.filter((o) => !o.voided && o.stage !== "cancelled" && !o.mergedInto && !o.refunds?.length && o.lines.length > 0).map((o) => ({ o, total: orderTotals(o, config).total, got: confirmedPaid(o) })).filter((x) => x.got < x.total)
    .sort((a, b) => b.o.openedAt - a.o.openedAt).map(({ o, total, got }): ActiveOrder => ({ id: o.orderId, no: orderLabel(o), at: o.openedAt, type: o.channelName ?? (o.fulfilment === "dine_in" ? "Dine In" : "Takeaway"), tag: o.spot ?? "", cents: total - got, paid: got > 0 }));
  // Its totals: each bill discount by its own name directly under SUBTOTAL, the lines' discounts as one sum, a code by the discount's name.
  const gridCents = !grid ? {} : staffDiscountCents(bag.map((b) => ({ lineId: b.key, unitCents: effUnit(b), qty: b.qty, pack: packOf(b), options: optionsOf(b) })), staffDiscounts).byDiscount;
  const gridItemCents = bag.reduce((n, l) => n + (l.discounts ?? []).reduce((m, d) => m + (gridCents[d.id] ?? 0), 0), 0);
  const gridOff: WaffleRow[] = !grid ? [] : [
    ...billDiscounts.filter((d) => (gridCents[d.id] ?? 0) > 0).map((d) => ({ label: `${d.reason || "Discount"}${d.kind === "percent" && !(d.reason || "").includes(`${d.value}%`) ? ` ${d.value}%` : ""}`, cents: gridCents[d.id]! })),
    ...(priced.couponDiscount > 0 ? [{ label: `${coupon?.title || "Discount code"}${coupon?.kind === "percent" && !(coupon.title || "").includes(`${coupon.value}%`) ? ` ${coupon.value}%` : ""}`, cents: priced.couponDiscount }] : []),
    ...(gridItemCents > 0 ? [{ label: "Total Item Discounts", cents: gridItemCents }] : []),
    ...promo.applied.filter((x) => x.savingCents > 0).map((x) => ({ label: x.name, cents: x.savingCents })),
    ...[...vouchers, ...(openedOrder?.vouchersRedeemed ?? [])].map((v) => ({ label: `Voucher ${v.code}`, cents: v.amountCents })),
    ...(priced.pointsDiscount > 0 ? [{ label: `Points (${priced.pointsUsed})`, cents: priced.pointsDiscount }] : []),
  ];
  // The W-Template's rows: what comes off before the service charge, and what is added after it. The figures are the till's own.
  const waffleOff: WaffleRow[] = !shell ? [] : [
    ...promo.applied.filter((x) => x.savingCents > 0).map((x) => ({ label: x.name, cents: x.savingCents })),
    ...(priced.discountCents > 0 ? [{ label: billDiscounts.length === 1 && !bag.some((l) => l.discounts?.length) ? billDiscounts[0]!.reason || "Discount" : "Discounts", cents: priced.discountCents }] : []),
    ...(priced.couponDiscount > 0 ? [{ label: coupon?.memberVoucher ? `Voucher · ${coupon.title}` : `Coupon${coupon ? ` ${coupon.code}` : ""}`, cents: priced.couponDiscount }] : []),
    ...[...vouchers, ...(openedOrder?.vouchersRedeemed ?? [])].map((v) => ({ label: `Voucher ${v.code}`, cents: v.amountCents })),
    ...(priced.pointsDiscount > 0 ? [{ label: `Points (${priced.pointsUsed})`, cents: priced.pointsDiscount }] : []),
  ];
  const waffleAdded: WaffleRow[] = !shell ? [] : [
    ...(priced.fee > 0 ? [{ label: "Service fee", cents: priced.fee }] : []),
    ...(priced.gst > 0 ? [{ label: config.pricing.taxName ?? "GST", cents: priced.gst }] : []),
    ...(priced.bcrs > 0 ? [{ label: "BCRS deposits", cents: priced.bcrs }] : []),
    ...(priced.rounding ? [{ label: "Rounding", cents: priced.rounding }] : []),
  ];
  return (
    <>
    {view !== "order" && header && <div className="proto protohead">{isValidElement(header) ? cloneElement(header as ReactElement<{ showOrder?: boolean }>, { showOrder: true }) : header}</div>}
    <div className={`till ${prefs.menuSide === "left" ? "menu-left" : ""}`} data-look={lookOf(prefs.look)} style={{ "--t-scale": TEXT_SCALE[prefs.textSize] } as React.CSSProperties}>
      {grid && flash && (gridPage || view !== "order") ? <div className="gt-flash" role="status">{flash}</div> : null}
      {grid && (gridPage === "credit" || gridPage === "scheduled") ? (() => {
        const open = (r: OrderRow) => { const o = orders.find((x) => x.orderId === r.id); if (!o) return; if (!r.active) return setGridPaid(o.orderId); setGridPage(null); if (o.orderId === orderId) return setView(o.split ? "checks" : "order"); parkCurrent(); resetOrder(); loadOrder(o); };
        return gridPage === "credit" ? <GridCredit online={online} shop={config.name} menu={gridMenu} rows={gridRows} onOpen={open} onHome={gridMenu.onHome} /> : <GridScheduled online={online} shop={config.name} menu={gridMenu} rows={gridRows} onOpen={open} onHome={gridMenu.onHome} />;
      })() : grid && gridPage === "pending" ? (
        <GridPending online={online} shop={config.name} menu={gridMenu} onHome={gridMenu.onHome} labelOf={(id) => { const o = orders.find((x) => x.orderId === id); return o ? orderLabel(o) : "Order"; }} />
      ) : grid && (gridPage === "stockhistory" || gridPage === "stocktaking" || gridPage === "stocktakinghistory") ? (
        <GridStockMore page={gridPage} online={online} shop={config.name} outletId={config.outletName} menu={gridMenu} onHome={gridMenu.onHome} onLeave={() => setGridPage("stock")} />
      ) : grid && gridPage === "settings" ? (
        <GridSettings online={online} shop={config.name} outlet={config.outletName} menu={gridMenu} onHome={gridMenu.onHome} />
      ) : grid && gridPage === "daily" ? (
        <GridDaily online={online} shop={config.name} menu={gridMenu} onHome={gridMenu.onHome} />
      ) : grid && gridPage === "settle" ? (
        <GridSettlement online={online} shop={config.name} menu={gridMenu} orders={orders} config={config} categoryOf={(id) => catalog.products.find((x) => x.id === id)?.category ?? ""} dayEnd={shiftSettings().dayEnd} onHome={gridMenu.onHome} onShift={gridMenu.onCash} onPrint={gridMenu.onReports}
          unpaid={orders.filter((o) => !o.voided && o.stage !== "cancelled" && !o.mergedInto && !o.refunds?.length && o.lines.length > 0).map((o) => ({ o, due: orderTotals(o, config).total - confirmedPaid(o) })).filter((x) => x.due > 0).map(({ o, due }) => ({ id: o.orderId, cents: due, label: `${orderLabel(o)} — ${o.channelName ?? (o.fulfilment === "dine_in" ? "Dine In" : "Takeaway")}${o.spot ? ` · ${o.spot}` : ""}` }))}
          onOpen={(id) => { const o = orders.find((x) => x.orderId === id); if (!o) return; setGridPage(null); if (o.orderId === orderId) return setView(o.split ? "checks" : "order"); parkCurrent(); resetOrder(); loadOrder(o); }} />
      ) : grid && gridPage === "cash" ? (
        <GridCash online={online} shop={config.name} menu={gridMenu} onHome={gridMenu.onHome} onDrawer={staff && online && !training ? () => void openDrawer() : undefined} onShift={gridMenu.onCash} />
      ) : grid && gridPage === "stock" ? (
        <GridStock online={online} shop={config.name} outletId={config.outletName} menu={gridMenu} items={tillMenu} canManage={hasPerm(staff, "device.manage")} onHome={gridMenu.onHome} />
      ) : grid && gridPage === "pre" ? (
        <GridPreSettlement online={online} shop={config.name} outlet={config.name} menu={gridMenu} orders={orders} config={config} categoryOf={(id) => catalog.products.find((x) => x.id === id)?.category ?? ""} onHome={gridMenu.onHome} onPrint={gridMenu.onReports} />
      ) : grid && gridPage === "fulfilled" ? (
        <GridFulfilled online={online} shop={config.name} menu={gridMenu} rows={gridFulfilled} onHome={gridMenu.onHome} />
      ) : grid && gridList ? (
        <GridOrders online={online} shop={config.name} menu={gridMenu} rows={gridRows} onHome={() => { setGridList(false); if (tableService) goTables(); else setView("tables"); }}
          onOpen={(r) => { const o = orders.find((x) => x.orderId === r.id); if (!o) return; if (!r.active) return setGridPaid(o.orderId); setGridList(false); if (o.orderId === orderId) return setView(o.split ? "checks" : "order"); parkCurrent(); resetOrder(); loadOrder(o); }} />
      ) : view === "tables" && grid ? (
        <GridHome online={online} shop={config.name} menu={gridMenu} onList={() => setGridList(true)} active={gridActive} onNew={() => setView("order")}
          onOpen={(id) => { const o = orders.find((x) => x.orderId === id); if (!o) return; if (o.orderId === orderId) return setView(o.split ? "checks" : "order"); parkCurrent(); resetOrder(); loadOrder(o); }}
          floor={tableService ? (
        <div className="t-fullview">
          <TableMap
            floor={floor} config={config} orders={orders} held={held} courses={floor.courses} canTransfer={tableService}
            onOpen={openTable} onNewTab={startTab}
            onTransfer={(o, to) => transferTable(o, to, staff?.name)}
            onMerge={(from, into) => mergeTables(from, into, staff?.name)}
            onUnmerge={async (into, fromId) => {
              const bad = unmergeProblem(into, fromId, orders, config);
              if (bad) return bad;
              const back = into.mergedFrom?.find((x) => x.orderId === fromId)?.spot ?? "the other table";
              // Reversible by a manager (kickoff specification C4.3): someone who may void items, or their code and PIN on this till.
              const approver = hasPerm(staff, "item.void") || hasPerm(staff, "order.refund") ? { id: staff!.code, name: staff!.name } : await askManager("item.void", "undo a table merge", `Undoing the merge of ${back} into ${into.spot ?? "this table"}`);
              if (!approver) return null;
              const e = await unmergeTables(into, fromId, orders, config, { byName: staff?.name, approvedBy: approver.id, approvedByName: approver.name });
              if (!e) notify(`Merge undone. ${back} is open again as it was.`);
              return e;
            }}
            onFire={async (o) => { if (await fireNextCourse(o, staff?.name)) notify("Course fired."); }}
            onBill={async (o) => { await askForBill(o, staff?.name); notify("Guest check requested."); }}
            onRelease={floor.payAtTable ? releaseBill : undefined}
            onBack={() => setView("order")}
            staffName={staff?.name} canArrange={maySetUp} onSaveFloor={saveFloor}
          />
        </div>
          ) : null}
        />
      ) : view === "tables" ? (
        <div className="t-fullview">
          <TableMap
            floor={floor} config={config} orders={orders} held={held} courses={floor.courses} canTransfer={tableService}
            onOpen={openTable} onNewTab={startTab}
            onTransfer={(o, to) => transferTable(o, to, staff?.name)}
            onMerge={(from, into) => mergeTables(from, into, staff?.name)}
            onUnmerge={async (into, fromId) => {
              const bad = unmergeProblem(into, fromId, orders, config);
              if (bad) return bad;
              const back = into.mergedFrom?.find((x) => x.orderId === fromId)?.spot ?? "the other table";
              // Reversible by a manager (kickoff specification C4.3): someone who may void items, or their code and PIN on this till.
              const approver = hasPerm(staff, "item.void") || hasPerm(staff, "order.refund") ? { id: staff!.code, name: staff!.name } : await askManager("item.void", "undo a table merge", `Undoing the merge of ${back} into ${into.spot ?? "this table"}`);
              if (!approver) return null;
              const e = await unmergeTables(into, fromId, orders, config, { byName: staff?.name, approvedBy: approver.id, approvedByName: approver.name });
              if (!e) notify(`Merge undone. ${back} is open again as it was.`);
              return e;
            }}
            onFire={async (o) => { if (await fireNextCourse(o, staff?.name)) notify("Course fired."); }}
            onBill={async (o) => { await askForBill(o, staff?.name); notify("Guest check requested."); }}
            onRelease={floor.payAtTable ? releaseBill : undefined}
            onBack={() => setView("order")}
            staffName={staff?.name} canArrange={maySetUp} onSaveFloor={saveFloor}
          />
        </div>
      ) : view === "checks" && linked?.split ? (
        <div className="t-fullview">
          <ChecksBoard
            order={linked} canAdd={paidSoFar <= 0}
            onPay={(id) => { setPayCheckId(id); setPayView(true); setView("order"); }}
            onPrint={(id) => void (id ? printGuestCheck(id) : printAllChecks())}
            onRefund={() => setRefundOpen(true)} onClear={() => void clearSplit()} onAdd={() => setSplitOpen(true)}
            onClose={() => setView("order")} onHold={() => { setView("tables"); resetOrder(); }}
          />
        </div>
      ) : null}
      {view === "order" && shell && !(grid && gridPage) && (
        <TillShell look={lookOf(prefs.look)}
          dineIn={dineIn} channelName={channel.name} pax={pax} onPax={() => setDialog("guests")} onHome={() => (tableService ? goTables() : setView("tables"))}
          onDining={() => (orderId ? notify("This order was already sent. The order type can no longer change.") : setDialog("dining"))}
          onQty={(k, d) => change(k, d)} orderNo={linked?.queueNumber ? String(linked.queueNumber) + (payCheckId && linked.split ? ` - ${linked.split.checks.find((c) => c.id === payCheckId)?.no ?? ""}` : "") : undefined}
          onRemove={(k) => { if (splitLocked()) return notify(SPLIT_LOCKED); if (bag.find((l) => l.key === k)?.sent) return void voidSent(k); setBag((cur) => cur.filter((l) => l.key !== k)); }}
          kitchen={linked ? Object.fromEntries(linked.lines.filter((l) => l.readyAt).map((l) => [l.lineId, l.servedAt ? "served" as const : "ready" as const])) : undefined}
          onServe={canServe(orderId) ? () => setGridServe(orderId!) : undefined}
          onOptions={(k, sel) => { const l = bag.find((b) => b.key === k); return l ? gridOptions(l, sel) ?? undefined : undefined; }}
          onList={() => setGridList(true)} onReports={gridMenu.onReports} onFulfilled={gridMenu.onFulfilled} onPre={gridMenu.onPre} onStock={gridMenu.onStock} onBalance={gridMenu.onBalance} onSettle={gridMenu.onSettle} onDaily={gridMenu.onDaily} onSettings={gridMenu.onSettings} onPage={gridMenu.onPage} urgent={urgentNow} onUrgent={staff && !retail ? toggleUrgent : undefined} canHold={tableService} onLinePatch={(k, x) => setBag((cur) => cur.map((l) => (l.key === k ? { ...l, ...("hold" in x ? { hold: x.hold || undefined } : {}), ...("note" in x ? { note: x.note || undefined } : {}) } : l)))}
          disc={gridDisc} onDisc={(b, i, acc) => void gridApply(b, i, acc)} onAccount={() => askManager("discount.approve", "discount", "This discount")} discCents={gridCents} onCode={() => setDialog("coupon")}
          onSplit={!payCheckId && floor.splitBill && bag.length > 0 && !linked?.split ? () => (grid ? setGridSplit("ask") : setSplitOpen(true)) : undefined}
          config={config} menu={tillMenu} bag={bag} shop={config.name} online={online} staff={staff?.name ?? ""} flash={flash}
          channels={channels.map((c) => ({ id: c.id, name: c.name }))} channelId={channelId}
          onChannel={(id) => (id === channelId ? undefined : orderId ? notify("This order was already sent. The order type can no longer change.") : changeOrderChannel(id))}
          onAdd={(m) => (m.off ? notify(`${m.name} is switched off here.`) : m.soldOut ? notify("Sold out") : add(m))}
          onLine={(k) => { if (splitLocked()) return notify(SPLIT_LOCKED); const l = bag.find((b) => b.key === k); if (waffle && l && waffleEditable(l)) return setWaffleLine(k); setLineKey(k); setDialog("line"); }}
          onDiscount={() => (staff && bag.length ? setSheet({ scope: "bill" }) : notify(staff ? "Add an item first." : "Sign in to give a discount."))}
          onCustomer={() => setDialog("customer")}
          customer={customerId ? (memberInfo ? memberInfo.member.name?.split(" ")[0] || `···· ${(memberInfo.member.phone ?? "").slice(-4)}` : `···· ${customerId.slice(-4)}`) : null}
          subtotal={priced.subtotal} off={grid ? gridOff : waffleOff} added={waffleAdded} service={priced.service > 0 || (dineIn && channel.serviceCharge !== false && config.pricing.serviceOn !== false && config.pricing.serviceRate > 0) ? priced.service : null}
          total={priced.total} due={payView && payCheckId && checkDue ? checkDue.exactDueCents : payView ? dueLeft : due} taken={preTenders.map((v) => ({ label: v.tenderName, cents: v.amountCents }))} onVoucher={(t, c) => takeVoucher(t, c)} onPart={payCheckId ? undefined : (t, c) => takePart(t, c)}
          spot={spot} onSpot={setSpot} note={orderNote} onNote={setOrderNote}
          held={held.length} heldOld={held.filter((h) => heldSince(h.savedAt)).length} onOpenItem={staff && !linked?.split ? () => setDialog("extra") : undefined} onManage={staff ? (m) => setManaging(m) : undefined} onRegister={staff ? () => setDialog("shift") : undefined} onPark={() => { if (!bag.length) return notify("Order is empty"); holdCurrent(); if (!orderId) setSpot(""); }} onRetrieve={() => setDialog("held")}
          onVoid={() => (!bag.length ? notify("Order is empty") : !grid ? cancelOrder() : splitLocked() ? notify(SPLIT_LOCKED) : orderId && linked?.payments.some((x) => x.confirmed) ? setGridRefund(orderId) : setGridVoid(true))}
          onClear={cancelOrder}
          onPrintBill={grid ? () => (linked && !bag.some((l) => !l.sent) ? void printGuestCheck() : notify("Send the order first, then print the bill.")) : undefined}
          onMerge={grid && !payCheckId && !prepay ? () => (!linked || bag.some((l) => !l.sent) ? notify("Send this order first, then combine another order into it.") : setGridMerge(true)) : undefined}
          onSend={prepay ? undefined : () => (bag.some((l) => !l.sent) ? void sendOrder() : notify(bag.length ? "Already sent to the kitchen." : "Order is empty"))}
          onShift={mustOpenShift ? () => setDialog("shift") : undefined}
          onCharge={() => { if (linked?.split) setView("checks"); else setPayView(true); }}
          pay={payPanel ? (t) => payPanelFor(t) : null} tenders={tenders} busy={paying || qrBusy} cashStep={config.pricing.tenderRounding?.cash ?? 0} onCash={(c) => void payDone("cash", c)} onQr={payCheckId ? undefined : () => void payDone("qr", dueLeft)} onTerminal={(t) => void payDone(t, payCheckId ? checkDue?.exactDueCents ?? 0 : dueLeft)} onPayBack={() => { setPayView(false); if (payCheckId) { setPayCheckId(null); setView("checks"); } }}
        />
      )}
      {view === "order" && !shell && (
      <div className="proto">
      <div className={`app ${prefs.menuSide === "left" ? "menu-left" : ""}`}>
      {header}
      <main className="workspace">
      <TicketPanel
        kitchen={linked ? Object.fromEntries(linked.lines.filter((l) => l.readyAt).map((l) => [l.lineId, l.servedAt ? "served" as const : "ready" as const])) : undefined}
        lineRemove={till.lineRemove}
        onHoldLine={channels.length > 1 && !linked?.split ? cycleLineChannel : undefined}
        channelName={channel.name} hideDining={retail} title={linked ? (linked.queueNumber ? `Order ${linked.queueNumber}` : linked.spot ?? "Order") : nextQueue ? `Order ${nextQueue}` : "New order"} open={sheetOpen} onCloseSheet={() => setSheetOpen(false)}
        subline={[dineIn ? spot : "", staff?.name ?? ""].filter(Boolean).join(" · ")}
        shiftChip={chips} bag={bag} flash={flash}
        onDining={() => (orderId ? notify("This order was already sent. The dining option can no longer change.") : setDialog("dining"))} onNew={newOrder}
        onQty={(k, d) => change(k, d)} onEdit={(k) => { if (splitLocked()) return notify(SPLIT_LOCKED); setLineKey(k); setDialog("line"); }} onRemove={(k) => { if (splitLocked()) return notify(SPLIT_LOCKED); if (bag.find((l) => l.key === k)?.sent) return void voidSent(k); setBag((cur) => cur.filter((l) => l.key !== k)); }}
        totals={totals} strip={strip}
        extra={<>
          {linked?.split && (() => { const stillDue = linked.split.checks.reduce((n, c) => n + (checkStanding(linked, c.id)?.dueCents ?? 0), 0); return (
            <div className="splitbanner" role="status">Split into {linked.split.checks.length} checks · {({ even: "Evenly", manual: "Manually", item: "By Item", seat: "By Seat" } as Record<string, string>)[linked.split.method] ?? linked.split.method} · {formatMoney(stillDue)} still due <button onClick={() => { setPayView(false); setView("checks"); }}>View checks</button></div>
          ); })()}
          {orderNote ? <p className="ordernote"><b>Order note:</b> {orderNote}</p> : null}
        </>}
      />
        {payView && bag.length ? (
          payPanel
        ) : (
          <TillMenu
            editing={staff ? { layout: prefs.layout ?? till.layout, hasOwn: !!prefs.layout, canEditShop: maySetUp, startRequest: editLayoutAt, onSaveMine: (l) => setLayout(l), onResetMine: () => setLayout(null), onSaveShop: (l) => saveTill({ layout: l }), onManageItem: (m: MenuEntry) => setManaging(m) } : undefined}
            onFn={(id) => { if (!bag.length) return notify("The order is empty."); if (id === "cancel") cancelOrder(); else if (id === "hold") holdCurrent(); else if (prepay) notify("This shop is paid up front: use Pay."); else void sendOrder(); }}
            menu={tillMenu} qtyOf={qtyOf} onAdd={(m) => (m.off ? notify(`${m.name} is switched off here.`) : m.soldOut ? undefined : add(m))} onDiscount={() => (staff && bag.length ? setSheet({ scope: "bill" }) : notify(staff ? "Add an item first." : "Sign in to give a discount."))} />
        )}
      </main>
      <button className="mobilebar" onClick={() => setSheetOpen(true)}><span>View order · {itemCount} item{itemCount === 1 ? "" : "s"}</span><strong>{formatMoney(priced.total)} ↑</strong></button>
      </div>
      </div>
      )}

      {dropAsk && (() => { const h = held.find((x) => x.id === dropAsk); return h ? <CancelOrderDialog held items={(h.orderId ? h.bag.filter((l) => !l.sent) : h.bag).reduce((n, l) => n + l.qty, 0)} sent={!!h.orderId} onConfirm={(r, n) => void dropHeld(h.id, r, n)} onClose={() => setDropAsk(null)} /> : null; })()}
      {cancelAsk && waffle && <WaffleVoid items={(orderId ? bag.filter((l) => !l.sent) : bag).reduce((n, l) => n + l.qty, 0)} totalCents={priced.total} sent={!!orderId} needManager={!orderId && !hasPerm(staff, "order.cancel") && !hasPerm(staff, "order.refund")} onConfirm={(r, n, a) => void doCancelOrder(r, n, a)} onClose={() => setCancelAsk(false)} />}
      {cancelAsk && !waffle && <CancelOrderDialog items={(orderId ? bag.filter((l) => !l.sent) : bag).reduce((n, l) => n + l.qty, 0)} sent={!!orderId} onConfirm={(r, n) => void doCancelOrder(r, n)} onClose={() => setCancelAsk(false)} />}
      {dialog === "dining" && <DiningDialog channels={channels.map((c) => ({ id: c.id, name: c.name }))} current={channelId} onPick={(id) => changeOrderChannel(id)} onClose={() => setDialog(null)} />}
      {dialog === "guests" && !grid && <GuestsDialog current={pax} onSave={(n) => { setPax(n); if (linked && n !== linked.pax) void record(linked.orderId, { type: "GuestsChanged", pax: n, ...(staff ? { byName: staff.name } : {}) }); }} onClose={() => setDialog(null)} />}
      {dialog === "guests" && grid && <div className="gt gt-solo"><GridPax current={pax} onSave={(n) => { setPax(n); if (linked && n !== linked.pax) void record(linked.orderId, { type: "GuestsChanged", pax: n, ...(staff ? { byName: staff.name } : {}) }); }} onClose={() => setDialog(null)} /></div>}
      {dialog === "qty" && <QuantityDialog current={pendingQty} onSave={setPendingQty} onClose={() => setDialog(null)} />}
      {dialog === "held" && waffle && <WaffleRetrieve held={held} total={heldTotal} channelName={(id) => channels.find((c) => c.id === id)?.name ?? ""} onRetrieve={recall} onClose={() => setDialog(null)} />}
      {dialog === "held" && !waffle && <HeldDialog held={held} onRecall={recall} onDrop={(id) => { setDialog(null); setDropAsk(id); }} onClose={() => setDialog(null)} formatTotal={heldTotal} />}
      {dialog === "customer" && waffle && !customerId && !memberByName && <WaffleMember country={config.pricing.country} onFound={(id) => setCustomerId(id)} onOther={() => setMemberByName(true)} onClose={() => setDialog(null)} />}
      {dialog === "customer" && waffle && !!customerId && !!memberInfo && <WaffleMemberCard info={memberInfo} reward={coupon?.memberVoucher?.id ?? null} rewardBlocked={!bag.length ? "Add items first, then redeem a voucher." : linked?.coupon || (coupon && !coupon.memberVoucher) ? "This order already has a coupon." : linked?.split ? "A split bill cannot take a voucher." : null} onReward={(v) => setCoupon(v ? memberVoucherCoupon(v) : null)} usePoints={usePoints} pointsWorthCents={usePoints ? priced.pointsDiscount : priceOrder({ ...priceInput, points: memberInfo?.rewards.pointsEnabled ? { balance: memberInfo.member.points, requested: null } : null }).pointsDiscount} onUsePoints={setUsePoints} onRemove={() => { setCustomerId(""); setUsePoints(false); }} onClose={() => setDialog(null)} />}
      {dialog === "customer" && !(waffle && !customerId && !memberByName) && !(waffle && !!customerId && !!memberInfo) && <CustomerDialog reward={coupon?.memberVoucher?.id ?? null} rewardBlocked={!bag.length ? "Add items first, then redeem a voucher." : linked?.coupon || (coupon && !coupon.memberVoucher) ? "This order already has a coupon." : linked?.split ? "A split bill cannot take a voucher." : null} onReward={(v) => setCoupon(v ? memberVoucherCoupon(v) : null)} current={customerId} info={memberInfo} usePoints={usePoints} pointsWorthCents={usePoints ? priced.pointsDiscount : priceOrder({ ...priceInput, points: memberInfo?.rewards.pointsEnabled ? { balance: memberInfo.member.points, requested: null } : null }).pointsDiscount} onUsePoints={setUsePoints} onSave={(id) => { setCustomerId(id); setUsePoints(false); }} onClose={() => setDialog(null)} />}
      {dialog === "extra" && <ExtraItemDialog onClose={() => setDialog(null)} onAdd={(name, cents, qty) => void addOpenItem(name, cents, qty)} />}
      {managing && <ManageItem readOnly={!hasPerm(staff, "catalog.manage")} item={managing} catalog={catalog} outletId={config.outletName} channels={channels.map((c) => ({ id: c.id, name: c.name }))} onClose={() => setManaging(null)} />}
      {dialog === "coupon" && <CouponDialog grid={grid} vouchers={vouchers} onVoucher={(v) => setVouchers((cur) => (cur.some((x) => x.code === v.code) ? cur : [...cur, v]))} current={coupon} subtotalCents={priced.subtotal - priced.promoDiscount} memberId={isMember ? memberInfo!.member.id : null} onSet={setCoupon} onClose={() => setDialog(null)} />}
      {dialog === "barcode" && <BarcodeDialog find={addByBarcode} onClose={() => setDialog(null)} />}
      {codeChoice && <BarcodeChoiceDialog code={codeChoice.code} onClose={() => setCodeChoice(null)}
        choices={codeChoice.matches.map((f, i) => { const r = resolveOptions(f.item.options, f.variant ?? []); const words = variantWords(f); return { key: `${f.item.id}:${i}`, name: words ? `${f.item.name} (${words})` : f.item.name, detail: f.item.byWeight ? `${formatMoney(f.item.priceCents)} per kg` : f.item.openPrice ? "Price at the till" : formatMoney(f.item.priceCents + (f.variant && r.ok ? r.extraCents : 0)), category: f.item.category, soldOut: !!f.item.soldOut }; })}
        onPick={(key) => { const f = codeChoice.matches.find((m, i) => `${m.item.id}:${i}` === key); setCodeChoice(null); if (f) { const said = addFound(f); if (said) notify(said); } }} />}
      {dialog === "slips" && <DeliverySlipDialog menu={menuFor(catalog, { outletId: config.outletName, channelId: slipChannel(null).id })} busyOrder={bag.length || orderId ? "Finish or hold the order on the ticket first: a slip starts a new order." : ""} onLoad={loadSlip} onClose={() => setDialog(null)} />}
      {dialog === "invoice" && <InvoiceDialog title={`Invoice · ${linked?.queueNumber ? `Order ${linked.queueNumber}` : spot && channel.kind === "dine_in" ? spot : "New order"}`} lines={invoiceLines()} onClose={() => setDialog(null)} />}
      {dialog === "giftcards" && <GiftCardDialog canSwitch={hasPerm(staff, "wallet.refund")} onClose={() => setDialog(null)} />}
      {dialog === "handover" && <HandoverDialog find={findForHandover} onHandOver={handOver} onClose={() => setDialog(null)} />}
      {meal && (
        <ProtoModal title="Make it a meal?" onClose={() => setMeal(null)}>
          <p className="muted">{meal.item.name} is part of {meal.offers.length === 1 ? "a set meal" : "these set meals"}. The customer can have the meal, or just the {meal.item.name}.</p>
          <div className="actions" style={{ flexDirection: "column", alignItems: "stretch", gap: 8 }}>
            {meal.offers.map((o) => (
              <button key={o.combo.id} className="primary" onClick={() => { setPickStart(o.selection); setPicking(o.combo); setMeal(null); }}>
                {o.combo.name} · {o.extraCents >= 0 ? `+${formatMoney(o.extraCents)}` : formatMoney(o.combo.priceCents)}
              </button>
            ))}
            <button id="noMeal" onClick={() => { const it = meal.item; setMeal(null); addAsItIs(it); }}>No meal, just the {meal.item.name}</button>
          </div>
        </ProtoModal>
      )}
      {pricing && <OpenPriceDialog item={pricing} onSave={(c, n) => void addOpenPrice(pricing, c, n)} onClose={() => setPricing(null)} />}
      {weighing && <WeighDialog item={weighing} perKgCents={unitOf(weighing, 0).unitCents} onWeighed={(g, manual) => { addWeighed(weighing, g, manual); setWeighing(null); }} onClose={() => setWeighing(null)} />}
      {dialog === "tax" && <TaxDialog name={config.pricing.taxName ?? "GST"} current={taxOff} onSet={(t) => setTaxOff(t && taxApprover ? { ...t, approver: taxApprover } : t)} onClose={() => setDialog(null)} />}
      {dialog === "fee" && <FeeDialog fees={fees} subtotalCents={unfeed.subtotal - unfeed.couponDiscount - unfeed.discountCents} onAdd={(kind, value, label) => setFees((cur) => [...cur, { id: newId(), kind, value, label }])} onRemove={(id) => setFees((cur) => cur.filter((f) => f.id !== id))} onClose={() => setDialog(null)} />}
      {dialog === "shift" && <DrawerDialog parked={held.map((h) => ({ id: h.id, savedAt: h.savedAt, totalCents: heldTotal(h), items: h.bag.reduce((n, l) => n + l.qty, 0), orderType: channels.find((c) => c.id === h.channelId)?.name ?? "", table: h.spot }))} onRetrieve={(id) => { setDialog(null); recall(id); }} onClose={() => setDialog(null)} />}
      {dialog === "reports" && <ReportsDialog orders={orders} config={config} categoryOf={(id) => catalog.products.find((x) => x.id === id)?.category ?? ""} manager={hasPerm(staff, "audit.read")} onShift={() => setDialog("shift")} onClose={() => setDialog(null)} />}
      {dialog === "table" && (
        <ProtoModal title="Table" onClose={() => setDialog(null)}>
          {tableNames(floor).map((t) => { const i = tableInfo(t, orders, held, config, floor, Date.now()); return <button key={t} className={`guestrow ${spot === t ? "selected" : ""}`} disabled={i.state !== "available" && spot !== t} onClick={() => (linked ? void changeTable(t) : (setSpot(t), setDialog(null)))}>{spot === t ? "◉" : "○"} {t}{i.state !== "available" && spot !== t ? " · in use" : ""}</button>; })}
        </ProtoModal>
      )}
      {dialog === "line" && line && (() => {
        const patch = (fn: (x: BagLine) => BagLine) => setBag((cur) => cur.map((x) => (x.key === line.key ? fn(x) : x)));
        const desc = (catalog.products.find((x) => x.id === line.item.id)?.description ?? "").trim();
        return (
        <ProtoModal title={line.item.name} onClose={() => setDialog(null)}>
          {desc && <p className="muted">{desc}</p>}
          {line.options.length > 0 && (
            <>
              <h3>Modifiers</h3>
              <div aria-label="Modifiers">
                {line.options.map((o, i) => <div className="row" key={i}><span>{optionLines([o])[0]}</span><span>{o.priceCents * ((o.qty || 1) - (o.freeQty ?? 0)) > 0 ? `+${formatMoney(o.priceCents * ((o.qty || 1) - (o.freeQty ?? 0)))}` : ""}</span></div>)}
              </div>
            </>
          )}
          {line.sent && <p className="muted">Already sent to the kitchen. It can be discounted; to take it off, a manager voids it from Orders.</p>}
          {!line.sent && (
            <div className="row"><span>Quantity</span><div className="stepper"><button aria-label="Fewer" disabled={line.qty <= 1} onClick={() => change(line.key, -1)}>−</button><strong>{line.qty}</strong><button aria-label="More" onClick={() => change(line.key, 1)}>+</button></div></div>
          )}
          {(() => {
            // Take-away: the customer brings their own container for some or all units. An instruction only: no price, no stock. Never on delivery.
            // A set whose parts have containers gets one row for each, so the count is kept under the item it belongs to.
            const slots = packsOf(line).filter((s) => !s.pack.fixed);
            if (!slots.length) return null;
            const paid = !!linked && linked.payments.length > 0;
            const set = (part: string | undefined, max: number, n: number) => {
              const units = Math.max(0, Math.min(max, n));
              const put = (x: BagLine): BagLine => (part ? { ...x, ownParts: { ...x.ownParts, [part]: units } } : { ...x, own: units || undefined });
              if (line.sent) { if (!linked || paid) return; void record(linked.orderId, { type: "OwnContainersSet", lineId: line.sent.lineId, units, ...(part ? { part } : {}), ...(staff ? { byName: staff.name } : {}) }).then(() => patch(put)); }
              else patch(put);
            };
            return (
              <>
                {slots.map(({ item, qty, pack }) => {
                  const own = ownUnits({ qty, pack }), of = item ? ` for ${item}` : "";
                  return (
                    <div className="row" key={pack.part ?? ""}><span>Bring your own container{item ? ` · ${item}` : ""}<br /><small className="muted">{pack.name}{pack.unitCents > 0 ? ` · ${formatMoney(pack.unitCents * pack.per)} each` : ""}{qty - own > 0 ? ` · shop packs ${qty - own}` : " · no container charged"}</small></span><div className="stepper"><button aria-label={`Fewer own containers${of}`} disabled={own <= 0 || (!!line.sent && paid)} onClick={() => set(pack.part, qty, own - 1)}>−</button><strong>{own}</strong><button aria-label={`More own containers${of}`} disabled={own >= qty || (!!line.sent && paid)} onClick={() => set(pack.part, qty, own + 1)}>+</button></div></div>
                  );
                })}
                {line.sent && paid && <p className="muted">Paid already: to change the containers, refund and ring the order again.</p>}
              </>
            );
          })()}
          {!line.sent && channels.length > 1 && (
            <>
              <h3>Item channel</h3>
              <div className="choices">
                {channels.map((c) => {
                  const sold = menuFor(catalog, { outletId: config.outletName, channelId: c.id }).some((x) => x.id === line.item.id);
                  return <button key={c.id} className={(line.channelId ?? channelId) === c.id ? "selected" : ""} disabled={!sold} title={sold ? undefined : `Not sold in ${c.name}`} onClick={() => setLineChannel(line, c.id)}>{c.name}</button>;
                })}
              </div>
            </>
          )}
          {!line.sent && dineIn && floor.courses && (
            <>
              <h3>Course</h3>
              <div className="choices">{[0, 1, 2, 3].map((c) => <button key={c} className={(line.course ?? 0) === c ? "selected" : ""} onClick={() => patch((x) => ({ ...x, course: c || undefined }))}>{c ? COURSE_NAMES[c] : "None"}</button>)}</div>
            </>
          )}
          {!line.sent && dineIn && (
            <>
              <h3>Seat</h3>
              <div className="choices">{[1, 2, 3, 4, 5, 6].map((c) => <button key={c} className={(line.seat ?? 1) === c ? "selected" : ""} onClick={() => patch((x) => ({ ...x, seat: c === 1 ? undefined : c }))}>Seat {c}</button>)}</div>
              <h3>Kitchen status</h3>
              <div className="choices">
                <button className={!line.hold ? "selected" : ""} onClick={() => patch((x) => ({ ...x, hold: undefined }))}>Fire</button>
                <button className={line.hold ? "selected" : ""} onClick={() => patch((x) => ({ ...x, hold: true }))}>Hold</button>
              </div>
            </>
          )}
          {line.sent && line.hold && linked && (
            <div className="choices" style={{ marginTop: ".8em" }}><button onClick={() => void record(linked.orderId, { type: "LineFired", lineId: line.sent!.lineId, ...(staff ? { byName: staff.name } : {}) }).then(() => { patch((x) => ({ ...x, hold: undefined })); notify(`${line.item.name} sent to the kitchen.`); setDialog(null); })}>Fire this item to the kitchen now</button></div>
          )}
          <div className="settingsgroup" style={{ marginTop: ".8em" }}>
            {!line.sent && (line.item.options?.length || line.build) ? <button onClick={() => { setDialog(null); setEditing(line); }}>Edit modifiers</button> : null}
            {!line.sent && <button onClick={() => { setDialog(null); setNoteFor({ scope: "line", key: line.key }); }}>{line.note ? "Edit note" : "Add a note for the kitchen"}</button>}
            {staff && <button onClick={() => { setDialog(null); setSheet({ scope: "line", key: line.key }); }}>Discount or change the price</button>}
            {line.discounts?.map((d) => <button key={d.id} onClick={() => patch((x) => ({ ...x, discounts: (x.discounts ?? []).filter((y) => y.id !== d.id) }))}>Remove discount · {d.kind === "percent" ? `${d.value}%` : formatMoney(d.value)} ({d.reason})</button>)}
            {line.override && !line.item.openPrice && !line.extra && <button onClick={() => patch((x) => ({ ...x, override: undefined }))}>Undo the price change</button>}
          </div>
          <div className="actions">
            {!line.sent && <button className="danger" onClick={() => { setBag((cur) => cur.filter((x) => x.key !== line.key)); setDialog(null); }}>Remove item</button>}
            <button className="primary" onClick={() => setDialog(null)}>Done · {formatMoney(effUnit(line) * line.qty)}</button>
          </div>
        </ProtoModal>
        );
      })()}
      {dialog === "tabs" && !prepay && (
        <ProtoModal title="Open tabs" wide onClose={() => setDialog(null)}>
        <section className="tabs">
          <h3>Open tabs</h3>
          {openTabs.map((o) => {
            const t = orderTotals(o, config);
            return (
              <div className="tab" key={o.orderId}>
                <div>
                  <b>{o.spot ?? o.channelName ?? (o.fulfilment === "takeaway" ? "Take away" : "Delivery")}</b>
                  <span className="muted"> · {o.queueNumber ?? "—"} · {o.lines.reduce((n, l) => n + l.qty, 0)} items</span>
                </div>
                <div className="tabr">
                  <span>{formatMoney(t.total - confirmedPaid(o))}</span>
                  <button
                    className="primary sm"
                    onClick={() =>
                      void record(o.orderId, { type: "PaymentRecorded", paymentId: newId(), method: "cash", amountCents: t.total - confirmedPaid(o), confirmed: true })
                    }
                  >
                    Settle cash
                  </button>
                  <button
                    className="secondary sm"
                    disabled={!!creditBlocked || paying}
                    title={creditBlocked}
                    onClick={() => void settleTabWithCredit(o, t.total - confirmedPaid(o))}
                  >
                    Use credit
                  </button>
                  <button className="secondary sm" onClick={() => setSplit(split?.orderId === o.orderId ? null : { orderId: o.orderId, n: 2, custom: "" })}>
                    Split
                  </button>
                </div>
                {split?.orderId === o.orderId && (() => {
                  const remaining = t.total - confirmedPaid(o);
                  const shares = splitEqual(remaining, Array.from({ length: split.n }, (_, i) => `p${i}`), "p0");
                  const next = shares.p0 ?? 0; // the first share carries any extra cents
                  const custom = Math.round(parseFloat(split.custom || "0") * 100);
                  return (
                    <div className="split">
                      <div className="split-row">
                        <span>People still to pay</span>
                        <span className="step">
                          <button aria-label="Fewer people" onClick={() => setSplit({ ...split, n: Math.max(1, split.n - 1) })}>−</button>
                          <b>{split.n}</b>
                          <button aria-label="More people" onClick={() => setSplit({ ...split, n: Math.min(10, split.n + 1) })}>+</button>
                        </span>
                      </div>
                      <div className="split-row">
                        <span>Next share <b>{formatMoney(next)}</b> <small className="muted">of {formatMoney(remaining)} left</small></span>
                        <span>
                          <button className="primary sm" onClick={() => void payShare(o, next, "cash")}>Cash</button>{" "}
                          <button className="secondary sm" disabled={!!creditBlocked || paying} title={creditBlocked} onClick={() => void payShare(o, next, "credit")}>Credit</button>
                        </span>
                      </div>
                      <div className="split-row">
                        <span>Or an amount <input className="split-amt" inputMode="decimal" placeholder="0.00" value={split.custom} onChange={(e) => setSplit({ ...split, custom: e.target.value })} /></span>
                        <span>
                          <button className="primary sm" disabled={!(custom > 0 && custom <= remaining)} onClick={() => void payShare(o, custom, "cash")}>Cash</button>{" "}
                          <button className="secondary sm" disabled={!(custom > 0 && custom <= remaining) || !!creditBlocked || paying} onClick={() => void payShare(o, custom, "credit")}>Credit</button>
                        </span>
                      </div>
                    </div>
                  );
                })()}
              </div>
            );
          })}
        </section>
        </ProtoModal>
      )}
      {splitOpen && (
        <SplitDialog
          totalCents={linked ? orderTotals(linked, config).total : priced.total}
          lines={(linked && !bag.some((l) => !l.sent) ? linked.lines.filter((l) => l.qty > 0).map((l) => ({ lineId: l.lineId, name: l.name, qty: l.qty, unitCents: l.unitCents, seat: l.seat, packs: packCents(l) })) : bag.map((l) => ({ lineId: l.sent?.lineId ?? l.key, name: l.item.name, qty: l.qty, unitCents: effUnit(l), seat: l.seat, packs: packCents({ qty: l.qty, pack: packOf(l), options: optionsOf(l) }) }))).map(({ packs, ...l }) => ({ ...l, netCents: l.qty * l.unitCents + packs - (promoByLine.get(l.lineId) ?? 0) }))}
          keep={config.pricing.splitSharePromo ? [] : promoSets}
          guests={pax}
          start={grid && gridSplit && gridSplit !== "ask" ? gridSplit : undefined}
          onCreate={(m, plan) => { setGridSplit(null); void createSplit(m, plan); }} onClose={() => { setSplitOpen(false); setGridSplit(null); }}
        />
      )}
      {clearAsk && (
        <div className="proto protohead">
          <ProtoDialog title="Clear Split Bills" onClose={() => setClearAsk(false)}>
            {paidSoFar > 0 ? (
              <>
                <p>Payments of <strong>{formatMoney(checkPaymentsLeft().reduce((n, x) => n + x.left, 0))}</strong> have already been taken on these checks. Clearing the split refunds them and puts everything back on one bill.</p>
                {!hasPerm(staff, "order.refund") && (
                  <>
                    <label className="field">Manager code<input type="text" autoComplete="off" aria-label="Manager code" value={clearCode} onChange={(e) => setClearCode(e.target.value)} /></label>
                    <label className="field">Manager PIN<input type="password" inputMode="numeric" autoComplete="off" maxLength={8} aria-label="Manager PIN" value={clearPin} onChange={(e) => setClearPin(e.target.value)} /></label>
                  </>
                )}
                <div className="error" role="alert">{clearMsg}</div>
                <div className="actions"><button onClick={() => setClearAsk(false)}>Keep split</button><button className="primary" disabled={clearBusy || (!hasPerm(staff, "order.refund") && (!clearCode.trim() || !clearPin))} onClick={() => void refundAndClear()}>Refund &amp; clear split</button></div>
              </>
            ) : (
              <>
                <p>Put everything back on one bill? No payments have been taken yet.</p>
                <div className="actions"><button onClick={() => setClearAsk(false)}>Keep split</button><button className="primary" onClick={() => void doClearSplit()}>Clear split</button></div>
              </>
            )}
          </ProtoDialog>
        </div>
      )}
      {refundOpen && linked && <ProtoModal title="Return or Void" wide onClose={() => setRefundOpen(false)}><p className="muted">A return voids the whole bill and rings the kept items up again, so the customer settles only the difference. A full refund is a void.</p><div className="setours refundbody"><RefundPanel order={linked} config={config} onDone={() => setRefundOpen(false)} startOpen /></div><div className="actions"><button onClick={() => setRefundOpen(false)}>Done</button></div></ProtoModal>}
      {grid && gridPaid && !done && (() => { const o = orders.find((x) => x.orderId === gridPaid); return o ? <DoneDialog grid={{ paid: statusOf(o, config) === "paid" ? "PAID" : statusOf(o, config).toUpperCase(), onRefund: staff ? () => setGridRefund(o.orderId) : undefined, onServe: canServe(o.orderId) ? () => setGridServe(o.orderId) : undefined }} orderId={o.orderId} queue={o.queueNumber} changeCents={0} totalCents={orderTotals(o, config).total} onClose={() => setGridPaid(null)} /> : null; })()}
      {grid && gridServe && (() => { const o = orders.find((x) => x.orderId === gridServe); if (!o) return null; const k = kitchenLines(o); const row = (l: OrderLine, served: boolean) => ({ id: l.lineId, name: l.name, qty: l.qty, opts: (l.options ?? []).map((x) => x.name).join(", "), served });
        return <GridServing title={`${o.spot ? `Table ${o.spot.replace(/^table\s+/i, "")}  ` : ""}${orderLabel(o)}  ${new Date(o.openedAt).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}`} lines={[...k.toMake.map((l) => row(l, false)), ...k.ready.map((l) => row(l, false)), ...k.served.map((l) => row(l, true))]} onServe={(ids) => void serveLines(o, ids)} onClose={() => setGridServe(null)} />; })()}
      {grid && gridVoid && bag.length > 0 && <div className="gt gt-solo"><GridVoid
        title={`${linked?.queueNumber ? `Order ${linked.queueNumber}` : "Order Not Sent"}${dineIn && spot ? ` at ${spot}` : ""}`}
        lines={bag.map((l) => ({ key: l.key, name: l.item.name, qty: l.qty, cents: effUnit(l) * l.qty, sent: !!l.sent }))}
        reasons={cancelReasons(cachedPolicy().cancelReasons)}
        onWhole={orderId && bag.some((l) => l.sent) ? () => { setBag((cur) => cur.filter((l) => l.sent)); setGridRefund(orderId); } : undefined}
        onDone={(keys, reason) => void gridVoidDone(keys, reason)} onClose={() => setGridVoid(false)} /></div>}
      {grid && gridSplit === "ask" && <div className="gt gt-solo"><GridSplitOptions onItems={() => { setGridSplit("item"); setSplitOpen(true); }} onGuests={() => { setGridSplit("even"); setSplitOpen(true); }} onClose={() => setGridSplit(null)} /></div>}
      {grid && gridMerge && linked && <div className="gt gt-solo"><GridMerge
        title={`Order ${linked.queueNumber ?? ""}${dineIn && spot ? ` at ${spot}` : ""}`}
        orders={orders.filter((o) => o.orderId !== linked.orderId && !o.voided && o.stage !== "cancelled" && !o.mergedInto && !o.split && !o.payments.length && !(o.source === "online" && !o.acceptedAt) && o.lines.some((l) => l.qty > 0) && confirmedPaid(o) < orderTotals(o, config).total)
          .sort((a, b) => b.openedAt - a.openedAt).map((o) => ({ id: o.orderId, label: `${orderLabel(o)} — ${o.channelName ?? (o.fulfilment === "dine_in" ? "Dine In" : "Takeaway")}${o.spot ? ` · ${o.spot}` : ""}`, cents: orderTotals(o, config).total }))}
        onDone={gridCombine} onClose={() => setGridMerge(false)} /></div>}
      {grid && gridRefund && (() => { const o = orders.find((x) => x.orderId === gridRefund); return o ? <ProtoModal title={o.payments.length ? "Refund" : "Void"} wide onClose={() => setGridRefund(null)}><p className="muted">A return voids the whole bill and rings the kept items up again, so the customer settles only the difference. A full refund is a void.</p><div className="setours refundbody"><RefundPanel order={o} config={config} onDone={() => setGridRefund(null)} startOpen /></div></ProtoModal> : null; })()}
      {done && <DoneDialog waffle={waffle} grid={grid ? { onDrawer: staff && online && !training ? () => void openDrawer() : undefined, onRefund: staff && done.orderId ? () => setGridRefund(done.orderId!) : undefined, onServe: canServe(done.orderId) ? () => setGridServe(done.orderId!) : undefined } : undefined} orderId={done.orderId} queue={done.queue ?? orders.find((x) => x.orderId === done.orderId)?.queueNumber} changeCents={done.change} totalCents={done.total} onClose={() => setDone(null)} />}
      {noteFor && (() => {
        const line = noteFor.scope === "line" ? bag.find((b) => b.key === noteFor.key) : undefined;
        if (noteFor.scope === "line" && !line) return null;
        return <NoteSheet title={line ? `Note · ${line.item.name}` : "Note for the whole order"} initial={line ? line.note ?? "" : orderNote} max={line ? 140 : 200} onClose={() => setNoteFor(null)} onSave={(t) => { if (line) setBag((cur) => cur.map((x) => (x.key === line.key ? { ...x, note: t || undefined } : x))); else setOrderNote(t); setNoteFor(null); }} />;
      })()}
      {sheet && (() => {
        const line = sheet.scope === "line" ? bag.find((b) => b.key === sheet.key) : undefined;
        if (sheet.scope === "line" && !line) return null;
        if (waffle && sheet.scope === "bill" && !waffleVariable && waffleReasons.length) return <WaffleDiscounts reasons={waffleReasons} fixed={waffleFixed} onPercent={(n, p) => void wafflePercent(n, p)} onVariable={() => setWaffleVariable(true)} onClose={() => setSheet(null)} />;
        return <DiscountSheet target={line ? { scope: "line", name: line.item.name, unitCents: effUnit(line), qty: line.qty } : { scope: "bill", name: "bill", subtotalCents: priced.subtotal - priced.discountCents }} onApply={(c) => { setWaffleVariable(false); applyChoice(c); }} onClose={() => { setWaffleVariable(false); setSheet(null); }} />;
      })()}
      {tpPay && (
        <div className="tp-overlay" role="dialog" aria-modal="true" aria-label={`${tpPay.label} payment on the card terminal`}>
          <div className="tp-card">
            {tpPay.state === "sending" && <><h3>Sending to the terminal…</h3><div className="tp-spin" aria-hidden="true" /></>}
            {tpPay.state === "choose" && (
              <>
                <h3>Which terminal?</h3>
                <p className="muted">This outlet has more than one. This till remembers your choice.</p>
                <div className="tp-actions">
                  {tpOptions.terminals.map((t) => <button key={t.id} className="primary" onClick={() => void askTerminal(tpPay.orderId, { id: tpPay.method, label: tpPay.label }, tpPay.keep, tpPay.held, t.id, { checkId: tpPay.checkId, partCents: tpPay.partCents })}>{t.name}</button>)}
                  <button className="secondary" onClick={() => void closeTerminal("back")}>Back to the order</button>
                </div>
              </>
            )}
            {tpPay.state === "waiting" && (
              <>
                <h3>{tpPay.label} · on the terminal{tpPay.terminal ? ` "${tpPay.terminal}"` : ""}</h3>
                <div className="tp-amount">{formatMoney(tpPay.amountCents ?? 0)}</div>
                <p className="muted" role="status">{tpPay.method === "card" ? "Ask the customer to tap, insert or swipe their card on the terminal." : "Ask the customer to scan the QR on the terminal."}</p>
                <div className="tp-spin" aria-hidden="true" />
                <div className="tp-actions"><button className="secondary" onClick={() => void cancelTerminal()}>Cancel this payment</button></div>
              </>
            )}
            {tpPay.state === "checking" && (
              <>
                <h3>Checking the payment…</h3>
                <div className="tp-amount">{formatMoney(tpPay.amountCents ?? 0)}</div>
                <p className="muted" role="status">The terminal has not given a clear answer yet. Please wait: do not take the money another way until this says paid or not paid.</p>
                <div className="tp-spin" aria-hidden="true" />
              </>
            )}
            {(tpPay.state === "failed" || tpPay.state === "unknown") && (
              <>
                <h3>{tpPay.state === "failed" ? "Not paid" : "Not confirmed"}</h3>
                {tpPay.amountCents ? <div className="tp-amount">{formatMoney(tpPay.amountCents)}</div> : null}
                <p className="error" role="alert">{tpPay.message ?? "The payment did not go through."}</p>
                <p className="muted">{tpPay.state === "failed" ? "The order is still unpaid and nothing on it has changed." : "Look at the terminal's own list of transactions. If it shows this payment as paid, tell a manager before taking the money again."}</p>
                <div className="tp-actions">
                  {tpPay.state === "failed" && <button className="primary" onClick={() => void askTerminal(tpPay.orderId, { id: tpPay.method, label: tpPay.label }, tpPay.keep, tpPay.held, undefined, { checkId: tpPay.checkId, partCents: tpPay.partCents })}>Send again</button>}
                  <button className="secondary" onClick={() => void closeTerminal("back")}>Back to the order</button>
                  {tpPay.state === "failed" && !tpPay.keep && <button className="secondary danger" onClick={() => void closeTerminal("cancel")}>Cancel order</button>}
                </div>
              </>
            )}
          </div>
        </div>
      )}
      {qrPay && (() => {
        const left = Math.max(0, Math.ceil((qrPay.expiresAt - clock) / 1000));
        // After it times out we keep looking for its payment for two more minutes (the server does the same), or until a new QR is made.
        const late = left > 0 ? 0 : Math.max(0, Math.ceil((qrPay.expiresAt + 120_000 - clock) / 1000));
        return (
          <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.55)", display: "grid", placeItems: "center", zIndex: 50 }}>
            <div style={{ background: "var(--bg, #fff)", color: "var(--fg, #111)", borderRadius: 14, padding: 20, width: "min(92vw, 420px)", textAlign: "center" }}>
              {qrPay.paid ? (
                <>
                  <h2>Paid {formatMoney(qrPay.amountCents)}</h2>
                  <p className="muted">The bank has confirmed it.</p>
                  <button className="primary" onClick={() => void closeQr("done")}>Done</button>
                </>
              ) : (
                <>
                  <h3>Scan to pay {formatMoney(qrPay.amountCents)}</h3>
                  <p className="muted">{qrPay.name}</p>
                  {/* A paired Soundbox shows the customer the same QR and says the amount when it is paid. PayNow never depends on it. */}
                  {qrPay.terminal && left > 0 && <p className={qrPay.terminal.shown ? "muted" : "error"} role="status">{qrPay.terminal.shown ? `Also showing on Soundbox "${qrPay.terminal.name}". It will say the amount when the payment arrives.` : `Soundbox "${qrPay.terminal.name}" is offline, so the QR is shown here only.`}</p>}
                  {qrPay.ended && <p className="error" role="status">This payment did not go through{qrPay.terminal ? ": it was cancelled or ran out on the Soundbox" : ""}. The order is still unpaid and nothing on it has changed. Tap New QR to try again, or take the payment another way.</p>}
                  {left > 0 ? <img src={qrPay.img} alt="PayNow QR" width={260} height={260} /> : <p style={{ margin: "60px 0" }}><b>This QR has timed out.</b></p>}
                  <p className="muted">{left > 0 ? `Waiting for the bank · valid ${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}` : late > 0 ? `Still checking for a payment for ${Math.floor(late / 60)}:${String(late % 60).padStart(2, "0")} more. If the customer has not paid, tap New QR.` : "No payment found. Tap New QR if the customer still wants to pay."}</p>
                  <div className="qr-actions">
                    {left === 0 && <button className="primary wide" onClick={() => void askQr(qrPay.orderId)}>New QR</button>}
                    <button className={left === 0 ? "secondary wide" : "primary wide"} onClick={() => void closeQr("paynow")}>Confirm PayNow received</button>
                    <button className="secondary" onClick={() => void closeQr("cash")}>Paid in cash</button>
                    <button className="secondary" onClick={() => void closeQr("back")}>Back to the order</button>
                    {!qrPay.keep && <button className="secondary wide danger" onClick={() => void closeQr("cancel")}>Cancel order</button>}
                  </div>
                  {/* Demonstrations only (the same switch as the stand-in bank): a payment that arrives, and one that fails, to show the retry. */}
                  {paySound.simulator && left > 0 && (
                    <div className="qr-demo">
                      <span className="muted">Demo only</span>
                      <div className="qr-actions">
                        <button className="secondary" onClick={() => void simulatePayment({ paymentId: qrPay.paymentId }).then((e) => { if (e) notify(e); })}>Simulate UOB payment</button>
                        <button className="secondary" onClick={() => setQrPay((q) => (q ? { ...q, ended: true, expiresAt: Date.now() } : q))}>Simulate a failed payment</button>
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        );
      })()}
      {editing && editing.build && hasBuilder(editing.item.builder) && (
        <div className="tillbuilder">
          <BuilderSheet kiosk cta="Save changes" name={editing.item.name} description={editing.item.description} baseCents={basePriceFor(editing.item, isMember)} spec={editing.item.builder} initial={editing.build} initialNote={editing.note ?? ""}
            onClose={() => setEditing(null)} onAdd={(build, note) => { changeBuilt(editing, build, note); setEditing(null); }} />
        </div>
      )}
      {editing && !editing.build && (
        <TillOptions
          name={editing.item.name}
          description={editing.item.description}
          baseCents={editing.item.priceCents}
          groups={editing.item.options!}
          initial={editing.selection}
          onClose={() => setEditing(null)}
          onAdd={(sel) => {
            changeChoices(editing, sel);
            setEditing(null);
          }}
        />
      )}
      {picking && hasBuilder(picking.builder) && (
        <div className="tillbuilder">
          <BuilderSheet kiosk cta="Add to order" name={picking.name} description={picking.description} baseCents={basePriceFor(picking, isMember)} spec={picking.builder}
            onClose={() => setPicking(null)} onAdd={(build, note) => { addBuilt(picking, build, note); setPicking(null); }} />
        </div>
      )}
      {noticeItem && (waffle ? (
        <div className="wt-ovl" role="dialog" aria-modal="true" aria-label={noticeItem.name}>
          <div className="wt-panel">
            <div className="body">
              <button className="x" aria-label="Close" onClick={() => setNoticeItem(null)}>✕</button>
              <div className="mtitle">{noticeItem.category} — {noticeItem.name}</div>
              <p className="wt-say">{noticeItem.notice}</p>
              <p className="wt-fine">This item is not sold at the till. Nothing was added to the order.</p>
            </div>
            <button className="savebar grey" onClick={() => setNoticeItem(null)}>Close</button>
          </div>
        </div>
      ) : (
        <ProtoModal title={`${noticeItem.category} — ${noticeItem.name}`} onClose={() => setNoticeItem(null)}>
          <p>{noticeItem.notice}</p>
          <p className="muted">This item is not sold at the till. Nothing was added to the order.</p>
          <div className="actions"><button className="primary" onClick={() => setNoticeItem(null)}>Close</button></div>
        </ProtoModal>
      ))}
      {waffle && waffleLine && (() => {
        const l = bag.find((b) => b.key === waffleLine);
        if (!l) return null;
        const d = l.discounts?.[0];
        return (
          <WaffleOptions
            key={l.key}
            name={l.item.name}
            baseCents={l.item.priceCents}
            groups={l.item.options ?? []}
            initial={l.selection}
            discounts={Object.entries(waffleFixed).filter(([, p]) => p < 100).map(([name, percent]) => ({ name, percent }))}
            edit={{ qty: l.qty, note: l.note ?? "", discount: d ? { name: d.reason, percent: d.value } : null, onRemove: () => { change(l.key, -l.qty); setWaffleLine(null); }, onMore: () => { setWaffleLine(null); setLineKey(l.key); setDialog("line"); } }}
            onClose={() => setWaffleLine(null)}
            onAdd={(sel, extras) => void waffleChange(l, sel, extras)}
          />
        );
      })()}
      {picking && !hasBuilder(picking.builder) && waffle && (
        <WaffleOptions
          name={picking.name}
          baseCents={picking.priceCents}
          groups={picking.options ?? []}
          start={pickStart}
          discounts={Object.entries(waffleFixed).filter(([, p]) => p < 100).map(([name, percent]) => ({ name, percent }))}
          onClose={() => setPicking(null)}
          onAdd={(sel, extras) => void waffleAdd(picking, sel, extras)}
        />
      )}
      {picking && !hasBuilder(picking.builder) && !waffle && (
        <TillOptions
          name={picking.name}
          description={picking.description}
          baseCents={picking.priceCents}
          groups={picking.options!}
          start={pickStart}
          onClose={() => setPicking(null)}
          onAdd={(sel) => {
            addWith(picking, sel);
            setPicking(null);
          }}
        />
      )}
    </div>
    </>
  );
}

/** The code printed on the receipt for a line: the chosen variant's own when it has one, else the item's. */
const skuOf = (l: BagLine): string | undefined => (l.item.options ?? []).flatMap((g) => (g.variant ? g.choices.filter((c) => c.barcode && l.selection.some((x) => x.groupId === g.id && x.choiceId === c.id)) : []))[0]?.barcode ?? l.item.barcode;

const failText = (r: { reason: string }) =>
  r.reason === "signin_required"
    ? "Your session has ended. Sign in again. The customer was not charged."
    : r.reason === "credit_frozen"
      ? "Member credit is frozen, so it can't be spent. Take cash instead. The customer was not charged."
    : r.reason === "credit_expired"
      ? "This member's credit has expired, so it can't be spent. A top-up brings it back if it is within the reinstatement time. The customer was not charged."
    : r.reason === "not_allowed"
      ? "This account isn't allowed to take credit payments."
      : "No answer from the server. Press pay again: if the credit was taken, it will not be taken twice.";

function isSettled(o: OrderState, config: BusinessConfig) {
  const total = orderTotals(o, config).total;
  return o.lines.length > 0 && confirmedPaid(o) >= total;
}

/** A line the W-Template's item window can change as it is: not sent, not weighed, not built, no hand-set price, at most one percentage discount. */
const waffleEditable = (l: BagLine): boolean => !l.sent && !l.weight && !l.build && !l.promoGift && !l.extra && !l.override && (l.discounts?.length ?? 0) <= 1 && (l.discounts ?? []).every((d) => d.kind === "percent" && !d.existing);
