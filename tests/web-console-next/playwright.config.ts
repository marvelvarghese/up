// The messenger in a real browser, against a mocked API.
//
// The console is built once (next build) and served here; every request the
// page makes to the API is answered by e2e/mock-api.ts through route
// interception, and anything else off localhost is refused. Nothing in these
// tests reaches a deployed environment, and the only session is a made-up one.
//
//   pnpm --filter @saas/web-console-next exec next build
//   pnpm --filter @saas/web-console-next-tests test:e2e
import { defineConfig, devices } from "@playwright/test";

const PORT = Number(process.env.UP_E2E_PORT ?? 3108);

export default defineConfig({
  testDir: "e2e",
  timeout: 60_000,
  expect: { timeout: 15_000 },
  retries: 0,
  workers: 1,
  reporter: process.env.CI ? [["list"], ["github"]] : [["list"]],
  outputDir: "test-results",
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: "retain-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: `pnpm --filter @saas/web-console-next exec next start -p ${PORT}`,
    url: `http://localhost:${PORT}/login`,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    env: { NEXT_TELEMETRY_DISABLED: "1" },
  },
});
