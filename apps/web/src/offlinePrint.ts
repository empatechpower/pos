import { useSyncExternalStore } from "react";
import { encodeEpl, encodeEscPos, encodeEscPosRaster, encodeStarRaster, encodeZpl, planOrderPrints, reduceOrder, type OrderEvent, type PlannedJob, type PrintContext, type PrintTarget } from "@pos/core";
import { authHeader, currentStaff } from "./auth";
import { allEvents, unsynced } from "./db";
import { browserRenderer } from "./rasterCanvas";
import { relayPrint } from "./relay";
import { cachedCatalog, cachedConfig } from "./sync";

/**
 * Printing with no internet (developer package B-3). Tickets are normally made by the shop's server. When it cannot be reached, the till
 * that took an order makes that order's tickets itself, by the same rules (packages/core print/plan.ts), and hands them to the shop's
 * hub to print on the shop's own network. What it printed is remembered and told to the server with the order once the internet is
 * back, so the server prints nothing twice.
 *
 * The same rules as online apply to a ticket that does not print (TengSern, 1 Dec 2026): it is printed only on the printer's handshake,
 * an unreachable printer is tried again quietly a few times, then the cashier is interrupted and decides, and it stays in the till's
 * alert inbox until cleared. Nothing goes to another printer by itself.
 *
 * Limits: only orders this till took during the outage (what was sent before it, the server already printed); a "note updated" slip
 * and a held item fired during the outage wait for the server.
 */
const LS_CONFIG = "pos.printLocal";
const LS_STATE = "pos.offlinePrint";
const QUIET_TRIES = 3;
/** The quiet tries are spaced out, so a printer that only blinked has time to come back (about 20 seconds in all). */
const TRY_GAP_MS = 7000;
const LEARN_EVERY_MS = 5 * 60_000;

interface LocalPrinter extends PrintTarget { name: string; language: "escpos" | "star" | "zpl" | "epl"; widthChars: number; drawer: boolean; raster: boolean; dpi: 203 | 300; host: string; port: number; via?: "network" | "usb" | "bluetooth"; handshake: boolean }
interface LocalConfig { outletId: string | null; printers: LocalPrinter[]; ctx: Omit<PrintContext, "now"> }
export interface Mark { orderId: string; docType: "kitchen" | "label" | "receipt"; lineId?: string; printerId?: string }
export interface LocalAlert {
  id: string; detail: string; state: "failed" | "unconfirmed"; createdAt: number; snoozeUntil: number | null; printerName: string;
  job: { host: string; port: number; via?: "network" | "usb" | "bluetooth"; handshake: boolean; payloadBase64: string; marks: Mark[] };
}
interface State {
  /** Printed here and not yet told to the server. */
  marks: Mark[];
  /** Job keys already dealt with (printed, or sent and unconfirmed): never made again. */
  done: string[];
  alerts: LocalAlert[];
}
const load = (): State => { try { const s = JSON.parse(localStorage.getItem(LS_STATE) ?? "null") as State | null; if (s && Array.isArray(s.marks) && Array.isArray(s.done) && Array.isArray(s.alerts)) return s; } catch { /* start clean */ } return { marks: [], done: [], alerts: [] }; };
let state = load();
const listeners = new Set<() => void>();
const save = (next: State) => { state = { ...next, done: next.done.slice(-500) }; try { localStorage.setItem(LS_STATE, JSON.stringify(state)); } catch { /* kept in memory */ } listeners.forEach((f) => f()); };
export const useLocalPrintAlerts = (): LocalAlert[] => useSyncExternalStore((fn) => { listeners.add(fn); return () => listeners.delete(fn); }, () => state.alerts);

// ---- what is needed to print without the server, learnt while it can be reached ----------------
let learntAt = 0;
export async function learnLocalPrinting(): Promise<void> {
  if (Date.now() - learntAt < LEARN_EVERY_MS || !currentStaff()) return;
  try {
    const r = await fetch("/api/print/local", { headers: authHeader(), cache: "no-store" });
    if (!r.ok) return;
    learntAt = Date.now();
    localStorage.setItem(LS_CONFIG, JSON.stringify(await r.json()));
  } catch { /* offline: what was learnt before stands */ }
}
const localConfig = (): LocalConfig | null => { try { const c = JSON.parse(localStorage.getItem(LS_CONFIG) ?? "null") as LocalConfig | null; return c?.printers ? c : null; } catch { return null; } };

// ---- telling the server afterwards -------------------------------------------------------------
/** What this till printed by itself, to send to the server with the orders. */
export const printedMarks = (): Mark[] => state.marks;
/** The server has them: forget them. A ticket that never printed here is now the server's to print, so its alert goes. */
export function marksDelivered(sent: readonly Mark[]): void {
  const key = (m: Mark) => `${m.orderId}|${m.docType}|${m.lineId ?? ""}|${m.printerId ?? ""}`;
  const gone = new Set(sent.map(key));
  save({ ...state, marks: state.marks.filter((m) => !gone.has(key(m))), alerts: state.alerts.filter((a) => a.state === "unconfirmed") });
}

// ---- making and sending a ticket ----------------------------------------------------------------
const fnv = (t: string): string => { let h = 0x811c9dc5; for (let i = 0; i < t.length; i++) { h ^= t.charCodeAt(i); h = Math.imul(h, 0x01000193); } return (h >>> 0).toString(16).padStart(8, "0"); };
async function sha1(t: string): Promise<string | null> {
  try { const d = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(t)); return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join(""); } catch { return null; }
}
const b64 = (bytes: Uint8Array): string => { let s = ""; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s); };
function encode(p: LocalPrinter, j: PlannedJob): Uint8Array {
  if (j.labels) return new TextEncoder().encode(j.labels.map((l) => (p.language === "zpl" ? encodeZpl(l, { dpi: p.dpi }) : encodeEpl(l, { dpi: p.dpi }))).join(""));
  if (p.language === "star") return encodeStarRaster(j.doc!, { widthPx: p.widthChars <= 32 ? 384 : 576, render: browserRenderer, drawer: p.drawer });
  return p.raster ? encodeEscPosRaster(j.doc!, { widthPx: p.widthChars <= 32 ? 384 : 576, render: browserRenderer, drawer: p.drawer }) : encodeEscPos(j.doc!, { widthChars: p.widthChars, drawer: p.drawer });
}
const WHAT: Record<string, string> = { kitchen: "Kitchen ticket", receipt: "Receipt", label: "Label" };
const plain = (e: string) => (/ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|ETIMEDOUT|timed out|could not reach/i.test(e) ? "the printer could not be reached (is it switched on and on the network?)" : /broke while printing|ECONNRESET|EPIPE/i.test(e) ? "the connection to the printer broke while it was printing" : e);

type Outcome = { kind: "printed" } | { kind: "unconfirmed"; why: string } | { kind: "failed"; why: string; needsPerson: boolean } | { kind: "nohub" };
async function send(job: LocalAlert["job"]): Promise<Outcome> {
  const r = await relayPrint(job);
  if (!r) return { kind: "nohub" };
  if (r.ok) return r.acknowledged === false ? { kind: "unconfirmed", why: "the printer took the ticket but did not confirm it printed" } : { kind: "printed" };
  if (r.ambiguous) return { kind: "unconfirmed", why: plain(r.error ?? "the connection broke") };
  return { kind: "failed", why: plain(r.error ?? "unknown error"), needsPerson: r.needsPerson === true };
}

const tries = new Map<string, number>();
const triedAt = new Map<string, number>();
let busy = false;
/**
 * One pass, while the server cannot be reached and the hub can: print what this till's own unsent orders need. Returns how many tickets
 * were handed to the hub.
 */
export async function offlinePrintPass(): Promise<number> {
  const cfg = localConfig();
  const config = cachedConfig();
  const catalog = cachedCatalog();
  if (busy || !cfg || !cfg.printers.length || !config || !catalog) return 0;
  busy = true;
  let handed = 0;
  try {
    const pending = await unsynced();
    if (!pending.length) return 0;
    const all = await allEvents();
    const category = new Map(catalog.products.map((p) => [p.id, p.category]));
    const pendingIds = new Set(pending.map((e) => e.id));
    for (const orderId of new Set(pending.map((e) => e.orderId))) {
      const events = all.filter((e) => e.orderId === orderId);
      const order = reduceOrder(orderId, events);
      if (!order) continue;
      // What the server already has, it has already printed: only lines added during the outage are this till's to print.
      const atServer = new Set(events.filter((e) => e.type === "ItemAdded" && !pendingIds.has(e.id)).map((e) => (e as OrderEvent & { lineId: string }).lineId));
      const local = (t: "kitchen" | "label") => new Set([...atServer, ...state.marks.filter((m) => m.orderId === orderId && m.docType === t && m.lineId).map((m) => m.lineId!)]);
      const noteSha = order.note ? await sha1(order.note) : null;
      const staff = currentStaff();
      const plan = planOrderPrints(order, cfg.printers, {
        config, print: { ...cfg.ctx, now: Date.now(), ...(staff ? { cashier: staff.name.split(" ")[0]! } : {}) }, categoryOf: (id) => category.get(id) ?? "",
        sent: { kitchen: local("kitchen"), label: local("label") }, hash: (t) => (t === order.note && noteSha ? noteSha : fnv(t)),
      });
      const paidNow = events.some((e) => e.type === "PaymentRecorded" && pendingIds.has(e.id));
      for (const j of plan.jobs) {
        if (j.key.includes(":note:")) continue; // a "note updated" slip waits for the server
        if (j.docType === "receipt" && !paidNow) continue; // paid before the outage: the server printed it
        if (state.done.includes(j.key) || state.alerts.some((a) => a.id === j.key)) continue;
        const p = cfg.printers.find((x) => x.id === j.printerId);
        if (!p) continue;
        if (Date.now() - (triedAt.get(j.key) ?? 0) < TRY_GAP_MS) continue;
        triedAt.set(j.key, Date.now());
        const marks: Mark[] = j.docType === "receipt" ? [{ orderId, docType: "receipt", printerId: p.id }]
          : [...plan.marks.filter((m) => m.docType === j.docType && !m.lineId.startsWith("note:")).map((m): Mark => ({ orderId, docType: m.docType, lineId: m.lineId })),
             ...(j.docType === "kitchen" && noteSha ? [{ orderId, docType: "kitchen" as const, lineId: `note:${noteSha.slice(0, 10)}` }] : [])];
        const job = { host: p.host, port: p.port, via: p.via ?? "network", handshake: p.handshake && p.language === "escpos" && j.docType !== "label", payloadBase64: b64(encode(p, j)), marks };
        const out = await send(job);
        if (out.kind === "nohub") return handed; // the hub went too: try again next time
        handed++;
        const title = order.queueNumber ?? order.spot ?? `#${orderId.slice(0, 6)}`;
        const what = `${WHAT[j.docType]} ${title}`;
        if (out.kind === "printed") { tries.delete(j.key); save({ ...state, done: [...state.done, j.key], marks: [...state.marks, ...marks] }); continue; }
        if (out.kind === "unconfirmed") {
          // It may be lying on the printer: never made again by itself. The cashier is asked.
          save({ ...state, done: [...state.done, j.key], marks: [...state.marks, ...marks], alerts: [...state.alerts, { id: j.key, detail: `${what} was sent to ${p.name} but is not confirmed: ${out.why}.`, state: "unconfirmed", createdAt: Date.now(), snoozeUntil: null, printerName: p.name, job }] });
          continue;
        }
        const n = (tries.get(j.key) ?? 0) + 1;
        tries.set(j.key, n);
        if (out.needsPerson || n >= QUIET_TRIES) {
          tries.delete(j.key);
          save({ ...state, alerts: [...state.alerts, { id: j.key, detail: `${what} did not print on ${p.name}: ${out.why}.`, state: "failed", createdAt: Date.now(), snoozeUntil: null, printerName: p.name, job }] });
        }
      }
    }
    return handed;
  } catch { return handed; } finally { busy = false; }
}

/** The cashier's decision for a ticket this till could not print by itself. */
export async function decideLocal(id: string, action: "retry" | "ignore" | "clear", minutes = 5): Promise<void> {
  const a = state.alerts.find((x) => x.id === id);
  if (!a) return;
  const without = state.alerts.filter((x) => x.id !== id);
  if (action === "ignore") return save({ ...state, alerts: state.alerts.map((x) => (x.id === id ? { ...x, snoozeUntil: Date.now() + minutes * 60_000 } : x)) });
  if (action === "clear") {
    // Nothing more is wanted for it: the server is told it was dealt with, so it does not print it later either.
    const known = new Set(state.marks.map((m) => JSON.stringify(m)));
    return save({ ...state, alerts: without, done: [...state.done, id], marks: [...state.marks, ...a.job.marks.filter((m) => !known.has(JSON.stringify(m)))] });
  }
  const out = await send(a.job);
  const known = new Set(state.marks.map((m) => JSON.stringify(m)));
  const marks = [...state.marks, ...a.job.marks.filter((m) => !known.has(JSON.stringify(m)))];
  if (out.kind === "printed") return save({ ...state, alerts: without, done: [...state.done, id], marks });
  if (out.kind === "unconfirmed") return save({ ...state, done: [...state.done, id], marks, alerts: state.alerts.map((x) => (x.id === id ? { ...x, state: "unconfirmed", snoozeUntil: null, detail: x.detail.replace(/ did not print on (.*?): .*$/, ` was sent to $1 but is not confirmed: ${out.why}.`) } : x)) });
  const why = out.kind === "nohub" ? "the shop's hub could not be reached" : out.why;
  save({ ...state, alerts: state.alerts.map((x) => (x.id === id ? { ...x, snoozeUntil: null, detail: x.detail.replace(/: [^:]*\.$/, `: ${why}.`) } : x)) });
}
