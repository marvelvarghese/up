// up-safety SF-3: app lock.
//
// On the web: a passcode chosen in Settings → Privacy; Up then shows nothing
// until it is entered, locks when it has been away long enough, and can be
// wiped from the lock screen without the passcode. In the phone apps: the
// system's prompt, stood in for here by Capacitor's bridge answering from the
// test (the `UpLock` plugin), as mesh-settings.spec.ts does for the mesh.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { screenshot } from "./engine-noise";
import { MockApi } from "./mock-api";

const HOME = "/w/harbour-street";
const SHOTS = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "test-results", "screenshots");
const PASSCODE = "482913";

async function enter(page: Page): Promise<void> {
  await page.goto("/");
  await expect(page.getByTestId("first-run-notice")).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("first-run-continue").click();
  await page.goto(`${HOME}/settings/privacy`);
  await expect(page.getByTestId("app-lock-settings")).toBeVisible({ timeout: 30_000 });
}

async function shot(page: Page, name: string): Promise<void> {
  await page.waitForTimeout(300);
  await screenshot(page, { path: path.join(SHOTS, `${name}.png`), animations: "disabled" });
}

/** The page goes to the background, or comes back, as the browser reports it. */
async function setHidden(page: Page, hidden: boolean): Promise<void> {
  await page.evaluate((isHidden) => {
    Object.defineProperty(document, "visibilityState", { value: isHidden ? "hidden" : "visible", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  }, hidden);
}

/** What of the app a person could see or reach while it is locked. */
async function visibleBesidesLock(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    Array.from(document.body.children)
      .filter((el) => !el.hasAttribute("data-up-lock-screen") && !["SCRIPT", "STYLE", "LINK"].includes(el.tagName))
      .filter((el) => getComputedStyle(el).visibility !== "hidden" && (el as HTMLElement).offsetParent !== null)
      .map((el) => el.tagName.toLowerCase() + (el.id ? `#${el.id}` : "")),
  );
}

test.describe("in a browser", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("a passcode locks Up: nothing shows until it is entered, wrong tries are refused, and it locks again when away", async ({ context, page }) => {
    test.setTimeout(180_000);
    const api = new MockApi({ directory: true });
    await api.install(context);
    await api.signIn(context);
    await enter(page);

    const settings = page.getByTestId("app-lock-settings");
    await expect(settings).toHaveAttribute("data-enabled", "false");
    await expect(settings).toContainText("your messages on this device are encrypted either way");

    // Turning it on asks for a passcode, twice, and refuses a weak or mismatched one.
    await page.getByTestId("app-lock-switch").click();
    const dialog = page.getByTestId("app-lock-dialog");
    await dialog.getByTestId("app-lock-new").fill("123456");
    await dialog.getByTestId("app-lock-repeat").fill("123456");
    await dialog.getByTestId("app-lock-dialog-save").click();
    await expect(dialog.getByTestId("app-lock-dialog-problem")).toHaveText("Do not use digits in a row.");
    await dialog.getByTestId("app-lock-new").fill(PASSCODE);
    await dialog.getByTestId("app-lock-repeat").fill("482914");
    await dialog.getByTestId("app-lock-dialog-save").click();
    await expect(dialog.getByTestId("app-lock-dialog-problem")).toHaveText("The two passcodes are not the same.");
    await expect(settings).toHaveAttribute("data-enabled", "false");
    await dialog.getByTestId("app-lock-repeat").fill(PASSCODE);
    await dialog.getByTestId("app-lock-dialog-save").click();
    await expect(settings).toHaveAttribute("data-enabled", "true");
    await expect(page.getByTestId("app-lock-delay")).toHaveValue("0");
    await shot(page, "sf3-app-lock-settings");

    // What is kept is a verifier, never the passcode.
    const stored = await page.evaluate(() => Object.entries(localStorage).filter(([key]) => key.startsWith("up:lock")).map(([, value]) => value).join("\n"));
    expect(stored).toContain('"verifier"');
    expect(stored).not.toContain(PASSCODE);

    // Lock now: the lock screen, and nothing else of the app visible or focusable.
    await page.getByTestId("app-lock-now").click();
    const lock = page.getByTestId("lock-screen");
    await expect(lock).toBeVisible();
    await expect(lock).toContainText("Up is locked");
    expect(await visibleBesidesLock(page)).toEqual([]);
    await expect(page.getByTestId("settings-menu")).toBeHidden();
    await shot(page, "sf3-lock-screen");

    // A wrong passcode is refused and says so; the right one opens Up where it was.
    await lock.getByTestId("lock-passcode").fill("000001");
    await lock.getByTestId("lock-unlock").click();
    await expect(lock.getByTestId("lock-problem")).toHaveText("That is not the passcode.");
    await expect(lock).toBeVisible();
    await lock.getByTestId("lock-passcode").fill(PASSCODE);
    await lock.getByTestId("lock-unlock").click();
    await expect(lock).toHaveCount(0);
    await expect(page.getByTestId("app-lock-settings")).toBeVisible();

    // "At once": leaving the page locks it, and a new start is locked before anything shows.
    await setHidden(page, true);
    await setHidden(page, false);
    await expect(lock).toBeVisible();
    await page.reload();
    await expect(lock).toBeVisible({ timeout: 30_000 });
    expect(await visibleBesidesLock(page)).toEqual([]);
    await lock.getByTestId("lock-passcode").fill(PASSCODE);
    await lock.getByTestId("lock-unlock").click();
    await expect(lock).toHaveCount(0);
    await expect(page.getByTestId("app-lock-settings")).toBeVisible({ timeout: 30_000 });

    // After 5 minutes: a short absence does not lock; a long one does.
    await page.getByTestId("app-lock-delay").selectOption("5");
    await setHidden(page, true);
    await setHidden(page, false);
    await expect(lock).toHaveCount(0);
    await setHidden(page, true);
    await page.evaluate(() => {
      const key = Object.keys(localStorage).find((k) => k.startsWith("up:lock-away:"))!;
      localStorage.setItem(key, String(Date.now() - 6 * 60_000));
    });
    await setHidden(page, false);
    await expect(lock).toBeVisible();

    // Five wrong tries in a row make the next one wait.
    for (let i = 0; i < 5; i += 1) {
      await lock.getByTestId("lock-passcode").fill(`99999${i}`);
      await lock.getByTestId("lock-unlock").click();
      await expect(lock.getByTestId("lock-passcode")).toHaveValue("");
    }
    await expect(lock.getByTestId("lock-problem")).toContainText("Too many wrong tries");
    await expect(lock.getByTestId("lock-passcode")).toBeDisabled();
    // The wait outlasts a reload, and so does the lock itself: reloading is not a way past it.
    await page.reload();
    await expect(lock.getByTestId("lock-problem")).toContainText("Too many wrong tries", { timeout: 30_000 });
    await page.evaluate(() => {
      const key = Object.keys(localStorage).find((k) => k.startsWith("up:lock-tries:"))!;
      localStorage.setItem(key, JSON.stringify({ failed: 5, waitUntil: Date.now() - 1 }));
    });
    await page.reload();
    await expect(lock).toBeVisible({ timeout: 30_000 });
    await lock.getByTestId("lock-passcode").fill(PASSCODE);
    await lock.getByTestId("lock-unlock").click();
    await expect(lock).toHaveCount(0);

    // Turning it off needs the passcode, and leaves nothing of the lock behind.
    await expect(page.getByTestId("app-lock-settings")).toBeVisible({ timeout: 30_000 });
    await page.getByTestId("app-lock-switch").click();
    await dialog.getByTestId("app-lock-current").fill("111112");
    await dialog.getByTestId("app-lock-dialog-save").click();
    await expect(dialog.getByTestId("app-lock-dialog-problem")).toHaveText("That is not the current passcode.");
    await dialog.getByTestId("app-lock-current").fill(PASSCODE);
    await dialog.getByTestId("app-lock-dialog-save").click();
    await expect(page.getByTestId("app-lock-settings")).toHaveAttribute("data-enabled", "false");
    expect(await page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith("up:lock")))).toEqual([]);
    await setHidden(page, true);
    await setHidden(page, false);
    await expect(lock).toHaveCount(0);
  });

  test("the panic wipe works from the lock screen, without the passcode", async ({ context, page }) => {
    test.setTimeout(120_000);
    const api = new MockApi({ directory: true });
    await api.install(context);
    await api.signIn(context);
    await enter(page);
    await page.getByTestId("app-lock-switch").click();
    await page.getByTestId("app-lock-new").fill(PASSCODE);
    await page.getByTestId("app-lock-repeat").fill(PASSCODE);
    await page.getByTestId("app-lock-dialog-save").click();
    await page.getByTestId("app-lock-now").click();
    const lock = page.getByTestId("lock-screen");
    await expect(lock).toBeVisible();

    // It asks first, and says what it does.
    await lock.getByTestId("lock-wipe").click();
    await expect(lock).toContainText("It does not need the lock to be opened");
    await lock.getByTestId("lock-wipe-confirm").click();
    await expect(page).toHaveURL(/\/login/, { timeout: 30_000 });
    // Nothing of the device is left: no keys, no lock, no session.
    const left = await page.evaluate(async () => ({
      storage: Object.keys(localStorage).filter((key) => key.startsWith("up:")),
      databases: indexedDB.databases ? (await indexedDB.databases()).map((db) => db.name) : [],
    }));
    expect(left.storage).toEqual([]);
    expect(left.databases.filter((name) => name?.startsWith("up"))).toEqual([]);
  });
});

/** Capacitor's bridge as the native shell injects it: UpLock answers from `window.__lock`, UpMesh is inert. */
async function nativeShell(context: BrowserContext, platform: "ios" | "android", available: boolean): Promise<void> {
  await context.addInitScript(
    ({ platform, available }) => {
      const w = window as unknown as Record<string, unknown>;
      if (platform === "android") w.androidBridge = {};
      else Object.defineProperty(window, "webkit", { value: { messageHandlers: { bridge: { postMessage() {} } } }, configurable: true });
      const state = { calls: [] as string[], next: true };
      w.__lock = state;
      const promise = (name: string) => ({ name, rtype: "promise" });
      w.Capacitor = {
        isNativePlatform: () => true,
        getPlatform: () => platform,
        PluginHeaders: [
          { name: "UpLock", methods: ["available", "authenticate", "getScreenSecurity", "setScreenSecurity"].map(promise) },
          { name: "UpMesh", methods: [...["start", "stop", "send", "disconnect", "permissions", "openSettings", "removeListener"].map(promise), { name: "addListener", rtype: "callback" }] },
        ],
        nativePromise: async (plugin: string, method: string, options: { reason?: string; transports?: string[] } | undefined) => {
          if (plugin === "UpLock") {
            if (method === "available") return { available, kind: platform === "ios" ? "face" : "fingerprint" };
            if (method === "getScreenSecurity" || method === "setScreenSecurity") return { on: true };
            state.calls.push(options?.reason ?? "");
            return { ok: state.next };
          }
          if (method === "start") return { transports: options?.transports ?? [] };
          if (method === "permissions") return { bluetooth: "granted", localNetwork: "granted" };
          return {};
        },
        nativeCallback: () => `callback-${Math.random()}`,
      };
    },
    { platform, available },
  );
}

const lockCalls = (page: Page) => page.evaluate(() => (window as unknown as { __lock: { calls: string[] } }).__lock.calls);
const answerNext = (page: Page, ok: boolean) =>
  page.evaluate((next) => {
    (window as unknown as { __lock: { next: boolean } }).__lock.next = next;
  }, ok);

test.describe("in the phone app", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("iPhone: turning it on, unlocking and turning it off each ask the system; a no keeps Up locked", async ({ context, page }) => {
    test.setTimeout(120_000);
    const api = new MockApi({ directory: true });
    await api.install(context);
    await api.signIn(context);
    await nativeShell(context, "ios", true);
    await enter(page);
    const settings = page.getByTestId("app-lock-settings");
    await expect(settings).toContainText("Up asks for Face ID before it shows anything");
    // No passcode of Up's own in the phone apps.
    await expect(page.getByTestId("app-lock-change")).toHaveCount(0);

    // A no from the system: the lock is not turned on.
    await answerNext(page, false);
    await page.getByTestId("app-lock-switch").click();
    await expect.poll(() => lockCalls(page)).toEqual(["Turn on app lock"]);
    await expect(settings).toHaveAttribute("data-enabled", "false");
    await answerNext(page, true);
    await page.getByTestId("app-lock-switch").click();
    await expect(settings).toHaveAttribute("data-enabled", "true");
    await shot(page, "sf3-app-lock-settings-iphone");

    // Locking shows the lock screen and asks the system by itself; a no leaves it locked, with a button to ask again.
    await answerNext(page, false);
    await page.getByTestId("app-lock-now").click();
    const lock = page.getByTestId("lock-screen");
    await expect(lock).toBeVisible();
    await expect.poll(async () => (await lockCalls(page)).at(-1)).toBe("Unlock Up");
    await expect(lock.getByTestId("lock-problem")).toHaveText("Up is still locked.");
    await expect(lock.getByTestId("lock-passcode")).toHaveCount(0);
    expect(await visibleBesidesLock(page)).toEqual([]);
    await shot(page, "sf3-lock-screen-iphone");
    await answerNext(page, true);
    await lock.getByTestId("lock-unlock").click();
    await expect(lock).toHaveCount(0);

    // Turning it off asks too.
    await answerNext(page, false);
    await page.getByTestId("app-lock-switch").click();
    await expect.poll(async () => (await lockCalls(page)).at(-1)).toBe("Turn off app lock");
    await expect(settings).toHaveAttribute("data-enabled", "true");
    await answerNext(page, true);
    await page.getByTestId("app-lock-switch").click();
    await expect(settings).toHaveAttribute("data-enabled", "false");
  });

  test("Android: a phone with no screen lock cannot turn app lock on, and is told why", async ({ context, page }) => {
    const api = new MockApi({ directory: true });
    await api.install(context);
    await api.signIn(context);
    await nativeShell(context, "android", false);
    await enter(page);
    await expect(page.getByTestId("app-lock-unavailable")).toContainText("This phone has no screen lock");
    await expect(page.getByTestId("app-lock-switch")).toBeDisabled();
    expect(await lockCalls(page)).toEqual([]);
  });
});
