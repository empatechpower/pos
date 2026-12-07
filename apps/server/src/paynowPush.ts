import { timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { WatchTarget } from "./paynowMatcher.js";

/**
 * PayNow alerts the moment they arrive (PayNow spec section 6, Phase 2): Gmail tells the server "this mailbox has new mail" through Google
 * Cloud Pub/Sub, and the mailbox is read right then, in place of waiting for the next timed look.
 *
 * The message from Google is only ever a nudge. Nothing in it is believed: the server answers it by reading the mailbox itself, exactly as a
 * timed look does (same sender check, same DKIM/SPF/DMARC check, same matching). So a forged nudge can cause one extra look and nothing
 * else, and a nudge that never arrives costs nothing either: the timed looks carry on underneath as before.
 *
 * A mailbox read with a password (IMAP) needs none of that: the mail server itself says when mail arrives, over a connection kept
 * open to it (imapMailbox.ts `listen`, started by `startMailboxListen` below). That is on by itself, with nothing to set up.
 *
 * The Google way needs, on the server: GMAIL_PUSH_TOPIC (the Pub/Sub topic's full name) and GMAIL_PUSH_TOKEN (a long random word that is part of the
 * address Google posts to). Without both it is off. It is for mailboxes signed in to through Google's own sign-in (kind "gmail", and the
 * server's own Gmail), which have no connection of their own to wait on.
 */
const listeners = new Set<(address: string) => void>();

/** Be told when Google says a mailbox has new mail. One server process serves every merchant, so each merchant listens and picks out its own. */
export function onGmailPush(fn: (address: string) => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

export const pushTopic = (env: NodeJS.ProcessEnv): string | null => {
  const t = (env.GMAIL_PUSH_TOPIC ?? "").trim();
  return /^projects\/[^/\s]+\/topics\/[^/\s]+$/.test(t) && pushToken(env) ? t : null;
};
const pushToken = (env: NodeJS.ProcessEnv): string | null => {
  const t = (env.GMAIL_PUSH_TOKEN ?? "").trim();
  return t.length >= 24 ? t : null;
};

function tokenOk(env: NodeJS.ProcessEnv, given: unknown): boolean {
  const want = pushToken(env);
  if (!want || typeof given !== "string") return false;
  const a = Buffer.from(given), b = Buffer.from(want);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** The mailbox a Pub/Sub message is about, lower case. Null when it is not one of Gmail's. */
export function pushedAddress(body: unknown): string | null {
  try {
    const data = (body as { message?: { data?: unknown } })?.message?.data;
    if (typeof data !== "string" || data.length > 4000) return null;
    const j = JSON.parse(Buffer.from(data, "base64").toString("utf8")) as { emailAddress?: unknown };
    return typeof j.emailAddress === "string" && /^[^\s@]+@[^\s@]+$/.test(j.emailAddress) ? j.emailAddress.toLowerCase() : null;
  } catch { return null; }
}

/** Where Google posts to. Always answered at once and without detail, so Google never retries and a stranger learns nothing. */
export function registerGmailPush(app: FastifyInstance, env: NodeJS.ProcessEnv) {
  app.post<{ Querystring: { token?: string } }>("/api/paynow/gmail-push", async (req, reply) => {
    if (!pushToken(env)) return reply.code(404).send({ error: "not_found" });
    if (!tokenOk(env, req.query.token)) return reply.code(403).send({ error: "forbidden" });
    const address = pushedAddress(req.body);
    if (address) for (const fn of listeners) { try { fn(address); } catch { /* one merchant's trouble is not another's */ } }
    return reply.code(204).send();
  });
}

/**
 * Ask Gmail to tell us about new mail in every mailbox that can be asked, now and once a day after (Gmail forgets after seven days).
 * `mine` is filled with the addresses that are being watched, for picking out this merchant's nudges.
 */
export function startGmailWatch(o: { topic: string; targets: () => Promise<WatchTarget[]>; mine: Set<string>; everyMs?: number; log?: (line: string) => void }): () => void {
  const log = o.log ?? ((l: string) => console.log(l));
  const told = new Map<string, string>();
  const say = (key: string, line: string) => { if (told.get(key) !== line) { told.set(key, line); log(line); } };
  let stopped = false;
  const ask = async () => {
    const now = new Set<string>();
    for (const t of await o.targets()) {
      if (!t.mailbox.watch) continue;
      try {
        const w = await t.mailbox.watch(o.topic);
        now.add(w.address.toLowerCase());
        say(t.key, `[paynow] instant alerts are on for ${w.address}`);
      } catch (e) {
        // Not being told at once is not a fault a cashier needs to hear of: the timed looks still find the payment.
        say(t.key, `[paynow] instant alerts could not be switched on for mailbox ${t.key} (timed looks carry on): ${String((e as Error)?.message ?? e).slice(0, 160)}`);
      }
    }
    if (stopped) return;
    o.mine.clear();
    for (const a of now) o.mine.add(a);
  };
  void ask().catch(() => undefined);
  const timer = setInterval(() => { void ask().catch(() => undefined); }, o.everyMs ?? 24 * 3_600_000);
  timer.unref?.();
  return () => { stopped = true; clearInterval(timer); };
}

/**
 * Keep a listening connection to every mailbox that can listen (see the top of this file), and ask for a look when one speaks.
 * Which mailboxes are in use is looked at again every few minutes: one that was added starts being listened to, one that was removed
 * or edited stops.
 */
export function startMailboxListen(o: { targets: () => Promise<WatchTarget[]>; onMail: () => void; everyMs?: number }): () => void {
  const open = new Map<object, () => void>();
  let stopped = false;
  const sync = async () => {
    const now = new Set<object>();
    for (const t of await o.targets()) {
      if (!t.mailbox.listen) continue;
      now.add(t.mailbox);
      if (!stopped && !open.has(t.mailbox)) open.set(t.mailbox, t.mailbox.listen(o.onMail));
    }
    for (const [mailbox, stop] of open) if (!now.has(mailbox)) { stop(); open.delete(mailbox); }
  };
  void sync().catch(() => undefined);
  const timer = setInterval(() => { void sync().catch(() => undefined); }, o.everyMs ?? 5 * 60_000);
  timer.unref?.();
  return () => { stopped = true; clearInterval(timer); for (const stop of open.values()) stop(); open.clear(); };
}
