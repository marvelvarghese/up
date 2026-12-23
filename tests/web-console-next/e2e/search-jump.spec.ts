// up-flow FL-4: a chat has its own search with older and newer; a result from
// the list's search opens the chat at the message and highlights it; and a
// quote jumps to its original even when that is not loaded, loading what lies
// between. Real libsignal, in-process fake server, a history of well over one
// page so the old messages really are not loaded.
import { expect, test, type Page } from "@playwright/test";
import { ASHA, BEN, FakeUpNetwork } from "./fake-up-routes";
import { isCancelledModuleLoad, isCancelledByNavigation, isCancelledPrefetch, isScreenshotNoise } from "./engine-noise";

const DESKTOP = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 844 };
const FILLERS = 90;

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
  await page.getByTestId("first-run-continue").click({ timeout: 30_000 });
  await expect(page.getByTestId("messenger-shell")).toBeVisible();
}

async function say(page: Page, text: string): Promise<void> {
  await page.getByTestId("composer-input").fill(text);
  await page.getByTestId("composer-send").click();
  await expect(page.getByTestId("composer-input")).toHaveValue("");
}

const bubble = (page: Page, text: string) => page.getByTestId("bubble").filter({ hasText: text });

test("FL-4: search inside a chat, a global result that lands on its message, and a quote whose original is not loaded", async ({ browser }) => {
  test.setTimeout(300_000);
  const network = new FakeUpNetwork();
  const other = await browser.newContext({ viewport: DESKTOP });
  await network.install(other, BEN);
  const ben = await other.newPage();
  await enter(ben);
  const context = await browser.newContext({ viewport: DESKTOP });
  await network.install(context, ASHA);
  const page = await context.newPage();
  const problems = watch(page);
  await enter(page);

  // A history longer than the page a chat opens with: the first message, then ninety more.
  await page.getByTestId("new-chat").click();
  await page.getByTestId("new-chat-dialog").getByTestId("chat-row").filter({ hasText: "Ben Okafor" }).click();
  await expect(page.getByTestId("composer-input")).toBeEnabled({ timeout: 15_000 });
  await say(page, "The harbour meeting is at nine");
  await expect(bubble(page, "The harbour meeting is at nine")).toBeVisible();
  for (let n = 1; n <= FILLERS; n++) await say(page, n === 45 ? "Bring the harbour keys, number 45." : `Filler number ${n}.`);
  await expect(bubble(page, `Filler number ${FILLERS}.`)).toBeVisible({ timeout: 30_000 });

  // A reload opens the chat on its newest page: the first message is not loaded.
  await page.reload();
  await expect(page.getByTestId("messenger-shell")).toBeVisible({ timeout: 30_000 });
  await expect(bubble(page, `Filler number ${FILLERS}.`)).toBeVisible({ timeout: 20_000 });
  await expect(bubble(page, "The harbour meeting is at nine")).toHaveCount(0);
  const loadedAtFirst = await page.getByTestId("bubble").count();
  expect(loadedAtFirst).toBeLessThanOrEqual(60);

  // Search inside the chat: two messages match; it opens on the newer one and steps to the older.
  await page.getByTestId("thread-search-open").click();
  const search = page.getByTestId("thread-search");
  await expect(search.getByTestId("thread-search-input")).toBeFocused();
  await search.getByTestId("thread-search-input").fill("HARBOUR");
  await expect(search.getByTestId("thread-search-count")).toHaveText("1 of 2");
  const keys = bubble(page, "Bring the harbour keys, number 45.");
  await expect(keys).toHaveAttribute("data-highlighted", "true");
  await expect(keys).toBeInViewport();
  await expect(search.getByTestId("thread-search-newer")).toBeDisabled();

  await search.getByTestId("thread-search-older").click();
  await expect(search.getByTestId("thread-search-count")).toHaveText("2 of 2");
  // The original itself: the reply made further down quotes its text.
  const first = bubble(page, "The harbour meeting is at nine").filter({ hasNotText: "See you there" });
  await expect(first).toHaveAttribute("data-highlighted", "true");
  await expect(first).toBeInViewport();
  await expect(search.getByTestId("thread-search-older")).toBeDisabled();
  // What lies between the two was loaded with it: every message, in order, none skipped.
  const numbers = (await page.getByTestId("bubble").allTextContents())
    .map((text) => /(?:Filler number|keys, number) (\d+)\./.exec(text)?.[1])
    .filter((n): n is string => Boolean(n))
    .map(Number);
  expect(numbers).toEqual(Array.from({ length: FILLERS }, (_, i) => i + 1));

  await search.getByTestId("thread-search-newer").click();
  await expect(search.getByTestId("thread-search-count")).toHaveText("1 of 2");
  await expect(keys).toBeInViewport();
  // The highlight is a moment's: it goes by itself.
  await expect(first).not.toHaveAttribute("data-highlighted", "true");

  // Nothing matches: it says so, and the buttons have nowhere to go.
  await search.getByTestId("thread-search-input").fill("zebra crossing");
  await expect(search.getByTestId("thread-search-count")).toHaveText("No matches");
  await expect(search.getByTestId("thread-search-older")).toBeDisabled();
  await search.getByTestId("thread-search-input").press("Escape");
  await expect(search).toHaveCount(0);

  // Reply to the first message (it is on screen after the search), so the quote is at the end of the chat.
  await page.getByTestId("thread-search-open").click();
  await page.getByTestId("thread-search-input").fill("harbour meeting");
  await expect(page.getByTestId("thread-search-count")).toHaveText("1 of 1");
  await expect(first).toBeInViewport();
  await page.getByTestId("thread-search-close").click();
  await first.hover();
  await first.getByTestId("bubble-menu").click();
  await page.getByTestId("menu-reply").click();
  await expect(page.getByTestId("reply-preview")).toBeVisible();
  // The menu closes a moment after Reply is chosen and hands the focus back to its button.
  await expect(page.getByTestId("menu-reply")).toHaveCount(0);
  await expect(first.getByTestId("bubble-menu")).toBeFocused();
  await say(page, "See you there");
  const reply = bubble(page, "See you there");
  await expect(reply).toBeInViewport();

  // Reload: only the newest page again. The quote in the reply jumps to its original, which is not loaded.
  await page.reload();
  await expect(page.getByTestId("messenger-shell")).toBeVisible({ timeout: 30_000 });
  await expect(reply).toBeVisible({ timeout: 20_000 });
  await expect(first).toHaveCount(0);
  await reply.getByTestId("bubble-quote").click();
  await expect(first).toHaveAttribute("data-highlighted", "true");
  await expect(first).toBeInViewport();
  await expect(reply).not.toBeInViewport();

  // The list's search: a message result opens the chat at that message, not at the bottom.
  await page.reload();
  await expect(page.getByTestId("messenger-shell")).toBeVisible({ timeout: 30_000 });
  await expect(reply).toBeVisible({ timeout: 20_000 });
  await page.getByTestId("chat-search").fill("harbour keys");
  const hit = page.getByTestId("search-message-hit").filter({ hasText: "Bring the harbour keys, number 45" });
  await expect(hit).toBeVisible();
  await hit.click();
  await expect(keys).toHaveAttribute("data-highlighted", "true");
  await expect(keys).toBeInViewport();
  await expect(reply).not.toBeInViewport();

  expect(problems).toEqual([]);
  await context.close();
  await other.close();
});

// The phone starts at phone size: the iPhone project does not change its layout when a page is resized.
test("FL-4 on a phone: a search result opens the chat already at its message, and a new message does not pull the thread away", async ({ browser }) => {
  test.setTimeout(300_000);
  const network = new FakeUpNetwork();
  const other = await browser.newContext({ viewport: DESKTOP });
  await network.install(other, BEN);
  const ben = await other.newPage();
  await enter(ben);
  const context = await browser.newContext({ viewport: PHONE });
  await network.install(context, ASHA);
  const page = await context.newPage();
  const problems = watch(page);
  await enter(page);

  // A history longer than the page a chat opens with.
  await page.getByTestId("new-chat").click();
  await page.getByTestId("new-chat-dialog").getByTestId("chat-row").filter({ hasText: "Ben Okafor" }).click();
  await expect(page.getByTestId("composer-input")).toBeEnabled({ timeout: 15_000 });
  await say(page, "The harbour meeting is at nine");
  await expect(bubble(page, "The harbour meeting is at nine")).toBeVisible();
  for (let n = 1; n <= FILLERS; n++) await say(page, `Filler number ${n}.`);
  await expect(bubble(page, `Filler number ${FILLERS}.`)).toBeVisible({ timeout: 30_000 });

  // The list and the chat are separate screens: from the list, the result opens the chat at the message.
  await page.getByTestId("back").click();
  await expect(page.getByTestId("detail-pane")).toBeHidden();
  await page.reload();
  await expect(page.getByTestId("messenger-shell")).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("chat-search").fill("harbour meeting");
  const hit = page.getByTestId("search-message-hit").filter({ hasText: "The harbour meeting is at nine" });
  await expect(hit).toBeVisible({ timeout: 20_000 });
  await hit.click();
  const first = bubble(page, "The harbour meeting is at nine");
  await expect(first).toHaveAttribute("data-highlighted", "true");
  await expect(first).toBeInViewport();

  // A new message from Ben does not pull the thread away from what is being read.
  await ben.getByTestId("chat-list").getByTestId("chat-row").filter({ hasText: "Asha Rao" }).click();
  await expect(ben.getByTestId("composer-input")).toBeEnabled({ timeout: 15_000 });
  await say(ben, "Ben says hello");
  await expect(page.getByTestId("new-messages-pill")).toBeVisible({ timeout: 20_000 });
  await expect(first).toBeInViewport();
  await page.getByTestId("new-messages-pill").click();
  await expect(bubble(page, "Ben says hello")).toBeInViewport();

  expect(problems).toEqual([]);
  await context.close();
  await other.close();
});
