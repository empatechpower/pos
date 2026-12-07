import { describe, expect, it } from "vitest";
import { menuFor, outletPricebookIds, resolvePrice, sellDatesAt, type Catalog } from "../src/index.js";

/** Effective dates (TengSern, 5 Dec 2026): a price change from a later date, and an item sold only between two dates. */
const at = (d: string) => Date.parse(`${d}T00:00:00+08:00`);
const catalog = (extra: Partial<Catalog> = {}): Catalog => ({
  version: 1, defaultPricebookId: "std",
  products: [{ id: "kopi", name: "Kopi O", category: "Drinks" }, { id: "mooncake", name: "Mooncake", category: "Festive", sellFrom: at("2026-09-01"), sellUntil: at("2026-10-01") }],
  pricebooks: [{ id: "std", name: "Standard", missing: "show", prices: { kopi: 230, mooncake: 1800 } }, { id: "ta", name: "Take away", missing: "hide", prices: { kopi: 260, mooncake: 1800 } }],
  channels: [{ id: "dine-in", name: "Dine in", kind: "dine_in", serviceCharge: false, active: true }, { id: "take-away", name: "Take away", kind: "takeaway", serviceCharge: false, active: true }],
  assignments: [{ pricebookId: "ta", channelId: "take-away" }],
  ...extra,
} as Catalog);
const ctx = (d: string, channelId = "dine-in") => ({ outletId: "EV", channelId, at: at(d) });

describe("effective dates", () => {
  it("a price change takes effect on its date, in its own price list only, and the latest one that has started wins", () => {
    const c = catalog({ priceChanges: [{ id: "a", productId: "kopi", pricebookId: "std", priceCents: 250, from: at("2027-01-01") }, { id: "b", productId: "kopi", pricebookId: "std", priceCents: 270, from: at("2027-06-01") }] });
    expect(resolvePrice(c, "kopi", ctx("2026-12-31"))?.priceCents).toBe(230);
    expect(resolvePrice(c, "kopi", ctx("2027-01-01"))?.priceCents).toBe(250);
    expect(resolvePrice(c, "kopi", ctx("2027-07-01"))?.priceCents).toBe(270);
    expect(resolvePrice(c, "kopi", ctx("2027-07-01", "take-away"))?.priceCents).toBe(260); // Take away has no change
    // A promotion still beats it while it runs.
    const promo = catalog({ priceChanges: c.priceChanges, overrides: [{ id: "p", title: "Promo", productId: "kopi", priceCents: 100, startsAt: at("2027-01-01"), endsAt: at("2027-01-02") }] });
    expect(resolvePrice(promo, "kopi", ctx("2027-01-01"))?.priceCents).toBe(100);
  });
  it("a seasonal item is sold only between its dates, everywhere", () => {
    const names = (d: string) => menuFor(catalog(), ctx(d)).map((m) => m.name);
    expect(names("2026-08-31")).toEqual(["Kopi O"]);
    expect(names("2026-09-15")).toEqual(["Kopi O", "Mooncake"]);
    expect(names("2026-10-01")).toEqual(["Kopi O"]); // the end is not included
  });
  it("an outlet's own dates replace the brand's at that outlet only; no end date means it sells there with no end", () => {
    const c = catalog();
    // MBER sells the mooncake from 15 August with no end; EV follows the brand (September only).
    c.products[1]!.outletSell = { MBER: { from: at("2026-08-15") } };
    // Kopi O has no brand dates, but Metropolis stops selling it at the end of the year.
    c.products[0]!.outletSell = { METROPOLIS: { until: at("2027-01-01") } };
    const names = (outletId: string, d: string) => menuFor(c, { outletId, channelId: "dine-in", at: at(d) }).map((m) => m.name);
    expect(names("EV", "2026-08-20")).toEqual(["Kopi O"]);
    expect(names("MBER", "2026-08-14")).toEqual(["Kopi O"]);
    expect(names("MBER", "2026-08-20")).toEqual(["Kopi O", "Mooncake"]);
    expect(names("MBER", "2027-03-01")).toEqual(["Kopi O", "Mooncake"]); // long after the brand's end
    expect(names("EV", "2027-03-01")).toEqual(["Kopi O"]);
    expect(names("METROPOLIS", "2026-12-31")).toEqual(["Kopi O"]);
    expect(names("METROPOLIS", "2027-01-01")).toEqual([]);
    expect(sellDatesAt(c.products[1]!, "MBER")).toEqual({ from: at("2026-08-15"), own: true });
    expect(sellDatesAt(c.products[1]!, "EV")).toEqual({ from: at("2026-09-01"), until: at("2026-10-01"), own: false });
  });
});

describe("the price lists that are an outlet's own", () => {
  const book = (id: string) => ({ id, name: id, prices: {} });
  const base = { version: 1, defaultPricebookId: "main", products: [], channels: [], pricebooks: ["main", "a", "b", "c", "z1", "z2"].map(book) } as unknown as Catalog;
  it("only lists used by those outlets and by nobody else; never the default or a brand-wide list", () => {
    const c: Catalog = { ...base,
      assignments: [
        { pricebookId: "a", outletId: "MBER", channelId: "dine-in" }, // MBER's alone
        { pricebookId: "b", outletId: "MBER" }, { pricebookId: "b", outletId: "METRO" }, // shared by two outlets
        { pricebookId: "c", channelId: "take-away" }, // every outlet's take-away
        { pricebookId: "main", outletId: "MBER", channelId: "grab" }, // the default stays the brand's even when assigned
      ],
      zones: [
        { id: "north", name: "North", outletIds: ["MBER"], books: [{ pricebookId: "z1" }] },
        { id: "south", name: "South", outletIds: ["MBER", "METRO"], books: [{ pricebookId: "z2" }] },
      ],
    } as Catalog;
    expect(outletPricebookIds(c, ["MBER"])).toEqual(["a", "z1"]);
    expect(outletPricebookIds(c, ["METRO"])).toEqual([]);
    expect(outletPricebookIds(c, ["MBER", "METRO"])).toEqual(["a", "b", "z1", "z2"]); // a franchise holding both
    expect(outletPricebookIds(c, [])).toEqual([]);
  });
});
