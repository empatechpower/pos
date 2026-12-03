import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { VitePWA } from "vite-plugin-pwa";

import { readFileSync } from "node:fs";
import { ADDRESS_CURRENCIES, APP_PAGES } from "../../packages/core/src/address";

// Which page loads the offline copy of the app with no network: the app's own pages, old-style (/pos) or under a shop's address
// (/sgd/soi19/mber/pos), and a shop's address itself. Nothing else: on rezein.com the company website's pages ("/", /privacy-policy/)
// must come from the server even on a browser that has opened a shop before.
const APP_NAV = [
  new RegExp(`^/(${APP_PAGES.filter((p) => !["api", "assets", "icons", "about"].includes(p)).join("|")})(/|$)`),
  new RegExp(`^/(${ADDRESS_CURRENCIES.join("|")})/[a-z0-9][a-z0-9-]{1,39}(/|$)`, "i"),
];

const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as { version: string };

// This build's name. Printed on the sign-in screen and in Settings > About, so support can ask which version a till is running; also
// published as /version.json, which a running copy of the app reads to find out whether it is behind (src/pwaUpdate.ts).
const BUILD = `${pkg.version} · ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC`;

export default defineConfig({
  define: { __APP_VERSION__: JSON.stringify(BUILD) },
  plugins: [
    // Not in the offline cache (only js, css, html, svg, png, woff2 are), so reading it always asks the server.
    { name: "rezein-version-file", generateBundle() { this.emitFile({ type: "asset", fileName: "version.json", source: JSON.stringify({ version: BUILD }) }); } },
    react(),
    // Precaches the app shell so the POS opens with no network at all.
    VitePWA({
      // A new version waits until the page asks for it (see src/pwaUpdate.ts): the kiosk must never reload in the middle of an order.
      registerType: "prompt",
      manifest: {
        // Chrome only offers "Install" when the manifest has real icons (192 and 512 px); with none, it offers a shortcut only.
        id: "/",
        name: "Bailey & Patch",
        short_name: "Bailey & Patch",
        start_url: "/",
        scope: "/",
        display: "standalone",
        background_color: "#FFFEFB",
        theme_color: "#EA7016",
        icons: [
          { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
          { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
          { src: "/icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
        ],
      },
      workbox: { clientsClaim: true, importScripts: ["/sw-takeover.js"], navigateFallback: "/index.html", navigateFallbackAllowlist: APP_NAV, navigateFallbackDenylist: [/^\/hub\.mjs$/, /\.apk$/, /\/api\//, /^\/about(\/|$)/], globPatterns: ["**/*.{js,css,html,svg,png,woff2}"] },
    }),
  ],
  server: { port: 5173, proxy: { "/api": "http://localhost:8787" } },
});
