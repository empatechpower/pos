import { randomBytes } from "node:crypto";
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { audit, type Permission } from "./auth.js";
import type { Db } from "./db/pool.js";

/**
 * Delivery orders from a photo (Q&A H-2): staff photograph the delivery platform's slip or screen, at the till or in Telegram, and the
 * order is read off it. Nothing is rung up by itself: what was read waits as a "slip", a till loads it into an order, and the cashier
 * checks it there before taking payment (contract addendum L7). The same slip read twice is recognised by its platform and order number.
 *
 * The photo is not kept anywhere, and the reader is told to leave the customer's name, phone and address out (addendum L6).
 */

export interface SlipLine { name: string; qty: number; options: string[]; note?: string }
/** What was read off a slip. `readable` false = it is not a delivery order, or too unclear to trust. */
export interface SlipRead { readable: boolean; platform: string | null; reference: string | null; lines: SlipLine[]; totalCents: number | null }
/** Reads a photo. Null when the reading service did not answer or would not read it. */
export type SlipReader = (image: Buffer, mime: string) => Promise<SlipRead | null>;

export const SLIP_IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
export const SLIP_MAX_BYTES = 5 * 1024 * 1024;

const Read = z.object({
  readable: z.boolean().describe("true only when this is a delivery or takeaway order slip or order screen and its items can be read with confidence"),
  platform: z.string().nullable().describe("The delivery platform as printed, e.g. GrabFood, foodpanda, Deliveroo. null when not shown"),
  reference: z.string().nullable().describe("The platform's order number or short code exactly as printed. null when not shown"),
  lines: z.array(z.object({
    name: z.string().describe("The item's name exactly as printed, without its quantity, price or options"),
    qty: z.number().describe("How many of this item"),
    options: z.array(z.string()).describe("Each option, add-on or modifier printed under this item, one per entry, as printed"),
    note: z.string().nullable().describe("A special instruction for this item, as printed. null when none"),
  })),
  total_cents: z.number().nullable().describe("The order total in cents, as printed. null when not shown"),
});

const PROMPT =
  "This photo should show one delivery order: a printed slip from a delivery platform, or the order on the platform's merchant screen. " +
  "Read the order off it. Copy item names, options and the order number exactly as printed, in the language printed; do not translate, correct or guess. " +
  "Leave out anything you cannot read clearly rather than guessing it, and set readable to false if this is not a delivery order or the items cannot be read with confidence. " +
  "Do not include the customer's name, phone number or address, the rider's details, or any payment details anywhere in your answer.";

const tidyLine = (l: { name: string; qty: number; options: string[]; note?: string | null }): SlipLine | null => {
  const name = String(l.name ?? "").replace(/\s+/g, " ").trim().slice(0, 120);
  const qty = Math.round(Number(l.qty));
  if (!name || !Number.isFinite(qty) || qty < 1 || qty > 99) return null;
  const note = String(l.note ?? "").replace(/\s+/g, " ").trim().slice(0, 140);
  return { name, qty, options: (l.options ?? []).map((o) => String(o).replace(/\s+/g, " ").trim().slice(0, 80)).filter(Boolean).slice(0, 12), ...(note ? { note } : {}) };
};

/** What a reader returned, made safe to keep: sizes capped, nonsense dropped. */
export function tidyRead(r: SlipRead): SlipRead {
  const lines = (r.lines ?? []).map(tidyLine).filter((l): l is SlipLine => !!l).slice(0, 60);
  const total = r.totalCents === null || r.totalCents === undefined ? null : Math.round(Number(r.totalCents));
  return {
    readable: !!r.readable && lines.length > 0,
    platform: r.platform ? String(r.platform).replace(/\s+/g, " ").trim().slice(0, 40) || null : null,
    reference: r.reference ? String(r.reference).replace(/\s+/g, " ").trim().slice(0, 40) || null : null,
    lines,
    totalCents: total !== null && Number.isFinite(total) && total >= 0 && total < 100_000_00 ? total : null,
  };
}

/** The reader that asks Claude. Null when the server has no key for it (ANTHROPIC_API_KEY): the feature is then off. */
export function claudeSlipReader(env: NodeJS.ProcessEnv = process.env): SlipReader | null {
  const apiKey = env.ANTHROPIC_API_KEY?.trim();
  if (!apiKey) return null;
  const client = new Anthropic({ apiKey });
  return async (image, mime) => {
    try {
      const res = await client.messages.parse({
        model: "claude-opus-5-5",
        max_tokens: 16000,
        output_config: { effort: "low", format: zodOutputFormat(Read) },
        messages: [{ role: "user", content: [
          { type: "image", source: { type: "base64", media_type: mime as (typeof SLIP_IMAGE_TYPES)[number], data: image.toString("base64") } },
          { type: "text", text: PROMPT },
        ] }],
      });
      // Declined, or cut short: nothing is taken from a half answer.
      if (res.stop_reason !== "end_turn" || !res.parsed_output) return null;
      const p = res.parsed_output;
      return { readable: p.readable, platform: p.platform, reference: p.reference, lines: p.lines.map((l) => ({ name: l.name, qty: l.qty, options: l.options, ...(l.note ? { note: l.note } : {}) })), totalCents: p.total_cents };
    } catch (e) {
      if (e instanceof Anthropic.AuthenticationError) console.error("[delivery slips] the reading service refused the server's key (ANTHROPIC_API_KEY)");
      else if (e instanceof Anthropic.RateLimitError) console.error("[delivery slips] the reading service is busy (rate limited)");
      else if (e instanceof Anthropic.APIError) console.error(`[delivery slips] the reading service answered ${e.status}`);
      else console.error("[delivery slips] the reading service could not be reached");
      return null;
    }
  };
}

// ---- matching what was read to the shop's own items ---------------------------------------------------

const norm = (s: string) => s.toLowerCase().normalize("NFKC").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const words = (s: string) => new Set(norm(s).split(" ").filter(Boolean));

export interface MatchedLine extends SlipLine { productId: string | null; productName?: string; /** Near misses, best first, when no item was a clear match. */ suggestions: Array<{ id: string; name: string }> }

/**
 * Find the shop's item for a name printed on a slip. Only a clear match is taken: the same name (ignoring case and punctuation), or one
 * item that shares nearly all its words and stands well ahead of the next. Anything less is left for the cashier, with the near misses.
 */
export function matchLine(line: SlipLine, products: ReadonlyArray<{ id: string; name: string; names?: Record<string, string>; altName?: string }>): MatchedLine {
  const want = norm(line.name);
  const wantWords = words(line.name);
  const scored = products.map((p) => {
    const labels = [p.name, p.altName ?? "", ...Object.values(p.names ?? {})].filter(Boolean);
    let best = 0;
    for (const label of labels) {
      if (norm(label) === want) { best = 1; break; }
      const w = words(label);
      const shared = [...w].filter((x) => wantWords.has(x)).length;
      const score = shared / Math.max(1, new Set([...w, ...wantWords]).size);
      if (score > best) best = score;
    }
    return { id: p.id, name: p.name, score: best };
  }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score);
  const top = scored[0];
  const exact = scored.filter((x) => x.score === 1);
  const clear = top && (exact.length === 1 || (exact.length === 0 && top.score >= 0.75 && (scored[1]?.score ?? 0) <= top.score - 0.2));
  if (clear) return { ...line, productId: top!.id, productName: top!.name, suggestions: [] };
  return { ...line, productId: null, suggestions: scored.filter((x) => x.score >= 0.3).slice(0, 4).map(({ id, name }) => ({ id, name })) };
}

const refKey = (platform: string | null, reference: string | null) => (reference ? `${norm(platform ?? "")}|${norm(reference).replace(/ /g, "")}` : null);

export interface SlipView {
  id: string; source: "pos" | "telegram"; platform: string | null; reference: string | null; totalCents: number | null; lines: MatchedLine[]; createdAt: number; byName: string | null;
  /** This platform order number was already loaded into an order: when, and which. */
  usedBefore?: { at: number; orderId: string | null };
}

export class DeliverySlips {
  constructor(private d: { db: Db; merchantId: string; reader: SlipReader | null; products: () => Promise<ReadonlyArray<{ id: string; name: string; names?: Record<string, string>; altName?: string }>> }) {}

  get ready(): boolean { return !!this.d.reader; }

  private async view(row: Record<string, unknown>): Promise<SlipView> {
    const read = row.read as SlipRead;
    const products = await this.d.products();
    const before = row.ref_key
      ? (await this.d.db.query("SELECT used_at, used_order_id FROM delivery_slips WHERE merchant_id=$1 AND ref_key=$2 AND state='USED' AND id<>$3 AND used_at > now() - interval '7 days' ORDER BY used_at DESC LIMIT 1", [this.d.merchantId, row.ref_key, row.id])).rows[0]
      : undefined;
    return {
      id: row.id as string, source: row.source as "pos" | "telegram", platform: (row.platform as string | null) ?? null, reference: (row.reference as string | null) ?? null,
      totalCents: read.totalCents, lines: read.lines.map((l) => matchLine(l, products)), createdAt: new Date(row.created_at as string).getTime(), byName: (row.created_by as string | null) ?? null,
      ...(before ? { usedBefore: { at: new Date(before.used_at as string).getTime(), orderId: (before.used_order_id as string | null) ?? null } } : {}),
    };
  }

  /**
   * Read a photo and keep what it says as a waiting slip. `not_ready`: no reading service is set up. `unreadable`: the service did not
   * answer, or the photo is not a delivery order that can be read. A slip already waiting with the same order number is returned as it is.
   */
  async read(image: Buffer, mime: string, from: { source: "pos" | "telegram"; outletId: string | null; byId: string | null; byName: string }): Promise<{ ok: true; slip: SlipView; again: boolean } | { ok: false; error: "not_ready" | "bad_image" | "unreadable" }> {
    if (!this.d.reader) return { ok: false, error: "not_ready" };
    if (!(SLIP_IMAGE_TYPES as readonly string[]).includes(mime) || image.length < 200 || image.length > SLIP_MAX_BYTES) return { ok: false, error: "bad_image" };
    const raw = await this.d.reader(image, mime);
    const read = raw ? tidyRead(raw) : null;
    if (!read || !read.readable) return { ok: false, error: "unreadable" };
    const key = refKey(read.platform, read.reference);
    if (key) {
      const waiting = (await this.d.db.query("SELECT * FROM delivery_slips WHERE merchant_id=$1 AND ref_key=$2 AND state='WAITING' ORDER BY created_at DESC LIMIT 1", [this.d.merchantId, key])).rows[0];
      if (waiting) return { ok: true, slip: await this.view(waiting), again: true };
    }
    const id = `slip-${randomBytes(6).toString("hex")}`;
    const row = (await this.d.db.query(
      "INSERT INTO delivery_slips (id, merchant_id, outlet_id, source, platform, reference, ref_key, read, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9) RETURNING *",
      [id, this.d.merchantId, from.outletId, from.source, read.platform, read.reference, key, JSON.stringify(read), from.byName],
    )).rows[0];
    await audit(this.d.db, this.d.merchantId, from.byId, "delivery.slip_read", { slip: id, source: from.source, platform: read.platform, reference: read.reference, lines: read.lines.length });
    return { ok: true, slip: await this.view(row), again: false };
  }

  /** Slips waiting to be loaded into an order at this outlet (those sent by Telegram wait for any till of the shop). A day old = gone. */
  async waiting(outletId: string): Promise<SlipView[]> {
    const r = await this.d.db.query("SELECT * FROM delivery_slips WHERE merchant_id=$1 AND state='WAITING' AND (outlet_id IS NULL OR outlet_id=$2) AND created_at > now() - interval '24 hours' ORDER BY created_at", [this.d.merchantId, outletId]);
    return Promise.all(r.rows.map((x) => this.view(x)));
  }

  /** A till loaded the slip into an order (USED), or threw it away (DISMISSED). False when it was not waiting: another till took it first. */
  async close(id: string, outletId: string, to: "USED" | "DISMISSED", by: { id: string | null; name: string }, orderId?: string): Promise<boolean> {
    const r = await this.d.db.query(
      "UPDATE delivery_slips SET state=$4, used_at=now(), used_by=$5, used_order_id=$6 WHERE merchant_id=$1 AND id=$2 AND state='WAITING' AND (outlet_id IS NULL OR outlet_id=$3) RETURNING id",
      [this.d.merchantId, id, outletId, to, by.name, orderId ?? null],
    );
    if (!r.rowCount) return false;
    await audit(this.d.db, this.d.merchantId, by.id, to === "USED" ? "delivery.slip_used" : "delivery.slip_dismissed", { slip: id, ...(orderId ? { order: orderId } : {}) });
    return true;
  }
}

export function registerDeliverySlips(app: FastifyInstance, d: { slips: DeliverySlips; needs: (p: Permission) => (req: FastifyRequest, reply: FastifyReply) => Promise<unknown> }) {
  const { slips } = d;
  const till = { preHandler: d.needs("wallet.spend") };

  app.get("/api/delivery/slips", till, async (req) => ({ ready: slips.ready, slips: await slips.waiting(req.device!.outletId) }));

  // The photo comes as base64 in JSON (the till shrinks it first). It is read and then dropped: only what was read is kept.
  app.post<{ Body: { image?: string; mime?: string } | undefined }>("/api/delivery/slips", { ...till, bodyLimit: Math.ceil(SLIP_MAX_BYTES * 1.4) + 1024 }, async (req, reply) => {
    const b = req.body ?? {};
    if (typeof b.image !== "string" || typeof b.mime !== "string") return reply.code(400).send({ error: "bad_image" });
    const r = await slips.read(Buffer.from(b.image, "base64"), b.mime, { source: "pos", outletId: req.device!.outletId, byId: req.staff!.id, byName: req.staff!.name });
    if (!r.ok) return reply.code(r.error === "not_ready" ? 409 : r.error === "bad_image" ? 400 : 422).send({ error: r.error });
    return r;
  });

  app.post<{ Params: { id: string }; Body: { orderId?: string } | undefined }>("/api/delivery/slips/:id/used", till, async (req, reply) => {
    const orderId = typeof req.body?.orderId === "string" ? req.body.orderId.slice(0, 80) : undefined;
    return (await slips.close(req.params.id, req.device!.outletId, "USED", { id: req.staff!.id, name: req.staff!.name }, orderId)) ? { ok: true } : reply.code(409).send({ error: "not_waiting" });
  });
  app.post<{ Params: { id: string } }>("/api/delivery/slips/:id/dismiss", till, async (req, reply) =>
    (await slips.close(req.params.id, req.device!.outletId, "DISMISSED", { id: req.staff!.id, name: req.staff!.name })) ? { ok: true } : reply.code(409).send({ error: "not_waiting" }));
}
