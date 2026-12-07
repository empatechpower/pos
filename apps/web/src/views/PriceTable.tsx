import { useMemo, useState } from "react";
import type { Catalog } from "@pos/core";
import { hasPerm, staffFetch, useStaff } from "../auth";
import { priceRefusal, priceScopeNote, usePriceScope } from "../priceScope";

/** "2.2" -> 220, "0" -> 0 (free is a real price), "" -> null (no price). Anything else is not valid. */
export function parsePrice(text: string): number | null | "bad" {
  const t = text.trim().replace(/^s?\$/i, "");
  if (t === "") return null;
  const n = Number(t);
  return Number.isFinite(n) && n >= 0 && n < 100000 && /^\d+(\.\d{1,2})?$/.test(t) ? Math.round(n * 100) : "bad";
}
const show = (c: number | undefined) => (c === undefined ? "" : (c / 100).toFixed(2));

/**
 * Every item's price in every price list, in one table (TengSern, 3 Dec 2026: "price setting can be done at item level instead of going
 * around between pricebooks"). A row is an item, a column a price list (Dine in, Take away, Grab...), with the dining options that use it.
 * Typing changes nothing until Save changes, and then every change goes in together or none does. "Fill a column" sets a whole column from
 * another one plus or minus an amount, for the rows shown (Take away = Dine in + 0.30 for the noodles and rice).
 */
export function PriceTable({ catalog }: { catalog: Catalog }) {
  const staff = useStaff();
  const scope = usePriceScope(catalog);
  // A login tied to an outlet sees only the price lists it may change (its own outlets' lists).
  const books = useMemo(() => [...catalog.pricebooks].filter((b) => !scope.own || scope.own.includes(b.id)).sort((a, b) => (a.id === catalog.defaultPricebookId ? -1 : b.id === catalog.defaultPricebookId ? 1 : 0)), [catalog, scope]);
  /** The dining options that use a price list: those pointed at it, and for the default list every one pointed at none. */
  const usedBy = (id: string) => catalog.channels.filter((c) => c.active && (catalog.assignments.some((a) => a.channelId === c.id && !a.outletId && a.pricebookId === id) || (id === catalog.defaultPricebookId && !catalog.assignments.some((a) => a.channelId === c.id && !a.outletId)))).map((c) => c.name);
  const [draft, setDraft] = useState<Record<string, Record<string, string>>>({}); // book -> product -> typed text
  const [find, setFind] = useState("");
  const [cat, setCat] = useState("");
  const [onlyChanged, setOnlyChanged] = useState(false);
  const [fill, setFill] = useState<{ to: string; from: string; add: string } | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const categories = useMemo(() => [...new Set(catalog.products.map((p) => p.category))], [catalog]);

  if (!staff || !hasPerm(staff, "catalog.manage")) return <div className="credit"><h2>Price table</h2><p className="muted">Sign in as a manager or owner to change prices. <a href="/login">Sign in</a></p></div>;

  const saved = (b: string, p: string) => catalog.pricebooks.find((x) => x.id === b)?.prices[p];
  const text = (b: string, p: string) => draft[b]?.[p] ?? show(saved(b, p));
  const changed = (b: string, p: string) => draft[b]?.[p] !== undefined && parsePrice(draft[b]![p]!) !== (saved(b, p) ?? null);
  const bad = (b: string, p: string) => draft[b]?.[p] !== undefined && parsePrice(draft[b]![p]!) === "bad";
  const all = books.flatMap((b) => catalog.products.map((p) => [b.id, p.id] as const));
  const changes = all.filter(([b, p]) => changed(b, p));
  const bads = all.filter(([b, p]) => bad(b, p));
  const rowChanged = (p: string) => books.some((b) => changed(b.id, p));
  const rows = catalog.products.filter((p) => (!cat || p.category === cat) && (!find.trim() || p.name.toLowerCase().includes(find.trim().toLowerCase())) && (!onlyChanged || rowChanged(p.id)));
  const type = (b: string, p: string, v: string) => setDraft((d) => ({ ...d, [b]: { ...(d[b] ?? {}), [p]: v } }));

  /** A whole column, for the rows shown: another column's price plus (or minus) an amount. Items with no price there are left alone. */
  function applyFill() {
    if (!fill) return;
    const add = Number(fill.add || "0");
    if (!Number.isFinite(add) || Math.abs(add) > 1000) return setMsg({ ok: false, text: "The amount to add is not a number." });
    const next: Record<string, string> = {};
    let n = 0;
    for (const p of rows) {
      const base = parsePrice(text(fill.from, p.id));
      if (base === null || base === "bad") continue;
      next[p.id] = Math.max(0, (base + Math.round(add * 100)) / 100).toFixed(2);
      n++;
    }
    setDraft((d) => ({ ...d, [fill.to]: { ...(d[fill.to] ?? {}), ...next } }));
    const name = (id: string) => books.find((b) => b.id === id)?.name ?? id;
    setMsg({ ok: true, text: `${name(fill.to)} filled for ${n} item${n === 1 ? "" : "s"}: ${name(fill.from)} ${add >= 0 ? "+" : "−"} ${Math.abs(add).toFixed(2)}. Check, then Save changes.` });
    setFill(null);
  }

  async function save() {
    if (busy || !changes.length || bads.length) return;
    setBusy(true); setMsg(null);
    const body: Record<string, Record<string, number | null>> = {};
    for (const [b, p] of changes) (body[b] ??= {})[p] = parsePrice(draft[b]![p]!) as number | null;
    const r = await staffFetch("/api/catalog/prices", { body: { books: body } });
    setBusy(false);
    if (!("res" in r)) return setMsg({ ok: false, text: `${r.problem} Nothing was saved.` });
    if (!r.res.ok) { const j = (await r.res.json().catch(() => ({}))) as { problems?: string[]; error?: string }; return setMsg({ ok: false, text: `Nothing was saved: ${j.problems?.join("; ") ?? priceRefusal(j.error) ?? j.error ?? r.res.status}` }); }
    setMsg({ ok: true, text: `Saved ${changes.length} price${changes.length === 1 ? "" : "s"}. They are live now.` });
    setDraft({});
    window.dispatchEvent(new Event("pos:catalog-refresh"));
  }

  return (
    <div className="credit prices wide editor pricetable">
      <h2>Price table</h2>
      {priceScopeNote(scope, catalog) && <p className="flash" role="note">{priceScopeNote(scope, catalog)}</p>}
      <p className="muted">Every item's price in every price list. Change any price, then press <b>Save changes</b>: everything goes in together. An empty box means the item has no price in that list ({books.filter((b) => b.id !== catalog.defaultPricebookId).map((b) => `${b.name}: ${b.missing === "hide" ? "not sold there" : "shown but cannot be ordered"}`).join("; ") || "not sold"}). 0 is a real price: free.</p>
      {msg && <div className={`flash ${msg.ok ? "" : "warn"}`} role="status">{msg.text}</div>}
      <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
        <input className="findbox" placeholder={`Search ${catalog.products.length} items`} value={find} onChange={(e) => setFind(e.target.value)} aria-label="Search items" style={{ flex: 1, minWidth: 160 }} />
        <select value={cat} onChange={(e) => setCat(e.target.value)} aria-label="Category"><option value="">All categories</option>{categories.map((c) => <option key={c}>{c}</option>)}</select>
        <label className="inline"><input type="checkbox" checked={onlyChanged} onChange={(e) => setOnlyChanged(e.target.checked)} /> Only changed</label>
        {books.length > 1 && <button className="secondary sm" onClick={() => setFill(fill ? null : { to: books[1]!.id, from: books[0]!.id, add: "0.30" })}>Fill a column…</button>}
      </div>
      {fill && (
        <div className="row pt-fill" style={{ gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          Set <select aria-label="Column to fill" value={fill.to} onChange={(e) => setFill({ ...fill, to: e.target.value })}>{books.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select>
          to <select aria-label="Column to copy from" value={fill.from} onChange={(e) => setFill({ ...fill, from: e.target.value })}>{books.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select>
          + <input aria-label="Amount to add" inputMode="decimal" style={{ width: 80 }} value={fill.add} onChange={(e) => setFill({ ...fill, add: e.target.value })} />
          for the {rows.length} item{rows.length === 1 ? "" : "s"} shown{cat ? ` (${cat})` : ""}.
          <button className="primary sm" disabled={fill.to === fill.from} onClick={applyFill}>Fill</button>
          <span className="muted">(A minus amount lowers it. Pick a category first to fill only that.)</span>
        </div>
      )}
      <div className="editor-bar">
        <span>{changes.length ? <b>{changes.length} price{changes.length === 1 ? "" : "s"} not saved</b> : "No changes yet"}{bads.length ? <span className="muted"> · {bads.length} price{bads.length === 1 ? " is" : "s are"} not a number</span> : null}</span>
        <span>
          {changes.length > 0 && <button className="secondary sm" onClick={() => setDraft({})}>Undo all</button>}{" "}
          <button className="primary sm" disabled={busy || !changes.length || bads.length > 0} onClick={() => void save()}>{busy ? "Saving…" : "Save changes"}</button>
        </span>
      </div>
      <div className="pt-wrap">
        <table className="pt">
          <thead>
            <tr><th>Item</th>{books.map((b) => <th key={b.id}>{b.name}{b.id === catalog.defaultPricebookId ? " (default)" : ""}<small>{usedBy(b.id).join(", ") || "no dining option yet"}</small></th>)}</tr>
          </thead>
          <tbody>
            {rows.length === 0 && <tr><td colSpan={books.length + 1} className="muted">No items match.</td></tr>}
            {rows.map((p) => (
              <tr key={p.id} className={rowChanged(p.id) ? "changed" : ""}>
                <th scope="row">{p.name}<small>{p.category}</small></th>
                {books.map((b) => (
                  <td key={b.id} className={changed(b.id, p.id) ? "changed" : ""}>
                    <input inputMode="decimal" value={text(b.id, p.id)} placeholder={b.id === catalog.defaultPricebookId ? "no price" : b.missing === "hide" ? "not sold" : "no price"} aria-label={`${p.name}, ${b.name} price`} aria-invalid={bad(b.id, p.id)} onChange={(e) => type(b.id, p.id, e.target.value)} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p><a href="/prices">← Back to Prices</a></p>
    </div>
  );
}
