// First: a shop opened at its path address (/sgd/soi19/mber) must be set up before any other module reads the address or saved data.
import { BASE, appPath, atBase } from "./base";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { registerSW } from "virtual:pwa-register";
import { App } from "./App";
import { TrainingBanner } from "./views/TrainingBanner";
import { adoptLegacyHash, installLinkHandler } from "./nav";
import { checkForUpdate, isBehind, markBehind, markUpdateReady, reinstall, serverVersion, setRegistration, setUpdater } from "./pwaUpdate";
import { UpdateBar } from "./views/UpdateBar";
import { showShopInTab } from "./tabIdentity";
import "./styles.css";

adoptLegacyHash();
const page = appPath();
// The kiosk installs as its own app that opens on /kiosk; everything else installs from the default manifest. At a shop's path
// address the manifest is asked for there too, and the server makes the installed app open at that address (index.ts).
if (page === "/kiosk" || page.startsWith("/kiosk/")) {
  const link = document.querySelector<HTMLLinkElement>('link[rel="manifest"]') ?? document.head.appendChild(Object.assign(document.createElement("link"), { rel: "manifest" }));
  link.href = atBase("/manifest-kiosk.webmanifest");
} else if (page === "/display" || page.startsWith("/display/")) {
  const link = document.querySelector<HTMLLinkElement>('link[rel="manifest"]');
  if (link) link.href = atBase("/manifest-display.webmanifest");
} else if (BASE) {
  const link = document.querySelector<HTMLLinkElement>('link[rel="manifest"]');
  if (link) link.href = atBase("/manifest.webmanifest");
}
installLinkHandler();
showShopInTab();
const onKiosk = page === "/kiosk" || page.startsWith("/kiosk/");
// The customer's own pages (shop, pair, display, queue) take a new version at once; the till's staff screens and the kiosk wait to be told.
// (A shop's own address with no page after it, rezein.com/sgd/soi19/mber, is its ordering page.)
const staffScreen = !/^\/(shop|pair|display|queue|kiosk|soundbox)(\/|$)/.test(page) && !(BASE && page === "/");
/**
 * When a new version may be taken without asking. The owner's rule (decision Q17) is that a till is never restarted under someone in the
 * middle of their work: that still holds, and then the notice waits for "Update now". But a reload, or opening the app, with nothing on the
 * order on screen, or a till nobody is signed in to, takes the new version at once: there is nothing to interrupt, and a reload that kept
 * showing the old version looked to everyone like a caching fault.
 */
const loadedAt = Date.now();
function itemsOnScreen(): number {
  try { return ["pos.bag", "pos.bag.practice"].reduce((n, k) => n + ((JSON.parse(localStorage.getItem(k) ?? "null") as { bag?: unknown[] } | null)?.bag?.length ?? 0), 0); } catch { return 0; }
}
function safeToUpdateNow(openedWithinMs = 20_000): boolean {
  if (itemsOnScreen() > 0) return false;
  const justOpened = Date.now() - loadedAt < openedWithinMs;
  const nobodySignedIn = !localStorage.getItem("pos.token");
  return justOpened || nobodySignedIn;
}
// A new version asks whether this page handles updates itself (public/sw-takeover.js). Saying yes keeps the rule above; an old copy of the
// app cannot answer, and the new version then takes over from it.
navigator.serviceWorker?.addEventListener("message", (e) => { if ((e.data as { type?: string } | null)?.type === "rezein-handles-updates?") e.ports[0]?.postMessage(true); });
const updateSW = registerSW({
  immediate: true,
  onNeedRefresh() {
    if (!onKiosk && staffScreen && safeToUpdateNow()) return void updateSW(true);
    if (onKiosk || staffScreen) markUpdateReady(); else void updateSW(true);
  },
  onRegisteredSW(_url, reg) {
    if (!reg) return;
    setRegistration(reg);
    // A kiosk checks every ten minutes; a till every fifteen, and whenever it comes back to the foreground.
    window.setInterval(() => { void checkForUpdate(); void selfCheck(); }, (onKiosk ? 10 : 15) * 60_000);
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") { void checkForUpdate(); void selfCheck(); } });
  },
});
setUpdater(updateSW);

/**
 * The app's own check, alongside the browser's: is the server on a newer version than this copy (/version.json)? The browser's updater
 * gets the first go (onNeedRefresh above). A copy it still has not reached after 20 seconds, which happened on phones that kept an old
 * copy for days, reinstalls itself from the server when that interrupts no one (nothing on the order, and nobody signed in or the app only
 * just opened); a till in use shows Update now instead, which then reinstalls. Customer pages reinstall at once.
 */
let selfChecking = false;
async function selfCheck(): Promise<void> {
  if (selfChecking || !navigator.onLine) return;
  selfChecking = true;
  try {
    const v = await serverVersion();
    if (!isBehind(v)) return;
    const quietAtStart = safeToUpdateNow(60_000);
    await checkForUpdate();
    await new Promise((r) => setTimeout(r, 20_000));
    if ((await navigator.serviceWorker?.getRegistration())?.waiting) return; // the browser's updater has it: onNeedRefresh decides
    if (!staffScreen && !onKiosk) { void reinstall(v); return; }
    if (!onKiosk && quietAtStart && itemsOnScreen() === 0) { void reinstall(v); return; }
    markBehind(v);
  } finally { selfChecking = false; }
}
window.setTimeout(() => void selfCheck(), 3_000);
// To see the update notice on a device without waiting for a real update: open any staff page with ?preview=update on its address.
if (staffScreen && new URLSearchParams(location.search).get("preview") === "update") markUpdateReady();
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
    <TrainingBanner />
    {staffScreen && !onKiosk && <UpdateBar />}
  </StrictMode>,
);
