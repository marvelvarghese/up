// up-safety SF-1: blocking a person. Contact info offers Block and Unblock,
// Settings → Privacy lists blocked people, a blocked person's direct messages
// never reach the blocker (and the blocked person sees nothing unusual), and
// in a shared group their messages are collapsed until shown. Real libsignal,
// in-process fake server that drops a blocked sender's direct envelopes the
// way messaging-worker does.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { ASHA, BEN, CHIARA, FakeUpNetwork } from "./fake-up-routes";
import type { FakePerson } from "./fake-up-server";
import { isCancelledByNavigation, isCancelledPrefetch, isScreenshotNoise, screenshot } from "./engine-noise";

const DESKTOP = { width: 1280, height: 800 };
const SHOTS = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "test-results", "screenshots");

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

async function open(browser: Browser, network: FakeUpNetwork, person: FakePerson) {
  const context = await browser.newContext({ viewport: DESKTOP });
  await network.install(context, person);
  const page = await context.newPage();
  const problems = watch(page);
  await page.goto("/");
  await expect(page.getByTestId("first-run-notice")).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("first-run-continue").click();
  await expect(page.getByTestId("messenger-shell")).toBeVisible();
  return { context, page, problems };
}

async function say(page: Page, text: string): Promise<void> {
  await page.getByTestId("composer-input").fill(text);
  await page.getByTestId("composer-send").click();
  await expect(page.getByTestId("bubble").filter({ hasText: text })).toBeVisible();
}

const bubble = (page: Page, text: string) => page.getByTestId("bubble").filter({ hasText: text });

test("SF-1: block from contact info, messages stop, the group collapses theirs, unblock from Settings → Privacy", async ({ browser }) => {
  test.setTimeout(300_000);
  const network = new FakeUpNetwork();
  const server = network.server;
  const asha = await open(browser, network, ASHA);
  const ben = await open(browser, network, BEN);
  const chiara = await open(browser, network, CHIARA);
  const key = `${ASHA.userId}:${BEN.userId}`;

  // Ben writes to Asha; she opens the chat.
  await ben.page.getByTestId("new-chat").click();
  await ben.page.getByTestId("new-chat-dialog").getByTestId("chat-row").filter({ hasText: "Asha Rao" }).click();
  await expect(ben.page.getByTestId("composer-input")).toBeEnabled({ timeout: 15_000 });
  await say(ben.page, "Hello Asha");
  const benRow = asha.page.getByTestId("chat-list").locator(`[data-testid="chat-row"][data-user-id="${BEN.userId}"]`);
  await expect(benRow).toBeVisible({ timeout: 20_000 });
  await benRow.click();
  await expect(bubble(asha.page, "Hello Asha")).toBeVisible();

  // Contact info offers Block; it asks first, and says what it does.
  await asha.page.getByTestId("conversation-header").click();
  const block = asha.page.getByTestId("block-person");
  await expect(block).toHaveText("Block Ben Okafor");
  await block.click();
  const dialog = asha.page.getByRole("dialog");
  await expect(dialog).toContainText("Block Ben Okafor?");
  await expect(dialog).toContainText("They are not told.");
  expect(server.blocks.has(key)).toBe(false);
  await screenshot(asha.page, { path: path.join(SHOTS, "sf1-block-confirm.png"), animations: "disabled" });
  await dialog.getByRole("button", { name: "Block", exact: true }).click();
  await expect(asha.page.getByTestId("unblock-person")).toContainText("Unblock Ben Okafor");
  await expect(asha.page.getByTestId("blocked-hint")).toBeVisible();
  // The server holds who blocked whom, and nothing else.
  await expect.poll(() => server.blocks.has(key)).toBe(true);
  expect([...server.blocks.keys()]).toEqual([key]);

  // The composer is replaced by a bar with Unblock.
  await expect(asha.page.getByTestId("blocked-composer-bar")).toContainText("You blocked Ben Okafor");
  await expect(asha.page.getByTestId("composer-input")).toHaveCount(0);
  await screenshot(asha.page, { path: path.join(SHOTS, "sf1-blocked-chat.png"), animations: "disabled" });

  // Ben writes again: it looks sent on his side, and nothing is stored for or shown to Asha.
  const ashaDevices = [...server.devices.values()].filter((device) => device.userId === ASHA.userId).map((device) => device.id);
  const held = () => ashaDevices.reduce((sum, id) => sum + (server.mailboxes.get(id)?.length ?? 0), 0);
  const heldBefore = held();
  await say(ben.page, "Are you there?");
  await expect(bubble(ben.page, "Are you there?").getByTestId("ticks")).toHaveAttribute("data-status", /sent|delivered/);
  expect(held()).toBe(heldBefore);

  // A shared group: Chiara makes one with both; Ben's message there is collapsed for Asha.
  await chiara.page.getByTestId("new-chat").click();
  await chiara.page.getByTestId("new-group-action").click();
  await chiara.page.getByTestId("group-member-option").filter({ hasText: "Asha Rao" }).click();
  await chiara.page.getByTestId("group-member-option").filter({ hasText: "Ben Okafor" }).click();
  await chiara.page.getByTestId("group-next").click();
  await chiara.page.getByTestId("group-name-input").fill("Harbour Crew");
  await chiara.page.getByTestId("create-group-submit").click();
  await expect(chiara.page.getByTestId("conversation-name")).toHaveText("Harbour Crew", { timeout: 15_000 });
  await say(chiara.page, "Welcome both");

  await ben.page.getByTestId("filter-groups").click();
  await ben.page.getByTestId("chat-row").filter({ hasText: "Harbour Crew" }).click({ timeout: 20_000 });
  await expect(bubble(ben.page, "Welcome both")).toBeVisible({ timeout: 20_000 });
  await say(ben.page, "Ben in the group");

  await asha.page.getByTestId("filter-groups").click();
  await asha.page.getByTestId("chat-row").filter({ hasText: "Harbour Crew" }).click({ timeout: 20_000 });
  await expect(bubble(asha.page, "Welcome both")).toBeVisible({ timeout: 20_000 });
  // The chat list does not preview it either.
  const groupRow = asha.page.getByTestId("chat-list").getByTestId("chat-row").filter({ hasText: "Harbour Crew" });
  await expect(groupRow).toContainText("Message from someone you blocked", { timeout: 20_000 });
  await expect(groupRow).not.toContainText("Ben in the group");
  const collapsed = asha.page.getByTestId("blocked-message");
  await expect(collapsed).toHaveCount(1, { timeout: 20_000 });
  await expect(collapsed).toContainText("Message from someone you blocked");
  await expect(bubble(asha.page, "Ben in the group")).toHaveCount(0);
  await screenshot(asha.page, { path: path.join(SHOTS, "sf1-group-collapsed.png"), animations: "disabled" });
  await collapsed.getByTestId("blocked-message-show").click();
  await expect(bubble(asha.page, "Ben in the group")).toBeVisible();

  // The direct message Ben sent while blocked never arrived, though everything else did.
  await asha.page.getByTestId("filter-all").click();
  await benRow.click();
  await expect(bubble(asha.page, "Hello Asha")).toBeVisible();
  await expect(bubble(asha.page, "Are you there?")).toHaveCount(0);

  // Settings → Privacy lists Ben, with Unblock.
  await asha.page.getByTestId("rail-settings").click();
  await asha.page.getByTestId("settings-link-privacy").click();
  const rows = asha.page.getByTestId("blocked-list").getByTestId("blocked-row");
  await expect(rows).toHaveText([/Ben Okafor/]);
  await screenshot(asha.page, { path: path.join(SHOTS, "sf1-privacy-blocked.png"), animations: "disabled" });

  // The list outlasts a reload: it is in the device's sealed store and on the server.
  await asha.page.reload();
  await expect(asha.page.getByTestId("blocked-list").getByTestId("blocked-row")).toHaveText([/Ben Okafor/], { timeout: 30_000 });

  await asha.page.getByTestId("blocked-row-unblock").click();
  await expect(asha.page.getByTestId("blocked-empty")).toBeVisible();
  await expect.poll(() => server.blocks.size).toBe(0);

  // Unblocked: Ben's next message arrives, and Asha can write back.
  await ben.page.getByTestId("filter-all").click();
  await ben.page.getByTestId("chat-list").getByTestId("chat-row").filter({ hasText: "Asha Rao" }).click();
  await expect(ben.page.getByTestId("conversation-name")).toHaveText("Asha Rao");
  await say(ben.page, "Back again");
  await asha.page.getByTestId("settings-back").click();
  await benRow.click();
  await expect(bubble(asha.page, "Back again")).toBeVisible({ timeout: 20_000 });
  await expect(asha.page.getByTestId("blocked-composer-bar")).toHaveCount(0);
  await say(asha.page, "Hello again");
  await expect(bubble(ben.page, "Hello again")).toBeVisible({ timeout: 20_000 });

  expect(asha.problems).toEqual([]);
  expect(ben.problems).toEqual([]);
  expect(chiara.problems).toEqual([]);
  await Promise.all([asha.context.close(), ben.context.close(), chiara.context.close()]);
});
