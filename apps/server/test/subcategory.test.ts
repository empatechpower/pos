import { describe, expect, it } from "vitest";
import { bySubcategory, mapItemColumns, rowsToItems } from "@pos/core";

describe("subcategories (Category -> Subcategory -> Item)", () => {
  it("lists a category's own items first, then each subcategory together, with a heading on its first item", () => {
    const items = [
      { id: "a", subcategory: "Hot" }, { id: "b" }, { id: "c", subcategory: "Iced" }, { id: "d", subcategory: "Hot" }, { id: "e" },
    ];
    expect(bySubcategory(items).map((x) => `${x.item.id}${x.head ? `[${x.head}]` : ""}`)).toEqual(["b", "e", "a[Hot]", "d", "c[Iced]"]);
  });
  it("leaves a category with no subcategories exactly as it was", () => {
    const items = [{ id: "a" }, { id: "b" }];
    expect(bySubcategory(items)).toEqual([{ item: items[0] }, { item: items[1] }]);
  });
  it("reads a Subcategory column from an import file without taking it for the category", () => {
    const cols = mapItemColumns(["Name", "Category", "Subcategory", "Price"]);
    expect(cols.category).toBe(1);
    expect(cols.subcategory).toBe(2);
    const { items } = rowsToItems([["Name", "Category", "Subcategory", "Price"], ["Latte", "Drinks", "Hot", "4.50"], ["Cake", "Bakes", "", "6"]], cols, { cents: false });
    expect(items.map((i) => [i.name, i.category, i.subcategory])).toEqual([["Latte", "Drinks", "Hot"], ["Cake", "Bakes", undefined]]);
  });
});
