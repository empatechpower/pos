import QRCode from "qrcode";
import type { Bitmap, RasterRenderer, TextStyle } from "@pos/core";

/**
 * Draws ticket text as a picture in the browser, for printers set to print pictures (any script, the same on every printer). The same
 * layout as the server's renderer (apps/server/src/rasterFont.ts): used only when a till prints by itself, through the shop's hub, because
 * the server cannot be reached. The fonts are the device's own, so a character may look slightly different from a ticket the server made.
 */
const FAMILY = "Noto Sans SC, Noto Sans CJK SC, Noto Sans Tamil, PingFang SC, Hiragino Sans GB, Heiti SC, Arial Unicode MS, DejaVu Sans, sans-serif";
const BASE_PX = 22;
const LEADING = 1.25;
type G = CanvasRenderingContext2D;
const canvas = (w: number, h: number): { c: HTMLCanvasElement; g: G } => { const c = document.createElement("canvas"); c.width = w; c.height = h; return { c, g: c.getContext("2d", { willReadFrequently: true })! }; };
const font = (px: number, bold?: boolean) => `${bold ? "bold " : ""}${px}px ${FAMILY}`;

function wrapLine(g: G, text: string, maxW: number): string[] {
  const lines: string[] = [];
  for (const para of text.split("\n")) {
    let cur = "";
    for (const word of para.split(/(?<=\s)/)) {
      if (g.measureText((cur + word).trimEnd()).width <= maxW) { cur += word; continue; }
      if (cur) lines.push(cur.trimEnd());
      cur = "";
      // A word wider than the line (or a run of CJK with no spaces) is broken by character.
      for (const ch of word) { if (g.measureText(cur + ch).width > maxW && cur) { lines.push(cur); cur = ""; } cur += ch; }
    }
    lines.push(cur.trimEnd());
  }
  return lines;
}
function toBitmap(g: G, w: number, h: number): Bitmap {
  const d = g.getImageData(0, 0, w, h).data;
  const pixels = new Uint8Array(w * h);
  for (let i = 0; i < pixels.length; i++) pixels[i] = d[i * 4]! < 140 ? 1 : 0; // dark enough = black
  return { width: w, height: h, pixels };
}
const blank = (w: number, h: number, px: number, bold?: boolean): G => {
  const { g } = canvas(w, h);
  g.fillStyle = "#fff"; g.fillRect(0, 0, w, h);
  g.fillStyle = "#000"; g.font = font(px, bold); g.textBaseline = "alphabetic";
  return g;
};

export const browserRenderer: RasterRenderer = {
  text(text, widthPx, style: TextStyle) {
    const px = BASE_PX * (style.size ?? 1);
    const probe = canvas(widthPx, 10).g; probe.font = font(px, style.bold);
    const lines = wrapLine(probe, text, widthPx);
    const lh = Math.ceil(px * LEADING);
    const h = Math.max(1, lines.length * lh);
    const g = blank(widthPx, h, px, style.bold);
    lines.forEach((ln, i) => {
      const w = g.measureText(ln).width;
      const x = style.align === "center" ? (widthPx - w) / 2 : style.align === "right" ? widthPx - w : 0;
      const y = i * lh + px;
      g.fillText(ln, Math.max(0, x), y);
      if (style.underline) g.fillRect(Math.max(0, x), y + 3, w, 2);
    });
    return toBitmap(g, widthPx, h);
  },
  cols(left, right, widthPx, style) {
    const px = BASE_PX;
    const lh = Math.ceil(px * LEADING);
    const probe = canvas(widthPx, 10).g; probe.font = font(px, style.bold);
    const rw = probe.measureText(right).width;
    // A long name wraps onto more lines; the amount stays on the first line and is never cut.
    const lines = wrapLine(probe, left, Math.max(40, widthPx - rw - 12));
    const h = Math.max(1, lines.length) * lh;
    const g = blank(widthPx, h, px, style.bold);
    lines.forEach((ln, i) => g.fillText(ln, 0, i * lh + px));
    g.fillText(right, widthPx - rw, px);
    return toBitmap(g, widthPx, h);
  },
  qr(data) {
    try {
      const m = QRCode.create(data, { errorCorrectionLevel: "M" }).modules;
      return Array.from({ length: m.size }, (_r, y) => Array.from({ length: m.size }, (_c, x) => !!m.data[y * m.size + x]));
    } catch { return null; }
  },
  rule(ch, widthPx) {
    const h = 8;
    const px = new Uint8Array(widthPx * h);
    for (let x = 0; x < widthPx; x++) {
      if (ch === "=") { px[2 * widthPx + x] = 1; px[5 * widthPx + x] = 1; } else if (x % 10 < 6) px[3 * widthPx + x] = 1;
    }
    return { width: widthPx, height: h, pixels: px };
  },
};
