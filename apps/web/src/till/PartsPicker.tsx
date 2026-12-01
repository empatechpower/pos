/**
 * The item cut into its parts, as a round diagram to tap: a pizza or cake in 2 to 16 slices. Tapped slices are the ones the next choice goes on
 * (none tapped = the whole item). Each slice shows what is on it by colour (a choose-one group: its flavour) or by a count (toppings).
 * Used by the till's options dialog and by the customer's option sheet, so staff and customers place flavours the same way.
 */
export const PART_COLOURS = ["#e2574c", "#f0a23b", "#4aa564", "#3b8fd9", "#8e6cc9", "#d9619b", "#3fb5a8", "#a7772f", "#6b7a86", "#c9b037", "#7fb23a", "#d97e3b", "#5967c9", "#b85bb0", "#2f9f7a", "#8a8f3a"];

const point = (r: number, angle: number) => `${(r * Math.sin(angle)).toFixed(3)} ${(-r * Math.cos(angle)).toFixed(3)}`;

export function PartsPicker({ parts, active, onToggle, onWhole, fill, badge, label = "Parts of the item" }: {
  parts: number;
  /** The slices picked for the next choice. */
  active: readonly number[];
  onToggle: (part: number) => void;
  onWhole: () => void;
  /** The colour of what is on a slice, when there is one thing on it. */
  fill?: (part: number) => string | undefined;
  /** A short mark on a slice (how many toppings are on it). */
  badge?: (part: number) => string | undefined;
  label?: string;
}) {
  const step = (2 * Math.PI) / parts;
  return (
    <div className="partspicker">
      <svg viewBox="-54 -54 108 108" role="group" aria-label={label}>
        {Array.from({ length: parts }, (_, i) => {
          const p = i + 1;
          const a0 = i * step, a1 = (i + 1) * step, mid = (a0 + a1) / 2;
          const on = active.includes(p);
          const colour = fill?.(p);
          return (
            <g key={p} role="button" tabIndex={0} aria-pressed={on} aria-label={`Part ${p} of ${parts}`} className={`part ${on ? "on" : ""}`} onClick={() => onToggle(p)} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onToggle(p); } }}>
              <path d={`M0 0 L${point(50, a0)} A50 50 0 ${step > Math.PI ? 1 : 0} 1 ${point(50, a1)} Z`} fill={colour ?? "#eef3f5"} />
              <text x={(31 * Math.sin(mid)).toFixed(2)} y={(-31 * Math.cos(mid) + 4).toFixed(2)} textAnchor="middle">{badge?.(p) ?? p}</text>
            </g>
          );
        })}
      </svg>
      <div className="partsside">
        <button className={active.length === 0 ? "selected" : ""} aria-pressed={active.length === 0} onClick={onWhole}>Whole</button>
        <p>{active.length === 0 ? `Tap ${parts === 2 ? "a half" : "slices"}, then a choice. Nothing tapped = the whole item.` : `${active.length} of ${parts} picked: now tap a choice.`}</p>
      </div>
    </div>
  );
}
