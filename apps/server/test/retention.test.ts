import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { audit } from "../src/auth.js";
import { DEFAULT_KEEP_MONTHS, cleanKeepMonths, cutoffFor, keepMonths, retentionView, runMonthlyReview, setKeepMonths } from "../src/retention.js";
import { startTestDb } from "./pg.js";
import type { Db } from "../src/db/pool.js";

/**
 * Retention (owner, 8 Dec 2026): audit records are never deleted; all other documents are kept six months by default and a monthly
 * review deletes what is older, unless the merchant is on a higher storage tier.
 */
let db: Db;
let stop: () => Promise<void>;
beforeAll(async () => { ({ db, stop } = await startTestDb()); }, 120_000);
afterAll(async () => { await stop(); });

const slip = (merchant: string, id: string, at: string) => db.query("INSERT INTO delivery_slips (id, merchant_id, source, read, created_at) VALUES ($1,$2,'pos','{}'::jsonb,$3)", [id, merchant, at]);
const slips = async (merchant: string) => (await db.query("SELECT id FROM delivery_slips WHERE merchant_id=$1 ORDER BY id", [merchant])).rows.map((r) => r.id);
const now = new Date("2027-08-15T03:00:00Z");

describe("audit records are never deleted", () => {
  it("the database refuses to delete or change one", async () => {
    await audit(db, "m-audit", null, "test.kept", { a: 1 });
    await expect(db.query("DELETE FROM audit_log WHERE merchant_id='m-audit'")).rejects.toThrow(/never deleted/);
    await expect(db.query("UPDATE audit_log SET action='x' WHERE merchant_id='m-audit'")).rejects.toThrow(/never deleted/);
    expect((await db.query("SELECT action FROM audit_log WHERE merchant_id='m-audit'")).rows.map((r) => r.action)).toEqual(["test.kept"]);
  });
});

describe("the monthly review of documents", () => {
  it("keeps six months by default and deletes what is older", async () => {
    expect(await keepMonths(db, "m1")).toBe(DEFAULT_KEEP_MONTHS);
    await slip("m1", "old", "2027-02-14T00:00:00Z");   // just past six months
    await slip("m1", "edge", "2027-02-16T00:00:00Z");  // just inside
    await slip("m1", "new", "2027-08-01T00:00:00Z");
    await slip("m2", "other-old", "2026-12-01T00:00:00Z"); // another merchant: its own review, not this one
    const r = await runMonthlyReview(db, "m1", now);
    expect(r).toMatchObject({ month: "2027-08", keepMonths: 6, deleted: { delivery_slips: 1 } });
    expect(await slips("m1")).toEqual(["edge", "new"]);
    expect(await slips("m2")).toEqual(["other-old"]);
  });

  it("runs once a month, however often it is asked", async () => {
    await slip("m1", "late-old", "2027-01-01T00:00:00Z");
    expect(await runMonthlyReview(db, "m1", now)).toBeNull();
    expect(await slips("m1")).toContain("late-old");
    const next = await runMonthlyReview(db, "m1", new Date("2027-09-01T00:10:00Z"));
    // By September both the late one and the February one are past six months.
    expect(next?.deleted).toEqual({ delivery_slips: 2 });
    expect(await slips("m1")).toEqual(["new"]);
  });

  it("writes each review down, in its own list and in the audit log", async () => {
    const v = await retentionView(db, "m1");
    expect(v.reviews.map((x) => [x.month, x.deleted.delivery_slips])).toEqual([["2027-09", 2], ["2027-08", 1]]);
    expect(v).toMatchObject({ keepMonths: 6, defaultMonths: 6, auditActiveYears: 5 });
    const logged = (await db.query("SELECT detail FROM audit_log WHERE merchant_id='m1' AND action='retention.review' ORDER BY id")).rows;
    expect(logged.map((x) => x.detail.month)).toEqual(["2027-08", "2027-09"]);
  });

  it("a merchant on a higher storage tier keeps its documents longer", async () => {
    await setKeepMonths(db, "m3", 24);
    await slip("m3", "a-year-old", "2026-08-01T00:00:00Z");
    await slip("m3", "three-years-old", "2024-08-01T00:00:00Z");
    expect((await runMonthlyReview(db, "m3", now))?.keepMonths).toBe(24);
    expect(await slips("m3")).toEqual(["a-year-old"]);
  });

  it("the period can be raised, never set below the six-month default", () => {
    expect(cleanKeepMonths(5)).toBeNull();
    expect(cleanKeepMonths(6)).toBe(6);
    expect(cleanKeepMonths(12)).toBe(12);
    expect(cleanKeepMonths(6.5)).toBeNull();
    expect(cleanKeepMonths("12")).toBeNull();
    expect(cutoffFor(now, 6).toISOString()).toBe("2027-02-15T03:00:00.000Z");
  });

  it("never touches the shop's books", async () => {
    await audit(db, "m1", null, "old.entry", {});
    const before = Number((await db.query("SELECT count(*)::int AS n FROM audit_log WHERE merchant_id='m1'")).rows[0].n);
    await runMonthlyReview(db, "m1", new Date("2035-01-01T00:00:00Z"));
    const after = Number((await db.query("SELECT count(*)::int AS n FROM audit_log WHERE merchant_id='m1'")).rows[0].n);
    expect(after).toBe(before + 1); // only the review's own entry was added
  });
});
