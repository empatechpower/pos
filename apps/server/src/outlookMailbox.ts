import { ImapMailbox, realImap, type ImapFactory } from "./imapMailbox.js";
import type { AlertMailbox } from "./paynowMatcher.js";
import type { RawAlert } from "./paynowAlert.js";

/**
 * Reading a mailbox at Outlook.com. Microsoft no longer accepts a password from a mail reader for these accounts (since 16 Sept 2024):
 * the mailbox's owner approves us once, on Microsoft's own page, and we keep the token that approval gives. Nobody's Microsoft
 * password is ever typed into Rezein, shown to us, or stored.
 *
 * The approval uses Microsoft's "device code" way: we ask Microsoft for a short code, the owner opens microsoft.com/devicelogin,
 * types it and signs in to that mailbox, and Microsoft then hands us a refresh token. From it we get a short-lived access token
 * whenever the mailbox is read, and sign in to the mail server with that (XOAUTH2).
 *
 * It needs an app registration of ours with Microsoft (OUTLOOK_CLIENT_ID), set to allow personal Microsoft accounts and "public
 * client flows", with the permission to read mail over IMAP. Which Microsoft address, permission wording and mail server a personal
 * account needs has differed between accounts in practice, so all three can be changed without a new build (see `outlookSettings`).
 * NOT YET TRIED against a real Outlook.com mailbox: `cli.ts add-outlook-mailbox` reads the mailbox once at the end to prove it.
 */
export interface OutlookSecret { clientId: string; refreshToken: string; authority: string; scope: string; host: string }
export interface OutlookSettings { clientId: string; authority: string; scope: string; host: string }

/** Where Microsoft's sign-in and the mail server are, from the server's settings, with the usual values for a personal account. */
export function outlookSettings(env: NodeJS.ProcessEnv): OutlookSettings | null {
  const clientId = env.OUTLOOK_CLIENT_ID?.trim();
  if (!clientId) return null;
  return {
    clientId,
    authority: env.OUTLOOK_AUTHORITY?.trim() || "consumers",
    scope: env.OUTLOOK_IMAP_SCOPE?.trim() || "https://outlook.office.com/IMAP.AccessAsUser.All offline_access",
    host: env.OUTLOOK_IMAP_HOST?.trim() || "outlook.office365.com",
  };
}
const base = (authority: string) => `https://login.microsoftonline.com/${encodeURIComponent(authority)}/oauth2/v2.0`;
const form = (o: Record<string, string>) => ({ method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(o).toString() });

export interface DeviceCode { deviceCode: string; userCode: string; verificationUri: string; expiresInSeconds: number; intervalSeconds: number }
/** Ask Microsoft for a code the mailbox's owner types at microsoft.com/devicelogin. */
export async function startDeviceCode(s: OutlookSettings, doFetch: typeof fetch = fetch): Promise<DeviceCode> {
  const r = await doFetch(`${base(s.authority)}/devicecode`, form({ client_id: s.clientId, scope: s.scope }));
  const j = (await r.json().catch(() => ({}))) as Record<string, unknown>;
  if (!r.ok || typeof j.device_code !== "string") throw new Error(`Microsoft refused to start the sign-in: ${String(j.error_description ?? j.error ?? r.status).slice(0, 200)}`);
  return { deviceCode: j.device_code, userCode: String(j.user_code), verificationUri: String(j.verification_uri ?? "https://microsoft.com/devicelogin"), expiresInSeconds: Number(j.expires_in) || 900, intervalSeconds: Number(j.interval) || 5 };
}

/** Wait for the owner to approve. Resolves with the refresh token, or rejects when they decline or the code runs out. */
export async function awaitApproval(s: OutlookSettings, d: DeviceCode, o: { doFetch?: typeof fetch; sleep?: (ms: number) => Promise<void>; now?: () => number } = {}): Promise<string> {
  const doFetch = o.doFetch ?? fetch;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((ok) => setTimeout(ok, ms)));
  const now = o.now ?? Date.now;
  const until = now() + d.expiresInSeconds * 1000;
  let wait = d.intervalSeconds * 1000;
  while (now() < until) {
    await sleep(wait);
    const r = await doFetch(`${base(s.authority)}/token`, form({ grant_type: "urn:ietf:params:oauth:grant-type:device_code", client_id: s.clientId, device_code: d.deviceCode }));
    const j = (await r.json().catch(() => ({}))) as Record<string, unknown>;
    if (r.ok && typeof j.refresh_token === "string") return j.refresh_token;
    if (j.error === "authorization_pending") continue;
    if (j.error === "slow_down") { wait += 5000; continue; }
    if (r.ok) throw new Error("Microsoft approved the sign-in but gave no lasting token. The app registration must ask for offline_access.");
    throw new Error(j.error === "authorization_declined" ? "The sign-in was declined." : j.error === "expired_token" ? "The code ran out before it was used." : `Microsoft refused the sign-in: ${String(j.error_description ?? j.error ?? r.status).slice(0, 200)}`);
  }
  throw new Error("The code ran out before it was used.");
}

/**
 * Reads the mailbox: a fresh access token when the last one is nearly out, then the same reading as any other mailbox. Microsoft may
 * give a new refresh token each time; `onRotate` is told, so the stored one stays the one that works.
 */
export class OutlookMailbox implements AlertMailbox {
  private token: { value: string; until: number } | null = null;
  constructor(private user: string, private secret: OutlookSecret, private o: { factory?: ImapFactory; doFetch?: typeof fetch; onRotate?: (next: OutlookSecret) => Promise<void>; now?: () => number } = {}) {}

  private async accessToken(): Promise<string> {
    const now = (this.o.now ?? Date.now)();
    if (this.token && this.token.until - now > 60_000) return this.token.value;
    const r = await (this.o.doFetch ?? fetch)(`${base(this.secret.authority)}/token`, form({ grant_type: "refresh_token", client_id: this.secret.clientId, refresh_token: this.secret.refreshToken, scope: this.secret.scope }));
    const j = (await r.json().catch(() => ({}))) as Record<string, unknown>;
    if (!r.ok || typeof j.access_token !== "string") {
      // Said in our own words: Microsoft's message can carry account details.
      throw Object.assign(new Error(j.error === "invalid_grant" ? "authentication: the Outlook sign-in has lapsed or was withdrawn; approve it again" : "authentication: Microsoft did not renew the Outlook sign-in"), { authenticationFailed: true });
    }
    this.token = { value: j.access_token, until: now + (Number(j.expires_in) || 3600) * 1000 };
    if (typeof j.refresh_token === "string" && j.refresh_token !== this.secret.refreshToken) {
      this.secret = { ...this.secret, refreshToken: j.refresh_token };
      await this.o.onRotate?.(this.secret).catch(() => undefined);
    }
    return this.token.value;
  }

  async fetch(q: { sender: string; afterMs: number }): Promise<RawAlert[]> {
    const accessToken = await this.accessToken();
    return new ImapMailbox({ host: this.secret.host, port: 993, user: this.user, pass: "", accessToken }, this.o.factory ?? realImap).fetch(q);
  }
}
