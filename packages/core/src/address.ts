/**
 * Shop addresses by path (TengSern, 3 Dec 2026): rezein.com/<currency>/<brand>/<outlet>, for example rezein.com/sgd/soi19/mber.
 * The currency keeps the same brand apart in different countries; the brand is the merchant's id (soi19); the outlet is one of its
 * outlet codes, in any case (mber = MBER), and may be left out (rezein.com/sgd/soi19 lists the brand's outlets).
 *
 * After the address come the app's own pages: rezein.com/sgd/soi19/mber/pos is that outlet's till. So an outlet code can never be
 * the name of one of those pages, and the list below is the one place that says which names are taken.
 */
export const ADDRESS_CURRENCIES = ["sgd", "myr", "idr", "thb", "php", "vnd", "bnd", "hkd", "twd", "cny", "jpy", "krw", "inr", "aud", "nzd", "usd", "eur", "gbp"] as const;
/** The app's top-level pages and files. Not usable as an outlet code. */
export const APP_PAGES = [
  "api", "assets", "icons", "about", "shop", "pair", "kiosk", "soundbox", "display", "queue", "pos", "dashboard", "orders", "settings", "tabs",
  "kitchen", "credit", "login", "devices", "prices", "pricebook", "printers", "online", "manager", "tg", "clock",
] as const;

export interface ShopAddress {
  currency: string;
  brand: string;
  /** The outlet code as written in the address (lower case), when it names one. */
  outlet?: string;
  /** What comes before the app's own pages: "/sgd/soi19/mber", or "/sgd/soi19". */
  base: string;
  /** The merchant's part alone: "/sgd/soi19". The server's API for this merchant is under it. */
  merchantBase: string;
  /** The page inside the app, always starting with "/": "/pos", or "/" for the address itself. */
  rest: string;
}

const BRAND = /^[a-z0-9][a-z0-9-]{1,39}$/;
const OUTLET = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const PAGES = new Set<string>(APP_PAGES);

/** Whether a code can be an outlet's code in an address: short, plain, and not the name of one of the app's pages. */
export function outletCodeProblem(code: string): string | null {
  const c = code.trim().toLowerCase();
  if (!OUTLET.test(c)) return "an outlet code is up to 40 letters, digits, dashes or underscores";
  if (PAGES.has(c)) return `"${code}" is the name of one of the app's pages, so it cannot be an outlet code`;
  return null;
}

/** Reads a path such as "/sgd/soi19/mber/pos". Null when the path is not a shop address (an old-style "/pos", or "/"). */
export function readShopAddress(path: string): ShopAddress | null {
  const clean = path.split(/[?#]/)[0] ?? "";
  const parts = clean.split("/").filter(Boolean);
  const currency = parts[0]?.toLowerCase() ?? "";
  const brand = parts[1]?.toLowerCase() ?? "";
  if (!(ADDRESS_CURRENCIES as readonly string[]).includes(currency) || !BRAND.test(brand)) return null;
  const third = parts[2]?.toLowerCase();
  const outlet = third !== undefined && !PAGES.has(third) && OUTLET.test(third) && !third.includes(".") ? third : undefined;
  const merchantBase = `/${currency}/${brand}`;
  const base = outlet ? `${merchantBase}/${outlet}` : merchantBase;
  const restParts = parts.slice(outlet ? 3 : 2);
  return { currency, brand, ...(outlet ? { outlet } : {}), base, merchantBase, rest: `/${restParts.join("/")}${clean.endsWith("/") && restParts.length ? "/" : ""}` };
}
