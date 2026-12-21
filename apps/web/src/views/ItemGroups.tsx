import { useState, type ReactNode } from "react";
import { codesOf, type Catalog, type Product } from "@pos/core";

/**
 * A long list of items, folded by category so the page stays short: open one category, or search across all of them.
 * `note` says what a closed category holds ("2 of 7 have a cost"), so nobody has to open each one to look.
 */
export function ItemGroups({ catalog, head, note, children }: { catalog: Catalog; head?: ReactNode; note?: (items: Product[]) => string; children: (p: Product) => ReactNode }) {
  const [q, setQ] = useState("");
  const find = q.trim().toLowerCase();
  const groups = new Map<string, Product[]>();
  for (const p of catalog.products) {
    if (find && !`${p.name} ${p.category} ${codesOf(p).join(" ")}`.toLowerCase().includes(find)) continue;
    groups.set(p.category, [...(groups.get(p.category) ?? []), p]);
  }
  return (
    <div className="itemgroups">
      <input className="findbox" placeholder={`Search ${catalog.products.length} items by name, category or barcode`} value={q} onChange={(e) => setQ(e.target.value)} aria-label="Find an item" />
      {groups.size === 0 && <p className="muted">{find ? `Nothing on the menu matches "${q.trim()}".` : "No items yet."}</p>}
      {[...groups].map(([category, items]) => (
        // The key changes with searching, so results open by themselves and fold again once the search is cleared.
        <details key={`${category}|${!!find}`} open={!!find || groups.size === 1}>
          <summary><b>{category}</b><span className="muted">{note ? note(items) : `${items.length} item${items.length === 1 ? "" : "s"}`}</span></summary>
          {head}
          {items.map(children)}
        </details>
      ))}
    </div>
  );
}
