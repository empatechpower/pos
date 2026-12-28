import { useCallback, useEffect, useRef, useState } from "react";
import { askConfirm } from "../proto/confirm";
import { confirmedPaid, formatMoney, isFullyPaid, orderTotals, type BusinessConfig, type Catalog, type OrderState, paymentKey, paymentLabel } from "@pos/core";
import { queryParams } from "../nav";
import { hasPerm, staffFetch, useStaff } from "../auth";
import { Timesheet } from "./Timesheet";
import { useOrders } from "../hooks";
import { PrintBadge, usePrintStatus } from "./PrintBadge";
import { PendingSignIns } from "./PendingSignIns";
import { Reports } from "./Reports";
import { Outlets } from "./Outlets";

const TZ = "Asia/Singapore";
const dayKey = (ms: number) => new Date(ms).toLocaleDateString("en-CA", { timeZone: TZ });
const timeOf = (ms: number) => new Date(ms).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: TZ });
const dateOf = (ms: number) => new Date(ms).toLocaleDateString("en-GB", { day: "2-digit", month: "short", timeZone: TZ });
const STAGE: Record<string, string> = { open: "New", preparing: "Preparing", ready: "Ready", completed: "Collected", cancelled: "Cancelled" };
const METHOD: Record<string, string> = { cash: "Cash", card: "Card", paynow: "PayNow", credit: "Credit" };
const methodName = (m: string) => METHOD[m] ?? paymentLabel(m);
const newKey = () => (globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : `${Date.now()}-${Math.random()}`);

/** Staff page for the shop: every order and payment, and the members' points and prepaid credit. No till. */
export function Manager({ config, catalog }: { config: BusinessConfig; catalog?: Catalog | null }) {
  const staff = useStaff();
  const [tab, setTab] = useState<"orders" | "members" | "telegram" | "books" | "reports" | "agents" | "outlets" | "time" | "giftcards">(() => { const t = queryParams().get("tab"); return t === "reports" || t === "members" || t === "outlets" || t === "time" || t === "giftcards" ? t : "orders"; });
  return (
    <div className="credit prices">
      <h2>Manager</h2>
      {!staff ? (
        <div className="flash">Sign in to see orders and manage members. <a href="/login">Sign in</a></div>
      ) : (
        <>
          <div className="seg" style={{ margin: "4px 0 12px" }}>
            <button className={tab === "orders" ? "on" : ""} aria-pressed={tab === "orders"} onClick={() => setTab("orders")}>Transactions</button>
            <button className={tab === "members" ? "on" : ""} aria-pressed={tab === "members"} onClick={() => setTab("members")}>Members</button>
            {hasPerm(staff, "audit.read") && <button className={tab === "reports" ? "on" : ""} aria-pressed={tab === "reports"} onClick={() => setTab("reports")}>Reports</button>}
            {hasPerm(staff, "device.manage") && <button className={tab === "outlets" ? "on" : ""} aria-pressed={tab === "outlets"} onClick={() => setTab("outlets")}>Outlets</button>}
            {hasPerm(staff, "audit.read") && <button className={tab === "time" ? "on" : ""} aria-pressed={tab === "time"} onClick={() => setTab("time")}>Timesheet</button>}
            {hasPerm(staff, "audit.read") && <button className={tab === "books" ? "on" : ""} aria-pressed={tab === "books"} onClick={() => setTab("books")}>Books</button>}
            {hasPerm(staff, "audit.read") && <button className={tab === "giftcards" ? "on" : ""} aria-pressed={tab === "giftcards"} onClick={() => setTab("giftcards")}>Gift cards</button>}
            {staff.role === "owner" && <button className={tab === "agents" ? "on" : ""} aria-pressed={tab === "agents"} onClick={() => setTab("agents")}>Agents</button>}
            {hasPerm(staff, "catalog.manage") && <button className={tab === "telegram" ? "on" : ""} aria-pressed={tab === "telegram"} onClick={() => setTab("telegram")}>Telegram</button>}
          </div>
          <PendingSignIns signedIn />
          {tab === "orders" ? <Transactions config={config} /> : tab === "reports" ? <Reports config={config} catalog={catalog} /> : tab === "outlets" ? <Outlets /> : tab === "time" ? <Timesheet config={config} /> : tab === "agents" ? <AgentsPanel /> : tab === "books" ? <Books /> : tab === "giftcards" ? <GiftCards canSwitch={hasPerm(staff, "wallet.refund")} /> : tab === "telegram" ? <TelegramPanel /> : <Members canAdjustPoints={hasPerm(staff, "wallet.refund")} canImport={hasPerm(staff, "wallet.refund")} rewardsOn={config.rewards.pointsEnabled} />}
        </>
      )}
    </div>
  );
}

// ---- transactions -----------------------------------------------------------------------------

function Transactions({ config }: { config: BusinessConfig }) {
  const orders = useOrders();
  const [range, setRange] = useState<"today" | "yesterday" | "week" | "all">("today");
  const [find, setFind] = useState("");
  const [msg, setMsg] = useState<string | null>(null);

  const now = Date.now();
  const today = dayKey(now);
  const yesterday = dayKey(now - 86_400_000);
  const weekAgo = now - 7 * 86_400_000;
  const needle = find.trim().toLowerCase();
  const shown = orders
    .filter((o) => o.lines.length)
    .filter((o) => (range === "today" ? dayKey(o.openedAt) === today : range === "yesterday" ? dayKey(o.openedAt) === yesterday : range === "week" ? o.openedAt >= weekAgo : true))
    .filter((o) => !needle || `${o.queueNumber ?? ""} ${o.tempNumber ?? ""} ${o.customerPhone ?? ""} ${o.customerName ?? ""} ${o.spot ?? ""}`.toLowerCase().includes(needle))
    .sort((a, b) => b.openedAt - a.openedAt);

  const live = shown.filter((o) => o.stage !== "cancelled");
  const totalOf = (o: OrderState) => orderTotals(o, config).total;
  const sales = live.reduce((n, o) => n + confirmedPaid(o), 0);
  const unpaid = live.filter((o) => !isFullyPaid(o, config));
  const owed = unpaid.reduce((n, o) => n + Math.max(0, totalOf(o) - confirmedPaid(o)), 0);
  const byMethod = new Map<string, number>();
  for (const o of live) for (const p of o.payments) if (p.confirmed) byMethod.set(paymentKey(p), (byMethod.get(paymentKey(p)) ?? 0) + p.amountCents);
  const cancelled = shown.length - live.length;

  const printState = usePrintStatus(shown.map((o) => o.orderId), true);

  async function kitchen(o: OrderState) {
    setMsg(null);
    const r = await staffFetch("/api/print/reprint", { body: { orderId: o.orderId, docType: "kitchen" } });
    if ("problem" in r) return setMsg(r.problem);
    if (r.res.ok) return setMsg(`Kitchen ticket for ${o.queueNumber ?? "that order"} sent to the printer.`);
    const code = ((await r.res.json().catch(() => ({}))) as { error?: string }).error;
    setMsg(code === "no_printer_for_this" ? "No kitchen printer is set up for that order. Add one under Printers." : "Could not send that ticket. Try again.");
  }

  return (
    <>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 10 }}>
        <select value={range} onChange={(e) => setRange(e.target.value as typeof range)} aria-label="Which days">
          <option value="today">Today</option>
          <option value="yesterday">Yesterday</option>
          <option value="week">Last 7 days</option>
          <option value="all">Everything</option>
        </select>
        <input value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find by number, name or phone" style={{ flex: 1, minWidth: 180 }} />
      </div>
      {msg && <div className="flash">{msg}</div>}
      <div className="tab" style={{ display: "block" }}>
        <div><b>{live.length}</b> order{live.length === 1 ? "" : "s"}{cancelled > 0 && <span className="muted"> · {cancelled} cancelled</span>}</div>
        <div>Paid in: <b>{formatMoney(sales)}</b>{[...byMethod].length > 0 && <span className="muted"> ({[...byMethod].map(([m, c]) => `${methodName(m)} ${formatMoney(c)}`).join(" · ")})</span>}</div>
        <div>Not yet paid: <b>{formatMoney(owed)}</b> <span className="muted">on {unpaid.length} order{unpaid.length === 1 ? "" : "s"}</span></div>
      </div>
      {shown.length === 0 && <p className="muted">No orders for this selection yet.</p>}
      {shown.map((o) => {
        const total = totalOf(o);
        const paid = confirmedPaid(o);
        const state = o.stage === "cancelled" ? "Cancelled" : isFullyPaid(o, config) ? "Paid" : paid > 0 ? `Part paid ${formatMoney(paid)}` : "Unpaid";
        const methods = [...new Set(o.payments.filter((p) => p.confirmed).map((p) => methodName(paymentKey(p))))].join(" + ");
        const items = o.lines.filter((l) => l.qty > 0).reduce((n, l) => n + l.qty, 0);
        return (
          <div className="tab" key={o.orderId}>
            <div>
              <b>{o.queueNumber ?? o.tempNumber ?? "—"}</b> <span className="muted">· {range === "today" ? "" : `${dateOf(o.openedAt)} `}{timeOf(o.openedAt)} · {o.channelName ?? o.fulfilment}{o.spot ? ` · ${o.spot}` : ""} · {o.source === "online" ? "online" : "till"}</span>
              <div className="muted" style={{ fontSize: 13 }}>
                {items} item{items === 1 ? "" : "s"} · {STAGE[o.stage] ?? o.stage} · <b style={{ color: state === "Paid" ? "inherit" : undefined }}>{state}</b>{methods && ` (${methods})`}
                {(o.customerName || o.customerPhone) && ` · ${[o.customerName, o.customerPhone].filter(Boolean).join(" ")}`}
              </div>
              <PrintBadge s={printState[o.orderId]} onReprint={() => void kitchen(o)} />
            </div>
            <div className="tabr">
              <b>{formatMoney(total)}</b>
              <button className="secondary sm" onClick={() => void kitchen(o)}>Kitchen ticket</button>
            </div>
          </div>
        );
      })}
    </>
  );
}

// ---- members ----------------------------------------------------------------------------------

interface MemberRow {
  id: string;
  name: string | null;
  email: string | null;
  phone: string | null;
  points: number;
  creditCents: number;
  joinedAt: string;
}

function Members({ canAdjustPoints, canImport, rewardsOn }: { canAdjustPoints: boolean; canImport: boolean; rewardsOn: boolean }) {
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<MemberRow[] | null>(null);
  const [total, setTotal] = useState(0);
  const [open, setOpen] = useState<{ id: string; kind: "credit" | "creditedit" | "points" | "history" | "vouchers" } | null>(null);
  const [panel, setPanel] = useState<null | "add" | "upload">(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [freeze, setFreeze] = useState<{ frozen: boolean; allowed: string[] }>({ frozen: false, allowed: [] });
  const seq = useRef(0);
  const loadFreeze = useCallback(async () => {
    const r = await staffFetch("/api/credit/freeze");
    if ("res" in r && r.res.ok) setFreeze((await r.res.json()) as { frozen: boolean; allowed: string[] });
  }, []);
  useEffect(() => {
    void loadFreeze();
    const on = () => void loadFreeze();
    window.addEventListener("pos:freeze-changed", on);
    return () => window.removeEventListener("pos:freeze-changed", on);
  }, [loadFreeze]);
  const allow = async (id: string, allowed: boolean) => {
    const r = await staffFetch(`/api/credit/freeze/members/${id}`, { method: "PUT", body: { allowed } });
    if ("problem" in r) return setMsg(r.problem);
    if (!r.res.ok) return setMsg("Could not change that. Nothing was changed.");
    setMsg(allowed ? "That member can spend their credit while it is frozen." : "That member's credit is frozen again.");
    void loadFreeze();
  };

  const load = useCallback(async (query: string) => {
    const my = ++seq.current;
    const r = await staffFetch(`/api/members${query ? `?q=${encodeURIComponent(query)}` : ""}`);
    if (my !== seq.current) return; // a newer search has started
    if ("problem" in r) return setMsg(r.problem);
    if (!r.res.ok) return setMsg("Could not load members.");
    const j = (await r.res.json()) as { total: number; members: MemberRow[] };
    setRows(j.members);
    setTotal(j.total);
  }, []);

  useEffect(() => {
    const t = window.setTimeout(() => void load(q.trim()), 250);
    return () => window.clearTimeout(t);
  }, [q, load]);

  return (
    <>
      {canAdjustPoints && <FreezeCredit />}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 10 }}>
        <button className={panel === "add" ? "primary sm" : "secondary sm"} onClick={() => setPanel(panel === "add" ? null : "add")}>Add a member</button>
        {canImport && <button className={panel === "upload" ? "primary sm" : "secondary sm"} onClick={() => setPanel(panel === "upload" ? null : "upload")}>Upload a list</button>}
      </div>
      {panel === "add" && <AddMember onDone={(text) => { setMsg(text); setPanel(null); void load(q.trim()); }} />}
      {panel === "upload" && canImport && <UploadMembers onDone={() => void load(q.trim())} />}
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by name, email or phone" style={{ width: "100%", marginBottom: 10 }} />
      {msg && <div className="flash">{msg}</div>}
      <p className="muted">{rows === null ? "Loading…" : q ? `${rows.length} found` : `${total} member${total === 1 ? "" : "s"}${total > rows.length ? ` (newest ${rows.length} shown; search to find others)` : ""}`}</p>
      {rows?.length === 0 && <p className="muted">No members match.</p>}
      {rows?.map((m) => (
        <div className="tab" key={m.id} style={{ display: "block" }}>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
            <div>
              <b>{m.name || "(no name)"}</b>
              <div className="muted" style={{ fontSize: 13 }}>{[m.email, m.phone].filter(Boolean).join(" · ") || "no contact details"}</div>
            </div>
            <div style={{ textAlign: "right" }}>
              <div>Credit <b>{formatMoney(m.creditCents)}</b></div>
              {rewardsOn && <div>Points <b>{m.points.toLocaleString()}</b></div>}
            </div>
          </div>
          <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
            <button className="secondary sm" onClick={() => setOpen(open?.id === m.id && open.kind === "credit" ? null : { id: m.id, kind: "credit" })}>Add credit</button>
            {freeze.frozen && canAdjustPoints && <button className={freeze.allowed.includes(m.id) ? "primary sm" : "secondary sm"} onClick={() => void allow(m.id, !freeze.allowed.includes(m.id))}>{freeze.allowed.includes(m.id) ? "Allowed while frozen ✓" : "Allow while frozen"}</button>}
            <button className="secondary sm" onClick={() => setOpen(open?.id === m.id && open.kind === "history" ? null : { id: m.id, kind: "history" })}>Credit history</button>
            {canAdjustPoints && <button className="secondary sm" onClick={() => setOpen(open?.id === m.id && open.kind === "creditedit" ? null : { id: m.id, kind: "creditedit" })}>Edit credit</button>}
            {rewardsOn && canAdjustPoints && <button className="secondary sm" onClick={() => setOpen(open?.id === m.id && open.kind === "points" ? null : { id: m.id, kind: "points" })}>Adjust points</button>}
            {rewardsOn && <button className="secondary sm" onClick={() => setOpen(open?.id === m.id && open.kind === "vouchers" ? null : { id: m.id, kind: "vouchers" })}>Vouchers</button>}
          </div>
          {open?.id === m.id && open.kind === "vouchers" && <VoucherForm member={m} canGive={canAdjustPoints} onDone={setMsg} />}
          {open?.id === m.id && open.kind === "history" && <CreditHistory memberId={m.id} />}
          {open?.id === m.id && open.kind === "credit" && <CreditForm member={m} onDone={(t) => { setMsg(t); setOpen(null); void load(q.trim()); }} />}
          {open?.id === m.id && open.kind === "creditedit" && <CreditEditForm member={m} onDone={(t) => { setMsg(t); setOpen(null); void load(q.trim()); }} />}
          {open?.id === m.id && open.kind === "points" && <PointsForm member={m} onDone={(t) => { setMsg(t); setOpen(null); void load(q.trim()); }} />}
        </div>
      ))}
    </>
  );
}

function CreditForm({ member, onDone }: { member: MemberRow; onDone: (message: string) => void }) {
  const [custom, setCustom] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const key = useRef(newKey()); // the same key until it works, so a double tap or retry adds credit once
  /** The shop's top-up bonus, to say before the money is taken what the member will get. */
  const [bonus, setBonus] = useState<{ pct: number; minCents: number } | null>(null);
  useEffect(() => { void staffFetch("/api/settings/credit").then(async (x) => { if ("res" in x && x.res.ok) { const j = (await x.res.json()) as { bonusPct?: number; bonusMinCents?: number }; if ((j.bonusPct ?? 0) > 0) setBonus({ pct: j.bonusPct!, minCents: j.bonusMinCents ?? 0 }); } }); }, []);
  const bonusOf = (c: number) => (bonus && c >= bonus.minCents ? Math.floor((c * bonus.pct) / 100) : 0);

  async function add(cents: number) {
    if (busy || !(cents > 0)) return;
    setBusy(true);
    setErr(null);
    const r = await staffFetch("/api/wallet/topup", { body: { customerId: member.id, amountCents: cents, idempotencyKey: key.current } });
    setBusy(false);
    if ("problem" in r) return setErr(r.problem);
    if (r.res.status === 403) return setErr("Cashiers can add up to S$200 at a time. Ask a manager for more.");
    if (!r.res.ok) { const j = (await r.res.json().catch(() => ({}))) as { message?: string }; return setErr(j.message ? `${j.message} Nothing was changed.` : "Could not add credit. Nothing was changed."); }
    const got = ((await r.res.json().catch(() => ({}))) as { bonusCents?: number }).bonusCents ?? 0;
    onDone(`Added ${formatMoney(cents)} credit for ${member.name || member.email || "the member"}${got ? `, plus a ${formatMoney(got)} bonus: ${formatMoney(cents + got)} in all` : ""}.`);
  }
  const cents = Math.round(Number(custom) * 100);
  return (
    <div style={{ marginTop: 8 }}>
      {err && <div className="flash warn">{err}</div>}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        {[1000, 2000, 5000, 10000].map((c) => <button key={c} className="secondary sm" disabled={busy} onClick={() => void add(c)}>+{formatMoney(c)}</button>)}
        <input value={custom} onChange={(e) => setCustom(e.target.value)} inputMode="decimal" placeholder="Other S$" style={{ width: 90 }} />
        <button className="primary sm" disabled={busy || !(cents > 0)} onClick={() => void add(cents)}>Add</button>
      </div>
      {bonus && <p className="muted" style={{ fontSize: 13, marginTop: 6 }}>Top-up bonus: {bonus.pct}% extra on {formatMoney(bonus.minCents)} or more.{cents > 0 ? (bonusOf(cents) ? ` ${formatMoney(cents)} gives ${formatMoney(cents + bonusOf(cents))} of credit.` : ` ${formatMoney(cents)} is below it: no bonus.`) : ""}</p>}
    </div>
  );
}

/** Set a member's credit to an exact amount (managers and owners). Recorded as an adjustment with the reason, never as an edit. */
function CreditEditForm({ member, onDone }: { member: MemberRow; onDone: (message: string) => void }) {
  const [amount, setAmount] = useState((member.creditCents / 100).toFixed(2));
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const key = useRef(newKey());
  const target = Math.round(Number(amount) * 100);
  const valid = amount.trim() !== "" && Number.isFinite(target) && target >= 0 && target <= 10_000_000;
  const delta = valid ? target - member.creditCents : 0;
  const ok = valid && delta !== 0 && reason.trim().length > 0;

  async function save() {
    if (busy || !ok) return;
    setBusy(true);
    setErr(null);
    const r = await staffFetch(`/api/members/${member.id}/credit-set`, { body: { newBalanceCents: target, reason: reason.trim(), idempotencyKey: key.current } });
    setBusy(false);
    if ("problem" in r) return setErr(r.problem);
    if (!r.res.ok) return setErr("Could not change the credit. Nothing was changed.");
    onDone(`${member.name || member.phone || member.email || "Member"} now has ${formatMoney(target)} credit (${delta > 0 ? "+" : "-"}${formatMoney(Math.abs(delta))}).`);
  }
  return (
    <div style={{ marginTop: 8 }}>
      {err && <div className="flash warn">{err}</div>}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <span className="muted">New balance S$</span>
        <input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" style={{ width: 100 }} aria-label="New credit balance" />
        <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={120} placeholder="Reason (required)" style={{ flex: 1, minWidth: 160 }} />
        <button className="primary sm" disabled={busy || !ok} onClick={() => void save()}>Save</button>
      </div>
      {valid && delta !== 0 && <p className="muted" style={{ fontSize: 13, margin: "6px 0 0" }}>{formatMoney(member.creditCents)} → {formatMoney(target)} ({delta > 0 ? "+" : "-"}{formatMoney(Math.abs(delta))}). Recorded as an adjustment with your name and the reason.</p>}
    </div>
  );
}

function PointsForm({ member, onDone }: { member: MemberRow; onDone: (message: string) => void }) {
  const [points, setPoints] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const key = useRef(newKey());
  const n = Math.trunc(Number(points));
  const ok = Number.isFinite(n) && n !== 0 && note.trim().length > 0;

  async function save() {
    if (busy || !ok) return;
    setBusy(true);
    setErr(null);
    const r = await staffFetch(`/api/members/${member.id}/points`, { body: { points: n, note: note.trim(), idempotencyKey: key.current } });
    setBusy(false);
    if ("problem" in r) return setErr(r.problem);
    if (r.res.status === 409) return setErr("That would take them below zero points.");
    if (!r.res.ok) return setErr("Could not change the points. Nothing was changed.");
    const j = (await r.res.json()) as { balance: number };
    onDone(`${member.name || member.email || "Member"} now has ${j.balance.toLocaleString()} points.`);
  }
  return (
    <div style={{ marginTop: 8 }}>
      {err && <div className="flash warn">{err}</div>}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <input value={points} onChange={(e) => setPoints(e.target.value)} inputMode="numeric" placeholder="+100 or -100" style={{ width: 110 }} />
        <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={120} placeholder="Reason (required)" style={{ flex: 1, minWidth: 160 }} />
        <button className="primary sm" disabled={busy || !ok} onClick={() => void save()}>Save</button>
      </div>
    </div>
  );
}

/** A member's vouchers, and giving one by hand: an amount off, optionally with a minimum spend, an expiry, and named items or categories it is good for. */
function VoucherForm({ member, canGive, onDone }: { member: MemberRow; canGive: boolean; onDone: (message: string) => void }) {
  type V = { id: string; title: string; amountCents: number; minSpendCents: number; expiresAt: string | null; productIds: string[]; categories: string[] };
  const [list, setList] = useState<V[] | null>(null);
  const [menu, setMenu] = useState<Array<{ id: string; name: string; category: string }>>([]);
  const [f, setF] = useState({ title: "", amount: "", min: "", days: "", note: "", items: [] as string[], cats: [] as string[] });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const key = useRef(newKey());
  useEffect(() => {
    void staffFetch(`/api/members/${member.id}/vouchers`).then(async (r) => { if ("res" in r && r.res.ok) setList(((await r.res.json()) as { vouchers: V[] }).vouchers); else setList([]); });
    void fetch("/api/catalog").then((r) => r.json()).then((c: { products?: Array<{ id: string; name: string; category: string }> }) => setMenu(c.products ?? [])).catch(() => undefined);
  }, [member.id]);
  const nameOf = (id: string) => menu.find((p) => p.id === id)?.name ?? id;
  const forWhat = (v: { productIds: string[]; categories: string[] }) => (v.productIds.length || v.categories.length ? `for ${[...v.categories.map((c) => `everything in ${c}`), ...v.productIds.map(nameOf)].join(", ")} only` : "for anything");
  const amount = Math.round(Number(f.amount) * 100), min = Math.round(Number(f.min || 0) * 100), days = Math.round(Number(f.days || 0));
  const ok = Number.isFinite(amount) && amount > 0 && Number.isFinite(min) && min >= 0 && f.note.trim().length > 0;
  const who = member.name || member.email || "Member";
  async function give() {
    if (busy || !ok) return;
    setBusy(true); setErr(null);
    const r = await staffFetch(`/api/members/${member.id}/vouchers`, { body: { title: f.title.trim(), amountCents: amount, minSpendCents: min, validDays: days, productIds: f.items, categories: f.cats, note: f.note.trim(), idempotencyKey: key.current } });
    setBusy(false);
    if ("problem" in r) return setErr(r.problem);
    const j = (await r.res.json().catch(() => null)) as { vouchers?: V[]; message?: string } | null;
    if (!r.res.ok) return setErr(j?.message ?? "Could not give the voucher. Nothing was changed.");
    key.current = newKey();
    setList(j?.vouchers ?? []);
    setF({ title: "", amount: "", min: "", days: "", note: "", items: [], cats: [] });
    onDone(`${who} now has a voucher of ${formatMoney(amount)} off, ${forWhat({ productIds: f.items, categories: f.cats })}.`);
  }
  async function takeBack(v: V) {
    if (busy || !window.confirm(`Take back "${v.title}" from ${who}?`)) return;
    setBusy(true); setErr(null);
    const r = await staffFetch(`/api/members/${member.id}/vouchers/${v.id}`, { method: "DELETE" });
    setBusy(false);
    if ("problem" in r) return setErr(r.problem);
    const j = (await r.res.json().catch(() => null)) as { vouchers?: V[]; message?: string } | null;
    if (!r.res.ok) return setErr(j?.message ?? "Could not take it back.");
    setList(j?.vouchers ?? []);
    onDone(`"${v.title}" was taken back from ${who}.`);
  }
  const categories = [...new Set(menu.map((p) => p.category))].sort();
  return (
    <div style={{ marginTop: 8 }}>
      {err && <div className="flash warn">{err}</div>}
      {list === null ? <p className="muted">Loading…</p> : list.length === 0 ? <p className="muted">No vouchers to use right now.</p> : list.map((v) => (
        <div key={v.id} style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "center", padding: "4px 0" }}>
          <span><b>{v.title}</b> <span className="muted" style={{ fontSize: 13 }}>· {formatMoney(v.amountCents)} off, {forWhat(v)}{v.minSpendCents > 0 ? ` · min. spend ${formatMoney(v.minSpendCents)}` : ""}{v.expiresAt ? ` · until ${new Date(v.expiresAt).toLocaleDateString()}` : " · no expiry"}</span></span>
          {canGive && <button className="secondary sm" disabled={busy} aria-label={`Take back ${v.title}`} onClick={() => void takeBack(v)}>Take back</button>}
        </div>
      ))}
      {canGive && <>
        <p className="muted" style={{ margin: "8px 0 4px" }}>Give a voucher. It is used online or on a table's tab, once. Recorded with your name and the reason.</p>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <input aria-label="Voucher amount" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value.replace(/[^\d.]/g, "") })} inputMode="decimal" placeholder="Amount off (S$)" style={{ width: 130 }} />
          <input aria-label="Voucher minimum spend" value={f.min} onChange={(e) => setF({ ...f, min: e.target.value.replace(/[^\d.]/g, "") })} inputMode="decimal" placeholder="Min. spend (S$)" style={{ width: 130 }} />
          <input aria-label="Voucher valid days" value={f.days} onChange={(e) => setF({ ...f, days: e.target.value.replace(/\D/g, "") })} inputMode="numeric" placeholder="Days valid (empty = no expiry)" style={{ width: 210 }} />
          <input aria-label="Voucher name" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} maxLength={60} placeholder="Name the member sees (optional)" style={{ flex: 1, minWidth: 200 }} />
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8 }}>
          <select aria-label="Voucher category" value="" onChange={(e) => e.target.value && !f.cats.includes(e.target.value) && setF({ ...f, cats: [...f.cats, e.target.value] })}><option value="">Only for a category…</option>{categories.filter((c) => !f.cats.includes(c)).map((c) => <option key={c} value={c}>{c}</option>)}</select>
          <select aria-label="Voucher item" value="" onChange={(e) => e.target.value && !f.items.includes(e.target.value) && setF({ ...f, items: [...f.items, e.target.value] })}><option value="">Only for an item…</option>{menu.filter((p) => !f.items.includes(p.id)).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
          {f.cats.map((c) => <button key={`c-${c}`} className="chip" aria-label={`Remove category ${c}`} onClick={() => setF({ ...f, cats: f.cats.filter((x) => x !== c) })}>{c} (category) ✕</button>)}
          {f.items.map((id) => <button key={id} className="chip" aria-label={`Remove item ${nameOf(id)}`} onClick={() => setF({ ...f, items: f.items.filter((x) => x !== id) })}>{nameOf(id)} ✕</button>)}
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8 }}>
          <input aria-label="Voucher reason" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} maxLength={120} placeholder="Reason (required)" style={{ flex: 1, minWidth: 160 }} />
          <button className="primary sm" disabled={busy || !ok} onClick={() => void give()}>Give voucher</button>
        </div>
        {ok && <p className="muted" style={{ fontSize: 13, margin: "6px 0 0" }}>{formatMoney(amount)} off, {forWhat({ productIds: f.items, categories: f.cats })}{min > 0 ? `, on a spend of ${formatMoney(min)} or more` : ""}{days > 0 ? `, valid ${days} days` : ", no expiry"}.</p>}
      </>}
    </div>
  );
}

// ---- adding and importing members -------------------------------------------------------------

const WHY: Record<string, string> = { need_phone_or_email: "Add an email or a phone number so they can sign in.", bad_email: "That email looks wrong.", bad_phone: "That phone number looks wrong. Use 8 digits, or include the country code." };

function AddMember({ onDone }: { onDone: (message: string) => void }) {
  const [f, setF] = useState({ name: "", phone: "", email: "", credit: "" });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const cents = f.credit.trim() === "" ? 0 : Math.round(Number(f.credit.replace(/^s?\$/i, "")) * 100);
  const bad = !Number.isFinite(cents) || cents < 0;

  async function add() {
    if (busy || bad) return;
    setBusy(true);
    setErr(null);
    const r = await staffFetch("/api/members", { body: { name: f.name, phone: f.phone, email: f.email, creditCents: cents } });
    setBusy(false);
    if ("problem" in r) return setErr(r.problem);
    const j = (await r.res.json().catch(() => ({}))) as { error?: string; created?: boolean; member?: { name: string | null; phone: string | null; email: string | null }; creditCents?: number };
    if (r.res.status === 403) return setErr("Cashiers can add up to S$200 of opening credit. Ask a manager for more.");
    if (!r.res.ok) return setErr(WHY[j.error ?? ""] ?? "Could not add that member. Nothing was changed.");
    const who = j.member?.name || j.member?.email || j.member?.phone || "the member";
    onDone(j.created ? `Added ${who}${cents > 0 ? ` with ${formatMoney(cents)} credit` : ""}.` : `${who} is already a member (credit ${formatMoney(j.creditCents ?? 0)}). Nothing was changed. Use "Add credit" on their row to top up.`);
  }
  return (
    <div className="tab" style={{ display: "block", marginBottom: 10 }}>
      <b>New member</b>
      {err && <div className="flash warn">{err}</div>}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 6 }}>
        <input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Name" maxLength={40} style={{ flex: 1, minWidth: 140 }} />
        <input value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} placeholder="Phone, e.g. 9123 4567" inputMode="tel" style={{ flex: 1, minWidth: 140 }} />
        <input value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} placeholder="Email" inputMode="email" style={{ flex: 1, minWidth: 160 }} />
        <input value={f.credit} onChange={(e) => setF({ ...f, credit: e.target.value })} placeholder="Opening credit S$" inputMode="decimal" style={{ width: 130 }} />
        <button className="primary sm" disabled={busy || bad || (!f.phone.trim() && !f.email.trim())} onClick={() => void add()}>Add</button>
      </div>
      <p className="muted" style={{ fontSize: 13, margin: "6px 0 0" }}>An email or a phone number is needed. The member signs in with it and finds their credit waiting.</p>
    </div>
  );
}

/** A small CSV reader: quoted fields, commas inside quotes, and the byte-order mark Excel adds. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false;
  const t = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < t.length; i++) {
    const c = t[i]!;
    if (quoted) {
      if (c === '"' && t[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') quoted = false; else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === "," || c === ";" || c === "\t") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && t[i + 1] === "\n") i++; row.push(cell); cell = ""; if (row.some((x) => x.trim())) rows.push(row); row = []; }
    else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x.trim())) rows.push(row);
  return rows;
}

const HEADS: Record<string, string> = { name: "name", membername: "name", customername: "name", phonenumber: "phone", mobilenumber: "phone", contactnumber: "phone", memberphone: "phone", creditamount: "credit", credits: "credit", fullname: "name", customer: "name", phone: "phone", mobile: "phone", contact: "phone", tel: "phone", email: "email", mail: "email", credit: "credit", balance: "credit", amount: "credit", topup: "credit" };

function UploadMembers({ onDone }: { onDone: () => void }) {
  const [rows, setRows] = useState<Array<{ name: string; phone: string; email: string; credit: string }> | null>(null);
  const [file, setFile] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ created: number; existed: number; invalid: number; creditedCents: number; bad: Array<{ row: number; why: string }> } | null>(null);

  async function pick(f: File | undefined) {
    setRows(null); setResult(null); setProblem(null);
    if (!f) return;
    setFile(f.name);
    const parsed = parseCsv(await f.text());
    if (parsed.length < 2) return setProblem("That file has no members in it. The first row must be the column names: name, phone, email, credit.");
    const cols = parsed[0]!.map((h) => HEADS[h.trim().toLowerCase().replace(/[^a-z]/g, "")]);
    if (!cols.includes("email") && !cols.includes("phone")) return setProblem("I can't find an email or phone column. The first row must be the column names: name, phone, email, credit.");
    const out = parsed.slice(1).map((r) => {
      const o = { name: "", phone: "", email: "", credit: "" };
      cols.forEach((k, i) => { if (k) (o as Record<string, string>)[k] = (r[i] ?? "").trim(); });
      return o;
    });
    if (out.length > 5000) return setProblem("That's more than 5,000 rows. Please split the file.");
    setRows(out);
  }

  async function send() {
    if (!rows || busy) return;
    setBusy(true); setProblem(null);
    const total = { created: 0, existed: 0, invalid: 0, creditedCents: 0, bad: [] as Array<{ row: number; why: string }> };
    for (let i = 0; i < rows.length; i += 500) {
      const chunk = rows.slice(i, i + 500);
      const r = await staffFetch("/api/members/import", { body: { rows: chunk, source: file } });
      if ("problem" in r) { setBusy(false); setResult(total); return setProblem(`${r.problem} ${i} of ${rows.length} rows were done; sending the file again is safe, people already added are skipped.`); }
      if (!r.res.ok) { setBusy(false); setResult(total); return setProblem(`The server refused part of the file (error ${r.res.status}). ${i} of ${rows.length} rows were done; sending it again is safe.`); }
      const j = (await r.res.json()) as { created: number; existed: number; invalid: number; creditedCents: number; results: Array<{ row: number; status: string; why?: string }> };
      total.created += j.created; total.existed += j.existed; total.invalid += j.invalid; total.creditedCents += j.creditedCents;
      for (const x of j.results) if (x.status === "invalid") total.bad.push({ row: i + x.row + 1, why: x.why ?? "invalid" }); // +1: the header row
    }
    setBusy(false);
    setResult(total);
    setRows(null);
    onDone();
  }

  function template() {
    const blob = new Blob(["name,phone,email,credit\nMei Lin,9123 4567,mei@example.com,50\nAlex Tan,8123 4567,,20.50\n"], { type: "text/csv" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "members-template.csv";
    a.click();
    URL.revokeObjectURL(a.href);
  }

  return (
    <div className="tab" style={{ display: "block", marginBottom: 10 }}>
      <b>Upload a list of members</b>
      <p className="muted" style={{ fontSize: 13, margin: "4px 0 8px" }}>A CSV file (save from Excel or Google Sheets as CSV) with the columns <b>name, phone, email, credit</b>. Each person needs a phone or an email. Credit is in dollars. People who are already members are skipped, so uploading the same file twice is safe.</p>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <label className="secondary sm filebtn">Choose a file<input type="file" accept=".csv,text/csv" hidden onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ""; }} /></label>
        <button className="secondary sm" onClick={template}>Download a template</button>
        {file && <span className="muted">{file}</span>}
      </div>
      {problem && <div className="flash warn" style={{ marginTop: 8 }}>{problem}</div>}
      {rows && (
        <div style={{ marginTop: 8 }}>
          <div>{rows.length} row{rows.length === 1 ? "" : "s"} found. First: {rows.slice(0, 3).map((r) => r.name || r.email || r.phone).join(", ")}{rows.length > 3 ? "…" : ""}</div>
          <button className="primary sm" disabled={busy} onClick={() => void send()} style={{ marginTop: 6 }}>{busy ? "Adding…" : `Add ${rows.length} member${rows.length === 1 ? "" : "s"}`}</button>
        </div>
      )}
      {result && (
        <div className="flash" style={{ marginTop: 8 }}>
          Added <b>{result.created}</b> ({formatMoney(result.creditedCents)} credit given) · already members <b>{result.existed}</b> · not added <b>{result.invalid}</b>
          {result.bad.length > 0 && <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>{result.bad.slice(0, 20).map((b) => <li key={b.row}>Row {b.row}: {b.why}</li>)}{result.bad.length > 20 && <li>…and {result.bad.length - 20} more</li>}</ul>}
        </div>
      )}
    </div>
  );
}

type TgStatus = { configured: boolean; bot?: string | null; linked: { telegramId: string; name: string | null; staffName: string; role: string; since: string }[]; groups?: { chatId: string; title: string | null; since: string; outletId?: string | null; outletName?: string | null }[] };

/** Connect a person's Telegram to their staff sign-in, so they can run the shop's prices by chatting with the bot. */
function TelegramPanel() {
  const [st, setSt] = useState<TgStatus | null>(null);
  const [code, setCode] = useState<{ code: string; minutes: number; bot: string | null } | null>(null);
  const [groupCode, setGroupCode] = useState<{ code: string; minutes: number; bot: string | null } | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  // A group can be for one outlet (its alerts only) or for the whole brand.
  const [outlets, setOutlets] = useState<{ id: string; name: string }[]>([]);
  const [groupOutlet, setGroupOutlet] = useState("");
  const load = useCallback(async () => {
    const r = await staffFetch("/api/telegram/status");
    if ("problem" in r) return setMsg(r.problem);
    if (r.res.ok) setSt((await r.res.json()) as TgStatus);
    const o = await staffFetch("/api/outlets");
    if ("res" in o && o.res.ok) setOutlets((((await o.res.json()) as { outlets?: { id: string; name: string; active?: boolean }[] }).outlets ?? []).filter((x) => x.active !== false).map((x) => ({ id: x.id, name: x.name })));
  }, []);
  useEffect(() => void load(), [load]);

  async function makeCode() {
    setMsg(null);
    const r = await staffFetch("/api/telegram/link-code", { method: "POST", body: {} });
    if ("problem" in r) return setMsg(r.problem);
    if (!r.res.ok) return setMsg("Could not make a code.");
    setCode((await r.res.json()) as { code: string; minutes: number; bot: string | null });
  }
  async function makeGroupCode() {
    setMsg(null);
    const r = await staffFetch("/api/telegram/group-code", { method: "POST", body: groupOutlet ? { outletId: groupOutlet } : {} });
    if ("problem" in r) return setMsg(r.problem);
    if (!r.res.ok) return setMsg("Could not make a code.");
    setGroupCode((await r.res.json()) as { code: string; minutes: number; bot: string | null });
  }
  async function unlinkGroup(id: string) {
    if (!(await askConfirm({ title: "Stop sending alerts to this group?", message: "The shop's alerts will no longer go to this Telegram group. Managers who linked their own Telegram still get them.", ok: "Stop", cancel: "Keep" }))) return;
    const r = await staffFetch(`/api/telegram/groups/${id}`, { method: "DELETE" });
    if ("problem" in r) return setMsg(r.problem);
    void load();
  }
  async function unlink(id: string) {
    if (!(await askConfirm({ title: "Disconnect Telegram?", message: "Disconnect this Telegram account? It will no longer be able to change prices.", ok: "Disconnect", cancel: "Keep" }))) return;
    const r = await staffFetch(`/api/telegram/links/${id}`, { method: "DELETE" });
    if ("problem" in r) return setMsg(r.problem);
    void load();
  }

  if (!st) return <p className="muted">{msg ?? "Loading…"}</p>;
  if (!st.configured)
    return (
      <div className="tab" style={{ display: "block" }}>
        <b>The Telegram bot isn't switched on yet.</b>
        <p className="muted">Create a bot with @BotFather in Telegram, then put its token in the server settings as TELEGRAM_BOT_TOKEN (and a long random TELEGRAM_WEBHOOK_SECRET). See docs/telegram-bot.md.</p>
      </div>
    );
  return (
    <div>
      {msg && <div className="flash warn">{msg}</div>}
      <div className="tab" style={{ display: "block", marginBottom: 10 }}>
        <b>Connect your Telegram</b>
        <p className="muted">Press the button, then open {st.bot ? <b>@{st.bot}</b> : "the bot"} in Telegram and send it: <b>/link CODE</b>. Then try /help, /newpricebook Grab, /price latte 5.50, /off cheesecake or /edit.</p>
        <button className="primary sm" onClick={() => void makeCode()}>Make a code</button>
        {code && (
          <p>
            Send <b style={{ fontSize: "1.2em" }}>/link {code.code}</b> to the bot within {code.minutes} minutes. It works once.
          </p>
        )}
      </div>
      <b>Connected</b>
      {st.linked.length === 0 && <p className="muted">Nobody yet.</p>}
      {st.linked.map((l) => (
        <div className="tab" key={l.telegramId} style={{ display: "block" }}>
          <b>{l.staffName}</b> <span className="muted">({l.role}) · Telegram {l.name ?? l.telegramId}</span>{" "}
          <button className="secondary sm" onClick={() => void unlink(l.telegramId)}>Disconnect</button>
        </div>
      ))}
      <div className="tab" style={{ display: "block", marginTop: 14 }}>
        <b>Alerts in a Telegram group</b>
        <p className="muted">The shop's alerts (printers, kitchen screens, PayNow mailboxes, tables) go to every manager and owner who connected their Telegram above, and to any group linked here. To link a group: add {st.bot ? <b>@{st.bot}</b> : "the bot"} to the group, press the button, and send the code in the group as <b>/linkgroup CODE</b>. Only a manager or owner whose own Telegram is connected can do it.</p>
        {outlets.length > 1 && (
          <label className="field" style={{ maxWidth: 320 }}>This group is for
            <select value={groupOutlet} onChange={(e) => { setGroupOutlet(e.target.value); setGroupCode(null); }}>
              <option value="">The whole brand: every outlet's alerts</option>
              {outlets.map((o) => <option key={o.id} value={o.id}>{o.name}: its own alerts and end-of-day sales only</option>)}
            </select>
          </label>
        )}
        <button className="primary sm" onClick={() => void makeGroupCode()}>Link a group</button>
        {groupCode && <p>Send <b style={{ fontSize: "1.2em" }}>/linkgroup {groupCode.code}</b> in the group within {groupCode.minutes} minutes. It works once.</p>}
        {(st.groups ?? []).length === 0 ? <p className="muted">No group yet.</p> : (st.groups ?? []).map((g) => (
          <div key={g.chatId} className="row" style={{ alignItems: "center" }}>
            <span style={{ flex: 1 }}><b>{g.title ?? "A group"}</b> <span className="muted">· {g.outletId ? g.outletName ?? g.outletId : "whole brand"} · since {new Date(g.since).toLocaleDateString()}</span></span>
            <button className="secondary sm" onClick={() => void unlinkGroup(g.chatId)}>Stop</button>
          </div>
        ))}
      </div>
    </div>
  );
}

type Recon = { pointsMismatched?: number; giftCardsMismatched?: number; bonusCents?: number; openingCents: number; creditsCents: number; debitsCents: number; reversalsCents: number; adjustmentsCents: number; closingCents: number; wallets: number; entries: number; balanced: boolean; mismatchedWallets: Array<{ customerId: string; storedCents: number; rebuiltCents: number }> };

/** The credit books: opening + credits - debits + reversals must equal what the wallets hold now. */
function Books() {
  const [r, setR] = useState<Recon | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const load = useCallback(async () => {
    setMsg(null);
    const x = await staffFetch("/api/wallet/reconciliation");
    if ("problem" in x) return setMsg(x.problem);
    if (!x.res.ok) return setMsg("Could not load the books.");
    setR((await x.res.json()) as Recon);
  }, []);
  useEffect(() => void load(), [load]);
  if (!r) return <p className="muted">{msg ?? "Loading…"}</p>;
  const row = (label: string, cents: number, note?: string) => (
    <div className="sum-row"><span className="k">{label}{note && <span className="muted"> {note}</span>}</span><span className="v">{formatMoney(cents)}</span></div>
  );
  return (
    <div className="tab" style={{ display: "block" }}>
      <div className={`flash ${r.balanced ? "" : "warn"}`}>{r.balanced ? "The books balance." : "The books do NOT balance. Stop and do not correct anything by hand. Send this screen to the developer."}</div>
      {row("Opening balances", r.openingCents, "(imported once)")}
      {row("Other credits added", r.creditsCents, "(top-ups)")}
      {(r.bonusCents ?? 0) !== 0 && row("Top-up bonuses", r.bonusCents ?? 0, "(credit given, not paid for)")}
      {row("Debits", r.debitsCents, "(orders paid with credit)")}
      {row("Reversals", r.reversalsCents, "(refunds)")}
      {r.adjustmentsCents !== 0 && row("Adjustments", r.adjustmentsCents)}
      <div className="sum-row grand"><span className="k">Closing (what members hold now)</span><span className="v">{formatMoney(r.closingCents)}</span></div>
      <p className="muted" style={{ fontSize: 13 }}>{r.wallets} wallets · {r.entries} entries. Opening + credits + debits + reversals = closing. Debits are shown as negative amounts.</p>
      {r.mismatchedWallets.length > 0 && <div className="flash warn">{r.mismatchedWallets.length} wallet(s) do not match their own entries.</div>}
      {r.pointsMismatched !== undefined && <p className="muted" style={{ fontSize: 13 }}>Points and gift cards: {r.pointsMismatched + (r.giftCardsMismatched ?? 0) === 0 ? "every balance matches its own entries." : ""}</p>}
      {(r.pointsMismatched ?? 0) > 0 && <div className="flash warn">{r.pointsMismatched} member(s) have a points balance that does not match its entries. Send this screen to the developer.</div>}
      {(r.giftCardsMismatched ?? 0) > 0 && <div className="flash warn">{r.giftCardsMismatched} gift card(s) do not match their own entries. Send this screen to the developer.</div>}
      <button className="secondary sm" onClick={() => void load()}>Check again</button>
    </div>
  );
}

interface GiftCardRow { code: string; balanceCents: number; active: boolean; createdAt: number }
interface GiftCardList { cards: GiftCardRow[]; outstandingCents: number; withBalance: number; books: { loadedCents: number; redeemedCents: number; refundedCents: number; adjustedCents: number; mismatched: string[] } }
const showCode = (c: string) => c.replace(/(.{4})(?=.)/g, "$1 ");
const GIFT_KIND: Record<string, string> = { load: "Loaded", redeem: "Spent", refund: "Refund returned", adjust: "Adjusted" };

/** Gift cards: every card and what is on it, what the shop owes on them all, and the books that prove it. A card's history opens under it. */
function GiftCards({ canSwitch }: { canSwitch: boolean }) {
  const [list, setList] = useState<GiftCardList | null>(null);
  const [q, setQ] = useState("");
  const [only, setOnly] = useState<"balance" | "all">("balance");
  const [open, setOpen] = useState<string | null>(null);
  const [hist, setHist] = useState<Array<{ id: string; kind: string; amountCents: number; balanceAfter: number; orderId: string | null; tender: string | null; at: number }> | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const load = useCallback(async () => {
    setMsg(null);
    const x = await staffFetch("/api/giftcards");
    if ("problem" in x) return setMsg(x.problem);
    if (!x.res.ok) return setMsg("Could not load the gift cards.");
    setList((await x.res.json()) as GiftCardList);
  }, []);
  useEffect(() => void load(), [load]);
  const show = async (code: string) => {
    if (open === code) { setOpen(null); return; }
    setOpen(code); setHist(null);
    const x = await staffFetch(`/api/giftcards/${encodeURIComponent(code)}`);
    if ("res" in x && x.res.ok) setHist(((await x.res.json()) as { entries: NonNullable<typeof hist> }).entries);
  };
  const toggle = async (c: GiftCardRow) => {
    const x = await staffFetch(`/api/giftcards/${encodeURIComponent(c.code)}`, { method: "PUT", body: { active: !c.active } });
    setMsg("res" in x && x.res.ok ? `${showCode(c.code)} switched ${c.active ? "off" : "on"}.` : "Only a manager can switch a card off or on.");
    void load();
  };
  if (!list) return <p className="muted">{msg ?? "Loading…"}</p>;
  const b = list.books;
  const needle = q.toUpperCase().replace(/[\s-]/g, "");
  const rows = list.cards.filter((c) => (only === "all" || c.balanceCents > 0) && (!needle || c.code.includes(needle)));
  const row = (label: string, cents: number, note?: string) => <div className="sum-row"><span className="k">{label}{note && <span className="muted"> {note}</span>}</span><span className="v">{formatMoney(cents)}</span></div>;
  return (
    <div className="tab" style={{ display: "block" }}>
      {msg && <div className="flash">{msg}</div>}
      <div className={`flash ${b.mismatched.length ? "warn" : ""}`}>{b.mismatched.length ? `${b.mismatched.length} card(s) do not match their own entries. Do not correct anything by hand; send this screen to the developer.` : "The gift card books balance."}</div>
      {row("Loaded onto cards", b.loadedCents)}
      {row("Spent", b.redeemedCents, "(shown negative)")}
      {row("Refunds put back", b.refundedCents)}
      {b.adjustedCents !== 0 && row("Adjustments", b.adjustedCents)}
      <div className="sum-row grand"><span className="k">Owed on gift cards now</span><span className="v">{formatMoney(list.outstandingCents)}</span></div>
      <p className="muted" style={{ fontSize: 13 }}>{list.withBalance} card{list.withBalance === 1 ? "" : "s"} with money on them. Cards are sold and checked on the till: Gift Cards on the action strip.</p>
      <div className="row" style={{ marginTop: 12 }}>
        <input aria-label="Find a card" placeholder="Find a card by its code" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="seg">
          <button className={only === "balance" ? "on" : ""} aria-pressed={only === "balance"} onClick={() => setOnly("balance")}>With a balance</button>
          <button className={only === "all" ? "on" : ""} aria-pressed={only === "all"} onClick={() => setOnly("all")}>All cards</button>
        </div>
      </div>
      {rows.length === 0 && <p className="muted">No cards match.</p>}
      {rows.slice(0, 200).map((c) => (
        <div key={c.code} style={{ borderBottom: "1px solid var(--line)", padding: "8px 0" }}>
          <div className="row" style={{ alignItems: "center" }}>
            <span style={{ flex: 1 }}><b style={{ fontFamily: "ui-monospace, Menlo, monospace" }}>{showCode(c.code)}</b>{!c.active && <span className="muted"> · switched off</span>}<small className="muted" style={{ display: "block" }}>Sold {new Date(c.createdAt).toLocaleDateString("en-SG", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Singapore" })}</small></span>
            <b>{formatMoney(c.balanceCents)}</b>
            <button className="secondary sm" onClick={() => void show(c.code)}>{open === c.code ? "Hide" : "History"}</button>
            {canSwitch && <button className="secondary sm" onClick={() => void toggle(c)}>{c.active ? "Switch off" : "Switch on"}</button>}
          </div>
          {open === c.code && (!hist ? <p className="muted">Loading…</p> : (
            <table className="rep" style={{ width: "100%", marginTop: 6 }}><tbody>
              {hist.map((e) => <tr key={e.id}><td>{new Date(e.at).toLocaleString("en-SG", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Asia/Singapore" })} · {GIFT_KIND[e.kind] ?? e.kind}{e.kind === "load" && e.tender ? ` (${e.tender})` : ""}{e.orderId ? <span className="muted"> · order {e.orderId.slice(0, 8)}</span> : null}</td><td style={{ textAlign: "right" }}>{e.amountCents < 0 ? "−" : "+"}{formatMoney(Math.abs(e.amountCents))}</td><td style={{ textAlign: "right" }}>{formatMoney(e.balanceAfter)}</td></tr>)}
            </tbody></table>
          ))}
        </div>
      ))}
      <button className="secondary sm" onClick={() => void load()}>Refresh</button>
    </div>
  );
}

type HistoryEntry = { kind: string; amountCents: number; balanceAfterCents: number; opening: boolean; orderId: string | null; note: string | null; by: string | null; at: string };

/** Every movement on one member's credit, newest first, with who made it. For checking a balance. */
function CreditHistory({ memberId }: { memberId: string }) {
  const [rows, setRows] = useState<HistoryEntry[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    void (async () => {
      const r = await staffFetch(`/api/members/${memberId}/credit-history`);
      if ("problem" in r) return setErr(r.problem);
      if (!r.res.ok) return setErr("Could not load the history.");
      setRows(((await r.res.json()) as { entries: HistoryEntry[] }).entries);
    })();
  }, [memberId]);
  const what = (e: HistoryEntry) => (e.opening ? "Opening credit" : e.kind === "topup" ? "Top-up" : e.kind === "bonus" ? "Top-up bonus" : e.kind === "spend" ? "Order paid" : e.kind === "refund" ? "Refund" : "Adjusted");
  if (err) return <div className="flash">{err}</div>;
  if (!rows) return <p className="muted">Loading…</p>;
  if (!rows.length) return <p className="muted">No credit movements yet.</p>;
  return (
    <div style={{ marginTop: 8, overflowX: "auto" }}>
      <table style={{ width: "100%", fontSize: 13, borderCollapse: "collapse" }}>
        <thead><tr style={{ textAlign: "left" }}><th>When</th><th>What</th><th style={{ textAlign: "right" }}>Amount</th><th style={{ textAlign: "right" }}>Balance</th><th>By</th></tr></thead>
        <tbody>
          {rows.map((e, i) => (
            <tr key={i} style={{ borderTop: "1px solid #ddd" }}>
              <td>{new Date(e.at).toLocaleString("en-SG", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false })}</td>
              <td>{what(e)}{e.note ? <span className="muted"> · {e.note}</span> : null}</td>
              <td style={{ textAlign: "right", color: e.amountCents < 0 ? "#c0392b" : "#1b7f3b" }}>{e.amountCents < 0 ? "−" : "+"}{formatMoney(Math.abs(e.amountCents))}</td>
              <td style={{ textAlign: "right" }}>{formatMoney(e.balanceAfterCents)}</td>
              <td>{e.by ?? <span className="muted">—</span>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** One switch for all member credit. Frozen: nobody can spend it (the shop and the till both refuse), but balances stay. */
function FreezeCredit() {
  const [frozen, setFrozen] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    void (async () => {
      const r = await staffFetch("/api/credit/freeze");
      if ("res" in r && r.res.ok) setFrozen(((await r.res.json()) as { frozen: boolean }).frozen);
    })();
  }, []);
  if (frozen === null) return null;
  const next = !frozen;
  const apply = async () => {
    setBusy(true);
    setErr(null);
    const r = await staffFetch("/api/credit/freeze", { method: "PUT", body: { frozen: next } });
    setBusy(false);
    setAsking(false);
    if ("problem" in r) return setErr(r.problem);
    if (!r.res.ok) return setErr("Could not change it. Nothing was changed.");
    setFrozen(next);
    window.dispatchEvent(new Event("pos:freeze-changed"));
  };
  return (
    <>
      <div className="flash" style={{ marginBottom: 10, display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", background: frozen ? "#fdecea" : undefined }}>
        <span style={{ flex: 1 }}>{frozen ? <><b>Member credit is frozen.</b> Nobody can place an order or pay with credit. Balances are unchanged.</> : "Member credit is active."}</span>
        <button className={frozen ? "primary sm" : "secondary sm"} disabled={busy} onClick={() => setAsking(true)}>{frozen ? "Unfreeze credit" : "Freeze credit"}</button>
        {err && <span style={{ color: "#c0392b" }}>{err}</span>}
      </div>
      {asking && (
        <div className="rn-back" onClick={() => !busy && setAsking(false)}>
          <div className="rn-modal" role="dialog" aria-modal="true" aria-label={next ? "Freeze member credit" : "Unfreeze member credit"} onClick={(e) => e.stopPropagation()}>
            <h3>{next ? "Freeze member credit?" : "Unfreeze member credit?"}</h3>
            <p className="muted">
              {next
                ? "Nobody will be able to place an order or pay with credit, online or at the till. Balances are not changed, and you can unfreeze it at any time."
                : "Members will be able to spend their credit and place orders again, online and at the till."}
            </p>
            <div className="rn-actions">
              <button className="secondary" disabled={busy} onClick={() => setAsking(false)}>Cancel</button>
              <button className="primary" disabled={busy} autoFocus onClick={() => void apply()}>{busy ? "Working…" : next ? "Freeze credit" : "Unfreeze credit"}</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

/** Limited API access for an AI helper or script. The key is shown once, when it is made. */
function AgentsPanel() {
  const [agents, setAgents] = useState<Array<{ id: string; name: string; scope?: "full" | "menu" | "queue"; createdAt: string; lastUsedAt: string | null; revoked: boolean }> | null>(null);
  const [name, setName] = useState("");
  const [scope, setScope] = useState<"full" | "menu" | "queue">("full");
  const [fresh, setFresh] = useState<{ name: string; key: string } | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const load = async () => {
    const r = await staffFetch("/api/agents");
    if ("res" in r && r.res.ok) setAgents(((await r.res.json()) as { agents: NonNullable<typeof agents> }).agents);
  };
  useEffect(() => { void load(); }, []);
  const make = async () => {
    setMsg(null);
    const r = await staffFetch("/api/agents", { body: { name, scope } });
    if ("problem" in r) return setMsg(r.problem);
    if (!r.res.ok) return setMsg("Could not make it.");
    const j = (await r.res.json()) as { name: string; key: string };
    setFresh({ name: j.name, key: j.key });
    setName("");
    void load();
  };
  const [connect, setConnect] = useState<{ code: string; expiresAt: string } | null>(null);
  const makeCode = async () => {
    setMsg(null);
    const r = await staffFetch("/api/agents/connect-code", { body: {} });
    if ("problem" in r) return setMsg(r.problem);
    if (!r.res.ok) return setMsg("Could not make a code.");
    setConnect((await r.res.json()) as { code: string; expiresAt: string });
  };
  const revoke = async (id: string, n: string) => {
    if (!(await askConfirm({ title: "Stop this agent?", message: `Stop "${n}" from signing in? Its key will no longer work.`, ok: "Stop", cancel: "Keep" }))) return;
    const r = await staffFetch(`/api/agents/${id}`, { method: "DELETE" });
    if ("res" in r && r.res.ok) void load();
  };
  return (
    <>
      <p className="muted">An agent is an AI helper or script with its own key. It can change the menu and prices, read reports and credit, and reprint tickets. It can never add or take credit, freeze credit, or manage staff, devices or printers. Everything it does is recorded under its name.</p>
      {fresh && (
        <div className="flash">
          <b>Key for {fresh.name}</b> — copy it now. It is shown only once.
          <div style={{ wordBreak: "break-all", fontFamily: "monospace", margin: "6px 0" }}>{fresh.key}</div>
          <button className="secondary sm" onClick={() => void navigator.clipboard?.writeText(fresh.key)}>Copy</button>{" "}
          <button className="secondary sm" onClick={() => setFresh(null)}>Done</button>
        </div>
      )}
      <div className="rp-card">
        <h3>Connect Muse</h3>
        <p className="muted">Press the button, then give the code to Muse (for example by sending it in your Muse chat). It works once and expires in 15 minutes. Muse then acts for your shop, and you can stop it below at any time.</p>
        <button className="primary sm" onClick={() => void makeCode()}>Make a connect code</button>
        {connect && (
          <p style={{ margin: "10px 0 0" }}>
            <b style={{ fontSize: 24, letterSpacing: 2, fontFamily: "monospace" }}>{connect.code}</b>{" "}
            <button className="secondary sm" onClick={() => void navigator.clipboard?.writeText(connect.code)}>Copy</button>
            <span className="muted"> · expires {new Date(connect.expiresAt).toLocaleTimeString("en-SG", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Singapore" })}</span>
          </p>
        )}
      </div>
      <p className="muted">Or make a key by hand, for a script or another assistant:</p>
      <div style={{ display: "flex", gap: 8, margin: "10px 0" }}>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Name, for example Muse" maxLength={40} style={{ flex: 1 }} />
        <select aria-label="What this key may do" value={scope} onChange={(e) => setScope(e.target.value === "menu" || e.target.value === "queue" ? e.target.value : "full")}>
          <option value="full">Standard</option>
          <option value="menu">Menu only</option>
          <option value="queue">Queue agent</option>
        </select>
        <button className="primary sm" disabled={!name.trim()} onClick={() => void make()}>Make an agent</button>
      </div>
      <p className="muted" style={{ fontSize: 13, marginTop: 0 }}>{scope === "menu" ? "Menu only: add or change an item (price, sold out, description, name), and read the sales report and the audit log. Nothing else: no credit, no reprints, no other settings." : scope === "queue" ? "Queue agent: for the Telegram assistant. As Menu only, and a change is accepted only for a request the merchant has confirmed with the Confirm button, and only to the item that request names." : "Standard: everything described at the top."}</p>
      {msg && <div className="flash">{msg}</div>}
      {agents?.length === 0 && <p className="muted">No agents yet.</p>}
      {agents?.map((a) => (
        <div className="tab" key={a.id}>
          <div><b>{a.name}</b>{a.scope === "menu" && <span className="muted"> · menu only</span>}{a.scope === "queue" && <span className="muted"> · queue agent</span>}{a.revoked && <span className="muted"> · stopped</span>}<div className="muted" style={{ fontSize: 13 }}>{a.lastUsedAt ? `last used ${new Date(a.lastUsedAt).toLocaleString("en-SG", { timeZone: "Asia/Singapore" })}` : "not used yet"}</div></div>
          {!a.revoked && <div className="tabr"><button className="secondary sm" onClick={() => void revoke(a.id, a.name)}>Stop</button></div>}
        </div>
      ))}
    </>
  );
}
