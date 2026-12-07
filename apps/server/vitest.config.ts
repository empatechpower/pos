import { defineConfig } from "vitest/config";
export default defineConfig({ test: { include: ["test/**/*.test.ts"], testTimeout: 60_000, env: { PRINT_PACING: "off", SHOP_ORDER_KEYS: "off" } } });
