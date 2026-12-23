// up-safety SF-4: Settings → Privacy → Screen security.
//
// In the phone apps: a switch over what the native side holds, on unless the
// person turned it off (Android sets FLAG_SECURE, iOS covers Up in the app
// switcher; both are native code this suite cannot run, see
// apps/mobile/test/shell.test.mjs). Capacitor's bridge is stood in for here,
// so the real page asks the real plugin wrapper. On the web there is no such
// setting, and none is shown.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { screenshot } from "./engine-noise";
import { MockApi } from "./mock-api";

const HOME = "/w/harbour-street";
const SHOTS = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "test-results", "screenshots");

/** The native shell's bridge: UpLock keeps screen security as the native side would (absent means on). */
async function nativeShell(context: BrowserContext, platform: "ios" | "android", stored: boolean | null): Promise<void> {
  await context.addInitScript(
    ({ platform, stored }) => {
      const w = window as unknown as Record<string, unknown>;
      if (platform === "android") w.androidBridge = {};
      else Object.defineProperty(window, "webkit", { value: { messageHandlers: { bridge: { postMessage() {} } } }, configurable: true });
      const state = { stored, sets: [] as boolean[] };
      w.__screen = state;
      const promise = (name: string) => ({ name, rtype: "promise" });
      w.Capacitor = {
        isNativePlatform: () => true,
        getPlatform: () => platform,
        PluginHeaders: [
          { name: "UpLock", methods: ["available", "authenticate", "getScreenSecurity", "setScreenSecurity"].map(promise) },
          { name: "UpMesh", methods: [...["start", "stop", "send", "disconnect", "permissions", "openSettings", "removeListener"].map(promise), { name: "addListener", rtype: "callback" }] },
        ],
        nativePromise: async (plugin: string, method: string, options: { on?: boolean; transports?: string[] } | undefined) => {
          if (plugin === "UpLock") {
            if (method === "available") return { available: true, kind: "fingerprint" };
            if (method === "authenticate") return { ok: true };
            if (method === "getScreenSecurity") return { on: state.stored ?? true };
            if (method === "setScreenSecurity") {
              state.stored = options?.on === true;
              state.sets.push(state.stored);
              return { on: state.stored };
            }
          }
          if (method === "start") return { transports: options?.transports ?? [] };
          if (method === "permissions") return { bluetooth: "granted", localNetwork: "granted" };
          return {};
        },
        nativeCallback: () => `callback-${Math.random()}`,
      };
    },
    { platform, stored },
  );
}

async function openPrivacy(page: Page): Promise<void> {
  await page.goto("/");
  await expect(page.getByTestId("first-run-notice")).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("first-run-continue").click();
  await page.goto(`${HOME}/settings/privacy`);
  await expect(page.getByTestId("app-lock-settings")).toBeVisible({ timeout: 30_000 });
}

const sets = (page: Page) => page.evaluate(() => (window as unknown as { __screen: { sets: boolean[] } }).__screen.sets);

test.describe("in the phone app", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("Android: on by default, says what it does, and the switch tells the native side", async ({ context, page }) => {
    const api = new MockApi({ directory: true });
    await api.install(context);
    await api.signIn(context);
    await nativeShell(context, "android", null);
    await openPrivacy(page);

    const panel = page.getByTestId("screen-security-settings");
    // Nothing was ever chosen: it is on.
    await expect(panel).toHaveAttribute("data-on", "true");
    await expect(page.getByTestId("screen-security-switch")).toBeChecked();
    await expect(panel).toContainText("Keeps Up out of screenshots and screen recordings");
    // Reading it changes nothing.
    expect(await sets(page)).toEqual([]);
    await page.waitForTimeout(300);
    await screenshot(page, { path: path.join(SHOTS, "sf4-screen-security-android.png"), animations: "disabled" });

    await page.getByTestId("screen-security-switch").click();
    await expect(panel).toHaveAttribute("data-on", "false");
    expect(await sets(page)).toEqual([false]);
    await page.getByTestId("screen-security-switch").click();
    await expect(panel).toHaveAttribute("data-on", "true");
    expect(await sets(page)).toEqual([false, true]);
  });

  test("iPhone: shows what the phone holds, and says plainly that screenshots cannot be stopped there", async ({ context, page }) => {
    const api = new MockApi({ directory: true });
    await api.install(context);
    await api.signIn(context);
    // The person turned it off earlier: the page shows that, not its own default.
    await nativeShell(context, "ios", false);
    await openPrivacy(page);
    const panel = page.getByTestId("screen-security-settings");
    await expect(panel).toHaveAttribute("data-on", "false");
    await expect(page.getByTestId("screen-security-switch")).not.toBeChecked();
    await expect(panel).toContainText("Covers Up in the app switcher");
    await expect(panel).toContainText("An iPhone does not let an app stop screenshots");
  });
});

test.describe("in a browser", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("there is no screen security setting on the web", async ({ context, page }) => {
    const api = new MockApi({ directory: true });
    await api.install(context);
    await api.signIn(context);
    await openPrivacy(page);
    await expect(page.getByTestId("blocked-panel")).toBeVisible();
    await expect(page.getByTestId("screen-security-panel")).toHaveCount(0);
  });
});
