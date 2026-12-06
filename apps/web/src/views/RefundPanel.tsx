import { useState } from "react";
import { formatMoney, newId, plainText, replacementSaleBodies, returnSimulationDoc, simulateReturn, simulationCode, type BusinessConfig, type Catalog, type OrderEventBody, type OrderState, type ReturnSimulation } from "@pos/core";
import { record } from "../db";
import { hasPerm, staffFetch, useStaff } from "../auth";
import { isTraining } from "../training";
import { logView } from "../orderViews";

const METHOD: Record<string, string> = { cash: "Cash", credit: "Member credit", card: "Card", paynow: "PayNow" };
const REASONS = ["Wrong item", "Customer changed their mind", "Food or drink quality", "Cashier mistake", "Customer left", "Other"];
const ERRORS: Record<string, string> = {
  manager_approval_needed: "A manager has to approve this. Enter their code and PIN.",
  approval_refused: "That manager code or PIN is not right.",
  approver_locked: "That manager is locked out for a few minutes after too many wrong PINs.",
  approver_cannot_approve: "That person is not a manager.",
  payment_not_found: "The server does not have this payment yet. Wait a few seconds for it to sync, then try again.",
  reason_required: "Say why (at least a few letters).",
  amount_not_allowed: "That is more than is left to refund on this payment.",
  already_voided: "This order has already been voided.",
  card_payments_are_refunded_in_full_only: "A card payment can only be refunded in full.",
  payment_provider_refused_the_refund: "The card provider refused the refund. Try again, or refund it in their console.",
  credit_could_not_be_returned: "The member's credit could not be returned.",
  gift_card_could_not_be_returned: "The amount could not be put back on the gift card. Check the connection and try again.",
  order_not_found: "The server does not have that order yet. Wait for it to sync, then try again.",
  outside_your_scope: "That order belongs to another outlet.",
  signature_required: "The customer has to sign the printed simulation first.",
  simulation_changed: "Prices or promotions have changed since the simulation. The new figures are shown: print it again for the customer to sign.",
  nothing_returned: "Choose the items being returned.",
  bad_quantity: "That is more than was bought.",
  order_on_tab: "This order is on a tab. Refund it from the tab.",
  not_paid: "Nothing has been paid on this order yet. Take the items off the order instead.",
  no_printer_for_this: "No printer is set up for this outlet.",
};

/**
 * Giving money back on an order: refund part or all of one payment, or void the whole order. A reason is always asked for, and a manager always
 * approves: a signed-in manager does it themselves, a cashier types a manager's code and PIN. Every refund records who approved and why.
 */
export function RefundPanel({ order: o, onDone, startOpen, config }: { order: OrderState; onDone?: () => void; /** The shop's rules: needed to work a return out on the device in training mode. */ config?: BusinessConfig; /** Show the form at once (the till's Refund Payments dialog), not behind a "Refund or void" button. */ startOpen?: boolean }) {
  const staff = useStaff();
  const [open, setOpen] = useState(!!startOpen);
  const [voidAsk, setVoidAsk] = useState(false);
  const [pay, setPay] = useState("");
  const [amt, setAmt] = useState("");
  const [why, setWhy] = useState(REASONS[0]!);
  const [other, setOther] = useState("");
  const [code, setCode] = useState("");
  const [pin, setPin] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  // Returning items (handbook section 7): how many of each line come back, the simulation worked out by the server, and the signature.
  const [back, setBack] = useState<Record<string, number>>({});
  const [sim, setSim] = useState<{ simulation: { fingerprint: string; refundDueCents: number; topUpCents: number; newTotalCents: number }; code: string; text: string[] } | null>(null);
  const [signed, setSigned] = useState(false);
  /** Training mode: a return is worked out and carried out on this device only, in the practice store. Nothing reaches the server, no money moves, nothing prints. */
  const practice = isTraining();
  const [practiceSim, setPracticeSim] = useState<ReturnSimulation | null>(null);
  if (!staff || (practice && !config)) return null;
  const needsManager = !hasPerm(staff, "order.refund");
  const paid = o.payments.filter((p) => p.confirmed && p.amountCents > 0).map((p) => ({ ...p, left: p.amountCents - (o.refunds ?? []).filter((r) => r.paymentId === p.paymentId).reduce((n, r) => n + r.amountCents, 0) }));
  const refundable = paid.filter((p) => p.left > 0);
  const chosen = refundable.find((p) => p.paymentId === pay) ?? refundable[0];
  const reason = why === "Other" ? other.trim() : why;
  const approval = needsManager ? { approverCode: code.trim(), approverPin: pin } : {};
  const ready = reason.length >= 3 && (!needsManager || (code.trim() && pin));

  const returns = Object.entries(back).filter(([, q]) => q > 0).map(([lineId, qty]) => ({ lineId, qty }));
  const setQty = (lineId: string, qty: number) => { setBack((b) => ({ ...b, [lineId]: qty })); setSim(null); setSigned(false); };
  /** Step 1: the simulation. Nothing is voided, refunded or charged. `print` sends the slip the customer signs to the receipt printer. */
  async function simulate(print: boolean) {
    setBusy(true); setMsg("");
    if (practice) {
      const catalog = (await fetch("/api/catalog").then((x) => (x.ok ? x.json() : null)).catch(() => null)) as Catalog | null;
      setBusy(false);
      if (!catalog) return setMsg("The menu could not be read. Check the connection and try again.");
      const r = simulateReturn(o, returns, catalog, config!, { outletId: config!.outletName, at: Date.now() });
      if (!r.ok) return setMsg(ERRORS[r.error] ?? "Could not work that out. Try again.");
      const code = simulationCode(r.sim.fingerprint);
      setPracticeSim(r.sim);
      setSim({ simulation: r.sim, code, text: plainText(returnSimulationDoc(r.sim, { merchantName: config!.name, outletName: config!.outletName, now: Date.now(), billNo: o.queueNumber }), 42) });
      setSigned(false);
      if (print) setMsg("Nothing prints in training mode. In real use this slip prints for the customer to read and sign.");
      return;
    }
    const r = await staffFetch(`/api/orders/${o.orderId}/return/simulate`, { method: "POST", body: { returns, print } });
    setBusy(false);
    if (!("res" in r)) return setMsg(r.problem);
    const j = (await r.res.json().catch(() => ({}))) as NonNullable<typeof sim> & { error?: string; queued?: number };
    if (!r.res.ok) return setMsg(ERRORS[j.error ?? ""] ?? "Could not work that out. Try again.");
    setSim(j); setSigned(false);
    if (print) setMsg(j.queued ? "The simulation is printing. Ask the customer to read and sign it." : "No printer took it. Show the customer the simulation on screen, or set up a receipt printer.");
  }
  /** Step 2, only after the signature: void the old bill, commit the new sale, settle the difference. */
  async function execute() {
    if (!sim) return;
    setBusy(true); setMsg("");
    if (practice) {
      // The same gates as the real thing: the signature, a reason, and a manager (their code and PIN are checked, as for a discount).
      let approver = { id: staff!.code, name: staff!.name };
      if (needsManager) {
        const a = await staffFetch("/api/approvals", { method: "POST", body: { approverCode: code.trim(), approverPin: pin, permission: "order.refund", purpose: "Practice return (training mode)" } });
        if (!("res" in a)) { setBusy(false); return setMsg(a.problem); }
        const aj = (await a.res.json().catch(() => ({}))) as { error?: string; approver?: { id: string; name: string } };
        if (!a.res.ok || !aj.approver) { setBusy(false); return setMsg(ERRORS[aj.error ?? ""] ?? "A manager has to approve this."); }
        approver = aj.approver;
      }
      const s = practiceSim!;
      const key = newId();
      const newOrderId = s.kept.length ? newId() : undefined;
      // Practice money is all "by hand": what the new sale needs is carried onto it, the rest is handed back.
      let room = s.newTotalCents;
      const carry: Array<{ paymentId: string; method: string; tender?: string; tenderName?: string; cents: number }> = [];
      const handBack: Array<{ method: string; amountCents: number }> = [];
      for (const p of o.payments.filter((x) => x.confirmed && x.amountCents > 0)) {
        const left = p.amountCents - (o.refunds ?? []).filter((r) => r.paymentId === p.paymentId).reduce((n, r) => n + r.amountCents, 0);
        if (left <= 0) continue;
        const kept = Math.min(left, room);
        room -= kept;
        if (kept > 0) carry.push({ paymentId: p.paymentId, method: p.method, ...(p.tender ? { tender: p.tender } : {}), ...(p.tenderName ? { tenderName: p.tenderName } : {}), cents: kept });
        if (left - kept > 0) handBack.push({ method: p.method, amountCents: left - kept });
        await record(o.orderId, { type: "RefundRecorded", refundId: `${key}-${p.paymentId}`.replace(/[^A-Za-z0-9-]/g, "").slice(0, 64), paymentId: p.paymentId, method: p.method, amountCents: left, reason, approvedBy: approver.id, approvedByName: approver.name, voided: true } as unknown as OrderEventBody);
      }
      await record(o.orderId, { type: "OrderVoided", reason, approvedBy: approver.id, approvedByName: approver.name, simulation: sim.code, ...(newOrderId ? { replacedBy: newOrderId } : {}) } as unknown as OrderEventBody);
      if (newOrderId) for (const body of replacementSaleBodies(o, s, { key, gstOn: config!.pricing.gstOn, serviceRate: config!.pricing.serviceRate, carry })) await record(newOrderId, body as unknown as OrderEventBody);
      setBusy(false); setPin("");
      const due = Math.max(0, s.newTotalCents - carry.reduce((n, c) => n + c.cents, 0));
      const by = handBack.map((m) => `${formatMoney(m.amountCents)} ${METHOD[m.method]?.toLowerCase() ?? m.method}`).join(" and ");
      setMsg(`Practice return done (${sim.code}). The old bill is voided${newOrderId ? " and a new bill was made for the items kept" : ""}.${by ? ` In real use you would give back ${by} by hand.` : ""}${due ? ` The customer would top up ${formatMoney(due)} on the new bill.` : ""} Nothing was recorded in the real system.`);
      setOpen(false); setSim(null); setPracticeSim(null); setBack({});
      onDone?.();
      return;
    }
    const r = await staffFetch(`/api/orders/${o.orderId}/return`, { method: "POST", body: { returns, fingerprint: sim.simulation.fingerprint, signed, reason, ...approval, returnId: newId() } });
    setBusy(false);
    if (!("res" in r)) return setMsg(r.problem);
    const j = (await r.res.json().catch(() => ({}))) as { error?: string; simulation?: NonNullable<typeof sim>["simulation"]; code?: string; handBack?: Array<{ method: string; amountCents: number }>; balanceDueCents?: number; newOrderId?: string | null };
    if (r.res.status === 409 && j.error === "simulation_changed") { setSim(null); setSigned(false); void simulate(false); return setMsg(ERRORS.simulation_changed!); }
    if (!r.res.ok) return setMsg(ERRORS[j.error ?? ""] ?? "Could not do that. Try again.");
    setPin("");
    const by = (j.handBack ?? []).map((m) => `${formatMoney(m.amountCents)} ${METHOD[m.method]?.toLowerCase() ?? m.method}`).join(" and ");
    setMsg(`Return done (${j.code}). The old bill is voided${j.newOrderId ? " and a new bill was made for the items kept" : ""}.${by ? ` Give back ${by} by hand.` : ""}${j.balanceDueCents ? ` The customer tops up ${formatMoney(j.balanceDueCents)}: open the new bill in Orders and take the payment.` : ""}`);
    setOpen(false); setSim(null); setBack({});
    onDone?.();
  }

  async function send(path: "refund" | "void") {
    setBusy(true); setMsg("");
    const body = path === "refund" ? { paymentId: chosen!.paymentId, amountCents: Math.round(Number(amt || chosen!.left / 100) * 100), reason, ...approval, refundId: newId() } : { reason, ...approval, voidId: newId() };
    const r = await staffFetch(`/api/orders/${o.orderId}/${path}`, { method: "POST", body });
    setBusy(false);
    if (!("res" in r)) return setMsg(r.problem);
    const j = (await r.res.json().catch(() => ({}))) as { error?: string; manual?: boolean | Array<{ method: string; amountCents: number }>; amountCents?: number; method?: string; tender?: string };
    if (!r.res.ok) return setMsg(ERRORS[j.error ?? ""] ?? "Could not do that. Try again.");
    setPin("");
    const by = Array.isArray(j.manual) ? j.manual.map((m) => `${formatMoney(m.amountCents)} ${METHOD[m.method]?.toLowerCase() ?? m.method}`).join(" and ") : j.manual ? `${formatMoney(j.amountCents ?? 0)} ${METHOD[j.method ?? ""]?.toLowerCase() ?? j.method}` : "";
    const toCard = !Array.isArray(j.manual) && !j.manual && j.tender === "giftcard" ? ` ${formatMoney(j.amountCents ?? 0)} went back onto the gift card.` : "";
    setMsg(path === "void" ? `Order voided.${by ? ` Give back ${by} by hand.` : ""}` : `Refunded.${by ? ` Give back ${by} by hand.` : toCard}`);
    setOpen(false);
    onDone?.();
  }

  if (o.voided) return <div className="od-card"><b>Voided</b><div className="muted">{o.voided.reason} · approved by {o.voided.approvedByName}</div>{msg && <div className="flash" role="status">{msg}</div>}</div>;
  return (
    <div className="od-card">
      {(o.refunds ?? []).map((r) => <div className="od-row" key={r.refundId}><span>Refunded {METHOD[r.method] ?? r.method} · {r.reason} · {r.approvedByName}</span><span>-{formatMoney(r.amountCents)}</span></div>)}
      {msg && <div className="flash" role="status">{msg}</div>}
      {!open ? <button className="secondary sm" onClick={() => { setOpen(true); setMsg(""); logView(o.orderId, "Refund panel"); }}>Refund or void…</button> : (
        <div className="editor">
          <b>Return items</b>
          <div className="muted">The old bill is voided and the items kept are rung up again at today's prices and promotions. The customer signs the printed simulation before anything changes.</div>
          {o.lines.filter((l) => l.qty > 0 && !l.promoGift).map((l) => (
            <div className="od-row" key={l.lineId}>
              <span>{l.name} <span className="muted">(bought {l.qty})</span></span>
              <span><button className="secondary sm" aria-label={`Return one less ${l.name}`} disabled={!(back[l.lineId] ?? 0)} onClick={() => setQty(l.lineId, (back[l.lineId] ?? 0) - 1)}>−</button> returning {back[l.lineId] ?? 0} <button className="secondary sm" aria-label={`Return one more ${l.name}`} disabled={(back[l.lineId] ?? 0) >= l.qty} onClick={() => setQty(l.lineId, (back[l.lineId] ?? 0) + 1)}>+</button></span>
            </div>
          ))}
          {returns.length > 0 && !sim && <div className="row"><button className="primary sm" disabled={busy} onClick={() => void simulate(false)}>Work out the return</button></div>}
          {sim && (
            <div>
              <pre style={{ background: "#fff", border: "1px dashed #999", padding: 10, fontSize: 12, lineHeight: 1.35, overflowX: "auto", maxWidth: 420 }}>{sim.text.join("\n")}</pre>
              <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                <button className="secondary sm" disabled={busy} onClick={() => void simulate(true)}>Print for the customer to sign</button>
              </div>
              <label className="inline" style={{ marginTop: 8 }}><input type="checkbox" checked={signed} onChange={(e) => setSigned(e.target.checked)} /> The customer has signed the printed simulation ({sim.code})</label>
              <div className="muted">Without the signature nothing is done and the original bill stands. Fill in why{needsManager ? " and the manager's code and PIN" : ""} below, then press Do the return.</div>
              <div className="row"><button className="primary sm" disabled={!signed || !ready || busy} onClick={() => void execute()}>Do the return: {sim.simulation.topUpCents > 0 ? `customer tops up ${formatMoney(sim.simulation.topUpCents)}` : `refund ${formatMoney(sim.simulation.refundDueCents)}`}</button></div>
            </div>
          )}
          <hr style={{ margin: "12px 0" }} />
          <b>{practice ? "Why, and who approves" : "Refund an amount, or void the whole order"}</b>
          {practice && <div className="muted">Training mode: only Return items can be practised. A plain refund or void is not offered here.</div>}
          {!practice && refundable.length > 0 && (
            <div className="row">
              <label className="field">Refund from<select value={chosen?.paymentId ?? ""} onChange={(e) => { setPay(e.target.value); setAmt(""); }}>{refundable.map((p) => <option key={p.paymentId} value={p.paymentId}>{METHOD[p.method] ?? p.method} · {formatMoney(p.left)} left</option>)}</select></label>
              <label className="field">Amount (S$)<input inputMode="decimal" value={amt} placeholder={chosen ? (chosen.left / 100).toFixed(2) : ""} onChange={(e) => setAmt(e.target.value.replace(/[^\d.]/g, ""))} /></label>
            </div>
          )}
          <div className="row">
            <label className="field">Why<select value={why} onChange={(e) => setWhy(e.target.value)}>{REASONS.map((r) => <option key={r}>{r}</option>)}</select></label>
            {why === "Other" && <label className="field">Say why<input maxLength={200} value={other} onChange={(e) => setOther(e.target.value)} /></label>}
          </div>
          {needsManager && (
            <div className="row">
              <label className="field">Manager code<input autoComplete="off" value={code} onChange={(e) => setCode(e.target.value)} /></label>
              <label className="field">Manager PIN<input type="password" inputMode="numeric" autoComplete="off" value={pin} onChange={(e) => setPin(e.target.value)} /></label>
            </div>
          )}
          <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
            {!practice && chosen && <button className="primary sm" disabled={!ready || busy} onClick={() => void send("refund")}>Refund {formatMoney(Math.round(Number(amt || chosen.left / 100) * 100))}</button>}
            {!practice && !voidAsk && <button className="secondary sm" disabled={!ready || busy} onClick={() => setVoidAsk(true)}>Void whole order</button>}
            {!voidAsk && <button className="secondary sm" onClick={() => setOpen(false)}>Cancel</button>}
          </div>
          {voidAsk && (
            <div className="flash warn" role="alertdialog" aria-label="Void this order?">
              Void this whole order and give back everything paid? This cannot be undone.
              <div className="row" style={{ gap: 8, marginTop: 8, justifyContent: "center" }}>
                <button className="secondary sm" onClick={() => setVoidAsk(false)}>Keep order</button>
                <button className="primary sm" disabled={!ready || busy} onClick={() => { setVoidAsk(false); void send("void"); }}>Void order</button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
