// up-flow FL-5: a chat with unread messages opens at an "Unread messages"
// divider above the first of them; a button returns to the latest and says
// how many are still unread below; and the sender sees "read" for the
// messages that were actually on screen, not for a fixed newest page.
import { expect, test, type Page } from "@playwright/test";
import { ASHA, BEN, FakeUpNetwork } from "./fake-up-routes";
import { isCancelledByNavigation, isCancelledPrefetch, isScreenshotNoise } from "./engine-noise";

const DESKTOP = { width: 1280, height: 800 };
const UNREAD = 90;

function watch(page: Page): string[] {
  const problems: string[] = [];
  page.on("pageerror", (error) => {
    if (!isCancelledByNavigation(error.message)) problems.push(`pageerror: ${error.message}`);
  });
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    if (isScreenshotNoise(page, message.text()) || isCancelledPrefetch(message.text())) return;
    const url = message.location().url;
    if (/\/v1\/invitations\/mine$/.test(url)) return;
    if (/\/conversations\/cnv_[0-9a-f]{32}\/messages$/.test(url) && message.text().includes("409")) return;
    problems.push(`console: ${message.text()} (${url})`);
  });
  return problems;
}

async function enter(page: Page): Promise<void> {
  await page.goto("/");
  await page.getByTestId("first-run-continue").click({ timeout: 30_000 });
  await expect(page.getByTestId("messenger-shell")).toBeVisible();
}

async function say(page: Page, text: string): Promise<void> {
  await page.getByTestId("composer-input").fill(text);
  await page.getByTestId("composer-send").click();
  await expect(page.getByTestId("composer-input")).toHaveValue("");
}

const bubble = (page: Page, text: string) => page.getByTestId("bubble").filter({ hasText: text });
/** The tick state of one of the sender's own messages. */
const ticks = (page: Page, text: string) => bubble(page, text).getByTestId("ticks");

test("FL-5: the unread divider, the way back to the latest with its count, and read receipts for what was shown", async ({ browser }) => {
  test.setTimeout(300_000);
  const network = new FakeUpNetwork();
  const benContext = await browser.newContext({ viewport: DESKTOP });
  await network.install(benContext, BEN);
  const ben = await benContext.newPage();
  const benProblems = watch(ben);
  await enter(ben);
  const context = await browser.newContext({ viewport: DESKTOP });
  await network.install(context, ASHA);
  const page = await context.newPage();
  const problems = watch(page);
  await enter(page);

  // A few messages that Asha reads, then she leaves the chat.
  await ben.getByTestId("new-chat").click();
  await ben.getByTestId("new-chat-dialog").getByTestId("chat-row").filter({ hasText: "Asha Rao" }).click();
  await expect(ben.getByTestId("composer-input")).toBeEnabled({ timeout: 15_000 });
  for (const text of ["Old one.", "Old two.", "Old three."]) await say(ben, text);
  const row = page.getByTestId("chat-list").getByTestId("chat-row").filter({ hasText: "Ben Okafor" });
  await expect(row).toBeVisible({ timeout: 20_000 });
  await row.click();
  await expect(bubble(page, "Old three.")).toBeVisible();
  // All three were unread: the divider is above the first, and with everything on screen there is no way-back button.
  await expect(page.getByTestId("unread-divider")).toHaveCount(1);
  await expect(page.getByTestId("unread-divider")).toBeInViewport();
  await expect(page.getByTestId("jump-to-latest")).toHaveCount(0);
  await expect(ticks(ben, "Old three.")).toHaveAttribute("data-status", "read");
  await page.getByTestId("open-settings").click();
  await expect(page.getByTestId("settings-menu")).toBeVisible();

  // Ninety arrive while she is elsewhere: more than the page a chat opens with.
  for (let n = 1; n <= UNREAD; n++) await say(ben, `Unread ${n}.`);
  await expect(ticks(ben, `Unread ${UNREAD}.`)).toHaveAttribute("data-status", "delivered", { timeout: 30_000 });
  // To the list with no chat open. (Going back in history would land on the chat itself, which opens it:
  // whether the row still showed its count then depended on which happened first.)
  await page.goto("/");
  await expect(page.getByTestId("messenger-shell")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("conversation-name")).toHaveCount(0);
  await expect(row.getByTestId("chat-row-unread")).toHaveText(String(UNREAD), { timeout: 30_000 });

  // The chat opens at the divider, which sits above the first unread message, under the last one read.
  await row.click();
  const divider = page.getByTestId("unread-divider");
  await expect(divider).toBeVisible();
  await expect(divider).toHaveText("Unread messages");
  await expect(divider).toBeInViewport();
  await expect(bubble(page, "Unread 1.")).toBeInViewport();
  await expect(bubble(page, `Unread ${UNREAD}.`)).not.toBeInViewport();
  const order = await page.evaluate(() => {
    const list = document.querySelector('[data-testid="messages"]')!;
    const all = Array.from(list.querySelectorAll('[data-testid="unread-divider"], [data-testid="bubble"]'));
    const at = all.findIndex((element) => element.getAttribute("data-testid") === "unread-divider");
    return { before: all[at - 1]?.textContent ?? "", after: all[at + 1]?.textContent ?? "", dividers: all.filter((e) => e.getAttribute("data-testid") === "unread-divider").length };
  });
  expect(order.dividers).toBe(1);
  expect(order.before).toContain("Old three.");
  expect(order.after).toContain("Unread 1.");

  // The way back to the latest says how many unread messages are still below the screen.
  const jump = page.getByTestId("jump-to-latest");
  await expect(jump).toBeVisible();
  const count = page.getByTestId("jump-to-latest-count");
  await expect(count).toBeVisible();
  const visibleUnread = await page.evaluate(() => {
    const scroller = document.querySelector('[data-testid="messages"]')!.parentElement!.getBoundingClientRect();
    return Array.from(document.querySelectorAll('[data-testid="bubble"]')).filter((element) => {
      const box = element.getBoundingClientRect();
      return /Unread \d+\./.test(element.textContent ?? "") && box.top >= scroller.top && box.bottom <= scroller.bottom;
    }).length;
  });
  expect(visibleUnread).toBeGreaterThan(3);
  expect(visibleUnread).toBeLessThan(40);
  // What is fully on screen has been seen; a bubble half in view at the edge may or may not count yet.
  await expect.poll(async () => Number(await count.textContent())).toBeLessThanOrEqual(UNREAD - visibleUnread);
  expect(Number(await count.textContent())).toBeGreaterThanOrEqual(UNREAD - visibleUnread - 2);
  await expect(jump).toHaveAttribute("aria-label", /^\d+ unread messages below$/);

  // Read receipts follow what was shown. The first unread message is older than the newest page
  // (which opening the chat has always covered): it is read because it is on screen.
  await expect(ticks(ben, "Unread 1.")).toHaveAttribute("data-status", "read", { timeout: 20_000 });
  await expect(ticks(ben, `Unread ${UNREAD}.`)).toHaveAttribute("data-status", "read");
  // One between the two, never on screen and not in the newest page, is still only delivered.
  const middle = `Unread ${visibleUnread + 4}.`;
  expect(visibleUnread + 4).toBeLessThanOrEqual(UNREAD - 60);
  await expect(bubble(page, middle)).not.toBeInViewport();
  await expect(ticks(ben, middle)).toHaveAttribute("data-status", "delivered");

  // The button goes to the latest; at the end it is gone, and the divider stays where it was.
  await jump.click();
  await expect(bubble(page, `Unread ${UNREAD}.`)).toBeInViewport();
  await expect(jump).toHaveCount(0);
  await expect(divider).toHaveCount(1);
  // Skipped over, not shown: still not read.
  await expect(ticks(ben, middle)).toHaveAttribute("data-status", "delivered");

  // Scrolled up, the button is back, with no count now that the latest have been seen.
  const scroller = page.getByTestId("messages").locator("..");
  await scroller.evaluate((element) => {
    element.scrollTop -= 900;
  });
  await expect(jump).toBeVisible();
  await expect(count).toHaveCount(0);
  await expect(jump).toHaveAttribute("aria-label", "Go to the latest messages");

  // Reading back up to the skipped message shows it, and then the sender sees it read.
  await bubble(page, middle).scrollIntoViewIfNeeded();
  await expect(bubble(page, middle)).toBeInViewport();
  await expect(ticks(ben, middle)).toHaveAttribute("data-status", "read", { timeout: 20_000 });

  // A message that arrives while she is reading further up is counted on the button, and the thread stays put.
  await say(ben, "And one more.");
  await expect(count).toHaveText("1", { timeout: 20_000 });
  await expect(jump).toHaveAttribute("aria-label", "1 unread message below");
  await expect(bubble(page, middle)).toBeInViewport();
  await jump.click();
  await expect(bubble(page, "And one more.")).toBeInViewport();
  await expect(jump).toHaveCount(0);

  // Leaving and coming back: nothing is unread, so no divider.
  await page.getByTestId("open-settings").click();
  await expect(page.getByTestId("settings-menu")).toBeVisible();
  await page.goBack();
  await row.click();
  await expect(bubble(page, "And one more.")).toBeInViewport();
  await expect(divider).toHaveCount(0);

  expect(problems).toEqual([]);
  expect(benProblems).toEqual([]);
  await context.close();
  await benContext.close();
});
