import { existsSync } from "node:fs";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import fastifyStatic from "@fastify/static";
import { PRESETS } from "@pos/core";
import { buildApp } from "./app.js";
import { PgCatalogStore, StaticCatalogStore } from "./catalog.js";
import { BrandStore } from "./brand.js";
import { loadIntegrations } from "./integrations.js";
import { setupTelegramWebhook } from "./telegram.js";
import { seedCatalog } from "./catalogSeed.js";
import { loadBaileyPatch } from "./seed.js";
import { PrintStore } from "./print.js";
import { createPool, migrate } from "./db/pool.js";
import { PgEventStore } from "./pgStore.js";
import { loadSettings } from "./settings.js";
import { JsonFileEventStore, type EventStore } from "./store.js";
import { dispatcher, emptyCatalog, listMerchants, type Handler, type Merchant } from "./tenants.js";

const dataFile = fileURLToPath(new URL("../data/events.json", import.meta.url));

// Which mode this deployment runs in. Change via POS_MODE=restaurant|delivery|fastServe.
const mode = (process.env.POS_MODE ?? "fastServe") as keyof typeof PRESETS;
// The server's first merchant: the one it has always run. More merchants are rows in the merchants table (tenants.ts; added with
// `cli.ts add-merchant`), each reached at its own web address.
const first: Merchant = { id: "bailey-patch", name: "Bailey & Patch", outletName: "Enabling Village", mode, host: "", rewards: process.env.REWARDS === "on", active: true };

// Postgres when DATABASE_URL is set; otherwise the JSON file, so local development needs nothing.
const db = process.env.DATABASE_URL ? createPool(process.env.DATABASE_URL) : null;
if (db) await migrate(db);
const trustProxy = process.env.TRUST_PROXY === "1";
const webDist = fileURLToPath(new URL("../../web/dist", import.meta.url));
const landingDir = fileURLToPath(new URL("../../landing", import.meta.url));

// Rezein's own people who may add merchants from the back office: staff codes of owners of the first merchant, in PLATFORM_ADMIN_CODES
// (for example "OWN,TS"). With none named, there is no such screen.
const runningMerchants = new Set<string>();
let severalMerchants = false;
const platform = { adminCodes: (process.env.PLATFORM_ADMIN_CODES ?? "").split(",").map((x) => x.trim().toUpperCase()).filter(Boolean), running: (id: string) => runningMerchants.has(id), several: () => severalMerchants };

/** One merchant's application: its own configuration, order log, menu and routes. Nothing in it can reach another merchant. */
async function startMerchant(m: Merchant, isFirst: boolean) {
  const config = PRESETS[m.mode](m.id, m.name, m.outletName);
  // Rewards (points, coupons, stamps, welcome gifts) are off unless switched on. Members and prepaid credit work either way.
  if (!m.rewards) config.rewards = { ...config.rewards, pointsEnabled: false, welcomePoints: 0, welcomeVoucherCents: 0, stampCard: { ...config.rewards.stampCard, enabled: false } };
  // Server-wide settings (GST number, address, tables, the PayNow simulator, sign-in and payment providers) are the first merchant's.
  // Any other merchant gets none of them: its details come only from its own setup.
  // (SECRETS_KEY is the server's own key for the mailbox passwords merchants save; it names no merchant, so every merchant's application has it.)
  const env = isFirst ? process.env : ({ NODE_ENV: process.env.NODE_ENV, SECRETS_KEY: process.env.SECRETS_KEY } as NodeJS.ProcessEnv);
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
  const integrations = isFirst ? loadIntegrations(process.env) : loadIntegrations({ PUBLIC_URL: `https://${m.host}` } as NodeJS.ProcessEnv);
  const app = await buildApp({ config, store, db, catalog: pgCatalog ?? new StaticCatalogStore(seedCatalog()), catalogAdmin: pgCatalog ?? undefined, print: db ? new PrintStore(db, m.id) : undefined, trustProxy, integrations, env, ...(isFirst ? { platform } : {}) });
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
    // The Rezein landing page (one static page) lives at /about/ on the same address.
    if (existsSync(landingDir)) {
      await app.register(fastifyStatic, { root: landingDir, prefix: "/about/", decorateReply: false, cacheControl: false, setHeaders: (res) => res.setHeader("cache-control", "public, max-age=300") });
      app.get("/about", (_req, reply) => reply.redirect("/about/"));
    }
    app.setNotFoundHandler((req, reply) => (req.url.startsWith("/api/") ? reply.code(404).send({ error: "not found" }) : reply.header("cache-control", "no-cache").sendFile("index.html")));
  }
  return app;
}

const port = Number(process.env.PORT ?? 8787);
const firstApp = await startMerchant(first, true);
const others = db ? (await listMerchants(db)).filter((m) => m.active && m.id !== first.id) : [];
if (!others.length) {
  // One merchant: exactly as it has always run.
  await firstApp.listen({ port, host: "0.0.0.0" });
} else {
  // Several merchants: one server, and each request goes to its merchant's application by the address it came to.
  await firstApp.ready();
  const apps = new Map<string, Handler>();
  const running = runningMerchants;
  severalMerchants = true;
  const bring = async (m: Merchant) => {
    try {
      const a = await startMerchant(m, false);
      await a.ready();
      apps.set(m.host, (req, res) => a.routing(req, res));
      running.add(m.id);
      firstApp.log.info({ merchant: m.id, host: m.host }, "merchant started");
    } catch (err) {
      firstApp.log.error({ err, merchant: m.id }, "a merchant could not be started; the others carry on");
    }
  };
  for (const m of others) await bring(m);
  createServer(dispatcher(apps, (req, res) => firstApp.routing(req, res), trustProxy)).listen(port, "0.0.0.0", () => firstApp.log.info(`listening on ${port} for ${running.size + 1} merchants`));
  // A merchant added while the server runs is picked up within a minute.
  const again = setInterval(() => { void listMerchants(db!).then(async (list) => { for (const m of list) if (m.active && m.id !== first.id && !running.has(m.id)) await bring(m); }).catch(() => undefined); }, 60_000);
  again.unref();
}
// If the Telegram bot is set up, tell Telegram where to send messages. Safe to repeat on every start.
if (db) void setupTelegramWebhook(loadIntegrations(process.env));
