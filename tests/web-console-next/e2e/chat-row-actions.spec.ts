// up-flow FL-1: on a phone (390 px, touch) a chat row's actions are reached by
// a long-press and a swipe, drawn as each platform draws them; the hover
// button of a mouse is not there to take taps. The same actions are in contact
// info and group info. Real libsignal, in-process fake server.
import { expect, test, type Browser, type Locator, type Page } from "@playwright/test";
import { ASHA, BEN, FakeUpNetwork } from "./fake-up-routes";
import type { FakePerson } from "./fake-up-server";
import { isCancelledModuleLoad, isCancelledByNavigation, isCancelledPrefetch, isScreenshotNoise } from "./engine-noise";

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 800 };
const MIN_TARGET = 44;
const ANDROID_UA =
  "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36";
const IPHONE_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";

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

async function open(browser: Browser, network: FakeUpNetwork, person: FakePerson, options: { phone?: string } = {}) {
  const context = await browser.newContext(
    options.phone ? { viewport: PHONE, hasTouch: true, userAgent: options.phone } : { viewport: DESKTOP },
  );
  await network.install(context, person);
  const page = await context.newPage();
  const problems = watch(page);
  await page.goto("/");
  await expect(page.getByTestId("first-run-notice")).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("first-run-continue").click();
  await expect(page.getByTestId("messenger-shell")).toBeVisible();
  return { context, page, problems };
}

async function say(page: Page, text: string): Promise<void> {
  await page.getByTestId("composer-input").fill(text);
  await page.getByTestId("composer-send").click();
  await expect(page.getByTestId("bubble").filter({ hasText: text })).toBeVisible();
}

/** A finger on `target`: down, the moves (px from where it went down, with a pause before each), up. */
async function finger(target: Locator, moves: { dx: number; dy?: number; waitMs?: number }[], holdMs = 0): Promise<void> {
  await target.evaluate(
    async (element, { moves, holdMs }) => {
      const box = element.getBoundingClientRect();
      const x = box.left + box.width / 2;
      const y = box.top + box.height / 2;
      const fire = (type: string, dx: number, dy: number) =>
        element.dispatchEvent(
          new PointerEvent(type, {
            pointerId: 7,
            pointerType: "touch",
            isPrimary: true,
            bubbles: true,
            cancelable: true,
            clientX: x + dx,
            clientY: y + dy,
          }),
        );
      const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
      fire("pointerdown", 0, 0);
      if (holdMs) await pause(holdMs);
      let last = { dx: 0, dy: 0 };
      for (const move of moves) {
        await pause(move.waitMs ?? 16);
        last = { dx: move.dx, dy: move.dy ?? 0 };
        fire("pointermove", last.dx, last.dy);
      }
      await pause(16);
      fire("pointerup", last.dx, last.dy);
    },
    { moves, holdMs },
  );
}

const longPress = (target: Locator) => finger(target, [], 650);
const swipe = (target: Locator, dx: number) =>
  finger(target, [{ dx: dx / 8 }, { dx: dx / 3 }, { dx: (dx * 2) / 3 }, { dx }]);

async function sizes(locator: Locator): Promise<{ width: number; height: number }[]> {
  return locator.evaluateAll((elements) => elements.map((element) => {
    const box = element.getBoundingClientRect();
    return { width: Math.round(box.width), height: Math.round(box.height) };
  }));
}

test("FL-1 on an Android phone: long-press sheet, act-on-release swipes, mark as unread, delete, and the same actions in contact info", async ({ browser }) => {
  test.setTimeout(240_000);
  const network = new FakeUpNetwork();
  const asha = await open(browser, network, ASHA, { phone: ANDROID_UA });
  const ben = await open(browser, network, BEN);
  const page = asha.page;

  // Ben writes first, so Asha's list has a chat with an unread pill at its right edge.
  await ben.page.getByTestId("new-chat").click();
  await ben.page.getByTestId("new-chat-dialog").getByTestId("chat-row").filter({ hasText: "Asha Rao" }).click();
  await expect(ben.page.getByTestId("composer-input")).toBeEnabled({ timeout: 15_000 });
  await say(ben.page, "Hello Asha");

  const row = page.getByTestId("chat-list").getByTestId("chat-row").filter({ hasText: "Ben Okafor" });
  await expect(row).toBeVisible({ timeout: 20_000 });
  await expect(row.getByTestId("chat-row-unread")).toHaveText("1");
  await expect(page.getByTestId("chat-row-swipe")).toHaveAttribute("data-swipe-style", "android");

  // The mouse's hover button is not on a phone: nothing but the row is under a tap at the right edge.
  await expect(page.getByTestId("chat-row-menu")).toBeHidden();
  const box = (await row.boundingBox())!;
  const under = await page.evaluate(
    ([x, y]) => document.elementFromPoint(x!, y!)?.closest("[data-testid]")?.getAttribute("data-testid"),
    [box.x + box.width - 16, box.y + box.height / 2],
  );
  expect(["chat-row", "chat-row-unread"]).toContain(under);
  await row.click({ position: { x: box.width - 16, y: box.height / 2 } });
  await expect(page.getByTestId("composer-input")).toBeVisible();
  await page.getByTestId("back").click();
  await expect(row).toBeVisible();

  // Long-press: a sheet with the five actions, each a full-size touch target.
  await longPress(row);
  const sheet = page.getByTestId("chat-actions-sheet");
  await expect(sheet).toBeVisible();
  await expect(sheet.getByTestId("chat-actions-title")).toHaveText("Ben Okafor");
  await expect(sheet.locator("li button")).toHaveText(["Pin chat", "Mute notifications", "Archive chat", "Mark as unread", "Delete chat"]);
  for (const size of await sizes(sheet.locator("li button"))) expect(size.height).toBeGreaterThanOrEqual(MIN_TARGET);
  // The press did not open the chat behind the sheet.
  await expect(page.getByTestId("composer-input")).toHaveCount(0);
  await sheet.getByTestId("chat-sheet-pin").click();
  await expect(sheet).toBeHidden();
  await expect(row).toHaveAttribute("data-pinned", "true");
  await expect(row.getByTestId("chat-pinned")).toBeVisible();

  // Mark as unread: the row and the Chats tab show it; opening the chat clears it.
  await longPress(row);
  await expect(sheet.getByTestId("chat-sheet-pin")).toHaveText("Unpin chat");
  await sheet.getByTestId("chat-sheet-unread").click();
  await expect(row).toHaveAttribute("data-unread", "true");
  await expect(row.getByTestId("chat-row-unread")).toHaveAttribute("aria-label", "Marked as unread");
  await expect(page.getByTestId("tab-chats-badge")).toHaveText("1");
  await page.getByTestId("filter-unread").click();
  await expect(row).toBeVisible();
  await page.getByTestId("filter-all").click();
  await row.click();
  await expect(page.getByTestId("composer-input")).toBeVisible();
  await page.getByTestId("back").click();
  await expect(row).toHaveAttribute("data-unread", "false");
  await expect(page.getByTestId("tab-chats-badge")).toHaveCount(0);

  // A short drag is not a swipe: nothing happens, and the chat does not open.
  await swipe(row, -40);
  await expect(row).toBeVisible();
  await expect(page.getByTestId("composer-input")).toHaveCount(0);

  // Material: swiping right far enough and letting go unpins (the leading action is pin).
  await swipe(row, 170);
  await expect(row).toHaveAttribute("data-pinned", "false");

  // Swiping left archives; in Archived, the same swipe brings it back.
  await swipe(row, -170);
  await expect(page.getByTestId("archived-toggle")).toBeVisible();
  await expect(row).toHaveCount(0);
  await page.getByTestId("archived-toggle").click();
  await expect(row).toBeVisible();
  await swipe(row, -170);
  await expect(page.getByTestId("archived-toggle")).toHaveCount(0);
  await expect(row).toBeVisible();

  // The same actions in contact info, as rows of at least 44 px.
  await row.click();
  await page.getByTestId("conversation-header").click();
  const info = page.getByTestId("chat-actions-section");
  await expect(info).toBeVisible();
  await expect(info.locator("button")).toHaveText(["Pin chat", "Mute notifications", "Archive chat", "Mark as unread", "Delete chat"]);
  for (const size of await sizes(info.locator("button"))) expect(size.height).toBeGreaterThanOrEqual(MIN_TARGET);
  // Muting asks for how long (FL-2).
  await info.getByTestId("info-action-mute").click();
  await page.getByTestId("mute-always").click();
  await expect(info.getByTestId("info-action-mute")).toContainText("Unmute");

  // Delete chat asks first, then empties the chat here; Ben keeps his.
  await info.getByTestId("info-action-delete").click();
  const confirm = page.getByRole("dialog").filter({ hasText: "Delete this chat?" });
  await expect(confirm).toContainText("removed from this device and your linked devices. Ben Okafor keeps their copy.");
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await expect(confirm).toBeHidden();
  await info.getByTestId("info-action-delete").click();
  await confirm.getByRole("button", { name: "Delete chat" }).click();
  await expect(page.getByTestId("list-pane")).toBeVisible();
  await expect(row).toHaveCount(0);
  await expect(ben.page.getByTestId("bubble").filter({ hasText: "Hello Asha" })).toBeVisible();

  // It survives a reload (it is deleted, not hidden), and a new message brings the chat back with only that message.
  await page.reload();
  await expect(page.getByTestId("messenger-shell")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("chat-list")).toBeVisible();
  await expect(row).toHaveCount(0);
  await say(ben.page, "Back again");
  await expect(row).toBeVisible({ timeout: 20_000 });
  await expect(row.getByTestId("chat-row-preview")).toHaveText("Back again");
  await row.click();
  await expect(page.getByTestId("bubble")).toHaveText([/Back again/]);

  expect(asha.problems).toEqual([]);
  expect(ben.problems).toEqual([]);
  await asha.context.close();
  await ben.context.close();
});

test("FL-1 on an iPhone: a swipe reveals buttons that stay, and group info has the same actions", async ({ browser }) => {
  test.setTimeout(240_000);
  const network = new FakeUpNetwork();
  const asha = await open(browser, network, ASHA, { phone: IPHONE_UA });
  const ben = await open(browser, network, BEN);
  const page = asha.page;

  await ben.page.getByTestId("new-chat").click();
  await ben.page.getByTestId("new-chat-dialog").getByTestId("chat-row").filter({ hasText: "Asha Rao" }).click();
  await expect(ben.page.getByTestId("composer-input")).toBeEnabled({ timeout: 15_000 });
  await say(ben.page, "Hello Asha");

  const row = page.getByTestId("chat-list").getByTestId("chat-row").filter({ hasText: "Ben Okafor" });
  await expect(row).toBeVisible({ timeout: 20_000 });
  const wrap = page.getByTestId("chat-row-swipe");
  await expect(wrap).toHaveAttribute("data-swipe-style", "ios");
  await expect(page.getByTestId("chat-row-menu")).toBeHidden();

  // Swipe left: Archive stays open beside the row, a real button of touch size. The chat does not open.
  await swipe(row, -110);
  await expect(wrap).toHaveAttribute("data-revealed", "trailing");
  const archive = page.getByTestId("chat-swipe-archive");
  await expect(archive).toBeVisible();
  await expect(archive).toHaveText("Archive");
  for (const size of await sizes(archive)) {
    expect(size.width).toBeGreaterThanOrEqual(MIN_TARGET);
    expect(size.height).toBeGreaterThanOrEqual(MIN_TARGET);
  }
  await expect(page.getByTestId("composer-input")).toHaveCount(0);

  // A tap on the open row closes it instead of opening the chat.
  await finger(row, []);
  await expect(wrap).toHaveAttribute("data-revealed", "none");
  await expect(page.getByTestId("composer-input")).toHaveCount(0);

  // Swipe right: Pin and Mute.
  await swipe(row, 180);
  await expect(wrap).toHaveAttribute("data-revealed", "leading");
  await expect(page.getByTestId("chat-swipe-leading").locator("button")).toHaveText(["Pin", "Mute"]);
  await page.getByTestId("chat-swipe-mute").click();
  await expect(wrap).toHaveAttribute("data-revealed", "none");
  await page.getByTestId("mute-1w").click();
  await expect(row).toHaveAttribute("data-muted", "true");
  await expect(row.getByTestId("chat-muted")).toBeVisible();

  // Archive from the revealed button.
  await swipe(row, -110);
  await archive.click();
  await expect(page.getByTestId("archived-toggle")).toBeVisible();
  await expect(row).toHaveCount(0);

  // Long-press works here too, on the archived chat.
  await page.getByTestId("archived-toggle").click();
  await longPress(row);
  const sheet = page.getByTestId("chat-actions-sheet");
  await expect(sheet.locator("li button")).toHaveText(["Pin chat", "Unmute", "Unarchive", "Mark as read", "Delete chat"]);
  await sheet.getByTestId("chat-sheet-archive").click();
  await expect(page.getByTestId("archived-toggle")).toHaveCount(0);
  await expect(row).toBeVisible();

  // A group: its info screen has the same actions, and deleting the chat leaves the group.
  await page.getByTestId("new-chat-fab").click();
  await page.getByTestId("new-group-action").click();
  await page.getByTestId("group-member-option").filter({ hasText: "Ben Okafor" }).click();
  await page.getByTestId("group-next").click();
  await page.getByTestId("group-name-input").fill("Harbour Crew");
  await page.getByTestId("create-group-submit").click();
  await expect(page.getByTestId("conversation-name")).toHaveText("Harbour Crew", { timeout: 15_000 });
  await page.getByTestId("conversation-header").click();
  const info = page.getByTestId("chat-actions-section");
  await expect(info.locator("button")).toHaveText(["Pin chat", "Mute notifications", "Archive chat", "Mark as unread", "Delete chat"]);
  await info.getByTestId("info-action-pin").click();
  await expect(info.getByTestId("info-action-pin")).toHaveText("Unpin chat");
  await info.getByTestId("info-action-delete").click();
  const confirm = page.getByRole("dialog").filter({ hasText: "Delete this chat?" });
  await expect(confirm).toContainText("You stay in the group");
  await confirm.getByRole("button", { name: "Delete chat" }).click();
  await expect(page.getByTestId("list-pane")).toBeVisible();
  const group = page.getByTestId("chat-list").getByTestId("chat-row").filter({ hasText: "Harbour Crew" });
  await expect(group).toHaveCount(0);
  // Ben is still in it with Asha, and what he writes brings it back for her.
  const bensGroup = ben.page.getByTestId("chat-list").getByTestId("chat-row").filter({ hasText: "Harbour Crew" });
  await ben.page.goto("/");
  await expect(bensGroup).toBeVisible({ timeout: 20_000 });
  await bensGroup.click();
  await expect(ben.page.getByTestId("group-subtitle")).toHaveText("2 members");
  await say(ben.page, "Anyone here?");
  await expect(group).toBeVisible({ timeout: 20_000 });

  expect(asha.problems).toEqual([]);
  expect(ben.problems).toEqual([]);
  await asha.context.close();
  await ben.context.close();
});

test("FL-1 with a real finger (Chromium): the browser's own touch events long-press and swipe a row", async ({ browser, browserName }) => {
  test.skip(browserName !== "chromium", "CDP touch input is Chromium's");
  test.setTimeout(180_000);
  const network = new FakeUpNetwork();
  const asha = await open(browser, network, ASHA, { phone: ANDROID_UA });
  const ben = await open(browser, network, BEN);
  const page = asha.page;

  await ben.page.getByTestId("new-chat").click();
  await ben.page.getByTestId("new-chat-dialog").getByTestId("chat-row").filter({ hasText: "Asha Rao" }).click();
  await expect(ben.page.getByTestId("composer-input")).toBeEnabled({ timeout: 15_000 });
  await say(ben.page, "Hello Asha");
  const row = page.getByTestId("chat-list").getByTestId("chat-row").filter({ hasText: "Ben Okafor" });
  await expect(row).toBeVisible({ timeout: 20_000 });

  const cdp = await asha.context.newCDPSession(page);
  const box = (await row.boundingBox())!;
  const x = Math.round(box.x + box.width / 2);
  const y = Math.round(box.y + box.height / 2);
  const touch = (type: "touchStart" | "touchMove" | "touchEnd", px?: number, timestamp?: number) =>
    cdp.send("Input.dispatchTouchEvent", { type, touchPoints: px === undefined ? [] : [{ x: px, y }], ...(timestamp === undefined ? {} : { timestamp }) });

  // Held still: the sheet, not the browser's menu for a link, and not the chat.
  await touch("touchStart", x);
  await page.waitForTimeout(800);
  await touch("touchEnd");
  await expect(page.getByTestId("chat-actions-sheet")).toBeVisible();
  await expect(page.getByTestId("composer-input")).toHaveCount(0);
  await page.getByTestId("chat-sheet-pin").click();
  await expect(row).toHaveAttribute("data-pinned", "true");

  // Dragged left, held, and let go: archived. The events carry their own times, so the drag is the
  // same drag however busy the machine is, and it ends at rest. A finger lifted while still moving
  // starts a fling, and Chromium does not turn a tap into a click while a fling runs: on a slow
  // machine the tap on "Archived" below landed inside it and opened nothing.
  const t0 = Date.now() / 1000 + 1;
  await touch("touchStart", x, t0);
  let at = t0;
  for (const dx of [20, 60, 110, 170]) {
    at += 0.03;
    await touch("touchMove", x - dx, at);
  }
  await touch("touchMove", x - 170, at + 0.3);
  await touch("touchEnd", undefined, at + 0.33);
  await expect(page.getByTestId("archived-toggle")).toBeVisible();
  await expect(row).toHaveCount(0);

  // A plain tap still opens a chat.
  await page.getByTestId("archived-toggle").tap();
  // The tap was a click: the archived chats are showing, which is what the next tap depends on.
  await expect(page.getByTestId("archived-back")).toBeVisible();
  await row.tap();
  await expect(page.getByTestId("composer-input")).toBeVisible();

  expect(asha.problems).toEqual([]);
  await asha.context.close();
  await ben.context.close();
});
