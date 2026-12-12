import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

export type Db = pg.Pool;

/**
 * The server's connections. A connection the database drops (a restart, maintenance, a short outage) is reported and replaced by a fresh
 * one at the next query: without these listeners Node takes the dropped connection for a fatal error and the whole server goes down.
 */
export function createPool(connectionString: string): Db {
  const pool = new pg.Pool({ connectionString, max: 10 });
  let said = 0;
  const dropped = (err: Error) => { if (Date.now() - said > 10_000) { said = Date.now(); console.error(`[db] a database connection was lost (${err.message}); reconnecting when it is next needed`); } };
  pool.on("error", dropped);
  pool.on("connect", (client) => { client.on("error", dropped); });
  return pool;
}

const NOT_THERE = new Set(["ECONNREFUSED", "ECONNRESET", "ENOTFOUND", "EAI_AGAIN", "ETIMEDOUT", "EHOSTUNREACH", "ENETUNREACH", "EPIPE", /* shutting down, starting up, too many connections */ "57P01", "57P02", "57P03", "53300"]);
/** Whether an error means the database cannot be reached just now (worth waiting for), rather than something wrong with what was asked of it. */
export const databaseAway = (err: unknown): boolean => {
  const e = err as { code?: string; message?: string } | null;
  return !!e && (NOT_THERE.has(e.code ?? "") || /connection terminated|timeout expired/i.test(e.message ?? ""));
};

/** At start-up: wait for a database that is restarting or not up yet, instead of giving up at once. Any other fault (a wrong password) is thrown straight away. */
export async function waitForDatabase(connectionString: string, o: { forMs?: number; everyMs?: number } = {}): Promise<void> {
  const until = Date.now() + (o.forMs ?? 5 * 60_000);
  for (;;) {
    const c = new pg.Client({ connectionString, connectionTimeoutMillis: 10_000 });
    c.on("error", () => undefined);
    try { await c.connect(); await c.query("SELECT 1"); return; } catch (err) {
      const why = (err as { code?: string }).code ?? (err as Error).message;
      if (!databaseAway(err) || Date.now() >= until) { console.error(`[db] the database cannot be used: ${why}`); throw err; }
      console.error(`[db] the database cannot be reached yet (${why}); trying again`);
    } finally { await c.end().catch(() => undefined); }
    await new Promise((ok) => setTimeout(ok, o.everyMs ?? 5000));
  }
}

/** Runs every NNN_*.sql in this folder in order. Statements are written to be re-runnable. */
export async function migrate(db: Db): Promise<void> {
  const dir = dirname(fileURLToPath(import.meta.url));
  const files = readdirSync(dir).filter((f) => /^\d+_.*\.sql$/.test(f)).sort();
  for (const f of files) await db.query(readFileSync(join(dir, f), "utf8"));
}
