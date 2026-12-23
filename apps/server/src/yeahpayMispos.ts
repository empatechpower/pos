import { constants, createCipheriv, createDecipheriv, createHash, privateDecrypt, publicEncrypt, randomBytes, randomUUID } from "node:crypto";

/**
 * YeahPay's Cloud MISPOS: this server asks YeahPay's gateway to start a payment on a card terminal, named by its serial number. The
 * terminal needs no cable and no hub: it has its own internet (4G or Wi-Fi) and YeahPay pushes the payment to it.
 *
 * The protocol, from YeahPay's Cloud MISPOS document (16 Jun 2026) and their Node sample, and proved live on 22 Dec 2026:
 *   - a random 16-byte AES key per request, sent RSA-encrypted (PKCS1) with YeahPay's public key;
 *   - the business JSON encrypted with it (AES-128-CBC);
 *   - sign = SHA-256 of the TERMINAL's salt followed by the same JSON with its keys sorted and nulls left out;
 *   - their answer comes back the same way, with the AES key encrypted to OUR public key. A refusal at the gateway (HTTP status other
 *     than 200) comes back as plain JSON.
 * The signature example printed in their document does not match their own sample code; the sample code is what the gateway accepts.
 */
export const MISPOS_LIVE = "https://business.yeahpay.sg/acceptance/acceptance-mis-pos";
export const MISPOS_TEST = "https://t-acquire-business.lepass.cn/gw/acceptance-mis-pos";
/** YeahPay: a synchronous request must wait longer than 150 seconds, the time a customer has at the terminal. */
export const MISPOS_WAIT_MS = 170_000;
/** A question (how did it end, cancel it) is answered at once. */
export const MISPOS_ASK_MS = 30_000;

export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
export interface MisposKeys { appId: string; privateKeyPem: string; serverPublicPem: string; baseUrl: string }
export interface MisposTerminal { deviceSn: string; salt: string }

/** The JSON as YeahPay signs it: keys in ASCII order at every level, and a null value left out. */
export function sorted(v: Json): Json {
  if (Array.isArray(v)) return v.map(sorted);
  if (v && typeof v === "object") {
    const out: { [k: string]: Json } = {};
    for (const k of Object.keys(v).sort()) if (v[k] !== null && v[k] !== undefined) out[k] = sorted(v[k]!);
    return out;
  }
  return v;
}
export const signOf = (salt: string, body: Json): string => createHash("sha256").update(salt + JSON.stringify(sorted(body)), "utf8").digest("hex");

/**
 * RSA PKCS#1 v1.5 decryption. Node 20+ refuses RSA_PKCS1_PADDING on privateDecrypt, so the block is decrypted raw and the padding
 * (00 02, non-zero filler, 00, then the message) is taken off here.
 */
function rsaOpen(cipher: Buffer, privatePem: string): Buffer {
  const block = privateDecrypt({ key: privatePem, padding: constants.RSA_NO_PADDING }, cipher);
  const end = block.indexOf(0, 2);
  if (block[0] !== 0 || block[1] !== 2 || end < 10) throw new Error("the answer's key could not be opened with our private key");
  return block.subarray(end + 1);
}

export interface Sealed { key: string; data: string; securityTrailer: { cryptoVersion: string; nonce: string; sign: string } }
/** Encrypt and sign a message for the holder of `publicPem`. */
export function seal(body: Json, publicPem: string, salt: string): Sealed {
  const key = randomBytes(16), iv = randomBytes(16);
  const c = createCipheriv("aes-128-cbc", key, iv);
  const data = Buffer.concat([c.update(JSON.stringify(body), "utf8"), c.final()]);
  return {
    key: publicEncrypt({ key: publicPem, padding: constants.RSA_PKCS1_PADDING }, key).toString("hex"),
    data: data.toString("hex"),
    securityTrailer: { cryptoVersion: "1.0", nonce: iv.toString("hex"), sign: signOf(salt, body) },
  };
}
/** Open a sealed message with our private key. `signed` says whether its signature matches the salt. */
export function open(msg: { key: string; data: string; securityTrailer: { nonce: string; sign?: string } }, privatePem: string, salt: string): { body: Json; signed: boolean } {
  const key = rsaOpen(Buffer.from(msg.key, "hex"), privatePem);
  const d = createDecipheriv("aes-128-cbc", key, Buffer.from(msg.securityTrailer.nonce, "hex"));
  const body = JSON.parse(Buffer.concat([d.update(Buffer.from(msg.data, "hex")), d.final()]).toString("utf8")) as Json;
  return { body, signed: !!msg.securityTrailer.sign && msg.securityTrailer.sign.toLowerCase() === signOf(salt, body) };
}

/** A key as it was pasted: a PEM with its lines intact, whatever the line endings were. Null when it is not one. */
export function cleanPem(v: unknown, kind: "private" | "public"): string | null {
  if (typeof v !== "string") return null;
  const t = v.replace(/\r\n?/g, "\n").trim();
  const m = /^-----BEGIN ((?:RSA )?(?:PRIVATE|PUBLIC) KEY)-----\n([A-Za-z0-9+/=\n]+)\n-----END \1-----$/.exec(t);
  if (!m || t.length > 6000) return null;
  return m[1]!.includes(kind === "private" ? "PRIVATE" : "PUBLIC") ? t : null;
}

export type MisposAction =
  | "TRADE.CARD.CONSUME" | "TRADE.CARD.CANCEL" | "TRADE.CARD.REFUND"
  | `TRADE.QRCODE.${string}` | "TRADE.SCAN.REFUND" | "TRADE.QUERY.ORDER" | "TRADE.CANCEL.ORDER";
const envelopeOf = (action: string): string =>
  action === "TRADE.QUERY.ORDER" ? "orderQueryRequest" : action === "TRADE.CANCEL.ORDER" ? "cancelOrderRequest"
    : action === "TRADE.CARD.CANCEL" || action === "TRADE.CARD.REFUND" || action === "TRADE.SCAN.REFUND" ? "reversalRequest" : "paymentRequest";

/**
 * How a call ended.
 *   answer:  YeahPay answered, encrypted and signed. `code` is 0 or a refusal (the gateway's, or the terminal's); `data` is the part
 *            of the answer that describes the payment or refund, when there is one.
 *   refused: the gateway turned the call away before it reached the terminal (HTTP status other than 200, plain JSON).
 *   silent:  no answer, or one that cannot be trusted (it would not open, or its signature is wrong). NOTHING is known about the
 *            payment: it may still be paid at the terminal. Only an order query settles it.
 */
export type MisposResult =
  | { kind: "answer"; code: number; msg: string; data: Record<string, Json> | null }
  | { kind: "refused"; code: number; msg: string; http: number }
  | { kind: "silent"; why: string };

/** The terminal did get the request, or may have: these refusals say nothing final about a payment. */
export const UNSETTLED_CODES = new Set([50003, 70014, 555, -1001, -1008, -2029, -2030, -3027, -3028, -3010]);
/** The order never existed at YeahPay: nothing was taken. */
export const NO_SUCH_ORDER = new Set([40004, -2010, -2011, -1021, -3030]);

export async function misposSend(fetchFn: typeof fetch, keys: MisposKeys, terminal: MisposTerminal, action: MisposAction, fields: { [k: string]: Json }, o: { waitMs?: number; saleSn?: string } = {}): Promise<MisposResult> {
  const body = { [envelopeOf(action)]: fields };
  let message: string;
  try {
    message = JSON.stringify({ ...seal(body, keys.serverPublicPem, terminal.salt), messageHeader: { action, deviceSn: terminal.deviceSn, messageType: "Request", protocolVersion: "1.0", saleSn: (o.saleSn ?? "REZEIN").slice(0, 32), serviceId: randomUUID().replace(/-/g, "") } });
  } catch (e) {
    // Our own keys are unusable: nothing was sent.
    return { kind: "refused", code: -1, msg: `the saved keys could not be used (${e instanceof Error ? e.message : "error"})`, http: 0 };
  }
  let res: Response, text: string;
  try {
    res = await fetchFn(`${keys.baseUrl}/sync`, { method: "POST", headers: { "content-type": "application/json; charset=UTF-8", AppId: keys.appId, "accept-language": "en" }, body: message, signal: AbortSignal.timeout(o.waitMs ?? MISPOS_WAIT_MS) });
    text = await res.text();
  } catch (e) {
    return { kind: "silent", why: e instanceof Error ? e.message : "no answer" };
  }
  let j: Record<string, unknown> | null = null;
  try { j = JSON.parse(text) as Record<string, unknown>; } catch { /* handled below */ }
  if (res.status !== 200) {
    const code = Number(j?.code);
    // A gateway that is overloaded or broken has not said the terminal was never reached.
    if (!j || !Number.isFinite(code) || res.status >= 500) return { kind: "silent", why: `HTTP ${res.status}` };
    return { kind: "refused", code, msg: String(j.msg ?? j.message ?? "").slice(0, 300), http: res.status };
  }
  if (!j || typeof j.key !== "string" || typeof j.data !== "string" || !j.securityTrailer || typeof (j.securityTrailer as { nonce?: unknown }).nonce !== "string") {
    // HTTP 200 without the encrypted parts: a plain refusal after all, if it carries a code.
    const code = Number(j?.code);
    if (j && Number.isFinite(code) && code !== 0) return { kind: "refused", code, msg: String(j.msg ?? "").slice(0, 300), http: 200 };
    return { kind: "silent", why: "an answer that was not encrypted" };
  }
  let opened: { body: Json; signed: boolean };
  try { opened = open(j as unknown as Sealed, keys.privateKeyPem, terminal.salt); } catch (e) { return { kind: "silent", why: `the answer would not open (${e instanceof Error ? e.message : "error"})` }; }
  if (!opened.signed) return { kind: "silent", why: "the answer's signature does not match" };
  const a = (opened.body && typeof opened.body === "object" && !Array.isArray(opened.body) ? opened.body : {}) as Record<string, Json>;
  const part = Object.entries(a).find(([k, v]) => /Response$/.test(k) && v && typeof v === "object" && !Array.isArray(v))?.[1] ?? (a.data && typeof a.data === "object" && !Array.isArray(a.data) ? a.data : null);
  return { kind: "answer", code: Number(a.code ?? 0), msg: String(a.msg ?? "").slice(0, 300), data: (part as Record<string, Json> | null) ?? null };
}

/** What an answer says about a payment: paid, not paid, or not known yet. */
export function paymentOutcome(r: MisposResult): { state: "paid" | "failed" | "unknown"; message: string; data?: Record<string, Json> } {
  if (r.kind === "silent") return { state: "unknown", message: r.why };
  if (r.kind === "refused") return UNSETTLED_CODES.has(r.code) ? { state: "unknown", message: r.msg || `code ${r.code}` } : { state: "failed", message: r.msg || `code ${r.code}` };
  const d = r.data;
  if (r.code !== 0) {
    if (UNSETTLED_CODES.has(r.code)) return { state: "unknown", message: r.msg || `code ${r.code}` };
    // A refusal that still carries a paid payment is a paid payment.
    if (!d) return { state: "failed", message: r.msg || `code ${r.code}` };
  }
  if (!d) return { state: "unknown", message: r.msg || "an answer with no payment in it" };
  // A card payment says success true / false / unknow; a QR payment says status 2 (paid), -1 (failed), 3 (closed), 1 (still waiting).
  if (d.success !== undefined) {
    const s = String(d.success).toLowerCase();
    if (s === "true") return { state: "paid", message: "", data: d };
    if (s === "false") return { state: "failed", message: String(d.errorMsg ?? r.msg ?? "").slice(0, 300), data: d };
    return { state: "unknown", message: String(d.errorMsg ?? "").slice(0, 300), data: d };
  }
  if (d.status !== undefined) {
    const s = Number(d.status);
    if (s === 2) return { state: "paid", message: "", data: d };
    if (s === -1 || s === 3) return { state: "failed", message: String(d.message ?? r.msg ?? "").slice(0, 300), data: d };
    return { state: "unknown", message: String(d.message ?? "").slice(0, 300), data: d };
  }
  return r.code === 0 ? { state: "unknown", message: "an answer that names no result" } : { state: "failed", message: r.msg || `code ${r.code}` };
}

/** What an answer says about a void or refund: done, refused, or not known yet. */
export function refundOutcome(r: MisposResult): { state: "done" | "failed" | "unknown"; message: string } {
  if (r.kind === "silent") return { state: "unknown", message: r.why };
  if (r.kind === "refused") return UNSETTLED_CODES.has(r.code) ? { state: "unknown", message: r.msg } : { state: "failed", message: r.msg || `code ${r.code}` };
  const d = r.data;
  if (r.code !== 0 && UNSETTLED_CODES.has(r.code)) return { state: "unknown", message: r.msg };
  if (d?.refundStatus !== undefined) {
    const s = Number(d.refundStatus);
    if (s === 11) return { state: "done", message: "" };
    if (s === 1 || s === 12) return { state: "failed", message: String(d.message ?? r.msg ?? "").slice(0, 300) };
    return { state: "unknown", message: String(d.message ?? "").slice(0, 300) };
  }
  if (d?.success !== undefined) {
    const s = String(d.success).toLowerCase();
    if (s === "true") return { state: "done", message: "" };
    if (s === "false") return { state: "failed", message: String(d.errorMsg ?? r.msg ?? "").slice(0, 300) };
    return { state: "unknown", message: String(d.errorMsg ?? "").slice(0, 300) };
  }
  return r.code === 0 ? { state: "unknown", message: "an answer that names no result" } : { state: "failed", message: r.msg || `code ${r.code}` };
}

/** Dollars and cents as YeahPay takes them: "12.30". */
export const amountOf = (cents: number): string => (cents / 100).toFixed(2);
/** An amount YeahPay sent, in cents. NaN when it is not one. */
export const centsOf = (v: Json | undefined): number => (typeof v === "string" || typeof v === "number") && /^-?\d+(\.\d{1,2})?$/.test(String(v).trim()) ? Math.round(Number(v) * 100) : NaN;
/** Our own number for a payment or a refund at YeahPay: letters and digits only, 16 to 64 long. */
export const newBizId = (prefix: "RZ" | "RZV" | "RZR"): string => `${prefix}${Date.now()}${randomBytes(5).toString("hex").toUpperCase()}`;
