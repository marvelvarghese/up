// up-flow FL-8: on a computer the common actions have keys. Search, search in
// the chat, a new chat, the next and previous chat, mute, archive, editing
// the last message, and the list of shortcuts itself (`?`, and its page in
// Settings). Real libsignal, in-process fake server.
import { expect, test, type Page } from "@playwright/test";
import { ASHA, BEN, CHIARA, FakeUpNetwork } from "./fake-up-routes";
import { isCancelledByNavigation, isCancelledPrefetch, isScreenshotNoise } from "./engine-noise";

const DESKTOP = { width: 1280, height: 800 };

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

async function startChat(page: Page, name: string, text: string): Promise<void> {
  await page.getByTestId("new-chat").click();
  await page.getByTestId("new-chat-dialog").getByTestId("chat-row").filter({ hasText: name }).click();
  await expect(page.getByTestId("conversation-name")).toHaveText(name);
  await expect(page.getByTestId("composer-input")).toBeEnabled({ timeout: 15_000 });
  await page.getByTestId("composer-input").fill(text);
  await page.getByTestId("composer-send").click();
  await expect(page.getByTestId("bubble").filter({ hasText: text })).toBeVisible();
}

test("FL-8: the keys for search, a new chat, moving between chats, mute, archive, editing, and the list of them", async ({ browser }, testInfo) => {
  test.skip(testInfo.project.name.startsWith("mobile-"), "keyboard shortcuts are for a computer: the phone projects have no keyboard");
  test.setTimeout(240_000);
  const network = new FakeUpNetwork();
  const context = await browser.newContext({ viewport: DESKTOP });
  await network.install(context, ASHA);
  for (const person of [BEN, CHIARA]) {
    const other = await browser.newContext({ viewport: DESKTOP });
    await network.install(other, person);
    const otherPage = await other.newPage();
    await otherPage.goto("/");
    await otherPage.getByTestId("first-run-continue").click({ timeout: 30_000 });
    await expect(otherPage.getByTestId("messenger-shell")).toBeVisible();
    await other.close();
  }
  const page = await context.newPage();
  const problems = watch(page);
  await page.goto("/");
  await page.getByTestId("first-run-continue").click({ timeout: 30_000 });
  await expect(page.getByTestId("messenger-shell")).toBeVisible();
  await startChat(page, "Ben Okafor", "Hi Ben");
  await startChat(page, "Chiara Bianchi", "Hi Chiara");
  const stored = () => network.server.sends.filter((send) => !(send.body as { ephemeral?: boolean }).ephemeral).length;
  await expect.poll(stored).toBe(2);

  // ⌘ on an Apple keyboard, Ctrl elsewhere: as the page itself decides.
  const apple = await page.evaluate(() => /Mac|iPhone|iPad|iPod/i.test(`${navigator.platform} ${navigator.userAgent}`));
  const mod = apple ? "Meta" : "Control";
  const name = page.getByTestId("conversation-name");
  const composer = page.getByTestId("composer-input");
  const search = page.getByTestId("chat-search");
  const list = page.getByTestId("shortcuts-dialog");
  /** Take the focus out of whatever field has it: a key with no modifier belongs to a field while the focus is there. */
  const away = () => page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

  // "?" shows the list, from the same registry: ten shortcuts, with this keyboard's modifier.
  await away();
  await page.keyboard.press("?");
  await expect(list).toBeVisible();
  await expect(list.getByTestId("shortcuts-list").locator("> div")).toHaveCount(10);
  await expect(list.getByTestId("shortcut-search").getByTestId("shortcut-keys").first()).toHaveAttribute("aria-label", apple ? "⌘+K" : "Ctrl+K");
  await expect(list.getByTestId("shortcut-nextChat")).toContainText("Next chat");
  await page.keyboard.press("Escape");
  await expect(list).toHaveCount(0);

  // "/" goes to search. In a field, "/" and "?" are just characters.
  await away();
  await page.keyboard.press("/");
  await expect(search).toBeFocused();
  await page.keyboard.type("a/b?");
  await expect(search).toHaveValue("a/b?");
  await expect(list).toHaveCount(0);
  await search.fill("");

  // In the message box too: typed, not acted on.
  await composer.click();
  await page.keyboard.type("what/why?");
  await expect(composer).toHaveValue("what/why?");
  await expect(search).not.toBeFocused();
  await expect(list).toHaveCount(0);
  // With the modifier it works from inside a field.
  await page.keyboard.press(`${mod}+KeyK`);
  await expect(search).toBeFocused();
  await composer.fill("");

  // A new chat.
  await page.keyboard.press(`${mod}+Alt+KeyN`);
  await expect(page.getByTestId("new-chat-dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("new-chat-dialog")).toHaveCount(0);

  // The next and the previous chat, in the list's order (Chiara's is the newer one and is open).
  await expect(name).toHaveText("Chiara Bianchi");
  await away();
  await page.keyboard.press("Alt+ArrowDown");
  await expect(name).toHaveText("Ben Okafor");
  await expect(page.getByTestId("bubble").filter({ hasText: "Hi Ben" })).toBeVisible();
  // At the end of the list it stays.
  await page.keyboard.press("Alt+ArrowDown");
  await expect(name).toHaveText("Ben Okafor");
  await page.keyboard.press("Alt+ArrowUp");
  await expect(name).toHaveText("Chiara Bianchi");
  await page.keyboard.press("Alt+ArrowUp");
  await expect(name).toHaveText("Chiara Bianchi");

  // Search in this chat.
  await page.keyboard.press(`${mod}+Shift+KeyF`);
  await expect(page.getByTestId("thread-search")).toBeVisible();
  await expect(page.getByTestId("thread-search-input")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("thread-search")).toHaveCount(0);

  // Mute asks for how long; the same keys unmute without asking.
  const chiaraRow = page.getByTestId("chat-list").getByTestId("chat-row").filter({ hasText: "Chiara Bianchi" });
  await away();
  await page.keyboard.press(`${mod}+Shift+KeyM`);
  await expect(page.getByTestId("mute-dialog")).toBeVisible();
  await page.getByTestId("mute-8h").click();
  await expect(chiaraRow).toHaveAttribute("data-muted", "true");
  await away();
  await page.keyboard.press(`${mod}+Shift+KeyM`);
  await expect(chiaraRow).toHaveAttribute("data-muted", "false");
  await expect(page.getByTestId("mute-dialog")).toHaveCount(0);

  // ↑ in the empty message box edits the member's last message; with text in the box it moves the caret.
  await composer.click();
  await page.keyboard.type("draft");
  await page.keyboard.press("ArrowUp");
  await expect(page.getByTestId("edit-dialog")).toHaveCount(0);
  await composer.fill("");
  await page.keyboard.press("ArrowUp");
  await expect(page.getByTestId("edit-dialog")).toBeVisible();
  await expect(page.getByTestId("edit-input")).toHaveValue("Hi Chiara");
  await page.getByTestId("edit-input").fill("Hello Chiara");
  await page.getByTestId("edit-save").click();
  await expect(page.getByTestId("edit-dialog")).toHaveCount(0);
  await expect(page.getByTestId("bubble").filter({ hasText: "Hello Chiara" })).toBeVisible();

  // Archive: the chat leaves the list, and the same keys bring it back.
  await away();
  await page.keyboard.press(`${mod}+Shift+KeyE`);
  await expect(page.getByTestId("archived-toggle")).toBeVisible();
  await page.keyboard.press(`${mod}+Shift+KeyE`);
  await expect(page.getByTestId("archived-toggle")).toHaveCount(0);
  await expect(chiaraRow).toBeVisible();

  // The same list has its page in Settings.
  await page.getByTestId("open-settings").click();
  await page.getByTestId("settings-link-shortcuts").click();
  await expect(page.getByTestId("shortcuts-panel").getByTestId("shortcuts-list").locator("> div")).toHaveCount(10);
  await expect(page.getByTestId("shortcuts-panel").getByTestId("shortcut-archiveChat").getByTestId("shortcut-keys")).toHaveAttribute(
    "aria-label",
    apple ? "⌘+⇧+E" : "Ctrl+Shift+E",
  );

  expect(problems).toEqual([]);
  expect(network.unhandled).toEqual([]);
  await context.close();
});
