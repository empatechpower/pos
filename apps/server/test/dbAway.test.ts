import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import EmbeddedPostgres from "embedded-postgres";
import { afterAll, describe, expect, it } from "vitest";
import { createPool, databaseAway, waitForDatabase } from "../src/db/pool.js";

// The database going away for a moment must not take the server with it (12 Dec 2026).
const dir = mkdtempSync(join(tmpdir(), "pos-away-"));
const port = await new Promise<number>((ok) => { const s = createServer(); s.listen(0, () => { const p = (s.address() as { port: number }).port; s.close(() => ok(p)); }); });
const make = () => new EmbeddedPostgres({ databaseDir: dir, user: "pos", password: "pos", port, persistent: true, onLog: () => {}, onError: () => {} });
const url = `postgres://pos:pos@localhost:${port}/postgres`;
let up: EmbeddedPostgres | null = null;
afterAll(async () => { await up?.stop(); rmSync(dir, { recursive: true, force: true }); });

describe("a database that goes away", () => {
  it("is waited for at start-up, and a dropped connection is replaced, idle or in use", async () => {
    const first = make();
    await first.initialise();
    await expect(waitForDatabase(url, { forMs: 0 })).rejects.toThrow();
    const waiting = waitForDatabase(url, { forMs: 30_000, everyMs: 100 });
    await first.start(); up = first;
    await waiting;
    const db = createPool(url);
    const busy = await db.connect();
    await db.query("SELECT 1"); // and an idle one beside it
    await first.stop(); up = null;
    await new Promise((ok) => setTimeout(ok, 300));
    busy.release(true);
    await expect(db.query("SELECT 1")).rejects.toSatisfy(databaseAway);
    const again = make();
    await again.start(); up = again;
    expect((await db.query("SELECT 1 AS n")).rows[0].n).toBe(1);
    await db.end();
  }, 90_000);
  it("a wrong password is not waited for", async () => {
    const t = Date.now();
    await expect(waitForDatabase(url.replace("pos:pos@", "pos:nope@"), { forMs: 30_000 })).rejects.toThrow();
    expect(Date.now() - t).toBeLessThan(5000);
  });
});
