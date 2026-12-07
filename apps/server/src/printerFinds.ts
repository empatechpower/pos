import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { audit } from "./auth.js";
import type { Db } from "./db/pool.js";
import type { Printer, PrintStore } from "./print.js";

/**
 * Finding printers without typing addresses (Q&A C-1: automatic discovery on the shop's network, a printer known by its hardware
 * address, typing an IP address as the fallback).
 *
 * A manager presses "Find printers". The outlet's hub hears of it the next time it asks for print jobs (every couple of seconds), looks
 * around (the shop's network, what is plugged into it by USB, what is paired with it by Bluetooth) and reports what it found. The
 * Printers screen shows the list, and one press fills in a printer's connection.
 *
 * A network printer that reports its hardware address (MAC) is remembered by it. A shop's router may hand the printer a different IP
 * address after a power cut; when the hub next finds that same hardware address somewhere else, the saved printer follows it there by
 * itself, and the change is logged. Only the address changes: the same printer keeps printing the same tickets, so nothing is diverted.
 * A hub that cannot reach a printer that has a known hardware address is asked to look for it, without anyone pressing anything.
 */
export type FoundPrinter = { kind: "network" | "usb" | "bluetooth"; host: string; port: number; mac?: string; name?: string };

const LAN_IP = /^(10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})$/;
const MAC = /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/;
const USB_ID = /^[0-9a-f]{4}:[0-9a-f]{4}$/;
/** How long an asking stays open: a hub that is off does not start looking hours later. */
const ASK_OPEN_MS = 2 * 60_000;

/** A printer's connection, checked. Problems in plain words; none when it is fine. */
export function connectionProblems(c: Partial<Printer["connection"]> | undefined): string[] {
  const kind = c?.kind ?? "network";
  if (kind === "usb") return typeof c?.host === "string" && USB_ID.test(c.host.toLowerCase()) ? [] : ["a USB printer is named by its maker and model numbers, like 04b8:0e15 (use Find printers)"];
  if (kind === "bluetooth") return typeof c?.host === "string" && MAC.test(c.host.toUpperCase()) ? [] : ["a Bluetooth printer is named by its address, like 00:11:22:AA:BB:CC (use Find printers)"];
  if (kind !== "network") return ["the connection must be network, usb or bluetooth"];
  const out: string[] = [];
  if (!c?.host || !Number.isInteger(c.port) || (c.port as number) < 1 || (c.port as number) > 65535) out.push("connection needs a host and a port");
  if (c?.mac !== undefined && !MAC.test(c.mac)) out.push("the printer's hardware address must look like 00:11:22:AA:BB:CC");
  return out;
}

/** A connection as it is kept: only the parts that mean something for its kind. */
export function tidyConnection(c: Printer["connection"]): Printer["connection"] {
  const kind = c.kind ?? "network";
  if (kind === "network") return { kind, host: String(c.host).trim(), port: c.port, ...(c.mac ? { mac: c.mac } : {}) };
  return { kind, host: kind === "usb" ? String(c.host).toLowerCase() : String(c.host).toUpperCase(), port: 0 };
}

/** What a hub reported, with anything that is not a printer on the shop's own network (or on the hub itself) thrown out. */
export function cleanFound(body: unknown): FoundPrinter[] {
  const list = (body as { printers?: unknown })?.printers;
  if (!Array.isArray(list)) return [];
  const out: FoundPrinter[] = [];
  const seen = new Set<string>();
  for (const x of list.slice(0, 60)) {
    const o = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
    const kind = o.kind === "usb" || o.kind === "bluetooth" ? o.kind : o.kind === "network" ? "network" : null;
    if (!kind || typeof o.host !== "string") continue;
    const name = typeof o.name === "string" ? o.name.replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 60) : "";
    let f: FoundPrinter | null = null;
    if (kind === "network") {
      const port = Number(o.port);
      const mac = typeof o.mac === "string" ? o.mac.toUpperCase().replace(/-/g, ":") : "";
      if (LAN_IP.test(o.host) && Number.isInteger(port) && port >= 1 && port <= 65535) f = { kind, host: o.host, port, ...(MAC.test(mac) && mac !== "00:00:00:00:00:00" ? { mac } : {}) };
    } else if (kind === "usb") {
      if (USB_ID.test(o.host.toLowerCase())) f = { kind, host: o.host.toLowerCase(), port: 0 };
    } else if (MAC.test(o.host.toUpperCase())) f = { kind, host: o.host.toUpperCase(), port: 0 };
    if (!f || seen.has(`${f.kind}|${f.host}|${f.port}`)) continue;
    seen.add(`${f.kind}|${f.host}|${f.port}`);
    out.push(name ? { ...f, name } : f);
  }
  return out;
}

export class PrinterFinds {
  constructor(private db: Db, private merchantId: string, private queue: PrintStore) {}

  /** A manager (or the server itself, for a printer that went missing) asks the outlet's hub to look. */
  async ask(outletId: string): Promise<void> {
    await this.db.query("INSERT INTO printer_finds (merchant_id, outlet_id, asked_at) VALUES ($1,$2,now()) ON CONFLICT (merchant_id, outlet_id) DO UPDATE SET asked_at=now()", [this.merchantId, outletId]);
  }

  /** Is this outlet's hub being asked to look right now? */
  async wanted(outletId: string): Promise<boolean> {
    const r = await this.db.query("SELECT 1 FROM printer_finds WHERE merchant_id=$1 AND outlet_id=$2 AND asked_at > now() - ($3 * interval '1 millisecond') AND (found_at IS NULL OR found_at < asked_at)", [this.merchantId, outletId, ASK_OPEN_MS]);
    return !!r.rowCount;
  }

  /** The hub's answer. Saved printers whose hardware address turned up at another IP address follow it; returns those. */
  async report(outletId: string, deviceId: string, found: FoundPrinter[]): Promise<Array<{ id: string; name: string; from: string; to: string }>> {
    await this.db.query(
      "INSERT INTO printer_finds (merchant_id, outlet_id, found_at, device_id, found) VALUES ($1,$2,now(),$3,$4::jsonb) ON CONFLICT (merchant_id, outlet_id) DO UPDATE SET found_at=now(), device_id=EXCLUDED.device_id, found=EXCLUDED.found",
      [this.merchantId, outletId, deviceId, JSON.stringify(found)]);
    const moved: Array<{ id: string; name: string; from: string; to: string }> = [];
    const byMac = new Map<string, FoundPrinter[]>();
    for (const f of found) if (f.kind === "network" && f.mac) byMac.set(f.mac, [...(byMac.get(f.mac) ?? []), f]);
    for (const p of await this.queue.listPrinters()) {
      const c = p.connection;
      if (p.outletId !== outletId || (c.kind ?? "network") !== "network" || !c.mac) continue;
      const at = byMac.get(c.mac);
      // Still where it was, or not found at all: nothing to do.
      if (!at || at.some((f) => f.host === c.host)) continue;
      const to = at.find((f) => f.port === c.port) ?? at[0]!;
      await this.queue.savePrinter({ ...p, connection: { ...c, host: to.host } });
      await audit(this.db, this.merchantId, null, "printer.address_followed", { id: p.id, name: p.name, mac: c.mac, from: c.host, to: to.host });
      moved.push({ id: p.id, name: p.name, from: c.host, to: to.host });
    }
    return moved;
  }

  /** What the Printers screen shows: the latest answer, and whether the hub is still being waited for. */
  async latest(outletId: string): Promise<{ looking: boolean; askedAt: number | null; foundAt: number | null; hubName: string | null; hubId: string | null; found: Array<FoundPrinter & { printerId: string | null }> }> {
    const r = (await this.db.query(
      // "Still looking" is read together with the list, so an answer landing in between can never show as "looked and found nothing".
      "SELECT f.asked_at, f.found_at, f.found, f.device_id, v.name, (f.asked_at > now() - ($3 * interval '1 millisecond') AND (f.found_at IS NULL OR f.found_at < f.asked_at)) AS looking FROM printer_finds f LEFT JOIN devices v ON v.id::text = f.device_id WHERE f.merchant_id=$1 AND f.outlet_id=$2", [this.merchantId, outletId, ASK_OPEN_MS])).rows[0];
    const printers = (await this.queue.listPrinters()).filter((p) => p.outletId === outletId);
    const saved = (f: FoundPrinter) => printers.find((p) => (p.connection.kind ?? "network") === f.kind && (f.kind === "network" ? (f.mac && p.connection.mac === f.mac) || (p.connection.host === f.host && p.connection.port === f.port) : p.connection.host === f.host))?.id ?? null;
    return {
      looking: r?.looking === true,
      askedAt: r?.asked_at ? new Date(r.asked_at).getTime() : null,
      foundAt: r?.found_at ? new Date(r.found_at).getTime() : null,
      hubName: (r?.name as string | null) ?? null,
      hubId: (r?.device_id as string | null) ?? null,
      found: ((r?.found ?? []) as FoundPrinter[]).map((f) => ({ ...f, printerId: saved(f) })),
    };
  }
}

/** A failure that means "nothing answered at that address": the printer may have been given another one. */
export const unreachable = (error: string) => /could not reach|ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|ETIMEDOUT|timed out/i.test(error);

export function registerPrinterFinds(app: FastifyInstance, d: { finds: PrinterFinds; manage: { preHandler: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown> }; agent: { preHandler: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown> }; outletOk: (req: FastifyRequest, outletId: string) => Promise<boolean>; defaultOutlet: string; notify?: (text: string) => Promise<void> }) {
  const outletOf = (req: FastifyRequest, given: unknown) => (typeof given === "string" && given ? given : req.device?.outletId ?? d.defaultOutlet);

  app.post<{ Body: { outletId?: string } | undefined }>("/api/printers/find", d.manage, async (req, reply) => {
    const outletId = outletOf(req, req.body?.outletId);
    if (!(await d.outletOk(req, outletId))) return reply.code(403).send({ error: "outside_your_scope" });
    await d.finds.ask(outletId);
    return d.finds.latest(outletId);
  });

  app.get<{ Querystring: { outletId?: string } }>("/api/printers/found", d.manage, async (req, reply) => {
    const outletId = outletOf(req, req.query.outletId);
    if (!(await d.outletOk(req, outletId))) return reply.code(403).send({ error: "outside_your_scope" });
    return d.finds.latest(outletId);
  });

  // The hub's answer: what it can see from where it stands.
  app.post("/api/print/found", d.agent, async (req) => {
    const found = cleanFound(req.body);
    const moved = await d.finds.report(req.device!.outletId, req.device!.id, found);
    for (const m of moved) await d.notify?.(`Printer "${m.name}" was given a new address by the shop's network (${m.from} is now ${m.to}). It was found by itself and carries on printing; nothing needs doing.`).catch(() => undefined);
    return { ok: true, found: found.length, moved: moved.length };
  });
}
