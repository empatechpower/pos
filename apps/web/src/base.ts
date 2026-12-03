import { readShopAddress } from "@pos/core";

/**
 * A shop opened by its path address (TengSern, 3 Dec 2026): rezein.com/sgd/soi19/mber, and rezein.com/sgd/soi19/mber/pos for that
 * outlet's till. This module is imported before anything else (main.tsx), and when the page is at such an address it makes the rest
 * of the app work there unchanged:
 *  - the app's own pages are read and written after the address (nav.ts);
 *  - every request to /api/... goes to /sgd/soi19/api/..., which is how the server knows the merchant;
 *  - everything this app saves in the browser is kept apart per merchant. One web address shared by all shops is one site to the
 *    browser, so without this Soi19's till sign-in, a customer's basket or a member's sign-in would be seen by another shop's pages.
 * At an old-style address (demo.rezein.com/pos) none of this happens, and nothing already saved on a device moves.
 */
const addr = readShopAddress(location.pathname);

/** "/sgd/soi19/mber", or "" at an old-style address. */
export const BASE = addr?.base ?? "";
/** "/sgd/soi19": the merchant's part, under which its API is. */
export const MERCHANT_BASE = addr?.merchantBase ?? "";
/** The outlet named in the address, as an outlet code ("MBER"), or "". */
export const BASE_OUTLET = addr?.outlet?.toUpperCase() ?? "";
/** The brand (merchant id) named in the address, or "". */
export const BRAND = addr?.brand ?? "";

/** A page of this app at this shop's address: atBase("/pos") is "/sgd/soi19/mber/pos". Anything else is left as it is. */
export const atBase = (path: string): string => (BASE && path.startsWith("/") && !path.startsWith("//") ? (path === "/" ? BASE : `${BASE}${path}`) : path);
/** A server address for this merchant: apiUrl("/api/catalog") is "/sgd/soi19/api/catalog". */
export const apiUrl = (u: string): string => (MERCHANT_BASE && u.startsWith("/api/") ? `${MERCHANT_BASE}${u}` : u);
/** The page inside the app ("/pos", or "/" for the address itself), whatever address the shop is at. */
export function appPath(): string {
  const p = location.pathname;
  if (!BASE) return p;
  return p.toLowerCase().startsWith(BASE) ? p.slice(BASE.length) || "/" : p;
}

if (addr) {
  // One spelling of the address: /SGD/Soi19/MBER/pos becomes /sgd/soi19/mber/pos.
  const typed = location.pathname.slice(0, BASE.length);
  if (typed !== BASE) history.replaceState(history.state, "", BASE + location.pathname.slice(BASE.length) + location.search + location.hash);

  const send = window.fetch.bind(window);
  window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    if (typeof input === "string") return send(apiUrl(input), init);
    if (input instanceof URL && input.origin === location.origin && input.pathname.startsWith("/api/")) {
      const u = new URL(input.href); u.pathname = MERCHANT_BASE + u.pathname; return send(u, init);
    }
    return send(input, init);
  }) as typeof fetch;

  // Saved data: each key is kept under this merchant's name, and only this merchant's keys are seen.
  const NS = `@${BRAND}/`;
  const P = Storage.prototype;
  const get = P.getItem, set = P.setItem, remove = P.removeItem, keyAt = P.key;
  const count = Object.getOwnPropertyDescriptor(P, "length")!.get!;
  const own = (s: Storage): string[] => {
    const out: string[] = [];
    for (let i = 0, n = count.call(s) as number; i < n; i++) { const k = keyAt.call(s, i); if (k?.startsWith(NS)) out.push(k.slice(NS.length)); }
    return out;
  };
  P.getItem = function (this: Storage, k: string) { return get.call(this, NS + k); };
  P.setItem = function (this: Storage, k: string, v: string) { set.call(this, NS + k, v); };
  P.removeItem = function (this: Storage, k: string) { remove.call(this, NS + k); };
  P.key = function (this: Storage, i: number) { return own(this)[i] ?? null; };
  P.clear = function (this: Storage) { for (const k of own(this)) remove.call(this, NS + k); };
  Object.defineProperty(P, "length", { configurable: true, get(this: Storage) { return own(this).length; } });
}

/** Added to the name of this app's offline database and its in-browser channels, so each merchant has its own. */
export const STORE_SUFFIX = BRAND ? `@${BRAND}` : "";
