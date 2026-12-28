import { useState } from "react";
import { askConfirm } from "../proto/confirm";
import { awaitingOnlinePayment, formatMoney, newId, lineChoiceLines, hasPack, packNotes, orderTotals, confirmedPaid, type BusinessConfig } from "@pos/core";
import { staffFetch, useStaff } from "../auth";
import { record, deviceId } from "../db";
import { useOrders } from "../hooks";
import { creditKey, spend } from "../wallet";
import { PrintBadge, usePrintStatus } from "./PrintBadge";
import { PendingSignIns } from "./PendingSignIns";
import { OrderDetails } from "./OrderDetails";

const timeOf = (ms: number) => new Date(ms).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Singapore" });

/** Orders customers placed themselves. Accept (or turn down) before the kitchen sees them; settle at the counter. */
export function Online({ config, online }: { config: BusinessConfig; online: boolean }) {
  const staff = useStaff();
  const orders = useOrders().filter((o) => o.source === "online");
  const [msg, setMsg] = useState<string | null>(null);
  const [credit, setCredit] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [detail, setDetail] = useState<string | null>(null);

  // On a payment page and not paid yet: shown apart, so nobody takes it for a new order. It moves to New by itself once paid, and is cancelled if it never is.
  const paying = orders.filter((o) => awaitingOnlinePayment(o, config)).sort((a, b) => a.openedAt - b.openedAt), held = new Set(paying.map((o) => o.orderId));
  const fresh = orders.filter((o) => !held.has(o.orderId) && !o.acceptedAt && o.stage !== "cancelled").sort((a, b) => a.openedAt - b.openedAt);
  // Newest first: the order that just came in is the one staff look for.
  const active = orders.filter((o) => !held.has(o.orderId) && o.acceptedAt && o.stage !== "completed" && o.stage !== "cancelled").sort((a, b) => b.openedAt - a.openedAt);

  const printState = usePrintStatus([...fresh, ...active].map((o) => o.orderId), !!staff);

  /** Ask for the kitchen ticket again (the printer may be back, or the first one never came out). */
  async function reprint(orderId: string) {
    const r = await staffFetch("/api/print/reprint", { body: { orderId, docType: "kitchen" } });
    if ("problem" in r) return setMsg(r.problem);
    if (r.res.ok) return setMsg("Kitchen ticket sent again.");
    const code = ((await r.res.json().catch(() => ({}))) as { error?: string }).error;
    setMsg(code === "no_printer_for_this" ? "No kitchen printer is set up for that order. Add one under Printers." : "Could not send that ticket. Try again.");
  }

  async function reject(id: string, q?: string) {
    if (!(await askConfirm({ title: "Turn down this order?", message: `Turn down order ${q ?? ""}? The customer will see it as cancelled.`, ok: "Turn down", cancel: "Keep order" }))) return;
    await record(id, { type: "StageSet", stage: "cancelled" });
  }

  /** The member whose credit pays: the order's own member, or whoever the staff member finds by phone or email. */
  async function findMember(memberId: string | undefined, typed: string): Promise<{ id: string; name: string | null } | string> {
    if (memberId) return { id: memberId, name: null };
    if (!typed) return "Enter the member's phone number or email first.";
    const r = await staffFetch(`/api/members?q=${encodeURIComponent(typed)}`);
    if ("problem" in r) return r.problem;
    const j = (await r.res.json().catch(() => ({ members: [] }))) as { members: Array<{ id: string; name: string | null; email: string | null; phone: string | null }> };
    if (j.members.length === 0) return `No member found for "${typed}". Add them under Manager > Members first.`;
    if (j.members.length > 1) return `More than one member matches "${typed}". Type their full phone number or email.`;
    return { id: j.members[0]!.id, name: j.members[0]!.name };
  }

  async function payCredit(id: string, typed: string, cents: number, memberId?: string) {
    if (busy) return;
    setBusy(id);
    const who = await findMember(memberId, typed);
    if (typeof who === "string") { setBusy(null); return setMsg(who); }
    const customer = who.id;
    const paymentId = newId();
    const r = await spend(customer, cents, creditKey(id, orders.find((o) => o.orderId === id)?.payments.length ?? 0), id, deviceId());
    setBusy(null);
    if (r.ok) {
      await record(id, { type: "PaymentRecorded", paymentId, method: "credit", amountCents: cents, confirmed: true });
      setMsg(`Paid with credit. Balance ${formatMoney(r.balanceCents)}.`);
    } else if (r.reason === "already_taken" && r.sameMember && r.takenCents <= cents) {
      await record(id, { type: "PaymentRecorded", paymentId, method: "credit", amountCents: r.takenCents, confirmed: true });
      setMsg(`${formatMoney(r.takenCents)} of credit had already been taken for this order, so it was not taken again.`);
    } else if (r.reason === "already_taken") setMsg(r.sameMember ? `${formatMoney(r.takenCents)} of credit was already taken for this order, more than is owed. Call a manager.` : `${formatMoney(r.takenCents)} was already taken from another member's credit for this order. Use that member to finish it.`);
    else if (r.reason === "insufficient_funds") setMsg(`Not enough credit: ${formatMoney(r.balanceCents)} available, ${formatMoney(cents)} needed.`);
    else if (r.reason === "signin_required") setMsg("Sign in as staff to take credit.");
    else if (r.reason === "credit_frozen") setMsg("Member credit is frozen, so it can't be spent. Take cash instead.");
    else setMsg("No answer about the credit. Press the same button again: it will not be taken twice.");
  }

  // A plain function (not a component) so the input inside keeps focus while typing.
  const row = (o: (typeof orders)[number], isNew: boolean) => {
    const t = orderTotals(o, config).total;
    const owing = t - confirmedPaid(o);
    return (
      <div key={o.orderId}>
      <div className="tab online">
        <div>
          <b>{o.queueNumber ?? `#${o.orderId.slice(0, 6).toUpperCase()}`}</b> <span className="muted">· {o.channelName}{o.spot ? ` · ${o.spot}` : ""} · {timeOf(o.openedAt)} · {formatMoney(t)}</span>
          <div>{o.customerName ?? "No name"}{o.customerPhone ? ` · ${o.customerPhone}` : ""}</div>
          <PrintBadge s={printState[o.orderId]} onReprint={() => void reprint(o.orderId)} />
          <div className="muted">{o.lines.filter((l) => l.qty > 0).map((l) => `${l.qty} × ${l.name}${l.options?.length || l.build ? ` (${lineChoiceLines(l).join(", ")})` : ""}${hasPack(l) ? ` [${packNotes(l).join(" · ")}]` : ""}`).join(", ")}</div>
        </div>
        <div className="tabr">
          {isNew ? (
            <>
              <button className="primary sm" onClick={() => void record(o.orderId, { type: "OrderAccepted" })}>Accept</button>
              <button className="secondary sm" onClick={() => void reject(o.orderId, o.queueNumber)}>Turn down</button>
            </>
          ) : owing > 0 ? (
            <>
              <button className="primary sm" onClick={() => void record(o.orderId, { type: "PaymentRecorded", paymentId: newId(), method: "cash", amountCents: owing, confirmed: true })}>Cash {formatMoney(owing)}</button>
              {!o.memberId && <input className="credit-id" aria-label="Member phone or email" placeholder="member phone or email" value={credit[o.orderId] ?? (o.customerPhone?.replace(/\s|-/g, "") ?? "")} onChange={(e) => setCredit({ ...credit, [o.orderId]: e.target.value.trim() })} />}
              <button className="secondary sm" disabled={!staff || !online || busy === o.orderId} title={!staff ? "Staff sign-in required" : !online ? "Credit needs a connection" : ""} onClick={() => void payCredit(o.orderId, credit[o.orderId] ?? o.customerPhone?.replace(/\s|-/g, "") ?? "", owing, o.memberId)}>Pay with member credit</button>
            </>
          ) : (
            <span className="muted">Paid</span>
          )}
          {!isNew && o.stage !== "ready" && o.stage !== "completed" && <button className="secondary sm" title="Tell the customer it is ready to serve" onClick={() => void record(o.orderId, { type: "StageSet", stage: "ready" })}>Ready to serve</button>}
          {!isNew && o.stage === "ready" && <button className="secondary sm" title="Served or collected: take it off this list" onClick={() => void record(o.orderId, { type: "StageSet", stage: "completed" })}>Done</button>}
          <button className="secondary sm" aria-expanded={detail === o.orderId} onClick={() => setDetail(detail === o.orderId ? null : o.orderId)}>{detail === o.orderId ? "Hide details" : "Details"}</button>
        </div>
      </div>
      {detail === o.orderId && <OrderDetails order={o} config={config} />}
      </div>
    );
  };

  const newList = (
    <>
      <h3>New ({fresh.length})</h3>
      {fresh.length === 0 && <p className="muted">No new orders.</p>}
      {fresh.map((o) => row(o, true))}
    </>
  );
  const payingList = paying.length > 0 && (
    <>
      <h3>Waiting for payment ({paying.length})</h3>
      <p className="muted">These customers are paying online. The kitchen does not have these orders. Each one moves to New once it is paid, or is cancelled by itself if it is not paid in time.</p>
      {paying.map((o) => {
        const t = orderTotals(o, config).total, got = confirmedPaid(o);
        return (
          <div className="tab online" key={o.orderId}>
            <div>
              <b>{o.queueNumber ?? `#${o.orderId.slice(0, 6).toUpperCase()}`}</b> <span className="muted">· {o.channelName}{o.spot ? ` · ${o.spot}` : ""} · {timeOf(o.openedAt)} · {formatMoney(t)}</span>
              <div><strong>{got > 0 ? `${formatMoney(t - got)} not paid` : "Not paid"}</strong> <span className="muted">· {o.payOnline!.until > Date.now() ? `pay by ${timeOf(o.payOnline!.until)}` : got > 0 ? "time is over: take the rest at the counter, or turn it down and refund" : "time is over, being cancelled"}</span></div>
              <div className="muted">{o.lines.filter((l) => l.qty > 0).map((l) => `${l.qty} × ${l.name}`).join(", ")}</div>
            </div>
            <div className="tabr">
              <button className="secondary sm" title="The customer will not pay online: handle it as an ordinary order" onClick={() => void record(o.orderId, { type: "OnlinePaymentEnded", byName: staff?.name ?? "Staff" })}>Pay at the counter instead</button>
              <button className="secondary sm" onClick={() => void reject(o.orderId, o.queueNumber)}>Turn down</button>
            </div>
          </div>
        );
      })}
    </>
  );
  const acceptedList = (
    <>
      <h3>Accepted ({active.length})</h3>
      {active.length === 0 && <p className="muted">Nothing in progress.</p>}
      {active.map((o) => row(o, false))}
    </>
  );

  return (
    <div className="credit prices wide">
      <h2>Online orders</h2>
      <PendingSignIns signedIn={!!staff} />
      {msg && <div className="flash">{msg}</div>}
      {/* New orders need an answer, so they come first. With none waiting, the work in progress moves to the top and "New" shrinks to one line below. */}
      {fresh.length > 0 && newList}
      {acceptedList}
      {fresh.length === 0 && newList}
      {payingList}
    </div>
  );
}
