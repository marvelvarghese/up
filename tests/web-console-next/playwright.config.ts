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
  // HD-2: every engine Up supports. UP_E2E_BROWSERS picks some (CI runs one
  // job per engine); by default, all of them.
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    // Firefox holds Web Audio back until the page may make sound; a page that
    // has been granted the microphone may. The voice-note test's microphone is
    // a Web Audio tone with no grant behind it, so the engine is told the same.
    {
      name: "firefox",
      use: {
        ...devices["Desktop Firefox"],
        launchOptions: { firefoxUserPrefs: { "media.autoplay.default": 0, "media.autoplay.blocking_policy": 0, "media.autoplay.block-webaudio": false } },
      },
    },
    // In WebKit, once the app's service worker is registered, the page's
    // requests go past Playwright's request routing to the real network (the
    // stage API answers 401 to the fake session). Up's worker only handles
    // push, which no test uses, so the WebKit projects run without it.
    { name: "webkit", use: { ...devices["Desktop Safari"], serviceWorkers: "block" as const } },
    // Phones: the same suites at phone size, with touch, on Android Chrome's
    // and iOS Safari's engines. Specs that set their own viewport keep it.
    { name: "mobile-chrome", use: { ...devices["Pixel 7"] } },
    { name: "mobile-safari", use: { ...devices["iPhone 14"], serviceWorkers: "block" as const } },
  ].filter((p) => !process.env.UP_E2E_BROWSERS || process.env.UP_E2E_BROWSERS.split(",").includes(p.name)),
  webServer: {
    command: `pnpm --filter @saas/web-console-next exec next start -p ${PORT}`,
    url: `http://localhost:${PORT}/login`,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    env: { NEXT_TELEMETRY_DISABLED: "1" },
  },
});
