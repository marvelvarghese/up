import { expect, test, type Browser, type Page } from "@playwright/test";
import { ASHA, BEN, FakeUpNetwork } from "./fake-up-routes";
import type { FakePerson } from "./fake-up-server";
import { isCancelledByNavigation, isCancelledModuleLoad, isCancelledPrefetch, isScreenshotNoise } from "./engine-noise";

// up-media MD-8: the picker has every emoji, by category, with search,
// recents and skin tones, loaded from the app itself; and a reaction can be
// any emoji, with the quick six still one tap away.

function watch(page: Page): { problems: string[]; hosts: Set<string> } {
  const problems: string[] = [];
  const hosts = new Set<string>();
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (/^https?:$/.test(url.protocol)) hosts.add(url.hostname);
  });
  page.on("pageerror", (error) => {
    if (!isCancelledByNavigation(error.message)) problems.push(`pageerror: ${error.message}`);
  });
  page.on("console", (message) => {
    if (message.type() !== "error" || isScreenshotNoise(page, message.text())) return;
    // Leaving a page cancels what it was still loading, and two engines say so (see engine-noise.ts).
    if (isCancelledPrefetch(message.text()) || isCancelledModuleLoad(message.text())) return;
    if (/\/v1\/invitations\/mine$/.test(message.location().url)) return;
    if (/\/conversations\/cnv_[0-9a-f]{32}\/messages$/.test(message.location().url) && message.text().includes("409")) return;
    problems.push(`console: ${message.text()}`);
  });
  return { problems, hosts };
}

async function member(browser: Browser, network: FakeUpNetwork, person: FakePerson) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await network.install(context, person);
  const page = await context.newPage();
  const watched = watch(page);
  await page.goto("/");
  await expect(page.getByTestId("first-run-notice")).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("first-run-continue").click();
  await expect(page.getByTestId("messenger-shell")).toBeVisible();
  return { context, page, ...watched };
}

test("MD-8: every emoji by category, search, recents and skin tones; a reaction can be any emoji", async ({ browser }) => {
  test.setTimeout(180_000);
  const network = new FakeUpNetwork();
  const asha = await member(browser, network, ASHA);
  const ben = await member(browser, network, BEN);
  const page = asha.page;
  await page.getByTestId("new-chat").click();
  await page.getByTestId("new-chat-dialog").getByTestId("chat-row").filter({ hasText: "Ben Okafor" }).click();
  const composer = page.getByTestId("composer-input");
  await expect(composer).toBeEnabled({ timeout: 15_000 });

  // --- The picker: the whole set, by category.
  await page.getByTestId("emoji-button").click();
  const picker = page.getByTestId("emoji-picker");
  await expect(picker).toHaveAttribute("data-ready", "true", { timeout: 15_000 });
  await expect(picker.getByRole("tab")).toHaveCount(9);
  await expect(picker.getByTestId("emoji-recent").getByRole("button", { name: "🎉" })).toBeVisible();
  await expect(picker.getByTestId("emoji-category-smileys")).toHaveAttribute("aria-selected", "true");
  let total = 0;
  for (const id of ["smileys", "people", "nature", "food", "travel", "activities", "objects", "symbols", "flags"]) {
    await picker.getByTestId(`emoji-category-${id}`).click();
    await expect(picker.getByTestId(`emoji-category-${id}`)).toHaveAttribute("aria-selected", "true");
    total += await picker.getByTestId("emoji-category").getByTestId("emoji-option").count();
  }
  expect(total).toBeGreaterThan(1850);
  await expect(picker.getByTestId("emoji-category").getByRole("button", { name: "🇯🇵" })).toHaveAttribute("title", "flag: Japan");

  // --- Search by name; what is picked goes into the message.
  const search = picker.getByTestId("emoji-search");
  await search.fill("pinata");
  await expect(picker.getByTestId("emoji-results").getByTestId("emoji-option")).toHaveCount(1);
  await picker.getByTestId("emoji-results").getByRole("button", { name: "🪅" }).click();
  await expect(composer).toHaveValue("🪅");
  await search.fill("zzzzqq");
  await expect(picker.getByTestId("emoji-no-results")).toBeVisible();

  // --- Skin tone: chosen once, applied to what has one, and remembered.
  await picker.getByTestId("emoji-tone-3").click();
  await expect(picker.getByTestId("emoji-tone-3")).toHaveAttribute("aria-checked", "true");
  await search.fill("waving hand");
  await picker.getByTestId("emoji-results").getByRole("button", { name: "👋🏽" }).click();
  await expect(composer).toHaveValue("🪅👋🏽");
  await search.fill("grinning face");
  await expect(picker.getByTestId("emoji-results").getByTestId("emoji-option").first()).toHaveText("😀"); // no skin, no tone

  // --- Recents: what was just used comes first.
  await search.fill("");
  const recent = picker.getByTestId("emoji-recent").getByTestId("emoji-option");
  await expect(recent.nth(0)).toHaveText("👋🏽");
  await expect(recent.nth(1)).toHaveText("🪅");
  await expect(recent.nth(0)).toHaveAttribute("title", "waving hand");

  // --- The keyboard: arrows move through the grid, Escape closes.
  await recent.nth(0).focus();
  await page.keyboard.press("ArrowRight");
  await expect(recent.nth(1)).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(recent.nth(9)).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(recent.nth(8)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(picker).toHaveCount(0);
  // Reopened: the tone and the recents are as they were left.
  await page.getByTestId("emoji-button").click();
  await expect(picker.getByTestId("emoji-tone-3")).toHaveAttribute("aria-checked", "true");
  await expect(picker.getByTestId("emoji-recent").getByTestId("emoji-option").nth(0)).toHaveText("👋🏽");
  await page.keyboard.press("Escape");

  // Nothing came from anywhere but the app and its API.
  for (const host of asha.hosts) expect(host === "localhost" || /^up-api-edge-[a-z]+\.[a-z0-9-]+\.workers\.dev$/.test(host)).toBe(true);
  expect(network.blocked).toEqual([]);

  await page.getByTestId("composer-send").click();
  await expect(page.getByTestId("bubble-text")).toContainText("🪅👋🏽");

  // --- Ben reacts with an emoji that is not one of the six.
  await expect(ben.page.getByTestId("chat-row").filter({ hasText: "Asha Rao" })).toBeVisible({ timeout: 20_000 });
  await ben.page.getByTestId("chat-row").filter({ hasText: "Asha Rao" }).click();
  const bubble = ben.page.getByTestId("bubble");
  await expect(bubble.getByTestId("bubble-text")).toContainText("🪅👋🏽", { timeout: 20_000 });
  await bubble.hover();
  await bubble.getByTestId("bubble-menu").click();
  const quick = ben.page.getByTestId("reaction-picker");
  await expect(quick.getByTestId("reaction-option")).toHaveCount(6);
  await quick.getByTestId("reaction-more").click();
  const dialog = ben.page.getByTestId("reaction-emoji-dialog");
  await expect(dialog.getByTestId("emoji-picker")).toHaveAttribute("data-ready", "true", { timeout: 15_000 });
  await dialog.getByTestId("emoji-search").fill("otter");
  await dialog.getByTestId("emoji-results").getByRole("button", { name: "🦦" }).click();
  await expect(dialog).toHaveCount(0);
  const pill = ben.page.getByTestId("reaction-pill");
  await expect(pill).toHaveText("🦦");
  await expect(pill).toHaveAttribute("data-mine", "true");
  await expect(asha.page.getByTestId("reaction-pill")).toHaveText("🦦", { timeout: 20_000 });

  // --- The six quick ones are still one tap from the menu.
  await bubble.hover();
  await bubble.getByTestId("bubble-menu").click();
  await ben.page.getByTestId("reaction-picker").getByRole("button", { name: "React with 👍" }).click();
  await expect(pill).toHaveText("👍");
  await expect(asha.page.getByTestId("reaction-pill")).toHaveText("👍", { timeout: 20_000 });

  expect(asha.problems).toEqual([]);
  expect(ben.problems).toEqual([]);
  expect(network.unhandled).toEqual([]);
  await asha.context.close();
  await ben.context.close();
});
