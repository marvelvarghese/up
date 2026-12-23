// up-flow FL-3: text typed and not sent waits in its chat, across switching
// chats, a reload and a new window, and the chat row says "Draft:". Real
// libsignal, in-process fake server.
import { expect, test, type Page } from "@playwright/test";
import { ASHA, BEN, CHIARA, FakeUpNetwork } from "./fake-up-routes";
import { isCancelledModuleLoad, isCancelledByNavigation, isCancelledPrefetch, isScreenshotNoise } from "./engine-noise";

const DESKTOP = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 844 };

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

async function startChat(page: Page, name: string, text: string): Promise<void> {
  await page.getByTestId("new-chat").click();
  await page.getByTestId("new-chat-dialog").getByTestId("chat-row").filter({ hasText: name }).click();
  await expect(page.getByTestId("conversation-name")).toHaveText(name);
  await expect(page.getByTestId("composer-input")).toBeEnabled({ timeout: 15_000 });
  await page.getByTestId("composer-input").fill(text);
  await page.getByTestId("composer-send").click();
  await expect(page.getByTestId("bubble").filter({ hasText: text })).toBeVisible();
}

test("FL-3: a half-typed message waits in its chat; the row says Draft; sending or clearing removes it", async ({ browser }) => {
  test.setTimeout(240_000);
  const network = new FakeUpNetwork();
  const context = await browser.newContext({ viewport: DESKTOP });
  await network.install(context, ASHA);
  // Ben and Chiara have devices, so Asha can open chats with them.
  for (const person of [BEN, CHIARA]) {
    const other = await browser.newContext({ viewport: DESKTOP });
    await network.install(other, person);
    const otherPage = await other.newPage();
    await otherPage.goto("/");
    await otherPage.getByTestId("first-run-continue").click({ timeout: 30_000 });
    await expect(otherPage.getByTestId("messenger-shell")).toBeVisible();
    await other.close();
  }
  let page = await context.newPage();
  let problems = watch(page);
  await page.goto("/");
  await page.getByTestId("first-run-continue").click({ timeout: 30_000 });
  await expect(page.getByTestId("messenger-shell")).toBeVisible();

  await startChat(page, "Ben Okafor", "Hi Ben");
  await startChat(page, "Chiara Bianchi", "Hi Chiara");
  const list = (p: Page) => p.getByTestId("chat-list");
  const benRow = (p: Page) => list(p).getByTestId("chat-row").filter({ hasText: "Ben Okafor" });
  const chiaraRow = (p: Page) => list(p).getByTestId("chat-row").filter({ hasText: "Chiara Bianchi" });
  const input = (p: Page) => p.getByTestId("composer-input");
  // Stored messages only: a typing indicator is ephemeral and carries no text.
  const stored = () => network.server.sends.filter((send) => !(send.body as { ephemeral?: boolean }).ephemeral).length;
  // The two greetings have reached the server before anything is typed and left unsent.
  await expect.poll(stored).toBe(2);
  const sendsBefore = stored();

  // Typed in Chiara's chat, not sent. While that chat is open its row shows the last message, not the draft.
  await input(page).fill("Half a thought for Chiara");
  await expect(chiaraRow(page).getByTestId("chat-row-draft")).toHaveCount(0);

  // Over to Ben: an empty composer there, and Chiara's row says Draft with the text.
  await benRow(page).click();
  await expect(page.getByTestId("conversation-name")).toHaveText("Ben Okafor");
  await expect(input(page)).toHaveValue("");
  await expect(chiaraRow(page).getByTestId("chat-row-draft")).toHaveText("Draft:");
  await expect(chiaraRow(page).getByTestId("chat-row-preview")).toHaveText("Half a thought for Chiara");
  // Ben's own row is untouched, and each chat has its own draft.
  await expect(benRow(page).getByTestId("chat-row-draft")).toHaveCount(0);
  await input(page).fill("And one for Ben");

  // Back to Chiara: the text is waiting.
  await chiaraRow(page).click();
  await expect(page.getByTestId("conversation-name")).toHaveText("Chiara Bianchi");
  await expect(input(page)).toHaveValue("Half a thought for Chiara");
  await expect(benRow(page).getByTestId("chat-row-preview")).toHaveText("And one for Ben");

  // A reload keeps both.
  await page.reload();
  await expect(page.getByTestId("messenger-shell")).toBeVisible({ timeout: 30_000 });
  await expect(input(page)).toHaveValue("Half a thought for Chiara", { timeout: 20_000 });
  await expect(benRow(page).getByTestId("chat-row-draft")).toHaveText("Draft:");

  // So does closing the window and opening the app again (the list first, then the chat).
  await page.close();
  page = await context.newPage();
  problems = [...problems, ...watch(page)];
  const reopened = watch(page);
  await page.goto("/");
  await expect(page.getByTestId("messenger-shell")).toBeVisible({ timeout: 30_000 });
  await expect(chiaraRow(page).getByTestId("chat-row-draft")).toHaveText("Draft:", { timeout: 20_000 });
  await expect(chiaraRow(page).getByTestId("chat-row-preview")).toHaveText("Half a thought for Chiara");
  await chiaraRow(page).click();
  await expect(page.getByTestId("conversation-name")).toHaveText("Chiara Bianchi");
  await expect(input(page)).toHaveValue("Half a thought for Chiara");

  // None of that sent anything.
  expect(stored()).toBe(sendsBefore);

  // Sending it removes the draft: the composer is empty, and from Ben's chat Chiara's row shows the sent message.
  await page.getByTestId("composer-send").click();
  await expect(input(page)).toHaveValue("");
  await expect(page.getByTestId("bubble").filter({ hasText: "Half a thought for Chiara" })).toBeVisible();
  await benRow(page).click();
  await expect(page.getByTestId("conversation-name")).toHaveText("Ben Okafor");
  await expect(input(page)).toHaveValue("And one for Ben");
  await expect(chiaraRow(page).getByTestId("chat-row-draft")).toHaveCount(0);
  await expect(chiaraRow(page).getByTestId("chat-row-preview")).toHaveText("Half a thought for Chiara");

  // Clearing the text removes Ben's draft too, and it stays gone after a reload.
  await input(page).fill("");
  await chiaraRow(page).click();
  await expect(page.getByTestId("conversation-name")).toHaveText("Chiara Bianchi");
  await expect(benRow(page).getByTestId("chat-row-draft")).toHaveCount(0);
  await expect(benRow(page).getByTestId("chat-row-preview")).toHaveText("Hi Ben");
  await page.reload();
  await expect(page.getByTestId("messenger-shell")).toBeVisible({ timeout: 30_000 });
  await expect(benRow(page).getByTestId("chat-row-preview")).toHaveText("Hi Ben", { timeout: 20_000 });
  await expect(benRow(page).getByTestId("chat-row-draft")).toHaveCount(0);
  await expect(input(page)).toHaveValue("");

  expect(problems).toEqual([]);
  expect(reopened).toEqual([]);
  await context.close();
});

// The phone starts at phone size: the iPhone project does not change its layout when a page is resized.
test("FL-3 on a phone: type, go back to the list, and the row says Draft; the text is there on return", async ({ browser }) => {
  test.setTimeout(150_000);
  const network = new FakeUpNetwork();
  const other = await browser.newContext({ viewport: DESKTOP });
  await network.install(other, BEN);
  const otherPage = await other.newPage();
  await otherPage.goto("/");
  await otherPage.getByTestId("first-run-continue").click({ timeout: 30_000 });
  await expect(otherPage.getByTestId("messenger-shell")).toBeVisible();
  await other.close();

  const context = await browser.newContext({ viewport: PHONE });
  await network.install(context, ASHA);
  const page = await context.newPage();
  const problems = watch(page);
  await page.goto("/");
  await page.getByTestId("first-run-continue").click({ timeout: 30_000 });
  await expect(page.getByTestId("messenger-shell")).toBeVisible();
  await startChat(page, "Ben Okafor", "Hi Ben");
  const row = page.getByTestId("chat-list").getByTestId("chat-row").filter({ hasText: "Ben Okafor" });
  const input = page.getByTestId("composer-input");

  // The list and the chat are separate screens: type, go back, and the row says Draft.
  await expect(page.getByTestId("list-pane")).toBeHidden();
  await input.fill("From the phone");
  await page.getByTestId("back").click();
  await expect(page.getByTestId("detail-pane")).toBeHidden();
  await expect(row.getByTestId("chat-row-draft")).toHaveText("Draft:");
  await expect(row.getByTestId("chat-row-preview")).toHaveText("From the phone");
  // Left at once, within the moment the composer waits before writing: leaving wrote it.
  await row.click();
  await expect(page.getByTestId("conversation-name")).toHaveText("Ben Okafor");
  await expect(input).toHaveValue("From the phone");

  expect(problems).toEqual([]);
  await context.close();
});
