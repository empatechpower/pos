/**
 * The page shell (index.html) is one file for every merchant. A browser then asks the server for the shop's name and logo, but a
 * link preview (WhatsApp, Telegram, Facebook, iMessage) reads only the file itself and runs nothing. So the server writes the
 * shop's own name, logo and colour into the file before sending it. Found 18 Dec 2026: a Tianwang link pasted into WhatsApp
 * showed "Bailey & Patch".
 */

export interface ShopPageLook {
  name: string;
  /** Absolute address of the shop's square logo (the preview picture), or null when the shop has no logo. */
  imageUrl: string | null;
  /** The shop's square logo for the tab and the iPhone home screen, at the shop's own address; null without a logo. */
  iconUrl: string | null;
  appleIconUrl: string | null;
  /** The line under the name in a preview. */
  description: string;
  themeColor: string | null;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** The page shell with the shop's own title, preview tags, icons and colour. Anything already there for these is replaced. */
export function shopPageHtml(template: string, look: ShopPageLook): string {
  const name = esc(look.name.slice(0, 80));
  const desc = esc(look.description.slice(0, 200));
  let html = template
    .replace(/<title>[\s\S]*?<\/title>/i, `<title>${name}</title>`)
    .replace(/\s*<meta property="og:[^"]*"[^>]*>/gi, "")
    .replace(/\s*<meta name="twitter:[^"]*"[^>]*>/gi, "")
    .replace(/\s*<meta name="description"[^>]*>/gi, "");
  if (look.iconUrl) html = html.replace(/\s*<link rel="icon"[^>]*>/gi, "").replace(/\s*<link rel="apple-touch-icon"[^>]*>/gi, "");
  if (look.themeColor && /^#[0-9a-f]{6}$/i.test(look.themeColor)) html = html.replace(/<meta name="theme-color" content="[^"]*"\s*\/?>/i, `<meta name="theme-color" content="${look.themeColor}" />`);
  const tags = [
    `<meta name="description" content="${desc}" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:site_name" content="${name}" />`,
    `<meta property="og:title" content="${name}" />`,
    `<meta property="og:description" content="${desc}" />`,
    ...(look.imageUrl ? [`<meta property="og:image" content="${esc(look.imageUrl)}" />`, `<meta property="og:image:width" content="512" />`, `<meta property="og:image:height" content="512" />`, `<meta name="twitter:card" content="summary" />`] : []),
    ...(look.iconUrl ? [`<link rel="icon" type="image/png" href="${esc(look.iconUrl)}" />`] : []),
    ...(look.appleIconUrl ? [`<link rel="apple-touch-icon" href="${esc(look.appleIconUrl)}" />`] : []),
  ];
  return html.replace(/<\/title>/i, `</title>\n    ${tags.join("\n    ")}`);
}
