import {
  encodeEpl, encodeEscPos, encodeEscPosRaster, encodeStarRaster, encodeZpl, kitchenCuts, kitchenTicket, planOrderPrints, receipt, splitComboLine, visibleToKitchen,
  type BusinessConfig, type Catalog, type CutMode, type Doc, type Label, type OrderLine, type OrderState, type PrintContext, type PrinterLanguage,
  lineFired,
} from "@pos/core";
import { createHash } from "node:crypto";
import type pg from "pg";
import type { Db } from "./db/pool.js";
import { canvasRenderer } from "./rasterFont.js";
import { connectionProblems, tidyConnection } from "./printerFinds.js";

export type DocType = "receipt" | "kitchen" | "label" | "test";
export type Role = "receipt" | "kitchen" | "label";

export interface Printer {
  id: string;
  name: string;
  outletId: string;
  language: PrinterLanguage;
  roles: Role[];
  categories: string[];
  widthChars: number;
  drawer: boolean;
  /** Draw tickets as pictures (any script, same on every printer) instead of the printer's own text. */
  raster: boolean;
  labelWidthMm: number | null;
  labelHeightMm: number | null;
  dpi: 203 | 300;
  /**
   * Where the printer is. `network` (the default): an address and port on the shop's network, and its hardware address when known
   * (the printer is then followed if the network gives it another address). `usb`: plugged into the hub, named by its maker and model
   * numbers ("04b8:0e15"). `bluetooth`: paired with the hub, named by its Bluetooth address. USB and Bluetooth have no port (0).
   */
  connection: { kind?: "network" | "usb" | "bluetooth"; host: string; port: number; mac?: string };
  agentDeviceId: string | null;
  active: boolean;
  /** How a kitchen printer cuts tickets: one per different item (default), one per single item, or one per category. */
  cutMode: CutMode;
  /** Print the queue number on this printer's tickets and receipts. */
  showQueue: boolean;
  /** The printer the cashier is offered first when this one cannot print. Nothing moves there by itself. */
  backupPrinterId: string | null;
  /** The printer answers status requests, so each ticket is confirmed by the printer itself. Off for an old printer that cannot. */
  handshake: boolean;
}

/** Kept for older callers: the tries made by itself before a person is asked. */
export const MAX_ATTEMPTS = 3;
/**
 * Delivery tries, by itself, before the cashier is asked. The delays are 5 s then 15 s, so a printer that only blinked is reached again
 * within about 30 seconds and nobody is interrupted. After that nothing more happens until a person decides.
 */
export const REROUTE_AFTER_ATTEMPTS = 3;
/** A hub that has not asked for tickets for this long, while one has been due that long, is not responding. */
export const HUB_QUIET_SECONDS = 30;
const HUB_QUIET = "the shop's hub is not responding, so nothing can print";
/** "Ignore for a short while" lasts this long unless the cashier says otherwise. */
export const IGNORE_MINUTES = 5;
export const LEASE_SECONDS = 60;
/** Wait before retrying a failed delivery: 5 s, 15 s, 45 s, 2 min. */
export const backoffSeconds = (attempt: number) => Math.min(120, 5 * 3 ** Math.max(0, attempt - 1));

const toPrinter = (r: Record<string, any>): Printer => ({
  id: r.id, name: r.name, outletId: r.outlet_id, language: r.language, roles: r.roles, categories: r.categories, widthChars: r.width_chars,
  drawer: r.drawer, raster: !!r.raster, labelWidthMm: r.label_width_mm, labelHeightMm: r.label_height_mm, dpi: r.dpi === 300 ? 300 : 203,
  connection: r.connection, agentDeviceId: r.agent_device_id, active: r.active,
  cutMode: r.cut_mode === "unit" || r.cut_mode === "category" ? r.cut_mode : "grouped",
  showQueue: r.show_queue === true,
  backupPrinterId: (r.backup_printer_id as string | null) ?? null,
  handshake: r.handshake !== false,
});

/** Receipt and kitchen printers speak ESC/POS; label printers speak ZPL or EPL. Checked before saving. */
export function validatePrinter(p: Partial<Printer>): string[] {
  const problems: string[] = [];
  if (!p.id || !/^[a-z0-9-]{1,40}$/.test(p.id)) problems.push("id must be lowercase letters, digits and dashes");
  if (!p.name?.trim()) problems.push("name is required");
  if (!p.language || !["escpos", "star", "zpl", "epl"].includes(p.language)) problems.push("language must be escpos, star, zpl or epl");
  if (!p.roles?.length || p.roles.some((r) => !["receipt", "kitchen", "label"].includes(r))) problems.push("roles must be receipt, kitchen and/or label");
  const text = p.roles?.some((r) => r === "receipt" || r === "kitchen");
  const lab = p.roles?.includes("label");
  if (text && p.language !== "escpos" && p.language !== "star") problems.push("receipt and kitchen printers must use escpos or star");
  if (lab && (p.language === "escpos" || p.language === "star")) problems.push("label printers must use zpl or epl");
  if (text && lab) problems.push("a printer is either for paper tickets or for labels, not both");
  if (lab && !(p.labelWidthMm && p.labelHeightMm)) problems.push("label printers need a label width and height in mm");
  problems.push(...connectionProblems(p.connection));
  if ((p.connection?.kind === "usb" || p.connection?.kind === "bluetooth") && !p.agentDeviceId) problems.push("a USB or Bluetooth printer belongs to one hub: say which hub it is plugged into or paired with");
  if (p.widthChars !== undefined && ![32, 42, 48].includes(p.widthChars)) problems.push("widthChars must be 32, 42 or 48");
  if (p.cutMode !== undefined && !["grouped", "unit", "category"].includes(p.cutMode)) problems.push("cutMode must be grouped, unit or category");
  return problems;
}

export interface Job {
  id: string;
  printerId: string;
  docType: DocType;
  orderId: string | null;
  attempts: number;
  payload: Buffer;
  status: string;
  lastError: string | null;
}

interface EnqueueCtx {
  catalog: Catalog;
  config: BusinessConfig;
  print: PrintContext;
  /** The outlet that took the order: only its printers are used. Left out, every active printer is (a single-outlet server). */
  outletId?: string;
  /** Print the items' modifiers on the receipt (off unless someone asks for it). */
  printModifiers?: boolean;
}

/** Printable dots across: 58 mm paper is 384 at 203 dpi, 80 mm is 576. */
export const rasterWidthPx = (widthChars: number) => (widthChars <= 32 ? 384 : 576);
const enc = (p: Printer, doc: Doc): Buffer =>
  // A Star-compatible printer always gets a picture: it does not speak ESC/POS text.
  Buffer.from(p.language === "star" ? encodeStarRaster(doc, { widthPx: rasterWidthPx(p.widthChars), render: canvasRenderer, drawer: p.drawer }) : p.raster ? encodeEscPosRaster(doc, { widthPx: rasterWidthPx(p.widthChars), render: canvasRenderer, drawer: p.drawer }) : encodeEscPos(doc, { widthChars: p.widthChars, drawer: p.drawer }));
const encLabel = (p: Printer, l: Label): Buffer =>
  Buffer.from(p.language === "zpl" ? encodeZpl(l, { dpi: p.dpi }) : encodeEpl(l, { dpi: p.dpi }), "ascii");

/**
 * The print queue for one merchant. Jobs are written once (deduplicated by key) and then moved
 * through leased → done/failed by a delivery agent. Nothing is lost if the printer is off: the job
 * stays queued and is retried with growing delays until it succeeds or runs out of attempts.
 */
/** After a job is delivered, how long the printer is left alone: this plus one second per 8000 bytes sent, at most the cap. */
const MIN_SETTLE_SECONDS = 1;
const MAX_SETTLE_SECONDS = 12;
const BYTES_PER_SETTLE_SECOND = 8000;

const CLAIM_SPACED = `UPDATE print_jobs j SET status='leased', leased_until = now() + make_interval(secs => $4), attempts = j.attempts + 1, updated_at = now()
       WHERE j.status='queued' AND j.id IN (
         SELECT id FROM (
           -- One job per printer at a time, and only once the previous one has had time to print. A printer is
           -- still working through a big picture-style ticket after the bytes are sent; a second connection
           -- arriving then mixes the two tickets into one page of garbage.
           SELECT DISTINCT ON (j2.printer_id) j2.id, j2.created_at FROM print_jobs j2 JOIN printers p ON p.merchant_id=j2.merchant_id AND p.id=j2.printer_id
           WHERE j2.merchant_id=$1 AND p.active AND (p.agent_device_id IS NULL OR p.agent_device_id=$2)
             AND j2.status='queued' AND j2.next_attempt_at <= now()
             AND NOT EXISTS (
               SELECT 1 FROM print_jobs b WHERE b.merchant_id=j2.merchant_id AND b.printer_id=j2.printer_id
                 AND ((b.status='leased' AND b.leased_until > now())
                   OR (b.status='done' AND b.updated_at > now() - make_interval(secs => LEAST(${MAX_SETTLE_SECONDS}, ${MIN_SETTLE_SECONDS} + octet_length(b.payload) / ${BYTES_PER_SETTLE_SECOND}.0))))
             )
           ORDER BY j2.printer_id, j2.created_at) one
         ORDER BY created_at LIMIT $3)
       RETURNING j.*`;
const CLAIM_ALL = `UPDATE print_jobs j SET status='leased', leased_until = now() + make_interval(secs => $4), attempts = j.attempts + 1, updated_at = now()
       WHERE j.id IN (
         SELECT j2.id FROM print_jobs j2 JOIN printers p ON p.merchant_id=j2.merchant_id AND p.id=j2.printer_id
         WHERE j2.merchant_id=$1 AND p.active AND (p.agent_device_id IS NULL OR p.agent_device_id=$2)
           AND j2.status='queued' AND j2.next_attempt_at <= now()
         ORDER BY j2.created_at LIMIT $3 FOR UPDATE OF j2 SKIP LOCKED)
       RETURNING j.*`;

export class PrintStore {
  constructor(
    private readonly db: Db,
    private readonly merchantId: string,
    /** Hand a printer one job at a time, leaving it time to print. Off only in tests, which deliver everything in one go. */
    private readonly spaced = process.env.PRINT_PACING !== "off",
  ) {}

  // ---- printers ---------------------------------------------------------------------------

  async listPrinters(): Promise<Printer[]> {
    const r = await this.db.query("SELECT * FROM printers WHERE merchant_id=$1 ORDER BY name", [this.merchantId]);
    return r.rows.map(toPrinter);
  }

  async savePrinter(p: Printer): Promise<void> {
    await this.db.query(
      `INSERT INTO printers (merchant_id,id,name,outlet_id,language,roles,categories,width_chars,drawer,raster,label_width_mm,label_height_mm,dpi,connection,agent_device_id,active,cut_mode,show_queue,backup_printer_id,handshake)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)
       ON CONFLICT (merchant_id,id) DO UPDATE SET name=EXCLUDED.name, outlet_id=EXCLUDED.outlet_id, language=EXCLUDED.language, roles=EXCLUDED.roles,
         categories=EXCLUDED.categories, width_chars=EXCLUDED.width_chars, drawer=EXCLUDED.drawer, raster=EXCLUDED.raster, label_width_mm=EXCLUDED.label_width_mm,
         label_height_mm=EXCLUDED.label_height_mm, dpi=EXCLUDED.dpi, connection=EXCLUDED.connection, agent_device_id=EXCLUDED.agent_device_id, active=EXCLUDED.active, cut_mode=EXCLUDED.cut_mode, show_queue=EXCLUDED.show_queue, backup_printer_id=EXCLUDED.backup_printer_id, handshake=EXCLUDED.handshake`,
      [this.merchantId, p.id, p.name, p.outletId, p.language, p.roles, p.categories, p.widthChars, p.drawer, !!p.raster, p.labelWidthMm, p.labelHeightMm, p.dpi, JSON.stringify(tidyConnection(p.connection)), p.agentDeviceId, p.active, p.cutMode ?? "grouped", p.showQueue === true, p.backupPrinterId ?? null, p.handshake !== false],
    );
  }

  // ---- creating jobs ----------------------------------------------------------------------

  /** Insert a job unless one with this key already exists. Returns whether it was new. */
  private async insertJob(q: Pick<pg.Pool, "query">, p: Printer, docType: DocType, orderId: string | null, key: string, payload: Buffer, title: string | null = null): Promise<boolean> {
    const r = await q.query(
      `INSERT INTO print_jobs (merchant_id,outlet_id,printer_id,doc_type,order_id,dedupe_key,payload,title)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (merchant_id, dedupe_key) DO NOTHING RETURNING 1`,
      [this.merchantId, p.outletId, p.id, docType, orderId, key, payload, title],
    );
    return (r.rowCount ?? 0) > 0;
  }

  /**
   * Work out what this order needs printed that has not been printed yet, and queue it. Safe to call
   * after every change to the order: receipts go out once, kitchen tickets and labels carry only lines
   * that have not been sent before (so adding to an open tab prints just the additions).
   */
  async enqueueForOrder(order: OrderState, ctx: EnqueueCtx): Promise<number> {
    // An order prints at the outlet that took it, never at another outlet's printers.
    const printers = (await this.listPrinters()).filter((p) => p.active && (!ctx.outletId || p.outletId === ctx.outletId));
    if (!printers.length || !order.lines.length) return 0;
    const category = new Map(ctx.catalog.products.map((p) => [p.id, p.category]));
    const client = await this.db.connect();
    let made = 0;
    try {
      await client.query("BEGIN");
      // One order at a time, so two events for it arriving together cannot print its lines twice.
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`print/${this.merchantId}/${order.orderId}`]);
      const sentRows = (await client.query("SELECT line_id, doc_type FROM printed_lines WHERE merchant_id=$1 AND order_id=$2 AND doc_type IN ('kitchen','label')", [this.merchantId, order.orderId])).rows;
      const sentOf = (t: string) => new Set(sentRows.filter((r) => r.doc_type === t).map((r) => r.line_id as string));
      // What to print is decided by the shared planner (packages/core print/plan.ts), the same one a till uses when it prints by itself offline.
      const plan = planOrderPrints(order, printers, {
        config: ctx.config, print: ctx.print, categoryOf: (id) => category.get(id) ?? "", printModifiers: ctx.printModifiers,
        sent: { kitchen: sentOf("kitchen"), label: sentOf("label") }, hash: shortHash,
      });
      const byId = new Map(printers.map((p) => [p.id, p]));
      for (const j of plan.jobs) {
        const p = byId.get(j.printerId)!;
        const payload = j.labels ? Buffer.concat(j.labels.map((l) => encLabel(p, l))) : enc(p, j.doc!);
        if (await this.insertJob(client, p, j.docType, order.orderId, j.key, payload, title(order))) made++;
      }
      for (const m of plan.marks) await client.query("INSERT INTO printed_lines (merchant_id,order_id,line_id,doc_type) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING", [this.merchantId, order.orderId, m.lineId, m.docType]);
      await client.query("COMMIT");
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      client.release();
    }
    return made;
  }

  /**
   * A till printed these itself, through the shop's hub, while the server could not be reached. They are remembered as printed before the
   * order's events are taken in, so nothing here is printed a second time. A receipt is kept as a finished job, so the order shows as printed.
   */
  async notePrintedLocally(marks: ReadonlyArray<{ orderId: string; docType: string; lineId?: string; printerId?: string }>): Promise<number> {
    const printers = new Map((await this.listPrinters()).map((p) => [p.id, p]));
    let n = 0;
    for (const m of marks.slice(0, 2000)) {
      if (typeof m?.orderId !== "string" || !m.orderId) continue;
      if ((m.docType === "kitchen" || m.docType === "label") && typeof m.lineId === "string" && m.lineId) {
        n += (await this.db.query("INSERT INTO printed_lines (merchant_id,order_id,line_id,doc_type) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING", [this.merchantId, m.orderId, m.lineId.slice(0, 120), m.docType])).rowCount ?? 0;
      } else if (m.docType === "receipt" && typeof m.printerId === "string" && printers.has(m.printerId)) {
        const p = printers.get(m.printerId)!;
        n += (await this.db.query(
          `INSERT INTO print_jobs (merchant_id,outlet_id,printer_id,doc_type,order_id,dedupe_key,payload,title,status)
           VALUES ($1,$2,$3,'receipt',$4,$5,$6,'Printed at the till (no internet)','done') ON CONFLICT (merchant_id, dedupe_key) DO NOTHING`,
          [this.merchantId, p.outletId, p.id, m.orderId, `receipt:${m.orderId}:${p.id}`, Buffer.alloc(0)],
        )).rowCount ?? 0;
      }
    }
    return n;
  }

  /** Queue a ready-made document on every active receipt printer at an outlet (a tab payment's receipt). One job per printer per key, so it prints once. */
  async enqueueDoc(outletId: string, doc: Doc, key: string, title: string): Promise<number> {
    let made = 0;
    for (const p of (await this.listPrinters()).filter((x) => x.active && x.outletId === outletId && x.roles.includes("receipt"))) {
      if (await this.insertJob(this.db, p, "receipt", null, `${key}:${p.id}`, enc(p, doc), title)) made++;
    }
    return made;
  }

  /** Print something again on request. Always a new job, never blocked by the original. */
  async reprint(order: OrderState, docType: "receipt" | "kitchen", ctx: EnqueueCtx, printerId?: string): Promise<number> {
    const printers = (await this.listPrinters()).filter((p) => p.active && p.roles.includes(docType) && (!printerId || p.id === printerId));
    let made = 0;
    const category = new Map(ctx.catalog.products.map((x) => [x.id, x.category]));
    for (const p of printers) {
      const docs = docType === "receipt"
        ? [receipt(order, ctx.config, ctx.print, { showQueue: p.showQueue, printModifiers: ctx.printModifiers })]
        : kitchenCuts(order.lines.flatMap(splitComboLine), p.cutMode, (id) => category.get(id) ?? "").map((c) => kitchenTicket(order, ctx.print, { lines: c.lines, showQueue: p.showQueue }));
      for (const [n, doc] of docs.entries()) {
        if (await this.insertJob(this.db, p, docType, order.orderId, `reprint:${docType}:${order.orderId}:${p.id}:${Date.now()}:${n}:${Math.random()}`, enc(p, doc), title(order) + " (reprint)")) made++;
      }
    }
    return made;
  }

  /**
   * A kitchen screen has gone silent and a person chose this printer to take its orders. Prints what the kitchen still has to make for
   * this order and has not had from this divert before, so it is safe to call after every change to the order. `covers` says which
   * lines the silent screen showed (its station's); lines this printer prints anyway as a kitchen printer are left out.
   */
  async divertKitchen(order: OrderState, printerId: string, ctx: EnqueueCtx, covers: (category: string) => boolean): Promise<number> {
    const p = (await this.listPrinters()).find((x) => x.id === printerId && x.active);
    if (!p || !visibleToKitchen(order, ctx.config) || order.stage === "completed" || order.stage === "cancelled") return 0;
    const category = new Map(ctx.catalog.products.map((x) => [x.id, x.category]));
    const mark = `divert:${p.id}`;
    const client = await this.db.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`print/${this.merchantId}/${order.orderId}`]);
      const sent = new Set((await client.query("SELECT line_id FROM printed_lines WHERE merchant_id=$1 AND order_id=$2 AND doc_type=$3", [this.merchantId, order.orderId, mark])).rows.map((r) => r.line_id as string));
      const printsAnyway = (c: string) => p.roles.includes("kitchen") && (!p.categories.length || p.categories.includes(c));
      const fresh = order.lines.filter((l) => l.qty > 0 && !l.readyAt && !sent.has(l.lineId) && lineFired(order, l)).flatMap(splitComboLine)
        .filter((l) => { const c = category.get(l.productId) ?? ""; return covers(c) && !printsAnyway(c); });
      let made = 0;
      if (fresh.length) {
        const key = `${mark}:${order.orderId}:${createHash("sha1").update(fresh.map((l) => l.lineId).sort().join(",")).digest("hex").slice(0, 12)}`;
        if (await this.insertJob(client, p, "kitchen", order.orderId, key, enc(p, kitchenTicket(order, ctx.print, { lines: fresh, addOn: sent.size > 0, showQueue: p.showQueue })), title(order))) made++;
        for (const l of fresh) await client.query("INSERT INTO printed_lines (merchant_id,order_id,line_id,doc_type) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING", [this.merchantId, order.orderId, l.lineId.split("#")[0], mark]);
      }
      await client.query("COMMIT");
      return made;
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  }

  /** Open the till with no sale: only the kick command, no paper. Goes to every active receipt printer that has the drawer ticked. */
  async openDrawer(): Promise<number> {
    const printers = (await this.listPrinters()).filter((p) => p.active && p.drawer && p.roles.includes("receipt"));
    let made = 0;
    for (const p of printers) {
      if (await this.insertJob(this.db, p, "test", null, `drawer:${p.id}:${Date.now()}:${Math.random()}`, enc(p, { blocks: [{ t: "drawer" }] }), "Open drawer")) made++;
    }
    return made;
  }

  /** A short page to prove a printer is reachable and set up. */
  async testPage(printerId: string, now: number): Promise<boolean> {
    const p = (await this.listPrinters()).find((x) => x.id === printerId);
    if (!p) return false;
    const stamp = new Date(now).toISOString();
    const payload =
      p.roles.includes("label")
        ? encLabel(p, { widthMm: p.labelWidthMm ?? 50, heightMm: p.labelHeightMm ?? 30, copies: 1, fields: [{ t: "text", xMm: 3, yMm: 3, text: "TEST", heightMm: 8 }, { t: "text", xMm: 3, yMm: 14, text: p.name.slice(0, 26), heightMm: 4 }] })
        : enc(p, { blocks: [{ t: "text", text: "PRINTER TEST", align: "center", bold: true, size: 2 }, { t: "text", text: p.name, align: "center" }, { t: "text", text: stamp, align: "center" }, { t: "feed", n: 3 }, { t: "cut" }] });
    return this.insertJob(this.db, p, "test", null, `test:${p.id}:${now}:${Math.random()}`, payload, "Test page");
  }

  // ---- delivering jobs --------------------------------------------------------------------

  /**
   * Hand a delivery agent the next jobs for its printers, leasing each for a minute. A job whose lease
   * ran out (the agent died mid-print) may or may not have printed, so it is parked as "unconfirmed" for a
   * person to reprint on purpose. It is never handed out again on its own.
   */
  async claim(agentDeviceId: string, limit = 10): Promise<Array<Job & { printer: Printer }>> {
    const lost = await this.db.query(
      `UPDATE print_jobs SET status='unconfirmed', leased_until=NULL, last_error='print unconfirmed: the agent stopped responding, check the printer', updated_at=now()
       WHERE merchant_id=$1 AND status='leased' AND leased_until < now() RETURNING id`,
      [this.merchantId],
    );
    for (const x of lost.rows) await this.needDecision(x.id as string, "the hub stopped responding while it was printing");
    const r = await this.db.query(this.spaced ? CLAIM_SPACED : CLAIM_ALL, [this.merchantId, agentDeviceId, limit, LEASE_SECONDS]);
    const printers = new Map((await this.listPrinters()).map((p) => [p.id, p]));
    return r.rows
      .sort((a, b) => +new Date(a.created_at) - +new Date(b.created_at))
      .map((row) => ({ ...toJob(row), printer: printers.get(row.printer_id)! }));
  }

  /**
   * The agent delivered the job. `acknowledged` is the handshake: true when the printer itself confirmed the ticket, false when it
   * took the bytes but never confirmed (the ticket is then "unconfirmed" and the cashier is asked). A hub from before handshakes
   * says neither, and its word is taken as before.
   */
  async markDone(jobId: string, acknowledged?: boolean): Promise<boolean> {
    if (acknowledged === false) {
      const u = await this.db.query(
        "UPDATE print_jobs SET status='unconfirmed', leased_until=NULL, last_error=$3, updated_at=now() WHERE merchant_id=$1 AND id=$2 AND status='leased' RETURNING id",
        [this.merchantId, jobId, "print unconfirmed: the printer took the ticket but did not confirm it printed"],
      );
      if (u.rows[0]) await this.needDecision(jobId, "the printer took the ticket but did not confirm it printed");
      return (u.rowCount ?? 0) > 0;
    }
    const r = await this.db.query(
      "UPDATE print_jobs SET status='done', leased_until=NULL, last_error=NULL, updated_at=now(), acknowledged_at = CASE WHEN $3 THEN now() ELSE acknowledged_at END WHERE merchant_id=$1 AND id=$2 AND status='leased'",
      [this.merchantId, jobId, acknowledged === true],
    );
    if ((r.rowCount ?? 0) > 0) await this.db.query("UPDATE print_alerts SET resolved_at=now(), resolution='printed' WHERE merchant_id=$1 AND job_id=$2 AND resolved_at IS NULL", [this.merchantId, jobId]);
    return (r.rowCount ?? 0) > 0;
  }

  /** Which order and kind of ticket a job is for. */
  async jobInfo(jobId: string): Promise<{ orderId: string | null; docType: string; printerId: string | null } | null> {
    const r = await this.db.query("SELECT order_id, doc_type, printer_id FROM print_jobs WHERE merchant_id=$1 AND id=$2", [this.merchantId, jobId]);
    return r.rows[0] ? { orderId: (r.rows[0].order_id as string | null) ?? null, docType: r.rows[0].doc_type as string, printerId: (r.rows[0].printer_id as string | null) ?? null } : null;
  }

  /** True when an order has kitchen tickets and every one of them has been delivered: none waiting, retrying, failed or unconfirmed. */
  async kitchenFullyPrinted(orderId: string): Promise<boolean> {
    const r = await this.db.query(
      "SELECT count(*) FILTER (WHERE status='done')::int AS done, count(*) FILTER (WHERE status NOT IN ('done','rerouted','dismissed'))::int AS open FROM print_jobs WHERE merchant_id=$1 AND order_id=$2 AND doc_type='kitchen'",
      [this.merchantId, orderId],
    );
    return r.rows[0].done > 0 && r.rows[0].open === 0;
  }

  /**
   * The agent could not deliver. A printer that could not be reached is tried again by itself a few times within about 30 seconds;
   * after that the ticket stops and the cashier is asked what to do. Nothing is sent to another printer by itself (TengSern, 1 Dec
   * 2026: that changes how the shop works, so a person decides). `ambiguous` means the connection was made and then broke, so the
   * printer may already have the ticket: it is never tried again by itself, and the cashier is asked at once. `needsPerson` is a fault
   * only a person can clear (no paper, cover open): the cashier is asked at once too.
   */
  async markFailed(jobId: string, error: string, ambiguous = false, needsPerson = false): Promise<"retry" | "failed" | "unconfirmed" | "unknown"> {
    if (ambiguous) {
      const u = await this.db.query(
        "UPDATE print_jobs SET status='unconfirmed', leased_until=NULL, last_error=$3, updated_at=now() WHERE merchant_id=$1 AND id=$2 AND status='leased' RETURNING id",
        [this.merchantId, jobId, `print unconfirmed: ${error}`.slice(0, 300)],
      );
      if (u.rows[0]) await this.needDecision(jobId, error);
      return u.rows[0] ? "unconfirmed" : "unknown";
    }
    const r = await this.db.query(
      `UPDATE print_jobs SET
         status = CASE WHEN attempts >= $3 OR $5 THEN 'failed' ELSE 'queued' END,
         next_attempt_at = now() + make_interval(secs => LEAST(120, 5 * power(3, GREATEST(0, attempts - 1)))),
         leased_until = NULL, last_error = $4, updated_at = now()
       WHERE merchant_id=$1 AND id=$2 AND status='leased' RETURNING status, attempts`,
      [this.merchantId, jobId, REROUTE_AFTER_ATTEMPTS, error.slice(0, 300), needsPerson],
    );
    if (!r.rows[0]) return "unknown";
    const status = r.rows[0].status as string;
    if (status === "failed") await this.needDecision(jobId, error);
    return status === "failed" ? "failed" : "retry";
  }

  /** Called with a text to tell staff (Telegram and so on). Set by the app; left empty in tests that do not need it. */
  onAlert?: (text: string, alert: { kind: string; outletId: string; printerName: string; backupName?: string }) => Promise<void> | void;

  /**
   * A ticket has stopped and a person must decide. One open alert per ticket: it interrupts the cashier, stays in the till's inbox
   * until it is cleared, and managers are told. A ticket that fails again after a retry brings its alert back to the front.
   */
  private async needDecision(jobId: string, raw: string): Promise<void> {
    const error = plainFault(raw);
    const row = (await this.db.query("SELECT printer_id, outlet_id, doc_type, title, status FROM print_jobs WHERE merchant_id=$1 AND id=$2", [this.merchantId, jobId])).rows[0];
    if (!row) return;
    const p = (await this.listPrinters()).find((x) => x.id === row.printer_id);
    const what = row.doc_type === "kitchen" ? `Kitchen ticket${row.title ? ` ${row.title}` : ""}` : row.doc_type === "receipt" ? `Receipt${row.title ? ` ${row.title}` : ""}` : row.doc_type === "label" ? `Label${row.title ? ` ${row.title}` : ""}` : (row.title as string | null) ?? "Test page";
    // "Did not print" is only said when nothing reached the printer; a ticket that was sent and not confirmed may be lying there.
    const detail = row.status === "unconfirmed" ? `${what} was sent to ${p?.name ?? "a printer"} but is not confirmed: ${error.slice(0, 120)}.`
      : row.status === "queued" ? `${what} is waiting to print on ${p?.name ?? "a printer"}: ${error.slice(0, 120)}.`
      : `${what} did not print on ${p?.name ?? "a printer"}: ${error.slice(0, 120)}.`;
    const ins = await this.db.query(
      `INSERT INTO print_alerts (merchant_id, outlet_id, kind, printer_id, backup_id, job_id, detail) VALUES ($1,$2,'needs_decision',$3,$4,$5,$6)
       ON CONFLICT (merchant_id, job_id) WHERE resolved_at IS NULL AND kind = 'needs_decision' DO UPDATE SET detail=EXCLUDED.detail, snooze_until=NULL RETURNING (xmax = 0) AS fresh`,
      [this.merchantId, row.outlet_id, row.printer_id, p?.backupPrinterId ?? null, jobId, detail],
    );
    if (ins.rows[0]?.fresh) { try { await this.onAlert?.(`${detail} The till is asking the cashier what to do.`, { kind: "needs_decision", outletId: row.outlet_id, printerName: p?.name ?? "" }); } catch { /* still in the inbox */ } }
  }

  /**
   * Tickets that wait because nothing is collecting them: the shop's hub (the device that takes tickets to the printers) has not asked
   * for work for half a minute while a ticket has been due that long. Such a ticket never fails by itself, so without this it would
   * wait in silence. One alert per outlet, for its oldest waiting ticket; it closes itself when the hub is back and the ticket prints.
   */
  async sweepStalled(): Promise<number> {
    const r = await this.db.query(
      `SELECT DISTINCT ON (j.outlet_id) j.id FROM print_jobs j
        WHERE j.merchant_id=$1 AND j.status='queued' AND j.next_attempt_at < now() - make_interval(secs => $2) AND j.created_at > now() - interval '12 hours'
          AND NOT EXISTS (SELECT 1 FROM devices d WHERE d.merchant_id=j.merchant_id AND d.outlet_id=j.outlet_id AND d.active AND d.last_print_poll_at > now() - make_interval(secs => $2))
          AND NOT EXISTS (SELECT 1 FROM print_alerts a WHERE a.merchant_id=j.merchant_id AND a.outlet_id=j.outlet_id AND a.kind='needs_decision' AND a.resolved_at IS NULL AND a.detail LIKE $3)
        ORDER BY j.outlet_id, j.created_at`,
      [this.merchantId, HUB_QUIET_SECONDS, `%${HUB_QUIET}%`],
    );
    for (const x of r.rows) await this.needDecision(x.id as string, HUB_QUIET);
    return r.rows.length;
  }

  /** The hub of an outlet, for the line on the till: its name and when it last asked for tickets. Null when the outlet has never had one. */
  async hubStatus(outletId: string | null): Promise<{ name: string; lastSeenAt: number; ok: boolean } | null> {
    const r = await this.db.query(
      "SELECT name, last_print_poll_at, last_print_poll_at > now() - make_interval(secs => $3) AS ok FROM devices WHERE merchant_id=$1 AND active AND last_print_poll_at IS NOT NULL AND ($2::text IS NULL OR outlet_id=$2) ORDER BY last_print_poll_at DESC LIMIT 1",
      [this.merchantId, outletId, HUB_QUIET_SECONDS],
    );
    return r.rows[0] ? { name: r.rows[0].name as string, lastSeenAt: new Date(r.rows[0].last_print_poll_at).getTime(), ok: r.rows[0].ok === true } : null;
  }

  /**
   * An order's tickets as a timeline: when each was sent to its printer, and what became of it (confirmed by the printer, printed,
   * not printed, sent elsewhere, cleared by a person, printed by the till with no internet).
   */
  async trailForOrder(orderId: string): Promise<Array<{ at: number; text: string; who: string }>> {
    const names = new Map((await this.listPrinters()).map((p) => [p.id, p.name]));
    const jobs = (await this.db.query(
      "SELECT id, printer_id, doc_type, status, attempts, last_error, rerouted_to, title, created_at, updated_at, acknowledged_at, octet_length(payload) AS size FROM print_jobs WHERE merchant_id=$1 AND order_id=$2 ORDER BY created_at",
      [this.merchantId, orderId],
    )).rows;
    const closed = new Map((await this.db.query("SELECT job_id, resolved_by, resolution FROM print_alerts WHERE merchant_id=$1 AND kind='needs_decision' AND resolved_at IS NOT NULL AND job_id = ANY($2::uuid[])", [this.merchantId, jobs.map((j) => j.id)])).rows.map((a) => [a.job_id as string, a]));
    const out: Array<{ at: number; text: string; who: string }> = [];
    for (const j of jobs) {
      const what = j.doc_type === "kitchen" ? "Kitchen ticket" : j.doc_type === "receipt" ? "Receipt" : j.doc_type === "label" ? "Label" : "Page";
      const printer = names.get(j.printer_id as string) ?? "a printer";
      const t0 = new Date(j.created_at).getTime(); const t1 = new Date(j.updated_at).getTime();
      if (Number(j.size) === 0 && j.status === "done") { out.push({ at: t0, text: `${what} printed by the till through the hub (no internet)`, who: printer }); continue; }
      out.push({ at: t0, text: `${what} sent to the printer${String(j.title ?? "").includes("(reprint)") ? " again (reprint)" : ""}`, who: printer });
      const tries = Number(j.attempts) > 1 ? ` after ${j.attempts} tries` : "";
      const by = closed.get(j.id as string);
      if (j.status === "done") out.push({ at: j.acknowledged_at ? new Date(j.acknowledged_at).getTime() : t1, text: j.acknowledged_at ? `${what} printed: confirmed by the printer${tries}` : `${what} delivered to the printer${tries} (this printer does not confirm)`, who: printer });
      else if (j.status === "failed") out.push({ at: t1, text: `${what} not printed${tries}: ${plainFault(String(j.last_error ?? ""))}. Waiting for the cashier`, who: printer });
      else if (j.status === "unconfirmed") out.push({ at: t1, text: `${what} sent but not confirmed by the printer. Waiting for the cashier`, who: printer });
      else if (j.status === "rerouted") out.push({ at: t1, text: `${what} sent to ${names.get(j.rerouted_to as string) ?? "another printer"} instead`, who: (by?.resolved_by as string | null) ?? printer });
      else if (j.status === "dismissed") out.push({ at: t1, text: `${what} cleared without printing again`, who: (by?.resolved_by as string | null) ?? printer });
    }
    return out;
  }

  /**
   * The till's alert inbox: every ticket waiting for a person's decision at an outlet (null = all), oldest first, with the printers it
   * could go to instead (same paper width and mode, since the same ticket is sent; the printer's named backup first).
   */
  async inbox(outletId: string | null): Promise<Array<{ id: string; jobId: string; detail: string; docType: string; title: string | null; printerId: string; printerName: string; state: string; error: string; createdAt: number; snoozeUntil: number | null; destinations: Array<{ id: string; name: string; backup: boolean }> }>> {
    await this.sweepStalled().catch(() => 0);
    const r = await this.db.query(
      `SELECT a.id, a.job_id, a.detail, a.created_at, a.snooze_until, a.printer_id, j.doc_type, j.title, j.status, j.last_error
         FROM print_alerts a JOIN print_jobs j ON j.merchant_id=a.merchant_id AND j.id=a.job_id
        WHERE a.merchant_id=$1 AND a.kind='needs_decision' AND a.resolved_at IS NULL AND ($2::text IS NULL OR a.outlet_id=$2) ORDER BY a.created_at`,
      [this.merchantId, outletId],
    );
    const printers = await this.listPrinters();
    return r.rows.map((x) => {
      const from = printers.find((p) => p.id === x.printer_id);
      const others = from ? printers.filter((p) => p.active && p.id !== from.id && p.outletId === from.outletId && p.language === from.language && p.widthChars === from.widthChars && p.raster === from.raster) : [];
      return {
        id: x.id as string, jobId: x.job_id as string, detail: x.detail as string, docType: x.doc_type as string, title: (x.title as string | null) ?? null, printerId: x.printer_id as string, printerName: from?.name ?? "A printer",
        state: x.status as string, error: String(x.last_error ?? ""), createdAt: new Date(x.created_at).getTime(), snoozeUntil: x.snooze_until ? new Date(x.snooze_until).getTime() : null,
        destinations: others.map((p) => ({ id: p.id, name: p.name, backup: p.id === from?.backupPrinterId })).sort((a, b) => Number(b.backup) - Number(a.backup) || a.name.localeCompare(b.name)),
      };
    });
  }

  /**
   * What the cashier decided for a ticket in the inbox.
   *  retry  : print it again on the same printer. The alert waits (not interrupting for a minute) and closes itself when the printer confirms.
   *  ignore : do not interrupt again for a few minutes. The alert stays in the inbox.
   *  send   : print the same ticket on another printer, chosen by the cashier. The original is closed, so it is never printed twice.
   *  clear  : nothing more is needed (the cashier looked, or dealt with it by hand). The ticket is closed.
   * Returns what the alert was about, for the audit log; null when there is no such open alert (or no such printer).
   */
  async decide(alertId: string, action: "retry" | "ignore" | "send" | "clear", by: string, opts: { printerId?: string; minutes?: number } = {}): Promise<{ jobId: string; detail: string; printerName: string; toName?: string; minutes?: number } | null> {
    const a = (await this.db.query("SELECT a.id, a.job_id, a.detail, a.printer_id, a.outlet_id FROM print_alerts a WHERE a.merchant_id=$1 AND a.id=$2 AND a.kind='needs_decision' AND a.resolved_at IS NULL", [this.merchantId, alertId])).rows[0];
    if (!a) return null;
    const printers = await this.listPrinters();
    const out = { jobId: a.job_id as string, detail: a.detail as string, printerName: printers.find((p) => p.id === a.printer_id)?.name ?? "" };
    const close = (resolution: string) => this.db.query("UPDATE print_alerts SET resolved_at=now(), resolved_by=$3, resolution=$4 WHERE merchant_id=$1 AND id=$2", [this.merchantId, alertId, by, resolution]);
    if (action === "retry") {
      await this.retryFailed(a.job_id as string);
      await this.db.query("UPDATE print_alerts SET snooze_until = now() + interval '60 seconds' WHERE merchant_id=$1 AND id=$2", [this.merchantId, alertId]);
      return out;
    }
    if (action === "ignore") {
      const minutes = Math.max(1, Math.min(30, Math.round(Number(opts.minutes) || IGNORE_MINUTES)));
      await this.db.query("UPDATE print_alerts SET snooze_until = now() + make_interval(mins => $3) WHERE merchant_id=$1 AND id=$2", [this.merchantId, alertId, minutes]);
      return { ...out, minutes };
    }
    if (action === "send") {
      const to = (await this.inbox(null)).find((x) => x.id === alertId)?.destinations.find((d) => d.id === opts.printerId);
      const target = to ? printers.find((p) => p.id === to.id) : undefined;
      const row = (await this.db.query("SELECT * FROM print_jobs WHERE merchant_id=$1 AND id=$2 AND status IN ('failed','unconfirmed','queued')", [this.merchantId, a.job_id])).rows[0];
      if (!target || !row) return null;
      const moved = await this.insertJob(this.db, target, row.doc_type as DocType, row.order_id, `sent:${a.job_id}:${target.id}`, row.payload as Buffer, `${row.title ?? ""}`.trim() || null);
      if (!moved) return null;
      await this.db.query("UPDATE print_jobs SET status='rerouted', rerouted_to=$3, leased_until=NULL, updated_at=now() WHERE merchant_id=$1 AND id=$2", [this.merchantId, a.job_id, target.id]);
      await close(`sent to ${target.name}`);
      return { ...out, toName: target.name };
    }
    await this.db.query("UPDATE print_jobs SET status='dismissed', leased_until=NULL, updated_at=now() WHERE merchant_id=$1 AND id=$2 AND status IN ('failed','unconfirmed','queued')", [this.merchantId, a.job_id]);
    await close("cleared");
    return out;
  }

  /** Open alerts, newest first. */
  async listAlerts(limit = 50): Promise<Array<{ id: string; kind: string; printerId: string; backupId: string | null; outletId: string; detail: string; createdAt: Date }>> {
    const r = await this.db.query("SELECT id, kind, printer_id, backup_id, outlet_id, detail, created_at FROM print_alerts WHERE merchant_id=$1 AND resolved_at IS NULL ORDER BY created_at DESC LIMIT $2", [this.merchantId, Math.max(1, Math.min(limit, 200))]);
    return r.rows.map((x) => ({ id: x.id, kind: x.kind, printerId: x.printer_id, backupId: x.backup_id, outletId: x.outlet_id, detail: x.detail, createdAt: x.created_at }));
  }

  async resolveAlert(id: string): Promise<boolean> {
    return ((await this.db.query("UPDATE print_alerts SET resolved_at=now() WHERE merchant_id=$1 AND id=$2 AND resolved_at IS NULL", [this.merchantId, id])).rowCount ?? 0) > 0;
  }

  /** A person chose to print this job again (failed, or unconfirmed and they checked the printer). */
  async retryFailed(jobId: string): Promise<boolean> {
    const r = await this.db.query("UPDATE print_jobs SET status='queued', attempts=0, next_attempt_at=now(), updated_at=now() WHERE merchant_id=$1 AND id=$2 AND status IN ('failed','unconfirmed')", [this.merchantId, jobId]);
    return (r.rowCount ?? 0) > 0;
  }

  /**
   * Where each order's tickets stand, for a badge on the order. Looks at the latest job for each ticket and printer, so a
   * ticket that failed and was then reprinted successfully counts as printed. Orders with no jobs are left out.
   */
  async statusForOrders(orderIds: string[]): Promise<Record<string, { state: "printed" | "waiting" | "failed" | "unconfirmed"; error?: string }>> {
    if (!orderIds.length) return {};
    const r = await this.db.query(
      `SELECT DISTINCT ON (order_id, doc_type, printer_id) order_id, status, last_error
       FROM print_jobs WHERE merchant_id=$1 AND order_id = ANY($2::text[]) AND status NOT IN ('rerouted','dismissed')
       ORDER BY order_id, doc_type, printer_id, created_at DESC`,
      [this.merchantId, orderIds],
    );
    const rank = { printed: 0, waiting: 1, unconfirmed: 2, failed: 3 } as const;
    const out: Record<string, { state: keyof typeof rank; error?: string }> = {};
    for (const row of r.rows) {
      const state = row.status === "done" ? "printed" : row.status === "failed" ? "failed" : row.status === "unconfirmed" ? "unconfirmed" : "waiting";
      const cur = out[row.order_id];
      if (!cur || rank[state] > rank[cur.state]) out[row.order_id] = { state, ...(state === "failed" || state === "unconfirmed" ? { error: String(row.last_error ?? "").slice(0, 160) } : {}) };
    }
    return out;
  }

  /** Newest first. Page with limit (up to 500) and offset; narrow with a status, an order's queue number (title) or an order id. */
  async jobOutlet(id: string): Promise<string | null> {
    const r = await this.db.query("SELECT outlet_id FROM print_jobs WHERE merchant_id=$1 AND id=$2", [this.merchantId, id]);
    return (r.rows[0]?.outlet_id as string | undefined) ?? null;
  }

  async listJobs(status?: string, limit = 100, opts: { offset?: number; title?: string; orderId?: string } = {}) {
    const r = await this.db.query(
      `SELECT id, printer_id, outlet_id, doc_type, order_id, title, status, attempts, last_error, created_at, updated_at FROM print_jobs
        WHERE merchant_id=$1 AND ($2::text IS NULL OR status=$2) AND ($3::text IS NULL OR title=$3) AND ($4::text IS NULL OR order_id=$4)
        ORDER BY created_at DESC, id DESC LIMIT $5 OFFSET $6`,
      [this.merchantId, status ?? null, opts.title ?? null, opts.orderId ?? null, Math.max(1, Math.min(limit, 500)), Math.max(0, opts.offset ?? 0)],
    );
    return r.rows;
  }
}

/** A network fault in a cashier's words. Anything else (out of paper, cover open, not confirmed) is already plain. */
export const plainFault = (e: string): string =>
  /ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|EHOSTDOWN|ETIMEDOUT|timed out|could not reach/i.test(e) ? "the printer could not be reached (is it switched on and on the network?)"
    : /ECONNRESET|EPIPE|broke while printing|connection reset/i.test(e) ? "the connection to the printer broke while it was printing"
    : e;

/** A short fingerprint for job keys and note marks. */
export const shortHash = (text: string): string => createHash("sha1").update(text).digest("hex").slice(0, 12);

/** What a person sees for a job: the queue number, or a short order id if it has none. */
const title = (o: OrderState) => o.queueNumber ?? `#${o.orderId.slice(0, 6)}`;

const toJob = (r: Record<string, any>): Job => ({
  id: r.id, printerId: r.printer_id, docType: r.doc_type, orderId: r.order_id, attempts: r.attempts, payload: r.payload, status: r.status, lastError: r.last_error,
});
