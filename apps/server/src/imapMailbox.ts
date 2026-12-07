import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import type { RawAlert } from "./paynowAlert.js";
import type { AlertMailbox } from "./paynowMatcher.js";

/** What the reader needs from an IMAP connection. The real one is ImapFlow; tests hand in a stand-in. */
export interface ImapLike {
  connect(): Promise<void>;
  getMailboxLock(path: string): Promise<{ release(): void }>;
  search(query: { from: string; since: Date }, opts: { uid: true }): Promise<number[] | false>;
  fetch(range: number[], query: { source: true; uid: true }, opts: { uid: true }): AsyncIterable<{ uid: number; source?: Buffer }>;
  logout(): Promise<void>;
}
/** `accessToken`, when given, signs in the newer way (XOAUTH2) in place of the password: what Outlook.com requires. */
export interface ImapCred { host: string; port: number; user: string; pass: string; accessToken?: string }
export type ImapFactory = (c: ImapCred) => ImapLike;

export const realImap: ImapFactory = (c) =>
  new ImapFlow({ host: c.host, port: c.port, secure: c.port === 993, auth: c.accessToken ? { user: c.user, accessToken: c.accessToken } : { user: c.user, pass: c.pass }, logger: false, socketTimeout: 20_000, greetingTimeout: 15_000, connectionTimeout: 15_000 }) as unknown as ImapLike;

const strip = (h: string) => h.replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();

/**
 * What waiting for new mail needs from an IMAP connection (the real one is ImapFlow, which sits in IMAP's own "IDLE" while nothing else
 * is asked of it and says `exists` when the inbox grows).
 */
export interface ImapListener {
  connect(): Promise<void>;
  mailboxOpen(path: string): Promise<unknown>;
  on(event: "exists" | "close" | "error", fn: (...a: unknown[]) => void): unknown;
  logout(): Promise<void>;
}
export type ImapListenFactory = (c: ImapCred) => ImapListener;
/** A connection kept open to be told of new mail: the wait is renewed every four minutes, so a server or router that drops quiet connections does not. */
export const realImapListen: ImapListenFactory = (c) =>
  new ImapFlow({ host: c.host, port: c.port, secure: c.port === 993, auth: { user: c.user, pass: c.pass }, logger: false, maxIdleTime: 4 * 60_000, socketTimeout: 6 * 60_000, greetingTimeout: 15_000, connectionTimeout: 15_000 }) as unknown as ImapListener;

/** One raw email turned into what the matcher reads. Authentication-Results is the receiving server's own verdict on DKIM, SPF and DMARC. */
export async function rawToAlert(source: Buffer, id: string): Promise<RawAlert> {
  const m = await simpleParser(source);
  const auth = m.headers.get("authentication-results");
  const authText = Array.isArray(auth) ? auth.map((x) => (typeof x === "string" ? x : (x as { value?: string }).value ?? "")).join(" ; ") : typeof auth === "string" ? auth : (auth as { value?: string } | undefined)?.value ?? "";
  return { id, from: m.from?.text ?? "", subject: m.subject ?? "", date: m.date ? m.date.toUTCString() : "", authResults: authText, body: m.text?.trim() || (typeof m.html === "string" ? strip(m.html) : "") };
}

/** Reads a merchant's alert mailbox over IMAP (any provider; with Gmail, an app password). Only mail from the bank's sender is fetched, newest few. */
export class ImapMailbox implements AlertMailbox {
  /**
   * `listenFactory`: how the connection that waits for new mail is made. Left out, it is the real one when the reading connection is the
   * real one, and none otherwise (a test's stand-in mailbox never reaches out to a real mail server).
   */
  constructor(private cred: ImapCred, private factory: ImapFactory = realImap, private listenFactory: ImapListenFactory | null = factory === realImap ? realImapListen : null) {
    if (this.listenFactory) this.listen = (onMail, o = {}) => this.wait(onMail, o.retryMs ?? 5_000);
  }

  /**
   * Be told the moment mail lands in the inbox (PayNow spec section 6, Phase 2, for a mailbox read with a password): one connection is
   * kept open and the mail server speaks when the inbox grows. It only ever says "look now"; the reading and every check are the timed
   * look's own. A connection that drops is made again (after 5 seconds, then longer, up to a minute), and a look is asked for then too,
   * for anything that arrived in between. Nothing here reports a fault: the timed looks carry on and report a mailbox that cannot be read.
   */
  listen?: (onMail: () => void, o?: { retryMs?: number }) => () => void;

  private wait(onMail: () => void, retryMs: number): () => void {
    let stopped = false;
    let client: ImapListener | null = null;
    let timer: NodeJS.Timeout | undefined;
    let pause = retryMs;
    const again = () => {
      if (stopped || timer) return;
      timer = setTimeout(() => { timer = undefined; void open(true); }, pause);
      timer.unref?.();
      pause = Math.min(pause * 2, Math.max(retryMs, 60_000));
    };
    const open = async (afterGap: boolean) => {
      if (stopped) return;
      const c = this.listenFactory!(this.cred);
      client = c;
      c.on("exists", () => { if (!stopped && client === c) onMail(); });
      c.on("error", () => undefined);
      c.on("close", () => { if (client === c) { client = null; again(); } });
      try {
        await c.connect();
        await c.mailboxOpen("INBOX");
        pause = retryMs;
        if (stopped) { await c.logout().catch(() => undefined); return; }
        if (afterGap) onMail();
      } catch {
        if (client === c) { client = null; again(); }
        await c.logout().catch(() => undefined);
      }
    };
    void open(false);
    return () => { stopped = true; if (timer) clearTimeout(timer); const c = client; client = null; void c?.logout().catch(() => undefined); };
  }

  async fetch(o: { sender: string; afterMs: number }): Promise<RawAlert[]> {
    const client = this.factory(this.cred);
    await client.connect();
    const out: RawAlert[] = [];
    try {
      const lock = await client.getMailboxLock("INBOX");
      try {
        const uids = await client.search({ from: o.sender, since: new Date(o.afterMs) }, { uid: true });
        const latest = (uids || []).slice(-50);
        if (latest.length) for await (const msg of client.fetch(latest, { source: true, uid: true }, { uid: true })) if (msg.source) out.push(await rawToAlert(msg.source, `imap:${this.cred.user}:${msg.uid}`));
      } finally {
        lock.release();
      }
    } finally {
      await client.logout().catch(() => undefined);
    }
    return out;
  }
}
