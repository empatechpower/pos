import { describe, expect, it } from "vitest";
import { BAND_ROWS, code128Bitmap, encodeStarRaster, qrBitmap, encodeEscPosRaster, packRows, rasterCommands, type Bitmap, type RasterRenderer } from "../src/index.js";

const solid = (w: number, h: number, fill = 1): Bitmap => ({ width: w, height: h, pixels: new Uint8Array(w * h).fill(fill) });
const fake: RasterRenderer = {
  text: (_t, w) => solid(w, 2),
  cols: (_l, _r, w) => solid(w, 2),
  rule: (_c, w) => solid(w, 1),
};

describe("raster packing", () => {
  it("packs 8 pixels per byte, leftmost pixel in the top bit", () => {
    const b: Bitmap = { width: 10, height: 1, pixels: Uint8Array.from([1, 0, 0, 0, 0, 0, 0, 1, 1, 0]) };
    expect(Array.from(packRows(b, 0, 1))).toEqual([0b10000001, 0b10000000]);
  });
  it("pads a width that is not a multiple of 8", () => {
    expect(packRows(solid(3, 2), 0, 2)).toHaveLength(2);
    expect(Array.from(packRows(solid(3, 1), 0, 1))).toEqual([0b11100000]);
  });
});

describe("GS v 0 commands", () => {
  it("one band: header, width in bytes, height, then the data", () => {
    const c = rasterCommands(solid(16, 3));
    expect(c.slice(0, 8)).toEqual([0x1d, 0x76, 0x30, 0, 2, 0, 3, 0]);
    expect(c).toHaveLength(8 + 2 * 3);
  });
  it("tall images are sent in bands", () => {
    const c = rasterCommands(solid(8, BAND_ROWS + 5));
    expect(c.filter((v, i) => v === 0x1d && c[i + 1] === 0x76 && c[i + 2] === 0x30)).toHaveLength(2);
  });
});

describe("encodeEscPosRaster", () => {
  const doc = { blocks: [
    { t: "text", text: "咖啡 Kopi தமிழ்", align: "center" },
    { t: "cols", left: "Kopi x2", right: "S$4.40" },
    { t: "rule" },
    { t: "qr", data: "https://x.test/o/1" },
    { t: "drawer" },
    { t: "cut" },
  ] as const };

  it("draws text as bitmaps (no text bytes), keeps QR/drawer/cut native", () => {
    const bytes = Array.from(encodeEscPosRaster({ blocks: [...doc.blocks] }, { widthPx: 384, render: fake }));
    expect(bytes.slice(0, 2)).toEqual([0x1b, 0x40]);
    const gsv0 = bytes.filter((v, i) => v === 0x1d && bytes[i + 1] === 0x76 && bytes[i + 2] === 0x30).length;
    expect(gsv0).toBe(3); // text, cols, rule
    expect(bytes.join(",")).toContain([0x1d, 0x28, 0x6b].join(",")); // QR
    expect(bytes.join(",")).toContain([0x1b, 0x70, 0].join(",")); // drawer
    expect(bytes.slice(-4)).toEqual([0x1d, 0x56, 0x42, 3]); // cut
  });
  it("can leave the drawer alone", () => {
    const bytes = Array.from(encodeEscPosRaster({ blocks: [{ t: "drawer" }] }, { widthPx: 384, render: fake, drawer: false }));
    expect(bytes).toEqual([0x1b, 0x40]);
  });
});

describe("Star-compatible picture mode", () => {
  const ESC = 0x1b;
  const has = (hay: number[], needle: number[], from = 0) => { for (let i = from; i <= hay.length - needle.length; i++) if (needle.every((v, k) => hay[i + k] === v)) return i; return -1; };
  const A = [ESC, 0x2a, 0x72, 0x41], B = [ESC, 0x2a, 0x72, 0x42], EOT = [ESC, 0x0c, 0x04];

  it("enters raster mode, sets continuous paper and cut-at-end, sends one command per row of dots, and leaves", () => {
    const out = Array.from(encodeStarRaster({ blocks: [{ t: "text", text: "x" }, { t: "cut" }] }, { widthPx: 16, render: fake }));
    expect(out).toEqual([
      ...A, ESC, 0x2a, 0x72, 0x50, 0x30, 0, ESC, 0x2a, 0x72, 0x45, 0x31, 0x33, 0, // enter; page length 0; end-of-document mode 13
      0x62, 2, 0, 0xff, 0xff, 0x62, 2, 0, 0xff, 0xff, // two rows of 16 black dots
      ...EOT, ...B,
    ]);
  });
  it("leaves out the white end of a row, and cuts each ticket of several", () => {
    const half: RasterRenderer = { ...fake, text: (_t, w) => ({ width: w, height: 1, pixels: Uint8Array.from({ length: w }, (_v, x) => (x < 8 ? 1 : 0)) }) };
    const out = Array.from(encodeStarRaster({ blocks: [{ t: "text", text: "a" }, { t: "cut" }, { t: "text", text: "b" }, { t: "cut" }, { t: "cut" }] }, { widthPx: 32, render: half }));
    expect(has(out, [0x62, 1, 0, 0xff])).toBeGreaterThan(0);
    const first = has(out, EOT);
    expect(has(out, EOT, first + 1)).toBeGreaterThan(first);
    expect(has(out, EOT, has(out, EOT, first + 1) + 1)).toBe(-1); // a cut with nothing printed since the last one does nothing
    expect(out.filter((v, i) => v === ESC && out[i + 1] === 0x2a && out[i + 3] === 0x41)).toHaveLength(1); // raster mode is entered once
  });
  it("opens the drawer and feeds in the raster commands, never in ESC/POS ones", () => {
    const out = Array.from(encodeStarRaster({ blocks: [{ t: "drawer" }, { t: "text", text: "x" }, { t: "feed", n: 2 }, { t: "cut" }] }, { widthPx: 8, render: fake }));
    expect(has(out, [ESC, 0x2a, 0x72, 0x44, 0x31, 0])).toBeGreaterThan(0);
    expect(has(out, [ESC, 0x2a, 0x72, 0x59, 0x35, 0x36, 0])).toBeGreaterThan(0); // 2 lines = 56 dots
    expect(has(out, [0x1d, 0x56])).toBe(-1);
    expect(has(out, [ESC, 0x70])).toBe(-1);
    expect(Array.from(encodeStarRaster({ blocks: [{ t: "drawer" }, { t: "text", text: "x" }] }, { widthPx: 8, render: fake, drawer: false })).join()).not.toContain([0x72, 0x44].join());
  });
  it("draws a barcode: start, the characters, the check character, stop", () => {
    const b = code128Bitmap("PJJ123C", 576)!;
    const row = Array.from(b.pixels.slice(0, 576));
    const runs: number[] = [];
    let i = row.indexOf(1);
    const unit = 3;
    while (i < 576 && row.slice(i).includes(1)) { let j = i; while (j < 576 && row[j] === row[i]) j++; runs.push((j - i) / unit); i = j; }
    const text = runs.join("");
    expect(text.startsWith("211214")).toBe(true); // start, set B
    expect(text.endsWith("2331112")).toBe(true); // stop
    expect(text.length).toBe(6 * 9 + 7); // start + 7 characters + check, then stop
    expect(text.slice(6 * 8, 6 * 9)).toBe("311321"); // the check character for PJJ123C: (104 + 48 + 42*2 + 42*3 + 17*4 + 18*5 + 19*6 + 35*7) mod 103 = 55
    expect(row.indexOf(1)).toBeGreaterThanOrEqual(30); // white space before it
    expect(code128Bitmap("热", 576)).toBeNull();
    expect(code128Bitmap("A".repeat(60), 384)).toBeNull(); // would not fit
  });
  it("draws a QR code from its squares, and prints the text when it has none", () => {
    const q = qrBitmap([[true, false], [false, true]], 100, 6)!;
    expect(q.height).toBe(60);
    expect(q.pixels[4 * 6 * 100 + 44]).toBe(1);
    expect(q.pixels[4 * 6 * 100 + 50]).toBe(0);
    const seen: string[] = [];
    const spy: RasterRenderer = { ...fake, text: (t, w) => { seen.push(t); return solid(w, 1); } };
    encodeStarRaster({ blocks: [{ t: "qr", data: "https://x.test/a" }] }, { widthPx: 64, render: spy });
    expect(seen).toEqual(["https://x.test/a"]);
    const withQr = Array.from(encodeStarRaster({ blocks: [{ t: "qr", data: "z" }] }, { widthPx: 64, render: { ...fake, qr: () => [[true]] } }));
    expect(withQr.filter((v, k) => v === 0x62 && withQr[k + 2] === 0).length).toBeGreaterThanOrEqual(6);
  });
});
