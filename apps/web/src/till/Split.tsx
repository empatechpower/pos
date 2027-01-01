import { useState } from "react";
import { COURSE_NAMES, checkStanding, formatMoney, newId, paymentKey, paymentLabel, dividedSet, splitBySeat, splitByItem, splitEvenly, splitManually, type CheckPlan, type OrderState } from "@pos/core";
import { ProtoDialog } from "../proto/ProtoDialog";

type Method = "even" | "manual" | "item" | "seat";
export interface SplitLineIn { lineId: string; name: string; qty: number; unitCents: number; seat?: number; /** After promotions. */ netCents?: number }
/** A promotion whose items must stay on one check (sharing a promotion discount across checks is off). */
export interface KeepSet { name: string; lineIds: string[] }

/**
 * Split Bill in the prototype's own markup (proto-reference/index.html: splitDialog, splitEvenAsk, splitManualRender, splitItemRender): four buttons, each
 * with its name and a line saying what it does; tapping one goes straight to its own dialog. Check totals are fixed when the split is made and always
 * add up to the order total.
 */
export function SplitDialog({ totalCents, lines, keep = [], guests, onCreate, onClose, start }: { /** Open straight at one method (the F-Template's Split Options box has already asked). */ start?: "even" | "item"; totalCents: number; lines: SplitLineIn[]; /** Promotion sets that may not be divided across checks. */ keep?: KeepSet[]; /** The order's guest count: the starting number of people for an even split. */ guests?: number; onCreate: (method: Method, plan: CheckPlan[]) => void; onClose: () => void }) {
  const [step, setStep] = useState<"pick" | "even" | "manual" | "item">(start ?? "pick");
  const [n, setN] = useState(String(Math.max(2, guests ?? 2)));
  const [draft, setDraft] = useState<number[]>([]); // manual: the amounts carved out so far
  const [amount, setAmount] = useState("");
  const [assign, setAssign] = useState<Array<Record<string, number>>>([{}]);
  const [sel, setSel] = useState(0);
  const [err, setErr] = useState("");
  const seats = new Set(lines.map((l) => l.seat ?? 1)).size;

  const used = draft.reduce((a, x) => a + x, 0), rem = totalCents - used;
  const taken = (id: string) => assign.reduce((c, a) => c + (a[id] ?? 0), 0);
  // What a check's items come to, after promotions (a line's saving is spread over its units).
  const subtotal = (a: Record<string, number>) => lines.reduce((c, l) => c + (l.qty > 0 ? Math.round(((a[l.lineId] ?? 0) * (l.netCents ?? l.qty * l.unitCents)) / l.qty) : 0), 0);
  const unassigned = lines.some((l) => taken(l.lineId) < l.qty);
  const [note, setNote] = useState("");
  /** The lines that must travel with this one: every promotion set it is part of (sets that share a line travel together). */
  const groupOf = (id: string): { ids: string[]; names: string[] } => {
    const ids = new Set([id]); const names = new Set<string>();
    for (let grew = true; grew; ) { grew = false; for (const k of keep) if (k.lineIds.some((x) => ids.has(x))) { names.add(k.name); for (const x of k.lineIds) if (!ids.has(x)) { ids.add(x); grew = true; } } }
    return { ids: [...ids].filter((x) => lines.some((l) => l.lineId === x)), names: [...names] };
  };
  const move = (id: string, d: number) => {
    const g = groupOf(id);
    setErr("");
    // Sharing is off and this item is in a promotion set: the till keeps the whole set on one check itself, and says why.
    if (g.ids.length > 1 || g.names.length) {
      const all = g.ids.map((x) => lines.find((l) => l.lineId === x)!);
      setAssign((cur) => cur.map((a, i) => { const next = { ...a }; for (const l of all) { if (i === sel && d > 0) next[l.lineId] = l.qty; else delete next[l.lineId]; } return next; }));
      const what = all.map((l) => l.name).join(", ");
      setNote(d > 0 ? `${g.names.join(", ")}: ${what} were put on Check ${sel + 1} together. One promotion discount is not divided across checks, so its items stay on one check.` : `${g.names.join(", ")}: ${what} were taken off Check ${sel + 1} together, because they stay on one check.`);
      return;
    }
    setNote("");
    setAssign((cur) => cur.map((a, i) => (i === sel ? { ...a, [id]: Math.max(0, (a[id] ?? 0) + d) } : a)));
  };
  const go = (to: typeof step) => { setErr(""); setStep(to); };

  /** Why a split was refused: the promotion's items have to stay on one check. */
  const together = (k: KeepSet) => `${k.name}: ${k.lineIds.map((id) => lines.find((l) => l.lineId === id)?.name).filter(Boolean).join(", ")} must stay on one check, because one promotion discount is not divided across checks. Put them on the same check.`;

  /** A method was tapped: By Seat makes the checks at once; the others ask for what they need. */
  function choose(m: Method) {
    setErr("");
    if (m === "seat") { const seatsOf = [...new Set(lines.map((l) => l.seat ?? 1))]; const bad = dividedSet(keep.map((k) => k.lineIds), seatsOf.map((st) => Object.fromEntries(lines.filter((l) => (l.seat ?? 1) === st).map((l) => [l.lineId, l.qty])))); if (bad >= 0) return setErr(together(keep[bad]!)); const p = splitBySeat(lines.map((l) => ({ lineId: l.lineId, qty: l.qty, unitCents: l.unitCents, seat: l.seat, netCents: l.netCents })), totalCents); return p ? onCreate("seat", p) : setErr("Give items to at least two different seats first (open an item and set its seat)."); }
    setStep(m);
  }
  function even() { const p = splitEvenly(totalCents, Math.round(Number(n))); return p ? onCreate("even", p) : setErr("Enter a number of people from 2 to 20."); }
  function addManual() {
    const v = Math.round(Number(amount || 0) * 100);
    if (!(v > 0) || v >= rem) return setErr(`Enter an amount above ${formatMoney(0)} and below the remaining ${formatMoney(rem)}.`);
    setDraft((d) => [...d, v]); setAmount(""); setErr("");
  }
  function manual() { const p = splitManually(totalCents, draft); return p ? onCreate("manual", p) : setErr("Those amounts do not leave anything for the last check."); }
  function items() { const bad = dividedSet(keep.map((k) => k.lineIds), assign); if (bad >= 0) return setErr(together(keep[bad]!)); const p = splitByItem(lines.map((l) => ({ lineId: l.lineId, qty: l.qty, unitCents: l.unitCents, netCents: l.netCents })), assign, totalCents); return p ? onCreate("item", p) : setErr("Every check needs at least one item, and there must be at least two checks."); }

  return (
    <div className="proto protohead">
      {step === "pick" && (
        <ProtoDialog title="Split Bill" onClose={onClose}>
          <p className="muted">Split this bill into separate checks. Each check is paid on its own; the order closes when every check is paid in full.</p>
          <div className="splitmethods">
            {([["even", "Split Evenly", "Divide the total equally between people"], ["manual", "Split Manually", "Key in an amount for each check"], ["item", "Split By Item", "Choose which items go on each check"], ["seat", "Split By Seat Number", "One check per seat"]] as Array<[Method, string, string]>).map(([m, l, d]) => (
              <button key={m} onClick={() => choose(m)} title={m === "seat" && seats < 2 ? "Needs items at two or more seats" : undefined}><strong>{l}</strong><span>{d}</span></button>
            ))}
          </div>
          {err && <div className="error" role="alert">{err}</div>}
          <div className="actions"><button onClick={onClose}>Cancel</button></div>
        </ProtoDialog>
      )}
      {step === "even" && (
        <ProtoDialog title="Split Evenly" onClose={onClose}>
          <label className="field">Enter Number of People<input type="number" min={2} max={20} value={n} aria-label="Number of people" onChange={(e) => setN(e.target.value)} /></label>
          {err && <div className="error" role="alert">{err}</div>}
          <div className="actions"><button onClick={() => go("pick")}>Back</button><button className="primary" onClick={even}>Split</button></div>
        </ProtoDialog>
      )}
      {step === "manual" && (
        <ProtoDialog title="Split Manually" onClose={onClose}>
          <p className="muted">Key an amount to carve out a check. What is left becomes the last check.</p>
          {draft.map((a, i) => <div className="row" key={i}><span>Check {i + 1}</span><span>{formatMoney(a)}</span></div>)}
          <div className="row"><span>Remaining</span><strong>{formatMoney(rem)}</strong></div>
          <label className="field">Amount for Check {draft.length + 1} $<input type="number" step="0.01" min={0} value={amount} aria-label="Check amount" onChange={(e) => setAmount(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") addManual(); }} /></label>
          <div className="error" role="alert">{err}</div>
          <div className="actions"><button onClick={() => go("pick")}>Back</button><button onClick={addManual}>Add check</button><button className="primary" disabled={!(draft.length && rem > 0)} onClick={manual}>Done</button></div>
        </ProtoDialog>
      )}
      {step === "item" && (
        <ProtoDialog title="Split By Item" extra="splitdialog" onClose={onClose}>
          <p className="muted">Tap a check, then move items onto it with + and −. Every item must be on a check before you finish.</p>
          <div className="checktabs">
            {assign.map((a, i) => <button key={i} className={i === sel ? "selected" : ""} onClick={() => setSel(i)}>Check {i + 1} · {formatMoney(subtotal(a))}</button>)}
            <button disabled={assign.length >= 8} onClick={() => { setAssign((c) => [...c, {}]); setSel(assign.length); }}>+ New Check</button>
          </div>
          {lines.map((l) => {
            const mine = assign[sel]?.[l.lineId] ?? 0, left = l.qty - taken(l.lineId);
            return (
              <div className="row splitline" key={l.lineId}>
                <span>{l.name} × {l.qty}<br /><small>{left > 0 ? `${left} not on a check yet` : "Fully assigned"} · On Check {sel + 1}: {mine}</small></span>
                <span className="qtycontrols"><button aria-label={`Fewer ${l.name}`} disabled={!mine} onClick={() => move(l.lineId, -1)}>−</button><button aria-label={`More ${l.name}`} disabled={left <= 0 && !(keep.some((k) => k.lineIds.includes(l.lineId)) && mine < l.qty)} onClick={() => move(l.lineId, 1)}>+</button></span>
              </div>
            );
          })}
          {note && <p className="muted" role="status">{note}</p>}
          {err && <div className="error" role="alert">{err}</div>}
          <div className="actions"><button onClick={onClose}>Cancel</button><button className="primary" disabled={unassigned} onClick={items}>Done</button></div>
        </ProtoDialog>
      )}
    </div>
  );
}

const METHOD_NAME: Record<string, string> = { even: "Split Evenly", manual: "Split Manually", item: "Split By Item", seat: "Split By Seat Number" };

/**
 * The checks board, in the prototype's own markup (proto-reference/index.html: splitBoardHTML, checkCardHTML). It is its own full-screen view (Q43):
 * the board actions across the top, one card for each check with what it carries, what has been paid and what is due, Print Check / Pay Check
 * on each, and a tile for another check.
 */
export function ChecksBoard(p: {
  order: OrderState; canAdd: boolean;
  onPay: (checkId: string) => void; onPrint: (checkId?: string) => void; onRefund: () => void; onClear: () => void; onAdd: () => void; onClose: () => void; onHold: () => void;
}) {
  const split = p.order.split;
  if (!split) return null;
  const anyPaid = p.order.payments.some((x) => x.checkId && x.confirmed);
  const lineBy = new Map(p.order.lines.map((l) => [l.lineId, l]));
  const paidAll = split.checks.reduce((n, c) => n + (checkStanding(p.order, c.id)?.paidCents ?? 0), 0);
  const due = split.checks.reduce((n, c) => n + (checkStanding(p.order, c.id)?.dueCents ?? 0), 0);
  const no = p.order.queueNumber ?? "";
  return (
    <div className="proto protohead checksview">
      <main className="checks-main" aria-label="Checks">
        <div className="checks-top">
          <div>
            <h2>Split Bill · {p.order.spot ? `${p.order.spot} · ` : ""}Order {no}</h2>
            <p className="muted">{METHOD_NAME[split.method] ?? split.method} · {split.checks.length} checks · {formatMoney(due)} still due</p>
          </div>
          <div className="checks-actions">
            <button onClick={() => p.onPrint()}>Print All Checks</button>
            <button onClick={p.onRefund} disabled={!anyPaid}>Return or Void</button>
            <button onClick={p.onClear}>Clear Split Bills</button>
            <button className="primary" onClick={p.onClose}>Order Screen</button>
          </div>
        </div>
        <div className="checkgrid big">
          {split.checks.map((c) => {
            const st = checkStanding(p.order, c.id)!;
            const paid = st.dueCents <= 0;
            return (
              <div key={c.id} className={`checkcard ${paid ? "paid" : ""}`}>
                <div className="row"><strong>Check #{no} - {c.no}{c.seat ? ` · Seat ${c.seat}` : ""}</strong><span>{paid ? "PAID" : `${formatMoney(st.dueCents)} due`}</span></div>
                {c.shares
                  ? c.shares.map((sh) => { const l = lineBy.get(sh.lineId); return l ? <div className="checkline" key={sh.lineId}><span>{l.name} × {sh.qty}{l.course ? ` · ${COURSE_NAMES[l.course] ?? ""}` : ""}</span><span>{formatMoney(l.unitCents * sh.qty)}</span></div> : null; })
                  : <div className="checkline"><span>Share of the bill</span><span></span></div>}
                {p.order.payments.filter((x) => x.checkId === c.id && x.confirmed).map((x) => <div className="checkline paidline" key={x.paymentId}><span>Paid · {paymentLabel(paymentKey(x))}</span><span>{formatMoney(x.amountCents)}</span></div>)}
                {st.roundingCents !== 0 && <div className="checkline"><span>Rounding</span><span>{st.roundingCents < 0 ? "−" : ""}{formatMoney(Math.abs(st.roundingCents))}</span></div>}
                <div className="row checktotal"><span>TOTAL</span><strong>{formatMoney(st.totalCents)}</strong></div>
                <div className="checkactions"><button onClick={() => p.onPrint(c.id)}>Print Check</button><button className="primary" disabled={paid} onClick={() => p.onPay(c.id)}>Pay Check</button></div>
              </div>
            );
          })}
          <button className="addchecktile" disabled={!p.canAdd} onClick={p.onAdd}><span className="addplus">+</span><strong>Add New Check</strong><span>{p.canAdd ? "Split this bill further" : "Payments have started — refund them to change the checks"}</span></button>
        </div>
        <div className="checks-foot">
          <span className="muted">{anyPaid ? `${formatMoney(paidAll)} paid so far · ` : ""}{formatMoney(due)} still due</span>
          <span className="checks-actions"><button onClick={p.onHold}>Hold Order</button><button onClick={p.onClose}>Close</button></span>
        </div>
      </main>
    </div>
  );
}
export { newId };
