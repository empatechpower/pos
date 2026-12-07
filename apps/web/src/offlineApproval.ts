import { authHeader } from "./auth";

/**
 * Manager approval with no connection (promotion handbook section 10: every case must also pass with the device offline after a sync).
 *
 * The server never tells a till anyone's PIN, and a till must not hold something a PIN can be worked back from. So a till only learns an
 * approver at the moment they type their PIN on it while it is online (an approval, or their own sign-in) and the server says the PIN is
 * right. It then keeps a deliberately incomplete check: 10 bits of a slow hash. That is enough to turn away a wrong PIN 1023 times in
 * 1024, and too little to tell which PIN it was: about a thousand six-digit PINs fit any stored check. Wrong tries are counted and lock
 * that approver on this till for a few minutes. Every approval given this way is reported to the server at the next sync and written to
 * the audit log as given offline.
 */
const LS = "pos.approvers";
const LS_QUEUE = "pos.offlineApprovals";
const KEEP_DAYS = 30;
const MAX_WRONG = 5;
const LOCK_MS = 5 * 60_000;
const ITERATIONS = 150_000;
const BITS = 10;

interface Entry { code: string; id: string; name: string; perms: string[]; salt: string; check: number; at: number; wrong?: number; lockedUntil?: number }
export interface OfflineApproval { approvedBy: string; approverName: string; permission: string; purpose: string; at: number }

const read = (): Entry[] => { try { return JSON.parse(localStorage.getItem(LS) ?? "[]") as Entry[]; } catch { return []; } };
const write = (e: Entry[]) => localStorage.setItem(LS, JSON.stringify(e));
const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** The first 10 bits of PBKDF2-SHA256(code + PIN). Null where the browser has no crypto (an insecure page): then nothing is kept. */
async function shortCheck(code: string, pin: string, salt: Uint8Array): Promise<number | null> {
  try {
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(`${code}\n${pin}`), "PBKDF2", false, ["deriveBits"]);
    const bits = new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: salt as BufferSource, iterations: ITERATIONS }, key, 16));
    return ((bits[0]! << 8) | bits[1]!) >> (16 - BITS);
  } catch {
    return null;
  }
}

/** The server has just accepted this person's PIN on this till: remember them for `perms`, so they can approve here when it is offline. */
export async function rememberApprover(code: string, pin: string, who: { id: string; name: string }, perms: readonly string[]): Promise<void> {
  const c = code.trim().toLowerCase();
  if (!c || !pin || !perms.length) return;
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const check = await shortCheck(c, pin, salt);
  if (check === null) return;
  const all = read().filter((e) => Date.now() - e.at < KEEP_DAYS * 86_400_000);
  const was = all.find((e) => e.code === c);
  write([...all.filter((e) => e.code !== c), { code: c, id: who.id, name: who.name, perms: [...new Set([...(was?.id === who.id ? was.perms : []), ...perms])], salt: b64(salt), check, at: Date.now() }]);
}

/** Drop approvers the server no longer lists (left, switched off, or no longer allowed), and narrow the rest to what they may still approve. */
export function pruneApprovers(valid: ReadonlyArray<{ id: string; code?: string; perms: string[] }>): void {
  write(read().flatMap((e) => { const v = valid.find((x) => x.id === e.id || x.code?.toLowerCase() === e.code); const perms = v ? e.perms.filter((p) => v.perms.includes(p)) : []; return perms.length ? [{ ...e, perms }] : []; }));
}

/** Check a manager's code and PIN on this device alone. Only someone this till has seen approve or sign in while online can pass. */
export async function approveOffline(code: string, pin: string, permission: string, purpose: string): Promise<{ ok: true; approver: { id: string; name: string } } | { ok: false; error: string }> {
  const c = code.trim().toLowerCase();
  const all = read();
  const e = all.find((x) => x.code === c && Date.now() - x.at < KEEP_DAYS * 86_400_000);
  if (!e) return { ok: false, error: "No connection, and this manager has not approved or signed in on this till before, so their PIN cannot be checked here. Ask a manager who has, or try again when the till is back online." };
  if (!e.perms.includes(permission)) return { ok: false, error: "No connection, and this till has not seen that person allow this kind of thing before. Ask another manager, or try again when the till is back online." };
  if ((e.lockedUntil ?? 0) > Date.now()) return { ok: false, error: "That manager is locked out on this till for a few minutes after too many wrong PINs." };
  const got = await shortCheck(c, pin, unb64(e.salt));
  if (got === null) return { ok: false, error: "This device cannot check a PIN without a connection." };
  if (got !== e.check) {
    const wrong = (e.wrong ?? 0) + 1;
    write(all.map((x) => (x === e ? { ...e, wrong: wrong >= MAX_WRONG ? 0 : wrong, ...(wrong >= MAX_WRONG ? { lockedUntil: Date.now() + LOCK_MS } : {}) } : x)));
    return { ok: false, error: "That manager code or PIN is not right." };
  }
  write(all.map((x) => (x === e ? { ...e, wrong: 0, lockedUntil: undefined } : x)));
  const q = queued();
  localStorage.setItem(LS_QUEUE, JSON.stringify([...q, { approvedBy: e.id, approverName: e.name, permission, purpose: purpose.slice(0, 60), at: Date.now() } satisfies OfflineApproval].slice(-200)));
  return { ok: true, approver: { id: e.id, name: e.name } };
}

let prunedAt = 0;
const queued = (): OfflineApproval[] => { try { return JSON.parse(localStorage.getItem(LS_QUEUE) ?? "[]") as OfflineApproval[]; } catch { return []; } };

/** Back online: tell the server what was approved offline (it goes into the audit log), and learn who may still approve. */
export async function syncApprovals(): Promise<void> {
  if (!authHeader().authorization) return;
  const q = queued();
  try {
    if (q.length) {
      const r = await fetch("/api/approvals/offline", { method: "POST", headers: { "content-type": "application/json", ...authHeader() }, body: JSON.stringify({ approvals: q }) });
      if (r.ok) localStorage.setItem(LS_QUEUE, JSON.stringify(queued().slice(q.length)));
    }
    if (!read().length || Date.now() - prunedAt < 600_000) return;
    prunedAt = Date.now();
    const r = await fetch("/api/approvers", { headers: authHeader() });
    if (r.ok) pruneApprovers(((await r.json()) as { approvers: Array<{ id: string; code?: string; perms: string[] }> }).approvers);
  } catch {
    // still offline: it waits
  }
}
