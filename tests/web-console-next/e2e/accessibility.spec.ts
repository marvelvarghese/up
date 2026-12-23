// up-reach RC-4: Up for someone who does not see the screen, or does not use
// a pointer. Two members chat; the test checks what a screen reader is told,
// that the thread can be walked with the keyboard, that a full-screen viewer
// keeps focus inside and gives it back, and runs axe (WCAG 2.2 A and AA) on
// the main screens in both themes.
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { ASHA, BEN, FakeUpNetwork } from "./fake-up-routes";
import { HOME, bubble, enter, member, newChat, say } from "./actions-helpers";

const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

/** axe's violations on the page as it is now, as short lines a failure can be read from. */
async function violations(page: Page): Promise<string[]> {
  const results = await new AxeBuilder({ page }).withTags(WCAG).analyze();
  return results.violations.flatMap((violation) =>
    violation.nodes.map((node) => `${violation.id} (${violation.impact}): ${node.target.join(" ")} — ${node.failureSummary?.split("\n")[1]?.trim() ?? ""}`),
  );
}

test("RC-4: new messages and typing are announced; the thread is walked by keyboard; a viewer traps and restores focus", async ({ browser }) => {
  const network = new FakeUpNetwork();
  const asha = await member(browser, network, ASHA);
  const ben = await member(browser, network, BEN);
  await enter(asha.page);
  await enter(ben.page);
  await newChat(asha.page, "Ben Okafor");
  await say(asha.page, "First from Asha");
  await expect(bubble(ben.page, "First from Asha")).toHaveCount(0);
  await ben.page.getByTestId("chat-row").filter({ hasText: "Asha Rao" }).click();
  await expect(bubble(ben.page, "First from Asha")).toBeVisible({ timeout: 20_000 });

  // The live regions are in the page before anything is said, polite, and say nothing yet.
  const messages = ben.page.getByTestId("message-announcer");
  const typing = ben.page.getByTestId("typing-announcer");
  for (const region of [messages, typing]) {
    await expect(region).toHaveAttribute("aria-live", "polite");
    await expect(region).toHaveAttribute("role", "status");
  }
  await expect(messages).toHaveText("");

  // Asha types: Ben's screen reader is told who; then the message itself is read out, with its sender.
  await asha.page.getByTestId("composer-input").pressSequentially("Second");
  await expect(typing).toHaveText("Asha Rao is typing…", { timeout: 15_000 });
  await asha.page.getByTestId("composer-input").fill("");
  await say(asha.page, "Second from Asha");
  await expect(messages).toHaveText(/^Asha Rao: Second from Asha/, { timeout: 20_000 });
  // Ben's own message is not announced back to him.
  await say(ben.page, "Reply from Ben");
  await expect(bubble(ben.page, "Reply from Ben")).toBeVisible();
  await expect(messages).toHaveText(/^Asha Rao: Second from Asha/);

  // The thread takes focus and the arrow keys walk the messages, newest first from the bottom.
  const thread = ben.page.getByTestId("thread");
  await expect(thread).toHaveAttribute("tabindex", "0");
  await thread.focus();
  await ben.page.keyboard.press("ArrowUp");
  await expect(bubble(ben.page, "Reply from Ben")).toBeFocused();
  await ben.page.keyboard.press("ArrowUp");
  await expect(bubble(ben.page, "Second from Asha")).toBeFocused();
  await ben.page.keyboard.press("Home");
  await expect(bubble(ben.page, "First from Asha")).toBeFocused();
  await ben.page.keyboard.press("End");
  await expect(bubble(ben.page, "Reply from Ben")).toBeFocused();
  // Enter on a message opens what can be done with it; Escape gives focus back to the thread's side.
  await ben.page.keyboard.press("Enter");
  await expect(ben.page.getByRole("menu")).toBeVisible();
  await ben.page.keyboard.press("Escape");
  await expect(ben.page.getByRole("menu")).toHaveCount(0);

  // A full-screen viewer: focus goes in, Tab stays in, Escape closes, focus returns to what opened it.
  await ben.page.goto(`${HOME}/status`);
  await ben.page.getByTestId("status-new-text").click();
  const composer = ben.page.getByTestId("status-composer");
  await expect(composer).toBeVisible();
  await expect(composer).toHaveAttribute("role", "dialog");
  await expect.poll(() => composer.evaluate((node) => node.contains(document.activeElement))).toBe(true);
  for (let i = 0; i < 12; i++) {
    await ben.page.keyboard.press("Tab");
    expect(await composer.evaluate((node) => node.contains(document.activeElement))).toBe(true);
  }
  await expect(composer.getByRole("button", { name: "Close" })).toBeVisible();
  await ben.page.keyboard.press("Escape");
  await expect(composer).toHaveCount(0);
  await expect(ben.page.getByTestId("status-new-text")).toBeFocused();

  expect(network.unhandled).toEqual([]);
  expect(asha.problems).toEqual([]);
  expect(ben.problems).toEqual([]);
  await asha.context.close();
  await ben.context.close();
});

for (const theme of ["light", "dark"] as const) {
  test(`RC-4: axe finds nothing on the chat list, a chat, Status and Settings (${theme})`, async ({ browser }) => {
    const network = new FakeUpNetwork();
    const asha = await member(browser, network, ASHA);
    const ben = await member(browser, network, BEN);
    for (const one of [asha, ben]) {
      await one.page.emulateMedia({ colorScheme: theme });
      await one.page.addInitScript((value) => window.localStorage.setItem("theme", value), theme);
    }
    await enter(asha.page);
    await enter(ben.page);
    await newChat(asha.page, "Ben Okafor");
    await say(asha.page, "Hello Ben, are you there?");
    await ben.page.getByTestId("chat-row").filter({ hasText: "Asha Rao" }).click();
    await expect(bubble(ben.page, "Hello Ben, are you there?")).toBeVisible({ timeout: 20_000 });
    await say(ben.page, "I am. A longer answer, so both kinds of bubble are on the screen.");
    await expect(bubble(asha.page, "I am. A longer answer")).toBeVisible({ timeout: 20_000 });
    expect(await ben.page.evaluate(() => document.documentElement.classList.contains("dark"))).toBe(theme === "dark");

    // A chat open beside the chat list: names, times, ticks, the composer.
    expect(await violations(ben.page)).toEqual([]);
    expect(await violations(asha.page)).toEqual([]);
    // Status, and Settings.
    await ben.page.goto(`${HOME}/status`);
    await expect(ben.page.getByTestId("status-new-text")).toBeVisible({ timeout: 20_000 });
    expect(await violations(ben.page)).toEqual([]);
    await ben.page.goto(`${HOME}/settings`);
    await expect(ben.page.getByTestId("settings-link-about")).toBeVisible({ timeout: 20_000 });
    expect(await violations(ben.page)).toEqual([]);

    await asha.context.close();
    await ben.context.close();
  });
}
