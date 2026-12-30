import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { audit, type Permission } from "./auth.js";
import type { Db } from "./db/pool.js";

/**
 * Onboarding (TengSern, 30 Dec 2026: "take this opportunity to create the onboarding process"). A new merchant's shop starts empty;
 * this tells its owner or manager what is still to do before it can sell, each step judged from what the shop already holds, so
 * nobody ticks a box by hand. The steps are the ones in docs/merchant-onboarding.md. It reads counts only: no order, sale or item
 * is shown. The owner can put the list away; it also goes by itself once every step is done.
 */
export type OnboardingStepId = "details" | "tax" | "items" | "staff" | "device" | "sale";
export interface OnboardingStep { id: OnboardingStepId; done: boolean; /** A number worth showing with the step (items loaded, people added). */ count?: number }
export interface Onboarding { steps: OnboardingStep[]; done: boolean; dismissed: boolean; serviceMode: "qsr" | "tsr" | "retail" | null }

export async function onboardingOf(db: Db, merchantId: string): Promise<Onboarding> {
  const n = async (sql: string) => Number((await db.query(sql, [merchantId])).rows[0]?.n ?? 0);
  // One after another: the tests' database is a single connection.
  const outlets = await db.query("SELECT address, service_mode FROM outlets WHERE merchant_id=$1 AND active ORDER BY name", [merchantId]);
  const verified = await n("SELECT count(*)::int AS n FROM tax_verifications WHERE merchant_id=$1");
  const items = await n("SELECT count(*)::int AS n FROM products WHERE merchant_id=$1 AND NOT system_managed");
  const staff = await n("SELECT count(*)::int AS n FROM staff WHERE merchant_id=$1 AND active");
  const devices = await n("SELECT count(*)::int AS n FROM devices WHERE merchant_id=$1 AND active");
  const sales = await n("SELECT count(*)::int AS n FROM (SELECT 1 FROM events WHERE merchant_id=$1 AND type='PaymentRecorded' LIMIT 1) x");
  const put = await db.query("SELECT value FROM merchant_settings WHERE merchant_id=$1 AND key='onboarding'", [merchantId]);
  const mode = outlets.rows.map((r) => r.service_mode).find((m) => m === "qsr" || m === "tsr" || m === "retail") ?? null;
  const steps: OnboardingStep[] = [
    { id: "details", done: outlets.rows.length > 0 && outlets.rows.every((r) => String(r.address ?? "").trim() !== "") },
    { id: "tax", done: verified > 0 },
    { id: "items", done: items > 0, count: items },
    // The owner alone is not a team: the step is done once a second person can sign in.
    { id: "staff", done: staff > 1, count: staff },
    { id: "device", done: devices > 0, count: devices },
    { id: "sale", done: sales > 0 },
  ];
  return { steps, done: steps.every((s) => s.done), dismissed: put.rows[0]?.value?.dismissed === true, serviceMode: mode };
}

export function registerOnboarding(app: FastifyInstance, d: { db: Db; merchantId: string; needs: (p: Permission) => (req: FastifyRequest, reply: FastifyReply) => Promise<unknown> }) {
  const { db, merchantId, needs } = d;
  app.get("/api/onboarding", { preHandler: needs("device.manage") }, async () => onboardingOf(db, merchantId));
  // Putting the list away, or bringing it back. It changes nothing in the shop.
  app.put<{ Body: { dismissed?: boolean } | undefined }>("/api/onboarding", { preHandler: needs("device.manage") }, async (req) => {
    const dismissed = req.body?.dismissed === true;
    await db.query("INSERT INTO merchant_settings (merchant_id, key, value) VALUES ($1,'onboarding',$2::jsonb) ON CONFLICT (merchant_id, key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()", [merchantId, JSON.stringify({ dismissed })]);
    await audit(db, merchantId, req.staff!.id, "onboarding.list", { dismissed });
    return onboardingOf(db, merchantId);
  });
}
