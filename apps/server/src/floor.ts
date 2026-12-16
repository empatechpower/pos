import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { audit, type Permission } from "./auth.js";
import type { Db } from "./db/pool.js";
import { qlubOutlet } from "./qlub.js";

/**
 * The shop floor: sections with their tables, and the switches for table service.
 * Tables are just names; whatever order is sitting at a name is that table's open bill.
 */
/** Where a table sits on the floor map: x and y are percentages of the canvas; the shape is how it is drawn. */
export interface FloorTable { id: string; name: string; seats?: number; shape?: "rect" | "round" | "oval"; x?: number; y?: number }

export interface FloorSettings {
  sections: Array<{ id: string; name: string; tables: Array<FloorTable> }>;
  splitBill: boolean;
  courses: boolean;
  /** Minutes before a seated table, or one with nothing sent, is flagged as overdue. */
  overdueMinutes: number;
}

export const DEFAULT_FLOOR: FloorSettings = {
  sections: [
    { id: "main", name: "Main floor", tables: Array.from({ length: 12 }, (_, i) => ({ id: `t${i + 1}`, name: `Table ${i + 1}`, seats: 4 })) },
    { id: "bar", name: "Bar", tables: Array.from({ length: 4 }, (_, i) => ({ id: `b${i + 1}`, name: `Bar ${i + 1}`, seats: 2 })) },
  ],
  splitBill: true,
  courses: true,
  overdueMinutes: 90, // decision Q18: a table is overdue after 90 minutes unless the shop sets another time
};

/** Where one outlet's floor is kept. Without an outlet (an agent's key, or a shop from before outlets had their own floors): the brand's. */
const floorKey = (outletId?: string | null) => (outletId ? `floor:${outletId}` : "floor");

/**
 * An outlet's floor: its own once it has saved one; until then the brand's (what the shop had before each outlet kept its own), so an
 * existing shop sees no change and a new outlet starts from a copy it can redraw.
 */
export async function loadFloor(db: Db, merchantId: string, outletId?: string | null): Promise<FloorSettings> {
  const r = await db.query("SELECT key, value FROM merchant_settings WHERE merchant_id=$1 AND key = ANY($2)", [merchantId, [...new Set([floorKey(outletId), "floor"])]]);
  const v = ((r.rows.find((x) => x.key === floorKey(outletId)) ?? r.rows[0])?.value ?? {}) as Partial<FloorSettings>;
  return { ...DEFAULT_FLOOR, ...v, sections: Array.isArray(v.sections) && v.sections.length ? v.sections : DEFAULT_FLOOR.sections };
}

/**
 * The tables of an outlet's saved floor, for the online shop to offer: the outlet's own floor, or the brand's when it has none of its
 * own. Null when no floor was ever saved (the built-in starting floor is not a real table list). Bar tabs are not tables to sit at.
 */
export async function savedTables(db: Db, merchantId: string, outletId: string): Promise<string[] | null> {
  const r = await db.query("SELECT key, value FROM merchant_settings WHERE merchant_id=$1 AND key = ANY($2)", [merchantId, [floorKey(outletId), "floor"]]);
  const v = (r.rows.find((x) => x.key === floorKey(outletId)) ?? r.rows[0])?.value as Partial<FloorSettings> | undefined;
  if (!v || !Array.isArray(v.sections)) return null;
  const names = v.sections.flatMap((s) => (Array.isArray(s?.tables) ? s.tables : [])).map((t) => String(t?.name ?? "").trim()).filter((n) => n && !/^tab\b/i.test(n));
  return names.length ? [...new Set(names)] : null;
}

/** Clean what a manager sends: names trimmed, duplicates and blanks dropped, sizes limited. */
export function cleanFloor(b: Partial<FloorSettings>, cur: FloorSettings): FloorSettings | null {
  const seen = new Set<string>();
  let sections = cur.sections;
  if (b.sections !== undefined) {
    if (!Array.isArray(b.sections) || b.sections.length < 1 || b.sections.length > 12) return null;
    sections = [];
    for (const [si, s] of b.sections.entries()) {
      const name = String(s?.name ?? "").trim().slice(0, 30);
      if (!name || !Array.isArray(s.tables) || s.tables.length > 80) return null;
      const tables: FloorSettings["sections"][number]["tables"] = [];
      for (const [ti, t] of s.tables.entries()) {
        const tn = String(t?.name ?? "").trim().slice(0, 24);
        if (!tn) continue;
        if (seen.has(tn.toLowerCase())) return null;
        seen.add(tn.toLowerCase());
        const seats = Number(t.seats);
        const pct = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.round(Math.min(92, Math.max(0, v)) * 10) / 10 : undefined);
        const x = pct(t.x), y = pct(t.y);
        tables.push({ id: String(t.id ?? `t${si}-${ti}`).slice(0, 24), name: tn, ...(Number.isInteger(seats) && seats > 0 && seats <= 40 ? { seats } : {}), ...(t.shape === "rect" || t.shape === "round" || t.shape === "oval" ? { shape: t.shape } : {}), ...(x !== undefined && y !== undefined ? { x, y } : {}) });
      }
      sections.push({ id: String(s.id ?? `s${si}`).slice(0, 24), name, tables });
    }
  }
  const overdue = b.overdueMinutes === undefined ? cur.overdueMinutes : Number(b.overdueMinutes);
  if (!Number.isInteger(overdue) || overdue < 5 || overdue > 600) return null;
  return { sections, splitBill: b.splitBill === undefined ? cur.splitBill : !!b.splitBill, courses: b.courses === undefined ? cur.courses : !!b.courses, overdueMinutes: overdue };
}

export function registerFloor(app: FastifyInstance, d: { db: Db; merchantId: string; /** Is the pay-at-table service connected at all? */ payAtTable?: () => boolean; needs: (p: Permission) => (req: FastifyRequest, reply: FastifyReply) => Promise<unknown> }) {
  const { db, merchantId, needs } = d;
  /** The floor as a till gets it: with whether guests here can pay at the table, so it shows the button that releases a bill. */
  const forTill = async (f: FloorSettings, outletId?: string | null) => ({ ...f, payAtTable: !!d.payAtTable?.() && (await qlubOutlet(db, merchantId, outletId)).payAtTable });
  // The floor is the outlet's own: a till reads and saves the floor of the outlet it is enrolled at.
  app.get("/api/settings/floor", { preHandler: needs("wallet.read") }, async (req) => forTill(await loadFloor(db, merchantId, req.device?.outletId), req.device?.outletId));
  app.put<{ Body: Partial<FloorSettings> }>("/api/settings/floor", { preHandler: needs("device.manage") }, async (req, reply) => {
    const outletId = req.device?.outletId ?? null;
    const next = cleanFloor(req.body ?? {}, await loadFloor(db, merchantId, outletId));
    if (!next) return reply.code(400).send({ error: "floor_not_allowed" });
    await db.query("INSERT INTO merchant_settings (merchant_id, key, value) VALUES ($1,$3,$2::jsonb) ON CONFLICT (merchant_id, key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()", [merchantId, JSON.stringify(next), floorKey(outletId)]);
    await audit(db, merchantId, req.staff!.id, "settings.floor", { outletId, sections: next.sections.length, tables: next.sections.reduce((n, s) => n + s.tables.length, 0) });
    return forTill(next, outletId);
  });
}
