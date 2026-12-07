import { useEffect, useState } from "react";
import { STANDARD_TAX, type Catalog } from "@pos/core";
import { staffFetch } from "../auth";

interface RateRow { id: string; name: string; percent: string }
interface RuleRow { what: string; pricebookId: string; channelId: string; taxGroup: string }

const pct = (rate: number) => String(Math.round(rate * 100000) / 1000);
/** "" = everything, "c:<category>" or "p:<item id>". */
const whatOf = (r: { productId?: string; category?: string }) => (r.productId ? `p:${r.productId}` : r.category ? `c:${r.category}` : "");

/**
 * Tax that depends on the price list and the dining option (head office only). The country's standard rate comes from the outlet's
 * country and is not set here. This is for the other rates a merchant needs (a reduced rate, zero-rated) and for saying where each one
 * applies: an item, a category or everything, under one price list and/or one dining option.
 */
export function TaxPanel({ catalog }: { catalog: Catalog }) {
  const [rates, setRates] = useState<RateRow[]>([]);
  const [rules, setRules] = useState<RuleRow[]>([]);
  const [dirty, setDirty] = useState(false);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);

  // What is saved, whenever the menu changes and nothing here is half edited.
  useEffect(() => {
    if (dirty) return;
    setRates(Object.entries(catalog.taxGroups ?? {}).map(([id, g]) => ({ id, name: g.name, percent: pct(g.rate) })));
    setRules((catalog.taxRules ?? []).map((r) => ({ what: whatOf(r), pricebookId: r.pricebookId ?? "", channelId: r.channelId ?? "", taxGroup: r.taxGroup })));
  }, [catalog, dirty]);

  const touch = () => { setDirty(true); setMsg(""); };
  const setRate = (i: number, patch: Partial<RateRow>) => { setRates(rates.map((r, n) => (n === i ? { ...r, ...patch } : r))); touch(); };
  const setRule = (i: number, patch: Partial<RuleRow>) => { setRules(rules.map((r, n) => (n === i ? { ...r, ...patch } : r))); touch(); };
  const categories = [...new Set(catalog.products.map((p) => p.category))].sort();
  const items = [...catalog.products].sort((a, b) => a.name.localeCompare(b.name));
  const usedBy = (id: string) => rules.filter((r) => r.taxGroup === id).length + catalog.products.filter((p) => p.taxGroup === id).length;

  async function save() {
    for (const r of rates) {
      const n = Number(r.percent);
      if (!r.name.trim()) return setMsg("Give every tax rate a name.");
      if (r.percent.trim() === "" || !Number.isFinite(n) || n < 0 || n > 100) return setMsg(`The rate of ${r.name.trim()} must be a number from 0 to 100.`);
    }
    setBusy(true);
    const body = {
      groups: Object.fromEntries(rates.map((r) => [r.id, { name: r.name.trim(), rate: Math.round(Number(r.percent) * 1000) / 100000 }])),
      rules: rules.map((r) => ({ ...(r.what.startsWith("p:") ? { productId: r.what.slice(2) } : r.what.startsWith("c:") ? { category: r.what.slice(2) } : {}), ...(r.pricebookId ? { pricebookId: r.pricebookId } : {}), ...(r.channelId ? { channelId: r.channelId } : {}), taxGroup: r.taxGroup })),
    };
    const x = await staffFetch("/api/catalog/tax", { method: "PUT", body });
    setBusy(false);
    if (!("res" in x)) return setMsg(x.problem);
    if (x.res.ok) { setDirty(false); setMsg("Tax rates and rules saved. Tills pick them up at their next sync; orders already rung up keep the tax they had."); window.dispatchEvent(new Event("pos:catalog-refresh")); return; }
    const j = (await x.res.json().catch(() => ({}))) as { problems?: string[]; error?: string };
    setMsg(j.error === "brand_only" ? "Only head office can change tax rates and rules." : `Not saved: ${j.problems?.join("; ") ?? j.error ?? "check the entries"}.`);
  }

  return (
    <div style={{ marginTop: 24 }}>
      <h3>Tax by price list and dining option</h3>
      <p className="muted">The standard tax rate follows each outlet's country and is not changed here. Add the other rates you need (a reduced rate, or 0% for zero-rated items), then say where each applies. Example: food eaten in is taxed at the standard rate, and the same food taken away at a reduced rate.</p>
      {msg && <div className="flash" role="status">{msg}</div>}

      <b>Other tax rates</b>
      {rates.length === 0 && <p className="muted">None yet. Everything is taxed at the standard rate.</p>}
      {rates.map((r, i) => (
        <div className="row" key={r.id} style={{ alignItems: "flex-end" }}>
          <label className="field">Name on the receipt<input aria-label={`Tax rate ${i + 1} name`} maxLength={30} value={r.name} onChange={(e) => setRate(i, { name: e.target.value })} placeholder="e.g. Reduced rate" /></label>
          <label className="field">Rate, %<input aria-label={`Tax rate ${i + 1} percent`} inputMode="decimal" value={r.percent} onChange={(e) => setRate(i, { percent: e.target.value })} style={{ width: 90 }} /></label>
          <button className="secondary sm" disabled={usedBy(r.id) > 0} title={usedBy(r.id) > 0 ? "Still used by a rule or an item" : undefined} onClick={() => { setRates(rates.filter((_, n) => n !== i)); touch(); }}>Remove</button>
        </div>
      ))}
      <div className="row"><button className="secondary sm" onClick={() => { setRates([...rates, { id: `tax-${Date.now().toString(36)}`, name: "", percent: "0" }]); touch(); }}>Add a tax rate</button></div>

      <b style={{ display: "block", marginTop: 12 }}>Where each rate applies</b>
      <p className="muted" style={{ margin: "4px 0" }}>When more than one rule fits, the most exact wins: a rule for one item beats a rule for its category, which beats a rule for everything.</p>
      {rules.length === 0 && <p className="muted">No rules yet.</p>}
      {rules.map((r, i) => (
        <div className="row" key={i} style={{ alignItems: "flex-end", flexWrap: "wrap" }}>
          <label className="field">What
            <select aria-label={`Rule ${i + 1} what`} value={r.what} onChange={(e) => setRule(i, { what: e.target.value })}>
              <option value="">Everything</option>
              <optgroup label="A category">{categories.map((c) => <option key={c} value={`c:${c}`}>{c}</option>)}</optgroup>
              <optgroup label="One item">{items.map((p) => <option key={p.id} value={`p:${p.id}`}>{p.name}</option>)}</optgroup>
            </select>
          </label>
          <label className="field">Price list
            <select aria-label={`Rule ${i + 1} price list`} value={r.pricebookId} onChange={(e) => setRule(i, { pricebookId: e.target.value })}>
              <option value="">Any price list</option>
              {catalog.pricebooks.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </label>
          <label className="field">Dining option
            <select aria-label={`Rule ${i + 1} dining option`} value={r.channelId} onChange={(e) => setRule(i, { channelId: e.target.value })}>
              <option value="">Any dining option</option>
              {catalog.channels.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
          <label className="field">Taxed at
            <select aria-label={`Rule ${i + 1} tax rate`} value={r.taxGroup} onChange={(e) => setRule(i, { taxGroup: e.target.value })}>
              <option value={STANDARD_TAX}>The standard rate</option>
              {rates.map((g) => <option key={g.id} value={g.id}>{g.name.trim() || "(no name yet)"} · {g.percent}%</option>)}
            </select>
          </label>
          <button className="secondary sm" onClick={() => { setRules(rules.filter((_, n) => n !== i)); touch(); }}>Remove</button>
        </div>
      ))}
      <div className="row">
        <button className="secondary sm" onClick={() => { setRules([...rules, { what: "", pricebookId: "", channelId: "", taxGroup: rates[0]?.id ?? STANDARD_TAX }]); touch(); }}>Add a rule</button>
        {dirty && <button className="primary sm" disabled={busy} onClick={() => void save()}>Save tax rates and rules</button>}
        {dirty && <button className="secondary sm" disabled={busy} onClick={() => { setDirty(false); setMsg(""); }}>Undo changes</button>}
      </div>
      <TaxVerified />
    </div>
  );
}

interface Verification { id: number; verifiedBy: string; firm: string | null; verifiedOn: string; note: string | null; recordedBy: string; recordedAt: number }
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

/**
 * Who checked the tax setup, and when (Contract Addendum 2.5). Before a tax-registered merchant goes live, its accounting or tax adviser
 * checks the rates, each item's tax class, whether prices include tax, and the tax on the service charge. Head office writes down here
 * who did it and on what date. Records are only added, never changed, so the history stays.
 */
function TaxVerified() {
  const [list, setList] = useState<Verification[] | null>(null);
  const [changedSince, setChangedSince] = useState(false);
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ verifiedBy: "", firm: "", verifiedOn: today(), note: "" });
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);

  const take = (j: { verifications: Verification[]; changedSince: boolean }) => { setList(j.verifications); setChangedSince(j.changedSince); };
  const load = async () => {
    const r = await staffFetch("/api/tax/verifications");
    if ("res" in r && r.res.ok) take(await r.res.json());
  };
  useEffect(() => {
    void load();
    // Saving the rates or rules above changes whether the adviser has seen the setup as it is now.
    const again = () => void load();
    window.addEventListener("pos:catalog-refresh", again);
    return () => window.removeEventListener("pos:catalog-refresh", again);
  }, []);

  async function record() {
    setBusy(true);
    const r = await staffFetch("/api/tax/verifications", { body: { verifiedBy: f.verifiedBy.trim(), firm: f.firm.trim(), verifiedOn: f.verifiedOn, note: f.note.trim() } });
    setBusy(false);
    if (!("res" in r)) return setMsg(r.problem);
    if (r.res.ok) { take(await r.res.json()); setOpen(false); setF({ verifiedBy: "", firm: "", verifiedOn: today(), note: "" }); setMsg("Recorded."); return; }
    const j = (await r.res.json().catch(() => ({}))) as { error?: string };
    setMsg(j.error === "brand_only" ? "Only head office can record this." : j.error?.includes("future") ? "The date cannot be in the future." : "Not recorded: give the adviser's name and the date it was checked.");
  }

  if (!list) return null;
  const latest = list[0];
  return (
    <div style={{ marginTop: 20 }}>
      <b>Tax setup checked by your adviser</b>
      <p className="muted" style={{ margin: "4px 0" }}>Before a tax-registered business starts trading here, its accountant or tax adviser should check the tax rates, each item's tax class, whether prices include tax, and the tax on the service charge. Write down here who checked it and when.</p>
      {msg && <div className="flash" role="status">{msg}</div>}
      {!latest && <p role="status">Not checked yet.</p>}
      {latest && <p role="status">Checked by <b>{latest.verifiedBy}</b>{latest.firm ? ` (${latest.firm})` : ""} on <b>{latest.verifiedOn}</b>. <span className="muted">Recorded by {latest.recordedBy} on {new Date(latest.recordedAt).toLocaleDateString()}.{latest.note ? ` Note: ${latest.note}` : ""}</span></p>}
      {latest && changedSince && <p className="flash" role="alert">The tax rates or rules were changed after this was recorded. Ask your adviser to check them again, then record it here.</p>}
      {list.length > 1 && (
        <details>
          <summary>Earlier checks ({list.length - 1})</summary>
          {list.slice(1).map((v) => <div key={v.id} className="muted">{v.verifiedOn} · {v.verifiedBy}{v.firm ? ` (${v.firm})` : ""} · recorded by {v.recordedBy}{v.note ? ` · ${v.note}` : ""}</div>)}
        </details>
      )}
      {!open && <div className="row"><button className="secondary sm" onClick={() => { setOpen(true); setMsg(""); }}>{latest ? "Record a new check" : "Record the check"}</button></div>}
      {open && (
        <div className="row" style={{ alignItems: "flex-end", flexWrap: "wrap" }}>
          <label className="field">Adviser's name<input aria-label="Adviser's name" maxLength={80} value={f.verifiedBy} onChange={(e) => setF({ ...f, verifiedBy: e.target.value })} /></label>
          <label className="field">Firm (optional)<input aria-label="Adviser's firm" maxLength={80} value={f.firm} onChange={(e) => setF({ ...f, firm: e.target.value })} /></label>
          <label className="field">Date checked<input aria-label="Date checked" type="date" max={today()} value={f.verifiedOn} onChange={(e) => setF({ ...f, verifiedOn: e.target.value })} /></label>
          <label className="field">Note (optional)<input aria-label="Note" maxLength={300} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></label>
          <button className="primary sm" disabled={busy || !f.verifiedBy.trim() || !f.verifiedOn} onClick={() => void record()}>Record</button>
          <button className="secondary sm" disabled={busy} onClick={() => setOpen(false)}>Cancel</button>
        </div>
      )}
    </div>
  );
}
