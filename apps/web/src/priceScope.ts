import { useEffect, useMemo, useState } from "react";
import { outletPricebookIds, type Catalog } from "@pos/core";
import { hasPerm, staffFetch, useStaff } from "./auth";

/**
 * Which price lists the signed-in person may change prices in. A brand-wide login: all of them. A login tied to an outlet or a
 * franchise: only the lists its own outlets alone use, and only with the "Change their own outlet's prices" permission (the server
 * decides; this is so the screens show the same thing before anything is sent).
 */
export interface PriceScope { /** The login is tied to an outlet or franchise. */ scoped: boolean; /** It holds the permission. */ allowed: boolean; /** The lists it may change; null = every list. */ own: string[] | null; outletNames: string }

export function usePriceScope(catalog: Catalog): PriceScope {
  const staff = useStaff();
  const [mine, setMine] = useState<{ ids: string[]; names: string[] } | null>(null);
  useEffect(() => {
    if (!staff) return;
    void staffFetch("/api/outlets").then(async (r) => {
      if (!("res" in r) || !r.res.ok) return;
      const j = (await r.res.json()) as { scope?: { brandWide?: boolean }; outlets?: Array<{ id: string; name: string }> };
      setMine(j.scope?.brandWide === false ? { ids: (j.outlets ?? []).map((o) => o.id), names: (j.outlets ?? []).map((o) => o.name) } : null);
    });
  }, [staff?.code]); // eslint-disable-line react-hooks/exhaustive-deps
  return useMemo(() => {
    if (!mine) return { scoped: false, allowed: true, own: null, outletNames: "" };
    const allowed = hasPerm(staff, "prices.outlet");
    return { scoped: true, allowed, own: allowed ? outletPricebookIds(catalog, mine.ids) : [], outletNames: mine.names.join(", ") };
  }, [mine, catalog, staff]);
}

/** What to tell a login tied to an outlet about prices, or nothing for a brand-wide login. */
export function priceScopeNote(s: PriceScope, catalog: Catalog): string | null {
  if (!s.scoped) return null;
  if (!s.allowed) return `Your login is for ${s.outletNames || "your outlet"}. Prices are changed by the brand. The owner can allow it for your role in Settings (Change their own outlet's prices).`;
  const names = (s.own ?? []).map((id) => catalog.pricebooks.find((b) => b.id === id)?.name ?? id);
  return names.length
    ? `Your login is for ${s.outletNames || "your outlet"}. You can change prices in: ${names.join(", ")}. The other price lists are shared with other outlets and are changed by the brand.`
    : `Your login is for ${s.outletNames || "your outlet"}. It has no price list of its own yet, so there is nothing you can change here. The brand can give it one (Prices: copy a price list, then point this outlet at it).`;
}

/** The server's refusals for prices, in plain words. */
export const priceRefusal = (code: string | undefined): string | undefined =>
  code === "brand_only" ? "Only a brand-wide login can change that."
  : code === "not_your_price_list" ? "That price list is shared with other outlets, so only the brand can change it."
  : undefined;
