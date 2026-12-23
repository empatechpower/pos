import { randomBytes } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { checkStanding, formatMoney, type OrderEvent, type OrderState, type PaymentMethod } from "@pos/core";
import { audit, type Permission } from "./auth.js";
import type { Db } from "./db/pool.js";
import { seal as sealSecret, secretKey, unseal } from "./secrets.js";
import { MISPOS_ASK_MS, MISPOS_LIVE, MISPOS_TEST, MISPOS_WAIT_MS, NO_SUCH_ORDER, amountOf, centsOf, cleanPem, misposSend, newBizId, paymentOutcome, refundOutcome, type Json, type MisposAction, type MisposKeys, type MisposResult, type MisposTerminal } from "./yeahpayMispos.js";

/**
 * Card terminals the till sends payments to. The first provider is YeahPay (Cloud MISPOS, yeahpayMispos.ts): the till asks this
 * server, the server asks YeahPay, and YeahPay starts the payment on the terminal by its serial number. No hub and no cable.
 *
 * What the cashier sees is plain: "Card", "WeChat Pay". Who processes each one is stated in the manager's setup, not on the till
 * (TengSern, 22 Dec 2026).
 *
 * Rules this file keeps:
 *   - An order is paid only when YeahPay says so, in a signed answer or in the answer to an order query. No answer is never "failed":
 *     the payment may still go through at the terminal, so the server asks until it knows (YeahPay: use the terminal's own order
 *     query for this, not the online payments query).
 *   - The amount is what the server says the order still owes, never what the till says.
 *   - One terminal takes one payment at a time.
 *   - Nothing secret (the private key, a terminal's salt) is ever sent back to a screen or written to a log.
 */
export const TERMINAL_METHODS = [
  { id: "card", label: "Card", action: "TRADE.CARD.CONSUME", method: "card" as PaymentMethod, tender: "card", note: "Visa, Mastercard, American Express, UnionPay" },
  { id: "wechat", label: "WeChat Pay", action: "TRADE.QRCODE.WXZF", method: "other" as PaymentMethod, tender: "ct-ypwechat" },
  { id: "alipay", label: "Alipay", action: "TRADE.QRCODE.ZFBZF", method: "other" as PaymentMethod, tender: "ct-ypalipay" },
  { id: "grabpay", label: "GrabPay", action: "TRADE.QRCODE.GrabPay", method: "other" as PaymentMethod, tender: "ct-ypgrabpay" },
  { id: "dash", label: "Dash", action: "TRADE.QRCODE.DashPay", method: "other" as PaymentMethod, tender: "ct-ypdash" },
  { id: "thaiqr", label: "Thai QR", action: "TRADE.QRCODE.LiquidPay", method: "other" as PaymentMethod, tender: "ct-ypthaiqr" },
  // PayNow through the terminal's provider. Off unless the shop turns it on: PayNow is normally taken straight into the shop's own bank.
  { id: "paynow", label: "PayNow (terminal)", action: "TRADE.QRCODE.PayNowPay", method: "paynow" as PaymentMethod, tender: undefined },
] as const;
export type TerminalMethod = (typeof TERMINAL_METHODS)[number]["id"];
const METHOD = new Map<string, (typeof TERMINAL_METHODS)[number]>(TERMINAL_METHODS.map((m) => [m.id, m]));
const isMethod = (v: unknown): v is TerminalMethod => typeof v === "string" && METHOD.has(v);

const SETTING = "card_terminals";
interface StoredTerminal { id: string; name: string; outletId: string; deviceSn: string; sealedSalt: string; at: string }
interface Stored {
  keys?: { appId: string; mode: "live" | "test"; sealed: string; at: string };
  terminals: StoredTerminal[];
  methods: TerminalMethod[];
  /** How a terminal payment is given back: through the terminal's own channel (proved live), or through the YeahPay online account's reversal. */
  refundVia: "terminal" | "account";
}
const EMPTY: Stored = { terminals: [], methods: ["card"], refundVia: "terminal" };

/** How long a payment may be WAITING before the server stops trusting that its own call is still open, and asks. */
const WAITING_MS = MISPOS_WAIT_MS + 10_000;
/** A payment with no clear answer after this long: staff are told. The server keeps asking, slowly, for a day. */
const UNKNOWN_AFTER_MS = 10 * 60_000;
const GIVE_UP_MS = 24 * 3_600_000;
const nextLook = (age: number) => (age < 5 * 60_000 ? 5_000 : age < 30 * 60_000 ? 60_000 : 10 * 60_000);

type Needs = (p: Permission) => (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
export interface CardTerminalDeps {
  db: Db; merchantId: string; env: NodeJS.ProcessEnv; fetch: typeof fetch; now: () => number;
  needs: Needs;
  brandWide: (req: FastifyRequest) => Promise<boolean>;
  outlets: () => Promise<Array<{ id: string; name: string }>>;
  /** An order as the server has it, what it still owes, and the outlet that took it. Null when there is no such order. */
  order: (orderId: string) => Promise<{ order: OrderState; dueCents: number; outletId: string | null } | null>;
  ingest: (events: OrderEvent[], outletId?: string) => Promise<unknown>;
  tell: (text: string, outletId?: string | null) => Promise<void>;
  /** For tests: how long the payment call waits (the real wait is 170 seconds). */
  waitMs?: number;
}

interface Row {
  payment_id: string; order_id: string; outlet_id: string | null; terminal_id: string; device_sn: string; method: TerminalMethod; amount_cents: number; check_id: string | null;
  state: "WAITING" | "CHECKING" | "PAID" | "FAILED" | "UNKNOWN"; message: string | null; provider_order_id: string | null; pay_way: string | null; applied: boolean;
  cancel_asked_at: Date | null; created_at: Date; next_check_at: Date | null; refund_biz_id: string | null; refund_id: string | null; refund_state: "PENDING" | "DONE" | "FAILED" | null; refund_at: Date | null;
}

/** What the cashier is told when a payment did not go through. Plain words; the provider's own text only when it says something useful. */
function plainFailure(code: number | null, msg: string): string {
  switch (code) {
    case 40002: return "This terminal is not linked to the shop's account yet. Ask a manager to check the terminal setup.";
    case 40003: return "Cloud Payment is switched off on the terminal. Turn it on in the terminal's Settings, then try again.";
    case 40012: return "The terminal could not be reached. Check that it is switched on and connected, then try again.";
    case 401: case 40001: return "The terminal's keys are not right. Ask a manager to check the terminal setup.";
    case 555: return "The payment service is busy. Wait a moment and try again.";
    case -1001: return "The terminal is busy with another payment. Finish or cancel that one first.";
    case -1027: return "The payment was cancelled.";
    case -1028: return "The card could not be read. Try again.";
    case -1031: return "The payment ran out of time on the terminal.";
    default: return msg && !/^success$/i.test(msg) ? `The payment did not go through: ${msg}` : "The payment did not go through.";
  }
}

export function registerCardTerminals(app: FastifyInstance, d: CardTerminalDeps) {
  const { db, merchantId } = d;

  // ---- setup ------------------------------------------------------------------------------------------------------

  async function stored(): Promise<Stored> {
    const v = (await db.query("SELECT value FROM merchant_settings WHERE merchant_id=$1 AND key=$2", [merchantId, SETTING])).rows[0]?.value as Partial<Stored> | undefined;
    if (!v || typeof v !== "object") return { ...EMPTY, terminals: [] };
    return {
      ...(v.keys ? { keys: v.keys } : {}),
      terminals: Array.isArray(v.terminals) ? v.terminals : [],
      methods: Array.isArray(v.methods) ? v.methods.filter(isMethod) : EMPTY.methods,
      refundVia: v.refundVia === "account" ? "account" : "terminal",
    };
  }
  const save = (s: Stored) => db.query("INSERT INTO merchant_settings (merchant_id, key, value) VALUES ($1,$2,$3::jsonb) ON CONFLICT (merchant_id, key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()", [merchantId, SETTING, JSON.stringify(s)]);

  /** The keys and one terminal's salt, opened. Null when anything is missing or cannot be read with the server's key. */
  function opened(s: Stored, t: StoredTerminal): { keys: MisposKeys; terminal: MisposTerminal } | null {
    const key = secretKey(d.env);
    if (!key || !s.keys) return null;
    const raw = unseal(s.keys.sealed, key), salt = unseal(t.sealedSalt, key);
    if (!raw || !salt) return null;
    try {
      const k = JSON.parse(raw) as { privateKeyPem: string; serverPublicPem: string };
      return { keys: { appId: s.keys.appId, privateKeyPem: k.privateKeyPem, serverPublicPem: k.serverPublicPem, baseUrl: s.keys.mode === "test" ? MISPOS_TEST : MISPOS_LIVE }, terminal: { deviceSn: t.deviceSn, salt } };
    } catch { return null; }
  }

  const view = async () => {
    const s = await stored(), outlets = await d.outlets();
    return {
      canSave: !!secretKey(d.env),
      provider: "YeahPay",
      keys: s.keys ? { appId: s.keys.appId, mode: s.keys.mode, savedAt: s.keys.at } : null,
      terminals: s.terminals.map((t) => ({ id: t.id, name: t.name, outletId: t.outletId, outletName: outlets.find((o) => o.id === t.outletId)?.name ?? t.outletId, deviceSn: t.deviceSn, savedAt: t.at })),
      methods: s.methods, refundVia: s.refundVia,
      allMethods: TERMINAL_METHODS.map((m) => ({ id: m.id, label: m.label, ...("note" in m ? { note: m.note } : {}) })),
      outlets: outlets.map((o) => ({ id: o.id, name: o.name })),
    };
  };
  const manage = { preHandler: d.needs("staff.manage") };
  const owner = async (req: FastifyRequest, reply: FastifyReply): Promise<boolean> => {
    if (!(await d.brandWide(req))) { void reply.code(403).send({ error: "brand_only" }); return false; }
    if (req.staff!.role !== "owner") { void reply.code(403).send({ error: "owner_only", message: "Only an owner can change the card terminal setup." }); return false; }
    return true;
  };
  const noKey = (reply: FastifyReply) => reply.code(409).send({ error: "secrets_key_missing", message: "The server has no key to keep secrets with (SECRETS_KEY), so nothing can be saved." });
  const text = (v: unknown, max: number): string => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, max) : "");

  app.get("/api/settings/card-terminals", manage, async (req, reply) => {
    if (!(await d.brandWide(req))) return reply.code(403).send({ error: "brand_only" });
    return view();
  });

  // The account with the provider: the App ID, our private key and their public key. One for the whole shop.
  app.put<{ Body: Record<string, unknown> }>("/api/settings/card-terminals/keys", manage, async (req, reply) => {
    if (!(await owner(req, reply))) return reply;
    const key = secretKey(d.env);
    if (!key) return noKey(reply);
    const b = req.body ?? {}, appId = text(b.appId, 64), mode = b.mode === "test" ? "test" : "live";
    const privateKeyPem = cleanPem(b.privateKeyPem, "private"), serverPublicPem = cleanPem(b.serverPublicPem, "public");
    if (!/^[A-Za-z0-9_-]{4,64}$/.test(appId)) return reply.code(400).send({ error: "bad_values", message: "The App ID is letters and digits, with no spaces." });
    if (!privateKeyPem) return reply.code(400).send({ error: "bad_values", message: "Paste the whole private key, from -----BEGIN to -----END." });
    if (!serverPublicPem) return reply.code(400).send({ error: "bad_values", message: "Paste YeahPay's whole public key, from -----BEGIN to -----END." });
    const s = await stored();
    s.keys = { appId, mode, sealed: sealSecret(JSON.stringify({ privateKeyPem, serverPublicPem }), key), at: new Date(d.now()).toISOString() };
    await save(s);
    await audit(db, merchantId, req.staff!.id, "settings.card_terminal_keys_saved", { appId, mode });
    return view();
  });
  app.delete("/api/settings/card-terminals/keys", manage, async (req, reply) => {
    if (!(await owner(req, reply))) return reply;
    const s = await stored();
    if (s.keys) { delete s.keys; await save(s); await audit(db, merchantId, req.staff!.id, "settings.card_terminal_keys_removed", {}); }
    return view();
  });

  // A terminal: its name, the outlet it stands in, its serial number, and its own salt.
  app.post<{ Body: Record<string, unknown> }>("/api/settings/card-terminals/terminals", manage, async (req, reply) => {
    if (!(await owner(req, reply))) return reply;
    const key = secretKey(d.env);
    if (!key) return noKey(reply);
    const b = req.body ?? {}, name = text(b.name, 40), outletId = text(b.outletId, 80), deviceSn = text(b.deviceSn, 40).toUpperCase(), salt = typeof b.salt === "string" ? b.salt.trim() : "";
    if (!name) return reply.code(400).send({ error: "bad_values", message: "Give the terminal a name." });
    if (!(await d.outlets()).some((o) => o.id === outletId)) return reply.code(400).send({ error: "bad_values", message: "Choose the outlet the terminal is in." });
    if (!/^[A-Z0-9]{6,40}$/.test(deviceSn)) return reply.code(400).send({ error: "bad_values", message: "The serial number is on the back of the terminal: letters and digits only." });
    if (salt.length < 8 || salt.length > 200 || /\s/.test(salt)) return reply.code(400).send({ error: "bad_values", message: "Type this terminal's secret from YeahPay, with no spaces." });
    const s = await stored();
    if (s.terminals.some((t) => t.deviceSn === deviceSn)) return reply.code(409).send({ error: "already_added", message: "A terminal with this serial number is already here." });
    const id = `t${randomBytes(6).toString("hex")}`;
    s.terminals.push({ id, name, outletId, deviceSn, sealedSalt: sealSecret(salt, key), at: new Date(d.now()).toISOString() });
    await save(s);
    await audit(db, merchantId, req.staff!.id, "settings.card_terminal_added", { id, name, outletId, deviceSn });
    return view();
  });
  app.put<{ Params: { id: string }; Body: Record<string, unknown> }>("/api/settings/card-terminals/terminals/:id", manage, async (req, reply) => {
    if (!(await owner(req, reply))) return reply;
    const s = await stored(), t = s.terminals.find((x) => x.id === req.params.id);
    if (!t) return reply.code(404).send({ error: "not_found" });
    const b = req.body ?? {};
    if (b.name !== undefined) { const name = text(b.name, 40); if (!name) return reply.code(400).send({ error: "bad_values", message: "Give the terminal a name." }); t.name = name; }
    if (b.outletId !== undefined) { const o = text(b.outletId, 80); if (!(await d.outlets()).some((x) => x.id === o)) return reply.code(400).send({ error: "bad_values", message: "Choose the outlet the terminal is in." }); t.outletId = o; }
    if (b.salt !== undefined && b.salt !== "") {
      const key = secretKey(d.env);
      if (!key) return noKey(reply);
      const salt = typeof b.salt === "string" ? b.salt.trim() : "";
      if (salt.length < 8 || salt.length > 200 || /\s/.test(salt)) return reply.code(400).send({ error: "bad_values", message: "Type this terminal's secret from YeahPay, with no spaces." });
      t.sealedSalt = sealSecret(salt, key);
    }
    t.at = new Date(d.now()).toISOString();
    await save(s);
    await audit(db, merchantId, req.staff!.id, "settings.card_terminal_changed", { id: t.id, name: t.name, outletId: t.outletId, saltChanged: b.salt !== undefined && b.salt !== "" });
    return view();
  });
  app.delete<{ Params: { id: string } }>("/api/settings/card-terminals/terminals/:id", manage, async (req, reply) => {
    if (!(await owner(req, reply))) return reply;
    const s = await stored(), t = s.terminals.find((x) => x.id === req.params.id);
    if (!t) return view();
    s.terminals = s.terminals.filter((x) => x.id !== t.id);
    await save(s);
    await audit(db, merchantId, req.staff!.id, "settings.card_terminal_removed", { id: t.id, name: t.name, deviceSn: t.deviceSn });
    return view();
  });
  // Which ways of paying the till sends to the terminal, and how a terminal payment is given back.
  app.put<{ Body: Record<string, unknown> }>("/api/settings/card-terminals/options", manage, async (req, reply) => {
    if (!(await owner(req, reply))) return reply;
    const b = req.body ?? {}, s = await stored();
    if (b.methods !== undefined) {
      if (!Array.isArray(b.methods) || !b.methods.every(isMethod)) return reply.code(400).send({ error: "bad_values" });
      s.methods = TERMINAL_METHODS.map((m) => m.id).filter((id) => (b.methods as string[]).includes(id));
    }
    if (b.refundVia !== undefined) {
      if (b.refundVia !== "terminal" && b.refundVia !== "account") return reply.code(400).send({ error: "bad_values" });
      s.refundVia = b.refundVia;
    }
    await save(s);
    await audit(db, merchantId, req.staff!.id, "settings.card_terminal_options", { methods: s.methods, refundVia: s.refundVia });
    return view();
  });
  /**
   * Is this terminal reachable with these keys? Asks YeahPay about an order number that was never used: no money moves, and nothing
   * appears on the terminal. "No such order" is the good answer: the keys, the salt and the terminal's link to the account all work.
   */
  app.post<{ Params: { id: string } }>("/api/settings/card-terminals/terminals/:id/test", manage, async (req, reply) => {
    if (!(await d.brandWide(req))) return reply.code(403).send({ error: "brand_only" });
    const s = await stored(), t = s.terminals.find((x) => x.id === req.params.id);
    if (!t) return reply.code(404).send({ error: "not_found" });
    const o = opened(s, t);
    if (!o) return { ok: false, message: s.keys ? "The saved keys cannot be read. Save them again." : "Save the account's keys first." };
    const r = await misposSend(d.fetch, o.keys, o.terminal, "TRADE.QUERY.ORDER", { bizOrderId: newBizId("RZ"), bizRefundId: "" }, { waitMs: MISPOS_ASK_MS });
    const code = r.kind === "silent" ? null : r.code;
    const ok = code !== null && (code === 0 || NO_SUCH_ORDER.has(code));
    const known = code !== null && [40002, 40003, 40012, 401, 40001, 555].includes(code);
    const message = ok ? "Connected. YeahPay accepted the keys for this terminal."
      : r.kind === "silent" ? `No usable answer from YeahPay (${r.why}). If the secret is wrong, their answer cannot be read: check it and try again.`
        : known ? plainFailure(code, r.msg) : `YeahPay answered with code ${code}${r.msg ? `: ${r.msg}` : ""}.`;
    await audit(db, merchantId, req.staff!.id, "settings.card_terminal_tested", { id: t.id, deviceSn: t.deviceSn, ok, code });
    return { ok, message };
  });

  // ---- paying -----------------------------------------------------------------------------------------------------

  const rowOf = async (paymentId: string): Promise<Row | null> => ((await db.query("SELECT * FROM card_terminal_payments WHERE merchant_id=$1 AND payment_id=$2", [merchantId, paymentId])).rows[0] as Row | undefined) ?? null;
  /** The calls this server has open right now. A WAITING payment that is not here was sent by a server that has since restarted. */
  const open = new Set<string>();

  /** Move a payment on, only from a state that is not final. False when it was final already (another answer got there first). */
  async function settle(paymentId: string, to: Row["state"], f: { message?: string | null; providerOrderId?: string | null; payWay?: string | null } = {}): Promise<boolean> {
    const at = d.now();
    const r = await db.query(
      `UPDATE card_terminal_payments SET state=$3, message=$4, provider_order_id=COALESCE($5, provider_order_id), pay_way=COALESCE($6, pay_way), updated_at=to_timestamp($7/1000.0),
              next_check_at = CASE WHEN $3 IN ('CHECKING','UNKNOWN') THEN to_timestamp($8/1000.0) ELSE NULL END
        WHERE merchant_id=$1 AND payment_id=$2 AND state IN ('WAITING','CHECKING','UNKNOWN')`,
      [merchantId, paymentId, to, f.message ?? null, f.providerOrderId ?? null, f.payWay ?? null, at, at + 5_000]);
    return (r.rowCount ?? 0) > 0;
  }

  /** YeahPay says it is paid: put it on the order, or, if the order can no longer take it, give it straight back and tell the managers. */
  async function paid(row: Row, data: Record<string, Json>): Promise<void> {
    const providerOrderId = typeof data.orderId === "string" && data.orderId ? data.orderId : null;
    const payWay = String(data.payWay ?? data.payWayCode ?? "").slice(0, 40) || null;
    const got = centsOf(data.amount ?? data.orderAmount ?? data.receiveAmount);
    if (!(await settle(row.payment_id, "PAID", { providerOrderId, payWay }))) return;
    const fresh = { ...row, state: "PAID" as const, provider_order_id: providerOrderId, pay_way: payWay };
    const m = METHOD.get(row.method)!;
    const found = await d.order(row.order_id);
    const o = found?.order;
    // It may pay part of the order, or one check of a split bill, but never more than is still owed there.
    const owedNow = !o ? 0 : row.check_id ? Math.min(found!.dueCents, checkStanding(o, row.check_id)?.exactDueCents ?? 0) : found!.dueCents;
    const fits = !!o && o.stage !== "cancelled" && !o.voided && row.amount_cents <= owedNow && (Number.isNaN(got) || got === row.amount_cents) && !!providerOrderId;
    if (fits) {
      const card = typeof data.cardNo === "string" && /\d{4}$/.test(data.cardNo) ? ` ····${data.cardNo.slice(-4)}` : "";
      await d.ingest([{
        id: `cardterminal-${row.payment_id}`, orderId: row.order_id, deviceId: "server", ts: d.now(), seq: d.now(), type: "PaymentRecorded",
        paymentId: `yeahpay:${providerOrderId}`, method: m.method, ...(m.tender ? { tender: m.tender } : {}), ...(m.tender?.startsWith("ct-") ? { tenderName: m.label } : {}),
        amountCents: row.amount_cents, confirmed: true, ...(row.check_id ? { checkId: row.check_id } : {}), ...(payWay ? { reference: `${payWay}${card}`.slice(0, 40) } : {}),
      } as unknown as OrderEvent], row.outlet_id ?? undefined);
      await db.query("UPDATE card_terminal_payments SET applied=true WHERE merchant_id=$1 AND payment_id=$2", [merchantId, row.payment_id]);
      return;
    }
    // Paid, but not for this order as it stands now (it was cancelled or paid another way meanwhile, or the amount differs).
    const why = !o ? "the order is gone" : o.stage === "cancelled" || o.voided ? "the order was cancelled" : !providerOrderId ? "YeahPay gave no order number" : "the order no longer owes this amount";
    console.error(`[card-terminal] payment ${row.payment_id} for order ${row.order_id} was paid but not applied: ${why}`);
    await db.query("UPDATE card_terminal_payments SET message=$3 WHERE merchant_id=$1 AND payment_id=$2", [merchantId, row.payment_id, "The payment was taken but could not be put on this order, so it is being given back to the customer. A manager has been told."]);
    const back = providerOrderId ? await giveBack(fresh, `auto-${row.payment_id}`) : "failed";
    await audit(db, merchantId, null, "card_terminal.paid_not_applied", { paymentId: row.payment_id, orderId: row.order_id, amountCents: row.amount_cents, why, givenBack: back }).catch(() => undefined);
    await d.tell(`A ${m.label} payment of ${formatMoney(row.amount_cents)} was taken on the card terminal for order ${o?.queueNumber ?? row.order_id.slice(0, 8)}, but ${why}. ${back === "done" ? "It has been given back to the customer." : back === "pending" ? "It is being given back to the customer; you will be told if that fails." : "It could NOT be given back automatically: please refund it on the terminal or in the YeahPay portal."}${providerOrderId ? ` YeahPay order ${providerOrderId}.` : ""}`, row.outlet_id).catch(() => undefined);
  }

  /** Ask YeahPay how a payment ended, and act on a clear answer. Returns the state it is in afterwards. */
  async function ask(row: Row): Promise<Row["state"]> {
    const s = await stored(), t = s.terminals.find((x) => x.id === row.terminal_id) ?? s.terminals.find((x) => x.deviceSn === row.device_sn);
    const o = t ? opened(s, t) : null;
    if (!o) return row.state; // the setup was removed: nothing can be asked until it is back
    const r = await misposSend(d.fetch, o.keys, o.terminal, "TRADE.QUERY.ORDER", { bizOrderId: row.payment_id, bizRefundId: "" }, { waitMs: MISPOS_ASK_MS });
    const code = r.kind === "silent" ? null : r.code;
    if (code !== null && NO_SUCH_ORDER.has(code)) {
      // YeahPay has no such order. Right after sending, that can simply mean it has not been written down yet.
      if (d.now() - row.created_at.getTime() < (row.state === "WAITING" ? 60_000 : 20_000)) return row.state;
      await settle(row.payment_id, "FAILED", { message: "The payment never reached the terminal." });
      return "FAILED";
    }
    const out = paymentOutcome(r);
    if (out.state === "paid" && out.data) { await paid(row, out.data); return "PAID"; }
    if (out.state === "failed") { await settle(row.payment_id, "FAILED", { message: plainFailure(code, out.message) }); return "FAILED"; }
    return row.state;
  }

  /** The long call: send the payment to the terminal and wait for the customer. */
  async function run(row: Row, keys: MisposKeys, terminal: MisposTerminal): Promise<void> {
    open.add(row.payment_id);
    try {
      const m = METHOD.get(row.method)!;
      const r = await misposSend(d.fetch, keys, terminal, m.action as MisposAction, { amount: amountOf(row.amount_cents), bizOrderId: row.payment_id }, { waitMs: d.waitMs ?? MISPOS_WAIT_MS, saleSn: "REZEIN" });
      const out = paymentOutcome(r);
      if (out.state === "paid" && out.data) return void (await paid(row, out.data));
      const code = r.kind === "silent" ? null : r.code;
      // Turned away at the gateway: the terminal never had it.
      if (out.state === "failed" && r.kind === "refused") return void (await settle(row.payment_id, "FAILED", { message: plainFailure(code, out.message) }));
      // Anything else came from the terminal, or did not come at all. A "failed" from the terminal is checked once with an order
      // query before it is believed (YeahPay: a payment can turn around after a timeout), and no answer is never a failure.
      await settle(row.payment_id, "CHECKING", { message: out.state === "failed" ? plainFailure(code, out.message) : null });
      const now = await rowOf(row.payment_id);
      if (now && now.state === "CHECKING") {
        const after = await ask(now);
        if (after === "CHECKING" && out.state === "failed") await settle(row.payment_id, "FAILED", { message: plainFailure(code, out.message) });
      }
    } catch (e) {
      console.error(`[card-terminal] payment ${row.payment_id}:`, (e as Error).message);
      await settle(row.payment_id, "CHECKING").catch(() => undefined);
    } finally { open.delete(row.payment_id); }
  }

  const pay = { preHandler: d.needs("wallet.spend") };
  const statusOf = (r: Row) => ({
    paymentId: r.payment_id, orderId: r.order_id, method: r.method, amountCents: r.amount_cents, ...(r.check_id ? { checkId: r.check_id } : {}),
    // waiting: the customer is at the terminal. checking: asking how it ended. paid / failed: final. unknown: a manager must look.
    // A paid payment counts for the till once it is on the order. One that could not be put on the order (and is being given back)
    // carries the reason; in the moment between the two it is still "checking".
    state: r.state === "PAID" ? (r.applied ? "paid" : r.message ? "failed" : "checking") : r.state.toLowerCase(),
    ...(r.message ? { message: r.message } : {}),
    ...(r.pay_way ? { payWay: r.pay_way } : {}),
  });

  // What this till can send to a terminal: the terminals of its outlet, and the ways of paying the shop has switched on.
  app.get("/api/payments/terminal/options", pay, async (req) => {
    const s = await stored(), mine = s.keys ? s.terminals.filter((t) => t.outletId === req.device!.outletId) : [];
    return { terminals: mine.map((t) => ({ id: t.id, name: t.name })), methods: mine.length ? s.methods.map((id) => ({ id, label: METHOD.get(id)!.label })) : [] };
  });

  app.post<{ Body: { orderId?: string; method?: string; terminalId?: string; /** One check of a split bill. */ checkId?: string; /** Part of what is owed: the rest is paid another way. Left out, the terminal takes all that is owed. */ amountCents?: number } | undefined }>("/api/payments/terminal/charge", pay, async (req, reply) => {
    const orderId = String(req.body?.orderId ?? ""), method = req.body?.method;
    const s = await stored();
    if (!isMethod(method) || !s.methods.includes(method)) return reply.code(400).send({ error: "method_not_offered" });
    const mine = s.terminals.filter((t) => t.outletId === req.device!.outletId);
    const t = req.body?.terminalId ? mine.find((x) => x.id === req.body!.terminalId) : mine.length === 1 ? mine[0] : undefined;
    if (!t) return reply.code(409).send({ error: mine.length > 1 ? "choose_terminal" : "no_terminal", terminals: mine.map((x) => ({ id: x.id, name: x.name })) });
    const o = opened(s, t);
    if (!o) return reply.code(409).send({ error: "terminal_not_set_up", message: "The card terminal's keys are missing or cannot be read. A manager sets them in Settings." });
    const found = orderId ? await d.order(orderId) : null;
    if (!found) return reply.code(404).send({ error: "order_not_found" });
    if (found.order.stage === "cancelled" || found.order.voided || found.dueCents <= 0) return reply.code(409).send({ error: "nothing_to_pay" });
    // What the terminal may take: all that the order still owes, or all that one check of a split bill still owes, or a part of either
    // (the boss, 23 Dec 2026: each check is an order of its own at the terminal, and any order may be paid by several methods).
    const checkId = typeof req.body?.checkId === "string" && req.body.checkId ? req.body.checkId : null;
    const standing = checkId ? checkStanding(found.order, checkId) : null;
    if (checkId && !standing) return reply.code(404).send({ error: "check_not_found" });
    const owed = standing ? Math.min(standing.exactDueCents, found.dueCents) : found.dueCents;
    if (owed <= 0) return reply.code(409).send({ error: "nothing_to_pay" });
    const asked = req.body?.amountCents;
    if (asked !== undefined && (!Number.isInteger(asked) || asked <= 0 || asked > owed)) return reply.code(400).send({ error: "bad_amount", message: `The amount must be more than zero and no more than what is owed (${formatMoney(owed)}).`, owedCents: owed });
    const amount = asked ?? owed;
    // The same order is already at a terminal: the till is shown that payment again, never a second one.
    const live = (await db.query("SELECT * FROM card_terminal_payments WHERE merchant_id=$1 AND order_id=$2 AND state IN ('WAITING','CHECKING','UNKNOWN') ORDER BY created_at DESC LIMIT 1", [merchantId, orderId])).rows[0] as Row | undefined;
    if (live) return { ...statusOf(live), terminal: { id: live.terminal_id, name: s.terminals.find((x) => x.id === live.terminal_id)?.name ?? "" }, resumed: true };
    // One terminal, one payment at a time.
    const busy = (await db.query("SELECT order_id FROM card_terminal_payments WHERE merchant_id=$1 AND device_sn=$2 AND state='WAITING' AND created_at > to_timestamp($3/1000.0) LIMIT 1", [merchantId, t.deviceSn, d.now() - WAITING_MS])).rows[0];
    if (busy) return reply.code(409).send({ error: "terminal_busy", message: `${t.name} is taking another payment. Finish or cancel that one first.` });
    const paymentId = newBizId("RZ"), at = d.now();
    await db.query(
      "INSERT INTO card_terminal_payments (merchant_id, payment_id, order_id, outlet_id, terminal_id, device_sn, method, amount_cents, pos_device_id, staff_id, created_at, updated_at, next_check_at, check_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,to_timestamp($11/1000.0),to_timestamp($11/1000.0),to_timestamp($12/1000.0),$13)",
      [merchantId, paymentId, orderId, found.outletId ?? req.device!.outletId, t.id, t.deviceSn, method, amount, req.device!.id, req.staff?.id ?? null, at, at + WAITING_MS, checkId]);
    const row = (await rowOf(paymentId))!;
    void run(row, o.keys, o.terminal);
    return { ...statusOf(row), terminal: { id: t.id, name: t.name } };
  });

  app.get<{ Params: { id: string } }>("/api/payments/terminal/status/:id", pay, async (req, reply) => {
    let row = await rowOf(req.params.id);
    if (!row) return reply.code(404).send({ error: "not_found" });
    // The till is watching this payment, so it is asked about as soon as a look is due, without waiting for the server's own round.
    // That covers a payment with no clear answer, and one sent by a server that has since restarted (a deploy in the middle of a
    // payment), whose call nobody is waiting on any more.
    const at = d.now(), orphan = row.state === "WAITING" && !open.has(row.payment_id) && at - row.created_at.getTime() > 5_000;
    const due = (row.state === "CHECKING" || row.state === "UNKNOWN") && !open.has(row.payment_id) && (!row.next_check_at || row.next_check_at.getTime() <= at);
    if (orphan || due) {
      await db.query("UPDATE card_terminal_payments SET next_check_at=to_timestamp($3/1000.0) WHERE merchant_id=$1 AND payment_id=$2", [merchantId, row.payment_id, at + 4_000]);
      await ask(row);
      row = (await rowOf(req.params.id))!;
    }
    // Once it is on the order the till is told what the order still owes, so it knows whether the sale is finished or a part was paid.
    if (row.state === "PAID" && row.applied) return { ...statusOf(row), leftCents: Math.max(0, (await d.order(row.order_id))?.dueCents ?? 0) };
    return statusOf(row);
  });

  // The customer changed their mind, or the cashier sent the wrong thing: ask the terminal to drop it. The payment is over only when
  // YeahPay says so; a card already being read cannot be stopped.
  app.post<{ Params: { id: string } }>("/api/payments/terminal/:id/cancel", pay, async (req, reply) => {
    const row = await rowOf(req.params.id);
    if (!row) return reply.code(404).send({ error: "not_found" });
    if (row.state === "PAID" || row.state === "FAILED") return statusOf(row);
    const s = await stored(), t = s.terminals.find((x) => x.id === row.terminal_id), o = t ? opened(s, t) : null;
    if (!o) return reply.code(409).send({ error: "terminal_not_set_up" });
    await db.query("UPDATE card_terminal_payments SET cancel_asked_at=to_timestamp($3/1000.0) WHERE merchant_id=$1 AND payment_id=$2", [merchantId, row.payment_id, d.now()]);
    const r = await misposSend(d.fetch, o.keys, o.terminal, "TRADE.CANCEL.ORDER", { bizOrderId: row.payment_id, bizRefundId: "" }, { waitMs: MISPOS_ASK_MS });
    const code = r.kind === "silent" ? null : r.code;
    if (code === -1025) return { ...statusOf(row), message: "The customer's card is already being read, so it cannot be cancelled now. Wait for the terminal to finish." };
    // Whatever the cancel said, only the payment's own state counts.
    const after = await ask((await rowOf(row.payment_id))!);
    if (after === "WAITING" || after === "CHECKING" || after === "UNKNOWN") {
      if (code === 0 || (code !== null && NO_SUCH_ORDER.has(code))) await settle(row.payment_id, "FAILED", { message: "The payment was cancelled." });
    }
    return statusOf((await rowOf(row.payment_id))!);
  });

  // ---- giving back ------------------------------------------------------------------------------------------------

  /** Give a paid terminal payment back through the terminal's own channel: a card is voided (or refunded once the day has been settled), a wallet payment is refunded. */
  async function giveBack(row: Row, refundId: string): Promise<"done" | "pending" | "failed"> {
    if (row.refund_state === "DONE") return "done";
    if (row.refund_state === "PENDING") return "pending";
    const s = await stored(), t = s.terminals.find((x) => x.id === row.terminal_id) ?? s.terminals.find((x) => x.deviceSn === row.device_sn), o = t ? opened(s, t) : null;
    if (!o) return "failed";
    const mark = (bizId: string, state: "PENDING" | "DONE" | "FAILED") => db.query("UPDATE card_terminal_payments SET refund_biz_id=$3, refund_id=$4, refund_state=$5, refund_at=to_timestamp($6/1000.0), next_check_at = CASE WHEN $5='PENDING' THEN to_timestamp($7/1000.0) ELSE next_check_at END WHERE merchant_id=$1 AND payment_id=$2", [merchantId, row.payment_id, bizId, refundId, state, d.now(), d.now() + 15_000]);
    const attempt = async (action: MisposAction, withAmount: boolean): Promise<{ state: "done" | "failed" | "unknown"; bizId: string }> => {
      const bizId = newBizId(action === "TRADE.CARD.CANCEL" ? "RZV" : "RZR");
      // Written down before it is sent, so an answer that never comes can still be asked about.
      await mark(bizId, "PENDING");
      const r = await misposSend(d.fetch, o.keys, o.terminal, action, { ...(withAmount ? { amount: amountOf(row.amount_cents) } : {}), bizOrderId: row.payment_id, bizRefundId: bizId }, { waitMs: d.waitMs ?? 45_000 });
      return { state: refundOutcome(r).state, bizId };
    };
    let a = row.method === "card" ? await attempt("TRADE.CARD.CANCEL", false) : await attempt("TRADE.SCAN.REFUND", true);
    // A card payment can only be voided on the day it was made. After the day's settlement it is refunded instead.
    if (row.method === "card" && a.state === "failed") a = await attempt("TRADE.CARD.REFUND", true);
    if (a.state === "done") { await mark(a.bizId, "DONE"); return "done"; }
    if (a.state === "failed") { await mark(a.bizId, "FAILED"); return "failed"; }
    return "pending";
  }

  /**
   * For the till's refund: is this payment one a terminal took, and can it be given back from here? Null when it is not ours to
   * handle (not a terminal payment, or the shop gives terminal payments back through its YeahPay online account).
   */
  async function refund(o: { paymentId: string; cents: number; refundId: string }): Promise<{ ok: true; pending: boolean } | { ok: false; error: string } | null> {
    if (!o.paymentId.startsWith("yeahpay:")) return null;
    const row = (await db.query("SELECT * FROM card_terminal_payments WHERE merchant_id=$1 AND provider_order_id=$2 AND state='PAID' LIMIT 1", [merchantId, o.paymentId.slice("yeahpay:".length)])).rows[0] as Row | undefined;
    if (!row) return null;
    if ((await stored()).refundVia === "account") return null;
    if (o.cents !== row.amount_cents) return { ok: false, error: "card_payments_are_refunded_in_full_only" };
    const back = await giveBack(row, o.refundId);
    return back === "failed" ? { ok: false, error: "payment_provider_refused_the_refund" } : { ok: true, pending: back === "pending" };
  }

  async function refundFailed(row: Row): Promise<void> {
    const found = await d.order(row.order_id), o = found?.order;
    if (o && row.refund_id && o.refunds?.some((r) => r.refundId === row.refund_id)) {
      await d.ingest([{ id: `refund-failed-${row.refund_id}`, orderId: o.orderId, deviceId: "server", ts: d.now(), seq: d.now(), type: "RefundFailed", refundId: row.refund_id } as unknown as OrderEvent], row.outlet_id ?? undefined);
    }
    await audit(db, merchantId, null, "card_terminal.refund_failed", { paymentId: row.payment_id, orderId: row.order_id, amountCents: row.amount_cents }).catch(() => undefined);
    await d.tell(`A refund of ${formatMoney(row.amount_cents)} to the card terminal payment on order ${o?.queueNumber ?? row.order_id.slice(0, 8)} did not go through. The customer has not got this money back. Please refund it on the terminal or in the YeahPay portal.${row.provider_order_id ? ` YeahPay order ${row.provider_order_id}.` : ""}`, row.outlet_id).catch(() => undefined);
  }

  // ---- asking until it is known -----------------------------------------------------------------------------------

  /** Everything still open and due a look: payments with no clear answer, and refunds not confirmed. Returns how many were settled. */
  async function check(): Promise<number> {
    const at = d.now();
    const rows = (await db.query(
      "SELECT * FROM card_terminal_payments WHERE merchant_id=$1 AND (state IN ('WAITING','CHECKING','UNKNOWN') OR refund_state='PENDING') AND next_check_at <= to_timestamp($2/1000.0) ORDER BY next_check_at LIMIT 20", [merchantId, at])).rows as Row[];
    let settled = 0;
    for (const row of rows) {
      const age = at - row.created_at.getTime();
      try {
        if (row.state === "PAID") {
          // A refund that had no clear answer.
          const refAge = at - (row.refund_at?.getTime() ?? at);
          await db.query("UPDATE card_terminal_payments SET next_check_at=to_timestamp($3/1000.0) WHERE merchant_id=$1 AND payment_id=$2", [merchantId, row.payment_id, at + nextLook(refAge)]);
          const s = await stored(), t = s.terminals.find((x) => x.id === row.terminal_id) ?? s.terminals.find((x) => x.deviceSn === row.device_sn), o = t ? opened(s, t) : null;
          if (!o || !row.refund_biz_id) continue;
          const r: MisposResult = await misposSend(d.fetch, o.keys, o.terminal, "TRADE.QUERY.ORDER", { bizOrderId: row.payment_id, bizRefundId: row.refund_biz_id }, { waitMs: MISPOS_ASK_MS });
          const out = refundOutcome(r), gone = r.kind !== "silent" && NO_SUCH_ORDER.has(r.code) && refAge > 2 * 60_000;
          if (out.state === "done") { await db.query("UPDATE card_terminal_payments SET refund_state='DONE', next_check_at=NULL WHERE merchant_id=$1 AND payment_id=$2", [merchantId, row.payment_id]); settled++; }
          else if (out.state === "failed" || gone || refAge > 3 * GIVE_UP_MS) { await db.query("UPDATE card_terminal_payments SET refund_state='FAILED', next_check_at=NULL WHERE merchant_id=$1 AND payment_id=$2", [merchantId, row.payment_id]); await refundFailed(row); settled++; }
          continue;
        }
        if (open.has(row.payment_id)) continue; // its own call is still waiting for the customer
        await db.query("UPDATE card_terminal_payments SET next_check_at=to_timestamp($3/1000.0) WHERE merchant_id=$1 AND payment_id=$2", [merchantId, row.payment_id, at + nextLook(age)]);
        const after = await ask(row);
        if (after === "PAID" || after === "FAILED") { settled++; continue; }
        if (row.state === "WAITING") await settle(row.payment_id, "CHECKING", { message: row.message });
        if (row.state !== "UNKNOWN" && age > UNKNOWN_AFTER_MS) {
          await settle(row.payment_id, "UNKNOWN", { message: "YeahPay has not said how this payment ended. Check the terminal's own list of transactions before taking the money another way." });
          const o = (await d.order(row.order_id))?.order;
          await d.tell(`A ${METHOD.get(row.method)!.label} payment of ${formatMoney(row.amount_cents)} for order ${o?.queueNumber ?? row.order_id.slice(0, 8)} was sent to the card terminal, and YeahPay has not said whether it was paid. Please check the terminal's transaction list. The order is still unpaid here.`, row.outlet_id).catch(() => undefined);
        } else if (age > GIVE_UP_MS) {
          await settle(row.payment_id, "FAILED", { message: "No answer from YeahPay after a day. Treated as not paid." });
          settled++;
        }
      } catch (e) { console.error(`[card-terminal] could not settle ${row.payment_id}:`, (e as Error).message); }
    }
    return settled;
  }

  return { check, refund, view };
}
export type CardTerminals = ReturnType<typeof registerCardTerminals>;
