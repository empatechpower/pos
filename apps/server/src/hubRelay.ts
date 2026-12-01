import { randomBytes } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Db } from "./db/pool.js";

/**
 * Where the shop's own devices find each other when the internet is down (developer package B-3: the hub silently connects the
 * components). The hub runs a small relay on the shop's network (apps/web/public/hub.mjs, and the Android app). While the internet
 * works, the hub tells the server its address there, and every device of the outlet learns that address and the outlet's relay key and
 * keeps them. When the server cannot be reached, a till hands its orders to the relay and the kitchen screen takes them from it.
 * The server stays the record: every device still sends its own orders to it once the internet is back.
 */
const LOCAL = /^http:\/\/(127\.0\.0\.1|localhost|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}):\d{2,5}$/;
/** An address on a shop's own network (or this device), never one on the internet. */
export const isLanUrl = (u: unknown): u is string => typeof u === "string" && LOCAL.test(u);

export function registerHubRelay(app: FastifyInstance, d: { db: Db; merchantId: string; needsDevice: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown> }) {
  const { db, merchantId } = d;
  const keyFor = async (outletId: string): Promise<string> => {
    await db.query("INSERT INTO hub_relays (merchant_id, outlet_id, relay_key) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING", [merchantId, outletId, randomBytes(24).toString("base64url")]);
    return (await db.query("SELECT relay_key FROM hub_relays WHERE merchant_id=$1 AND outlet_id=$2", [merchantId, outletId])).rows[0].relay_key as string;
  };

  // The hub says where its relay is. It gets the outlet's key back, and keeps it for when the internet is down.
  app.post<{ Body: { lanUrl?: unknown } | undefined }>("/api/hub/relay", { preHandler: d.needsDevice }, async (req, reply) => {
    const lanUrl = req.body?.lanUrl;
    if (!isLanUrl(lanUrl)) return reply.code(400).send({ error: "lanUrl must be an http address on the shop's own network" });
    const key = await keyFor(req.device!.outletId);
    await db.query("UPDATE hub_relays SET lan_url=$3, device_id=$4, seen_at=now() WHERE merchant_id=$1 AND outlet_id=$2", [merchantId, req.device!.outletId, lanUrl, req.device!.id]);
    return { key };
  });

  // A device of the outlet asks where the relay is. Null until a hub has announced one.
  app.get("/api/hub/relay", { preHandler: d.needsDevice }, async (req) => {
    const r = (await db.query(
      "SELECT h.lan_url, h.relay_key, h.seen_at, v.name FROM hub_relays h LEFT JOIN devices v ON v.id = h.device_id WHERE h.merchant_id=$1 AND h.outlet_id=$2 AND h.lan_url IS NOT NULL",
      [merchantId, req.device!.outletId],
    )).rows[0];
    return r ? { url: r.lan_url as string, key: r.relay_key as string, hubName: (r.name as string | null) ?? "Hub", seenAt: new Date(r.seen_at).getTime() } : { url: null };
  });
}
