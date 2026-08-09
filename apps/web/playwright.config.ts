import { defineConfig } from "@playwright/test";

// End-to-end suite against a locally running app. Complements the vitest layers:
// vitest covers pure decision cores and route handlers in isolation; this covers
// the wiring nothing else sees — the server-side auth gates, MDX docs rendering,
// the host-based docs router in proxy.ts, and real HTTP status codes.
//
// Requires a local Postgres (see LOCAL-DEV.md). Start the app yourself, or let
// `webServer` boot it; an already-running dev server is reused.
export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? "line" : "list",
  use: {
    baseURL: process.env.E2E_BASE_URL ?? "http://localhost:3000",
    trace: "retain-on-failure",
  },
  webServer: {
    command: "pnpm dev",
    url: "http://localhost:3000",
    reuseExistingServer: true,
    timeout: 120_000,
  },
});
