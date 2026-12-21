import { useState } from "react";
import { BARCODE, BARCODES_MAX, codesOf, formatMoney, menuFor, splitBarcodes, type Catalog, type MenuEntry, type OptionChoice, type OptionGroup } from "@pos/core";
import { authHeader, staffFetch } from "../auth";
import { refreshReference } from "../sync";
import { ProtoModal } from "../proto/ProtoDialog";

/**
 * Manage item (long-press an item on the till): its description, a sold-out switch, its photo, and its price in each price list
 * (a price list can serve several dining options, and says so). Changes go to the shop's menu at once. Someone who may not change the
 * menu sees the same facts with nothing to change (readOnly).
 */
export function ManageItem({ item, catalog, outletId, channels, onClose, readOnly }: { item: MenuEntry; catalog: Catalog; outletId: string; channels: Array<{ id: string; name: string }>; onClose: () => void; readOnly?: boolean }) {
  const product = catalog.products.find((p) => p.id === item.id) ?? item;
  const [desc, setDesc] = useState(product.description ?? "");
  // The item's barcodes: as many as it needs (the same drink from different origins has a different code on each). The first is its main one.
  const [codes, setCodes] = useState<string[]>(() => codesOf(product));
  const [entry, setEntry] = useState("");
  const savedCodes = codesOf(product);
  const codesChanged = codes.length !== savedCodes.length || codes.some((c, i) => c !== savedCodes[i]);
  /** What is in the box goes onto the list. Several at once are fine (pasted, or separated by commas or spaces). A scanner types one and presses Enter. */
  const addCodes = () => {
    const typed = splitBarcodes(entry);
    if (!typed.length) return;
    const wrong = typed.find((c) => !BARCODE.test(c));
    if (wrong !== undefined) return setMsg(`"${wrong}" is not a barcode: 3 to 40 letters, digits, dots or dashes.`);
    const next = [...codes];
    for (const c of typed) if (!next.some((x) => x.toLowerCase() === c.toLowerCase())) next.push(c);
    if (next.length > BARCODES_MAX) return setMsg(`An item can carry at most ${BARCODES_MAX} barcodes.`);
    setMsg(next.length === codes.length ? "That barcode is already on this item." : "");
    setCodes(next); setEntry("");
  };
  const saveCodes = async () => {
    let also: Array<{ code: string; name: string }> = [];
    await run("Barcodes", async () => {
      const r = await staffFetch(`/api/catalog/products/${encodeURIComponent(item.id)}/barcode`, { method: "PUT", body: { barcodes: codes } });
      if (!("res" in r)) return r;
      const j = (await r.res.clone().json().catch(() => ({}))) as { problems?: string[]; alsoOn?: Array<{ code: string; name: string }> };
      if (r.res.status === 400 && j.problems?.[0]) return { problem: j.problems[0] };
      also = j.alsoOn ?? [];
      return r.res;
    });
    // The same code on another item is allowed; whoever saved it is told, so a slip of the hand is noticed.
    if (also.length) setMsg(`Barcodes saved. ${also.slice(0, 3).map((a) => `${a.code} is also on ${a.name}`).join("; ")}${also.length > 3 ? `; and ${also.length - 3} more` : ""}. When it is scanned, the till will ask which item.`);
  };
  const [soldOut, setSoldOut] = useState(!!product.soldOut);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  // Each price list this item is sold from, with the dining options that use it.
  const lists = new Map<string, { id: string; name: string; channels: string[]; cents: number }>();
  for (const c of channels) {
    const e = menuFor(catalog, { outletId, channelId: c.id }).find((x) => x.id === item.id);
    if (!e) continue;
    const book = catalog.pricebooks.find((b) => b.id === e.pricebookId);
    const l = lists.get(e.pricebookId) ?? { id: e.pricebookId, name: book?.name ?? "Prices", channels: [], cents: e.priceCents };
    l.channels.push(c.name);
    lists.set(e.pricebookId, l);
  }
  const [prices, setPrices] = useState<Record<string, string>>(() => Object.fromEntries([...lists.values()].map((l) => [l.id, (l.cents / 100).toFixed(2)])));

  async function run(label: string, fn: () => Promise<Response | { problem: string } | null>) {
    setBusy(true); setMsg("");
    const r = await fn();
    setBusy(false);
    if (!r) return setMsg("Could not reach the server. Nothing was changed.");
    if ("problem" in r) return setMsg(r.problem);
    if (r.status === 403) return setMsg("This account isn't allowed to change the menu.");
    if (!r.ok) return setMsg("That was not saved.");
    setMsg(`${label} saved.`);
    await refreshReference();
    // The till on this device shows the change at once (it otherwise looks every half minute).
    window.dispatchEvent(new Event("pos:catalog-refresh"));
  }
  const save = (body: object) => run("Item", async () => { const r = await staffFetch("/api/catalog/products", { method: "POST", body: { id: item.id, name: product.name, category: product.category, pointsExempt: product.pointsExempt, ...body } }); return "res" in r ? r.res : r; });

  // One option sold out inside a group ("86" one milk, one protein) without leaving the till. An option that stands for a menu item
  // (a set's part) follows that item, so it is not switched here. An add-on can be switched on every item that offers it at once.
  const groups: OptionGroup[] = product.options ?? [];
  const [everywhere, setEverywhere] = useState(true);
  const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
  const others = (g: OptionGroup, c: OptionChoice) => (g.variant ? [] : catalog.products.filter((x) => x.id !== product.id && (x.options ?? []).some((h) => !h.variant && same(h.name, g.name) && h.choices.some((d) => !d.productId && same(d.name, c.name)))));
  const setChoice = (g: OptionGroup, c: OptionChoice, out: boolean) => run(out ? `${c.name} sold out:` : `${c.name} back on sale:`, async () => {
    const flip = (list: OptionGroup[], own: boolean) => list.map((h) => ((own ? h.id === g.id : !h.variant && same(h.name, g.name)) ? { ...h, choices: h.choices.map((d) => ((own ? d.id === c.id : !d.productId && same(d.name, c.name)) ? { ...d, soldOut: out || undefined } : d)) } : h));
    const todo = [{ x: product, own: true }, ...(everywhere ? others(g, c).map((x) => ({ x, own: false })) : [])];
    let last: Response | { problem: string } | null = null;
    for (const [i, { x, own }] of todo.entries()) {
      const r = await staffFetch("/api/catalog/products", { method: "POST", body: { id: x.id, name: x.name, category: x.category, pointsExempt: x.pointsExempt, options: flip(x.options ?? [], own) } });
      last = "res" in r ? r.res : r;
      if (!last || "problem" in last || !last.ok) return i > 0 ? { problem: `Saved on ${i} of ${todo.length} items. It stopped at ${x.name}: tap again to finish.` } : last;
    }
    return last;
  });
  const optionRows = groups.filter((g) => g.choices.length).map((g) => (
    <div key={g.id}>
      <div className="row"><span><strong>{g.name}</strong></span></div>
      {g.choices.map((c) => {
        const n = everywhere ? others(g, c).length : 0;
        return (
          <div className="row" key={c.id}>
            <span>{c.name}{c.soldOut && !c.productId ? <small className="error"> · sold out</small> : null}</span>
            {c.productId ? <small className="muted">Follows the item it stands for</small>
              : readOnly ? <strong>{c.soldOut ? "Sold out" : "On sale"}</strong>
              : <button className={c.soldOut ? "selected" : ""} disabled={busy} aria-label={`${g.name}: ${c.name}`} onClick={() => void setChoice(g, c, !c.soldOut)}>{c.soldOut ? "Sold out (tap to put back)" : "On sale (tap to mark sold out)"}{n ? ` · and ${n} other item${n === 1 ? "" : "s"}` : ""}</button>}
          </div>
        );
      })}
    </div>
  ));
  const optionPart = groups.some((g) => g.choices.length) ? (
    <>
      <h3>Options</h3>
      {!readOnly && groups.some((g) => !g.variant) && <label className="row"><span>Switch an add-on on every item that offers it<br /><small className="muted">Same group name and option name. Sizes and variations change on this item only.</small></span><input type="checkbox" aria-label="Switch an add-on on every item that offers it" checked={everywhere} onChange={(e) => setEverywhere(e.target.checked)} /></label>}
      {optionRows}
    </>
  ) : null;

  if (readOnly) return (
    <ProtoModal title={`Manage · ${item.name}`} wide onClose={onClose}>
      <p className="muted">{product.description || "No description for this item."}</p>
      {savedCodes.length > 0 && <div className="row"><span>{savedCodes.length > 1 ? `Barcodes or SKUs (${savedCodes.length})` : "Barcode or SKU"}</span><span className="codes-read">{savedCodes.join(", ")}</span></div>}
      <div className="row"><span>Availability</span><strong>{product.soldOut ? "Sold out" : "On sale"}</strong></div>
      {optionPart}
      <h3>Price</h3>
      {[...lists.values()].map((l) => <div className="row" key={l.id}><span>{l.channels.join(", ")}<small className="muted"> · {l.name}</small></span><strong>{formatMoney(l.cents)}</strong></div>)}
      {lists.size === 0 && <p className="muted">This item is not priced in any dining option here.</p>}
      <p className="connectionnote">Only a manager or the owner can change an item, its price, or mark it sold out.</p>
      <div className="actions"><button className="primary" onClick={onClose}>Done</button></div>
    </ProtoModal>
  );

  return (
    <ProtoModal title={`Manage · ${item.name}`} wide onClose={onClose}>
      {msg && <div className="error warn" role="status">{msg}</div>}
      <div className="field">
        <span>Barcodes or SKUs{codes.length ? ` (${codes.length})` : ""}</span>
        {codes.length > 0 && <ul className="codes" aria-label="This item's barcodes">
          {codes.map((c, i) => (
            <li key={c}>
              <span className="code">{c}</span>
              {i === 0 ? <small className="muted" title="The code a receipt prints">main</small> : <button className="secondary sm" disabled={busy} title="Make this the code a receipt prints" onClick={() => setCodes([c, ...codes.filter((x) => x !== c)])}>Make main</button>}
              <button className="secondary sm" disabled={busy} aria-label={`Remove ${c}`} onClick={() => setCodes(codes.filter((x) => x !== c))}>Remove</button>
            </li>
          ))}
        </ul>}
        <div className="codes-add">
          <input value={entry} aria-label="Add a barcode or SKU" placeholder={codes.length ? "Scan or type another code" : "Scan or type the code"} autoComplete="off" onChange={(e) => setEntry(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addCodes(); } }} />
          <button className="secondary" disabled={busy || !entry.trim()} onClick={addCodes}>Add</button>
        </div>
        <small className="muted">An item can have as many as it needs. The same code can be on another item too: the till then asks which one.</small>
      </div>
      <div className="actions" style={{ justifyContent: "flex-start" }}><button disabled={busy || !codesChanged || !!entry.trim()} title={entry.trim() ? "Press Add first, or clear the box" : undefined} onClick={() => void saveCodes()}>Save barcodes</button></div>
      <label className="field">Description<textarea rows={2} maxLength={200} value={desc} onChange={(e) => setDesc(e.target.value)} /></label>
      <div className="actions" style={{ justifyContent: "flex-start" }}><button disabled={busy || desc === (product.description ?? "")} onClick={() => void save({ description: desc })}>Save description</button></div>
      <div className="row"><span>Availability</span><button className={soldOut ? "selected" : ""} disabled={busy} onClick={() => { const next = !soldOut; setSoldOut(next); void save({ soldOut: next }); }}>{soldOut ? "Sold out (tap to put back on sale)" : "On sale (tap to mark sold out)"}</button></div>
      <div className="row"><span>Photo</span>
        <label className="filebtn">{product.imageVersion ? "Change photo" : "Add photo"}
          <input type="file" accept="image/png,image/jpeg,image/webp" hidden aria-label="Photo" onChange={(e) => { const f = e.target.files?.[0]; if (!f) return; if (f.size > 300_000) return setMsg("Photos are at most 300 KB."); void run("Photo", () => fetch(`/api/catalog/products/${item.id}/image`, { method: "PUT", headers: { "content-type": f.type, ...authHeader() }, body: f }).catch(() => null)); }} />
        </label>
      </div>
      {optionPart}
      <h3>Price</h3>
      {[...lists.values()].map((l) => (
        <div className="row" key={l.id}>
          <span style={{ minWidth: "11em" }}>{l.channels.join(", ")}<small className="muted"> · {l.name}</small></span>
          <input inputMode="decimal" aria-label={`Price for ${l.channels.join(", ")}`} value={prices[l.id] ?? ""} onChange={(e) => setPrices((p) => ({ ...p, [l.id]: e.target.value.replace(/[^\d.]/g, "") }))} style={{ width: "6em" }} />
          <button className="primary" disabled={busy || !(Math.round(Number(prices[l.id]) * 100) >= 0) || Math.round(Number(prices[l.id]) * 100) === l.cents} onClick={() => void run("Price", async () => { const r = await staffFetch(`/api/catalog/pricebooks/${encodeURIComponent(l.id)}/prices/${encodeURIComponent(item.id)}`, { method: "PUT", body: { priceCents: Math.round(Number(prices[l.id]) * 100) } }); return "res" in r ? r.res : r; })}>Save</button>
          <small className="muted">now {formatMoney(l.cents)}</small>
        </div>
      ))}
      {lists.size === 0 && <p className="muted">This item is not priced in any dining option here.</p>}
      <div className="actions"><button className="primary" onClick={onClose}>Done</button></div>
    </ProtoModal>
  );
}
