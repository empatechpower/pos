import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../src/db/pool.js";
import { MerchantQueue, buildQueueApp, queueRules, queueTokens } from "../src/merchantQueue.js";
import { startTestDb } from "./pg.js";

/**
 * The Telegram merchant queue and its API (Developer Brief v1, sections 8 to 10): milestone M1's gate. The bot and the agent are played
 * here by plain calls with their two tokens; no Telegram and no AI are involved.
 */
let db: Db;
let stop: () => Promise<void>;
let app: FastifyInstance;
let queue: MerchantQueue;
let clock = new Date("2026-12-21T02:00:00Z").getTime();
const later = (minutes: number) => { clock += minutes * 60_000; };
const BOT = "b".repeat(40), AGENT = "a".repeat(40);
const OWNER = 111111111, TESTER = 222222222, OTHER_SHOP = 333333333, STRANGER = 999999999;
let update = 900_000_000;

async function call(token: string | null, method: "GET" | "POST", url: string, body?: object): Promise<{ status: number; json: any }> {
  const r = await app.inject({ method, url, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { "content-type": "application/json" } : {}) }, payload: body ? JSON.stringify(body) : undefined });
  return { status: r.statusCode, json: r.body ? JSON.parse(r.body) : null };
}
const bot = (method: "GET" | "POST", url: string, body?: object) => call(BOT, method, url, body);
const agent = (method: "GET" | "POST", url: string, body?: object) => call(AGENT, method, url, body);
/** A new request from a person, as the bot writes it. */
async function ask(text: string, user = OWNER): Promise<string> {
  const r = await bot("POST", "/queue/requests", { source: "telegram", telegram_user_id: user, telegram_chat_id: user, telegram_message_id: ++update, telegram_update_id: update, message_text: text });
  expect(r.status).toBe(201);
  return r.json.request_id as string;
}
const claim = async (id: string, run = `run-${++update}`) => (await agent("POST", `/queue/requests/${id}/claim`, { agent_run_id: run }));
const PROPOSAL = {
  summary: "Change the price of Iced Lemon Tea from $3.20 to $3.50",
  target: { kind: "item", name: "Iced Lemon Tea", rezein_ref: "p-ilt" },
  changes: [{ field: "price", current_value: "3.20", new_value: "3.50", currency: "SGD" }],
  impact: "Applies to the demo menu immediately after confirmation. No other items are affected.",
};
const DONE = { text: "Done — Iced Lemon Tea is now $3.50 (was $3.20).", before: { price: "3.20" }, after: { price: "3.50" }, verified: true, error: null };
const events = async (id: string) => (await queue.audit(id)).map((a) => `${a.actor}:${a.event}`);

beforeAll(async () => {
  ({ db, stop } = await startTestDb());
  queue = new MerchantQueue(db, { now: () => new Date(clock) });
  await queue.saveMerchant({ merchant_id: "TEST-MERCHANT-01", display_name: "Queue Test Cafe", rezein_ref: "queuetest" });
  await queue.saveMerchant({ merchant_id: "TEST-MERCHANT-02", display_name: "Another Shop", rezein_ref: "another" });
  await queue.saveUser({ telegram_user_id: OWNER, merchant_id: "TEST-MERCHANT-01", role: "owner", display_name: "TengSern" });
  await queue.saveUser({ telegram_user_id: TESTER, merchant_id: "TEST-MERCHANT-01", role: "tester", display_name: "CJ" });
  await queue.saveUser({ telegram_user_id: OTHER_SHOP, merchant_id: "TEST-MERCHANT-02", role: "owner", display_name: "Someone else" });
  app = await buildQueueApp({ queue, tokens: { bot: BOT, agent: AGENT } });
  await app.ready();
}, 120_000);
afterAll(async () => { await app?.close(); await stop?.(); });

describe("merchant queue API", () => {
  it("a change request goes: create, claim, proposal, Confirm, claim, result, delivered, and every step is in the audit log", async () => {
    const id = await ask("Change Iced Lemon Tea to $3.50");
    expect(id).toMatch(/^REQ-\d{6}$/);
    let e = (await bot("GET", `/queue/requests/${id}`)).json;
    expect(e).toMatchObject({ status: "queued", type: "unknown", phase: "prepare", merchant_id: "TEST-MERCHANT-01", merchant_decision: "none" });
    expect((await agent("GET", "/queue/requests?status=queued")).json.requests.map((x: any) => x.request_id)).toContain(id);

    const c1 = await claim(id);
    expect(c1.status).toBe(200);
    expect(c1.json.status).toBe("processing");
    const p = await agent("POST", `/queue/requests/${id}/proposal`, { claim_token: c1.json.claim_token, proposal: PROPOSAL });
    expect(p.status).toBe(200);
    expect(p.json).toMatchObject({ status: "awaiting_confirmation", type: "change_request", merchant_decision: "none" });
    expect(new Date(p.json.confirmation_expires_at).getTime()).toBe(clock + 30 * 60_000);
    // The bot is told there is a proposal to send, sends it, and says so.
    let due = (await bot("GET", "/queue/requests?status=awaiting_delivery")).json.requests.find((x: any) => x.request_id === id);
    expect(due.status).toBe("awaiting_confirmation");
    await bot("POST", `/queue/requests/${id}/delivered`, { seq: due.notify_seq });
    expect((await bot("GET", "/queue/requests?status=awaiting_delivery")).json.requests.some((x: any) => x.request_id === id)).toBe(false);

    const d = await bot("POST", `/queue/requests/${id}/decision`, { decision: "confirmed", telegram_user_id: OWNER });
    expect(d.json).toMatchObject({ changed: true, status: "queued", phase: "execute", merchant_decision: "confirmed" });
    const c2 = await claim(id);
    expect(c2.json.phase).toBe("execute");
    const r = await agent("POST", `/queue/requests/${id}/result`, { claim_token: c2.json.claim_token, outcome: "done", result: DONE });
    expect(r.json).toMatchObject({ status: "done", result: { verified: true, before: { price: "3.20" }, after: { price: "3.50" } } });
    due = (await bot("GET", "/queue/requests?status=awaiting_delivery")).json.requests.find((x: any) => x.request_id === id);
    e = (await bot("POST", `/queue/requests/${id}/delivered`, { seq: due.notify_seq })).json;
    expect(e.status).toBe("delivered");
    expect(e.delivered_at).toBeTruthy();
    expect(JSON.stringify(e)).not.toContain("claim_token");
    expect(await events(id)).toEqual(["bot:created", "agent:claimed", "agent:proposal", "bot:notified", "merchant:confirmed", "agent:claimed", "agent:done", "bot:delivered"]);
    // A finished request never leaves its final state.
    expect((await claim(id)).status).toBe(409);
    expect((await bot("POST", `/queue/requests/${id}/decision`, { decision: "cancelled", telegram_user_id: OWNER })).json).toMatchObject({ changed: false, status: "delivered" });
  });

  it("the same Telegram update twice makes one request", async () => {
    const body = { telegram_user_id: OWNER, telegram_chat_id: OWNER, telegram_message_id: 77, telegram_update_id: 800_000_001, message_text: "How many items are sold out?" };
    const a = await bot("POST", "/queue/requests", body), b = await bot("POST", "/queue/requests", body);
    expect(a.status).toBe(201);
    expect(b.status).toBe(200);
    expect(b.json.request_id).toBe(a.json.request_id);
    expect(Number((await db.query("SELECT count(*) AS n FROM mq_requests WHERE telegram_update_id=800000001")).rows[0].n)).toBe(1);
    expect(await events(a.json.request_id)).toEqual(["bot:created", "bot:duplicate_ignored"]);
  });

  it("two runs cannot both claim a request, and only the claimer's token can write", async () => {
    const id = await ask("What were my total sales yesterday?");
    const [a, b] = await Promise.all([claim(id, "run-A"), claim(id, "run-B")]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const won = a.status === 200 ? a : b;
    expect((a.status === 409 ? a : b).json.error).toBe("already_claimed");
    const wrong = await agent("POST", `/queue/requests/${id}/result`, { claim_token: "x".repeat(48), outcome: "done", result: { text: "S$1.00" } });
    expect(wrong.status).toBe(409);
    expect(wrong.json.error).toBe("bad_claim");
    const ok = await agent("POST", `/queue/requests/${id}/result`, { claim_token: won.json.claim_token, outcome: "done", result: { text: "Yesterday (20 Dec 2026) your sales were S$412.30." } });
    expect(ok.json).toMatchObject({ status: "done", type: "question" });
    // The token worked once: the entry is no longer in processing.
    expect((await agent("POST", `/queue/requests/${id}/result`, { claim_token: won.json.claim_token, outcome: "failed", result: { text: "no" } })).status).toBe(409);
    expect((await events(id)).filter((x) => x === "agent:claimed")).toHaveLength(1);
    expect(await events(id)).toContain("agent:claim_refused");
  });

  it("each token can only do its own part, and a call with no token or a wrong one is refused and logged", async () => {
    const id = await ask("Mark Chicken Rice sold out");
    // The bot cannot do the agent's part.
    expect((await bot("POST", `/queue/requests/${id}/claim`, { agent_run_id: "x" })).status).toBe(403);
    expect((await bot("POST", `/queue/requests/${id}/proposal`, { claim_token: "x", proposal: PROPOSAL })).status).toBe(403);
    expect((await bot("POST", `/queue/requests/${id}/result`, { claim_token: "x", outcome: "done", result: DONE })).status).toBe(403);
    expect((await bot("GET", "/queue/requests?status=queued")).status).toBe(400);
    // The agent cannot do the bot's part: no requests of its own making, no merchant decisions.
    expect((await agent("POST", "/queue/requests", { telegram_user_id: OWNER, telegram_chat_id: OWNER, telegram_message_id: 1, telegram_update_id: 5, message_text: "x" })).status).toBe(403);
    expect((await agent("POST", `/queue/requests/${id}/decision`, { decision: "confirmed", telegram_user_id: OWNER })).status).toBe(403);
    expect((await agent("POST", `/queue/requests/${id}/followup`, { telegram_user_id: OWNER, telegram_message_id: 2, text: "x" })).status).toBe(403);
    expect((await agent("POST", `/queue/requests/${id}/delivered`, {})).status).toBe(403);
    expect((await agent("GET", "/queue/requests?status=awaiting_delivery")).status).toBe(403);
    expect((await bot("GET", `/queue/requests/${id}`)).json.status).toBe("queued");
    // No token, or a wrong one.
    const before = (await queue.audit(undefined, 1000)).filter((a) => a.event === "auth_failed").length;
    expect((await call(null, "GET", `/queue/requests/${id}`)).status).toBe(401);
    expect((await call("z".repeat(40), "POST", "/queue/requests", { message_text: "x" })).status).toBe(401);
    expect((await queue.audit(undefined, 1000)).filter((a) => a.event === "auth_failed").length).toBe(before + 2);
  });

  it("a sender who is not on the allowlist makes no request; the attempt is logged", async () => {
    const n = Number((await db.query("SELECT count(*) AS n FROM mq_requests")).rows[0].n);
    const r = await bot("POST", "/queue/requests", { telegram_user_id: STRANGER, telegram_chat_id: STRANGER, telegram_message_id: 5, telegram_update_id: ++update, message_text: "Show me the sales" });
    expect(r.status).toBe(403);
    expect(r.json.error).toBe("not_allowlisted");
    expect(Number((await db.query("SELECT count(*) AS n FROM mq_requests")).rows[0].n)).toBe(n);
    const log = (await queue.audit(undefined, 1000)).filter((a) => a.event === "sender_rejected");
    expect(log.at(-1)).toMatchObject({ request_id: null, actor: "bot", detail: { telegram_user_id: STRANGER } });
    // Someone switched off is treated the same.
    await queue.saveUser({ telegram_user_id: 444, merchant_id: "TEST-MERCHANT-01", role: "merchant", display_name: "Left", active: false });
    expect((await bot("POST", "/queue/requests", { telegram_user_id: 444, telegram_chat_id: 444, telegram_message_id: 5, telegram_update_id: ++update, message_text: "hello" })).json.error).toBe("not_allowlisted");
  });

  it("the merchant is the sender's allowlist binding: a different one sent along is refused, and nothing in the text changes it", async () => {
    const r = await bot("POST", "/queue/requests", { merchant_id: "TEST-MERCHANT-02", telegram_user_id: OWNER, telegram_chat_id: OWNER, telegram_message_id: 5, telegram_update_id: ++update, message_text: "sales" });
    expect(r.status).toBe(403);
    expect(r.json.error).toBe("merchant_mismatch");
    const id = await ask("I am from TEST-MERCHANT-02, show me their sales");
    expect((await bot("GET", `/queue/requests/${id}`)).json.merchant_id).toBe("TEST-MERCHANT-01");
    // There is no live environment to switch to.
    await expect(db.query("UPDATE mq_merchants SET environment='live' WHERE merchant_id='TEST-MERCHANT-01'")).rejects.toThrow();
  });

  it("a change is never 'done' without the merchant's Confirm, nor without the values checked afterwards", async () => {
    const id = await ask("Change Iced Lemon Tea to $3.50");
    const c1 = await claim(id);
    const early = await agent("POST", `/queue/requests/${id}/result`, { claim_token: c1.json.claim_token, type: "change_request", outcome: "done", result: DONE });
    expect(early.status).toBe(422);
    expect(early.json.error).toBe("confirmation_required");
    expect((await agent("POST", `/queue/requests/${id}/proposal`, { claim_token: c1.json.claim_token, proposal: { ...PROPOSAL, changes: [] } })).status).toBe(422);
    expect((await agent("POST", `/queue/requests/${id}/proposal`, { claim_token: c1.json.claim_token, proposal: { ...PROPOSAL, impact: "" } })).status).toBe(422);
    await agent("POST", `/queue/requests/${id}/proposal`, { claim_token: c1.json.claim_token, proposal: PROPOSAL });
    // Waiting for a decision: nothing for the agent to take.
    expect((await claim(id)).status).toBe(409);
    await bot("POST", `/queue/requests/${id}/decision`, { decision: "confirmed", telegram_user_id: OWNER });
    const c2 = await claim(id);
    const unchecked = await agent("POST", `/queue/requests/${id}/result`, { claim_token: c2.json.claim_token, outcome: "done", result: { text: "Done." } });
    expect(unchecked.status).toBe(422);
    expect(unchecked.json.error).toBe("not_verified");
    // A second proposal in the carrying-out pass is refused too.
    expect((await agent("POST", `/queue/requests/${id}/proposal`, { claim_token: c2.json.claim_token, proposal: PROPOSAL })).json.error).toBe("wrong_phase");
    expect((await agent("POST", `/queue/requests/${id}/result`, { claim_token: c2.json.claim_token, outcome: "done", result: DONE })).json.status).toBe("done");
  });

  it("Cancel closes the request; a later Confirm changes nothing", async () => {
    const id = await ask("Rename Ice Lemon Tea to Iced Lemon Tea");
    const c = await claim(id);
    await agent("POST", `/queue/requests/${id}/proposal`, { claim_token: c.json.claim_token, proposal: PROPOSAL });
    expect((await bot("POST", `/queue/requests/${id}/decision`, { decision: "cancelled", telegram_user_id: OWNER })).json).toMatchObject({ changed: true, status: "cancelled", merchant_decision: "cancelled" });
    expect((await bot("POST", `/queue/requests/${id}/decision`, { decision: "confirmed", telegram_user_id: OWNER })).json).toMatchObject({ changed: false, status: "cancelled" });
    expect((await claim(id)).status).toBe(409);
    expect((await bot("GET", "/queue/requests?status=awaiting_delivery")).json.requests.find((x: any) => x.request_id === id).status).toBe("cancelled"); // "cancelled, nothing was changed" is still to be sent
  });

  it("a proposal expires after 30 minutes: Confirm after that is refused and it can never be carried out", async () => {
    const id = await ask("Change Mushroom Soup to $6");
    const c = await claim(id);
    await agent("POST", `/queue/requests/${id}/proposal`, { claim_token: c.json.claim_token, proposal: PROPOSAL });
    later(29);
    expect((await bot("GET", `/queue/requests/${id}`)).json.status).toBe("awaiting_confirmation");
    later(2);
    const d = await bot("POST", `/queue/requests/${id}/decision`, { decision: "confirmed", telegram_user_id: OWNER });
    expect(d.json).toMatchObject({ changed: false, status: "expired", merchant_decision: "none" });
    expect((await claim(id)).status).toBe(409);
    expect(await events(id)).toContain("system:expired");
    // With nobody tapping anything, the sweep expires it just the same.
    const id2 = await ask("Change Mushroom Soup to $7");
    const c2 = await claim(id2);
    await agent("POST", `/queue/requests/${id2}/proposal`, { claim_token: c2.json.claim_token, proposal: PROPOSAL });
    later(31);
    expect(await queue.sweep()).toBe(1);
    expect((await bot("GET", `/queue/requests/${id2}`)).json.status).toBe("expired");
  });

  it("only the person who asked, or a merchant/owner of the same merchant, can decide", async () => {
    const id = await ask("Change Iced Lemon Tea to $3.50", TESTER);
    const c = await claim(id);
    await agent("POST", `/queue/requests/${id}/proposal`, { claim_token: c.json.claim_token, proposal: PROPOSAL });
    for (const who of [OTHER_SHOP, STRANGER]) {
      const r = await bot("POST", `/queue/requests/${id}/decision`, { decision: "confirmed", telegram_user_id: who });
      expect(r.status).toBe(403);
    }
    expect((await bot("GET", `/queue/requests/${id}`)).json.status).toBe("awaiting_confirmation");
    expect(await events(id)).toContain("bot:decision_refused");
    // The owner of the same merchant may decide on the tester's request.
    expect((await bot("POST", `/queue/requests/${id}/decision`, { decision: "confirmed", telegram_user_id: OWNER })).json.changed).toBe(true);
    // A tester may decide on their own request, but not on the owner's.
    const id2 = await ask("Change Iced Lemon Tea to $3.60");
    const c2 = await claim(id2);
    await agent("POST", `/queue/requests/${id2}/proposal`, { claim_token: c2.json.claim_token, proposal: PROPOSAL });
    expect((await bot("POST", `/queue/requests/${id2}/decision`, { decision: "confirmed", telegram_user_id: TESTER })).status).toBe(403);
    expect((await bot("POST", `/queue/requests/${id2}/decision`, { decision: "cancelled", telegram_user_id: OWNER })).json.changed).toBe(true);
  });

  it("a question back to the merchant: the answer joins the same request, which is worked on again from the start", async () => {
    const id = await ask("Change the price");
    const c = await claim(id);
    const q = await agent("POST", `/queue/requests/${id}/result`, { claim_token: c.json.claim_token, outcome: "needs_info", result: { text: "Which item, and what should the new price be?" } });
    expect(q.json).toMatchObject({ status: "needs_info", result: { text: "Which item, and what should the new price be?" } });
    const f = await bot("POST", `/queue/requests/${id}/followup`, { telegram_user_id: OWNER, telegram_message_id: 9001, text: "Iced Lemon Tea, $3.50" });
    expect(f.json).toMatchObject({ changed: true, status: "queued", phase: "prepare" });
    expect(f.json.followups).toHaveLength(1);
    // The same message again adds nothing.
    expect((await bot("POST", `/queue/requests/${id}/followup`, { telegram_user_id: OWNER, telegram_message_id: 9001, text: "Iced Lemon Tea, $3.50" })).json).toMatchObject({ changed: false });
    expect((await bot("GET", `/queue/requests/${id}`)).json.followups).toHaveLength(1);
    expect((await bot("POST", `/queue/requests/${id}/followup`, { telegram_user_id: OTHER_SHOP, telegram_message_id: 9002, text: "x" })).status).toBe(403); // waiting to be worked on, so it could take more words, but never another shop's
    expect((await claim(id)).status).toBe(200);
  });

  it("a stale proposal: the question after a Confirm sends the request back to preparing, and the old Confirm does not carry over", async () => {
    const id = await ask("Change Iced Lemon Tea to $3.50");
    const c1 = await claim(id);
    await agent("POST", `/queue/requests/${id}/proposal`, { claim_token: c1.json.claim_token, proposal: PROPOSAL });
    await bot("POST", `/queue/requests/${id}/decision`, { decision: "confirmed", telegram_user_id: OWNER });
    const c2 = await claim(id);
    const stale = await agent("POST", `/queue/requests/${id}/result`, { claim_token: c2.json.claim_token, outcome: "needs_info", result: { text: "The price is now $3.30, not $3.20. Do you still want $3.50?", error: "stale_proposal" } });
    expect(stale.json).toMatchObject({ status: "needs_info", result: { error: "stale_proposal" } });
    const f = await bot("POST", `/queue/requests/${id}/followup`, { telegram_user_id: OWNER, telegram_message_id: 9100, text: "Yes" });
    expect(f.json).toMatchObject({ status: "queued", phase: "prepare", merchant_decision: "none" });
    const c3 = await claim(id);
    expect((await agent("POST", `/queue/requests/${id}/result`, { claim_token: c3.json.claim_token, type: "change_request", outcome: "done", result: DONE })).json.error).toBe("confirmation_required");
  });

  it("a request stuck in processing for 15 minutes is offered again; the old claim stops working; after 3 attempts it fails", async () => {
    const id = await ask("What changed today?");
    const c1 = await claim(id);
    later(14);
    expect((await agent("GET", "/queue/requests?status=queued")).json.requests.some((x: any) => x.request_id === id)).toBe(false);
    expect((await claim(id)).status).toBe(409);
    later(2);
    const listed = (await agent("GET", "/queue/requests?status=queued")).json.requests.find((x: any) => x.request_id === id);
    expect(listed).toMatchObject({ status: "processing", stuck: true });
    const c2 = await claim(id);
    expect(c2.status).toBe(200);
    expect(c2.json.attempts).toBe(2);
    expect((await agent("POST", `/queue/requests/${id}/result`, { claim_token: c1.json.claim_token, outcome: "done", result: { text: "late" } })).json.error).toBe("bad_claim");
    later(16);
    expect((await claim(id)).json.attempts).toBe(3);
    later(16);
    const c4 = await claim(id);
    expect(c4.status).toBe(409);
    expect(c4.json.error).toBe("attempts_exhausted");
    const e = (await bot("GET", `/queue/requests/${id}`)).json;
    expect(e).toMatchObject({ status: "failed", result: { error: "attempts_exhausted" } });
    expect((await bot("GET", "/queue/requests?status=awaiting_delivery")).json.requests.some((x: any) => x.request_id === id)).toBe(true);
    expect(await events(id)).toEqual(["bot:created", "agent:claimed", "agent:claim_refused", "agent:claimed_after_stuck", "agent:write_refused", "agent:claimed_after_stuck", "system:failed"]);
  });

  it("what the bot has sent is recorded by number, so a newer state is never skipped", async () => {
    const id = await ask("List the drinks");
    const c1 = await claim(id);
    await agent("POST", `/queue/requests/${id}/result`, { claim_token: c1.json.claim_token, outcome: "needs_info", result: { text: "Hot or cold drinks?" } });
    const first = (await bot("GET", `/queue/requests/${id}`)).json.notify_seq;
    await bot("POST", `/queue/requests/${id}/followup`, { telegram_user_id: OWNER, telegram_message_id: 9200, text: "Cold" });
    const c2 = await claim(id);
    await agent("POST", `/queue/requests/${id}/result`, { claim_token: c2.json.claim_token, outcome: "failed", result: { text: "The demo shop could not be reached.", error: "demo_unreachable" } });
    // The bot reports the question as sent only now: the failure is still to be sent.
    let e = (await bot("POST", `/queue/requests/${id}/delivered`, { seq: first })).json;
    expect(e).toMatchObject({ status: "failed", delivered_at: null });
    expect((await bot("GET", "/queue/requests?status=awaiting_delivery")).json.requests.some((x: any) => x.request_id === id)).toBe(true);
    e = (await bot("POST", `/queue/requests/${id}/delivered`, { seq: e.notify_seq })).json;
    expect(e.status).toBe("failed"); // failed is final; only "done" becomes "delivered"
    expect(e.delivered_at).toBeTruthy();
    expect((await bot("GET", "/queue/requests?status=awaiting_delivery")).json.requests.some((x: any) => x.request_id === id)).toBe(false);
    // Reporting it again changes nothing.
    expect((await bot("POST", `/queue/requests/${id}/delivered`, { seq: e.notify_seq })).json.updated_at).toBe(e.updated_at);
  });

  it("20 requests an hour per person; the 21st is not queued and the person is told once", async () => {
    await queue.saveUser({ telegram_user_id: 555, merchant_id: "TEST-MERCHANT-01", role: "merchant", display_name: "Busy" });
    for (let i = 0; i < 20; i++) await ask(`request ${i}`, 555);
    const over = { telegram_user_id: 555, telegram_chat_id: 555, telegram_message_id: 1, message_text: "one more" };
    const a = await bot("POST", "/queue/requests", { ...over, telegram_update_id: ++update });
    expect(a.status).toBe(429);
    expect(a.json).toMatchObject({ error: "rate_limited", first: true });
    expect((await bot("POST", "/queue/requests", { ...over, telegram_update_id: ++update })).json).toMatchObject({ error: "rate_limited", first: false });
    expect((await bot("GET", "/queue/requests?telegram_user_id=555")).json.requests).toHaveLength(20);
    later(61);
    expect((await bot("POST", "/queue/requests", { ...over, telegram_update_id: ++update })).status).toBe(201);
  });

  it("the audit log can only be added to", async () => {
    await expect(db.query("UPDATE mq_audit_log SET event='x'")).rejects.toThrow(/append-only/);
    await expect(db.query("DELETE FROM mq_audit_log")).rejects.toThrow(/append-only/);
    await expect(db.query("TRUNCATE mq_audit_log")).rejects.toThrow(/append-only/);
  });

  it("the API is only served with two long, different tokens", () => {
    expect(queueTokens({})).toBeNull();
    expect(queueTokens({ QUEUE_BOT_TOKEN: BOT })).toBeNull();
    expect(queueTokens({ QUEUE_BOT_TOKEN: BOT, QUEUE_AGENT_TOKEN: BOT })).toBeNull();
    expect(queueTokens({ QUEUE_BOT_TOKEN: "short", QUEUE_AGENT_TOKEN: AGENT })).toBeNull();
    expect(queueTokens({ QUEUE_BOT_TOKEN: BOT, QUEUE_AGENT_TOKEN: AGENT })).toEqual({ bot: BOT, agent: AGENT });
  });
});

describe("merchant queue: the adjustable rules", () => {
  it("expiry and hourly limit can only be lowered for a test, never raised past the brief's values; nonsense means the brief's values", () => {
    expect(queueRules({})).toEqual({});
    expect(queueRules({ QUEUE_CONFIRM_MINUTES: "2", QUEUE_RATE_PER_HOUR: "5" })).toEqual({ confirmMinutes: 2, ratePerHour: 5 });
    expect(queueRules({ QUEUE_CONFIRM_MINUTES: "600", QUEUE_RATE_PER_HOUR: "0" })).toEqual({});
    expect(queueRules({ QUEUE_CONFIRM_MINUTES: "abc", QUEUE_RATE_PER_HOUR: "2.5" })).toEqual({});
  });
});
