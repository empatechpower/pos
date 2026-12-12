import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  PROMO_EXAMPLES, discountOnOf, evaluatePromotions, proposeTarget, formatMoney, lineIdOfKey, menuFor, pricebookChain, qualifies, promotionLevel, productLines, promotionStatus, recommendMechanic, validatePromotion,
  type Catalog, type DiscountOn, type PromoFunder, type PromoMechanic, type PromoTarget, type Promotion,
} from "@pos/core";
import { staffFetch } from "../auth";
import "../promotions.css";

const TZ = "+08:00";
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const dollars = (c: number | undefined) => (c === undefined ? "" : (c / 100).toFixed(2));
const cents = (s: string) => (/^\d+(\.\d{1,2})?$/.test(s.trim()) ? Math.round(Number(s) * 100) : undefined);
const localInput = (ms: number | undefined) => (ms === undefined ? "" : new Date(ms + 8 * 3600_000).toISOString().slice(0, 16));
const fromInput = (s: string) => (s ? Date.parse(`${s}${TZ}`) : undefined);
const hhmm = (m: number | undefined) => (m === undefined ? "" : `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`);
const minutes = (s: string) => (/^\d{2}:\d{2}$/.test(s) ? Number(s.slice(0, 2)) * 60 + Number(s.slice(3)) : undefined);
const STATUS: Record<string, string> = { draft: "Draft", disabled: "Disabled", scheduled: "Scheduled", active: "Active", ongoing: "Ongoing", expired: "Expired", used_up: "Used up (limit reached)" };

const MECHANIC_NAME: Record<PromoMechanic["kind"], string> = { discount: "Percentage or amount off", reprice: "Set price", bxgy: "Buy X Get Y", pool: "Mix and match", spend: "Spend threshold", pwp: "Purchase with purchase", voucher: "Bounce-back voucher" };

/** The kinds of promotion, by level, each as the merchant would say it. */
const KINDS: ReadonlyArray<{ level: "item" | "bill"; title: string; hint: string; make: PromoMechanic }> = [
  { level: "item", title: "Money off items", hint: "10% off all noodles", make: { kind: "discount", scope: "item", percent: 10 } },
  { level: "item", title: "Set price", hint: "Nasi Lemak at $6", make: { kind: "reprice", priceCents: 0 } },
  { level: "item", title: "Buy X Get Y", hint: "Buy 2 drinks, get 1 free", make: { kind: "bxgy", buy: 2, get: 1, percentOff: 100, freeRule: "cheapest" } },
  { level: "item", title: "Mix and match", hint: "Any 3 snacks for $10", make: { kind: "pool", qty: 3, priceCents: 1000 } },
  { level: "item", title: "Purchase with purchase", hint: "Spend $25, get a Storage Box for $9.90", make: { kind: "pwp", thresholdCents: 2500, priceCents: 990 } },
  { level: "bill", title: "Money off the whole bill", hint: "10% off the bill", make: { kind: "discount", scope: "bill", percent: 10 } },
  { level: "bill", title: "Spend and save", hint: "Spend $50, get $5 off", make: { kind: "spend", thresholdCents: 5000, amountCents: 500 } },
  { level: "bill", title: "Voucher for next visit", hint: "Spend $50, get a $5 voucher", make: { kind: "voucher", thresholdCents: 5000, voucherCents: 500, validAfterDays: 1, validDays: 14, maxRedeem: 2 } },
];
const sameKind = (a: PromoMechanic, b: PromoMechanic) => a.kind === b.kind && (a.kind !== "discount" || b.kind !== "discount" || a.scope === b.scope);

/** Choosing categories and items: what is picked stays in view, one box finds both, and the categories can be browsed. */
function ItemPicker({ catalog, cats, ids, onCat, onItem, none, find, label }: { catalog: Catalog; cats: readonly string[]; ids: readonly string[]; onCat: (c: string) => void; onItem: (id: string) => void; none: string; find: string; label: string }) {
  const [q, setQ] = useState("");
  const all = [...new Set(catalog.products.map((p) => p.category))].sort();
  const count = (c: string) => catalog.products.filter((p) => p.category === c).length;
  const t = q.trim().toLowerCase();
  const foundCats = t ? all.filter((c) => c.toLowerCase().includes(t) && !cats.includes(c)).slice(0, 5) : [];
  const foundItems = t ? catalog.products.filter((p) => p.name.toLowerCase().includes(t) && !ids.includes(p.id)).slice(0, 8) : [];
  return (
    <div className="promo-pick" role="group" aria-label={label}>
      <div className="promo-chips">
        {!cats.length && !ids.length && <span className="none">{none}</span>}
        {cats.map((c) => <button key={c} className="picked" aria-label={`Remove ${c}`} onClick={() => onCat(c)}>All {c} ×</button>)}
        {ids.map((id) => { const n = catalog.products.find((p) => p.id === id)?.name ?? id; return <button key={id} className="picked" aria-label={`Remove ${n}`} onClick={() => onItem(id)}>{n} ×</button>; })}
      </div>
      <input type="text" value={q} onChange={(e) => setQ(e.target.value)} placeholder={find} aria-label={find} />
      {t && (
        <div className="promo-results">
          {foundCats.map((c) => <button key={c} onClick={() => { onCat(c); setQ(""); }}><span>All {c}</span><small>category, {count(c)} item{count(c) === 1 ? "" : "s"}</small></button>)}
          {foundItems.map((p) => <button key={p.id} onClick={() => { onItem(p.id); setQ(""); }}><span>{p.name}</span><small>{p.category}</small></button>)}
          {!foundCats.length && !foundItems.length && <div className="muted">Nothing else on your menu is called "{q.trim()}".</div>}
        </div>
      )}
      <details>
        <summary>Browse all {all.length} categories</summary>
        <div className="promo-chips">{all.map((c) => <button key={c} aria-pressed={cats.includes(c)} className={cats.includes(c) ? "picked" : ""} onClick={() => onCat(c)}>{c}{cats.includes(c) ? " ×" : ""}</button>)}</div>
      </details>
    </div>
  );
}

/** What a promotion does, in one line. */
function describe(p: Promotion): string {
  const m = p.mechanic;
  switch (m.kind) {
    case "discount": return `${m.percent !== undefined ? `${m.percent}%` : formatMoney(m.amountCents ?? 0)} off ${m.scope === "bill" ? "the whole bill" : m.percent !== undefined ? "the items" : "each item"}`;
    case "reprice": return `Items ring at ${formatMoney(m.priceCents)}`;
    case "bxgy": return `Buy ${m.buy}, get ${m.get} ${m.percentOff === 100 ? "free" : `at ${m.percentOff}% off`} (${m.freeRule === "named" ? "a named product" : m.percentOff === 100 ? "cheapest free" : ON_LABEL[discountOnOf(m) ?? "cheapest"]})`;
    case "pool": return `Any ${m.qty} for ${formatMoney(m.priceCents)}`;
    case "voucher": return `Spend ${formatMoney(m.thresholdCents)} or more, get a ${formatMoney(m.voucherCents)} voucher valid from ${m.validAfterDays === 1 ? "the next day" : `${m.validAfterDays} days later`} for ${m.validDays} days`;
    case "pwp": return `Spend ${formatMoney(m.thresholdCents)} or more on other items, then the chosen items are ${formatMoney(m.priceCents)} each${p.maxPerOrder ? ` (up to ${p.maxPerOrder})` : ""}`;
    case "spend": return `Spend ${formatMoney(m.thresholdCents)} or more, get ${m.percent !== undefined ? `${m.percent}%` : formatMoney(m.amountCents ?? 0)} off`;
  }
}

/** One choice with its impact in plain words; the recommended path is marked (handbook 4.3). */
/** Where a "buy X get Y at % off" discount lands (Addendum 1), in a few words. */
const ON_LABEL: Record<DiscountOn, string> = { dearest: "on the most expensive item", added: "on the item added last", cheapest: "on the cheapest item", cashier: "cashier chooses the item" };

function Choice({ picked, onPick, title, impact, recommended }: { picked: boolean; onPick: () => void; title: string; impact: string; recommended?: boolean }) {
  return (
    <label style={{ display: "flex", gap: 10, alignItems: "flex-start", padding: "10px 12px", border: `1.5px solid ${picked ? "var(--orange, #e8590c)" : "var(--line, #ddd)"}`, background: picked ? "var(--selected)" : "#fff", borderRadius: 10, marginBottom: 8, cursor: "pointer" }}>
      <input type="radio" checked={picked} onChange={onPick} style={{ width: "auto", flex: "none", marginTop: 3 }} />
      <span><b>{title}</b>{recommended && <span style={{ marginLeft: 8, padding: "1px 8px", borderRadius: 999, background: "#eef6ee", color: "#2e7d32", fontSize: 11, fontWeight: 700 }}>Recommended</span>}<span className="muted" style={{ display: "block", fontSize: 13 }}>{impact}</span></span>
    </label>
  );
}

const blank = (): Promotion => ({ id: "", name: "", mechanic: { kind: "discount", scope: "item", percent: 10 }, stackable: true, funder: { kind: "merchant" }, startsAt: NaN, status: "draft" });

/**
 * Promotions (Promotion Engine handbook, 6 Dec 2026): guided setup, never a bare form. It opens from real examples or from the merchant's
 * own words, shows the impact and the recommended path at every choice, always asks for the dates, and lets a test basket be run through
 * the promotion before it goes live.
 */
export function PromotionsPanel({ catalog, outletId }: { catalog: Catalog; outletId: string }) {
  const [draft, setDraft] = useState<Promotion | null>(null);
  const [step, setStep] = useState(0);
  // The shop's split-bill setting (Ruling 4): one setting for the whole shop, shown here because it only matters once there are promotions.
  const [splitShare, setSplitShare] = useState<boolean | null>(null);
  const [splitMsg, setSplitMsg] = useState("");
  useEffect(() => { void staffFetch("/api/settings").then(async (r) => { if ("res" in r && r.res.ok) setSplitShare(!!((await r.res.json()) as { splitSharePromo?: boolean }).splitSharePromo); }); }, []);
  const saveSplit = async (on: boolean) => {
    if (on === splitShare) return;
    const r = await staffFetch("/api/settings", { method: "PUT", body: { splitSharePromo: on } });
    if ("res" in r && r.res.ok) { setSplitShare(on); setSplitMsg("Saved for the whole shop. Tills pick it up on their next reload."); }
    else setSplitMsg("res" in r && r.res.status === 403 ? "Only someone who manages staff and settings can change this." : "Could not save.");
  };
  const [words, setWords] = useState("");
  const [suggest, setSuggest] = useState<ReturnType<typeof recommendMechanic> | "none" | null>(null);
  const [msg, setMsg] = useState("");
  const [basket, setBasket] = useState<Record<string, number>>({});
  const [find, setFind] = useState("");
  const [asTakeaway, setAsTakeaway] = useState(true);
  const now = Date.now();
  const list = catalog.promotions ?? [];
  const nameOf = (id: string) => catalog.products.find((p) => p.id === id)?.name ?? id;
  const top = useRef<HTMLDivElement>(null);
  const go = (n: number) => { setStep(n); setFind(""); top.current?.scrollIntoView({ block: "start" }); };
  /** Which items, in words: what it covers, and what it leaves alone. */
  const covers = (p: Promotion) => promotionLevel(p.mechanic) === "bill" ? "" : [...(p.target?.categories ?? []).map((c) => `all ${c}`), ...(p.target?.productIds ?? []).map(nameOf)].join(", ") || "every item";
  const excluded = (p: Promotion) => [...(p.target?.exceptCategories ?? []), ...(p.target?.exceptProductIds ?? []).map(nameOf)];
  const dates = (p: Promotion) => !Number.isFinite(p.startsAt) ? "No start date yet" : `${new Date(p.startsAt).toLocaleDateString("en-SG", { timeZone: "Asia/Singapore", dateStyle: "medium" })} to ${p.endsAt ? new Date(p.endsAt - 1).toLocaleDateString("en-SG", { timeZone: "Asia/Singapore", dateStyle: "medium" }) : "no end date"}`;
  const channelId = catalog.channels.find((c) => c.active)?.id ?? "";
  const menu = channelId ? menuFor(catalog, { outletId, channelId }) : [];
  const set = (patch: Partial<Promotion>) => setDraft((d) => (d ? { ...d, ...patch } : d));
  const setM = (patch: Partial<PromoMechanic>) => setDraft((d) => (d ? { ...d, mechanic: { ...d.mechanic, ...patch } as PromoMechanic } : d));

  function start(mechanic: PromoMechanic, extra: Partial<Promotion> = {}) {
    setDraft({ ...blank(), mechanic, startsAt: Date.parse(`${localInput(now).slice(0, 10)}T00:00${TZ}`), ...extra });
    go(1); setBasket({}); setMsg("");
  }
  function edit(p: Promotion) { setDraft({ ...p }); go(1); setBasket({}); setMsg(""); }

  async function save(status: Promotion["status"]) {
    if (!draft) return;
    const body = { ...draft, status, ...(draft.id ? {} : { id: undefined }) };
    const r = await staffFetch("/api/catalog/promotions", { method: "PUT", body });
    if (!("res" in r)) return setMsg(r.problem);
    const j = (await r.res.json().catch(() => ({}))) as { problems?: string[]; error?: string };
    if (!r.res.ok) return setMsg(`Not saved: ${j.problems?.join(" ") ?? j.error ?? "check the details"}`);
    setMsg(status === "active" ? `${draft.name} is saved and turned on.` : `${draft.name} is saved as a ${status === "draft" ? "draft" : "disabled promotion"}.`);
    setDraft(null); setWords(""); setSuggest(null); window.dispatchEvent(new Event("pos:catalog-refresh"));
  }
  async function remove(p: Promotion) {
    const r = await staffFetch(`/api/catalog/promotions/${encodeURIComponent(p.id)}`, { method: "DELETE" });
    if ("res" in r && r.res.ok) { setMsg(`${p.name} was deleted.`); window.dispatchEvent(new Event("pos:catalog-refresh")); }
  }
  async function setStatus(p: Promotion, status: Promotion["status"]) {
    const r = await staffFetch("/api/catalog/promotions", { method: "PUT", body: { ...p, status } });
    if (!("res" in r)) return setMsg(r.problem);
    if (!r.res.ok) { const j = (await r.res.json().catch(() => ({}))) as { problems?: string[]; error?: string }; return setMsg(`${p.name} was not changed: ${j.problems?.join(" ") ?? j.error ?? "check the details"}`); }
    setMsg(""); window.dispatchEvent(new Event("pos:catalog-refresh"));
  }

  const head = (
    <>
      <h3>Promotions</h3>
      <p className="muted lead">Applied by themselves at every till, the kiosk and online, even with no network. For a weekly special or a member price, use a price list instead.</p>
      {msg && <p className="flash" role="status">{msg}</p>}
    </>
  );

  if (!draft) {
    return (
      <div className="promo" id="prices-promotions" ref={top}>
        {head}
        {list.length > 0 && (
          <div className="promo-list">
            {list.map((p) => {
              const st = promotionStatus(p, now);
              const out = excluded(p);
              return (
                <div className="promo-card promo-item" key={p.id}>
                  <div>
                    <b>{p.name}</b> <span className={`promo-badge${st === "active" || st === "ongoing" ? " live" : ""}`}>{STATUS[st]}</span> <span className="promo-badge">{promotionLevel(p.mechanic) === "bill" ? "Bill level" : "Item level"}</span>
                    <p>{describe(p)}{covers(p) ? `, on ${covers(p)}` : ""}{out.length ? `. Not on: ${out.join(", ")}` : ""}.</p>
                    <p className="muted"><small>{dates(p)} · {p.stackable ? "Stackable" : "Not stackable"} · Paid by {p.funder.kind === "merchant" ? "the merchant" : p.funder.kind === "supplier" ? p.funder.name ?? "the supplier" : `${p.funder.name ?? "supplier"} ${p.funder.supplierPct}% and the merchant ${100 - p.funder.supplierPct}%`}{p.version ? ` · Version ${p.version}` : ""}</small></p>
                  </div>
                  <div className="acts">
                    <button className="secondary sm" onClick={() => edit(p)}>Edit</button>
                    {p.status === "active" ? <button className="secondary sm" onClick={() => void setStatus(p, "disabled")}>Turn off</button> : <button className="secondary sm" onClick={() => void setStatus(p, "active")}>Turn on</button>}
                    <button className="secondary sm" onClick={() => void remove(p)}>Delete</button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
        <div className="promo-card">
          <h4 style={{ marginTop: 0 }}>Add a promotion</h4>
          <p className="muted" style={{ marginTop: 0 }}>Say what you want in your own words.</p>
          <form className="promo-words" onSubmit={(e) => { e.preventDefault(); if (words.trim()) setSuggest(recommendMechanic(words) ?? "none"); }}>
            <input type="text" value={words} onChange={(e) => { setWords(e.target.value); setSuggest(null); }} placeholder="10% off the whole bill except packaging" aria-label="Describe your promotion" />
            <button type="submit" className="primary" disabled={!words.trim()}>Suggest</button>
          </form>
          {suggest === "none" && <div className="promo-suggest" role="status">I could not work that one out. Start from the closest example below; you can change every number in it.</div>}
          {suggest && suggest !== "none" && (() => {
            // The items the words point at are proposed too; for a whole-bill reward only what it excludes, as it has no items to choose.
            const billWide = promotionLevel(suggest.mechanic) === "bill";
            const said = proposeTarget(words, catalog.products.map((p) => ({ id: p.id, name: p.name, category: p.category })));
            const prop = said && billWide ? { ...said, target: { exceptCategories: said.target.exceptCategories, exceptProductIds: said.target.exceptProductIds }, names: [] as string[] } : said;
            const like: Promotion = { ...blank(), mechanic: suggest.mechanic, ...(prop ? { target: prop.target as PromoTarget } : {}) };
            // "Except" was said, but nothing on the menu has that name: say so, rather than quietly covering it.
            const lost = /\b(except|exclud|but not|not including)/i.test(words) && !prop?.exceptNames?.length;
            return (
              <div className="promo-suggest" role="status">
                <b>{describe(like)}</b>
                <p>{billWide ? "On the whole bill" : prop?.names.length ? `On ${covers(like)}` : "You choose the items next"}{prop?.exceptNames?.length ? `. Not on: ${prop.exceptNames.join(", ")}` : ""}.</p>
                {lost && <p><b>I could not find what to exclude on your menu.</b> You can choose it in step 2.</p>}
                <button className="primary sm" onClick={() => start(suggest.mechanic, { name: words.trim().slice(0, 80), ...(prop ? { target: prop.target } : {}) })}>Continue with this</button> <small className="muted">Nothing is saved until the last step.</small>
              </div>
            );
          })()}
          <h4>Or start from an example</h4>
          <div className="promo-examples">
            {PROMO_EXAMPLES.map((e) => (
              <button key={e.id} onClick={() => start(e.mechanic, { name: e.title, ...(e.days ? { days: e.days } : {}), ...(e.fromMin !== undefined ? { fromMin: e.fromMin, toMin: e.toMin } : {}) })}>
                <b>{e.title}</b><small>{e.hint}</small>
              </button>
            ))}
          </div>
        </div>
      </div>
    );
  }

  const m = draft.mechanic;
  const target = draft.target ?? {};
  const toggle = (key: keyof PromoTarget, v: string) => {
    const cur = target[key] ?? [];
    const next = cur.includes(v) ? cur.filter((x) => x !== v) : [...cur, v];
    set({ target: { ...target, [key]: next } });
  };
  const num = (label: string, value: string, on: (v: string) => void, width = 90): ReactNode => (
    <label style={{ display: "inline-flex", gap: 6, alignItems: "center", marginRight: 12 }}>{label}<input type="text" inputMode="decimal" value={value} onChange={(e) => on(e.target.value)} style={{ width }} /></label>
  );
  // Both levels have it: only which items are CHOSEN belongs to item level.
  const exclusions = (
    <>
      <h4>Exclusion list</h4>
      <p className="muted" style={{ marginTop: 0 }}>Items here get no discount and do not count towards the promotion. Take-away containers are covered like any other item, so add their category here if you do not want to discount them.</p>
      <ItemPicker catalog={catalog} label="Exclusion list" cats={target.exceptCategories ?? []} ids={target.exceptProductIds ?? []} onCat={(c) => toggle("exceptCategories", c)} onItem={(id) => toggle("exceptProductIds", id)} none="Nothing is excluded." find="Find a category or item to exclude" />
      <p className="promo-eg"><b>Example.</b> {m.kind === "spend" || m.kind === "voucher" ? "Two Laksa at $6.00 and two containers at $0.30 come to $12.60. With Packaging excluded, only $12.00 counts towards the amount to spend." : m.kind === "discount" && m.scope === "bill" ? "Two Laksa at $6.00 and two containers at $0.30 come to $12.60. 10% off is $1.26. With Packaging excluded it is 10% of $12.00, so $1.20." : "A promotion on every item, with Packaging excluded, works on the food and drinks only."} You can try your own basket in step 6.</p>
    </>
  );
  const problems = validatePromotion({ ...draft, id: draft.id || "new" });
  const STEPS = ["What it does", "Items", "Rules", "Who pays", "Dates", "Test and save"];

  // The simulator: the draft, as if active now, together with the promotions already running.
  // A take-away basket carries each item's container, as a till's would.
  const takeaway = catalog.channels.find((c) => c.active && c.kind === "takeaway");
  const testMenu = asTakeaway && takeaway ? menuFor(catalog, { outletId, channelId: takeaway.id }) : menu;
  const lines = productLines(Object.entries(basket).filter(([id, q]) => q > 0 && testMenu.some((x) => x.id === id)).map(([id, q]) => { const e = testMenu.find((x) => x.id === id); return { lineId: id, productId: id, unitCents: e?.priceCents ?? 0, qty: q, ...(asTakeaway && e?.pack ? { pack: e.pack } : {}) }; }))
    .map(({ lineId, ...l }) => ({ ...l, key: lineId, category: catalog.products.find((p) => p.id === l.productId)?.category }));
  const testChannel = asTakeaway && takeaway ? takeaway : catalog.channels.find((c) => c.id === channelId);
  /** Why an item cannot be put in this basket, so a search never just comes back empty. */
  const whyNot = (id: string): string => {
    const book = pricebookChain(catalog, { outletId, channelId: testChannel?.id ?? "" })[0];
    if (!book || book.prices[id] === undefined) return `It has no price on the "${book?.name ?? "price"}" price list, so it is not sold on ${testChannel?.name ?? "this channel"}. Set its price at the top of this page: choose that pricebook, then type the price.`;
    return book.off?.includes(id) ? `It is switched off on the "${book.name}" price list.` : `It is not on sale on ${testChannel?.name ?? "this channel"} today.`;
  };
  const cannot = Object.entries(basket).filter(([id, q]) => q > 0 && !testMenu.some((x) => x.id === id)).map(([id]) => id);
  const searched = find.trim().toLowerCase();
  const foundHere = searched ? testMenu.filter((p) => p.name.toLowerCase().includes(searched)).slice(0, 8) : [];
  const foundAway = searched ? catalog.products.filter((p) => !p.systemManaged && p.name.toLowerCase().includes(searched) && !testMenu.some((x) => x.id === p.id)).slice(0, 4) : [];
  const testAt = Math.max(now, Number.isFinite(draft.startsAt) ? draft.startsAt : now);
  const sim = evaluatePromotions(lines, [...list.filter((p) => p.id !== draft.id), { ...draft, id: draft.id || "new", status: "active", days: undefined, fromMin: undefined, toMin: undefined }], { at: testAt, priceOf: (id) => testMenu.find((x) => x.id === id)?.priceCents });
  const simSubtotal = lines.reduce((n, l) => n + l.unitCents * l.qty, 0);

  return (
    <div className="promo" id="prices-promotions" ref={top}>
      <h3>{draft.id ? "Change a promotion" : "New promotion"}</h3>
      {msg && <p className="flash" role="status">{msg}</p>}
      <div className="promo-now">
        <b>{draft.name || "(no name yet)"}</b>
        <span className="say">{describe(draft)}{covers(draft) ? `, on ${covers(draft)}` : ""}.</span>
        <span className="promo-badge">{promotionLevel(m) === "bill" ? "Bill level" : "Item level"}</span>
        {excluded(draft).length > 0 && <span className="promo-badge excl">Not on: {excluded(draft).join(", ")}</span>}
        <span className="promo-badge">{draft.stackable ? "Stackable" : "Not stackable"}</span>
        <span className="promo-badge">{dates(draft)}</span>
      </div>
      <p className="promo-where" aria-hidden="true">Step {step} of {STEPS.length}: <b>{STEPS[step - 1]}</b></p>
      <ol className="promo-steps" aria-label="Steps">
        {STEPS.map((s, i) => <li key={s} className={step === i + 1 ? "on" : step > i + 1 ? "done" : ""}><button aria-current={step === i + 1 ? "step" : undefined} aria-label={`Step ${i + 1}: ${s}`} onClick={() => go(i + 1)}><i>{i + 1}</i><span>{s}</span></button></li>)}
      </ol>
      <div className="promo-card promo-step">

      {step === 1 && (
        <div>
          <label className="full">Name (customers see it on the receipt)<input type="text" value={draft.name} maxLength={80} onChange={(e) => set({ name: e.target.value })} /></label>
          <h4>What kind of promotion?</h4>
          <div className="promo-kinds">
            {(["item", "bill"] as const).map((lv) => (
              <div key={lv} role="group" aria-label={lv === "item" ? "Item level" : "Bill level"}>
                <p><b>{lv === "item" ? "Item level" : "Bill level"}</b><small>{lv === "item" ? "On the items you choose." : "On the whole bill."}</small></p>
                {KINDS.filter((k) => k.level === lv).map((k) => (
                  <button key={k.title} aria-pressed={sameKind(k.make, m)} onClick={() => {
                    if (sameKind(k.make, m)) return;
                    // The whole bill has no chosen items of its own; the exclusion list stays.
                    set({ mechanic: k.make, ...(lv === "bill" ? { target: { ...target, categories: undefined, productIds: undefined } } : {}) });
                  }}>{k.title}<small>{k.hint}</small></button>
                ))}
              </div>
            ))}
          </div>
          <h4>The numbers</h4>
          {(m.kind === "discount" || m.kind === "spend") && (
            <div className="promo-nums">
              {m.kind === "spend" && num("Spend at least $", dollars(m.thresholdCents), (v) => setM({ thresholdCents: cents(v) ?? 0 }))}
              <label style={{ marginRight: 12 }}><input type="radio" style={{ width: "auto" }} checked={m.percent !== undefined} onChange={() => setM({ percent: 10, amountCents: undefined })} /> Percentage</label>
              <label style={{ marginRight: 12 }}><input type="radio" style={{ width: "auto" }} checked={m.percent === undefined} onChange={() => setM({ percent: undefined, amountCents: 500 })} /> Amount</label>
              {m.percent !== undefined ? num("% off", String(m.percent), (v) => setM({ percent: Number(v) || 0 }), 60) : num(m.kind === "discount" && m.scope === "item" ? "$ off each" : "$ off", dollars(m.amountCents), (v) => setM({ amountCents: cents(v) ?? 0 }))}
            </div>
          )}
          {m.kind === "voucher" && (
            <div className="promo-nums">
              {num("Spend at least $", dollars(m.thresholdCents), (v) => setM({ thresholdCents: cents(v) ?? 0 }))}
              {num("voucher worth $", dollars(m.voucherCents), (v) => setM({ voucherCents: cents(v) ?? 0 }))}
              <div style={{ marginTop: 8 }}>
                {num("Valid from (days after the visit)", String(m.validAfterDays), (v) => setM({ validAfterDays: Math.floor(Number(v)) || 0 }), 50)}
                {num("for (days)", String(m.validDays), (v) => setM({ validDays: Math.floor(Number(v)) || 0 }), 60)}
                {num("Most per transaction (empty = no limit)", m.maxRedeem ? String(m.maxRedeem) : "", (v) => setM({ maxRedeem: Number(v) > 0 ? Math.floor(Number(v)) : undefined }), 50)}
              </div>
              <p className="muted">The voucher is issued when the bill is paid and printed on the receipt with its code and dates. It is never valid on the same visit (1 = from the next day, recommended), is used once, and is voided if the bill that earned it is refunded. Recommended: a limit of 1 or 2 per transaction, so a stack of vouchers cannot pay for a whole order. The spend is counted after this order's own promotions.</p>
            </div>
          )}
          {m.kind === "pwp" && <div className="promo-nums">{num("Spend at least $", dollars(m.thresholdCents), (v) => setM({ thresholdCents: cents(v) ?? 0 }))}{num("then each chosen item is $", dollars(m.priceCents), (v) => setM({ priceCents: cents(v) ?? 0 }))}<p className="muted">The spend is counted on the other items in the same order, never on the special-price items themselves, and two orders cannot be added together. If the order drops below the amount, the items go back to their normal price by themselves.</p></div>}
          {m.kind === "reprice" && <div className="promo-nums">{num("Each rings at $", dollars(m.priceCents), (v) => setM({ priceCents: cents(v) ?? 0 }))}</div>}
          {m.kind === "bxgy" && <div className="promo-nums">{num("Buy", String(m.buy), (v) => setM({ buy: Number(v) || 0 }), 50)}{num("get", String(m.get), (v) => setM({ get: Number(v) || 0 }), 50)}{m.freeRule === "cheapest" && num("at % off (100 = free)", String(m.percentOff), (v) => { const pct = Number(v) || 0; setM({ percentOff: pct, ...(pct >= 100 ? { discountOn: undefined } : !draft.id && !m.discountOn ? { discountOn: "dearest" as const } : {}) }); }, 60)}</div>}
          {m.kind === "pool" && <div className="promo-nums">{num("Any", String(m.qty), (v) => setM({ qty: Number(v) || 0 }), 50)}{num("for $", dollars(m.priceCents), (v) => setM({ priceCents: cents(v) ?? 0 }))}<p className="muted">The set price applies only when it is cheaper for the customer than the items' normal prices.</p></div>}
        </div>
      )}

      {step === 2 && promotionLevel(m) === "bill" && (
        <div>
          <h4>Which items?</h4>
          <p style={{ marginTop: 0 }}><b>The whole bill</b>, take-away containers included. <span className="muted">To choose particular items instead, pick an item-level promotion in step 1.</span></p>
          {[...(target.categories ?? []), ...(target.productIds ?? [])].length > 0 && (
            <div role="alert">
              <p>It was saved with chosen items, which a bill-level promotion no longer has.</p>
              <button className="secondary" onClick={() => set({ target: { ...target, categories: undefined, productIds: undefined } })}>Clear the chosen items and use the whole bill</button>
            </div>
          )}
          {exclusions}
        </div>
      )}
      {step === 2 && promotionLevel(m) === "item" && (
        <div>
          <h4>Which items?</h4>
          <p className="muted" style={{ marginTop: 0 }}>{m.kind === "pwp" ? "The items sold at the special price once the spend is reached." : m.kind === "bxgy" || m.kind === "pool" ? "The items that count towards the set." : "The items it applies to."}</p>
          <ItemPicker catalog={catalog} label="Items in this promotion" cats={target.categories ?? []} ids={target.productIds ?? []} onCat={(c) => toggle("categories", c)} onItem={(id) => toggle("productIds", id)} none={m.kind === "pwp" ? "Choose at least one item." : "Every item on the menu."} find="Find a category or item to include" />
          {exclusions}
        </div>
      )}

      {step === 3 && (
        <div>
          {m.kind === "bxgy" && (
            <>
              {m.freeRule === "cheapest" && m.percentOff > 0 && m.percentOff < 100 ? (
                <>
                  <h4>Which item does the {m.percentOff}% off land on?</h4>
                  <p className="muted" style={{ marginTop: -4 }}>A promotion is there to make the customer keep buying. You choose, for this promotion only.</p>
                  <Choice picked={(m.discountOn ?? "cheapest") === "dearest"} onPick={() => setM({ discountOn: "dearest" })} recommended title="The most expensive qualifying item" impact="The discount lands on the dearer item, so adding it is a clear bargain. This is what makes the extra item attractive, and it gives away the most per sale." />
                  <Choice picked={m.discountOn === "added"} onPick={() => setM({ discountOn: "added" })} title="The item added to trigger the reward" impact="The discount lands on whatever was rung up last: the extra item your staff just offered. Easy to say at the counter: add one more, it is half price. The saving depends on the order the items were entered." />
                  <Choice picked={(m.discountOn ?? "cheapest") === "cheapest"} onPick={() => setM({ discountOn: "cheapest" })} title="The cheapest qualifying item" impact="The discount lands on what the customer was already buying. Customers are less likely to add the extra item. It costs you the least per sale." />
                  <Choice picked={m.discountOn === "cashier"} onPick={() => setM({ discountOn: "cashier" })} title="The cashier selects at the till" impact="Your staff tap the item that carries the discount, so the customer feels the offer was made for them. Their choice is printed on the ticket and kept in the order's record. Until they tap, and on the kiosk and online shop where there is no cashier, it lands on the most expensive item." />
                </>
              ) : (
                <>
                <h4>Which unit is free?</h4>
                <Choice picked={m.freeRule === "cheapest"} onPick={() => setM({ freeRule: "cheapest", namedProductId: undefined })} recommended title="The cheapest qualifying unit" impact={`The customer must have all ${m.buy + m.get} in the basket; the cheapest ${m.get === 1 ? "one" : `${m.get}`} of each set of ${m.buy + m.get} ${m.get === 1 ? "is" : "are"} free. It costs you less than a named product, and nobody can swap in a dearer item to get it free. With several sets, the dearest items are grouped together, so adding an item never makes the customer's bill worse.`} />
                <Choice picked={m.freeRule === "named"} onPick={() => setM({ freeRule: "named", percentOff: 100 })} title="A named product" impact={`Buying ${m.buy} adds the product you name at $0, even if the customer did not ask for it. Simple to advertise ("free Coke"), but it gives away that product every time, so it costs more when the named product is dear.`} />
                {m.freeRule === "named" && <label style={{ display: "block", marginBottom: 10 }}>The free product<select value={m.namedProductId ?? ""} onChange={(e) => setM({ namedProductId: e.target.value || undefined })}><option value="">Choose…</option>{catalog.products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>}
                </>
              )}
            </>
          )}
          <h4>Can it combine with other promotions?</h4>
          <Choice picked={draft.stackable} onPick={() => set({ stackable: true })} title="Stackable: Yes" impact="It applies together with your other stackable promotions on the same order. Customers save more, and you give away more when several apply at once." />
          <Choice picked={!draft.stackable} onPick={() => set({ stackable: false })} recommended={m.kind === "spend" || (m.kind === "discount" && m.scope === "bill")} title="Stackable: No" impact="It applies alone. When other promotions also qualify, the customer gets whichever way saves them most, never both. Use it for large discounts you do not want added on top of others." />
          {(m.kind === "bxgy" || m.kind === "pool") && splitShare !== null && (
            <>
              <h4>When a bill with this promotion is split</h4>
              <p className="muted" style={{ marginTop: 0 }}>This is one setting for the whole shop and all its promotions, not just this one.</p>
              <Choice picked={!splitShare} onPick={() => void saveSplit(false)} recommended title="Keep the set on one check" impact="The items of one set (for example the three drinks of a Buy 2 Get 1 Free) stay together on one check, and the till tells the cashier why. Nobody ends up paying for a friend's free item, and the discount is never divided. A table that wants those items on different checks cannot have it." />
              <Choice picked={splitShare} onPick={() => void saveSplit(true)} title="Allow split bills to share a single promotion discount" impact="The items of a set can go on different checks. The discount is worked out once on the whole order and each check carries its own lines' share (the check holding the free item pays 0 for it). The checks still add up exactly to the bill, but guests may argue about who got the free one." />
              {splitMsg && <p className="muted" role="status">{splitMsg}</p>}
            </>
          )}
          <h4>Limits</h4>
          {m.kind === "pwp" && <div>{num("Most special-price items per order (empty = no limit)", draft.maxPerOrder ? String(draft.maxPerOrder) : "", (v) => set({ maxPerOrder: Number(v) > 0 ? Math.floor(Number(v)) : undefined }), 60)}<p className="muted">Recommended: set a limit (4 is common). Without one, a single qualifying order can buy any number at the special price, including for resale.</p></div>}
          {(m.kind === "bxgy" || m.kind === "pool") && <div>{num(m.kind === "pool" ? "Most sets per order (empty = no limit)" : "Most free or reduced units per order (empty = no limit)", draft.maxPerOrder ? String(draft.maxPerOrder) : "", (v) => set({ maxPerOrder: Number(v) > 0 ? Math.floor(Number(v)) : undefined }), 60)}<p className="muted">No limit: a customer buying a very large quantity earns the reward every time. A limit closes that; 2 to 4 is common.</p></div>}
          <div>{num("Most times one member can use it (empty = no limit)", draft.maxPerCustomer ? String(draft.maxPerCustomer) : "", (v) => set({ maxPerCustomer: Number(v) > 0 ? Math.floor(Number(v)) : undefined }), 60)}<p className="muted">Counted for members only (a guest cannot be recognised): online, at the kiosk, and at the till when the member is attached to the order. Useful for a welcome offer; leave empty for an everyday promotion.</p></div>
          <div>{num("Most orders in total (empty = no limit)", draft.maxTotal ? String(draft.maxTotal) : "", (v) => set({ maxTotal: Number(v) > 0 ? Math.floor(Number(v)) : undefined }), 80)}<p className="muted">"First 100 orders": after the last one it stops everywhere and shows as Used up. A till that is offline at that moment may still give it until it is back online.</p></div>
          <label><input type="checkbox" style={{ width: "auto" }} checked={!!draft.memberOnly} onChange={(e) => set({ memberOnly: e.target.checked || undefined })} /> Members only (a member must be attached to the order)</label>
        </div>
      )}

      {step === 4 && (
        <div>
          <h4>Who pays for the discount?</h4>
          <Choice picked={draft.funder.kind === "merchant"} onPick={() => set({ funder: { kind: "merchant" } })} recommended title="The merchant" impact="You bear the whole discount. Choose this unless a supplier has agreed to pay." />
          <Choice picked={draft.funder.kind === "supplier"} onPick={() => set({ funder: { kind: "supplier", name: (draft.funder as { name?: string }).name } })} title="The supplier or brand" impact="Every redemption is recorded as owed to you by the supplier, so you can claim it back. Only choose it with an agreement in hand." />
          <Choice picked={draft.funder.kind === "shared"} onPick={() => set({ funder: { kind: "shared", supplierPct: 50, name: (draft.funder as { name?: string }).name } })} title="Shared" impact="The discount is split between you and the supplier at the percentage you state; each redemption records both parts." />
          {draft.funder.kind !== "merchant" && (
            <div>
              <label style={{ display: "block", marginBottom: 8 }}>Supplier or brand name<input type="text" maxLength={80} value={draft.funder.name ?? ""} onChange={(e) => set({ funder: { ...draft.funder, name: e.target.value } as PromoFunder })} /></label>
              {draft.funder.kind === "shared" && num("Supplier's share %", String(draft.funder.supplierPct), (v) => set({ funder: { ...draft.funder, supplierPct: Number(v) || 0 } as PromoFunder }), 60)}
            </div>
          )}
        </div>
      )}

      {step === 5 && (
        <div>
          <label style={{ display: "block", marginBottom: 10 }}>Starts (required)<input type="datetime-local" value={localInput(Number.isFinite(draft.startsAt) ? draft.startsAt : undefined)} onChange={(e) => set({ startsAt: fromInput(e.target.value) ?? NaN })} /></label>
          <Choice picked={draft.endsAt === undefined} onPick={() => set({ endsAt: undefined })} title="Ongoing (no end date)" impact="It keeps running until you disable it. Good for a standing offer; easy to forget, so check it now and then." />
          <Choice picked={draft.endsAt !== undefined} onPick={() => set({ endsAt: (Number.isFinite(draft.startsAt) ? draft.startsAt : now) + 7 * 86400_000 })} recommended title="Ends on a date" impact="It stops by itself and shows as Expired. Customers act sooner when an offer has an end." />
          {draft.endsAt !== undefined && <label style={{ display: "block", marginBottom: 10 }}>Ends (it runs up to this moment)<input type="datetime-local" value={localInput(draft.endsAt)} onChange={(e) => set({ endsAt: fromInput(e.target.value) })} /></label>}
          <h4>Only on some days or hours (optional)</h4>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 8 }}>
            {DAYS.map((d, i) => <button key={d} className={(draft.days ?? []).includes(i) ? "primary sm" : "secondary sm"} onClick={() => { const cur = draft.days ?? []; const next = cur.includes(i) ? cur.filter((x) => x !== i) : [...cur, i].sort(); set({ days: next.length ? next : undefined }); }}>{d}</button>)}
          </div>
          <label style={{ marginRight: 12 }}>From <input type="time" value={hhmm(draft.fromMin)} onChange={(e) => set({ fromMin: minutes(e.target.value) })} style={{ width: 120 }} /></label>
          <label>to <input type="time" value={hhmm(draft.toMin)} onChange={(e) => set({ toMin: minutes(e.target.value) })} style={{ width: 120 }} /></label>
          <p className="muted">No days ticked means every day; no hours means all day. Singapore time.</p>
        </div>
      )}

      {step === 6 && (
        <div>
          <h4>Try it on a test basket</h4>
          <p className="muted" style={{ marginTop: 0 }}>Nothing here reaches a till. Promotions that are already running are counted too.</p>
          {takeaway && (
            <div className="promo-modes" role="group" aria-label="Kind of order">
              <button aria-pressed={asTakeaway} onClick={() => setAsTakeaway(true)}>Take-away, with containers</button>
              <button aria-pressed={!asTakeaway} onClick={() => setAsTakeaway(false)}>{catalog.channels.find((c) => c.id === channelId)?.name ?? "Dine in"}</button>
            </div>
          )}
          <div className="promo-pick">
            <input type="text" value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find an item to add" aria-label="Find an item to add to the test basket" />
            {searched && (
              <div className="promo-results">
                {foundHere.map((p) => <button key={p.id} onClick={() => setBasket((b) => ({ ...b, [p.id]: (b[p.id] ?? 0) + 1 }))}><span>{p.name}{basket[p.id] ? <b> ×{basket[p.id]}</b> : null}</span><small>{formatMoney(p.priceCents)} · tap to add</small></button>)}
                {foundAway.map((p) => <div key={p.id} className="why"><b>{p.name} cannot be added</b><span>{whyNot(p.id)}</span></div>)}
                {!foundHere.length && !foundAway.length && <div className="muted">Nothing on your menu is called "{find.trim()}".</div>}
              </div>
            )}
          </div>
          {cannot.map((id) => <p key={id} className="promo-eg"><b>{nameOf(id)} is not in this basket.</b> {whyNot(id)}</p>)}
          {lines.length === 0 ? <div className="promo-empty">Add an item to see what the customer would pay.</div> : (
            <div className="promo-bill" aria-label="Test bill">
              {lines.map((l) => {
                const byItself = lineIdOfKey(l.key) !== l.key;
                const who = { productId: l.productId, category: l.category };
                const why = qualifies(draft.target, who) ? "" : excluded(draft).length && !qualifies({ exceptCategories: target.exceptCategories, exceptProductIds: target.exceptProductIds }, who) ? "Excluded" : "Not one of the chosen items";
                const off = sim.lines[l.key]?.savingCents ?? 0;
                return (
                  <div key={l.key}>
                    <span className="nm">{nameOf(l.productId)}{byItself ? ` ×${l.qty}` : ""}<small>{formatMoney(l.unitCents)} each{byItself ? ", added by the system" : ""}</small>{why && <span className="promo-badge excl">{why}</span>}</span>
                    {!byItself && <span className="promo-qty"><button aria-label={`One ${nameOf(l.productId)} less`} onClick={() => setBasket((b) => ({ ...b, [l.key]: Math.max(0, (b[l.key] ?? 0) - 1) }))}>−</button>{l.qty}<button aria-label={`One ${nameOf(l.productId)} more`} onClick={() => setBasket((b) => ({ ...b, [l.key]: (b[l.key] ?? 0) + 1 }))}>+</button></span>}
                    <span className="amt">{formatMoney(l.unitCents * l.qty)}{off ? <small className="off" style={{ display: "block" }}>−{formatMoney(off)}</small> : null}</span>
                  </div>
                );
              })}
              <div className="sum"><span className="nm">Subtotal</span><span className="amt">{formatMoney(simSubtotal)}</span></div>
              {sim.applied.map((a) => <div key={a.promotionId} className="sum"><span className="nm">{a.name || "This promotion"}{a.gifts?.map((g) => `, free ${nameOf(g.productId)} ×${g.qty}`).join("")}{a.voucher ? <small>The customer gets a {formatMoney(a.voucher.amountCents)} voucher for a later visit.</small> : null}</span><span className="amt off">{a.savingCents ? `−${formatMoney(a.savingCents)}` : ""}</span></div>)}
              {sim.lost.map((a) => <div key={a.promotionId} className="sum"><span className="nm muted">{a.name || "This promotion"} would save {formatMoney(a.savingCents)}, but another promotion saves the customer more.</span></div>)}
              {!sim.applied.length && <div className="sum"><span className="nm muted">No promotion applies to this basket.</span></div>}
              <div className="total"><span className="nm">Customer pays<small>Before any service charge and tax</small></span><span className="amt">{formatMoney(sim.itemsCents)}</span></div>
            </div>
          )}
          {problems.length > 0 && <div className="promo-problems" role="alert"><b>Fix this before saving</b><ul>{problems.map((p) => <li key={p}>{p}</li>)}</ul></div>}
        </div>
      )}
      </div>

      <div className="promo-foot">
        {step > 1 && <button className="secondary" onClick={() => go(step - 1)}>Back</button>}
        <button className="secondary" onClick={() => { setDraft(null); setMsg(""); }}>Cancel</button>
        <span className="gap" />
        {step < 6 ? <button className="primary" onClick={() => go(step + 1)}>Next: {STEPS[step]}</button> : (
          <>
            <button className="secondary" disabled={problems.length > 0} onClick={() => void save("draft")}>Save as draft</button>
            <button className="primary" disabled={problems.length > 0} onClick={() => void save("active")}>Save and turn on</button>
          </>
        )}
      </div>
    </div>
  );
}
