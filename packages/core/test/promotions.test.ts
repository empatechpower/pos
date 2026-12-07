import { describe, expect, it } from "vitest";
import { DEFAULT_PRICING, voucherWindow, priceOrder, totalsLines, allocate, promoSettlement, dividedSet, splitByItem, evaluatePromotions, judgeKnownVoucher, newVoucherCode, VOUCHER_MESSAGES, toOrderPromos, cleanPromotion, recommendMechanic, proposeTarget, promotionRuns, promotionStatus, validatePromotion, zonedToEpoch, type KnownVoucher, type PromoLine, type PromoMechanic, type Promotion } from "../src/index.js";

// Rezein Promotion Engine handbook (6 Dec 2026), section 9: the test plan's cases, with its sample prices. Totals must be exact.
const TZ = "Asia/Singapore";
const sg = (y: number, m: number, d: number, minutes = 0) => zonedToEpoch(y, m, d, minutes, TZ);
const NOW = sg(2026, 12, 8, 12 * 60); // a Tuesday, noon
const PRICE: Record<string, number> = { coffee: 500, juice: 400, coke: 200, kaya: 200, nasi: 850, box: 3190, s1: 400, s2: 400, s3: 400 };
const CAT: Record<string, string> = { coffee: "Drinks", juice: "Drinks", coke: "Drinks", kaya: "Toast", nasi: "Rice", box: "Home", s1: "Snacks", s2: "Snacks", s3: "Snacks" };
const DRINKS = { categories: ["Drinks"] };

let n = 0;
const promo = (mechanic: PromoMechanic, extra: Partial<Promotion> = {}): Promotion => ({ id: `p${String(++n).padStart(3, "0")}`, name: `P${n}`, mechanic, stackable: true, funder: { kind: "merchant" }, startsAt: sg(2026, 1, 1), status: "active", ...extra });
const basket = (...items: Array<string | [string, number] | [string, number, number]>): PromoLine[] =>
  items.map((it, i) => {
    const [id, qty, cents] = typeof it === "string" ? [it, 1, undefined] : it;
    return { key: `l${i + 1}`, productId: id, category: CAT[id], unitCents: cents ?? PRICE[id]!, qty: qty ?? 1 };
  });
const run = (lines: PromoLine[], promos: Promotion[], at = NOW) => evaluatePromotions(lines, promos, { at, timeZone: TZ, priceOf: (id) => PRICE[id] });
const shares = (r: ReturnType<typeof run>) => Object.values(r.lines).map((l) => l.savingCents);
const nets = (r: ReturnType<typeof run>) => Object.values(r.lines).map((l) => l.netCents);

describe("A. discount basics", () => {
  it("A1: 10% off an item; 10% off the bill", () => {
    expect(run(basket("kaya"), [promo({ kind: "discount", scope: "item", percent: 10 }, { target: { productIds: ["kaya"] } })])).toMatchObject({ savingCents: 20, itemsCents: 180 });
    expect(run(basket("nasi", "coffee"), [promo({ kind: "discount", scope: "bill", percent: 10 })])).toMatchObject({ savingCents: 135, itemsCents: 1215 });
  });
  it("A2: $3 off the bill, allocated across the lines to exactly 3.00", () => {
    const r = run(basket(["nasi", 2], "coffee"), [promo({ kind: "discount", scope: "bill", amountCents: 300 })]);
    expect(r.itemsCents).toBe(1900);
    expect(shares(r).reduce((a, b) => a + b, 0)).toBe(300);
  });
  it("A3: re-price rings the set price", () => {
    const r = run(basket(["nasi", 2]), [promo({ kind: "reprice", priceCents: 600 }, { target: { productIds: ["nasi"] } })]);
    expect(r.itemsCents).toBe(1200);
    expect(r.applied[0]).toMatchObject({ kind: "reprice", repriceTo: 600 });
  });
});

describe("B. buy X get Y", () => {
  const b1 = (extra: Partial<Promotion> = {}) => promo({ kind: "bxgy", buy: 1, get: 1, percentOff: 100, freeRule: "cheapest" }, { target: { productIds: ["coke"] }, ...extra });
  const b3 = (rule: "cheapest" | "named") => promo({ kind: "bxgy", buy: 2, get: 1, percentOff: 100, freeRule: rule, ...(rule === "named" ? { namedProductId: "coke" } : {}) }, { target: DRINKS });

  it("B1: buy 1 get 1 free", () => {
    const r = run(basket(["coke", 2]), [b1()]);
    expect(r.itemsCents).toBe(200);
    expect(r.applied[0]!.lines).toEqual([{ key: "l1", cents: 200 }]);
  });
  it("B2: buy 2, third at 50%", () => {
    expect(run(basket(["juice", 3]), [promo({ kind: "bxgy", buy: 2, get: 1, percentOff: 50, freeRule: "cheapest" }, { target: { productIds: ["juice"] } })]).itemsCents).toBe(1000);
  });
  it("B3a: cheapest free", () => {
    const r = run(basket("coffee", "juice", "coke"), [b3("cheapest")]);
    expect(r.itemsCents).toBe(900);
    expect(r.lines.l3).toEqual({ savingCents: 200, netCents: 0 });
  });
  it("B3b: a named free product is added at 0 when it is not in the basket; cheapest-free earns nothing on the same basket", () => {
    const r = run(basket("coffee", "juice"), [b3("named")]);
    expect(r.itemsCents).toBe(900);
    expect(r.applied[0]!.gifts).toEqual([{ productId: "coke", qty: 1, valueCents: 200 }]);
    expect(run(basket("coffee", "juice"), [b3("cheapest")]).applied).toEqual([]);
  });
  it("B3b: a named product already in the basket becomes free instead of a second one being added", () => {
    const r = run(basket("coffee", "juice", "coke"), [b3("named")]);
    expect(r.itemsCents).toBe(900);
    expect(r.applied[0]!.gifts).toBeUndefined();
  });
  it("B4: a cap on the free units", () => {
    expect(run(basket(["coke", 9]), [b1({ maxPerOrder: 2 })]).itemsCents).toBe(1400);
  });
  it("B5: the set broken, nothing stale remains", () => {
    const p = b3("cheapest");
    expect(run(basket("coffee", "juice", "coke"), [p]).itemsCents).toBe(900);
    const r = run(basket("coffee", "coke"), [p]);
    expect(r).toMatchObject({ itemsCents: 700, savingCents: 0, applied: [] });
  });
});

describe("B6. which item the discount lands on is the merchant's choice (Addendum 1, 7 Dec 2026)", () => {
  // Crab sticks 16.00, chicken fillet 24.00, "second item 50% off". The crab sticks were rung up first; the chicken is the upsell.
  const snack: PromoLine[] = [{ key: "crab", productId: "crab", unitCents: 1600, qty: 1 }, { key: "chicken", productId: "chicken", unitCents: 2400, qty: 1 }];
  const second = (discountOn?: "dearest" | "added" | "cheapest" | "cashier") => promo({ kind: "bxgy", buy: 1, get: 1, percentOff: 50, freeRule: "cheapest", ...(discountOn ? { discountOn } : {}) }, { target: { productIds: ["crab", "chicken"] } });
  const bill = (r: ReturnType<typeof run>) => 4000 - r.savingCents;

  it("run 1, most expensive: 50% off the chicken, bill 28.00", () => {
    const r = run(snack, [second("dearest")]);
    expect(r.applied[0]!.lines).toEqual([{ key: "chicken", cents: 1200 }]);
    expect(bill(r)).toBe(2800);
  });
  it("run 2, cheapest: 50% off the crab sticks, bill 32.00; a promotion saved before the addendum keeps this rule", () => {
    const r = run(snack, [second("cheapest")]);
    expect(r.applied[0]!.lines).toEqual([{ key: "crab", cents: 800 }]);
    expect(bill(r)).toBe(3200);
    expect(bill(run(snack, [second()]))).toBe(3200);
  });
  it("run 3, cashier selects: the tapped chicken line carries it, bill 28.00, and the choice is recorded for the ticket", () => {
    const p = second("cashier");
    const r = evaluatePromotions(snack, [p], { at: NOW, timeZone: TZ, picks: { [p.id]: "chicken" } });
    expect(r.applied[0]!.lines).toEqual([{ key: "chicken", cents: 1200 }]);
    expect(bill(r)).toBe(2800);
    expect(r.applied[0]!.choice).toEqual({ keys: ["crab", "chicken"], picked: "chicken" });
    expect(toOrderPromos(r, [p])[0]).toMatchObject({ pickedLineId: "chicken" });
    // the cashier taps the crab sticks instead: the same basket, a different bill
    const other = evaluatePromotions(snack, [p], { at: NOW, timeZone: TZ, picks: { [p.id]: "crab" } });
    expect(other.applied[0]!.lines).toEqual([{ key: "crab", cents: 800 }]);
    // before any tap (and on a kiosk, where nobody taps) it sits on the most expensive item; a tap on a line that left the basket is ignored
    for (const picks of [undefined, { [p.id]: "gone" }]) {
      const none = evaluatePromotions(snack, [p], { at: NOW, timeZone: TZ, ...(picks ? { picks } : {}) });
      expect(none.applied[0]!.lines).toEqual([{ key: "chicken", cents: 1200 }]);
      expect(none.applied[0]!.choice).toEqual({ keys: ["crab", "chicken"] });
    }
  });
  it("the item added to trigger the reward: whichever was rung up last carries the discount", () => {
    expect(run(snack, [second("added")]).applied[0]!.lines).toEqual([{ key: "chicken", cents: 1200 }]);
    expect(run([...snack].reverse(), [second("added")]).applied[0]!.lines).toEqual([{ key: "crab", cents: 800 }]);
  });
  it("two sets: each set's dearest item carries it; with a cap of one, only one item does", () => {
    const four: PromoLine[] = [{ key: "chicken", productId: "chicken", unitCents: 2400, qty: 2 }, { key: "crab", productId: "crab", unitCents: 1600, qty: 2 }];
    // sets from the dearest down: (24, 24) and (16, 16)
    expect(run(four, [second("dearest")]).savingCents).toBe(1200 + 800);
    expect(run(four, [second("dearest")].map((p) => ({ ...p, maxPerOrder: 1 }))).savingCents).toBe(1200);
  });
  it("a free unit keeps Ruling 1 whatever is stored: the choice is only for a percentage off", () => {
    const free = promo({ kind: "bxgy", buy: 1, get: 1, percentOff: 100, freeRule: "cheapest", discountOn: "dearest" }, { target: { productIds: ["crab", "chicken"] } });
    expect(run(snack, [free]).applied[0]!.lines).toEqual([{ key: "crab", cents: 1600 }]);
  });
  it("the wizard understands 'second item half price' and proposes the most expensive item", () => {
    expect(recommendMechanic("Second item half price")!.mechanic).toEqual({ kind: "bxgy", buy: 1, get: 1, percentOff: 50, freeRule: "cheapest", discountOn: "dearest" });
    expect(recommendMechanic("2nd snack 30% off")!.mechanic).toMatchObject({ kind: "bxgy", buy: 1, get: 1, percentOff: 30, discountOn: "dearest" });
    expect(recommendMechanic("Buy 2 get 1 free")!.mechanic).not.toHaveProperty("discountOn");
  });
  it("is kept through saving, and an unknown rule is refused", () => {
    expect(cleanPromotion(second("cashier"))!.mechanic).toMatchObject({ discountOn: "cashier" });
    expect(validatePromotion({ ...second(), mechanic: { kind: "bxgy", buy: 1, get: 1, percentOff: 50, freeRule: "cheapest", discountOn: "random" as never } })).toContain("Choose which item the discount lands on.");
  });
});

describe("C. mix-and-match pools", () => {
  const snacks = () => promo({ kind: "pool", qty: 3, priceCents: 1000 }, { target: { categories: ["Snacks"] } });
  it("C1: any 3 for $10", () => {
    const r = run(basket("s1", "s2", "s3"), [snacks()]);
    expect(r.itemsCents).toBe(1000);
    expect(shares(r).reduce((a, b) => a + b, 0)).toBe(200);
  });
  it("C2: across categories, and only when it benefits the customer", () => {
    const p = promo({ kind: "pool", qty: 3, priceCents: 1000 }, { target: { productIds: ["coke", "coffee", "juice", "pastry"] } });
    const pastry = (cents: number): PromoLine => ({ key: "lp", productId: "pastry", category: "Bakery", unitCents: cents, qty: 1 });
    expect(run([...basket("coke", "coffee"), pastry(700)], [p])).toMatchObject({ itemsCents: 1000, savingCents: 400 });
    expect(run([...basket("coke", "juice"), pastry(300)], [p])).toMatchObject({ itemsCents: 900, savingCents: 0 });
  });
  it("C3: an incomplete pool", () => {
    expect(run(basket("s1", "s2"), [snacks()]).itemsCents).toBe(800);
  });
  it("C4: two pools in one basket", () => {
    const drinks = promo({ kind: "pool", qty: 2, priceCents: 600 }, { target: { productIds: ["coffee", "juice"] } });
    expect(run(basket("s1", "s2", "s3", "coffee", "juice"), [snacks(), drinks]).itemsCents).toBe(1600);
  });
  it("C5: the allocation sums exactly, remainder on the largest line", () => {
    const r = run(basket("coffee", "juice", "coke"), [promo({ kind: "pool", qty: 3, priceCents: 900 }, { target: DRINKS })]);
    expect(shares(r)).toEqual([91, 73, 36]);
    expect(nets(r)).toEqual([409, 327, 164]);
  });
});

describe("D. spend thresholds", () => {
  const d1 = (threshold = 5000, extra: Partial<Promotion> = {}) => promo({ kind: "spend", thresholdCents: threshold, amountCents: 500 }, extra);
  it("D1: the boundary", () => {
    expect(run(basket(["x", 1, 4999]), [d1()]).itemsCents).toBe(4999);
    expect(run(basket(["x", 1, 5000]), [d1()]).itemsCents).toBe(4500);
  });
  it("D2: judged at its step, after item promotions", () => {
    const item = promo({ kind: "discount", scope: "item", amountCents: 600 }, { target: { productIds: ["x"] } });
    expect(run(basket(["x", 1, 5500]), [d1(), item]).itemsCents).toBe(4900);
  });
  it("D3: stacks with an item discount", () => {
    const item = promo({ kind: "discount", scope: "item", percent: 10 }, { target: { productIds: ["nasi"] } });
    expect(run(basket(["nasi", 2], "coffee"), [d1(2000), item]).itemsCents).toBe(1530);
  });
});

describe("E. scheduling", () => {
  const coffee = { target: { productIds: ["coffee"] } };
  it("E1: happy hour", () => {
    const p = promo({ kind: "discount", scope: "item", percent: 20 }, { ...coffee, fromMin: 15 * 60, toMin: 17 * 60 });
    expect(run(basket("coffee"), [p], sg(2026, 12, 8, 16 * 60)).itemsCents).toBe(400);
    expect(run(basket("coffee"), [p], sg(2026, 12, 8, 17 * 60 + 30)).itemsCents).toBe(500);
  });
  it("E2: date boundaries, Scheduled and Expired", () => {
    const p = promo({ kind: "discount", scope: "item", percent: 20 }, { ...coffee, startsAt: sg(2026, 12, 1), endsAt: sg(2026, 12, 8) });
    const fires = (y: number, m: number, d: number) => run(basket("coffee"), [p], sg(y, m, d, 720)).savingCents > 0;
    expect([fires(2026, 11, 30), fires(2026, 12, 1), fires(2026, 12, 7), fires(2026, 12, 8)]).toEqual([false, true, true, false]);
    expect(promotionStatus(p, sg(2026, 11, 30, 720))).toBe("scheduled");
    expect(promotionStatus(p, sg(2026, 12, 3))).toBe("active");
    expect(promotionStatus(p, sg(2026, 12, 8, 720))).toBe("expired");
  });
  it("E3: one day of the week, with no end date: Ongoing", () => {
    const p = promo({ kind: "discount", scope: "bill", percent: 10 }, { days: [2] });
    expect(promotionStatus(p, NOW)).toBe("ongoing");
    expect(validatePromotion(p)).toEqual([]);
    expect(promotionRuns(p, sg(2026, 12, 8, 720), TZ)).toBe(true); // Tuesday
    expect(promotionRuns(p, sg(2026, 12, 9, 720), TZ)).toBe(false); // Wednesday
  });
  it("S2: a start date is mandatory; draft and disabled promotions never fire", () => {
    expect(validatePromotion(promo({ kind: "discount", scope: "bill", percent: 10 }, { startsAt: undefined as never }))).toContain("A start date is required.");
    for (const status of ["draft", "disabled"] as const) expect(run(basket("coffee"), [promo({ kind: "discount", scope: "bill", percent: 10 }, { status })]).savingCents).toBe(0);
  });
});

describe("F. stacking", () => {
  it("F1: two stackable promotions", () => {
    const r = run(basket(["a", 1, 1000], ["b", 1, 1000]), [promo({ kind: "discount", scope: "item", percent: 10 }, { target: { productIds: ["a"] } }), promo({ kind: "discount", scope: "bill", amountCents: 300 })]);
    expect(r).toMatchObject({ savingCents: 400, itemsCents: 1600 });
  });
  const f2a = () => promo({ kind: "discount", scope: "bill", percent: 10 }, { stackable: false, name: "10% off storewide" });
  const f2b = () => promo({ kind: "spend", thresholdCents: 8000, amountCents: 1500 }, { stackable: false, name: "$15 off 80+" });
  it("F2: two non-stackable promotions, the larger saving wins", () => {
    const small = run(basket(["x", 1, 10000]), [f2a(), f2b()]);
    expect(small.itemsCents).toBe(8500);
    expect(small.applied.map((a) => a.name)).toEqual(["$15 off 80+"]);
    expect(small.lost.map((l) => l.name)).toEqual(["10% off storewide"]);
    const big = run(basket(["x", 1, 20000]), [f2a(), f2b()]);
    expect(big.itemsCents).toBe(18000);
    expect(big.applied.map((a) => a.name)).toEqual(["10% off storewide"]);
  });
  it("F3: the stackable set against one non-stackable", () => {
    const stack = () => promo({ kind: "discount", scope: "item", percent: 10 }, { name: "stackable 10%" });
    const non = () => promo({ kind: "discount", scope: "bill", amountCents: 1500 }, { stackable: false, name: "$15 off" });
    const small = run(basket(["x", 1, 10000]), [stack(), non()]);
    expect(small.itemsCents).toBe(8500);
    expect(small.applied.map((a) => a.name)).toEqual(["$15 off"]);
    const big = run(basket(["x", 1, 20000]), [stack(), non()]);
    expect(big.itemsCents).toBe(18000);
    expect(big.applied.map((a) => a.name)).toEqual(["stackable 10%"]);
  });
});

describe("G. totals integrity", () => {
  it("G1: the full pipeline, step by step", () => {
    const r = run(basket("coffee", "juice", "coke", ["nasi", 2]), [
      promo({ kind: "spend", thresholdCents: 2000, amountCents: 300 }, { name: "threshold" }),
      promo({ kind: "discount", scope: "item", percent: 10 }, { target: { productIds: ["nasi"] }, name: "nasi" }),
      promo({ kind: "bxgy", buy: 2, get: 1, percentOff: 100, freeRule: "cheapest" }, { target: DRINKS, name: "bxgy" }),
    ]);
    expect(r.applied.map((a) => [a.name, a.savingCents])).toEqual([["bxgy", 200], ["nasi", 170], ["threshold", 300]]);
    expect(r).toMatchObject({ itemsCents: 2130, savingCents: 670 });
    for (const a of r.applied) expect(a.lines.reduce((s, l) => s + l.cents, 0)).toBe(a.savingCents);
  });
  it("G2: no negative lines, remainder on the largest line", () => {
    const r = run(basket("coke", "kaya", "coffee"), [promo({ kind: "discount", scope: "bill", amountCents: 500 })]);
    expect(shares(r)).toEqual([111, 111, 278]);
    expect(r.itemsCents).toBe(400);
    expect(nets(r).every((c) => c >= 0)).toBe(true);
  });
  it("a discount larger than the bill stops at zero", () => {
    const r = run(basket("coke"), [promo({ kind: "discount", scope: "bill", amountCents: 500 })]);
    expect(r).toMatchObject({ itemsCents: 0, savingCents: 200 });
  });
  it("allocate: exact sums and no share above its line", () => {
    expect(allocate(200, [400, 400, 400])).toEqual([66, 67, 67]);
    expect(allocate(5, [1, 1, 1])).toEqual([1, 1, 1]);
    expect(allocate(100, [0, 0])).toEqual([0, 0]);
    for (const [t, w] of [[1, [1, 1, 1]], [299, [100, 100, 100]], [7, [3, 3, 3]]] as const) {
      const a = allocate(t, w);
      expect(a.reduce((x, y) => x + y, 0)).toBe(t);
      a.forEach((v, i) => { expect(v).toBeGreaterThanOrEqual(0); expect(v).toBeLessThanOrEqual(w[i]!); });
    }
  });
});

describe("J. funder", () => {
  const brandX = (funder: Promotion["funder"]) => run(basket(["x", 1, 5000]), [promo({ kind: "discount", scope: "item", percent: 20 }, { funder })]).applied[0]!;
  it("J1: supplier-funded", () => { expect(brandX({ kind: "supplier", name: "Brand X" })).toMatchObject({ savingCents: 1000, supplierCents: 1000, merchantCents: 0 }); });
  it("J2: shared 50/50", () => { expect(brandX({ kind: "shared", supplierPct: 50 })).toMatchObject({ supplierCents: 500, merchantCents: 500 }); });
});

describe("M. edge cases", () => {
  it("M1: a zero-price line with a bill discount", () => {
    const r = run(basket("coffee", ["free", 1, 0]), [promo({ kind: "discount", scope: "bill", percent: 10 })]);
    expect(shares(r)).toEqual([50, 0]);
    expect(r.itemsCents).toBe(450);
  });
  it("M2: a large quantity against a cap", () => {
    const r = run(basket(["coke", 200]), [promo({ kind: "bxgy", buy: 1, get: 1, percentOff: 100, freeRule: "cheapest" }, { maxPerOrder: 2 })]);
    expect(r.itemsCents).toBe(39600);
  });
  it("member-only and used-up promotions do not fire", () => {
    const p = promo({ kind: "discount", scope: "bill", percent: 10 }, { memberOnly: true });
    expect(run(basket("coffee"), [p]).savingCents).toBe(0);
    expect(evaluatePromotions(basket("coffee"), [p], { at: NOW, member: true }).savingCents).toBe(50);
    expect(evaluatePromotions(basket("coffee"), [p], { at: NOW, member: true, exhausted: new Set([p.id]) }).savingCents).toBe(0);
  });
});

describe("S4: a promotion described in words gets a suggested mechanism", () => {
  it("recognises the common ways of saying it, and suggests nothing when unsure", () => {
    expect(recommendMechanic("buy 2 drinks get 1 free")?.mechanic).toEqual({ kind: "bxgy", buy: 2, get: 1, percentOff: 100, freeRule: "cheapest" });
    expect(recommendMechanic("Buy 2, third at half price")?.mechanic).toMatchObject({ kind: "bxgy", buy: 2, get: 1, percentOff: 50 });
    expect(recommendMechanic("any 3 snacks for $10")?.mechanic).toEqual({ kind: "pool", qty: 3, priceCents: 1000 });
    expect(recommendMechanic("Spend $50 get $5 off")?.mechanic).toEqual({ kind: "spend", thresholdCents: 5000, amountCents: 500 });
    expect(recommendMechanic("20% off coffee from 3 to 7pm")?.mechanic).toEqual({ kind: "discount", scope: "item", percent: 20 });
    expect(recommendMechanic("10 percent off the whole bill")?.mechanic).toEqual({ kind: "discount", scope: "bill", percent: 10 });
    expect(recommendMechanic("nasi lemak at $6")?.mechanic).toEqual({ kind: "reprice", priceCents: 600 });
    expect(recommendMechanic("something nice for regulars")).toBeNull();
  });
  it("proposes the pool the words point at: the drinks categories, or a product named outright; nothing when unsure", () => {
    const menu = [{ id: "c", name: "Coffee", category: "Specialty Drinks" }, { id: "k", name: "Coke", category: "Canned Beverages" }, { id: "n", name: "Nasi Lemak", category: "Rice" }, { id: "t", name: "Kaya Toast", category: "Toast" }];
    expect(proposeTarget("buy 2 drinks get 1 free", menu)).toEqual({ target: { categories: ["Specialty Drinks", "Canned Beverages"] }, names: ["Specialty Drinks", "Canned Beverages"] });
    expect(proposeTarget("nasi lemak at $6", menu)).toEqual({ target: { productIds: ["n"] }, names: ["Nasi Lemak"] });
    expect(proposeTarget("20% off coffee from 3 to 7pm", menu)?.target).toEqual({ productIds: ["c"] });
    expect(proposeTarget("10 percent off the whole bill", menu)).toBeNull();
  });
});

describe("M5: split bills and one promotion discount (Ruling 4)", () => {
  const p = () => promo({ kind: "bxgy", buy: 2, get: 1, percentOff: 100, freeRule: "cheapest" }, { target: DRINKS });
  const r = () => run(basket("coffee", "juice", "coke"), [p()]);
  const lines = (res: ReturnType<typeof run>) => basket("coffee", "juice", "coke").map((l) => ({ lineId: l.key, qty: l.qty, unitCents: l.unitCents, netCents: res.lines[l.key]!.netCents }));

  it("the engine names the lines of the qualifying set", () => {
    expect(r().applied[0]!.set!.sort()).toEqual(["l1", "l2", "l3"]);
  });
  it("M5a, sharing ON: each check carries its lines' shares and the checks sum exactly to the bill", () => {
    const plan = splitByItem(lines(r()), [{ l1: 1, l3: 1 }, { l2: 1 }], 900)!;
    expect(plan.map((c) => c.totalCents)).toEqual([500, 400]);
  });
  it("M5b, sharing OFF: the set may not be divided; all three on one check is fine", () => {
    const sets = r().applied.map((a) => a.set!);
    expect(dividedSet(sets, [{ l1: 1, l3: 1 }, { l2: 1 }])).toBe(0);
    expect(dividedSet(sets, [{ l1: 1, l2: 1, l3: 1 }, { other: 1 }])).toBe(-1);
    const withToast = [...lines(r()), { lineId: "l4", qty: 1, unitCents: 200 }];
    expect(splitByItem(withToast, [{ l1: 1, l2: 1, l3: 1 }, { l4: 1 }], 1100)!.map((c) => c.totalCents)).toEqual([900, 200]);
  });
});

describe("J3: the discount report reconciles by promotion, by funder and by outlet", () => {
  it("every view sums to the same total; a shared promotion is split; a voided order counts for nothing", () => {
    const o = (orderId: string, promos: object[], extra: object = {}) => ({ orderId, openedAt: NOW, queueNumber: orderId.toUpperCase(), promos, ...extra }) as never;
    const j1 = { promotionId: "pj", name: "20% off Brand X", savingCents: 1000, merchantCents: 0, supplierCents: 1000, funderName: "Brand X" };
    const j2 = { promotionId: "pj2", name: "20% off Brand X (shared)", savingCents: 1000, merchantCents: 500, supplierCents: 500, funderName: "Brand X" };
    const own = { promotionId: "own", name: "Free Coke", savingCents: 0, giftCents: 200, merchantCents: 200, supplierCents: 0 };
    const s = promoSettlement([o("a", [j1]), o("b", [j2, own]), o("c", [j1], { voided: { reason: "x" } }), o("d", [j1], { stage: "cancelled" })], (id) => (id === "a" ? "EV" : "AMK"));
    expect(s.totalCents).toBe(2200);
    expect(s.byFunder).toEqual([{ funder: "Brand X", cents: 1500 }, { funder: "Merchant", cents: 700 }]);
    expect(s.byPromotion.map((p) => [p.promotionId, p.redemptions, p.discountCents])).toEqual([["pj", 1, 1000], ["pj2", 1, 1000], ["own", 1, 200]]);
    expect(s.byOutlet).toEqual([{ outletId: "AMK", redemptions: 2, discountCents: 1200 }, { outletId: "EV", redemptions: 1, discountCents: 1000 }]);
    for (const total of [s.byPromotion.reduce((n, p) => n + p.discountCents, 0), s.byFunder.reduce((n, f) => n + f.cents, 0), s.byOutlet.reduce((n, x) => n + x.discountCents, 0), s.merchantCents + s.supplierCents]) expect(total).toBe(s.totalCents);
    expect(s.rows.every((r) => r.orderId && r.funder)).toBe(true);
  });
});

describe("G3/G4: tax and service charge on the post-discount amounts", () => {
  const cfg = { ...DEFAULT_PRICING, gstOn: true, gstRate: 0.09, serviceRate: 0.1, taxGroups: { alcohol: { name: "Alcohol tax", rate: 0.2 } } };
  it("G3: GST is 9% of the discounted 90.00, not of 100.00", () => {
    const r = priceOrder({ lines: [{ name: "Item", unitCents: 10000, qty: 1, promoCents: 1000 }], fulfilment: "takeaway", promoCents: 1000, config: cfg });
    expect(r).toMatchObject({ promoDiscount: 1000, gst: 810, total: 9810 });
  });
  it("G4: discount first, then service charge on what is left, then tax", () => {
    const r = priceOrder({ lines: [{ name: "Item", unitCents: 10000, qty: 1, promoCents: 1000 }], fulfilment: "dine_in", promoCents: 1000, config: cfg });
    expect(r).toMatchObject({ service: 900, gst: 891, total: 9000 + 900 + 891 });
    expect(totalsLines(r).map((l) => l.key)).toEqual(["subtotal", "promo", "service", "tax_added", "total"]);
  });
  it("a promotion on a line taxed at another rate lowers that line's tax, not the other's", () => {
    const lines = (onBeer: boolean) => [{ name: "Beer", unitCents: 1000, qty: 1, taxGroup: "alcohol", ...(onBeer ? { promoCents: 500 } : {}) }, { name: "Rice", unitCents: 1000, qty: 1, ...(onBeer ? {} : { promoCents: 500 }) }];
    const beer = priceOrder({ lines: lines(true), fulfilment: "takeaway", promoCents: 500, config: cfg });
    const rice = priceOrder({ lines: lines(false), fulfilment: "takeaway", promoCents: 500, config: cfg });
    expect(beer.gst).toBe(100 + 90); // beer 5.00 at 20%, rice 10.00 at 9%
    expect(rice.gst).toBe(200 + 45); // beer 10.00 at 20%, rice 5.00 at 9%
  });
});

describe("H. purchase with purchase (Phase 2)", () => {
  const pwp = () => promo({ kind: "pwp", thresholdCents: 2500, priceCents: 990 }, { target: { productIds: ["box"] }, maxPerOrder: 4, name: "PWP box" });
  it("H1: below the threshold the item rings at its normal price and nothing is offered", () => {
    const r = run(basket(["x", 1, 2400], "box"), [pwp()]);
    expect(r).toMatchObject({ itemsCents: 2400 + 3190, savingCents: 0, offers: [] });
  });
  it("H2: at the threshold, the cap is enforced: four at 9.90, the fifth at 31.90", () => {
    const r = run(basket(["x", 1, 2500], ["box", 5]), [pwp()]);
    expect(r.itemsCents).toBe(9650);
    expect(r.applied[0]).toMatchObject({ kind: "pwp", repriceTo: 990, savingCents: 4 * (3190 - 990) });
  });
  it("H3: the basket falls below the threshold, so the item reverts by itself", () => {
    const p = pwp();
    expect(run(basket(["rice", 1, 2000], "coffee", "box"), [p]).itemsCents).toBe(2500 + 990);
    expect(run(basket(["rice", 1, 2000], "box"), [p])).toMatchObject({ itemsCents: 2000 + 3190, applied: [] });
  });
  it("H4: the threshold is per single order, and the special-price items never count towards it", () => {
    const p = pwp();
    expect(run(basket(["x", 1, 1500], "box"), [p]).savingCents).toBe(0);
    expect(run(basket(["box", 2]), [p]).savingCents).toBe(0);
  });
  it("says what the basket has unlocked, and how many are left under the cap", () => {
    const p = pwp();
    expect(run(basket(["x", 1, 2500]), [p]).offers).toEqual([{ promotionId: p.id, name: "PWP box", priceCents: 990, left: 4, productIds: ["box"], categories: [] }]);
    expect(run(basket(["x", 1, 2500], ["box", 3]), [p]).offers[0]!.left).toBe(1);
    expect(run(basket(["x", 1, 2500], ["box", 4]), [p]).offers).toEqual([]);
  });
  it("needs the unlocked items to be chosen", () => {
    expect(validatePromotion(promo({ kind: "pwp", thresholdCents: 2500, priceCents: 990 }))).toContain("Choose the items that are unlocked at the special price.");
  });
});

describe("I. bounce-back vouchers (Phase 2): earning and validity", () => {
  const v = (extra: Partial<Promotion> = {}) => promo({ kind: "voucher", thresholdCents: 5000, voucherCents: 500, validAfterDays: 1, validDays: 14, maxRedeem: 2 }, { name: "Spend 50 get $5", ...extra });
  it("I1: earned at exactly the threshold, not a cent below; it takes nothing off this order", () => {
    expect(run(basket(["x", 1, 4999]), [v()]).applied).toEqual([]);
    const r = run(basket(["x", 1, 5000]), [v()]);
    expect(r).toMatchObject({ savingCents: 0, itemsCents: 5000 });
    expect(r.applied[0]).toMatchObject({ kind: "voucher", voucher: { amountCents: 500, validAfterDays: 1, validDays: 14, maxRedeem: 2 } });
  });
  it("the qualifying spend is what is left after the order's own promotions, and it never competes with a discount", () => {
    const off = promo({ kind: "discount", scope: "bill", amountCents: 600 }, { stackable: false });
    expect(run(basket(["x", 1, 5500]), [v(), off]).applied.map((a) => a.kind)).toEqual(["discount"]);
    expect(run(basket(["x", 1, 5600]), [v({ stackable: false }), off]).applied.map((a) => a.kind)).toEqual(["discount", "voucher"]);
  });
  it("I2/I3: valid from the next day (never the same visit) for 14 days: day 14 yes, day 15 no", () => {
    const paid = sg(2026, 12, 8, 20 * 60);
    const w = voucherWindow(paid, { validAfterDays: 1, validDays: 14 }, TZ);
    expect(w.validFrom).toBe(sg(2026, 12, 9));
    expect(w.validTo).toBe(sg(2026, 12, 23));
    const ok = (at: number) => at >= w.validFrom && at < w.validTo;
    expect([ok(paid + 3600_000), ok(sg(2026, 12, 9, 1)), ok(sg(2026, 12, 22, 23 * 60)), ok(sg(2026, 12, 23, 1))]).toEqual([false, true, true, false]);
  });
  it("a voucher must start at least a day later, and the rest is checked", () => {
    expect(validatePromotion(v({ mechanic: { kind: "voucher", thresholdCents: 5000, voucherCents: 500, validAfterDays: 0, validDays: 14 } }))).toContain("A voucher is never valid on the same visit: it starts 1 or more days later.");
    expect(validatePromotion(v())).toEqual([]);
  });
  it("redeemed vouchers come off after promotions and a coupon, never below zero", () => {
    const r = priceOrder({ lines: [{ name: "x", unitCents: 3000, qty: 1 }], fulfilment: "takeaway", voucherCents: 1000, config: { ...DEFAULT_PRICING, gstOn: false } });
    expect(r).toMatchObject({ voucherDiscount: 1000, total: 2000 });
    expect(priceOrder({ lines: [{ name: "x", unitCents: 300, qty: 1 }], fulfilment: "takeaway", voucherCents: 1000, config: { ...DEFAULT_PRICING, gstOn: false } })).toMatchObject({ voucherDiscount: 300, total: 0 });
  });
});

describe("buy X get Y with several sets", () => {
  const p = () => promo({ kind: "bxgy", buy: 2, get: 1, percentOff: 100, freeRule: "cheapest" });
  it("the cheapest of each set is free, sets made from the dearest down", () => {
    // 16.50 x2, 14.00 x4: sets (16.50, 16.50, 14.00) and (14.00, 14.00, 14.00): 28.00 free
    expect(run(basket(["a", 2, 1650], ["b", 4, 1400]), [p()]).savingCents).toBe(2800);
  });
  it("adding cheap items never makes the bill worse (found on the till, 6 Dec 2026)", () => {
    const before = run(basket(["a", 4, 1650], ["b", 8, 1400]), [p()]);
    const after = run(basket(["a", 4, 1650], ["b", 8, 1400], ["egg", 3, 150]), [p()]);
    expect(after.savingCents).toBeGreaterThanOrEqual(before.savingCents);
    expect(after.itemsCents - before.itemsCents).toBeLessThanOrEqual(450);
    expect(after.savingCents).toBe(1650 + 1400 * 3 + 150);
  });
  it("a cap takes the first sets only", () => {
    expect(run(basket(["a", 4, 1650], ["b", 8, 1400]), [promo({ kind: "bxgy", buy: 2, get: 1, percentOff: 100, freeRule: "cheapest" }, { maxPerOrder: 1 })]).savingCents).toBe(1650);
  });
});

describe("I offline. a till judges vouchers by itself from the ones it holds (handbook section 10)", () => {
  const day = 86_400_000;
  const v = (code: string, extra: Partial<KnownVoucher> = {}): KnownVoucher => ({ code, promotionId: "p-i", name: "Spend 50 get $5", amountCents: 500, validFrom: NOW - day, validTo: NOW + 13 * day, maxRedeem: 2, status: "issued", ...extra });
  const held = [v("VAAAAAAAA2"), v("VBBBBBBBB2"), v("VCCCCCCCC2"), v("VTOMORROW2", { validFrom: NOW + day }), v("VEXPIRED22", { validTo: NOW }), v("VUSED22222", { status: "used", usedOrderId: "o1" }), v("VVOIDED222", { status: "voided" }), v("VSHARED222", { supplierPct: 50, funderName: "Kaya Co", maxRedeem: undefined, promotionId: "p-j" })];
  const judge = (code: string, have: string[] = [], orderId?: string) => judgeKnownVoucher(held, code, { now: NOW, have, ...(orderId ? { orderId } : {}) });

  it("I2 and I3: not valid on the same visit; good on its last day, expired the day after", () => {
    expect(judge("VTOMORROW2")).toEqual({ ok: false, reason: "not_valid_yet", validFrom: NOW + day });
    expect(judgeKnownVoucher(held, "VAAAAAAAA2", { now: NOW + 13 * day - 1 })).toMatchObject({ ok: true });
    expect(judgeKnownVoucher(held, "VAAAAAAAA2", { now: NOW + 13 * day })).toEqual({ ok: false, reason: "expired" });
    expect(judge("VEXPIRED22")).toEqual({ ok: false, reason: "expired" });
  });
  it("I4: two accepted, the third is refused with the limit, not ignored", () => {
    expect(judge("VAAAAAAAA2")).toMatchObject({ ok: true });
    expect(judge("VBBBBBBBB2", ["VAAAAAAAA2"])).toMatchObject({ ok: true });
    expect(judge("VCCCCCCCC2", ["VAAAAAAAA2", "VBBBBBBBB2"])).toEqual({ ok: false, reason: "limit" });
    expect(judge("VSHARED222", ["VAAAAAAAA2", "VBBBBBBBB2"])).toMatchObject({ ok: true, supplierCents: 250 }); // another promotion's voucher is not counted
  });
  it("I5 and K2: typed in any case with spaces; used, voided and unknown codes are refused, each with its reason", () => {
    expect(judge(" vaaa aaaa a2 ")).toMatchObject({ ok: true, voucher: { code: "VAAAAAAAA2" } });
    expect(judge("VUSED22222")).toEqual({ ok: false, reason: "used" });
    expect(judge("VUSED22222", [], "o1")).toMatchObject({ ok: true }); // the same order asking again
    expect(judge("VVOIDED222")).toEqual({ ok: false, reason: "voided" });
    expect(judge("VNOSUCH222")).toEqual({ ok: false, reason: "unknown" });
    expect(VOUCHER_MESSAGES.voided).toContain("voided");
  });
  it("a code a till makes offline has the receipt's shape", () => {
    let i = 0;
    expect(newVoucherCode((n) => i++ % n)).toMatch(/^V[2-9A-HJ-NP-Z]{9}$/);
  });
});

