import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../src/db/pool.js";
import { MerchantQueue, buildQueueApp, watchSegment } from "../src/merchantQueue.js";
import { startTestDb } from "./pg.js";

/**
 * The watcher's revision number (Developer Brief v1.2, 10.2 and 12.2). The watcher is a script that cannot hold the agent's token,
 * so the server gives it one number at an address that needs no token and cannot be guessed. The script is played here by `look`:
 * it wakes the agent when the number is not the one it last saw, exactly as the brief has it.
 */
let db: Db;
let stop: () => Promise<void>;
let on: FastifyInstance, off: FastifyInstance;
let queue: MerchantQueue;
let clock = new Date("2026-12-22T02:00:00Z").getTime();
const later = (minutes: number) => { clock += minutes * 60_000; };
const seconds = (n: number) => { clock += n * 1000; };
const BOT = "b".repeat(40), AGENT = "a".repeat(40), OWNER = 111111111;
let update = 910_000_000;

async function call(app: FastifyInstance, token: string | null, method: "GET" | "POST", url: string, body?: object): Promise<{ status: number; json: any }> {
  const r = await app.inject({ method, url, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { "content-type": "application/json" } : {}) }, payload: body ? JSON.stringify(body) : undefined });
  return { status: r.statusCode, json: r.body ? JSON.parse(r.body) : null };
}
const bot = (method: "GET" | "POST", url: string, body?: object) => call(on, BOT, method, url, body);
const agent = (method: "GET" | "POST", url: string, body?: object) => call(on, AGENT, method, url, body);
async function ask(text: string): Promise<string> {
  const r = await bot("POST", "/queue/requests", { source: "telegram", telegram_user_id: OWNER, telegram_chat_id: OWNER, telegram_message_id: ++update, telegram_update_id: update, message_text: text });
  expect(r.status).toBe(201);
  return r.json.request_id as string;
}
const claim = async (id: string) => (await agent("POST", `/queue/requests/${id}/claim`, { agent_run_id: `run-${++update}` })).json.claim_token as string;
const answer = async (id: string, token: string) => {
  const r = await agent("POST", `/queue/requests/${id}/result`, { claim_token: token, outcome: "done", type: "question", result: { text: "5 items are sold out right now.", before: null, after: null, verified: true, error: null } });
  expect(r.status).toBe(200);
};
/** Finish a request whatever it is: a confirmed change is carried out and checked, anything else is answered or closed. */
async function finish(id: string) {
  const token = await claim(id);
  const e = (await agent("GET", `/queue/requests/${id}`)).json;
  const r = e.phase === "execute"
    ? await agent("POST", `/queue/requests/${id}/result`, { claim_token: token, outcome: "done", result: { text: "Done — Iced Lemon Tea is now $3.50 (was $3.20).", before: { price: "3.20" }, after: { price: "3.50" }, verified: true, error: null } })
    : await agent("POST", `/queue/requests/${id}/result`, { claim_token: token, outcome: "failed", result: { text: "Closed by the test.", error: "test" } });
  expect(r.status).toBe(200);
}
const PROPOSAL = {
  summary: "Change the price of Iced Lemon Tea from $3.20 to $3.50",
  target: { kind: "item", name: "Iced Lemon Tea", rezein_ref: "p-ilt" },
  changes: [{ field: "price", current_value: "3.20", new_value: "3.50", currency: "SGD" }],
  impact: "Applies to the demo menu immediately after confirmation. No other items are affected.",
};
/** What the watcher sees with no token. */
const SEG = "Zk3".repeat(16), WATCH = `/queue/watcher-revision/${SEG}`;
const number = async () => { const r = await on.inject({ method: "GET", url: WATCH }); expect(r.statusCode).toBe(200); expect(r.body).toMatch(/^\d+$/); return Number(r.body); };
/** The watcher script: one look. It wakes when the number has changed since the last look (12.1). */
let seen = 0, wakes = 0;
async function look(): Promise<boolean> {
  const n = await number();
  if (n === seen) return false;
  expect(n).toBeGreaterThan(seen); // it never goes back
  seen = n; wakes++;
  return true;
}
/** Everything left over is finished, so each test starts from an empty queue. */
async function clear() {
  const n = await number();
  for (const e of (await agent("GET", "/queue/requests?status=queued")).json.requests) await finish(e.request_id);
  expect(await number()).toBe(n); // picking work up and finishing it is not a change
  expect(Number((await db.query("SELECT count(*) AS n FROM mq_requests WHERE status IN ('queued','processing')")).rows[0].n)).toBe(0);
}

beforeAll(async () => {
  ({ db, stop } = await startTestDb());
  queue = new MerchantQueue(db, { now: () => new Date(clock) });
  await queue.saveMerchant({ merchant_id: "TEST-MERCHANT-01", display_name: "Queue Test Cafe", rezein_ref: "queuetest" });
  await queue.saveUser({ telegram_user_id: OWNER, merchant_id: "TEST-MERCHANT-01", role: "owner", display_name: "TengSern" });
  on = await buildQueueApp({ queue, tokens: { bot: BOT, agent: AGENT }, watchSegment: SEG, watchKeepMs: 0 });
  off = await buildQueueApp({ queue, tokens: { bot: BOT, agent: AGENT } });
  await on.ready(); await off.ready();
}, 120_000);
afterAll(async () => { await on?.close(); await off?.close(); await stop?.(); });

describe("merchant queue: the watcher's number", () => {
  it("is not served unless it is switched on: without a token the address is refused like any other", async () => {
    expect((await call(off, null, "GET", WATCH)).status).toBe(401);
    expect((await call(off, AGENT, "GET", WATCH)).status).toBe(404);
    expect(watchSegment({})).toBe(null);
    expect(watchSegment({ QUEUE_WATCH_PATH: "on" })).toBe(null); // too short to be unguessable
    expect(watchSegment({ QUEUE_WATCH_PATH: "a".repeat(31) })).toBe(null);
    expect(watchSegment({ QUEUE_WATCH_PATH: "a/".repeat(20) })).toBe(null);
    expect(watchSegment({ QUEUE_WATCH_PATH: ` ${SEG} ` })).toBe(SEG);
  });

  it("switched on, it answers one number and nothing else, only at its unguessable address, and every other call still needs its token", async () => {
    const r = await on.inject({ method: "GET", url: WATCH });
    expect(r.statusCode).toBe(200);
    expect(r.body).toBe("0"); // the body is the number: no field names, no counts, nothing else
    expect(String(r.headers["content-type"])).toContain("text/plain");
    expect(r.headers["cache-control"]).toBe("no-store");
    const id = await ask("How many items are sold out right now?");
    const busy = await on.inject({ method: "GET", url: `${WATCH}?x=1` });
    expect(busy.body).toMatch(/^\d+$/);
    expect(busy.body).toBe(String(clock));
    // A guess at the address is refused like any call without a token.
    for (const guess of ["/queue/watcher-revision", "/queue/watcher-revision/", "/queue/watch", `/queue/watcher-revision/${"a".repeat(48)}`, `${WATCH}x`, WATCH.slice(0, -1)]) expect((await call(on, null, "GET", guess)).status).toBe(401);
    expect((await call(on, null, "GET", "/queue/requests?status=queued")).status).toBe(401);
    expect((await call(on, null, "GET", `/queue/requests/${id}`)).status).toBe(401);
    expect((await call(on, null, "POST", WATCH)).status).toBe(401);
    expect((await call(on, null, "GET", `${WATCH}/more`)).status).toBe(401);
    await clear();
  });

  it("an empty queue never wakes the agent, however often the script looks (TC-20)", async () => {
    await look(); // the script catches up with the request the test before left finished
    const before = wakes;
    for (let i = 0; i < 360; i++) { seconds(10); expect(await look()).toBe(false); } // one hour of looks, ten seconds apart
    expect(wakes).toBe(before);
  });

  it("a new request wakes once; looking again while it waits or is worked on does not wake again", async () => {
    later(1);
    const id = await ask("How many items are sold out right now?");
    seconds(10);
    expect(await look()).toBe(true);
    seconds(10);
    expect(await look()).toBe(false);
    const token = await claim(id);
    seconds(10);
    expect(await look()).toBe(false);
    await answer(id, token);
    expect(await look()).toBe(false);
  });

  it("the merchant's Confirm wakes the agent on the very next look (TC-19), and the bot's own bookkeeping does not", async () => {
    later(1);
    const id = await ask("Change Iced Lemon Tea to $3.50");
    expect(await look()).toBe(true);
    const token = await claim(id);
    expect((await agent("POST", `/queue/requests/${id}/proposal`, { claim_token: token, proposal: PROPOSAL })).status).toBe(200);
    // The summary is on the merchant's phone. Nothing to wake for while he reads it.
    for (let i = 0; i < 12; i++) { seconds(10); expect(await look()).toBe(false); }
    expect((await bot("POST", `/queue/requests/${id}/decision`, { decision: "confirmed", telegram_user_id: OWNER })).json.status).toBe("queued");
    const confirmedAt = clock;
    seconds(10);
    expect(await number()).toBe(confirmedAt);
    expect(await look()).toBe(true);
    // The bot records what it has told the merchant. That touches the request, and must not look like new work.
    const due = (await bot("GET", "/queue/requests?status=awaiting_delivery")).json.requests.find((x: any) => x.request_id === id);
    seconds(5);
    if (due) await bot("POST", `/queue/requests/${id}/delivered`, { seq: due.notify_seq });
    expect(await number()).toBe(confirmedAt);
    expect(await look()).toBe(false);
    await clear();
  });

  it("the merchant's answer to a question wakes the agent again", async () => {
    later(1);
    const id = await ask("Change the price");
    expect(await look()).toBe(true);
    const token = await claim(id);
    expect((await agent("POST", `/queue/requests/${id}/result`, { claim_token: token, outcome: "needs_info", result: { text: "Which item, and to what price?" } })).json.status).toBe("needs_info");
    seconds(30);
    expect(await look()).toBe(false);
    const due = (await bot("GET", "/queue/requests?status=awaiting_delivery")).json.requests.find((x: any) => x.request_id === id);
    await bot("POST", `/queue/requests/${id}/delivered`, { seq: due.notify_seq, telegram_message_id: ++update });
    seconds(30);
    expect((await bot("POST", `/queue/requests/${id}/followup`, { telegram_user_id: OWNER, telegram_message_id: ++update, text: "Iced Lemon Tea to $3.50" })).json.status).toBe("queued");
    seconds(10);
    expect(await look()).toBe(true);
    await clear();
  });

  it("a second request that arrives while the first is waiting wakes once more, and finishing the first does not wake a third time", async () => {
    later(1);
    const a = await ask("How many items are sold out right now?");
    expect(await look()).toBe(true);
    seconds(20);
    const b = await ask("List the items in Drinks");
    seconds(10);
    expect(await look()).toBe(true);
    const ta = await claim(a);
    expect(await look()).toBe(false);
    await answer(a, ta);
    expect(await look()).toBe(false);
    await answer(b, await claim(b));
    expect(await look()).toBe(false);
  });

  it("a request stuck in processing wakes only when its 15 minutes are up, then once per further 15 minutes, never on every look", async () => {
    later(1);
    const id = await ask("How many items are sold out right now?");
    expect(await look()).toBe(true);
    await claim(id); // and the run dies here: no result is ever written
    const claimedAt = clock;
    const before = wakes;
    for (let i = 0; i < 89; i++) { seconds(10); expect(await look()).toBe(false); } // 14 min 50 s
    seconds(10);
    expect(await number()).toBe(claimedAt + 15 * 60_000);
    expect(await look()).toBe(true);
    for (let i = 0; i < 89; i++) { seconds(10); expect(await look()).toBe(false); }
    seconds(10);
    expect(await look()).toBe(true); // nobody recovered it: one more wake a whole stuck time later
    expect(wakes).toBe(before + 2);
    // The recovery claims it again and finishes it. The number stays where it was: it must not go back and look like a change (12.2).
    const reached = await number();
    const token = await claim(id);
    expect(await number()).toBe(reached);
    await answer(id, token);
    for (let i = 0; i < 100; i++) { seconds(10); expect(await look()).toBe(false); }
  });

  it("a wake that came to nothing is tried again after the stuck time, not before", async () => {
    later(1);
    const id = await ask("How many items are sold out right now?");
    const askedAt = clock;
    expect(await look()).toBe(true); // the agent was woken, and never claimed
    const before = wakes;
    for (let i = 0; i < 89; i++) { seconds(10); expect(await look()).toBe(false); }
    seconds(10);
    expect(await number()).toBe(askedAt + 15 * 60_000);
    expect(await look()).toBe(true);
    expect(wakes).toBe(before + 1);
    await clear();
    for (let i = 0; i < 100; i++) { seconds(10); expect(await look()).toBe(false); } // claimed late and finished: still no change
  });

  it("looking writes nothing: no audit row, and the requests are untouched", async () => {
    const rows = async () => Number((await db.query("SELECT count(*) AS n FROM mq_audit_log")).rows[0].n);
    const stamp = async () => String((await db.query("SELECT max(updated_at) AS t FROM mq_requests")).rows[0].t);
    const work = async () => Number((await db.query("SELECT count(*) AS n FROM mq_audit_log WHERE event <> 'auth_failed'")).rows[0].n);
    const n = await rows(), t = await stamp(), w = await work();
    for (let i = 0; i < 20; i++) await number();
    expect(await rows()).toBe(n);
    expect(await stamp()).toBe(t);
    // It cannot create or change anything: a POST there is refused like any call without a token, and only that refusal is logged.
    for (let i = 0; i < 3; i++) expect((await call(on, null, "POST", WATCH, {})).status).toBe(401);
    expect(await work()).toBe(w);
    expect(await stamp()).toBe(t);
  });

  it("the answer is kept for a moment, so a flood of calls does not become a flood of database reads", async () => {
    const kept = await buildQueueApp({ queue, tokens: { bot: BOT, agent: AGENT }, watchSegment: SEG });
    await kept.ready();
    let reads = 0;
    const real = queue.revision.bind(queue);
    queue.revision = async () => { reads++; return real(); };
    try {
      for (let i = 0; i < 50; i++) expect((await kept.inject({ method: "GET", url: WATCH })).statusCode).toBe(200);
      expect(reads).toBe(1);
    } finally { queue.revision = real; await kept.close(); }
  });
});
