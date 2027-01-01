import { useEffect, useMemo, useState } from "react";
import { awaitingOnlinePayment, defaultSelection, fixVariantPair, formatMoney, paymentLabel, productMix, reportDay, resolveOptions, roundTotal, shownGroups, summarize, variantDead, withPartDefaults, type BusinessConfig, type ChosenOptionInput, type MenuEntry, type OptionGroup, type OrderState } from "@pos/core";
import { apiUrl } from "../base";
import { staffFetch } from "../auth";
import { useOrders } from "../hooks";
import { chime } from "../announcer";
import { unsynced } from "../db";
import { cashMove, drawerHistory, shiftReport, useShift, type DrawerHistory } from "../shift";
import { effUnit, type BagLine } from "./types";
import { lineDetails } from "./TicketPanel";
import type { Tender } from "./PayPanel";
import { WaffleTill, type WaffleTillProps } from "./WaffleTill";
import { CardMarks } from "./CardMarks";
import { setPref, usePrefs } from "../prefs";
import { READY_LOOKS, lookOf } from "../looks";
import { appVersion } from "../pwaUpdate";
import { go } from "../nav";
import "./grid.css";

/**
 * The F-Template: the till laid out the way staff who come from the POS it replaces know it (TengSern's prototype of 31 Dec 2026,
 * built from the screen captures of 29 to 31 Dec). The order is on the left with its four chips and its Dine / Qty / Name / Each /
 * Total columns; the right is a grid of categories over a grid of items; payment is a keypad under "AMOUNT TENDERED".
 * It is a layout only, like the W-Template: every price, discount, tax, member and payment is the till's own (Pos.tsx), and none of
 * the other product's name, logo, artwork or photos is used.
 */
export interface GridTillProps extends WaffleTillProps {
  /** The order's dining channel is eaten here ("in") or taken away ("out"). */
  dineIn: boolean;
  channelName: string;
  pax: number;
  onPax: () => void;
  onDining: () => void;
  /** HOME: the floor plan, where the shop serves tables. */
  onHome?: () => void;
  onQty: (key: string, d: number) => void;
  onRemove: (key: string) => void;
  onSplit?: () => void;
  /** The pay pad's PRINT (the bill for the customer) and MERGE (combine another open order into this one). */
  onPrintBill?: () => void;
  /** "Delete All Items", after its "Are you sure?". */
  onClear?: () => void;
  onMerge?: () => void;
  /** The order's number once it has been sent. */
  orderNo?: string;
  /** The shop's named discounts and which are on this order: one on the bill, and per name the lines that carry it. */
  disc?: { list: Array<{ name: string; percent: number }>; bill: string | null; item: Record<string, string[]> };
  onDisc: (bill: string | null, item: Record<string, string[]>, account?: { id: string; name: string }) => void;
  onAccount?: () => Promise<{ id: string; name: string } | null>;
  /** What each discount takes off, by its id. */
  discCents: Record<string, number>;
  onCode: () => void;
  /** Change a line not yet sent: hold it back from the kitchen, or its special request. */
  onLinePatch: (key: string, patch: { hold?: boolean; note?: string }) => void;
  /** The shop sends to a kitchen in rounds, so a line can be held. */
  canHold: boolean;
  /** ORDER LIST. */
  onList?: () => void;
  onReports?: () => void;
  onFulfilled?: () => void;
  onPre?: () => void;
  onStock?: () => void;
  onBalance?: () => void;
  onSettle?: () => void;
  onDaily?: () => void;
  onSettings?: () => void;
  onPage?: GridMenu["onPage"];
  /** The order's place in the kitchen's queue: Normal or Urgent. */
  urgent?: boolean;
  onUrgent?: () => void;
  /** Where each sent line is, by its line id: made, or served. */
  kitchen?: Record<string, "ready" | "served">;
  /** SERVE: the order has lines at the kitchen. */
  onServe?: () => void;
  /** Other choices for a line not yet sent. Gives back the line's new key (the same choices as another line join it). */
  onOptions: (key: string, sel: ChosenOptionInput[]) => string | undefined;
}

const photo = (m: MenuEntry) => (m.imageVersion ? apiUrl(`/api/products/${m.id}/image?v=${m.imageVersion}`) : null);
const PER_PAGE = 16;
const plain = (cents: number) => (cents / 100).toFixed(2);
const KEYS = ["1", "2", "3", "Q10", "4", "5", "6", "Q20", "7", "8", "9", "Q50", "C", ".", "0", "BS"];

export function GridTill(p: GridTillProps) {
  const cats = useMemo(() => [...new Set(p.menu.map((m) => m.category))], [p.menu]);
  const [cat, setCat] = useState<string>("");
  const [sub, setSub] = useState<string>("");
  const [page, setPage] = useState(0);
  const [search, setSearch] = useState<string | null>(null);
  const [ask, setAsk] = useState<null | "more" | "note" | "table" | "tenders" | "clear" | "disc" | "adddisc">(null);
  const [text, setText] = useState("");
  const [tendered, setTendered] = useState("");
  const [other, setOther] = useState<Tender | null>(null);
  const [said, setSaid] = useState("");
  const [editKey, setEditKey] = useState<string | null>(null);
  const [now, setNow] = useState(() => new Date());
  useEffect(() => { const t = setInterval(() => setNow(new Date()), 1000); return () => clearInterval(t); }, []);
  const current = cats.includes(cat) ? cat : cats[0] ?? "";
  const inCat = p.menu.filter((m) => m.category === current);
  const subs = [...new Set(inCat.map((m) => m.subcategory).filter((s): s is string => !!s))];
  const q = (search ?? "").trim().toLowerCase();
  const items = search !== null ? (q ? p.menu.filter((m) => m.name.toLowerCase().includes(q)) : p.menu) : sub && subs.includes(sub) ? inCat.filter((m) => m.subcategory === sub) : inCat;
  const pages = Math.max(1, Math.ceil(cats.length / PER_PAGE));
  const count = p.bag.reduce((n, l) => n + l.qty, 0);
  const paying = !!p.pay;
  const editing = !paying && editKey ? p.bag.find((l) => l.key === editKey && !l.sent) : undefined;
  useEffect(() => { if (!paying) { setTendered(""); setOther(null); setSaid(""); } }, [paying]);

  // Cash is asked for rounded by the outlet's own rule; the bill itself never changes.
  const cashDue = p.cashStep >= 2 ? roundTotal(p.due, { stepCents: p.cashStep, mode: "nearest" }) : p.due;
  const typed = Math.round(Number(tendered || 0) * 100);
  const key = (k: string) => {
    setSaid("");
    setTendered((cur) => {
      if (k === "C") return "";
      if (k === "BS") return cur.slice(0, -1);
      if (k.startsWith("Q")) return k.slice(1);
      if (k === ".") return cur.includes(".") ? cur : `${cur || "0"}.`;
      if (cur.includes(".") && cur.split(".")[1]!.length >= 2) return cur;
      return cur.length >= 8 ? cur : `${cur === "0" ? "" : cur}${k}`;
    });
  };
  const cash = () => {
    if (p.onShift) return p.onShift();
    const received = typed > 0 ? typed : cashDue;
    if (received < cashDue) return setSaid(`${formatMoney(received)} is less than the amount due, ${formatMoney(cashDue)}.`);
    p.onCash(received);
  };
  const tender = (id: Tender) => {
    const t = p.tenders.find((x) => x.id === id);
    setAsk(null);
    if (!t || t.disabled) return;
    if (id === "cash") return cash();
    if (id === "qr" && p.onQr) return p.onQr();
    if (t.terminal && p.onTerminal) return p.onTerminal(id);
    if (t.group === "voucher" && t.valueCents) return p.onVoucher(id, t.valueCents);
    setOther(id);
  };

  // A line still on the till opens beside the order, as staff know it; one already sent opens the till's own box (void, fire, move).
  const tapLine = (l: BagLine) => (l.sent || paying ? p.onLine(l.key) : setEditKey(l.key));

  const cart = (
    <section className="gt-cart" aria-label="Order">
      <div className="gt-chead">
        <div className="gt-ctop"><span className="gt-user">{p.staff || p.shop}<br /><span>{now.toLocaleTimeString("en-GB")}</span></span>{p.orderNo ? <span className="gt-orderno">{p.orderNo} / order #</span> : null}</div>
        <div className="gt-chips">
          <button onClick={p.onPax}><b>{p.pax}</b><span>Pax</span></button>
          <button onClick={p.onCustomer}><b>{p.customer ?? "None"}</b><span>customer</span></button>
          <button onClick={() => (p.dineIn ? (setText(p.spot), setAsk("table")) : p.onDining())}><b>{p.dineIn ? p.spot || "None" : "—"}</b><span>table</span></button>
          <button onClick={p.onDining}><b>{p.channelName}</b><span>order type</span></button>
          {p.onUrgent ? <button className={p.urgent ? "urgent" : ""} aria-pressed={!!p.urgent} onClick={p.onUrgent}><b>{p.urgent ? "Urgent" : "Normal"}</b><span>queue</span></button> : null}
        </div>
      </div>
      <div className="gt-cols"><span>Dine</span><span>Qty</span><span>Name</span><span className="r">Each</span><span className="r">Total</span></div>
      <div className="gt-lines">
        {p.bag.map((l: BagLine) => (
          <div key={l.key} className="gt-line" role="button" tabIndex={0} aria-current={editing?.key === l.key ? "true" : undefined} onClick={() => tapLine(l)} onKeyDown={(e) => { if (e.key === "Enter") tapLine(l); }}>
            <div className="gt-lgrid">
              <span className={`gt-dine${p.dineIn && !l.channelName ? "" : " out"}`}>{p.dineIn && !l.channelName ? "in" : "out"}</span>
              <span>{l.qty}</span>
              <span className="gt-lname">{l.item.name}{l.hold ? <em className="gt-hold">HOLD</em> : null}</span>
              {!l.sent ? (
                <span className="gt-acts">
                  <button className="del" aria-label={`Remove ${l.item.name}`} onClick={(e) => { e.stopPropagation(); p.onRemove(l.key); }}>🗑</button>
                  <button className="plus" aria-label={`One more ${l.item.name}`} onClick={(e) => { e.stopPropagation(); p.onQty(l.key, 1); }}>⊕</button>
                </span>
              ) : <span />}
              <span className="r">{plain(effUnit(l))}</span>
              <span className="r">{plain(effUnit(l) * l.qty)}</span>
            </div>
            {lineDetails(l).filter((d) => !/ off · /.test(d.text)).map((d, i) => <div key={i} className={`gt-ldet${d.strong ? " strong" : ""}`}><span>{d.text}</span><span>{d.amount ?? ""}</span></div>)}
            {(l.discounts ?? []).map((d) => <div key={d.id} className="gt-ldet disc"><span>{d.reason || "Discount"}{d.kind === "percent" ? ` ${d.value}%` : ""} (-{plain(p.discCents[d.id] ?? 0)})</span></div>)}
            {l.sent ? <div className={`gt-lstat${p.kitchen?.[l.sent.lineId] === "served" ? " served" : ""}`}>{p.kitchen?.[l.sent.lineId] === "served" ? "Served" : p.kitchen?.[l.sent.lineId] === "ready" ? "Ready" : l.hold ? "Held, not yet fired" : "Preparing in Kitchen"}</div> : null}
          </div>
        ))}
      </div>
      <div className="gt-cfoot">
        <div className="gt-count"><span>{count ? `Total ${count} Item${count === 1 ? "" : "s"}` : ""}</span>{p.note ? <span className="gt-notetext">“{p.note}”</span> : <span />}<button onClick={() => { setText(p.note); setAsk("note"); }}>Add Notes</button></div>
        <div className="gt-totals">
          <span>SUBTOTAL</span><span className="v">{formatMoney(p.subtotal)}</span><span className="b">GRAND TOTAL</span><span className="v b">{formatMoney(p.total)}</span>
          {p.off.map((r, i) => <RowPair key={`o${i}`} cls="disc" label={r.label} value={`-${plain(r.cents)}`} />)}
          {p.service !== null ? <RowPair label="Service charge" value={formatMoney(p.service)} /> : null}
          {p.added.map((r, i) => <RowPair key={`a${i}`} label={r.label} value={formatMoney(r.cents)} />)}
          {p.taken.map((r, i) => <RowPair key={`t${i}`} cls="disc" label={r.label} value={formatMoney(r.cents)} />)}
          <span>AMOUNT DUE</span><span className="v">{formatMoney(p.total)}</span><span className="due">BALANCE DUE</span><span className="v due">{formatMoney(p.due)}</span>
        </div>
        {p.bag.length > 0 && (
          <div className="gt-actions">
            <button className="round" aria-label="Discount" onClick={() => setAsk("disc")}>✂</button>
            <button className="round" aria-label="Clear order" onClick={() => setAsk("clear")}>🗑</button>
            <button className="round" aria-label="More actions" onClick={() => setAsk("more")}>···</button>
            {p.onSend ? <button className="send" onClick={p.onSend}>SEND</button> : p.onServe ? null : <span className="grow" />}
            {p.onServe ? <button className="serve" onClick={p.onServe}>SERVE</button> : null}
            <button className="pay" onClick={() => (p.onShift ? p.onShift() : p.onCharge())}>PAY</button>
          </div>
        )}
      </div>
    </section>
  );

  const menu = (
    <section className="gt-menu" aria-label="Menu">
      {search !== null ? (
        <div className="gt-searchbar"><button aria-label="Back to the categories" onClick={() => setSearch(null)}>←</button><input autoFocus placeholder="Search Menu Items" aria-label="Search Menu Items" value={search} onChange={(e) => setSearch(e.target.value)} /></div>
      ) : (
        <div className="gt-band">
          <span className="gt-rail">CATEGORY</span>
          <div className="gt-catcol">
            <div className="gt-cats">
              {cats.slice(page * PER_PAGE, page * PER_PAGE + PER_PAGE).map((c) => <button key={c} className={c === current ? "on" : ""} onClick={() => { setCat(c); setSub(""); }}>{c}</button>)}
            </div>
            {subs.length > 0 && <div className="gt-subs"><button className={!sub ? "on" : ""} onClick={() => setSub("")}>All</button>{subs.map((s) => <button key={s} className={sub === s ? "on" : ""} onClick={() => setSub(s)}>{s}</button>)}</div>}
            {pages > 1 && <div className="gt-dots">{Array.from({ length: pages }, (_, i) => <button key={i} aria-label={`Categories, page ${i + 1}`} className={i === page ? "on" : ""} onClick={() => setPage(i)} />)}</div>}
          </div>
        </div>
      )}
      <div className="gt-itemsband">
        <span className="gt-rail dark">MENU ITEMS</span>
        <div className="gt-items">
          {items.map((m) => { const img = photo(m); return (
            <button key={m.id} className={`gt-tile${m.soldOut || m.off ? " na" : ""}`} style={img ? { backgroundImage: `linear-gradient(#0006, #0006), url(${img})` } : undefined} onClick={() => p.onAdd(m)} onContextMenu={p.onManage ? (e) => { e.preventDefault(); p.onManage!(m); } : undefined}>
              <span className="nm">{m.name}</span>
              {m.soldOut || m.off ? <span className="badge out">Unavailable</span> : null}
              <span className="pr">{m.openPrice ? "" : formatMoney(m.priceCents)}</span>
            </button>
          ); })}
          {!items.length && <p className="gt-none">No items.</p>}
        </div>
        {search === null && <button className="gt-fab" aria-label="Search menu items" onClick={() => setSearch("")}>🔍</button>}
      </div>
    </section>
  );

  const tenderLabel = (id: Tender) => p.tenders.find((t) => t.id === id)?.label ?? "";
  const whole = (tendered || "0").split(".")[0] || "0", cents = `${(tendered.split(".")[1] ?? "")}00`.slice(0, 2);
  const payPad = paying && (
    <section className="gt-pay" aria-label="Payment">
      {other ? (
        <div className="gt-other"><button className="gt-hide" onClick={() => setOther(null)}>← {tenderLabel(other)}</button><div className="proto gt-otherbody">{p.pay!(other)}</div></div>
      ) : (
        <>
          <div className="gt-paytop"><span className="lbl">AMOUNT TENDERED</span><button className="gt-hide" onClick={p.onPayBack}>Hide</button></div>
          <div className="gt-amount">$ {whole}<small>.{cents}</small></div>
          <div className="gt-paymid">
            <div className="gt-keys">{KEYS.map((k) => <button key={k} className={k.startsWith("Q") ? "quick" : k === "C" || k === "BS" ? "warn" : ""} aria-label={k === "BS" ? "Backspace" : k === "C" ? "Clear" : k.replace("Q", "")} onClick={() => key(k)}>{k === "BS" ? "⌫" : k.replace("Q", "")}</button>)}</div>
            <div className="gt-tenders">
              <button className={`cash${typed > 0 ? " ready" : ""}`} disabled={p.busy} onClick={cash}>CASH</button>
              <button className="more" aria-label="Other ways to pay" disabled={p.busy} onClick={() => setAsk("tenders")}>···</button>
            </div>
          </div>
          <p className="gt-paynote" role="status">{said || `Amount due ${formatMoney(cashDue)}${cashDue !== p.due ? ` in cash (${formatMoney(p.due)} otherwise)` : ""}`}</p>
          <div className="gt-rounds">
            {p.onPrintBill ? <button onClick={p.onPrintBill}>PRINT</button> : null}
            <button onClick={p.onVoid}>VOID</button>
            {p.onSplit ? <button onClick={p.onSplit}>SPLIT</button> : null}
            {p.onMerge ? <button onClick={p.onMerge}>MERGE</button> : null}
          </div>
        </>
      )}
    </section>
  );

  return (
    <div className="gt">
      {p.flash && <div className="gt-flash" role="status">{p.flash}</div>}
      <GridTop online={p.online} shop={p.shop} onHome={p.onHome} onList={p.onList} menu={{ staff: p.staff, config: p.config, onHome: p.onHome, onList: p.onList, onFulfilled: p.onFulfilled, onCash: p.onRegister, onReports: p.onReports, onPre: p.onPre, onStock: p.onStock, onBalance: p.onBalance, onSettle: p.onSettle, onDaily: p.onDaily, onSettings: p.onSettings, onPage: p.onPage }} />
      <div className="gt-main">{cart}{payPad || (editing ? <LineEdit key={editing.key} l={editing} dineIn={p.dineIn} canHold={p.canHold} onQty={(d) => (d < 0 && editing.qty <= 1 ? (p.onRemove(editing.key), setEditKey(null)) : p.onQty(editing.key, d))} onPatch={(x) => p.onLinePatch(editing.key, x)} onMore={() => { setEditKey(null); p.onLine(editing.key); }} onOptions={(sel) => { p.onOptions(editing.key, sel); }} onDone={() => setEditKey(null)} /> : menu)}</div>

      {ask === "more" && (
        <Box title="More Actions" onClose={() => setAsk(null)}>
          <ul className="gt-list">
            <li><button onClick={() => setAsk("disc")}>Discount</button></li>
            <li><button onClick={() => setAsk("clear")}>Delete All Items</button></li>
            {p.onRegister ? <li><button onClick={() => { setAsk(null); p.onRegister!(); }}>Open Cash Drawer</button></li> : null}
            {p.onOpenItem ? <li><button onClick={() => { setAsk(null); p.onOpenItem!(); }}>Open Item</button></li> : null}
            <li><button onClick={() => { setAsk(null); p.onPark(); }}>Hold Order</button></li>
            {p.held > 0 ? <li><button onClick={() => { setAsk(null); p.onRetrieve(); }}>Held Orders ({p.held})</button></li> : null}
          </ul>
        </Box>
      )}
      {ask === "disc" && (
        <Box title="Choose Discount" onClose={() => setAsk(null)} foot={<button className="cancel" onClick={() => setAsk(null)}>CANCEL</button>}>
          <ul className="gt-list">
            <li><button onClick={() => (p.disc?.list.length ? setAsk("adddisc") : (setAsk(null), p.onDiscount()))}>Optional Discount</button></li>
            <li><button onClick={() => { setAsk(null); p.onCode(); }}>Discount Code</button></li>
            {p.disc?.list.length ? <li><button onClick={() => { setAsk(null); p.onDiscount(); }}>Other Discount</button></li> : null}
          </ul>
        </Box>
      )}
      {ask === "adddisc" && p.disc && <AddDiscount disc={p.disc} lines={p.bag} onAccount={p.onAccount} onDone={(b, i, acc) => { setAsk(null); p.onDisc(b, i, acc); }} onClose={() => setAsk(null)} />}
      {ask === "clear" && (
        <Box title="Clear Order" onClose={() => setAsk(null)} foot={<><button className="cancel" onClick={() => setAsk(null)}>CANCEL</button><button className="yes" onClick={() => { setAsk(null); (p.onClear ?? p.onVoid)(); }}>YES</button></>}>Are you sure?</Box>
      )}
      {ask === "note" && (
        <Box title="Order Notes" onClose={() => setAsk(null)} foot={<><button className="cancel" onClick={() => setAsk(null)}>CANCEL</button><button className="yes" onClick={() => { p.onNote(text.trim()); setAsk(null); }}>DONE</button></>}>
          <textarea autoFocus rows={4} maxLength={200} placeholder="Type order notes..." aria-label="Order notes" value={text} onChange={(e) => setText(e.target.value)} />
        </Box>
      )}
      {ask === "table" && (
        <Box title="Change Table" onClose={() => setAsk(null)} foot={<><button className="cancel" onClick={() => setAsk(null)}>CANCEL</button><button className="yes" onClick={() => { p.onSpot(text.trim()); setAsk(null); }}>DONE</button></>}>
          <input autoFocus maxLength={12} placeholder="Table" aria-label="Table" value={text} onChange={(e) => setText(e.target.value)} />
          {p.onHome ? <p><button className="link" onClick={() => { setAsk(null); p.onHome!(); }}>Pick on the floor plan</button></p> : null}
        </Box>
      )}
      {ask === "tenders" && (
        <Box title="Add Payment" onClose={() => setAsk(null)}>
          <p>Amount Tendered: {formatMoney(typed > 0 ? typed : p.due)}</p>
          <div className="gt-tiles">
            {p.tenders.filter((t) => !t.optional || !t.disabled).map((t) => <button key={t.id} disabled={!!t.disabled || p.busy} title={t.why} onClick={() => tender(t.id)}>{t.marks === "cards" ? <CardMarks height={22} /> : t.label.toUpperCase()}{t.disabled && t.why ? <small>{t.why}</small> : null}</button>)}
          </div>
        </Box>
      )}
    </div>
  );
}

/** What the side menu opens. Everything in it is the till's own: the labels are the ones staff know. */
export interface GridMenu { staff: string; /** For the new-online-order notice. */ config?: BusinessConfig; onHome?: () => void; onList?: () => void; onFulfilled?: () => void; onCash?: () => void; onReports?: () => void; onPre?: () => void; onStock?: () => void; onBalance?: () => void; onSettle?: () => void; onDaily?: () => void; onSettings?: () => void; onPage?: (page: "credit" | "pending" | "scheduled" | "stockhistory" | "stocktaking" | "stocktakinghistory") => void }

export function GridTop({ online, shop, onHome, home, onList, list, menu }: { online: boolean; shop: string; onHome?: () => void; /** HOME is the screen showing. */ home?: boolean; onList?: () => void; list?: boolean; menu?: GridMenu }) {
  const [open, setOpen] = useState(false);
  useEffect(() => { if (!open) return; const k = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); }; window.addEventListener("keydown", k); return () => window.removeEventListener("keydown", k); }, [open]);
  const act = (fn?: () => void) => () => { setOpen(false); fn?.(); };
  // An order from a customer's own phone that nobody has accepted yet must not be missed (Kickoff C11): a mark on the top bar for as long as
  // it waits, and a notice at the bottom left with a tone that repeats until someone looks.
  const all = useOrders();
  const waiting = menu?.config ? all.filter((o) => o.source === "online" && !o.acceptedAt && o.stage !== "cancelled" && !o.voided && !awaitingOnlinePayment(o, menu.config!)) : [];
  const [seen, setSeen] = useState<string[]>([]);
  const fresh = waiting.filter((o) => !seen.includes(o.orderId));
  const ring = fresh.length > 0;
  useEffect(() => { if (!ring) return; chime("success"); const t = setInterval(() => chime("success"), 8000); return () => clearInterval(t); }, [ring]);
  const [stockOpen, setStockOpen] = useState(false);
  return (
    <>
      <header className="gt-top">
        {menu ? <button className="gt-icon" aria-label="Menu" aria-expanded={open} onClick={() => setOpen(true)}>☰</button> : <a className="gt-icon" href="/settings" aria-label="Menu">☰</a>}
        <span className={`gt-status${online ? "" : " off"}`}><i />{online ? "Connected" : "Disconnected"}</span>
        <span className="gt-shop">{shop}</span>
        <span className="grow" />
        {waiting.length > 0 && <a className="gt-newbadge" href="/online">{waiting.length} new order{waiting.length === 1 ? "" : "s"}</a>}
        <nav aria-label="Main">
          <button className={home ? "on" : ""} onClick={onHome}><span>⌂</span>HOME</button>
          {onList || list ? <button className={list ? "on" : ""} onClick={onList}><span>▤</span>ORDER LIST</button> : <a href="/orders"><span>▤</span>ORDER LIST</a>}
        </nav>
      </header>
      {ring && (
        <div className="gt-otoast" role="status" aria-label="You have a new order!">
          <button className="x" aria-label="Close" onClick={() => setSeen(waiting.map((o) => o.orderId))}>✕</button>
          <b>You have a new order!</b>
          <div className="t2">
            {fresh.slice(0, 3).map((o) => <div key={o.orderId}>{o.spot ? `Table ${o.spot}` : "Online order"} · {new Date(o.openedAt).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })} · {((n) => `${n} item${n === 1 ? "" : "s"}`)(o.lines.reduce((n, l) => n + l.qty, 0))}</div>)}
            {fresh.length > 3 && <div>and {fresh.length - 3} more</div>}
          </div>
          <a className="view" href="/online">View Order</a>
        </div>
      )}
      {open && menu && (
        <div className="gt-scrim side" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <aside className="gt-side" role="dialog" aria-modal="true" aria-label="Side menu">
            <div className="hd"><b>{shop}</b><div className="who"><span>{menu.staff || "Not signed in"}</span><a href="/login" aria-label="Sign out">⏻</a></div></div>
            <div className="ls">
              <button onClick={act(menu.onHome)} disabled={!menu.onHome}>⌂&ensp;Home</button>
              <button onClick={act(menu.onBalance ?? menu.onCash)} disabled={!(menu.onBalance ?? menu.onCash)}>💵&ensp;Cash Balance</button>
              <button onClick={act(menu.onList)} disabled={!menu.onList}>▤&ensp;Order List</button>
              <button onClick={act(menu.onFulfilled)} disabled={!menu.onFulfilled}>✓&ensp;Fulfilled Order</button>
              <a href="/online">◷&ensp;Online Orders</a>
              {menu.onPage ? <button onClick={act(() => menu.onPage!("scheduled"))}>◷&ensp;Scheduled Order List</button> : null}
              {menu.onPage ? <button onClick={act(() => menu.onPage!("credit"))}>▦&ensp;Credit Sales List</button> : null}
              {menu.onStock && menu.onPage ? (
                <>
                  <button aria-expanded={stockOpen} onClick={() => setStockOpen((x) => !x)}>▤&ensp;Stock<span style={{ float: "right" }}>{stockOpen ? "▴" : "▾"}</span></button>
                  {stockOpen ? <div className="sub"><button onClick={act(menu.onStock)}>Manage Stock</button><button onClick={act(() => menu.onPage!("stockhistory"))}>Inventory Stock History</button><button onClick={act(() => menu.onPage!("stocktaking"))}>Stock Taking</button><button onClick={act(() => menu.onPage!("stocktakinghistory"))}>Stock Taking History</button></div> : null}
                </>
              ) : menu.onStock ? <button onClick={act(menu.onStock)}>▤&ensp;Stock</button> : <a href="/manager">▤&ensp;Stock</a>}
              <button onClick={act(menu.onPre ?? menu.onReports)} disabled={!(menu.onPre ?? menu.onReports)}>🧾&ensp;Pre-Settlement</button>
              <button onClick={act(menu.onSettle ?? menu.onCash)} disabled={!(menu.onSettle ?? menu.onCash)}>🧾&ensp;Settlement</button>
              {menu.onDaily ? <button onClick={act(menu.onDaily)}>📅&ensp;Daily Closing Summary</button> : <a href="/dashboard">📅&ensp;Daily Closing Summary</a>}
              {menu.onPage ? <button onClick={act(() => menu.onPage!("pending"))}>⬆&ensp;Pending Settlement Upload</button> : null}
              {menu.onSettings ? <button onClick={act(menu.onSettings)}>⚙&ensp;Settings</button> : <a href="/settings">⚙&ensp;Settings</a>}
              <button onClick={act(menu.onCash)} disabled={!menu.onCash}>🕐&ensp;Shift</button>
            </div>
            <div className="ver">{__APP_VERSION__}</div>
          </aside>
        </div>
      )}
    </>
  );
}

/** A line whose choices can be changed here: its own groups, none of them split across parts, and nothing else priced it. */
const choosable = (l: BagLine): boolean => !!l.item.options?.length && !l.weight && !l.build && !l.promoGift && !l.extra && !l.item.options.some((g) => g.split);

/** One line, opened beside the order: quantity, HOLD, its choices and its special request. Everything else about it is in the till's own box. */
function LineEdit({ l, dineIn, canHold, onQty, onPatch, onMore, onDone, onOptions }: { l: BagLine; dineIn: boolean; canHold: boolean; onQty: (d: number) => void; onPatch: (x: { hold?: boolean; note?: string }) => void; onMore: () => void; onDone: () => void; onOptions: (sel: ChosenOptionInput[]) => void }) {
  const [note, setNote] = useState(l.note ?? "");
  const groups = choosable(l) ? l.item.options! : [];
  const [sel, setSelRaw] = useState<ChosenOptionInput[]>(() => l.selection ?? defaultSelection(groups.filter((g) => g.variant)));
  const [tried, setTried] = useState(false);
  const setSel = (f: (cur: ChosenOptionInput[]) => ChosenOptionInput[]) => setSelRaw((cur) => withPartDefaults(groups, f(cur)));
  const shown = useMemo(() => shownGroups(groups, sel), [groups, sel]);
  const kept = sel.filter((x) => shown.some((g) => g.id === x.groupId));
  const units = (g: OptionGroup) => kept.filter((x) => x.groupId === g.id).reduce((n, x) => n + (x.qty ?? 1), 0);
  const least = (g: OptionGroup) => (g.kind === "single" ? (g.required ? 1 : 0) : g.min ?? 0);
  const most = (g: OptionGroup) => (g.kind === "single" ? 1 : g.max ?? (g.kind === "multi" ? g.choices.length : 10));
  const tap = (g: OptionGroup, id: string) => setSel((cur) => {
    const mine = cur.find((x) => x.groupId === g.id && x.choiceId === id), rest = cur.filter((x) => !(x.groupId === g.id && x.choiceId === id));
    if (g.kind === "single") { const next = mine && !g.required ? rest : mine && !g.variant ? rest : [...cur.filter((x) => x.groupId !== g.id), { groupId: g.id, choiceId: id }]; return g.variant ? fixVariantPair(groups, next, g.id) : next; }
    if (g.kind === "multi") return mine ? rest : units(g) >= most(g) ? cur : [...cur, { groupId: g.id, choiceId: id }];
    const q = mine?.qty ?? (mine ? 1 : 0);
    return q >= (g.maxEach ?? 5) || units(g) >= most(g) ? rest : [...rest, { groupId: g.id, choiceId: id, qty: q + 1 }];
  });
  const saveNote = () => { if (note.trim() !== (l.note ?? "")) onPatch({ note: note.trim() }); };
  const done = () => {
    if (groups.length) {
      if (!resolveOptions(groups, kept).ok || shown.some((g) => units(g) < least(g))) return setTried(true);
      saveNote(); onOptions(kept);
    } else saveNote();
    onDone();
  };
  const details = groups.length ? [] : lineDetails(l).filter((d) => !/ off · /.test(d.text) && !d.text.startsWith("Note: "));
  return (
    <section className="gt-edit" aria-label={`Edit ${l.item.name}`}>
      <div className="hd">
        <span className={`gt-dine${dineIn && !l.channelName ? "" : " out"}`}>{dineIn && !l.channelName ? "in" : "out"}</span>
        <b>{l.item.name} ({l.qty})</b>
        {canHold ? <button className={`hold${l.hold ? " held" : ""}`} aria-pressed={!!l.hold} onClick={() => onPatch({ hold: !l.hold })}>{l.hold ? "HELD" : "HOLD"}</button> : null}
      </div>
      <div className="bd">
        <div className="qty"><button className="minus" aria-label="One fewer" onClick={() => onQty(-1)}>−</button><span>{l.qty}</span><button className="plus" aria-label="One more" onClick={() => onQty(1)}>＋</button><em>Quantity</em></div>
        {shown.map((g) => (
          <div key={g.id} className="grp" role="group" aria-label={g.name}>
            <h4>{g.name} (Min: {least(g)}, Max: {most(g)})</h4>
            {units(g) < least(g) && (tried || g.required) ? <div className="req">This is required.</div> : null}
            <div className="opts">
              {g.choices.map((c) => {
                const mine = kept.find((x) => x.groupId === g.id && x.choiceId === c.id), out = !!c.soldOut || variantDead(groups, g, c.id);
                return <button key={c.id} className={mine ? "on" : ""} aria-pressed={!!mine} disabled={out} onClick={() => tap(g, c.id)}>{c.name}{mine?.qty && mine.qty > 1 ? ` ×${mine.qty}` : ""}{out ? <span> Unavailable</span> : c.priceCents ? <span> +{formatMoney(c.priceCents)}</span> : null}</button>;
              })}
            </div>
          </div>
        ))}
        {details.length > 0 && <ul className="det">{details.map((d, i) => <li key={i}><span>{d.text}</span><span>{d.amount ?? ""}</span></li>)}</ul>}
        <label htmlFor="gt-req">Special Request</label>
        <textarea id="gt-req" rows={2} maxLength={140} placeholder={`Special Request for ${l.item.name} (${l.qty})...`} value={note} onChange={(e) => setNote(e.target.value)} onBlur={saveNote} />
        <button className="more" onClick={() => { saveNote(); onMore(); }}>More for this item…</button>
      </div>
      <div className="ft"><button onClick={done}>DONE</button></div>
    </section>
  );
}

const CASHWHEN = new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Singapore" });
const CASHACTS = [["DEPOSIT TO BANK", "out", "Deposit to bank"], ["PAY CASH EXPENSES", "out", ""], ["WITHDRAW CASH", "out", "Withdraw cash"], ["TOP UP CASH", "in", "Top up cash"]] as const;

/**
 * "Cash Balance": what the drawer should hold now, the four cash movements, and everything that moved cash, newest first. It is the
 * cashier's open Rezein shift seen another way: each button records a cash in or cash out on that shift, with its reason.
 */
export function GridCash({ online, shop, onHome, onDrawer, onShift, menu }: { online: boolean; shop: string; menu?: GridMenu; onHome?: () => void; onDrawer?: () => void; /** Rezein's own shift box: open, count and close. */ onShift?: () => void }) {
  const shift = useShift();
  const [bal, setBal] = useState<number | null>(null);
  const [hist, setHist] = useState<DrawerHistory | null>(null);
  const [act, setAct] = useState<null | (typeof CASHACTS)[number]>(null);
  const [amt, setAmt] = useState(""), [why, setWhy] = useState(""), [said, setSaid] = useState(""), [busy, setBusy] = useState(false), [n, setN] = useState(0);
  useEffect(() => {
    if (!shift) { setBal(null); setHist(null); return; }
    let live = true;
    void (async () => { const [r, h] = await Promise.all([shiftReport(shift.id), drawerHistory(shift.id)]); if (!live) return; setBal(r ? r.expectedCashCents : null); setHist(h); })();
    return () => { live = false; };
  }, [shift?.id, n]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = async () => {
    if (!act) return;
    const cents = Math.round(Number(amt || 0) * 100), reason = act[2] ? (why.trim() ? `${act[2]} · ${why.trim()}` : act[2]) : why.trim();
    if (!(cents > 0)) return setSaid("Enter an amount above zero.");
    if (reason.length < 3) return setSaid("Say what it was for.");
    setBusy(true); setSaid("");
    const e = await cashMove(act[1], cents, reason);
    setBusy(false);
    if (e) return setSaid(e);
    setAct(null); setAmt(""); setWhy(""); setN((x) => x + 1);
  };
  return (
    <div className="gt gt-homewrap">
      <GridTop online={online} shop={shop} onHome={onHome} onList={menu?.onList} menu={menu} />
      <div className="gt-olist">
        <h2>Cash Balance</h2>
        {shift ? (
          <>
            <p className="gt-cashnow">Current Cash Balance&ensp;<b>{bal === null ? "…" : formatMoney(bal)}</b></p>
            <div className="gt-cashbtns">
              <button onClick={onDrawer} disabled={!onDrawer}>CASH DRAWER</button>
              {CASHACTS.map((a) => <button key={a[0]} onClick={() => { setAct(a); setAmt(""); setWhy(""); setSaid(""); }}>{a[0]}</button>)}
              {onShift ? <button className="alt" onClick={onShift}>SHIFT</button> : null}
            </div>
            <div className="gt-timeline">
              {[...(hist?.rows ?? [])].reverse().map((r, i) => <div key={i}><b>{r.what}</b>{r.amountCents === null ? "" : ` — ${formatMoney(r.amountCents)}`}<small>{CASHWHEN.format(r.at)}{r.by ? ` · ${r.by}` : ""}</small></div>)}
              {hist ? <div><b>Opening float</b> — {formatMoney(hist.openingFloatCents)}<small>{CASHWHEN.format(hist.openedAt)}</small></div> : null}
            </div>
          </>
        ) : (
          <>
            <p className="gt-none">No shift is open on this till, so there is no cash balance to show.</p>
            {onShift ? <p><button className="gt-print" onClick={onShift}>SHIFT OPEN</button></p> : null}
          </>
        )}
      </div>
      {act ? (
        <div className="gt-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) setAct(null); }}>
          <div className="gt-box" role="dialog" aria-modal="true" aria-label={act[0]}>
            <h3>{act[0]}<button aria-label="Close" onClick={() => setAct(null)}>✕</button></h3>
            <div className="gt-boxbody">
              <input type="number" inputMode="decimal" step="0.01" min={0} autoFocus value={amt} placeholder="Amount" aria-label="Amount" onChange={(e) => setAmt(e.target.value)} />
              <input style={{ marginTop: 10 }} value={why} maxLength={100} placeholder={act[2] ? "Note (optional)" : "What it was for"} aria-label="Note" onChange={(e) => setWhy(e.target.value)} />
              {said ? <p className="gt-said" role="alert">{said}</p> : null}
            </div>
            <div className="gt-boxfoot"><button className="cancel" onClick={() => setAct(null)}>CANCEL</button><button className="yes" disabled={busy} onClick={() => void save()}>DONE</button></div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

const SETTABS = [["display", "Display"], ["monitor", "Monitor"], ["printer", "Printer"], ["paymentterminal", "Payment Terminal"], ["onlineorder", "Online Order"], ["version", "Version"]] as const;
const SIZES = [["compact", "Smaller"], ["standard", "Default"], ["large", "Big"], ["xl", "Bigger"]] as const;

/**
 * "Settings", in the prototype's six tabs. Only what Rezein really keeps is here: the person's own screen choices are changed on the spot;
 * printers, the card terminal and online ordering are set on Rezein's own pages, which each tab opens.
 */
export function GridSettings({ online, shop, outlet, onHome, menu }: { online: boolean; shop: string; outlet: string; menu?: GridMenu; onHome?: () => void }) {
  const prefs = usePrefs();
  const [tab, setTab] = useState<(typeof SETTABS)[number][0]>("display");
  const [printers, setPrinters] = useState<Array<{ id: string; name: string; outletId: string; roles?: string[] }> | null | "no">(null);
  useEffect(() => {
    if (tab !== "printer") return;
    let live = true;
    void staffFetch("/api/printers").then(async (r) => { if (!live) return; setPrinters("res" in r && r.res.ok ? ((await r.res.json()) as { printers: Array<{ id: string; name: string; outletId: string; roles?: string[] }> }).printers : "no"); });
    return () => { live = false; };
  }, [tab]);
  const seg = <T extends string>(list: ReadonlyArray<readonly [T, string]>, now: T, set: (v: T) => void) => <div className="gt-seg">{list.map(([v, l]) => <button key={v} className={now === v ? "on" : ""} aria-pressed={now === v} onClick={() => set(v)}>{l}</button>)}</div>;
  const row = (label: string, control: React.ReactNode) => <div className="gt-setrow"><span>{label}</span>{control}</div>;
  return (
    <div className="gt gt-homewrap">
      <GridTop online={online} shop={shop} onHome={onHome} onList={menu?.onList} menu={menu} />
      <div className="gt-setwrap">
        <div className="gt-settabs">{SETTABS.map(([k, l]) => <button key={k} className={tab === k ? "on" : ""} aria-pressed={tab === k} onClick={() => setTab(k)}>{l}</button>)}</div>
        <div className="gt-olist">
          <h2>Settings</h2>
          {tab === "display" ? (
            <>
              <p className="gt-outlet">Current Device: <b>{outlet}</b>{menu?.staff ? <> · these choices are saved for {menu.staff}</> : null}</p>
              <h4 className="gt-setgroup">Menu Display</h4>
              {row("Menu side", seg([["left", "Left"], ["right", "Right"]] as const, prefs.menuSide, (v) => void setPref("menuSide", v)))}
              {READY_LOOKS.length > 1 ? row("Look", seg(READY_LOOKS.map((l) => [l.id, l.name] as const), lookOf(prefs.look), (v) => void setPref("look", v))) : null}
              <h4 className="gt-setgroup">Layout Font Size</h4>
              {seg(SIZES, prefs.textSize, (v) => void setPref("textSize", v))}
              <h4 className="gt-setgroup">More</h4>
              {row("Menu layout, payment sound, scale and the rest of this device's settings", <button className="gt-setgo" onClick={() => go("/settings")}>OPEN</button>)}
            </>
          ) : null}
          {tab === "monitor" ? <div className="gt-rep"><h4>{outlet}</h4><div className="row"><span><em className="gt-tag">POS</em> Version {appVersion()}</span><span><em className="gt-tag">Current Device</em></span></div><div className="row"><span>Server</span><span>{online ? "Connected" : "No connection"}</span></div></div> : null}
          {tab === "printer" ? (
            <>
              {printers === null ? <p className="gt-none">Loading…</p> : printers === "no" ? <p className="gt-none">Only a manager can see the printers.</p> : printers.length ? <div className="gt-rep">{printers.map((p) => <div key={p.id} className="row"><span>{p.name}</span><span>{(p.roles ?? []).join(", ")}</span></div>)}</div> : <p className="gt-none">No printer is set up.</p>}
              {row("Add or change a printer", <button className="gt-setgo" onClick={() => go("/printers")}>OPEN</button>)}
            </>
          ) : null}
          {tab === "paymentterminal" ? row("Add New Payment Terminal", <button className="gt-setgo" onClick={() => go("/settings")}>ADD</button>) : null}
          {tab === "onlineorder" ? row("Online ordering for this shop is set in Manager", <button className="gt-setgo" onClick={() => go("/manager")}>OPEN</button>) : null}
          {tab === "version" ? <p className="gt-cashnow">Current App Version: <b>{appVersion()}</b></p> : null}
        </div>
      </div>
    </div>
  );
}

const SCHEDDAY = (ms: number) => DAYFMT.format(ms);

/** "Credit Sales List": the orders paid, in whole or part, from a member's stored value (Rezein's member credit). */
export function GridCredit({ online, shop, rows, onOpen, onHome, menu }: { online: boolean; shop: string; menu?: GridMenu; rows: OrderRow[]; onOpen: (r: OrderRow) => void; onHome?: () => void }) {
  const [tab, setTab] = useState<"all" | "closed">("all");
  const [q, setQ] = useState("");
  const shown = rows.filter((r) => (r.storeCents ?? 0) > 0 && (tab === "all" || !r.active) && (!q.trim() || `${r.no} ${r.customer ?? ""}`.toLowerCase().includes(q.trim().toLowerCase())));
  return (
    <div className="gt gt-homewrap">
      <GridTop online={online} shop={shop} onHome={onHome} onList={menu?.onList} menu={menu} />
      <div className="gt-olist">
        <h2>Credit Sales List</h2>
        <div className="tabs"><button className={tab === "all" ? "on" : ""} aria-pressed={tab === "all"} onClick={() => setTab("all")}>All</button><button className={tab === "closed" ? "on" : ""} aria-pressed={tab === "closed"} onClick={() => setTab("closed")}>Closed</button></div>
        <input className="gt-ssearch" value={q} placeholder="Search for Closed Sales Credit" aria-label="Search for Closed Sales Credit" onChange={(e) => setQ(e.target.value)} />
        {shown.length ? (
          <div className="scroll">
            <table>
              <thead><tr><th>Order</th><th>Customer</th><th>Status</th><th>Created By</th><th>Source</th><th>Store Value</th><th>Total Price</th><th>Payment Media</th><th>Balance Due</th></tr></thead>
              <tbody>{shown.map((r) => <tr key={r.id} className={r.type} tabIndex={0} onClick={() => onOpen(r)} onKeyDown={(e) => { if (e.key === "Enter") onOpen(r); }}><td><b>{r.no}</b></td><td>{r.customer ?? "-"}</td><td><span className={`tag ${r.tone}`}>{r.status}</span></td><td>{r.by}</td><td>{r.src}</td><td>{formatMoney(r.storeCents ?? 0)}</td><td>{formatMoney(r.cents)}</td><td>{r.media}</td><td>{formatMoney(r.balCents)}</td></tr>)}</tbody>
            </table>
          </div>
        ) : <p className="gt-none">No data.</p>}
      </div>
    </div>
  );
}

/** "Scheduled Orders": orders with a pickup time, by order or by item, for today, tomorrow, a range of dates or all. */
export function GridScheduled({ online, shop, rows, onOpen, onHome, menu }: { online: boolean; shop: string; menu?: GridMenu; rows: OrderRow[]; onOpen: (r: OrderRow) => void; onHome?: () => void }) {
  const [view, setView] = useState<"orders" | "items">("orders");
  const [when, setWhen] = useState<"today" | "tomorrow" | "range" | "all">("today");
  const [paid, setPaid] = useState(true), [unpaid, setUnpaid] = useState(true);
  const today = SCHEDDAY(Date.now()), tomorrow = SCHEDDAY(Date.now() + 86_400_000);
  const [from, setFrom] = useState(today), [to, setTo] = useState(tomorrow);
  const shown = rows.filter((r) => r.scheduledFor && r.status !== "Voided" && r.status !== "Cancelled").filter((r) => { const d = SCHEDDAY(r.scheduledFor!); return when === "all" || (when === "today" ? d === today : when === "tomorrow" ? d === tomorrow : d >= from && d <= to); })
    .filter((r) => (r.balCents > 0 ? unpaid : paid)).sort((a, b) => a.scheduledFor! - b.scheduledFor!);
  const items = [...shown.flatMap((r) => r.items ?? []).reduce((m, x) => m.set(x.name, (m.get(x.name) ?? 0) + x.qty), new Map<string, number>())].sort((a, b) => b[1] - a[1]);
  const t = (on: boolean, label: string, f: () => void) => <button className={on ? "on" : ""} aria-pressed={on} onClick={f}>{label}</button>;
  return (
    <div className="gt gt-homewrap">
      <GridTop online={online} shop={shop} onHome={onHome} onList={menu?.onList} menu={menu} />
      <div className="gt-olist">
        <h2>Scheduled Orders</h2>
        <div className="tabs">{t(view === "orders", "Orders", () => setView("orders"))}{t(view === "items", "Items", () => setView("items"))}</div>
        <div className="tabs">{t(when === "today", "Today", () => setWhen("today"))}{t(when === "tomorrow", "Tomorrow", () => setWhen("tomorrow"))}{t(when === "range", "Date Range", () => setWhen("range"))}{t(when === "all", "Show All", () => setWhen("all"))}{t(paid, "Paid", () => setPaid((x) => !x))}{t(unpaid, "Unpaid", () => setUnpaid((x) => !x))}</div>
        {when === "range" ? <p className="gt-scat"><input type="date" className="gt-date" aria-label="From" value={from} onChange={(e) => setFrom(e.target.value)} />to<input type="date" className="gt-date" aria-label="To" value={to} onChange={(e) => setTo(e.target.value)} /></p> : null}
        {!shown.length ? <p className="gt-none">No data.</p> : view === "orders" ? (
          <div className="scroll">
            <table>
              <thead><tr><th>Order</th><th>Pickup</th><th>Destination</th><th>Status</th><th>Source</th><th>Total Price</th><th>Balance Due</th></tr></thead>
              <tbody>{shown.map((r) => <tr key={r.id} className={r.type} tabIndex={0} onClick={() => onOpen(r)} onKeyDown={(e) => { if (e.key === "Enter") onOpen(r); }}><td><b>{r.no}</b></td><td>{CASHWHEN.format(r.scheduledFor!)}</td><td>{r.dest}</td><td><span className={`tag ${r.tone}`}>{r.status}</span></td><td>{r.src}</td><td>{formatMoney(r.cents)}</td><td>{formatMoney(r.balCents)}</td></tr>)}</tbody>
            </table>
          </div>
        ) : <div className="gt-rep">{items.map(([n, c]) => <div key={n} className="row"><span>{n}</span><span>{c}</span></div>)}</div>}
      </div>
    </div>
  );
}

/**
 * "Pending Settlement Upload": what this till has recorded and not yet sent to the server (it sends by itself once there is a connection).
 * Nothing is lost while it waits: the records are kept on the device.
 */
export function GridPending({ online, shop, labelOf, onHome, menu }: { online: boolean; shop: string; menu?: GridMenu; labelOf: (orderId: string) => string; onHome?: () => void }) {
  const [rows, setRows] = useState<Array<{ id: string; n: number; last: number }> | null>(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    let live = true;
    void unsynced().then((ev) => { if (!live) return; const m = new Map<string, { n: number; last: number }>(); for (const e of ev) { const c = m.get(e.orderId) ?? { n: 0, last: 0 }; c.n++; c.last = Math.max(c.last, e.ts); m.set(e.orderId, c); } setRows([...m].map(([id, c]) => ({ id, ...c })).sort((a, b) => b.last - a.last)); });
    return () => { live = false; };
  }, [n, online]);
  return (
    <div className="gt gt-homewrap">
      <GridTop online={online} shop={shop} onHome={onHome} onList={menu?.onList} menu={menu} />
      <div className="gt-olist">
        <h2>Pending Settlement Upload</h2>
        <p className="gt-scat"><span>{online ? "Connected: waiting records are sent by themselves." : "No connection: records are kept on this device and sent once it is back."}</span><button onClick={() => setN((x) => x + 1)}>⟳ Refresh</button></p>
        {rows === null ? <p className="gt-none">Loading…</p> : rows.length ? (
          <div className="scroll"><table className="plain"><thead><tr><th>Order</th><th>Records waiting</th><th>Last change</th></tr></thead><tbody>{rows.map((r) => <tr key={r.id}><td><b>{labelOf(r.id)}</b></td><td>{r.n}</td><td>{CASHWHEN.format(r.last)}</td></tr>)}</tbody></table></div>
        ) : <p className="gt-none">No data.</p>}
      </div>
    </div>
  );
}

interface StockItem { id: string; name: string; unit: string; onHand: number; active?: boolean }
interface StockMove { id: number; delta: number; reason: string; note: string | null; at: string; item: string; unit: string }
const REASON: Record<string, string> = { receive: "Received", count: "Stock taking", waste: "Wasted", adjust: "Adjusted", sale: "Sold", refund: "Returned" };
async function loadStock(outletId: string, withMoves: boolean): Promise<{ items: StockItem[]; moves: StockMove[] } | null> {
  const r = await staffFetch(`/api/inventory?outlet=${encodeURIComponent(outletId)}`);
  if (!("res" in r) || !r.res.ok) return null;
  const items = ((await r.res.json()) as { items: StockItem[] }).items.filter((i) => i.active !== false);
  const moves: StockMove[] = [];
  if (withMoves) for (const i of items.slice(0, 80)) {
    const m = await staffFetch(`/api/inventory/${encodeURIComponent(i.id)}/movements?outlet=${encodeURIComponent(outletId)}&limit=40`);
    if ("res" in m && m.res.ok) moves.push(...((await m.res.json()) as { movements: Array<Omit<StockMove, "item" | "unit">> }).movements.map((x) => ({ ...x, item: i.name, unit: i.unit })));
  }
  return { items, moves: moves.sort((a, b) => Date.parse(b.at) - Date.parse(a.at)) };
}

/** The Stock sub-pages: "Inventory Stock History", "Stock Taking" and "Stock Taking History", on Rezein's stock items and their movements. */
export function GridStockMore({ page, online, shop, outletId, onHome, onLeave, menu }: { page: "stockhistory" | "stocktaking" | "stocktakinghistory"; online: boolean; shop: string; outletId: string; menu?: GridMenu; onHome?: () => void; /** Back to Manage Stock. */ onLeave: () => void }) {
  const [data, setData] = useState<Awaited<ReturnType<typeof loadStock>> | "wait">("wait");
  const [n, setN] = useState(0);
  const [date, setDate] = useState(() => DAYFMT.format(Date.now()));
  const [counted, setCounted] = useState<Record<string, string>>({});
  const [said, setSaid] = useState(""), [busy, setBusy] = useState(false), [leave, setLeave] = useState(false);
  useEffect(() => { let live = true; setData("wait"); void loadStock(outletId, page !== "stocktaking").then((x) => { if (live) setData(x); }); return () => { live = false; }; }, [page, outletId, n]);
  const ok = data !== "wait" && data !== null ? data : null;
  const counts = ok ? ok.moves.filter((m) => m.reason === "count") : [];
  const submit = async () => {
    if (!ok) return;
    const todo = ok.items.filter((i) => (counted[i.id] ?? "").trim() !== "");
    if (!todo.length) return setSaid("Type the counted quantity for at least one item.");
    if (todo.some((i) => !/^\d+$/.test(counted[i.id]!.trim()))) return setSaid("A count is a whole number of zero or more.");
    setBusy(true); setSaid("");
    for (const i of todo) {
      const r = await staffFetch(`/api/inventory/${encodeURIComponent(i.id)}/movements`, { method: "POST", body: { outletId, reason: "count", qty: Number(counted[i.id]!.trim()), note: "Stock taking" } });
      if (!("res" in r) || !r.res.ok) { setBusy(false); return setSaid("problem" in r ? r.problem : `${i.name} could not be saved.`); }
    }
    setBusy(false); setCounted({}); setSaid(`Stock taking saved: ${todo.length} item${todo.length === 1 ? "" : "s"} counted.`); setN((x) => x + 1);
  };
  const title = page === "stockhistory" ? "Inventory Stock History" : page === "stocktaking" ? "Stock Taking" : "Stock Taking History";
  const moveRows = (list: StockMove[]) => <div className="scroll"><table className="plain"><thead><tr><th>Item</th><th>What</th><th>Change</th><th>When</th></tr></thead><tbody>{list.map((m) => <tr key={`${m.item}:${m.id}`}><td><b>{m.item}</b></td><td>{REASON[m.reason] ?? m.reason}</td><td>{m.delta > 0 ? "+" : ""}{m.delta} {m.unit}</td><td>{CASHWHEN.format(Date.parse(m.at))}</td></tr>)}</tbody></table></div>;
  return (
    <div className="gt gt-homewrap">
      <GridTop online={online} shop={shop} onHome={onHome} onList={menu?.onList} menu={menu} />
      <div className="gt-olist">
        <h2>{title}</h2>
        {data === "wait" ? <p className="gt-none">Loading…</p> : !ok ? <p className="gt-none">Only a manager can see the stock.</p> : page === "stockhistory" ? (
          <>
            <p className="gt-scat">Last Stock Taking: {counts[0] ? CASHWHEN.format(Date.parse(counts[0].at)) : "-"}<button onClick={() => setN((x) => x + 1)}>⟳ Refresh</button></p>
            {ok.moves.length ? moveRows(ok.moves.slice(0, 300)) : <p className="gt-none">No data.</p>}
          </>
        ) : page === "stocktakinghistory" ? (
          <>
            <p className="gt-scat"><input type="date" className="gt-date" aria-label="Date" value={date} onChange={(e) => setDate(e.target.value)} /><button onClick={() => setN((x) => x + 1)}>⟳ Refresh</button></p>
            {counts.filter((m) => DAYFMT.format(Date.parse(m.at)) === date).length ? moveRows(counts.filter((m) => DAYFMT.format(Date.parse(m.at)) === date)) : <p className="gt-none">No data.</p>}
          </>
        ) : (
          <>
            {ok.items.length ? (
              <div className="scroll"><table className="plain"><thead><tr><th>Item</th><th>System Qty</th><th>Counted Qty</th></tr></thead><tbody>{ok.items.map((i) => <tr key={i.id}><td><b>{i.name}</b></td><td>{i.onHand} {i.unit}</td><td><input className="gt-stcount" type="number" min={0} inputMode="numeric" aria-label={`Counted quantity for ${i.name}`} value={counted[i.id] ?? ""} onChange={(e) => setCounted((c) => ({ ...c, [i.id]: e.target.value }))} /></td></tr>)}</tbody></table></div>
            ) : <p className="gt-none">No stock items yet. A manager adds them in Manager.</p>}
            {said ? <p className="gt-said" role="status">{said}</p> : null}
            <p className="gt-cashbtns">{ok.items.length ? <button disabled={busy} onClick={() => void submit()}>SAVE STOCK TAKING</button> : null}<button className="alt" onClick={() => (Object.values(counted).some((v) => v.trim() !== "") ? setLeave(true) : onLeave())}>Leave Stock Taking</button></p>
          </>
        )}
      </div>
      {leave ? (
        <div className="gt-scrim">
          <div className="gt-box" role="dialog" aria-modal="true" aria-label="Cancel Stock Taking">
            <h3>Cancel Stock Taking<button aria-label="Close" onClick={() => setLeave(false)}>✕</button></h3>
            <div className="gt-boxbody"><p>Are you sure want to cancel Stock Taking?</p></div>
            <div className="gt-boxfoot"><button className="cancel" onClick={() => setLeave(false)}>CANCEL</button><button className="yes" onClick={onLeave}>YES</button></div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/**
 * "Manage Stock": what is sold out at this outlet, what is running low, and every menu item with its switch. Marking an item
 * Unavailable is Rezein's own sold-out mark for the outlet; the counts come from Rezein's stock items.
 */
export function GridStock({ online, shop, outletId, items, canManage, onHome, menu }: { online: boolean; shop: string; outletId: string; menu?: GridMenu; items: MenuEntry[]; /** May mark items sold out (a manager's permission). */ canManage: boolean; onHome?: () => void }) {
  const [tab, setTab] = useState<"soldout" | "low" | "menuitem" | "modifier">("soldout");
  const [q, setQ] = useState("");
  const [mine, setMine] = useState<Record<string, boolean>>({});
  const [low, setLow] = useState<Array<{ id: string; name: string; unit: string; onHand: number; low?: boolean }> | null | "no">(null);
  const [said, setSaid] = useState("");
  useEffect(() => {
    if (tab !== "low") return;
    let live = true;
    void (async () => {
      const r = await staffFetch(`/api/inventory?outlet=${encodeURIComponent(outletId)}`);
      if (!live) return;
      if ("res" in r && r.res.ok) setLow(((await r.res.json()) as { items: Array<{ id: string; name: string; unit: string; onHand: number; low?: boolean }> }).items.filter((i) => i.low || i.onHand <= 0));
      else setLow("no");
    })();
    return () => { live = false; };
  }, [tab, outletId]);
  const out = (m: MenuEntry) => mine[m.id] ?? !!m.soldOut;
  const set = async (list: MenuEntry[], soldOut: boolean) => {
    if (!canManage) return setSaid("Only a manager can change what is available.");
    setSaid("");
    for (const m of list) {
      if (out(m) === soldOut) continue;
      const r = await staffFetch(`/api/outlets/${encodeURIComponent(outletId)}/menu/${encodeURIComponent(m.id)}`, { method: "PUT", body: { soldOut } });
      if (!("res" in r) || !r.res.ok) return setSaid("problem" in r ? r.problem : `${m.name} could not be changed.`);
      setMine((x) => ({ ...x, [m.id]: soldOut }));
    }
  };
  const tile = (m: MenuEntry) => <button key={m.id} className={`gt-stile${out(m) ? " out" : ""}`} onClick={() => void set([m], !out(m))}><span>{m.name}</span>{out(m) ? <em className="un">Unavailable</em> : <em className="ok">Available</em>}</button>;
  const shown = items.filter((m) => !q.trim() || m.name.toLowerCase().includes(q.trim().toLowerCase()));
  const cats = [...new Set(shown.map((m) => m.category))];
  const groups = [...items.flatMap((m) => m.options ?? []).reduce((m, g) => (m.has(g.name) ? m : m.set(g.name, g.choices.length)), new Map<string, number>())].filter(([n]) => !q.trim() || n.toLowerCase().includes(q.trim().toLowerCase()));
  const gone = items.filter(out);
  return (
    <div className="gt gt-homewrap">
      <GridTop online={online} shop={shop} onHome={onHome} onList={menu?.onList} menu={menu} />
      <div className="gt-olist">
        <h2>Manage Stock</h2>
        <div className="tabs">{([["soldout", "Sold Out"], ["low", "Low Stock"], ["menuitem", "Menu Item"], ["modifier", "Modifier"]] as const).map(([k, l]) => <button key={k} className={tab === k ? "on" : ""} aria-pressed={tab === k} onClick={() => { setTab(k); setQ(""); setSaid(""); }}>{l}</button>)}</div>
        {said ? <p className="gt-said" role="alert">{said}</p> : null}
        {tab === "soldout" ? (gone.length ? <div className="gt-sgrid">{gone.map(tile)}</div> : <p className="gt-none">No data.</p>) : null}
        {tab === "low" ? (low === null ? <p className="gt-none">Loading…</p> : low === "no" ? <p className="gt-none">Only a manager can see the stock counts.</p> : low.length ? <div className="gt-sgrid">{low.map((i) => <div key={i.id} className="gt-stile"><span>{i.name}</span>{i.onHand <= 0 ? <em className="un">Unavailable</em> : <em className="lo">⚠ {i.onHand} left</em>}</div>)}</div> : <p className="gt-none">No data.</p>) : null}
        {tab === "menuitem" ? (
          <>
            <input className="gt-ssearch" value={q} placeholder="Search Menu Items..." aria-label="Search Menu Items" onChange={(e) => setQ(e.target.value)} />
            {cats.map((c) => { const list = shown.filter((m) => m.category === c); return (
              <div key={c}>
                <p className="gt-scat"><b>{c}</b><button onClick={() => void set(list, true)}>ALL UNAVAILABLE</button><button onClick={() => void set(list, false)}>ALL AVAILABLE</button></p>
                <div className="gt-sgrid">{list.map(tile)}</div>
              </div>
            ); })}
            {cats.length ? null : <p className="gt-none">No data.</p>}
          </>
        ) : null}
        {tab === "modifier" ? (
          <>
            <input className="gt-ssearch" value={q} placeholder="Search Modifier Items..." aria-label="Search Modifier Items" onChange={(e) => setQ(e.target.value)} />
            {groups.length ? <div className="gt-rep">{groups.map(([n, c]) => <div key={n} className="row"><span>{n}</span><span>{c} modifiers</span></div>)}</div> : <p className="gt-none">No data.</p>}
          </>
        ) : null}
      </div>
    </div>
  );
}

const PAYNAME: Record<string, string> = { cash: "Cash", credit: "Member credit", card: "Card", paynow: "PayNow", mock: "Practice" };
const HOUR = new Intl.DateTimeFormat("en-GB", { hour: "numeric", hour12: false, timeZone: "Asia/Singapore" });

/** "Pre-Settlement": today's figures so far, from the orders this till holds, through the same sums as Rezein's reports. Nothing is closed by looking. */
type DayOrders = { orders: OrderState[]; config: BusinessConfig; categoryOf: (productId: string) => string };
function useDay({ orders, config, categoryOf }: DayOrders) {
  return useMemo(() => {
    const day = reportDay(Date.now());
    const today = orders.filter((o) => o.lines.length > 0 && !o.mergedInto && reportDay(o.paidAt ?? o.openedAt) === day);
    const live = today.filter((o) => !o.voided && o.stage !== "cancelled");
    const s = summarize(today, config), mix = productMix(live, categoryOf);
    const cats = [...mix.reduce((m, r) => { const c = m.get(r.category || "Other") ?? { qty: 0, cents: 0 }; c.qty += r.qty; c.cents += r.cents; return m.set(r.category || "Other", c); }, new Map<string, { qty: number; cents: number }>())];
    const hours = new Map<number, number>();
    for (const o of live) { if (!o.paidAt) continue; const h = Number(HOUR.format(o.paidAt)) % 24; hours.set(h, (hours.get(h) ?? 0) + o.payments.reduce((t, p) => t + (p.confirmed ? p.amountCents : 0), 0)); }
    const hs = [...hours.keys()], from = hs.length ? Math.min(...hs) : 8, to = hs.length ? Math.max(...hs) : 19;
    return { s, mix, cats, receipts: s.orders - s.unpaidOrders, pax: live.reduce((n, o) => n + (o.pax ?? 0), 0), voids: today.filter((o) => o.voided).length,
      bars: Array.from({ length: to - from + 1 }, (_, i) => ({ h: from + i, cents: hours.get(from + i) ?? 0 })) };
  }, [orders, config, categoryOf]);
}
/** The day's tiles and blocks, shared by Pre-Settlement and Settlement. */
function DayBlocks({ d, extra }: { d: ReturnType<typeof useDay>; extra?: React.ReactNode }) {
  const { s } = d, top = Math.max(1, ...d.bars.map((b) => b.cents));
  const block = (title: string, rows: Array<[string, string]>) => <div className="gt-rep"><h4>{title}</h4>{rows.length ? rows.map(([l, v]) => <div key={l} className="row"><span>{l}</span><span>{v}</span></div>) : <div className="row"><span>No data.</span><span /></div>}</div>;
  const byCents = [...d.mix].sort((a, b) => b.cents - a.cents), byQty = [...d.mix].sort((a, b) => b.qty - a.qty);
  return (
    <>
        <div className="gt-stats">
          <div><span>Total Sales</span><b>{formatMoney(s.netToAccountForCents)}</b></div>
          <div><span>Net Sales</span><b>{formatMoney(s.netCents)}</b></div>
          <div><span>Number of Receipt</span><b>{d.receipts}</b></div>
          <div><span>Number of Pax</span><b>{d.pax}</b></div>
          <div><span>Avg Net Sales Per Receipt</span><b>{formatMoney(d.receipts ? Math.round(s.netCents / d.receipts) : 0)}</b></div>
          {extra}
        </div>
        {block("Discount", [["Total Discount", formatMoney(s.discountsCents)]])}
        {block("Refunds, Voids, Cancelled", [["Voids", String(d.voids)], ["Cancelled", `${s.voided.orders} · ${formatMoney(s.voided.cents)}`], ["Orders not paid yet", String(s.unpaidOrders)]])}
        {block("Taxes", [["GST", formatMoney(s.gstCents)]])}
        {block("Gratuities", [["Service Charge", formatMoney(s.serviceCents)]])}
        {block("Collection by Payment Media", s.payments.map((p) => [PAYNAME[p.method] ?? paymentLabel(p.method), formatMoney(p.cents)] as [string, string]))}
        <div className="gt-rep"><h4>Sales by Hour</h4><div className="gt-bars">{d.bars.map((b) => <div key={b.h} title={formatMoney(b.cents)}><i style={{ height: `${(b.cents / top) * 100}%` }} /><span>{b.h}</span></div>)}</div></div>
        {block("Sales Amount by Items", byCents.map((m) => [m.name, formatMoney(m.cents)] as [string, string]))}
        {block("Sales Quantity by Items", byQty.map((m) => [m.name, String(m.qty)] as [string, string]))}
        {block("Sales Amount by Category", [...d.cats].sort((a, b) => b[1].cents - a[1].cents).map(([c, v]) => [c, formatMoney(v.cents)] as [string, string]))}
        {block("Sales Quantity by Category", [...d.cats].sort((a, b) => b[1].qty - a[1].qty).map(([c, v]) => [c, String(v.qty)] as [string, string]))}
        {block("Item Summary", [["Total items sold", String(s.items)]])}
    </>
  );
}

export function GridPreSettlement({ online, shop, outlet, orders, config, categoryOf, onHome, onPrint, menu }: { online: boolean; shop: string; outlet: string; menu?: GridMenu; orders: OrderState[]; config: BusinessConfig; categoryOf: (productId: string) => string; onHome?: () => void; /** Rezein's report box, where the shift report prints. */ onPrint?: () => void }) {
  const d = useDay({ orders, config, categoryOf });
  return (
    <div className="gt gt-homewrap">
      <GridTop online={online} shop={shop} onHome={onHome} onList={menu?.onList} menu={menu} />
      <div className="gt-olist">
        <h2>Pre-Settlement</h2>
        <p className="gt-outlet">Outlet: <b>{outlet}</b></p>
        <DayBlocks d={d} />
        {onPrint ? <p><button className="gt-print" onClick={onPrint}>PRINT</button></p> : null}
      </div>
    </div>
  );
}

const DAYFMT = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Singapore" });
interface ClosedShift { id: string; staffName: string; drawer: number; openedAt: number; closedAt: number | null; countedCents: number | null; expectedCents: number | null; varianceCents: number | null; closedByName: string | null }
interface DayEnd { id: number; date: string; closedBy: string; shifts: number; orders: number; salesCents: number; varianceCents: number }
async function loadShifts(): Promise<{ shifts: ClosedShift[]; dayEnds: DayEnd[] } | null> {
  const r = await staffFetch("/api/shifts");
  return "res" in r && r.res.ok ? ((await r.res.json()) as { shifts: ClosedShift[]; dayEnds: DayEnd[] }) : null;
}

/**
 * "Settlement Summary": the day's figures, the orders that still have to be paid, and the close itself. The close is Rezein's own:
 * the cashier's shift is counted and closed in the shift box, and a shop with Day-End switched on then closes the day here.
 */
export function GridSettlement({ online, shop, orders, config, categoryOf, unpaid, dayEnd, onHome, onShift, onPrint, onOpen, menu }: DayOrders & { online: boolean; shop: string; menu?: GridMenu; /** Orders with something still to pay. */ unpaid: Array<{ id: string; label: string; cents: number }>; /** The shop closes the day formally (a shift setting). */ dayEnd: boolean; onHome?: () => void; onShift?: () => void; onPrint?: () => void; onOpen: (id: string) => void }) {
  const d = useDay({ orders, config, categoryOf });
  const shift = useShift();
  const [last, setLast] = useState("-"), [said, setSaid] = useState(""), [busy, setBusy] = useState(false);
  useEffect(() => { void loadShifts().then((x) => { const t = Math.max(0, ...(x?.shifts ?? []).map((sh) => sh.closedAt ?? 0)); if (t) setLast(CASHWHEN.format(t)); }); }, [shift?.id]);
  const settle = async () => {
    setBusy(true); setSaid("");
    const r = await staffFetch("/api/shifts/day-end", { method: "POST", body: {} });
    setBusy(false);
    if (!("res" in r)) return setSaid(r.problem);
    const j = (await r.res.json().catch(() => ({}))) as { error?: string; count?: number; dayEnd?: DayEnd };
    if (r.res.ok && j.dayEnd) return setSaid(`Day closed: ${j.dayEnd.shifts} shift${j.dayEnd.shifts === 1 ? "" : "s"}, ${j.dayEnd.orders} order${j.dayEnd.orders === 1 ? "" : "s"}, ${formatMoney(j.dayEnd.salesCents)}.`);
    setSaid(j.error === "shifts_still_open" ? `${j.count} shift${j.count === 1 ? " is" : "s are"} still open. Close every shift first.` : r.res.status === 403 ? "Only a manager can close the day." : "The day could not be closed.");
  };
  return (
    <div className="gt gt-homewrap">
      <GridTop online={online} shop={shop} onHome={onHome} onList={menu?.onList} menu={menu} />
      <div className="gt-olist">
        <h2>Settlement Summary</h2>
        {unpaid.length ? (
          <>
            <h3 className="gt-payfirst">Please pay the following orders</h3>
            <div className="gt-rep">{unpaid.map((o) => <div key={o.id} className="row" role="button" tabIndex={0} onClick={() => onOpen(o.id)} onKeyDown={(e) => { if (e.key === "Enter") onOpen(o.id); }}><span>{o.label}</span><span><em className="gt-unpaid">Unpaid</em>&ensp;{formatMoney(o.cents)}</span></div>)}</div>
            <p className="gt-outlet">Settlement stops here while unpaid orders remain.</p>
          </>
        ) : null}
        <DayBlocks d={d} extra={<><div><span>Cashier</span><b className="sm">{menu?.staff || "-"}</b></div><div><span>Last Settlement Time</span><b className="sm">{last}</b></div></>} />
        {said ? <p className="gt-said" role="status">{said}</p> : null}
        <p className="gt-cashbtns">
          {shift && onShift ? <button disabled={unpaid.length > 0} onClick={onShift}>SHIFT CLOSE</button> : null}
          {!shift && dayEnd ? <button disabled={busy || unpaid.length > 0} onClick={() => void settle()}>SETTLEMENT</button> : null}
          {onPrint ? <button className="alt" onClick={onPrint}>REPRINT SETTLEMENT</button> : null}
          <button className="alt" onClick={onHome}>EXIT</button>
        </p>
        {!shift && !dayEnd ? <p className="gt-outlet">No shift is open on this till, so there is nothing to close.</p> : null}
      </div>
    </div>
  );
}

/** "Daily Closing Summary": the shifts closed on a date and, where the shop closes the day formally, that day's close. For managers. */
export function GridDaily({ online, shop, onHome, menu }: { online: boolean; shop: string; menu?: GridMenu; onHome?: () => void }) {
  const [date, setDate] = useState(() => DAYFMT.format(Date.now()));
  const [data, setData] = useState<Awaited<ReturnType<typeof loadShifts>> | "wait">("wait");
  const [n, setN] = useState(0);
  useEffect(() => { let live = true; setData("wait"); void loadShifts().then((x) => { if (live) setData(x); }); return () => { live = false; }; }, [n]);
  const shifts = data && data !== "wait" ? data.shifts.filter((sh) => sh.closedAt && DAYFMT.format(sh.closedAt) === date) : [];
  const day = data && data !== "wait" ? data.dayEnds.find((x) => x.date === date) : undefined;
  return (
    <div className="gt gt-homewrap">
      <GridTop online={online} shop={shop} onHome={onHome} onList={menu?.onList} menu={menu} />
      <div className="gt-olist">
        <h2>Daily Closing Summary</h2>
        <p className="gt-scat">Settlement Date<input type="date" className="gt-date" aria-label="Settlement Date" value={date} onChange={(e) => setDate(e.target.value)} /><button onClick={() => setN((x) => x + 1)}>⟳ Refresh</button></p>
        {data === "wait" ? <p className="gt-none">Loading…</p> : data === null ? <p className="gt-none">Only a manager can see the closing summary.</p> : !shifts.length && !day ? <p className="gt-none">Data not found.</p> : (
          <>
            {day ? <div className="gt-rep"><h4>Day closed</h4><div className="row"><span>Closed by</span><span>{day.closedBy}</span></div><div className="row"><span>Shifts</span><span>{day.shifts}</span></div><div className="row"><span>Orders</span><span>{day.orders}</span></div><div className="row"><span>Sales</span><span>{formatMoney(day.salesCents)}</span></div><div className="row"><span>Cash difference</span><span>{formatMoney(day.varianceCents)}</span></div></div> : null}
            {shifts.map((sh) => <div key={sh.id} className="gt-rep"><h4>{sh.staffName} · Drawer {sh.drawer}</h4><div className="row"><span>Opened</span><span>{CASHWHEN.format(sh.openedAt)}</span></div><div className="row"><span>Closed</span><span>{CASHWHEN.format(sh.closedAt!)}{sh.closedByName ? ` · ${sh.closedByName}` : ""}</span></div><div className="row"><span>Expected cash</span><span>{sh.expectedCents === null ? "-" : formatMoney(sh.expectedCents)}</span></div><div className="row"><span>Counted cash</span><span>{sh.countedCents === null ? "-" : formatMoney(sh.countedCents)}</span></div><div className="row"><span>Difference</span><span>{sh.varianceCents === null ? "-" : formatMoney(sh.varianceCents)}</span></div></div>)}
          </>
        )}
      </div>
    </div>
  );
}

/** "Today's Fulfilled Orders": by category or by item, how many were ordered, how many the kitchen has made, and how many are left. */
export function GridFulfilled({ online, shop, rows, onHome, menu }: { online: boolean; shop: string; menu?: GridMenu; rows: Array<{ category: string; item: string; qty: number; done: number }>; onHome?: () => void }) {
  const [by, setBy] = useState<"category" | "item">("category");
  const sums = [...rows.reduce((m, r) => { const k = by === "category" ? r.category : r.item, c = m.get(k) ?? [0, 0]; m.set(k, [c[0]! + r.qty, c[1]! + r.done]); return m; }, new Map<string, number[]>())].sort((a, b) => b[1][0]! - a[1][0]!);
  const total = sums.reduce((t, [, c]) => [t[0]! + c[0]!, t[1]! + c[1]!], [0, 0]);
  return (
    <div className="gt gt-homewrap">
      <GridTop online={online} shop={shop} onHome={onHome} onList={menu?.onList} menu={menu} />
      <div className="gt-olist">
        <h2>Today’s Fulfilled Orders</h2>
        <div className="tabs"><button className={by === "category" ? "on" : ""} aria-pressed={by === "category"} onClick={() => setBy("category")}>By Category</button><button className={by === "item" ? "on" : ""} aria-pressed={by === "item"} onClick={() => setBy("item")}>By Items</button></div>
        {sums.length ? (
          <div className="scroll">
            <table className="plain">
              <thead><tr><th>{by === "category" ? "Category" : "Item"}</th><th>Qty Ordered</th><th>Qty Done</th><th>Qty To Do</th></tr></thead>
              <tbody>
                {sums.map(([k, c]) => <tr key={k}><td>{k}</td><td>{c[0]}</td><td>{c[1]}</td><td>{c[0]! - c[1]!}</td></tr>)}
                <tr><td><b>Total</b></td><td><b>{total[0]}</b></td><td><b>{total[1]}</b></td><td><b>{total[0]! - total[1]!}</b></td></tr>
              </tbody>
            </table>
          </div>
        ) : <p className="gt-none">No data.</p>}
      </div>
    </div>
  );
}

export interface ServeLine { id: string; name: string; qty: number; opts: string; served: boolean }

/** "SERVING": the lines the kitchen has, each with a tick to say it has reached the customer, and one tick for the whole order. */
export function GridServing({ title, lines, onServe, onClose }: { title: string; lines: ServeLine[]; onServe: (ids: string[]) => void; onClose: () => void }) {
  const left = lines.filter((l) => !l.served);
  return (
    <div className="gt gt-solo">
      <Box title="SERVING" onClose={onClose} foot={<button className="cancel" onClick={onClose}>CLOSE</button>}>
        <p className="gt-svhead">{title}</p>
        <div className="gt-svline"><b>Whole order</b><button className="tick" aria-label="Serve whole order" disabled={!left.length} onClick={() => onServe(left.map((l) => l.id))}>✓✓</button></div>
        {lines.map((l) => (
          <div key={l.id} className={`gt-svline${l.served ? " served" : ""}`}>
            <span>{l.name} × {l.qty}{l.opts ? <small>{l.opts}</small> : null}</span>
            <button className={`tick${l.served ? " on" : ""}`} aria-label={l.served ? `${l.name} served` : `Serve ${l.name}`} disabled={l.served} onClick={() => onServe([l.id])}>✓</button>
          </div>
        ))}
        {!lines.length && <p className="gt-none">Nothing has been sent to the kitchen.</p>}
      </Box>
    </div>
  );
}

export interface OrderRow { id: string; no: string; dest: string; status: string; tone: "" | "green" | "red"; active: boolean; by: string; urgent?: boolean; /** The member, when one is on the order. */ customer?: string; /** Paid from stored value (member credit). */ storeCents?: number; /** A scheduled pickup: when, and what was ordered. */ scheduledFor?: number; items?: Array<{ name: string; qty: number }>; src: string; cents: number; media: string; balCents: number; type: "di" | "ta" | "dl" }

/** ORDER LIST: every order this till knows, newest first. All / Active / Finished, a search, and the order types as switches. */
export function GridOrders({ online, shop, rows, onOpen, onHome, menu }: { online: boolean; shop: string; menu?: GridMenu; rows: OrderRow[]; onOpen: (r: OrderRow) => void; onHome: () => void }) {
  const [tab, setTab] = useState<"all" | "active" | "finished">("all");
  const [q, setQ] = useState("");
  const [types, setTypes] = useState<Record<OrderRow["type"], boolean>>({ di: true, ta: true, dl: true });
  const find = q.trim().toLowerCase();
  const shown = rows.filter((r) => (tab === "all" || (tab === "active") === r.active) && types[r.type] && (!find || `${r.no} ${r.dest} ${r.media}`.toLowerCase().includes(find)));
  const TYPES: Array<[OrderRow["type"], string]> = [["di", "Dine In"], ["ta", "Takeaway"], ["dl", "Delivery"]];
  return (
    <div className="gt gt-homewrap">
      <GridTop online={online} shop={shop} onHome={onHome} list menu={menu} />
      <div className="gt-olist">
        <h2>Order List</h2>
        <div className="tabs">{(["all", "active", "finished"] as const).map((t) => <button key={t} className={tab === t ? "on" : ""} aria-pressed={tab === t} onClick={() => setTab(t)}>{t === "all" ? "All" : t === "active" ? "Active" : "Finished"}</button>)}</div>
        <input className="find" placeholder="Search for Closed Order" aria-label="Search for Closed Order" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="tabs"><b>Order Type</b>{TYPES.map(([k, label]) => <button key={k} className={`${k}${types[k] ? " on" : ""}`} aria-pressed={types[k]} onClick={() => setTypes((c) => ({ ...c, [k]: !c[k] }))}>{label}</button>)}</div>
        {shown.length ? (
          <div className="scroll">
            <table>
              <thead><tr><th>Order</th><th>Destination</th><th>Status</th><th>Created By</th><th>Source</th><th>Total Price</th><th>Payment Media</th><th>Balance Due</th></tr></thead>
              <tbody>{shown.map((r) => (
                <tr key={r.id} className={r.type} tabIndex={0} onClick={() => onOpen(r)} onKeyDown={(e) => { if (e.key === "Enter") onOpen(r); }}>
                  <td><b>{r.no}</b>{r.urgent ? <em className="gt-urg">Urgent</em> : null}</td><td>{r.dest}</td><td><span className={`tag ${r.tone}`}>{r.status}</span></td><td>{r.by}</td><td>{r.src}</td><td>{formatMoney(r.cents)}</td><td>{r.media}</td><td>{formatMoney(r.balCents)}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        ) : <p className="gt-none">No data.</p>}
      </div>
    </div>
  );
}

export interface ActiveOrder { id: string; no: string; at: number; type: string; tag: string; cents: number; paid: boolean }

/** HOME: the floor plan (the till's own, when the shop serves tables) beside the orders still open, newest first. */
export function GridHome({ online, shop, floor, active, onOpen, onNew, onList, menu }: { online: boolean; shop: string; onList?: () => void; menu?: GridMenu; floor: React.ReactNode | null; active: ActiveOrder[]; onOpen: (id: string) => void; onNew: () => void }) {
  const [only, setOnly] = useState<"all" | "paid" | "unpaid">("all");
  const rows = active.filter((o) => (only === "paid" ? o.paid : only === "unpaid" ? !o.paid : true));
  return (
    <div className="gt gt-homewrap">
      <GridTop online={online} shop={shop} home onList={onList} menu={menu} />
      <div className="gt-home">
        <div className="gt-floor">
          {floor ?? <div className="gt-nofloor"><button onClick={onNew}>🛍<br />Takeaway</button></div>}
        </div>
        <aside className="gt-active" aria-label="Active Orders">
          <div className="hd">
            <b>Active Orders</b><span className="n">{active.length}</span><span className="grow" />
            <button className={only === "paid" ? "on" : ""} aria-pressed={only === "paid"} onClick={() => setOnly((c) => (c === "paid" ? "all" : "paid"))}>Paid</button>
            <button className={only === "unpaid" ? "on" : ""} aria-pressed={only === "unpaid"} onClick={() => setOnly((c) => (c === "unpaid" ? "all" : "unpaid"))}>Unpaid</button>
          </div>
          <div className="ls">
            {rows.map((o) => { const d = new Date(o.at); return (
              <button key={o.id} onClick={() => onOpen(o.id)}>
                <span className="tm">{d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}<br />{d.toLocaleDateString("en-GB", { day: "2-digit", month: "short" })}</span>
                <span className="mn"><b>{o.no}</b><br />{o.type}</span>
                {o.tag ? <span className="tg">{o.tag}</span> : <span />}
                <span className="am">{formatMoney(o.cents)}</span>
              </button>
            ); })}
            {!rows.length && <p className="gt-none">No active orders.</p>}
          </div>
        </aside>
      </div>
    </div>
  );
}

/** The shell a person's look asks for: the W-Template or the F-Template. Both take the same till. */
export function TillShell(p: GridTillProps & { look: string }) {
  return p.look === "blue-grid" ? <GridTill {...p} /> : <WaffleTill {...p} />;
}

/** "Add Discount": tick boxes for the items (several, and the cashier picks which lines), a radio for the bill (one only; a tap on the ticked one unticks it). */
function AddDiscount({ disc, lines, onDone, onClose, onAccount }: { disc: NonNullable<GridTillProps["disc"]>; lines: BagLine[]; onDone: (bill: string | null, item: Record<string, string[]>, account?: { id: string; name: string }) => void; onClose: () => void; /** "Select Account": the discount is given under another staff member, who types their code and PIN. */ onAccount?: () => Promise<{ id: string; name: string } | null> }) {
  const [account, setAccount] = useState<{ id: string; name: string } | null>(null);
  const [bill, setBill] = useState<string | null>(disc.bill);
  const [item, setItem] = useState<Record<string, string[]>>(disc.item);
  const [said, setSaid] = useState("");
  const all = lines.map((l) => l.key);
  const tick = (name: string) => { setSaid(""); setItem((cur) => { const { [name]: on, ...rest } = cur; return on ? rest : { ...rest, [name]: all }; }); };
  const line = (name: string, key: string) => setItem((cur) => ({ ...cur, [name]: cur[name]!.includes(key) ? cur[name]!.filter((k) => k !== key) : [...cur[name]!, key] }));
  const done = () => {
    const picked = Object.fromEntries(Object.entries(item).filter(([, keys]) => keys.length));
    // Two discounts on one order were not part of the reference; one at a time until that is decided.
    if (bill && Object.keys(picked).length) return setSaid("Choose a bill discount or an item discount, not both.");
    if (Object.keys(picked).length > 1 && lines.some((l) => Object.values(picked).filter((keys) => keys.includes(l.key)).length > 1)) return setSaid("A line can have one item discount.");
    onDone(bill, picked, account ?? undefined);
  };
  return (
    <Box title="Add Discount" onClose={onClose} foot={<>{onAccount ? <button className="cancel" style={{ marginRight: "auto" }} onClick={() => void onAccount().then((x) => { if (x) setAccount(x); })}>Select Account</button> : null}<button className="orange" onClick={onClose}>Cancel</button><button className="yes" onClick={done}>DONE</button></>}>
      {account ? <p className="gt-codeon">Account: <b>{account.name}</b><button onClick={() => setAccount(null)}>Remove</button></p> : null}
      <div className="gt-dgroup">Menu Item Discounts</div>
      {disc.list.map((d) => (
        <div key={d.name}>
          <label className={`gt-drow${item[d.name] ? " sel" : ""}`}><input type="checkbox" checked={!!item[d.name]} onChange={() => tick(d.name)} /><span>{d.name}</span><span className="pct">{d.percent.toFixed(1)}%</span></label>
          {item[d.name] && (
            <div className="gt-dsub">
              <h5>Applicable Order Item</h5>
              <label className="gt-check"><input type="checkbox" checked={all.length > 0 && all.every((k) => item[d.name]!.includes(k))} onChange={(e) => setItem((cur) => ({ ...cur, [d.name]: e.target.checked ? all : [] }))} /> Select All</label>
              {lines.map((l) => <label key={l.key} className="gt-check"><input type="checkbox" checked={item[d.name]!.includes(l.key)} onChange={() => line(d.name, l.key)} /> {l.item.name}</label>)}
            </div>
          )}
        </div>
      ))}
      <div className="gt-dgroup">Bill Discounts</div>
      {disc.list.map((d) => <label key={d.name} className={`gt-drow${bill === d.name ? " sel" : ""}`}><input type="radio" name="gt-bill" checked={bill === d.name} onChange={() => undefined} onClick={() => { setSaid(""); setBill((cur) => (cur === d.name ? null : d.name)); }} /><span>{d.name}</span><span className="pct">{d.percent.toFixed(2)}%</span></label>)}
      {said ? <p className="gt-said" role="alert">{said}</p> : null}
    </Box>
  );
}

function RowPair({ label, value, cls }: { label: string; value: string; cls?: string }) {
  return <><span className={cls}>{label}</span><span className={`v ${cls ?? ""}`}>{value}</span><span /><span /></>;
}

/** "Enter pax for this order": the display, a keypad and ENTER. */
export function GridPax({ current, onSave, onClose }: { current: number; onSave: (n: number) => void; onClose: () => void }) {
  const [val, setVal] = useState(String(current || ""));
  const key = (k: string) => setVal((v) => (k === "CA" ? "" : k === "BS" ? v.slice(0, -1) : v.length < 2 ? (v === "0" ? "" : v) + k : v));
  const n = parseInt(val, 10);
  return (
    <Box title="Enter pax for this order" onClose={onClose}>
      <div className="gt-paxnum" aria-live="polite">{val || "\u00a0"}</div>
      <div className="gt-numkeys">
        {["7", "8", "9", "4", "5", "6", "1", "2", "3", "CA", "0", "BS"].map((k) => <button key={k} aria-label={k === "BS" ? "Backspace" : k === "CA" ? "Clear" : k} onClick={() => key(k)}>{k === "BS" ? "⌫" : k}</button>)}
        <button className="wide" disabled={!(n >= 1)} onClick={() => { onSave(n); onClose(); }}>ENTER</button>
      </div>
    </Box>
  );
}

/** VOID: tick the items to void, then the reason. The whole of an order the kitchen already has goes to `onWhole` (the shop's order void). */
export function GridVoid({ title, lines, reasons, onWhole, onDone, onClose }: { title: string; lines: Array<{ key: string; name: string; qty: number; cents: number; sent: boolean }>; reasons: string[]; onWhole?: () => void; onDone: (keys: string[], reason: string) => void; onClose: () => void }) {
  const [sel, setSel] = useState<string[]>([]);
  const [step, setStep] = useState<"pick" | "why">("pick");
  const [why, setWhy] = useState(reasons[0] ?? "Other");
  const [other, setOther] = useState("");
  const [thrown, setThrown] = useState(false);
  const [err, setErr] = useState("");
  const all = lines.length > 0 && sel.length === lines.length;
  const anySent = lines.some((l) => l.sent && sel.includes(l.key));
  if (step === "why") {
    const reason = why === "Other" ? other.trim() : why;
    return (
      <Box title="Void Reason" onClose={onClose} foot={<><button className="cancel" onClick={onClose}>CANCEL</button><button className="red" onClick={() => (reason.length < 3 ? setErr("Say what happened (needed for Other).") : (onDone(sel, anySent && thrown ? `${reason} (prepared and thrown away)` : reason), onClose()))}>Void Selected Item</button></>}>
        <div role="radiogroup" aria-label="Void Reason">{reasons.map((r) => <label key={r} className="gt-check"><input type="radio" name="gt-voidwhy" checked={why === r} onChange={() => { setWhy(r); setErr(""); }} /> {r}</label>)}</div>
        {why === "Other" ? <input className="gt-field" aria-label="What happened" placeholder="What happened" value={other} maxLength={120} onChange={(e) => { setOther(e.target.value); setErr(""); }} /> : null}
        {anySent ? <>
          <p className="gt-ask">Menu item(s) prepared and thrown away?</p>
          <label className="gt-check"><input type="radio" name="gt-voidthrown" checked={thrown} onChange={() => setThrown(true)} /> Yes</label>
          <label className="gt-check"><input type="radio" name="gt-voidthrown" checked={!thrown} onChange={() => setThrown(false)} /> No</label>
        </> : null}
        {err ? <p className="gt-err" role="alert">{err}</p> : null}
      </Box>
    );
  }
  return (
    <Box title={`Void — ${title}`} onClose={onClose} foot={<><button className="cancel" onClick={onClose}>CANCEL</button><button className="red" onClick={() => (!sel.length ? setErr("Please select items to void") : all && onWhole ? (onClose(), onWhole()) : setStep("why"))}>VOID ITEMS</button></>}>
      <label className="gt-check"><input type="checkbox" checked={all} onChange={(e) => { setSel(e.target.checked ? lines.map((l) => l.key) : []); setErr(""); }} /> Select All</label>
      {lines.map((l) => <label key={l.key} className="gt-check"><input type="checkbox" checked={sel.includes(l.key)} onChange={() => { setSel((cur) => (cur.includes(l.key) ? cur.filter((k) => k !== l.key) : [...cur, l.key])); setErr(""); }} /> {l.name} × {l.qty} — {formatMoney(l.cents)}</label>)}
      <p className="gt-ask">Voided Items Preview</p>
      {sel.length ? <ul className="gt-preview">{lines.filter((l) => sel.includes(l.key)).map((l) => <li key={l.key}>{l.qty} × {l.name}</li>)}</ul> : <p className="gt-hint">Please select items to void</p>}
      {err ? <p className="gt-err" role="alert">{err}</p> : null}
    </Box>
  );
}

/** SPLIT: "Split Options", by items or by guests. */
export function GridSplitOptions({ onItems, onGuests, onClose }: { onItems: () => void; onGuests: () => void; onClose: () => void }) {
  return (
    <Box title="Split Options" onClose={onClose} foot={<button className="cancel" onClick={onClose}>CANCEL</button>}>
      <ul className="gt-list">
        <li><button onClick={onItems}>Split by Items</button></li>
        <li><button onClick={onGuests}>Split by Guests</button></li>
      </ul>
    </Box>
  );
}

/** MERGE: tick the other open orders to bring into this one, then COMBINE ORDERS. */
export function GridMerge({ title, orders, onDone, onClose }: { title: string; orders: Array<{ id: string; label: string; cents: number }>; onDone: (ids: string[]) => Promise<string | null>; onClose: () => void }) {
  const [sel, setSel] = useState<string[]>([]);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const go = async () => {
    if (!sel.length) return setErr("Select an order to combine.");
    setBusy(true); const bad = await onDone(sel); setBusy(false);
    if (bad) return setErr(bad);
    onClose();
  };
  return (
    <Box title={`Combine Order to ${title}`} onClose={onClose} foot={<><button className="cancel" onClick={onClose}>CANCEL</button><button className="yes" disabled={busy || !orders.length} onClick={() => void go()}>COMBINE ORDERS</button></>}>
      {orders.length ? orders.map((o) => <label key={o.id} className="gt-check"><input type="checkbox" checked={sel.includes(o.id)} onChange={() => { setSel((cur) => (cur.includes(o.id) ? cur.filter((k) => k !== o.id) : [...cur, o.id])); setErr(""); }} /> {o.label} — {formatMoney(o.cents)}</label>) : <p className="gt-hint">No other open orders.</p>}
      {err ? <p className="gt-err" role="alert">{err}</p> : null}
    </Box>
  );
}

function Box({ title, children, foot, onClose }: { title: string; children: React.ReactNode; foot?: React.ReactNode; onClose: () => void }) {
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); }; window.addEventListener("keydown", k); return () => window.removeEventListener("keydown", k); }, [onClose]);
  return (
    <div className="gt-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="gt-box" role="dialog" aria-modal="true" aria-label={title}>
        <h3>{title}<button aria-label="Close" onClick={onClose}>✕</button></h3>
        <div className="gt-boxbody">{children}</div>
        {foot ? <div className="gt-boxfoot">{foot}</div> : null}
      </div>
    </div>
  );
}
