import { useSyncExternalStore } from "react";
import { deviceHeader, getDeviceState, needsEnrollment } from "./device";
import { appVersion, reinstall, serverVersion } from "./pwaUpdate";
import { getSyncStatus } from "./sync";
import { isTraining } from "./training";

/**
 * A device that looks after itself, and that head office can help from afar (TengSern, 1 Dec 2026). Nobody in the shop is asked to
 * clear a cache or restart an app.
 *
 * - Every enrolled device checks in with the server every ten seconds. A kitchen screen says so, with the orders it has on screen, so
 *   the server knows when each order reached each screen and notices a screen that has gone silent (server: kds.ts).
 * - The answer may carry an instruction left on the Devices screen: reload, or reinstall from the server. It is carried out when it
 *   interrupts no one (decision Q17: a till is never restarted under someone); a till with items on the order waits and says so.
 * - A kitchen or queue screen that has stopped receiving although the server can be reached is stuck, so it reloads itself. With no
 *   network a reload cannot help: the screen says it is not connected instead.
 * - Screens that are only looked at keep the tablet awake.
 */
const EVERY_MS = 10_000;
/** A display screen with no successful sync for this long, while the server answers, reloads itself. */
const STUCK_MS = 90_000;
/** At most one self-reload in this long, so a server answering oddly cannot make a screen flicker. */
const RELOAD_GAP_MS = 180_000;
const SS_RELOADED = "pos.selfReloadedAt";

export type DeviceCommand = "reload" | "reinstall";
export interface Covering { deviceName: string; station: string | null }
interface HealthState {
  /** An instruction from the Devices screen that is waiting for the order on screen to be finished. */
  waiting: DeviceCommand | null;
  /** Kitchen screens whose orders the till has sent to this screen. */
  covering: Covering[];
}
let state: HealthState = { waiting: null, covering: [] };
const listeners = new Set<() => void>();
const set = (p: Partial<HealthState>) => { state = { ...state, ...p }; listeners.forEach((f) => f()); };
export const useHealth = (): HealthState => useSyncExternalStore((fn) => { listeners.add(fn); return () => listeners.delete(fn); }, () => state);

// ---- what a kitchen screen has on screen -------------------------------------------------------
interface Seen { orderId: string; sentAt: number }
let kitchen: { station: string; seen: Seen[] } | null = null;
let closing = false;
/** Orders the server has already been told this screen has. */
const told = new Set<string>();
const key = (s: Seen) => `${s.orderId}|${s.sentAt}`;
let soon: number | undefined;
/** The kitchen display says what it is showing (null when it is left). An order just arrived is reported at once, not at the next ten seconds. */
export function setKitchenScreen(k: { station: string; seen: Seen[] } | null): void {
  if (!k && kitchen) closing = true;
  kitchen = k;
  if (k ? k.seen.some((s) => !told.has(key(s))) : closing) { window.clearTimeout(soon); soon = window.setTimeout(() => void beat(), 300); }
}

/** A display that is only looked at: it reloads itself when stuck. Set by the queue screen; the kitchen display counts by itself. */
let displayOnly = false;
export const setDisplayOnly = (on: boolean) => { displayOnly = on; };

// ---- keeping the tablet awake ------------------------------------------------------------------
type Lock = { release: () => Promise<void> };
let lock: Lock | null = null;
let wantAwake = 0;
async function takeLock() {
  if (!wantAwake || lock || document.visibilityState !== "visible") return;
  try {
    const wl = (navigator as Navigator & { wakeLock?: { request: (t: "screen") => Promise<Lock & EventTarget> } }).wakeLock;
    if (!wl) return;
    const l = await wl.request("screen");
    lock = l;
    l.addEventListener("release", () => { if (lock === l) lock = null; });
  } catch { /* the browser said no (battery saver): nothing to do */ }
}
/** Keep the screen on while a display is up. Returns the function that lets it sleep again. */
export function keepAwake(): () => void {
  wantAwake++;
  void takeLock();
  return () => { wantAwake = Math.max(0, wantAwake - 1); if (!wantAwake) { void lock?.release().catch(() => undefined); lock = null; } };
}

// ---- instructions from the Devices screen ------------------------------------------------------
function itemsOnScreen(): number {
  try { return ["pos.bag", "pos.bag.practice"].reduce((n, k) => n + ((JSON.parse(localStorage.getItem(k) ?? "null") as { bag?: unknown[] } | null)?.bag?.length ?? 0), 0); } catch { return 0; }
}
const busy = () => !kitchen && !displayOnly && itemsOnScreen() > 0;
let carrying = false;
async function carryOut(c: DeviceCommand): Promise<void> {
  if (carrying) return;
  if (busy()) { if (state.waiting !== c) set({ waiting: c }); return; }
  carrying = true;
  // Say it is done first: after the reload this page no longer knows it was asked.
  try { await fetch("/api/device/beat", { method: "POST", headers: { "content-type": "application/json", ...deviceHeader() }, body: JSON.stringify({ done: c }) }); } catch { carrying = false; return; }
  if (c === "reinstall") { if (await reinstall((await serverVersion()) ?? appVersion(), true)) return; }
  location.reload();
}

// ---- a display that has stopped receiving ------------------------------------------------------
const openedAt = Date.now();
async function selfHeal(): Promise<void> {
  if (!kitchen && !displayOnly) return;
  const st = getSyncStatus();
  // Orders arriving through the shop's hub count: the screen is working.
  const last = Math.max(st.lastSyncAt ?? openedAt, st.lastLocalAt ?? 0);
  if (Date.now() - last < STUCK_MS) return;
  let lastReload = 0;
  try { lastReload = Number(sessionStorage.getItem(SS_RELOADED)) || 0; } catch { /* treat as never */ }
  if (Date.now() - lastReload < RELOAD_GAP_MS) return;
  // Only when the server answers: then it is this page that is stuck, and a reload brings it back. With no network it would not help.
  try {
    const c = new AbortController();
    const t = window.setTimeout(() => c.abort(), 5000);
    const r = await fetch("/version.json", { cache: "no-store", signal: c.signal });
    window.clearTimeout(t);
    if (!r.ok) return;
  } catch { return; }
  try { sessionStorage.setItem(SS_RELOADED, String(Date.now())); } catch { /* reload anyway */ }
  location.reload();
}

// ---- the check-in ------------------------------------------------------------------------------
let beating = false;
async function beat(): Promise<void> {
  const dev = getDeviceState();
  if (beating || !dev.token || needsEnrollment(dev) || isTraining()) return;
  beating = true;
  try {
    const k = kitchen;
    const fresh = k ? k.seen.filter((s) => !told.has(key(s))).slice(0, 200) : [];
    const body = k ? { kds: { station: k.station, seen: fresh } } : closing ? { kds: { closed: true } } : {};
    const r = await fetch("/api/device/beat", { method: "POST", headers: { "content-type": "application/json", ...deviceHeader() }, body: JSON.stringify(body), cache: "no-store" });
    if (!r.ok) return;
    if (!k) closing = false;
    for (const s of fresh) told.add(key(s));
    const j = (await r.json()) as { command?: DeviceCommand | null; covering?: Covering[] };
    const covering = k ? (j.covering ?? []) : [];
    if (JSON.stringify(covering) !== JSON.stringify(state.covering)) set({ covering });
    if (j.command === "reload" || j.command === "reinstall") void carryOut(j.command);
    else if (state.waiting) set({ waiting: null });
  } catch { /* offline: the next one will do */ } finally { beating = false; }
}

let started = false;
/** Called once when the app opens. */
export function startHealth(): void {
  if (started || typeof window === "undefined") return;
  started = true;
  window.setInterval(() => { void beat(); void selfHeal(); }, EVERY_MS);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") { void takeLock(); void beat(); } });
  window.setTimeout(() => void beat(), 1500);
}
