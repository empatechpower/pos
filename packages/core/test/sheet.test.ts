import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { isKgUnit, findPriceColumns, mapItemColumns, parseCsv, parseXlsx, pricesLookLikeCents, rowsToItems } from "../src/index.js";

/** A small real .xlsx, built here: a zip of the workbook's XML files, packed the way Excel packs them. */
function xlsx(sheet: string, shared: string[] = []): Uint8Array {
  const files: Array<[string, Buffer]> = [
    ["[Content_Types].xml", Buffer.from("<Types/>")],
    ["xl/sharedStrings.xml", Buffer.from(`<sst>${shared.map((s) => `<si><t>${s}</t></si>`).join("")}</sst>`)],
    ["xl/worksheets/sheet1.xml", Buffer.from(`<worksheet><sheetData>${sheet}</sheetData></worksheet>`)],
  ];
  const locals: Buffer[] = []; const central: Buffer[] = []; let offset = 0;
  for (const [name, data] of files) {
    const packed = deflateRawSync(data);
    const n = Buffer.from(name);
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(8, 8); local.writeUInt32LE(packed.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(n.length, 26);
    const dir = Buffer.alloc(46); dir.writeUInt32LE(0x02014b50, 0); dir.writeUInt16LE(20, 6); dir.writeUInt16LE(8, 10); dir.writeUInt32LE(packed.length, 20); dir.writeUInt32LE(data.length, 24); dir.writeUInt16LE(n.length, 28); dir.writeUInt32LE(offset, 42);
    locals.push(local, n, packed); central.push(dir, n);
    offset += 30 + n.length + packed.length;
  }
  const dirBytes = Buffer.concat(central);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(dirBytes.length, 12); end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, dirBytes, end]));
}

describe("reading a merchant's item list", () => {
  it("reads CSV as Excel writes it: quotes, commas and line breaks inside a cell, a byte-order mark, blank lines, semicolons", () => {
    expect(parseCsv('﻿Name,Price\r\n"Milk, full cream",3.20\r\n\r\n"He said ""hi""",1\n"two\nlines",2\n')).toEqual([["Name", "Price"], ["Milk, full cream", "3.20"], ['He said "hi"', "1"], ["two\nlines", "2"]]);
    expect(parseCsv("Name;Price\nRice 5kg;12,50")).toEqual([["Name", "Price"], ["Rice 5kg", "12,50"]]);
  });

  it("reads the first sheet of an Excel workbook: shared text, plain numbers, text typed in the cell, gaps and escapes", async () => {
    const rows = await parseXlsx(xlsx(
      '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="D1" t="s"><v>2</v></c></row>' +
      '<row r="2"><c r="A2" t="s"><v>3</v></c><c r="B2"><v>12.5</v></c><c r="D2" t="inlineStr"><is><t>8888001</t></is></c></row>' +
      '<row r="3"></row><row r="4"><c r="A4" t="s"><v>4</v></c><c r="B4"><v>3</v></c></row>',
      ["Name", "Price", "Barcode", "Rice 5kg", "Tom &amp; Jerry&apos;s"]));
    expect(rows).toEqual([["Name", "Price", "", "Barcode"], ["Rice 5kg", "12.5", "", "8888001"], ["Tom & Jerry's", "3"]]);
    await expect(parseXlsx(new Uint8Array([1, 2, 3, 4]))).rejects.toThrow("not a zip file");
  });

  it("finds the columns in the exports merchants have: Loyverse, Square and a sheet made by hand", () => {
    // Loyverse
    expect(mapItemColumns(["Handle", "SKU", "Name", "Category", "Sold by weight", "Cost", "Barcode", "Track stock", "Price [HM Mart]", "In stock [HM Mart]", "Low stock [HM Mart]"]))
      .toEqual({ name: 2, category: 3, low: 10, stock: 9, cost: 5, price: 8, barcode: 6, sku: 1 });
    // Square (the Bailey & Patch export)
    expect(mapItemColumns(["token", "reporting_category", "categories", "name", "internal_name", "variation_name", "variation_price", "variation_sku"]))
      .toEqual({ name: 3, variant: 5, category: 1, price: 6, sku: 7 }); // (its two category columns say the same; the first is taken)
    // By hand, with both a plain Price and a second outlet's price: the plain one is the price
    expect(mapItemColumns(["Item Name", "Price [Outlet 2]", "Price", "Qty", "Reorder level"])).toEqual({ name: 0, low: 4, stock: 3, price: 2 });
  });

  it("turns rows into items, in dollars or in cents, and says what is wrong with a row in plain words", () => {
    const table = [["Name", "Category", "Price", "Cost", "Barcode", "In stock", "Low stock"],
      ["Jasmine Rice 5kg", "Rice", "12.50", "9.80", "8888001000017", "24", "6"],
      ["Coriander Seed", "", "S$1.50", "", "", "", ""],
      ["No price", "Rice", "abc", "", "", "", ""],
      ["Bad code", "Rice", "2", "", "a b!", "", ""],
      ["", "Rice", "2", "", "", "", ""],
      ["Half a tin", "Tins", "2", "", "", "1.5", ""]];
    const { items, problems } = rowsToItems(table, mapItemColumns(table[0]!), { cents: false });
    expect(items).toEqual([
      { row: 2, name: "Jasmine Rice 5kg", category: "Rice", priceCents: 1250, costCents: 980, barcode: "8888001000017", stockQty: 24, lowLevel: 6 },
      // No category given: left blank here, so an item already on the menu keeps its own and a new one goes under Other.
      { row: 3, name: "Coriander Seed", category: "", priceCents: 150 },
    ]);
    expect(problems).toEqual([
      { row: 4, text: 'No price: the price "abc" is not a number.' },
      { row: 5, text: 'Bad code: the barcode "ab!" must be 3 to 40 letters, digits, dots or dashes.' },
      { row: 6, text: "No name." },
      { row: 7, text: 'Half a tin: the stock "1.5" must be a whole number of zero or more.' },
    ]);
    // Square writes cents, and a variation becomes its own item.
    const sq = [["name", "categories", "variation_name", "variation_price", "variation_sku"], ["Asahi Beer", "Beer", "Half Pint", "1000", "0"], ["Asahi Beer", "Beer", "Full Pint", "1300", "0"], ["Kaya Toast", "Toast", "Default", "280", "KT01"]];
    expect(pricesLookLikeCents(sq, 3)).toBe(true);
    expect(pricesLookLikeCents(table, 2)).toBe(false);
    // Two rows of one name, each with its own variation, are one item with two sizes; "Default" is no variation at all.
    expect(rowsToItems(sq, mapItemColumns(sq[0]!), { cents: true }).items).toEqual([
      { row: 2, name: "Asahi Beer", category: "Beer", priceCents: 1000, sizes: [{ name: "Half Pint", priceCents: 1000 }, { name: "Full Pint", priceCents: 1300 }] },
      { row: 4, name: "Kaya Toast", category: "Toast", priceCents: 280, barcode: "KT01" },
    ]);
    expect(rowsToItems([["Thing", "Cost"]], mapItemColumns(["Thing", "Cost"]), { cents: false }).problems[0]!.text).toMatch(/No column for the item's name/);
  });

  it("a restaurant's menu: one name in any language, the description, sizes as one item, and a price for each price list", () => {
    const header = ["Name", "Chinese name", "Description", "Category", "Size", "Price", "Price [Take away]", "Grab price", "Barcode"];
    // One name per item: a separate "Chinese name" column is not read.
    expect(mapItemColumns(header)).toEqual({ name: 0, description: 2, category: 3, variant: 4, price: 5, barcode: 8 });
    expect(findPriceColumns(header)).toEqual([{ col: 6, label: "Take away" }, { col: 7, label: "Grab" }]);
    expect(findPriceColumns(["Price", "Selling Price", "Cost price", "Price [HM Mart]"])).toEqual([{ col: 3, label: "HM Mart" }]);
    const table = [header,
      ["Thai Wanton Mee 泰式云吞面", "泰式云吞面", "The original, dry", "Signature Dishes", "", "7.50", "7.80", "8.60", ""],
      ["Fried Wanton", "炸云吞", "", "Fave Side Dishes", "7 pcs", "6.00", "6.30", "", "FW7"],
      ["Fried Wanton", "", "Crispy", "Fave Side Dishes", "10 pcs", "7.90", "8.20", "", "FW10"],
      ["Thai Pig Trotter", "泰式猪脚", "", "Fave Side Dishes", "S", "8.00", "", "", ""],
      ["Thai Pig Trotter", "", "", "Fave Side Dishes", "B", "14.00", "", "", ""],
      ["Chicken Cutlet", "鸡扒", "", "Fave Side Dishes", "Large", "7.50", "", "", ""],
      ["Twice", "", "", "X", "S", "1", "", "", ""], ["Twice", "", "", "X", "s", "2", "", "", ""],
      ["Bad", "", "", "X", "", "1", "abc", "", ""]];
    const { items, problems, notes } = rowsToItems(table, mapItemColumns(header), { cents: false, priceColumns: findPriceColumns(header) });
    expect(items).toEqual([
      { row: 2, name: "Thai Wanton Mee 泰式云吞面", description: "The original, dry", category: "Signature Dishes", priceCents: 750, prices: { "Take away": 780, Grab: 860 } },
      { row: 3, name: "Fried Wanton", description: "Crispy", category: "Fave Side Dishes", priceCents: 600, prices: { "Take away": 630 }, sizes: [{ name: "7 pcs", priceCents: 600, barcode: "FW7" }, { name: "10 pcs", priceCents: 790, barcode: "FW10" }] },
      { row: 5, name: "Thai Pig Trotter", category: "Fave Side Dishes", priceCents: 800, sizes: [{ name: "S", priceCents: 800 }, { name: "B", priceCents: 1400 }] },
      // One row with a variation and no sibling is a plain item named with it.
      { row: 7, name: "Chicken Cutlet (Large)", category: "Fave Side Dishes", priceCents: 750 },
      // The same variation twice is not two sizes: each row stays its own item (and the server will say they clash).
      { row: 8, name: "Twice (S)", category: "X", priceCents: 100 }, { row: 9, name: "Twice (s)", category: "X", priceCents: 200 },
    ]);
    expect(problems).toEqual([{ row: 10, text: 'Bad: the Take away price "abc" is not a number.' }]);
    expect(notes).toEqual([]);
    // Sizes a different amount apart in another price list: said, and the main list's steps are kept.
    const un = [["Name", "Size", "Price", "Price [Grab]"], ["Soup", "S", "5", "6"], ["Soup", "L", "7", "9"]];
    const u = rowsToItems(un, mapItemColumns(un[0]!), { cents: false, priceColumns: findPriceColumns(un[0]!) });
    expect(u.items[0]!.prices).toEqual({ Grab: 600 });
    expect(u.notes.map((n) => n.text)).toEqual(["Soup: in Grab, the sizes are not the same amount apart as in the main price list. A size adds the same amount in every price list, so Grab follows the main list's steps from 6.00."]);
    // Stock figures on an item with sizes are said to be skipped, not silently dropped.
    const st = [["Name", "Size", "Price", "In stock", "Cost"], ["Tea", "Hot", "2", "5", "0.50"], ["Tea", "Iced", "2.50", "", "0.70"]];
    expect(rowsToItems(st, mapItemColumns(st[0]!), { cents: false }).notes.map((n) => n.text)).toEqual(["Tea: it has sizes, so its stock figures were not imported. Set its stock up on the Stock screen.", "Tea: its sizes have different costs; the cost of Hot was kept for the item."]);
  });
});

describe("a spreadsheet's stock figures for items sold by weight", () => {
  it("are read in kg with up to 3 decimals and kept in grams; other units stay whole numbers", () => {
    const table = [["Name", "Price", "Unit", "In stock", "Low stock"], ["Banana", "3.20", "kg", "40.5", "5"], ["Rice", "12.50", "bag", "24", "6"], ["Fish", "18", "per kg", "1.2345", ""], ["Egg", "0.40", "pcs", "1.5", ""]];
    const { items, problems } = rowsToItems(table, mapItemColumns(table[0]!), { cents: false });
    expect(items).toEqual([
      { row: 2, name: "Banana", category: "", priceCents: 320, unit: "kg", stockQty: 40_500, lowLevel: 5_000 },
      { row: 3, name: "Rice", category: "", priceCents: 1250, unit: "bag", stockQty: 24, lowLevel: 6 },
    ]);
    expect(problems).toEqual([
      { row: 4, text: 'Fish: the stock "1.2345" must be a weight in kg of zero or more, with up to 3 decimals.' },
      { row: 5, text: 'Egg: the stock "1.5" must be a whole number of zero or more.' },
    ]);
    expect([isKgUnit("KG"), isKgUnit("/kg"), isKgUnit("g"), isKgUnit(undefined)]).toEqual([true, true, false, false]);
  });
});
