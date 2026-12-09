import { useMemo, useState } from "react";
import { tx } from "../shopI18n";
import { MAX_NOTE, PREFIX_LABEL, fixVariantPair, variantDead, defaultSelection, formatMoney, resolveOptions, type ChosenOptionInput, type OptionGroup, keepValidSplits, partsLabel, partsMap, pickSplit, shownGroups, splitPartsFor, withPartDefaults } from "@pos/core";
import { PART_COLOURS, PartsPicker } from "../till/PartsPicker";

interface Props {
  name: string;
  description?: string;
  photoUrl?: string | null;
  /** The item's price before options. */
  baseCents: number;
  groups: OptionGroup[];
  /** Start from this selection (e.g. when editing); otherwise the defaults. */
  initial?: ChosenOptionInput[];
  /** Begin a new line from these choices (a meal offered for an item just chosen). */
  start?: ChosenOptionInput[];
  /** Start the Special request box with this text (when editing). */
  initialNote?: string;
  cta?: string;
  /** Show the free-text Special request box (the customer shop; not the till). */
  notes?: boolean;
  /** The kiosk's version: the price under the name, a Quantity stepper, and Cancel beside "Add to order · total". */
  kiosk?: boolean;
  /** The till's version: a blue dialog titled "Select options · name", with Cancel and "Add · total" at the foot. */
  till?: boolean;
  onAdd: (selection: ChosenOptionInput[], note: string, qty: number) => void;
  onClose: () => void;
}

const MAX_EACH = 5;
const MAX_QTY = 20;
const countOf = (sel: ChosenOptionInput[], g: string, c: string) => sel.filter((s) => s.groupId === g && s.choiceId === c).reduce((n, s) => n + (s.qty ?? 1), 0);

const colourOf = (g: OptionGroup, choiceId: string) => PART_COLOURS[Math.max(0, g.choices.findIndex((c) => c.id === choiceId)) % PART_COLOURS.length]!;

/**
 * The customise screen: choose-one groups as pills, "pick any" as toggles, extras as steppers. The total and
 * the Add button follow the same rules the server applies, so what is shown is what is charged.
 */
export function OptionSheet({ name, description, photoUrl, baseCents, groups, initial, start, initialNote, cta = "Add to bag", notes, kiosk, till, onAdd, onClose }: Props) {
  const [sel, setSelRaw] = useState<ChosenOptionInput[]>(initial ?? start ?? defaultSelection(groups));
  // A set meal: choosing a part brings in that part's own options (the burger's extra cheese), each with its usual starting choice.
  const setSel = (f: (cur: ChosenOptionInput[]) => ChosenOptionInput[]) => setSelRaw((cur) => withPartDefaults(groups, f(cur)));
  const shown = useMemo(() => shownGroups(groups, sel), [groups, sel]);
  /** What is handed back: only the choices that count (those made for a part that was then swapped out are left behind). */
  const kept = () => sel.filter((x) => shown.some((g) => g.id === x.groupId));
  const [note, setNote] = useState(initialNote ?? "");
  const [qty, setQty] = useState(1);
  const r = useMemo(() => resolveOptions(groups, sel), [groups, sel]);
  const total = baseCents + (r.ok ? r.extraCents : 0);
  const missing = !r.ok && (r.error === "missing_required" || r.error === "too_few_options") ? shown.find((g) => g.id === r.groupId)?.name : null;

  /** What the item costs with this variant picked (other choices kept), so the tile, the total and the bag all say the same number. */
  const variantPrice = (g: OptionGroup, choiceId: string) => {
    const r2 = resolveOptions(groups, fixVariantPair(groups, [...sel.filter((s) => s.groupId !== g.id), { groupId: g.id, choiceId }], g.id));
    return baseCents + (r2.ok ? r2.extraCents : (g.choices.find((c) => c.id === choiceId)?.priceCents ?? 0));
  };
  // Split groups (a pizza's toppings, a cake's flavours): the slices tapped on each group's diagram, which that group's next choice goes on.
  const [active, setActive] = useState<Record<string, number[]>>({});
  const pickOne = (g: OptionGroup, choiceId: string) => {
    if (g.variant) setActive({});
    setSel((cur) => {
      const next = [...cur.filter((s) => s.groupId !== g.id), { groupId: g.id, choiceId }];
      if (!g.variant) return next;
      // A size cut into a different number of slices drops what was placed on slices, and each such group starts from its usual choice again.
      // Two variant axes: a combination that is not sold moves the other axis to one that is.
      const kept = keepValidSplits(groups, cur, fixVariantPair(groups, next, g.id));
      return [...kept, ...defaultSelection(groups).filter((d) => !kept.some((k) => k.groupId === d.groupId))];
    });
  };
  const pickOnParts = (g: OptionGroup, choiceId: string) => { setSel((cur) => pickSplit(groups, cur, g, choiceId, active[g.id] ?? [])); setActive((a) => ({ ...a, [g.id]: [] })); };
  const toggle = (g: OptionGroup, choiceId: string) =>
    setSel((cur) => (countOf(cur, g.id, choiceId) ? cur.filter((s) => !(s.groupId === g.id && s.choiceId === choiceId)) : [...cur, { groupId: g.id, choiceId }]));
  const step = (g: OptionGroup, choiceId: string, d: number) =>
    setSel((cur) => {
      const n = Math.max(0, Math.min(g.choices.find((c) => c.id === choiceId)?.maxEach ?? g.maxEach ?? MAX_EACH, countOf(cur, g.id, choiceId) + d));
      const at = cur.findIndex((s) => s.groupId === g.id && s.choiceId === choiceId);
      const rest = cur.filter((s) => !(s.groupId === g.id && s.choiceId === choiceId));
      if (!n) return rest;
      const next = { groupId: g.id, choiceId, qty: n };
      if (at < 0) return [...rest, next];
      const out = [...rest];
      out.splice(at, 0, next); // its first-pick position stays, because the free allowance follows the order things were picked
      return out;
    });
  const used = (g: OptionGroup) => sel.filter((s) => s.groupId === g.id).reduce((n, s) => n + (s.qty ?? 1), 0);

  return (
    <div className={`opt-back ${till ? "opt-till" : ""}`} role="dialog" aria-label={`${tx("Customise")} ${name}`}>
      <div className="opt-sheet">
        <div className="opt-head">
          {till ? <><h2>Select options · {name}</h2><button className="opt-x" onClick={onClose} aria-label="Close">✕</button></>
            : <button className="opt-x" onClick={onClose} aria-label={tx("Back")}><span aria-hidden>‹</span> {tx("Back")}</button>}
        </div>
        <div className="opt-body">
          {photoUrl && !till && <img className="opt-photo" src={photoUrl} alt="" />}
          {!till && <h2>{name}</h2>}
          {kiosk && <div className="opt-price">{formatMoney(total)}</div>}
          {description && <p className="muted">{description}</p>}
          {kiosk && groups.length > 0 && <p className="muted">{tx("Choose your options below — the price updates as you go.")}</p>}
          {shown.map((g) => {
            const max = g.max ?? (g.kind === "multi" ? g.choices.length : 10);
            const full = g.kind !== "single" && used(g) >= max;
            const splitN = g.split && g.kind !== "qty" && !g.variant ? splitPartsFor(groups, g, sel) : 0;
            const onPart = splitN ? partsMap(groups, sel, g) : null;
            return (
              <section key={g.id} className="opt-group">
                <div className="opt-gh">
                  <b>{g.name}</b>
                  <span className="muted">{g.kind === "single" ? (g.required ? tx("Choose 1") : tx("Choose up to 1")) : (g.min ?? 0) > 0 ? tx("Choose {a} to {b}", { a: g.min!, b: max }) : g.kind === "multi" ? tx("Choose any") : tx("Up to {n}", { n: max })}{(g.free ?? 0) > 0 ? ` · ${tx("first {n} free", { n: g.free! })}` : ""}</span>
                </div>
                {splitN > 0 && onPart && (
                  <PartsPicker parts={splitN} active={active[g.id] ?? []} label={`${g.name}: ${name}`}
                    onToggle={(p) => setActive((a) => { const cur = a[g.id] ?? []; return { ...a, [g.id]: cur.includes(p) ? cur.filter((x) => x !== p) : [...cur, p].sort((x, y) => x - y) }; })} onWhole={() => setActive((a) => ({ ...a, [g.id]: [] }))}
                    fill={(p) => { const ids = onPart.get(p); return ids?.length === 1 || (ids?.length && g.kind === "single") ? colourOf(g, ids[0]!) : undefined; }}
                    badge={(p) => { const ids = onPart.get(p); return g.kind === "multi" && ids && ids.length > 1 ? `×${ids.length}` : undefined; }} />
                )}
                {g.kind === "single" || g.kind === "multi" ? (
                  <div className="opt-pills">
                    {g.choices.map((c) => {
                      const on = countOf(sel, g.id, c.id) > 0;
                      const mine = splitN ? sel.find((x) => x.groupId === g.id && x.choiceId === c.id) : undefined;
                      const got = splitN && r.ok ? r.options.find((o) => o.group === g.name && o.name === c.name) : undefined;
                      return (
                        <button
                          key={c.id}
                          className={on ? "on" : ""}
                          disabled={c.soldOut || variantDead(groups, g, c.id) || (g.kind === "multi" && !on && full)}
                          aria-pressed={on}
                          onClick={() => (splitN ? pickOnParts(g, c.id) : g.kind === "single" && (g.required || !on) ? pickOne(g, c.id) : toggle(g, c.id))} // an optional choose-one can be tapped again to clear it
                        >
                          <span>{splitN > 0 && on && <i className="partdot" style={{ background: colourOf(g, c.id) }} aria-hidden />}{c.prefix ? `${PREFIX_LABEL[c.prefix]} ${c.name}` : c.name}</span>
                          {splitN > 0 && on && mine?.parts ? <small>{partsLabel(mine.parts, splitN)}{got && got.priceCents > 0 ? ` · +${formatMoney(got.priceCents)}` : ""}</small> : c.soldOut || variantDead(groups, g, c.id) ? <small>{tx("Sold out")}</small> : g.variant && g.kind === "single" ? <small>{formatMoney(variantPrice(g, c.id))}</small> : c.priceCents > 0 ? <small>+{formatMoney(c.priceCents)}</small> : null}
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  g.choices.map((c) => (
                    <div className="opt-row" key={c.id}>
                      <div>
                        <b>{c.prefix ? `${PREFIX_LABEL[c.prefix]} ${c.name}` : c.name}</b>
                        <div className="muted">{c.soldOut ? tx("Sold out") : tx("+ {amt} each", { amt: formatMoney(c.priceCents) })}</div>
                      </div>
                      <span className="opt-step">
                        <button disabled={!countOf(sel, g.id, c.id)} onClick={() => step(g, c.id, -1)} aria-label={`Fewer ${c.name}`}>−</button>
                        <b>{countOf(sel, g.id, c.id)}</b>
                        <button disabled={c.soldOut || full || countOf(sel, g.id, c.id) >= (c.maxEach ?? g.maxEach ?? MAX_EACH)} onClick={() => step(g, c.id, 1)} aria-label={`More ${c.name}`}>+</button>
                      </span>
                    </div>
                  ))
                )}
              </section>
            );
          })}
          {notes && <section className="opt-group">
            <div className="opt-gh"><b>{tx("Special request")}</b><span className="muted">{tx("Optional")}</span></div>
            <textarea className="opt-note" rows={2} maxLength={MAX_NOTE} value={note} onChange={(e) => setNote(e.target.value)} aria-label={tx("Special request")} />
          </section>}
          {kiosk && (
            <section className="opt-group opt-qty">
              <b>{tx("Quantity")}</b>
              <span className="opt-step">
                <button disabled={qty <= 1} onClick={() => setQty((n) => Math.max(1, n - 1))} aria-label={tx("Fewer")}>−</button>
                <b>{qty}</b>
                <button disabled={qty >= MAX_QTY} onClick={() => setQty((n) => Math.min(MAX_QTY, n + 1))} aria-label={tx("More")}>+</button>
              </span>
            </section>
          )}
        </div>
        {till ? (
          <div className="opt-foot kq">
            <div className="opt-tillprice"><b>{formatMoney(total)}</b>{missing && <small>Select {missing}</small>}</div>
            <button className="opt-cancel" onClick={onClose}>Cancel</button>
            <button className="opt-cta" disabled={!r.ok} onClick={() => r.ok && onAdd(kept(), note, 1)}>{initial ? "Save" : "Add"} · {formatMoney(total)}</button>
          </div>
        ) : kiosk ? (
          <div className="opt-foot kq">
            <button className="opt-cancel" onClick={onClose}>{tx("Cancel")}</button>
            <button className="opt-cta" disabled={!r.ok} title={missing ? tx("Choose {x}", { x: missing }) : ""} onClick={() => r.ok && onAdd(kept(), note, qty)}>
              {missing ? tx("Choose {x}", { x: missing }) : `${tx(cta)} · ${formatMoney(total * qty)}`}
            </button>
          </div>
        ) : (
        <div className="opt-foot">
          <div>
            <small className="muted">{tx("Total")}</small>
            <div className="opt-total">{formatMoney(total)}</div>
          </div>
          <button className="opt-cta" disabled={!r.ok} title={missing ? tx("Choose {x}", { x: missing }) : ""} onClick={() => r.ok && onAdd(kept(), note, 1)}>
            {missing ? tx("Choose {x}", { x: missing }) : tx(cta)}
          </button>
        </div>
        )}
      </div>
    </div>
  );
}
