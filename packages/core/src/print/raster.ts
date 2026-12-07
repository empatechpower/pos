import type { Doc } from "./doc.js";
import { toAscii } from "./text.js";

/**
 * Raster mode (spec C-1): the receipt is drawn as a picture and sent to the printer as a bitmap, so every script
 * (Chinese, Tamil, Malay accents) and the merchant's logo print the same on any ESC/POS printer. The core knows
 * nothing about fonts: whoever calls it supplies a `RasterRenderer`.
 */
export interface Bitmap {
  width: number;
  height: number;
  /** One byte per pixel, 1 = black, 0 = white. Length = width * height. */
  pixels: Uint8Array;
}

export interface TextStyle {
  bold?: boolean;
  size?: 1 | 1.4 | 2 | 3;
  align?: "left" | "center" | "right";
  underline?: boolean;
}

export interface RasterRenderer {
  /** Draw wrapped text across a paper `widthPx` wide. Returns one bitmap exactly that wide. */
  text(text: string, widthPx: number, style: TextStyle): Bitmap;
  /** Draw a left and a right string on one line. */
  cols(left: string, right: string, widthPx: number, style: { bold?: boolean }): Bitmap;
  /** A horizontal rule of a given character, as wide as the paper. */
  rule(ch: "-" | "=", widthPx: number): Bitmap;
  /**
   * The squares of a QR code for `data` (true = dark), for printers that cannot draw one themselves (Star mode). Optional: without it
   * the code's text is printed in its place.
   */
  qr?(data: string): boolean[][] | null;
}

export interface EscPosRasterOptions {
  /** Printable dots across: 384 for 58 mm, 576 for 80 mm (203 dpi). */
  widthPx: number;
  render: RasterRenderer;
  drawer?: boolean;
}

const ESC = 0x1b;
const GS = 0x1d;

/** Rows per GS v 0 command. Some printers choke on very tall images, so tall ones are sent in bands. */
export const BAND_ROWS = 128;

/** Pack a bitmap into ESC/POS raster bytes (8 pixels per byte, most significant bit = leftmost). */
export function packRows(b: Bitmap, y0: number, rows: number): Uint8Array {
  const bytesPerRow = Math.ceil(b.width / 8);
  const out = new Uint8Array(bytesPerRow * rows);
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < b.width; x++) {
      if (b.pixels[(y0 + y) * b.width + x]) out[y * bytesPerRow + (x >> 3)]! |= 0x80 >> (x & 7);
    }
  }
  return out;
}

/** Bytes that print a bitmap: one or more GS v 0 commands. */
export function rasterCommands(b: Bitmap): number[] {
  const out: number[] = [];
  const bytesPerRow = Math.ceil(b.width / 8);
  for (let y = 0; y < b.height; y += BAND_ROWS) {
    const rows = Math.min(BAND_ROWS, b.height - y);
    out.push(GS, 0x76, 0x30, 0, bytesPerRow & 0xff, bytesPerRow >> 8, rows & 0xff, rows >> 8);
    for (const v of packRows(b, y, rows)) out.push(v);
  }
  return out;
}

/** Encode a document with text drawn as bitmaps. QR codes, barcodes, feeds, the drawer and the cutter stay native commands. */
export function encodeEscPosRaster(doc: Doc, opts: EscPosRasterOptions): Uint8Array {
  const out: number[] = [ESC, 0x40];
  const bytes = (...b: number[]) => void out.push(...b);
  const image = (b: Bitmap) => {
    if (b.height > 0 && b.width > 0) for (const v of rasterCommands(b)) out.push(v);
  };
  let center = false;
  const setCenter = (c: boolean) => {
    if (c !== center) {
      bytes(ESC, 0x61, c ? 1 : 0);
      center = c;
    }
  };

  for (const b of doc.blocks) {
    switch (b.t) {
      case "text":
        setCenter(false); // alignment is drawn into the bitmap, which is as wide as the paper
        image(opts.render.text(b.text, opts.widthPx, { bold: b.bold, size: b.size, align: b.align, underline: b.underline }));
        break;
      case "cols":
        setCenter(false);
        image(opts.render.cols(b.left, b.right, opts.widthPx, { bold: b.bold }));
        break;
      case "rule":
        setCenter(false);
        image(opts.render.rule(b.ch ?? "-", opts.widthPx));
        break;
      case "feed":
        bytes(ESC, 0x64, Math.min(255, Math.max(0, b.n)));
        break;
      case "qr": {
        setCenter(true);
        const data = toAscii(b.data);
        const len = data.length + 3;
        bytes(GS, 0x28, 0x6b, 4, 0, 0x31, 0x41, 0x32, 0);
        bytes(GS, 0x28, 0x6b, 3, 0, 0x31, 0x43, Math.min(16, Math.max(1, b.size ?? 6)));
        bytes(GS, 0x28, 0x6b, 3, 0, 0x31, 0x45, 0x31);
        bytes(GS, 0x28, 0x6b, len & 0xff, len >> 8, 0x31, 0x50, 0x30);
        for (const ch of data) out.push(ch.charCodeAt(0));
        bytes(GS, 0x28, 0x6b, 3, 0, 0x31, 0x51, 0x30, 0x0a);
        break;
      }
      case "barcode": {
        setCenter(true);
        const data = "{B" + toAscii(b.data);
        bytes(GS, 0x68, 60, GS, 0x77, 2, GS, 0x48, 2, GS, 0x6b, 0x49, data.length);
        for (const ch of data) out.push(ch.charCodeAt(0));
        bytes(0x0a);
        break;
      }
      case "drawer":
        if (opts.drawer !== false) bytes(ESC, 0x70, 0, 60, 120);
        break;
      case "cut":
        setCenter(false);
        bytes(GS, 0x56, 0x42, 3);
        break;
    }
  }
  return Uint8Array.from(out);
}

// ---- Star-compatible picture mode ----------------------------------------------------------------------------------------------

/**
 * Code 128 (set B) bar widths: for each value 0..106, the widths of its bars and spaces in turn, starting with a bar.
 * 104 = start (set B), 106 = stop. Values 0..94 are the characters from space to "~".
 */
const CODE128 = "212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 221312 231212 112232 122132 122231 113222 123122 123221 223211 221132 221231 213212 223112 312131 311222 321122 321221 312212 322112 322211 212123 212321 232121 111323 131123 131321 112313 132113 132311 211313 231113 231311 112133 112331 132131 113123 113321 133121 313121 211331 231131 213113 213311 213131 311123 311321 331121 312113 312311 332111 314111 221411 431111 111224 111422 121124 121421 141122 141221 112214 112412 122114 122411 142112 142211 241211 221114 413111 241112 134111 111242 121142 121241 114212 124112 124211 411212 421112 421211 212141 214121 412121 111143 111341 131141 114113 114311 411113 411311 113141 114131 311141 411131 211412 211214 211232 2331112".split(" ");

/** A Code 128 barcode as a picture, centred on paper `widthPx` wide. Null when the data has a character it cannot carry, or will not fit. */
export function code128Bitmap(data: string, widthPx: number, heightPx = 60): Bitmap | null {
  if (!data || [...data].some((ch) => ch < " " || ch > "~")) return null;
  const values = [...data].map((ch) => ch.charCodeAt(0) - 32);
  const check = (104 + values.reduce((sum, v, i) => sum + v * (i + 1), 0)) % 103;
  const widths = [104, ...values, check, 106].map((v) => CODE128[v]!).join("");
  const modules = [...widths].reduce((n, w) => n + Number(w), 0);
  // The white space a scanner needs on each side is ten modules.
  const unit = Math.min(3, Math.floor(widthPx / (modules + 20)));
  if (unit < 1) return null;
  const pixels = new Uint8Array(widthPx * heightPx);
  let x = Math.floor((widthPx - modules * unit) / 2);
  [...widths].forEach((w, i) => {
    const run = Number(w) * unit;
    if (i % 2 === 0) for (let y = 0; y < heightPx; y++) pixels.fill(1, y * widthPx + x, y * widthPx + x + run);
    x += run;
  });
  return { width: widthPx, height: heightPx, pixels };
}

/** A QR code's squares as a picture, centred, each square `cell` dots (made smaller if it would not fit), with the white border a scanner needs. */
export function qrBitmap(squares: boolean[][], widthPx: number, cell = 6): Bitmap | null {
  const n = squares.length;
  if (!n) return null;
  const unit = Math.min(cell, Math.floor(widthPx / (n + 8)));
  if (unit < 1) return null;
  const size = (n + 8) * unit;
  const pixels = new Uint8Array(widthPx * size);
  const x0 = Math.floor((widthPx - n * unit) / 2);
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
    if (!squares[r]![c]) continue;
    for (let dy = 0; dy < unit; dy++) pixels.fill(1, ((r + 4) * unit + dy) * widthPx + x0 + c * unit, ((r + 4) * unit + dy) * widthPx + x0 + (c + 1) * unit);
  }
  return { width: widthPx, height: size, pixels };
}

const ascii = (s: string) => [...s].map((ch) => ch.charCodeAt(0));
/** The height of one line of text in dots, for a "feed n lines" in a mode that only counts dots. */
const STAR_LINE_DOTS = 28;

/**
 * Encode a document for a Star-compatible printer, as a picture, in the raster commands of Star's own "STAR Line Mode Command
 * Specifications" (section 3.4, Raster Graphics): enter raster mode, no fixed page length, one `b n1 n2 data` command per row of dots,
 * and "end of document" (ESC FF EOT) where the ticket is cut. The whole ticket is a picture, so QR codes and barcodes are drawn too.
 */
export function encodeStarRaster(doc: Doc, opts: EscPosRasterOptions): Uint8Array {
  const out: number[] = [];
  const cmd = (letters: string, n?: number) => void out.push(ESC, 0x2a, 0x72, ...ascii(letters), ...(n === undefined ? [] : [...ascii(String(n)), 0]));
  const bytesPerRow = Math.ceil(opts.widthPx / 8);
  let rows = 0;
  let open = false;
  const start = () => {
    if (open) return;
    cmd("A"); // enter raster mode (this also resets its settings)
    cmd("P", 0); // continuous paper: no page length
    cmd("E", 13); // at "end of document": feed to the cutter, then a partial cut
    open = true;
  };
  const image = (b: Bitmap | null) => {
    if (!b || b.height < 1 || b.width < 1) return;
    start();
    const packed = packRows(b, 0, b.height);
    const per = Math.ceil(b.width / 8);
    for (let y = 0; y < b.height; y++) {
      // White at the end of a row need not be sent: the printer leaves the rest of the row white.
      let end = Math.min(per, bytesPerRow);
      while (end > 1 && packed[y * per + end - 1] === 0) end--;
      out.push(0x62, end & 0xff, end >> 8);
      for (let i = 0; i < end; i++) out.push(packed[y * per + i]!);
    }
    rows += b.height;
  };
  const feed = (dots: number) => { if (dots > 0) { start(); cmd("Y", dots); rows += dots; } };
  const text = (t: string) => image(opts.render.text(t, opts.widthPx, { align: "center" }));

  for (const b of doc.blocks) {
    switch (b.t) {
      case "text": image(opts.render.text(b.text, opts.widthPx, { bold: b.bold, size: b.size, align: b.align, underline: b.underline })); break;
      case "cols": image(opts.render.cols(b.left, b.right, opts.widthPx, { bold: b.bold })); break;
      case "rule": image(opts.render.rule(b.ch ?? "-", opts.widthPx)); break;
      case "feed": feed(Math.min(255, Math.max(0, b.n)) * STAR_LINE_DOTS); break;
      case "qr": {
        const squares = opts.render.qr?.(b.data) ?? null;
        const pic = squares ? qrBitmap(squares, opts.widthPx, b.size ?? 6) : null;
        if (pic) image(pic); else text(b.data);
        break;
      }
      case "barcode": {
        const pic = code128Bitmap(toAscii(b.data), opts.widthPx);
        if (pic) { image(pic); feed(8); } else text(b.data);
        break;
      }
      case "drawer":
        if (opts.drawer !== false) { start(); cmd("D", 1); }
        break;
      case "cut":
        if (rows > 0) { out.push(ESC, 0x0c, 0x04); rows = 0; } // end of document: feed and cut, as set above
        break;
    }
  }
  if (open) cmd("B"); // leave raster mode (anything not yet cut is printed and cut as it leaves)
  return Uint8Array.from(out);
}
