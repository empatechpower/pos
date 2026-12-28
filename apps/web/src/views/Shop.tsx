import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { orderLabel, couponLines, readableOnWhite, linePacks, withOwn, withOwnParts, type ChosenOption, ownUnits, packCents, packUnits, upsellOffers, type UpsellOffer, bySubcategory, subcategoryKey, buildTicketLines, couponWorth, cleanNote, comboSaving, defaultSelection, formatMoney, hasBuilder, isCombo, menuFor, optionLines, priceBuild, priceRange, quoteOrder, readableOn, resolveOptions, type BuildInput, type BusinessConfig, type Catalog, type ChosenOptionInput, type MenuEntry, type ShopStatus } from "@pos/core";
import { OptionSheet } from "./OptionSheet";
import { BuilderSheet } from "./BuilderSheet";
import { RollMoney } from "./RollMoney";
import { PickupPicker } from "./PickupPicker";
import { PromoBox, type AppliedPromo } from "./PromoBox";
import { StoresSheet, useStores } from "./StoresSheet";
import { JoinTabSheet, PageBell, TabScreen, leaveOtherTabs, otherTabSessions, useTab } from "./TabView";
import "../shopProto.css";
import { orderHeaders, rememberOrderKey } from "../orderKeys";
import { go, onRouteChange, queryParams } from "../nav";
import { BASE, BASE_OUTLET, MERCHANT_BASE, apiUrl, appPath, atBase } from "../base";
import { ShopPaynowQr } from "./ShopPaynowQr";
import { LANGS, detectedLang, greeting, lang, langMode, setLangMode, shortLabel, t, tx, useLang, spotLabel } from "../shopI18n";

export interface Info {
  name: string;
  /** The outlet this customer is ordering from. Absent on an older server. */
  outletId?: string;
  outletName: string;
  paymentTiming: string;
  /** The shop's tables ("Table 1", ...). When present, ordering is dine-in only and the table must be one of these. */
  tables?: string[];
  /** Quick service (no table) or table service (a table is required). Absent on an older server: a table list means table service. */
  serviceMode?: "qsr" | "tsr";
  /** Members only: phone sign-in is the only way in, and an order is paid from member credit. */
  membersOnly?: boolean;
  /** Member credit is frozen: it cannot be spent, so no order can be paid with it. */
  creditFrozen?: boolean;
  /** Opening hours and a phone number, when the shop has set them. */
  contact?: { phone?: string; hours?: string; address?: string };
  channels: Array<{ id: string; name: string; kind: string; /** Whether this order type carries the service charge (its tick box under Prices). Missing (older server) = dine-in only. */ serviceCharge?: boolean }>;
  brand: { primary: string; accent: string; ink: string; logoUrl: string | null; heroUrl: string | null; tagline: string | null; promoTitle: string | null; promoBody: string | null };
  /** What this shop can do beyond email sign-in and paying at the counter. */
  /** The kiosk's operator settings from Manager (the kiosk lets a tablet override them locally). */
  kiosk?: { idleMinutes: number; signinBlock: boolean; chips: { earn: boolean; rate: boolean; stamps: boolean } };
  auth: { /** Email sign-in is off unless the server turns it on. */ email?: boolean; google: boolean; microsoft: boolean; phone: { number: string; simulated?: boolean; manual?: boolean; open?: boolean } | null };
  payments: { online: boolean; methods: string[]; /** The shop's own PayNow QR (kiosk) is set up. */ paynowQr?: boolean };
}
export interface OrderView {
  orderId: string;
  /** Not there until the order is confirmed (paid). */
  queueNumber?: string;
  /** The temporary number it has from the start (U-12). */
  tempNumber?: string;
  status: ShopStatus;
  scheduledFor?: number;
  channelName?: string;
  spot?: string;
  canChangeTable?: boolean;
  tables?: string[];
  items: Array<{ name: string; qty: number; unitCents: number; options: string[]; /** Take-away: the containers added and any bring-your-own units, as the kitchen reads them. */ packaging?: string[]; packagingCents?: number }>;
  totalCents: number;
  paidCents: number;
  canCancel?: boolean;
  /** Waiting for an online payment until this time; the order is then cancelled. */
  payBy?: number | null;
  cancelledUnpaid?: boolean;
  /** Cancelled after it was paid, and the money not given back yet. */
  refundDue?: boolean;
  /** Given back after the order was cancelled. */
  refundedCents?: number;
  canPayOnline?: boolean;
  /** The shop's own PayNow QR can be shown for this order. */
  canPayPaynow?: boolean;
  /** Where the order is in line, while the kitchen has it. The time is a guess, and null when there is too little history to make one. */
  queue?: { ahead: number; etaMinutes: number | null } | null;
}
interface PastOrder {
  orderId: string;
  at: string;
  /** Not there until the order is confirmed (paid). */
  queueNumber?: string;
  /** The temporary number it has from the start (U-12). */
  tempNumber?: string;
  status: ShopStatus;
  scheduledFor?: number;
  channelName?: string;
  spot?: string;
  itemCount: number;
  totalCents: number;
}
export interface BagLine {
  key: string;
  productId: string;
  qty: number;
  selection: ChosenOptionInput[];
  /** The customer's free-text request for the kitchen. */
  note?: string;
  /** Build-your-own: what the customer picked (ids only; the server prices it). */
  build?: BuildInput;
  /** Take-away: units the customer brings their own container for. */
  own?: number;
  /** The same for a set's parts that carry containers of their own, by part. */
  ownParts?: Record<string, number>;
  /** This one item through another order type than the order's (one dish of a dine-in order to take away). Its key ends in "@" + this. */
  channelId?: string;
}

const LS_LAST = "shop.lastOrder";
const LS_RECENT = "shop.recentOrders";
/** A guest's phone keeps the last 5 orders for 24 hours (no account needed to find them again). */
function recentGuestOrders(): string[] {
  try {
    const now = Date.now();
    const list = (JSON.parse(localStorage.getItem(LS_RECENT) ?? "[]") as Array<{ id: string; at: number }>).filter((x) => x && typeof x.id === "string" && now - x.at < 24 * 3600 * 1000).slice(0, 5);
    return list.map((x) => x.id);
  } catch { return []; }
}
function rememberGuestOrder(id: string): void {
  try {
    const now = Date.now();
    const list = (JSON.parse(localStorage.getItem(LS_RECENT) ?? "[]") as Array<{ id: string; at: number }>).filter((x) => x && x.id !== id && now - x.at < 24 * 3600 * 1000);
    localStorage.setItem(LS_RECENT, JSON.stringify([{ id, at: now }, ...list].slice(0, 5)));
  } catch { /* storage may be blocked */ }
}
const LS_ENTERED = "shop.entered";
const LS_MEMBER = "shop.member";
interface CouponView {
  id: string;
  title: string;
  amountCents: number;
  minSpendCents: number;
  /** Good only for these items or categories (empty = anything). */
  productIds?: string[];
  categories?: string[];
}
interface StampView {
  count: number;
  completed: number;
  target: number;
  rewardTitle: string;
  minPaidCents: number;
  /** One stamp for each of the card's items bought, not one per order. */
  byItem?: boolean;
  expiresAt?: string | null;
}
interface MemberView {
  id: string;
  email: string | null;
  name: string | null;
  phone: string | null;
  pointsBalance: number;
  prefs?: { orderUpdates: boolean; promos: boolean };
  /** Saved with the account (specification 9.5): the kind of payment, never a card, and the addresses. */
  saved?: { pay?: "card" | "paynow" | "counter"; addresses?: { home?: string; office?: string; pick?: "home" | "office" } };
  /** Prepaid credit the member can pay with, in cents. */
  creditCents?: number;
  /** Credit is frozen and this member is not on the allowed list: they cannot spend it. */
  creditBlocked?: boolean;
}
/** The customer's choice to be alerted when an order moves on. On unless they switched it off. Kept on this phone. */
const LS_ORDER_UPDATES = "pos.pref.orderUpdates";
const params = queryParams;
/**
 * Which outlet this customer is ordering from. A scanned link (/shop?table=3&outlet=B1) names it; a link with a table but no
 * outlet means the original outlet. Moving around the app afterwards keeps the choice for this visit.
 */
export const linkOutlet = (): string => {
  // The outlet in the shop's address (rezein.com/sgd/soi19/mber) decides, always.
  if (BASE_OUTLET) return BASE_OUTLET;
  const q = params();
  try {
    if (q.has("outlet") || q.has("table")) sessionStorage.setItem("pos.outlet", q.get("outlet") ?? "");
    return sessionStorage.getItem("pos.outlet") ?? "";
  } catch {
    return q.get("outlet") ?? "";
  }
};
const orderIdFromHash = () => /^\/shop\/order\/([\w-]+)/.exec(appPath())?.[1] ?? null;

/** A pale version of a colour, for card backgrounds and chips. */
export const tint = (hex: string, amount = 0.88) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return "#" + c.map((v) => Math.round(v + (255 - v) * amount).toString(16).padStart(2, "0")).join("");
};

const STATUS_TEXT: Record<ShopStatus, { title: string; body: (o: OrderView) => string }> = {
  received: { get title() { return tx("Order sent"); }, body: (o) => o.payBy ? tx("Waiting for your payment. The shop gets your order once it is paid.") : tx("Waiting for the shop to accept your order. This page updates by itself.") },
  awaiting_payment: { get title() { return tx("Accepted: please pay"); }, body: (o) => tx("Pay {amt} at the counter and quote your number. We start your order once it is paid.", { amt: formatMoney(o.totalCents - o.paidCents) }) },
  scheduled: { get title() { return tx("Booked for later"); }, body: (o) => tx("Your order is booked for {t}. We start making it shortly before.", { t: o.scheduledFor ? new Date(o.scheduledFor).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" }) : "" }) },
  queued: { get title() { return tx("In the queue"); }, body: () => tx("Your order is paid and waiting to be made.") },
  preparing: { get title() { return tx("Being prepared"); }, body: () => tx("Your order is being made right now.") },
  ready: { get title() { return tx("Ready to serve!"); }, body: (o) => (o.spot ? tx("Your order is going to be served to {t}.", { t: spotLabel(o.spot) }) : tx("Please collect your order at the counter.")) },
  completed: { get title() { return tx("Completed"); }, body: () => tx("Enjoy! Thank you for ordering.") },
  cancelled: { get title() { return tx("Order cancelled"); }, body: (o) => o.cancelledUnpaid ? tx("This order was not paid in time, so it was cancelled. Nothing was sent to the kitchen. Please order again.") : tx("The shop could not take this order. Please ask at the counter, or order again.") },
};
const STEPS: ShopStatus[] = ["received", "awaiting_payment", "queued", "preparing", "ready"];

const ICONS: Record<string, string> = {
  pin: '<path d="M12 21s-6.5-5.4-6.5-10.2A6.5 6.5 0 0 1 12 4a6.5 6.5 0 0 1 6.5 6.8C18.5 15.6 12 21 12 21Z"/><circle cx="12" cy="10.6" r="2.3"/>',
  bag: '<path d="M5.5 8h13l-1 12.5h-11L5.5 8Z"/><path d="M9 10.5V6.8a3 3 0 0 1 6 0v3.7"/>',
  table: '<path d="M3 9.5h18"/><path d="M5.5 9.5V20M18.5 9.5V20"/><path d="M5.5 15h13"/><circle cx="12" cy="6" r="1.6"/>',
  cutlery: '<path d="M7 3.5v6.2M4.8 3.5v3.4a2.2 2.2 0 0 0 4.4 0V3.5M7 9.7v10.8M17.5 3.5c-1.7 1.2-2.6 3.4-2.6 5.7 0 1.9 1 3 2.6 3v8.3"/>',
  user: '<circle cx="12" cy="8.2" r="3.7"/><path d="M5 20.2c1.2-3.4 3.8-5 7-5s5.8 1.6 7 5"/>',
  gift: '<rect x="4" y="10" width="16" height="4"/><path d="M6 14v6.5h12V14M12 10v10.5M12 10a2.8 2.8 0 1 1 2.8-2.8c0 1.8-2.8 2.8-2.8 2.8Zm0 0a2.8 2.8 0 1 0-2.8-2.8C9.2 8.9 12 10 12 10Z"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20.5 20.5-4.6-4.6"/>',
  paw: '<circle cx="7.2" cy="7.6" r="1.7"/><circle cx="12" cy="5.4" r="1.8"/><circle cx="16.8" cy="7.6" r="1.7"/><circle cx="5.4" cy="12.4" r="1.6"/><circle cx="18.6" cy="12.4" r="1.6"/><path d="M12 11.2c2.9 0 5.2 2.3 5.2 4.9 0 1.8-1.3 2.9-3 2.9-1 0-1.5-.3-2.2-.3s-1.2.3-2.2.3c-1.7 0-3-1.1-3-2.9 0-2.6 2.3-4.9 5.2-4.9Z"/>',
  ticket: '<path d="M4 8.5A1.5 1.5 0 0 1 5.5 7h13A1.5 1.5 0 0 1 20 8.5v2a2.5 2.5 0 0 0 0 5v2a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 17.5v-2a2.5 2.5 0 0 0 0-5v-2Z"/><path d="M13.5 7v1.8M13.5 11.2v1.8M13.5 15.2V17"/>',
  arrowR: '<path d="M4.5 12h14M13.5 6l6 6-6 6"/>',
  logout: '<path d="M13.5 4.5H7A1.5 1.5 0 0 0 5.5 6v12A1.5 1.5 0 0 0 7 19.5h6.5"/><path d="M10.5 12h10M17 8l3.5 4L17 16"/>',
  globe: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.4 2.3 3.6 5.2 3.6 8.5s-1.2 6.2-3.6 8.5c-2.4-2.3-3.6-5.2-3.6-8.5S9.6 5.8 12 3.5Z"/>',
  chevL: '<path d="m14.5 6-6 6 6 6"/>',
  chevR: '<path d="m9.5 6 6 6-6 6"/>',
  chevD: '<path d="m6 9.5 6 6 6-6"/>',
  mail: '<rect x="3.5" y="5.5" width="17" height="13" rx="2"/><path d="m4.2 7.2 7.8 5.8 7.8-5.8"/>',
  phone: '<path d="M5.2 4h3.6L10.3 8 8.2 9.6a12.5 12.5 0 0 0 6.2 6.2L16 13.7l4 1.5v3.6a1.9 1.9 0 0 1-2 1.9C10.2 20 4 13.8 3.3 6A1.9 1.9 0 0 1 5.2 4Z"/>',
  check: '<path d="m5 12.8 4.5 4.5L19 7.5"/>',
  stack: '<ellipse cx="12" cy="5.8" rx="7" ry="2.8"/><path d="M5 5.8v6.2c0 1.6 3.1 2.8 7 2.8s7-1.2 7-2.8V5.8"/><path d="M5 12v6.2c0 1.6 3.1 2.8 7 2.8s7-1.2 7-2.8V12"/>',
  card: '<rect x="3.5" y="6" width="17" height="12.5" rx="2"/><path d="M3.5 10h17"/>',
  help: '<circle cx="12" cy="12" r="8.6"/><path d="M9.6 9.4A2.5 2.5 0 1 1 12 12.4V14"/><circle cx="12" cy="17" r=".4" fill="currentColor"/>',
  bell: '<path d="M6 9.5a6 6 0 1 1 12 0c0 4 1.2 5.4 2 6.5H4c.8-1.1 2-2.5 2-6.5"/><path d="M10 20a2.2 2.2 0 0 0 4 0"/>',
  gear: '<circle cx="12" cy="12" r="3.2"/><path d="M12 3.8v2.4M12 17.8v2.4M3.8 12h2.4M17.8 12h2.4M6.2 6.2l1.7 1.7M16.1 16.1l1.7 1.7M17.8 6.2l-1.7 1.7M7.9 16.1l-1.7 1.7"/>',
  sliders: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
  trash: '<path d="M4.5 6.5h15M9.5 6V4.5A1.5 1.5 0 0 1 11 3h2a1.5 1.5 0 0 1 1.5 1.5V6M6.5 6.5l.8 13a1.5 1.5 0 0 0 1.5 1.4h6.4a1.5 1.5 0 0 0 1.5-1.4l.8-13"/><path d="M10 10.5v6M14 10.5v6"/>',
  can: '<rect x="7" y="3.5" width="10" height="17" rx="1.5"/><path d="M7 7.2h10M7 16.8h10"/>',
  basket: '<path d="M4.8 9.8h14.4l-1.2 8.4a2 2 0 0 1-2 1.8H8a2 2 0 0 1-2-1.8L4.8 9.8Z"/><path d="M8.3 9.8 12 4.2l3.7 5.6"/><path d="M9.4 13.2v3.4M12 13.2v3.4M14.6 13.2v3.4"/>',
};
/** A bag row that slides left to show a bin button, like the prototype. A slight slide is enough to open it. */
/** One lock count, so two dialogs open at once never leave the page unscrollable (or scrollable) by mistake. */
let scrollLocks = 0;
let scrollBefore = "";

/**
 * A dialog that behaves like one: the page behind it cannot scroll, Tab stays inside it, Escape closes it,
 * focus starts inside and goes back to what opened it. Attach the returned ref to the dialog's box.
 */
export function useDialog(open: boolean, onClose: () => void) {
  const box = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!open) return;
    const opener = document.activeElement as HTMLElement | null;
    if (scrollLocks++ === 0) { scrollBefore = document.body.style.overflow; document.body.style.overflow = "hidden"; }
    const FOCUSABLE = 'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
    const el = box.current;
    if (el && !el.contains(document.activeElement)) (el.querySelector<HTMLElement>(FOCUSABLE) ?? el).focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.stopPropagation(); close.current(); return; }
      if (e.key !== "Tab" || !box.current) return;
      const items = [...box.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
      if (!items.length) { e.preventDefault(); return; }
      const first = items[0]!, last = items[items.length - 1]!;
      if (!box.current.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
      else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      if (--scrollLocks === 0) document.body.style.overflow = scrollBefore;
      opener?.focus?.();
    };
  }, [open]);
  return box;
}

export function SwipeRow({ children, onRemove, label }: { children: ReactNode; onRemove: () => void; label: string }) {
  // Slide either way to reveal a red "Remove". Let go past about 30% of the row's width, or with a quick flick, and the row is removed;
  // let go earlier and it snaps back. (Handover section 9.6.) A visually hidden button keeps it usable from a keyboard or screen reader.
  const shell = useRef<HTMLDivElement>(null);
  const [x, setX] = useState(0);
  const [phase, setPhase] = useState<"rest" | "drag" | "leave">("rest");
  const g = useRef<{ id: number; x0: number; y0: number; t0: number; mode: "?" | "h" | "v" } | null>(null);
  const moved = useRef(false);
  const done = useRef(false);
  const removeOnce = () => {
    if (done.current) return;
    done.current = true;
    onRemove();
    // If the row is still here (the owner kept it), bring it back.
    window.setTimeout(() => { done.current = false; setPhase("rest"); setX(0); }, 600);
  };
  const down = (e: React.PointerEvent) => {
    moved.current = false;
    if ((e.target as HTMLElement).closest(".swipe-bin")) return;
    g.current = { id: e.pointerId, x0: e.clientX, y0: e.clientY, t0: performance.now(), mode: "?" };
  };
  const move = (e: React.PointerEvent) => {
    const s = g.current;
    if (!s || s.id !== e.pointerId) return;
    const dx = e.clientX - s.x0;
    const dy = e.clientY - s.y0;
    if (s.mode === "?") {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 6) return;
      s.mode = Math.abs(dx) > Math.abs(dy) ? "h" : "v";
      if (s.mode === "h") { try { (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); } catch { /* the drag still works without capture */ } }
    }
    if (s.mode !== "h") return;
    moved.current = true;
    const w = shell.current?.offsetWidth ?? 320;
    setPhase("drag");
    setX(Math.max(-w, Math.min(w, dx)));
  };
  const up = (e: React.PointerEvent) => {
    const s = g.current;
    if (!s || s.id !== e.pointerId) return;
    g.current = null;
    if (s.mode !== "h") return;
    const w = shell.current?.offsetWidth ?? 320;
    const dx = e.clientX - s.x0;
    const speed = Math.abs(dx) / Math.max(1, performance.now() - s.t0); // px per ms
    if (Math.abs(dx) > w * 0.3 || (speed > 0.6 && Math.abs(dx) > 30)) {
      setPhase("leave");
      setX(Math.sign(dx) * w);
      window.setTimeout(removeOnce, 180);
    } else {
      setPhase("rest");
      setX(0);
    }
    // The click that may follow a mouse drag is swallowed once; if none follows (touch), forget the drag so the next tap is a real tap.
    window.setTimeout(() => { moved.current = false; }, 80);
  };
  return (
    <div
      ref={shell}
      className={`swipe-shell is-${phase} ${x > 0 ? "to-right" : x < 0 ? "to-left" : ""}`}
      style={{ "--sx": `${x}px` } as React.CSSProperties}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={() => { g.current = null; setPhase("rest"); setX(0); }}
      onClickCapture={(e) => { if (moved.current && !(e.target as HTMLElement).closest(".swipe-bin")) { e.stopPropagation(); e.preventDefault(); moved.current = false; } }}
    >
      <span className="swipe-lbl l" aria-hidden="true"><Icon name="trash" size={22} />{t("removeW", "Remove")}</span>
      <span className="swipe-lbl r" aria-hidden="true">{t("removeW", "Remove")}<Icon name="trash" size={22} /></span>
      <button className="swipe-bin" aria-label={`${t("removeW", "Remove")} ${label}`} onClick={removeOnce}>{t("bin", "Bin")}</button>
      {children}
      <span className="swipe-hint" aria-hidden="true"><Icon name="chevL" size={12} /></span>
    </div>
  );
}
export function Icon({ name, size = 20 }: { name: keyof typeof ICONS; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" dangerouslySetInnerHTML={{ __html: ICONS[name]! }} />;
}
const channelIcon = (kind: string): keyof typeof ICONS => (kind === "dine_in" ? "cutlery" : "bag");

/** An item's name in the language on screen: the merchant's own wording for it when they wrote one, otherwise the name exactly as entered. Never machine-translated. */
export const itemName = (p: { name: string; names?: Record<string, string> }) => p.names?.[lang()]?.trim() || p.name;
/** Whether a search matches an item in any of its names. */
export const itemMatches = (p: { name: string; altName?: string; names?: Record<string, string> }, needle: string) => [p.name, p.altName ?? "", ...Object.values(p.names ?? {})].some((n) => n.toLowerCase().includes(needle));
/** A category's name in the language on screen: the merchant's own wording when they wrote one, otherwise the category as entered (the shop's own translation of the common ones, if it has one). */
export const categoryLabel = (names: Record<string, Record<string, string>> | undefined, c: string, fallback: (c: string) => string = tx) => names?.[c]?.[lang()]?.trim() || fallback(c);
export const photo = (p: { id: string; imageVersion?: number }) => (p.imageVersion ? apiUrl(`/api/products/${p.id}/image?v=${p.imageVersion}`) : null);
// The card shows the plain lower price; Variants are chosen on the sheet (no ranges on cards).
const cardPrice = (m: MenuEntry, saving = 0) => {
  if (isCombo(m.options)) return `${formatMoney(m.priceCents)}${saving > 0 ? ` · Save ${formatMoney(saving)}` : ""}`; // a combo is one price; swaps are chosen on the sheet
  const [lo, hi] = priceRange(m.priceCents, m.options);
  return lo === hi ? formatMoney(lo) : `From ${formatMoney(lo)}`;
};

/** The gentle first-visit scroll on the Order page runs once per page load, never again when the customer comes back to Order. */
let orderAutoScrolled = false;

/** The customer's own ordering page: no sign-in, no device set-up. Public by design. */
const PURCHASE_KEY = "pos.purchase";
/** One key per checkout attempt. Tapping Pay again after a timeout reuses it, so the shop answers with the first result and never debits twice. */
function purchaseKey(sig: string): string {
  try {
    const cur = JSON.parse(localStorage.getItem(PURCHASE_KEY) ?? "null") as { sig: string; key: string } | null;
    if (cur && cur.sig === sig) return cur.key;
  } catch {
    /* start a new one */
  }
  const key = (globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`).replace(/[^\w-]/g, "");
  try {
    localStorage.setItem(PURCHASE_KEY, JSON.stringify({ sig, key }));
  } catch {
    /* kept in memory only for this attempt */
  }
  return key;
}
const clearPurchaseKey = () => {
  try {
    localStorage.removeItem(PURCHASE_KEY);
  } catch {
    /* nothing to clear */
  }
};

/** The bag is kept per table link (…?table=12), so several tabs in one browser, each opened from a different table, never share a bag. */
/** A bag also belongs to its outlet, so going to another outlet and back never loses what was picked at the first. */
const bagKeyFor = (table: string) => {
  const n = table.replace(/\D/g, "");
  const o = linkOutlet();
  return `${n ? `pos.shopBag:t${n}` : "pos.shopBag"}${o ? `@${o}` : ""}`;
};
/** The unsent bag and table survive a reload or an interrupted visit for a few hours, then are forgotten. */
/** Every line back on the order's own type: a line changed to take away joins the same item that was not, or becomes it. */
function backToOrder(bag: BagLine[]): BagLine[] {
  const out: BagLine[] = [];
  for (const l of bag) {
    const key = l.channelId ? l.key.slice(0, l.key.length - l.channelId.length - 1) : l.key;
    const at = out.findIndex((x) => x.key === key);
    if (at >= 0) out[at] = { ...out[at]!, qty: Math.min(20, out[at]!.qty + l.qty) };
    else out.push(l.channelId ? { key, productId: l.productId, qty: l.qty, selection: l.selection, ...(l.build ? { build: l.build } : {}), ...(l.note ? { note: l.note } : {}) } : l);
  }
  return out;
}

function loadBag(key: string): { bag: BagLine[]; spot: string } | null {
  try {
    const j = JSON.parse(localStorage.getItem(key) ?? "null") as { at: number; bag: BagLine[]; spot: string } | null;
    return j && Date.now() - j.at < 4 * 3600_000 && Array.isArray(j.bag) ? { bag: j.bag, spot: j.spot ?? "" } : null;
  } catch {
    return null;
  }
}
function saveBag(key: string, bag: BagLine[], spot: string) {
  try {
    if (!bag.length && !spot) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify({ at: Date.now(), bag, spot }));
  } catch {
    /* private window or storage full: the bag simply is not kept */
  }
}

export function Shop() {
  useLang(); // re-render everything below when the language changes
  const [info, setInfo] = useState<Info | null>(null);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [config, setConfig] = useState<BusinessConfig | null>(null);
  const [failed, setFailed] = useState(false);
  const [orderId, setOrderId] = useState(orderIdFromHash());
  // Coming back from Google or Microsoft: trade the one-time ticket for a session before showing anything.
  const [signing, setSigning] = useState(() => !!params().get("ticket"));
  const [loginError, setLoginError] = useState<string | null>(null);
  useEffect(() => {
    const p = params();
    const ticket = p.get("ticket");
    const err = p.get("login_error");
    if (err) setLoginError(err === "cancelled" ? "Sign-in was cancelled." : "That sign-in didn't work. Please try again, or use another way.");
    if (!ticket && !err) return;
    history.replaceState(null, "", atBase("/shop"));
    if (!ticket) return;
    fetch("/api/shop/auth/ticket", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ticket }) })
      .then(async (r) => {
        const j = (await r.json().catch(() => ({}))) as { token?: string };
        if (r.ok && j.token) {
          localStorage.setItem(LS_MEMBER, j.token);
          sessionStorage.setItem(LS_ENTERED, "1");
        } else setLoginError("That sign-in link has expired. Please try again.");
      })
      .catch(() => setLoginError(tx("No connection. Please try again.")))
      .finally(() => setSigning(false));
  }, []);

  useEffect(() => {
    const onHash = () => setOrderId(orderIdFromHash());
    return onRouteChange(onHash);
  }, []);

  useEffect(() => {
    Promise.all([fetch(`/api/shop/info${linkOutlet() ? `?outlet=${encodeURIComponent(linkOutlet())}` : ""}`), fetch(`/api/shop/menu${linkOutlet() ? `?outlet=${encodeURIComponent(linkOutlet())}` : ""}`), fetch(`/api/config?outlet=${encodeURIComponent(linkOutlet() ?? "")}`)])
      .then(async ([i, c, k]) => {
        if (!i.ok || !c.ok || !k.ok) throw new Error("bad response");
        setInfo((await i.json()) as Info);
        setCatalog((await c.json()) as Catalog);
        setConfig((await k.json()) as BusinessConfig);
      })
      .catch(() => setFailed(true));
  }, []);

  // Keep the menu current without a reload: ask the server for its menu version (a few bytes) every 30 s, when the
  // customer comes back to the tab, and before they pay. Only when it differs is the whole menu downloaded, once.
  const haveVersion = useRef(0);
  haveVersion.current = (catalog as { menuVersion?: number } | null)?.menuVersion ?? catalog?.version ?? 0; // the outlet's menu version
  const checking = useRef(false);
  const recheckMenu = useRef(async () => {});
  recheckMenu.current = async () => {
    if (!haveVersion.current || checking.current) return;
    checking.current = true;
    try {
      const v = await fetch(`/api/shop/menu/version${linkOutlet() ? `?outlet=${encodeURIComponent(linkOutlet())}` : ""}`, { cache: "no-store" });
      if (!v.ok) return;
      const { version } = (await v.json()) as { version: number };
      if (version === haveVersion.current) return;
      const c = await fetch(`/api/shop/menu${linkOutlet() ? `?outlet=${encodeURIComponent(linkOutlet())}` : ""}`, { cache: "no-cache" });
      if (c.ok) setCatalog((await c.json()) as Catalog);
    } catch {
      // offline: keep the menu we have
    } finally {
      checking.current = false;
    }
  };
  useEffect(() => {
    const run = () => { if (document.visibilityState === "visible") void recheckMenu.current(); };
    const t = window.setInterval(run, 30_000);
    document.addEventListener("visibilitychange", run);
    return () => { window.clearInterval(t); document.removeEventListener("visibilitychange", run); };
  }, []);

  if (failed) return <div className="shop"><div className="shop-msg"><h2>{tx("Ordering isn't available right now")}</h2><p>{tx("Please order at the counter, or try again in a moment.")}</p></div></div>;
  if (!info || !catalog || !config || signing) return <div className="shop"><div className="shop-msg"><p>{signing ? "Signing you in…" : tx("Loading…")}</p></div></div>;

  const b = info.brand;
  // The accent colours words, icons and buttons. One too pale to read on white (a soft tint saved as the accent) only serves as the soft background.
  const accent = [b.accent, b.primary].find(readableOnWhite) ?? "#b85c0a";
  const theme = {
    "--brand": b.primary,
    "--brand-ink": b.ink,
    "--accent": accent,
    "--accent-ink": readableOn(accent),
    "--soft": tint(b.accent),
    "--brand-soft": tint(b.accent),
  } as React.CSSProperties;
  return (
    <div className="shop" style={theme}>
      {orderId ? (
        <>
          <Status orderId={orderId} info={info} />
        </>
      ) : (
        <Menu info={info} catalog={catalog} config={config} loginError={loginError} recheck={() => recheckMenu.current()} />
      )}
    </div>
  );
}

type Screen = "login" | "order" | "rewards" | "account" | "bag" | "summary" | "checkout" | "payment" | "tab";

function Menu({ info, catalog, config, loginError, recheck }: { info: Info; catalog: Catalog; config: BusinessConfig; loginError: string | null; recheck: () => void }) {
  const q = params();
  const channels = info.channels;
  const wanted = q.get("channel");
  // A link may name the table by number only (…?table=12): it reads "Table 12" either way.
  const table = (() => { const t = (q.get("table") ?? "").trim(); return /^\d{1,3}$/.test(t) ? `Table ${t}` : t; })();
  const startTab = q.get("tab");
  // (Development only: ?enter=1 skips the Welcome screen, for screenshots.)
  const entered = () => !!localStorage.getItem(LS_MEMBER) || sessionStorage.getItem(LS_ENTERED) === "1" || (import.meta.env.DEV && params().get("enter") === "1");
  const [screen, setScreenRaw] = useState<Screen>(startTab === "account" ? "account" : entered() ? "order" : "login");
  const [channelId, setChannelId] = useState(channels.find((c) => c.id === wanted)?.id ?? (table ? channels.find((c) => c.kind === "dine_in")?.id : undefined) ?? channels[0]?.id ?? "");
  const [category, setCategory] = useState("All");
  const [search, setSearch] = useState<string | null>(null);
  const [searchCleared, setSearchCleared] = useState(false); // the × was pressed: the next category tap closes the empty bar
  const bagKey = useRef(bagKeyFor(table)).current;
  const saved = useRef(loadBag(bagKey)).current;
  const [bag, setBag] = useState<BagLine[]>(saved?.bag ?? []);
  const [picking, setPickingRaw] = useState<MenuEntry | null>(null);
  // "Make it a meal?": the combos offered for an item just chosen, and the choices a chosen meal starts from.
  const [meal, setMeal] = useState<{ item: MenuEntry; offers: UpsellOffer[]; then: () => void } | null>(null);
  const [pickStart, setPickStart] = useState<ChosenOptionInput[] | undefined>(undefined);
  const setPicking = (m: MenuEntry | null) => { setPickStart(undefined); setPickingRaw(m); };
  const [promo, setPromo] = useState<AppliedPromo | null>(null);
  const stores = useStores();
  // A brand's own address with no outlet in it (rezein.com/sgd/soi19) opens on its list of outlets, when it has more than one.
  const [storesOpen, setStoresOpen] = useState(false);
  useEffect(() => { if (BASE && !BASE_OUTLET && appPath() === "/" && stores && stores.length > 1) setStoresOpen(true); }, [stores]);
  const [editing, setEditing] = useState<BagLine | null>(null);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const tableList = info.tables ?? [];
  // A table's own link (…?table=12) sets the starting table.
  const linkTable = tableList.find((x) => x.toLowerCase() === table.trim().toLowerCase()) ?? tableList.find((x) => x === `Table ${Number(table.replace(/^table\s*/i, ""))}`);
  // The link sets the starting table; the customer can still pick another (they may have moved seats). The server accepts only real tables.
  const tableLocked = false;
  /** Moving to a different table asks first. The order is the customer's own either way: it never joins another person's order at that table. */
  const changeTable = (to: string): boolean => {
    if (!to) return true;
    if (to !== spot) setSpot(to);
    return true;
  };
  // Changing only the part after # does not reload the page, so keep the table in step with the link.
  const [, bumpLink] = useState(0);
  useEffect(() => {
    const f = () => bumpLink((n) => n + 1);
    return onRouteChange(f);
  }, []);
  const [spot, setSpot] = useState(linkTable ?? (tableList.length ? (tableList.includes(saved?.spot ?? "") ? saved!.spot : "") : table || saved?.spot || ""));
  const [tableEdit, setTableEdit] = useState(false);
  useEffect(() => { if (linkTable) setSpot(linkTable); }, [linkTable]);
  useEffect(() => saveBag(bagKey, bag, spot), [bag, spot]);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [agreed, setAgreed] = useState<number | null>(null);
  const [member, setMember] = useState<MemberView | null>(null);
  // A saved sign-in is still being checked: show a blank header instead of "Guest / Sign in" for that moment.
  const [memberPending, setMemberPending] = useState(() => { try { return !!localStorage.getItem(LS_MEMBER); } catch { return false; } });
  const [usePoints, setUsePoints] = useState(false);
  const [pointsPts, setPointsPts] = useState<number | null>(null); // a chosen amount; null = use all that can be used
  const [pEdit, setPEdit] = useState(false);
  const [pEditAmt, setPEditAmt] = useState(false);
  const [coupons, setCoupons] = useState<CouponView[]>([]);
  const [couponId, setCouponId] = useState<string | null>(null);
  const [keen, setKeen] = useState(false);
  const [keenEmail, setKeenEmail] = useState("");
  // Why a coupon came off by itself (the items fell under its minimum spend). Stays until dismissed or another reward is applied.
  const [rewardNote, setRewardNote] = useState<string | null>(null);
  // A removed line can be brought back for a few seconds (a swipe is easy to do by accident).
  const [undo, setUndo] = useState<{ line: BagLine; at: number } | null>(null);
  const undoTimer = useRef<number | undefined>(undefined);
  const removeLine = (l: BagLine) => {
    const at = bag.findIndex((x) => x.key === l.key);
    setBag(bag.filter((x) => x.key !== l.key));
    setUndo({ line: l, at: Math.max(0, at) });
    window.clearTimeout(undoTimer.current);
    undoTimer.current = window.setTimeout(() => setUndo(null), 6000);
  };
  const undoRemove = () => {
    if (!undo) return;
    const next = bag.filter((x) => x.key !== undo.line.key);
    next.splice(Math.min(undo.at, next.length), 0, undo.line);
    setBag(next);
    setUndo(null);
  };
  const [stamps, setStamps] = useState<StampView | null>(null);
  const [pointsExpireAt, setPointsExpireAt] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [wallet, setWallet] = useState(false);
  const [guestOk, setGuestOk] = useState(false);
  const [guestForm, setGuestForm] = useState(false);
  const [acctPanel, setAcctPanel] = useState<null | "profile" | "help" | "notif" | "prefs" | "pay" | "addr">(import.meta.env.DEV ? ((params().get("panel") as "profile" | "help" | "notif" | "prefs" | "pay" | "addr" | null) ?? null) : null); // (development only: ?panel=profile opens a panel, for screenshots)
  // What the customer saved: how they like to pay, and an address. Only the kind of payment is kept, never card details. A member's is kept
  // with their account (specification 9.5: one source of truth per member), so it is the same on every phone; this device holds a copy.
  const [savedPay, setSavedPayRaw] = useState<string>(() => { try { return localStorage.getItem("shop.savedPay") ?? ""; } catch { return ""; } });
  const pushSaved = (pay: string, b: { home: string; office: string; pick: "" | "home" | "office" }) => {
    const t = localStorage.getItem(LS_MEMBER);
    if (!t) return;
    const saved = { ...(pay === "card" || pay === "paynow" || pay === "counter" ? { pay } : {}), addresses: { ...(b.home ? { home: b.home } : {}), ...(b.office ? { office: b.office } : {}), ...(b.pick ? { pick: b.pick } : {}) } };
    void fetch("/api/shop/me", { method: "PATCH", headers: { authorization: `Bearer ${t}`, "content-type": "application/json" }, body: JSON.stringify({ saved }) }).catch(() => { /* this device still has it; it goes up with the next change */ });
  };
  const setSavedPay = (m: string) => { setSavedPayRaw(m); pushSaved(m, addrBook); };
  type AddrBook = { home: string; office: string; pick: "" | "home" | "office" };
  const [addrBook, setAddrBook] = useState<AddrBook>(() => { try { const j = JSON.parse(localStorage.getItem("shop.addrBook") ?? "null") as Partial<AddrBook> | null; return { home: j?.home ?? "", office: j?.office ?? "", pick: j?.pick === "home" || j?.pick === "office" ? j.pick : "" }; } catch { return { home: "", office: "", pick: "" }; } });
  const saveBook = (b: AddrBook) => { setAddrBook(b); try { localStorage.setItem("shop.addrBook", JSON.stringify(b)); } catch { /* not kept */ } pushSaved(savedPay, b); };
  /** On sign-in: what the account holds wins; an account with nothing saved yet takes what this device has. */
  const takeSaved = (sv: MemberView["saved"]) => {
    const has = !!sv && (!!sv.pay || !!sv.addresses?.home || !!sv.addresses?.office);
    if (!has) { if (savedPay || addrBook.home || addrBook.office) pushSaved(savedPay, addrBook); return; }
    const b: AddrBook = { home: sv!.addresses?.home ?? "", office: sv!.addresses?.office ?? "", pick: sv!.addresses?.pick ?? "" };
    setSavedPayRaw(sv!.pay ?? ""); setAddrBook(b);
    try { if (sv!.pay) localStorage.setItem("shop.savedPay", sv!.pay); else localStorage.removeItem("shop.savedPay"); localStorage.setItem("shop.addrBook", JSON.stringify(b)); } catch { /* not kept */ }
    if (sv!.pay && !info.membersOnly && (sv!.pay === "counter" || (info.payments.online && info.payments.methods.includes(sv!.pay)))) setPayMethod(sv!.pay);
  };
  const addrLabel = (k: "home" | "office") => (k === "home" ? tx("Home") : tx("Office"));
  const savedAddr = addrBook.pick && addrBook[addrBook.pick] ? `${addrLabel(addrBook.pick)} — ${addrBook[addrBook.pick]}` : "";
  const [addrEdit, setAddrEdit] = useState<"" | "home" | "office">("");
  const [guestPromo, setGuestPromo] = useState(() => { try { return localStorage.getItem("shop.guestPromo") === "1"; } catch { return false; } });
  const [addrDraft, setAddrDraft] = useState("");
  const [langOpen, setLangOpen] = useState(import.meta.env.DEV && params().get("dialog") === "lang"); // (development only: ?dialog=lang opens the language dialog, for screenshots)
  const [orderUpdatesOn, setOrderUpdatesOn] = useState(() => localStorage.getItem(LS_ORDER_UPDATES) !== "0");
  const langBox = useDialog(langOpen, () => setLangOpen(false));
  const walletBox = useDialog(wallet, () => setWallet(false));
  const tableBox = useDialog(tableEdit && tableList.length > 0, () => setTableEdit(false));
  const [payMethod, setPayMethod] = useState<"counter" | "card" | "paynow" | "credit">(info.membersOnly ? "credit" : (() => { try { const v = localStorage.getItem("shop.savedPay"); return v === "card" || v === "paynow" ? (info.payments.online && info.payments.methods.includes(v) ? v : "counter") : !v && info.payments.online ? "card" : "counter"; } catch { return "counter"; } })());
  const [history, setHistory] = useState<PastOrder[] | null>(null);
  const [editName, setEditName] = useState("");
  const [editPhone, setEditPhone] = useState("");
  const [profileMsg, setProfileMsg] = useState<string | null>(null);
  const b = info.brand;
  // The greeting, outlet and Dine in / Take away toggle stay put; the category rail sticks just below them.
  const headRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = headRef.current;
    if (!el) return;
    const set = () => document.querySelector<HTMLElement>(".shop")?.style.setProperty("--head-h", `${el.offsetHeight}px`);
    set();
    const ro = new ResizeObserver(set);
    ro.observe(el);
    return () => ro.disconnect();
  }, [screen, tableEdit]);

  // Order page, first time up: wait 1 s, then drift down over 5.2 s until the first menu item sits under the header. Any touch, scroll or key press cancels it.
  useEffect(() => {
    if (screen !== "order" || orderAutoScrolled) return;
    orderAutoScrolled = true;
    if (typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let cancelled = false;
    let raf = 0;
    const events = ["wheel", "touchstart", "pointerdown", "mousedown", "keydown"] as const;
    const stop = () => {
      cancelled = true;
      clearTimeout(timer);
      cancelAnimationFrame(raf);
      events.forEach((e) => window.removeEventListener(e, stop));
    };
    const timer = window.setTimeout(() => {
      const first = document.querySelector<HTMLElement>(".sc");
      const line = (document.querySelector<HTMLElement>(".shop-chips") ?? headRef.current)?.getBoundingClientRect().bottom ?? 0;
      const dist = first ? first.getBoundingClientRect().top - line : 0;
      if (cancelled || window.scrollY > 4 || dist <= 8) return stop();
      const from = window.scrollY;
      const began = performance.now();
      const tick = (now: number) => {
        if (cancelled) return;
        const p = Math.min(1, (now - began) / 5200);
        window.scrollTo(0, from + dist * (p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2));
        if (p < 1) raf = requestAnimationFrame(tick);
        else stop();
      };
      raf = requestAnimationFrame(tick);
    }, 1000);
    events.forEach((e) => window.addEventListener(e, stop, { passive: true }));
    return stop;
  }, [screen]);

  const setScreen = (s: Screen) => {
    setScreenRaw(s);
    setNote(null);
    setAcctPanel(null);
    window.scrollTo(0, 0);
  };

  const loadMember = async () => {
    const t = localStorage.getItem(LS_MEMBER);
    if (!t) return setMember(null);
    let r = await fetch("/api/shop/me", { headers: { authorization: `Bearer ${t}` } }).catch(() => null);
    // A busy moment or a dropped connection is not a sign-out: try once more before showing a guest.
    if (!r || (!r.ok && r.status !== 401)) {
      await new Promise((res) => setTimeout(res, 1200));
      r = await fetch("/api/shop/me", { headers: { authorization: `Bearer ${t}` } }).catch(() => null);
    }
    if (r?.ok) {
      const j = (await r.json()) as { member: MemberView; creditCents?: number; creditBlocked?: boolean; coupons?: CouponView[]; stamps?: StampView | null; pointsExpireAt?: string | null };
      setMember({ ...j.member, creditCents: j.creditCents ?? 0, creditBlocked: j.creditBlocked === true });
      takeSaved(j.member.saved);
      setCoupons(j.coupons ?? []);
      setStamps(j.stamps ?? null);
      setPointsExpireAt(j.pointsExpireAt ?? null);
      setName((n) => n || j.member.name || "");
      setPhone((p) => p || j.member.phone || "");
    } else if (r && r.status === 401) {
      localStorage.removeItem(LS_MEMBER);
      setMember(null);
    }
  };
  useEffect(() => { void loadMember().finally(() => setMemberPending(false)); }, []);
  useEffect(() => {
    if (screen !== "account" || !member) return;
    const t = localStorage.getItem(LS_MEMBER);
    void fetch("/api/shop/me/orders", { headers: { authorization: `Bearer ${t}` } })
      .then((r) => (r.ok ? (r.json() as Promise<{ orders: PastOrder[] }>) : null))
      .then((j) => setHistory(j?.orders ?? []))
      .catch(() => setHistory([]));
  }, [screen, member?.id]);
  async function saveProfile() {
    const r = await fetch("/api/shop/me", { method: "PATCH", headers: { "content-type": "application/json", authorization: `Bearer ${localStorage.getItem(LS_MEMBER) ?? ""}` }, body: JSON.stringify({ name: editName, phone: editPhone }) }).catch(() => null);
    if (r?.ok) {
      setProfileMsg(tx("Saved."));
      if (editPhone) setPhone(editPhone);
      await loadMember();
    } else setProfileMsg(tx("Couldn't save. Please try again."));
  }
  /** Turn a notification choice on or off. It is saved on the account, so it follows the member to other devices. */
  async function savePref(key: "orderUpdates" | "promos", on: boolean) {
    if (!member) return;
    setMember({ ...member, prefs: { orderUpdates: member.prefs?.orderUpdates ?? true, promos: member.prefs?.promos ?? false, [key]: on } });
    const r = await fetch("/api/shop/me", { method: "PATCH", headers: { "content-type": "application/json", authorization: `Bearer ${localStorage.getItem(LS_MEMBER) ?? ""}` }, body: JSON.stringify({ [key]: on }) }).catch(() => null);
    if (!r?.ok) await loadMember(); // could not save: show what the account really has
  }
  const signOut = async () => {
    const t = localStorage.getItem(LS_MEMBER);
    if (t) await fetch("/api/shop/auth/logout", { method: "POST", headers: { authorization: `Bearer ${t}` } }).catch(() => undefined);
    localStorage.removeItem(LS_MEMBER);
    sessionStorage.removeItem(LS_ENTERED);
    // What was saved belongs to the account: a guest on this phone afterwards has nothing saved (specification 9.5).
    try { localStorage.removeItem("shop.savedPay"); localStorage.removeItem("shop.addrBook"); } catch { /* nothing kept */ }
    setSavedPayRaw(""); setAddrBook({ home: "", office: "", pick: "" });
    setMember(null);
    setCoupons([]);
    setStamps(null);
    setCouponId(null);
    setUsePoints(false);
    setGuestOk(false);
    setScreen("login");
  };

  // A signed-in member is shown, and charged, member prices where an item has one. The server prices the order the same way.
  const ctx = { outletId: info.outletId ?? info.outletName, channelId, member: !!member };
  // Items sold by weight are weighed at the till only: not offered here.
  const menu = useMemo(() => menuFor(catalog, ctx).filter((m) => !m.byWeight && !m.openPrice && !m.notice), [catalog, info.outletId, info.outletName, channelId, !!member]);
  // An item that a combo offers itself for is first asked about ("Make it a meal?"); saying no carries on as the customer meant.
  const choose = (m: MenuEntry, then: () => void) => { const offers = upsellOffers(menu, m); if (offers.length) setMeal({ item: m, offers, then }); else then(); };
  const byId = useMemo(() => new Map(menu.map((m) => [m.id, m])), [menu]);
  const channel = channels.find((c) => c.id === channelId);
  // One item of a dine-in order can be changed to take away (TengSern, 14 Dec 2026): it then takes the take-away price and container.
  const takeCh = channel?.kind === "dine_in" ? channels.find((c) => c.kind === "takeaway") : undefined;
  const takeById = useMemo(() => new Map(takeCh ? menuFor(catalog, { ...ctx, channelId: takeCh.id }).filter((m) => !m.byWeight && !m.openPrice && !m.notice).map((m) => [m.id, m]) : []), [catalog, info.outletId, info.outletName, takeCh?.id, !!member]); // eslint-disable-line react-hooks/exhaustive-deps
  /** A basket line's item as its own order type sells it. */
  const entryOf = (l: BagLine) => (l.channelId ? (l.channelId === takeCh?.id ? takeById.get(l.productId) : undefined) : byId.get(l.productId));
  // Changing the order type of the whole order puts every item back on it, the ones changed on their own included.
  const lastChannel = useRef(channelId);
  useEffect(() => {
    if (lastChannel.current === channelId) return;
    lastChannel.current = channelId;
    setBag((cur) => (cur.some((l) => l.channelId) ? backToOrder(cur) : cur));
  }, [channelId]);
  const categories = useMemo(() => ["All", ...new Set(menu.map((m) => m.category))], [menu]);
  // The rail lights the category whose heading is at the top of the list (the last one when the page ends).
  useEffect(() => {
    if (screen !== "order") return;
    const onScroll = () => {
      if (search !== null && search.trim()) return;
      const rail = document.querySelector<HTMLElement>(".shop-chips");
      const line = (rail?.getBoundingClientRect().bottom ?? 0) + 14;
      const secs = [...document.querySelectorAll<HTMLElement>(".cat-section[data-cat]")];
      if (!secs.length) return;
      const atEnd = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4;
      let cur = "All";
      if (window.scrollY > 8) for (const sec of secs) if (sec.getBoundingClientRect().top <= line) cur = sec.dataset.cat!;
      if (atEnd) cur = secs[secs.length - 1]!.dataset.cat!;
      setCategory((c) => (c === cur ? c : cur));
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, [screen, search]);
  // The lit category slides to the left of the rail, so it is always in full view with the next ones after it (boss, 18 Dec 2026).
  useEffect(() => {
    if (screen !== "order") return;
    const cats = document.querySelector<HTMLElement>(".shop-chips .cats");
    const chip = cats?.querySelector<HTMLElement>('button[aria-pressed="true"]');
    if (!cats || !chip) return;
    const left = category === "All" ? 0 : Math.max(0, cats.scrollLeft + chip.getBoundingClientRect().left - cats.getBoundingClientRect().left - 6);
    const from = cats.scrollLeft;
    if (Math.abs(left - from) < 2) return;
    const reduced = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) { cats.scrollLeft = left; return; }
    // A glide that starts quick and settles gently (ease-out), the same length every time. A finger on the row stops it at once.
    let raf = 0;
    const began = performance.now();
    const stop = () => { cancelAnimationFrame(raf); cats.removeEventListener("pointerdown", stop); cats.removeEventListener("touchstart", stop); };
    const tick = (now: number) => {
      const p = Math.min(1, (now - began) / 420);
      cats.scrollLeft = from + (left - from) * (1 - Math.pow(1 - p, 3));
      if (p < 1) raf = requestAnimationFrame(tick); else stop();
    };
    cats.addEventListener("pointerdown", stop, { passive: true });
    cats.addEventListener("touchstart", stop, { passive: true });
    raf = requestAnimationFrame(tick);
    return stop;
  }, [category, screen]);

  // Before the customer pays, make sure the menu is current (the server checks again when the order is placed).
  useEffect(() => { if (screen === "bag" || screen === "summary" || screen === "checkout" || screen === "payment") recheck(); }, [screen]); // eslint-disable-line react-hooks/exhaustive-deps

  // Switching channel can remove items it does not sell, or choices that no longer exist.
  useEffect(() => {
    setBag((cur) => {
      const ok = (l: BagLine) => {
        const m = entryOf(l);
        if (m && l.build) return !m.soldOut && hasBuilder(m.builder) && priceBuild(m.builder, l.build, m.priceCents).ok;
        return !!m && !m.soldOut && resolveOptions(m.options, l.selection).ok;
      };
      const kept = cur.filter(ok);
      if (kept.length < cur.length) {
        const names = [...new Set(cur.filter((l) => !ok(l)).map((l) => (entryOf(l) ?? byId.get(l.productId))?.name))].filter(Boolean) as string[];
        setNote(names.length ? tx("{x} was changed or is no longer available, so it was taken out of your bag. Please add it again.", { x: names.join(", ") }) : tx("Some items were removed from your bag: they are no longer available."));
      }
      return kept.length === cur.length ? cur : kept;
    });
  }, [byId, takeById]);

  useEffect(() => { if (screen === "payment" && member && (member.creditCents ?? 0) >= shownTotal && payMethod === "counter") setPayMethod("credit"); }, [screen]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!usePoints) { setPointsPts(null); setPEdit(false); setPEditAmt(false); } }, [usePoints]);
  const items = bag.map((l) => ({ productId: l.productId, qty: l.qty, options: l.selection, ...(l.build ? { build: l.build } : {}), ...(l.note ? { note: l.note } : {}), ...(l.own ? { ownContainers: l.own } : {}), ...(l.ownParts ? { ownContainerParts: l.ownParts } : {}), ...(l.channelId ? { channelId: l.channelId } : {}) }));
  const count = bag.reduce((n, l) => n + l.qty, 0);
  // Rewards (points, coupons, stamps) can be switched off for a shop. Then none of their screens or wording shows.
  const rewardsOn = config.rewards.pointsEnabled || config.rewards.welcomeVoucherCents > 0 || config.rewards.stampCard.enabled;
  // Prototype preview, for demos: ?preview=1 shows the prototype's sign-up wording to guests (welcome offers and a sample earning rate of
  // 100 points a dollar) even where the shop has rewards off; ?preview=0 turns it off. Remembered on this device. Real customers never see it.
  const [protoPreview] = useState(() => { try { const q = params().get("preview"); if (q === "1") localStorage.setItem("shop.preview", "1"); if (q === "0") localStorage.removeItem("shop.preview"); return localStorage.getItem("shop.preview") === "1"; } catch { return false; } });
  const guestRewards = rewardsOn || protoPreview;
  const credit = member?.creditCents ?? 0;
  const canUsePoints = !!member && config.rewards.pointsEnabled && member.pointsBalance >= config.pricing.minPointsRedeem;
  const chosen = coupons.find((c) => c.id === couponId) ?? null;
  const preview = items.length ? quoteOrder(catalog, config, ctx, items, null, null) : null;
  const itemsSubtotal = preview?.ok ? preview.priced.subtotal : 0;
  // A coupon only counts once the items alone reach its minimum spend.
  // A voucher for named items comes off those items only: it is worth what they cost in this order, and nothing when none is in it.
  const worthOf = (c: CouponView) => couponWorth(c, preview?.ok ? couponLines(preview.lines, catalog) : []);
  const usable = (c: CouponView) => itemsSubtotal >= c.minSpendCents && worthOf(c).amountCents > 0;
  const chosenOk = !!chosen && usable(chosen);
  useEffect(() => {
    if (chosen && !chosenOk && items.length) {
      setCouponId(null);
      setAgreed(null);
      setRewardNote(itemsSubtotal >= chosen.minSpendCents ? tx("{title} was taken off: it is for particular items, and none of them is in your order now.", { title: chosen.title }) : tx("{title} was taken off: your items are now under its minimum spend of {amt}.", { title: chosen.title, amt: formatMoney(chosen.minSpendCents) }));
    }
  }, [chosen?.id, chosenOk]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (couponId || usePoints) setRewardNote(null); }, [couponId, usePoints]);
  // The most points this order can take, then what the customer chose (all of it unless they used Edit).
  // A typed promo code adds to the coupon's discount; the shop's server judges it again when the order is placed.
  // A voucher is not part of the coupon: it comes off after it, with no minimum.
  const codeCents = promo && !promo.voucher ? promo.discountCents : 0;
  const voucherAsk = promo?.voucher ? promo.discountCents : undefined;
  const couponAsk = (chosen && chosenOk) || codeCents ? { amountCents: (chosen && chosenOk ? worthOf(chosen).amountCents : 0) + codeCents, minSpendCents: chosen && chosenOk ? chosen.minSpendCents : 0 } : null;
  const maxQuote = items.length && usePoints && canUsePoints ? quoteOrder(catalog, config, ctx, items, { balance: member!.pointsBalance, requested: null }, couponAsk, voucherAsk) : null;
  const maxPts = maxQuote?.ok ? maxQuote.priced.pointsUsed : 0;
  const minPts = Math.min(config.pricing.minPointsRedeem, maxPts);
  const reqPts = pointsPts !== null && pointsPts < maxPts ? Math.max(minPts, pointsPts) : null;
  const pointsAsk = usePoints && canUsePoints ? { balance: member!.pointsBalance, requested: reqPts } : null;
  const quote = items.length ? quoteOrder(catalog, config, ctx, items, pointsAsk, couponAsk, voucherAsk) : null;
  const total = quote?.ok ? quote.priced.total : 0;
  const shownTotal = agreed ?? total;
  const inBag = (id: string) => bag.filter((l) => l.productId === id).reduce((n, l) => n + l.qty, 0);
  const earnPts = rewardsOn || !protoPreview ? (itemsSubtotal < (config.rewards.pointsMinSpendCents ?? 0) ? 0 : Math.floor((itemsSubtotal / 100) * config.rewards.earnPointsPerDollar)) : quote?.ok ? Math.floor(quote.priced.total) : 0; // preview: dollars paid × 100 = the cents paid

  const addLine = (m: MenuEntry, selection: ChosenOptionInput[], d = 1, rawNote = "") => {
    const r = resolveOptions(m.options, selection);
    if (!r.ok) return;
    const note = cleanNote(rawNote);
    const key = `${m.id}#${r.key}${note ? `#${note}` : ""}`;
    setBag((cur) => {
      const have = cur.find((l) => l.key === key);
      const qty = (have?.qty ?? 0) + d;
      if (qty <= 0) return cur.filter((l) => l.key !== key);
      const next = Math.min(20, qty);
      return have ? cur.map((l) => (l.key === key ? { ...l, qty: next } : l)) : [...cur, { key, productId: m.id, qty: next, selection, ...(note ? { note } : {}) }];
    });
    setAgreed(null);
  };
  /** Add a build-your-own item. The same product with the same picks and note is one line; a different build is its own line. */
  const buildKey = (m: MenuEntry, build: BuildInput, note: string) => `${m.id}#b:${JSON.stringify(build)}${note ? `#${note}` : ""}`;
  const addBuild = (m: MenuEntry, build: BuildInput, d = 1, rawNote = "") => {
    if (!hasBuilder(m.builder) || !priceBuild(m.builder, build, m.priceCents).ok) return;
    const note = cleanNote(rawNote);
    const key = buildKey(m, build, note);
    setBag((cur) => {
      const have = cur.find((l) => l.key === key);
      const qty = (have?.qty ?? 0) + d;
      if (qty <= 0) return cur.filter((l) => l.key !== key);
      const next = Math.min(20, qty);
      return have ? cur.map((l) => (l.key === key ? { ...l, qty: next } : l)) : [...cur, { key, productId: m.id, qty: next, selection: [], build, ...(note ? { note } : {}) }];
    });
    setAgreed(null);
  };
  /** Change a built line in place (same line, new build, new price); it joins another line if it now matches one. */
  const editBuild = (old: BagLine, m: MenuEntry, build: BuildInput, rawNote: string) => {
    if (!hasBuilder(m.builder) || !priceBuild(m.builder, build, m.priceCents).ok) return;
    const note = cleanNote(rawNote);
    const key = buildKey(m, build, note) + (old.channelId ? `@${old.channelId}` : "");
    setBag((cur) => {
      const rest = cur.filter((x) => x.key !== old.key);
      const same = rest.find((x) => x.key === key);
      if (same) return rest.map((x) => (x.key === key ? { ...x, qty: Math.min(20, x.qty + old.qty) } : x));
      return cur.map((x) => (x.key === old.key ? { key, productId: m.id, qty: old.qty, selection: [], build, ...(note ? { note } : {}), ...(old.channelId ? { channelId: old.channelId } : {}) } : x));
    });
    setAgreed(null);
  };
  // Change a line's choices or note in place: it keeps its quantity, and joins another line if it now matches one.
  const editLine = (old: BagLine, m: MenuEntry, selection: ChosenOptionInput[], rawNote: string) => {
    const r = resolveOptions(m.options, selection);
    if (!r.ok) return;
    const note = cleanNote(rawNote);
    const key = `${m.id}#${r.key}${note ? `#${note}` : ""}${old.channelId ? `@${old.channelId}` : ""}`;
    setBag((cur) => {
      const rest = cur.filter((x) => x.key !== old.key);
      const same = rest.find((x) => x.key === key);
      if (same) return rest.map((x) => (x.key === key ? { ...x, qty: Math.min(20, x.qty + old.qty) } : x));
      return cur.map((x) => (x.key === old.key ? { key, productId: m.id, qty: old.qty, selection, ...(note ? { note } : {}), ...(old.channelId ? { channelId: old.channelId } : {}) } : x));
    });
    setAgreed(null);
  };
  /** Move one line to take away, or back to the order's own type. It joins a line that is the same in every other way. */
  const setLineChannel = (l: BagLine, chId: string | undefined) => {
    setBag((cur) => {
      const base = l.channelId ? l.key.slice(0, l.key.length - l.channelId.length - 1) : l.key;
      const key = chId ? `${base}@${chId}` : base;
      const rest = cur.filter((x) => x.key !== l.key);
      if (rest.some((x) => x.key === key)) return rest.map((x) => (x.key === key ? { ...x, qty: Math.min(20, x.qty + l.qty) } : x));
      // Containers differ from one order type to the next, so the bring-your-own counts start again.
      return cur.map((x) => (x.key === l.key ? { key, productId: x.productId, qty: x.qty, selection: x.selection, ...(x.build ? { build: x.build } : {}), ...(x.note ? { note: x.note } : {}), ...(chId ? { channelId: chId } : {}) } : x));
    });
    setAgreed(null);
  };
  const bump = (l: BagLine, d: number) => {
    const m = byId.get(l.productId);
    if (l.channelId) { setBag((cur) => (l.qty + d <= 0 ? cur.filter((x) => x.key !== l.key) : cur.map((x) => (x.key === l.key ? { ...x, qty: Math.min(20, x.qty + d), ...(x.own ? { own: Math.min(x.own, x.qty + d) } : {}) } : x)))); setAgreed(null); }
    else if (m) (l.build ? addBuild(m, l.build, d, l.note) : addLine(m, l.selection, d, l.note));
    // After a + / − (or removing a line) in the Bag, push the page down so the Total stays visible above the bottom nav.
    window.setTimeout(() => document.getElementById("bag-total")?.scrollIntoView({ behavior: "smooth", block: "nearest" }), 80);
  };
  /** One fewer of an item that has choices: takes one off the line added last. Which choices stay is for the Bag to change. */
  const fewerOf = (m: MenuEntry) => {
    setBag((cur) => {
      const at = cur.map((l, i) => (l.productId === m.id ? i : -1)).filter((i) => i >= 0).pop();
      if (at === undefined) return cur;
      return cur.flatMap((l, i) => (i !== at ? [l] : l.qty > 1 ? [{ ...l, qty: l.qty - 1 }] : []));
    });
    setAgreed(null);
  };
  const addSimple = (m: MenuEntry, d: number) => addLine(m, m.options?.length ? defaultSelection(m.options) : [], d);
  // (Development only, for screenshots: ?bag=3 puts three items in the bag.)
  const devSeeded = useRef(false);
  useEffect(() => {
    const n = import.meta.env.DEV ? Number(params().get("bag") ?? 0) : 0;
    if (!n || devSeeded.current || !menu.length) return;
    devSeeded.current = true;
    menu.slice(0, n).forEach((m) => addLine(m, m.options?.length ? defaultSelection(m.options) : [], 1));
  }, [menu]);

  const [pickupAt, setPickupAt] = useState<number | null>(null);

  async function place() {
    if (!quote?.ok || busy) return;
    setBusy(true);
    setNote(null);
    try {
      const res = await fetch("/api/shop/orders", {
        method: "POST",
        headers: { "content-type": "application/json", ...(member ? { authorization: `Bearer ${localStorage.getItem(LS_MEMBER) ?? ""}` } : {}) },
        body: JSON.stringify({ channelId, outletId: info.outletId, items, customerName: name, customerPhone: phone, spot: tableMode ? spot : "", ...(payMethod === "card" || (payMethod === "paynow" && !info.payments.paynowQr) ? { payOnline: true } : {}), expectedTotalCents: agreed ?? total, ...(!member && keen && keenEmail.trim() ? { keen: { email: keenEmail.trim() } } : {}), ...(pickupAt ? { pickupAt } : {}), ...(payMethod === "credit" && member ? { payWithCredit: true, idempotencyKey: purchaseKey(JSON.stringify({ channelId, items, spot, m: member.id })) } : {}), ...(pointsAsk ? { usePoints: reqPts ?? "max" } : {}), ...(chosen && chosenOk ? { couponId: chosen.id } : {}), ...(promo ? { promoCode: promo.code } : {}) }),
      });
      const j = (await res.json().catch(() => ({}))) as { orderId?: string; orderKey?: string; error?: string; totalCents?: number };
      if (j.orderId) rememberOrderKey(j.orderId, j.orderKey);
      if (res.ok && j.orderId) {
        localStorage.setItem(LS_LAST, j.orderId);
        rememberGuestOrder(j.orderId);
        clearPurchaseKey();
        saveBag(bagKey, [], spot); // the order is placed: do not bring this bag back, but remember the table for the next order
        if (payMethod === "credit") void loadMember(); // the balance has gone down
        if (payMethod === "paynow" && info.payments.paynowQr) {
          // The shop's own PayNow: the order page opens the QR straight away.
          try { sessionStorage.setItem("shop.autoQr", j.orderId); } catch { /* the page still offers the button */ }
        } else if (payMethod === "card" || payMethod === "paynow") {
          // The order exists; now send the customer to the card / PayNow page. If that is unavailable they land on the
          // order's page, which offers to pay again or to pay at the counter.
          const pr = await fetch(`/api/shop/orders/${j.orderId}/pay`, { method: "POST", headers: orderHeaders(j.orderId, { "content-type": "application/json" }), body: JSON.stringify({ method: payMethod }) })
            .then((r) => r.json() as Promise<{ url?: string }>)
            .catch(() => ({}) as { url?: string });
          if (pr.url) {
            location.href = pr.url;
            return;
          }
        }
        go(`/shop/order/${j.orderId}`);
      } else if (res.status === 409 && j.error === "price_changed") {
        setAgreed(j.totalCents ?? null);
        setNote(`Prices changed while you were ordering. The new total is ${formatMoney(j.totalCents ?? 0)}. Tap Pay again to confirm.`);
      } else if (j.error === "slot_not_available") {
        setPickupAt(null);
        setNote(tx("That pickup time is no longer available. Please choose another time."));
      } else if (j.error === "promo_rejected" || j.error === "one_code_or_coupon") {
        setPromo(null);
        setAgreed(null);
        setNote(j.error === "one_code_or_coupon" ? tx("A promo code cannot be used together with a coupon. The code was taken off; tap Pay again.") : tx("The promo code could not be used, so it was taken off. Tap Pay again to continue without it."));
      } else if (j.error === "purchase_in_progress") {
        setNote(tx("Your order is still being placed. Please wait a moment, then tap Pay again. You will not be charged twice."));
      } else if (j.error === "idempotency_key_reused") {
        clearPurchaseKey();
        setNote(tx("Something changed on your order. Please check it and tap Pay again."));
      } else if (j.error === "credit_frozen") {
        setNote(tx("Ordering with credit is paused right now. Please see our staff."));
      } else if (j.error === "not_enough_credit") {
        void loadMember();
        setNote(tx("Not enough credit: {amt} available.", { amt: formatMoney((j as { balanceCents?: number }).balanceCents ?? 0) }));
      } else if (j.error === "sign_in_to_use_credit") {
        setNote(tx("Sign in to pay with your member credit."));
      } else if (res.status === 429) {
        setNote(tx("Too many orders from this device. Please wait a few minutes or order at the counter."));
      } else if (j.error === "coupon_not_available" || j.error === "coupon_not_eligible") {
        setCouponId(null);
        void loadMember();
        setNote(tx("That coupon can't be used on this order. Please check your total and try again."));
      } else if (j.error === "not_enough_points") {
        setUsePoints(false);
        void loadMember();
        setNote(tx("Your points balance changed. Please check your total and try again."));
      } else if (res.status === 400 && (j as { productId?: string }).productId) {
        // The server refused one line (sold out, or a choice that no longer exists). Refresh the menu, which also drops
        // the dead line, then take the customer to their bag with the item named.
        const name = byId.get((j as { productId?: string }).productId!)?.name ?? tx("An item");
        recheck();
        setScreen("bag");
        setNote(tx("{x} in your bag has changed or is no longer available. Please check your bag, then pay again.", { x: name }));
      } else {
        setNote(tx("We couldn't place your order. Please try again, or order at the counter."));
      }
    } catch {
      setNote(tx("We lost the connection, so we cannot tell if your order went through. Tap Pay again: you will not be charged twice."));
    } finally {
      setBusy(false);
    }
  }

  const last = localStorage.getItem(LS_LAST);
  const phoneOk = /^[+\d][\d\s-]{5,19}$/.test(phone) && phone.replace(/\D/g, "").length >= 8;
  const needle = (search ?? "").trim().toLowerCase();
  const shown = menu.filter((m) => !needle || itemMatches(m, needle));
  // The whole menu is one list under category headings. The category rail jumps to a heading and lights the one in view.
  const sections: Array<{ c: string | null; items: MenuEntry[] }> = needle ? [{ c: null, items: shown }] : categories.slice(1).map((c) => ({ c, items: shown.filter((m) => m.category === c) })).filter((g) => g.items.length);
  const catCounts = new Map(categories.slice(1).map((c) => [c, menu.filter((m) => m.category === c).length]));
  const jumpTo = (c: string) => {
    setCategory(c);
    if (searchCleared && search !== null && !search.trim()) { setSearch(null); setSearchCleared(false); }
    const rail = document.querySelector<HTMLElement>(".shop-chips");
    const railBottom = rail?.getBoundingClientRect().bottom ?? 0;
    const target = c === "All" ? document.querySelector<HTMLElement>(".shop-list") : document.querySelector<HTMLElement>(`.cat-section[data-cat="${CSS.escape(c)}"]`);
    if (target) window.scrollTo({ top: Math.max(0, target.getBoundingClientRect().top + window.scrollY - railBottom - 2), behavior: "smooth" });
  };
  const dine = channel?.kind === "dine_in";
  // Quick service has no table at all; table service needs one.
  const tableMode = dine && info.serviceMode !== "qsr";
  // Table service with a shared tab (Spec 12, 13): a dine-in order is a round on the table's tab; payment happens on the tab.
  const [tabCfg, setTabCfg] = useState<{ tabService: boolean } | null>(null);
  useEffect(() => { void fetch(`/api/shop/tab/settings${info.outletId ? `?outlet=${encodeURIComponent(info.outletId)}` : ""}`).then((r) => (r.ok ? r.json() : null)).then(setTabCfg).catch(() => undefined); }, [info.outletId]);
  const tabMode = !!tabCfg?.tabService && dine && !!spot;
  useEffect(() => { if (tabMode) setBag((cur) => (cur.some((l) => l.channelId) ? backToOrder(cur) : cur)); }, [tabMode]);
  const memberToken = member ? localStorage.getItem(LS_MEMBER) : null;
  const tab = useTab(info.outletId, spot, tabMode, memberToken);
  const [joining, setJoining] = useState(false);
  const [joinFailed, setJoinFailed] = useState(false);
  const placeRound = async () => {
    if (!tab.session || !quote?.ok || busy) return;
    setBusy(true);
    setNote(null);
    try {
      const res = await fetch("/api/shop/orders", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ channelId, outletId: info.outletId, items, customerName: tab.view?.me?.name ?? "", customerPhone: "", spot, expectedTotalCents: agreed ?? total, tab: { participantId: tab.session.participantId, token: tab.session.token } }) });
      const j = (await res.json().catch(() => ({}))) as { orderId?: string; orderKey?: string; error?: string; totalCents?: number };
      if (j.orderId) rememberOrderKey(j.orderId, j.orderKey);
      if (res.ok && j.orderId) {
        saveBag(bagKey, [], spot);
        setBag([]);
        await tab.refresh();
        setScreen("tab");
      } else if (res.status === 409 && j.error === "price_changed") {
        setAgreed(j.totalCents ?? null);
        setNote(`Prices changed while you were ordering. The new total is ${formatMoney(j.totalCents ?? 0)}. Tap Add to Tab again to confirm.`);
      } else if (res.status === 401 || res.status === 409) {
        setNote(j.error === "tab_closed" ? tx("This table's bill has been paid and closed. Scan the table's code to start a new one.") : tx("Please join the table first."));
      } else setNote(tx("Your order could not be sent. Please try again."));
    } finally {
      setBusy(false);
    }
  };
  const spotText = dine ? spotLabel(spot) || tx("Add table") : tx("Pickup counter");
  const loadingMember = memberPending && !member;
  const who = member ? member.name || (member.email ?? member.phone ?? "Member").split("@")[0] : loadingMember ? "\u00A0" : t("guestW", "Guest");
  const canOrder = !!quote?.ok && (!!member || (!info.membersOnly && guestOk)) && phoneOk;
  const navActive = screen === "rewards" ? "rewards" : screen === "account" ? "account" : "order";

  /* ---- shared pieces ---- */
  const header = (noSpot: boolean) => (
    <header className="shop-top">
      <div className="shop-left">
        <span className="shop-greet">{greeting()}</span>
        <b className="shop-name">{who}</b>
        <button className="shop-chip" onClick={() => setLangOpen(true)} aria-label={`${t("language", "Language")} — ${LANGS.find((l) => l.code === lang())!.native}`}><Icon name="globe" size={15} /><span>{shortLabel()}</span></button>
      </div>
      <div className="shop-logo">{(() => { const logo = b.logoUrl ? <img src={b.logoUrl} alt={info.name} /> : <b>{info.name}</b>; return tabMode && tab.session ? <PageBell logo={logo} view={tab.view} session={tab.session} onPaged={() => void tab.refresh()} /> : logo; })()}</div>
      <div className="shop-meta">
        {tabMode && tab.session && tab.view && !noSpot && (
          <button className="shop-table on" onClick={() => setScreen("tab")} aria-label={tx("Table bill")}><Icon name="ticket" size={16} />{tab.view.closed ? tx("Paid") : formatMoney(tab.view.totals.remainingCents)}</button>
        )}
        {tableMode && !noSpot && !(tabMode && tab.session) && (
          <button className={`shop-table ${spot ? "on" : ""}`} disabled={tableLocked} style={tableLocked ? { opacity: 1, cursor: "default" } : undefined} onClick={() => setTableEdit((v) => !v)} aria-label={tableLocked ? spot : "Change table"}>
            <Icon name="table" size={16} />{spotLabel(spot) || tx("Add table")}
          </button>
        )}
        {!tableMode && !noSpot && <span className="shop-spot-label"><Icon name={dine ? "cutlery" : "bag"} size={16} />{dine ? t("dineIn", "Dine in") : t("takeAway", "Take away")}</span>}
        {loadingMember ? (
          <span className="shop-pts" aria-hidden="true">&nbsp;<br />&nbsp;</span>
        ) : member ? (
          rewardsOn ? (config.rewards.pointsEnabled && <span className="shop-pts">{member.pointsBalance.toLocaleString()} points</span>) : <span className="shop-pts">{formatMoney(credit)} {tx("credit")}</span>
        ) : guestRewards ? (
          <button className="shop-pts link" onClick={() => setScreen("login")}>{t("signUpNow", "Sign up now")}<br /><WelcomeLine points={rewardsOn ? config.rewards.welcomePoints : 500} voucherCents={rewardsOn ? config.rewards.welcomeVoucherCents : 200} /></button>
        ) : (
          <button className="shop-pts link" onClick={() => setScreen("login")}>{t("signInW", "Sign in")}<br />{tx("to pay with credit")}</button>
        )}
        {stores && stores.length > 1 ? (
          <button className="shop-outlet" onClick={() => setStoresOpen(true)} aria-label={tx("Choose an outlet")}><Icon name="pin" size={13} />{info.outletName} ▾</button>
        ) : (
          <span className="shop-outlet"><Icon name="pin" size={13} />{info.outletName}</span>
        )}
      </div>
    </header>
  );
  /** "Dine in · Table 12 · 9% service charge applies" / "Take away · Pickup counter · No service charge": mode, spot and what it means for the bill. */
  const contextText = (): string | null => {
    if (!channel) return null;
    const spotPart = dine ? (spotLabel(spot) || null) : tx("Pickup counter");
    const svc = (channel.serviceCharge ?? dine) && config.pricing.serviceOn !== false && config.pricing.serviceRate > 0
      ? tx("{pct}% service charge applies", { pct: Math.round(config.pricing.serviceRate * 1000) / 10 })
      : tx("No service charge");
    return [channel.name, spotPart, svc].filter(Boolean).join(" · ");
  };
  const ctxLine = contextText();
  const seg = channels.length < 2 ? null : (
    <>
    <div className="shop-seg">
      {channels.map((c) => <button key={c.id} className={c.id === channelId ? "on" : ""} onClick={() => { setChannelId(c.id); setAgreed(null); }}><Icon name={channelIcon(c.kind)} size={19} />{c.kind === "dine_in" ? t("dineIn", c.name) : c.kind === "takeaway" ? t("takeAway", c.name) : c.name}</button>)}
    </div>
    {ctxLine && <p className="e2e-note sum-context" style={{ margin: "6px 0 0" }}>{ctxLine}</p>}
    </>
  );
  const pageHead = (title: string, opts: { seg?: boolean } = {}) => (
    <div className="shop-headwrap">
      {header(true)}
      {opts.seg && seg}
      <h2 className="page-title">{title}</h2>
    </div>
  );
  const back = (label: string, to: Screen) => <button className="e2e-back" onClick={() => setScreen(to)}><Icon name="chevL" size={16} /> {label}</button>;
  const noteEl = note && <div className="shop-note">{note}</div>;

  const totalsRows = (q2: NonNullable<typeof quote> & { ok: true }) => (
    <>
      <div className="sum-row"><span className="k">{t("itemsSubtotal", "Items subtotal")}</span><span className="v"><RollMoney cents={q2.priced.subtotal} /></span></div>
      {q2.promos.map((p) => (p.savingCents > 0 ? <div className="sum-row neg" key={p.promotionId}><span className="k">{p.name}</span><span className="v">−<RollMoney cents={p.savingCents} /></span></div> : null))}
      {q2.priced.voucherDiscount > 0 && <div className="sum-row neg"><span className="k">{tx("Voucher")}</span><span className="v">−<RollMoney cents={q2.priced.voucherDiscount} /></span></div>}
      {q2.priced.couponDiscount > 0 && <div className="sum-row neg"><span className="k">{chosen?.title ?? "Coupon / voucher"}</span><span className="v">−<RollMoney cents={q2.priced.couponDiscount} /></span></div>}
      {q2.priced.pointsDiscount > 0 && <div className="sum-row neg"><span className="k">Points · {q2.priced.pointsUsed.toLocaleString()} pts</span><span className="v">−<RollMoney cents={q2.priced.pointsDiscount} /></span></div>}
      {q2.priced.service > 0 && <div className="sum-row"><span className="k">{t("pmService", "Service charge")} ({Math.round(config.pricing.serviceRate * 1000) / 10}%)</span><span className="v"><RollMoney cents={q2.priced.service} /></span></div>}
      {q2.priced.gst > 0 && <div className="sum-row"><span className="k">GST</span><span className="v"><RollMoney cents={q2.priced.gst} /></span></div>}
      {q2.priced.bcrs > 0 && <div className="sum-row"><span className="k">{t("bcrsDeposit", "BCRS Deposit")} ({tx("+{n}c each", { n: config.pricing.bcrsDepositCents })})</span><span className="v"><RollMoney cents={q2.priced.bcrs} /></span></div>}
      <div className="sum-row grand"><span className="k">{t("total", "Total")}</span><span className="v"><RollMoney cents={shownTotal} /></span></div>
    </>
  );
  /** Take-away packaging on a line: the container the shop adds by itself, and the units the customer brings their own for (never on delivery). */
  const packView = (m: MenuEntry, l: BagLine, options: ChosenOption[] = []) =>
    linePacks({ qty: l.qty, ...(m.pack ? { pack: withOwn(m.pack, Math.min(l.own ?? 0, l.qty)) } : {}), options: withOwnParts(options, l.qty, l.ownParts) })
      .map((s) => ({ part: s.pack.part, of: s.item ? `${s.item}: ` : "", name: s.pack.name, fixed: !!s.pack.fixed, qty: s.qty, units: packUnits(s), own: ownUnits(s), cents: packCents({ qty: s.qty, pack: s.pack }) }));
  const setOwn = (l: BagLine, part: string | undefined, n: number) => { setBag((cur) => cur.map((x) => (x.key !== l.key ? x : part ? { ...x, ownParts: { ...x.ownParts, [part]: Math.max(0, n) } } : { ...x, own: Math.max(0, Math.min(x.qty, n)) || undefined }))); setAgreed(null); };
  const lineView = (l: BagLine) => {
    const m = entryOf(l);
    if (m && l.build && hasBuilder(m.builder)) {
      const pb = priceBuild(m.builder, l.build, m.priceCents);
      if (!pb.ok) return null;
      return { m, r: null, pack: packView(m, l), lineCents: pb.unitCents * l.qty, opts: buildTicketLines(pb, true, formatMoney).map((x) => (x.endsWith(":") ? x : x.trim())).join(" · ").replace(/: · /g, ": "), note: l.note ? `${tx("Special request")}: ${l.note}` : "" };
    }
    const r = m ? resolveOptions(m.options, l.selection) : null;
    if (!m || !r?.ok) return null;
    return { m, r, pack: packView(m, l, r.options), lineCents: (m.priceCents + r.extraCents) * l.qty, opts: optionLines(r.options).join(" · "), note: l.note ? `${tx("Special request")}: ${l.note}` : "" };
  };
  const itemRows = (thumbs: boolean) =>
    bag.map((l) => {
      const v = lineView(l);
      if (!v) return null;
      const img = photo(v.m) ?? b.heroUrl;
      return (
        <div className="sum-row" key={l.key}>
          <span className="k with-thumb">{thumbs && img && <img className="status-thumb" src={img} alt="" />}<span>{itemName(v.m)} × {l.qty}{v.opts && <small className="muted" style={{ display: "block" }}>{v.opts}</small>}{v.note && <small className="muted" style={{ display: "block" }}>{v.note}</small>}{v.pack.map((p) => <Fragment key={p.part ?? ""}>{p.units > 0 && <small className="muted" style={{ display: "block" }}>{p.of}{p.name} × {p.units}{p.cents > 0 ? ` · +${formatMoney(p.cents)}` : ""}</small>}{p.own > 0 && <small className="muted" style={{ display: "block" }}>{p.of}{tx("Bring your own container")} × {p.own}</small>}</Fragment>)}</span></span>
          <span className="v"><RollMoney cents={v.lineCents} /></span>
        </div>
      );
    });
  const detailsCard = (
    <div className="e2e-card">
      <h3>{t("detailsW", "Details")}</h3>
      <div className="sum-row"><span className="k">{t("outletW", "Outlet")}</span><span className="v">{info.outletName}</span></div>
      <div className="sum-row"><span className="k">{t("modeW", "Mode")}</span><span className="v">{channel?.name}{dine ? ` · ${spotLabel(spot) || tx("no table yet")}` : ` · ${tx("Pickup counter")}`}</span></div>
      <div className="sum-row"><span className="k">{t("memberW", "Member")}</span><span className="v">{member ? (rewardsOn ? `${who} · ${member.pointsBalance.toLocaleString()} points` : `${who} · ${formatMoney(credit)} ${tx("credit")}`) : tx("Checkout — Guest")}</span></div>
      {phone && <div className="sum-row"><span className="k">{t("phoneW", "Phone")}</span><span className="v">{phone}</span></div>}
    </div>
  );

  const nav = (
    <nav className="shop-nav" aria-label="Sections">
      {([["order", "basket", screen !== "order" && (count > 0 || (tabMode && !!tab.session && !tab.view?.closed)) ? tx("Add More") : t("order", "Order")], ...(rewardsOn ? [["rewards", "gift", t("rewards", "Rewards")] as const] : []), ["account", "user", t("account", "Account")]] as const).map(([id, ic, label]) => (
        <button key={id} aria-current={navActive === id ? "page" : undefined} onClick={() => setScreen(id)}><Icon name={ic} size={20} /><span>{label}</span></button>
      ))}
    </nav>
  );

  const langSheet = langOpen && (
    <div className="tbl-back" onClick={() => setLangOpen(false)}>
      <div className="tbl-dlg" ref={langBox} role="dialog" aria-modal="true" aria-label={t("language", "Language")} onClick={(e) => e.stopPropagation()}>
        <button className="tbl-x" onClick={() => setLangOpen(false)} aria-label={t("close", "Close")}>✕</button>
        <h3>{t("language", "Language")}</h3>
        <p className="muted">{t("langLead", "Choose the language for this app.")}</p>
        <div className="lang-list">
          <button className="lang-opt" aria-current={langMode() === "auto"} onClick={() => { setLangMode("auto"); setLangOpen(false); }}>
            <Icon name="globe" size={19} /><span className="lang-names"><span className="lang-native">{t("auto", "Auto")}</span><span className="lang-en">{LANGS.find((l) => l.code === detectedLang())!.native} · {LANGS.find((l) => l.code === detectedLang())!.en}</span></span>
            {langMode() === "auto" && <span className="cur">{t("current", "Current")}</span>}
          </button>
          {LANGS.map((l) => (
            <button key={l.code} className="lang-opt" aria-current={langMode() === l.code} onClick={() => { setLangMode(l.code); setLangOpen(false); }}>
              <span className="lang-names"><span className="lang-native">{l.native}</span><span className="lang-en">{l.en}</span></span>
              {langMode() === l.code ? <span className="cur">{t("current", "Current")}</span> : langMode() === "auto" && lang() === l.code ? <span className="cur">{t("autoShort", "Auto")}</span> : null}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
  const tableDialog = tableEdit && tableMode && tableList.length > 0 && !tableLocked && (
    <div className="tbl-back" onClick={() => setTableEdit(false)}>
      <div className="tbl-dlg" ref={tableBox} role="dialog" aria-modal="true" aria-label={tx("Change table")} onClick={(e) => e.stopPropagation()}>
        <button className="tbl-x" onClick={() => setTableEdit(false)} aria-label={t("close", "Close")}>✕</button>
        <h3>{tx("Change table")}</h3>
        <p className="muted">{tx("Your order will be sent to the table you choose.")}</p>
        <div className="tbl-list">
          {tableList.map((x) => (
            <button key={x} className="tbl-opt" autoFocus={x === spot} aria-current={x === spot} onClick={() => { changeTable(x); setTableEdit(false); }}>
              <Icon name="table" size={18} /><span>{spotLabel(x)}</span>{x === spot && <span className="cur">{t("current", "Current")}</span>}
            </button>
          ))}
        </div>
        <button className="tbl-cancel" onClick={() => setTableEdit(false)}>{tx("Cancel")}</button>
      </div>
    </div>
  );
  const walletSheet = wallet && (
    <div className="shop-sheet" role="dialog" aria-modal="true" aria-label={tx("Coupons and vouchers")}>
      <div className="shop-sheet-in" ref={walletBox}>
        <div className="shop-sheet-head"><h2>{tx("Coupons & vouchers")}</h2><button onClick={() => setWallet(false)} aria-label="Close">✕</button></div>
        {!member && (
          <div className="e2e-card wallet-lure">
            <b>{tx("Sign up to use these coupons & vouchers")}</b>
            <p className="muted" style={{ margin: "4px 0 8px" }}>{tx("Members get a welcome gift and can use their coupons at checkout.")}</p>
            {config.rewards.welcomeVoucherCents > 0 && (
              <div className="shop-coupon off">
                <span style={{ flex: 1 }}>{tx("Welcome voucher {amt}", { amt: formatMoney(config.rewards.welcomeVoucherCents) })}<small className="muted" style={{ display: "block" }}>{tx("No minimum spend")}</small></span>
                <button className="slot-act" onClick={() => { setWallet(false); setScreen("login"); }}>{t("signUpBtn", "Sign up")}</button>
              </div>
            )}
            {config.rewards.welcomeVoucherCents <= 0 && <button className="shop-link" onClick={() => { setWallet(false); setScreen("login"); }}>{tx("Sign in to use your coupons & vouchers")}</button>}
          </div>
        )}
        {member && coupons.length === 0 && <p className="muted">{tx("You have no coupons right now.")}</p>}
        {member && (() => {
          const card = (c: CouponView, ok: boolean) => (
            <label key={c.id} className={`shop-coupon ${ok ? "" : "off"}`}>
              <input type="radio" name="coupon" disabled={!ok} checked={couponId === c.id} onChange={() => { setCouponId(c.id); setAgreed(null); }} onClick={() => couponId === c.id && setCouponId(null)} />
              <span>
                {c.title}
                <small className="muted">
                  {c.minSpendCents > 0 ? tx("Min. spend {amt} on items only (before service charge, tax and deposits)", { amt: formatMoney(c.minSpendCents) }) : tx("No minimum spend")}
                  {worthOf(c).limited && ` · ${tx("For particular items only")}`}
                  {!ok && (itemsSubtotal < c.minSpendCents ? ` · ${tx("Add {amt} more in items", { amt: formatMoney(c.minSpendCents - itemsSubtotal) })}` : ` · ${tx("None of its items is in your order")}`)}
                </small>
              </span>
            </label>
          );
          const yes = coupons.filter(usable);
          const no = coupons.filter((c) => !usable(c));
          return (
            <>
              {yes.length > 0 && <h4 className="wallet-h">{tx("Applicable for this order")}</h4>}
              {yes.map((c) => card(c, true))}
              {no.length > 0 && <h4 className="wallet-h">{tx("Not applicable")}</h4>}
              {no.map((c) => card(c, false))}
            </>
          );
        })()}
        <button className="shop-primary" onClick={() => setWallet(false)}>{t("done", "Done")}</button>
      </div>
    </div>
  );

  /* ================= Login ================= */
  if (screen === "login") {
    return (
      <Login
        info={info}
        loginError={loginError}
        welcome={config.rewards.welcomePoints}
        onGuest={() => { sessionStorage.setItem(LS_ENTERED, "1"); setScreen("order"); }}
        onDone={(t) => { localStorage.setItem(LS_MEMBER, t); sessionStorage.setItem(LS_ENTERED, "1"); void loadMember(); setScreen("order"); }}
      />
    );
  }

  /* ================= Order ================= */
  const orderScreen = (
    <>
      <div className="shop-fixedhead" ref={headRef}>
        {header(false)}
        {tableEdit && tableMode && !tableLocked && (
          tableList.length ? null : (
          <div className="shop-tableedit"><input autoFocus value={spot} maxLength={30} placeholder={tx("e.g. Table 12")} onChange={(e) => setSpot(e.target.value)} onKeyDown={(e) => e.key === "Enter" && setTableEdit(false)} /><button onClick={() => setTableEdit(false)}>{t("done", "Done")}</button></div>
          )
        )}
        {seg}
      </div>
      {last && <a className="shop-last" href={`/shop/order/${last}`}>{tx("View my last order →")}</a>}
      {b.heroUrl && (
        <div className="shop-hero">
          <img src={b.heroUrl} alt="" />
          {b.tagline && <span><Icon name="paw" size={16} />{b.tagline}</span>}
        </div>
      )}
      <div className="shop-catalog">
        {/* The merchant's own Special Offer slot (Settings > Prices and menu > Shop look). Empty = no offer box at all, as that screen
            promises; the prototype's sample text showed here until the boss's check on 18 Dec 2026. */}
        {(b.promoTitle || b.promoBody) && (
          <>
            <h2 className="shop-sec">{t("specialOffer", "Special Offer")}</h2>
            <section className="shop-promo">
              {b.promoTitle && <h3>{b.promoTitle}</h3>}
              {b.promoBody && <p>{b.promoBody}</p>}
            </section>
          </>
        )}
        <div className="shop-chips">
          <div className="cats-row">
          <div className="cats">
            {categories.map((c) => <button key={c} aria-pressed={c === category} onClick={() => jumpTo(c)}>{c === "All" ? t("all", "All") : categoryLabel(catalog.categoryNames, c)}<span className="cat-count">{c === "All" ? menu.length : catCounts.get(c)}</span></button>)}
          </div>
          <button className={`search ${search !== null ? "on" : ""}`} aria-label={tx("Search the menu")} aria-expanded={search !== null} onClick={() => { setSearchCleared(false); setSearch((x) => (x === null ? "" : null)); }}><Icon name="search" size={18} /></button>
          </div>
        {search !== null && (
            <div className="search-bar">
              <Icon name="search" size={17} />
              <input className="search-input" type="search" autoFocus autoComplete="off" enterKeyHint="search" placeholder={tx("Search the menu")} aria-label={tx("Search the menu")} value={search} onChange={(e) => { setSearch(e.target.value); setSearchCleared(false); }} />
              {search !== "" && <button className="search-clear" aria-label={`${tx("Search the menu")}: ${t("clear", "Clear")}`} onClick={() => { setSearch(""); setSearchCleared(true); }}>&times;</button>}
            </div>
          )}
        </div>
        {noteEl}
        <div className="shop-list">
          {shown.length === 0 && <p className="shop-msg">{tx("No items match your search.")}</p>}
          {sections.map((g) => (
            <div key={g.c ?? "results"} className="cat-section" data-cat={g.c ?? undefined}>
              {g.c && <div className="cat-section-head"><h3>{categoryLabel(catalog.categoryNames, g.c)}</h3><span className="cat-section-count">{g.items.length}</span></div>}
          {(g.c ? bySubcategory(g.items) : g.items.map((item) => ({ item, head: undefined as string | undefined }))).map(({ item: m, head }) => {
            const n = inBag(m.id);
            const img = photo(m);
            const hasOpts = !!m.options?.length || hasBuilder(m.builder) || bag.some((l) => l.productId === m.id && !!l.note);
            const card = (
              <div key={m.id} className={`sc ${n ? "in" : ""} ${m.soldOut ? "out" : ""}`}>
                <div className="sc-photo" onClick={() => { if (!m.soldOut) choose(m, () => setPicking(m)); }}>
                  {img ? <img src={img} alt="" loading="lazy" /> : <span className="sc-noimg" />}
                  {n > 0 && <span className="sc-badge">×{n} {tx("in bag")}</span>}
                </div>
                <div className="sc-main" onClick={() => { if (!m.soldOut) choose(m, () => setPicking(m)); }}>
                  <b>{itemName(m)}</b>
                  <span className="muted">{m.description ?? m.subcategory ?? m.category}</span>
                  <span className="sc-price">{m.soldOut ? "Sold out" : cardPrice(m, isCombo(m.options) ? comboSaving(m.priceCents, m.options, (id) => menu.find((x) => x.id === id)?.priceCents ?? null) : 0)}{!m.soldOut && m.listPriceCents !== undefined && <em className="bcrs-badge" title={tx("Member price")}>{tx("Member price")} · <s>{formatMoney(m.listPriceCents)}</s></em>}{!m.soldOut && m.bcrs && <em className="bcrs-badge"><Icon name="can" size={11} />+{config.pricing.bcrsDepositCents}c BCRS Deposit</em>}</span>
                </div>
                {!m.soldOut && (
                  <div className="sc-act">
                    {n > 0 ? (
                      // The same capsule for every item in the bag. With choices (Hot / Iced, extras) the + opens the chooser again and the − takes one off the last one added.
                      <span className="sc-step"><button className="minus" aria-label={`Fewer ${m.name}`} onClick={() => (hasOpts ? fewerOf(m) : addSimple(m, -1))}>−</button><b>{n}</b><button className="plus" aria-label={`More ${m.name}`} onClick={() => (hasOpts ? setPicking(m) : addSimple(m, 1))}>+</button></span>
                    ) : (
                      <button className="sc-add" aria-label={`Add ${m.name}`} onClick={() => choose(m, () => (hasOpts ? setPicking(m) : addSimple(m, 1)))}>+</button>
                    )}
                  </div>
                )}
              </div>
            );
            // An item that is already in the bag slides left to take it out, like the prototype. That removes every variant of it.
            const row = n > 0 ? <SwipeRow key={m.id} label={m.name} onRemove={() => { setBag((cur) => cur.filter((x) => x.productId !== m.id)); setAgreed(null); }}>{card}</SwipeRow> : card;
            // The first item of a subcategory carries its heading.
            return head ? <Fragment key={m.id}><h4 className="subcat-head">{categoryLabel(catalog.categoryNames, subcategoryKey(m.category, head), () => head)}</h4>{row}</Fragment> : row;
          })}
            </div>
          ))}
        </div>
      </div>
      {count > 0 && (
        <button className="shop-bar" onClick={() => setScreen("bag")}>
          <Icon name="bag" size={20} /><span>{tx(count > 1 ? "View bag · {n} items" : "View bag · {n} item", { n: count })}</span>
          <span className="amt"><i className="div" /><b><RollMoney cents={total} /></b><Icon name="arrowR" size={18} /></span>
        </button>
      )}
    </>
  );

  /* ================= Rewards ================= */
  const rewardsScreen = (
    <>
      {pageHead(tx("Your rewards"))}
      <div className="scroll-body shop-body">
        {!member ? (
          <div className="e2e-card">
            <h3>{t("guestRewardsT", "Rewards are for members")}</h3>
            <p className="e2e-sub" style={{ textAlign: "left", margin: 0 }}>{tx("Members earn points on every order and redeem them for money off. Sign up free to start earning.")}</p>
            {earnPts > 0 && <div className="ready-banner" role="status">{tx("Sign up to earn {n} points on this order", { n: earnPts.toLocaleString() })}</div>}
            <button className="e2e-cta" onClick={() => setScreen("login")}><span>{t("signUpBtn", "Sign up")}</span><Icon name="arrowR" size={19} /></button>
            <button className="e2e-cta queue-btn" onClick={() => setScreen("order")}><span>{t("backToOrder", "Back to Order")}</span><Icon name="arrowR" size={19} /></button>
          </div>
        ) : (
          <>
            <div className="member-card">
              <div className="member-top">
                <span className="avatar">{b.logoUrl ? <img src={b.logoUrl} alt="" /> : <Icon name="user" size={26} />}</span>
                <div className="member-main">
                  <div className="name">{who}</div>
                  {config.rewards.pointsEnabled && <div className="pts-stack"><span className="pts-line"><b>{member.pointsBalance.toLocaleString()}</b><span>{t("points", "points")}</span></span><span className="pts-worth">{tx("{amt} worth", { amt: formatMoney(member.pointsBalance) })}</span>{pointsExpireAt && member.pointsBalance > 0 && <span className="pts-worth">{tx("Expire {date} unless you earn more", { date: new Date(pointsExpireAt).toLocaleDateString() })}</span>}</div>}
                </div>
              </div>
            </div>
            {stamps && (
              <div className="stamp-panel">
                <div className="panel-head"><h3>{tx("Your stamp card")}</h3></div>
                <div className="stamp-type-name">{stamps.rewardTitle}</div>
                <div className="shop-stamps" aria-label={`Stamp card ${stamps.count} of ${stamps.target}`}><span>{Array.from({ length: stamps.target }, (_, i) => <i key={i} className={i < stamps.count ? "on" : ""} />)}</span></div>
                <div className="stamp-progress"><div className="big">{stamps.count} / {stamps.target} stamps</div>
                  <div className="sub">{stamps.target - stamps.count > 0 ? tx("{n} more to unlock {title}", { n: stamps.target - stamps.count, title: stamps.rewardTitle }) : tx("Ready — {title}", { title: stamps.rewardTitle })}{stamps.minPaidCents > 0 ? tx(" · orders of {amt}+", { amt: formatMoney(stamps.minPaidCents) }) : ""}{stamps.byItem ? tx(" · one stamp for each qualifying item") : ""}{stamps.expiresAt && stamps.count > 0 ? tx(" · stamps expire {date}", { date: new Date(stamps.expiresAt).toLocaleDateString() }) : ""}</div></div>
              </div>
            )}
            <div className="coupon-head"><h3>{tx("Coupons & points")}</h3></div>
            <div className="reward-slots">
              {rewardSlots(false)}
            </div>
          </>
        )}
      </div>
    </>
  );

  function rewardSlots(inBagScreen: boolean) {
    const n = coupons.length;
    return (
      <>
        <div className="reward-slot">
          <span className="ric" style={{ color: "var(--red)" }}><Icon name="ticket" size={26} /></span>
          <span className="reward-copy slot-scroll"><span className="t">{t("walletEntryT", "Coupon(s) / voucher(s)")}</span><span className="d">{chosen && chosenOk ? tx("{title} applied · ", { title: chosen.title }) : ""}{tx("{n} in your wallet", { n })}</span></span>
          <span className="slot-actions">
            {chosen && chosenOk && <button className="slot-act remove" onClick={() => { setCouponId(null); setAgreed(null); }}>{t("removeW", "Remove")}</button>}
            <button className="slot-act" onClick={() => setWallet(true)}>{n > 0 ? tx("View") : tx("Details")}</button>
          </span>
        </div>
        {config.rewards.pointsEnabled && (
          <div className={`reward-slot ${usePoints && canUsePoints ? "is-on" : ""}`}>
            <span className="ric" style={{ color: "var(--orange-dark)" }}><Icon name="stack" size={26} /></span>
            <span className="reward-copy slot-scroll">
              <span className="t">{pointsAsk && quote?.ok ? tx("{pts} points = {amt} off", { pts: quote.priced.pointsUsed.toLocaleString(), amt: formatMoney(quote.priced.pointsDiscount) }) : tx("Points — 100 points = S$1 off")}</span>
              <span className="d">{canUsePoints ? (reqPts !== null ? tx("You chose {a} of the {b} points this order can use.", { a: reqPts.toLocaleString(), b: maxPts.toLocaleString() }) : tx("You have {n} points. Using points redeems all you can use on this order.", { n: member!.pointsBalance.toLocaleString() })) : tx("You have {n} points ({min} needed to use them).", { n: (member?.pointsBalance ?? 0).toLocaleString(), min: config.pricing.minPointsRedeem })}</span>
            </span>
            <span className="slot-actions">
              {pointsAsk ? (
                <>
                  {inBagScreen && maxPts > minPts && <button className="slot-act" onClick={() => setPEdit(true)}>{t("editW", "Edit")}</button>}
                  <button className="slot-act remove" onClick={() => { setUsePoints(false); setAgreed(null); }}>{t("removeW", "Remove")}</button>
                </>
              ) : (
                <button className={`slot-act ${canUsePoints && inBagScreen ? "" : "is-disabled"}`} disabled={!canUsePoints || !inBagScreen} onClick={() => { setUsePoints(true); setAgreed(null); }}>{t("usePointsBtn", "Use points")}</button>
              )}
            </span>
          </div>
        )}
      </>
    );
  }

  /* ================= Account ================= */
  const payName = (m: string) => (m === "card" ? tx("Card") : m === "paynow" ? "PayNow" : tx("Cash on pickup"));
  /** The member's saved way to pay, when this shop takes it: shown on the summary and pre-selected at payment (specification 9.5). */
  const savedHere = !!member && (savedPay === "counter" || ((savedPay === "card" || savedPay === "paynow") && info.payments.online && info.payments.methods.includes(savedPay)));
  const acctRow = (ic: keyof typeof ICONS, title: string, desc: string, onClick: () => void) => (
    <button className="acct-row" onClick={onClick}><span className="aic"><Icon name={ic} size={21} /></span><span className="at">{tx(title)}{desc && <span className="ad">{tx(desc)}</span>}</span><span className="chev"><Icon name="chevR" size={16} /></span></button>
  );
  // The member card sits with the header and the Account title: they stay put, and only the lists below scroll.
  const acctMemberCard = (
    <div className="member-card">
      <div className="member-top">
        <span className="avatar">{b.logoUrl ? <img src={b.logoUrl} alt="" /> : <Icon name="user" size={26} />}</span>
        {member ? (
          <div className="member-main">
            <div className="name">{who}</div>
            {member.phone && <div className="acct-phone">{member.phone}</div>}
            <div className="pts-stack"><span className="pts-line"><b><RollMoney cents={credit} /></b><span>{tx("credit")}</span></span></div>
            {config.rewards.pointsEnabled && <div className="pts-stack"><span className="pts-line"><b>{member.pointsBalance.toLocaleString()}</b><span>{t("points", "points")}</span></span><span className="pts-worth">{tx("{amt} worth", { amt: formatMoney(member.pointsBalance) })}</span>{pointsExpireAt && member.pointsBalance > 0 && <span className="pts-worth">{tx("Expire {date} unless you earn more", { date: new Date(pointsExpireAt).toLocaleDateString() })}</span>}</div>}
          </div>
        ) : (
          <div className="member-main">
            <div className="name">{t("guestW", "Guest")}</div>
            <div className="pts-stack"><span className="pts-line" style={{ fontSize: 14, lineHeight: "18px", fontWeight: 600 }}>{!guestRewards ? tx("Sign in to pay with your member credit") : earnPts > 0 ? tx("Sign up to earn {n} points on this order", { n: earnPts.toLocaleString() }) : tx("Sign up to earn points on this order")}</span></div>
            <button className="history" onClick={() => setScreen("login")}>{t("signUpBtn", "Sign up")} <Icon name="chevR" size={14} /></button>
          </div>
        )}
        <div className="member-soon is-brand"><span className="k">{t("member", "Member")}</span><span className="v">{info.name}</span><span className="d">{info.outletName}</span></div>
      </div>
    </div>
  );
  const accountScreen = (
    <>
      <div className="acct-fixed">{pageHead(t("account", "Account"))}<div className="acct-fixed-card">{acctMemberCard}</div></div>
      <div className="scroll-body shop-body">
        {/* "My table bill": a stable way back to the table's bill. Dine-in, a tab with lines, something still to pay, and this phone is on it (Spec 12.8). */}
        {tabMode && tab.session && tab.view && tab.view.rounds.length > 0 && tab.view.totals.remainingCents > 0 && !tab.view.closed && (
          <button className="sum-link-row" onClick={() => setScreen("tab")}><span className="sl-ic"><Icon name="ticket" size={21} /></span><span className="sl-t">{tx("My table bill")}<span className="sl-d">{spotLabel(tab.view.spot)} · {formatMoney(tab.view.totals.remainingCents)}</span></span><span className="chev"><Icon name="chevR" size={16} /></span></button>
        )}
        {acctPanel === "profile" ? (
          <>
            <button className="e2e-back" onClick={() => setAcctPanel(null)}><Icon name="chevL" size={16} /> {tx("Back to Account")}</button>
            <div className="e2e-card">
              <h3>{t("profile", "Profile details")}</h3>
              {member ? (
                <>
                  {member.email && <div className="sum-row"><span className="k">{t("emailW", "Email")}</span><span className="v">{member.email}</span></div>}
                  <div className="e2e-field"><label htmlFor="pf-name">{t("displayNameL", "Display name")}</label><input className="e2e-input" id="pf-name" value={editName} maxLength={40} onChange={(e) => { setEditName(e.target.value); setProfileMsg(null); }} /></div>
                  <div className="e2e-field"><label htmlFor="pf-phone">{t("phoneW", "Phone")}</label><input className="e2e-input" id="pf-phone" type="tel" value={editPhone} maxLength={20} onChange={(e) => { setEditPhone(e.target.value); setProfileMsg(null); }} /></div>
                  {profileMsg && <p className="e2e-note" role="status">{profileMsg}</p>}
                  <button className="e2e-cta" onClick={() => void saveProfile()}><span>{tx("Save changes")}</span><Icon name="check" size={19} /></button>
                </>
              ) : (
                <>
                  <div className="sum-row"><span className="k">{t("signedInAs", "Signed in as")}</span><span className="v">{t("guestW", "Guest")}</span></div>
                  <p className="e2e-sub" style={{ textAlign: "left", margin: "8px 0" }}>{tx("You are browsing as a guest, so there is no profile yet. Sign up to save your name, phone and email, and to earn points on your orders.")}</p>
                  {guestRewards ? (earnPts > 0 && <div className="ready-banner" role="status">{tx("Sign up to earn {n} points on this order", { n: earnPts.toLocaleString() })}</div>) : <div className="ready-banner" role="status">{tx("Sign in to pay with your member credit")}</div>}
                  <button className="e2e-cta" onClick={() => setScreen("login")}><span>{t("signUpBtn", "Sign up")}</span><Icon name="arrowR" size={19} /></button>
                </>
              )}
            </div>
          </>
        ) : acctPanel === "notif" ? (
          <>
            <button className="e2e-back" onClick={() => setAcctPanel(null)}><Icon name="chevL" size={16} /> {t("backToAccount", "Back to Account")}</button>
            <div className="acct-sec" style={{ marginLeft: 4 }}>{t("notifications", "Notifications")}</div>
            <div className="acct-list" style={{ marginLeft: 0, marginRight: 0 }}>
              {!member ? (
                <p className="e2e-sub" style={{ textAlign: "left", padding: "10px 14px" }}>{t("notifGuest", "Sign in to see updates about your orders.")}</p>
              ) : history === null ? (
                <p className="e2e-sub" style={{ textAlign: "left", padding: "10px 14px" }}>{t("loadingW", "Loading…")}</p>
              ) : history.length === 0 ? (
                <p className="e2e-sub" style={{ textAlign: "left", padding: "10px 14px" }}>{t("notifNone", "No updates yet. Updates about your orders will show here.")}</p>
              ) : (
                history.slice(0, 15).map((o) => (
                  <a key={o.orderId} className="acct-row" href={`/shop/order/${o.orderId}`}>
                    <span className="aic"><Icon name="bell" size={21} /></span>
                    <span className="at">{orderLabel(o)} — {STATUS_TEXT[o.status].title.split(":")[0]}<span className="ad">{o.channelName ?? tx("Order")}{o.spot ? ` · ${spotLabel(o.spot)}` : ""} · {tx(o.itemCount === 1 ? "{n} item" : "{n} items", { n: o.itemCount })}</span></span>
                    <span className="ad" style={{ flex: "none" }}>{new Date(o.at).toLocaleDateString()}</span>
                  </a>
                ))
              )}
            </div>
          </>
        ) : acctPanel === "prefs" ? (
          <>
            <button className="e2e-back" onClick={() => setAcctPanel(null)}><Icon name="chevL" size={16} /> {t("backToAccount", "Back to Account")}</button>
            <div className="e2e-card">
              <h3>{t("preferences", "Preferences")}</h3>
              <button className="sum-link-row" onClick={() => setLangOpen(true)}><span className="sl-ic"><Icon name="globe" size={21} /></span><span className="sl-t">{t("language", "Language")}<span className="sl-d">{t("langLeadShort", "App language")}</span></span><span className="sl-v">{LANGS.find((l) => l.code === lang())!.native}{langMode() === "auto" ? ` · ${t("autoShort", "Auto")}` : ""}</span><span className="chev"><Icon name="chevR" size={16} /></span></button>
              {/* Order updates: the browser alert when an order is ready. It does nothing by email. Offers & rewards news only shows where rewards are on, so it never promises what this shop does not send. */}
              <div className="pref-row">
                <span className="pref-t"><b>{t("prefNotifT", "Order updates")}</b><small>{t("prefNotifD", "Get notified when your order moves to Preparing and Ready.")}</small></span>
                <button type="button" role="switch" aria-checked={orderUpdatesOn} className={`set-switch ${orderUpdatesOn ? "is-on" : ""}`} onClick={() => { const next = !orderUpdatesOn; localStorage.setItem(LS_ORDER_UPDATES, next ? "1" : "0"); setOrderUpdatesOn(next); if (member) void savePref("orderUpdates", next); }}>
                  <span className="sw-word">{orderUpdatesOn ? t("onW", "On") : t("offW", "Off")}</span><span className="sw-track"><span className="sw-knob" /></span>
                </button>
              </div>
              {guestRewards && (() => {
                // A member's choice is kept with their account; a guest's is kept on this device.
                const promosOn = member ? member.prefs?.promos === true : guestPromo;
                return (
                  <div className="pref-row">
                    <span className="pref-t"><b>{t("prefPromoT", "Offers & rewards news")}</b><small>{t("prefPromoD", "New promotions, coupons and stamp-card news from this outlet.")}</small></span>
                    <button type="button" role="switch" aria-checked={promosOn} className={`set-switch ${promosOn ? "is-on" : ""}`} onClick={() => { if (member) void savePref("promos", !promosOn); else { const next = !guestPromo; setGuestPromo(next); try { localStorage.setItem("shop.guestPromo", next ? "1" : "0"); } catch { /* not kept */ } } }}>
                      <span className="sw-word">{promosOn ? t("onW", "On") : t("offW", "Off")}</span><span className="sw-track"><span className="sw-knob" /></span>
                    </button>
                  </div>
                );
              })()}
            </div>
          </>
        ) : acctPanel === "help" ? (
          <>
            <button className="e2e-back" onClick={() => setAcctPanel(null)}><Icon name="chevL" size={16} /> {tx("Back to Account")}</button>
            <div className="e2e-card">
              <h3>{tx("Help & support")}</h3>
              <div className="sum-row"><span className="k">{t("outletW", "Outlet")}</span><span className="v">{info.name} · {info.outletName}</span></div>
              <div className="sum-row" style={{ display: "block" }}><span className="k" style={{ fontWeight: 700, color: "var(--ink)" }}>{tx("How do I collect my order?")}</span><span className="ad" style={{ display: "block", marginTop: 2, fontSize: 12 }}>{tx("Your collection number is the last 5 digits of the phone number you ordered with. Watch for it on the counter screen.")}</span></div>
              <div className="sum-row" style={{ display: "block" }}><span className="k" style={{ fontWeight: 700, color: "var(--ink)" }}>{t("helpQ2", "How do points work?")}</span><span className="ad" style={{ display: "block", marginTop: 2, fontSize: 12 }}>{tx("Members earn points on every order. 100 points = S$1 off a later order — apply points in the Bag before you check out.")}</span></div>
              <div className="sum-row" style={{ display: "block" }}><span className="k" style={{ fontWeight: 700, color: "var(--ink)" }}>{tx("Can I cancel my order?")}</span><span className="ad" style={{ display: "block", marginTop: 2, fontSize: 12 }}>{tx("Only before you pay. From the Order Status screen you can cancel an unpaid order any time before preparation starts. Once an order is paid, it cannot be cancelled in the app.")}</span></div>
              {info.contact?.address && <div className="sum-row"><span className="k">{tx("Address")}</span><span className="v">{info.contact.address}</span></div>}
              {info.contact?.hours && <div className="sum-row"><span className="k">{tx("Opening hours")}</span><span className="v">{info.contact.hours}</span></div>}
              {info.contact?.phone && <div className="sum-row"><span className="k">{tx("Call us")}</span><span className="v"><a className="help-tel" href={`tel:${info.contact.phone.replace(/[^+\d]/g, "")}`}>{info.contact.phone}</a></span></div>}
              <p className="e2e-note">{tx("Still need help? Please ask at the counter and we will sort it out.")}</p>
            </div>
          </>
        ) : (
          <>
            <div className="acct-sec">{t("myAccount", "My account")}</div>
            <div className="acct-list">
              {acctRow("user", t("profile", "Profile details"), "Name, phone and email on this account", () => { setEditName(member?.name ?? ""); setEditPhone(member?.phone ?? ""); setProfileMsg(null); setAcctPanel("profile"); })}
              {acctRow("card", t("payment", "Payment methods"), savedPay ? `${payName(savedPay)} · ${tx("saved — reused at checkout")}` : "Cards and wallets for checkout", () => setAcctPanel((p) => (p === "pay" ? null : "pay")))}
              {acctRow("pin", t("addresses", "Addresses"), savedAddr || "Saved pickup and delivery addresses", () => { setAddrEdit(""); setAcctPanel((p) => (p === "addr" ? null : "addr")); })}
              {acctRow("bell", t("notifications", "Notifications"), "Order updates and reward reminders", () => { setAcctPanel("notif"); })}
            </div>
            {acctPanel === "pay" && (
              <div className="acct-panel">
                <h3>{tx("Payment methods")}</h3>
                <p className="e2e-sub" style={{ textAlign: "left", margin: 0 }}>{tx("No card details are stored. The saved method is pre-selected at payment.")}</p>
                {(["card", "paynow", "counter"] as const).map((m) => {
                  const offered = m === "counter" || protoPreview || (info.payments.online && info.payments.methods.includes(m)); // (in the demo preview all three can be saved; at payment only what the shop takes is used)
                  return (
                    <button key={m} className="pay-opt" aria-pressed={savedPay === m && offered} disabled={!offered} style={offered ? undefined : { opacity: 0.55, cursor: "default" }} onClick={() => { setSavedPay(m); try { localStorage.setItem("shop.savedPay", m); } catch { /* not kept */ } if (!info.membersOnly) setPayMethod(m); }}>
                      <span style={{ display: "flex", color: "var(--orange-dark)" }}><Icon name={m === "card" ? "card" : m === "paynow" ? "stack" : "ticket"} size={24} /></span>
                      <span className="pt"><b>{payName(m)}</b><span>{!offered ? tx("Not offered at this shop yet.") : m === "card" ? tx("Saved as your default card payment — no card number kept.") : m === "paynow" ? tx("Saved as your default PayNow payment.") : tx("Saved as your default — pay at the counter.")}</span></span>
                      <span className="radio" />
                    </button>
                  );
                })}
                <button className="popup-close" onClick={() => setAcctPanel(null)} style={{ marginTop: 10 }}>{t("close", "Close")}</button>
              </div>
            )}
            {acctPanel === "addr" && (
              <div className="acct-panel">
                <h3>{tx("Addresses")}</h3>
                <p className="e2e-sub" style={{ textAlign: "left", margin: 0 }}>{tx("The saved address is kept on this device. Tap Home or Office to choose it, or to add or change it.")}</p>
                {(["home", "office"] as const).map((k) => (
                  <button key={k} className="pay-opt" aria-pressed={addrBook.pick === k && !!addrBook[k]} onClick={() => { setAddrEdit(k); setAddrDraft(addrBook[k]); if (addrBook[k]) saveBook({ ...addrBook, pick: k }); }}>
                    <span style={{ display: "flex", color: "var(--orange-dark)" }}><Icon name="pin" size={24} /></span>
                    <span className="pt"><b>{addrLabel(k)}</b><span>{addrBook[k] ? `${addrLabel(k)} — ${addrBook[k]}` : tx("Tap to add an address.")}</span></span>
                    <span className="radio" />
                  </button>
                ))}
                {addrEdit && (
                  <>
                    <input className="e2e-input" style={{ marginTop: 10 }} value={addrDraft} maxLength={120} placeholder={`${addrLabel(addrEdit)}: ${tx("street, unit and postcode")}`} onChange={(e) => setAddrDraft(e.target.value)} />
                    <button className="e2e-cta" style={{ marginTop: 10 }} onClick={() => { const v = addrDraft.trim(); saveBook({ ...addrBook, [addrEdit]: v, pick: v ? addrEdit : addrBook.pick === addrEdit ? "" : addrBook.pick }); setAddrEdit(""); }}><span>{tx("Save address")}</span></button>
                  </>
                )}
                <button className="popup-close" onClick={() => setAcctPanel(null)} style={{ marginTop: 10 }}>{t("close", "Close")}</button>
              </div>
            )}
            <div className="acct-sec">{t("preferences", "Preferences")}</div>
            <div className="acct-list">
              {acctRow("globe", t("language", "Language"), LANGS.find((l) => l.code === lang())!.native + (langMode() === "auto" ? " · " + t("autoShort", "Auto") : ""), () => setLangOpen(true))}
              {acctRow("gear", t("settings", "Settings"), "App preferences", () => setAcctPanel("prefs"))}
              {acctRow("help", "Help & support", "FAQs and contacting the outlet", () => setAcctPanel("help"))}
            </div>
            <div className="acct-sec">{t("orderHistory", "Order history")}</div>
            <div className="order-hist">
              {!member ? (
                (() => {
                  const ids = recentGuestOrders();
                  const all = ids.length ? ids : last ? [last] : [];
                  return all.length ? <>{all.map((id, i) => (
                    <a key={id} className="acct-row" href={`/shop/order/${id}`}><span className="aic"><Icon name="ticket" size={21} /></span><span className="at">{i === 0 ? tx("View my last order") : tx("Earlier order")}<span className="ad">{tx("See its status and items")}</span></span><span className="chev"><Icon name="chevR" size={16} /></span></a>
                  ))}<p className="e2e-sub" style={{ textAlign: "left" }}>{tx("Orders from this phone are kept for 24 hours. Sign up to keep them.")}</p></> : null;
                })()
              ) : history === null ? (
                <p className="e2e-sub" style={{ textAlign: "left" }}>{tx("Loading…")}</p>
              ) : history.length === 0 ? (
                <p className="e2e-sub" style={{ textAlign: "left" }}>{tx("No orders yet.")}</p>
              ) : (
                history.map((o) => (
                  <a key={o.orderId} className="acct-row" href={`/shop/order/${o.orderId}`}>
                    <span className="aic"><Icon name="ticket" size={21} /></span>
                    <span className="at">{orderLabel(o)} — {o.channelName ?? tx("Order")}{o.spot ? ` · ${spotLabel(o.spot)}` : ""}<span className="ad">{STATUS_TEXT[o.status].title.split(":")[0]} · {new Date(o.at).toLocaleDateString()} · {tx(o.itemCount === 1 ? "{n} item" : "{n} items", { n: o.itemCount })}</span></span>
                    <span className="v" style={{ fontWeight: 700 }}>{formatMoney(o.totalCents)}</span>
                  </a>
                ))
              )}
            </div>
            {member ? (
              <button className="signout-btn" onClick={() => void signOut()}><Icon name="logout" size={19} /><span>{t("signOut", "Sign out")}</span></button>
            ) : (
              <button className="signout-btn" onClick={() => setScreen("login")}><Icon name="user" size={19} /><span>{t("signInUp", "Sign up / Sign in")}</span></button>
            )}
          </>
        )}
      </div>
    </>
  );

  /* ================= Points editor ================= */
  const pVal = Math.max(minPts, Math.min(reqPts ?? maxPts, maxPts));
  const pPct = maxPts > minPts ? Math.round(((pVal - minPts) / (maxPts - minPts)) * 100) : 100;
  const choosePts = (n: number) => {
    if (!Number.isFinite(n)) return;
    const v = Math.max(minPts, Math.min(Math.round(n), maxPts));
    setPointsPts(v >= maxPts ? null : v);
    setAgreed(null);
  };
  const pointsEditor = pEdit && pointsAsk && maxPts > 0 && (
    <div className="popup-back" onClick={(e) => { if (e.target === e.currentTarget) setPEdit(false); }}>
      <div className="popup-wrap">
        <div className="popup-card" role="dialog" aria-modal="true">
          <h3>{t("redeemTitle", "Redeem points")}</h3>
          <p className="lead">{t("redeemLead2", "Slide to choose how many points to use on this order.")}</p>
          <div className="popup-rows">
            <div className="popup-row"><span className="k">{t("yourBalance", "Your balance")}</span><span className="v">{member!.pointsBalance.toLocaleString()} {t("points", "points")}</span></div>
            <div className="popup-row"><span className="k">{t("maxClaim", "Most this order can use")}</span><span className="v">{maxPts.toLocaleString()} {t("points", "points")}</span></div>
          </div>
          <p className="hist-note" style={{ margin: "6px 0 8px" }}>{t("redeemNote2", "100 points = S$1 off. Any points you don't use stay in your balance.")}</p>
          <div className="pedit-slider-box">
            <span className="pedit-val"><span className="n">{pVal.toLocaleString()} {t("points", "points")}</span><br /><span className="d">= <RollMoney cents={pVal} /> {t("offOrder", "off this order")}</span></span>
            <input type="range" className="pedit-slider" min={minPts} max={maxPts} step={1} value={pVal} onChange={(e) => choosePts(Number(e.target.value))} style={{ background: `linear-gradient(90deg,var(--orange) ${pPct}%,#e9dec9 ${pPct}%)` }} aria-label={t("redeemSliderAria", "Points to redeem")} />
            <div className="pedit-scale"><span>{minPts.toLocaleString()}</span><span>{t("maxW", "Max")} {maxPts.toLocaleString()}</span></div>
          </div>
          <button className="pedit-all" aria-expanded={pEditAmt} onClick={() => setPEditAmt(!pEditAmt)}>{t("editAmount", "Edit amount")}</button>
          {pEditAmt && <div className="pedit-amt-row"><input className="qty-input" type="number" inputMode="numeric" min={minPts} max={maxPts} step={1} value={pVal} onChange={(e) => choosePts(Number(e.target.value))} aria-label={t("redeemExactAria", "Exact points to redeem")} /><span className="pedit-amt-unit">{t("points", "points")} · = <RollMoney cents={pVal} /> {t("offShort", "off")}</span></div>}
          <button className="pedit-all" onClick={() => { setPointsPts(null); setAgreed(null); }}>{t("redeemMax", "Redeem maximum")} · {maxPts.toLocaleString()} {t("points", "points")}</button>
          <button className="popup-close" onClick={() => setPEdit(false)}>{t("done", "Done")}</button>
        </div>
      </div>
    </div>
  );

  // Points are spent on the order, but a line they cover completely shows S$0.00 with its original price in a framed pill (never a strikethrough).
  const coveredLines = (() => {
    const covered = new Set<string>();
    let left = quote?.ok ? quote.priced.pointsDiscount : 0;
    for (const l of bag) {
      const lv = lineView(l);
      if (!lv || left < lv.lineCents || lv.lineCents <= 0) break; // covered from the top of the bag, one line at a time, only while a whole line fits
      covered.add(l.key);
      left -= lv.lineCents;
    }
    return covered;
  })();
  const bagBody = (
    <>
      {rewardNote && <div className="shop-note" role="status">{rewardNote} <button className="shop-link" onClick={() => setRewardNote(null)}>{tx("Dismiss")}</button></div>}
      {undo && <div className="undo-toast" role="status"><span>{tx("Item removed")}</span><button className="shop-link" onClick={undoRemove}>{tx("Undo")}</button></div>}
        {bag.map((l) => {
          const v = lineView(l);
          if (!v) return null;
          const img = photo(v.m);
          return (
            <SwipeRow key={l.key} label={itemName(v.m)} onRemove={() => removeLine(l)}>
            <div className="bag-card">
              {img ? <img className="bag-photo" src={img} alt={v.m.name} /> : <span className="bag-photo-ph"><Icon name="paw" size={26} /></span>}
              <div className="bag-copy2">
                <h3 className="bag-name">{itemName(v.m)}</h3>
                {(v.opts || !v.note) && <p className="bag-desc">{v.opts || v.m.description || v.m.category}</p>}
                {v.note && <p className="bag-desc bag-note">{v.note}</p>}
                <div className="bag-pricerow">{coveredLines.has(l.key) ? <><RollMoney cents={0} /> <span className="orig-pill" aria-label={`${tx("Original price")} ${formatMoney(v.lineCents)}`}>{formatMoney(v.lineCents)}</span></> : <RollMoney cents={v.lineCents} />}</div>
                {v.pack.map((p) => (
                  <Fragment key={p.part ?? ""}>
                    {p.units > 0 && <p className="bag-desc">{p.of}{p.name} × {p.units}{p.cents > 0 ? ` · +${formatMoney(p.cents)}` : ""}</p>}
                    {!p.fixed && (
                      <div className="bag-desc" style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                        <span>{p.of}{tx("Bring your own container")}</span>
                        <span className="sc-step"><button className="minus" aria-label={`${p.of}${tx("Bring your own container")}: −`} disabled={p.own <= 0} onClick={() => setOwn(l, p.part, p.own - 1)}>−</button><b>{p.own}</b><button className="plus" aria-label={`${p.of}${tx("Bring your own container")}: +`} disabled={p.own >= p.qty} onClick={() => setOwn(l, p.part, p.own + 1)}>+</button></span>
                      </div>
                    )}
                  </Fragment>
                ))}
                {l.channelId ? <p className="bag-desc"><b>{t("takeAway", takeCh?.name ?? "Take away")}</b> · <button className="shop-link" onClick={() => setLineChannel(l, undefined)}>{tx("Have it here instead")}</button></p>
                  : takeCh && !tabMode && takeById.has(l.productId) && !takeById.get(l.productId)!.soldOut && <p className="bag-desc"><button className="shop-link" onClick={() => setLineChannel(l, takeCh.id)}>{tx("Take away this item")}</button></p>}
                <button className="shop-link bag-remove" aria-label={`${tx("Remove")} ${v.m.name}`} onClick={() => removeLine(l)}>{tx("Remove")}</button>
              </div>
              <div className="sc-act sc-act-col"><button className="sc-edit" aria-label={`Edit ${v.m.name}`} onClick={() => setEditing(l)}>{t("edit", "Edit")}</button><span className="sc-step"><button className="minus" aria-label={`Fewer ${v.m.name}`} onClick={() => bump(l, -1)}>−</button><b>{l.qty}</b><button className="plus" aria-label={`More ${v.m.name}`} onClick={() => bump(l, 1)}>+</button></span></div>
            </div>
            </SwipeRow>
          );
        })}
        {quote?.ok && bag.length > 0 && (
          <>
            {rewardsOn && <div className="reward-head">{t("applyReward", "Apply a reward")}</div>}
            {!rewardsOn ? null : member ? (
              <div className="reward-slots">{rewardSlots(true)}</div>
            ) : (
              <div className="reward-slots">
                <div className="reward-slot">
                  <span className="ric" style={{ color: "var(--orange-dark)" }}><Icon name="stack" size={26} /></span>
                  <span className="reward-copy slot-scroll"><span className="t">{earnPts > 0 ? tx("Sign up to earn {n} points on this order", { n: earnPts.toLocaleString() }) : tx("Sign up to earn points on this order")}</span><span className="d">{tx("Members earn points on every order and redeem them for money off. Sign up free to start earning.")}</span></span>
                  <span className="slot-actions"><button className="slot-act" onClick={() => setScreen("login")}>{t("signUpBtn", "Sign up")}</button></span>
                </div>
              </div>
            )}
            <div className="totals">
              <div className="row"><span>{t("subtotal", "Subtotal")}</span><span className="v"><RollMoney cents={quote.priced.subtotal} /></span></div>
              {quote.promos.map((p) => (p.savingCents > 0 ? <div className="row coupon" key={p.promotionId}><span>{p.name}</span><span className="v">−<RollMoney cents={p.savingCents} /></span></div> : null))}
              {quote.priced.voucherDiscount > 0 && <div className="row coupon"><span>{tx("Voucher")}</span><span className="v">−<RollMoney cents={quote.priced.voucherDiscount} /></span></div>}
              {quote.priced.couponDiscount > 0 && <div className="row coupon"><span>{chosen?.title ?? "Coupon"}</span><span className="v">−<RollMoney cents={quote.priced.couponDiscount} /></span></div>}
              {quote.priced.pointsDiscount > 0 && <div className="row coupon"><span>Points · {quote.priced.pointsUsed.toLocaleString()} pts</span><span className="v">−<RollMoney cents={quote.priced.pointsDiscount} /></span></div>}
              {quote.priced.service > 0 && <div className="row"><span>{t("pmService", "Service charge")} ({Math.round(config.pricing.serviceRate * 1000) / 10}%)</span><span className="v"><RollMoney cents={quote.priced.service} /></span></div>}
              {quote.priced.gst > 0 && <div className="row"><span>GST</span><span className="v"><RollMoney cents={quote.priced.gst} /></span></div>}
              {quote.priced.bcrs > 0 && <div className="row"><span>{t("bcrsDeposit", "BCRS Deposit")} ({tx("+{n}c each", { n: config.pricing.bcrsDepositCents })})</span><span className="v"><RollMoney cents={quote.priced.bcrs} /></span></div>}
              <div className="row grand" id="bag-total"><span>{t("total", "Total")}</span><span className="v"><RollMoney cents={shownTotal} /></span></div>
            </div>
            {rewardsOn && <div className="stamp-note"><span style={{ display: "flex", color: "var(--ink)" }}><Icon name="gift" size={27} /></span><span><span className="t">{t("stampNoteT", "1 stamp after confirmed payment")}</span><br /><span className="d">{tx("You'll earn 1 stamp for this order.")}</span></span></div>}
          </>
        )}
    </>
  );

  /* ================= Bag ================= */
  const bagScreen = (
    <>
      <div className="shop-headwrap">
        {header(false)}
        {seg}
        <div className="title-row">
          <button className="back-btn" onClick={() => setScreen("order")} aria-label={tx("Back")}><Icon name="chevL" size={20} /></button>
          <h2 className="page-title">{t("yourBag", "Your bag")}</h2>
          {tableMode && tableList.length > 0 && !tableLocked ? (
            <button className="table-tag tag-with-icon table-tag-btn" onClick={() => setTableEdit(true)} aria-label={`${tx("Change table")}: ${spotText}`}><Icon name="table" size={15} />{spotText}</button>
          ) : (
            <span className="table-tag tag-with-icon"><Icon name={dine ? "table" : "bag"} size={15} />{spotText}</span>
          )}
          {confirmClear ? (
            <span className="clear-confirm">{t("clearBagQ", "Clear bag?")}<button className="yes" onClick={() => { setBag([]); setConfirmClear(false); setScreen("order"); }}>{t("clear", "Clear")}</button><button className="no" onClick={() => setConfirmClear(false)}>{t("keep", "Keep")}</button></span>
          ) : (
            bag.length > 0 && <button className="clear-btn" onClick={() => setConfirmClear(true)}>{t("clearAll", "Clear all")}</button>
          )}
        </div>
      </div>
      <div className="bag-sheet shop-body">
        {noteEl}
        {bag.length === 0 && <div className="bag-empty">{t("bagEmptyShort", "Your bag is empty.")}<br />{t("emptyBagD", "Add items from the Order tab.")}</div>}
        {bagBody}
        {/* Add more and Review order stay together above the bottom bar. Add more only goes back to the menu: the bag is untouched. */}
        <div className="pay-sticky bag-actions">
          <button className="e2e-cta" onClick={() => setScreen("order")}><span>{tx("Add More")}</span><Icon name="arrowR" size={19} /></button>
        </div>
      </div>
      {pointsEditor}
    </>
  );

  /* ================= Order summary ================= */
  const summaryScreen = quote?.ok ? (
    <>
      {pageHead(tx("Review & pay"))}
      <div className="e2e-scroll shop-body">
        <div className="sum-topbar">
          {back(tx("Add More"), "order")}
          {/* A jump to the bottom, where the order is placed. */}
          <button className="e2e-back" onClick={() => document.getElementById("sum-end")?.scrollIntoView({ behavior: "smooth", block: "center" })}>{tx("Checkout")} <Icon name="chevD" size={16} /></button>
        </div>
        {noteEl}
        {ctxLine && <p className="e2e-note sum-context">{ctxLine}</p>}
        <div className="bag-sheet review-bag">
          <h3 className="review-h" style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <span>{t("itemsCardT", "Items")}</span>
            {confirmClear ? (
              <span className="clear-confirm">{t("clearBagQ", "Clear bag?")}<button className="yes" onClick={() => { setBag([]); setConfirmClear(false); setScreen("order"); }}>{t("clear", "Clear")}</button><button className="no" onClick={() => setConfirmClear(false)}>{t("keep", "Keep")}</button></span>
            ) : (
              <button className="clear-btn" onClick={() => setConfirmClear(true)}>{t("clearAll", "Clear all")}</button>
            )}
          </h3>
          {bagBody}
        </div>
        <div className="e2e-card">
          <h3>{rewardsOn ? tx("Voucher & payment") : t("payMethodW", "Payment method")}</h3>
          {rewardsOn && <button className="sum-link-row" onClick={() => setWallet(true)}><span className="sl-ic"><Icon name="ticket" size={21} /></span><span className="sl-t">{t("voucher", "Voucher")}<span className="sl-d">{tx("Coupons & vouchers from your wallet")}</span></span><span className="sl-v">{chosen && chosenOk ? chosen.title : "None applied"}</span><span className="chev"><Icon name="chevR" size={16} /></span></button>}
          {info.membersOnly && member ? (
            <div className="sum-link-row" style={{ cursor: "default" }}><span className="sl-ic"><Icon name="stack" size={21} /></span><span className="sl-t">{tx("Paying with member credit")}<span className="sl-d">{credit >= shownTotal ? tx("{a} now → {b} after this order", { a: formatMoney(credit), b: formatMoney(credit - shownTotal) }) : tx("Not enough credit: {amt} available.", { amt: formatMoney(credit) })}</span></span></div>
          ) : (
          <button className="sum-link-row" onClick={() => setScreen("payment")}><span className="sl-ic"><Icon name="card" size={21} /></span><span className="sl-t">{t("payMethodW", "Payment method")}<span className="sl-d">{savedHere ? tx("Saved in your account") : tx("None saved")}</span></span><span className="sl-v">{savedHere ? payName(savedPay) : tx("Choose at payment")}</span><span className="chev"><Icon name="chevR" size={16} /></span></button>
          )}
          {/* Specification 9.5: a member's saved address is labelled as an account detail; the line under it says where this order is actually going. A guest has nothing saved. */}
          {member && savedAddr && <div className="sum-link-row" style={{ cursor: "default" }}><span className="sl-ic"><Icon name="pin" size={21} /></span><span className="sl-t">{savedAddr}<span className="sl-d">{tx("Saved in your account")}</span></span></div>}
          <div className="sum-link-row" style={{ cursor: "default" }}><span className="sl-ic"><Icon name="pin" size={21} /></span><span className="sl-t">{dine ? tx("Dine in at {outlet} · {spot}", { outlet: info.outletName, spot: spotLabel(spot) || tx("no table yet") }) : `${channel?.name} · Pickup counter`}<span className="sl-d">{info.outletName}</span></span></div>
        </div>
        {detailsCard}
        {tableMode && !tableLocked && (
          <div className="e2e-card"><h3>{t("typeTableW", "Table")}</h3><div className="e2e-field"><label htmlFor="sum-table">{tx("Table number")}</label>
            {tableList.length ? (
              <button className="e2e-input tbl-open" id="sum-table" type="button" onClick={() => setTableEdit(true)}>{spotLabel(spot) || tx("Choose your table")} <span aria-hidden>›</span></button>
            ) : (
              <input className="e2e-input" id="sum-table" value={spot} maxLength={30} placeholder={tx("e.g. Table 12")} onChange={(e) => setSpot(e.target.value)} />
            )}
          </div></div>
        )}
        {!member && info.membersOnly && (
          <button className="e2e-cta" onClick={() => setScreen("login")}><span>{tx("Sign in with your phone to order")}</span><Icon name="arrowR" size={19} /></button>
        )}
        {!member && !info.membersOnly && (
          <div className="summary-guest-row" role="group" aria-label={tx("Sign up or check out as guest")}>
            <button className="summary-signup-btn" onClick={() => setScreen("login")}><span>{t("signUpBtn", "Sign up")}</span></button>
            <button className="summary-guest-btn" aria-pressed={guestOk} onClick={() => setGuestForm(true)}><span>{t("checkoutGuest", "Check out as guest")}</span></button>
          </div>
        )}
        {(member ? !phoneOk : !info.membersOnly && guestForm) && (
          <div className="e2e-card guest-inline">
            <h3>{t("beforeOrder", "Before you order")}</h3>
            <p className="e2e-sub" style={{ textAlign: "left", margin: 0 }}>{dine ? tx("Enter your phone number to place this order.") : <>{tx("Enter your phone number to place this order. For takeaway, your")} <b>{tx("collection number comes from this number")}</b> {tx("— watch for it on the counter screen.")}</>}</p>
            <div className="e2e-field"><label htmlFor="g-name">{tx("Name (optional)")}</label><input className="e2e-input" id="g-name" value={name} maxLength={40} autoComplete="name" onChange={(e) => setName(e.target.value)} /></div>
            <div className="e2e-field"><label htmlFor="g-phone">{t("phoneReq", "Phone number (required)")}</label><input className="e2e-input" id="g-phone" type="tel" inputMode="tel" value={phone} maxLength={20} placeholder={tx("e.g. +65 9123 4567")} autoComplete="tel" onChange={(e) => setPhone(e.target.value)} /></div>
            {phone !== "" && !phoneOk && <p className="login-err" role="alert">{tx("That number doesn't look right.")}</p>}
            {!member && (
              <label className="inline" style={{ marginTop: 8 }}><input type="checkbox" checked={keen} onChange={(e) => setKeen(e.target.checked)} /> {tx("Keen to sign up as a member?")}</label>
            )}
            {!member && keen && (
              <div className="e2e-field">
                <label htmlFor="g-email">{tx("Email (optional)")}</label>
                <input className="e2e-input" id="g-email" type="email" inputMode="email" autoComplete="email" value={keenEmail} maxLength={80} onChange={(e) => setKeenEmail(e.target.value)} />
                <p className="e2e-sub" style={{ textAlign: "left", margin: "4px 0" }}>{tx("Verify your email to finish signing up and earn points. Until then your phone number is only used for this order.")}</p>
                <button className="e2e-cta" onClick={() => { setGuestOk(true); setGuestForm(false); }} disabled={!phoneOk}><span>{tx("Verify later")}</span><Icon name="arrowR" size={19} /></button>
              </div>
            )}
            {!member && !keen && <button className="e2e-cta" disabled={!phoneOk} onClick={() => { setGuestOk(true); setGuestForm(false); }}><span>{t("continueW", "Continue")}</span><Icon name="arrowR" size={19} /></button>}
          </div>
        )}
        {rewardsOn && !member && guestOk && <p className="e2e-note">{t("guestNoPoints", "Continuing as guest — no points will be earned on this order.")}</p>}
        <div id="sum-end" />
        {info.membersOnly && member ? (
          <div className="pay-sticky">
            {noteEl}
            {tableMode && !spot && <p className="e2e-sub">{tx("Choose your table to continue.")}</p>}
            {member?.creditBlocked && <p className="e2e-sub">{tx("Ordering with credit is paused right now. Please see our staff.")}</p>}
            {!member?.creditBlocked && credit < shownTotal && <p className="e2e-sub">{tx("Your credit is not enough for this order. Please top up at the counter.")}</p>}
            <button className={`e2e-cta ${canOrder && (!tableMode || !!spot) && credit >= shownTotal && !member?.creditBlocked ? "" : "off"}`} disabled={!canOrder || (tableMode && !spot) || credit < shownTotal || busy || !!member?.creditBlocked} onClick={() => void place()}>
              <span>{busy ? tx("Placing your order…") : tx("Pay with credit")}</span><span>{formatMoney(shownTotal)}</span>
            </button>
          </div>
        ) : (
        tabMode ? (
          <button className={`e2e-cta ${tab.session && quote?.ok ? "" : "off"}`} disabled={!tab.session || !quote?.ok || busy} onClick={() => void placeRound()}>
            <span>{busy ? tx("Sending…") : tx(count === 1 ? "Add to Tab · {n} item" : "Add to Tab · {n} items", { n: count })}</span><span><RollMoney cents={shownTotal} /></span>
          </button>
        ) : (
        <button className={`e2e-cta ${canOrder && (!tableMode || !!spot) ? "" : "off"}`} disabled={!canOrder || (tableMode && !spot)} onClick={() => setScreen("payment")}>
          <span>{tx(count === 1 ? "Order Now · {n} item" : "Order Now · {n} items", { n: count })}</span><span><RollMoney cents={shownTotal} /></span>
        </button>
        )
        )}
        {!canOrder && !tabMode && <p className="e2e-sub">{member ? "Add your phone number to place this order." : "Tap Sign up, or Check out as guest, to place this order."}</p>}
      </div>
    </>
  ) : null;

  /* ================= Payment ================= */
  const paymentScreen = quote?.ok ? (
    <>
      {pageHead(tx("Payment"))}
      <div className="e2e-scroll shop-body">
        {busy ? (
          <>
            <div className="spinner" aria-hidden="true" />
            <h2 className="e2e-title" style={{ fontSize: 21 }}>{tx("Placing your order…")}</h2>
            <p className="e2e-sub">{t("processingD", "Please wait — do not close this screen.")}</p>
          </>
        ) : (
          <>
            {back("Back to order summary", "summary")}
            {noteEl}
            <PromoBox outletId={info.outletId} channelId={channelId} items={items} token={member ? localStorage.getItem(LS_MEMBER) : null} value={promo} onChange={(p) => { setPromo(p); setAgreed(null); }} />
            <PickupPicker outletId={info.outletId} productIds={[...new Set(items.map((i) => i.productId))]} value={pickupAt} onChange={setPickupAt} />
            <div className="e2e-card"><h3>{t("totalToPay", "Total to pay")}</h3><div className="sum-row grand" style={{ border: 0, margin: 0, padding: 0 }}><span className="k">{t("total", "Total")}</span><span className="v"><RollMoney cents={shownTotal} /></span></div></div>
            {member && (() => {
              const enough = credit >= shownTotal;
              return (
                <button className="pay-opt" aria-pressed={payMethod === "credit"} disabled={!enough} style={enough ? undefined : { opacity: 0.6 }} onClick={() => setPayMethod("credit")}>
                  <span style={{ display: "flex", color: "var(--orange-dark)" }}><Icon name="stack" size={24} /></span>
                  <span className="pt"><b>{tx("Member credit")}</b><span>{enough ? tx("{amt} available. Paid now, and sent straight to the kitchen.", { amt: formatMoney(credit) }) : tx("Not enough credit: {amt} available.", { amt: formatMoney(credit) })}</span></span>
                  {enough && <span className="radio" />}
                </button>
              );
            })()}
            {info.membersOnly && member && credit < shownTotal && <p className="e2e-note" role="alert">{tx("Your credit is not enough for this order. Please top up at the counter.")}</p>}
            {!info.membersOnly && ([["card", "Card", "Debit or credit card.", "card"], ["paynow", "PayNow", "Pay with PayNow QR.", "stack"]] as const).map(([m, title, desc, ic]) => {
              const on = info.payments.online || (m === "paynow" && !!info.payments.paynowQr);
              return (
                <button key={m} className="pay-opt" aria-pressed={on && payMethod === m} disabled={!on} style={on ? undefined : { opacity: 0.5 }} onClick={() => setPayMethod(m)}>
                  <span style={{ display: "flex", color: "var(--orange-dark)" }}><Icon name={ic} size={24} /></span>
                  <span className="pt"><b>{title}</b><span>{on ? desc : "Not available yet"}</span></span>
                  {on && <span className="radio" />}
                </button>
              );
            })}
            {!info.membersOnly && <button className="pay-opt" aria-pressed={payMethod === "counter"} onClick={() => setPayMethod("counter")}><span style={{ display: "flex", color: "var(--orange-dark)" }}><Icon name="ticket" size={24} /></span><span className="pt"><b>{info.paymentTiming === "prepay" ? "Pay at the counter" : dine ? tx("Pay at the counter") : "Cash on pickup"}</b><span>{info.paymentTiming === "prepay" ? "Quote your number at the counter. We start your order once it is paid." : dine ? tx("We bring your order to your table. Pay at the counter.") : "Pay at the counter when you collect."}</span></span><span className="radio" /></button>}
            {/* This page can be opened from the payment method line before the details are in: say what is missing, and lead there. */}
            {quote?.ok && (!canOrder || (tableMode && !spot)) && (
              <div className="shop-note" role="status">{tableMode && !spot ? tx("Choose your table to continue.") : tx("Add your phone number to continue.")}
                <button className="e2e-cta" style={{ marginTop: 10 }} onClick={() => { if (!canOrder && !member) setGuestForm(true); setScreen("summary"); setTimeout(() => (document.getElementById(canOrder ? "sum-table" : "g-phone") ?? document.getElementById("sum-table"))?.scrollIntoView({ block: "center" }), 150); }}><span>{tableMode && !spot ? tx("Choose your table") : tx("Add my details")}</span><Icon name="arrowR" size={19} /></button>
              </div>
            )}
            <button className={`e2e-cta ${canOrder && (!tableMode || !!spot) ? "" : "off"}`} disabled={!canOrder || (tableMode && !spot) || (!!info.membersOnly && credit < shownTotal)} onClick={() => void place()}><span>{payMethod === "counter" ? "Place order" : payMethod === "credit" ? tx("Pay with credit") : "Pay"} · {formatMoney(shownTotal)}</span><Icon name="arrowR" size={19} /></button>
          </>
        )}
      </div>
    </>
  ) : null;

  const tabScreen = tab.session && tab.view ? (
    <>
      {pageHead(tx("Table bill"))}
      <div className="scroll-body shop-body">
        <TabScreen view={tab.view} session={tab.session} bearer={memberToken} creditCents={credit} rewardsOn={rewardsOn} onBack={() => setScreen("order")} onAddMore={() => setScreen("order")} onChanged={() => void tab.refresh()} />
      </div>
      {nav}
    </>
  ) : null;

  const body =
    screen === "tab" ? tabScreen :
    screen === "rewards" ? rewardsScreen :
    screen === "account" ? accountScreen :
    screen === "bag" || screen === "summary" || screen === "checkout" ? (summaryScreen ?? bagScreen) :
    screen === "payment" ? paymentScreen :
    orderScreen;

  return (
    <>
      {body ?? (
        <div className="shop-msg"><p>{t("bagEmptyShort", "Your bag is empty.")}</p><button className="shop-primary" onClick={() => setScreen("order")}>{t("backToOrder", "Back to Order")}</button></div>
      )}
      {tabMode && !tab.session && <JoinTabSheet spot={spot} memberName={member?.name} busy={joining} failed={joinFailed} leaving={otherTabSessions(info.outletId, spot)[0]?.spot} onJoin={(n) => {
          // One active tab per phone: the sheet says that joining here leaves the other table's tab, and its button says so too.
          const others = otherTabSessions(info.outletId, spot);
          setJoining(true); setJoinFailed(false);
          void (others.length ? leaveOtherTabs(info.outletId, spot) : Promise.resolve()).then(() => tab.join(n)).then((ok) => { setJoining(false); setJoinFailed(!ok); });
        }} />}
      {walletSheet}
      {storesOpen && stores && <StoresSheet stores={stores} currentId={info.outletId} onClose={() => setStoresOpen(false)} onPick={(id) => { try { sessionStorage.setItem("pos.outlet", id); } catch { /* ignore */ } window.location.href = MERCHANT_BASE ? `${MERCHANT_BASE}/${encodeURIComponent(id.toLowerCase())}` : `/shop?outlet=${encodeURIComponent(id)}`; }} />}
      {langSheet}
      {tableDialog}
      {meal && (
        <div className="popup-back" onClick={(e) => { if (e.target === e.currentTarget) setMeal(null); }}>
          <div className="popup-wrap">
            <div className="popup-card" role="dialog" aria-modal="true" aria-label={tx("Make it a meal?")}>
              <h3>{tx("Make it a meal?")}</h3>
              <p className="lead">{tx("{item} comes in a set meal too.", { item: itemName(meal.item) })}</p>
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {meal.offers.map((o) => (
                  <button key={o.combo.id} className="opt-cta" onClick={() => { setPickingRaw(o.combo); setPickStart(o.selection); setMeal(null); }}>
                    {itemName(o.combo)} · {o.extraCents >= 0 ? `+${formatMoney(o.extraCents)}` : formatMoney(o.combo.priceCents)}
                  </button>
                ))}
                <button className="secondary" onClick={() => { const go = meal.then; setMeal(null); go(); }}>{tx("No thanks, just the {item}", { item: itemName(meal.item) })}</button>
              </div>
            </div>
          </div>
        </div>
      )}
      {picking && hasBuilder(picking.builder) && (
        <BuilderSheet
          name={itemName(picking)}
          description={picking.description}
          photoUrl={photo(picking)}
          baseCents={picking.priceCents}
          spec={picking.builder}
          onClose={() => setPicking(null)}
          onAdd={(build, note) => { addBuild(picking, build, 1, note); setPicking(null); }}
        />
      )}
      {picking && !hasBuilder(picking.builder) && (
        <OptionSheet
          notes
          name={itemName(picking)}
          description={picking.description}
          photoUrl={photo(picking)}
          baseCents={picking.priceCents}
          groups={picking.options ?? []}
          start={pickStart}
          onClose={() => setPicking(null)}
          onAdd={(sel, note) => { addLine(picking, sel, 1, note); setPicking(null); }}
        />
      )}
      {editing && entryOf(editing) && (() => {
        const em = entryOf(editing)!;
        if (editing.build && hasBuilder(em.builder)) {
          return (
            <BuilderSheet
              cta={tx("Save changes")}
              name={itemName(em)}
              description={em.description}
              photoUrl={photo(em)}
              baseCents={em.priceCents}
              spec={em.builder}
              initial={editing.build}
              initialNote={editing.note ?? ""}
              onClose={() => setEditing(null)}
              onAdd={(build, note) => { editBuild(editing, em, build, note); setEditing(null); }}
            />
          );
        }
        return (
          <OptionSheet
            notes
            cta={tx("Save changes")}
            name={itemName(em)}
            description={em.description}
            photoUrl={photo(em)}
            baseCents={em.priceCents}
            groups={em.options ?? []}
            initial={editing.selection}
            initialNote={editing.note ?? ""}
            onClose={() => setEditing(null)}
            onAdd={(sel, note) => { editLine(editing, em, sel, note); setEditing(null); }}
          />
        );
      })()}
      {nav}
    </>
  );
}

const COUNTRIES: Array<[string, string, string]> = [
  ["65", "SG", "Singapore"], ["60", "MY", "Malaysia"], ["62", "ID", "Indonesia"], ["66", "TH", "Thailand"], ["63", "PH", "Philippines"], ["84", "VN", "Vietnam"],
  ["852", "HK", "Hong Kong"], ["86", "CN", "China"], ["91", "IN", "India"], ["61", "AU", "Australia"], ["44", "GB", "United Kingdom"], ["1", "US", "United States / Canada"], ["81", "JP", "Japan"], ["82", "KR", "South Korea"],
  ["234", "NG", "Nigeria"], ["233", "GH", "Ghana"], ["254", "KE", "Kenya"], ["27", "ZA", "South Africa"], ["20", "EG", "Egypt"], ["971", "AE", "United Arab Emirates"], ["966", "SA", "Saudi Arabia"], ["90", "TR", "Turkey"],
  ["92", "PK", "Pakistan"], ["880", "BD", "Bangladesh"], ["94", "LK", "Sri Lanka"], ["977", "NP", "Nepal"], ["673", "BN", "Brunei"], ["855", "KH", "Cambodia"], ["95", "MM", "Myanmar"], ["856", "LA", "Laos"], ["886", "TW", "Taiwan"], ["853", "MO", "Macau"],
  ["64", "NZ", "New Zealand"], ["49", "DE", "Germany"], ["33", "FR", "France"], ["39", "IT", "Italy"], ["34", "ES", "Spain"], ["31", "NL", "Netherlands"], ["353", "IE", "Ireland"], ["7", "RU", "Russia"], ["55", "BR", "Brazil"], ["52", "MX", "Mexico"],
];

/** The prototype's Welcome screen: Google, Microsoft, email, phone (by text message) or guest. */
/** The second line of the guest header. With both a points gift and a voucher gift it crossfades between them every 3 seconds; both sit stacked in one fixed slot, so nothing shifts. */
function WelcomeLine({ points, voucherCents }: { points: number; voucherCents: number }) {
  const [first, setFirst] = useState(true);
  const both = points > 0 && voucherCents > 0;
  useEffect(() => {
    if (!both || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const id = window.setInterval(() => setFirst((f) => !f), 3000);
    return () => window.clearInterval(id);
  }, [both]);
  const money = voucherCents % 100 === 0 ? `S$${voucherCents / 100}` : formatMoney(voucherCents);
  const pts = tx("& get {n} points", { n: points });
  const vou = tx("& get {n} vouchers", { n: money });
  if (!both) return <>{points > 0 ? pts : vou}</>;
  return (
    <span className="welcome-line" aria-label={`${pts} ${vou}`}>
      <span className={first ? "on" : ""}>{pts}</span>
      <span className={first ? "" : "on"}>{vou}</span>
    </span>
  );
}

/** Also used by the kiosk's pairing page on the customer's phone (noGuest: no guest option when signing in to a kiosk; noEmail: email sign-in does not exist for the kiosk, handover 4.3). */
export function Login({ info, welcome, loginError, onGuest, onDone, noGuest, noEmail }: { info: Info; welcome: number; loginError: string | null; onGuest: () => void; onDone: (token: string) => void; noGuest?: boolean; noEmail?: boolean }) {
  const [view, setView] = useState<"home" | "email" | "otp" | "phone" | "sms">("home");
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [cc, setCc] = useState("65");
  const [local, setLocal] = useState("");
  const [sms, setSms] = useState<{ id: string; code: string; to: string; left: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(loginError);
  const [done, setDone] = useState(false);
  const post = (url: string, body: object) => fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const finish = (token: string) => {
    setDone(true);
    window.setTimeout(() => onDone(token), 900);
  };
  const { google, microsoft, phone: phoneOn } = info.auth;
  const provider = (p: "google" | "microsoft", on: boolean, label: string) => {
    if (!on) return setErr(tx("{label} sign-in isn't set up for this shop yet. Please use Email, or continue as guest.", { label }));
    location.href = apiUrl(`/api/shop/auth/oauth/${p}/start`);
  };

  async function start() {
    setBusy(true);
    setErr(null);
    try {
      const r = await post("/api/shop/auth/email/start", { email });
      const j = (await r.json().catch(() => ({}))) as { devCode?: string };
      if (!r.ok) setErr(r.status === 429 ? "Too many tries. Please wait a few minutes." : "That email doesn't look right.");
      else {
        setView("otp");
        if (j.devCode) setCode(j.devCode); // only outside production, where no email is sent yet
      }
    } catch {
      setErr(tx("No connection. Please try again."));
    } finally {
      setBusy(false);
    }
  }
  async function verify() {
    setBusy(true);
    setErr(null);
    try {
      const r = await post("/api/shop/auth/email/verify", { email, code, name: mode === "signup" ? name : "" });
      const j = (await r.json().catch(() => ({}))) as { token?: string };
      if (r.ok && j.token) finish(j.token);
      else setErr(tx("That code didn't work. Check it and try again, or ask for a new one."));
    } catch {
      setErr(tx("No connection. Please try again."));
    } finally {
      setBusy(false);
    }
  }

  const fullPhone = `${cc}${local.replace(/\D/g, "").replace(/^0+/, "")}`;
  async function startSms() {
    setBusy(true);
    setErr(null);
    try {
      if (info.auth.phone?.open) {
        // Temporary open sign-in: the number is the key, with no text to send.
        const o = await post("/api/shop/auth/phone/open", { phone: fullPhone });
        const oj = (await o.json().catch(() => ({}))) as { token?: string };
        if (o.ok && oj.token) return finish(oj.token);
        return setErr(o.status === 429 ? "Too many tries. Please wait a few minutes." : tx("That number doesn't look right."));
      }
      const r = await post("/api/shop/auth/phone/start", { phone: fullPhone });
      const j = (await r.json().catch(() => ({}))) as { id?: string; code?: string; to?: string | null; expiresInSeconds?: number };
      if (r.ok && j.id) {
        setSms({ id: j.id, code: j.code!, to: j.to ?? "", left: j.expiresInSeconds ?? 300 });
        setView("sms");
      } else setErr(r.status === 429 ? "Too many tries. Please wait a few minutes." : tx("That number doesn't look right."));
    } catch {
      setErr(tx("No connection. Please try again."));
    } finally {
      setBusy(false);
    }
  }
  // While the text message screen is open: count down, and ask the server whether the text has arrived.
  useEffect(() => {
    if (view !== "sms" || !sms) return;
    let alive = true;
    const tick = window.setInterval(() => setSms((s) => (s && s.left > 0 ? { ...s, left: s.left - 1 } : s)), 1000);
    const poll = window.setInterval(async () => {
      const r = await fetch(`/api/shop/auth/phone/${sms.id}`).catch(() => null);
      if (!alive || !r?.ok) return;
      const j = (await r.json()) as { state: string; token?: string; secondsLeft?: number };
      if (j.state === "verified" && j.token) {
        alive = false;
        finish(j.token);
      } else if (j.state === "expired") setSms((s) => (s ? { ...s, left: 0 } : s));
    }, 2000);
    return () => {
      alive = false;
      window.clearInterval(tick);
      window.clearInterval(poll);
    };
  }, [view, sms?.id]);

  const back = <button className="e2e-back" onClick={() => { setView("home"); setErr(null); }}><Icon name="chevL" size={16} /> {tx("All sign-in options")}</button>;
  const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

  return (
    <div className="e2e-scroll login-page">
      {info.brand.logoUrl && <img className="e2e-logo" src={info.brand.logoUrl} alt={info.name} />}
      {done ? (
        <>
          <div className="login-done"><Icon name="check" size={30} /></div>
          <h3 className="login-done-t">{mode === "signup" && view !== "sms" ? "Account created" : "Signed in"}</h3>
          <p className="e2e-sub">{tx("Taking you in…")}</p>
        </>
      ) : (
        <>
          <h2 className="e2e-title">{t("welcomeW", "Welcome")}</h2>
          <p className="e2e-sub">Sign in to order at {info.name} · {info.outletName}</p>
          {view === "home" && (
            <>
              {!info.membersOnly && (
              <div className="login-icons" role="group" aria-label={tx("Sign-in options")}>
                <button className="login-icon-btn" onClick={() => provider("google", google, "Google")} aria-label={tx("Continue with Google")}><span className="g-mark">G</span><span className="li-cap">Google</span></button>
                <button className="login-icon-btn" onClick={() => provider("microsoft", microsoft, "Microsoft")} aria-label={tx("Continue with Microsoft")}><span className="ms-grid"><i style={{ background: "#f25022" }} /><i style={{ background: "#7fba00" }} /><i style={{ background: "#00a4ef" }} /><i style={{ background: "#ffb900" }} /></span><span className="li-cap">Microsoft</span></button>
                {!noEmail && info.auth.email === true && <button className="login-icon-btn" onClick={() => { setErr(null); setView("email"); }} aria-label={tx("Continue with email")}><span className="li-mail"><Icon name="mail" size={26} /></span><span className="li-cap">{t("emailW", "Email")}</span></button>}
              </div>
              )}
              <button className="login-btn" style={{ marginTop: 12 }} onClick={() => (phoneOn ? (setErr(null), setView("phone")) : setErr(tx("Phone sign-in isn't set up for this shop yet. Please use Email, or continue as guest.")))}><span className="lb-ic" style={{ color: "var(--orange-dark)" }}><Icon name="phone" size={24} /></span><span>{t("phoneNumT", "Phone number")}<span className="lb-sub">{info.auth.phone?.open ? tx("Enter your mobile number") : t("phoneSub", "Verify by sending an SMS from your phone")}</span></span></button>
              {err && <p className="login-err" role="alert">{err}</p>}
              {!info.membersOnly && !noGuest && (
              <button className="login-btn" style={{ marginTop: 12 }} onClick={onGuest}><span className="lb-ic" style={{ color: "var(--orange-dark)" }}><Icon name="bag" size={24} /></span><span>{t("guestCta", "Continue as guest")}<span className="lb-sub">{tx("Browse & order as guest — sign-up (or guest checkout) is asked at Order Summary")}</span></span></button>
              )}
            </>
          )}
          {view === "email" && (
            <>
              {back}
              <div className="e2e-card" style={{ marginTop: 2 }}>
                <h3>{mode === "signup" ? "Sign up with email" : "Login with email"}</h3>
                <div className="login-seg" role="group" aria-label={tx("Email login or sign up")}>
                  <button aria-pressed={mode === "login"} onClick={() => setMode("login")}>{t("signInW", "Sign in")}</button>
                  <button aria-pressed={mode === "signup"} onClick={() => setMode("signup")}>{t("signUpBtn", "Sign up")}</button>
                </div>
                {mode === "signup" && <div className="e2e-field"><label htmlFor="em-name">{t("nameW", "Name")}</label><input className="e2e-input" id="em-name" value={name} maxLength={40} placeholder="Your name" autoComplete="name" onChange={(e) => setName(e.target.value)} /></div>}
                <div className="e2e-field"><label htmlFor="em-email">{t("emailW", "Email")}</label><input className="e2e-input" id="em-email" type="email" inputMode="email" value={email} maxLength={120} placeholder="you@example.com" autoComplete="email" onChange={(e) => setEmail(e.target.value)} /></div>
                {err && <p className="login-err" role="alert">{err}</p>}
                <button className="e2e-cta" disabled={busy || !email.includes("@")} onClick={() => void start()}><span>{busy ? "Sending…" : "Send OTP"}</span><Icon name="arrowR" size={19} /></button>
                <p className="e2e-note">{tx("We'll send a one-time code to your email so you can enter it back here.")}{mode === "signup" && welcome > 0 ? tx(" New members get {n} points.", { n: welcome }) : ""}</p>
              </div>
            </>
          )}
          {view === "otp" && (
            <>
              {back}
              <div className="e2e-card" style={{ marginTop: 2 }}>
                <h3>{t("enterOtp", "Enter your OTP")}</h3>
                <p className="e2e-sub" style={{ textAlign: "left", margin: 0 }}>Code sent to {email}</p>
                <div className="e2e-field"><label htmlFor="em-otp">{t("oneTimeCode", "One-time code")}</label><input className="e2e-input" id="em-otp" inputMode="numeric" maxLength={6} value={code} placeholder="6-digit code" autoComplete="one-time-code" onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} /></div>
                {err && <p className="login-err" role="alert">{err}</p>}
                <button className="e2e-cta" disabled={busy || code.length !== 6} onClick={() => void verify()}><span>{busy ? "Checking…" : mode === "signup" ? "Verify & create account" : "Verify & sign in"}</span><Icon name="arrowR" size={19} /></button>
              </div>
            </>
          )}
          {view === "phone" && (
            <>
              {back}
              <div className="e2e-card" style={{ marginTop: 2 }}>
                <h3>{t("phoneNumT", "Phone number")}</h3>
                {!info.auth.phone?.open && <p className="e2e-sub" style={{ textAlign: "left", margin: 0 }}>{tx("We verify your number by having you send us a short text from it. No code is sent to you.")}</p>}
                <div className="e2e-field"><label htmlFor="ph-num">{t("mobileNum", "Mobile number")}</label>
                  <div className="phone-row">
                    <select className="cc-select" id="ph-cc" value={cc} aria-label="Country code" onChange={(e) => setCc(e.target.value)}>{COUNTRIES.map(([d, , n]) => <option key={n} value={d}>+{d} {n}</option>)}</select>
                    <input className="e2e-input" id="ph-num" type="tel" inputMode="numeric" autoComplete="tel-national" placeholder="9123 4567" value={local} onChange={(e) => setLocal(e.target.value)} />
                  </div>
                </div>
                {err && <p className="login-err" role="alert">{err}</p>}
                <button className="e2e-cta" disabled={busy || local.replace(/\D/g, "").length < 6} onClick={() => void startSms()}><span>{busy ? "Starting…" : "Continue"}</span><Icon name="arrowR" size={19} /></button>
              </div>
            </>
          )}
          {view === "sms" && sms && (
            <>
              {back}
              <div className="e2e-card" style={{ marginTop: 2 }}>
                <h3 style={{ textAlign: "center" }}>{tx("Verify by SMS")}</h3>
                <p className="sms-step">{tx("1. Using the number")} <b>+{fullPhone}</b></p>
                {sms.to ? <p className="sms-step">{tx("2. Send the message")} <span className="sms-code">{sms.code}</span> to <b>{sms.to}</b></p> : <p className="sms-step">{tx("Texting is not available right now. Please ask a member of staff to approve you.")}</p>}
                {sms.left > 0 ? (
                  <>
                    <p className="sms-exp">{tx("This code will expire in")} <span className="sms-count">{clock(sms.left)}</span></p>
                    {sms.to && <a className="e2e-cta" style={{ textDecoration: "none" }} href={`sms:${sms.to.replace(/\s/g, "")}?&body=${sms.code}`}><span>{tx("Send from this device")}</span></a>}
                    <p className="e2e-note">{tx("Waiting for your text… this page signs you in the moment it arrives.")}</p>
                    <p className="e2e-note">{tx("Text not arriving? Ask a member of staff to approve you.")}</p>
                    {info.auth.phone?.simulated && (
                      <button className="login-btn" style={{ justifyContent: "center", marginTop: 10 }} onClick={() => void post("/api/shop/auth/phone/simulate", { phone: fullPhone, code: sms.code })}><span>Developer: pretend the text arrived</span></button>
                    )}
                  </>
                ) : (
                  <>
                    <p className="login-err" role="alert">{tx("That code has expired.")}</p>
                    <button className="e2e-cta" onClick={() => void startSms()}><span>{t("genNewCode", "Generate a new code")}</span><Icon name="arrowR" size={19} /></button>
                  </>
                )}
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}

function Status({ orderId, info }: { orderId: string; info: Info }) {
  const [o, setO] = useState<OrderView | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  /** Copy the order id. "Copied" shows only when a method really worked; if none did, the id is selected so a long-press copies it. */
  async function copyOrderId(id: string, el: Element | null) {
    let ok = false;
    try { await navigator.clipboard.writeText(id); ok = true; } catch { /* try the older way */ }
    if (!ok) {
      try {
        const ta = document.createElement("textarea");
        ta.value = id; ta.setAttribute("readonly", ""); ta.style.position = "fixed"; ta.style.opacity = "0";
        document.body.appendChild(ta); ta.select();
        ok = document.execCommand("copy");
        document.body.removeChild(ta);
      } catch { ok = false; }
    }
    setCopied(ok);
    setCopyFailed(!ok);
    if (!ok && el) { const r = document.createRange(); r.selectNodeContents(el); const sel = window.getSelection(); sel?.empty(); sel?.addRange(r); }
  }
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [working, setWorking] = useState(false);
  // Right after placing an order with PayNow, the QR opens by itself.
  const [showQr, setShowQr] = useState(() => { try { return sessionStorage.getItem("shop.autoQr") === orderId; } catch { return false; } });
  const [refreshing, setRefreshing] = useState(false);
  const [tableOpen, setTableOpen] = useState(false);
  const [tableErr, setTableErr] = useState("");
  const [tableText, setTableText] = useState("");  // Ready alert: best effort. It works while this page is open (even in the background for a while), not when the phone has closed it.
  const canAlert = typeof Notification !== "undefined";
  const [alertOn, setAlertOn] = useState(() => canAlert && Notification.permission === "granted" && (localStorage.getItem(`pos.alert.${orderId}`) === "1" || localStorage.getItem(LS_ORDER_UPDATES) !== "0"));
  const lastStatus = useRef<ShopStatus | null>(null);

  const load = async () => {
    try {
      const res = await fetch(`/api/shop/orders/${orderId}`, { headers: orderHeaders(orderId) });
      if (res.status === 404) return setProblem(tx("We can't find that order."));
      if (!res.ok) return setProblem(tx("Couldn't refresh. Retrying…"));
      const next = (await res.json()) as OrderView;
      // The moment it turns ready, tell the customer if they asked to be told.
      if (next.status === "ready" && lastStatus.current && lastStatus.current !== "ready" && (localStorage.getItem(`pos.alert.${orderId}`) === "1" || localStorage.getItem(LS_ORDER_UPDATES) !== "0") && canAlert && Notification.permission === "granted") {
        try { new Notification(tx("Your order is ready"), { body: next.spot ? tx("We bring your order to {t}.", { t: spotLabel(next.spot) }) : next.queueNumber ? tx("Collect number {n} at the counter.", { n: next.queueNumber }) : tx("Collect it at the counter."), tag: `ready-${orderId}` }); } catch { /* the phone may refuse; the page still shows it */ }
        try { navigator.vibrate?.([200, 100, 200]); } catch { /* not every phone can */ }
      }
      lastStatus.current = next.status;
      setO(next);
      setProblem(null);
    } catch {
      setProblem(tx("No connection. Retrying…"));
    }
  };
  async function moveTable(spot: string) {
    setTableErr("");
    const r = await fetch(`/api/shop/orders/${orderId}/table`, { method: "POST", headers: orderHeaders(orderId, { "content-type": "application/json" }), body: JSON.stringify({ spot }) });
    if (r.ok) { setTableOpen(false); await load(); } else setTableErr(tx("Could not change the table. Please ask at the counter."));
  }
  async function refreshNow() {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  }
  async function turnAlertOn() {
    if (!canAlert) return;
    const ok = Notification.permission === "granted" || (await Notification.requestPermission()) === "granted";
    if (ok) { localStorage.setItem(`pos.alert.${orderId}`, "1"); setAlertOn(true); }
  }
  // Ask often at first, then less: a status that has not changed for a while does not need a request every few seconds, and
  // many phones asking at once is what loads the server. Stops once the order is finished, and pauses while the tab is hidden.
  const doneRef = useRef(false);
  doneRef.current = o?.status === "completed" || o?.status === "cancelled";
  const alertRef = useRef(false);
  alertRef.current = alertOn; // with the alert on, keep checking even when the tab is in the background
  useEffect(() => {
    let alive = true;
    let timer = 0;
    const started = Date.now();
    const next = () => {
      const age = (Date.now() - started) / 1000;
      return age < 120 ? 4000 : age < 600 ? 8000 : 15000;
    };
    const run = async () => {
      if (!alive) return;
      if ((document.visibilityState === "visible" || alertRef.current) && !doneRef.current) await load();
      if (alive && !doneRef.current) timer = window.setTimeout(() => void run(), next());
    };
    const wake = () => { if (document.visibilityState === "visible" && alive && !doneRef.current) { window.clearTimeout(timer); void run(); } };
    void run();
    document.addEventListener("visibilitychange", wake);
    return () => {
      alive = false;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [orderId]);

  async function cancel() {
    setWorking(true);
    const r = await fetch(`/api/shop/orders/${orderId}/cancel`, { method: "POST", headers: orderHeaders(orderId) }).catch(() => null);
    setConfirmCancel(false);
    setWorking(false);
    if (r?.ok) await load();
    else setProblem(tx("This order can no longer be cancelled."));
  }
  async function pay(method: "card" | "paynow") {
    setWorking(true);
    const j = await fetch(`/api/shop/orders/${orderId}/pay`, { method: "POST", headers: orderHeaders(orderId, { "content-type": "application/json" }), body: JSON.stringify({ method }) })
      .then((r) => r.json() as Promise<{ url?: string }>)
      .catch(() => ({}) as { url?: string });
    setWorking(false);
    if (j.url) location.href = j.url;
    else setProblem(tx("Online payment isn't available right now. You can pay at the counter."));
  }

  const goBack = () => { go("/shop"); };
  const head = <div className="shop-headwrap"><h2 className="page-title" style={{ padding: "14px 16px 10px" }}>{t("orderStatusW", "Order status")}</h2></div>;
  if (!o) return <>{head}<div className="e2e-scroll shop-body"><button className="e2e-back" onClick={goBack}><Icon name="chevL" size={16} /> {tx("Back")}</button><p className="e2e-sub">{problem ?? "Loading your order…"}</p></div></>;
  const text = STATUS_TEXT[o.status];
  // A collected order has finished every step; a ready one has finished the last (it shows a tick, with its message under it).
  const step = o.status === "completed" ? STEPS.length : STEPS.indexOf(o.status);
  const finished = o.status === "ready" || o.status === "completed";
  const cancelled = o.status === "cancelled";
  const paid = o.paidCents >= o.totalCents;
  return (
    <>
      {head}
      <div className="e2e-scroll shop-body">
        <button className="e2e-back" onClick={goBack}><Icon name="chevL" size={16} /> {tx("Back")}</button>
        <p className="e2e-sub" style={{ marginTop: 2 }}>{cancelled ? tx("Order cancelled") : paid ? "Payment successful" : o.payBy ? tx("Waiting for your payment") : tx("Order sent")}</p>
        {cancelled && (o.paidCents > 0 || !!o.refundedCents || !!o.refundDue) && <p className="e2e-sub" style={{ marginTop: 0 }}>{o.refundDue ? tx("The shop will refund your payment.") : tx("Payment refunded")}</p>}
        {/* The number is given once the order is confirmed (after payment), never before (TengSern, 28 Dec 2026). Until then the customer has a reference to show the cashier. */}
        <div className="status-coll-label">{o.queueNumber ? (o.spot ? tx("Order number") : t("collectionNo", "Collection number")) : tx("Temporary number")}</div>
        {o.queueNumber
          ? <div className="status-headline" aria-label={tx("Your number is {n}", { n: o.queueNumber })}>{o.queueNumber}</div>
          : <div className="status-headline" style={{ fontSize: "2rem" }}>{orderLabel(o)}</div>}
        {!cancelled && <p className="status-coll-hint">{o.spot ? tx("We bring your order to {t}.", { t: spotLabel(o.spot) }) : o.queueNumber ? `Your collection number is ${o.queueNumber} — watch for it on the counter screen` : tx("This is a temporary number to show the cashier. Your collection number appears here once your payment is received.")}</p>}
        <div className="status-order-row">
          <span className="status-order-line">{tx("Order")} <span className="status-id">{o.orderId}</span></span>
          <button className="copy-id-btn" onClick={(e) => void copyOrderId(o.orderId, e.currentTarget.closest(".status-order-row")?.querySelector(".status-id") ?? null)}><Icon name="ticket" size={15} />{copied ? "ORDER ID copied" : copyFailed ? tx("Long-press to copy") : "Copy ORDER ID"}</button>
        </div>
        {o.channelName && <p className="e2e-sub">{o.channelName}{o.spot ? ` · ${spotLabel(o.spot)}` : ""}</p>}
        {o.canChangeTable && !cancelled && !finished && (
          <>
            <p className="e2e-sub" style={{ marginBottom: 0 }}>{tx("Moved to another table? Tell us, so we bring your order to the right one.")}</p>
            <button className="secondary sm" onClick={() => { setTableOpen(!tableOpen); setTableErr(""); setTableText(""); }}>{tx("Change table")}</button>
            {tableOpen && (
              <div className="e2e-card">
                <p className="e2e-sub" style={{ textAlign: "left", margin: 0 }}>{tx("Your order is moved to the table you choose.")}</p>
                {(o.tables ?? []).length > 0 ? (
                  <div className="tbl-list">{(o.tables ?? []).map((x) => <button key={x} className="tbl-opt" aria-current={x === o.spot} onClick={() => void moveTable(x)}><Icon name="table" size={18} /><span>{spotLabel(x)}</span>{x === o.spot && <span className="cur">{tx("Current")}</span>}</button>)}</div>
                ) : (
                  <div className="e2e-field"><input className="e2e-input" value={tableText} maxLength={30} placeholder={tx("e.g. Table 12")} onChange={(e) => setTableText(e.target.value)} /><button className="e2e-cta" disabled={!tableText.trim()} onClick={() => void moveTable(tableText.trim())}><span>{tx("Change table")}</span></button></div>
                )}
                {tableErr && <p className="login-err" role="alert">{tableErr}</p>}
              </div>
            )}
          </>
        )}
        {!cancelled && o.queue && (
          <div className="e2e-card queue-card">
            <h3>{o.queue.ahead === 0 ? (o.status === "preparing" ? tx("Your order is being made") : tx("You're next")) : o.queue.ahead === 1 ? tx("1 order ahead of you") : tx("{n} orders ahead of you", { n: o.queue.ahead })}</h3>
            <p className="queue-eta">{o.queue.etaMinutes !== null ? tx("About {n} mins until it's ready", { n: o.queue.etaMinutes }) : tx("We'll show an estimate once the kitchen gets going.")}</p>
            <p className="e2e-note" style={{ margin: 0 }}>{tx("This is an estimate, not a promise. It updates by itself.")}</p>
            <div className="queue-actions">
              <button className="login-btn" disabled={refreshing} onClick={() => void refreshNow()}><span>{refreshing ? tx("Refreshing…") : tx("Refresh")}</span></button>
              {canAlert && !alertOn && Notification.permission !== "denied" && <button className="login-btn" onClick={() => void turnAlertOn()}><span>{tx("Alert me when it's ready")}</span></button>}
            </div>
            {alertOn && <p className="e2e-note" style={{ margin: 0 }}>{tx("We'll alert you when it's ready, as long as this page stays open. If you close it, open it again to check.")}</p>}
          </div>
        )}
        {cancelled ? (
          <div className="e2e-card" style={{ borderColor: "#f2c4b8", background: "#fdf0ec" }}><h3 style={{ color: "#b03a26" }}>{text.title}</h3><p className="e2e-sub" style={{ textAlign: "left", margin: 0 }}>{text.body(o)}</p></div>
        ) : (
          <div className="e2e-card">
            <div className="status-steps">
              {STEPS.map((s, idx) => {
                const isDone = idx < step || (finished && idx === step);
                const cls = isDone ? "done" : idx === step ? "now" : "";
                return (
                  <div key={s} className={`status-step ${cls}`}>
                    <span className="dot">{isDone ? "✓" : idx + 1}</span>
                    <span><span className="st-t">{STATUS_TEXT[s].title.split(":")[0]}</span><br /><span className="st-d">{idx === step ? text.body(o) : idx < step ? t("done", "Done") : "—"}</span></span>
                  </div>
                );
              })}
            </div>
            <p className="e2e-note" style={{ marginTop: 2 }}>{tx("Status updates automatically.")}</p>
          </div>
        )}
        {!cancelled && showQr && o.canPayPaynow && !paid && (
          <ShopPaynowQr orderId={orderId} amountCents={o.totalCents - o.paidCents} tx={tx} onPaid={() => { try { sessionStorage.removeItem("shop.autoQr"); } catch { /* fine */ } void load(); }} onClose={() => { try { sessionStorage.removeItem("shop.autoQr"); } catch { /* fine */ } setShowQr(false); }} />
        )}
        {!cancelled && !showQr && ((o.canPayOnline && info.payments.online) || o.canPayPaynow) && (
          <div className="e2e-card">
            <h3>{tx("Pay now")}</h3>
            <p className="e2e-sub" style={{ textAlign: "left", margin: 0 }}>{formatMoney(o.totalCents - o.paidCents)} to pay. {o.payBy ? tx("Please pay by {t}, or the order is cancelled.", { t: new Date(o.payBy).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) }) : "Or pay at the counter."}</p>
            {o.canPayOnline && info.payments.online && <button className="e2e-cta" disabled={working} onClick={() => void pay("card")}><span>{tx("Pay by card")}</span><Icon name="card" size={19} /></button>}
            <button className="e2e-cta queue-btn" disabled={working} onClick={() => (o.canPayPaynow ? setShowQr(true) : void pay("paynow"))}><span>{tx("Pay with PayNow")}</span><Icon name="stack" size={19} /></button>
          </div>
        )}
        <div className="e2e-card">
          <h3>{t("itemsCardT", "Items")}</h3>
          {o.items.map((i, n) => (
            <div key={n} className="sum-row"><span className="k">{i.name} × {i.qty}{i.options.length > 0 && <small className="muted" style={{ display: "block" }}>{i.options.join(" · ")}</small>}{i.packaging?.length ? <small className="muted" style={{ display: "block" }}>{i.packaging.join(" · ")}{i.packagingCents ? ` · +${formatMoney(i.packagingCents)}` : ""}</small> : null}</span><span className="v"><RollMoney cents={i.qty * i.unitCents} /></span></div>
          ))}
          <div className="sum-row grand"><span className="k">{t("total", "Total")}</span><span className="v">{formatMoney(o.totalCents)}</span></div>
        </div>
        {o.canCancel && (confirmCancel ? (
          <div className="e2e-card" style={{ borderColor: "#f2c4b8" }}>
            <h3>{tx("Cancel this order?")}</h3>
            <p className="e2e-sub" style={{ textAlign: "left", margin: 0 }}>{tx("Points or a coupon you used will be returned.")}</p>
            <button className="login-btn" disabled={working} style={{ justifyContent: "center", color: "#b03a26", borderColor: "#f2c4b8" }} onClick={() => void cancel()}><span>{tx("Yes, cancel my order")}</span></button>
            <button className="login-btn" style={{ justifyContent: "center", marginTop: 8 }} onClick={() => setConfirmCancel(false)}><span>{tx("Keep my order")}</span></button>
          </div>
        ) : (
          <button className="login-btn" style={{ justifyContent: "center", color: "#b03a26", borderColor: "#f2c4b8", marginTop: 10 }} onClick={() => setConfirmCancel(true)}><span>{t("cancelOrder", "Cancel order")}</span></button>
        ))}
        {problem && <div className="shop-note">{problem}</div>}
        <a className="login-btn" style={{ justifyContent: "center", marginTop: 10, textDecoration: "none" }} href="/shop?tab=account">{tx("View in Account")}</a>
        <a className="e2e-cta" style={{ textDecoration: "none" }} href={`/shop${/^Table\s+\d+$/i.test(o?.spot ?? "") ? `?table=${o!.spot!.replace(/\D/g, "")}` : ""}`} onClick={() => localStorage.removeItem(LS_LAST)}><span>{t("backToOrder", "Back to Order")}</span><Icon name="arrowR" size={19} /></a>
      </div>
    </>
  );
}
