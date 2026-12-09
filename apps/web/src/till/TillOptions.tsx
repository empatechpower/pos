import { useMemo, useState } from "react";
import { PREFIX_LABEL, fixVariantPair, variantDead, defaultSelection, formatMoney, keepValidSplits, partsLabel, partsMap, pickSplit, resolveOptions, shownGroups, splitPartsFor, withPartDefaults, type ChosenOptionInput, type OptionChoice, type OptionGroup } from "@pos/core";
import { PART_COLOURS, PartsPicker } from "./PartsPicker";
import { ProtoDialog } from "../proto/ProtoDialog";

const MAX_EACH = 5;
const countOf = (sel: ChosenOptionInput[], g: string, c: string) => sel.filter((s) => s.groupId === g && s.choiceId === c).reduce((n, s) => n + (s.qty ?? 1), 0);
const usedIn = (sel: ChosenOptionInput[], g: OptionGroup) => sel.filter((s) => s.groupId === g.id).reduce((n, s) => n + (s.qty ?? 1), 0);
const maxOf = (g: OptionGroup) => (g.kind === "single" ? 1 : g.max ?? (g.kind === "multi" ? g.choices.length : 10));
const minOf = (g: OptionGroup) => (g.kind === "single" ? (g.required ? 1 : 0) : g.min ?? 0);
const label = (c: OptionChoice) => (c.prefix ? `${PREFIX_LABEL[c.prefix]} ${c.name}` : c.name);

/**
 * The till's "Select options" dialog, in the prototype's own markup (proto-reference/index.html, options()): the item's variations as a row of
 * priced buttons, then one tab per modifier group with its rule, its choices as tiles, and the price with Cancel and Add pinned to the foot.
 * The selection is checked and priced by the same call the server uses, so what is shown is what is charged.
 */
export function TillOptions({ name, description, baseCents, groups, initial, start, onAdd, onClose }: { name: string; description?: string; baseCents: number; groups: OptionGroup[]; /** The line's present choices, when changing them. */ initial?: ChosenOptionInput[]; /** Begin a new line from these choices (a meal offered for an item just tapped). */ start?: ChosenOptionInput[]; onAdd: (selection: ChosenOptionInput[]) => void; onClose: () => void }) {
  const [sel, setSelRaw] = useState<ChosenOptionInput[]>(initial ?? start ?? defaultSelection(groups));
  // A set meal: choosing a part brings in that part's own options (the burger's extra cheese), each with its usual starting choice.
  const setSel = (f: (cur: ChosenOptionInput[]) => ChosenOptionInput[]) => setSelRaw((cur) => withPartDefaults(groups, f(cur)));
  const shown = useMemo(() => shownGroups(groups, sel), [groups, sel]);
  const variants = groups.filter((g) => g.variant && g.kind === "single");
  const mods = shown.filter((g) => !variants.includes(g));
  const [tab, setTab] = useState(0);
  // Split groups: the slices tapped on the diagram, which the next choice goes on (none = the whole item).
  const [active, setActive] = useState<number[]>([]);
  const r = useMemo(() => resolveOptions(groups, sel), [groups, sel]);
  const total = baseCents + (r.ok ? r.extraCents : 0);
  const unmet = shown.filter((g) => usedIn(sel, g) < minOf(g)).map((g) => g.name);
  // What is handed back: only the choices that count (those made for a part that was then swapped out are left behind).
  const kept = () => sel.filter((x) => shown.some((g) => g.id === x.groupId));

  const variantPrice = (g: OptionGroup, choiceId: string) => {
    const r2 = resolveOptions(groups, fixVariantPair(groups, [...sel.filter((s) => s.groupId !== g.id), { groupId: g.id, choiceId }], g.id));
    return baseCents + (r2.ok ? r2.extraCents : (g.choices.find((c) => c.id === choiceId)?.priceCents ?? 0));
  };
  // A size cut into a different number of slices drops what was placed on slices (the numbers no longer mean the same).
  const pickOne = (g: OptionGroup, choiceId: string) => { if (g.variant) setActive([]); setSel((cur) => { const next = [...cur.filter((s) => s.groupId !== g.id), { groupId: g.id, choiceId }]; if (!g.variant) return next; const kept = keepValidSplits(groups, cur, fixVariantPair(groups, next, g.id)); return [...kept, ...defaultSelection(groups).filter((d) => !kept.some((k) => k.groupId === d.groupId))]; }); };
  const pickOnParts = (g: OptionGroup, choiceId: string) => { setSel((cur) => pickSplit(groups, cur, g, choiceId, active)); setActive([]); };
  const toggle = (g: OptionGroup, choiceId: string) => setSel((cur) => (countOf(cur, g.id, choiceId) ? cur.filter((s) => !(s.groupId === g.id && s.choiceId === choiceId)) : [...cur, { groupId: g.id, choiceId }]));
  const step = (g: OptionGroup, choiceId: string, d: number) =>
    setSel((cur) => {
      const n = Math.max(0, Math.min(g.choices.find((c) => c.id === choiceId)?.maxEach ?? g.maxEach ?? MAX_EACH, countOf(cur, g.id, choiceId) + d));
      const at = cur.findIndex((s) => s.groupId === g.id && s.choiceId === choiceId);
      const rest = cur.filter((s) => !(s.groupId === g.id && s.choiceId === choiceId));
      if (!n) return rest;
      const out = [...rest];
      out.splice(at < 0 ? out.length : at, 0, { groupId: g.id, choiceId, qty: n }); // its first-pick position stays: the free allowance follows the order things were picked
      return out;
    });
  const tap = (g: OptionGroup, c: OptionChoice, on: boolean) => (g.split && !g.variant && g.kind !== "qty" ? pickOnParts(g, c.id) : g.kind === "qty" ? step(g, c.id, 1) : g.kind === "single" && (g.required || !on) ? pickOne(g, c.id) : toggle(g, c.id));

  const g = mods[Math.min(tab, mods.length - 1)];
  const n = g ? usedIn(sel, g) : 0;
  const free = g?.free ?? 0;
  const splitN = g?.split && g.kind !== "qty" ? splitPartsFor(groups, g, sel) : 0;
  const onPart = g && splitN ? partsMap(groups, sel, g) : null;
  const colourOf = (choiceId: string) => PART_COLOURS[Math.max(0, g!.choices.findIndex((c) => c.id === choiceId)) % PART_COLOURS.length]!;
  // A choose-one split group is met when every slice has its choice; say so plainly when some are still empty.
  const emptyParts = g && splitN && g.kind === "single" && g.required ? splitN - (onPart?.size ?? 0) : 0;
  const waiting = groups.filter((x) => x.split && x.kind === "single" && x.required && partsMap(groups, sel, x).size > 0 && partsMap(groups, sel, x).size < splitPartsFor(groups, x, sel)).map((x) => x.name);
  return (
    <div className="proto protohead">
      <ProtoDialog title={`Select options · ${name}`} extra="optiondialog" onClose={onClose}>
        {description && <p className="muted" style={{ marginBottom: "0.625em" }}>{description}</p>}
        {variants.map((v) => (
          <div key={v.id}>
            <h3>{v.name} · {v.required ? "Required" : "Choose one"}</h3>
            <div className="choices">
              {v.choices.map((c) => {
                const on = countOf(sel, v.id, c.id) > 0;
                return <button key={c.id} className={on ? "selected" : ""} aria-pressed={on} disabled={c.soldOut || variantDead(groups, v, c.id)} onClick={() => tap(v, c, on)}>{label(c)}<br />{c.soldOut || variantDead(groups, v, c.id) ? "Sold out" : formatMoney(variantPrice(v, c.id))}</button>;
              })}
            </div>
          </div>
        ))}
        {mods.length > 0 && (
          <div className="group-tabs" role="tablist" aria-label="Modifier groups">
            {mods.map((x, i) => {
              const count = usedIn(sel, x);
              // A choose-one group that splits is counted in parts: every slice takes one.
              if (x.split && x.kind === "single") { const of = splitPartsFor(groups, x, sel), got = partsMap(groups, sel, x).size; return <button key={x.id} role="tab" aria-selected={g === x} className={g === x ? "selected" : ""} onClick={() => setTab(i)}>{x.name} {got === of || (!x.required && got === 0) ? "✓" : ""}<small> {got}/{of}</small></button>; }
              return <button key={x.id} role="tab" aria-selected={g === x} className={g === x ? "selected" : ""} onClick={() => setTab(i)}>{x.name} {count >= minOf(x) ? "✓" : ""}<small> {count}/{maxOf(x)}</small></button>;
            })}
          </div>
        )}
        {g && (
          <>
            <h3>{g.name}</h3>
            <p className="group-rule">
              {splitN > 0 && g.kind === "single" ? `${g.required ? "Required" : "Optional"} · one for the whole item, or one for each ${splitN === 2 ? "half" : "slice"}` : free > 0 ? `Choose ${free} free · min ${minOf(g)} · max ${maxOf(g)}` : minOf(g) ? `Required · choose ${minOf(g)}${maxOf(g) > minOf(g) ? `–${maxOf(g)}` : ""}` : `Optional · max ${maxOf(g)}`}
              <strong className="group-count">{splitN > 0 && g.kind === "single" ? `${onPart?.size ?? 0} / ${splitN} ${splitN === 2 ? "halves" : "slices"}` : `${n} / ${maxOf(g)} selected`}</strong>
            </p>
            {splitN > 0 && onPart && (
              <PartsPicker parts={splitN} active={active} label={`${g.name}: parts of ${name}`}
                onToggle={(p) => setActive((cur) => (cur.includes(p) ? cur.filter((x) => x !== p) : [...cur, p].sort((a, b) => a - b)))} onWhole={() => setActive([])}
                fill={(p) => { const ids = onPart.get(p); return ids?.length === 1 || (ids?.length && g.kind === "single") ? colourOf(ids[0]!) : undefined; }}
                badge={(p) => { const ids = onPart.get(p); return g.kind === "multi" && ids && ids.length > 1 ? `×${ids.length}` : undefined; }} />
            )}
            {emptyParts > 0 && emptyParts < splitN && <p className="group-rule" role="status">{emptyParts} of {splitN} {splitN === 2 ? "halves" : "slices"} still need a {g.name.toLowerCase()}.</p>}
            <div className="optionchoices">
              {g.choices.map((c) => {
                const count = countOf(sel, g.id, c.id);
                const on = count > 0;
                // Picked: what this choice is charged now (units inside the free allowance cost nothing). Not picked: what the next one would cost.
                const got = r.ok ? r.options.find((o) => o.group === g.name && o.name === c.name) : undefined;
                // While some slices are still empty the whole selection cannot be priced yet: show where this choice sits from the selection itself.
                const mine = sel.find((x) => x.groupId === g.id && x.choiceId === c.id);
                const where = !got && mine?.parts && splitN ? ` · ${partsLabel(mine.parts, splitN)}` : "";
                const price = on && got ? (got.qty - (got.freeQty ?? 0)) * got.priceCents : !on && free > 0 && n < free ? 0 : c.priceCents;
                const full = g.kind === "qty" ? n >= maxOf(g) || count >= (c.maxEach ?? g.maxEach ?? MAX_EACH) : !on && maxOf(g) > 1 && n >= maxOf(g);
                return (
                  <div key={c.id} className="optioncell">
                    <button className={on ? "selected" : ""} aria-pressed={on} disabled={c.soldOut || full} onClick={() => tap(g, c, on)}>
                      {splitN > 0 && on && <i className="partdot" style={{ background: colourOf(c.id) }} aria-hidden />}{label(c)}{g.kind === "qty" && on ? ` × ${count}` : ""}{got?.parts && got.ofParts ? ` · ${partsLabel(got.parts, got.ofParts)}` : where}
                      <small>{c.soldOut ? "Sold out" : `${on ? "✓ " : ""}${price ? `+${formatMoney(price)}` : formatMoney(0)}`}</small>
                    </button>
                    {g.kind === "qty" && on && <button className="optionless" aria-label={`Fewer ${c.name}`} onClick={() => step(g, c.id, -1)}>−</button>}
                  </div>
                );
              })}
            </div>
          </>
        )}
        <div className="optionactions">
          <div>
            <strong>{formatMoney(total)}</strong>
            <p className="error" role="status">{r.ok && !unmet.length ? (initial ? "Ready to save" : "Ready to add") : unmet.length ? `Select ${unmet.join(", ")}` : waiting.length ? `Give every part a ${waiting.join(", ").toLowerCase()}` : "Check the choices"}</p>
          </div>
          <div className="choices">
            <button onClick={onClose}>Cancel</button>
            <button id="confirmOptions" className="primary" disabled={!r.ok} onClick={() => r.ok && onAdd(kept())}>{initial ? "Save" : "Add"} · {formatMoney(total)}</button>
          </div>
        </div>
      </ProtoDialog>
    </div>
  );
}
