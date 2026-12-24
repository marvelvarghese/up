// up-reach RC-5: Settings → Appearance. A person picks a text size and a chat
// background; the whole app's text follows, the chat's background changes for
// the theme it was picked for, and both are still there after a reload. The
// choice lives on the device: no request carries it.
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { ASHA, BEN, FakeUpNetwork } from "./fake-up-routes";
import { HOME, bubble, enter, member, newChat, say } from "./actions-helpers";

const px = (page: Page, selector: string, property: string) =>
  page.evaluate(([s, p]) => parseFloat(getComputedStyle(document.querySelector(s!)!).getPropertyValue(p!)), [selector, property]);
const threadColour = (page: Page) => page.evaluate(() => getComputedStyle(document.querySelector('[data-testid="thread"]')!).backgroundColor);

test("RC-5: text size and chat background are chosen in Settings, apply everywhere, and stay after a reload", async ({ browser }) => {
  const network = new FakeUpNetwork();
  const asha = await member(browser, network, ASHA);
  const ben = await member(browser, network, BEN);
  await asha.page.emulateMedia({ colorScheme: "light" });
  await enter(asha.page);
  await enter(ben.page);
  await newChat(asha.page, "Ben Okafor");
  await say(asha.page, "How big is this?");
  await expect(bubble(asha.page, "How big is this?")).toBeVisible();

  const page = asha.page;
  const wide = page.viewportSize()!.width > 640;
  const root = () => px(page, "html", "font-size");
  const text = () => px(page, '[data-testid="bubble"]', "font-size");
  const time = () => px(page, '[data-testid="bubble-time"]', "font-size");
  const before = { root: await root(), text: await text(), time: await time(), colour: await threadColour(page) };
  // By default nothing is set: the root is whatever the browser's own size is.
  expect(await page.evaluate(() => document.documentElement.getAttribute("data-up-text"))).toBeNull();
  expect(before.root).toBe(16);

  await page.goto(`${HOME}/settings/appearance`);
  await expect(page.getByTestId("text-size-default")).toHaveAttribute("aria-checked", "true");
  await page.getByTestId("text-size-large").click();
  await expect(page.getByTestId("text-size-large")).toHaveAttribute("aria-checked", "true");
  expect(await root()).toBeCloseTo(before.root * 1.15, 1);
  // A background for each theme; only the light one shows now.
  await page.getByTestId("chat-bg-light-sand").click();
  await page.getByTestId("chat-bg-dark-ink").click();
  await expect(page.getByTestId("chat-bg-light-sand")).toHaveAttribute("aria-checked", "true");
  // The page still passes axe with the bigger text and the choices drawn.
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);

  // Back in the chat, after a full reload: bigger text everywhere (the message and the small print
  // alike, which were pixel sizes) and the sand background.
  await page.goto(HOME);
  await page.getByTestId("chat-row").filter({ hasText: "Ben Okafor" }).click();
  await expect(bubble(page, "How big is this?")).toBeVisible({ timeout: 20_000 });
  expect(await root()).toBeCloseTo(before.root * 1.15, 1);
  expect(await text()).toBeCloseTo(before.text * 1.15, 1);
  expect(await time()).toBeCloseTo(before.time * 1.15, 1);
  expect(await threadColour(page)).not.toBe(before.colour);
  const sand = await threadColour(page);
  // Controls are sized in rem too: they grow with the text, so a bigger label still fits its button.
  if (wide) expect(await px(page, '[data-testid="new-chat"]', "width")).toBeCloseTo(36 * 1.15, 0);

  // The dark theme has its own: switching theme switches background, without choosing again.
  await page.emulateMedia({ colorScheme: "dark" });
  await expect.poll(() => threadColour(page)).not.toBe(sand);
  const ink = await threadColour(page);
  await page.emulateMedia({ colorScheme: "light" });
  await expect.poll(() => threadColour(page)).toBe(sand);
  expect(ink).not.toBe(before.colour);

  // Default again: the attributes go, and so does the stored choice.
  await page.goto(`${HOME}/settings/appearance`);
  await page.getByTestId("text-size-default").click();
  await page.getByTestId("chat-bg-light-default").click();
  await page.getByTestId("chat-bg-dark-default").click();
  expect(await root()).toBe(before.root);
  expect(await page.evaluate(() => window.localStorage.getItem("up.appearance.v1"))).toBeNull();

  // Nothing about any of this went to the server.
  const sent = JSON.stringify(network.server.sends) + JSON.stringify([...network.server.conversations.values()]);
  expect(sent).not.toContain("up.appearance");
  expect(sent).not.toContain("sand");
  expect(network.unhandled).toEqual([]);
  expect(asha.problems).toEqual([]);
  await asha.context.close();
  await ben.context.close();
});
