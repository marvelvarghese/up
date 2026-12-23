// up-flow FL-6: the web app opens with no network. Load it once, cut the
// network, reload: the chats and their messages are there, a chat opens, and
// a message written now waits and goes out when the network is back. Real
// libsignal, in-process fake server, the app's real service worker.
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { ASHA, BEN, FakeUpNetwork } from "./fake-up-routes";
import { isCancelledByNavigation, isCancelledPrefetch, isScreenshotNoise } from "./engine-noise";

const DESKTOP = { width: 1280, height: 800 };

/** Problems that are not the network being away: offline, failed requests are the point. */
function watch(page: Page, state: { offline: boolean }): string[] {
  const problems: string[] = [];
  page.on("pageerror", (error) => {
    if (!isCancelledByNavigation(error.message)) problems.push(`pageerror: ${error.message}`);
  });
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    if (isScreenshotNoise(page, message.text()) || isCancelledPrefetch(message.text())) return;
    const url = message.location().url;
    if (/\/v1\/invitations\/mine$/.test(url)) return;
    // The first send to a chat learns the other side's devices from a 409: the protocol, not a problem.
    if (/\/conversations\/cnv_[0-9a-f]{32}\/messages$/.test(url) && message.text().includes("409")) return;
    // With no network, a file the worker does not hold is answered 504 by the worker (it never rejects).
    if (state.offline && /ERR_INTERNET_DISCONNECTED|ERR_FAILED|NetworkError|Failed to fetch|WebSocket|status of 504/i.test(message.text())) return;
    problems.push(`console: ${message.text()} (${url})`);
  });
  return problems;
}

/** No network at all: the browser says so, and nothing is answered, the fake API included. */
async function cutNetwork(context: BrowserContext, state: { offline: boolean }, off: boolean): Promise<void> {
  state.offline = off;
  await context.setOffline(off);
}

/** Every static file this page loaded is in the worker's keeping, and so is the page. */
async function everythingKept(page: Page): Promise<boolean> {
  return page.evaluate(async () => {
    if (!navigator.serviceWorker.controller) return false;
    const names = await caches.keys();
    const pages = names.find((name) => name.startsWith("up-pages-"));
    const files = names.find((name) => name.startsWith("up-static-"));
    if (!pages || !files) return false;
    if ((await (await caches.open(pages)).keys()).length === 0) return false;
    const cache = await caches.open(files);
    const loaded = (performance.getEntriesByType("resource") as PerformanceResourceTiming[])
      .map((entry) => new URL(entry.name))
      .filter((url) => url.origin === location.origin && url.pathname.startsWith("/_next/static/"));
    if (loaded.length === 0) return false;
    for (const url of loaded) if (!(await cache.match(url.href))) return false;
    return true;
  });
}

test("FL-6: with no network the app opens, shows its chats and messages, and queues what is written", async ({ browser, browserName }, testInfo) => {
  // The WebKit projects run with service workers blocked (see playwright.config.ts): there is no worker to test there.
  test.skip(browserName === "webkit", "service workers are blocked in the WebKit projects");
  // Firefox: the only way this harness can take the network away is `setOffline`, which there is the
  // browser's own "Work Offline" switch. With it on, Firefox refuses a navigation itself
  // (NS_ERROR_OFFLINE) before the service worker is asked, which is not what a device with no
  // signal does; and outside Chromium the harness cannot fail the worker's own requests instead.
  // The worker's behaviour with no network is covered engine-independently in flow-offline.test.ts.
  test.skip(browserName === "firefox", "Firefox's Work Offline mode refuses navigations before the service worker is asked");
  test.setTimeout(240_000);
  const network = new FakeUpNetwork();
  const state = { offline: false };
  const context = await browser.newContext({ viewport: testInfo.project.use.viewport ?? DESKTOP });
  await network.install(context, ASHA);
  // Registered last, so asked first: with the network cut, the fake API does not answer either.
  await context.route(
    (url) => state.offline && !/^(localhost|127\.0\.0\.1)$/.test(url.hostname),
    (route) => route.abort("internetdisconnected"),
  );
  const benContext = await browser.newContext({ viewport: DESKTOP });
  await network.install(benContext, BEN);
  const ben = await benContext.newPage();
  await ben.goto("/");
  await ben.getByTestId("first-run-continue").click({ timeout: 30_000 });
  await expect(ben.getByTestId("messenger-shell")).toBeVisible();
  await benContext.close();

  const page = await context.newPage();
  const problems = watch(page, state);
  await page.goto("/");
  await page.getByTestId("first-run-continue").click({ timeout: 30_000 });
  await expect(page.getByTestId("messenger-shell")).toBeVisible();

  await page.getByTestId("new-chat").click();
  await page.getByTestId("new-chat-dialog").getByTestId("chat-row").filter({ hasText: "Ben Okafor" }).click();
  await expect(page.getByTestId("conversation-name")).toHaveText("Ben Okafor");
  await expect(page.getByTestId("composer-input")).toBeEnabled({ timeout: 15_000 });
  await page.getByTestId("composer-input").fill("Before the tunnel.");
  await page.getByTestId("composer-send").click();
  await expect(page.getByTestId("bubble").filter({ hasText: "Before the tunnel." })).toBeVisible();
  const stored = () => network.server.sends.filter((send) => !(send.body as { ephemeral?: boolean }).ephemeral).length;
  await expect.poll(stored).toBe(1);

  // The first visit installed the worker; it has kept this page and the files the page loaded.
  await expect.poll(() => everythingKept(page), { timeout: 30_000 }).toBe(true);
  const chatUrl = page.url();
  // A deployed build keeps every file of the build from its published list (/up-build.json),
  // checked by hash. This local build publishes none, so the files a worker thread loads (the
  // crypto worker and its WebAssembly) are kept the first time the service worker sees them
  // asked for: one more visit with the network on.
  await page.reload();
  await expect(page.getByTestId("messenger-shell")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("bubble").filter({ hasText: "Before the tunnel." })).toBeVisible();
  await expect.poll(() => everythingKept(page), { timeout: 30_000 }).toBe(true);

  // What the worker kept of the app's pages is the workspace's page alone: no chat's address, nobody's id.
  const keptPages = await page.evaluate(async () => {
    const names = (await caches.keys()).filter((name) => name.startsWith("up-pages-"));
    const keys = await Promise.all(names.map(async (name) => (await (await caches.open(name)).keys()).map((request) => new URL(request.url).pathname)));
    return keys.flat();
  });
  expect(keptPages).toEqual([new URL(chatUrl).pathname.split("/").slice(0, 3).join("/")]);

  // No network. The app opens all the same, at the chat it was on.
  await cutNetwork(context, state, true);
  await page.reload();
  await expect(page.getByTestId("messenger-shell")).toBeVisible({ timeout: 30_000 });
  expect(page.url()).toBe(chatUrl);
  await expect(page.getByTestId("conversation-name")).toHaveText("Ben Okafor");
  await expect(page.getByTestId("bubble").filter({ hasText: "Before the tunnel." })).toBeVisible();

  // The list is there, and moving between it and a chat works with nothing but the device.
  await page.goto(new URL("/", chatUrl).href);
  await expect(page.getByTestId("messenger-shell")).toBeVisible({ timeout: 30_000 });
  const row = page.getByTestId("chat-list").getByTestId("chat-row").filter({ hasText: "Ben Okafor" });
  await expect(row).toBeVisible();
  await row.click();
  await expect(page.getByTestId("conversation-name")).toHaveText("Ben Okafor");
  await expect(page.getByTestId("bubble").filter({ hasText: "Before the tunnel." })).toBeVisible();

  // Written offline: shown at once, sent to nobody yet.
  await page.getByTestId("composer-input").fill("Written in the tunnel.");
  await page.getByTestId("composer-send").click();
  await expect(page.getByTestId("bubble").filter({ hasText: "Written in the tunnel." })).toBeVisible();
  await page.waitForTimeout(1500);
  expect(stored()).toBe(1);

  // The network is back: the message goes out without being written again.
  await cutNetwork(context, state, false);
  await expect.poll(stored, { timeout: 60_000 }).toBe(2);

  expect(problems).toEqual([]);
  expect(network.unhandled).toEqual([]);
  await context.close();
});
