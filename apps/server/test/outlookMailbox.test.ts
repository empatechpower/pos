import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ImapCred } from "../src/imapMailbox.js";
import { addMailbox, listMailboxes, openMailbox, plainProblem } from "../src/mailboxes.js";
import { awaitApproval, OutlookMailbox, outlookSettings, startDeviceCode, type OutlookSecret } from "../src/outlookMailbox.js";
import { unseal, secretKey } from "../src/secrets.js";
import { startTestDb } from "./pg.js";
import type { Db } from "../src/db/pool.js";

/**
 * An Outlook.com mailbox, read with Microsoft's own sign-in and never a password. Microsoft is a stand-in here: this proves what we
 * send and what we do with each answer, not that Microsoft accepts it. That needs a real mailbox (cli.ts add-outlook-mailbox).
 */
const json = (status: number, body: object) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const env = { SECRETS_KEY: "cd".repeat(32), OUTLOOK_CLIENT_ID: "app-123" } as NodeJS.ProcessEnv;
const settings = outlookSettings(env)!;
/** A mail server stand-in that remembers how it was signed in to. */
function fakeImap() {
  const creds: ImapCred[] = [];
  const factory = (c: ImapCred) => { creds.push(c); return { connect: async () => undefined, getMailboxLock: async () => ({ release: () => undefined }), search: async () => [], fetch: async function* () {}, logout: async () => undefined } as never; };
  return { creds, factory };
}

describe("Outlook.com: the settings and the approval", () => {
  it("is off until Rezein's Microsoft app id is set, and uses the usual values for a personal account unless told otherwise", () => {
    expect(outlookSettings({} as NodeJS.ProcessEnv)).toBeNull();
    expect(settings).toEqual({ clientId: "app-123", authority: "consumers", scope: "https://outlook.office.com/IMAP.AccessAsUser.All offline_access", host: "outlook.office365.com" });
    expect(outlookSettings({ OUTLOOK_CLIENT_ID: "x", OUTLOOK_AUTHORITY: "common", OUTLOOK_IMAP_HOST: "imap-mail.outlook.com", OUTLOOK_IMAP_SCOPE: "s offline_access" } as NodeJS.ProcessEnv)).toEqual({ clientId: "x", authority: "common", scope: "s offline_access", host: "imap-mail.outlook.com" });
  });

  it("asks Microsoft for a code, waits while the owner signs in, and comes back with the lasting token", async () => {
    const calls: Array<{ url: string; body: URLSearchParams }> = [];
    const answers = [json(200, { device_code: "dev-1", user_code: "ABCD-EFGH", verification_uri: "https://microsoft.com/devicelogin", expires_in: 900, interval: 5 }),
      json(400, { error: "authorization_pending" }), json(400, { error: "slow_down" }), json(200, { access_token: "at", refresh_token: "rt-first", expires_in: 3600 })];
    const doFetch = (async (url: string, init: RequestInit) => { calls.push({ url, body: new URLSearchParams(String(init.body)) }); return answers.shift()!; }) as unknown as typeof fetch;
    const d = await startDeviceCode(settings, doFetch);
    expect(d).toMatchObject({ userCode: "ABCD-EFGH", verificationUri: "https://microsoft.com/devicelogin", intervalSeconds: 5 });
    expect(calls[0]!.url).toBe("https://login.microsoftonline.com/consumers/oauth2/v2.0/devicecode");
    expect(Object.fromEntries(calls[0]!.body)).toEqual({ client_id: "app-123", scope: settings.scope });
    const waits: number[] = [];
    expect(await awaitApproval(settings, d, { doFetch, sleep: async (ms) => void waits.push(ms) })).toBe("rt-first");
    expect(waits).toEqual([5000, 5000, 10000]); // Microsoft said slow down: we did
    expect(Object.fromEntries(calls[1]!.body)).toEqual({ grant_type: "urn:ietf:params:oauth:grant-type:device_code", client_id: "app-123", device_code: "dev-1" });
    // Nothing a person typed anywhere: no password is in any request.
    expect(JSON.stringify(calls.map((c) => [...c.body.keys()]))).not.toMatch(/password/i);
  });

  it("says so plainly when the owner declines, the code runs out, or Microsoft refuses", async () => {
    const d = { deviceCode: "dev", userCode: "X", verificationUri: "u", expiresInSeconds: 900, intervalSeconds: 5 };
    const once = (r: Response) => ({ doFetch: (async () => r) as unknown as typeof fetch, sleep: async () => undefined });
    await expect(awaitApproval(settings, d, once(json(400, { error: "authorization_declined" })))).rejects.toThrow("The sign-in was declined.");
    await expect(awaitApproval(settings, d, once(json(400, { error: "expired_token" })))).rejects.toThrow("The code ran out before it was used.");
    await expect(awaitApproval(settings, d, once(json(200, { access_token: "at" })))).rejects.toThrow(/offline_access/);
    await expect(startDeviceCode(settings, (async () => json(400, { error: "invalid_scope", error_description: "The scope is not valid" })) as unknown as typeof fetch)).rejects.toThrow(/Microsoft refused to start the sign-in: The scope is not valid/);
  });
});

describe("Outlook.com: reading the mailbox", () => {
  const secret: OutlookSecret = { ...settings, refreshToken: "rt-1" };

  it("signs in to the mail server with a short-lived token, never a password, and reuses the token until it is nearly out", async () => {
    const imap = fakeImap();
    let clock = 1_000_000; let asked = 0;
    const doFetch = (async (url: string, init: RequestInit) => { asked++; const b = new URLSearchParams(String(init.body)); expect(url).toBe("https://login.microsoftonline.com/consumers/oauth2/v2.0/token"); expect(b.get("grant_type")).toBe("refresh_token"); expect(b.get("refresh_token")).toBe("rt-1"); return json(200, { access_token: `at-${asked}`, expires_in: 3600 }); }) as unknown as typeof fetch;
    const box = new OutlookMailbox("soi19.mber.paynow@outlook.com", secret, { factory: imap.factory, doFetch, now: () => clock });
    await box.fetch({ sender: "unialerts@uobgroup.com", afterMs: 0 });
    await box.fetch({ sender: "unialerts@uobgroup.com", afterMs: 0 });
    expect(asked).toBe(1);
    expect(imap.creds[0]).toEqual({ host: "outlook.office365.com", port: 993, user: "soi19.mber.paynow@outlook.com", pass: "", accessToken: "at-1" });
    clock += 3600_000; // an hour on: a new one
    await box.fetch({ sender: "unialerts@uobgroup.com", afterMs: 0 });
    expect(asked).toBe(2);
    expect(imap.creds[2]!.accessToken).toBe("at-2");
  });

  it("an approval that has lapsed is reported as a sign-in problem, in our own words", async () => {
    const box = new OutlookMailbox("a@outlook.com", secret, { factory: fakeImap().factory, doFetch: (async () => json(400, { error: "invalid_grant", error_description: "AADSTS70000: account details here" })) as unknown as typeof fetch });
    const err = await box.fetch({ sender: "x", afterMs: 0 }).catch((e) => e);
    expect(err.authenticationFailed).toBe(true);
    expect(err.message).not.toMatch(/AADSTS|account details/);
    expect(plainProblem(err)).toMatch(/sign|password|log/i);
  });
});

describe("Outlook.com: kept like any other mailbox", () => {
  let db: Db; let stop: () => Promise<void>;
  beforeAll(async () => { ({ db, stop } = await startTestDb()); }, 120_000);
  afterAll(async () => { await stop?.(); });

  it("the approval is stored sealed, and a token Microsoft replaces is stored in its place", async () => {
    await expect(addMailbox(db, "bp", { label: "x", kind: "outlook", username: "a@outlook.com" }, env)).rejects.toThrow(/approval from Microsoft/);
    const m = await addMailbox(db, "bp", { label: "MBER Outlook", kind: "outlook", username: "soi19.mber.paynow@outlook.com", outlook: { ...settings, refreshToken: "rt-1" } }, env);
    expect(m).toMatchObject({ kind: "outlook", host: "outlook.office365.com", port: 993, username: "soi19.mber.paynow@outlook.com" });
    expect((await listMailboxes(db, "bp")).map((x) => x.kind)).toEqual(["outlook"]);
    const stored = async () => { const r = (await db.query("SELECT secret_enc FROM mailboxes WHERE id=$1", [m.id])).rows[0].secret_enc as string; return { raw: r, open: JSON.parse(unseal(r, secretKey(env)!)!) as OutlookSecret }; };
    expect((await stored()).raw).not.toContain("rt-1"); // not readable in the database
    expect((await stored()).open.refreshToken).toBe("rt-1");
    // Reading it: Microsoft answers with a new lasting token, which replaces the old one.
    const real = globalThis.fetch;
    globalThis.fetch = (async () => json(200, { access_token: "at", refresh_token: "rt-2", expires_in: 3600 })) as unknown as typeof fetch;
    try {
      const imap = fakeImap();
      const box = await openMailbox(db, "bp", m.id, imap.factory, env);
      await box!.fetch({ sender: "unialerts@uobgroup.com", afterMs: 0 });
      expect(imap.creds[0]).toMatchObject({ user: "soi19.mber.paynow@outlook.com", accessToken: "at", pass: "" });
    } finally { globalThis.fetch = real; }
    expect((await stored()).open.refreshToken).toBe("rt-2");
  });
});
