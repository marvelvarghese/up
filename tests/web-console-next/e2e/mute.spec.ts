// up-flow FL-2: muting a chat asks for how long (8 hours, 1 week, always),
// tells the server, which then sends no push for that chat, and ends with an
// unmute. Real libsignal, in-process fake server that decides pushes the way
// messaging-worker does.
import { expect, test, type Browser, type Locator, type Page } from "@playwright/test";
import { ASHA, BEN, FakeUpNetwork } from "./fake-up-routes";
import type { FakePerson } from "./fake-up-server";
import { isCancelledModuleLoad, isCancelledByNavigation, isCancelledPrefetch, isScreenshotNoise } from "./engine-noise";

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 800 };
const HOUR = 3_600_000;

function watch(page: Page): string[] {
  const problems: string[] = [];
  page.on("pageerror", (error) => {
    if (!isCancelledByNavigation(error.message)) problems.push(`pageerror: ${error.message}`);
  });
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    if (isScreenshotNoise(page, message.text()) || isCancelledModuleLoad(message.text()) || isCancelledPrefetch(message.text())) return;
    const url = message.location().url;
    if (/\/v1\/invitations\/mine$/.test(url)) return;
    if (/\/conversations\/cnv_[0-9a-f]{32}\/messages$/.test(url) && message.text().includes("409")) return;
    problems.push(`console: ${message.text()} (${url})`);
  });
  return problems;
}

async function enter(page: Page): Promise<void> {
  await page.goto("/");
  await expect(page.getByTestId("first-run-notice")).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("first-run-continue").click();
  await expect(page.getByTestId("messenger-shell")).toBeVisible();
}

async function open(browser: Browser, network: FakeUpNetwork, person: FakePerson, phone: boolean) {
  const context = await browser.newContext(phone ? { viewport: PHONE, hasTouch: true } : { viewport: DESKTOP });
  await network.install(context, person);
  const page = await context.newPage();
  const problems = watch(page);
  await enter(page);
  return { context, page, problems };
}

async function say(page: Page, text: string): Promise<void> {
  await page.getByTestId("composer-input").fill(text);
  await page.getByTestId("composer-send").click();
  await expect(page.getByTestId("bubble").filter({ hasText: text })).toBeVisible();
}

async function longPress(target: Locator): Promise<void> {
  await target.evaluate(async (element) => {
    const box = element.getBoundingClientRect();
    const at = { clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 };
    const fire = (type: string) =>
      element.dispatchEvent(new PointerEvent(type, { pointerId: 7, pointerType: "touch", isPrimary: true, bubbles: true, cancelable: true, ...at }));
    fire("pointerdown");
    await new Promise((resolve) => setTimeout(resolve, 650));
    fire("pointerup");
  });
}

test("FL-2: mute for 8 hours from the sheet; the server is told and sends no push; unmute brings the push back", async ({ browser }) => {
  test.setTimeout(240_000);
  const network = new FakeUpNetwork();
  const server = network.server;
  const asha = await open(browser, network, ASHA, true);
  const ben = await open(browser, network, BEN, false);
  let page = asha.page;

  await ben.page.getByTestId("new-chat").click();
  await ben.page.getByTestId("new-chat-dialog").getByTestId("chat-row").filter({ hasText: "Asha Rao" }).click();
  await expect(ben.page.getByTestId("composer-input")).toBeEnabled({ timeout: 15_000 });
  await say(ben.page, "Hello Asha");

  const rowOn = (p: Page) => p.getByTestId("chat-list").getByTestId("chat-row").filter({ hasText: "Ben Okafor" });
  let row = rowOn(page);
  await expect(row).toBeVisible({ timeout: 20_000 });
  const conversationId = (await row.getAttribute("data-conversation-id"))!;
  const muteKey = `${ASHA.userId}:${conversationId}`;

  // The sheet's Mute asks for how long: three choices, each a full-size target.
  await longPress(row);
  await page.getByTestId("chat-sheet-mute").click();
  const dialog = page.getByTestId("mute-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.locator("li button")).toHaveText(["8 hours", "1 week", "Always"]);
  for (const height of await dialog.locator("li button").evaluateAll((buttons) => buttons.map((b) => b.getBoundingClientRect().height))) {
    expect(height).toBeGreaterThanOrEqual(44);
  }
  // Nothing is muted until a choice is made.
  await expect(row).toHaveAttribute("data-muted", "false");
  expect(server.mutes.has(muteKey)).toBe(false);

  const before = Date.now();
  await dialog.getByTestId("mute-8h").click();
  await expect(dialog).toBeHidden();
  await expect(row).toHaveAttribute("data-muted", "true");
  await expect(row.getByTestId("chat-muted")).toHaveAttribute("aria-label", /^Muted until /);

  // The server holds the conversation's id and an end time eight hours on, and nothing else.
  await expect.poll(() => server.mutes.get(muteKey)).toBeTruthy();
  const until = Date.parse(server.mutes.get(muteKey)!);
  expect(until).toBeGreaterThanOrEqual(before + 8 * HOUR - 1000);
  expect(until).toBeLessThanOrEqual(Date.now() + 8 * HOUR + 1000);
  // Ben is not told, and muted nothing himself.
  expect(server.isMuted(BEN.userId, conversationId)).toBe(false);

  // The mute outlasts a reload: it is in the device's store.
  await page.reload();
  await expect(page.getByTestId("messenger-shell")).toBeVisible({ timeout: 30_000 });
  row = rowOn(page);
  await expect(row).toHaveAttribute("data-muted", "true");

  // Asha closes the app. Ben writes: the message is stored for her device, and no push is sent.
  await page.close();
  await expect.poll(() => [...server.sockets.keys()].filter((id) => server.devices.get(id)?.userId === ASHA.userId)).toEqual([]);
  server.pushes.length = 0;
  await say(ben.page, "Are you around?");
  const ashaDevice = [...server.devices.values()].find((device) => device.userId === ASHA.userId)!;
  await expect.poll(() => server.mailboxes.get(ashaDevice.id)!.length).toBeGreaterThan(0);
  expect(server.pushes.filter((push) => push.userId === ASHA.userId)).toEqual([]);

  // She comes back: both of Ben's messages are there, unread (she never opened the chat), and it is still muted.
  page = await asha.context.newPage();
  const problems = watch(page);
  await page.goto("/");
  await expect(page.getByTestId("messenger-shell")).toBeVisible({ timeout: 30_000 });
  row = rowOn(page);
  await expect(row.getByTestId("chat-row-unread")).toHaveText("2", { timeout: 20_000 });
  await expect(row).toHaveAttribute("data-muted", "true");

  // Contact info says until when, and unmutes without asking.
  await row.click();
  await page.getByTestId("conversation-header").click();
  const info = page.getByTestId("chat-actions-section");
  await expect(info.getByTestId("info-mute-until")).toHaveText(/^Muted until /);
  await info.getByTestId("info-action-mute").click();
  await expect(page.getByTestId("mute-dialog")).toHaveCount(0);
  await expect(info.getByTestId("info-action-mute")).toHaveText("Mute notifications");
  await expect.poll(() => server.mutes.has(muteKey)).toBe(false);

  // Muted for good this time, then unmuted on the server as another device of hers would:
  // the next time the app syncs, the chat is unmuted here too.
  await info.getByTestId("info-action-mute").click();
  await page.getByTestId("mute-always").click();
  await expect(info.getByTestId("info-mute-until")).toHaveText("Muted");
  await expect.poll(() => server.mutes.get(muteKey)).toBe("forever");
  server.mutes.delete(muteKey);
  await page.reload();
  await expect(page.getByTestId("messenger-shell")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("chat-actions-section").getByTestId("info-action-mute")).toHaveText("Mute notifications", { timeout: 20_000 });

  // Closed again, not muted: this time the push goes out.
  await page.close();
  await expect.poll(() => [...server.sockets.keys()].filter((id) => server.devices.get(id)?.userId === ASHA.userId)).toEqual([]);
  server.pushes.length = 0;
  await say(ben.page, "One more");
  await expect.poll(() => server.pushes.filter((push) => push.userId === ASHA.userId).length).toBe(1);

  expect(asha.problems).toEqual([]);
  expect(problems).toEqual([]);
  expect(ben.problems).toEqual([]);
  await asha.context.close();
  await ben.context.close();
});
