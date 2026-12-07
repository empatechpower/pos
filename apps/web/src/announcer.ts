import { useSyncExternalStore } from "react";
import { spokenAmount, spokenAmountZh } from "@pos/core";

/**
 * Every sound the app makes about a payment goes through here (Virtual Soundbox handbook 4.1: one announcer, never speech calls
 * scattered through the screens). Inside the Rezein Android app it uses the app's own voice (`soundboxNative`), which needs no tap
 * and keeps working with the screen off. In a browser it uses the browser's voice, which is silent until someone has touched the
 * page once: so a browser must show "Tap to enable sound", and `unlocked` says whether that has happened.
 */
export type ChimeKind = "success" | "error" | "new_qr";
interface Native {
  speak?: (text: string, lang: string) => void;
  chime?: (kind: string) => void;
  setVolumeToMax?: () => void;
  keepAwake?: (on: boolean) => void;
  getDeviceInfo?: () => string;
}
const native = (): Native | undefined => (typeof window === "undefined" ? undefined : (window as unknown as { soundboxNative?: Native }).soundboxNative);
export const hasNativeVoice = (): boolean => typeof native()?.speak === "function";

interface State { unlocked: boolean; canSpeak: boolean }
let state: State = { unlocked: hasNativeVoice(), canSpeak: hasNativeVoice() || (typeof window !== "undefined" && "speechSynthesis" in window) };
const listeners = new Set<() => void>();
const set = (p: Partial<State>) => { state = { ...state, ...p }; listeners.forEach((f) => f()); };
export const useAnnouncer = (): State => useSyncExternalStore((fn) => { listeners.add(fn); return () => listeners.delete(fn); }, () => state);
export const announcerState = (): State => state;

let audio: AudioContext | null = null;
/** Call from a touch or a key press: from then on the browser lets the page make sound. Nothing to do inside the Android app. */
export function unlockSound(): void {
  if (hasNativeVoice()) return set({ unlocked: true });
  try {
    audio ??= new AudioContext();
    void audio.resume();
    // Phones want the first speech to come from a touch as well; an empty one is enough.
    if ("speechSynthesis" in window) window.speechSynthesis.speak(new SpeechSynthesisUtterance(""));
    set({ unlocked: true });
  } catch { /* no sound on this device */ }
}

const NOTES: Record<ChimeKind, number[]> = { success: [1046.5, 1318.5, 1568], error: [392, 311.1], new_qr: [880] };
/** A short tone. Returns false when this device cannot make sound yet. */
export function chime(kind: ChimeKind = "success", volume = 1): boolean {
  const n = native();
  if (n?.chime) { try { n.chime(kind); return true; } catch { return false; } }
  const ac = audio;
  if (!ac || !state.unlocked) return false;
  NOTES[kind].forEach((hz, i) => {
    const o = ac.createOscillator();
    const g = ac.createGain();
    const t0 = ac.currentTime + i * 0.14;
    o.type = "sine";
    o.frequency.value = hz;
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(Math.max(0.001, 0.4 * volume), t0 + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.45);
    o.connect(g).connect(ac.destination);
    o.start(t0);
    o.stop(t0 + 0.5);
  });
  return true;
}

/** Say a sentence. Resolves true when it was handed to a voice, false when there is none (the caller then falls back to something visible). */
export function speak(text: string, o: { lang?: string; volume?: number; rate?: number } = {}): boolean {
  const n = native();
  if (n?.speak) { try { n.setVolumeToMax?.(); n.speak(text, o.lang ?? "en-SG"); return true; } catch { return false; } }
  if (!state.unlocked || !("speechSynthesis" in window)) return false;
  try {
    const u = new SpeechSynthesisUtterance(text);
    u.lang = o.lang ?? "en-SG";
    u.rate = o.rate ?? 0.95;
    u.volume = Math.max(0, Math.min(1, o.volume ?? 1));
    window.speechSynthesis.speak(u);
    return true;
  } catch { return false; }
}

/**
 * What is said for a payment (handbook 8.3). Always starts "PayNow received." so staff can tell it from a till's beep across a noisy
 * shop. The amount is spelt out by us, never left to the voice to read from figures (voices read "12.50" differently).
 */
export function paymentSentence(amountCents: number): string {
  const a = spokenAmount(amountCents);
  return `PayNow received. ${a.charAt(0).toUpperCase()}${a.slice(1)}.`;
}
/** The same in Mandarin ("PayNow 收款，十二元五角。"), or null when it must be said in English: an amount the wording is not written for. */
export function paymentSentenceZh(amountCents: number): string | null {
  const a = spokenAmountZh(amountCents);
  return a ? `PayNow 收款，${a}。` : null;
}
/** Can this device speak Mandarin? The Rezein app's voice is asked to; a browser must have a Chinese voice installed. */
function hasZhVoice(): boolean {
  if (hasNativeVoice()) return true;
  try { const v = window.speechSynthesis.getVoices(); return v.some((x) => /^(zh|cmn)/i.test(x.lang)); } catch { return false; }
}

// One after another: a second payment waits for the first to finish being said.
let busyUntil = 0;
/**
 * Chime, then the amount; with `twice`, the amount once more a second later (noisy shops). Returns false when no voice could be used:
 * the caller must then show it (three chimes are tried, and the success screen stays longer).
 */
export function announcePayment(amountCents: number, o: { volume?: number; twice?: boolean; lang?: "en" | "zh" } = {}): boolean {
  if (!state.unlocked && !hasNativeVoice()) return false;
  const volume = (o.volume ?? 100) / 100;
  // Mandarin only when the shop chose it, the amount has wording, and this device has a Chinese voice; otherwise English, never wrong.
  const zh = o.lang === "zh" && hasZhVoice() ? paymentSentenceZh(amountCents) : null;
  const text = zh ?? paymentSentence(amountCents);
  const lang = zh ? "zh-CN" : "en-SG";
  const wait = Math.max(0, busyUntil - Date.now());
  const each = 4500;
  busyUntil = Date.now() + wait + each * (o.twice ? 2 : 1);
  let spoke = state.canSpeak;
  window.setTimeout(() => {
    chime("success", volume);
    window.setTimeout(() => {
      if (!speak(text, { volume, lang })) { chime("success", volume); window.setTimeout(() => chime("success", volume), 700); }
      else if (o.twice) window.setTimeout(() => speak(text.replace(/^PayNow received\. |^PayNow 收款，/, ""), { volume, lang }), each - 600);
    }, 600);
  }, wait);
  if (!hasNativeVoice() && !("speechSynthesis" in window)) spoke = false;
  return spoke;
}

/** Keep the screen on (inside the Android app; a browser uses its own wake lock, see health.ts). */
export function nativeKeepAwake(on: boolean): void { try { native()?.keepAwake?.(on); } catch { /* not in the app */ } }
export function deviceInfo(): string { try { return native()?.getDeviceInfo?.() ?? navigator.userAgent; } catch { return navigator.userAgent; } }
