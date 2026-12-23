// up-reach RC-2 and RC-3: Up in the device's language or the one chosen in
// Settings, changed without a reload, and laid out from right to left in
// Arabic. The pictures of the main screens in Arabic that the design folder
// holds are made here.
import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { ASHA, BEN, FakeUpNetwork } from "./fake-up-routes";
import { HOME, bubble, enter, member, newChat, ownBubble, say } from "./actions-helpers";
import { violations } from "./axe";
import { screenshot } from "./engine-noise";

const SHOTS = path.join(path.dirname(fileURLToPath(import.meta.url)), ".screenshots", "rc3-arabic");
const PHONE = { width: 390, height: 844 };

const box = async (locator: Locator) => (await locator.boundingBox())!;
const middle = async (locator: Locator) => {
  const { x, width } = await box(locator);
  return x + width / 2;
};
async function choose(page: Page, id: string): Promise<void> {
  await page.getByTestId(`language-${id}`).click();
}

test("RC-2: the language is the device's, and Settings changes it at once and keeps it", async ({ browser }) => {
  const network = new FakeUpNetwork();
  // A device in Mexican Spanish: signed out, the first page is already in Spanish.
  const visitor = await browser.newContext({ locale: "es-MX" });
  const landing = await visitor.newPage();
  await landing.goto("/login");
  await expect(landing.locator("html")).toHaveAttribute("lang", "es");
  await expect(landing.locator("html")).toHaveAttribute("dir", "ltr");
  await expect(landing.getByText("Welcome to Up")).toHaveCount(0);
  await visitor.close();

  const asha = await member(browser, network, ASHA);
  await enter(asha.page);
  await asha.page.goto(`${HOME}/settings/language`);
  await expect(asha.page.getByTestId("language-device")).toHaveAttribute("aria-checked", "true");
  await expect(asha.page.getByTestId("settings-link-about")).toContainText("About");
  await asha.page.evaluate(() => Object.assign(window, { samePage: true }));
  for (const id of ["hi", "ml", "es", "ar"]) {
    await choose(asha.page, id);
    await expect(asha.page.locator("html")).toHaveAttribute("lang", id);
    await expect(asha.page.getByTestId(`language-${id}`)).toHaveAttribute("aria-checked", "true");
    await expect(asha.page.getByTestId("settings-link-about")).not.toContainText("About");
  }
  // The same page all along, and the choice is there after a reload.
  expect(await asha.page.evaluate(() => (window as { samePage?: boolean }).samePage)).toBe(true);
  await asha.page.reload();
  await expect(asha.page.getByTestId("language-ar")).toHaveAttribute("aria-checked", "true", { timeout: 20_000 });
  await expect(asha.page.locator("html")).toHaveAttribute("dir", "rtl");
  // Back to the device's.
  await choose(asha.page, "device");
  await expect(asha.page.locator("html")).toHaveAttribute("lang", "en");
  await expect(asha.page.getByTestId("settings-link-about")).toContainText("About");
  expect(asha.problems).toEqual([]);
  await asha.context.close();
});

for (const [size, viewport] of [["desktop", undefined], ["phone", PHONE]] as const) {
  test(`RC-3: in Arabic the app mirrors, and a message keeps its own direction (${size})`, async ({ browser }) => {
    mkdirSync(SHOTS, { recursive: true });
    const shot = (page: Page, name: string) => screenshot(page, { path: path.join(SHOTS, `${size}-${name}.png`), animations: "disabled" });
    const network = new FakeUpNetwork();
    const asha = await member(browser, network, ASHA);
    const ben = await member(browser, network, BEN, viewport);
    await ben.page.addInitScript(() => window.localStorage.setItem("up.language", "ar"));
    await enter(asha.page);
    await enter(ben.page);
    await expect(ben.page.locator("html")).toHaveAttribute("dir", "rtl");
    await newChat(asha.page, "Ben Okafor");
    await say(asha.page, "Shall we meet at the quay at 6?");
    await ben.page.getByTestId("chat-row").filter({ hasText: "Asha Rao" }).click();
    await expect(bubble(ben.page, "Shall we meet")).toBeVisible({ timeout: 20_000 });
    await say(ben.page, "نعم، نلتقي عند الرصيف (Pier 4) الساعة 6!");
    await expect(bubble(asha.page, "Pier 4")).toBeVisible({ timeout: 20_000 });

    // One's own bubbles are on the left and the other person's on the right; in English it is the other way.
    const own = ownBubble(ben.page, "Pier 4");
    const theirs = bubble(ben.page, "Shall we meet");
    expect(await middle(own)).toBeLessThan(await middle(theirs));
    expect(await middle(ownBubble(asha.page, "Shall we meet"))).toBeGreaterThan(await middle(bubble(asha.page, "Pier 4")));
    // The words of each message run their own way in both apps, and the time sits where the last line ends.
    for (const page of [asha.page, ben.page]) {
      await expect(bubble(page, "Pier 4").getByTestId("bubble-text")).toHaveCSS("direction", "rtl");
      await expect(bubble(page, "Shall we meet").getByTestId("bubble-text")).toHaveCSS("direction", "ltr");
      const english = bubble(page, "Shall we meet");
      expect(await middle(english.getByTestId("bubble-time"))).toBeGreaterThan(await middle(english));
      const arabic = bubble(page, "Pier 4");
      expect(await middle(arabic.getByTestId("bubble-time"))).toBeLessThan(await middle(arabic));
    }
    // The composer: what sends is on the left of what is written.
    await ben.page.getByTestId("composer-input").fill("ثم");
    expect(await middle(ben.page.getByTestId("composer-send"))).toBeLessThan(await middle(ben.page.getByTestId("composer-input")));
    await ben.page.getByTestId("composer-input").fill("");
    if (size === "desktop") {
      expect(await middle(ben.page.getByTestId("list-pane"))).toBeGreaterThan(await middle(ben.page.getByTestId("detail-pane")));
      expect(await violations(ben.page)).toEqual([]);
    }
    // Nothing hangs over an edge.
    expect(await ben.page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    await shot(ben.page, "chat");

    for (const [name, address, ready] of [
      ["chats", HOME, "chat-row"],
      // A phone has the round button in place of the one in the header.
      ["status", `${HOME}/status`, size === "phone" ? "status-fab-text" : "status-new-text"],
      ["settings", `${HOME}/settings`, "settings-link-about"],
      ["language", `${HOME}/settings/language`, "language-panel"],
    ] as const) {
      await ben.page.goto(address);
      await expect(ben.page.getByTestId(ready).first()).toBeVisible({ timeout: 20_000 });
      expect(await ben.page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
      await shot(ben.page, name);
    }
    // Every language's name starts where the list does, whichever way it is written.
    for (const id of ["en", "hi", "ar"]) {
      await expect(ben.page.getByTestId(`language-${id}`).locator("[lang]")).toHaveCSS("text-align", "right");
    }
    expect(network.unhandled).toEqual([]);
    expect(ben.problems).toEqual([]);
    await asha.context.close();
    await ben.context.close();
  });
}
