import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addMailbox } from "../src/mailboxes.js";
import { savePaynow } from "../src/paynow.js";
import { parseUobAlert, type RawAlert } from "../src/paynowAlert.js";
import { pairedIdentity, processAlertFor } from "../src/paynowMatcher.js";
import { cleanPaynowConfig } from "../src/paynowQr.js";
import { watchTargets } from "../src/paynowWatch.js";
import { startTestDb } from "./pg.js";
import type { Db } from "../src/db/pool.js";

/**
 * Two mailboxes for one outlet's bank alerts, Gmail and Outlook (TengSern, 2 Dec 2026). UOB's alert has no transaction number, so the
 * same alert in two mailboxes is two different emails: it must still be one payment, and two real payments that read exactly the
 * same must still be two.
 */
let db: Db; let stop: () => Promise<void>;
const env = { SECRETS_KEY: "ab".repeat(32) } as NodeJS.ProcessEnv;
let gmail = ""; let outlook = "";
const cfg = () => { const c = cleanPaynowConfig({ proxyType: "uen", proxyValue: "201912345K", displayName: "SOI19 MBER", outletCode: "MB", ttlMinutes: 2, receivingAccountEnding: "0915", alertSender: "unialerts@uobgroup.com", mailboxId: gmail, backupMailboxId: outlook }); if (!c.ok) throw new Error(c.error); return c.config; };
/** UOB's email, as it reads. `at` is the email's own time; the body's time is to the minute. */
const uob = (id: string, cents: number, at: Date, remarks = "-"): RawAlert => {
  const sg = new Date(at.getTime() + 8 * 3600_000);
  const stamp = `${String(sg.getUTCDate()).padStart(2, "0")} ${["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"][sg.getUTCMonth()]} ${sg.getUTCFullYear()}, ${String(sg.getUTCHours()).padStart(2, "0")}:${String(sg.getUTCMinutes()).padStart(2, "0")}`;
  return { id, from: "UOB <unialerts@uobgroup.com>", subject: "Incoming Funds Received", date: at.toUTCString(), authResults: "mx; dkim=pass; spf=pass; dmarc=pass", body: `Your SGD account ending 0915 received SGD ${(cents / 100).toFixed(2)} on ${stamp}. Ref1: - Ref2: - Remarks: ${remarks}. Do not reply to this email.` };
};
const none = async () => false; // no order to put the money on: every alert goes to the unassigned pool, where it can be counted
const pair = (key: string, backupOnly: boolean, since: number) => ({ since, backupOnly });
const read = (mailbox: string, backupOnly: boolean, since: number, raw: RawAlert) => processAlertFor(db, "bp", [cfg()], raw, none, (a) => pairedIdentity(db, "bp", mailbox, pair(mailbox, backupOnly, since), a));
const counted = async (cents: number) => Number((await db.query("SELECT count(*) FROM payment_alerts WHERE merchant_id='bp' AND amount_cents=$1", [cents])).rows[0].count);

beforeAll(async () => {
  ({ db, stop } = await startTestDb());
  gmail = (await addMailbox(db, "bp", { label: "MBER Gmail", kind: "imap", host: "imap.gmail.com", port: 993, username: "soi19.mber.paynow@gmail.com", password: "app-password" }, env)).id;
  outlook = (await addMailbox(db, "bp", { label: "MBER Outlook", kind: "imap", host: "outlook.office365.com", port: 993, username: "soi19.mber.paynow@outlook.com", password: "unused" }, env)).id;
}, 120_000);
afterAll(async () => { await stop?.(); });

describe("one outlet, two alert mailboxes", () => {
  // On the minute: the two copies of one alert carry the bank's own time, which is the same text in both. Built from a clock that is
  // mid-minute, a copy made a second later could read as the next minute, which a real pair of emails never does.
  const since = Math.floor((Date.now() - 3600_000) / 60_000) * 60_000;
  const t = (mins: number, secs = 0) => new Date(since + mins * 60_000 + secs * 1000);

  it("UOB's alert has no number of its own and says when, to the minute", () => {
    const a = parseUobAlert(uob("imap:x:1", 1250, t(10)))!;
    expect(a).toMatchObject({ amountCents: 1250, accountEnding: "0915", noBankNumber: true });
    expect(a.bankTime).toMatch(/^\d{2} [A-Z]{3} \d{4}, \d{2}:\d{2}$/);
  });

  it("the same alert in both mailboxes is one payment, whichever is read first", async () => {
    expect(await read(gmail, false, since, uob("imap:gmail:1", 1250, t(10, 5)))).not.toBe("duplicate");
    expect(await read(outlook, true, since, uob("imap:outlook:7", 1250, t(10, 6)))).toBe("duplicate"); // a different email, a second later
    expect(await counted(1250)).toBe(1);
    expect(await read(outlook, true, since, uob("imap:outlook:8", 880, t(11)))).not.toBe("duplicate"); // Outlook first this time
    expect(await read(gmail, false, since, uob("imap:gmail:2", 880, t(11, 3)))).toBe("duplicate");
    expect(await counted(880)).toBe(1);
    // Reading a mailbox again (the watcher restarts) changes nothing.
    expect(await read(gmail, false, since, uob("imap:gmail:1", 1250, t(10, 5)))).toBe("duplicate");
    expect(await read(outlook, true, since, uob("imap:outlook:7", 1250, t(10, 6)))).toBe("duplicate");
    expect(await counted(1250)).toBe(1);
  });

  it("two real payments that read exactly the same are two payments, not one and its copy", async () => {
    // Two customers pay S$7.50 in the same minute. Each mailbox gets two emails that say the same thing.
    await read(gmail, false, since, uob("imap:gmail:10", 750, t(20, 10)));
    await read(outlook, true, since, uob("imap:outlook:20", 750, t(20, 11)));
    await read(outlook, true, since, uob("imap:outlook:21", 750, t(20, 40)));
    await read(gmail, false, since, uob("imap:gmail:11", 750, t(20, 41)));
    expect(await counted(750)).toBe(2);
    // The same amount a minute later is a third.
    await read(gmail, false, since, uob("imap:gmail:12", 750, t(21, 5)));
    await read(outlook, true, since, uob("imap:outlook:22", 750, t(21, 6)));
    expect(await counted(750)).toBe(3);
    // Different remarks in the same minute are different payments.
    await read(gmail, false, since, uob("imap:gmail:13", 750, t(21, 30), "TABLE 4"));
    await read(outlook, true, since, uob("imap:outlook:23", 750, t(21, 31), "TABLE 4"));
    expect(await counted(750)).toBe(4);
  });

  it("an outage at either provider loses nothing and adds nothing", async () => {
    // Google is down: only Outlook has these two.
    await read(outlook, true, since, uob("imap:outlook:30", 330, t(30, 1)));
    await read(outlook, true, since, uob("imap:outlook:31", 330, t(30, 20)));
    expect(await counted(330)).toBe(2);
    // Google comes back and delivers them late: still two.
    await read(gmail, false, since, uob("imap:gmail:30", 330, t(30, 1)));
    await read(gmail, false, since, uob("imap:gmail:31", 330, t(30, 20)));
    expect(await counted(330)).toBe(2);
    // Outlook misses one that Gmail has: both of Gmail's count.
    await read(gmail, false, since, uob("imap:gmail:40", 440, t(40, 1)));
    await read(gmail, false, since, uob("imap:gmail:41", 440, t(40, 30)));
    await read(outlook, true, since, uob("imap:outlook:40", 440, t(40, 31)));
    expect(await counted(440)).toBe(2);
  });

  it("alerts from before the second mailbox was added keep the names they were counted under, and are passed over in the second", async () => {
    const old = new Date(since - 600_000);
    // Counted the old way, by its email, before the pair existed.
    expect(await processAlertFor(db, "bp", [cfg()], uob("imap:gmail:0", 990, old), none)).not.toBe("duplicate");
    // Read again now that the mailbox is one of a pair: the same payment.
    expect(await read(gmail, false, since, uob("imap:gmail:0", 990, old))).toBe("duplicate");
    // The copy sitting in the second mailbox from before is not a new payment.
    expect(await read(outlook, true, since, uob("imap:outlook:0", 990, old))).toBe("duplicate");
    expect(await counted(990)).toBe(1);
  });

  it("the watcher reads both mailboxes for the outlet, and remembers since when they have been a pair", async () => {
    expect(cleanPaynowConfig({ proxyType: "uen", proxyValue: "201912345K", displayName: "X", outletCode: "MB", backupMailboxId: outlook })).toMatchObject({ ok: false }); // a second needs a first
    expect(cleanPaynowConfig({ proxyType: "uen", proxyValue: "201912345K", displayName: "X", outletCode: "MB", mailboxId: gmail, backupMailboxId: gmail })).toMatchObject({ ok: false });
    expect((await savePaynow(db, "bp", cfg())).ok).toBe(true);
    const fake = () => ({ connect: async () => undefined, getMailboxLock: async () => ({ release: () => undefined }), search: async () => [], fetch: async function* () {}, logout: async () => undefined }) as never;
    const targets = await watchTargets(db, "bp", { defaultMailbox: null, imapFactory: fake, env })();
    expect(targets.map((x) => x.key).sort()).toEqual([gmail, outlook].sort());
    const g = targets.find((x) => x.key === gmail)!; const o = targets.find((x) => x.key === outlook)!;
    expect(g.pair).toMatchObject({ backupOnly: false }); expect(o.pair).toMatchObject({ backupOnly: true });
    expect(Math.abs(g.pair!.since - Date.now())).toBeLessThan(60_000);
    // The second mailbox is taken away later: the first goes on naming payments the same way, from the same moment.
    const { backupMailboxId: _gone, ...single } = cfg();
    await savePaynow(db, "bp", single);
    const again = await watchTargets(db, "bp", { defaultMailbox: null, imapFactory: fake, env })();
    expect(again.map((x) => x.key)).toEqual([gmail]);
    expect(again[0]!.pair).toEqual({ since: g.pair!.since, backupOnly: false });
  });
});
