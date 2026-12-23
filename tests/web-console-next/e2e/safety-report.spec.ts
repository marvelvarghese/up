// up-safety SF-2: reporting a person or a message to the workspace's owners.
// A member reports from a message's menu or contact info, sees exactly what
// will be sent, and attaches messages only by ticking them; the owner sees
// the report in Settings → Workspace and can dismiss it or remove the member.
// Real libsignal, in-process fake server.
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

test("SF-2: report a message and a person; the owner reviews, dismisses, and removes the member", async ({ browser }) => {
  test.setTimeout(300_000);
  const network = new FakeUpNetwork();
  const server = network.server;
  // Asha owns the workspace; Chiara (an admin) reports Ben.
  const asha = await open(browser, network, ASHA);
  const ben = await open(browser, network, BEN);
  const chiara = await open(browser, network, CHIARA);

  await ben.page.getByTestId("new-chat").click();
  await ben.page.getByTestId("new-chat-dialog").getByTestId("chat-row").filter({ hasText: "Chiara Bianchi" }).click();
  await expect(ben.page.getByTestId("composer-input")).toBeEnabled({ timeout: 15_000 });
  await say(ben.page, "Buy cheap watches");
  await say(ben.page, "Last chance today");
  await say(ben.page, "Why do you not answer");

  const benRow = chiara.page.getByTestId("chat-list").locator(`[data-testid="chat-row"][data-user-id="${BEN.userId}"]`);
  await expect(benRow).toBeVisible({ timeout: 20_000 });
  await benRow.click();
  await expect(bubble(chiara.page, "Why do you not answer")).toBeVisible({ timeout: 20_000 });
  await say(chiara.page, "Please stop");

  // Her own message has no Report; Ben's has.
  await bubble(chiara.page, "Please stop").click({ button: "right" });
  await expect(chiara.page.getByRole("menu")).toBeVisible();
  await expect(chiara.page.getByTestId("menu-report")).toHaveCount(0);
  await chiara.page.keyboard.press("Escape");
  await expect(chiara.page.getByRole("menu")).toHaveCount(0);

  await bubble(chiara.page, "Last chance today").click({ button: "right" });
  await chiara.page.getByTestId("menu-report").click();
  const dialog = chiara.page.getByTestId("report-dialog");
  await expect(dialog).toContainText("Report Ben Okafor");
  await expect(dialog).toContainText("Ben Okafor is not told");
  // The message it was opened from is ticked; the one before it is offered, unticked; the later one and her own are not offered.
  const items = dialog.getByTestId("report-evidence-item");
  await expect(items).toHaveCount(2);
  await expect(dialog.getByTestId("report-evidence")).toContainText("Buy cheap watches");
  await expect(dialog.getByTestId("report-evidence")).not.toContainText("Why do you not answer");
  await expect(dialog.getByTestId("report-evidence")).not.toContainText("Please stop");
  await expect(items.nth(0)).not.toBeChecked();
  await expect(items.nth(1)).toBeChecked();
  await expect(dialog.getByTestId("report-summary")).toHaveText("1 message from Ben Okafor will be sent for the owners to read.");
  await expect(dialog.getByTestId("report-evidence")).toContainText("kept encrypted with a key used only for reports");
  await expect(dialog.getByTestId("report-evidence")).toContainText("deleted when an owner dismisses the report, or after 90 days");
  // Nothing can be sent without a reason.
  await expect(dialog.getByTestId("report-send")).toBeDisabled();
  await dialog.getByTestId("report-reason-spam").check();
  await dialog.getByTestId("report-note").fill("He keeps sending adverts.");
  await screenshot(chiara.page, { path: path.join(SHOTS, "sf2-report-dialog.png"), animations: "disabled" });
  expect(server.reports).toEqual([]);
  await dialog.getByTestId("report-send").click();

  await expect(chiara.page.getByTestId("report-sent")).toContainText("Ben Okafor is not told");
  await expect.poll(() => server.reports.length).toBe(1);
  // The server holds exactly what was ticked and typed, and nothing else of the chat.
  expect(server.reports[0]).toMatchObject({
    reporterUserId: CHIARA.userId,
    reportedUserId: BEN.userId,
    reason: "spam",
    note: "He keeps sending adverts.",
    state: "open",
  });
  expect(server.reports[0]!.messages.map((m) => [m.senderUserId, m.text])).toEqual([[BEN.userId, "Last chance today"]]);
  expect(JSON.stringify(server.reports)).not.toContain("Buy cheap watches");
  expect(JSON.stringify(server.reports)).not.toContain("Please stop");
  // The offer to block as well.
  await chiara.page.getByTestId("report-then-block").click();
  await expect.poll(() => server.blocks.has(`${CHIARA.userId}:${BEN.userId}`)).toBe(true);
  await expect(chiara.page.getByTestId("blocked-composer-bar")).toBeVisible();

  // A second report from contact info: nothing is ticked, and nothing from the chat is sent.
  await chiara.page.getByTestId("conversation-header").click();
  await chiara.page.getByTestId("report-person").click();
  await expect(dialog.getByTestId("report-evidence-item")).toHaveCount(3);
  for (const item of await dialog.getByTestId("report-evidence-item").all()) await expect(item).not.toBeChecked();
  await expect(dialog.getByTestId("report-summary")).toContainText("Nothing from your chats will be sent");
  await dialog.getByTestId("report-reason-harassment").check();
  await dialog.getByTestId("report-send").click();
  await chiara.page.getByTestId("report-done").click();
  await expect.poll(() => server.reports.length).toBe(2);
  expect(server.reports[1]).toMatchObject({ reason: "harassment", note: "", messages: [] });

  // Ben saw nothing of any of this.
  await expect(ben.page.getByTestId("report-dialog")).toHaveCount(0);

  // Chiara is an admin, not an owner: her workspace settings show no queue.
  await chiara.page.getByTestId("rail-settings").click();
  await chiara.page.getByTestId("settings-link-workspace").click();
  await expect(chiara.page.getByTestId("workspace-people")).toBeVisible();
  await expect(chiara.page.getByTestId("reports-queue")).toHaveCount(0);

  // Asha, the owner, sees both, newest first, with what was attached and by whom.
  await asha.page.getByTestId("rail-settings").click();
  await asha.page.getByTestId("settings-link-workspace").click();
  const queue = asha.page.getByTestId("reports-queue");
  const rows = queue.getByTestId("report-row");
  await expect(rows).toHaveCount(2, { timeout: 20_000 });
  await expect(rows.nth(0)).toContainText("Harassment or threats");
  await expect(rows.nth(1)).toContainText("Spam or a scam");
  await expect(rows.nth(1)).toContainText("reported by Chiara Bianchi");
  await expect(rows.nth(1).getByTestId("report-row-note")).toHaveText("He keeps sending adverts.");
  await expect(rows.nth(1).getByTestId("report-row-messages")).toContainText("Last chance today");
  await expect(rows.nth(1).getByTestId("report-row-messages")).toContainText("Up cannot confirm");
  await screenshot(asha.page, { path: path.join(SHOTS, "sf2-owner-queue.png"), animations: "disabled" });

  // Dismiss one: it stays listed, marked, below the open one.
  await rows.nth(0).getByTestId("report-dismiss").click();
  await expect(queue.locator('[data-testid="report-row"][data-state="dismissed"]')).toHaveCount(1);
  await expect(queue.locator('[data-testid="report-row"][data-state="dismissed"]').getByTestId("report-state")).toHaveText("Dismissed");
  expect(server.reports[1]).toMatchObject({ state: "dismissed", resolvedBy: ASHA.userId, note: "", messages: [] });

  // Remove the member on the other: it asks first, then the report is marked acted on.
  const openRow = queue.locator('[data-testid="report-row"][data-state="open"]');
  await openRow.getByTestId("report-remove-member").click();
  const confirm = asha.page.getByRole("dialog");
  await expect(confirm).toContainText("Remove Ben Okafor from");
  expect(network.removedMembers).toEqual([]);
  await confirm.getByRole("button", { name: "Remove", exact: true }).click();
  await expect.poll(() => network.removedMembers).toEqual([BEN.userId]);
  await expect(queue.locator('[data-testid="report-row"][data-state="acted"]')).toHaveCount(1, { timeout: 20_000 });
  expect(server.reports[0]).toMatchObject({ state: "acted", resolvedBy: ASHA.userId });
  await expect(queue.locator('[data-testid="report-row"][data-state="open"]')).toHaveCount(0);

  // Bots: a member's bot can be suspended by the owner; a stranger's cannot, and the screen says whose job that is.
  const mine = { id: `bot_${"1".repeat(32)}`, username: "ChiarasBot", ownerUserId: CHIARA.userId, status: "active" as const };
  const strangers = { id: `bot_${"2".repeat(32)}`, username: "StrangersBot", ownerUserId: `usr_${"9".repeat(32)}`, status: "active" as const };
  network.bots.push(mine, strangers);
  for (const bot of [mine, strangers]) {
    const made = server.route(CHIARA.userId, "POST", "/reports", new URLSearchParams(), { reportedBotId: bot.id, reportedBotUsername: bot.username, reason: "spam" }, null);
    expect(made !== null && typeof made === "object" && "data" in made).toBe(true);
  }
  await asha.page.reload();
  const botRows = asha.page.getByTestId("reports-queue").locator('[data-testid="report-row"][data-state="open"]');
  await expect(botRows).toHaveCount(2, { timeout: 30_000 });
  const strangersRow = botRows.filter({ hasText: "@StrangersBot" });
  await expect(strangersRow.getByTestId("report-row-subject")).toHaveText("@StrangersBot (a bot)");
  await strangersRow.getByTestId("report-suspend-bot").click();
  await asha.page.getByRole("dialog").getByRole("button", { name: "Suspend", exact: true }).click();
  await expect(asha.page.getByText("It belongs to someone outside this workspace", { exact: false }).first()).toBeVisible();
  expect(network.bots[1]!.status).toBe("active");
  await expect(botRows).toHaveCount(2);

  const mineRow = botRows.filter({ hasText: "@ChiarasBot" });
  await mineRow.getByTestId("report-suspend-bot").click();
  await expect(asha.page.getByRole("dialog")).toContainText("in every workspace");
  await asha.page.getByRole("dialog").getByRole("button", { name: "Suspend", exact: true }).click();
  await expect.poll(() => network.bots[0]!.status).toBe("suspended");
  await expect(botRows).toHaveCount(1, { timeout: 20_000 });
  // The same owner can lift it again from the report.
  const actedBot = asha.page.getByTestId("reports-queue").locator('[data-testid="report-row"][data-state="acted"]').filter({ hasText: "@ChiarasBot" });
  await actedBot.getByTestId("report-lift-suspension").click();
  await expect.poll(() => network.bots[0]!.status).toBe("active");
  // The stranger's bot report can still be dismissed.
  await strangersRow.getByTestId("report-dismiss").click();
  await expect(botRows).toHaveCount(0);

  // The 403 for the stranger's bot is expected; nothing else went wrong.
  const expected403 = (problem: string) => /\/v1\/bots\/bot_2{32}\/suspension/.test(problem);
  expect(asha.problems.filter((problem) => !expected403(problem))).toEqual([]);
  expect(ben.problems).toEqual([]);
  expect(chiara.problems).toEqual([]);
  await Promise.all([asha.context.close(), ben.context.close(), chiara.context.close()]);
});
