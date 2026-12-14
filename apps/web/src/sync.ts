import { apiUrl } from "./base";
import { isTraining } from "./training";
import type { BusinessConfig, Catalog, OutletMenu } from "@pos/core";
import { deviceHeader, getDeviceState, markDeviceRejected, needsEnrollment, refreshDeviceMode } from "./device";
import { getMeta, ingestRemote, markSynced, setMeta, unsynced } from "./db";
import { learnRelay, relayPass } from "./relay";
import { learnLocalPrinting, marksDelivered, offlinePrintPass, printedMarks } from "./offlinePrint";

// ---- connection state (shared with the UI) -------------------------------------------------

export interface SyncStatus {
  online: boolean; // browser says we have a network
  reachable: boolean; // the server actually answered last time
  syncing: boolean;
  lastSyncAt: number | null;
  error: string | null;
  /** The shop's hub answered last time: orders pass between the shop's own devices even with the server out of reach (relay.ts). */
  local: boolean;
  lastLocalAt: number | null;
}
let status: SyncStatus = { online: navigator.onLine, reachable: false, syncing: false, lastSyncAt: null, error: null, local: false, lastLocalAt: null };
const listeners = new Set<() => void>();
const set = (patch: Partial<SyncStatus>) => {
  status = { ...status, ...patch };
  listeners.forEach((l) => l());
};
export const getSyncStatus = () => status;
export const subscribeSync = (fn: () => void) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};

// ---- config & menu: cached so the app starts offline ----------------------------------------

const LS_CONFIG = "pos.config";
const LS_CATALOG = "pos.catalog";
export const cachedConfig = (): BusinessConfig | null => JSON.parse(localStorage.getItem(LS_CONFIG) ?? "null");
export const cachedCatalog = (): Catalog | null => JSON.parse(localStorage.getItem(LS_CATALOG) ?? "null");
/** What this till's outlet changes of the brand's menu (items off or sold out there). Kept, so it also holds with no connection. */
const LS_OUTLET_MENU = "pos.outletMenu";
export interface TillOutletMenu { menu: OutletMenu; version: number }
export const cachedOutletMenu = (): TillOutletMenu | null => { try { return JSON.parse(localStorage.getItem(LS_OUTLET_MENU) ?? "null") as TillOutletMenu | null; } catch { return null; } };

/**
 * Config + the whole catalog (every pricebook and channel, so any channel can be priced offline).
 * The catalog's version is its ETag: an unchanged catalog costs one tiny 304.
 */
export async function refreshReference(): Promise<{ config: BusinessConfig; catalog: Catalog; outletMenu: TillOutletMenu | null } | null> {
  try {
    const cached = cachedCatalog();
    const [c, k, m] = await Promise.all([
      fetch("/api/config", { headers: deviceHeader() }), // with the device's token, so a till gets its own outlet's tax
      fetch("/api/catalog", { headers: cached ? { "if-none-match": `"v${cached.version}"` } : {} }),
      fetch("/api/outlet-menu", { headers: deviceHeader() }).catch(() => null), // a screen that is not a paired device has none
    ]);
    if (!c.ok) return null;
    const config = (await c.json()) as BusinessConfig;
    const catalog = k.status === 304 && cached ? cached : k.ok ? ((await k.json()) as Catalog) : null;
    if (!catalog) return null;
    localStorage.setItem(LS_CONFIG, JSON.stringify(config));
    localStorage.setItem(LS_CATALOG, JSON.stringify(catalog));
    const fresh = m?.ok ? ((await m.json().catch(() => null)) as TillOutletMenu | null) : null;
    if (fresh && typeof fresh.menu === "object") localStorage.setItem(LS_OUTLET_MENU, JSON.stringify(fresh));
    return { config, catalog, outletMenu: fresh ?? cachedOutletMenu() };
  } catch {
    return null;
  }
}

// ---- push/pull -------------------------------------------------------------------------------

let current: Promise<void> | null = null;
let queued: Promise<void> | null = null;

/**
 * Push anything created while offline, then pull anything new. Safe to call at any time.
 * The promise ends only after a pass that STARTED after this call: a pass already under way may have collected its events before
 * the caller's were written, so a caller that waits (a PayNow QR is asked for right after) must not be told "done" by that one.
 */
export function syncNow(): Promise<void> {
  if (current) {
    queued ??= current.then(() => { queued = null; return syncNow(); });
    return queued;
  }
  current = syncPass().finally(() => { current = null; });
  return current;
}

async function syncPass(): Promise<void> {
  if (needsEnrollment()) return; // nothing to say to the server until this device is enrolled
  if (isTraining()) return; // practice mode never talks to the server
  set({ syncing: true });
  try {
    const pending = await unsynced();
    // What this till printed by itself while the server was out of reach goes with the orders, so the server prints nothing twice.
    const printed = printedMarks();
    if (pending.length || printed.length) {
      const res = await fetch("/api/sync/push", {
        method: "POST",
        headers: { "content-type": "application/json", ...deviceHeader() },
        body: JSON.stringify({ events: pending, ...(printed.length ? { printed } : {}) }),
      });
      if (res.status === 401) return markDeviceRejected();
      if (!res.ok) throw new Error(`push failed (${res.status})`);
      await markSynced(pending.map((e) => e.id));
      if (printed.length) marksDelivered(printed);
    }
    const after = (await getMeta<number>("lastServerSeq")) ?? 0;
    const res = await fetch(`/api/sync/pull?after=${after}`, { headers: deviceHeader() });
    if (res.status === 401) return markDeviceRejected();
    if (!res.ok) throw new Error(`pull failed (${res.status})`);
    const body = (await res.json()) as { events: Array<{ serverSeq: number; event: never }>; latestSeq: number };
    if (body.events.length) await ingestRemote(body.events.map((s) => s.event));
    await setMeta("lastServerSeq", body.latestSeq);
    void import("./offlineApproval").then((m) => m.syncApprovals()).catch(() => undefined);
    void import("./cancelLog").then((m) => m.syncCancelLog()).catch(() => undefined);
    void import("./offlineVouchers").then((m) => m.refreshVouchers()).catch(() => undefined);
    // A sync that worked is the proof that we are online, whatever the browser's own flag (navigator.onLine) says: on some computers
    // and networks that flag stays false while everything works.
    set({ online: true, reachable: true, lastSyncAt: Date.now(), error: null });
    void learnRelay();
    void learnLocalPrinting();
  } catch (err) {
    set({ reachable: false, error: err instanceof Error ? err.message : String(err) });
  } finally {
    // With or without the server, orders also pass through the shop's hub, so the shop's own devices see each other's orders either way.
    try { const ok = await relayPass(status.reachable); if (ok) { set({ local: true, lastLocalAt: Date.now() }); if (!status.reachable) void offlinePrintPass(); } else if (status.local && Date.now() - (status.lastLocalAt ?? 0) > 20_000) set({ local: false }); } catch { /* the relay is optional */ }
    set({ syncing: false });
  }
}

/** Start background sync: on reconnect, on live server nudges, and on a timer as a safety net. */
export function startSync(): () => void {
  const onOnline = () => {
    set({ online: true });
    void syncNow();
  };
  const onOffline = () => set({ online: false, reachable: false });
  window.addEventListener("online", onOnline);
  window.addEventListener("offline", onOffline);

  // The stream is opened with a one-time ticket (EventSource cannot send headers), and a ticket is
  // used up on connect, so reconnecting means asking for a fresh one each time.
  let es: EventSource | null = null;
  let stopped = false;
  let retry: number | undefined;
  const connect = async () => {
    es?.close();
    if (stopped) return;
    const again = (ms: number) => {
      window.clearTimeout(retry);
      retry = window.setTimeout(() => void connect(), ms);
    };
    if (needsEnrollment() || isTraining()) return again(5000);
    try {
      const res = await fetch("/api/stream/ticket", { method: "POST", headers: deviceHeader() });
      if (res.status === 401) markDeviceRejected();
      if (!res.ok) return again(5000);
      const { ticket } = (await res.json()) as { ticket: string };
      es = new EventSource(apiUrl(ticket === "open" ? "/api/stream" : `/api/stream?ticket=${encodeURIComponent(ticket)}`));
      es.addEventListener("events", () => void syncNow());
      es.addEventListener("hello", () => void syncNow());
      // The live stream only nudges the app to sync sooner. When it drops it is simply reopened: whether the server is reachable is
      // decided by the sync itself (every few seconds), so a flaky stream no longer marks a working connection as Offline.
      es.onerror = () => {
        es?.close();
        again(3000);
      };
    } catch {
      again(5000);
    }
  };
  void connect();
  void refreshDeviceMode().then(() => void syncNow());

  const timer = window.setInterval(() => {
    void refreshDeviceMode(); // no-op once the server has answered
    void syncNow();
  }, 8000);
  void refreshReference();
  void syncNow();
  return () => {
    window.removeEventListener("online", onOnline);
    window.removeEventListener("offline", onOffline);
    window.clearInterval(timer);
    stopped = true;
    window.clearTimeout(retry);
    es?.close();
  };
}
