import { useEffect, useState } from "react";
import { staffFetch } from "../auth";
import { loadDiscountPolicy } from "../discountPolicy";

/** How much a cashier may take off alone. Beyond it, or for any price change, the till asks for a manager's code and PIN. */
export function DiscountPolicyPanel() {
  const [pct, setPct] = useState("10");
  const [amt, setAmt] = useState("5.00");
  const [price, setPrice] = useState(true);
  /** An open-price item: the highest price a cashier may type alone. */
  const [open, setOpen] = useState("50.00");
  /** The shop's reasons, one per line. Empty = the built-in list. */
  const [reasons, setReasons] = useState("");
  /** The shop's reasons for cancelling a ticket, one per line. Empty = the built-in list. */
  const [cancels, setCancels] = useState("");
  const [msg, setMsg] = useState("");
  useEffect(() => { void loadDiscountPolicy().then((p) => { setPct(String(p.cashierMaxPercent)); setAmt((p.cashierMaxAmountCents / 100).toFixed(2)); setPrice(p.overrideNeedsManager); setOpen(((p.openPriceMaxCents ?? 5000) / 100).toFixed(2)); setReasons((p.reasons ?? []).map((x) => (p.fixed?.[x] ? `${x} = ${p.fixed[x]}%` : x)).join("\n")); setCancels((p.cancelReasons ?? []).join("\n")); }); }, []);
  async function save() {
    // A line ending in "= 10%" is a set discount of that percentage; any other line is a reason that asks for the amount.
    const lines = reasons.split("\n").map((x) => x.trim()).filter(Boolean).map((x) => { const m = /^(.*\S)\s*=\s*(\d{1,3})\s*%?$/.exec(x); const n = m ? Number(m[2]) : 0; return m && n >= 1 && n <= 100 ? { name: m[1]!.trim(), percent: n } : { name: x, percent: 0 }; });
    const r = await staffFetch("/api/settings/discounts", { method: "PUT", body: { cashierMaxPercent: Math.round(Number(pct)), cashierMaxAmountCents: Math.round(Number(amt) * 100), overrideNeedsManager: price, openPriceMaxCents: Math.round(Number(open) * 100), reasons: lines.map((l) => l.name), fixed: Object.fromEntries(lines.filter((l) => l.percent).map((l) => [l.name, l.percent])), cancelReasons: cancels.split("\n").map((x) => x.trim()).filter(Boolean) } });
    setMsg("res" in r && r.res.ok ? "Saved." : "Only a manager can change these limits, and the percentage must be 0 to 100.");
  }
  return (
    <div style={{ marginTop: 24 }}>
      <h3>Discounts and price changes</h3>
      <p className="muted">What a cashier may take off alone. Anything above this needs a manager's code and PIN at the till. Managers and owners are not limited. Every discount records who gave it, who approved it and why.</p>
      <div className="row">
        <label className="field">Cashier may give up to (% off)<input inputMode="numeric" value={pct} onChange={(e) => setPct(e.target.value.replace(/\D/g, ""))} /></label>
        <label className="field">or up to (S$ off)<input inputMode="decimal" value={amt} onChange={(e) => setAmt(e.target.value.replace(/[^\d.]/g, ""))} /></label>
      </div>
      <label className="inline"><input type="checkbox" checked={price} onChange={(e) => setPrice(e.target.checked)} /> Changing a price by hand always needs a manager</label>
      <label className="field" style={{ marginTop: 10 }}>An open-price item: a cashier may type a price up to (S$)<input inputMode="decimal" value={open} onChange={(e) => setOpen(e.target.value.replace(/[^\d.]/g, ""))} /></label>
      <p className="muted">An open-price item has no price of its own (switch it on for an item under Prices). Above this amount a manager approves the sale; 0 means a manager approves every one.</p>
      <label className="field" style={{ marginTop: 10 }}>Reasons a discount can be given for, one per line (up to 12)
        <textarea aria-label="Discount reasons" rows={5} value={reasons} placeholder={"Staff meal\nRegular customer\nStaff 10 = 10%"} onChange={(e) => setReasons(e.target.value)} />
      </label>
      <p className="muted">Staff pick one of these at the till; "Other" (typed) is always offered last. Leave it empty to use the built-in list. To make a reason a set discount, end its line with the percentage, like <b>Staff 10 = 10%</b>: choosing it takes exactly that off the bill, and one above the cashier's limit still needs a manager.</p>
      <label className="field" style={{ marginTop: 10 }}>Reasons a ticket can be cancelled for, one per line (up to 12)
        <textarea aria-label="Cancel reasons" rows={4} value={cancels} placeholder={"Wrong order\nCustomer left\nDuplicate"} onChange={(e) => setCancels(e.target.value)} />
      </label>
      <p className="muted">Asked for whenever a ticket is cancelled (Void Order) or a held order is discarded, and recorded with who did it. "Other" (typed) is always offered last. Leave it empty to use the built-in list.</p>
      <div className="row"><button className="primary sm" onClick={() => { setMsg(""); void save(); }}>Save</button>{msg && <span role="status" style={{ marginLeft: 10 }}>{msg}</span>}</div>
    </div>
  );
}
