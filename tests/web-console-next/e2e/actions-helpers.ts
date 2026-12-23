// What the up-actions specs share: a member in their own browser context with
// the real crypto module, over the in-process fake server (fake-up-routes.ts),
// and the few moves every one of them makes (enter, open a chat, say, open a
// bubble's menu). The same shapes as chat.spec.ts.
import { expect, type Browser, type BrowserContext, type Locator, type Page } from "@playwright/test";
import type { FakeUpNetwork } from "./fake-up-routes";
import type { FakePerson } from "./fake-up-server";
import { isCancelledModuleLoad, isCancelledByNavigation, isCancelledPrefetch, isScreenshotNoise } from "./engine-noise";

export const DESKTOP = { width: 1280, height: 800 };
export const HOME = "/w/harbour-street";

/** Console errors and uncaught exceptions, React's hydration errors among them. */
export function watch(page: Page): string[] {
  const problems: string[] = [];
  page.on("pageerror", (error) => {
    if (!isCancelledByNavigation(error.message)) problems.push(`pageerror: ${error.message}`);
  });
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    if (isScreenshotNoise(page, message.text()) || isCancelledModuleLoad(message.text()) || isCancelledPrefetch(message.text())) return;
    const url = message.location().url;
    if (/\/v1\/invitations\/mine$/.test(url)) return;
    // The device-list rule at work: a send to an unknown or stale list is refused with 409 and retried.
    if (/\/conversations\/cnv_[0-9a-f]{32}\/messages$/.test(url) && message.text().includes("409")) return;
    problems.push(`console: ${message.text()} (${url})`);
  });
  return problems;
}

export interface Member {
  context: BrowserContext;
  page: Page;
  problems: string[];
}

export async function member(browser: Browser, network: FakeUpNetwork, person: FakePerson, viewport = DESKTOP): Promise<Member> {
  const context = await browser.newContext({ viewport });
  await network.install(context, person);
  const page = await context.newPage();
  return { context, page, problems: watch(page) };
}

/** First run to the shell. */
export async function enter(page: Page): Promise<void> {
  await page.goto("/");
  await expect(page.getByTestId("first-run-notice")).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("first-run-continue").click();
  await expect(page.getByTestId("messenger-shell")).toBeVisible();
}

/** Open a chat with someone through New chat. */
export async function newChat(page: Page, name: string): Promise<void> {
  await page.getByTestId(page.viewportSize()!.width > 640 ? "new-chat" : "new-chat-fab").click();
  await page.getByTestId("new-chat-dialog").getByTestId("chat-row").filter({ hasText: name }).click();
  await expect(page.getByTestId("conversation-name")).toHaveText(name);
  await expect(page.getByTestId("composer-input")).toBeEnabled({ timeout: 15_000 });
}

export async function say(page: Page, text: string): Promise<void> {
  const input = page.getByTestId("composer-input");
  // A bubble menu that was just used ("Reply") hands the focus back to its button as it closes; on WebKit that
  // could land between filling the field and pressing Enter, and the key went to the button. Wait for it to be gone.
  await expect(page.getByRole("menu")).toHaveCount(0);
  await input.fill(text);
  await expect(input).toBeFocused();
  // Enter sends on a wide screen; on a phone it is a new line and the round button sends.
  if (page.viewportSize()!.width > 640) await input.press("Enter");
  else await page.getByTestId("composer-send").click();
  await expect(input).toHaveValue("");
}

export const bubble = (page: Page, text: string): Locator => page.getByTestId("bubble").filter({ hasText: text });
/** One's own bubbles only: a reply's quote repeats the text of what it quotes. */
export const ownBubble = (page: Page, text: string): Locator => page.locator('[data-testid="bubble"][data-mine="true"]').filter({ hasText: text });
export const row = (page: Page, name: string): Locator => page.getByTestId("chat-row").filter({ hasText: name });

/**
 * Open a bubble's menu (the chevron that shows on hover; a long press on a
 * phone opens the same menu). A menu that was just used may still be closing:
 * wait for it to go, and press the chevron only while no menu is open, so a
 * press is never the one that closes it again.
 */
export async function openMenu(page: Page, target: string | Locator): Promise<void> {
  const which = typeof target === "string" ? bubble(page, target) : target;
  const menu = page.getByRole("menu");
  await expect(menu).toHaveCount(0);
  await expect(async () => {
    if (!(await menu.isVisible())) {
      await which.hover();
      await which.getByTestId("bubble-menu").click();
    }
    await expect(menu).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
}

/** Open the composer's attach menu, the same careful way as a bubble's menu. */
export async function openAttachMenu(page: Page): Promise<void> {
  const menu = page.getByTestId("attach-menu");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(async () => {
    if (!(await menu.isVisible())) await page.getByTestId("attach-button").click();
    await expect(menu).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
}

/** No message text may be readable in anything the server was sent. */
export function expectNoPlaintext(network: FakeUpNetwork, texts: string[]): void {
  for (const send of network.server.sends) {
    for (const envelope of send.body.envelopes) {
      const bytes = Buffer.from(envelope.ciphertext, "base64").toString("latin1");
      for (const text of texts) expect(bytes).not.toContain(text);
    }
    const rest = JSON.stringify({ ...send.body, envelopes: send.body.envelopes.map((envelope) => ({ ...envelope, ciphertext: "" })) });
    for (const text of texts) expect(rest).not.toContain(text);
  }
}
