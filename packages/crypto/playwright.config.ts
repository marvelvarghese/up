// The browser test of the crypto core: the console's /lab/crypto page, driven
// in headless Chromium. Build the console first (next build); this serves it.
//
//   pnpm --filter @saas/web-console-next exec next build
//   pnpm --filter @saas/crypto test:browser
import { defineConfig, devices } from "@playwright/test";

const PORT = Number(process.env.LAB_PORT ?? 3107);

export default defineConfig({
  testDir: "test/browser",
  timeout: 60_000,
  retries: 0,
  workers: 1,
  reporter: process.env.CI ? [["list"], ["github"]] : [["list"]],
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: "retain-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: `pnpm --filter @saas/web-console-next exec next start -p ${PORT}`,
    url: `http://localhost:${PORT}/lab/crypto`,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    env: { NEXT_TELEMETRY_DISABLED: "1" },
  },
});
