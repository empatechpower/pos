import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, normalize, sep } from "node:path";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import fastifyStatic from "@fastify/static";
import { PRESETS, readShopAddress } from "@pos/core";
import type { FastifyReply, FastifyRequest } from "fastify";
import { buildApp } from "./app.js";
import { PgCatalogStore, StaticCatalogStore } from "./catalog.js";
import { BrandStore } from "./brand.js";
import { shopPageHtml } from "./shopPage.js";
import { loadIntegrations } from "./integrations.js";
import { setupTelegramWebhook, type TgUpdate } from "./telegram.js";
import { telegramDispatcher } from "./telegramRouter.js";
import { seedCatalog } from "./catalogSeed.js";
import { loadBaileyPatch } from "./seed.js";
import { PrintStore } from "./print.js";
import { createPool, migrate, waitForDatabase } from "./db/pool.js";
import { PgEventStore } from "./pgStore.js";
import { loadSettings } from "./settings.js";
import { MerchantQueue, buildQueueApp, queueTokens, queueRules, watchSegment } from "./merchantQueue.js";
import { adminChat, preparingLineOn, queueBotSettings, registerQueueBot, setupQueueBotWebhook, telegramCall, telegramVoice, voiceNotesOn } from "./queueBot.js";
import { JsonFileEventStore, type EventStore } from "./store.js";
import { SHOP_BASE_HEADER, cleanHost, dispatcher, emptyCatalog, listMerchants, type BrandRoute, type Handler, type Merchant } from "./tenants.js";

const dataFile = fileURLToPath(new URL("../data/events.json", import.meta.url));

// Which mode this deployment runs in. Change via POS_MODE=restaurant|delivery|fastServe.
const mode = (process.env.POS_MODE ?? "fastServe") as keyof typeof PRESETS;
// The server's first merchant: the one it has always run. More merchants are rows in the merchants table (tenants.ts; added with
// `cli.ts add-merchant`), each reached at its own web address.
// Its address by path is /<SHOP_CURRENCY>/bailey-patch (sgd unless set).
const first: Merchant = { id: "bailey-patch", name: "Bailey & Patch", outletName: "Enabling Village", mode, host: "", currency: (process.env.SHOP_CURRENCY ?? "sgd").toLowerCase(), rewards: process.env.REWARDS === "on", active: true };

// Postgres when DATABASE_URL is set; otherwise the JSON file, so local development needs nothing.
const db = process.env.DATABASE_URL ? createPool(process.env.DATABASE_URL) : null;
if (db) {
  await waitForDatabase(process.env.DATABASE_URL!);
  await migrate(db);
}
const trustProxy = process.env.TRUST_PROXY === "1";
const webDist = fileURLToPath(new URL("../../web/dist", import.meta.url));
const landingDir = fileURLToPath(new URL("../../landing", import.meta.url));
const companyDir = fileURLToPath(new URL("../../corporate", import.meta.url));

/**
 * The address a merchant's links are built on (QR codes, sign-in returns, Telegram links). A merchant with a web address of its own
 * uses it; any other is at <the server's address>/<currency>/<id>, the server's address being PUBLIC_URL's.
 */
function publicUrlOf(m: Merchant): string {
  if (m.host) return `https://${m.host}`;
  let origin = "";
  try { origin = new URL(process.env.PUBLIC_URL ?? "").origin; } catch { /* no PUBLIC_URL: links stay relative */ }
  return origin ? `${origin}/${m.currency}/${m.id}` : "";
}

/**
 * The company website (apps/corporate) on its own addresses, named in COMPANY_SITE_HOSTS (for example "rezein.com,www.rezein.com"),
 * so that rezein.com shows the website and rezein.com/sgd/soi19/mber the shop, from this one server. A path that is not one of the
 * website's files carries on to the shops (the app's own files, such as /assets/index-*.js, are shared by every shop). With nothing
 * named, the website is not served here (today it is a separate Render static site).
 */
const companyHosts = new Set((process.env.COMPANY_SITE_HOSTS ?? "").split(",").map(cleanHost).filter(Boolean));
const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".svg": "image/svg+xml", ".webp": "image/webp", ".ico": "image/x-icon", ".woff2": "font/woff2", ".txt": "text/plain; charset=utf-8", ".xml": "application/xml" };
function companySite(req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse, host: string): boolean {
  if (!companyHosts.has(host) || (req.method !== "GET" && req.method !== "HEAD") || !existsSync(companyDir)) return false;
  let path = "/";
  try { path = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname); } catch { return false; }
  const file = normalize(join(companyDir, path));
  if (file !== companyDir && !file.startsWith(companyDir + sep)) return false;
  const pick = [file, join(file, "index.html")].find((f) => { try { return statSync(f).isFile(); } catch { return false; } });
  if (!pick) return false;
  if (!path.endsWith("/") && pick === join(file, "index.html")) {
    res.writeHead(301, { location: `${path}/` }); res.end(); return true; // /privacy-policy -> /privacy-policy/, so its relative links work
  }
  res.writeHead(200, { "content-type": TYPES[extname(pick).toLowerCase()] ?? "application/octet-stream", "cache-control": pick.endsWith(".html") ? "no-cache" : "public, max-age=86400" });
  if (req.method === "HEAD") res.end(); else createReadStream(pick).pipe(res);
  return true;
}

// Rezein's own people who may add merchants from the back office: staff codes of owners of the first merchant, in PLATFORM_ADMIN_CODES
// (for example "OWN,TS"). With none named, there is no such screen.
const runningMerchants = new Set<string>();
// Every merchant added starts by itself within a minute: the server always routes between merchants (no restart needed).
let severalMerchants = true;
const platform = { adminCodes: (process.env.PLATFORM_ADMIN_CODES ?? "").split(",").map((x) => x.trim().toUpperCase()).filter(Boolean), running: (id: string) => runningMerchants.has(id), several: () => severalMerchants, setRewards: (id: string, on: boolean) => rewardSwitches.get(id)?.(on) ?? Promise.resolve() };
// Each running merchant's own switch for its rewards, so the platform can turn them on or off without a restart.
const rewardSwitches = new Map<string, (on: boolean) => Promise<void>>();

/** One merchant's application: its own configuration, order log, menu and routes. Nothing in it can reach another merchant. */
async function startMerchant(m: Merchant, isFirst: boolean) {
  const config = PRESETS[m.mode](m.id, m.name, m.outletName);
  // Rewards (points, coupons, stamps, welcome gifts) are off unless the platform switched them on for this merchant: the application itself sees to it (rewardsAllowed).
  // Server-wide settings (GST number, address, tables, the PayNow simulator, sign-in and payment providers) are the first merchant's.
  // Any other merchant gets none of them: its details come only from its own setup.
  // (SECRETS_KEY is the server's own key for the mailbox passwords merchants save; it names no merchant, so every merchant's application has it.)
  const env = isFirst ? process.env : ({ NODE_ENV: process.env.NODE_ENV, SECRETS_KEY: process.env.SECRETS_KEY, /* reading delivery slips is the platform's own service, the same for every merchant */ ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY, /* so is being told of new PayNow mail at once (paynowPush.ts) */ GMAIL_PUSH_TOPIC: process.env.GMAIL_PUSH_TOPIC, GMAIL_PUSH_TOKEN: process.env.GMAIL_PUSH_TOKEN } as NodeJS.ProcessEnv);
  const store: EventStore = db ? new PgEventStore(db, m.id, config.outletName) : new JsonFileEventStore(dataFile);
  await loadSettings(db, m.id, config, env); // service charge and tax as the owner last set them
  const pgCatalog = db ? new PgCatalogStore(db, m.id) : null;
  if (pgCatalog && db) {
    if (isFirst) {
      // A brand-new database starts with the Bailey & Patch menu from the prototype (SEED=sample for a tiny demo menu).
      const bp = process.env.SEED === "sample" ? null : loadBaileyPatch();
      await pgCatalog.ensureSeeded(bp?.catalog ?? seedCatalog(), bp?.images);
      if (bp) await new BrandStore(db, m.id).seedIfEmpty(bp.brand);
    } else {
      await pgCatalog.ensureSeeded(emptyCatalog()); // a new merchant starts with no items, never with another merchant's menu
    }
  }
  // The Telegram bot is Rezein's one shared bot (QA E-3): every merchant uses it. Who may use it for a merchant is that merchant's own
  // links; the first merchant's TELEGRAM_ADMIN_IDS / TELEGRAM_MANAGER_IDS are its own and never given to another.
  const shared = { TELEGRAM_BOT_TOKEN: process.env.TELEGRAM_BOT_TOKEN, TELEGRAM_WEBHOOK_SECRET: process.env.TELEGRAM_WEBHOOK_SECRET };
  const integrations = isFirst ? loadIntegrations(process.env) : loadIntegrations({ PUBLIC_URL: publicUrlOf(m), ...shared } as NodeJS.ProcessEnv);
  const app = await buildApp({ config, store, db, catalog: pgCatalog ?? new StaticCatalogStore(seedCatalog()), catalogAdmin: pgCatalog ?? undefined, print: db ? new PrintStore(db, m.id) : undefined, trustProxy, integrations, env, rewardsAllowed: m.rewards, ...(isFirst ? { platform } : {}) });
  const sw = (app as unknown as { setRewardsAllowed?: (on: boolean) => Promise<void> }).setRewardsAllowed;
  if (sw) rewardSwitches.set(m.id, sw);
  // In production one service serves both the API and the built web app (same address, so sign-in redirects and
  // payment webhooks all land in one place). Skipped in development, where Vite serves the web app.
  if (existsSync(webDist)) {
    // Hashed assets never change; the shell and service worker must always be re-checked.
    await app.register(fastifyStatic, {
      root: webDist,
      wildcard: false,
      cacheControl: false,
      setHeaders: (res, path) => res.setHeader("cache-control", path.includes("/assets/") ? "public, max-age=31536000, immutable" : "no-cache"),
    });
    const brandStore = db ? new BrandStore(db, m.id) : null;
    // The page shell carries the shop's own name, logo and colour (shopPage.ts), so a link pasted into WhatsApp shows this shop.
    const shell = readFileSync(join(webDist, "index.html"), "utf8");
    const origin = (req: FastifyRequest) => {
      const host = String(req.headers.host ?? "");
      const proto = String(req.headers["x-forwarded-proto"] ?? "").split(",")[0]!.trim() || (/^(localhost|127\.)/.test(host) ? "http" : "https");
      return `${proto}://${host}`;
    };
    const shopPage = async (req: FastifyRequest, reply: FastifyReply) => {
      const base = req.headers[SHOP_BASE_HEADER];
      const pre = typeof base === "string" ? readShopAddress(base)?.merchantBase ?? "" : "";
      const b = brandStore ? await brandStore.get().catch(() => null) : null;
      const icon = (size: number, absolute = false) => (b?.hasLogo ? `${absolute ? origin(req) : ""}${pre}/api/brand/icon/${size}?v=${b.logoVersion}` : null);
      const html = shopPageHtml(shell, { name: m.name, imageUrl: icon(512, true), iconUrl: icon(192), appleIconUrl: icon(180), description: b?.tagline || "Order and pay online", themeColor: b?.primary ?? null });
      return reply.header("content-type", "text/html; charset=utf-8").header("cache-control", "no-cache").send(html);
    };
    app.addHook("onRequest", async (req, reply) => {
      if ((req.method === "GET" || req.method === "HEAD") && /^\/(index\.html)?$/.test(req.url.split("?")[0]!)) return shopPage(req, reply);
    });
    // An app installed from a shop's path address (rezein.com/sgd/soi19/mber/pos) opens at that address: its manifest says so.
    app.addHook("onRequest", async (req, reply) => {
      const base = req.headers[SHOP_BASE_HEADER];
      const name = /^\/(manifest(?:-kiosk|-display)?\.webmanifest)(\?|$)/.exec(req.url)?.[1];
      if (!name) return;
      const atPath = typeof base === "string" && /^(\/[a-z0-9_-]+){2,3}$/.test(base);
      // The first merchant at its own address keeps the built-in manifest (its name and icons are the built-in ones).
      if (!atPath && isFirst) return;
      try {
        const file = JSON.parse(readFileSync(join(webDist, name), "utf8")) as Record<string, unknown>;
        // "/" was the back office at an old-style address; at a shop's address "/" is its ordering page, so the back office is named.
        const at = (p: unknown) => (atPath ? `${base as string}${p === "/" || typeof p !== "string" ? "/manager" : p}` : p);
        const label = name === "manifest-kiosk.webmanifest" ? `${m.name} Kiosk` : name === "manifest-display.webmanifest" ? `${m.name} Display` : m.name;
        // The installed app shows the shop's own logo. With no logo yet, it shows Rezein's, never another merchant's.
        const b = brandStore ? await brandStore.get().catch(() => null) : null;
        const pre = atPath ? (base as string) : "";
        const icons = b?.hasLogo
          ? [
              { src: `${pre}/api/brand/icon/192?v=${b.logoVersion}`, sizes: "192x192", type: "image/png", purpose: "any" },
              { src: `${pre}/api/brand/icon/512?v=${b.logoVersion}`, sizes: "512x512", type: "image/png", purpose: "any" },
              { src: `${pre}/api/brand/icon/512?maskable=1&v=${b.logoVersion}`, sizes: "512x512", type: "image/png", purpose: "maskable" },
            ]
          : [{ src: "/assets/rezein-logo.svg", sizes: "any", type: "image/svg+xml", purpose: "any" }];
        return reply.header("content-type", "application/manifest+json").header("cache-control", "no-cache").send(JSON.stringify({ ...file, name: label, short_name: label.slice(0, 24), description: undefined, icons, ...(atPath ? { id: at(file.start_url), start_url: at(file.start_url), scope: "/" } : {}) }));
      } catch { /* no such file: the static files answer as usual */ }
    });
    // The Rezein landing page (one static page) lives at /about/ on the same address.
    if (existsSync(landingDir)) {
      await app.register(fastifyStatic, { root: landingDir, prefix: "/about/", decorateReply: false, cacheControl: false, setHeaders: (res) => res.setHeader("cache-control", "public, max-age=300") });
      app.get("/about", (_req, reply) => reply.redirect("/about/"));
    }
    app.setNotFoundHandler((req, reply) => (req.url.startsWith("/api/") ? reply.code(404).send({ error: "not found" }) : shopPage(req, reply)));
  }
  return app;
}

const port = Number(process.env.PORT ?? 8787);
const firstApp = await startMerchant(first, true);
await firstApp.ready();
// Telegram sends every update to the first merchant's address; each one is handed to the merchant it is for (telegramRouter.ts).
const telegramHandlers = new Map<string, (u: TgUpdate) => Promise<void>>();
const handlerOf = (a: unknown) => (a as { telegramHandle?: (u: TgUpdate) => Promise<void> }).telegramHandle;
if (db) {
  const tg = loadIntegrations(process.env).telegram;
  const api = async (method: string, body: object) => { if (!tg) return; await fetch(`https://api.telegram.org/bot${tg.token}/${method}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(5000) }).catch(() => undefined); };
  (firstApp as unknown as { telegramDispatch?: (u: TgUpdate) => Promise<boolean> }).telegramDispatch = telegramDispatcher(db, first, telegramHandlers, api);
}
// One server for every merchant. Each request goes to its merchant's application: by the path (/sgd/soi19/...), or else by the web
// address it came to; anything else is the first merchant's, so a server with one merchant runs exactly as it always has.
const apps = new Map<string, Handler>();
const brands = new Map<string, BrandRoute>([[first.id, { currency: first.currency, handler: (req, res) => firstApp.routing(req, res) }]]);
const running = runningMerchants;
const bring = async (m: Merchant) => {
  try {
    const a = await startMerchant(m, false);
    await a.ready();
    const handler: Handler = (req, res) => a.routing(req, res);
    if (m.host) apps.set(m.host, handler);
    brands.set(m.id, { currency: m.currency, handler });
    const tgh = handlerOf(a); if (tgh) telegramHandlers.set(m.id, tgh);
    running.add(m.id);
    firstApp.log.info({ merchant: m.id, host: m.host || null, path: `/${m.currency}/${m.id}` }, "merchant started");
  } catch (err) {
    firstApp.log.error({ err, merchant: m.id }, "a merchant could not be started; the others carry on");
  }
};
if (db) for (const m of (await listMerchants(db)).filter((x) => x.active && x.id !== first.id)) await bring(m);
// The Telegram merchant queue's API (merchantQueue.ts) belongs to no shop. It is served only when both of its tokens are set
// (QUEUE_BOT_TOKEN, QUEUE_AGENT_TOKEN). Only /queue/requests, /queue/senders and /queue/telegram are its own: /queue alone is a staff screen of the shops.
const queueKeys = db ? queueTokens(process.env) : null;
const merchantQueue = db && queueKeys ? new MerchantQueue(db, { rules: queueRules(process.env) }) : null;
// Its Telegram bot is a bot of its own (QUEUE_TELEGRAM_BOT_TOKEN, QUEUE_TELEGRAM_WEBHOOK_SECRET; queueBot.ts), not the shops' shared bot.
const queueBot = merchantQueue ? queueBotSettings(process.env) : null;
const queueSend = queueBot ? telegramCall(queueBot.token) : null;
const queueApp = db && merchantQueue && queueKeys
  ? await buildQueueApp({ queue: merchantQueue, tokens: queueKeys, trustProxy, watchSegment: watchSegment(process.env), before: queueBot && queueSend ? (a) => { registerQueueBot(a, { db, queue: merchantQueue, botToken: queueKeys.bot, secret: queueBot.secret, send: queueSend, adminChat: adminChat(process.env), watcher: !!watchSegment(process.env), preparing: preparingLineOn(process.env), ...(voiceNotesOn(process.env) ? { voice: telegramVoice(queueBot.token, queueSend) } : {}) }); } : undefined })
  : null;
if (queueApp) { await queueApp.ready(); firstApp.log.info(`merchant queue API on /queue/requests${queueBot ? `, with its Telegram bot${voiceNotesOn(process.env) ? " (voice notes on)" : ""}` : ""}${watchSegment(process.env) ? ", with the watcher's no-token revision address" : ""}${queueBot && !adminChat(process.env) ? "; QUEUE_ADMIN_CHAT_ID is not set, so high-risk alerts are not sent" : ""}`); }
if (queueApp && queueBot && queueSend) void setupQueueBotWebhook({ send: queueSend, secret: queueBot.secret, publicUrl: process.env.PUBLIC_URL ?? "" });
// A proposal nobody confirmed in time expires by itself, whether or not anyone is asking the queue just then.
if (merchantQueue) setInterval(() => { void merchantQueue.sweep().catch(() => undefined); }, 30_000).unref();
const toShops = dispatcher(apps, (req, res) => firstApp.routing(req, res), trustProxy, brands, companySite);
createServer((req, res) => (queueApp && /^\/queue\/(requests|senders|telegram|watcher-revision)(\/|\?|$)/.test(req.url ?? "") ? queueApp.routing(req, res) : toShops(req, res))).listen(port, "0.0.0.0", () => firstApp.log.info(`listening on ${port} for ${running.size + 1} merchant${running.size ? "s" : ""}`));
// A merchant added while the server runs is picked up within a minute.
if (db) setInterval(() => { void listMerchants(db).then(async (list) => { for (const m of list) if (m.active && m.id !== first.id && !running.has(m.id)) await bring(m); }).catch(() => undefined); }, 60_000).unref();
// If the Telegram bot is set up, tell Telegram where to send messages. Safe to repeat on every start.
if (db) void setupTelegramWebhook(loadIntegrations(process.env));
