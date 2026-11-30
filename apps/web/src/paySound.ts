import { useSyncExternalStore } from "react";
import { formatMoney, spokenAmount } from "@pos/core";
import { authHeader, getToken } from "./auth";

/**
 * A bank payment says itself aloud: when the bank's PayNow email reaches the shop, a device with this switched on plays a chime and says
 * "PayNow received, twelve dollars and fifty cents". The server reads the email; this only asks it what has just arrived.
 *
 * A browser lets a page make sound only after someone has touched it, and only while the page is open. So the switch is per device, the first
 * touch after opening unlocks it, and a device with the app closed says nothing.
 */
const LS = "pos.paySound";
const EVERY_MS = 4000;

export interface PaySoundState {
  /** Switched on for this device. */
  on: boolean;
  /** Someone has touched the page since it opened, so the browser will let it make sound. */
  unlocked: boolean;
  /** This device has a voice at all (some browsers have none). */
  canSpeak: boolean;
  /** The server offers a stand-in for the bank (demonstrations only). */
  simulator: boolean;
  /** The last payment announced, for the line on screen. */
  last: { id: string; amountCents: number; at: number } | null;
}

let state: PaySoundState = {
  on: (() => { try { return localStorage.getItem(LS) !== "0"; } catch { return true; } })(),
  unlocked: false,
  canSpeak: typeof window !== "undefined" && "speechSynthesis" in window,
  simulator: false,
  last: null,
};
const listeners = new Set<() => void>();
const set = (p: Partial<PaySoundState>) => { state = { ...state, ...p }; listeners.forEach((f) => f()); };
export const usePaySound = (): PaySoundState => useSyncExternalStore((fn) => { listeners.add(fn); return () => listeners.delete(fn); }, () => state);

let audio: AudioContext | null = null;
function unlock() {
  try {
    audio ??= new AudioContext();
    void audio.resume();
    // Phones want the first speech to come from a touch as well; an empty one is enough.
    if (state.canSpeak) window.speechSynthesis.speak(new SpeechSynthesisUtterance(""));
    set({ unlocked: true });
  } catch { /* no sound on this device */ }
}

function chime() {
  const ac = audio;
  if (!ac) return;
  [1046.5, 1318.5, 1568].forEach((hz, i) => {
    const o = ac.createOscillator();
    const g = ac.createGain();
    const t0 = ac.currentTime + i * 0.14;
    o.type = "sine";
    o.frequency.value = hz;
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(0.4, t0 + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.45);
    o.connect(g).connect(ac.destination);
    o.start(t0);
    o.stop(t0 + 0.5);
  });
}

/** What is said for an amount. */
export const paySentence = (amountCents: number): string => `PayNow received. ${spokenAmount(amountCents)}.`;

// One after another: a second payment waits for the first to finish being said.
let busyUntil = 0;
/** Chime, then the amount. Returns false when this device cannot make sound yet (not touched since it opened). */
export function sayPayment(amountCents: number): boolean {
  if (!state.unlocked) return false;
  const wait = Math.max(0, busyUntil - Date.now());
  busyUntil = Date.now() + wait + 4500;
  window.setTimeout(() => {
    chime();
    if (!state.canSpeak) return;
    window.setTimeout(() => {
      try {
        const u = new SpeechSynthesisUtterance(paySentence(amountCents));
        u.lang = "en-SG";
        u.rate = 0.95;
        window.speechSynthesis.speak(u);
      } catch { /* no speech on this device */ }
    }, 600);
  }, wait);
  return true;
}

export function setPaySound(on: boolean) {
  try { localStorage.setItem(LS, on ? "1" : "0"); } catch { /* not kept */ }
  if (!on) try { window.speechSynthesis.cancel(); } catch { /* ignore */ }
  set({ on });
}

/** Ask the server's stand-in bank to send a payment: for the QR on screen, or of an amount with no order. Null when it went, else why not. */
export async function simulatePayment(o: { paymentId: string } | { amountCents: number }): Promise<string | null> {
  try {
    const r = await fetch("/api/payments/paynow/simulate", { method: "POST", headers: { "content-type": "application/json", ...authHeader() }, body: JSON.stringify(o) });
    if (r.ok) { void look(); return null; }
    return r.status === 404 ? "The simulated bank is not switched on for this server." : `The simulated payment was refused (${r.status}).`;
  } catch { return "Could not reach the server."; }
}

let cursor: string | null = null;
let looking = false;
let staffScreen = true;
/** The app says which screen is up: a customer-facing one (kiosk, shop, queue board, customer display) never announces the shop's takings. */
export const paySoundOnThisScreen = (ok: boolean) => { staffScreen = ok; };
const said = new Set<string>();
async function look() {
  if (looking || !staffScreen || !getToken()) return;
  looking = true;
  try {
    const r = await fetch(`/api/payments/paynow/heard${cursor ? `?after=${encodeURIComponent(cursor)}` : ""}`, { headers: authHeader(), cache: "no-store" });
    if (!r.ok) return;
    const j = (await r.json()) as { cursor: string; simulator?: boolean; payments: Array<{ id: string; amountCents: number }> };
    cursor = j.cursor;
    if (!!j.simulator !== state.simulator) set({ simulator: !!j.simulator });
    for (const p of j.payments) {
      if (said.has(p.id)) continue;
      said.add(p.id);
      set({ last: { id: p.id, amountCents: p.amountCents, at: Date.now() } });
      if (state.on) sayPayment(p.amountCents);
    }
  } catch { /* offline: nothing to say */ } finally { looking = false; }
}

/** The line shown with the sound, for a few seconds. */
export const payLine = (amountCents: number): string => `PayNow received ${formatMoney(amountCents)}`;

let started = false;
/** Called once when the app opens. Listens for the first touch, then asks the server every few seconds while someone is signed in. */
export function startPaySound(): void {
  if (started || typeof window === "undefined") return;
  started = true;
  window.addEventListener("pointerdown", unlock, { once: true });
  window.addEventListener("keydown", unlock, { once: true });
  window.setInterval(() => void look(), EVERY_MS);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") void look(); });
  void look();
}
