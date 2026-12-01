import { describe, expect, it } from "vitest";
import { keepValidSplits, optionLines, partsLabel, partsMap, pickSplit, resolveOptions, splitShares, validateOptions, type ChosenOptionInput, type OptionGroup } from "../src/index.js";

// A pizza the way Revel builds it with modifiers: toppings can go on the whole pizza or on a half.
const toppings = (parts: number, fullPrice = false): OptionGroup => ({
  id: "top", name: "Toppings", kind: "multi", required: false, split: { parts, ...(fullPrice ? { fullPrice } : {}) },
  choices: [{ id: "pep", name: "Pepperoni", priceCents: 50 }, { id: "mush", name: "Mushroom", priceCents: 50 }, { id: "ham", name: "Ham", priceCents: 125 }, { id: "olive", name: "Olives", priceCents: 100, soldOut: true }],
});
// A cake cut into slices, each slice one flavour (the price is the flavour's price for a whole cake over the plain one).
const flavours = (parts: number, required = true): OptionGroup => ({
  id: "flav", name: "Flavour", kind: "single", required, split: { parts },
  choices: [{ id: "choc", name: "Chocolate", priceCents: 4000 }, { id: "van", name: "Vanilla", priceCents: 3600 }, { id: "straw", name: "Strawberry", priceCents: 4800 }, { id: "pan", name: "Pandan", priceCents: 4000 }],
});
const size: OptionGroup = { id: "size", name: "Size", kind: "single", required: true, variant: true, choices: [{ id: "s", name: "6 inch", priceCents: 0, splitParts: 4, default: true }, { id: "l", name: "10 inch", priceCents: 2000, splitParts: 8 }, { id: "m", name: "8 inch", priceCents: 1000 }] };
const sel = (groupId: string, choiceId: string, parts?: number[]) => ({ groupId, choiceId, ...(parts ? { parts } : {}) });
const ok = (g: OptionGroup[], input: Parameters<typeof resolveOptions>[1]) => { const r = resolveOptions(g, input); if (!r.ok) throw new Error(`${r.error} in ${r.groupId}`); return r; };

describe("split modifiers: halves, as Revel does them", () => {
  it("a topping on half the pizza costs half its price (Revel's own example: $0.50 becomes $0.25)", () => {
    const r = ok([toppings(2)], [sel("top", "pep", [1])]);
    expect(r.extraCents).toBe(25);
    expect(r.options[0]).toMatchObject({ name: "Pepperoni", priceCents: 25, parts: [1], ofParts: 2 });
    expect(optionLines(r.options)).toEqual(["Pepperoni (1st half)"]);
  });
  it("with the shop's 'charge full price' on, the same half rings at the full price", () => {
    expect(ok([toppings(2, true)], [sel("top", "pep", [2])]).extraCents).toBe(50);
  });
  it("different toppings on each half and one on the whole pizza, on one line", () => {
    const r = ok([toppings(2)], [sel("top", "pep", [1]), sel("top", "mush", [2]), sel("top", "ham")]);
    expect(optionLines(r.options)).toEqual(["Pepperoni (1st half)", "Mushroom (2nd half)", "Ham"]);
    expect(r.extraCents).toBe(25 + 25 + 125);
  });
  it("a topping put on both halves is simply on the whole pizza", () => {
    const r = ok([toppings(2)], [sel("top", "pep", [1, 2])]);
    expect(r.options[0]).toEqual({ group: "Toppings", name: "Pepperoni", qty: 1, priceCents: 50 });
    expect(r.key).toBe(ok([toppings(2)], [sel("top", "pep")]).key);
  });
});

describe("split modifiers: more than halves", () => {
  it("a cake of 8 slices: 3 chocolate, 5 strawberry, each charged its share", () => {
    const r = ok([flavours(8)], [sel("flav", "choc", [1, 2, 3]), sel("flav", "straw", [4, 5, 6, 7, 8])]);
    expect(r.options.map((o) => [o.name, o.priceCents, o.parts])).toEqual([["Chocolate", 1500, [1, 2, 3]], ["Strawberry", 3000, [4, 5, 6, 7, 8]]]);
    expect(r.extraCents).toBe(4500);
    expect(optionLines(r.options)).toEqual(["Chocolate (1-3 of 8)", "Strawberry (4-8 of 8)"]);
  });
  it("eight slices, four flavours, in any pattern", () => {
    const r = ok([flavours(8)], [sel("flav", "choc", [1, 5]), sel("flav", "van", [2, 6]), sel("flav", "straw", [3, 7]), sel("flav", "pan", [4, 8])]);
    expect(r.extraCents).toBe(1000 + 900 + 1200 + 1000);
    expect(optionLines(r.options)).toEqual(["Chocolate (1, 5 of 8)", "Vanilla (2, 6 of 8)", "Strawberry (3, 7 of 8)", "Pandan (4, 8 of 8)"]);
  });
  it("the same flavour named twice with different slices is one flavour on all of them", () => {
    const a = ok([flavours(8)], [sel("flav", "choc", [1, 2]), sel("flav", "van", [3, 4, 5, 6, 7]), sel("flav", "choc", [8])]);
    expect(a.options.find((o) => o.name === "Chocolate")).toMatchObject({ parts: [1, 2, 8], priceCents: 1500 });
  });
  it("shares that do not divide into cents are rounded together, so they add up", () => {
    // Three toppings of $1.00 on a third each of a pizza cut in 3: 33.33c each, 100c in all.
    expect(splitShares([{ priceCents: 100, parts: 1, ofParts: 3 }, { priceCents: 100, parts: 1, ofParts: 3 }, { priceCents: 100, parts: 1, ofParts: 3 }])).toEqual([34, 33, 33]);
    // $1.25 ham on 3 of 8 slices is 46.875c; alone it rounds to 47.
    expect(splitShares([{ priceCents: 125, parts: 3, ofParts: 8 }])).toEqual([47]);
    expect(splitShares([{ priceCents: 4000, parts: 3, ofParts: 8 }, { priceCents: 4800, parts: 5, ofParts: 8 }])).toEqual([1500, 3000]);
    expect(splitShares([])).toEqual([]);
  });
  it("the size decides how many slices: a 6 inch cake in 4, a 10 inch in 8, an 8 inch in the group's own number", () => {
    const g = [size, flavours(6)];
    expect(ok(g, [sel("size", "s"), sel("flav", "choc", [1, 2]), sel("flav", "van", [3, 4])]).extraCents).toBe(2000 + 1800);
    expect(resolveOptions(g, [sel("size", "s"), sel("flav", "choc", [1, 2]), sel("flav", "van", [5])])).toMatchObject({ ok: false, error: "bad_split" });
    expect(ok(g, [sel("size", "l"), sel("flav", "choc", [1, 2, 3, 4]), sel("flav", "van", [5, 6, 7, 8])]).extraCents).toBe(2000 + 2000 + 1800);
    expect(ok(g, [sel("size", "m"), sel("flav", "choc", [1, 2, 3]), sel("flav", "van", [4, 5, 6])]).extraCents).toBe(1000 + 2000 + 1800);
  });
});

describe("split modifiers: what is refused", () => {
  it("a required flavour group needs every slice given one, and no slice given two", () => {
    expect(resolveOptions([flavours(8)], [sel("flav", "choc", [1, 2, 3])])).toMatchObject({ ok: false, error: "missing_required" });
    expect(resolveOptions([flavours(8)], [sel("flav", "choc", [1, 2, 3, 4]), sel("flav", "van", [4, 5, 6, 7, 8])])).toMatchObject({ ok: false, error: "bad_split" });
    expect(resolveOptions([flavours(8)], [sel("flav", "choc"), sel("flav", "van", [1])])).toMatchObject({ ok: false, error: "bad_split" });
    expect(ok([flavours(8, false)], [sel("flav", "choc", [1, 2, 3])]).extraCents).toBe(1500); // not required: part of the cake may stay plain
    expect(ok([flavours(8)], [sel("flav", "choc")]).extraCents).toBe(4000); // one flavour for the whole cake still works
  });
  it("a part that does not exist, a part named twice, parts on a group that does not split, or a sold-out choice", () => {
    expect(resolveOptions([toppings(2)], [sel("top", "pep", [3])])).toMatchObject({ ok: false, error: "bad_split" });
    expect(resolveOptions([toppings(2)], [sel("top", "pep", [1, 1])])).toMatchObject({ ok: false, error: "bad_split" });
    expect(resolveOptions([toppings(2)], [sel("top", "pep", [])])).toMatchObject({ ok: false, error: "bad_split" });
    expect(resolveOptions([{ ...toppings(2), split: undefined }], [sel("top", "pep", [1])])).toMatchObject({ ok: false, error: "bad_split" });
    expect(resolveOptions([toppings(2)], [sel("top", "olive", [1])])).toMatchObject({ ok: false, error: "option_sold_out" });
    expect(resolveOptions([toppings(2)], [sel("top", "pep", [1]), sel("top", "pep", [1])])).toMatchObject({ ok: false, error: "bad_split" });
  });
  it("toppings may share a slice, and the group's maximum still counts each topping once", () => {
    expect(ok([toppings(8)], [sel("top", "pep", [1, 2]), sel("top", "mush", [2, 3])]).extraCents).toBe(13 + 12);
    expect(resolveOptions([{ ...toppings(8), max: 1 }], [sel("top", "pep", [1]), sel("top", "mush", [2])])).toMatchObject({ ok: false, error: "too_many_options" });
  });
  it("the first free toppings stay free on a part as on the whole", () => {
    const r = ok([{ ...toppings(2), free: 1 }], [sel("top", "ham", [1]), sel("top", "pep")]);
    expect(r.extraCents).toBe(50);
    expect(r.options.find((o) => o.name === "Ham")).toMatchObject({ freeQty: 1 });
  });
});

describe("split modifiers: setting one up", () => {
  it("names the parts in words", () => {
    expect(partsLabel([2], 2)).toBe("2nd half");
    expect(partsLabel([1, 2, 3, 5, 7, 8], 8)).toBe("1-3, 5, 7-8 of 8");
    expect(partsLabel([4], 4)).toBe("4 of 4");
  });
  it("checks the setup: 2 to 16 parts, not on a quantity or variant group, one number of parts per item, sizes only set their own", () => {
    expect(validateOptions("p", [toppings(8), flavours(8)])).toEqual([]);
    expect(validateOptions("p", [size, flavours(6)])).toEqual([]);
    expect(validateOptions("p", [toppings(1)]).join(" ")).toMatch(/2 to 16 parts/);
    expect(validateOptions("p", [toppings(17)]).join(" ")).toMatch(/2 to 16 parts/);
    expect(validateOptions("p", [{ ...toppings(4), kind: "qty" }]).join(" ")).toMatch(/can be split/);
    expect(validateOptions("p", [toppings(4), flavours(8)]).join(" ")).toMatch(/same number of parts/);
    expect(validateOptions("p", [{ ...toppings(4), choices: [{ id: "a", name: "A", priceCents: 0, splitParts: 4 }] }]).join(" ")).toMatch(/only a size/);
  });
});

describe("split modifiers: tapping on the screen", () => {
  const cake = [flavours(8)];
  const g = cake[0]!;
  it("flavours: picked slices take the flavour, and the flavour that had them gives them up", () => {
    let s: ChosenOptionInput[] = pickSplit(cake, [], g, "choc", []); // the whole cake chocolate
    expect(s).toEqual([{ groupId: "flav", choiceId: "choc" }]);
    s = pickSplit(cake, s, g, "straw", [6, 7, 8]);
    expect(s).toEqual([{ groupId: "flav", choiceId: "choc", parts: [1, 2, 3, 4, 5] }, { groupId: "flav", choiceId: "straw", parts: [6, 7, 8] }]);
    s = pickSplit(cake, s, g, "van", [5, 6]);
    expect(ok(cake, s).options.map((o) => [o.name, o.parts])).toEqual([["Chocolate", [1, 2, 3, 4]], ["Vanilla", [5, 6]], ["Strawberry", [7, 8]]]);
    s = pickSplit(cake, s, g, "van", [1, 2, 3, 4, 7, 8]); // vanilla takes the rest: it is the whole cake again
    expect(s).toEqual([{ groupId: "flav", choiceId: "van" }]);
    expect([...partsMap(cake, s, g).entries()].every(([, ids]) => ids.join() === "van")).toBe(true);
  });
  it("toppings: on the picked slices, off again when already on all of them, and the whole pizza toggles", () => {
    const pizza = [toppings(8)]; const t = pizza[0]!;
    let s = pickSplit(pizza, [], t, "pep", [1, 2]);
    s = pickSplit(pizza, s, t, "mush", [2, 3]);
    s = pickSplit(pizza, s, t, "pep", [3]);
    expect(s).toEqual([{ groupId: "top", choiceId: "pep", parts: [1, 2, 3] }, { groupId: "top", choiceId: "mush", parts: [2, 3] }]);
    expect(partsMap(pizza, s, t).get(2)).toEqual(["pep", "mush"]);
    s = pickSplit(pizza, s, t, "pep", [1, 2, 3]);
    expect(s).toEqual([{ groupId: "top", choiceId: "mush", parts: [2, 3] }]);
    s = pickSplit(pizza, s, t, "ham", []);
    expect(s[1]).toEqual({ groupId: "top", choiceId: "ham" });
    expect(pickSplit(pizza, s, t, "ham", [])).toEqual([{ groupId: "top", choiceId: "mush", parts: [2, 3] }]);
    expect(pickSplit(pizza, s, t, "mush", [4]).map((x) => x.choiceId)).toEqual(["mush", "ham"]); // keeps its place
  });
  it("changing to a size cut differently drops what was placed on slices, and keeps the rest", () => {
    const gs = [size, flavours(6), { id: "msg", name: "Message", kind: "multi", required: false, choices: [{ id: "hb", name: "Happy Birthday", priceCents: 0 }] } as OptionGroup];
    const before: ChosenOptionInput[] = [sel("size", "s"), sel("flav", "choc", [1, 2]), sel("flav", "van", [3, 4]), sel("msg", "hb")];
    const after = [sel("size", "l"), ...before.slice(1)];
    expect(keepValidSplits(gs, before, after)).toEqual([sel("size", "l"), sel("msg", "hb")]);
    expect(keepValidSplits(gs, before, before)).toEqual(before);
  });
});
