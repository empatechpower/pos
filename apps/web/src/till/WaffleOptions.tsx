import { useMemo, useState } from "react";
import { defaultSelection, fixVariantPair, formatMoney, resolveOptions, shownGroups, variantDead, withPartDefaults, type ChosenOptionInput, type OptionGroup } from "@pos/core";

/**
 * The W-Template's item dialog: every group on one page, the tall Save bar on the right. Only the item's own variation
 * (Hot / Iced) starts chosen; an add-on group starts empty, so a required one that is missed stops the save with Waffle's
 * own words, and (our added help) the groups still needed are named. The check and the price are the till's own.
 */
/** What the dialog adds to the choices: how many, a set discount on this item (or a typed percentage), and a note for the kitchen. */
export interface WaffleExtras { qty: number; note: string; discount: { name: string; percent: number } | null }
/** Changing a line already on the ticket: what it holds now, taking it off, and the till's fuller line window (seat, course, order type). */
export interface WaffleEdit { qty: number; note: string; discount: { name: string; percent: number } | null; onRemove: () => void; onMore: () => void }
export function WaffleOptions({ name, baseCents, groups, initial, start, discounts, onAdd, onClose, edit }: { edit?: WaffleEdit; name: string; baseCents: number; groups: OptionGroup[]; initial?: ChosenOptionInput[]; start?: ChosenOptionInput[]; /** The shop's set discounts (name and percentage) offered on one item. */ discounts: Array<{ name: string; percent: number }>; onAdd: (sel: ChosenOptionInput[], extras: WaffleExtras) => void; onClose: () => void }) {
  // A line being changed opens as it stands: its discount is one of the shop's set ones, or a typed percentage.
  const listed = edit?.discount ? discounts.find((d) => d.name === edit.discount!.name && d.percent === edit.discount!.percent) ?? null : null;
  const [qty, setQty] = useState(edit?.qty ?? 1);
  const [note, setNote] = useState(edit?.note ?? "");
  const [disc, setDisc] = useState<{ name: string; percent: number } | null>(listed);
  const [typing, setTyping] = useState(!!edit?.discount && !listed);
  const [typed, setTyped] = useState(edit?.discount && !listed ? String(edit.discount.percent) : "");
  const [sel, setSelRaw] = useState<ChosenOptionInput[]>(() => initial ?? start ?? defaultSelection(groups.filter((g) => g.variant)));
  const [tried, setTried] = useState(false);
  const setSel = (f: (cur: ChosenOptionInput[]) => ChosenOptionInput[]) => setSelRaw((cur) => withPartDefaults(groups, f(cur)));
  const shown = useMemo(() => shownGroups(groups, sel), [groups, sel]);
  const kept = sel.filter((x) => shown.some((g) => g.id === x.groupId));
  const r = useMemo(() => resolveOptions(groups, kept), [groups, kept]);
  const units = (g: OptionGroup) => kept.filter((x) => x.groupId === g.id).reduce((n, x) => n + (x.qty ?? 1), 0);
  const least = (g: OptionGroup) => (g.kind === "single" ? (g.required ? 1 : 0) : g.min ?? 0);
  const most = (g: OptionGroup) => (g.kind === "single" ? 1 : g.max ?? (g.kind === "multi" ? g.choices.length : 10));
  const missing = shown.filter((g) => units(g) < least(g));

  const tap = (g: OptionGroup, id: string) => setSel((cur) => {
    const mine = cur.find((x) => x.groupId === g.id && x.choiceId === id), rest = cur.filter((x) => !(x.groupId === g.id && x.choiceId === id));
    if (g.kind === "single") { const next = mine && !g.required ? rest : mine && !g.variant ? rest : [...cur.filter((x) => x.groupId !== g.id), { groupId: g.id, choiceId: id }]; return g.variant ? fixVariantPair(groups, next, g.id) : next; }
    if (g.kind === "multi") return mine ? rest : units(g) >= most(g) ? cur : [...cur, { groupId: g.id, choiceId: id }];
    // Several of one choice: each tap is one more, and a tap past the most starts it again from none.
    const q = mine?.qty ?? (mine ? 1 : 0);
    return q >= (g.maxEach ?? 5) || units(g) >= most(g) ? rest : [...rest, { groupId: g.id, choiceId: id, qty: q + 1 }];
  });
  const typedPercent = Math.round(Number(typed));
  const save = () => {
    if (!r.ok || missing.length) return setTried(true);
    const discount = typing ? (typedPercent >= 1 && typedPercent <= 100 ? { name: "Item Discount", percent: typedPercent } : null) : disc;
    onAdd(kept, { qty, note: note.trim(), discount });
  };

  return (
    <div className="wt-ovl" role="dialog" aria-modal="true" aria-label={name}>
      <div className="wt-panel wide">
        <div className="body">
          <button className="x" aria-label="Close" onClick={onClose}>✕</button>
          <div className="mtitle">{name} — {formatMoney(baseCents + (r.ok ? r.extraCents : 0))}</div>
          <div className="wt-qtyrow"><span>Quantity</span><button aria-label="One less" onClick={() => setQty((n) => Math.max(1, n - 1))}>−</button><b aria-label="Quantity">{qty}</b><button aria-label="One more" onClick={() => setQty((n) => Math.min(99, n + 1))}>+</button></div>
          {shown.map((g) => {
            const n = units(g), short = tried && n < least(g);
            return (
              <div key={g.id} role="group" aria-label={g.name}>
                <div className={`wt-blabel${short ? " red" : ""}`}>
                  <span>{g.name} <small>({g.variant ? "Select one" : g.kind === "single" ? `Select one${g.required ? ", min 1, max 1" : ""}` : `min ${least(g)}, max ${most(g)}`})</small></span>
                  <span className={`cnt${n < least(g) ? " red" : ""}`}>{n} Selected</span>
                </div>
                <div className="wt-pills">
                  {g.choices.map((c) => {
                    const mine = kept.find((x) => x.groupId === g.id && x.choiceId === c.id);
                    // Sold out on its own, or a size that no combination can be sold with right now.
                    const out = !!c.soldOut || variantDead(groups, g, c.id);
                    return (
                      <button key={c.id} className={`wt-pill${mine ? " sel" : ""}${out ? " so" : ""}`} aria-pressed={!!mine} disabled={out} onClick={() => tap(g, c.id)}>
                        <b>{c.name}{mine?.qty && mine.qty > 1 ? ` ×${mine.qty}` : ""}</b>
                        {out ? <small>(Sold out)</small> : c.priceCents ? <small>{formatMoney(c.priceCents)}</small> : null}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
          <div className="wt-blabel"><span>Discounts</span></div>
          <div className="wt-pills">
            {discounts.map((d) => <button key={d.name} className={`wt-pill${!typing && disc?.name === d.name ? " sel" : ""}`} aria-pressed={!typing && disc?.name === d.name} onClick={() => { setTyping(false); setDisc(disc?.name === d.name ? null : d); }}><b>{d.name}</b><small>−{d.percent}%</small></button>)}
            <button className={`wt-pill${typing ? " sel" : ""}`} aria-pressed={typing} onClick={() => { setTyping(!typing); setDisc(null); }}><b>Item Discount</b><small>Variable</small></button>
          </div>
          {typing && <label className="wt-field">Percent off this item (1 to 100)<input className="wt-notein" inputMode="numeric" aria-label="Item discount percent" value={typed} onChange={(e) => setTyped(e.target.value.replace(/\D/g, "").slice(0, 3))} /></label>}
          <div className="wt-blabel"><span>Note</span></div>
          <input className="wt-notein" aria-label="Item note" placeholder="Add Note" maxLength={120} value={note} onChange={(e) => setNote(e.target.value)} />
          {edit && <div className="wt-editrow"><button type="button" className="wt-remove" onClick={edit.onRemove}>Remove item</button><button type="button" className="wt-link" onClick={edit.onMore}>More options…</button></div>}
          <p className="wt-bmsg" role="alert">
            {tried && (missing.length || !r.ok) ? <><b>One or more Add-ons do not satisfy checks</b>{missing.length ? <><br />Still needed: {missing.map((g) => (g.choices.every((c) => c.soldOut) ? `${g.name} (every choice is sold out: this item cannot be sold now)` : g.name)).join(", ")}</> : !r.ok && r.error === "option_sold_out" ? <><br />A choice on it is sold out. Pick another.</> : null}</> : null}
          </p>
        </div>
        <button className="savebar" onClick={save}>Save</button>
      </div>
    </div>
  );
}
