import { createHash, randomBytes, randomInt } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { audit, type Permission } from "./auth.js";
import type { Db } from "./db/pool.js";
import { AmountNotAllowed, issueQr } from "./paynow.js";
import { buildPayload, issueDate, type PaynowConfig } from "./paynowQr.js";
import { FailureLimiter } from "./rateLimit.js";

/**
 * Payment terminals paired with a till (TengSern, 1 Dec 2026: "this should work like any payment terminal we are going to connect").
 * The till sends a payment to its paired terminal; the terminal shows it to the customer and says how it ended. The first kind is the
 * Rezein Soundbox (Virtual Soundbox handbook v1.0): a spare phone or tablet at the counter that shows a dynamic PayNow QR, keyed on
 * its own keypad or pushed from the till, and says the amount aloud when the bank confirms the money. A card terminal later is another
 * `kind` on the same pairing, push and state.
 *
 * What never changes with the kind (handbook section 2): a payment is paid only when the server says so; the QR is made here, amount
 * locked; one terminal shows one live payment at a time; and nothing secret is kept on the device beyond its own revocable token.
 * PayNow never depends on a terminal: with none paired, or with it offline, the till shows the QR itself as it always has.
 *
 * The terminal learns what to show by asking every second or so (`GET /api/terminal/state`). The handbook's WebSocket is the faster
 * path on top of the same state and is not built yet; the answers here are what it would carry.
 */
export const STANDALONE_ORDER = "soundbox:";
/** A terminal that has not asked for its state for this long is offline: the till then shows the QR itself. */
export const TERMINAL_OFFLINE_SECONDS = 6;
const PAIR_MINUTES = 10;
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

export interface SoundboxConfig {
  /** How long a QR lives on the Soundbox, in seconds (120 to 300). */
  ttlSeconds: number;
  /** The most a keypad payment may be, in cents: a guard against a slipped finger. A payment pushed from the till is not held to it. */
  standaloneMaxCents: number;
  /** The keypad may be used while the Soundbox is paired with a till. */
  standaloneWhenPaired: boolean;
  language: "en" | "zh";
  announceTwice: boolean;
  /** 0 to 100. */
  volume: number;
  newQrChime: boolean;
  /** Seconds the "Payment received" screen stays. */
  holdSeconds: number;
}
export const SOUNDBOX_DEFAULTS: SoundboxConfig = { ttlSeconds: 180, standaloneMaxCents: 200_000, standaloneWhenPaired: true, language: "en", announceTwice: false, volume: 80, newQrChime: false, holdSeconds: 5 };
export function cleanSoundboxConfig(raw: unknown, base: SoundboxConfig = SOUNDBOX_DEFAULTS): { ok: true; config: SoundboxConfig } | { ok: false; error: string } {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const c = { ...base };
  const int = (k: keyof SoundboxConfig, lo: number, hi: number) => { if (r[k] === undefined) return null; const n = Number(r[k]); if (!Number.isInteger(n) || n < lo || n > hi) return `${k} must be a whole number from ${lo} to ${hi}`; (c[k] as number) = n; return null; };
  const flag = (k: keyof SoundboxConfig) => { if (r[k] === undefined) return null; if (typeof r[k] !== "boolean") return `${k} must be true or false`; (c[k] as boolean) = r[k] as boolean; return null; };
  const bad = int("ttlSeconds", 120, 300) ?? int("standaloneMaxCents", 1, 100_000_00) ?? int("volume", 0, 100) ?? int("holdSeconds", 3, 30) ?? flag("standaloneWhenPaired") ?? flag("announceTwice") ?? flag("newQrChime");
  if (bad) return { ok: false, error: bad };
  if (r.language !== undefined) { if (r.language !== "en" && r.language !== "zh") return { ok: false, error: "language must be en or zh" }; c.language = r.language; }
  return { ok: true, config: c };
}

type Needs = (p: Permission) => (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
export interface TerminalDeps {
  db: Db;
  merchantId: string;
  merchantName: string;
  needs: Needs;
  needsDevice: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
  now: () => number;
  /** The PayNow setup an outlet's payments go to, or null when it has none. */
  paynowFor: (outletId: string | null) => Promise<PaynowConfig | null>;
  /** What an order still owes and what people call it (its queue number or table), or null when there is no such order. */
  orderDue: (orderId: string) => Promise<{ dueCents: number; label: string | null } | null>;
  /** Add a device to the shop (a Soundbox that paired without being set up first). Null when the shop's licence is full. */
  addDevice: (outletId: string, name: string) => Promise<{ id: string; token: string } | null>;
  outletName: (outletId: string) => Promise<string>;
  /**
   * For each PayNow setup in use: the account its money lands in, and when a real one-cent bank alert last proved that alerts for the
   * smallest payments reach us (null = never). A Soundbox stays silent for any payment the bank does not alert us to.
   */
  alertChecks: () => Promise<Array<{ outletId: string | null; displayName: string; accountEnding: string | null; hasMailbox: boolean; verifiedAt: number | null }>>;
}

export class Terminals {
  /** Called when a terminal's state may have changed (a payment pushed, paid, cancelled, a pairing): its live stream sends it at once. */
  onChange?: (deviceId?: string) => void;
  private changed(deviceId?: string) { try { this.onChange?.(deviceId); } catch { /* a stream that cannot be told catches up on its next beat */ } }
  /** A new device's token, held only until its Soundbox collects it (a few seconds after the till types the code). */
  private readonly tokens = new Map<string, { token: string; until: number }>();
  constructor(private d: TerminalDeps) {}

  async config(): Promise<SoundboxConfig> {
    const row = (await this.d.db.query("SELECT value FROM merchant_settings WHERE merchant_id=$1 AND key='soundbox'", [this.d.merchantId])).rows[0];
    const c = cleanSoundboxConfig(row?.value);
    return c.ok ? c.config : SOUNDBOX_DEFAULTS;
  }
  async saveConfig(raw: unknown): Promise<{ ok: true; config: SoundboxConfig } | { ok: false; error: string }> {
    const c = cleanSoundboxConfig(raw, await this.config());
    if (c.ok) await this.d.db.query("INSERT INTO merchant_settings (merchant_id, key, value) VALUES ($1,'soundbox',$2::jsonb) ON CONFLICT (merchant_id, key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()", [this.d.merchantId, JSON.stringify(c.config)]);
    return c;
  }

  /** The till a terminal is paired with, if any. */
  private async pairingOf(terminalId: string): Promise<{ id: string; posDeviceId: string; posName: string } | null> {
    const r = (await this.d.db.query(
      "SELECT p.id, p.pos_device_id, v.name FROM terminal_pairings p JOIN devices v ON v.id = p.pos_device_id WHERE p.merchant_id=$1 AND p.terminal_device_id=$2 AND p.state='ACTIVE'",
      [this.d.merchantId, terminalId],
    )).rows[0];
    return r ? { id: String(r.id), posDeviceId: r.pos_device_id as string, posName: r.name as string } : null;
  }

  /** The terminals paired with a till, with whether each is answering right now. */
  async terminalsOf(posDeviceId: string): Promise<Array<{ id: string; name: string; kind: string; online: boolean; pairedAt: number }>> {
    const r = await this.d.db.query(
      `SELECT v.id, v.name, p.kind, p.paired_at, v.active AND v.terminal_poll_at > now() - make_interval(secs => $3) AS online
         FROM terminal_pairings p JOIN devices v ON v.id = p.terminal_device_id WHERE p.merchant_id=$1 AND p.pos_device_id=$2 AND p.state='ACTIVE' ORDER BY p.paired_at`,
      [this.d.merchantId, posDeviceId, TERMINAL_OFFLINE_SECONDS],
    );
    return r.rows.map((x) => ({ id: x.id as string, name: x.name as string, kind: x.kind as string, online: x.online === true, pairedAt: new Date(x.paired_at).getTime() }));
  }

  // ---- pairing ---------------------------------------------------------------------------------

  /** A terminal asks to be paired: a six-digit code, good for ten minutes and for one use. `deviceId` when it is already one of the shop's devices. */
  async openSession(deviceId: string | null): Promise<{ id: string; secret: string; code: string; expiresAt: number }> {
    const { db, merchantId } = this.d;
    let code = "";
    // A code no other waiting session of this shop is showing.
    for (let i = 0; i < 20; i++) {
      code = String(randomInt(0, 1_000_000)).padStart(6, "0");
      if (!(await db.query("SELECT 1 FROM terminal_pairing_sessions WHERE merchant_id=$1 AND code_hash=$2 AND used_at IS NULL AND expires_at > now()", [merchantId, sha(code)])).rowCount) break;
    }
    const secret = randomBytes(24).toString("base64url");
    const r = await db.query(
      "INSERT INTO terminal_pairing_sessions (merchant_id, code_hash, secret_hash, device_id, expires_at) VALUES ($1,$2,$3,$4, now() + make_interval(mins => $5)) RETURNING id, expires_at",
      [merchantId, sha(code), sha(secret), deviceId, PAIR_MINUTES],
    );
    return { id: r.rows[0].id as string, secret, code, expiresAt: new Date(r.rows[0].expires_at).getTime() };
  }

  /** The terminal asks whether a till has typed its code yet. A new device is handed its token here, once. */
  async sessionState(id: string, secret: string): Promise<{ state: "WAITING" | "PAIRED" | "EXPIRED"; deviceId?: string; deviceToken?: string } | null> {
    const r = (await this.d.db.query("SELECT result_device_id, used_at, expires_at < now() AS over FROM terminal_pairing_sessions WHERE merchant_id=$1 AND id::text=$2 AND secret_hash=$3", [this.d.merchantId, id, sha(secret)])).rows[0];
    if (!r) return null;
    if (r.used_at && r.result_device_id) {
      const held = this.tokens.get(id);
      this.tokens.delete(id);
      return { state: "PAIRED", deviceId: r.result_device_id as string, ...(held && held.until > Date.now() ? { deviceToken: held.token } : {}) };
    }
    return { state: r.over ? "EXPIRED" : "WAITING" };
  }

  /** A till types a terminal's code. Same shop, the till's own outlet, a code that is still good and not used before. */
  async pair(code: string, pos: { id: string; outletId: string; name: string }, by: { id: string; name: string }): Promise<{ ok: true; terminalId: string; name: string } | { ok: false; error: "bad_code" | "other_outlet" | "licence_full" | "cannot_pair_itself" }> {
    const { db, merchantId } = this.d;
    const s = (await db.query(
      "UPDATE terminal_pairing_sessions SET used_at=now() WHERE merchant_id=$1 AND code_hash=$2 AND used_at IS NULL AND expires_at > now() RETURNING id, device_id",
      [merchantId, sha(code.replace(/\D/g, ""))],
    )).rows[0];
    if (!s) return { ok: false, error: "bad_code" };
    const undo = () => db.query("UPDATE terminal_pairing_sessions SET used_at=NULL WHERE id=$1", [s.id]);
    let terminalId = s.device_id as string | null;
    let name = "";
    if (terminalId) {
      if (terminalId === pos.id) { await undo(); return { ok: false, error: "cannot_pair_itself" }; }
      const dev = (await db.query("SELECT name, outlet_id FROM devices WHERE merchant_id=$1 AND id=$2 AND active", [merchantId, terminalId])).rows[0];
      if (!dev) return { ok: false, error: "bad_code" };
      // A terminal belongs to one outlet: a till of another outlet cannot take it.
      if (dev.outlet_id !== pos.outletId) { await undo(); return { ok: false, error: "other_outlet" }; }
      name = dev.name as string;
    } else {
      name = `Soundbox ${code.slice(-4)}`;
      const made = await this.d.addDevice(pos.outletId, name);
      if (!made) { await undo(); return { ok: false, error: "licence_full" }; }
      terminalId = made.id;
      this.tokens.set(s.id as string, { token: made.token, until: Date.now() + 120_000 });
    }
    await db.query("UPDATE devices SET terminal_kind='soundbox' WHERE id=$1", [terminalId]);
    // Paired again with another till: the old pairing ends by itself.
    await db.query("UPDATE terminal_pairings SET state='ENDED', ended_at=now() WHERE merchant_id=$1 AND terminal_device_id=$2 AND state='ACTIVE'", [merchantId, terminalId]);
    await db.query("INSERT INTO terminal_pairings (merchant_id, outlet_id, kind, terminal_device_id, pos_device_id, paired_by) VALUES ($1,$2,'soundbox',$3,$4,$5)", [merchantId, pos.outletId, terminalId, pos.id, by.name]);
    await db.query("UPDATE terminal_pairing_sessions SET result_device_id=$2 WHERE id=$1", [s.id, terminalId]);
    await audit(db, merchantId, by.id, "terminal.pair", { terminal: terminalId, name, pos: pos.name, kind: "soundbox" });
    this.changed(terminalId);
    return { ok: true, terminalId, name };
  }

  /** End a pairing, from the till or from the terminal. The terminal stays one of the shop's devices (Devices can disconnect it). */
  async unpair(terminalId: string, by: { id: string | null; name: string }): Promise<boolean> {
    const r = await this.d.db.query("UPDATE terminal_pairings SET state='ENDED', ended_at=now() WHERE merchant_id=$1 AND terminal_device_id=$2 AND state='ACTIVE' RETURNING id", [this.d.merchantId, terminalId]);
    if (!r.rowCount) return false;
    await this.d.db.query("UPDATE payment_expectations SET state='EXPIRED', cancelled_by='POS', updated_at=now() WHERE merchant_id=$1 AND device_id=$2 AND state='WAITING' AND source='POS_PUSH'", [this.d.merchantId, terminalId]);
    await audit(this.d.db, this.d.merchantId, by.id, "terminal.unpair", { terminal: terminalId, by: by.name });
    this.changed(terminalId);
    return true;
  }

  /**
   * A manager resets the terminal's settings PIN (handbook section 10: "HQ can reset"). The PIN lives on the device only, so the server
   * cannot read or set it: it records the reset, and the device forgets its PIN when it next hears from the server and asks for a new one.
   */
  async resetPin(terminalId: string, by: { id: string | null; name: string }): Promise<boolean> {
    const r = await this.d.db.query("UPDATE devices SET terminal_pin_reset_at=now() WHERE merchant_id=$1 AND id=$2 RETURNING id", [this.d.merchantId, terminalId]);
    if (!r.rowCount) return false;
    await audit(this.d.db, this.d.merchantId, by.id, "terminal.pin_reset", { terminal: terminalId, by: by.name });
    this.changed(terminalId);
    return true;
  }

  // ---- what the terminal shows -----------------------------------------------------------------

  /**
   * Everything a terminal needs to draw its screen, asked for every second or so: who it is, the till it is paired with, its
   * settings, the payment it should be showing, and how the last one ended. Asking is also how the server knows it is there.
   */
  async state(device: { id: string; outletId: string; name: string }) {
    const { db, merchantId } = this.d;
    const seen = await db.query("UPDATE devices SET terminal_poll_at=now(), terminal_kind=COALESCE(terminal_kind,'soundbox') WHERE id=$1 RETURNING extract(epoch from terminal_pin_reset_at)*1000 AS pin_reset", [device.id]);
    const pinResetAt = seen.rows[0]?.pin_reset == null ? null : Math.round(Number(seen.rows[0].pin_reset));
    const now = this.d.now();
    const pairing = await this.pairingOf(device.id);
    const cfg = await this.d.paynowFor(device.outletId);
    const row = (await db.query(
      `SELECT payment_id, order_id, reference, amount_cents, state, source, cancelled_by, payer_name, proxy_value,
              extract(epoch from issued_at)*1000 AS issued, extract(epoch from expires_at)*1000 AS exp, extract(epoch from updated_at)*1000 AS upd
         FROM payment_expectations WHERE merchant_id=$1 AND device_id=$2 ORDER BY issued_at DESC, seq DESC LIMIT 1`,
      [merchantId, device.id],
    )).rows[0];
    let payment: null | Record<string, unknown> = null;
    if (row) {
      const exp = Number(row.exp);
      const st = row.state === "PAID" ? "PAID" : row.state === "EXPIRED" ? (row.cancelled_by === "SUPERSEDED" ? "SUPERSEDED" : row.cancelled_by ? "CANCELLED" : "EXPIRED") : now > exp ? "EXPIRED" : "LIVE";
      const standalone = String(row.order_id).startsWith(STANDALONE_ORDER);
      const due = standalone ? null : await this.d.orderDue(row.order_id as string);
      // Was the QR before this one on the same screen replaced by a payment from the till? (Handbook 3.2: say so.)
      const tookOver = row.source === "POS_PUSH" && st === "LIVE"
        ? !!(await db.query("SELECT 1 FROM payment_expectations WHERE merchant_id=$1 AND device_id=$2 AND source='STANDALONE' AND cancelled_by='SUPERSEDED' AND updated_at >= to_timestamp($3/1000.0) - interval '1 second' LIMIT 1", [merchantId, device.id, Number(row.issued)])).rowCount
        : false;
      payment = {
        paymentId: row.payment_id, state: st, amountCents: Number(row.amount_cents), reference: row.reference, issuedAt: Number(row.issued), expiresAt: exp,
        source: row.source === "POS_PUSH" ? "POS" : "SELF", orderLabel: due?.label ?? null, cancelledBy: row.cancelled_by ?? null,
        ...(st === "PAID" ? { payerName: (row.payer_name as string | null) || null, paidAt: Number(row.upd) } : {}),
        ...(st !== "LIVE" ? { endedAt: st === "EXPIRED" && !row.cancelled_by && row.state !== "EXPIRED" ? exp : Number(row.upd) } : {}),
        ...(st === "LIVE" && cfg ? { payload: buildPayload({ config: { ...cfg, proxyValue: row.proxy_value as string }, amountCents: Number(row.amount_cents), reference: row.reference as string, expiryDate: issueDate(Number(row.issued)) }) } : {}),
        ...(tookOver ? { tookOver: true } : {}),
      };
    }
    return {
      now,
      device: { id: device.id, name: device.name, merchantName: this.d.merchantName, outletName: await this.d.outletName(device.outletId) },
      pairing: pairing ? { posName: pairing.posName } : null,
      paynowReady: !!cfg, displayName: cfg?.displayName ?? null,
      config: await this.config(),
      payment,
      // Set once a manager has reset the settings PIN: the device forgets its PIN when this is newer than the reset it last acted on.
      ...(pinResetAt ? { pinResetAt } : {}),
    };
  }

  /** The keypad: a payment with no order. The QR is made here, never on the device. */
  async charge(device: { id: string; outletId: string }, amountCents: number): Promise<{ ok: true; paymentId: string } | { ok: false; error: string; maxCents?: number }> {
    const cfg = await this.d.paynowFor(device.outletId);
    if (!cfg) return { ok: false, error: "paynow_not_set_up" };
    const sb = await this.config();
    if (!Number.isInteger(amountCents) || amountCents <= 0) return { ok: false, error: "bad_amount" };
    if (amountCents > sb.standaloneMaxCents) return { ok: false, error: "over_keypad_limit", maxCents: sb.standaloneMaxCents };
    if (!sb.standaloneWhenPaired && (await this.pairingOf(device.id))) return { ok: false, error: "keypad_off_while_paired" };
    // A payment the till pushed has the screen: the keypad cannot take it away (handbook 3.3: pushed > keypad).
    const live = (await this.d.db.query("SELECT 1 FROM payment_expectations WHERE merchant_id=$1 AND device_id=$2 AND state='WAITING' AND source='POS_PUSH' AND expires_at > now()", [this.d.merchantId, device.id])).rowCount;
    if (live) return { ok: false, error: "pos_payment_showing" };
    try {
      const q = await issueQr(this.d.db, cfg, { merchantId: this.d.merchantId, orderId: `${STANDALONE_ORDER}${randomBytes(9).toString("base64url")}`, amountCents, channel: "S", now: this.d.now(), deviceId: device.id, source: "STANDALONE", ttlMs: sb.ttlSeconds * 1000 });
      return { ok: true, paymentId: q.paymentId };
    } catch (e) {
      if (e instanceof AmountNotAllowed) return { ok: false, error: "amount_not_allowed", maxCents: e.maxCents ?? undefined };
      throw e;
    }
  }

  /**
   * The till sends an order's PayNow payment to its paired Soundbox. Returns the QR either way: when no terminal is paired, or it is
   * not answering, the till shows the QR itself and is told why (`shown: false`), so PayNow never depends on the terminal.
   */
  async push(pos: { id: string; outletId: string }, orderId: string, cfg: PaynowConfig, dueCents: number): Promise<{ q: Awaited<ReturnType<typeof issueQr>>; terminal: null | { id: string; name: string; shown: boolean; why?: "offline" } }> {
    const t = (await this.terminalsOf(pos.id))[0] ?? null;
    const shown = !!t && t.online;
    const sb = shown ? await this.config() : null;
    const q = await issueQr(this.d.db, cfg, { merchantId: this.d.merchantId, orderId, amountCents: dueCents, channel: "P", now: this.d.now(), ...(shown ? { deviceId: t!.id, source: "POS_PUSH" as const, ttlMs: sb!.ttlSeconds * 1000 } : {}) });
    if (shown) this.changed(t!.id); // the Soundbox shows the till's QR at once
    return { q, terminal: t ? { id: t.id, name: t.name, shown, ...(shown ? {} : { why: "offline" as const }) } : null };
  }

  /** The terminal's own payment, checked to be its own. */
  private async own(deviceId: string, paymentId: string) {
    return (await this.d.db.query("SELECT payment_id, order_id, amount_cents, state, source, expires_at > now() AS in_time FROM payment_expectations WHERE merchant_id=$1 AND payment_id=$2 AND device_id=$3", [this.d.merchantId, paymentId, deviceId])).rows[0] ?? null;
  }

  /** Cancel what the terminal is showing. A payment against it afterwards lands in the unassigned pool. */
  async cancel(deviceId: string, paymentId: string): Promise<boolean> {
    const r = await this.d.db.query("UPDATE payment_expectations SET state='EXPIRED', cancelled_by='TERMINAL', updated_at=now() WHERE merchant_id=$1 AND payment_id=$2 AND device_id=$3 AND state='WAITING'", [this.d.merchantId, paymentId, deviceId]);
    return (r.rowCount ?? 0) > 0;
  }

  /** "New QR" after one ran out: the same amount (for an order, what it still owes), a new reference and a new countdown. */
  async regenerate(device: { id: string; outletId: string }, paymentId: string): Promise<{ ok: true; paymentId: string } | { ok: false; error: string }> {
    const old = await this.own(device.id, paymentId);
    if (!old || old.state === "PAID") return { ok: false, error: "not_found" };
    const cfg = await this.d.paynowFor(device.outletId);
    if (!cfg) return { ok: false, error: "paynow_not_set_up" };
    const sb = await this.config();
    if (String(old.order_id).startsWith(STANDALONE_ORDER)) return this.charge(device, Number(old.amount_cents));
    const due = await this.d.orderDue(old.order_id as string);
    if (!due || due.dueCents <= 0) return { ok: false, error: "nothing_to_pay" };
    const q = await issueQr(this.d.db, cfg, { merchantId: this.d.merchantId, orderId: old.order_id as string, amountCents: due.dueCents, channel: "P", now: this.d.now(), deviceId: device.id, source: "POS_PUSH", ttlMs: sb.ttlSeconds * 1000 });
    return { ok: true, paymentId: q.paymentId };
  }

  /** What the terminal says it did (shown the QR, announced the payment). For support only. */
  async ack(deviceId: string, paymentId: string, event: string): Promise<void> {
    if (event !== "shown" && event !== "announced" && event !== "announce_failed") return;
    if (!(await this.own(deviceId, paymentId))) return;
    await this.d.db.query("INSERT INTO terminal_acks (merchant_id, payment_id, device_id, event) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING", [this.d.merchantId, paymentId, deviceId, event]);
  }
}

export function registerTerminals(app: FastifyInstance, t: Terminals, d: TerminalDeps) {
  const { needs, needsDevice, db, merchantId } = d;
  const sessions = new FailureLimiter(30, 15 * 60_000);
  const guesses = new FailureLimiter(10, 15 * 60_000);
  const dev = (req: FastifyRequest) => ({ id: req.device!.id, outletId: req.device!.outletId, name: req.device!.name });

  // ---- the live stream (handbook 9.4): the terminal is told the moment its state changes, instead of asking every second ----
  // Server-sent events, the same as the kitchen's stream: a one-time ticket (an EventSource cannot send the device token), then the
  // terminal's whole state on connecting, on every change, and every few seconds as a safety net (it also keeps the "Soundbox is
  // there" signal fresh, and catches a QR running out). The terminal still asks by itself, more slowly, whenever the stream is down.
  const live = new Map<string, Set<() => void>>();
  const nudge = (deviceId?: string) => { for (const [id, set] of live) if (!deviceId || id === deviceId) for (const f of set) f(); };
  t.onChange = nudge;
  (app as unknown as { nudgeTerminals?: (deviceId?: string) => void }).nudgeTerminals = nudge;
  const tickets = new Map<string, { device: { id: string; outletId: string; name: string }; exp: number }>();
  app.post("/api/terminal/stream-ticket", { preHandler: needsDevice }, async (req) => {
    const now = Date.now();
    for (const [k, v] of tickets) if (v.exp < now) tickets.delete(k);
    const ticket = randomBytes(18).toString("base64url");
    tickets.set(ticket, { device: dev(req), exp: now + 60_000 });
    return { ticket };
  });
  app.get<{ Querystring: { ticket?: string } }>("/api/terminal/stream", async (req, reply) => {
    const got = tickets.get(String(req.query.ticket ?? ""));
    tickets.delete(String(req.query.ticket ?? ""));
    if (!got || got.exp < Date.now()) return reply.code(401).send({ error: "ticket_invalid" });
    const device = got.device;
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" });
    let busy = false, again = false, closed = false;
    const send = async () => {
      if (closed) return;
      if (busy) { again = true; return; }
      busy = true;
      try {
        // A device switched off or disconnected in the meantime is told so, and the stream ends.
        const ok = (await db.query("SELECT 1 FROM devices WHERE id=$1 AND merchant_id=$2 AND active", [device.id, merchantId])).rowCount;
        if (!ok) { res.write("event: revoked\ndata: {}\n\n"); res.end(); closed = true; return; }
        res.write(`event: state\ndata: ${JSON.stringify(await t.state(device))}\n\n`);
      } catch { /* the next beat tries again */ } finally {
        busy = false;
        if (again && !closed) { again = false; void send(); }
      }
    };
    const set = live.get(device.id) ?? new Set();
    set.add(send); live.set(device.id, set);
    void send();
    const beat = setInterval(() => void send(), 3000);
    req.raw.on("close", () => { closed = true; clearInterval(beat); set.delete(send); if (!set.size) live.delete(device.id); });
  });
  app.addHook("onClose", async () => { for (const set of live.values()) set.clear(); live.clear(); });

  // ---- the terminal itself (its device token; nobody signs in on a Soundbox) ----
  app.get("/api/terminal/state", { preHandler: needsDevice }, async (req) => t.state(dev(req)));
  app.post<{ Body: { amountCents?: number } | undefined }>("/api/terminal/charge", { preHandler: needsDevice }, async (req, reply) => {
    const r = await t.charge(dev(req), Number(req.body?.amountCents));
    nudge(req.device!.id);
    return r.ok ? r : reply.code(r.error === "bad_amount" ? 400 : 409).send(r);
  });
  app.post<{ Params: { id: string } }>("/api/terminal/payments/:id/cancel", { preHandler: needsDevice }, async (req, reply) => ((await t.cancel(req.device!.id, req.params.id).finally(() => nudge(req.device!.id))) ? { ok: true } : reply.code(404).send({ error: "not_live" })));
  app.post<{ Params: { id: string } }>("/api/terminal/payments/:id/regenerate", { preHandler: needsDevice }, async (req, reply) => {
    const r = await t.regenerate(dev(req), req.params.id);
    nudge(req.device!.id);
    return r.ok ? r : reply.code(r.error === "not_found" ? 404 : 409).send(r);
  });
  app.post<{ Body: { paymentId?: string; event?: string } | undefined }>("/api/terminal/ack", { preHandler: needsDevice }, async (req) => { await t.ack(req.device!.id, String(req.body?.paymentId ?? ""), String(req.body?.event ?? "")); return { ok: true }; });
  app.post("/api/terminal/unpair", { preHandler: needsDevice }, async (req, reply) => ((await t.unpair(req.device!.id, { id: null, name: req.device!.name })) ? { ok: true } : reply.code(404).send({ error: "not_paired" })));

  // ---- pairing: the terminal shows a code (no sign-in on it), a till types it ----
  app.post("/api/terminal/pairing-session", async (req, reply) => {
    if (sessions.blocked(req.ip)) return reply.code(429).send({ error: "too_many_attempts" });
    sessions.fail(req.ip);
    // A device that is already one of this shop's says so with its token; a new one has nothing, and the pairing creates it.
    const token = req.headers["x-device-token"];
    let deviceId: string | null = null;
    if (typeof token === "string" && token) {
      const r = await db.query("SELECT id FROM devices WHERE token_hash=$1 AND merchant_id=$2 AND active", [sha(token), merchantId]);
      deviceId = (r.rows[0]?.id as string | undefined) ?? null;
    }
    const s = await t.openSession(deviceId);
    return { id: s.id, secret: s.secret, code: s.code, expiresAt: s.expiresAt };
  });
  app.get<{ Params: { id: string }; Querystring: { secret?: string } }>("/api/terminal/pairing-session/:id", async (req, reply) => {
    const s = await t.sessionState(req.params.id, String(req.query.secret ?? ""));
    return s ?? reply.code(404).send({ error: "not_found" });
  });

  // ---- the till ----
  app.get("/api/terminals", { preHandler: needs("wallet.spend") }, async (req) => ({ terminals: await t.terminalsOf(req.device!.id) }));
  app.post<{ Body: { code?: string } | undefined }>("/api/terminals/pair", { preHandler: needs("wallet.spend") }, async (req, reply) => {
    if (guesses.blocked(req.ip)) return reply.code(429).send({ error: "too_many_attempts" });
    const r = await t.pair(String(req.body?.code ?? ""), dev(req), { id: req.staff!.id, name: req.staff!.name });
    if (!r.ok) { if (r.error === "bad_code") guesses.fail(req.ip); return reply.code(r.error === "bad_code" ? 404 : 409).send(r); }
    return r;
  });
  app.post<{ Params: { id: string } }>("/api/terminals/:id/unpair", { preHandler: needs("wallet.spend") }, async (req, reply) => {
    const mine = (await t.terminalsOf(req.device!.id)).some((x) => x.id === req.params.id);
    if (!mine) return reply.code(404).send({ error: "not_paired_with_this_till" });
    await t.unpair(req.params.id, { id: req.staff!.id, name: req.staff!.name });
    return { ok: true };
  });
  // The settings PIN is the manager's to reset, not any cashier's: it is what keeps the device's settings from the counter staff.
  app.post<{ Params: { id: string } }>("/api/terminals/:id/reset-pin", { preHandler: needs("staff.manage") }, async (req, reply) => {
    const mine = (await t.terminalsOf(req.device!.id)).some((x) => x.id === req.params.id);
    if (!mine) return reply.code(404).send({ error: "not_paired_with_this_till" });
    await t.resetPin(req.params.id, { id: req.staff!.id, name: req.staff!.name });
    return { ok: true };
  });

  // ---- settings ----
  app.get("/api/settings/soundbox", { preHandler: needs("wallet.read") }, async () => ({ config: await t.config(), alertChecks: await d.alertChecks() }));
  app.put<{ Body: unknown }>("/api/settings/soundbox", { preHandler: needs("staff.manage") }, async (req, reply) => {
    const r = await t.saveConfig(req.body);
    if (!r.ok) return reply.code(400).send(r);
    await audit(db, merchantId, req.staff!.id, "settings.soundbox", r.config);
    return r;
  });
}
