import { useEffect, useState } from "react";
import { formatMoney, recordedTender, roundTotal } from "@pos/core";
import { CardMarks } from "./CardMarks";

/**
 * Cash, member credit, a PayNow QR, practice, a recorded tender (card, debit, manualcard, check, giftcard: taken outside the till),
 * or a wallet the till sends to the card terminal (`tp-…`). `card` is sent to the card terminal too where the outlet has one.
 */
export type Tender = "cash" | "credit" | "qr" | "mock" | "card" | "debit" | "manualcard" | "check" | "giftcard" | `ct-${string}` | `tp-${string}`;
export interface TenderOption { id: Tender; label: string; /** The till sends this one to the outlet's card terminal: nothing is typed, the terminal takes the payment. */ terminal?: boolean; /** Show the card schemes' marks on its button in place of its name. */ marks?: "cards"; disabled?: boolean; why?: string; /** Off until a manager shows it in Settings. */ optional?: boolean; /** Where it sits on a payment screen that groups its methods: the till handles it itself, the till only records it, or it is a voucher. */ group?: "integrated" | "custom" | "voucher"; /** A voucher with a face value: what one of it pays. */ valueCents?: number }

/**
 * Payment replaces the menu area while the ticket stays in view. Cash has a keypad and shows the change; the other ways of paying ask for
 * their own steps when Done is pressed.
 */
export function PayPanel({ totalCents, title, venue, tenders, busy, onBack, onDone, onSplit, partial, rounding, startTender, taken }: { /** Vouchers already taken on this payment (the balance is what is left after them). */ taken?: Array<{ label: string; cents: number }>; /** Start on this way of paying, not cash. */ startTender?: Tender; totalCents: number; title: string; /** The shop and table, shown at the right of the heading. */ venue?: string; tenders: TenderOption[]; busy: boolean; onBack: () => void; onDone: (tender: Tender, receivedCents: number, reference?: string) => void; /** Shows Split Bill beside Back. */ onSplit?: () => void; /** Cash may pay part of what is due (a check of a split bill). */ partial?: boolean; /** The outlet's rounding by tender, in cents ({ cash: 5 }). Not applied to a part payment. */ rounding?: Record<string, number> }) {
  const [tender, setTender] = useState<Tender>(startTender ?? "cash");
  const [value, setValue] = useState("");
  /** The trace or reference number from the card terminal or the customer's payment screen, for a payment the till only records. */
  const [reference, setReference] = useState("");
  const cur = tenders.find((t) => t.id === tender);
  // A tender the card terminal takes is not "recorded": there is no reference to type, the terminal answers for it.
  const recorded = !cur?.terminal && (!!recordedTender(tender) || tender.startsWith("ct-"));
  // What is asked for with this tender: rounded by the outlet's rule for it (cash to five cents, say). On a check of a split bill the amount
  // given here is what the check still owes before rounding, so each check rounds on its own.
  const step = rounding?.[tender] ?? 0;
  const exactCents = totalCents;
  totalCents = step >= 2 ? roundTotal(exactCents, { stepCents: step, mode: "nearest" }) : exactCents;
  const received = Math.round(Number(value || 0) * 100);
  // On the card terminal a part may be taken (an order, or a check, can be paid by several methods): empty means all that is owed.
  const [partText, setPartText] = useState("");
  useEffect(() => { setPartText(""); }, [tender]);
  const partCents = Math.round(Number(partText || 0) * 100);
  const partOk = partText === "" || (/^(?:\d+(?:\.\d{0,2})?|\.\d{1,2})$/.test(partText) && partCents > 0 && partCents <= totalCents);
  const onTerminal = !!tenders.find((t) => t.id === tender)?.terminal;
  const sendCents = onTerminal && partText !== "" && partOk ? partCents : totalCents;
  const valid = /^(?:\d+(?:\.\d{0,2})?|\.\d{1,2})?$/.test(value);
  const cashOk = valid && (partial ? received > 0 : received >= totalCents);
  const key = (k: string) => {
    if (k.startsWith("$")) return setValue(Number(k.slice(1)).toFixed(2));
    if (k === "C") return setValue("");
    if (k === "⌫") return setValue((v) => v.slice(0, -1));
    if (k === ".") return setValue((v) => (v.includes(".") ? v : (v || "0") + "."));
    setValue((v) => ((v.split(".")[1] ?? "").length < 2 && v.length < 10 ? (v === "0" ? k : v + k) : v));
  };
  // A voucher: one with a face value pays that much; one without asks what it is worth (empty = the whole balance). No change is given.
  const isVoucher = cur?.group === "voucher";
  const [worth, setWorth] = useState("");
  const worthCents = Math.round(Number(worth || 0) * 100);
  const worthOk = /^(?:\d+(?:\.\d{0,2})?)?$/.test(worth);
  // The markup and class names are the prototype's own (proto-reference/index.html, payPanelHTML): it takes the catalogue's place.
  return (
    <section className="catalog" id="catalog" aria-label="Payment">
      <div className="paypanel">
        <div className="paypanel-head"><strong>{title ? `Payment · ${title}` : "Payment"}</strong>{venue && <span className="muted">{venue}</span>}</div>
        {/* Ours: everything above the payment types scrolls on its own, so the payment types, Done, Back and Split Bill are always on screen. */}
        <div className="payscroll">
        <div className="payfigures">
          <div>Balance Due<strong>{formatMoney(totalCents)}</strong></div>
          <div>Amount Tendered<strong className="amount">{tender === "cash" ? formatMoney(valid ? received : 0) : formatMoney(onTerminal ? sendCents : totalCents)}</strong></div>
          <div>Change<strong className="change">{tender === "cash" ? formatMoney(cashOk ? Math.max(0, received - totalCents) : 0) : formatMoney(0)}</strong></div>
        </div>
        {tender === "cash" ? (
          <>
            <label className="cash-entry">Received<input id="cash" type="text" inputMode="decimal" autoComplete="off" placeholder="0.00" aria-label="Amount received" value={value} onChange={(e) => setValue(e.target.value)} /></label>
            <div className="cashpad">
              {["1", "2", "3", "$5", "4", "5", "6", "$10", "7", "8", "9", "$50", "C", "0", ".", "⌫"].map((k) => <button key={k} className={k.startsWith("$") ? "quick" : ""} onClick={() => key(k)}>{k}</button>)}
            </div>
            <p className="error" role="status">{!value ? "Enter the amount received." : !valid ? "Enter a valid amount, with up to two decimal places." : cashOk ? (received >= totalCents ? `Change due: ${formatMoney(received - totalCents)}` : `Part payment — ${formatMoney(totalCents - received)} will still be due on this check.`) : `Still due: ${formatMoney(Math.max(0, totalCents - received))}`}</p>
          </>
        ) : (
          <>
            <div className="tender-card">{cur?.terminal ? cur.label : tender === "credit" ? "Member credit" : tender === "qr" ? "PayNow QR" : recordedTender(tender)?.label ?? (tender.startsWith("ct-") ? cur?.label : undefined) ?? "Card / PayNow (practice)"} payment</div>
            {isVoucher && (cur?.valueCents ? <p className="connectionnote">One {cur.label} voucher pays {formatMoney(Math.min(cur.valueCents, totalCents))}. No change is given on a voucher.</p> : <label className="cash-entry">Voucher amount<input type="text" inputMode="decimal" autoComplete="off" placeholder={(totalCents / 100).toFixed(2)} aria-label="Voucher amount" value={worth} onChange={(e) => setWorth(e.target.value.replace(/[^0-9.]/g, ""))} /></label>)}
            {onTerminal && <label className="cash-entry">Amount for the terminal<input type="text" inputMode="decimal" autoComplete="off" placeholder={(totalCents / 100).toFixed(2)} aria-label="Amount to send to the card terminal" value={partText} onChange={(e) => setPartText(e.target.value.replace(/[^0-9.]/g, ""))} /></label>}
            {onTerminal && partText !== "" && <p className={partOk ? "connectionnote" : "error"} role="status">{!partOk ? `Enter an amount up to ${formatMoney(totalCents)}.` : partCents < totalCents ? `Part payment: ${formatMoney(totalCents - partCents)} will be left to pay another way.` : "This pays all that is owed."}</p>}
            {recorded && <label className="cash-entry">{tender === "giftcard" ? "Gift card code" : "Reference"}<input type="text" autoComplete="off" autoCapitalize="characters" maxLength={40} placeholder={tender === "giftcard" ? "Scan or type the card's code" : "Trace or reference number"} aria-label="Payment reference" value={reference} onChange={(e) => setReference(e.target.value)} /></label>}
            <p className="connectionnote">{cur?.why ?? (cur?.terminal ? "Press Done to send the amount to the card terminal. The customer pays there. To take only a part on the terminal, type the amount above." : tender === "qr" ? "A QR for the exact amount is shown next." : tender === "credit" ? "The member's credit is charged when you press Done." : tender === "giftcard" ? "Scan or type the card's code. The card is charged this amount when you press Done." : recordedTender(tender) ? `Take the ${recordedTender(tender)!.label.toLowerCase()} payment for the full amount first. Press Done only once it has gone through: the till records it and does not charge anything itself.` : isVoucher ? `Recorded as ${cur?.label ?? "a voucher"}. The till does not charge anything itself.` : tender.startsWith("ct-") ? `Recorded as ${cur?.label ?? "this payment type"} for the full amount. The till does not charge anything itself.` : "Practice only: no money moves.")}</p>
          </>
        )}
        {taken?.length ? <p className="connectionnote" role="status">Already taken: {taken.map((v) => `${v.label} ${formatMoney(v.cents)}`).join(", ")}. The balance is what is left.</p> : null}
        {totalCents !== exactCents && <p className="connectionnote" role="status">Rounded to the nearest {step} cents: {formatMoney(exactCents)} becomes {formatMoney(totalCents)}.</p>}
        </div>
        <div className="payment-bottom">
          <div className="choices">{tenders.map((t) => <button key={t.id} className={`${t.id === tender ? "selected" : ""}${t.marks ? " marks" : ""}`} disabled={t.disabled} title={t.why} aria-label={t.label} onClick={() => setTender(t.id)}>{t.marks === "cards" ? <CardMarks height={22} /> : t.label}</button>)}</div>
          <button className="primary donepay" disabled={busy || (tender === "cash" ? !cashOk : !!cur?.disabled) || (tender === "giftcard" && !reference.trim()) || (isVoucher && !worthOk) || (onTerminal && !partOk)} onClick={() => onDone(tender, tender === "cash" ? received : onTerminal ? sendCents : isVoucher && !cur?.valueCents && worthCents > 0 ? worthCents : totalCents, recorded && reference.trim() ? reference.trim() : undefined)} aria-label="Complete payment">Done</button>
        </div>
        <div className="actions"><button onClick={onBack}>← Back / Cancel</button>{onSplit && <button onClick={onSplit}>Split Bill</button>}</div>
      </div>
    </section>
  );
}
