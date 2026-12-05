import { useState } from "react";
import { formatMoney, type Catalog } from "@pos/core";
import { staffFetch } from "../auth";

const TZ = "+08:00";
const stamp = (d: number) => new Date(d).toLocaleString("en-SG", { timeZone: "Asia/Singapore", dateStyle: "medium", timeStyle: "short" });

/**
 * Price changes from a date (TengSern, 5 Dec 2026): a new price that starts at a later moment and then stays (unlike a promotion, which
 * ends). Until then the current price applies; from that moment every till, kiosk and the online shop use the new one, also offline.
 */
export function PriceChangesPanel({ catalog }: { catalog: Catalog }) {
  const [open, setOpen] = useState(false);
  const [productId, setProductId] = useState("");
  const [bookId, setBookId] = useState(catalog.defaultPricebookId);
  const [price, setPrice] = useState("");
  const [from, setFrom] = useState("");
  const [msg, setMsg] = useState("");
  const list = [...(catalog.priceChanges ?? [])].sort((a, b) => a.from - b.from);
  const name = (id: string) => catalog.products.find((p) => p.id === id)?.name ?? id;
  const book = (id: string) => catalog.pricebooks.find((b) => b.id === id)?.name ?? id;
  const ok = productId && bookId && /^\d+(\.\d{1,2})?$/.test(price) && from && Date.parse(`${from}${TZ}`) > Date.now();
  const reset = () => { setOpen(false); setProductId(""); setPrice(""); setFrom(""); };

  async function save() {
    const r = await staffFetch("/api/catalog/price-changes", { method: "PUT", body: { productId, pricebookId: bookId, priceCents: Math.round(Number(price) * 100), from: Date.parse(`${from}${TZ}`) } });
    if (!("res" in r)) return setMsg(r.problem);
    const j = (await r.res.json().catch(() => ({}))) as { problems?: string[]; error?: string };
    if (!r.res.ok) return setMsg(`Not saved: ${j.problems?.join("; ") ?? j.error ?? "check the details"}.`);
    setMsg(`${name(productId)} will be ${formatMoney(Math.round(Number(price) * 100))} in ${book(bookId)} from ${stamp(Date.parse(`${from}${TZ}`))}.`);
    reset(); window.dispatchEvent(new Event("pos:catalog-refresh"));
  }
  async function cancel(id: string) {
    const r = await staffFetch(`/api/catalog/price-changes/${encodeURIComponent(id)}`, { method: "DELETE" });
    if ("res" in r && r.res.ok) { setMsg("Price change cancelled."); window.dispatchEvent(new Event("pos:catalog-refresh")); }
  }

  return (
    <div style={{ marginTop: 24 }}>
      <h3>Price changes from a date</h3>
      <p className="muted">A new price that starts on a date and then stays (Singapore time). Until then the current price applies. For a price that ends again, use a promotional price.</p>
      {msg && <div className="flash">{msg}</div>}
      {list.length === 0 && <p className="muted">No price changes waiting.</p>}
      {list.map((c) => (
        <div className="row" key={c.id} style={{ alignItems: "center" }}>
          <span style={{ flex: 1 }}><b>{name(c.productId)}</b> · {formatMoney(catalog.pricebooks.find((b) => b.id === c.pricebookId)?.prices[c.productId] ?? 0)} → <b>{formatMoney(c.priceCents)}</b>
            <small className="muted" style={{ display: "block" }}>{book(c.pricebookId)} · from {stamp(c.from)}</small></span>
          <button className="secondary sm" onClick={() => void cancel(c.id)}>Cancel</button>
        </div>
      ))}
      {!open ? <button className="secondary sm" onClick={() => setOpen(true)}>New price change</button> : (
        <div className="editor">
          <div className="row">
            <label className="field">Item<select value={productId} onChange={(e) => setProductId(e.target.value)}><option value="">Choose an item</option>{catalog.products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
            <label className="field">Price list<select value={bookId} onChange={(e) => setBookId(e.target.value)}>{catalog.pricebooks.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
          </div>
          <div className="row">
            <label className="field">New price (S$)<input inputMode="decimal" value={price} placeholder={productId ? ((catalog.pricebooks.find((b) => b.id === bookId)?.prices[productId] ?? 0) / 100).toFixed(2) : ""} onChange={(e) => setPrice(e.target.value.replace(/[^\d.]/g, ""))} /></label>
            <label className="field">From<input type="datetime-local" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
          </div>
          <div className="row"><button className="primary sm" disabled={!ok} onClick={() => void save()}>Save</button><button className="secondary sm" onClick={reset}>Cancel</button></div>
        </div>
      )}
    </div>
  );
}
