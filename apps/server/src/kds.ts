import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { kitchenLines, visibleToKitchen, type BusinessConfig, type OrderState } from "@pos/core";
import { audit, type Permission } from "./auth.js";
import type { Db } from "./db/pool.js";
import type { Device } from "./devices.js";
import type { KitchenStation } from "./tillSettings.js";

/**
 * Kitchen screens that look after themselves, and that a person is told about when they cannot (TengSern, 1 Dec 2026).
 *
 * - A kitchen screen checks in every few seconds and says which orders it has on screen, so there is a record of when each order
 *   reached each screen.
 * - A screen that stops checking in while orders are waiting is an incident: it is logged, managers are alerted, and the cashier is
 *   asked what to do. Nothing is sent anywhere else by itself: losing a kitchen screen changes how the kitchen works, so a person
 *   decides. Retry comes first; only after a retry may the cashier choose where the orders go (a printer or another kitchen screen),
 *   for today only or until someone stops it.
 * - Any device can be told to reload or reinstall from the Devices screen. It does so the next time it checks in with nothing to
 *   interrupt (decision Q17: a till is never restarted under someone).
 */
export const SILENT_SECONDS = 45;
/** An order sent to the kitchen longer ago than this no longer counts as waiting (left open overnight). */
const PENDING_HOURS = 6;
/** A screen that has not shown the kitchen for this long is not expected to. */
const SCREEN_HOURS = 24;
export type DeviceCommand = "reload" | "reinstall";
const COMMANDS: readonly string[] = ["reload", "reinstall"];

export interface KdsDeps {
  db: Db;
  merchantId: string;
  now: () => number;
  stations: () => Promise<KitchenStation[]>;
  /** Printers a silent screen's orders could go to, at an outlet. */
  printers: (outletId: string | null) => Promise<Array<{ id: string; name: string }>>;
  /** Print what the kitchen still has to make for an order on a printer, once (PrintStore.divertKitchen). Returns the tickets queued. */
  printDivert: (orderId: string, printerId: string, covers: (category: string) => boolean) => Promise<number>;
  /** Tell managers and owners (Telegram). */
  /** Tell managers; `outletId` is the outlet the screen is at, so an outlet's own Telegram group hears it. */
  notify: (text: string, outletId?: string | null) => Promise<void>;
}

export interface Destination { kind: "printer" | "screen"; id: string; name: string }
export interface IncidentView {
  id: string; deviceId: string; deviceName: string; station: string | null; silentSince: number; openedAt: number;
  waiting: number; unshown: number; retries: number; status: string; destinations: Destination[];
}
export interface DivertView { deviceId: string; deviceName: string; targetKind: string; targetName: string; until: number | null; by: string; screenBack: boolean }

const ms = (d: unknown) => (d ? new Date(d as string).getTime() : 0);
const clock = (d: unknown) => new Date(d as string).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit", timeZone: "Asia/Singapore" });

/** 5 am tomorrow morning, Singapore time: "today only" lasts through a late close. */
export function endOfToday(now: number): Date {
  const sg = new Date(now + 8 * 3_600_000);
  let t = Date.UTC(sg.getUTCFullYear(), sg.getUTCMonth(), sg.getUTCDate(), 5) - 8 * 3_600_000;
  if (t <= now) t += 86_400_000;
  return new Date(t);
}

export class Kds {
  constructor(private d: KdsDeps) {}

  /** Which menu categories a screen on this station shows. An item no station has claimed shows everywhere, as on the screen itself. */
  private async coverage(stationId: string | null): Promise<(category: string) => boolean> {
    const stations = await this.d.stations();
    const st = stationId ? stations.find((s) => s.id === stationId) : undefined;
    if (!st) return () => true;
    const claimed = new Set(stations.flatMap((s) => s.categories));
    return (c) => st.categories.includes(c) || !claimed.has(c);
  }
  private async stationName(stationId: string | null): Promise<string | null> {
    return stationId ? ((await this.d.stations()).find((s) => s.id === stationId)?.name ?? null) : null;
  }

  /** Keep the list of orders the kitchen still has something to make for. Called whenever an order changes. */
  async noteOrder(order: OrderState, outletId: string | null, config: BusinessConfig, categoryOf: (productId: string) => string): Promise<void> {
    const { db, merchantId } = this.d;
    const toMake = visibleToKitchen(order, config) && order.stage !== "completed" && order.stage !== "cancelled" ? kitchenLines(order).toMake : [];
    if (!toMake.length) { await db.query("DELETE FROM kds_pending WHERE merchant_id=$1 AND order_id=$2", [merchantId, order.orderId]); return; }
    const sentMs = order.lastSentAt ?? order.openedAt;
    const cats = [...new Set(toMake.map((l) => categoryOf(l.productId)))];
    await db.query(
      `INSERT INTO kds_pending (merchant_id, order_id, outlet_id, label, sent_ms, categories) VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (merchant_id, order_id) DO UPDATE SET outlet_id=EXCLUDED.outlet_id, label=EXCLUDED.label, categories=EXCLUDED.categories,
         noted_at = CASE WHEN kds_pending.sent_ms = EXCLUDED.sent_ms THEN kds_pending.noted_at ELSE now() END, sent_ms=EXCLUDED.sent_ms`,
      [merchantId, order.orderId, outletId, order.queueNumber ?? order.spot ?? null, sentMs, cats],
    );
  }

  /** Orders waiting at an outlet for the station a screen shows. */
  private async pendingFor(outletId: string | null, stationId: string | null, deviceId?: string): Promise<Array<{ orderId: string; label: string | null; shown: boolean }>> {
    const { db, merchantId } = this.d;
    const r = await db.query(
      `SELECT p.order_id, p.label, p.categories,
              EXISTS (SELECT 1 FROM kds_receipts r WHERE r.merchant_id=p.merchant_id AND r.order_id=p.order_id AND r.device_id=$3::uuid AND r.sent_ms=p.sent_ms) AS shown
         FROM kds_pending p WHERE p.merchant_id=$1 AND p.noted_at > now() - make_interval(hours => $4) AND (p.outlet_id IS NULL OR $2::text IS NULL OR p.outlet_id=$2) ORDER BY p.noted_at`,
      [merchantId, outletId, deviceId ?? null, PENDING_HOURS],
    );
    const covers = await this.coverage(stationId);
    return r.rows.filter((x) => (x.categories as string[]).some(covers)).map((x) => ({ orderId: x.order_id as string, label: x.label as string | null, shown: !!x.shown }));
  }

  /**
   * A device checks in. A kitchen screen says so, with its station and the orders it has on screen; any device learns of an
   * instruction waiting for it, and says when it has carried one out.
   */
  async beat(device: Device, b: { kds?: { station?: unknown; seen?: unknown; closed?: unknown } | null; done?: unknown }): Promise<{ command: DeviceCommand | null; covering: Array<{ deviceName: string; station: string | null }> }> {
    const { db, merchantId } = this.d;
    const kds = b.kds && typeof b.kds === "object" ? b.kds : null;
    const closed = kds?.closed === true;
    const station = kds && typeof kds.station === "string" ? kds.station.slice(0, 60) : "";
    const row = (await db.query(
      `UPDATE devices SET beat_at = now(),
              kds_beat_at = CASE WHEN $3 THEN NULL WHEN $2 THEN now() ELSE kds_beat_at END,
              kds_station = CASE WHEN $2 THEN $4 ELSE kds_station END,
              command_seen_at = CASE WHEN command IS NOT NULL AND command_seen_at IS NULL THEN now() ELSE command_seen_at END
        WHERE id=$1 RETURNING command`,
      [device.id, !!kds && !closed, closed, station],
    )).rows[0];
    let command = (row?.command as DeviceCommand | null) ?? null;
    if (command && b.done === command) {
      await db.query("UPDATE devices SET command=NULL, command_done_at=now(), command_last=$2 WHERE id=$1", [device.id, command]);
      await audit(db, merchantId, null, "device.command_done", { deviceId: device.id, name: device.name, command });
      command = null;
    }
    if (!kds || closed) return { command, covering: [] };
    const seen = Array.isArray(kds.seen) ? kds.seen.slice(0, 200) : [];
    for (const s of seen as Array<{ orderId?: unknown; sentAt?: unknown }>) {
      if (typeof s?.orderId !== "string" || !Number.isFinite(Number(s.sentAt))) continue;
      await db.query(
        `INSERT INTO kds_receipts (merchant_id, order_id, device_id, sent_ms, delay_ms)
         VALUES ($1,$2,$3,$4,(SELECT LEAST(2000000000, GREATEST(0, extract(epoch from (now() - p.noted_at)) * 1000))::int FROM kds_pending p WHERE p.merchant_id=$1 AND p.order_id=$2 AND p.sent_ms=$4))
         ON CONFLICT DO NOTHING`,
        [merchantId, s.orderId.slice(0, 80), device.id, Math.round(Number(s.sentAt))],
      );
    }
    await this.recover(device.id);
    const cov = await db.query("SELECT device_name, station FROM kds_diverts WHERE merchant_id=$1 AND target_kind='screen' AND target_id=$2", [merchantId, device.id]);
    return { command, covering: cov.rows.map((x) => ({ deviceName: x.device_name as string, station: (x.station as string | null) || null })) };
  }

  /** The screen is checking in again: its open incident is closed, and a divert is marked so the cashier can stop it. */
  private async recover(deviceId: string): Promise<void> {
    const { db, merchantId } = this.d;
    const r = await db.query("UPDATE kds_incidents SET status='recovered', resolved_at=now() WHERE merchant_id=$1 AND device_id=$2 AND status='open' RETURNING id, device_name, silent_since, outlet_id", [merchantId, deviceId]);
    for (const x of r.rows) {
      const secs = Math.max(0, Math.round((Date.now() - ms(x.silent_since)) / 1000));
      await audit(db, merchantId, null, "kds.recovered", { incident: String(x.id), deviceId, name: x.device_name, silentSeconds: secs });
      await this.d.notify(`Kitchen screen "${x.device_name}" is responding again, after about ${secs < 90 ? `${secs} seconds` : `${Math.round(secs / 60)} minutes`}.`, x.outlet_id as string | null).catch(() => undefined);
    }
    await db.query("UPDATE kds_diverts SET screen_back_at=now() WHERE merchant_id=$1 AND device_id=$2 AND screen_back_at IS NULL", [merchantId, deviceId]);
  }

  /** Look for kitchen screens that have gone silent with orders waiting, and for diverts whose day is over. Run every few seconds. */
  async sweep(): Promise<number> {
    const { db, merchantId } = this.d;
    const over = await db.query("DELETE FROM kds_diverts WHERE merchant_id=$1 AND until IS NOT NULL AND until < now() RETURNING device_id, device_name, target_name", [merchantId]);
    for (const x of over.rows) await audit(db, merchantId, null, "kds.divert_ended", { deviceId: x.device_id, name: x.device_name, target: x.target_name, why: "today only" });
    const screens = await db.query(
      `SELECT d.id, d.name, d.outlet_id, d.kds_station, d.kds_beat_at, d.kds_beat_at < now() - make_interval(secs => $2) AS silent,
              EXISTS (SELECT 1 FROM kds_incidents i WHERE i.merchant_id=d.merchant_id AND i.device_id=d.id AND i.status='open') AS has_open,
              EXISTS (SELECT 1 FROM kds_diverts v WHERE v.merchant_id=d.merchant_id AND v.device_id=d.id) AS diverted
         FROM devices d WHERE d.merchant_id=$1 AND d.active AND d.kds_beat_at > now() - make_interval(hours => $3)`,
      [merchantId, SILENT_SECONDS, SCREEN_HOURS],
    );
    let opened = 0;
    for (const s of screens.rows) {
      if (!s.silent) continue; // a screen that checks in closes its own incident (beat)
      if (s.diverted) { await db.query("UPDATE kds_diverts SET screen_back_at=NULL WHERE merchant_id=$1 AND device_id=$2 AND screen_back_at IS NOT NULL", [merchantId, s.id]); continue; }
      if (s.has_open) continue;
      const stationId = (s.kds_station as string | null) || null;
      const waiting = await this.pendingFor(s.outlet_id as string, stationId, s.id as string);
      if (!waiting.length) continue;
      const station = await this.stationName(stationId);
      const ins = await db.query(
        "INSERT INTO kds_incidents (merchant_id, outlet_id, device_id, device_name, station, silent_since, waiting) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id",
        [merchantId, s.outlet_id, s.id, s.name, stationId, s.kds_beat_at, waiting.length],
      );
      opened++;
      await audit(db, merchantId, null, "kds.silent", { incident: String(ins.rows[0].id), deviceId: s.id, name: s.name, station, lastHeard: s.kds_beat_at, waiting: waiting.length, neverShown: waiting.filter((w) => !w.shown).length });
      await this.d.notify(`Kitchen screen "${s.name}"${station ? ` (${station})` : ""} has stopped responding. Last heard at ${clock(s.kds_beat_at)}. ${waiting.length} order${waiting.length === 1 ? " is" : "s are"} waiting for it. The till is asking the cashier what to do; nothing has been sent elsewhere.`, s.outlet_id as string | null).catch(() => undefined);
    }
    return opened;
  }

  private async destinations(outletId: string | null, deviceId: string): Promise<Destination[]> {
    const { db, merchantId } = this.d;
    const printers = (await this.d.printers(outletId)).map((p): Destination => ({ kind: "printer", id: p.id, name: p.name }));
    const screens = await db.query(
      "SELECT id, name FROM devices WHERE merchant_id=$1 AND active AND id<>$2 AND ($3::text IS NULL OR outlet_id=$3) AND kds_beat_at > now() - make_interval(secs => $4) ORDER BY name",
      [merchantId, deviceId, outletId, SILENT_SECONDS],
    );
    return [...printers, ...screens.rows.map((x): Destination => ({ kind: "screen", id: x.id as string, name: x.name as string }))];
  }

  /** What a till should be asking about right now: silent screens, and orders being sent elsewhere. `outletId` null = every outlet. */
  async watch(outletId: string | null): Promise<{ incidents: IncidentView[]; diverts: DivertView[] }> {
    const { db, merchantId } = this.d;
    const open = await db.query("SELECT * FROM kds_incidents WHERE merchant_id=$1 AND status='open' AND ($2::text IS NULL OR outlet_id IS NULL OR outlet_id=$2) ORDER BY opened_at", [merchantId, outletId]);
    const incidents: IncidentView[] = [];
    for (const x of open.rows) {
      const waiting = await this.pendingFor(x.outlet_id as string | null, (x.station as string | null) || null, x.device_id as string);
      incidents.push({
        id: String(x.id), deviceId: x.device_id, deviceName: x.device_name, station: await this.stationName((x.station as string | null) || null), silentSince: ms(x.silent_since), openedAt: ms(x.opened_at),
        waiting: waiting.length, unshown: waiting.filter((w) => !w.shown).length, retries: Number(x.retries), status: x.status, destinations: await this.destinations(x.outlet_id as string | null, x.device_id as string),
      });
    }
    return { incidents, diverts: await this.diverts(outletId) };
  }

  async diverts(outletId: string | null): Promise<DivertView[]> {
    const r = await this.d.db.query("SELECT * FROM kds_diverts WHERE merchant_id=$1 AND ($2::text IS NULL OR outlet_id IS NULL OR outlet_id=$2) ORDER BY created_at", [this.d.merchantId, outletId]);
    return r.rows.map((x) => ({ deviceId: x.device_id, deviceName: x.device_name, targetKind: x.target_kind, targetName: x.target_name, until: x.until ? ms(x.until) : null, by: x.created_by, screenBack: !!x.screen_back_at }));
  }

  /** The cashier pressed Retry: wait a few seconds for the screen to check in. */
  async retry(id: string, staff: { id: string; name: string }, waitMs = 8000): Promise<{ back: boolean } | null> {
    const { db, merchantId } = this.d;
    const r = await db.query("UPDATE kds_incidents SET retries = retries + 1 WHERE merchant_id=$1 AND id=$2 AND status IN ('open','recovered') RETURNING device_id, device_name, status", [merchantId, id]);
    const inc = r.rows[0];
    if (!inc) return null;
    const until = Date.now() + waitMs;
    let back = inc.status === "recovered";
    while (!back) {
      back = !!(await db.query("SELECT 1 FROM kds_incidents WHERE merchant_id=$1 AND id=$2 AND status='recovered'", [merchantId, id])).rowCount;
      if (back || Date.now() >= until) break;
      await new Promise((ok) => setTimeout(ok, 1000));
    }
    await audit(db, merchantId, staff.id, "kds.retry", { incident: id, deviceId: inc.device_id, name: inc.device_name, back });
    return { back };
  }

  /** The cashier chose where the silent screen's orders go. Only after a retry. */
  async divert(id: string, to: { kind?: unknown; id?: unknown; permanent?: unknown }, staff: { id: string; name: string }): Promise<{ ok: true; printed: number; until: number | null; targetName: string } | { ok: false; error: "not_found" | "retry_first" | "bad_target" }> {
    const { db, merchantId } = this.d;
    const inc = (await db.query("SELECT * FROM kds_incidents WHERE merchant_id=$1 AND id=$2 AND status='open'", [merchantId, id])).rows[0];
    if (!inc) return { ok: false, error: "not_found" };
    if (Number(inc.retries) < 1) return { ok: false, error: "retry_first" };
    const target = (await this.destinations(inc.outlet_id as string | null, inc.device_id as string)).find((d) => d.kind === to.kind && d.id === to.id);
    if (!target) return { ok: false, error: "bad_target" };
    const permanent = to.permanent === true;
    const until = permanent ? null : endOfToday(this.d.now());
    await db.query(
      `INSERT INTO kds_diverts (merchant_id, device_id, device_name, outlet_id, station, target_kind, target_id, target_name, until, created_by, incident_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       ON CONFLICT (merchant_id, device_id) DO UPDATE SET target_kind=EXCLUDED.target_kind, target_id=EXCLUDED.target_id, target_name=EXCLUDED.target_name, until=EXCLUDED.until,
         created_by=EXCLUDED.created_by, created_at=now(), incident_id=EXCLUDED.incident_id, screen_back_at=NULL, station=EXCLUDED.station, outlet_id=EXCLUDED.outlet_id`,
      [merchantId, inc.device_id, inc.device_name, inc.outlet_id, inc.station, target.kind, target.id, target.name, until, staff.name, inc.id],
    );
    await db.query("UPDATE kds_incidents SET status='diverted', resolved_at=now(), resolved_by=$3, target_kind=$4, target_id=$5, target_name=$6, permanent=$7 WHERE merchant_id=$1 AND id=$2", [merchantId, id, staff.name, target.kind, target.id, target.name, permanent]);
    let printed = 0;
    if (target.kind === "printer") {
      const covers = await this.coverage((inc.station as string | null) || null);
      for (const w of await this.pendingFor(inc.outlet_id as string | null, (inc.station as string | null) || null)) printed += await this.d.printDivert(w.orderId, target.id, covers).catch(() => 0);
    }
    await audit(db, merchantId, staff.id, "kds.divert", { incident: id, deviceId: inc.device_id, name: inc.device_name, to: target.name, toKind: target.kind, permanent, until, printed });
    await this.d.notify(`${staff.name} sent the orders of kitchen screen "${inc.device_name}" to ${target.kind === "printer" ? "printer" : "kitchen screen"} "${target.name}", ${permanent ? "until someone stops it" : "for today only"}.`, inc.outlet_id as string | null).catch(() => undefined);
    return { ok: true, printed, until: until ? until.getTime() : null, targetName: target.name };
  }

  /** Stop sending a screen's orders elsewhere. */
  async stopDivert(deviceId: string, staff: { id: string; name: string }): Promise<boolean> {
    const { db, merchantId } = this.d;
    const r = await db.query("DELETE FROM kds_diverts WHERE merchant_id=$1 AND device_id=$2 RETURNING device_name, target_name, outlet_id", [merchantId, deviceId]);
    if (!r.rows[0]) return false;
    await audit(db, merchantId, staff.id, "kds.divert_ended", { deviceId, name: r.rows[0].device_name, target: r.rows[0].target_name, why: "stopped by staff" });
    await this.d.notify(`${staff.name} stopped sending the orders of kitchen screen "${r.rows[0].device_name}" to "${r.rows[0].target_name}".`, r.rows[0].outlet_id as string | null).catch(() => undefined);
    return true;
  }

  /** An order changed: keep the waiting list, and print it where a silent screen's orders are being sent. */
  async afterOrder(order: OrderState, outletId: string | null, config: BusinessConfig, categoryOf: (productId: string) => string): Promise<void> {
    await this.noteOrder(order, outletId, config, categoryOf);
    const v = await this.d.db.query("SELECT station, target_id FROM kds_diverts WHERE merchant_id=$1 AND target_kind='printer' AND (outlet_id IS NULL OR $2::text IS NULL OR outlet_id=$2)", [this.d.merchantId, outletId]);
    for (const x of v.rows) await this.d.printDivert(order.orderId, x.target_id as string, await this.coverage((x.station as string | null) || null)).catch(() => 0);
  }

  /** Recent incidents, newest first, for the Devices screen. */
  async recent(limit = 30) {
    const r = await this.d.db.query("SELECT * FROM kds_incidents WHERE merchant_id=$1 ORDER BY opened_at DESC LIMIT $2", [this.d.merchantId, limit]);
    return r.rows.map((x) => ({
      id: String(x.id), deviceId: x.device_id as string, outletId: x.outlet_id as string | null, deviceName: x.device_name as string, silentSince: ms(x.silent_since), openedAt: ms(x.opened_at), waiting: Number(x.waiting), retries: Number(x.retries),
      status: x.status as string, resolvedAt: x.resolved_at ? ms(x.resolved_at) : null, resolvedBy: x.resolved_by as string | null, targetName: x.target_name as string | null, permanent: x.permanent as boolean | null,
    }));
  }

  /** When each kitchen screen had an order on screen. */
  async receipts(orderId: string): Promise<Array<{ at: number; deviceName: string; delayMs: number | null }>> {
    const r = await this.d.db.query(
      "SELECT r.received_at, r.delay_ms, d.name FROM kds_receipts r LEFT JOIN devices d ON d.id = r.device_id WHERE r.merchant_id=$1 AND r.order_id=$2 ORDER BY r.received_at",
      [this.d.merchantId, orderId],
    );
    return r.rows.map((x) => ({ at: ms(x.received_at), deviceName: (x.name as string | null) ?? "A kitchen screen", delayMs: x.delay_ms === null ? null : Number(x.delay_ms) }));
  }

  /** Leave an instruction for a device. */
  async command(deviceId: string, command: string, staff: { id: string; name: string }): Promise<boolean> {
    if (!COMMANDS.includes(command)) return false;
    const { db, merchantId } = this.d;
    const r = await db.query("UPDATE devices SET command=$3, command_at=now(), command_by=$4, command_seen_at=NULL WHERE merchant_id=$1 AND id=$2 AND active RETURNING name", [merchantId, deviceId, command, staff.name]);
    if (!r.rows[0]) return false;
    await audit(db, merchantId, staff.id, "device.command", { deviceId, name: r.rows[0].name, command });
    return true;
  }
}

type Needs = (p: Permission) => (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;

export function registerKds(app: FastifyInstance, d: { kds: Kds; needs: Needs; needsDevice: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>; outletAllowed: (req: FastifyRequest, outletId: string | null) => Promise<boolean>; deviceOutlet: (deviceId: string) => Promise<string | null | undefined> }) {
  const { kds, needs } = d;
  const who = (req: FastifyRequest) => ({ id: req.staff!.id, name: req.staff!.name });

  app.post<{ Body: { kds?: { station?: unknown; seen?: unknown; closed?: unknown } | null; done?: unknown } | undefined }>("/api/device/beat", { preHandler: d.needsDevice }, async (req) =>
    (req.device ? kds.beat(req.device, req.body ?? {}) : { command: null, covering: [] }));

  // What this till should be asking the cashier about: the silent kitchen screens of its own outlet.
  app.get("/api/kds/watch", { preHandler: needs("wallet.spend") }, async (req) => kds.watch(req.device?.outletId ?? null));

  app.post<{ Params: { id: string } }>("/api/kds/incidents/:id/retry", { preHandler: needs("wallet.spend") }, async (req, reply) => {
    const r = await kds.retry(req.params.id, who(req));
    return r ?? reply.code(404).send({ error: "not_found" });
  });

  app.post<{ Params: { id: string }; Body: { kind?: unknown; id?: unknown; permanent?: unknown } | undefined }>("/api/kds/incidents/:id/divert", { preHandler: needs("wallet.spend") }, async (req, reply) => {
    const r = await kds.divert(req.params.id, req.body ?? {}, who(req));
    return r.ok ? r : reply.code(r.error === "not_found" ? 404 : 409).send({ error: r.error });
  });

  app.post<{ Params: { deviceId: string } }>("/api/kds/diverts/:deviceId/stop", { preHandler: needs("wallet.spend") }, async (req, reply) =>
    ((await kds.stopDivert(req.params.deviceId, who(req))) ? { ok: true } : reply.code(404).send({ error: "not_found" })));

  // The Devices screen: every incident kept, and what is being sent elsewhere now.
  app.get("/api/kds/incidents", { preHandler: needs("device.manage") }, async (req) => {
    const all = await kds.recent();
    const incidents = [];
    for (const i of all) if (await d.outletAllowed(req, i.outletId)) incidents.push(i);
    return { incidents, diverts: await kds.diverts(null), silentSeconds: SILENT_SECONDS };
  });

  app.post<{ Params: { id: string }; Body: { command?: unknown } | undefined }>("/api/devices/:id/command", { preHandler: needs("device.manage") }, async (req, reply) => {
    const outlet = await d.deviceOutlet(req.params.id);
    if (outlet === undefined) return reply.code(404).send({ error: "not_found" });
    if (!(await d.outletAllowed(req, outlet))) return reply.code(403).send({ error: "outside_your_scope" });
    return (await kds.command(req.params.id, String(req.body?.command ?? ""), who(req))) ? { ok: true } : reply.code(400).send({ error: "unknown_device_or_command" });
  });
}
