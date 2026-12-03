import type { IncomingMessage, ServerResponse } from "node:http";
import type { Catalog } from "@pos/core";
import { ADDRESS_CURRENCIES, PRESETS, outletCodeProblem, readShopAddress } from "@pos/core";
import type { Db } from "./db/pool.js";
import { seedCatalog } from "./catalogSeed.js";

/**
 * Several merchants on one server. Each merchant is a complete shop of its own: its menu, staff, devices, outlets, members, money and
 * settings. The data was already separate (every business table carries a merchant_id, and every sign-in is checked against it); what
 * this adds is the list of merchants and the rule that decides which merchant a request is for.
 *
 * That rule is the web address, and nothing the client says: rezein.com/sgd/soi19/... is Soi19's shop (the path names the currency and
 * the brand, which is the merchant's id), and so is soi19.rezein.com when Soi19 has an address of its own. A request can never choose its merchant
 * with a header or a field (Production Contract Addendum 8.1: client-supplied merchant ids are never trusted). The server's first
 * merchant answers every address that belongs to no other, so an existing shop carries on exactly as before.
 *
 * Each merchant runs as its own instance of the application inside the one server, built for that merchant alone, so code written
 * for one shop cannot reach another's by accident. Server-wide fallback settings (GST number, address, the PayNow simulator) belong
 * to the first merchant only.
 */
/** `host` is the merchant's own web address, or "" when it is reached by path only. `currency` is lower case: "sgd". */
export interface Merchant { id: string; name: string; outletName: string; mode: keyof typeof PRESETS; host: string; currency: string; rewards: boolean; active: boolean }

const ID = /^[a-z0-9][a-z0-9-]{1,39}$/;
const HOST = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/;
export const cleanHost = (h: unknown): string => String(h ?? "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/:\d+$/, "");

const toMerchant = (r: Record<string, unknown>): Merchant => ({
  id: r.id as string, name: r.name as string, outletName: r.outlet_name as string, mode: (r.mode as string) in PRESETS ? (r.mode as keyof typeof PRESETS) : "fastServe",
  host: (r.host as string | null) ?? "", currency: String(r.currency ?? "sgd").toLowerCase(), rewards: r.rewards === true, active: r.active !== false,
});

export async function listMerchants(db: Db): Promise<Merchant[]> {
  return (await db.query("SELECT * FROM merchants ORDER BY created_at, id")).rows.map(toMerchant);
}
export async function getMerchant(db: Db, id: string): Promise<Merchant | null> {
  const r = await db.query("SELECT * FROM merchants WHERE id=$1", [id]);
  return r.rows[0] ? toMerchant(r.rows[0]) : null;
}

/** Add a merchant, or change one's name, address or mode. Returns what is wrong, or nothing when it is saved. */
export async function saveMerchant(db: Db, m: { id: string; name: string; outletName: string; host?: string; currency?: string; mode?: string; rewards?: boolean; active?: boolean }, reservedId?: string): Promise<string[]> {
  const problems: string[] = [];
  const host = cleanHost(m.host ?? "");
  const currency = (m.currency ?? "sgd").trim().toLowerCase();
  if (!ID.test(m.id)) problems.push("the merchant id is 2 to 40 lower-case letters, digits or hyphens (for example soi19)");
  if (m.id === reservedId) problems.push(`"${m.id}" is this server's first merchant already`);
  if (!m.name.trim()) problems.push("the merchant needs a name");
  if (!m.outletName.trim() || m.outletName.length > 40) problems.push("the first outlet needs a short code (for example MBER)");
  else { const bad = outletCodeProblem(m.outletName); if (bad) problems.push(`the first outlet: ${bad}`); }
  if (host && !HOST.test(host)) problems.push("a web address of its own must be like soi19.rezein.com (or leave it empty: the shop is then at /sgd/<id>)");
  if (!(ADDRESS_CURRENCIES as readonly string[]).includes(currency)) problems.push(`the currency is one of: ${ADDRESS_CURRENCIES.join(", ")}`);
  if (m.mode !== undefined && !(m.mode in PRESETS)) problems.push(`the mode is one of: ${Object.keys(PRESETS).join(", ")}`);
  if (problems.length) return problems;
  if (host) {
    const taken = await db.query("SELECT id FROM merchants WHERE host=$1 AND id<>$2", [host, m.id]);
    if (taken.rows[0]) return [`${host} already belongs to ${taken.rows[0].id}`];
  }
  await db.query(
    `INSERT INTO merchants (id, name, outlet_name, mode, host, rewards, active, currency) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
     ON CONFLICT (id) DO UPDATE SET name=EXCLUDED.name, mode=EXCLUDED.mode, host=EXCLUDED.host, rewards=EXCLUDED.rewards, active=EXCLUDED.active, currency=EXCLUDED.currency`,
    [m.id, m.name.trim(), m.outletName.trim(), m.mode ?? "fastServe", host || null, m.rewards === true, m.active !== false, currency],
  );
  return [];
}

/** Where a merchant's shop is: its own web address, or /<currency>/<id> on the server's address. */
export const shopPath = (m: Pick<Merchant, "id" | "currency">) => `/${m.currency}/${m.id}`;

/** A new merchant's menu: the usual dining options and one pricebook, and no items. Nothing of another merchant's menu is copied. */
export function emptyCatalog(): Catalog {
  const base = seedCatalog();
  const book = base.pricebooks.find((b) => b.id === base.defaultPricebookId) ?? base.pricebooks[0]!;
  const channels = base.channels.filter((c) => c.kind !== "delivery");
  return { ...base, products: [], pricebooks: [{ ...book, prices: {} }], channels };
}

/** The web address a request came to: lower case, no port. Behind a proxy the address the customer typed is in x-forwarded-host. */
export function requestHost(req: IncomingMessage, trustProxy: boolean): string {
  const fwd = trustProxy ? req.headers["x-forwarded-host"] : undefined;
  const raw = (Array.isArray(fwd) ? fwd[0] : fwd)?.split(",")[0] ?? req.headers.host ?? "";
  return cleanHost(raw);
}

export type Handler = (req: IncomingMessage, res: ServerResponse) => void;
/**
 * Set by the dispatcher on a request that came by a shop's path address: that address ("/sgd/soi19/mber"). It never chooses the
 * merchant (the dispatcher already has); it is only used for where an installed app opens. Any copy sent by a client is removed.
 */
export const SHOP_BASE_HEADER = "x-rezein-shop-base";
/** A merchant reached by path: its currency, and its application. */
export interface BrandRoute { currency: string; handler: Handler }

/**
 * Sends each request to its merchant's application. A path that is a shop address (/sgd/soi19/...) goes to that brand, with the
 * address taken off, so the application sees the same paths as ever (/api/catalog, /pos). An address for a brand that does not exist,
 * or in another currency than the brand's, is answered "not found" here and reaches no merchant. Anything else goes by the web
 * address it came to; an address that belongs to no merchant goes to the first merchant. `apps` and `brands` can change while running.
 * `site`, when given, answers first for the company website's own addresses (see companySite in index.ts).
 */
export function dispatcher(apps: Map<string, Handler>, fallback: Handler, trustProxy: boolean, brands: Map<string, BrandRoute> = new Map(), site?: (req: IncomingMessage, res: ServerResponse, host: string) => boolean): Handler {
  return (req, res) => {
    delete req.headers[SHOP_BASE_HEADER]; // only this dispatcher says what it is
    const a = readShopAddress(req.url ?? "/");
    if (a) {
      const b = brands.get(a.brand);
      if (!b || b.currency !== a.currency) return notFound(res, a.merchantBase);
      const q = (req.url ?? "").indexOf("?");
      req.url = a.rest + (q >= 0 ? (req.url ?? "").slice(q) : "");
      req.headers[SHOP_BASE_HEADER] = a.base;
      return b.handler(req, res);
    }
    const host = requestHost(req, trustProxy);
    if (site?.(req, res, host)) return;
    return (apps.get(host) ?? fallback)(req, res);
  };
}

function notFound(res: ServerResponse, what: string): void {
  res.writeHead(404, { "content-type": "text/html; charset=utf-8", "cache-control": "no-cache" });
  res.end(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Not found</title><body style="font-family:system-ui,sans-serif;padding:32px;max-width:520px"><h1 style="font-size:22px">No shop at this address</h1><p>Nothing is at <b>${what.replace(/[<>&"]/g, "")}</b>. Check the address on the shop's QR code or link.</p></body>`);
}
