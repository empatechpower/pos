import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { audit, type Permission } from "./auth.js";
import type { Db } from "./db/pool.js";
import { QLUB_LIVE, QLUB_TEST, YEAHPAY_LIVE, YEAHPAY_TEST, redirectUri, type Integrations } from "./integrations.js";
import { seal, secretKey, unseal } from "./secrets.js";

/**
 * Each merchant's own accounts with outside services: Google and Microsoft sign-in for its customers, YeahPay or Stripe for its
 * online payments, and Resend for its emails. Until now only the server's first merchant had these, from the server's own settings.
 *
 * The owner types them into Settings. They are stored encrypted (SECRETS_KEY) and never sent back: the screen only learns whether
 * each one is set, and the parts that are not secret (an app id, a sender address). What is saved here takes the place of the
 * server's own setting for that service; removing it brings the server's own back.
 */
export type Provider = "google" | "microsoft" | "yeahpay" | "stripe" | "qlub" | "mail";

interface Field { key: string; label: string; secret: boolean; optional?: boolean; choices?: readonly string[] }
export const PROVIDER_FIELDS: Record<Provider, { title: string; fields: Field[] }> = {
  google: { title: "Google sign-in", fields: [{ key: "clientId", label: "Client ID", secret: false }, { key: "clientSecret", label: "Client secret", secret: true }] },
  microsoft: { title: "Microsoft sign-in", fields: [{ key: "clientId", label: "Application (client) ID", secret: false }, { key: "clientSecret", label: "Client secret", secret: true }] },
  yeahpay: { title: "YeahPay (PayNow and cards online)", fields: [{ key: "appId", label: "App ID", secret: false }, { key: "merchantId", label: "Merchant ID", secret: false }, { key: "apiKey", label: "API key", secret: true }, { key: "mode", label: "Live or test", secret: false, optional: true, choices: ["live", "test"] }] },
  stripe: { title: "Stripe (cards online)", fields: [{ key: "secretKey", label: "Secret key", secret: true }, { key: "webhookSecret", label: "Webhook signing secret", secret: true }] },
  qlub: { title: "Qlub (pay at the table)", fields: [{ key: "apiKey", label: "API key", secret: true }, { key: "signingSecret", label: "Signing secret", secret: true }, { key: "redirectKey", label: "Redirect key (only for QR ordering)", secret: true, optional: true }, { key: "mode", label: "Live or test", secret: false, optional: true, choices: ["live", "test"] }] },
  mail: { title: "Email (Resend)", fields: [{ key: "from", label: "Sender address", secret: false }, { key: "apiKey", label: "API key", secret: true }] },
};
export const PROVIDERS = Object.keys(PROVIDER_FIELDS) as Provider[];
const isProvider = (v: string): v is Provider => (PROVIDERS as string[]).includes(v);

const SETTING = "providers";
type Stored = Partial<Record<Provider, { sealed: string; at: string }>>;

async function stored(db: Db, merchantId: string): Promise<Stored> {
  const r = await db.query("SELECT value FROM merchant_settings WHERE merchant_id=$1 AND key=$2", [merchantId, SETTING]);
  const v = r.rows[0]?.value;
  return v && typeof v === "object" ? (v as Stored) : {};
}

/** What the owner typed for one service, checked. Null when something needed is missing or does not look right. */
export function cleanProvider(p: Provider, body: unknown): Record<string, string> | null {
  const o = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const out: Record<string, string> = {};
  for (const f of PROVIDER_FIELDS[p].fields) {
    const v = typeof o[f.key] === "string" ? (o[f.key] as string).trim() : "";
    if (!v) { if (f.optional) continue; return null; }
    if (v.length > 400 || /\s/.test(v) && f.key !== "from") return null;
    if (f.choices && !f.choices.includes(v)) return null;
    out[f.key] = v;
  }
  if (p === "mail" && !/^[^<>]*<?[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+>?$/.test(out.from!)) return null;
  return out;
}

const shape = (p: Provider, v: Record<string, string>): Partial<Integrations> => {
  switch (p) {
    case "google": return { google: { clientId: v.clientId!, clientSecret: v.clientSecret! } };
    case "microsoft": return { microsoft: { clientId: v.clientId!, clientSecret: v.clientSecret! } };
    case "yeahpay": return { yeahpay: { appId: v.appId!, apiKey: v.apiKey!, merchantId: v.merchantId!, baseUrl: v.mode === "test" ? YEAHPAY_TEST : YEAHPAY_LIVE } };
    case "stripe": return { stripe: { secretKey: v.secretKey!, webhookSecret: v.webhookSecret! } };
    case "qlub": return { qlub: { apiKey: v.apiKey!, signingSecret: v.signingSecret!, ...(v.redirectKey ? { redirectKey: v.redirectKey } : {}), baseUrl: v.mode === "test" ? QLUB_TEST : QLUB_LIVE, ...(v.mode === "test" ? { test: true } : {}) } };
    case "mail": return { mail: { apiKey: v.apiKey!, from: v.from! } };
  }
};

/**
 * Put the merchant's saved services onto its running settings. `base` is what the server itself gave this merchant (its own settings for
 * the first merchant, nothing for the others): a service with nothing saved goes back to that. Returns which services are the merchant's own,
 * each with its parts that are not secret.
 */
export async function applyProviderKeys(db: Db, merchantId: string, integ: Integrations, base: Partial<Integrations>, env: NodeJS.ProcessEnv = process.env): Promise<Partial<Record<Provider, { at: string; shown: Record<string, string>; unreadable?: true }>>> {
  const key = secretKey(env);
  const saved = await stored(db, merchantId);
  const mine: Partial<Record<Provider, { at: string; shown: Record<string, string>; unreadable?: true }>> = {};
  for (const p of PROVIDERS) {
    const row = saved[p];
    const plain = row && key ? unseal(row.sealed, key) : null;
    let v: Record<string, string> | null = null;
    try { v = plain ? cleanProvider(p, JSON.parse(plain)) : null; } catch { v = null; }
    if (v) {
      Object.assign(integ, shape(p, v));
      mine[p] = { at: row!.at, shown: Object.fromEntries(PROVIDER_FIELDS[p].fields.filter((f) => !f.secret && v![f.key]).map((f) => [f.key, v![f.key]!])) };
    } else {
      // Nothing saved, or saved under a key the server no longer has: the server's own setting (if any) stands.
      if (base[p]) (integ as unknown as Record<string, unknown>)[p] = base[p]; else delete (integ as unknown as Record<string, unknown>)[p];
      if (row) mine[p] = { at: row.at, shown: {}, unreadable: true };
    }
  }
  return mine;
}

export function registerProviderKeys(app: FastifyInstance, d: { db: Db; merchantId: string; integ: Integrations; env: NodeJS.ProcessEnv; needs: (p: Permission) => (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>; brandWide: (req: FastifyRequest) => Promise<boolean> }) {
  const { db, merchantId, integ, env } = d;
  // What the server itself gave this merchant, before anything of the merchant's own was put on top.
  const base: Partial<Integrations> = Object.fromEntries(PROVIDERS.filter((p) => integ[p]).map((p) => [p, integ[p]]));
  const ready = applyProviderKeys(db, merchantId, integ, base, env).catch(() => ({}));

  const view = async () => {
    await ready;
    const mine = await applyProviderKeys(db, merchantId, integ, base, env);
    return {
      canSave: !!secretKey(env),
      // The addresses to give each service when registering with it.
      addresses: { google: redirectUri(integ, "google"), microsoft: redirectUri(integ, "microsoft"), yeahpay: `${integ.publicUrl}/api/shop/yeahpay/notify`, stripe: `${integ.publicUrl}/api/shop/stripe/webhook`, qlub: `${integ.publicUrl}/api/partner/qlub/v1` },
      providers: PROVIDERS.map((p) => ({
        id: p, title: PROVIDER_FIELDS[p].title, fields: PROVIDER_FIELDS[p].fields.map((f) => ({ key: f.key, label: f.label, secret: f.secret, ...(f.optional ? { optional: true } : {}), ...(f.choices ? { choices: f.choices } : {}) })),
        // "own": the merchant's own, saved here. "server": the server's own setting is in use. "none": not set up.
        state: mine[p] && !mine[p]!.unreadable ? "own" : integ[p] ? "server" : "none",
        ...(mine[p] ? { savedAt: mine[p]!.at, shown: mine[p]!.shown, ...(mine[p]!.unreadable ? { unreadable: true } : {}) } : {}),
      })),
    };
  };

  app.get("/api/settings/providers", { preHandler: d.needs("staff.manage") }, async (req, reply) => {
    if (!(await d.brandWide(req))) return reply.code(403).send({ error: "brand_only" });
    return view();
  });

  app.put<{ Params: { provider: string }; Body: Record<string, unknown> }>("/api/settings/providers/:provider", { preHandler: d.needs("staff.manage") }, async (req, reply) => {
    if (!(await d.brandWide(req))) return reply.code(403).send({ error: "brand_only" });
    if (req.staff!.role !== "owner") return reply.code(403).send({ error: "owner_only", message: "Only an owner can save these." });
    const p = req.params.provider;
    if (!isProvider(p)) return reply.code(404).send({ error: "unknown_service" });
    const key = secretKey(env);
    if (!key) return reply.code(409).send({ error: "secrets_key_missing", message: "The server has no key to keep secrets with (SECRETS_KEY), so nothing can be saved." });
    const v = cleanProvider(p, req.body);
    if (!v) return reply.code(400).send({ error: "bad_values", message: "Fill in every box, with no spaces inside a key." });
    const all = await stored(db, merchantId);
    all[p] = { sealed: seal(JSON.stringify(v), key), at: new Date().toISOString() };
    await db.query("INSERT INTO merchant_settings (merchant_id, key, value) VALUES ($1,$2,$3::jsonb) ON CONFLICT (merchant_id, key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()", [merchantId, SETTING, JSON.stringify(all)]);
    // The log says which service was set up and by whom, never the keys.
    await audit(db, merchantId, req.staff!.id, "settings.provider_saved", { service: p });
    return view();
  });

  app.delete<{ Params: { provider: string } }>("/api/settings/providers/:provider", { preHandler: d.needs("staff.manage") }, async (req, reply) => {
    if (!(await d.brandWide(req))) return reply.code(403).send({ error: "brand_only" });
    if (req.staff!.role !== "owner") return reply.code(403).send({ error: "owner_only", message: "Only an owner can remove these." });
    const p = req.params.provider;
    if (!isProvider(p)) return reply.code(404).send({ error: "unknown_service" });
    const all = await stored(db, merchantId);
    if (all[p]) {
      delete all[p];
      await db.query("INSERT INTO merchant_settings (merchant_id, key, value) VALUES ($1,$2,$3::jsonb) ON CONFLICT (merchant_id, key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()", [merchantId, SETTING, JSON.stringify(all)]);
      await audit(db, merchantId, req.staff!.id, "settings.provider_removed", { service: p });
    }
    return view();
  });

  return ready;
}
