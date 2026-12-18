// UP-22: on a phone, every icon button people tap in the chat list and a
// chat is at least 44 × 44 px, Apple's and Google's minimum touch target.
import { expect, test, type Page } from "@playwright/test";
import { ASHA, BEN, FakeUpNetwork } from "./fake-up-routes";

const PHONE = { width: 390, height: 844 };
const MIN = 44;

async function tooSmall(page: Page, selector: string): Promise<string[]> {
  return page.locator(selector).evaluateAll((elements, min) => {
    return elements
      .filter((element) => (element as HTMLElement).offsetParent !== null)
      .map((element) => {
        const box = element.getBoundingClientRect();
        const name = element.getAttribute("aria-label") ?? element.getAttribute("data-testid") ?? element.textContent?.trim() ?? element.tagName;
        return box.width < min - 0.5 || box.height < min - 0.5 ? `${name}: ${Math.round(box.width)}×${Math.round(box.height)}` : null;
      })
      .filter((problem): problem is string => problem !== null);
  }, MIN);
}

test("icon buttons on a phone are at least 44 px", async ({ browser }) => {
  test.setTimeout(120_000);
  const network = new FakeUpNetwork();
  const context = await browser.newContext({ viewport: PHONE, hasTouch: true });
  await network.install(context, ASHA);
  const other = await browser.newContext({ viewport: PHONE });
  await network.install(other, BEN);
  const page = await context.newPage();
  const ben = await other.newPage();

  for (const p of [page, ben]) {
    await p.goto("/");
    await expect(p.getByTestId("first-run-notice")).toBeVisible({ timeout: 30_000 });
    await p.getByTestId("first-run-continue").click();
    await expect(p.getByTestId("messenger-shell")).toBeVisible();
  }

  // The chat list's header.
  expect(await tooSmall(page, '[data-testid="list-pane"] header button, [data-testid="list-pane"] header a')).toEqual([]);

  // A chat: the back arrow and the composer's buttons, with and without text.
  await page.getByTestId("new-chat-fab").click();
  await page.getByTestId("new-chat-dialog").getByTestId("chat-row").filter({ hasText: "Ben Okafor" }).click();
  await expect(page.getByTestId("composer-input")).toBeEnabled({ timeout: 15_000 });
  const chatButtons = '[data-testid="back"], [data-testid="composer"] button';
  expect(await tooSmall(page, chatButtons)).toEqual([]);
  await page.getByTestId("composer-input").fill("Hi");
  await expect(page.getByTestId("composer-send")).toBeVisible();
  expect(await tooSmall(page, chatButtons)).toEqual([]);

  // The tab bar's three tabs (UP-23), from the settings menu, which is one of them.
  await page.getByTestId("back").click();
  await page.getByTestId("open-settings").click();
  await expect(page.getByTestId("settings-menu")).toBeVisible();
  expect(await tooSmall(page, '[data-testid="tab-bar"] a')).toEqual([]);

  await context.close();
  await other.close();
});
