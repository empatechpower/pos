import {
  encodeEpl, encodeEscPos, encodeEscPosRaster, encodeZpl, isFullyPaid, itemLabel, kitchenCuts, kitchenTicket, noteSlip, receipt, splitComboLine, visibleToKitchen, withDrawer,
  type BusinessConfig, type Catalog, type CutMode, type Doc, type Label, type OrderLine, type OrderState, type PrintContext, type PrinterLanguage,
  lineFired,
} from "@pos/core";
import { createHash } from "node:crypto";
import type pg from "pg";
import type { Db } from "./db/pool.js";
import { canvasRenderer } from "./rasterFont.js";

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
  connection: { host: string; port: number };
  agentDeviceId: string | null;
  active: boolean;
  /** How a kitchen printer cuts tickets: one per different item (default), one per single item, or one per category. */
  cutMode: CutMode;
  /** Print the queue number on this printer's tickets and receipts. */
  showQueue: boolean;
  /** A kitchen printer's backup: if tickets cannot be delivered here after a few quick tries, they go there. */
  backupPrinterId: string | null;
}

export const MAX_ATTEMPTS = 5;
/** Delivery tries before a kitchen ticket is sent to the printer's backup. The delays are 5 s then 15 s, so this is within about 30 seconds. */
export const REROUTE_AFTER_ATTEMPTS = 3;
/** This many reroutes from one printer in a day, and staff are asked to make the backup its permanent route. */
export const REPEATED_REROUTES = 3;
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
});

/** Receipt and kitchen printers speak ESC/POS; label printers speak ZPL or EPL. Checked before saving. */
export function validatePrinter(p: Partial<Printer>): string[] {
  const problems: string[] = [];
  if (!p.id || !/^[a-z0-9-]{1,40}$/.test(p.id)) problems.push("id must be lowercase letters, digits and dashes");
  if (!p.name?.trim()) problems.push("name is required");
  if (!p.language || !["escpos", "zpl", "epl"].includes(p.language)) problems.push("language must be escpos, zpl or epl");
  if (!p.roles?.length || p.roles.some((r) => !["receipt", "kitchen", "label"].includes(r))) problems.push("roles must be receipt, kitchen and/or label");
  const text = p.roles?.some((r) => r === "receipt" || r === "kitchen");
  const lab = p.roles?.includes("label");
  if (text && p.language !== "escpos") problems.push("receipt and kitchen printers must use escpos");
  if (lab && p.language === "escpos") problems.push("label printers must use zpl or epl");
  if (text && lab) problems.push("a printer is either for paper tickets or for labels, not both");
  if (lab && !(p.labelWidthMm && p.labelHeightMm)) problems.push("label printers need a label width and height in mm");
  if (!p.connection?.host || !Number.isInteger(p.connection.port) || p.connection.port < 1 || p.connection.port > 65535) problems.push("connection needs a host and a port");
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
  Buffer.from(p.raster ? encodeEscPosRaster(doc, { widthPx: rasterWidthPx(p.widthChars), render: canvasRenderer, drawer: p.drawer }) : encodeEscPos(doc, { widthChars: p.widthChars, drawer: p.drawer }));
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
      `INSERT INTO printers (merchant_id,id,name,outlet_id,language,roles,categories,width_chars,drawer,raster,label_width_mm,label_height_mm,dpi,connection,agent_device_id,active,cut_mode,show_queue,backup_printer_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
       ON CONFLICT (merchant_id,id) DO UPDATE SET name=EXCLUDED.name, outlet_id=EXCLUDED.outlet_id, language=EXCLUDED.language, roles=EXCLUDED.roles,
         categories=EXCLUDED.categories, width_chars=EXCLUDED.width_chars, drawer=EXCLUDED.drawer, raster=EXCLUDED.raster, label_width_mm=EXCLUDED.label_width_mm,
         label_height_mm=EXCLUDED.label_height_mm, dpi=EXCLUDED.dpi, connection=EXCLUDED.connection, agent_device_id=EXCLUDED.agent_device_id, active=EXCLUDED.active, cut_mode=EXCLUDED.cut_mode, show_queue=EXCLUDED.show_queue, backup_printer_id=EXCLUDED.backup_printer_id`,
      [this.merchantId, p.id, p.name, p.outletId, p.language, p.roles, p.categories, p.widthChars, p.drawer, !!p.raster, p.labelWidthMm, p.labelHeightMm, p.dpi, JSON.stringify(p.connection), p.agentDeviceId, p.active, p.cutMode ?? "grouped", p.showQueue === true, p.backupPrinterId ?? null],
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

      // A round on a Tab has no receipt of its own: the Tab's payments carry it.
      if (!order.onTab && isFullyPaid(order, ctx.config)) {
        const cash = order.payments.some((x) => x.confirmed && x.method === "cash");
        for (const p of printers.filter((x) => x.roles.includes("receipt"))) {
          const doc = receipt(order, ctx.config, ctx.print, { showQueue: p.showQueue, printModifiers: ctx.printModifiers });
          if (await this.insertJob(client, p, "receipt", order.orderId, `receipt:${order.orderId}:${p.id}`, enc(p, cash ? withDrawer(doc) : doc), title(order))) made++;
        }
      }

      if (visibleToKitchen(order, ctx.config) && order.stage !== "completed" && order.stage !== "cancelled") {
        for (const docType of ["kitchen", "label"] as const) {
          const targets = printers.filter((x) => x.roles.includes(docType));
          if (!targets.length) continue;
          const sent = new Set((await client.query("SELECT line_id FROM printed_lines WHERE merchant_id=$1 AND order_id=$2 AND doc_type=$3", [this.merchantId, order.orderId, docType])).rows.map((r) => r.line_id as string));
          // A combo prints as its parts, each to the printer for that kind of item; "sent" is tracked on the combo's own line id.
          // Lines moved over from a merged table were already sent; a course not yet fired waits.
          const fresh = order.lines.filter((l) => l.qty > 0 && !sent.has(l.lineId) && !l.carried && lineFired(order, l)).flatMap(splitComboLine);
          // The order's note rides on every kitchen ticket. If it changes after the order went out, the kitchen gets a small "note updated" slip once.
          const hadNote = [...sent].some((x) => x.startsWith("note:"));
          const noteMark = docType !== "kitchen" ? null : order.note ? `note:${createHash("sha1").update(order.note).digest("hex").slice(0, 10)}` : hadNote ? "note:cleared" : null;
          if (!fresh.length) {
            if (noteMark && !sent.has(noteMark) && order.lines.some((l) => sent.has(l.lineId))) {
              for (const t of targets) if (await this.insertJob(client, t, "kitchen", order.orderId, `kitchen:${order.orderId}:${t.id}:${noteMark}`, enc(t, noteSlip(order, ctx.print, { showQueue: t.showQueue })), title(order))) made++;
              await client.query("INSERT INTO printed_lines (merchant_id,order_id,line_id,doc_type) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING", [this.merchantId, order.orderId, noteMark, docType]);
            }
            continue;
          }
          const claimed = new Set<string>();
          const specific = targets.filter((t) => t.categories.length);
          const share = (t: Printer): OrderLine[] =>
            t.categories.length
              ? fresh.filter((l) => t.categories.includes(category.get(l.productId) ?? ""))
              : fresh.filter((l) => !specific.some((s) => s.categories.includes(category.get(l.productId) ?? "")));
          for (const t of targets) {
            const lines = share(t);
            if (!lines.length) continue;
            const key = `${docType}:${order.orderId}:${t.id}:${createHash("sha1").update(lines.map((l) => l.lineId).sort().join(",")).digest("hex").slice(0, 12)}`;
            if (docType === "kitchen") {
              // One job (one cut) for each cut the printer's setting asks for, in order.
              const cuts = kitchenCuts(lines, t.cutMode, (id) => category.get(id) ?? "");
              for (let n = 0; n < cuts.length; n++) {
                const cut = cuts[n]!;
                const cutKey = `${docType}:${order.orderId}:${t.id}:${createHash("sha1").update(cut.lineIds.slice().sort().join(",") + "#" + n).digest("hex").slice(0, 12)}`;
                if (await this.insertJob(client, t, "kitchen", order.orderId, cutKey, enc(t, kitchenTicket(order, ctx.print, { lines: cut.lines, addOn: sent.size > 0, showQueue: t.showQueue })), title(order))) made++;
              }
            } else {
              // one label per unit, in a single job so a roll never gets half an order
              const labels = lines.flatMap((l) => Array.from({ length: l.qty }, () => itemLabel(order, l, ctx.print, { widthMm: t.labelWidthMm ?? 50, heightMm: t.labelHeightMm ?? 30 })));
              const payload = Buffer.concat(labels.map((l) => encLabel(t, l)));
              if (await this.insertJob(client, t, "label", order.orderId, key, payload, title(order))) made++;
            }
            for (const l of lines) claimed.add(l.lineId);
          }
          for (const id of claimed) {
            await client.query("INSERT INTO printed_lines (merchant_id,order_id,line_id,doc_type) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING", [this.merchantId, order.orderId, id.split("#")[0], docType]);
          }
          if (noteMark && claimed.size) await client.query("INSERT INTO printed_lines (merchant_id,order_id,line_id,doc_type) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING", [this.merchantId, order.orderId, noteMark, docType]);
        }
      }
      await client.query("COMMIT");
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      client.release();
    }
    return made;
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
    await this.db.query(
      `UPDATE print_jobs SET status='unconfirmed', leased_until=NULL, last_error='print unconfirmed: the agent stopped responding, check the printer', updated_at=now()
       WHERE merchant_id=$1 AND status='leased' AND leased_until < now()`,
      [this.merchantId],
    );
    const r = await this.db.query(this.spaced ? CLAIM_SPACED : CLAIM_ALL, [this.merchantId, agentDeviceId, limit, LEASE_SECONDS]);
    const printers = new Map((await this.listPrinters()).map((p) => [p.id, p]));
    return r.rows
      .sort((a, b) => +new Date(a.created_at) - +new Date(b.created_at))
      .map((row) => ({ ...toJob(row), printer: printers.get(row.printer_id)! }));
  }

  async markDone(jobId: string): Promise<boolean> {
    const r = await this.db.query("UPDATE print_jobs SET status='done', leased_until=NULL, last_error=NULL, updated_at=now() WHERE merchant_id=$1 AND id=$2 AND status='leased'", [this.merchantId, jobId]);
    return (r.rowCount ?? 0) > 0;
  }

  /** Which order and kind of ticket a job is for. */
  async jobInfo(jobId: string): Promise<{ orderId: string | null; docType: string } | null> {
    const r = await this.db.query("SELECT order_id, doc_type FROM print_jobs WHERE merchant_id=$1 AND id=$2", [this.merchantId, jobId]);
    return r.rows[0] ? { orderId: (r.rows[0].order_id as string | null) ?? null, docType: r.rows[0].doc_type as string } : null;
  }

  /** True when an order has kitchen tickets and every one of them has been delivered: none waiting, retrying, failed or unconfirmed. */
  async kitchenFullyPrinted(orderId: string): Promise<boolean> {
    const r = await this.db.query(
      "SELECT count(*) FILTER (WHERE status='done')::int AS done, count(*) FILTER (WHERE status NOT IN ('done','rerouted'))::int AS open FROM print_jobs WHERE merchant_id=$1 AND order_id=$2 AND doc_type='kitchen'",
      [this.merchantId, orderId],
    );
    return r.rows[0].done > 0 && r.rows[0].open === 0;
  }

  /**
   * The agent could not deliver. Back to the queue with a delay, or failed for good after the last attempt.
   * `ambiguous` means the connection was made and then broke, so the printer may already have the bytes:
   * the job is parked as "unconfirmed" instead of being retried automatically.
   */
  async markFailed(jobId: string, error: string, ambiguous = false): Promise<"retry" | "failed" | "unconfirmed" | "unknown"> {
    if (ambiguous) {
      const u = await this.db.query(
        "UPDATE print_jobs SET status='unconfirmed', leased_until=NULL, last_error=$3, updated_at=now() WHERE merchant_id=$1 AND id=$2 AND status='leased' RETURNING id",
        [this.merchantId, jobId, `print unconfirmed: ${error}`.slice(0, 300)],
      );
      return u.rows[0] ? "unconfirmed" : "unknown";
    }
    const r = await this.db.query(
      `UPDATE print_jobs SET
         status = CASE WHEN attempts >= $3 THEN 'failed' ELSE 'queued' END,
         next_attempt_at = now() + make_interval(secs => LEAST(120, 5 * power(3, GREATEST(0, attempts - 1)))),
         leased_until = NULL, last_error = $4, updated_at = now()
       WHERE merchant_id=$1 AND id=$2 AND status='leased' RETURNING status, attempts`,
      [this.merchantId, jobId, MAX_ATTEMPTS, error.slice(0, 300)],
    );
    if (!r.rows[0]) return "unknown";
    const status = r.rows[0].status as string;
    // Kitchen tickets must not stall: after a few quick tries they go to the printer's backup, and staff are told where they went.
    if (status === "queued" && Number(r.rows[0].attempts) >= REROUTE_AFTER_ATTEMPTS && (await this.rerouteToBackup(jobId, error))) return "retry";
    if (status === "failed") await this.noBackupAlert(jobId, error);
    return status === "failed" ? "failed" : "retry";
  }

  /** Called with a text to tell staff (Telegram and so on). Set by the app; left empty in tests that do not need it. */
  onAlert?: (text: string, alert: { kind: string; outletId: string; printerName: string; backupName?: string }) => Promise<void> | void;

  private async alert(kind: "rerouted" | "no_backup" | "repeated_reroute", p: Printer, backupId: string | null, jobId: string, detail: string, backupName?: string): Promise<void> {
    await this.db.query("INSERT INTO print_alerts (merchant_id, outlet_id, kind, printer_id, backup_id, job_id, detail) VALUES ($1,$2,$3,$4,$5,$6,$7)", [this.merchantId, p.outletId, kind, p.id, backupId, jobId, detail]);
    try { await this.onAlert?.(detail, { kind, outletId: p.outletId, printerName: p.name, ...(backupName ? { backupName } : {}) }); } catch { /* an alert that cannot be sent is still on the Printers screen */ }
  }

  /**
   * Send a kitchen ticket that cannot be delivered to the printer's backup (the same bytes, so the backup must match its width and mode).
   * The original is marked rerouted, so it is never printed twice. Returns whether it was moved.
   */
  private async rerouteToBackup(jobId: string, error: string): Promise<boolean> {
    const row = (await this.db.query("SELECT * FROM print_jobs WHERE merchant_id=$1 AND id=$2 AND status='queued'", [this.merchantId, jobId])).rows[0];
    if (!row || row.doc_type !== "kitchen") return false;
    const printers = await this.listPrinters();
    const from = printers.find((x) => x.id === row.printer_id);
    const to = from?.backupPrinterId ? printers.find((x) => x.id === from.backupPrinterId && x.active) : undefined;
    if (!from || !to) return false;
    const moved = await this.insertJob(this.db, to, "kitchen", row.order_id, `reroute:${jobId}`, row.payload as Buffer, `${row.title ?? ""}`.trim() || null);
    if (!moved) return false;
    await this.db.query("UPDATE print_jobs SET status='rerouted', rerouted_to=$3, last_error=$4, leased_until=NULL, updated_at=now() WHERE merchant_id=$1 AND id=$2", [this.merchantId, jobId, to.id, `rerouted to ${to.name}: ${error}`.slice(0, 300)]);
    await this.alert("rerouted", from, to.id, jobId, `${from.name} could not be reached (${error.slice(0, 80)}). Kitchen tickets are now printing on ${to.name}. Please check ${from.name}.`, to.name);
    const n = Number((await this.db.query("SELECT count(*) FROM print_alerts WHERE merchant_id=$1 AND printer_id=$2 AND kind='rerouted' AND created_at > now() - interval '1 day'", [this.merchantId, from.id])).rows[0].count);
    const prompted = Number((await this.db.query("SELECT count(*) FROM print_alerts WHERE merchant_id=$1 AND printer_id=$2 AND kind='repeated_reroute' AND created_at > now() - interval '1 day'", [this.merchantId, from.id])).rows[0].count);
    if (n >= REPEATED_REROUTES && !prompted) {
      await this.alert("repeated_reroute", from, to.id, jobId, `${from.name} has failed ${n} times today and its tickets keep going to ${to.name}. Please set ${to.name} as its permanent route, or have ${from.name} checked. Head office has been told.`, to.name);
    }
    return true;
  }

  /** A kitchen ticket ran out of tries and there is no backup to take it: say so, once in a while, so it is never a silent queue. */
  private async noBackupAlert(jobId: string, error: string): Promise<void> {
    const row = (await this.db.query("SELECT printer_id, doc_type, title FROM print_jobs WHERE merchant_id=$1 AND id=$2", [this.merchantId, jobId])).rows[0];
    if (!row || row.doc_type !== "kitchen") return;
    const from = (await this.listPrinters()).find((x) => x.id === row.printer_id);
    if (!from) return;
    const recent = Number((await this.db.query("SELECT count(*) FROM print_alerts WHERE merchant_id=$1 AND printer_id=$2 AND kind='no_backup' AND created_at > now() - interval '10 minutes'", [this.merchantId, from.id])).rows[0].count);
    if (recent) return;
    await this.alert("no_backup", from, null, jobId, `${from.name} cannot print (${error.slice(0, 80)}) and has no backup printer set, so kitchen tickets are waiting. Check ${from.name}, or set a backup printer in Printers.`);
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
       FROM print_jobs WHERE merchant_id=$1 AND order_id = ANY($2::text[]) AND status <> 'rerouted'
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

/** What a person sees for a job: the queue number, or a short order id if it has none. */
const title = (o: OrderState) => o.queueNumber ?? `#${o.orderId.slice(0, 6)}`;

const toJob = (r: Record<string, any>): Job => ({
  id: r.id, printerId: r.printer_id, docType: r.doc_type, orderId: r.order_id, attempts: r.attempts, payload: r.payload, status: r.status, lastError: r.last_error,
});
