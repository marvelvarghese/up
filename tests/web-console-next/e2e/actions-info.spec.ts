// up-actions AC-5 in real browsers: in a group, the sender's ticks wait for
// everyone, and Message info shows each member's delivered and read time as
// the receipts arrive. Three members with the real crypto module; the
// in-process fake server holds only ciphertext.
//
//   pnpm --filter @saas/web-console-next exec next build
//   pnpm --filter @saas/web-console-next-tests test:e2e actions-info
import { expect, test } from "@playwright/test";
import { ASHA, BEN, CHIARA, FakeUpNetwork } from "./fake-up-routes";
import { HOME, bubble, enter, expectNoPlaintext, member, openMenu, row, say, watch } from "./actions-helpers";

test("group ticks mean everyone: one tick until every member has it, coloured when all have read; Message info shows each member", async ({ browser }) => {
  test.setTimeout(240_000);
  const network = new FakeUpNetwork();
  const asha = await member(browser, network, ASHA);
  const ben = await member(browser, network, BEN);
  const chiara = await member(browser, network, CHIARA);
  await enter(asha.page);
  await enter(ben.page);
  await enter(chiara.page);

  await asha.page.getByTestId("new-chat").click();
  await asha.page.getByTestId("new-group-action").click();
  await asha.page.getByTestId("group-member-option").filter({ hasText: "Ben Okafor" }).click();
  await asha.page.getByTestId("group-member-option").filter({ hasText: "Chiara Bianchi" }).click();
  await asha.page.getByTestId("group-next").click();
  await asha.page.getByTestId("group-name-input").fill("Harbour Crew");
  await asha.page.getByTestId("create-group-submit").click();
  await expect(asha.page.getByTestId("conversation-name")).toHaveText("Harbour Crew", { timeout: 15_000 });
  // Both others have the group; neither has it open.
  for (const page of [ben.page, chiara.page]) {
    await page.getByTestId("filter-groups").click();
    await expect(row(page, "Harbour Crew")).toBeVisible({ timeout: 20_000 });
  }

  // Chiara closes her tab: she is offline.
  await chiara.page.close();
  await expect.poll(() => network.server.sockets.size).toBe(2);

  await say(asha.page, "Nets at dawn");
  const ticks = bubble(asha.page, "Nets at dawn").getByTestId("ticks");
  await expect(row(ben.page, "Harbour Crew").getByTestId("chat-row-preview")).toContainText("Nets at dawn", { timeout: 20_000 });

  // Ben's device has it, Chiara's does not: still one tick. Message info says who.
  await openMenu(asha.page, "Nets at dawn");
  await asha.page.getByTestId("menu-info").click();
  const info = asha.page.getByTestId("message-info");
  const benRow = info.locator(`[data-testid="message-info-row"][data-user-id="${BEN.userId}"]`);
  const chiaraRow = info.locator(`[data-testid="message-info-row"][data-user-id="${CHIARA.userId}"]`);
  await expect(info.getByTestId("message-info-row")).toHaveCount(2);
  await expect(benRow.getByTestId("message-info-delivered")).toHaveAttribute("data-state", "yes", { timeout: 15_000 });
  await expect(benRow.getByTestId("message-info-read")).toHaveAttribute("data-state", "no");
  await expect(chiaraRow.getByTestId("message-info-delivered")).toHaveAttribute("data-state", "no");
  await expect(chiaraRow).toContainText("Not delivered yet");
  await expect(ticks).toHaveAttribute("data-status", "sent");

  // Ben opens the chat and reads it: his row says so, with the dialog still open; the ticks still wait for Chiara.
  await row(ben.page, "Harbour Crew").click();
  await expect(bubble(ben.page, "Nets at dawn")).toBeVisible();
  await expect(benRow.getByTestId("message-info-read")).toHaveAttribute("data-state", "yes", { timeout: 15_000 });
  await expect(ticks).toHaveAttribute("data-status", "sent");

  // Chiara comes back: delivered to everyone, so two ticks.
  const back = await chiara.context.newPage();
  const backProblems = watch(back);
  await back.goto(HOME);
  await expect(chiaraRow.getByTestId("message-info-delivered")).toHaveAttribute("data-state", "yes", { timeout: 30_000 });
  await expect(chiaraRow.getByTestId("message-info-read")).toHaveAttribute("data-state", "no");
  await expect(ticks).toHaveAttribute("data-status", "delivered");

  // She reads it: everyone has, so the ticks colour.
  await back.getByTestId("filter-groups").click();
  await row(back, "Harbour Crew").click();
  await expect(bubble(back, "Nets at dawn")).toBeVisible({ timeout: 20_000 });
  await expect(chiaraRow.getByTestId("message-info-read")).toHaveAttribute("data-state", "yes", { timeout: 15_000 });
  await expect(ticks).toHaveAttribute("data-status", "read");
  await asha.page.keyboard.press("Escape");
  await expect(info).toHaveCount(0);

  // Info is for one's own messages: Ben has none on Asha's.
  await openMenu(ben.page, "Nets at dawn");
  await expect(ben.page.getByTestId("menu-reply")).toBeVisible();
  await expect(ben.page.getByTestId("menu-info")).toHaveCount(0);
  await ben.page.keyboard.press("Escape");

  expectNoPlaintext(network, ["Nets at dawn"]);
  expect(asha.problems).toEqual([]);
  expect(ben.problems).toEqual([]);
  expect(backProblems).toEqual([]);
  await asha.context.close();
  await ben.context.close();
  await chiara.context.close();
});
