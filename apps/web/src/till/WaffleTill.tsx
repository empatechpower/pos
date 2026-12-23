import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { awaitingOnlinePayment, formatMoney, roundTotal, type BusinessConfig, type MenuEntry } from "@pos/core";
import { apiUrl } from "../base";
import { effUnit, heldSince, type BagLine, type HeldOrder } from "./types";
import { useOrders, useSyncStatus } from "../hooks";
import { syncNow } from "../sync";
import { chime } from "../announcer";
import { staffFetch } from "../auth";

/** The variation chosen for a line ("Hot"), read from the item's own variant groups. */
const variantOf = (l: BagLine): string[] => (l.item.options ?? []).filter((g) => g.variant).flatMap((g) => g.choices.filter((c) => l.selection.some((x) => x.groupId === g.id && x.choiceId === c.id)).map((c) => c.name));
const nameOf = (l: BagLine) => { const v = variantOf(l); return v.length ? `${l.item.name} (${v.join(", ")})` : l.item.name; };
import { lineDetails } from "./TicketPanel";
import type { Tender, TenderOption } from "./PayPanel";
import { CardMarks } from "./CardMarks";
import "./waffle.css";

/**
 * The W-Template: the till laid out the way staff who come from Waffle POS know it (boss's handover of 13 Dec 2026).
 * It is a layout only. Every price, discount, service charge, member, held order and payment is the till's own (Pos.tsx),
 * so a rule is never decided twice. One long menu grouped by category, cards without prices, the ticket always in view.
 */
export interface WaffleRow { label: string; cents: number }
export interface WaffleTillProps {
  config: BusinessConfig;
  menu: MenuEntry[];
  bag: BagLine[];
  channels: Array<{ id: string; name: string }>;
  channelId: string;
  /** Why the order type cannot change now (the order was already sent), or nothing. */
  channelLocked?: string;
  onChannel: (id: string) => void;
  onAdd: (m: MenuEntry) => void;
  onLine: (key: string) => void;
  onDiscount: () => void;
  onCustomer: () => void;
  /** The member on the order, as the till shows them. */
  customer: string | null;
  subtotal: number;
  /** What comes off, one row each: promotions, discounts, coupon, vouchers, points. */
  off: WaffleRow[];
  /** What is added after the service charge: tax, deposits, fees, rounding. */
  added: WaffleRow[];
  /** The service charge, shown only where this order type has one (absent, never 0.00). */
  service: number | null;
  total: number;
  due: number;
  spot: string;
  onSpot: (s: string) => void;
  note: string;
  onNote: (s: string) => void;
  held: number;
  /** How many of them were parked on an earlier day. */
  heldOld?: number;
  /** An item that is not on the menu: a name and a price. Left out where it cannot be added (a split bill). */
  onOpenItem?: () => void;
  /** Press and hold an item (or right-click it): its facts, its sold-out switch and its options' sold-out switches. */
  onManage?: (m: MenuEntry) => void;
  /** REGISTER in the main menu: this person's own cash drawer (float, cash in and out, expected cash, X report, counted close with variance). */
  onRegister?: () => void;
  onPark: () => void;
  onRetrieve: () => void;
  onVoid: () => void;
  /** Send to the kitchen before paying; absent where the shop is paid up front. */
  onSend?: () => void;
  onCharge: () => void;
  /** Set while a shift must be opened before anything can be paid: opens that step. */
  onShift?: () => void;
  /** The till's usual payment panel, when the order is being paid; `tender` starts it on that way of paying. */
  pay: ((tender: Tender) => ReactNode) | null;
  tenders: TenderOption[];
  /** The cash step in cents (5 = nearest 5 cents); the bill total itself never changes. */
  cashStep: number;
  busy: boolean;
  onCash: (receivedCents: number) => void;
  /** PayNow QR goes straight to the QR for the exact amount, as in the prototype: there is nothing to type or choose first. */
  onQr?: () => void;
  /** A way of paying the card terminal takes: sent there at once, with nothing more to fill in. */
  onTerminal?: (t: Tender) => void;
  onPayBack: () => void;
  /** Vouchers already taken on this payment screen (the amount due is what is left after them), and taking another. */
  taken: WaffleRow[];
  onVoucher: (tender: Tender, cents: number) => void;
  /** Split payment: take part of what is due in cash or by a recorded method; the rest is paid another way. */
  onPart?: (tender: Tender, cents: number) => void;
  online: boolean;
  staff: string;
  flash: string | null;
  shop: string;
}

const photo = (m: MenuEntry) => (m.imageVersion ? apiUrl(`/api/products/${m.id}/image?v=${m.imageVersion}`) : null);
const DRAWER: Array<[string, string | null]> = [["CHECKOUT", null], ["ORDERS", "/orders"], ["SALES", "/reports"], ["REGISTER", "/manager"], ["LISTINGS", "/prices"], ["SETTINGS", "/settings"], ["HELP & SUPPORT", "/about/"]];

export function WaffleTill(p: WaffleTillProps) {
  const [query, setQuery] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const [ask, setAsk] = useState<null | "table" | "edit">(null);
  const [table, setTable] = useState("");
  const [note, setNote] = useState("");
  const [at, setAt] = useState("");
  const [other, setOther] = useState<Tender | null>(null);
  const [custom, setCustom] = useState<string | null>(null);
  /** A voucher with no face value: the cashier types what this one is worth. */
  const [vAsk, setVAsk] = useState<{ id: Tender; label: string; value: string } | null>(null);
  /** Split payment: the part being taken (what was typed, and how it is paid). */
  const [part, setPart] = useState<{ value: string; method: Tender } | null>(null);
  const [leave, setLeave] = useState(false);
  const centre = useRef<HTMLElement>(null);
  const sync = useSyncStatus();
  // An order from the customer's own phone that nobody has accepted yet. It must not be missed (Kickoff C11): a notice at the bottom left that never covers the ticket (handover §3), a tone that
  // repeats until someone looks, and a mark on the top bar that stays for as long as the order waits.
  const waiting = useOrders().filter((o) => o.source === "online" && !o.acceptedAt && o.stage !== "cancelled" && !awaitingOnlinePayment(o, p.config)).sort((a, b) => a.openedAt - b.openedAt);
  const [seen, setSeen] = useState<string[]>([]);
  const fresh = waiting.filter((o) => !seen.includes(o.orderId));
  const ring = fresh.length > 0;
  useEffect(() => {
    if (!ring) return;
    chime("success");
    const t = setInterval(() => chime("success"), 8000);
    return () => clearInterval(t);
  }, [ring]);

  // The categories in the menu's own order: one long page, the rail only scrolls to a heading.
  const groups = useMemo(() => {
    const out = new Map<string, MenuEntry[]>();
    for (const m of p.menu) out.set(m.category, [...(out.get(m.category) ?? []), m]);
    return [...out];
  }, [p.menu]);
  const find = query.trim().toLowerCase();
  const hits = find ? p.menu.filter((m) => `${m.name} ${m.category}`.toLowerCase().includes(find)) : [];
  const count = p.bag.reduce((n, l) => n + l.qty, 0);
  const channel = p.channels.find((c) => c.id === p.channelId);

  useEffect(() => {
    if (!menuOpen) return;
    const close = () => setMenuOpen(false);
    document.addEventListener("click", close);
    return () => document.removeEventListener("click", close);
  }, [menuOpen]);

  // Press and hold a card for 0.6 s: Manage item. The tap that ends the hold does not also add the item.
  const hold = useRef<{ timer?: ReturnType<typeof setTimeout>; fired?: boolean }>({});
  const holdStart = (m: MenuEntry) => { if (!p.onManage) return; hold.current.fired = false; clearTimeout(hold.current.timer); hold.current.timer = setTimeout(() => { hold.current.fired = true; p.onManage?.(m); }, 600); };
  const holdEnd = () => clearTimeout(hold.current.timer);
  const card = (m: MenuEntry) => {
    const src = photo(m), gone = !!m.soldOut || !!m.off;
    return (
      <button key={m.id} className={`wt-card${gone ? " so" : ""}`} aria-disabled={gone} onPointerDown={() => holdStart(m)} onPointerUp={holdEnd} onPointerLeave={holdEnd} onPointerCancel={holdEnd} onContextMenu={(e) => { if (!p.onManage) return; e.preventDefault(); holdEnd(); hold.current.fired = false; p.onManage(m); }} onClick={() => { if (hold.current.fired) { hold.current.fired = false; return; } p.onAdd(m); }}>
        <span className="ph">{src ? <img loading="lazy" src={src} alt="" /> : <i>{m.name.replace(/[^\p{L}\p{N}]+/gu, " ").trim().slice(0, 2).toUpperCase()}</i>}</span>
        <span className="nm">{m.name}{m.soldOut ? <><br /><span className="sotag">(Sold out)</span></> : m.off ? <><br /><span className="sotag">(Off)</span></> : null}</span>
      </button>
    );
  };
  const charge = () => {
    if (!p.bag.length) return;
    if (p.onShift) return p.onShift();
    // Waffle asks for the table before payment whenever none is set; the answer is free text ("Q", "32").
    if (p.spot) p.onCharge(); else { setTable(""); setAsk("table"); }
  };
  const act = (fn?: () => void) => () => { setMenuOpen(false); fn?.(); };

  const summary = (
    <>
      <div className="wt-trow"><span>Subtotal</span><span>{formatMoney(p.subtotal)}</span></div>
      {p.off.map((r) => <div className="wt-trow disc" key={r.label}><span>{r.label}</span><span>−{formatMoney(r.cents)}</span></div>)}
      {p.service !== null && <div className="wt-trow"><span>Service Charge</span><span>{formatMoney(p.service)}</span></div>}
      {p.added.map((r) => <div className="wt-trow" key={r.label}><span>{r.label}</span><span>{r.cents < 0 ? "−" : ""}{formatMoney(Math.abs(r.cents))}</span></div>)}
    </>
  );

  if (p.pay) {
    // Cash, Waffle's way: the rounded amount, then the next dollar and the next five dollars, or any amount typed.
    const cash = p.cashStep >= 2 ? roundTotal(p.due, { stepCents: p.cashStep, mode: "nearest" }) : p.due;
    const quick = [...new Set([cash, Math.ceil(p.due / 100) * 100, Math.ceil(p.due / 500) * 500, Math.ceil(p.due / 1000) * 1000])].filter((v) => v >= cash).slice(0, 3);
    const typed = Math.round(Number(custom || 0) * 100);
    const others = p.tenders.filter((t) => t.id !== "cash");
    const hasCash = p.tenders.some((t) => t.id === "cash" && !t.disabled);
    // A part can be taken in cash or by a method the cashier records by hand (card terminal, bank transfer, a delivery platform).
    // So can a part on the card terminal: the terminal takes it at once, and the cashier comes back for the rest.
    const partWays = others.filter((t) => ((t.group ?? "custom") === "custom" || t.terminal) && !t.disabled && t.id !== "giftcard");
    return (
      <div className="wt wt-pay">
        <aside className="wt-payleft">
          <button className="wt-back" aria-label="Back to the order" onClick={() => (other ? setOther(null) : setLeave(true))}>←</button>
          <b className="wt-sumhead">ORDER SUMMARY</b>
          <div className="wt-summeta">{channel?.name}<br />Table No. {p.spot || "-"}{p.customer ? <><br />Member {p.customer}</> : null}</div>
          {p.bag.map((l) => <div className="wt-sumline" key={l.key}><span>{l.qty} × {nameOf(l)}</span><span>{formatMoney(effUnit(l) * l.qty)}</span></div>)}
          {summary}
          <div className="wt-trow grand"><span>Total</span><span>{formatMoney(p.total)}</span></div>
          {p.taken.map((r, n) => <div className="wt-trow disc" key={n}><span>Paid · {r.label}</span><span>−{formatMoney(r.cents)}</span></div>)}
        </aside>
        <section className="wt-payright">
          <div className="wt-paydue">Total Amount Due<b>{formatMoney(p.due)}</b></div>
          {p.flash && <div className="wt-flash" role="status">{p.flash}</div>}
          {other ? <div className="proto wt-paybody">{p.pay(other)}</div> : (
            <>
              {hasCash && <>
                <div className="wt-psec">CASH ({formatMoney(cash)})</div>
                <div className="wt-pgrid">
                  {quick.map((v) => <button key={v} className="wt-pbtn" disabled={p.busy} onClick={() => p.onCash(v)}>{formatMoney(v)}</button>)}
                  <button className="wt-pbtn" disabled={p.busy} onClick={() => setCustom(custom === null ? "" : null)}>Custom</button>
                </div>
                {custom !== null && (
                  <form className="wt-custom" onSubmit={(e) => { e.preventDefault(); if (typed >= cash) p.onCash(typed); }}>
                    <label htmlFor="wt-cash">Cash received</label>
                    <input id="wt-cash" className="notein" inputMode="decimal" autoFocus value={custom} onChange={(e) => setCustom(e.target.value.replace(/[^0-9.]/g, ""))} placeholder={(cash / 100).toFixed(2)} />
                    <button className="wt-pbtn" disabled={p.busy || typed < cash}>{typed >= cash ? `Take ${formatMoney(typed)} · change ${formatMoney(typed - cash)}` : `At least ${formatMoney(cash)}`}</button>
                  </form>
                )}
                {cash !== p.due && <p className="wt-pnote">Cash is rounded to the nearest {p.cashStep}¢ ({formatMoney(p.due)} → {formatMoney(cash)}). The bill total does not change.</p>}
              </>}
              {([["INTEGRATED PAYMENT METHODS", "integrated"], ["CUSTOM PAYMENT METHODS", "custom"], ["VOUCHERS", "voucher"]] as const).map(([title, g]) => {
                const list = others.filter((t) => (t.group ?? "custom") === g);
                return list.length ? (
                  <div key={g}>
                    <div className="wt-psec">{title}</div>
                    <div className="wt-pgrid">
                      {list.map((t) => <button key={t.id} className="wt-pbtn" disabled={!!t.disabled || p.busy} title={t.why} aria-label={t.label} onClick={() => (t.id === "qr" && p.onQr ? p.onQr() : t.terminal && p.onTerminal ? p.onTerminal(t.id) : g !== "voucher" ? setOther(t.id) : t.valueCents ? p.onVoucher(t.id, t.valueCents) : setVAsk({ id: t.id, label: t.label, value: "" }))}>{t.marks === "cards" ? <CardMarks height={24} /> : t.label}{t.disabled && t.why ? <small>{t.why}</small> : null}</button>)}
                    </div>
                  </div>
                ) : null;
              })}
              {p.onPart && p.due > 1 && <button className="wt-ghostbtn" disabled={p.busy} onClick={() => setPart({ value: "", method: hasCash ? "cash" : (partWays[0]?.id ?? "cash") })}>Split payment</button>}
            </>
          )}
        </section>
        {part && p.onPart && (() => {
          const cents = Math.round(Number(part.value || 0) * 100), ok = cents > 0 && cents < p.due;
          return (
            <div className="wt-ovl" role="dialog" aria-modal="true" aria-label="Split payment">
              <form className="wt-panel wt-newp" onSubmit={(e) => { e.preventDefault(); if (ok) { p.onPart!(part.method, cents); setPart(null); } }}>
                <div className="body">
                  <button type="button" className="x" aria-label="Close" onClick={() => setPart(null)}>✕</button>
                  <div className="mtitle">Split payment</div>
                  <p className="wt-pnote">Take part of {formatMoney(p.due)} now. What is left is then paid another way, and each part is recorded under its own method.</p>
                  <label className="mlabel" htmlFor="wt-partamt">Amount of this part</label>
                  <input id="wt-partamt" className="notein" inputMode="decimal" autoFocus value={part.value} placeholder={(Math.floor(p.due / 2) / 100).toFixed(2)} onChange={(e) => setPart({ ...part, value: e.target.value.replace(/[^0-9.]/g, "") })} />
                  <div className="wt-pills" style={{ marginTop: 8 }}><button type="button" className="wt-pill" onClick={() => setPart({ ...part, value: (Math.floor(p.due / 2) / 100).toFixed(2) })}>Half · {formatMoney(Math.floor(p.due / 2))}</button></div>
                  <div className="mlabel">Paid by</div>
                  <div className="wt-pills" role="radiogroup" aria-label="Paid by">
                    {hasCash && <button type="button" role="radio" aria-checked={part.method === "cash"} className={`wt-pill${part.method === "cash" ? " sel" : ""}`} onClick={() => setPart({ ...part, method: "cash" })}>Cash</button>}
                    {partWays.map((t) => <button type="button" key={t.id} role="radio" aria-checked={part.method === t.id} className={`wt-pill${part.method === t.id ? " sel" : ""}`} onClick={() => setPart({ ...part, method: t.id })}>{t.label}</button>)}
                  </div>
                  <p className="wt-pnote">{cents >= p.due ? `A part is less than ${formatMoney(p.due)}. To pay it all, close this and choose the method.` : ok ? `${formatMoney(p.due - cents)} will be left to pay.` : "PayNow QR, member credit and vouchers pay what is left, on the payment screen."}</p>
                </div>
                <button className="savebar" disabled={!ok}>Save</button>
              </form>
            </div>
          );
        })()}
        {vAsk && (() => {
          const cents = Math.round(Number(vAsk.value || 0) * 100);
          return (
            <div className="wt-ovl" role="dialog" aria-modal="true" aria-label={`${vAsk.label} voucher`}>
              <form className="wt-panel wt-newp" onSubmit={(e) => { e.preventDefault(); if (cents > 0) { p.onVoucher(vAsk.id, cents); setVAsk(null); } }}>
                <div className="body">
                  <button type="button" className="x" aria-label="Close" onClick={() => setVAsk(null)}>✕</button>
                  <div className="mtitle">{vAsk.label}</div>
                  <label className="mlabel" htmlFor="wt-vamt">Voucher amount</label>
                  <input id="wt-vamt" className="notein" inputMode="decimal" autoFocus value={vAsk.value} placeholder={(p.due / 100).toFixed(2)} onChange={(e) => setVAsk({ ...vAsk, value: e.target.value.replace(/[^0-9.]/g, "") })} />
                  <p className="wt-pnote">No change is given on a voucher. {formatMoney(p.due)} is left to pay.</p>
                </div>
                <button className="savebar" disabled={cents <= 0}>Save</button>
              </form>
            </div>
          );
        })()}
        {leave && (
          <div className="wt-ovl" role="alertdialog" aria-modal="true" aria-label="Go back to the order?">
            <div className="wt-panel wt-newp">
              <div className="body">
                <div className="mtitle">Go back to the order?</div>
                <p>This will remove existing payments made on this order{p.taken.length ? <> ({p.taken.map((r) => r.label).join(", ")}). Hand the voucher{p.taken.length === 1 ? "" : "s"} back to the customer.</> : "."}</p>
                <div className="wt-newbtns">
                  <button className="wt-pbtn" onClick={() => setLeave(false)}>Stay</button>
                  <button className="wt-pbtn go" onClick={() => { setLeave(false); p.onPayBack(); }}>Remove payments and go back</button>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="wt">
      <header className="wt-top">
        <button className="wt-burger" aria-label="Menu" onClick={() => setDrawer(true)}>≡</button>
        <span className="wt-name">{p.shop}</span>
        {waiting.length > 0 && <a className="wt-newbadge" href="/online">{waiting.length} new order{waiting.length === 1 ? "" : "s"}</a>}
        <label className="wt-search"><span aria-hidden="true">⌕</span><input value={query} onChange={(e) => setQuery(e.target.value)} onFocus={(e) => e.target.select()} placeholder="Search for Category or Item" aria-label="Search for Category or Item" /></label>
        <div className="wt-tkhead">
          <button className="wt-addcust" onClick={p.onCustomer}>{p.customer ? `👤 ${p.customer}` : "👤₊ Add Customer"}</button>
          <button className="wt-chev" aria-label="Ticket menu" aria-expanded={menuOpen} onClick={(e) => { e.stopPropagation(); setMenuOpen((v) => !v); }}>⌄</button>
          {menuOpen && (
            <div className="wt-tkmenu" role="menu">
              {p.onSend && <button role="menuitem" onClick={act(p.onSend)}>🍳&ensp;Send to Kitchen</button>}
              <button role="menuitem" onClick={act(() => { setTable(p.spot); setNote(p.note); setAsk("edit"); })}>✎&ensp;Edit Ticket / Note</button>
              {p.onOpenItem && <button role="menuitem" onClick={act(p.onOpenItem)}>＋&ensp;Open Item (not on the menu)</button>}
              <button role="menuitem" onClick={act(p.onPark)}>🅿&ensp;Park Order</button>
              <button role="menuitem" onClick={act(p.onRetrieve)}>⤓&ensp;Retrieve Orders ({p.held}){p.heldOld ? <span className="wt-oldmark"> · {p.heldOld} old</span> : null}</button>
              <button role="menuitem" className="void" onClick={act(p.onVoid)}>✕&ensp;Void Order</button>
            </div>
          )}
        </div>
      </header>
      <div className="wt-main">
        <nav className="wt-rail" aria-label="Categories">
          {groups.map(([c], i) => <button key={c} className={at === c ? "on" : ""} onClick={() => { setQuery(""); setAt(c); requestAnimationFrame(() => centre.current?.querySelector(`#wt-sec-${i}`)?.scrollIntoView({ behavior: "smooth" })); }}>{c}</button>)}
        </nav>
        <section className="wt-centre" ref={centre}>
          {find ? (
            <><h2 className="wt-sechead">Search results</h2>{hits.length ? <div className="wt-grid">{hits.map(card)}</div> : <p className="wt-none">No items match.</p>}</>
          ) : groups.map(([c, items], i) => <div key={c}><h2 className="wt-sechead" id={`wt-sec-${i}`}>{c}</h2><div className="wt-grid">{items.map(card)}</div></div>)}
        </section>
        <aside className="wt-ticket">
          <div className="wt-strip" role="group" aria-label="Order type">
            {p.channels.map((c) => <button key={c.id} className={c.id === p.channelId ? "on" : ""} aria-pressed={c.id === p.channelId} onClick={() => p.onChannel(c.id)}>{c.name}</button>)}
          </div>
          <div className="wt-lines">
            {p.spot || p.note ? <div className="wt-tkmeta">{p.spot ? <>Table No. {p.spot}</> : null}{p.spot && p.note ? " · " : ""}{p.note}</div> : null}
            {!p.bag.length ? <div className="wt-empty">Order is empty</div> : p.bag.map((l) => (
              <div className="wt-tline" key={l.key} role="button" tabIndex={0} onClick={() => p.onLine(l.key)} onKeyDown={(e) => { if (e.key === "Enter") p.onLine(l.key); }}>
                <div className="r1"><span className="qty">{l.qty}</span><span className="nm">{nameOf(l)}</span><span className="amt">{formatMoney(effUnit(l) * l.qty)}</span></div>
                {lineDetails(l).filter((d) => !variantOf(l).some((v) => d.text === v || d.text.startsWith(`${v} ·`))).map((d, n) => <div className={d.strong ? "note" : "sub"} key={n}>{d.text}{d.amount ? ` · ${d.amount}` : ""}</div>)}
              </div>
            ))}
          </div>
          <div className="wt-totals">
            {p.flash && <div className="wt-flash" role="status">{p.flash}</div>}
            <button className="wt-discbtn" onClick={p.onDiscount}>+ Discount</button>
            {summary}
            <div className="wt-trow grand"><span>Total <small>({count} item{count === 1 ? "" : "s"})</small></span><span>{formatMoney(p.total)}</span></div>
            <button className={`wt-charge${p.bag.length ? " on" : ""}`} onClick={charge}>CHARGE {formatMoney(p.due)}</button>
          </div>
        </aside>
      </div>

      {ask && (
        <div className="wt-ovl" role="dialog" aria-modal="true" aria-label={ask === "table" ? "Customer Ticket" : "Edit Ticket / Note"}>
          <form className="wt-panel" onSubmit={(e) => { e.preventDefault(); p.onSpot(table.trim()); if (ask === "edit") p.onNote(note.trim()); else p.onCharge(); setAsk(null); }}>
            <div className="body">
              <button type="button" className="x" aria-label="Close" onClick={() => setAsk(null)}>✕</button>
              <div className="mtitle">{ask === "table" ? "Customer Ticket" : "Edit Ticket / Note"}</div>
              {ask === "edit" && <><div className="mlabel">Order Type</div><div className="wt-fixed">{channel?.name}</div></>}
              <label className="mlabel" htmlFor="wt-table">Table No.</label>
              <input id="wt-table" className="notein" autoFocus value={table} maxLength={20} onChange={(e) => setTable(e.target.value)} />
              {ask === "edit" && <><label className="mlabel" htmlFor="wt-note">Note</label><input id="wt-note" className="notein" placeholder="Add Note" value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} /></>}
            </div>
            <button className="savebar">{ask === "table" ? "Next" : "Save"}</button>
          </form>
        </div>
      )}

      {ring && (
        // Bottom-left and never over the ticket (handover §3): the cashier carries on with the order in hand. It stays, and rings, until looked at.
        <div className="wt-otoast" role="status" aria-label="You have a new order!">
          <button className="x" aria-label="Close" onClick={() => setSeen(waiting.map((o) => o.orderId))}>✕</button>
          <div className="t1">You have a new order!</div>
          <div className="t2">
            {fresh.slice(0, 3).map((o) => <div key={o.orderId}>{o.spot ? `Table ${o.spot}` : "Online order"} · {new Date(o.openedAt).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })} · {((n) => `${n} item${n === 1 ? "" : "s"}`)(o.lines.reduce((n, l) => n + l.qty, 0))}</div>)}
            {fresh.length > 3 && <div>and {fresh.length - 3} more</div>}
          </div>
          <a className="view" href="/online">View Order</a>
        </div>
      )}

      {drawer && (
        <div className="wt-ovl left" onClick={() => setDrawer(false)}>
          <nav className="wt-drawer" aria-label="Main menu" onClick={(e) => e.stopPropagation()}>
            <div className="wt-dstat">
              <span className={`dot${p.online ? " ok" : ""}`} />
              <span className="st">{p.online ? "Online" : "Offline"}<small>Last sync: {sync.lastSyncAt ? new Date(sync.lastSyncAt).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }) : "not yet"}</small></span>
              <button className="wt-syncbtn" disabled={sync.syncing || !p.online} onClick={() => void syncNow()}>{sync.syncing ? "Syncing…" : "Sync"}</button>
              <a className="wt-bell" href="/online" aria-label={waiting.length ? `${waiting.length} new online order${waiting.length === 1 ? "" : "s"}` : "Online orders"}>🔔{waiting.length > 0 && <b>{waiting.length}</b>}</a>
            </div>
            {DRAWER.map(([label, href]) => (label === "REGISTER" && p.onRegister ? <button key={label} onClick={() => { setDrawer(false); p.onRegister?.(); }}>{label}</button> : href ? <a key={label} href={href}>{label}</a> : <button key={label} className="on" onClick={() => setDrawer(false)}>{label}</button>))}
            <div className="wt-dfoot">{p.shop}<br /><b>{p.staff || "Not signed in"}</b><br /><a href="/login">Change user</a></div>
          </nav>
        </div>
      )}
    </div>
  );
}

/**
 * "Apply Discounts to Bill", Waffle's way: one row for each of the shop's own discount reasons (Back office, Discount rules).
 * A reason the shop has given a percentage is a set discount ("EV10" is 10% off); any other is "Variable" and opens the till's
 * usual discount screen. Limits and manager approval are the till's own.
 */
export function WaffleDiscounts({ reasons, fixed, onPercent, onVariable, onClose }: { reasons: string[]; /** The reasons that are a set discount, and their percentage. */ fixed: Record<string, number>; onPercent: (name: string, percent: number) => void; onVariable: (name: string) => void; onClose: () => void }) {
  const rows = reasons.map((name) => ({ name, percent: fixed[name] ?? null }));
  const [sel, setSel] = useState<number | null>(null);
  const save = () => { if (sel === null) return onClose(); const r = rows[sel]!; if (r.percent === null) onVariable(r.name); else onPercent(r.name, r.percent); };
  return (
    <div className="wt-ovl" role="dialog" aria-modal="true" aria-label="Apply Discounts to Bill">
      <div className="wt-panel">
        <div className="body">
          <button className="x" aria-label="Close" onClick={onClose}>✕</button>
          <div className="mtitle">Apply Discounts to Bill</div>
          {rows.map((r, i) => (
            <div className="wt-drow" key={r.name}><span>{r.name}</span><button className={`wt-chip${sel === i ? " sel" : ""}`} aria-pressed={sel === i} onClick={() => setSel(sel === i ? null : i)}>{r.percent === null ? "Variable" : `−${r.percent}%`}</button></div>
          ))}
        </div>
        <button className="savebar" onClick={save}>Save</button>
      </div>
    </div>
  );
}

/**
 * "Retrieve Orders", Waffle's way: every parked order as a card with what is on it. One is picked, then "Retrieve Order" brings it back.
 * There is no Discard here: an order leaves only by being retrieved and voided, so the reason and the person are recorded.
 */
export function WaffleRetrieve({ held, total, channelName, onRetrieve, onClose }: { held: HeldOrder[]; total: (h: HeldOrder) => number; channelName: (id: string) => string; onRetrieve: (id: string) => void; onClose: () => void }) {
  const [sel, setSel] = useState<string | null>(held.length === 1 ? held[0]!.id : null);
  return (
    <div className="wt-ovl" role="dialog" aria-modal="true" aria-label="Retrieve Orders">
      <div className="wt-panel wide">
        <div className="body">
          <button className="x" aria-label="Close" onClick={onClose}>✕</button>
          <div className="mtitle">Retrieve Orders</div>
          {held.some((h) => heldSince(h.savedAt)) && <p className="wt-oldnote">{held.filter((h) => heldSince(h.savedAt)).length} parked from an earlier day. Retrieve each one and take payment, or void it with a reason.</p>}
          {!held.length ? <p className="wt-none">No parked orders.</p> : (
            <div className="wt-held">
              {[...held].sort((a, b) => b.savedAt - a.savedAt).map((h) => (
                <button key={h.id} className={`wt-heldcard${sel === h.id ? " sel" : ""}`} aria-pressed={sel === h.id} onClick={() => setSel(h.id)}>
                  <b>{formatMoney(total(h))}</b>
                  <span className="meta">{channelName(h.channelId)}{h.spot ? ` · Table No. ${h.spot}` : ""}</span>
                  <span className="meta">{new Date(h.savedAt).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}</span>
                  {heldSince(h.savedAt) && <span className="old">Parked {heldSince(h.savedAt)}</span>}
                  {h.bag.slice(0, 5).map((l) => <span className="ln" key={l.key}>{l.qty} × {nameOf(l)}</span>)}
                  {h.bag.length > 5 && <span className="ln">+ {h.bag.length - 5} more</span>}
                  {h.orderNote ? <span className="ln note">{h.orderNote}</span> : null}
                </button>
              ))}
            </div>
          )}
        </div>
        <button className="savebar" disabled={!sel} onClick={() => { if (sel) { onRetrieve(sel); onClose(); } }}>Retrieve Order</button>
      </div>
    </div>
  );
}

/** The country calling code and how many digits a local number has, by the outlet's country (from its tax pack). Unknown = the whole number is typed. */
const DIAL: Record<string, [string, number]> = { SG: ["65", 8], MY: ["60", 9], ID: ["62", 9], TH: ["66", 9], PH: ["63", 10], VN: ["84", 9], HK: ["852", 8], AU: ["61", 9], GB: ["44", 10], US: ["1", 10] };

/**
 * "Add Customer", Waffle's way: the country code, a number pad, and "Add Customer" once the number is complete. The number is looked up
 * among the shop's members; nobody is made a member without the cashier saying so. A name search stays one tap away (the till's usual screen).
 */
export function WaffleMember({ country, onFound, onOther, onClose }: { country?: string; onFound: (memberId: string) => void; /** The till's usual member screen (search by name). */ onOther: () => void; onClose: () => void }) {
  const [dial, need] = DIAL[(country ?? "").toUpperCase()] ?? ["", 8];
  const [digits, setDigits] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [missing, setMissing] = useState(false);
  const full = `+${dial}${digits}`;
  const ready = digits.length >= need && !busy;
  const press = (k: string) => { setMsg(""); setMissing(false); setDigits((d) => (k === "back" ? d.slice(0, -1) : d.length < 15 ? d + k : d)); };
  const find = async () => {
    setBusy(true); setMsg("");
    const r = await staffFetch(`/api/members?q=${encodeURIComponent(digits)}`);
    setBusy(false);
    if (!("res" in r)) return setMsg(r.problem);
    if (!r.res.ok) return setMsg("Members could not be searched. Check the connection.");
    const want = `${dial}${digits}`;
    const hit = ((await r.res.json()) as { members: Array<{ id: string; phone: string | null }> }).members.filter((m) => (m.phone ?? "").replace(/\D/g, "") === want);
    if (hit.length === 1) return onFound(hit[0]!.id);
    setMissing(true);
    setMsg(hit.length ? "More than one member has this number. Search by name instead." : "No member has this number.");
  };
  const add = async () => {
    setBusy(true); setMsg("");
    const r = await staffFetch("/api/members", { body: { phone: full } });
    setBusy(false);
    if (!("res" in r)) return setMsg(r.problem);
    if (!r.res.ok) return setMsg("That number could not be added. Check it and try again.");
    onFound(((await r.res.json()) as { member: { id: string } }).member.id);
  };
  return (
    <div className="wt-ovl" role="dialog" aria-modal="true" aria-label="Add Customer">
      <div className="wt-panel wt-memp">
        <div className="body">
          <button className="x" aria-label="Close" onClick={onClose}>✕</button>
          <div className="mtitle">Add Customer</div>
          <div className="wt-phone" aria-live="polite">{dial ? <span className="cc">+{dial}</span> : <span className="cc">+</span>}<b>{digits || <i>Mobile number</i>}</b></div>
          <div className="wt-keys">
            {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((k) => <button key={k} onClick={() => press(k)}>{k}</button>)}
            <span />
            <button onClick={() => press("0")}>0</button>
            <button aria-label="Delete the last digit" onClick={() => press("back")}>⌫</button>
          </div>
          {msg && <p className="wt-memmsg" role="alert">{msg}</p>}
          {missing && !msg.startsWith("More") && <button className="wt-pbtn wide" disabled={busy} onClick={() => void add()}>Add {full} as a new member</button>}
          <button className="wt-link" onClick={onOther}>Search by name</button>
        </div>
        <button className="savebar" disabled={!ready} onClick={() => void find()}>{busy ? "Loading…" : "Add Customer"}</button>
      </div>
    </div>
  );
}
