import { Fragment, useEffect, useState, type CSSProperties } from "react";
import { staffFetch } from "../auth";
import { codesOf, splitBarcodes, OPTION_PREFIXES, PREFIX_LABEL, SPLIT_MAX_PARTS, SPLIT_MIN_PARTS, cellChoiceId, comboSaving, formatMoney, isCombo, optionPriceKey, validateOptions, variantAxes, type Catalog, type OptionChoice, type OptionGroup, type Product, type VariantCell } from "@pos/core";

const uid = (p: string) => `${p}${Math.random().toString(36).slice(2, 7)}`;
const toCents = (t: string): number | null => {
  const n = Number(t.trim() === "" ? "0" : t.trim());
  return Number.isFinite(n) && n >= 0 && n < 10000 ? Math.round(n * 100) : null;
};
const KIND_LABEL: Record<OptionGroup["kind"], string> = { single: "Choose one", multi: "Choose any", qty: "Add several (quantities)" };

interface Props {
  product: Product;
  catalog: Catalog;
  /** Saves the groups ([] clears them). Resolves to an error message, or null when it worked. */
  /** `optionPrices`: per price list, the option prices that changed ("group>choice" ids as `optionPriceKey`; null = back to the option's own price). */
  onSave: (groups: OptionGroup[], bcrs: boolean, bcrsUnits: number, optionPrices: Record<string, Record<string, number | null>>) => Promise<string | null>;
  onClose: () => void;
}

/**
 * Variants, modifiers and combo slots for one item. A normal group offers typed-in choices (Hot / Cold, Extra egg +$2).
 * A combo slot offers other menu items (Fries, Nuggets, Coke) and each can carry a top-up, so a combo is
 * "one price, with the parts the customer may swap".
 */
export function OptionsEditor({ product, catalog, onSave, onClose }: Props) {
  const [groups, setGroups] = useState<OptionGroup[]>(() => structuredClone(product.options ?? []));
  const [prices, setPrices] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [bcrs, setBcrs] = useState(!!product.bcrs);
  const [units, setUnits] = useState(String(product.bcrsUnits ?? 1));
  const unitsN = /^\d{1,2}$/.test(units.trim()) && Number(units) >= 1 ? Number(units) : null;
  const menu = catalog.products.filter((p) => p.id !== product.id && !isCombo(p.options)).sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name));
  const defaultBook = catalog.pricebooks.find((b) => b.id === catalog.defaultPricebookId);
  const priceOf = (id: string) => defaultBook?.prices[id] ?? null;
  const isSlot = (g: OptionGroup) => g.choices.some((c) => c.productId) || (g as OptionGroup & { _slot?: boolean })._slot === true;

  // Option prices on the other price lists (14 Nov handout 1.6: modifier prices, variant prices and combo upcharges follow the price list,
  // like the item's own price). Typed as text; empty = the same as the price on the option itself.
  const otherBooks = catalog.pricebooks.filter((b) => b.id !== catalog.defaultPricebookId);
  const bookKey = (bookId: string, gid: string, cid: string) => `${bookId}\u0000${gid}\u0000${cid}`;
  const [bookPrices, setBookPrices] = useState<Record<string, string>>(() => {
    const out: Record<string, string> = {};
    for (const b of otherBooks) for (const g of product.options ?? []) for (const c of g.choices) {
      const v = b.optionPrices?.[optionPriceKey(product.id, g.id, c.id)]; if (v !== undefined) out[bookKey(b.id, g.id, c.id)] = (v / 100).toFixed(2);
      // A combination of the two variant axes is priced on a price list under the two choices' ids joined.
      for (const bId of Object.keys(c.cells ?? {})) { const cv = b.optionPrices?.[optionPriceKey(product.id, g.id, cellChoiceId(c.id, bId))]; if (cv !== undefined) out[bookKey(b.id, g.id, cellChoiceId(c.id, bId))] = (cv / 100).toFixed(2); }
    }
    return out;
  });
  const [showBooks, setShowBooks] = useState(() => Object.keys(bookPrices).length > 0);
  const centsOf = (t: string | undefined): number | null | "bad" => { const x = (t ?? "").trim(); if (!x) return null; const n = Math.round(Number(x) * 100); return /^\d+(\.\d{1,2})?$/.test(x) && Number.isSafeInteger(n) ? n : "bad"; };

  // The shop's stock items, for a choice that uses stock of its own (handout 1.2 and 1.3).
  const [stockItems, setStockItems] = useState<Array<{ id: string; name: string; unit: string }>>([]);
  useEffect(() => {
    void (async () => {
      const r = await staffFetch("/api/inventory");
      if ("res" in r && r.res.ok) setStockItems(((await r.res.json()) as { items: Array<{ id: string; name: string; unit: string }> }).items);
    })();
  }, []);

  const patch = (gi: number, f: (g: OptionGroup) => OptionGroup) => setGroups((cur) => cur.map((g, i) => (i === gi ? f(g) : g)));
  const patchChoice = (gi: number, ci: number, f: (c: OptionChoice) => OptionChoice) => patch(gi, (g) => ({ ...g, choices: g.choices.map((c, i) => (i === ci ? f(c) : c)) }));
  const setDefault = (gi: number, ci: number) => patch(gi, (g) => ({ ...g, choices: g.choices.map((c, i) => ({ ...c, default: i === ci ? true : undefined })) }));

  // The variant grid (kickoff specification C3.2): with two variant groups, each combination of one choice from each is one variant with
  // its own price, barcode, cost and stock. The combinations are kept on the first variant group's choices, by the second's choice id.
  const axes = variantAxes(groups);
  const cellAt = (aId: string, bId: string): VariantCell | undefined => axes?.[0].choices.find((c) => c.id === aId)?.cells?.[bId] ?? axes?.[1].choices.find((c) => c.id === bId)?.cells?.[aId];
  const patchCell = (aId: string, bId: string, f: (c: VariantCell) => VariantCell) => {
    if (!axes) return;
    const next = f(cellAt(aId, bId) ?? {});
    const empty = next.priceCents === undefined && !next.barcode && !next.costCents && !next.uses?.length && !next.soldOut && !next.off;
    setGroups((cur) => cur.map((g) => {
      if (g.id === axes[0].id) return { ...g, choices: g.choices.map((c) => { if (c.id !== aId) return c; const cells = { ...(c.cells ?? {}) }; if (empty) delete cells[bId]; else cells[bId] = next; const { cells: _c, ...rest } = c; void _c; return Object.keys(cells).length ? { ...rest, cells } : rest; }) };
      // Anything left on the other group from before the groups were reordered is taken off: the first group holds the grid.
      if (g.id === axes[1].id) return { ...g, choices: g.choices.map((c) => { if (c.id !== bId || !c.cells?.[aId]) return c; const cells = { ...c.cells }; delete cells[aId]; const { cells: _c, ...rest } = c; void _c; return Object.keys(cells).length ? { ...rest, cells } : rest; }) };
      return g;
    }));
  };
  const [cellPrices, setCellPrices] = useState<Record<string, string>>({});

  const addGroup = (slot: boolean) =>
    setGroups((cur) => [
      ...cur,
      slot
        ? ({ id: uid("s"), name: "", kind: "single", required: true, choices: [], _slot: true } as OptionGroup)
        : { id: uid("g"), name: "", kind: "single", required: false, choices: [{ id: uid("c"), name: "", priceCents: 0 }] },
    ]);

  const addPart = (gi: number, productId: string) => {
    const part = menu.find((p) => p.id === productId);
    if (!part) return;
    patch(gi, (g) => (g.choices.some((c) => c.productId === productId) ? g : { ...g, choices: [...g.choices, { id: productId, name: part.name, priceCents: 0, productId, ...(g.choices.length ? {} : { default: true }) }] }));
  };

  const anySplit = groups.some((g) => g.split);
  const clean = (): OptionGroup[] => {
    const out = cleanGroups();
    // Combinations belong to the first of exactly two variant groups, and only for choices that still exist. Anything else is dropped;
    // combinations found on the second group (the groups were reordered) are moved across.
    const ax = variantAxes(out);
    const grid = new Map<string, Record<string, VariantCell>>();
    if (ax) {
      const put = (aId: string, bId: string, cell: VariantCell) => { if (ax[0].choices.some((c) => c.id === aId) && ax[1].choices.some((c) => c.id === bId)) { const row = grid.get(aId) ?? {}; row[bId] ??= cell; grid.set(aId, row); } };
      for (const c of ax[0].choices) for (const [bId, cell] of Object.entries(c.cells ?? {})) put(c.id, bId, cell);
      for (const c of ax[1].choices) for (const [aId, cell] of Object.entries(c.cells ?? {})) put(aId, c.id, cell);
    }
    return out.map((g) => ({ ...g, choices: g.choices.map((c) => { const { cells: _c, ...rest } = c; void _c; const row = ax && g.id === ax[0].id ? grid.get(c.id) : undefined; return row && Object.keys(row).length ? { ...rest, cells: row } : rest; }) }));
  };
  const cleanGroups = (): OptionGroup[] =>
    groups.map((g) => {
      const { _slot, ...rest } = g as OptionGroup & { _slot?: boolean };
      void _slot;
      return {
        ...rest,
        name: rest.name.trim(),
        required: rest.kind === "single" ? rest.required : false,
        variant: rest.kind === "single" && rest.required && rest.variant ? true : undefined,
        // Splitting into parts is for choose-one and choose-any groups that are not the item's size; only a size sets its own number of parts.
        allocCents: rest.choices.some((c) => c.productId) ? rest.allocCents : undefined,
        upsell: rest.upsell && rest.kind === "single" && rest.choices.some((c) => c.productId) ? true : undefined,
        split: rest.split && rest.kind !== "qty" && !(rest.kind === "single" && rest.required && rest.variant) && !rest.choices.some((c) => c.productId) ? rest.split : undefined,
        choices: rest.choices.map((c) => ({ ...c, name: c.name.trim(), default: rest.kind === "single" && rest.required ? c.default : undefined, splitParts: rest.kind === "single" && rest.required && rest.variant && anySplit ? c.splitParts : undefined })),
      };
    });

  const problems = validateOptions(product.id, clean()).map((p) => p.replace(`${product.id}: `, ""));
  const slotWithoutPart = groups.some((g) => isSlot(g) && !g.choices.length);

  async function save() {
    // A required choose-one group needs a starting choice: use the first one when none is marked.
    const out = clean().map((g) => (g.kind === "single" && g.required && g.choices.length && !g.choices.some((c) => c.default) ? { ...g, choices: g.choices.map((c, i) => (i === 0 ? { ...c, default: true } : c)) } : g));
    if (bcrs && unitsN === null) return setError("Containers per item must be a whole number from 1 to 99.");
    // What changed on the other price lists, for the options that are still here.
    const changes: Record<string, Record<string, number | null>> = {};
    for (const b of otherBooks) for (const g of out) for (const c of g.choices) {
      const want = centsOf(bookPrices[bookKey(b.id, g.id, c.id)]);
      if (want === "bad") return setError(`The price of ${c.name || "an option"} on ${b.name} must be an amount like 1.50, or empty.`);
      const key = optionPriceKey(product.id, g.id, c.id);
      const have = b.optionPrices?.[key] ?? null;
      if (want !== have) (changes[b.id] ??= {})[key] = want;
    }
    const ax = variantAxes(out);
    if (ax) for (const b of otherBooks) for (const a of ax[0].choices) for (const c2 of ax[1].choices) {
      const id = cellChoiceId(a.id, c2.id);
      const want = centsOf(bookPrices[bookKey(b.id, ax[0].id, id)]);
      if (want === "bad") return setError(`The price of ${a.name} + ${c2.name} on ${b.name} must be an amount like 1.50, or empty.`);
      const key = optionPriceKey(product.id, ax[0].id, id);
      const have = b.optionPrices?.[key] ?? null;
      if (want !== have) (changes[b.id] ??= {})[key] = want;
    }
    setSaving(true);
    setError(await onSave(out, bcrs, bcrs ? unitsN! : 1, changes));
    setSaving(false);
  }

  const base = priceOf(product.id);
  const saved = base === null ? 0 : comboSaving(base, clean(), priceOf);

  return (
    <div className="rn-back" onClick={onClose}>
      <div className="rn-modal oe-modal" role="dialog" aria-modal="true" aria-label={`Options for ${product.name}`} onClick={(e) => e.stopPropagation()}>
        <h3>Options and combo: {product.name}</h3>
        <label className="oe-bcrs"><input type="checkbox" checked={bcrs} onChange={(e) => setBcrs(e.target.checked)} /> Container deposit (BCRS) applies to this item: S$0.10 is added for each container sold</label>
        {bcrs && (
          <label className="oe-bcrs">
            Containers in one of this item
            <input type="text" inputMode="numeric" value={units} onChange={(e) => setUnits(e.target.value)} style={{ width: 56 }} aria-label="Containers per item" />
            <span className="muted">{unitsN && unitsN > 1 ? `A pack: S$${(unitsN * 0.1).toFixed(2)} deposit for each one sold (${unitsN} × S$0.10).` : "1 for a single can or bottle; 6 for a 6-pack, 24 for a carton."}</span>
          </label>
        )}
        <p className="muted">
          Options change an item (Hot or Cold, Extra egg). A combo slot lets the customer pick a part from your menu (Side: Fries, Nuggets). The item's own price is the price of the combo;
          each part can add a top-up.
        </p>

        {groups.map((g, gi) => {
          const slot = isSlot(g);
          return (
            <section key={g.id} className="oe-group">
              <div className="oe-head">
                <input placeholder={slot ? "Slot name, e.g. Side" : "Group name, e.g. Hot or cold"} value={g.name} maxLength={60} onChange={(e) => patch(gi, (x) => ({ ...x, name: e.target.value }))} aria-label="Group name" />
                <button className="secondary sm" aria-label="Move up" disabled={gi === 0} onClick={() => setGroups((c) => { const n = [...c]; [n[gi - 1]!, n[gi]!] = [n[gi]!, n[gi - 1]!]; return n; })}>↑</button>
                <button className="secondary sm" aria-label="Remove group" onClick={() => setGroups((c) => c.filter((_, i) => i !== gi))}>✕</button>
              </div>
              {!slot && (
                <div className="oe-row">
                  <select value={g.kind} aria-label="How customers choose" onChange={(e) => patch(gi, (x) => ({ ...x, kind: e.target.value as OptionGroup["kind"], required: e.target.value === "single" ? x.required : false, variant: undefined }))}>
                    {(Object.keys(KIND_LABEL) as Array<OptionGroup["kind"]>).map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
                  </select>
                  {g.kind === "single" && (
                    <label><input type="checkbox" checked={g.required} onChange={(e) => patch(gi, (x) => ({ ...x, required: e.target.checked, variant: e.target.checked ? x.variant : undefined }))} /> Must choose</label>
                  )}
                  {g.kind !== "single" && (
                    <>
                      <label title="Fewest units the customer must pick (counting quantities). Leave empty for none.">Min <input style={{ width: 52 }} inputMode="numeric" aria-label="Minimum units" value={g.min ?? ""} onChange={(e) => patch(gi, (x) => ({ ...x, min: e.target.value === "" ? undefined : Math.max(0, Math.floor(Number(e.target.value.replace(/\D/g, "")) || 0)) }))} /></label>
                      <label title="Most units in total. Leave empty for no limit.">Max <input style={{ width: 52 }} inputMode="numeric" aria-label="Maximum units" value={g.max ?? ""} onChange={(e) => patch(gi, (x) => ({ ...x, max: e.target.value === "" ? undefined : Math.max(1, Math.floor(Number(e.target.value.replace(/\D/g, "")) || 1)) }))} /></label>
                      <label title="The first units picked, in the order they were picked, cost nothing; later ones pay their own price.">Free <input style={{ width: 52 }} inputMode="numeric" aria-label="Free units" value={g.free ?? ""} onChange={(e) => patch(gi, (x) => ({ ...x, free: e.target.value === "" ? undefined : Math.max(0, Math.floor(Number(e.target.value.replace(/\D/g, "")) || 0)) || undefined }))} /></label>
                    </>
                  )}
                  {g.kind === "single" && g.required && (
                    <label title="Each choice is its own line in the bag, e.g. Hot and Iced coffee."><input type="checkbox" checked={!!g.variant} onChange={(e) => patch(gi, (x) => ({ ...x, variant: e.target.checked || undefined }))} /> Variant</label>
                  )}
                  {g.kind !== "qty" && !g.variant && (
                    <>
                      <label title="For a pizza or cake: a choice can go on some parts of the item instead of all of it. Choose one = each part takes one (flavours). Choose any = a choice goes on any parts (toppings).">
                        <input type="checkbox" aria-label="Can be split into parts" checked={!!g.split} onChange={(e) => patch(gi, (x) => ({ ...x, split: e.target.checked ? { parts: groups.find((o) => o.split)?.split?.parts ?? 2 } : undefined }))} /> Split into parts
                      </label>
                      {g.split && (
                        <>
                          <label title={`How many equal parts the item is cut into: 2 for halves, 8 for eight slices (${SPLIT_MIN_PARTS} to ${SPLIT_MAX_PARTS}). Every group that splits on this item uses the same number.`}>Parts <input style={{ width: 52 }} inputMode="numeric" aria-label="Number of parts" value={g.split.parts || ""}
                            onChange={(e) => { const n = Math.floor(Number(e.target.value.replace(/\D/g, "")) || 0); setGroups((cur) => cur.map((x) => (x.split ? { ...x, split: { ...x.split, parts: n } } : x))); }} /></label>
                          <label title="Off: a choice on some parts costs that share of its price (half the pizza = half the price). On: it costs its full price however it is split.">
                            <input type="checkbox" aria-label="Charge full price on a part" checked={!!g.split.fullPrice} onChange={(e) => patch(gi, (x) => ({ ...x, split: { parts: x.split!.parts, ...(e.target.checked ? { fullPrice: true } : {}) } }))} /> Full price on a part
                          </label>
                        </>
                      )}
                    </>
                  )}
                </div>
              )}
              {slot && <div className="muted oe-note">Customer picks one. The ● part is what they get unless they change it. One part only = a fixed part. If a part has options of its own (Hot or Iced, extra cheese), the customer chooses them here inside the combo.</div>}
              {slot && g.kind === "single" && (
                <div className="oe-row">
                  <label title="When a customer or cashier picks one of this slot's items on its own, they are asked whether to make it this combo, with the extra price shown. They can always say no and keep the single item.">
                    <input type="checkbox" checked={!!g.upsell} onChange={(e) => patch(gi, (x) => ({ ...x, upsell: e.target.checked || undefined }))} /> Offer this combo when one of these items is chosen on its own ("Make it a meal?")
                  </label>
                </div>
              )}
              {slot && (
                <div className="oe-row">
                  <label title="For reports only: how much of the combo's price belongs to this slot (Main S$7, Side S$3, Drink S$2). It never changes what the customer pays. Leave empty and the combo's price is shared by what the parts sell for alone.">
                    This slot's share of the combo price, for reports (optional) S$ <input style={{ width: 80 }} inputMode="decimal" aria-label={`Share of the combo price for ${g.name || "this slot"}`} placeholder="by price" defaultValue={g.allocCents === undefined ? "" : (g.allocCents / 100).toFixed(2)}
                      onBlur={(e) => { const t = e.target.value.trim(); const n = Math.round(Number(t) * 100); const v = t === "" || !Number.isFinite(n) || n < 0 ? undefined : n; e.target.value = v === undefined ? "" : (v / 100).toFixed(2); patch(gi, (x) => ({ ...x, allocCents: v })); }} />
                  </label>
                </div>
              )}

              {g.choices.map((c, ci) => (
                <Fragment key={c.id}>
                <div className="oe-choice">
                  {g.kind === "single" && g.required && (
                    <input type="radio" name={`def-${g.id}`} checked={!!c.default} onChange={() => setDefault(gi, ci)} aria-label="Starting choice" title="Starting choice" />
                  )}
                  {slot ? (
                    <span className="oe-name">{c.name}<small className="muted"> · alone {priceOf(c.productId ?? "") === null ? "no price" : formatMoney(priceOf(c.productId ?? "")!)}</small></span>
                  ) : (
                    <input className="oe-name" placeholder="Choice name" value={c.name} maxLength={60} onChange={(e) => patchChoice(gi, ci, (x) => ({ ...x, name: e.target.value }))} aria-label="Choice name" />
                  )}
                  <span className="oe-plus">+<input inputMode="decimal" placeholder="0.00" aria-label="Top-up price" value={prices[`${g.id}/${c.id}`] ?? (c.priceCents ? (c.priceCents / 100).toFixed(2) : "")}
                    onChange={(e) => { setPrices((p) => ({ ...p, [`${g.id}/${c.id}`]: e.target.value })); const v = toCents(e.target.value); if (v !== null) patchChoice(gi, ci, (x) => ({ ...x, priceCents: v })); }} /></span>
                  {g.variant && <CodesInput className="oe-code" style={{ width: 150 }} label={`Barcodes for ${c.name || "this choice"}`} title="This variant's own barcodes: scanning any of them adds the item as this variant. For more than one, separate them with commas." codes={codesOf(c)} onChange={(list) => patchChoice(gi, ci, (x) => { const { barcode: _b, moreBarcodes: _m, ...rest } = x; void _b; void _m; return list.length ? { ...rest, barcode: list[0]!, ...(list.length > 1 ? { moreBarcodes: list.slice(1) } : {}) } : rest; })} />}
                  {g.variant && anySplit && (
                    <input style={{ width: 74 }} inputMode="numeric" placeholder="Parts" aria-label={`Parts for ${c.name || "this size"}`} title="How many parts an item of this size is cut into, when it differs from the number set on the split group (a small cake in 4, a large one in 8). Leave empty to use that number."
                      value={c.splitParts ?? ""} onChange={(e) => patchChoice(gi, ci, (x) => { const n = Math.floor(Number(e.target.value.replace(/\D/g, "")) || 0); const { splitParts: _p, ...rest } = x; void _p; return n ? { ...rest, splitParts: n } : rest; })} />
                  )}
                  {!slot && g.kind !== "single" && (
                    <select aria-label="Kitchen instruction" title="An instruction about the item's usual ingredients: No onion, Side sauce, Only, Lite. It changes the ticket, not the price or stock." value={c.prefix ?? ""} onChange={(e) => patchChoice(gi, ci, (x) => ({ ...x, prefix: (e.target.value || undefined) as OptionChoice["prefix"] }))}>
                      <option value="">No instruction</option>
                      {OPTION_PREFIXES.map((k) => <option key={k} value={k}>{PREFIX_LABEL[k]}</option>)}
                    </select>
                  )}
                  {!slot && <label className="oe-so"><input type="checkbox" checked={!!c.soldOut} onChange={(e) => patchChoice(gi, ci, (x) => ({ ...x, soldOut: e.target.checked || undefined }))} /> Sold out</label>}
                  <button className="secondary sm" aria-label={`Remove ${c.name || "choice"}`} onClick={() => patch(gi, (x) => ({ ...x, choices: x.choices.filter((_, i) => i !== ci) }))}>✕</button>
                </div>
                {!slot && (
                  <details className="oe-more" open={!!c.costCents || !!c.uses?.length || undefined}>
                    <summary className="muted">Cost and stock for {c.name || "this choice"}{c.costCents ? ` · costs you ${formatMoney(c.costCents)}` : ""}{c.uses?.length ? ` · uses ${c.uses.length} stock item${c.uses.length === 1 ? "" : "s"}` : ""}</summary>
                    <div className="oe-row">
                      <label title="What this choice costs you, on top of the item's own cost. Used for the profit in reports; the customer never sees it.">Costs you S$ <input style={{ width: 72 }} inputMode="decimal" placeholder="0.00" aria-label={`Cost of ${c.name || "this choice"}`} defaultValue={c.costCents ? (c.costCents / 100).toFixed(2) : ""}
                        onBlur={(e) => { const v = toCents(e.target.value); e.target.value = v ? (v / 100).toFixed(2) : ""; patchChoice(gi, ci, (x) => { const { costCents: _c, ...rest } = x; void _c; return v ? { ...rest, costCents: v } : rest; }); }} /></label>
                    </div>
                    {(c.uses ?? []).map((u, ui) => (
                      <div className="oe-row" key={ui}>
                        <select aria-label={`Stock item ${ui + 1} used by ${c.name || "this choice"}`} value={u.itemId} onChange={(e) => patchChoice(gi, ci, (x) => ({ ...x, uses: (x.uses ?? []).map((y, i) => (i === ui ? { ...y, itemId: e.target.value } : y)) }))}>
                          {!stockItems.some((i) => i.id === u.itemId) && <option value={u.itemId}>{u.itemId || "Choose a stock item"}</option>}
                          {stockItems.map((i) => <option key={i.id} value={i.id}>{i.name} ({i.unit})</option>)}
                        </select>
                        <label title="How much of it one of this choice uses, in the stock item's own unit. A minus number leaves that much out of the item's usual recipe (No onion: -10).">Uses <input style={{ width: 72 }} inputMode="numeric" aria-label={`Quantity of stock item ${ui + 1}`} defaultValue={u.qty}
                          onBlur={(e) => { const n = Math.trunc(Number(e.target.value)); const v = Number.isFinite(n) && n !== 0 ? n : u.qty; e.target.value = String(v); patchChoice(gi, ci, (x) => ({ ...x, uses: (x.uses ?? []).map((y, i) => (i === ui ? { ...y, qty: v } : y)) })); }} /></label>
                        <button className="secondary sm" aria-label="Remove this stock use" onClick={() => patchChoice(gi, ci, (x) => { const left = (x.uses ?? []).filter((_, i) => i !== ui); const { uses: _u, ...rest } = x; void _u; return left.length ? { ...rest, uses: left } : rest; })}>✕</button>
                      </div>
                    ))}
                    {stockItems.length > 0
                      ? <button className="secondary sm" onClick={() => patchChoice(gi, ci, (x) => ({ ...x, uses: [...(x.uses ?? []), { itemId: stockItems[0]!.id, qty: 1 }] }))}>+ Uses a stock item</button>
                      : <span className="muted">Add stock items under Stock first if this choice should use stock (a larger size, an extra shot).</span>}
                  </details>
                )}
                </Fragment>
              ))}

              {slot ? (
                <select value="" aria-label="Add a menu item to this slot" onChange={(e) => e.target.value && addPart(gi, e.target.value)}>
                  <option value="">+ Add a menu item…</option>
                  {menu.filter((p) => !g.choices.some((c) => c.productId === p.id)).map((p) => <option key={p.id} value={p.id}>{p.category} · {p.name}</option>)}
                </select>
              ) : (
                <button className="secondary sm" onClick={() => patch(gi, (x) => ({ ...x, choices: [...x.choices, { id: uid("c"), name: "", priceCents: 0 }] }))}>+ Add a choice</button>
              )}
            </section>
          );
        })}

        {axes && axes[0].choices.length > 0 && axes[1].choices.length > 0 && (
          <section className="oe-group">
            <b>Variants: {axes[0].name || "first group"} by {axes[1].name || "second group"}</b>
            <div className="muted oe-note">
              Each combination is one variant. Leave a box empty and the combination costs the two choices added together (shown in grey). Fill it in and that is what the combination adds to the item's price instead.
              A combination can have its own barcode, cost and stock, and can be switched off if you do not sell it.
            </div>
            <div style={{ overflowX: "auto" }}>
              <table className="oe-books oe-grid">
                <thead><tr><th />{axes[1].choices.map((b) => <th key={b.id}>{b.name || "Choice"}</th>)}</tr></thead>
                <tbody>
                  {axes[0].choices.map((a) => (
                    <tr key={a.id}>
                      <th style={{ textAlign: "left" }}>{a.name || "Choice"}</th>
                      {axes[1].choices.map((b) => {
                        const cell = cellAt(a.id, b.id) ?? {};
                        const k = `${a.id}/${b.id}`;
                        const what = `${a.name || "choice"} + ${b.name || "choice"}`;
                        const set = (f: (c: VariantCell) => VariantCell) => patchCell(a.id, b.id, f);
                        return (
                          <td key={b.id} style={{ verticalAlign: "top", opacity: cell.off ? 0.55 : 1 }}>
                            <div className="oe-cell">
                              <span className="oe-plus">+<input inputMode="decimal" disabled={!!cell.off} placeholder={((a.priceCents + b.priceCents) / 100).toFixed(2)} aria-label={`Price of ${what}`} title="What this combination adds to the item's price. Empty = the two choices added together."
                                value={cellPrices[k] ?? (cell.priceCents !== undefined ? (cell.priceCents / 100).toFixed(2) : "")}
                                onChange={(e) => { const t = e.target.value; setCellPrices((p) => ({ ...p, [k]: t })); if (t.trim() === "") set((c) => { const { priceCents: _p, ...rest } = c; void _p; return rest; }); else { const v = toCents(t); if (v !== null) set((c) => ({ ...c, priceCents: v })); } }} /></span>
                              <CodesInput disabled={!!cell.off} label={`Barcodes for ${what}`} title="This combination's own barcodes: scanning any of them adds the item as exactly this variant. For more than one, separate them with commas." codes={codesOf(cell)}
                                onChange={(list) => set((c) => { const { barcode: _b, moreBarcodes: _m, ...rest } = c; void _b; void _m; return list.length ? { ...rest, barcode: list[0]!, ...(list.length > 1 ? { moreBarcodes: list.slice(1) } : {}) } : rest; })} />
                              <label className="oe-so"><input type="checkbox" checked={!!cell.off} onChange={(e) => set((c) => { const { off: _o, ...rest } = c; void _o; return e.target.checked ? { ...rest, off: true } : rest; })} /> Not sold</label>
                              {!cell.off && <label className="oe-so"><input type="checkbox" checked={!!cell.soldOut} onChange={(e) => set((c) => { const { soldOut: _s, ...rest } = c; void _s; return e.target.checked ? { ...rest, soldOut: true } : rest; })} /> Sold out</label>}
                              {!cell.off && (
                                <details className="oe-more" open={!!cell.costCents || !!cell.uses?.length || undefined}>
                                  <summary className="muted">Cost and stock</summary>
                                  <label className="oe-so" title="What this combination costs you, on top of the item's own cost, in place of the two choices' costs.">Costs you S$ <input style={{ width: 64 }} inputMode="decimal" placeholder="0.00" aria-label={`Cost of ${what}`} defaultValue={cell.costCents ? (cell.costCents / 100).toFixed(2) : ""}
                                    onBlur={(e) => { const v = toCents(e.target.value); e.target.value = v ? (v / 100).toFixed(2) : ""; set((c) => { const { costCents: _c, ...rest } = c; void _c; return v ? { ...rest, costCents: v } : rest; }); }} /></label>
                                  {(cell.uses ?? []).map((u, ui) => (
                                    <div className="oe-row" key={ui}>
                                      <select aria-label={`Stock item ${ui + 1} used by ${what}`} value={u.itemId} onChange={(e) => set((c) => ({ ...c, uses: (c.uses ?? []).map((y, i) => (i === ui ? { ...y, itemId: e.target.value } : y)) }))}>
                                        {!stockItems.some((i) => i.id === u.itemId) && <option value={u.itemId}>{u.itemId || "Choose a stock item"}</option>}
                                        {stockItems.map((i) => <option key={i.id} value={i.id}>{i.name} ({i.unit})</option>)}
                                      </select>
                                      <input style={{ width: 56 }} inputMode="numeric" aria-label={`Quantity of stock item ${ui + 1} for ${what}`} title="How much of it one of this combination uses, in the stock item's own unit." defaultValue={u.qty}
                                        onBlur={(e) => { const n = Math.trunc(Number(e.target.value)); const v = Number.isFinite(n) && n > 0 ? n : u.qty; e.target.value = String(v); set((c) => ({ ...c, uses: (c.uses ?? []).map((y, i) => (i === ui ? { ...y, qty: v } : y)) })); }} />
                                      <button className="secondary sm" aria-label="Remove this stock use" onClick={() => set((c) => { const left = (c.uses ?? []).filter((_, i) => i !== ui); const { uses: _u, ...rest } = c; void _u; return left.length ? { ...rest, uses: left } : rest; })}>✕</button>
                                    </div>
                                  ))}
                                  {stockItems.length > 0 && <button className="secondary sm" onClick={() => set((c) => ({ ...c, uses: [...(c.uses ?? []), { itemId: stockItems[0]!.id, qty: 1 }] }))}>+ Uses a stock item</button>}
                                </details>
                              )}
                            </div>
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}
        {groups.filter((g) => g.variant).length > 2 && <p className="oe-err">An item has at most two variant groups (for example Size and Temperature). Untick Variant on the others, or make them ordinary options.</p>}

        <div className="oe-add">
          <button className="secondary sm" onClick={() => addGroup(false)}>+ Add option group</button>
          <button className="secondary sm" onClick={() => addGroup(true)}>+ Add combo slot</button>
        </div>

        {otherBooks.length > 0 && groups.some((g) => g.choices.length) && (
          <section className="oe-group">
            <label><input type="checkbox" checked={showBooks} onChange={(e) => setShowBooks(e.target.checked)} /> Different option prices on other price lists</label>
            {showBooks && (
              <>
                <div className="muted oe-note">The price typed beside each option above is its price on {defaultBook?.name ?? "the standard price list"} and everywhere else, unless you give another one here. Leave a box empty to use that price.</div>
                <div style={{ overflowX: "auto" }}>
                  <table className="oe-books">
                    <thead><tr><th style={{ textAlign: "left" }}>Option</th><th>{defaultBook?.name ?? "Standard"}</th>{otherBooks.map((b) => <th key={b.id}>{b.name}</th>)}</tr></thead>
                    <tbody>
                      {groups.flatMap((g) => g.choices.map((c) => (
                        <tr key={`${g.id}/${c.id}`}>
                          <td>{g.name || "Group"} · {c.name || "Option"}</td>
                          <td style={{ textAlign: "center" }}>{formatMoney(c.priceCents)}</td>
                          {otherBooks.map((b) => (
                            <td key={b.id}><input style={{ width: 72 }} inputMode="decimal" placeholder={(c.priceCents / 100).toFixed(2)} aria-label={`Price of ${c.name} on ${b.name}`} value={bookPrices[bookKey(b.id, g.id, c.id)] ?? ""} onChange={(e) => setBookPrices((cur) => ({ ...cur, [bookKey(b.id, g.id, c.id)]: e.target.value }))} /></td>
                          ))}
                        </tr>
                      )))}
                      {axes && axes[0].choices.flatMap((a) => axes[1].choices.filter((b) => !cellAt(a.id, b.id)?.off).map((b) => {
                        const id = cellChoiceId(a.id, b.id);
                        const own = cellAt(a.id, b.id)?.priceCents ?? a.priceCents + b.priceCents;
                        return (
                          <tr key={`cell/${id}`}>
                            <td>{a.name || "Choice"} + {b.name || "Choice"}</td>
                            <td style={{ textAlign: "center" }}>{formatMoney(own)}</td>
                            {otherBooks.map((bk) => (
                              <td key={bk.id}><input style={{ width: 72 }} inputMode="decimal" placeholder={(own / 100).toFixed(2)} aria-label={`Price of ${a.name} + ${b.name} on ${bk.name}`} value={bookPrices[bookKey(bk.id, axes[0].id, id)] ?? ""} onChange={(e) => setBookPrices((cur) => ({ ...cur, [bookKey(bk.id, axes[0].id, id)]: e.target.value }))} /></td>
                            ))}
                          </tr>
                        );
                      }))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </section>
        )}

        {saved > 0 && <p className="oe-save">Customers save {formatMoney(saved)} compared with buying the starting parts separately.</p>}
        {slotWithoutPart && <p className="oe-err">Add at least one menu item to each combo slot.</p>}
        {problems.length > 0 && <p className="oe-err">{problems.join("; ")}</p>}
        {error && <p className="oe-err">{error}</p>}
        <div className="rn-actions">
          <button className="secondary" onClick={onClose}>Cancel</button>
          <button className="primary" disabled={saving || problems.length > 0 || slotWithoutPart} onClick={() => void save()}>{saving ? "Saving…" : "Save"}</button>
        </div>
      </div>
    </div>
  );
}

/**
 * A variant's barcodes in one box: one code, or several separated by commas (the same variant from different origins). What is typed is
 * kept as typed; the list handed on is the tidy one (blanks and repeats dropped). There is no fixed number of codes.
 */
function CodesInput({ codes, onChange, label, title, className, style, disabled }: { codes: string[]; onChange: (codes: string[]) => void; label: string; title: string; className?: string; style?: CSSProperties; disabled?: boolean }) {
  const [text, setText] = useState(codes.join(", "));
  const tidy = (t: string) => { const out: string[] = []; for (const c of splitBarcodes(t)) if (!out.some((x) => x.toLowerCase() === c.toLowerCase())) out.push(c); return out; };
  // Changed from outside (another row removed, the item reloaded): show that, but never fight the person typing here.
  useEffect(() => { if (tidy(text).join("|") !== codes.join("|")) setText(codes.join(", ")); }, [codes.join("|")]); // eslint-disable-line react-hooks/exhaustive-deps
  return <input className={className} style={style} disabled={disabled} placeholder="Barcode / SKU" aria-label={label} title={title} value={text} onChange={(e) => { setText(e.target.value); onChange(tidy(e.target.value)); }} />;
}
