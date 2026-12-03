import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addMailbox } from "../src/mailboxes.js";
import { mailboxProblems, noteMailboxLook, plainMailboxFault, problemAtOutlet } from "../src/mailboxHealth.js";
import { loadPaynow, savePaynow, savePaynowOverride } from "../src/paynow.js";
import { startAlertWatchMulti, type AlertMailbox } from "../src/paynowMatcher.js";
import { startTestDb } from "./pg.js";
import type { Db } from "../src/db/pool.js";

/**
 * A PayNow alert mailbox that stops signing in (after the boss turned on two-step sign-in, a deleted app password, Rezein's Outlook
 * access removed): managers are told once, in plain words, and once more when it works again; the tills it serves show a warning.
 */
let db: Db; let stop: () => Promise<void>;
const env = { SECRETS_KEY: "ab".repeat(32) } as NodeJS.ProcessEnv;
let gmail = ""; let outlook = ""; let metro = "";
const told: string[] = [];
const deps = () => ({ db, merchantId: "s19", env, notify: async (t: string) => void told.push(t) });
const REFUSED = "AUTHENTICATIONFAILED Invalid credentials (Failure)";
const T0 = Date.parse("2026-12-04T06:00:00Z"); // 14:00 in Singapore
const min = (n: number) => T0 + n * 60_000;

beforeAll(async () => {
  ({ db, stop } = await startTestDb());
  const box = (label: string, username: string, host: string) => addMailbox(db, "s19", { label, kind: "imap", host, port: 993, username, password: "app-password" }, env).then((m) => m.id);
  gmail = await box("MBER Gmail", "soi19.mber.paynow@gmail.com", "imap.gmail.com");
  outlook = await box("MBER Outlook", "soi19.mber.paynow@outlook.com", "outlook.office365.com");
  metro = await box("Metropolis Gmail", "soi19.metropolis.paynow@gmail.com", "imap.gmail.com");
  const base = { proxyType: "uen", proxyValue: "201912345K", displayName: "SOI19 MBER", outletCode: "MB", ttlMinutes: 3, receivingAccountEnding: "0915", alertSender: "unialerts@uobgroup.com" };
  expect((await savePaynow(db, "s19", { ...base, mailboxId: gmail, backupMailboxId: outlook })).ok).toBe(true);
  expect((await savePaynowOverride(db, "s19", "METROPOLIS", { displayName: "SOI19 METROPOLIS", outletCode: "MP", receivingAccountEnding: "4471", mailboxId: metro }, env)).ok).toBe(true);
}, 120_000);
afterAll(async () => { await stop?.(); });

describe("a payment mailbox that stops signing in", () => {
  it("the cause in plain words", () => {
    expect(plainMailboxFault(REFUSED)).toMatch(/^the sign-in was refused/);
    expect(plainMailboxFault("getaddrinfo ENOTFOUND imap.gmail.com")).toBe("the mail server could not be reached");
  });

  it("is told once, after three failed reads over two minutes, with the other mailbox still covering; and once more when it works", async () => {
    told.length = 0;
    await noteMailboxLook(deps(), gmail, { ok: false, error: REFUSED }, min(0));
    await noteMailboxLook(deps(), gmail, { ok: false, error: REFUSED }, min(1));
    await noteMailboxLook(deps(), gmail, { ok: false, error: REFUSED }, min(1.5));
    expect(told).toEqual([]); // three reads, but not yet two minutes: a moment's trouble says nothing
    await noteMailboxLook(deps(), gmail, { ok: false, error: REFUSED }, min(2));
    expect(told).toHaveLength(1);
    expect(told[0]).toMatch(/^PayNow alert mailbox "MBER Gmail" \(soi19\.mber\.paynow@gmail\.com\) \(PayNow for SOI19 MBER\) cannot be read since 14:00: the sign-in was refused/);
    expect(told[0]).toContain('Payments are still confirmed from the other mailbox, "MBER Outlook", but there is no spare until this is fixed.');
    expect(told[0]).toContain("To fix: make a new app password (Gmail)");
    await noteMailboxLook(deps(), gmail, { ok: false, error: REFUSED }, min(20));
    expect(told).toHaveLength(1); // not again while it is the same problem
    const p = await mailboxProblems(db, "s19", env);
    expect(p).toEqual([{ mailboxId: gmail, label: "MBER Gmail", since: min(0), cause: expect.stringMatching(/^the sign-in was refused/), covered: true, base: true, outlets: [] }]);
    await noteMailboxLook(deps(), gmail, { ok: true }, min(30));
    expect(told[1]).toBe('PayNow alert mailbox "MBER Gmail" (soi19.mber.paynow@gmail.com) is working again. Payments are confirmed by themselves again.');
    expect(await mailboxProblems(db, "s19", env)).toEqual([]);
    const row = (await db.query("SELECT fail_count, failing_since, alerted_at, last_error FROM mailboxes WHERE id=$1", [gmail])).rows[0];
    expect(row).toMatchObject({ fail_count: 0, failing_since: null, alerted_at: null, last_error: null });
    const logged = (await db.query("SELECT action FROM audit_log WHERE merchant_id='s19' AND action LIKE 'paynow.mailbox%' ORDER BY id")).rows.map((r) => r.action);
    expect(logged).toEqual(["paynow.mailbox_down", "paynow.mailbox_back"]);
  });

  it("with no mailbox left for those payments, staff are told to check the customer's phone, and only that outlet's tills are warned", async () => {
    told.length = 0;
    for (const t of [0, 1, 3]) await noteMailboxLook(deps(), metro, { ok: false, error: "connect ETIMEDOUT" }, min(100 + t));
    expect(told[0]).toMatch(/"Metropolis Gmail" .*\(PayNow for SOI19 METROPOLIS\) cannot be read since 15:40: the mail server could not be reached\. PayNow payments are NOT being confirmed by themselves/);
    expect(told[0]).not.toContain("To fix");
    const p = await mailboxProblems(db, "s19", env);
    expect(p).toEqual([expect.objectContaining({ label: "Metropolis Gmail", covered: false, base: false, outlets: ["METROPOLIS"] })]);
    // Metropolis has its own Gmail and no second mailbox: it does not borrow MBER's Outlook, which never gets Metropolis's alerts.
    expect((await loadPaynow(db, "s19", env, "METROPOLIS"))?.backupMailboxId).toBeUndefined();
    expect((await loadPaynow(db, "s19", env, "MBER"))?.backupMailboxId).toBe(outlook);
    const own = new Set(["METROPOLIS"]);
    expect([problemAtOutlet(p[0]!, "METROPOLIS", own), problemAtOutlet(p[0]!, "MBER", own)]).toEqual([true, false]);
    await noteMailboxLook(deps(), metro, { ok: true }, min(110));
  });

  it("while no QR is showing, each mailbox is still signed in to now and then, so a broken one is known before anyone pays", async () => {
    const looks: string[] = [];
    let calls = 0;
    const broken: AlertMailbox = { fetch: async () => { calls++; throw new Error(REFUSED); } };
    let now = Date.now();
    const stopWatch = startAlertWatchMulti({
      db, merchantId: "nobody", now: () => now, apply: async () => false, liveMs: 15, checkEveryMs: 60_000,
      targets: async () => [{ key: "box1", mailbox: broken, configs: [{ alertSender: "unialerts@uobgroup.com" } as never] }],
      onLook: async (key, r) => void looks.push(`${key}:${r.ok ? "ok" : "failed"}`),
    });
    await new Promise((r) => setTimeout(r, 120));
    expect(looks).toEqual([]); // nothing due yet
    now += 61_000;
    await new Promise((r) => setTimeout(r, 120));
    expect(looks).toEqual(["box1:failed"]); // one check, not one per tick
    expect(calls).toBe(1);
    stopWatch();
  });
});
