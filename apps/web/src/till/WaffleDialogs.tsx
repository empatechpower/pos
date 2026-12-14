import { useState } from "react";
import { formatMoney } from "@pos/core";
import { cancelReasons } from "../cancelLog";
import { askApproval, cachedPolicy, type Approver } from "../discountPolicy";
import type { MemberSummary, MemberVoucher } from "./Dialogs";

const day = (ms: number) => new Date(ms).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "Asia/Singapore" });
const shortDay = (ms: number) => new Date(ms).toLocaleDateString("en-GB", { day: "2-digit", month: "short", timeZone: "Asia/Singapore" });
const masked = (p: string | null) => (p ? `···· ${p.replace(/\D/g, "").slice(-4)}` : "-");

/**
 * The member on the order, the W-Template's way (handover §3): who they are in one card, then their rewards as rows, each with a
 * Redeem pill. Redeeming asks once ("Apply … to this ticket?") and Save puts it on the bill. What it shows is the till's own:
 * the shop's real vouchers, points and stored credit, never the prototype's sample list.
 */
export function WaffleMemberCard({ info, reward, rewardBlocked, onReward, usePoints, pointsWorthCents, onUsePoints, onRemove, onClose }: {
  info: MemberSummary; /** The member's voucher already on this order (its id). */ reward: string | null; /** Why a voucher cannot be chosen right now. */ rewardBlocked: string | null;
  onReward: (v: MemberVoucher | null) => void; usePoints: boolean; /** What the points would take off this order. */ pointsWorthCents: number; onUsePoints: (on: boolean) => void;
  /** Take the member off the order. */ onRemove: () => void; onClose: () => void;
}) {
  const [asking, setAsking] = useState<MemberVoucher | null>(null);
  const m = info.member;
  const pointsOk = info.rewards.pointsEnabled && m.points > 0 && m.points >= info.rewards.minPointsRedeem;
  if (asking) {
    return (
      <div className="wt-ovl" role="dialog" aria-modal="true" aria-label="Redeem voucher">
        <div className="wt-panel">
          <div className="body">
            <button className="x" aria-label="Close" onClick={() => setAsking(null)}>✕</button>
            <div className="mtitle">Redeem voucher</div>
            <p className="wt-say">Apply <b>{asking.title}</b> to this ticket?</p>
            {asking.minSpendCents > 0 && <p className="wt-fine">It needs a spend of at least {formatMoney(asking.minSpendCents)}.</p>}
          </div>
          <button className="savebar" onClick={() => { onReward(asking); setAsking(null); onClose(); }}>Save</button>
        </div>
      </div>
    );
  }
  return (
    <div className="wt-ovl" role="dialog" aria-modal="true" aria-label="Member">
      <div className="wt-panel wt-member">
        <div className="body">
          <button className="x" aria-label="Close" onClick={onClose}>✕</button>
          <div className="mtitle">Member</div>
          <div className="wt-mcard">
            <div className="cols">
              <div><small>Name</small><b>{m.name || "Unavailable"}</b></div>
              <div><small>Mobile Number</small><b>{masked(m.phone)}</b></div>
              {info.rewards.pointsEnabled && <div><small>Points</small><b>{m.points.toLocaleString()}</b></div>}
              <div><small>Stored credit</small><b>{formatMoney(m.creditCents)}</b></div>
            </div>
            {!m.name && <p className="warn">⚠ Ask the member to complete their profile through their member account</p>}
            {m.creditCents > 0 && info.credit?.state === "active" && info.credit.expiresAt && <p className="fine">Credit valid until {day(info.credit.expiresAt)}.</p>}
            {m.creditCents > 0 && info.credit?.state === "expired" && <p className="warn">This credit expired on {day(info.credit.expiresAt!)}. A top-up by {day(info.credit.reinstateBy!)} brings it back.</p>}
            {m.creditCents > 0 && info.credit?.state === "lapsed" && <p className="warn">This credit expired on {day(info.credit.expiresAt!)} and can no longer be used.</p>}
          </div>

          <div className="wt-mhead">Member’s Rewards</div>
          {info.rewards.pointsEnabled && m.points > 0 && (
            <div className="wt-rwcard">
              <div><div className="a">Use points{pointsWorthCents > 0 ? ` · ${formatMoney(pointsWorthCents)} off` : ""}</div><div className="e">{pointsOk ? `${m.points.toLocaleString()} points` : `Points can be used from ${info.rewards.minPointsRedeem} points`}</div></div>
              <button className={`wt-redeem${usePoints ? " done" : ""}`} aria-pressed={usePoints} disabled={!pointsOk} onClick={() => onUsePoints(!usePoints)}>{usePoints ? "Applied ✓" : "Use"}</button>
            </div>
          )}
          {(info.vouchers ?? []).map((v) => {
            const on = reward === v.id;
            return (
              <div className="wt-rwcard" key={v.id}>
                <div><div className="a">{v.title}</div><div className="e">{v.expiresAt ? `Expires on ${day(v.expiresAt)}` : "No expiry"}{v.minSpendCents > 0 ? ` · min. spend ${formatMoney(v.minSpendCents)}` : ""}</div></div>
                <button className={`wt-redeem${on ? " done" : ""}`} aria-pressed={on} disabled={!on && !!rewardBlocked} title={!on && rewardBlocked ? rewardBlocked : on ? "Tap to take it off this ticket" : undefined} onClick={() => (on ? onReward(null) : setAsking(v))}>{on ? "Redeemed ✓" : "Redeem"}</button>
              </div>
            );
          })}
          {!(info.vouchers ?? []).length && !(info.rewards.pointsEnabled && m.points > 0) && <p className="wt-fine">No rewards to use yet.</p>}
          {rewardBlocked && !reward && (info.vouchers ?? []).length > 0 && <p className="wt-fine">{rewardBlocked}</p>}

          <div className="wt-mhead">Last orders</div>
          {info.recent.length === 0 ? <p className="wt-fine">No orders yet.</p> : info.recent.map((o) => (
            <div className="wt-drow" key={o.orderId}><span>{shortDay(o.at)} · {o.items}{o.status !== "paid" ? ` · ${o.status}` : ""}</span><span>{formatMoney(o.totalCents)}</span></div>
          ))}
          <button className="wt-remove" onClick={() => { onRemove(); onClose(); }}>Remove member from this order</button>
        </div>
      </div>
    </div>
  );
}

const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "", "0", "⌫"];

/**
 * Void Order, the W-Template's way (handover §5): one window with the reason and, for someone who may not void alone, the
 * manager's approval on a PIN pad. Unlike the prototype's single shared PIN, the manager types their own staff code first, so the
 * record names who allowed it (roles ruling, 29 Nov 2026). Someone who may void alone sees the reason only.
 */
export function WaffleVoid({ items, totalCents, sent, needManager, onConfirm, onClose }: {
  items: number; totalCents: number; /** The order was already sent: only its unsent items go, and no manager is needed. */ sent: boolean; needManager: boolean;
  onConfirm: (reason: string, note: string, approver: Approver | null) => void; onClose: () => void;
}) {
  const reasons = cancelReasons(cachedPolicy().cancelReasons);
  const [reason, setReason] = useState(reasons[0] ?? "");
  const [note, setNote] = useState("");
  const [code, setCode] = useState("");
  const [pin, setPin] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const noteOk = reason !== "Other" || note.trim().length >= 3;
  const ready = !!reason && noteOk && (!needManager || (code.trim().length >= 2 && pin.length >= 4)) && !busy;
  const go = async () => {
    if (!ready) return setErr(!noteOk ? "Say what happened (needed for Other)." : needManager ? "Type the manager's staff code and PIN." : "Pick a reason.");
    if (!needManager) { onConfirm(reason, note.trim(), null); return onClose(); }
    setBusy(true); setErr("");
    const r = await askApproval(code, pin, "cancel a ticket", "order.cancel");
    setBusy(false);
    if (!r.ok) { setPin(""); return setErr(r.error); }
    onConfirm(reason, note.trim(), r.approver); onClose();
  };
  const key = (k: string) => { setErr(""); setPin((p) => (k === "⌫" ? p.slice(0, -1) : p.length < 8 ? p + k : p)); };
  const n = `${items} item${items === 1 ? "" : "s"}`;
  return (
    <div className="wt-ovl" role="dialog" aria-modal="true" aria-label={needManager ? "Manager approval" : "Void Order"}>
      <form className="wt-panel" onSubmit={(e) => { e.preventDefault(); void go(); }}>
        <div className="body">
          <button type="button" className="x" aria-label="Close" onClick={onClose}>✕</button>
          <div className="mtitle">{needManager ? "Manager approval" : sent ? "Remove unsent items" : "Void Order"}</div>
          <p className="wt-say">{sent ? `${n} not sent yet will be removed. What was already sent stays on the order.` : `Void this order? The whole ticket (${n}, ${formatMoney(totalCents)}) will be cleared.`}</p>
          <div className="mlabel">Reason</div>
          <div className="wt-pills" role="radiogroup" aria-label="Reason">
            {reasons.map((r) => <button type="button" key={r} role="radio" aria-checked={reason === r} className={`wt-pill${reason === r ? " sel" : ""}`} onClick={() => { setReason(r); setErr(""); }}>{r}</button>)}
          </div>
          <label className="mlabel" htmlFor="wt-voidnote">{reason === "Other" ? "What happened (needed for Other)" : "Note (optional)"}</label>
          <input id="wt-voidnote" className="notein" maxLength={120} value={note} onChange={(e) => { setNote(e.target.value); setErr(""); }} />
          {needManager && (
            <>
              <label className="mlabel" htmlFor="wt-voidcode">Manager’s staff code</label>
              <input id="wt-voidcode" className="notein" autoCapitalize="characters" autoComplete="off" maxLength={12} value={code} onChange={(e) => { setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "")); setErr(""); }} />
              <div className="mlabel">Manager’s PIN</div>
              <div className="wt-pindots" aria-label={`${pin.length} digits typed`}>{"●".repeat(pin.length)}{"○".repeat(Math.max(0, 4 - pin.length))}</div>
              <div className="wt-keys wt-pinpad">{KEYS.map((k, i) => (k ? <button type="button" key={i} aria-label={k === "⌫" ? "Delete" : k} onClick={() => key(k)}>{k}</button> : <span key={i} />))}</div>
            </>
          )}
          <p className="wt-bmsg" role="alert">{err}</p>
          <p className="wt-fine">The reason is recorded with your name{needManager ? " and the manager’s" : ""}.</p>
        </div>
        <button className="savebar" disabled={busy}>{busy ? "Checking…" : sent ? "Remove" : "Void"}</button>
      </form>
    </div>
  );
}
