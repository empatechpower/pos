import { describe, expect, it } from "vitest";
import { cleanRewards, pointsForPaid, stampCardByItem, stampsForOrder, type RewardsConfig, type StampCardConfig } from "../src/config.js";

const card = (o: Partial<StampCardConfig> = {}): StampCardConfig => ({ enabled: true, target: 10, minPaidCents: 0, rewardTitle: "Free coffee", rewardCents: 500, ...o });
const rewards = (o: Partial<RewardsConfig> = {}): RewardsConfig => ({ pointsEnabled: true, earnPointsPerDollar: 1, welcomePoints: 0, welcomeVoucherCents: 0, stampCard: card({ enabled: false }), ...o });
const cats: Record<string, string> = { latte: "Coffee", mocha: "Coffee", toast: "Food" };
const categoryOf = (id: string) => cats[id];

describe("points: a minimum purchase (TengSern, 17 Nov 2026)", () => {
  it("earns on what was paid, and nothing below the minimum", () => {
    expect(pointsForPaid(rewards(), 1250)).toBe(12);
    expect(pointsForPaid(rewards({ pointsMinSpendCents: 2000 }), 1999)).toBe(0);
    expect(pointsForPaid(rewards({ pointsMinSpendCents: 2000 }), 2000)).toBe(20);
    expect(pointsForPaid(rewards({ earnPointsPerDollar: 0.5 }), 1000)).toBe(5);
  });
  it("earns nothing when points are off or nothing was paid", () => {
    expect(pointsForPaid(rewards({ pointsEnabled: false }), 5000)).toBe(0);
    expect(pointsForPaid(rewards(), 0)).toBe(0);
  });
});

describe("stamps: per order, or tied to items", () => {
  const lines = [{ productId: "latte", qty: 2 }, { productId: "mocha", qty: 1 }, { productId: "toast", qty: 3 }];
  it("with no items named, a paid order that reaches the minimum is one stamp", () => {
    expect(stampCardByItem(card())).toBe(false);
    expect(stampsForOrder(card({ minPaidCents: 500 }), 1000, lines, categoryOf)).toBe(1);
    expect(stampsForOrder(card({ minPaidCents: 500 }), 499, lines, categoryOf)).toBe(0);
    expect(stampsForOrder(card(), 0, lines, categoryOf)).toBe(0);
  });
  it("with items named, each one bought is a stamp", () => {
    expect(stampsForOrder(card({ productIds: ["latte"] }), 1000, lines, categoryOf)).toBe(2);
    expect(stampsForOrder(card({ productIds: ["toast"] }), 1000, [{ productId: "latte", qty: 1 }], categoryOf)).toBe(0);
  });
  it("with a category named, every item in it counts, and an item named twice counts once", () => {
    expect(stampsForOrder(card({ categories: ["Coffee"] }), 1000, lines, categoryOf)).toBe(3);
    expect(stampsForOrder(card({ categories: ["Coffee"], productIds: ["latte", "toast"] }), 1000, lines, categoryOf)).toBe(6);
  });
  it("a card that is off stamps nothing", () => {
    expect(stampsForOrder(card({ enabled: false, productIds: ["latte"] }), 1000, lines, categoryOf)).toBe(0);
  });
});

describe("the shop's rewards settings, checked", () => {
  it("keeps what was not sent and takes what was", () => {
    const r = cleanRewards({ pointsMinSpendCents: 1000, pointsValidDays: 365, stampCard: { enabled: true, productIds: ["latte", " latte ", ""], validDays: 90, rewardForItems: true } }, rewards());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.rewards).toMatchObject({ pointsEnabled: true, earnPointsPerDollar: 1, pointsMinSpendCents: 1000, pointsValidDays: 365 });
    expect(r.rewards.stampCard).toMatchObject({ enabled: true, target: 10, productIds: ["latte"], validDays: 90, rewardForItems: true });
  });
  it("a reward for the card's items only means nothing when no items are named", () => {
    const r = cleanRewards({ stampCard: { rewardForItems: true } }, rewards());
    expect(r.ok && r.rewards.stampCard.rewardForItems).toBe(false);
  });
  it("says what is wrong in plain words", () => {
    const r = cleanRewards({ pointsValidDays: -1, earnPointsPerDollar: "2", stampCard: { enabled: true, target: 0 } }, rewards());
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.problems.join(" | ")).toMatch(/days points last/);
    expect(r.problems.join(" | ")).toMatch(/points per dollar/);
    expect(r.problems.join(" | ")).toMatch(/at least 1 stamp/);
  });
});
