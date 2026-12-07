import { createHash, randomBytes, randomInt } from "node:crypto";
import type { RewardsConfig, StampCardConfig } from "@pos/core";
export { couponWorth } from "@pos/core";
import type { Db } from "./db/pool.js";

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

export const CODE_MINUTES = 10;
export const MAX_CODE_ATTEMPTS = 5;
export const SESSION_DAYS = 30;

export interface Member {
  id: string;
  /** Null for a customer who signed in by phone and never gave an email. */
  email: string | null;
  name: string | null;
  phone: string | null;
  pointsBalance: number;
  prefs: { orderUpdates: boolean; promos: boolean };
  /** Saved for next time (specification 9.5): the kind of payment, never a card, and the member's addresses. */
  saved: MemberSaved;
}
export interface MemberSaved { pay?: "card" | "paynow" | "counter"; addresses?: { home?: string; office?: string; pick?: "home" | "office" } }

/** What a member may save, cleaned: anything else is dropped. Null when it is not an object at all. */
export function cleanSaved(v: unknown): MemberSaved | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as { pay?: unknown; addresses?: { home?: unknown; office?: unknown; pick?: unknown } };
  const out: MemberSaved = {};
  if (o.pay === "card" || o.pay === "paynow" || o.pay === "counter") out.pay = o.pay;
  const a = o.addresses && typeof o.addresses === "object" ? o.addresses : null;
  if (a) {
    const line = (x: unknown) => (typeof x === "string" ? x.trim().slice(0, 200) : "");
    const home = line(a.home), office = line(a.office);
    const pick = a.pick === "home" && home ? "home" : a.pick === "office" && office ? "office" : undefined;
    if (home || office) out.addresses = { ...(home ? { home } : {}), ...(office ? { office } : {}), ...(pick ? { pick } : {}) };
  }
  return out;
}

export interface Coupon {
  id: string;
  title: string;
  amountCents: number;
  minSpendCents: number;
  expiresAt: Date | null;
  usedOrderId: string | null;
  /** Good only for these items (empty with no categories = anything on the bill). */
  productIds: string[];
  categories: string[];
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

const toCoupon = (r: Record<string, any>): Coupon => ({ id: r.id, title: r.title, amountCents: Number(r.amount_cents), minSpendCents: Number(r.min_spend_cents), expiresAt: r.expires_at, usedOrderId: r.used_order_id, productIds: strings(r.product_ids), categories: strings(r.categories) });

export type PointsKind = "welcome" | "earn" | "redeem" | "refund" | "adjust" | "reversal" | "expire";

type Live<T> = T | (() => T);
const live = <T,>(v: Live<T>): T => (typeof v === "function" ? (v as () => T)() : v);

const toMember = (r: Record<string, any>): Member => ({ id: r.id, email: r.email, name: r.name, phone: r.phone, pointsBalance: Number(r.points_balance), prefs: { orderUpdates: r.pref_order_updates !== false, promos: r.pref_promos === true }, saved: cleanSaved(r.saved) ?? {} });

export const normaliseEmail = (s: unknown): string | null => {
  if (typeof s !== "string") return null;
  const e = s.trim().toLowerCase();
  return e.length <= 120 && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e) ? e : null;
};

/**
 * A phone number in the one form the whole system uses: "+" and the country code and the number, digits only
 * (what phone sign-in stores). A bare 8-digit Singapore number gets +65. Null when it cannot be a phone number.
 */
export const normalisePhone = (s: unknown): string | null => {
  if (typeof s !== "string") return null;
  let t = s.trim().replace(/[\s().-]/g, "");
  if (!t) return null;
  if (t.startsWith("00")) t = `+${t.slice(2)}`;
  if (t.startsWith("+")) return /^\+[1-9]\d{7,14}$/.test(t) ? t : null;
  if (/^[3689]\d{7}$/.test(t)) return `+65${t}`;
  if (/^65[3689]\d{7}$/.test(t)) return `+${t}`;
  return null;
};

/**
 * Customer accounts. Sign-in is an emailed 6-digit code (single use, 10 minutes, 5 tries). There is no mail
 * service wired up yet, so the code is handed to `deliver`: the server logs it and, outside production, returns it.
 */
export class MemberStore {
  constructor(
    private readonly db: Db,
    private readonly merchantId: string,
    private readonly welcomePointsNow: Live<number> = 0,
    private readonly welcomeVoucherNow: Live<number> = 0,
    /** The shop's rules as they stand now (the owner can change them while the server runs). */
    private readonly rules: () => Pick<RewardsConfig, "pointsValidDays"> = () => ({}),
  ) {}

  private get welcomePoints(): number { return live(this.welcomePointsNow); }
  private get welcomeVoucherCents(): number { return live(this.welcomeVoucherNow); }

  async startEmail(email: string): Promise<string> {
    const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
    await this.db.query("UPDATE member_challenges SET used=true WHERE merchant_id=$1 AND email=$2 AND NOT used", [this.merchantId, email]);
    await this.db.query(
      "INSERT INTO member_challenges (merchant_id, email, code_hash, expires_at) VALUES ($1,$2,$3, now() + make_interval(mins => $4))",
      [this.merchantId, email, sha256(`${email}:${code}`), CODE_MINUTES],
    );
    return code;
  }

  /** Check the code. On success: find or create the member (welcome points once) and open a session. */
  async verifyEmail(email: string, code: string, name?: string): Promise<{ token: string; member: Member; created: boolean } | null> {
    const c = await this.db.query(
      "SELECT id, code_hash, attempts FROM member_challenges WHERE merchant_id=$1 AND email=$2 AND NOT used AND expires_at > now() ORDER BY created_at DESC LIMIT 1",
      [this.merchantId, email],
    );
    const ch = c.rows[0];
    if (!ch) return null;
    if (ch.attempts >= MAX_CODE_ATTEMPTS) return null;
    if (ch.code_hash !== sha256(`${email}:${code}`)) {
      await this.db.query("UPDATE member_challenges SET attempts = attempts + 1 WHERE id=$1", [ch.id]);
      return null;
    }
    const used = await this.db.query("UPDATE member_challenges SET used=true WHERE id=$1 AND NOT used RETURNING id", [ch.id]);
    if (!used.rowCount) return null;

    const ins = await this.db.query(
      "INSERT INTO members (merchant_id, email, name) VALUES ($1,$2,$3) ON CONFLICT (merchant_id, email) DO NOTHING RETURNING id",
      [this.merchantId, email, name?.trim().slice(0, 40) || null],
    );
    const created = (ins.rowCount ?? 0) > 0;
    const m = await this.db.query("SELECT * FROM members WHERE merchant_id=$1 AND email=$2", [this.merchantId, email]);
    const member = await this.welcome(toMember(m.rows[0]));
    return { token: await this.openSession(member.id), member, created };
  }

  /**
   * Staff add a member by hand or from a file. The member can then sign in with that email (or, for a phone-only member,
   * that phone) and finds their account and credit waiting. Someone already there (same email or phone) is not changed.
   */
  async createByStaff(p: { name?: string | null; email?: string | null; phone?: string | null }): Promise<{ ok: true; member: Member; created: boolean } | { ok: false; error: "need_phone_or_email" | "bad_email" | "bad_phone" }> {
    const rawEmail = typeof p.email === "string" ? p.email.trim() : "";
    const rawPhone = typeof p.phone === "string" ? p.phone.trim() : "";
    const email = rawEmail ? normaliseEmail(rawEmail) : null;
    const phone = rawPhone ? normalisePhone(rawPhone) : null;
    if (rawEmail && !email) return { ok: false, error: "bad_email" };
    if (rawPhone && !phone) return { ok: false, error: "bad_phone" };
    if (!email && !phone) return { ok: false, error: "need_phone_or_email" };
    const existing = email
      ? (await this.db.query("SELECT * FROM members WHERE merchant_id=$1 AND email=$2", [this.merchantId, email])).rows[0]
      : undefined;
    const byPhone = !existing && phone ? (await this.db.query("SELECT * FROM members WHERE merchant_id=$1 AND phone=$2 ORDER BY created_at LIMIT 1", [this.merchantId, phone])).rows[0] : undefined;
    if (existing || byPhone) return { ok: true, member: toMember(existing ?? byPhone), created: false };
    const ins = await this.db.query("INSERT INTO members (merchant_id, email, name, phone) VALUES ($1,$2,$3,$4) ON CONFLICT (merchant_id, email) DO NOTHING RETURNING *", [this.merchantId, email, p.name?.trim().slice(0, 40) || null, phone]);
    if (!ins.rows[0]) {
      const again = (await this.db.query("SELECT * FROM members WHERE merchant_id=$1 AND email=$2", [this.merchantId, email])).rows[0];
      return { ok: true, member: toMember(again), created: false };
    }
    return { ok: true, member: await this.welcome(toMember(ins.rows[0])), created: true };
  }

  /** Welcome points and voucher, once: the entries have fixed keys, so a second sign-in finds them already there. */
  private async welcome(member: Member): Promise<Member> {
    if (this.welcomePoints > 0) await this.post(member.id, "welcome", this.welcomePoints, "welcome");
    if (this.welcomeVoucherCents > 0) await this.grantCoupon(member.id, "welcome", { title: `Welcome voucher S$${(this.welcomeVoucherCents / 100).toFixed(2)} off`, amountCents: this.welcomeVoucherCents, minSpendCents: 0 });
    return (await this.byId(member.id))!;
  }

  async openSession(memberId: string): Promise<string> {
    const token = randomBytes(32).toString("base64url");
    await this.db.query("INSERT INTO member_sessions (token_hash, merchant_id, member_id, expires_at) VALUES ($1,$2,$3, now() + make_interval(days => $4))", [sha256(token), this.merchantId, memberId, SESSION_DAYS]);
    return token;
  }

  // ---- other ways in: Google, Microsoft, a text from the customer's phone --------------------------

  /**
   * Find or create the member for an identity from a sign-in provider. A returning identity always maps to the
   * same member. A new one joins an existing account with the same email only when the provider vouches for that
   * email (`emailVerified`); otherwise it gets its own account, so nobody can take over an account by claiming
   * its email address at a provider that does not check it.
   */
  async signInWithIdentity(provider: string, subject: string, p: { email?: string | null; emailVerified?: boolean; name?: string | null; phone?: string | null }): Promise<{ token: string; member: Member; created: boolean }> {
    const known = await this.db.query("SELECT member_id FROM member_identities WHERE merchant_id=$1 AND provider=$2 AND subject=$3", [this.merchantId, provider, subject]);
    let memberId: string | undefined = known.rows[0]?.member_id;
    let created = false;
    if (!memberId) {
      const email = p.email ? normaliseEmail(p.email) : null;
      let existing: string | undefined;
      if (email && p.emailVerified) existing = (await this.db.query("SELECT id FROM members WHERE merchant_id=$1 AND email=$2", [this.merchantId, email])).rows[0]?.id;
      if (!existing && p.phone) existing = (await this.db.query("SELECT id FROM members WHERE merchant_id=$1 AND phone=$2 ORDER BY created_at LIMIT 1", [this.merchantId, p.phone])).rows[0]?.id;
      if (existing) memberId = existing;
      else {
        // The email column is unique: when it is already another account's, this one simply has no email.
        const taken = email ? (await this.db.query("SELECT 1 FROM members WHERE merchant_id=$1 AND email=$2", [this.merchantId, email])).rowCount : 0;
        const ins = await this.db.query("INSERT INTO members (merchant_id, email, name, phone) VALUES ($1,$2,$3,$4) RETURNING id", [this.merchantId, taken ? null : email, p.name?.trim().slice(0, 40) || null, p.phone ?? null]);
        memberId = ins.rows[0].id as string;
        created = true;
      }
      // A lost race with another sign-in for the same identity resolves to whichever row won.
      await this.db.query("INSERT INTO member_identities (merchant_id, provider, subject, member_id) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING", [this.merchantId, provider, subject, memberId]);
      memberId = (await this.db.query("SELECT member_id FROM member_identities WHERE merchant_id=$1 AND provider=$2 AND subject=$3", [this.merchantId, provider, subject])).rows[0].member_id as string;
    }
    if (p.name && !(await this.byId(memberId))?.name) await this.updateProfile(memberId, { name: p.name });
    // A guest who asked to sign up at checkout becomes a member only now, when the email is verified: their phone and name carry over.
    if (created && p.email && p.emailVerified) {
      const pend = (await this.db.query("DELETE FROM guest_signups WHERE merchant_id=$1 AND email=$2 RETURNING phone, name", [this.merchantId, normaliseEmail(p.email)])).rows[0];
      if (pend) {
        const cur = await this.byId(memberId);
        await this.updateProfile(memberId, { ...(!cur?.phone && pend.phone ? { phone: pend.phone as string } : {}), ...(!cur?.name && pend.name ? { name: pend.name as string } : {}) });
      }
    }
    const member = await this.welcome((await this.byId(memberId))!);
    return { token: await this.openSession(member.id), member, created };
  }

  async saveOAuthState(state: string, provider: string, verifier: string, minutes = 10): Promise<void> {
    await this.db.query("DELETE FROM oauth_states WHERE expires_at < now()");
    await this.db.query("INSERT INTO oauth_states (state_hash, merchant_id, provider, verifier, expires_at) VALUES ($1,$2,$3,$4, now() + make_interval(mins => $5))", [sha256(state), this.merchantId, provider, verifier, minutes]);
  }

  /** Single use: a callback can be completed once. */
  async takeOAuthState(state: string, provider: string): Promise<string | null> {
    const r = await this.db.query("DELETE FROM oauth_states WHERE state_hash=$1 AND merchant_id=$2 AND provider=$3 AND expires_at > now() RETURNING verifier", [sha256(state), this.merchantId, provider]);
    return r.rows[0]?.verifier ?? null;
  }

  async issueTicket(memberId: string, minutes = 2): Promise<string> {
    const ticket = randomBytes(24).toString("base64url");
    await this.db.query("INSERT INTO login_tickets (ticket_hash, merchant_id, member_id, expires_at) VALUES ($1,$2,$3, now() + make_interval(mins => $4))", [sha256(ticket), this.merchantId, memberId, minutes]);
    return ticket;
  }

  async redeemTicket(ticket: string): Promise<{ token: string; member: Member } | null> {
    const r = await this.db.query("UPDATE login_tickets SET used=true WHERE ticket_hash=$1 AND merchant_id=$2 AND NOT used AND expires_at > now() RETURNING member_id", [sha256(ticket), this.merchantId]);
    if (!r.rows[0]) return null;
    const member = await this.byId(r.rows[0].member_id);
    return member ? { token: await this.openSession(member.id), member } : null;
  }

  /** Start a reverse-SMS sign-in for this phone (digits only, with country code). Older open ones for it are retired. */
  async startSms(phone: string, seconds: number): Promise<{ id: string; code: string; expiresAt: Date }> {
    const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
    await this.db.query("UPDATE sms_challenges SET expires_at = now() WHERE merchant_id=$1 AND phone=$2 AND verified_at IS NULL AND expires_at > now()", [this.merchantId, phone]);
    const r = await this.db.query("INSERT INTO sms_challenges (merchant_id, phone, code, expires_at) VALUES ($1,$2,$3, now() + make_interval(secs => $4)) RETURNING id, expires_at", [this.merchantId, phone, code, seconds]);
    return { id: r.rows[0].id, code, expiresAt: r.rows[0].expires_at };
  }

  /** A text arrived: when its sender and code match an open challenge, that challenge is proven. */
  async matchSms(fromDigits: string, body: string, partial = false): Promise<boolean> {
    // The code is the one 6-digit number in the message (a plain "123456", or "my code is 123456").
    const code = /(?<!\d)\d{6}(?!\d)/.exec(body)?.[0];
    if (!code || (!/^\d+$/.test(fromDigits))) return false;
    // A chat notification shows the sender as typed on the phone (often without the country code), so it is matched by its ending.
    const r = partial
      ? await this.db.query("UPDATE sms_challenges SET verified_at = now() WHERE merchant_id=$1 AND phone LIKE '%' || $2 AND code=$3 AND verified_at IS NULL AND expires_at > now() RETURNING id", [this.merchantId, fromDigits, code])
      : await this.db.query("UPDATE sms_challenges SET verified_at = now() WHERE merchant_id=$1 AND phone=$2 AND code=$3 AND verified_at IS NULL AND expires_at > now() RETURNING id", [this.merchantId, fromDigits, code]);
    return (r.rowCount ?? 0) > 0;
  }

  /** Sign-ins waiting for a text (or for a staff member to approve them), newest first. */
  async pendingSms(): Promise<Array<{ id: string; phone: string; name: string | null; creditCents: number | null; secondsLeft: number }>> {
    const r = await this.db.query(
      `SELECT c.id, c.phone, m.name, w.balance_cents, GREATEST(0, EXTRACT(EPOCH FROM (c.expires_at - now()))) AS left
       FROM sms_challenges c
       LEFT JOIN members m ON m.merchant_id=c.merchant_id AND m.phone = '+' || c.phone
       LEFT JOIN wallets w ON w.merchant_id=c.merchant_id AND w.customer_id = m.id::text
       WHERE c.merchant_id=$1 AND c.verified_at IS NULL AND c.expires_at > now()
       ORDER BY c.expires_at DESC LIMIT 30`,
      [this.merchantId],
    );
    return r.rows.map((x) => ({ id: String(x.id), phone: x.phone as string, name: (x.name as string | null) ?? null, creditCents: x.balance_cents === null || x.balance_cents === undefined ? null : Number(x.balance_cents), secondsLeft: Math.floor(Number(x.left)) }));
  }

  /** A staff member has seen the person and vouches for the number: the waiting sign-in goes through as if the text had arrived. */
  async approveSms(id: string): Promise<string | null> {
    const r = await this.db.query("UPDATE sms_challenges SET verified_at = now() WHERE id::text=$1 AND merchant_id=$2 AND verified_at IS NULL AND expires_at > now() RETURNING phone", [id, this.merchantId]);
    return r.rows[0]?.phone ?? null;
  }

  async rejectSms(id: string): Promise<boolean> {
    const r = await this.db.query("UPDATE sms_challenges SET expires_at = now() WHERE id::text=$1 AND merchant_id=$2 AND verified_at IS NULL AND expires_at > now()", [id, this.merchantId]);
    return (r.rowCount ?? 0) > 0;
  }

  async smsStatus(id: string): Promise<{ state: "pending" | "verified" | "expired"; secondsLeft: number; phone: string; claimed: boolean } | null> {
    const r = await this.db.query("SELECT phone, verified_at, claimed, GREATEST(0, EXTRACT(EPOCH FROM (expires_at - now()))) AS left FROM sms_challenges WHERE id::text=$1 AND merchant_id=$2", [id, this.merchantId]);
    const x = r.rows[0];
    if (!x) return null;
    const left = Math.floor(Number(x.left));
    return { state: x.verified_at ? "verified" : left > 0 ? "pending" : "expired", secondsLeft: left, phone: x.phone, claimed: x.claimed };
  }

  /** The browser collects the session once, after the text has matched. */
  async claimSms(id: string): Promise<string | null> {
    const r = await this.db.query("UPDATE sms_challenges SET claimed=true WHERE id::text=$1 AND merchant_id=$2 AND verified_at IS NOT NULL AND NOT claimed RETURNING phone", [id, this.merchantId]);
    return r.rows[0]?.phone ?? null;
  }

  /** A member's own orders, newest first. */
  async orderIds(memberId: string, limit = 20): Promise<Array<{ orderId: string; at: Date }>> {
    const r = await this.db.query("SELECT order_id, created_at FROM member_orders WHERE member_id=$1 AND merchant_id=$2 ORDER BY created_at DESC LIMIT $3", [memberId, this.merchantId, Math.min(limit, 50)]);
    return r.rows.map((x) => ({ orderId: x.order_id as string, at: x.created_at as Date }));
  }

  async fromToken(token: string | undefined): Promise<Member | null> {
    if (!token) return null;
    const r = await this.db.query(
      "SELECT m.* FROM member_sessions s JOIN members m ON m.id=s.member_id WHERE s.token_hash=$1 AND s.merchant_id=$2 AND s.expires_at > now()",
      [sha256(token), this.merchantId],
    );
    return r.rows[0] ? toMember(r.rows[0]) : null;
  }

  async logout(token: string): Promise<void> {
    await this.db.query("DELETE FROM member_sessions WHERE token_hash=$1", [sha256(token)]);
  }

  async byId(id: string): Promise<Member | null> {
    const r = await this.db.query("SELECT * FROM members WHERE id=$1 AND merchant_id=$2", [id, this.merchantId]);
    return r.rows[0] ? toMember(r.rows[0]) : null;
  }

  /** Replace what the member saved for next time. */
  async saveSaved(id: string, saved: MemberSaved): Promise<void> {
    await this.db.query("UPDATE members SET saved=$3::jsonb WHERE id=$1 AND merchant_id=$2", [id, this.merchantId, JSON.stringify(saved)]);
  }

  async updateProfile(id: string, p: { name?: string; phone?: string; orderUpdates?: boolean; promos?: boolean }): Promise<void> {
    await this.db.query("UPDATE members SET name=COALESCE($3,name), phone=COALESCE($4,phone), pref_order_updates=COALESCE($5,pref_order_updates), pref_promos=COALESCE($6,pref_promos) WHERE id=$1 AND merchant_id=$2", [id, this.merchantId, p.name?.trim().slice(0, 40) || null, p.phone?.trim().slice(0, 20) || null, typeof p.orderUpdates === "boolean" ? p.orderUpdates : null, typeof p.promos === "boolean" ? p.promos : null]);
  }

  /** True the first time this notice is claimed for the order, so an email goes out once however often the order changes. */
  async claimNotice(orderId: string, kind: string): Promise<boolean> {
    const r = await this.db.query("INSERT INTO member_notices (order_id, kind) VALUES ($1,$2) ON CONFLICT DO NOTHING", [orderId, kind]);
    return r.rowCount === 1;
  }

  /**
   * The only way points move. Same key = same entry (a retry never posts twice); a spend that would take the
   * balance below zero is refused. Returns the new balance, or null when refused.
   */
  async post(memberId: string, kind: PointsKind, points: number, key: string, o: { orderId?: string; note?: string } = {}): Promise<{ balance: number; replayed: boolean } | null> {
    if (!Number.isSafeInteger(points) || points === 0) throw new Error("points must be a non-zero integer");
    // Points that have lapsed go first: they cannot be spent, and new points do not bring them back.
    if (kind !== "expire") await this.expirePoints(memberId);
    const client = await this.db.connect();
    try {
      await client.query("BEGIN");
      const m = await client.query("SELECT points_balance FROM members WHERE id=$1 AND merchant_id=$2 FOR UPDATE", [memberId, this.merchantId]);
      if (!m.rows[0]) {
        await client.query("ROLLBACK");
        return null;
      }
      const dup = await client.query("SELECT balance_after FROM points_entries WHERE member_id=$1 AND idempotency_key=$2", [memberId, key]);
      if (dup.rowCount) {
        await client.query("COMMIT");
        return { balance: Number(dup.rows[0].balance_after), replayed: true };
      }
      const after = Number(m.rows[0].points_balance) + points;
      if (after < 0) {
        await client.query("ROLLBACK");
        return null;
      }
      await client.query("INSERT INTO points_entries (member_id, kind, points, balance_after, idempotency_key, order_id, note) VALUES ($1,$2,$3,$4,$5,$6,$7)", [memberId, kind, points, after, key, o.orderId ?? null, o.note ?? null]);
      await client.query("UPDATE members SET points_balance=$2 WHERE id=$1", [memberId, after]);
      await client.query("COMMIT");
      return { balance: after, replayed: false };
    } catch (e) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw e;
    } finally {
      client.release();
    }
  }

  /**
   * A compensating entry that takes back points an earlier entry gave (a refund after settlement). It posts IN FULL even if the points were already
   * spent: the balance may go below zero and is offset by what the member earns next. Never blocked or reduced because the points are gone.
   * One entry per key, so the same reversal twice is one.
   */
  async reverse(memberId: string, points: number, key: string, o: { note?: string; orderId?: string } = {}): Promise<{ balance: number; replayed: boolean } | null> {
    if (!Number.isSafeInteger(points) || points <= 0) throw new Error("a reversal takes back a positive number of points");
    const client = await this.db.connect();
    try {
      await client.query("BEGIN");
      const m = await client.query("SELECT points_balance FROM members WHERE id=$1 AND merchant_id=$2 FOR UPDATE", [memberId, this.merchantId]);
      if (!m.rows[0]) { await client.query("ROLLBACK"); return null; }
      const dup = await client.query("SELECT balance_after FROM points_entries WHERE member_id=$1 AND idempotency_key=$2", [memberId, key]);
      if (dup.rowCount) { await client.query("COMMIT"); return { balance: Number(dup.rows[0].balance_after), replayed: true }; }
      const after = Number(m.rows[0].points_balance) - points;
      await client.query("INSERT INTO points_entries (member_id, kind, points, balance_after, idempotency_key, order_id, note) VALUES ($1,'reversal',$2,$3,$4,$5,$6)", [memberId, -points, after, key, o.orderId ?? null, o.note ?? null]);
      await client.query("UPDATE members SET points_balance=$2 WHERE id=$1", [memberId, after]);
      await client.query("COMMIT");
      return { balance: after, replayed: false };
    } catch (e) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw e;
    } finally {
      client.release();
    }
  }

  /**
   * Points lapse a set number of days after the member last earned any (earning again starts the clock again for all of them).
   * When they have lapsed, one entry writes the balance off. Returns the points written off.
   */
  async expirePoints(memberId: string): Promise<number> {
    const days = this.rules().pointsValidDays ?? 0;
    if (!(days > 0)) return 0;
    const r = await this.db.query(
      `SELECT m.points_balance, x.last, (x.last < now() - make_interval(days => $3)) AS lapsed
         FROM members m, LATERAL (SELECT max(created_at) AS last FROM points_entries e WHERE e.member_id=m.id AND e.points > 0 AND e.kind IN ('welcome','earn','adjust')) x
        WHERE m.id=$1 AND m.merchant_id=$2 AND m.points_balance > 0`,
      [memberId, this.merchantId, days],
    );
    const row = r.rows[0];
    if (!row?.last || row.lapsed !== true) return 0;
    const gone = Number(row.points_balance);
    const done = await this.post(memberId, "expire", -gone, `expire:${new Date(row.last).toISOString()}`, { note: `Points not used within ${days} days` });
    return done && !done.replayed ? gone : 0;
  }

  /** Every member whose points have lapsed, written off. Run now and then, so a balance shown is never one that can no longer be spent. */
  async sweepExpiredPoints(): Promise<{ members: number; points: number }> {
    const days = this.rules().pointsValidDays ?? 0;
    if (!(days > 0)) return { members: 0, points: 0 };
    const r = await this.db.query(
      `SELECT m.id FROM members m
        WHERE m.merchant_id=$1 AND m.points_balance > 0
          AND (SELECT max(created_at) FROM points_entries e WHERE e.member_id=m.id AND e.points > 0 AND e.kind IN ('welcome','earn','adjust')) < now() - make_interval(days => $2)
        LIMIT 2000`,
      [this.merchantId, days],
    );
    let members = 0, points = 0;
    for (const x of r.rows) { const n = await this.expirePoints(x.id as string); if (n > 0) { members++; points += n; } }
    return { members, points };
  }

  /** When this member's points will lapse if they earn nothing more. Null when points never expire or there are none. */
  async pointsExpireAt(memberId: string): Promise<Date | null> {
    const days = this.rules().pointsValidDays ?? 0;
    if (!(days > 0)) return null;
    const r = await this.db.query(
      `SELECT (SELECT max(created_at) FROM points_entries e WHERE e.member_id=m.id AND e.points > 0 AND e.kind IN ('welcome','earn','adjust')) + make_interval(days => $3) AS at
         FROM members m WHERE m.id=$1 AND m.merchant_id=$2 AND m.points_balance > 0`,
      [memberId, this.merchantId, days],
    );
    return (r.rows[0]?.at as Date | null) ?? null;
  }

  async history(memberId: string, limit = 50) {
    const r = await this.db.query("SELECT kind, points, balance_after, order_id, note, created_at FROM points_entries WHERE member_id=$1 ORDER BY created_at DESC, id DESC LIMIT $2", [memberId, Math.min(limit, 200)]);
    return r.rows.map((x) => ({ kind: x.kind as PointsKind, points: Number(x.points), balanceAfter: Number(x.balance_after), orderId: x.order_id as string | null, note: x.note as string | null, at: x.created_at as Date }));
  }

  // ---- stamp cards ------------------------------------------------------------------------------

  /** The member's card as it stands: a card not stamped within the days the shop allows counts as empty. */
  async stamps(memberId: string, card?: Pick<StampCardConfig, "validDays">): Promise<{ count: number; completed: number; expiresAt: Date | null }> {
    const days = card?.validDays ?? 0;
    const r = await this.db.query("SELECT count, cards_completed, last_at, CASE WHEN $2 > 0 AND last_at IS NOT NULL THEN last_at + make_interval(days => $2) END AS until, ($2 > 0 AND last_at IS NOT NULL AND last_at < now() - make_interval(days => $2)) AS lapsed FROM member_stamps WHERE member_id=$1", [memberId, days]);
    const x = r.rows[0];
    const count = x && x.lapsed !== true ? Number(x.count) : 0;
    return { count, completed: Number(x?.cards_completed ?? 0), expiresAt: count > 0 ? ((x?.until as Date | null) ?? null) : null };
  }

  /**
   * Put stamps on the member's card. A card left alone for longer than the shop allows starts again from nothing first. Each time the
   * card fills, the member gets the reward voucher and the card starts again (several stamps at once can fill it more than once).
   */
  private async addStamps(memberId: string, units: number, key: string, card: StampCardConfig): Promise<{ count: number; rewarded: boolean }> {
    const days = card.validDays ?? 0;
    const r = await this.db.query(
      `INSERT INTO member_stamps (member_id, count, last_at) VALUES ($1, $2, now())
       ON CONFLICT (member_id) DO UPDATE SET
         count = (CASE WHEN $3 > 0 AND member_stamps.last_at IS NOT NULL AND member_stamps.last_at < now() - make_interval(days => $3) THEN 0 ELSE member_stamps.count END) + $2,
         last_at = now()
       RETURNING count`,
      [memberId, units, days],
    );
    let count = Number(r.rows[0].count);
    const cards = Math.floor(count / card.target);
    if (cards > 0) {
      await this.db.query("UPDATE member_stamps SET count = count - $2, cards_completed = cards_completed + $3 WHERE member_id=$1", [memberId, cards * card.target, cards]);
      count -= cards * card.target;
      // A card tied to items may give a reward good for those items only (the "tenth one free" card).
      const only = card.rewardForItems ? { productIds: card.productIds ?? [], categories: card.categories ?? [] } : {};
      for (let n = 1; n <= cards; n++) await this.grantCoupon(memberId, n === 1 ? `stamp:${key}` : `stamp:${key}:${n}`, { title: card.rewardTitle, amountCents: card.rewardCents, minSpendCents: 0, ...only });
    }
    return { count, rewarded: cards > 0 };
  }

  /**
   * Stamps for a paid order, once. `units` is how many the order earns under the shop's card (core `stampsForOrder`): one for the order,
   * or one for each qualifying item. Returns the new count, or null when nothing was stamped.
   */
  async stampForOrder(orderId: string, units: number, card: StampCardConfig): Promise<{ count: number; rewarded: boolean } | null> {
    if (!card.enabled || card.target < 1) return null;
    const claim = await this.db.query("UPDATE member_orders SET stamped=true WHERE order_id=$1 AND merchant_id=$2 AND NOT stamped RETURNING member_id", [orderId, this.merchantId]);
    if (!claim.rows[0] || !(units >= 1)) return null;
    await this.db.query("UPDATE member_orders SET stamp_units=$3 WHERE order_id=$1 AND merchant_id=$2", [orderId, this.merchantId, Math.floor(units)]);
    return this.addStamps(claim.rows[0].member_id as string, Math.floor(units), orderId, card);
  }

  /** Stamps for something that is not a single order (a settled tab), once for this key. The card fills and rewards exactly as for an order. */
  async stampOnce(memberId: string, key: string, card: StampCardConfig, units = 1): Promise<{ count: number; rewarded: boolean } | null> {
    if (!card.enabled || card.target < 1 || !(units >= 1)) return null;
    if (!(await this.claimNotice(key, "stamp"))) return null;
    return this.addStamps(memberId, Math.floor(units), key, card);
  }

  // ---- coupons ----------------------------------------------------------------------------------

  /** Give a coupon. The source key makes it idempotent: the same grant twice is one coupon. */
  async grantCoupon(memberId: string, sourceKey: string, c: { title: string; amountCents: number; minSpendCents: number; expiresAt?: Date; productIds?: string[]; categories?: string[] }): Promise<boolean> {
    const r = await this.db.query(
      "INSERT INTO member_coupons (merchant_id, member_id, title, amount_cents, min_spend_cents, expires_at, source_key, product_ids, categories) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb) ON CONFLICT (member_id, source_key) DO NOTHING",
      [this.merchantId, memberId, c.title, c.amountCents, c.minSpendCents, c.expiresAt ?? null, sourceKey, JSON.stringify(c.productIds ?? []), JSON.stringify(c.categories ?? [])],
    );
    return (r.rowCount ?? 0) > 0;
  }

  /** Staff take back a voucher that has not been used. Null when it is used already or is not this member's. */
  async removeCoupon(memberId: string, couponId: string): Promise<Coupon | null> {
    const r = await this.db.query("DELETE FROM member_coupons WHERE id::text=$1 AND member_id::text=$2 AND merchant_id=$3 AND used_order_id IS NULL RETURNING *", [couponId, memberId, this.merchantId]);
    return r.rows[0] ? toCoupon(r.rows[0]) : null;
  }

  /** The coupons a member can still use (unused and not expired). */
  async coupons(memberId: string): Promise<Coupon[]> {
    const r = await this.db.query("SELECT * FROM member_coupons WHERE member_id=$1 AND merchant_id=$2 AND used_order_id IS NULL AND (expires_at IS NULL OR expires_at > now()) ORDER BY created_at", [memberId, this.merchantId]);
    return r.rows.map(toCoupon);
  }

  async coupon(memberId: string, couponId: string): Promise<Coupon | null> {
    const r = await this.db.query("SELECT * FROM member_coupons WHERE id::text=$1 AND member_id=$2 AND merchant_id=$3 AND used_order_id IS NULL AND (expires_at IS NULL OR expires_at > now())", [couponId, memberId, this.merchantId]);
    return r.rows[0] ? toCoupon(r.rows[0]) : null;
  }

  /** A coupon applied to a tab and then taken off again is free to use again. */
  async releaseCoupon(memberId: string, couponId: string, usedKey: string): Promise<void> {
    await this.db.query("UPDATE member_coupons SET used_order_id=NULL WHERE id::text=$1 AND member_id=$2 AND merchant_id=$3 AND used_order_id=$4", [couponId, memberId, this.merchantId, usedKey]);
  }

  /** Spend a coupon on an order, atomically: two orders cannot use the same one. */
  async useCoupon(memberId: string, couponId: string, orderId: string): Promise<boolean> {
    const r = await this.db.query(
      "UPDATE member_coupons SET used_order_id=$3 WHERE id::text=$1 AND member_id=$2 AND merchant_id=$4 AND used_order_id IS NULL AND (expires_at IS NULL OR expires_at > now()) RETURNING id",
      [couponId, memberId, orderId, this.merchantId],
    );
    return (r.rowCount ?? 0) > 0;
  }

  // ---- member orders: spend at placement, earn once paid, refund if cancelled -------------------

  async linkOrder(orderId: string, memberId: string, pointsRedeemed: number): Promise<void> {
    await this.db.query("INSERT INTO member_orders (order_id, merchant_id, member_id, points_redeemed) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING", [orderId, this.merchantId, memberId, pointsRedeemed]);
  }

  /** Earn on the amount actually paid, once. `pts` is what the order earns under the shop's rules (core `pointsForPaid`). */
  async earnForOrder(orderId: string, pts: number): Promise<number> {
    const claim = await this.db.query("UPDATE member_orders SET earned_points = 0 WHERE order_id=$1 AND merchant_id=$2 AND earned_points IS NULL RETURNING member_id", [orderId, this.merchantId]);
    if (!claim.rows[0]) return 0;
    if (pts > 0) {
      await this.post(claim.rows[0].member_id, "earn", pts, `earn:${orderId}`, { orderId });
      await this.db.query("UPDATE member_orders SET earned_points=$2 WHERE order_id=$1", [orderId, pts]);
    }
    return pts;
  }

  /**
   * Take stamps back off a card (the order that gave them was refunded). Where those stamps had already filled the card, the reward
   * voucher it gave is taken back too if it has not been used, and the card goes back to where it stood; a reward already used stays
   * used and the card simply empties. Never below nothing.
   */
  /** Stamps given outside a single order (a table's tab), taken back when that is refunded. A reward already earned from them and not yet used goes too. */
  async takeBackStamps(memberId: string, units: number, target: number): Promise<void> {
    if (units > 0) await this.removeStamps(memberId, units, target);
  }

  private async removeStamps(memberId: string, units: number, target: number): Promise<void> {
    const r = await this.db.query("SELECT count, cards_completed FROM member_stamps WHERE member_id=$1", [memberId]);
    if (!r.rows[0]) return;
    let count = Number(r.rows[0].count) - units;
    let cards = Number(r.rows[0].cards_completed);
    while (count < 0 && cards > 0 && target >= 1) {
      const gone = await this.db.query(
        "DELETE FROM member_coupons WHERE id = (SELECT id FROM member_coupons WHERE member_id=$1 AND merchant_id=$2 AND source_key LIKE 'stamp:%' AND used_order_id IS NULL ORDER BY created_at DESC LIMIT 1) RETURNING id",
        [memberId, this.merchantId],
      );
      if (!gone.rowCount) break;
      cards -= 1;
      count += target;
    }
    await this.db.query("UPDATE member_stamps SET count=$2, cards_completed=$3 WHERE member_id=$1", [memberId, Math.max(0, count), cards]);
  }

  /**
   * An order called off or refunded undoes what it did to the member's rewards, once: the points it spent come back and a coupon it
   * used is free again; and if it had been paid, the points it earned are taken back (in full, even if already spent) and so are the
   * stamps it put on the card (contract addendum 6.5).
   */
  async reverseForOrder(orderId: string, card?: Pick<StampCardConfig, "target">): Promise<void> {
    const r = await this.db.query("UPDATE member_orders SET redeem_refunded=true WHERE order_id=$1 AND merchant_id=$2 AND NOT redeem_refunded RETURNING member_id, points_redeemed, earned_points, stamp_units", [orderId, this.merchantId]);
    const row = r.rows[0];
    if (!row) return;
    await this.db.query("UPDATE member_coupons SET used_order_id=NULL WHERE used_order_id=$1 AND merchant_id=$2", [orderId, this.merchantId]);
    if (Number(row.points_redeemed) > 0) await this.post(row.member_id, "refund", Number(row.points_redeemed), `refund:${orderId}`, { orderId });
    if (Number(row.earned_points) > 0) await this.reverse(row.member_id, Number(row.earned_points), `unearn:${orderId}`, { orderId, note: "Order refunded" });
    if (Number(row.stamp_units) > 0) await this.removeStamps(row.member_id, Number(row.stamp_units), card?.target ?? 0);
  }
}
