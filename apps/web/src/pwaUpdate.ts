import { useSyncExternalStore } from "react";

/**
 * A till in use is never restarted under someone (TengSern, Q17): a new version waits and the staff screens show a quiet notice until the cashier
 * taps Update now. With nothing to interrupt (main.tsx, safeToUpdateNow) it is taken at once. The kiosk holds it for a quiet start screen. The
 * app asks for a new version when it opens, every 15 minutes, and when it comes back to the foreground: through the browser's updater, and
 * also by reading /version.json itself, so a copy whose browser never notices the new version still finds out and can reinstall.
 */
let pending = false;
let dismissed = false;
let apply: (reload?: boolean) => Promise<void> = async () => undefined;
let registration: ServiceWorkerRegistration | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export const setUpdater = (fn: (reload?: boolean) => Promise<void>) => { apply = fn; };
export const setRegistration = (r: ServiceWorkerRegistration) => { registration = r; };
export const markUpdateReady = () => { pending = true; dismissed = false; emit(); };
/** "Later": the notice goes away until the next check finds it still waiting. */
export const dismissUpdate = () => { dismissed = true; emit(); };
/**
 * The version the server has now, from /version.json (never cached), or null when it cannot be read (offline, or an older server).
 * This does not depend on the browser noticing a new service worker, which on some phones did not happen for days.
 */
export async function serverVersion(): Promise<string | null> {
  try {
    const r = await fetch("/version.json", { cache: "no-store" });
    if (!r.ok) return null;
    const j = (await r.json()) as { version?: unknown };
    return typeof j.version === "string" ? j.version : null;
  } catch { return null; }
}
export const isBehind = (v: string | null): v is string => !!v && appVersion() !== "dev" && v !== appVersion();
/** The newer version the server reported, when this copy is behind it. */
let behindTarget: string | null = null;
export const markBehind = (v: string) => { behindTarget = v; markUpdateReady(); };

const LS_REINSTALLED = "pos.reinstalledFor";
/**
 * Reinstall from the server without the browser's updater: forget the service worker and its cached copy of the app, then reload, so the page
 * comes straight from the server. Orders, the sign-in and settings live elsewhere on the device and are kept. Done by itself at most once for
 * any one version, so a server answering oddly can never set off a reload loop; Update now (by hand) may always try.
 */
export async function reinstall(target: string, byHand = false): Promise<boolean> {
  try { if (!byHand && localStorage.getItem(LS_REINSTALLED) === target) return false; localStorage.setItem(LS_REINSTALLED, target); } catch { /* still reinstall */ }
  try { for (const r of (await navigator.serviceWorker?.getRegistrations()) ?? []) await r.unregister(); } catch { /* nothing registered */ }
  try { for (const k of await caches.keys()) await caches.delete(k); } catch { /* no caches */ }
  location.reload();
  return true;
}

/** Update now: the waiting version when the browser has one; otherwise, when this copy is behind, a reinstall from the server. */
export const applyUpdate = () => {
  if (registration?.waiting || !behindTarget) return void apply(true);
  void reinstall(behindTarget, true);
};
export const useUpdatePending = () => useSyncExternalStore((cb) => { listeners.add(cb); return () => { listeners.delete(cb); }; }, () => pending);
export const useUpdateNotice = () => useSyncExternalStore((cb) => { listeners.add(cb); return () => { listeners.delete(cb); }; }, () => pending && !dismissed);

/** Ask the server whether a newer version exists. Resolves true when one is now waiting. */
export async function checkForUpdate(): Promise<boolean> {
  try { await registration?.update(); } catch { /* offline: the version check below fails quietly too */ }
  const v = await serverVersion();
  if (isBehind(v) && !registration?.waiting) behindTarget = v;
  if (pending) { dismissed = false; emit(); }
  return pending;
}
export const appVersion = (): string => (typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "dev");
