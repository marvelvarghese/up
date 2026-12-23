// up-mesh MS-14: Settings → Mesh.
//
// In a browser there is no mesh: the page says it works in the phone apps.
// The phone's page is drawn here too, in the same build, by standing in for
// Capacitor's native bridge (the `UpMesh` plugin answers from the test), so
// the real provider, MeshRuntime and MeshControl run under the real page.
// No radio and no second phone: who is in reach by name is covered by the
// unit tests (tests/web-console-next/src/up/mesh-settings.test.ts).
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { screenshot } from "./engine-noise";
import { MockApi } from "./mock-api";

const HOME = "/w/harbour-street";
const SHOTS = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "test-results", "screenshots");

interface MeshCall {
  method: string;
  options: unknown;
}

/** Capacitor's bridge as the native shell injects it, with an UpMesh plugin that records what it is asked. */
async function nativeShell(context: BrowserContext, platform: "ios" | "android", bluetooth = "granted"): Promise<void> {
  await context.addInitScript(
    ({ platform, bluetooth }) => {
      const w = window as unknown as Record<string, unknown>;
      // What @capacitor/core reads to know its platform.
      if (platform === "android") w.androidBridge = {};
      else Object.defineProperty(window, "webkit", { value: { messageHandlers: { bridge: { postMessage() {} } } }, configurable: true });
      const calls: Array<{ method: string; options: unknown }> = [];
      w.__meshCalls = calls;
      const promise = (name: string) => ({ name, rtype: "promise" });
      w.Capacitor = {
        isNativePlatform: () => true,
        getPlatform: () => platform,
        PluginHeaders: [
          {
            name: "UpMesh",
            methods: [
              ...["start", "stop", "send", "disconnect", "permissions", "openSettings", "removeListener"].map(promise),
              ...(platform === "ios" ? ["configureRelay", "handoff", "takeBack", "clearRelay"].map(promise) : []),
              { name: "addListener", rtype: "callback" },
            ],
          },
        ],
        nativePromise: async (_plugin: string, method: string, options: { transports?: string[] } | undefined) => {
          calls.push({ method, options: options ?? null });
          if (method === "start") return { transports: options?.transports ?? ["lan", "ble"] };
          if (method === "permissions") return { bluetooth, localNetwork: platform === "ios" ? "unknown" : "granted" };
          if (method === "takeBack") return { held: [], delivered: [] };
          return {};
        },
        nativeCallback: () => `callback-${Math.random()}`,
      };
    },
    { platform, bluetooth },
  );
}

/** The two things a phone fetches to go offline, as messaging-worker shapes them. Returns how often each was asked for. */
async function meshServer(context: BrowserContext, options: { reachable?: () => boolean } = {}) {
  const asked = { credential: 0, pack: 0 };
  const ok = (data: unknown) => ({
    status: 200,
    headers: { "access-control-allow-origin": "*", "content-type": "application/json", "x-request-id": "req_e2e" },
    body: JSON.stringify({ data, meta: { requestId: "req_e2e", cursor: null } }),
  });
  await context.route(/\/devices\/[^/]+\/mesh-credential$/, async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    if (options.reachable && !options.reachable()) return route.abort("connectionreset");
    asked.credential++;
    const now = Math.floor(Date.now() / 1000);
    const claims = { v: 1, org: "org_e2e", user: "usr_e2e", device: "dev_e2e", identityKey: "AA==", linkKey: "AA==", kid: "msk_e2e", iat: now, exp: now + 14 * 86_400 };
    return route.fulfill(ok({ payload: "e2e", signature: "e2e", claims }));
  });
  await context.route(/\/mesh\/offline-pack$/, async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    if (options.reachable && !options.reachable()) return route.abort("connectionreset");
    asked.pack++;
    return route.fulfill(
      ok({
        org: "org_e2e",
        generatedAt: new Date().toISOString(),
        signingKeys: [{ keyId: "msk_e2e", publicKey: Buffer.alloc(32, 7).toString("base64") }],
        devices: [],
        revocations: null,
      }),
    );
  });
  return asked;
}

async function open(page: Page, section = "mesh"): Promise<void> {
  await page.goto("/");
  await expect(page.getByTestId("first-run-notice")).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("first-run-continue").click();
  await page.goto(`${HOME}/settings/${section}`);
}

const meshCalls = (page: Page) => page.evaluate(() => (window as unknown as { __meshCalls: MeshCall[] }).__meshCalls);
const startsOf = async (page: Page) => (await meshCalls(page)).filter((c) => c.method === "start").map((c) => (c.options as { transports: string[] }).transports);

async function shot(page: Page, name: string): Promise<void> {
  await page.waitForTimeout(300);
  await screenshot(page, { path: path.join(SHOTS, `${name}.png`), animations: "disabled" });
}

test.describe("in a browser", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("on the web, Settings has a Mesh page that says the mesh works in the phone apps", async ({ context, page }) => {
    const api = new MockApi({ directory: true });
    await api.install(context);
    await api.signIn(context);
    await open(page, "about");
    // Reached from the settings menu, in the App group.
    await expect(page.getByTestId("settings-menu")).toBeVisible({ timeout: 30_000 });
    await page.getByTestId("settings-link-mesh").click();
    await expect(page).toHaveURL(new RegExp(`${HOME}/settings/mesh$`));
    await expect(page.getByTestId("settings-title")).toHaveText("Mesh");
    await expect(page.getByTestId("mesh-web")).toContainText("The mesh works in the phone apps");
    await expect(page.getByTestId("mesh-web")).toContainText("Up for iPhone and Android");
    // Nothing to switch here.
    await expect(page.getByTestId("mesh-page")).toHaveCount(0);
    await expect(page.getByTestId("settings-mesh").getByRole("switch")).toHaveCount(0);
    await shot(page, "mesh-settings-web");
  });
});

test.describe("in the phone app", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("Android: the state, the choice of when it runs, the radios with their permissions, readiness and relaying", async ({ context, page }) => {
    const api = new MockApi({ directory: true });
    await api.install(context);
    await api.signIn(context);
    await nativeShell(context, "android");
    const asked = await meshServer(context);
    await open(page);

    await expect(page.getByTestId("mesh-page")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("mesh-page")).toHaveAttribute("data-style", "android");
    // The default, as before MS-14: the mesh runs whenever Up is open, on both radios.
    await expect(page.getByTestId("mesh-mode-always")).toHaveAttribute("aria-checked", "true");
    await expect(page.getByTestId("mesh-state")).toHaveAttribute("data-state", "on");
    await expect(page.getByTestId("mesh-state")).toContainText("No one in reach yet");
    expect(await startsOf(page)).toEqual([["lan", "ble"]]);
    await shot(page, "mesh-settings-android-default");

    // Ready to go offline: a credential with its date, the keys' time, and Refresh now fetches both again.
    await expect(page.getByTestId("mesh-credential")).toContainText(/Valid until .*\(1[34] days left\)/);
    await expect(page.getByTestId("mesh-pack")).not.toContainText("Never");
    const before = { ...asked };
    await page.getByTestId("mesh-refresh").click();
    await expect.poll(() => asked.credential).toBe(before.credential + 1);
    await expect.poll(() => asked.pack).toBe(before.pack + 1);

    // Only with no connection: this phone is online, so the radios stop and the mesh stands by.
    await page.getByTestId("mesh-mode-offline").click();
    await expect(page.getByTestId("mesh-mode-offline")).toHaveAttribute("aria-checked", "true");
    await expect(page.getByTestId("mesh-state")).toHaveAttribute("data-state", "standby");
    await expect.poll(async () => (await meshCalls(page)).filter((c) => c.method === "stop").length).toBe(1);
    // Whenever Up is open: it starts again.
    await page.getByTestId("mesh-mode-always").click();
    await expect(page.getByTestId("mesh-state")).toHaveAttribute("data-state", "on");
    expect(await startsOf(page)).toEqual([["lan", "ble"], ["lan", "ble"]]);

    // Each radio has a switch and says what the system allows; the way to the system's settings is there.
    await expect(page.getByTestId("mesh-permission-bluetooth")).toHaveText("Bluetooth: Allowed");
    await expect(page.getByTestId("mesh-permission-wifi")).toHaveText("Local network: Allowed");
    await expect(page.getByTestId("mesh-wifi")).toHaveAttribute("aria-checked", "true");
    await page.getByTestId("mesh-wifi").click();
    await expect(page.getByTestId("mesh-wifi")).toHaveAttribute("aria-checked", "false");
    await expect.poll(() => startsOf(page)).toEqual([["lan", "ble"], ["lan", "ble"], ["ble"]]);
    await page.getByTestId("mesh-open-system-settings").click();
    await expect.poll(async () => (await meshCalls(page)).some((c) => c.method === "openSettings")).toBe(true);

    // Relaying: a switch, and what this phone holds for others. No background relay on Android.
    await expect(page.getByTestId("mesh-relay-switch")).toHaveAttribute("aria-checked", "true");
    await expect(page.getByTestId("mesh-held")).toHaveText("Holding nothing for others right now.");
    await expect(page.getByTestId("mesh-background-relay")).toHaveCount(0);
    await page.getByTestId("mesh-relay-switch").click();
    await expect(page.getByTestId("mesh-relay-switch")).toHaveAttribute("aria-checked", "false");
    await shot(page, "mesh-settings-android");

    // Off: the radios stop.
    await page.getByTestId("mesh-mode-off").click();
    await expect(page.getByTestId("mesh-state")).toHaveAttribute("data-state", "off");
    await expect.poll(async () => (await meshCalls(page)).filter((c) => c.method === "stop").length).toBe(2);

    // The choices are kept on the device and honoured the next time Up starts: off stays off.
    await page.reload();
    await expect(page.getByTestId("mesh-page")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("mesh-mode-off")).toHaveAttribute("aria-checked", "true");
    await expect(page.getByTestId("mesh-wifi")).toHaveAttribute("aria-checked", "false");
    await expect(page.getByTestId("mesh-relay-switch")).toHaveAttribute("aria-checked", "false");
    await expect(page.getByTestId("mesh-state")).toHaveAttribute("data-state", "off");
    expect(await startsOf(page)).toEqual([]);
  });

  test("iPhone: the background relay has its switch, and a refused permission is said plainly", async ({ context, page, browserName }) => {
    test.skip(browserName === "webkit", "WebKit owns window.webkit; the stand-in bridge cannot take its place there");
    const api = new MockApi({ directory: true });
    await api.install(context);
    await api.signIn(context);
    await nativeShell(context, "ios", "denied");
    await meshServer(context);
    await open(page);

    await expect(page.getByTestId("mesh-page")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("mesh-page")).toHaveAttribute("data-style", "ios");
    await expect(page.getByTestId("mesh-permission-bluetooth")).toContainText("Not allowed");
    await expect(page.getByTestId("mesh-permission-wifi")).toContainText("iOS doesn't tell apps");

    // On by default: the relay was given what it links with.
    await expect(page.getByTestId("mesh-state")).toHaveAttribute("data-state", "on");
    await expect.poll(async () => (await meshCalls(page)).filter((c) => c.method === "configureRelay").length).toBe(1);
    await expect(page.getByTestId("mesh-background-relay")).toHaveAttribute("aria-checked", "true");
    await shot(page, "mesh-settings-ios");

    // Switched off: the relay forgets its key and what it held.
    await page.getByTestId("mesh-background-relay").click();
    await expect(page.getByTestId("mesh-background-relay")).toHaveAttribute("aria-checked", "false");
    await expect.poll(async () => (await meshCalls(page)).filter((c) => c.method === "clearRelay").length).toBe(1);

    // Without relaying there is no background relay to switch.
    await page.getByTestId("mesh-background-relay").click();
    await page.getByTestId("mesh-relay-switch").click();
    await expect(page.getByTestId("mesh-background-relay")).toBeDisabled();
    await expect(page.getByTestId("mesh-background-relay")).toHaveAttribute("aria-checked", "false");
  });

  test("a phone that has never been online says it is not ready, and Refresh now says why it failed", async ({ context, page }) => {
    const api = new MockApi({ directory: true });
    await api.install(context);
    await api.signIn(context);
    await nativeShell(context, "android");
    await meshServer(context, { reachable: () => false });
    await open(page);

    await expect(page.getByTestId("mesh-page")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("mesh-credential")).toContainText("None yet");
    await expect(page.getByTestId("mesh-pack")).toContainText("Never");
    await expect(page.getByTestId("mesh-state")).toHaveAttribute("data-state", "not-ready");
    await expect(page.getByTestId("mesh-state")).toContainText("Not ready");
    await page.getByTestId("mesh-refresh").click();
    // Exact: the toast's live region for screen readers repeats the title inside a longer sentence.
    await expect(page.getByText("Could not refresh", { exact: true })).toBeVisible();
  });
});
