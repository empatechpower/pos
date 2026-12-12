import { useEffect, useState, type ReactNode } from "react";
import {
  PROMO_EXAMPLES, discountOnOf, evaluatePromotions, proposeTarget, formatMoney, lineIdOfKey, menuFor, promotionLevel, productLines, promotionStatus, recommendMechanic, validatePromotion,
  type Catalog, type DiscountOn, type PromoFunder, type PromoMechanic, type PromoTarget, type Promotion,
} from "@pos/core";
import { staffFetch } from "../auth";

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
    <label style={{ display: "flex", gap: 10, alignItems: "flex-start", padding: "10px 12px", border: `1.5px solid ${picked ? "var(--orange, #e8590c)" : "var(--line, #ddd)"}`, borderRadius: 10, marginBottom: 8, cursor: "pointer" }}>
      <input type="radio" checked={picked} onChange={onPick} style={{ width: "auto", marginTop: 3 }} />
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
  const [findOut, setFindOut] = useState("");
  const [asTakeaway, setAsTakeaway] = useState(true);
  const now = Date.now();
  const list = catalog.promotions ?? [];
  const categories = [...new Set(catalog.products.map((p) => p.category))].sort();
  const nameOf = (id: string) => catalog.products.find((p) => p.id === id)?.name ?? id;
  const channelId = catalog.channels.find((c) => c.active)?.id ?? "";
  const menu = channelId ? menuFor(catalog, { outletId, channelId }) : [];
  const set = (patch: Partial<Promotion>) => setDraft((d) => (d ? { ...d, ...patch } : d));
  const setM = (patch: Partial<PromoMechanic>) => setDraft((d) => (d ? { ...d, mechanic: { ...d.mechanic, ...patch } as PromoMechanic } : d));

  function start(mechanic: PromoMechanic, extra: Partial<Promotion> = {}) {
    setDraft({ ...blank(), mechanic, startsAt: Date.parse(`${localInput(now).slice(0, 10)}T00:00${TZ}`), ...extra });
    setStep(1); setBasket({}); setMsg("");
  }
  function edit(p: Promotion) { setDraft({ ...p }); setStep(1); setBasket({}); setMsg(""); }

  async function save(status: Promotion["status"]) {
    if (!draft) return;
    const body = { ...draft, status, ...(draft.id ? {} : { id: undefined }) };
    const r = await staffFetch("/api/catalog/promotions", { method: "PUT", body });
    if (!("res" in r)) return setMsg(r.problem);
    const j = (await r.res.json().catch(() => ({}))) as { problems?: string[]; error?: string };
    if (!r.res.ok) return setMsg(`Not saved: ${j.problems?.join(" ") ?? j.error ?? "check the details"}`);
    setMsg(status === "active" ? `${draft.name} is saved and active.` : `${draft.name} is saved as a ${status === "draft" ? "draft" : "disabled promotion"}.`);
    setDraft(null); window.dispatchEvent(new Event("pos:catalog-refresh"));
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
      <p className="muted">Applied automatically at every till, the kiosk and online, also with no network. A weekly special or a member price is a price in a price list, not a promotion.</p>
      {msg && <p role="status">{msg}</p>}
    </>
  );

  if (!draft) {
    return (
      <div style={{ marginTop: 24 }}>
        {head}
        {list.length > 0 && (
          <table className="pt-table" style={{ width: "100%", marginBottom: 12 }}>
            <thead><tr><th style={{ textAlign: "left" }}>Promotion</th><th style={{ textAlign: "left" }}>What it does</th><th style={{ textAlign: "left" }}>Dates</th><th style={{ textAlign: "left" }}>Status</th><th /></tr></thead>
            <tbody>
              {list.map((p) => {
                const st = promotionStatus(p, now);
                return (
                  <tr key={p.id}>
                    <td><b>{p.name}</b><small className="muted" style={{ display: "block" }}>{p.version ? `Version ${p.version} · ` : ""}{p.stackable ? "Stackable" : "Not stackable"} · funded by {p.funder.kind === "merchant" ? "the merchant" : p.funder.kind === "supplier" ? p.funder.name ?? "the supplier" : `${p.funder.name ?? "supplier"} ${p.funder.supplierPct}% / merchant ${100 - p.funder.supplierPct}%`}</small></td>
                    <td>{describe(p)}<small className="muted" style={{ display: "block" }}>{promotionLevel(p.mechanic) === "bill" ? "Bill level" : "Item level"}</small>{p.target?.exceptCategories?.length || p.target?.exceptProductIds?.length ? <small className="muted" style={{ display: "block" }}>Excludes {[...(p.target.exceptCategories ?? []), ...(p.target.exceptProductIds ?? []).map(nameOf)].join(", ")}</small> : null}</td>
                    <td>{new Date(p.startsAt).toLocaleDateString("en-SG", { timeZone: "Asia/Singapore", dateStyle: "medium" })} to {p.endsAt ? new Date(p.endsAt - 1).toLocaleDateString("en-SG", { timeZone: "Asia/Singapore", dateStyle: "medium" }) : "no end"}</td>
                    <td>{STATUS[st]}</td>
                    <td style={{ whiteSpace: "nowrap" }}>
                      <button className="secondary sm" onClick={() => edit(p)}>Edit</button>{" "}
                      {p.status === "active" ? <button className="secondary sm" onClick={() => void setStatus(p, "disabled")}>Disable</button> : <button className="secondary sm" onClick={() => void setStatus(p, "active")}>Activate</button>}{" "}
                      <button className="secondary sm" onClick={() => void remove(p)}>Delete</button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        <h4>Add a promotion</h4>
        <p className="muted">Start from an example, or say what you want in your own words.</p>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 12 }}>
          {PROMO_EXAMPLES.map((e) => (
            <button key={e.id} className="secondary" style={{ textAlign: "left" }} onClick={() => start(e.mechanic, { name: e.title, ...(e.days ? { days: e.days } : {}), ...(e.fromMin !== undefined ? { fromMin: e.fromMin, toMin: e.toMin } : {}) })}>
              <b>{e.title}</b><small className="muted" style={{ display: "block" }}>{e.hint}</small>
            </button>
          ))}
        </div>
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <input type="text" value={words} onChange={(e) => { setWords(e.target.value); setSuggest(null); }} placeholder='For example "buy 2 drinks get 1 free" or "10% off the whole bill except packaging"' style={{ flex: 1 }} aria-label="Describe your promotion" />
          <button className="primary sm" disabled={!words.trim()} onClick={() => setSuggest(recommendMechanic(words) ?? "none")}>Suggest</button>
        </div>
        {suggest === "none" && <p className="muted">I could not match that to a mechanism. Pick the closest example above; every number can be changed in the next steps.</p>}
        {suggest && suggest !== "none" && (
          <div style={{ marginTop: 8, padding: 12, border: "1.5px solid var(--line, #ddd)", borderRadius: 10 }}>
            <b>Suggested: {MECHANIC_NAME[suggest.mechanic.kind]}</b>
            <p className="muted" style={{ margin: "4px 0 8px" }}>{suggest.why} Nothing is created yet: you confirm the items, the choices and the dates in the next steps.</p>
            {(() => {
              // The items the words point at are proposed too; for a whole-bill reward only what it excludes, as it has no items to choose.
              const billWide = promotionLevel(suggest.mechanic) === "bill";
              const said = proposeTarget(words, catalog.products.map((p) => ({ id: p.id, name: p.name, category: p.category })));
              const prop = said && billWide ? { ...said, target: { exceptCategories: said.target.exceptCategories, exceptProductIds: said.target.exceptProductIds }, names: [] as string[] } : said;
              return (
                <>
                  {prop?.exceptNames?.length ? <p className="muted" style={{ margin: "0 0 8px" }}><b>Proposed exclusion list:</b> {prop.exceptNames.join(", ")}. You can change it in step 2.</p> : null}
                  {prop && prop.names.length > 0 && <p className="muted" style={{ margin: "0 0 8px" }}><b>Proposed items:</b> {"categories" in prop.target && prop.target.categories ? `everything in ${prop.names.join(", ")}` : prop.names.join(", ")}. You can change them in step 2.</p>}
                  {!prop?.names.length && !prop?.exceptNames?.length && !billWide && <p className="muted" style={{ margin: "0 0 8px" }}>I could not tell which items you mean: you choose them in step 2.</p>}
                  <p className="muted" style={{ margin: "0 0 8px" }}>Next you confirm {suggest.mechanic.kind === "bxgy" ? "which unit is free, " : ""}the items and the dates.</p>
                  <button className="primary sm" onClick={() => start(suggest.mechanic, { name: words.trim().slice(0, 80), ...(prop ? { target: prop.target } : {}) })}>Continue with this</button>
                </>
              );
            })()}
          </div>
        )}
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
          <h4 style={{ marginBottom: 4 }}>Exclusion list</h4>
          <p className="muted">Anything on this list is excluded: it is not discounted and does not count towards the promotion. Take-away containers are items like any other, so they are covered unless their category is on this list.</p>
          <p className="muted"><b>Example:</b> {m.kind === "spend" || m.kind === "voucher" ? "spend $13 or more, with Packaging on the list. Two Laksa at $6.00 and two containers at $0.30 come to $12.60, but only the $12.00 of Laksa counts." : m.kind === "discount" && m.scope === "bill" ? "10% off the whole bill, on two Laksa at $6.00 and two containers at $0.30 ($12.60). Nothing on the list: 10% of $12.60, $1.26 off. Packaging on the list: 10% of $12.00, $1.20 off." : "a promotion on every item, with Packaging on the list, works on the food and drinks only."} Try your own in step 6.</p>
          <div role="group" aria-label="Categories to exclude" style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 10 }}>
            {categories.map((c) => <button key={c} aria-pressed={(target.exceptCategories ?? []).includes(c)} className={(target.exceptCategories ?? []).includes(c) ? "primary sm" : "secondary sm"} onClick={() => toggle("exceptCategories", c)}>{c}</button>)}
          </div>
          <input type="text" value={findOut} onChange={(e) => setFindOut(e.target.value)} placeholder="Find an item to exclude" aria-label="Find an item to exclude" />
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6, margin: "8px 0" }}>
            {(target.exceptProductIds ?? []).map((id) => <button key={id} className="primary sm" onClick={() => toggle("exceptProductIds", id)}>{nameOf(id)} ×</button>)}
            {findOut.trim() && catalog.products.filter((p) => p.name.toLowerCase().includes(findOut.toLowerCase()) && !(target.exceptProductIds ?? []).includes(p.id)).slice(0, 12).map((p) => <button key={p.id} className="secondary sm" onClick={() => toggle("exceptProductIds", p.id)}>+ {p.name}</button>)}
          </div>
    </>
  );
  const problems = validatePromotion({ ...draft, id: draft.id || "new" });
  const STEPS = ["What it does", "Which items", "Choices", "Who funds it", "Dates", "Test and save"];

  // The simulator: the draft, as if active now, together with the promotions already running.
  // A take-away basket carries each item's container, as a till's would.
  const takeaway = catalog.channels.find((c) => c.active && c.kind === "takeaway");
  const testMenu = asTakeaway && takeaway ? menuFor(catalog, { outletId, channelId: takeaway.id }) : menu;
  const lines = productLines(Object.entries(basket).filter(([, q]) => q > 0).map(([id, q]) => { const e = testMenu.find((x) => x.id === id); return { lineId: id, productId: id, unitCents: e?.priceCents ?? 0, qty: q, ...(asTakeaway && e?.pack ? { pack: e.pack } : {}) }; }))
    .map(({ lineId, ...l }) => ({ ...l, key: lineId, category: catalog.products.find((p) => p.id === l.productId)?.category }));
  const testAt = Math.max(now, Number.isFinite(draft.startsAt) ? draft.startsAt : now);
  const sim = evaluatePromotions(lines, [...list.filter((p) => p.id !== draft.id), { ...draft, id: draft.id || "new", status: "active", days: undefined, fromMin: undefined, toMin: undefined }], { at: testAt, priceOf: (id) => testMenu.find((x) => x.id === id)?.priceCents });
  const simSubtotal = lines.reduce((n, l) => n + l.unitCents * l.qty, 0);

  return (
    <div style={{ marginTop: 24 }}>
      {head}
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 12 }}>
        {STEPS.map((s, i) => <button key={s} className={step === i + 1 ? "primary sm" : "secondary sm"} onClick={() => setStep(i + 1)}>{i + 1}. {s}</button>)}
      </div>

      {step === 1 && (
        <div>
          <label style={{ display: "block", marginBottom: 10 }}>Name (customers see it on the receipt)<input type="text" value={draft.name} maxLength={80} onChange={(e) => set({ name: e.target.value })} /></label>
          <label style={{ display: "block", marginBottom: 10 }}>Mechanism
            <select value={m.kind === "discount" ? `discount:${m.scope}` : m.kind} onChange={(e) => {
              const k = e.target.value;
              const next: PromoMechanic = k === "discount:item" ? { kind: "discount", scope: "item", percent: 10 } : k === "discount:bill" ? { kind: "discount", scope: "bill", percent: 10 } : k === "reprice" ? { kind: "reprice", priceCents: 0 } : k === "bxgy" ? { kind: "bxgy", buy: 2, get: 1, percentOff: 100, freeRule: "cheapest" } : k === "pool" ? { kind: "pool", qty: 3, priceCents: 1000 } : k === "pwp" ? { kind: "pwp", thresholdCents: 2500, priceCents: 990 } : k === "voucher" ? { kind: "voucher", thresholdCents: 5000, voucherCents: 500, validAfterDays: 1, validDays: 14, maxRedeem: 2 } : { kind: "spend", thresholdCents: 5000, amountCents: 500 };
              // The whole bill has no chosen items of its own; the exclusion list stays.
              set({ mechanic: next, ...(promotionLevel(next) === "bill" ? { target: { ...target, categories: undefined, productIds: undefined } } : {}) });
            }}>
              <optgroup label="Item level">
                <option value="discount:item">Percentage or amount off items</option>
                <option value="reprice">Set price (items ring at a price)</option>
                <option value="bxgy">Buy X Get Y</option>
                <option value="pool">Mix and match (any N for a price)</option>
                <option value="pwp">Purchase with purchase (spend $X, buy chosen items at a special price)</option>
              </optgroup>
              <optgroup label="Bill level">
                <option value="discount:bill">Percentage or amount off the whole bill</option>
                <option value="spend">Spend threshold (spend $X, get a reward)</option>
                <option value="voucher">Bounce-back voucher (spend $X, get a voucher for a later visit)</option>
              </optgroup>
            </select>
          </label>
          {(m.kind === "discount" || m.kind === "spend") && (
            <div style={{ marginBottom: 10 }}>
              {m.kind === "spend" && num("Spend at least $", dollars(m.thresholdCents), (v) => setM({ thresholdCents: cents(v) ?? 0 }))}
              <label style={{ marginRight: 12 }}><input type="radio" style={{ width: "auto" }} checked={m.percent !== undefined} onChange={() => setM({ percent: 10, amountCents: undefined })} /> Percentage</label>
              <label style={{ marginRight: 12 }}><input type="radio" style={{ width: "auto" }} checked={m.percent === undefined} onChange={() => setM({ percent: undefined, amountCents: 500 })} /> Amount</label>
              {m.percent !== undefined ? num("% off", String(m.percent), (v) => setM({ percent: Number(v) || 0 }), 60) : num(m.kind === "discount" && m.scope === "item" ? "$ off each" : "$ off", dollars(m.amountCents), (v) => setM({ amountCents: cents(v) ?? 0 }))}
            </div>
          )}
          {m.kind === "voucher" && (
            <div style={{ marginBottom: 10 }}>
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
          {m.kind === "pwp" && <div style={{ marginBottom: 10 }}>{num("Spend at least $", dollars(m.thresholdCents), (v) => setM({ thresholdCents: cents(v) ?? 0 }))}{num("then each chosen item is $", dollars(m.priceCents), (v) => setM({ priceCents: cents(v) ?? 0 }))}<p className="muted">The spend is counted on the other items in the same order, never on the special-price items themselves, and two orders cannot be added together. If the order drops below the amount, the items go back to their normal price by themselves.</p></div>}
          {m.kind === "reprice" && <div style={{ marginBottom: 10 }}>{num("Each rings at $", dollars(m.priceCents), (v) => setM({ priceCents: cents(v) ?? 0 }))}</div>}
          {m.kind === "bxgy" && <div style={{ marginBottom: 10 }}>{num("Buy", String(m.buy), (v) => setM({ buy: Number(v) || 0 }), 50)}{num("get", String(m.get), (v) => setM({ get: Number(v) || 0 }), 50)}{m.freeRule === "cheapest" && num("at % off (100 = free)", String(m.percentOff), (v) => { const pct = Number(v) || 0; setM({ percentOff: pct, ...(pct >= 100 ? { discountOn: undefined } : !draft.id && !m.discountOn ? { discountOn: "dearest" as const } : {}) }); }, 60)}</div>}
          {m.kind === "pool" && <div style={{ marginBottom: 10 }}>{num("Any", String(m.qty), (v) => setM({ qty: Number(v) || 0 }), 50)}{num("for $", dollars(m.priceCents), (v) => setM({ priceCents: cents(v) ?? 0 }))}<p className="muted">The set price applies only when it is cheaper for the customer than the items' normal prices.</p></div>}
        </div>
      )}

      {step === 2 && promotionLevel(m) === "bill" && (
        <div>
          <p className="muted">This is a bill-level promotion: it covers the whole bill, take-away containers included, less anything on the exclusion list. To choose particular items instead, go back to step 1 and pick a promotion at item level.</p>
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
          <p className="muted">{m.kind === "pwp" ? "The items sold at the special price once the spend is reached (required)." : m.kind === "bxgy" || m.kind === "pool" ? "The pool: the items that count towards the set." : "The items it applies to."} Nothing ticked means every item.</p>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 10 }}>
            {categories.map((c) => <button key={c} className={(target.categories ?? []).includes(c) ? "primary sm" : "secondary sm"} onClick={() => toggle("categories", c)}>{c}</button>)}
          </div>
          <input type="text" value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find an item to add" />
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6, margin: "8px 0" }}>
            {(target.productIds ?? []).map((id) => <button key={id} className="primary sm" onClick={() => toggle("productIds", id)}>{nameOf(id)} ×</button>)}
            {find.trim() && catalog.products.filter((p) => p.name.toLowerCase().includes(find.toLowerCase()) && !(target.productIds ?? []).includes(p.id)).slice(0, 12).map((p) => <button key={p.id} className="secondary sm" onClick={() => toggle("productIds", p.id)}>+ {p.name}</button>)}
          </div>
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
          <p><b>{draft.name || "(no name yet)"}</b>: {describe(draft)}. {draft.stackable ? "Stackable" : "Not stackable"}.</p>
          <h4>Try a test basket</h4>
          <p className="muted">Nothing here reaches a till. It shows what would fire, together with the promotions already running, on a day and hour this one runs.</p>
          {takeaway && <label style={{ display: "block", marginBottom: 8 }}><input type="checkbox" style={{ width: "auto" }} checked={asTakeaway} onChange={(e) => setAsTakeaway(e.target.checked)} /> Take-away order (adds each item's container)</label>}
          <input type="text" value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find an item to add to the test basket" />
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6, margin: "8px 0" }}>
            {find.trim() && testMenu.filter((p) => p.name.toLowerCase().includes(find.toLowerCase())).slice(0, 12).map((p) => <button key={p.id} className="secondary sm" onClick={() => setBasket((b) => ({ ...b, [p.id]: (b[p.id] ?? 0) + 1 }))}>+ {p.name} {formatMoney(p.priceCents)}</button>)}
          </div>
          {lines.length > 0 && (
            <table className="pt-table" style={{ width: "100%", maxWidth: 560 }}>
              <tbody>
                {lines.map((l) => (
                  <tr key={l.key}>
                    <td>{nameOf(l.productId)}</td>
                    <td>{lineIdOfKey(l.key) !== l.key ? <>{l.qty} <small className="muted">added by the system</small></> : <><button className="secondary sm" onClick={() => setBasket((b) => ({ ...b, [l.key]: Math.max(0, (b[l.key] ?? 0) - 1) }))}>−</button> {l.qty} <button className="secondary sm" onClick={() => setBasket((b) => ({ ...b, [l.key]: (b[l.key] ?? 0) + 1 }))}>+</button></>}</td>
                    <td style={{ textAlign: "right" }}>{formatMoney(l.unitCents * l.qty)}{sim.lines[l.key]?.savingCents ? <small className="muted" style={{ display: "block" }}>−{formatMoney(sim.lines[l.key]!.savingCents)}</small> : null}</td>
                  </tr>
                ))}
                <tr><td colSpan={2}>Subtotal</td><td style={{ textAlign: "right" }}>{formatMoney(simSubtotal)}</td></tr>
                {sim.applied.map((a) => <tr key={a.promotionId}><td colSpan={2}>{a.name}{a.gifts?.map((g) => ` · free ${nameOf(g.productId)} ×${g.qty}`).join("")}</td><td style={{ textAlign: "right" }}>−{formatMoney(a.savingCents)}</td></tr>)}
                {sim.lost.map((a) => <tr key={a.promotionId}><td colSpan={3} className="muted">{a.name} also qualifies (it would save {formatMoney(a.savingCents)}) but does not apply: another way saves the customer more.</td></tr>)}
                <tr><td colSpan={2}><b>Items after promotions</b></td><td style={{ textAlign: "right" }}><b>{formatMoney(sim.itemsCents)}</b></td></tr>
              </tbody>
            </table>
          )}
          {lines.length > 0 && !sim.applied.length && <p className="muted">No promotion fires on this basket.</p>}
          {problems.length > 0 && <ul>{problems.map((p) => <li key={p}>{p}</li>)}</ul>}
          <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
            <button className="primary" disabled={problems.length > 0} onClick={() => void save("active")}>Save and activate</button>
            <button className="secondary" disabled={problems.length > 0} onClick={() => void save("draft")}>Save as draft</button>
          </div>
        </div>
      )}

      <div style={{ display: "flex", gap: 8, marginTop: 16 }}>
        {step > 1 && <button className="secondary sm" onClick={() => setStep(step - 1)}>Back</button>}
        {step < 6 && <button className="primary sm" onClick={() => setStep(step + 1)}>Next</button>}
        <button className="secondary sm" onClick={() => setDraft(null)}>Cancel</button>
      </div>
    </div>
  );
}
