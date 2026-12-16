import { LANGS } from "../shopI18n";
import { askConfirm, askText } from "../proto/confirm";
import { useEffect, useState } from "react";
import { type SetPackaging, subcategoryKey, brandColoursFromPixels, formatMoney, isCombo, sellDatesAt, type Catalog, type Product, type ChannelKind, type OptionGroup } from "@pos/core";
import { OptionsEditor } from "./OptionsEditor";
import { StockPanel } from "./StockPanel";
import { ImportPanel } from "./ImportPanel";
import { PromoPanel } from "./PromoPanel";
import { ZonesPanel } from "./ZonesPanel";
import { TaxPanel } from "./TaxPanel";
import { PromoPricesPanel } from "./PromoPricesPanel";
import { PriceChangesPanel } from "./PriceChangesPanel";
import { PromotionsPanel } from "./PromotionsPanel";
import { hasPerm, authHeader, staffFetch, useStaff } from "../auth";
import { markDeviceRejected } from "../device";
import { priceRefusal, priceScopeNote, usePriceScope } from "../priceScope";
import { atBase } from "../base";

const KINDS: Array<[ChannelKind, string]> = [
  ["dine_in", "Dine in"],
  ["takeaway", "Take away"],
  ["delivery", "Delivery"],
  ["other", "Other (event, partner)"],
];

/** "2.2" → 220. Returns null for anything that isn't a sensible amount. */
const toCents = (text: string): number | null => {
  const n = Number(text.trim());
  return text.trim() !== "" && Number.isFinite(n) && n >= 0 && n < 100000 ? Math.round(n * 100) : null;
};

interface Brand {
  primary: string;
  accent: string;
  logoUrl: string | null;
  heroUrl: string | null;
  tagline: string | null;
  promoTitle: string | null;
  promoBody: string | null;
}

/** Managers and owners: prices per pricebook, channels, and where each pricebook applies. */
export function Prices({ catalog, outletId }: { catalog: Catalog; outletId: string }) {
  const staff = useStaff();
  const [bookId, setBookId] = useState(catalog.defaultPricebookId);
  const [msg, setMsg] = useState<string | null>(null);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [renamingCat, setRenamingCat] = useState<{ /** Set when it is a subcategory being renamed: the category it is in. */ category?: string; from: string; to: string; names: Record<string, string> } | null>(null);
  const [newItem, setNewItem] = useState({ name: "", category: "", subcategory: "", price: "" });
  const [newBook, setNewBook] = useState("");
  const [newKind, setNewKind] = useState<ChannelKind>("delivery");
  const [brand, setBrand] = useState<Brand | null>(null);
  const [find, setFind] = useState("");
  const [renaming, setRenaming] = useState<{ id: string; name: string; category: string; subcategory: string; names: Record<string, string> } | null>(null);
  const [editingOptions, setEditingOptions] = useState<string | null>(null);
  /** Take-away packaging for one item: whether it is a container itself, or which container it is packed in and how many. */
  const [packing, setPacking] = useState<{ id: string; container: boolean; link: string; per: string; /** A set (combo): whose containers it carries. */ boxes: SetPackaging } | null>(null);
  /** Sale dates: for every outlet (the brand's), or one outlet's own. Staff tied to an outlet or franchise only see theirs. */
  const [outlets, setOutlets] = useState<{ list: Array<{ id: string; name: string }>; brandWide: boolean }>({ list: [], brandWide: true });
  const scope = usePriceScope(catalog);
  // A login tied to an outlet starts on a price list it may change.
  useEffect(() => { if (scope.own?.length && !scope.own.includes(bookId)) setBookId(scope.own[0]!); }, [scope.own?.join(",")]); // eslint-disable-line react-hooks/exhaustive-deps
  const [datesFor, setDatesFor] = useState("");
  useEffect(() => {
    void fetch("/api/brand").then(async (r) => r.ok && setBrand((await r.json()) as Brand));
    void staffFetch("/api/outlets").then(async (r) => {
      if (!("res" in r) || !r.res.ok) return;
      const j = (await r.res.json()) as { scope?: { brandWide?: boolean }; outlets?: Array<{ id: string; name: string; active?: boolean }> };
      const list = (j.outlets ?? []).filter((o) => o.active !== false).map((o) => ({ id: o.id, name: o.name }));
      const brandWide = j.scope?.brandWide !== false;
      setOutlets({ list, brandWide });
      if (!brandWide && list.length) setDatesFor(list.some((o) => o.id === outletId) ? outletId : list[0]!.id);
    });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  if (!staff || !hasPerm(staff, "catalog.manage"))
    return (
      <div className="credit">
        <h2>Prices</h2>
        <p className="muted">{staff ? "Only managers and owners can change prices." : "Sign in as a manager or owner to change prices."} {!staff && <a href="/login">Sign in</a>}</p>
      </div>
    );

  const book = catalog.pricebooks.find((b) => b.id === bookId) ?? catalog.pricebooks[0]!;

  /** One call for every change: sends it, reports problems in plain words, asks the POS to reload. */
  /** Seasonal dates: the first and last day of sale (Singapore days). Both empty = sold all year. */
  const day = (ms: number) => new Date(ms + 8 * 3600_000).toISOString().slice(0, 10);
  const datesOutlet = outlets.list.find((o) => o.id === datesFor);
  /** The dates in force where the picker points: one outlet's own (or the brand's it follows), or the brand's. */
  const datesOf = (p: Product) => (datesOutlet ? sellDatesAt(p, datesOutlet.id) : { ...(p.sellFrom !== undefined ? { from: p.sellFrom } : {}), ...(p.sellUntil !== undefined ? { until: p.sellUntil } : {}), own: true });
  const sellLabel = (d: { from?: number; until?: number }) => `${d.from ? day(d.from) : "…"} to ${d.until ? day(d.until - 1) : "…"}`;
  async function sellDates(p: Product) {
    const d = datesOf(p);
    const where = datesOutlet ? ` at ${datesOutlet.name}` : "";
    const first = await askText({ title: `${p.name}: first day of sale${where}`, message: `Year-month-day, e.g. 2026-09-01. Leave empty for no start.${datesOutlet ? ` These dates are ${datesOutlet.name}'s own; other outlets are not changed.${d.own ? "" : " It follows the brand's dates today."}` : outlets.list.length > 1 ? " These are the brand's dates: every outlet without its own dates follows them." : ""}`, label: "First day", initial: d.from ? day(d.from) : "", ok: "Next" });
    const last = await askText({ title: `${p.name}: last day of sale${where}`, message: `Year-month-day, e.g. 2026-09-30 (sold all that day). Leave empty for no end: it sells with no end date.${datesOutlet ? " Leave both empty to follow the brand's dates again." : ""}`, label: "Last day", initial: d.until ? day(d.until - 1) : "", ok: "Save" });
    const ok = (x: string | null) => x === null || /^\d{4}-\d{2}-\d{2}$/.test(x);
    if (!ok(first) || !ok(last)) return setMsg("Dates are written year-month-day, like 2026-09-01. Nothing was changed.");
    const sellFrom = first ? Date.parse(`${first}T00:00:00+08:00`) : null;
    const sellUntil = last ? Date.parse(`${last}T00:00:00+08:00`) + 86_400_000 : null;
    if (datesOutlet) return void send("PUT", `products/${p.id}/outlet-dates`, { outletId: datesOutlet.id, sellFrom, sellUntil }, sellFrom || sellUntil ? `${p.name} is sold at ${datesOutlet.name} ${first ?? "…"} to ${last ?? "…"}.` : `${p.name} follows the brand's dates at ${datesOutlet.name} again.`);
    void send("POST", "products", { id: p.id, name: p.name, category: p.category, sellFrom, sellUntil }, sellFrom || sellUntil ? `${p.name} is sold ${first ?? "…"} to ${last ?? "…"}.` : `${p.name} is sold all year.`);
  }
  /** Clone: ask the new item's name and its main price; everything else is copied (the other price lists move by the same amount). */
  async function clone(p: { id: string; name: string }) {
    const name = await askText({ title: `Clone ${p.name}`, message: "A copy with all its options, modifiers, photo and prices, but not its barcode/SKU. Name it:", label: "New name", initial: `${p.name} (copy)`, ok: "Next" });
    if (!name) return;
    const main = catalog.pricebooks.find((b) => b.id === catalog.defaultPricebookId)?.prices[p.id];
    const priced = await askText({ title: `Price of ${name}`, message: `Its price in ${catalog.pricebooks.find((b) => b.id === catalog.defaultPricebookId)?.name ?? "the main price list"}. The other price lists move by the same amount.`, label: "Price (S$)", initial: main === undefined ? "" : (main / 100).toFixed(2), inputMode: "decimal", ok: "Clone" });
    if (priced === null) return;
    const cents = Math.round(Number(priced.replace(/^s?\$/i, "")) * 100);
    if (!Number.isFinite(cents) || cents < 0 || !/^\s*s?\$?\d+(\.\d{1,2})?\s*$/i.test(priced)) return setMsg("That price is not a number. Nothing was cloned.");
    void send("POST", `products/${p.id}/clone`, { name, priceCents: cents }, `${name} added: a copy of ${p.name} at ${formatMoney(cents)}. Give it a barcode if it needs one.`);
  }
  async function send(method: string, path: string, body: object, done: string) {
    setMsg(null);
    const res = await fetch(`/api/catalog/${path}`, { method, headers: { "content-type": "application/json", ...authHeader() }, body: JSON.stringify(body) }).catch(() => null);
    if (!res) return setMsg("Could not reach the server. Nothing was changed.");
    if (res.status === 401 && ((await res.clone().json().catch(() => ({}))) as { error?: string }).error === "device_not_enrolled") return markDeviceRejected();
    if (res.status === 401) return setMsg("Your session has ended. Sign in again. Nothing was changed.");
    if (res.status === 403) return setMsg("This account isn't allowed to change prices.");
    if (!res.ok) {
      const j = (await res.json().catch(() => ({}))) as { problems?: string[]; error?: string };
      return setMsg(`Not changed: ${j.problems?.join("; ") ?? priceRefusal(j.error) ?? j.error ?? res.status}`);
    }
    setMsg(done);
    window.dispatchEvent(new Event("pos:catalog-refresh"));
  }

  /** Save an item's option groups and combo slots. Returns the reason in plain words when it did not work. */
  async function saveOptions(productId: string, options: OptionGroup[], bcrs: boolean, bcrsUnits: number, optionPrices: Record<string, Record<string, number | null>> = {}): Promise<string | null> {
    const p = catalog.products.find((x) => x.id === productId);
    if (!p) return "That item is gone.";
    const res = await fetch("/api/catalog/products", { method: "POST", headers: { "content-type": "application/json", ...authHeader() }, body: JSON.stringify({ id: p.id, name: p.name, category: p.category, pointsExempt: p.pointsExempt, soldOut: p.soldOut, bcrs, bcrsUnits, options }) }).catch(() => null);
    if (!res) return "Could not reach the server. Nothing was changed.";
    if (res.status === 401) return "Your session has ended. Sign in again. Nothing was changed.";
    if (!res.ok) {
      const j = (await res.json().catch(() => ({}))) as { problems?: string[]; error?: string };
      return `Not saved: ${j.problems?.join("; ") ?? priceRefusal(j.error) ?? j.error ?? res.status}`;
    }
    // The options' prices on the other price lists (handout 1.6), one price list at a time, after the options themselves are saved.
    for (const [bookId, changes] of Object.entries(optionPrices)) {
      if (!Object.keys(changes).length) continue;
      const r2 = await fetch(`/api/catalog/pricebooks/${encodeURIComponent(bookId)}/bulk`, { method: "POST", headers: { "content-type": "application/json", ...authHeader() }, body: JSON.stringify({ optionPrices: changes }) }).catch(() => null);
      if (!r2?.ok) {
        const j = r2 ? ((await r2.json().catch(() => ({}))) as { problems?: string[]; error?: string }) : {};
        window.dispatchEvent(new Event("pos:catalog-refresh"));
        return `The options were saved, but their prices on ${catalog.pricebooks.find((b) => b.id === bookId)?.name ?? "a price list"} were not: ${j.problems?.join("; ") ?? priceRefusal(j.error) ?? j.error ?? "could not reach the server"}.`;
      }
    }
    setEditingOptions(null);
    setMsg(options.length ? `Options saved for ${p.name}.` : `Options cleared for ${p.name}.`);
    window.dispatchEvent(new Event("pos:catalog-refresh"));
    return null;
  }

  const savePrice = (productId: string, text: string) => {
    const cents = toCents(text);
    if (cents === null) return setMsg("Enter a price like 2.20");
    if (book.prices[productId] === cents) return setDraft((d) => ({ ...d, [productId]: "" }));
    void send("PUT", `pricebooks/${book.id}/prices/${productId}`, { priceCents: cents }, "Price saved.");
    setDraft((d) => ({ ...d, [productId]: "" }));
  };

  const assignmentFor = (channelId: string) => catalog.assignments.find((a) => a.channelId === channelId && !a.outletId)?.pricebookId ?? "";

  async function uploadBrandImage(e: React.ChangeEvent<HTMLInputElement>, path: "logo" | "hero", label: string) {
    const f = e.target.files?.[0];
    e.target.value = "";
    if (!f) return;
    if (f.size > 300 * 1024) return setMsg(`That ${label.toLowerCase()} is too big. Use a PNG, JPEG or WebP under 300 KB.`);
    const res = await fetch(`/api/brand/${path}`, { method: "PUT", headers: { "content-type": f.type, ...authHeader() }, body: f }).catch(() => null);
    if (res?.ok) {
      setBrand((await res.json()) as Brand);
      setMsg(`${label} saved.`);
    } else setMsg(((await res?.json().catch(() => ({}))) as { error?: string } | undefined)?.error ?? `The ${label.toLowerCase()} was not saved.`);
  }

  return (
    <div className="credit prices">
      <h2>Prices</h2>
      <nav className="prices-jump" aria-label="Go to">
        <span className="muted">Go to</span>
        {([["add", "Add an item"], ["channels", "Channels"], ["costs", "Costs"], ["stock", "Stock"], ["tax", "Tax"], ["promotions", "Promotions"]] as const).map(([id, label]) => <button key={id} onClick={() => document.getElementById(`prices-${id}`)?.scrollIntoView({ behavior: "smooth", block: "start" })}>{label}</button>)}
      </nav>
      {msg && <div className="flash">{msg}</div>}
      {priceScopeNote(scope, catalog) && <p className="flash" role="note">{priceScopeNote(scope, catalog)}</p>}

      <label className="field">
        Pricebook
        <select value={book.id} onChange={(e) => setBookId(e.target.value)}>
          {catalog.pricebooks.map((b) => (
            <option key={b.id} value={b.id}>{b.name}{b.id === catalog.defaultPricebookId ? " (default)" : ""}</option>
          ))}
        </select>
      </label>
      {(outlets.list.length > 1 || !outlets.brandWide) && (
        <label className="field">
          Sale dates (the Dates button on each item) are for
          <select value={datesFor} onChange={(e) => setDatesFor(e.target.value)}>
            {outlets.brandWide && <option value="">Every outlet (the brand's dates)</option>}
            {outlets.list.map((o) => <option key={o.id} value={o.id}>{o.name} only</option>)}
          </select>
        </label>
      )}
      <p><a href="/pricebook/all"><b>Price table: every item in every price list →</b></a> · <a href={`/pricebook/${book.id}`}>Edit {book.name} only (with member prices and on/off) →</a></p>
      <div className="row">
        {book.id !== catalog.defaultPricebookId && (
          <button className="secondary sm" onClick={() => void send("PUT", "default-pricebook", { pricebookId: book.id }, `${book.name} is now the default.`)}>Make default</button>
        )}
        {book.id !== catalog.defaultPricebookId && (
          <label className="inline">
            Items without a price here:
            <select value={book.missing} onChange={(e) => void send("PATCH", `pricebooks/${book.id}`, { missing: e.target.value }, "Saved.")}>
              <option value="show">show it, but it cannot be ordered</option>
              <option value="hide">don't sell them</option>
            </select>
          </label>
        )}
      </div>

      <details className="catlist">
        <summary>Categories ({new Set(catalog.products.map((p) => p.category)).size})</summary>
        {[...new Set(catalog.products.map((p) => p.category))].map((c) => (
          <div className="catrow" key={c}>
            <span>{c} <i className="muted">· {catalog.products.filter((p) => p.category === c).length}</i></span>
            <button className="pencil" aria-label={`Rename category ${c}`} title="Rename category" onClick={() => setRenamingCat({ from: c, to: c, names: { ...(catalog.categoryNames?.[c] ?? {}) } })}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" /></svg>
            </button>
            {[...new Set(catalog.products.filter((p) => p.category === c && p.subcategory).map((p) => p.subcategory!))].map((s) => (
              <div className="catrow" key={s} style={{ paddingLeft: 18, width: "100%" }}>
                <span>› {s} <i className="muted">· {catalog.products.filter((p) => p.category === c && p.subcategory === s).length}</i></span>
                <button className="pencil" aria-label={`Rename subcategory ${s} in ${c}`} title="Rename subcategory" onClick={() => setRenamingCat({ category: c, from: s, to: s, names: { ...(catalog.categoryNames?.[subcategoryKey(c, s)] ?? {}) } })}>
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" /></svg>
                </button>
              </div>
            ))}
          </div>
        ))}
      </details>

      <div className="pricelist">
        <input className="findbox" placeholder={`Search ${catalog.products.length} items`} value={find} onChange={(e) => setFind(e.target.value)} aria-label="Search items" />
        {catalog.products.filter((p) => !find.trim() || `${p.name} ${p.category} ${p.subcategory ?? ""}`.toLowerCase().includes(find.trim().toLowerCase())).map((p) => {
          const own = book.prices[p.id];
          return (
            <div className="pricerow prices-item" key={p.id}>
              <span className="nm">{p.name}{p.subcategory ? <i className="muted"> · {p.subcategory}</i> : null}{p.soldOut ? <i className="muted"> · sold out</i> : null}{" "}
                <button className="pencil" aria-label={`Rename ${p.name}`} title="Rename, or move to another category" onClick={() => setRenaming({ id: p.id, name: p.name, category: p.category, subcategory: p.subcategory ?? "", names: { ...(p.names ?? {}) } })}>
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" /></svg>
                </button>
              </span>
              <input
                inputMode="decimal"
                placeholder={own === undefined ? "—" : (own / 100).toFixed(2)}
                value={draft[p.id] ?? ""}
                onChange={(e) => setDraft((d) => ({ ...d, [p.id]: e.target.value }))}
                onBlur={(e) => e.target.value && savePrice(p.id, e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
                aria-label={`Price for ${p.name}`}
              />
              <span className="muted cur">{own === undefined ? (book.missing === "hide" ? "not sold" : "default") : formatMoney(own)}</span>
              {own !== undefined && (
                <button className={book.off?.includes(p.id) ? "secondary sm" : "primary sm"} aria-pressed={!book.off?.includes(p.id)} title={book.off?.includes(p.id) ? "Off in this pricebook: hidden online, greyed out on the till. Press to switch on." : "On. Press to switch off in this pricebook (hides it online, greys it out on the till)."} onClick={() => void send("PUT", `pricebooks/${book.id}/off/${p.id}`, { off: !book.off?.includes(p.id) }, book.off?.includes(p.id) ? `${p.name} is back on in ${book.name}.` : `${p.name} is off in ${book.name}.`)}>{book.off?.includes(p.id) ? "Off" : "On"}</button>
              )}
              {own !== undefined && book.id !== catalog.defaultPricebookId && (
                <button className="secondary sm" title="Remove this price" onClick={() => void send("PUT", `pricebooks/${book.id}/prices/${p.id}`, { priceCents: null }, "Price removed.")}>✕</button>
              )}
              <label className="secondary sm filebtn" title="Replace this item's photo">
                {p.imageVersion ? "Photo" : "Add photo"}
                <input type="file" accept="image/png,image/jpeg,image/webp" hidden aria-label={`Photo for ${p.name}`} onChange={async (e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  if (!f) return;
                  if (f.size > 300 * 1024) return setMsg("That photo is too big. Use a PNG, JPEG or WebP under 300 KB.");
                  const res = await fetch(`/api/catalog/products/${p.id}/image`, { method: "PUT", headers: { "content-type": f.type, ...authHeader() }, body: f }).catch(() => null);
                  if (res?.ok) { setMsg(`Photo saved for ${p.name}.`); window.dispatchEvent(new Event("pos:catalog-refresh")); }
                  else setMsg(((await res?.json().catch(() => ({}))) as { problems?: string[]; error?: string } | undefined)?.problems?.join("; ") ?? "The photo was not saved.");
                }} />
              </label>
              <button className="secondary sm" title="Variants, modifiers and combo parts for this item" onClick={() => setEditingOptions(p.id)}>
                {isCombo(p.options) ? "Combo" : p.options?.length ? `Options (${p.options.length})` : "Options"}
              </button>
              {(() => { const d = datesOf(p); const set = d.from !== undefined || d.until !== undefined; return <button className={set && d.own ? "primary sm" : "secondary sm"} title={datesOutlet ? `The first and last day this item is sold at ${datesOutlet.name}${d.own ? " (its own dates)" : set ? " (following the brand's dates)" : ""}` : "Seasonal: the first and last day this item is sold"} onClick={() => void sellDates(p)}>{set ? `Sold ${sellLabel(d)}${datesOutlet && !d.own ? " (brand)" : ""}` : "Dates"}</button>; })()}
              <button className={p.systemManaged || p.packagingProductId || (isCombo(p.options) && p.setPackaging) ? "primary sm" : "secondary sm"} title="Take-away packaging: mark this product as a container, or choose the container this item is packed in. The till adds the container by itself on take-away and delivery." onClick={() => setPacking({ id: p.id, container: !!p.systemManaged, link: p.packagingProductId ?? "", per: String(p.containersPerUnit ?? 1), boxes: p.setPackaging ?? "set" })}>
                {p.systemManaged ? "Container" : isCombo(p.options) && p.setPackaging === "parts" ? "Packed: parts' own" : p.packagingProductId ? `Packed: ${catalog.products.find((x) => x.id === p.packagingProductId)?.name ?? "?"}${(p.containersPerUnit ?? 1) > 1 ? ` ×${p.containersPerUnit}` : ""}${isCombo(p.options) && p.setPackaging === "both" ? " + parts'" : ""}` : isCombo(p.options) && p.setPackaging === "both" ? "Packed: parts' own" : "Packaging"}
              </button>
              <button className="secondary sm" title="A copy of this item with everything (options, modifiers, photo, prices in every price list), except its barcode/SKU. You give the new name and price." onClick={() => void clone(p)}>Clone</button>
              <button className={p.openPrice ? "primary sm" : "secondary sm"} aria-pressed={!!p.openPrice} title="Open price: the item has no price of its own, the cashier types one at each sale. Not sold online or at the kiosk." onClick={() => void send("POST", "products", { id: p.id, name: p.name, category: p.category, openPrice: !p.openPrice }, p.openPrice ? `${p.name} has its own price again.` : `${p.name} is now an open-price item: the cashier types its price at each sale.`)}>
                {p.openPrice ? "Open price (typed at the till)" : "Open price"}
              </button>
              <button className={p.notice ? "primary sm" : "secondary sm"} aria-pressed={!!p.notice} title="Notice only: the item shows on the till, and tapping it shows your text and stops. It is never sold, and it is not shown online or at the kiosk. For a service you offer but do not ring up here yet." onClick={async () => {
                // Already notice only: the one question is whether to sell it as an ordinary item again (to change the text, do that, then set it anew).
                if (p.notice) {
                  if (await askConfirm({ title: `${p.name}: notice only`, message: `Its notice reads: "${p.notice}". Make it an ordinary item that can be sold again?`, ok: "Make it an ordinary item", cancel: "Keep the notice" })) void send("POST", "products", { id: p.id, name: p.name, category: p.category, notice: null }, `${p.name} is an ordinary item again.`);
                  return;
                }
                const text = await askText({ title: `${p.name}: notice only`, message: "What the cashier reads when this item is tapped (up to 300 characters). The item will show on the till but will not be sold.", label: "Notice", ok: "Save" });
                if (text) void send("POST", "products", { id: p.id, name: p.name, category: p.category, notice: text }, `${p.name} is now notice only: it shows its notice at the till and is not sold.`);
              }}>
                {p.notice ? "Notice only" : "Notice"}
              </button>
              <button className={p.byWeight ? "primary sm" : "secondary sm"} aria-pressed={!!p.byWeight} title="Sold by weight: its prices are per kg and the till weighs each sale. Not sold online or at the kiosk." onClick={() => void send("POST", "products", { id: p.id, name: p.name, category: p.category, byWeight: !p.byWeight }, p.byWeight ? `${p.name} is sold by the piece again.` : `${p.name} is now sold by weight: its prices are per kg.`)}>
                {p.byWeight ? "By weight (per kg)" : "By weight"}
              </button>
              <button className="secondary sm" onClick={() => void send("POST", "products", { id: p.id, name: p.name, category: p.category, pointsExempt: p.pointsExempt, soldOut: !p.soldOut }, p.soldOut ? "Back on sale." : "Marked sold out.")}>
                {p.soldOut ? "Back on" : "Sold out"}
              </button>
              <button className="secondary sm" style={{ color: "#b42318" }} title="Delete this item from the menu, with its prices in every price list. Orders already taken keep it, and past reports still show it." onClick={async () => {
                if (await askConfirm({ title: `Delete ${p.name}?`, message: `${p.name} (${p.category}) comes off the menu everywhere, with its prices in every price list. Orders already taken keep it. This cannot be undone: to sell it again you would add it anew.`, ok: "Delete item", cancel: "Keep it" })) void send("DELETE", `products/${encodeURIComponent(p.id)}`, {}, `${p.name} is deleted from the menu.`);
              }}>
                Delete
              </button>
            </div>
          );
        })}
      </div>

      {packing && (() => {
        const p = catalog.products.find((x) => x.id === packing.id);
        if (!p) return null;
        const containers = catalog.products.filter((x) => x.systemManaged && x.id !== p.id);
        const per = Number(packing.per);
        const perOk = Number.isInteger(per) && per >= 1 && per <= 20;
        const combo = isCombo(p.options);
        const body = packing.container ? { systemManaged: true, packagingProductId: null, containersPerUnit: 1 } : { systemManaged: false, packagingProductId: packing.link || null, containersPerUnit: packing.link && perOk ? per : 1, ...(combo ? { setPackaging: packing.boxes } : {}) };
        const save = () => { setPacking(null); void send("POST", "products", { id: p.id, name: p.name, category: p.category, ...body }, packing.container ? `${p.name} is a take-away container: the till adds it by itself, and it is not sold on its own.` : combo && packing.boxes !== "set" ? `${p.name} carries ${packing.boxes === "both" ? "its own container and its parts' containers" : "its parts' containers"} on take-away.` : packing.link ? `${p.name} is packed in ${containers.find((c) => c.id === packing.link)?.name ?? "its container"} on take-away.` : `${p.name} has no take-away container.`); };
        return (
          <div className="rn-back" onClick={() => setPacking(null)}>
            <div className="rn-modal" role="dialog" aria-modal="true" aria-label={`Take-away packaging for ${p.name}`} onClick={(e) => e.stopPropagation()}>
              <h3>Take-away packaging · {p.name}</h3>
              <label style={{ display: "flex", gap: 8, alignItems: "flex-start", margin: "8px 0" }}>
                <input type="checkbox" checked={packing.container} onChange={(e) => setPacking({ ...packing, container: e.target.checked })} />
                <span>This product is a container<br /><span className="muted">It has its own price, cost and stock, but it is never sold on its own: it is hidden from the till and the online shop, and added by the system to the items packed in it.</span></span>
              </label>
              {!packing.container && (
                <>
                  {combo && (
                    <label className="field">Containers for this set
                      <select value={packing.boxes} aria-label="Containers for this set" onChange={(e) => setPacking({ ...packing, boxes: e.target.value as SetPackaging })}>
                        <option value="set">The set's own container only</option>
                        <option value="parts">The parts' containers only</option>
                        <option value="both">Both the set's and the parts' containers</option>
                      </select>
                      <small className="muted">{packing.boxes === "set" ? "One container for the whole set, chosen below." : packing.boxes === "parts" ? "Each item in the set uses the container set on that item. The container below is not used." : "The container below, and the container set on each item in the set."}</small>
                    </label>
                  )}
                  <label className="field">Packed in
                    <select value={packing.link} aria-label="Packed in" onChange={(e) => setPacking({ ...packing, link: e.target.value })}>
                      <option value="">No container</option>
                      {containers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                    </select>
                  </label>
                  {containers.length === 0 && <p className="muted">No containers yet. Add the container as an item (with its price), then mark it as a container here.</p>}
                  {packing.link && <label className="field">Containers in each<input inputMode="numeric" value={packing.per} aria-label="Containers in each" onChange={(e) => setPacking({ ...packing, per: e.target.value.replace(/\D/g, "").slice(0, 2) })} /></label>}
                  {packing.link && !perOk && <p className="muted">Containers in each is a whole number from 1 to 20.</p>}
                  <p className="muted">Charged and taken from stock on take-away and delivery only. The food's price stays the same on every channel. The customer can bring their own container (not on delivery).</p>
                </>
              )}
              <div className="rn-actions">
                {!packing.container && <button className="secondary" disabled={!!packing.link && !perOk} title={`Set this for every item in ${p.category}. Each item can still be changed afterwards.`} onClick={() => { setPacking(null); void send("POST", "categories/packaging", { category: p.category, packagingProductId: packing.link || null, containersPerUnit: packing.link && perOk ? per : 1 }, packing.link ? `Every item in ${p.category} is now packed in ${containers.find((c) => c.id === packing.link)?.name ?? "that container"}.` : `No item in ${p.category} has a container now.`); }}>Use for all of {p.category}</button>}
                <button className="secondary" onClick={() => setPacking(null)}>Cancel</button>
                <button className="primary" disabled={!packing.container && !!packing.link && !perOk} onClick={save}>Save</button>
              </div>
            </div>
          </div>
        );
      })()}

      {renamingCat && (() => {
        const to = renamingCat.to.trim();
        const cleanC = (m: Record<string, string>) => Object.fromEntries(Object.entries(m).map(([k, v]) => [k, v.trim()]).filter(([, v]) => v));
        const catNow = cleanC(renamingCat.names);
        const sub = renamingCat.category;
        const catChanged = JSON.stringify(Object.entries(catNow).sort()) !== JSON.stringify(Object.entries(cleanC(catalog.categoryNames?.[sub ? subcategoryKey(sub, renamingCat.from) : renamingCat.from] ?? {})).sort());
        const save = () => {
          if (!to && !sub) return;
          const from = renamingCat.from;
          setRenamingCat(null);
          if (sub) { if (to !== from || catChanged) void send("POST", "subcategories/rename", { category: sub, from, to, ...(catChanged && to ? { names: catNow } : {}) }, !to ? `${from} is removed: its items sit straight under ${sub}.` : to !== from ? `${from} is now ${to}.` : "Names saved."); return; }
          if (to !== from || catChanged) void send("POST", "categories/rename", { from, to, ...(catChanged ? { names: catNow } : {}) }, to !== from ? `${from} is now ${to}.` : "Names saved.");
        };
        return (
          <div className="rn-back" onClick={() => setRenamingCat(null)}>
            <div className="rn-modal" role="dialog" aria-modal="true" aria-label={`Rename category ${renamingCat.from}`} onClick={(e) => e.stopPropagation()}>
              <h3>{sub ? "Rename subcategory" : "Rename category"}</h3>
              <p className="muted">{sub ? `Every item in “${renamingCat.from}” (in ${sub}) moves to the new name. Using another subcategory's name merges the two. Leave the name blank to remove the subcategory: its items then sit straight under ${sub}.` : `Every item in “${renamingCat.from}” moves to the new name. Printers set to this category keep printing it. Using an existing name merges the two.`}</p>
              <input autoFocus value={renamingCat.to} maxLength={80} aria-label="New category name" onChange={(e) => setRenamingCat({ ...renamingCat, to: e.target.value })} onKeyDown={(e) => { if (e.key === "Enter") save(); if (e.key === "Escape") setRenamingCat(null); }} />
              <details style={{ marginTop: 10 }} open={Object.keys(catNow).length > 0}>
                <summary>Name in other languages <span className="muted">(optional)</span></summary>
                <p className="muted" style={{ margin: "6px 0" }}>Shown to customers who pick that language. Leave one blank to show the name above. Nothing is translated automatically.</p>
                {LANGS.filter((l) => l.code !== "en").map((l) => (
                  <label key={l.code} style={{ display: "flex", alignItems: "center", gap: 8, margin: "4px 0" }}>
                    <span style={{ width: 120, flex: "none" }}>{l.native}</span>
                    <input style={{ flex: 1 }} value={renamingCat.names[l.code] ?? ""} maxLength={80} aria-label={`Category name in ${l.en}`} onChange={(e) => setRenamingCat({ ...renamingCat, names: { ...renamingCat.names, [l.code]: e.target.value } })} />
                  </label>
                ))}
              </details>
              <div className="rn-actions">
                <button className="secondary" onClick={() => setRenamingCat(null)}>Cancel</button>
                <button className="primary" disabled={(!to && !sub) || (to === renamingCat.from && !catChanged)} onClick={save}>Save</button>
              </div>
            </div>
          </div>
        );
      })()}

      {editingOptions && (() => {
        const p = catalog.products.find((x) => x.id === editingOptions);
        return p ? <OptionsEditor product={p} catalog={catalog} onSave={(groups, bcrs, units, optionPrices) => saveOptions(p.id, groups, bcrs, units, optionPrices)} onClose={() => setEditingOptions(null)} /> : null;
      })()}

      {renaming && (() => {
        const p = catalog.products.find((x) => x.id === renaming.id);
        if (!p) return null;
        const name = renaming.name.trim();
        const clean = (m: Record<string, string>) => Object.fromEntries(Object.entries(m).map(([k, v]) => [k, v.trim()]).filter(([, v]) => v));
        const namesNow = clean(renaming.names);
        const namesChanged = JSON.stringify(Object.entries(namesNow).sort()) !== JSON.stringify(Object.entries(clean(p.names ?? {})).sort());
        const cat = renaming.category.replace(/\s+/g, " ").trim();
        const sub = renaming.subcategory.replace(/\s+/g, " ").trim();
        const placeChanged = cat !== p.category || sub !== (p.subcategory ?? "");
        const save = async () => {
          if (!name || !cat) return;
          setRenaming(null);
          // Container deposit (BCRS): a name that says BCRS switches the deposit ON; a rename that drops "BCRS" while it is ON asks first
          // (the rename always saves; the deposit goes OFF only if confirmed, and a manual OFF is never switched back on by a rename).
          let bcrsPatch: { bcrs?: boolean } = {};
          if (!/bcrs/i.test(p.name) && /bcrs/i.test(name) && !p.bcrs) bcrsPatch = { bcrs: true };
          if (/bcrs/i.test(p.name) && !/bcrs/i.test(name) && p.bcrs && (await askConfirm({ title: "Container deposit", message: "The name no longer says BCRS. Turn the container deposit OFF for this item?", ok: "Turn it off", cancel: "Keep it on" }))) bcrsPatch = { bcrs: false };
          if (name !== p.name || namesChanged || placeChanged) void send("POST", "products", { id: p.id, name, category: cat, ...(placeChanged ? { subcategory: sub } : {}), pointsExempt: p.pointsExempt, soldOut: p.soldOut, ...bcrsPatch, ...(namesChanged ? { names: namesNow } : {}) }, name !== p.name ? `Renamed to ${name}.` : placeChanged ? `${name} is now under ${cat}${sub ? ` › ${sub}` : ""}.` : "Names saved.");
        };
        return (
          <div className="rn-back" onClick={() => setRenaming(null)}>
            <div className="rn-modal" role="dialog" aria-modal="true" aria-label={`Rename ${p.name}`} onClick={(e) => e.stopPropagation()}>
              <h3>Name and category</h3>
              <p className="muted">Currently “{p.name}”. Its photo, options and prices stay as they are.</p>
              <input autoFocus value={renaming.name} maxLength={120} aria-label="New name" onChange={(e) => setRenaming({ ...renaming, name: e.target.value })} onKeyDown={(e) => { if (e.key === "Enter") save(); if (e.key === "Escape") setRenaming(null); }} />
              <div className="row" style={{ marginTop: 10 }}>
                <label className="field grow">Category<input value={renaming.category} maxLength={60} list="cats" aria-label="Category" onChange={(e) => setRenaming({ ...renaming, category: e.target.value })} /></label>
                <label className="field grow">Subcategory <span className="muted">(optional)</span><input value={renaming.subcategory} maxLength={60} list="subcats-edit" aria-label="Subcategory" placeholder="None" onChange={(e) => setRenaming({ ...renaming, subcategory: e.target.value })} /></label>
                <datalist id="subcats-edit">{[...new Set(catalog.products.filter((x) => x.category === cat && x.subcategory).map((x) => x.subcategory!))].map((c) => <option key={c} value={c} />)}</datalist>
              </div>
              <details style={{ marginTop: 10 }} open={Object.keys(namesNow).length > 0}>
                <summary>Name in other languages <span className="muted">(optional)</span></summary>
                <p className="muted" style={{ margin: "6px 0" }}>Shown to customers who pick that language. Leave one blank to show the name above. Nothing is translated automatically.</p>
                {LANGS.filter((l) => l.code !== "en").map((l) => (
                  <label key={l.code} style={{ display: "flex", alignItems: "center", gap: 8, margin: "4px 0" }}>
                    <span style={{ width: 120, flex: "none" }}>{l.native}</span>
                    <input style={{ flex: 1 }} value={renaming.names[l.code] ?? ""} maxLength={80} aria-label={`Name in ${l.en}`} onChange={(e) => setRenaming({ ...renaming, names: { ...renaming.names, [l.code]: e.target.value } })} />
                  </label>
                ))}
              </details>
              <div className="rn-actions">
                <button className="secondary" onClick={() => setRenaming(null)}>Cancel</button>
                <button className="primary" disabled={!name || !cat || (name === p.name && !namesChanged && !placeChanged)} onClick={save}>Save</button>
              </div>
            </div>
          </div>
        );
      })()}

      <h3 id="prices-add">Add an item</h3>
      <div className="row">
        <input placeholder="Name" value={newItem.name} onChange={(e) => setNewItem({ ...newItem, name: e.target.value })} />
        <input placeholder="Category" value={newItem.category} onChange={(e) => setNewItem({ ...newItem, category: e.target.value })} list="cats" />
        <input placeholder="Subcategory (optional)" value={newItem.subcategory} aria-label="Subcategory for the new item" onChange={(e) => setNewItem({ ...newItem, subcategory: e.target.value })} />
        <datalist id="cats">{[...new Set(catalog.products.map((p) => p.category))].map((c) => <option key={c} value={c} />)}</datalist>
        <input placeholder="Price" inputMode="decimal" value={newItem.price} onChange={(e) => setNewItem({ ...newItem, price: e.target.value })} />
        <button
          className="primary sm"
          disabled={!newItem.name.trim() || !newItem.category.trim() || toCents(newItem.price) === null}
          onClick={() => {
            void send("POST", "products", { name: newItem.name, category: newItem.category, ...(newItem.subcategory.trim() ? { subcategory: newItem.subcategory } : {}), priceCents: toCents(newItem.price) }, `${newItem.name} added at the default price.`);
            setNewItem({ name: "", category: "", subcategory: "", price: "" });
          }}
        >Add</button>
      </div>

      <h3 id="prices-channels">Channels</h3>
      <p className="muted">Each channel can use its own pricebook and decide whether service charge applies.</p>
      {catalog.channels.map((c) => (
        <div className="chrow" key={c.id}>
          <input defaultValue={c.name} aria-label="Channel name" onBlur={(e) => e.target.value.trim() && e.target.value !== c.name && void send("POST", "channels", { ...c, name: e.target.value }, "Channel renamed.")} />
          <select value={assignmentFor(c.id)} aria-label={`Pricebook for ${c.name}`} onChange={(e) => void (e.target.value ? send("PUT", "assignments", { pricebookId: e.target.value, channelId: c.id }, "Pricebook set.") : send("POST", "assignments/remove", { channelId: c.id }, "Back to the default pricebook."))}>
            <option value="">default pricebook</option>
            {catalog.pricebooks.filter((b) => b.id !== catalog.defaultPricebookId).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
          <label className="inline"><input type="checkbox" checked={c.serviceCharge} onChange={(e) => void send("POST", "channels", { ...c, serviceCharge: e.target.checked }, "Saved.")} /> service charge</label>
          <label className="inline" title="Items that have a container get it by themselves on this order type"><input type="checkbox" checked={c.packaging ?? c.kind !== "dine_in"} onChange={(e) => void send("POST", "channels", { ...c, packaging: e.target.checked }, "Saved.")} /> packaging</label>
          <label className="inline"><input type="checkbox" checked={c.active} onChange={(e) => void send("POST", "channels", { ...c, active: e.target.checked }, "Saved.")} /> on</label>
          <label className="inline"><input type="checkbox" checked={!!c.commission} onChange={(e) => void send("POST", "channels", { ...c, commission: e.target.checked ? { ratePct: c.commission?.ratePct ?? 0 } : null }, "Saved.")} /> record commission</label>
          {c.commission && <label className="inline">at <input style={{ width: 56 }} inputMode="decimal" defaultValue={c.commission.ratePct} aria-label={`Commission rate for ${c.name}`} onBlur={(e) => { const n = Number(e.target.value); if (Number.isFinite(n) && n >= 0 && n <= 100 && n !== c.commission!.ratePct) void send("POST", "channels", { ...c, commission: { ratePct: n } }, "Saved."); }} />% (an order can record the platform's actual figure)</label>}
        </div>
      ))}
      <div className="row">
        <select aria-label="Kind of new channel" value={newKind} onChange={(e) => setNewKind(e.target.value as ChannelKind)}>
          {KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
        <button className="secondary sm" onClick={async () => {
          const name = await askText({ title: "New channel", message: "Name of the new channel (e.g. FoodPanda, Movie Event)", label: "Channel name", ok: "Add channel" });
          if (name?.trim()) void send("POST", "channels", { name, kind: newKind, serviceCharge: newKind === "dine_in", active: true }, `${name} added.`);
        }}>Add a channel</button>
      </div>

      <h3>Shop look</h3>
      <p className="muted">How the page customers order from looks. Share <b>{location.origin}{atBase("/shop")}</b>, or add <b>?table=Table%205</b> for a table's QR code.</p>
      {brand && (
        <div className="brandbox">
          <div className="row brand">
            {brand.logoUrl ? <img className="logo-preview" src={brand.logoUrl} alt="Current logo" /> : <span className="muted">No logo yet</span>}
            <label className="secondary sm filebtn">Upload logo<input type="file" accept="image/png,image/jpeg,image/webp" hidden aria-label="Upload logo" onChange={(e) => void uploadBrandImage(e, "logo", "Logo")} /></label>
            {brand.heroUrl ? <img className="logo-preview wide" src={brand.heroUrl} alt="Current top photo" /> : <span className="muted">No top photo yet</span>}
            <label className="secondary sm filebtn">Upload top photo<input type="file" accept="image/png,image/jpeg,image/webp" hidden aria-label="Upload top photo" onChange={(e) => void uploadBrandImage(e, "hero", "Top photo")} /></label>
          </div>
          <div className="row brand">
            <label className="inline">Button colour <input type="color" value={brand.primary} onChange={(e) => setBrand({ ...brand, primary: e.target.value })} aria-label="Button colour" /></label>
            <label className="inline">Highlight colour <input type="color" value={brand.accent} onChange={(e) => setBrand({ ...brand, accent: e.target.value })} aria-label="Highlight colour" /></label>
            {brand.logoUrl && <button className="secondary sm" onClick={() => void (async () => {
              // The logo comes first and is never recoloured: its own colours become the shop's. The manager checks them, then saves.
              const img = new Image();
              img.crossOrigin = "anonymous";
              const loaded = await new Promise<boolean>((ok) => { img.onload = () => ok(true); img.onerror = () => ok(false); img.src = brand.logoUrl!; });
              if (!loaded) { setMsg("Could not read the logo."); return; }
              const c = document.createElement("canvas");
              c.width = 96; c.height = 96;
              const g = c.getContext("2d", { willReadFrequently: true });
              if (!g) { setMsg("Could not read the logo."); return; }
              g.drawImage(img, 0, 0, 96, 96);
              const found = brandColoursFromPixels(g.getImageData(0, 0, 96, 96).data);
              if (!found) { setMsg("The logo has no colour to take (it is black and white). Choose the colours yourself."); return; }
              setBrand({ ...brand, primary: found.primary, accent: found.accent });
              setMsg("Colours taken from the logo. Check them, then press Save colours.");
            })()}>Use the logo's colours</button>}
            <button className="primary sm" onClick={async () => {
              const r = await staffFetch("/api/brand", { method: "PUT", body: { primary: brand.primary, accent: brand.accent } });
              setMsg("problem" in r ? r.problem : r.res.ok ? "Shop colours saved." : "Colours were not saved.");
            }}>Save colours</button>
          </div>
          <div className="editor">
            <b>Queue board sound</b>
            <p className="muted" style={{ margin: "2px 0 6px" }}>The queue board plays a chime when a number is ready, then says the number. Upload your own short clip (mp3, wav, ogg or m4a, under 300 KB) to replace the default chime.</p>
            <label className="secondary sm filebtn">Upload sound<input type="file" accept="audio/mpeg,audio/wav,audio/ogg,audio/mp4" hidden aria-label="Upload ready sound" onChange={async (e) => {
              const f = e.target.files?.[0]; e.target.value = "";
              if (!f) return;
              if (f.size > 300 * 1024) return setMsg("That clip is too big. Use one under 300 KB.");
              const res = await fetch("/api/brand/sound", { method: "PUT", headers: { "content-type": f.type || "audio/mpeg", ...authHeader() }, body: f }).catch(() => null);
              setMsg(res?.ok ? "Ready sound saved." : ((await res?.json().catch(() => ({}))) as { error?: string } | undefined)?.error ?? "The sound was not saved.");
            }} /></label>{" "}
            <button className="secondary sm" onClick={async () => { const r = await staffFetch("/api/brand/sound", { method: "DELETE" }); setMsg("problem" in r ? r.problem : "Back to the default chime."); }}>Use the default chime</button>
          </div>
          <div className="editor">
            <label className="field">Line under the top photo<input aria-label="Tagline" maxLength={80} value={brand.tagline ?? ""} onChange={(e) => setBrand({ ...brand, tagline: e.target.value })} /></label>
            <label className="field">Special offer title (leave empty to hide the offer)<input aria-label="Offer title" maxLength={80} value={brand.promoTitle ?? ""} onChange={(e) => setBrand({ ...brand, promoTitle: e.target.value })} /></label>
            <label className="field">Special offer text<textarea aria-label="Offer text" maxLength={400} rows={3} value={brand.promoBody ?? ""} onChange={(e) => setBrand({ ...brand, promoBody: e.target.value })} /></label>
            <button className="primary sm" onClick={async () => {
              const r = await staffFetch("/api/brand/content", { method: "PUT", body: { tagline: brand.tagline ?? "", promoTitle: brand.promoTitle ?? "", promoBody: brand.promoBody ?? "" } });
              setMsg("problem" in r ? r.problem : r.res.ok ? "Shop text saved." : "The text was not saved.");
            }}>Save text</button>
          </div>
        </div>
      )}

      <h3>New pricebook</h3>
      <div className="row">
        <input placeholder="e.g. LIDO, Weekend, Grab" value={newBook} onChange={(e) => setNewBook(e.target.value)} />
        <button className="primary sm" disabled={!newBook.trim()} onClick={() => { void send("POST", "pricebooks", { name: newBook }, `${newBook} created. Pick it above and set its prices.`); setNewBook(""); }}>Create</button>
      </div>
      <ImportPanel catalog={catalog} outletId={outletId} onChanged={() => window.dispatchEvent(new Event("pos:catalog-refresh"))} />
      <div id="prices-stock"><StockPanel catalog={catalog} outletId={outletId} /></div>
      <ZonesPanel catalog={catalog} />
      <div id="prices-tax"><TaxPanel catalog={catalog} /></div>
      <PromotionsPanel catalog={catalog} outletId={outletId} />
      <PromoPricesPanel catalog={catalog} />
      <PriceChangesPanel catalog={catalog} />
      <PromoPanel />
      <p className="muted">Outlet: {outletId}. To price one outlet differently, create a pricebook and assign it to that outlet through the API for now.</p>
    </div>
  );
}
