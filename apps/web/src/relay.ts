import type { OrderEvent } from "@pos/core";
import { deviceHeader } from "./device";
import { allEvents, deviceId, getMeta, ingestRelayed, setMeta } from "./db";

/**
 * The shop's hub passes orders between the shop's own devices when the internet is down (developer package B-3). While the server can be
 * reached, each device learns where the hub's relay is on the shop's network and the outlet's key, and keeps them. From then on a till
 * hands every order it takes to the relay as well as to the server, and every device takes from the relay what the others handed in. So a
 * kitchen screen keeps receiving orders with no internet. The server stays the record: each device still sends it its own orders.
 *
 * Reaching the relay: a page loaded over https may not call an http address on the local network, so in a plain browser this works only
 * on the device the hub itself runs on (127.0.0.1) or where the app was opened over http. Inside the Rezein Android app the call goes
 * through the app (RezeinNative.relay), which has no such limit.
 */
const LS = "pos.relay";
const TIMEOUT_MS = 3000;
/** With the server reachable, a relay that did not answer is not tried again for this long. */
const QUIET_RETRY_MS = 30_000;
const LEARN_EVERY_MS = 5 * 60_000;

interface Where { url: string; key: string; hubName?: string }
const read = (): Where | null => { try { const w = JSON.parse(localStorage.getItem(LS) ?? "null") as Where | null; return w?.url && w.key ? w : null; } catch { return null; } };

let learntAt = 0;
/** Ask the server where the outlet's relay is (while it can be reached), and keep the answer for when it cannot. */
export async function learnRelay(): Promise<void> {
  if (Date.now() - learntAt < LEARN_EVERY_MS) return;
  try {
    const r = await fetch("/api/hub/relay", { headers: deviceHeader(), cache: "no-store" });
    if (!r.ok) return;
    learntAt = Date.now();
    const j = (await r.json()) as { url: string | null; key?: string; hubName?: string };
    if (j.url && j.key) localStorage.setItem(LS, JSON.stringify({ url: j.url, key: j.key, hubName: j.hubName }));
    else localStorage.removeItem(LS);
  } catch { /* offline: what was learnt before stands */ }
}

type Native = { relay?: (id: string, method: string, url: string, key: string, body: string) => void };
const native = (): Native | undefined => (window as unknown as { RezeinNative?: Native }).RezeinNative;
const waiting = new Map<string, (r: { status: number; text: string }) => void>();
// The Android app answers a relay call by calling this with the same id.
(window as unknown as { __rezeinRelay?: (id: string, status: number, text: string) => void }).__rezeinRelay = (id, status, text) => { waiting.get(id)?.({ status, text }); waiting.delete(id); };

/** Can a page from this address call that one? (https pages may only call http on this same device.) */
const reachableFromHere = (url: string) => location.protocol === "http:" || /^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(url);

async function call(w: Where, method: "GET" | "POST", path: string, body?: object, timeoutMs = TIMEOUT_MS): Promise<unknown | null> {
  const n = native();
  if (n?.relay) {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const answer = new Promise<{ status: number; text: string }>((ok) => { waiting.set(id, ok); window.setTimeout(() => { if (waiting.delete(id)) ok({ status: 0, text: "" }); }, timeoutMs + 1000); });
    try { n.relay(id, method, w.url + path, w.key, body ? JSON.stringify(body) : ""); } catch { return null; }
    const a = await answer;
    if (a.status !== 200) return null;
    try { return JSON.parse(a.text); } catch { return null; }
  }
  if (!reachableFromHere(w.url)) return null;
  const c = new AbortController();
  const t = window.setTimeout(() => c.abort(), timeoutMs);
  try {
    const r = await fetch(w.url + path, { method, headers: { "x-relay-key": w.key, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: c.signal, cache: "no-store" });
    return r.ok ? await r.json() : null;
  } catch { return null; } finally { window.clearTimeout(t); }
}

let failedAt = 0;
let busy = false;
/**
 * One exchange with the relay: hand in this device's own orders it has not had yet, take what the other devices handed in.
 * Returns true when the relay answered. `serverUp` only decides how soon a relay that is not answering is tried again.
 */
export async function relayPass(serverUp: boolean): Promise<boolean> {
  const w = read();
  if (!w || busy) return false;
  if (serverUp && Date.now() - failedAt < QUIET_RETRY_MS) return false;
  busy = true;
  try {
    // Hand in: this device's own events, newer than the last ones the relay took. (The relay keeps each event once, by its id.)
    const handedTs = (await getMeta<number>("relayHandedTs")) ?? Date.now() - 12 * 3600_000;
    const me = deviceId();
    const mine = (await allEvents()).filter((e) => e.deviceId === me && e.ts >= handedTs);
    if (mine.length) {
      const pushed = await call(w, "POST", "/relay/push", { events: mine });
      if (!pushed) { failedAt = Date.now(); return false; }
      await setMeta("relayHandedTs", Math.max(...mine.map((e) => e.ts)));
    }
    // Take: what any device handed in since last time.
    const after = (await getMeta<number>(`relaySeq:${w.url}`)) ?? 0;
    const pulled = (await call(w, "GET", `/relay/pull?after=${after}`)) as { events: Array<{ seq: number; event: OrderEvent }>; latestSeq: number } | null;
    if (!pulled) { failedAt = Date.now(); return false; }
    const theirs = pulled.events.map((x) => x.event).filter((e) => e.deviceId !== me);
    if (theirs.length) await ingestRelayed(theirs);
    await setMeta(`relaySeq:${w.url}`, pulled.events.length ? pulled.events[pulled.events.length - 1]!.seq : Math.min(after, pulled.latestSeq));
    failedAt = 0;
    return true;
  } catch { failedAt = Date.now(); return false; } finally { busy = false; }
}

/** The relay this device knows of, for the screens that say so. */
export const knownRelay = (): { hubName: string } | null => { const w = read(); return w ? { hubName: w.hubName ?? "Hub" } : null; };

/**
 * Ask the hub to print a ticket this till made itself (offlinePrint.ts). The answer can take as long as the printer's handshake.
 * Null when the hub could not be reached.
 */
export async function relayPrint(job: { host: string; port: number; via?: "network" | "usb" | "bluetooth"; handshake: boolean; payloadBase64: string }): Promise<{ ok: boolean; acknowledged?: boolean; error?: string; ambiguous?: boolean; needsPerson?: boolean } | null> {
  const w = read();
  if (!w) return null;
  return (await call(w, "POST", "/relay/print", { host: job.host, port: job.port, ...(job.via && job.via !== "network" ? { via: job.via } : {}), handshake: job.handshake, payloadBase64: job.payloadBase64 }, 70_000)) as { ok: boolean; acknowledged?: boolean; error?: string; ambiguous?: boolean; needsPerson?: boolean } | null;
}
