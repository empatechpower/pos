import { useEffect, useMemo, useState } from "react";
import { findPriceColumns, formatMoney, mapItemColumns, orderTypeGroups, importExceptions, parseCsv, parseXlsx, pricesLookLikeCents, rowsToItems, type Catalog, type ImportItem, type ImportProblem, type ItemField } from "@pos/core";
import { staffFetch } from "../auth";
import { ItemGroups } from "./ItemGroups";

interface Preview { applied: boolean; counts: { new: number; change: number; same: number; problems: number }; items: Array<{ row: number; name: string; what: "new" | "change"; changes: string[] }>; problems: ImportProblem[]; /** Items whose container deposit the import turns on (the new name says BCRS), and those whose name lost BCRS while the deposit is on. */ depositOn?: Array<{ row: number; name: string }>; depositReview?: Array<{ row: number; name: string }>; depositOff?: boolean }
const FIELD: Record<ItemField, string> = { name: "Name", variant: "Size or variation", description: "Description", category: "Category", subcategory: "Subcategory", price: "Price", barcode: "Barcode", sku: "SKU", cost: "Cost", stock: "In stock", low: "Low-stock level", unit: "Unit", types: "Order type of the price", soldas: "Order types it is sold under", addons: "Add-on sets" };

/**
 * Bring a merchant's item list in from a spreadsheet (Excel or CSV), and keep what each item costs beside what it sells for.
 * The file is read on this device and never uploaded as a file: only the rows it holds are sent. Nothing changes until the
 * merchant has seen what the import would do and pressed the button; an import never deletes anything.
 */
export function ImportPanel({ catalog, outletId, onChanged }: { catalog: Catalog; outletId: string; onChanged?: () => void }) {
  const [table, setTable] = useState<string[][] | null>(null);
  const [fileName, setFileName] = useState("");
  const [cents, setCents] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  // One answer for every item whose name lost "BCRS": off only when ticked (kickoff specification C5.2).
  const [depositOff, setDepositOff] = useState(false);
  const [keepCat, setKeepCat] = useState(false);
  /** Set after each import, so the list of kept rows is read again. */
  const [keptAt, setKeptAt] = useState(0);

  const cols = useMemo(() => (table ? mapItemColumns(table[0] ?? []) : {}), [table]);
  // Price columns that name a price list ("Price [Take away]"), apart from the one read as the price.
  const priceCols = useMemo(() => (table ? findPriceColumns(table[0] ?? []).filter((c) => c.col !== cols.price) : []), [table, cols]);
  // A file that prices an item once per group of order types (Waffle's export): which order type holds the main prices.
  const types = useMemo(() => (table ? orderTypeGroups(table, cols) : { bases: [] as string[], main: null }), [table, cols]);
  const [mainType, setMainType] = useState<string | null>(null);
  useEffect(() => { setMainType(null); }, [table]);
  const main = mainType ?? types.main ?? undefined;
  const read = useMemo(() => (table ? rowsToItems(table, cols, { cents, priceColumns: priceCols, mainType: main }) : { items: [] as ImportItem[], problems: [] as ImportProblem[], notes: [] as ImportProblem[] }), [table, cols, cents, priceCols, main]);
  const sized = read.items.filter((i) => i.sizes);

  async function choose(f: File | undefined) {
    setPreview(null); setMsg(""); setTable(null);
    if (!f) return;
    setFileName(f.name);
    try {
      const t = /\.(xlsx|xlsm)$/i.test(f.name) ? await parseXlsx(new Uint8Array(await f.arrayBuffer())) : parseCsv(await f.text());
      if (t.length < 2) return setMsg("That file has no rows under its headings.");
      setTable(t);
      setCents(pricesLookLikeCents(t, mapItemColumns(t[0]!).price));
    } catch (e) {
      setMsg(/\.xls$/i.test(f.name) ? "That is the old Excel format (.xls). Open it in Excel and save it as .xlsx or CSV." : `That file could not be read (${(e as Error).message}). Save it as .xlsx or CSV and try again.`);
    }
  }
  async function send(apply: boolean, keep = keepCat) {
    setBusy(true); setMsg("");
    // What cannot go in is kept in full with the import (Kickoff C3.19): the rows with a problem, and the items the file sells only elsewhere.
    // An item the menu refused is kept with every one of its rows (each size is a row of its own in the file).
    const allRows = (row: number): number[] => {
      const name = read.items.find((i) => i.row === row)?.name;
      if (!table || !name || cols.name === undefined) return [row];
      const found = table.flatMap((r, i) => (i > 0 && String(r[cols.name!] ?? "").replace(/\s+/g, " ").trim().slice(0, 80) === name ? [i + 1] : []));
      return found.includes(row) ? found : [row, ...found];
    };
    const left = apply && table ? importExceptions(table, [...read.problems, ...read.notes.filter((n) => n.out), ...(preview?.problems ?? []).filter((x) => x.row !== 1).map((x) => ({ ...x, rows: allRows(x.row) }))]) : [];
    const r = await staffFetch("/api/catalog/import", { body: { rows: read.items, apply, outletId, ...(keep ? { keepCategory: true } : {}), ...(apply && depositOff ? { depositOff: true } : {}), ...(apply ? { exceptions: left, fileName } : {}) } });
    setBusy(false);
    if (!("res" in r)) return setMsg(r.problem);
    const j = (await r.res.json().catch(() => ({}))) as Preview & { error?: string; problems?: unknown; kept?: number };
    if (!r.res.ok) return setMsg(r.res.status === 403 ? "Only someone who manages the menu can import items." : `Not imported: ${Array.isArray(j.problems) ? (j.problems as unknown as Array<string | ImportProblem>).slice(0, 3).map((x) => (typeof x === "string" ? x : x.text)).join("; ") : j.error ?? "check the file"}.`);
    setPreview(j);
    if (apply) {
      const on = j.depositOn?.length ?? 0, rev = j.depositReview?.length ?? 0;
      const deposit = `${on ? ` Container deposit turned ON for ${on} item${on === 1 ? "" : "s"} now named BCRS.` : ""}${rev ? ` Container deposit ${j.depositOff ? "turned OFF" : "left ON"} for ${rev} item${rev === 1 ? "" : "s"} no longer named BCRS${j.depositOff ? "" : ": check them under Prices"}.` : ""}`;
      setMsg(`Done: ${j.counts.new} item${j.counts.new === 1 ? "" : "s"} added, ${j.counts.change} changed.${deposit}${j.kept ? ` ${j.kept} row${j.kept === 1 ? " was" : "s were"} not imported and ${j.kept === 1 ? "is" : "are"} kept below, under "Not imported yet".` : ""}`); setKeptAt(Date.now()); setTable(null); setFileName(""); setDepositOff(false); setKeepCat(false); onChanged?.();
    }
  }
  // Row 1 is the heading row: a problem there is about a whole column (a price list that does not exist), not about an item.
  const columns = (preview?.problems ?? []).filter((x) => x.row === 1);
  const movers = (preview?.items ?? []).filter((i) => i.changes.some((c) => c.startsWith("category:"))).length;
  const problems = [...read.problems, ...(preview?.problems ?? []).filter((x) => x.row !== 1)].sort((a, b) => a.row - b.row);
  const found = [...(Object.keys(cols) as ItemField[]).map((f) => `${FIELD[f]} = "${table?.[0]?.[cols[f]!] ?? ""}"`), ...priceCols.map((c) => `${c.label} price = "${table?.[0]?.[c.col] ?? ""}"`)];
  const sizesOf = (row: number) => read.items.find((i) => i.row === row)?.sizes;

  return (
    <div style={{ marginTop: 24 }}>
      <h3>Import items from a spreadsheet</h3>
      <p className="muted">For a long item list. Use an Excel file (.xlsx) or a CSV with a heading row. It needs a <b>Name</b> and a <b>Price</b> column, and may have Category, Barcode or SKU, Cost, In stock and Low stock. An item with several barcodes has them all in its Barcode cell, separated by commas or semicolons. The name can be in any language, or two together (Thai Wanton Mee 泰式云吞面). For a menu it may also have a <b>Description</b>, a <b>Size</b> column, and a price for each of your price lists in a column named like <b>Price [Take away]</b>. Rows with the same name and different sizes become one item with those sizes. An export from Loyverse or Square works as it is. An item already here is recognised by its barcode, or else by its exact name, and is updated; nothing is ever deleted. You will see what will happen before anything changes.</p>
      <input type="file" accept=".xlsx,.xlsm,.csv,.txt,text/csv" aria-label="Spreadsheet of items" onChange={(e) => { void choose(e.target.files?.[0]); e.target.value = ""; }} />
      {table && (
        <>
          <p><b>{fileName}</b>: {table.length - 1} row{table.length === 2 ? "" : "s"}. Columns found: {found.join(", ") || "none"}.</p>
          {cols.price !== undefined && (
            <div className="choices" role="group" aria-label="Prices in the file are in" style={{ margin: "6px 0" }}>
              <span className="muted">The prices in the file are in </span>
              <button type="button" className={!cents ? "selected" : ""} aria-pressed={!cents} onClick={() => { setCents(false); setPreview(null); }}>dollars (12.50)</button>
              <button type="button" className={cents ? "selected" : ""} aria-pressed={cents} onClick={() => { setCents(true); setPreview(null); }}>cents (1250)</button>
              {read.items[0] && <span className="muted"> so {read.items[0].name} is {formatMoney(read.items[0].priceCents)}.</span>}
            </div>
          )}
          {types.bases.length > 1 && (
            <div className="choices" role="group" aria-label="Main prices are the ones for" style={{ margin: "6px 0" }}>
              <span className="muted">This file prices an item by order type. The main prices are the ones for </span>
              {types.bases.map((b) => <button type="button" key={b} className={b === main ? "selected" : ""} aria-pressed={b === main} onClick={() => { setMainType(b); setPreview(null); }}>{b}</button>)}
              <span className="muted"> Another order type with its own prices goes to the price list of the same name; make that price list first.</span>
            </div>
          )}
          {read.items.some((i) => i.openPrice) && <p className="muted">{read.items.filter((i) => i.openPrice).length} item{read.items.filter((i) => i.openPrice).length === 1 ? " has" : "s have"} no price in the file (VARIABLE): {read.items.filter((i) => i.openPrice).slice(0, 4).map((i) => i.name).join(", ")}. The cashier will type the price at each sale.</p>}
          {sized.length > 0 && <p className="muted">{sized.length} item{sized.length === 1 ? " has" : "s have"} sizes, for example <b>{sized[0]!.name}</b>: {sized[0]!.sizes!.map((z) => `${z.name} ${formatMoney(z.priceCents)}`).join(", ")}.</p>}
          {read.notes.slice(0, 20).map((n, k) => <p key={k} className="muted" style={{ fontSize: 13 }}>Row {n.row}: {n.text}</p>)}
          {cols.stock !== undefined && <p className="muted">The "In stock" figures are counted into outlet <b>{outletId}</b>, as a stocktake.</p>}
          {!preview && <div className="row"><button className="primary sm" disabled={busy || read.items.length === 0} onClick={() => void send(false)}>{busy ? "Checking…" : `Check ${read.items.length} item${read.items.length === 1 ? "" : "s"}`}</button><button className="secondary sm" onClick={() => { setTable(null); setFileName(""); }}>Cancel</button></div>}
        </>
      )}
      {preview && !preview.applied && table && (
        <div className="editor">
          <p><b>{preview.counts.new}</b> new, <b>{preview.counts.change}</b> changed, {preview.counts.same} already as in the file{problems.length ? <>, <b style={{ color: "var(--danger, #b00020)" }}>{problems.length} row{problems.length === 1 ? "" : "s"} left out</b></> : ""}.</p>
          {preview.items.slice(0, 60).map((i) => <div key={i.row} className="muted" style={{ fontSize: 13 }}>Row {i.row}: <b>{i.name}</b> {i.what === "new" ? `is new${sizesOf(i.row) ? `, with ${sizesOf(i.row)!.length} sizes` : ""}` : `changes (${i.changes.join("; ")})`}</div>)}
          {preview.counts.new + preview.counts.change > 60 && <div className="muted" style={{ fontSize: 13 }}>and {preview.counts.new + preview.counts.change - Math.min(60, preview.items.length)} more.</div>}
          {(keepCat || movers > 0) && (
            <label style={{ fontSize: 13, display: "block", marginTop: 8 }}><input type="checkbox" checked={keepCat} disabled={busy} onChange={(e) => { setKeepCat(e.target.checked); void send(false, e.target.checked); }} /> Keep items that are already on the menu in their present category{movers > 0 ? <> (the file would move at least <b>{movers}</b> to another category)</> : ""}. New items go where the file's other items of that category already are.</label>
          )}
          {(preview.depositOn?.length ?? 0) > 0 && (
            <p style={{ fontSize: 13, marginTop: 8 }}>The container deposit (S$0.10 each) will be turned <b>ON</b> for {preview.depositOn!.length} item{preview.depositOn!.length === 1 ? "" : "s"} whose new name says BCRS: {preview.depositOn!.slice(0, 20).map((x) => x.name).join(", ")}{preview.depositOn!.length > 20 ? ` and ${preview.depositOn!.length - 20} more` : ""}.</p>
          )}
          {(preview.depositReview?.length ?? 0) > 0 && (
            <div className="editor" style={{ marginTop: 8 }}>
              <p style={{ fontSize: 13 }}><b>{preview.depositReview!.length} item{preview.depositReview!.length === 1 ? "" : "s"}</b> will no longer have BCRS in the name, and the container deposit is ON for {preview.depositReview!.length === 1 ? "it" : "them"}: {preview.depositReview!.slice(0, 20).map((x) => x.name).join(", ")}{preview.depositReview!.length > 20 ? ` and ${preview.depositReview!.length - 20} more` : ""}.</p>
              <label style={{ fontSize: 13 }}><input type="checkbox" checked={depositOff} onChange={(e) => setDepositOff(e.target.checked)} /> Turn the S$0.10 deposit OFF for {preview.depositReview!.length === 1 ? "this item" : `these ${preview.depositReview!.length} items`}. Left unticked, the deposit stays ON.</label>
            </div>
          )}
          <div className="row" style={{ marginTop: 8 }}>
            <button className="primary sm" disabled={busy || preview.counts.new + preview.counts.change === 0} onClick={() => void send(true)}>{busy ? "Importing…" : `Import ${preview.counts.new + preview.counts.change} item${preview.counts.new + preview.counts.change === 1 ? "" : "s"}`}</button>
            <button className="secondary sm" disabled={busy} onClick={() => { setPreview(null); setTable(null); setFileName(""); }}>Cancel</button>
          </div>
        </div>
      )}
      {table && columns.map((c, k) => <p key={k} className="error" style={{ fontSize: 13 }}>{c.text}</p>)}
      {table && problems.length > 0 && (
        <details open={problems.length <= 12}>
          <summary className="error">{problems.length} row{problems.length === 1 ? "" : "s"} cannot be imported. The others still can.</summary>
          {problems.slice(0, 200).map((p, n) => <div key={n} className="muted" style={{ fontSize: 13 }}>Row {p.row}: {p.text}</div>)}
        </details>
      )}
      {msg && <div className="flash" role="status">{msg}</div>}
      <KeptRows at={keptAt} />
      <CostsTable catalog={catalog} />
    </div>
  );
}

/**
 * Rows an import could not take, kept exactly as the file had them (Kickoff C3.19). They are not on the menu and cannot be sold.
 * Each stays here until someone adds the item by hand, or fixes the file and imports it again, and marks the row done.
 */
function KeptRows({ at }: { at: number }) {
  const [rows, setRows] = useState<Array<{ id: string; fileName: string; row: number; reason: string; raw: Record<string, string>; at: number }>>([]);
  const [msg, setMsg] = useState("");
  const load = async () => { const r = await staffFetch("/api/catalog/import/exceptions"); if ("res" in r && r.res.ok) setRows(((await r.res.json()) as { exceptions: typeof rows }).exceptions); };
  useEffect(() => { void load(); }, [at]);
  if (!rows.length) return null;
  const done = async (id: string) => {
    setMsg("");
    const r = await staffFetch(`/api/catalog/import/exceptions/${id}/done`, { method: "POST", body: {} });
    if (!("res" in r) || !r.res.ok) return setMsg("Not saved. Try again.");
    setRows((cur) => cur.filter((x) => x.id !== id));
  };
  return (
    <details style={{ marginTop: 16 }}>
      <summary><b>Not imported yet: {rows.length} row{rows.length === 1 ? "" : "s"}</b> <span className="muted">kept from your files, not on the menu</span></summary>
      <p className="muted" style={{ fontSize: 13 }}>These rows could not be imported. Everything the file said about them is kept here, so nothing is lost. Add the item by hand, or fix the file and import it again; then press Done.</p>
      {rows.map((x) => (
        <details key={x.id} className="editor" style={{ marginTop: 6 }}>
          <summary style={{ fontSize: 13 }}>{x.fileName || "File"}, row {x.row}: {x.reason}</summary>
          <table style={{ fontSize: 13, margin: "6px 0" }}><tbody>{Object.entries(x.raw).map(([k, v]) => <tr key={k}><td className="muted" style={{ paddingRight: 12, verticalAlign: "top" }}>{k}</td><td>{v}</td></tr>)}</tbody></table>
          <button className="secondary sm" onClick={() => void done(x.id)}>Done</button>
        </details>
      ))}
      {msg && <p className="error" role="alert">{msg}</p>}
    </details>
  );
}

/** What each item costs the shop, beside its price: the margin on every item at a glance. Only for staff who manage the menu. */
function CostsTable({ catalog }: { catalog: Catalog }) {
  const [costs, setCosts] = useState<Record<string, number> | null>(null);
  const [typed, setTyped] = useState<Record<string, string>>({});
  // What happened to the last cost saved, shown on that item's own row.
  const [done, setDone] = useState<{ id: string; text: string; bad?: boolean } | null>(null);
  const load = async () => { const r = await staffFetch("/api/catalog/costs"); if ("res" in r && r.res.ok) setCosts(((await r.res.json()) as { costs: Record<string, number> }).costs); };
  useEffect(() => { void load(); }, [catalog.version]);
  if (!costs) return null;
  const prices = catalog.pricebooks.find((b) => b.id === catalog.defaultPricebookId)?.prices ?? {};
  const save = async (id: string) => {
    if (typed[id] === undefined) return;
    const t = typed[id]!.trim();
    const c = t === "" ? null : Math.round(Number(t) * 100);
    if (c !== null && (!Number.isInteger(c) || c < 0)) return setDone({ id, text: "Type an amount such as 9.80.", bad: true });
    const r = await staffFetch(`/api/catalog/products/${encodeURIComponent(id)}/cost`, { method: "PUT", body: { costCents: c } });
    // Not saved: what was typed stays in the box, to try again.
    if (!("res" in r) || !r.res.ok) return setDone({ id, text: "Not saved. Try again.", bad: true });
    await load();
    setTyped((x) => { const { [id]: _gone, ...rest } = x; return rest; });
    setDone({ id, text: c === null ? "Cost removed" : "Saved" });
  };
  const count = (items: Catalog["products"]) => items.filter((p) => costs[p.id] !== undefined).length;
  return (
    <>
      <h4 id="prices-costs" style={{ marginTop: 16, marginBottom: 0 }}>Cost and margin</h4>
      <p className="muted">What you pay for one of each item. It is shown only to staff who manage the menu, never to customers. {count(catalog.products)} of {catalog.products.length} items have a cost. Open a category, type a cost and press Enter.</p>
      <ItemGroups catalog={catalog} note={(items) => `${count(items)} of ${items.length} have a cost`} head={<div className="costrow head" aria-hidden="true"><span>Item</span><span>Price</span><span>Cost</span><span>Margin</span><span /></div>}>
        {(p) => {
          const price = prices[p.id]; const cost = costs[p.id];
          const margin = price !== undefined && cost !== undefined && price > 0 ? Math.round(((price - cost) / price) * 1000) / 10 : null;
          const changed = typed[p.id] !== undefined;
          return (
            <div className="costrow" key={p.id}>
              <span className="nm">{p.name}</span>
              <span className="num">{price === undefined ? <span className="muted">no price</span> : formatMoney(price)}</span>
              <input inputMode="decimal" aria-label={`Cost of ${p.name}`} placeholder="0.00" value={typed[p.id] ?? (cost === undefined ? "" : (cost / 100).toFixed(2))} onChange={(e) => { setDone(null); setTyped({ ...typed, [p.id]: e.target.value.replace(/[^0-9.]/g, "") }); }} onKeyDown={(e) => { if (e.key === "Enter") void save(p.id); }} />
              <span className={`num${margin !== null && margin < 0 ? " bad" : ""}`}>{margin === null ? <span className="muted">–</span> : `${margin}%`}</span>
              <span className="act">{changed ? <button className="primary sm" onClick={() => void save(p.id)}>Save</button> : done?.id === p.id && !done.bad ? <span className="ok" role="status">{done.text}</span> : null}</span>
              {done?.id === p.id && done.bad && <span className="why" role="alert">{done.text}</span>}
            </div>
          );
        }}
      </ItemGroups>
    </>
  );
}
