import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { audit, createStaff, type Permission } from "./auth.js";
import type { Db } from "./db/pool.js";
import { createEnrollmentCode } from "./devices.js";
import { ensureDefaultOutlet } from "./tenant.js";
import { getMerchant, listMerchants, saveMerchant, shopPath } from "./tenants.js";
import { DEFAULT_KEEP_MONTHS, MAX_KEEP_MONTHS, cleanKeepMonths, keepMonths, setKeepMonths } from "./retention.js";

/**
 * Rezein's own screen for putting a merchant in (TengSern asked for multi-tenant on 1 Dec 2026; this replaces doing it from the
 * server's command line). It exists only in the server's first merchant, which is Rezein's own, and only for the people named in
 * PLATFORM_ADMIN_CODES (staff codes of owners there). With that not set there is no such screen at all.
 *
 * What it can do is what onboarding needs and no more: add a merchant with its web address and first outlet, make its first owner,
 * give a one-time code for its first device, change its name or address, and switch it off. It cannot look into a merchant: no
 * orders, sales, members or menu. Everything it does is in the first merchant's audit log, with who did it.
 */
export interface PlatformDeps {
  db: Db;
  /** The first merchant's id: the audit log everything is written to, and the one id that can never be added again. */
  firstId: string;
  needs: (p: Permission) => (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
  /** Staff codes (of owners of the first merchant) who may use this. Upper case. */
  adminCodes: string[];
  /** Is this merchant's shop answering right now? And does this server already run several (so a new one starts by itself)? */
  running: (id: string) => boolean;
  several: () => boolean;
  /** Turn a running merchant's rewards on or off at once (missing = it takes effect at the next restart). */
  setRewards?: (id: string, on: boolean) => Promise<void>;
}

export function registerPlatform(app: FastifyInstance, d: PlatformDeps) {
  const { db, firstId } = d;
  const admin = async (req: FastifyRequest, reply: FastifyReply) => {
    const denied = await d.needs("staff.manage")(req, reply);
    if (denied || reply.sent) return denied;
    if (!d.adminCodes.includes(String(req.staff?.code ?? "").toUpperCase())) return reply.code(403).send({ error: "not_a_platform_admin" });
  };
  const who = (req: FastifyRequest) => ({ id: req.staff!.id, name: req.staff!.name });
  const view = async () => {
    const counts = new Map((await db.query("SELECT merchant_id, count(*) FILTER (WHERE active)::int AS devices FROM devices GROUP BY 1")).rows.map((r) => [r.merchant_id as string, Number(r.devices)]));
    const owners = new Map((await db.query("SELECT merchant_id, count(*)::int AS n FROM staff WHERE role='owner' AND active GROUP BY 1")).rows.map((r) => [r.merchant_id as string, Number(r.n)]));
    // Who last verified each merchant's tax setup, and when (Contract Addendum 2.5). Nothing else about a merchant's books shows here.
    const verified = new Map((await db.query("SELECT DISTINCT ON (merchant_id) merchant_id, verified_by, firm, to_char(verified_on,'YYYY-MM-DD') AS verified_on FROM tax_verifications ORDER BY merchant_id, recorded_at DESC, id DESC")).rows.map((r) => [r.merchant_id as string, { by: r.verified_by as string, firm: (r.firm as string | null) ?? null, on: r.verified_on as string }]));
    // The merchant's storage tier: how many months its documents are kept before the monthly review deletes them (six unless raised).
    const kept = new Map((await db.query("SELECT merchant_id, value FROM merchant_settings WHERE key='retention.months'")).rows.map((r) => [r.merchant_id as string, cleanKeepMonths(r.value) ?? DEFAULT_KEEP_MONTHS]));
    // How each merchant's first outlet serves (a grocery is "retail"): the kind of shop alone does not say it.
    const serves = new Map((await db.query("SELECT o.merchant_id, o.service_mode FROM outlets o JOIN merchants m ON m.id=o.merchant_id AND m.outlet_name=o.id")).rows.map((r) => [r.merchant_id as string, (r.service_mode as string | null) ?? null]));
    return (await listMerchants(db)).map((m) => ({ ...m, serviceMode: serves.get(m.id) ?? null, keepMonths: kept.get(m.id) ?? DEFAULT_KEEP_MONTHS, path: shopPath(m), rewardsLive: !!d.setRewards, devices: counts.get(m.id) ?? 0, owners: owners.get(m.id) ?? 0, running: d.running(m.id), taxVerified: verified.get(m.id) ?? null }));
  };

  app.get("/api/platform/merchants", { preHandler: admin }, async () => ({ first: firstId, merchants: await view(), startsByItself: d.several() }));

  // serviceMode, address and uen are the first outlet's (onboarding, 30 Dec 2026): a grocery is "retail", which is an outlet's way of
  // serving and not one of the kinds of shop, so until now it had to be set by hand after the merchant was added.
  app.post<{ Body: { id?: string; name?: string; outletName?: string; host?: string; currency?: string; mode?: string; serviceMode?: string; address?: string; uen?: string; /** Shift open / close is on for every merchant; one that does not want it is added with it off (TengSern, 31 Dec 2026). */ shiftOff?: boolean } | undefined }>("/api/platform/merchants", { preHandler: admin }, async (req, reply) => {
    const b = req.body ?? {};
    const id = String(b.id ?? "").trim().toLowerCase();
    if (await getMerchant(db, id)) return reply.code(409).send({ error: "exists", problems: [`There is already a merchant "${id}".`] });
    const outletName = String(b.outletName ?? "").trim().toUpperCase();
    const serviceMode = b.serviceMode ? String(b.serviceMode) : null;
    if (serviceMode !== null && serviceMode !== "qsr" && serviceMode !== "tsr" && serviceMode !== "retail") return reply.code(400).send({ error: "invalid", problems: ["The way of serving is quick service, table service or retail."] });
    const text = (v: unknown, max: number) => (v == null || String(v).trim() === "" ? null : String(v).trim().slice(0, max));
    const problems = await saveMerchant(db, { id, name: String(b.name ?? ""), outletName, host: String(b.host ?? ""), currency: b.currency || undefined, mode: b.mode || undefined }, firstId);
    if (problems.length) return reply.code(400).send({ error: "invalid", problems });
    await ensureDefaultOutlet(db, id, outletName, outletName);
    await db.query("UPDATE outlets SET service_mode=COALESCE($3, service_mode), address=COALESCE($4, address), uen=COALESCE($5, uen) WHERE merchant_id=$1 AND id=$2", [id, outletName, serviceMode, text(b.address, 200), text(b.uen, 20)]);
    // Only "off" is written: a merchant added with nothing said keeps the default (on), and follows it if the default ever changes.
    if (b.shiftOff === true) await db.query("INSERT INTO merchant_settings (merchant_id, key, value) VALUES ($1,'shifts',$2::jsonb) ON CONFLICT (merchant_id, key) DO UPDATE SET value = merchant_settings.value || EXCLUDED.value, updated_at=now()", [id, JSON.stringify({ required: false })]);
    const m = (await getMerchant(db, id))!;
    await audit(db, firstId, who(req).id, "platform.merchant_added", { merchant: id, name: m.name, host: m.host || null, path: shopPath(m), firstOutlet: m.outletName, mode: m.mode, serviceMode, shifts: b.shiftOff === true ? "off" : "on" });
    return { ok: true, merchant: m, startsByItself: d.several() };
  });

  app.put<{ Params: { id: string }; Body: { name?: string; host?: string; mode?: string; active?: boolean; rewards?: boolean } | undefined }>("/api/platform/merchants/:id", { preHandler: admin }, async (req, reply) => {
    const m = await getMerchant(db, req.params.id);
    if (!m) return reply.code(404).send({ error: "not_found" });
    const b = req.body ?? {};
    const problems = await saveMerchant(db, { id: m.id, name: b.name ?? m.name, outletName: m.outletName, host: b.host ?? m.host, currency: m.currency, mode: b.mode ?? m.mode, rewards: typeof b.rewards === "boolean" ? b.rewards : m.rewards, active: b.active ?? m.active }, firstId);
    if (problems.length) return reply.code(400).send({ error: "invalid", problems });
    if (typeof b.rewards === "boolean" && b.rewards !== m.rewards) await d.setRewards?.(m.id, b.rewards);
    await audit(db, firstId, who(req).id, "platform.merchant_changed", { merchant: m.id, ...b });
    return { ok: true, merchant: await getMerchant(db, m.id) };
  });

  // A merchant's storage tier (owner, 8 Dec 2026): documents are kept six months unless Rezein raises the period for that merchant.
  app.put<{ Params: { id: string }; Body: { months?: number } | undefined }>("/api/platform/merchants/:id/storage", { preHandler: admin }, async (req, reply) => {
    // The first merchant has no row in the merchants list, but its documents follow the same rule.
    const m = req.params.id === firstId ? { id: firstId } : await getMerchant(db, req.params.id);
    if (!m) return reply.code(404).send({ error: "not_found" });
    const months = cleanKeepMonths(req.body?.months);
    if (months === null) return reply.code(400).send({ error: "invalid", problems: [`Documents are kept for ${DEFAULT_KEEP_MONTHS} to ${MAX_KEEP_MONTHS} whole months.`] });
    const before = await keepMonths(db, m.id);
    await setKeepMonths(db, m.id, months);
    await audit(db, firstId, who(req).id, "platform.storage_tier", { merchant: m.id, from: before, to: months });
    await audit(db, m.id, null, "retention.period", { from: before, to: months });
    return { ok: true, keepMonths: months };
  });

  // The merchant's first owner. The PIN is typed here by the person setting the merchant up and is kept only as a hash.
  app.post<{ Params: { id: string }; Body: { code?: string; name?: string; pin?: string } | undefined }>("/api/platform/merchants/:id/owner", { preHandler: admin }, async (req, reply) => {
    const m = await getMerchant(db, req.params.id);
    if (!m) return reply.code(404).send({ error: "not_found" });
    const code = String(req.body?.code ?? "").trim().toUpperCase();
    const name = String(req.body?.name ?? "").trim();
    const pin = String(req.body?.pin ?? "");
    if (!/^[A-Z0-9]{2,12}$/.test(code)) return reply.code(400).send({ error: "invalid", problems: ["The staff code is 2 to 12 letters or digits (for example OWN)."] });
    if (!name) return reply.code(400).send({ error: "invalid", problems: ["The owner needs a name."] });
    if (!/^\d{6,8}$/.test(pin)) return reply.code(400).send({ error: "invalid", problems: ["An owner's PIN is 6 to 8 digits."] });
    try {
      const s = await createStaff(db, { merchantId: m.id, code, name, role: "owner", pin });
      await audit(db, firstId, who(req).id, "platform.owner_added", { merchant: m.id, code: s.code, name: s.name });
      return { ok: true, code: s.code, name: s.name };
    } catch (e) {
      return reply.code(409).send({ error: "exists", problems: [/duplicate|unique/i.test(String((e as Error).message)) ? `${m.name} already has someone with the code ${code}.` : "The owner could not be added."] });
    }
  });

  // A one-time code for the merchant's first device (later ones are made by its own owner, on a device already set up).
  app.post<{ Params: { id: string } }>("/api/platform/merchants/:id/enrollment-code", { preHandler: admin }, async (req, reply) => {
    const m = await getMerchant(db, req.params.id);
    if (!m) return reply.code(404).send({ error: "not_found" });
    const c = await createEnrollmentCode(db, { merchantId: m.id, outletId: m.outletName, createdBy: null });
    await audit(db, firstId, who(req).id, "platform.device_code", { merchant: m.id, outlet: m.outletName });
    return { code: c.code, expiresAt: c.expiresAt.getTime(), outlet: m.outletName, address: m.host || shopPath(m), path: `${shopPath(m)}/${m.outletName.toLowerCase()}` };
  });
}
