import type { Db } from "./db/pool.js";
import type { ImapFactory } from "./imapMailbox.js";
import { openMailbox } from "./mailboxes.js";
import { allPaynowConfigs } from "./paynow.js";
import type { AlertMailbox, WatchTarget } from "./paynowMatcher.js";
import type { PaynowConfig } from "./paynowQr.js";

/**
 * Which mailboxes to read, and which PayNow setups each one serves. A setup names its saved mailbox; one that names none uses the server's own
 * (the Gmail in its environment), when there is one. Setups that share a mailbox are read together, so it is looked at once. A setup may
 * name a second mailbox at another provider; both are then read, and a payment that arrives in both is counted once.
 */
export function watchTargets(db: Db, merchantId: string, o: { defaultMailbox: AlertMailbox | null; imapFactory?: ImapFactory; env?: NodeJS.ProcessEnv; onUnopenable?: (key: string) => Promise<void> }): () => Promise<WatchTarget[]> {
  // A saved mailbox is opened once and reused (a Gmail login keeps its short-lived token), until it is edited.
  const opened = new Map<string, { stamp: string; mailbox: AlertMailbox | null }>();
  return async () => {
    const groups = new Map<string, WatchTarget>();
    const open = async (key: string): Promise<AlertMailbox | null> => {
      if (key === "default") return o.defaultMailbox;
      const stamp = String((await db.query("SELECT updated_at::text AS u FROM mailboxes WHERE merchant_id=$1 AND id=$2", [merchantId, key])).rows[0]?.u ?? "");
      const hit = opened.get(key);
      if (hit && hit.stamp === stamp) return hit.mailbox;
      const mailbox = stamp ? await openMailbox(db, merchantId, key, o.imapFactory, o.env) : null;
      opened.set(key, { stamp, mailbox });
      return mailbox;
    };
    const join = async (key: string, config: PaynowConfig) => {
      let t = groups.get(key);
      if (!t) {
        const mailbox = await open(key);
        // A saved mailbox whose password cannot be opened here is a mailbox that cannot be read: said, not skipped in silence.
        if (!mailbox) { if (key !== "default") await o.onUnopenable?.(key).catch(() => undefined); return; }
        t = { key, mailbox, configs: [] };
        groups.set(key, t);
      }
      t.configs.push(config);
    };
    const mains = new Set<string>();
    const paired = new Set<string>();
    for (const { config } of await allPaynowConfigs(db, merchantId, o.env ?? process.env)) {
      const main = config.mailboxId ?? "default";
      await join(main, config);
      mains.add(main);
      // A second mailbox the bank sends the same alerts to is read as well; from then on both name a payment the same way.
      if (config.backupMailboxId && config.mailboxId) { await join(config.backupMailboxId, config); paired.add(main); paired.add(config.backupMailboxId); }
    }
    for (const key of paired) {
      const t = groups.get(key);
      if (!t) continue;
      // The moment a mailbox first becomes one of a pair is kept for good: alerts before it keep the names they were counted under.
      const r = await db.query("UPDATE mailboxes SET pair_since = COALESCE(pair_since, now()) WHERE merchant_id=$1 AND id=$2 RETURNING extract(epoch from pair_since)*1000 AS since", [merchantId, key]);
      if (r.rows[0]) t.pair = { since: Number(r.rows[0].since), backupOnly: !mains.has(key) };
    }
    // A mailbox that was once one of a pair keeps naming payments that way, so taking the second mailbox away changes nothing already counted.
    for (const [key, t] of groups) {
      if (t.pair || key === "default") continue;
      const r = await db.query("SELECT extract(epoch from pair_since)*1000 AS since FROM mailboxes WHERE merchant_id=$1 AND id=$2 AND pair_since IS NOT NULL", [merchantId, key]);
      if (r.rows[0]) t.pair = { since: Number(r.rows[0].since), backupOnly: false };
    }
    return [...groups.values()];
  };
}
