// up-actions AC-1 in real browsers: a member corrects a message they sent, and
// the other member's browser shows the corrected text marked "edited" — in
// the bubble, in the chat list's preview and in the quote of a reply — with
// the real crypto module on both sides and the in-process fake server, which
// only ever holds ciphertext.
//
//   pnpm --filter @saas/web-console-next exec next build
//   pnpm --filter @saas/web-console-next-tests test:e2e actions-edit
import { expect, test } from "@playwright/test";
import { ASHA, BEN, FakeUpNetwork } from "./fake-up-routes";
import { bubble, enter, expectNoPlaintext, member, newChat, openMenu, ownBubble, row, say } from "./actions-helpers";

test("a sent message is edited: the other browser shows the new text, marked edited, in the bubble, the preview and a reply's quote", async ({ browser }) => {
  test.setTimeout(180_000);
  const network = new FakeUpNetwork();
  const asha = await member(browser, network, ASHA);
  const ben = await member(browser, network, BEN);
  await enter(asha.page);
  await enter(ben.page);
  await expect.poll(() => network.server.sockets.size).toBe(2);

  await newChat(asha.page, "Ben Okafor");
  await say(asha.page, "Dinner at sevn on the quay?");
  await expect(row(ben.page, "Asha Rao").getByTestId("chat-row-preview")).toHaveText("Dinner at sevn on the quay?", { timeout: 15_000 });
  await expect(bubble(asha.page, "Dinner at sevn").getByTestId("ticks")).toHaveAttribute("data-status", "delivered", { timeout: 10_000 });

  // Asha corrects it from the bubble's menu. Unchanged or empty text cannot be saved.
  await openMenu(asha.page, "Dinner at sevn");
  await asha.page.getByTestId("menu-edit").click();
  const dialog = asha.page.getByTestId("edit-dialog");
  await expect(dialog.getByTestId("edit-input")).toHaveValue("Dinner at sevn on the quay?");
  await expect(dialog.getByTestId("edit-save")).toBeDisabled();
  await dialog.getByTestId("edit-input").fill("   ");
  await expect(dialog.getByTestId("edit-save")).toBeDisabled();
  await dialog.getByTestId("edit-input").fill("Dinner at seven on the quay?");
  await dialog.getByTestId("edit-save").click();
  await expect(dialog).toHaveCount(0);

  // Her own bubble: the new text, marked, still one bubble with its ticks.
  await expect(asha.page.getByTestId("bubble")).toHaveCount(1);
  await expect(bubble(asha.page, "Dinner at seven on the quay?").getByTestId("bubble-edited")).toHaveText("edited");
  await expect(bubble(asha.page, "Dinner at seven").getByTestId("ticks")).toBeVisible();
  await expect(row(asha.page, "Ben Okafor").getByTestId("chat-row-preview")).toHaveText("Dinner at seven on the quay?");

  // Ben has not opened the chat: the preview in his list changes, and it is still one unread message.
  await expect(row(ben.page, "Asha Rao").getByTestId("chat-row-preview")).toHaveText("Dinner at seven on the quay?", { timeout: 15_000 });
  await expect(row(ben.page, "Asha Rao").getByTestId("chat-row-unread")).toHaveText("1");
  await row(ben.page, "Asha Rao").click();
  await expect(ben.page.getByTestId("bubble")).toHaveCount(1);
  await expect(bubble(ben.page, "Dinner at seven on the quay?").getByTestId("bubble-edited")).toHaveText("edited");

  // Ben cannot edit Asha's message; he replies to it, quoting it.
  await openMenu(ben.page, "Dinner at seven");
  await expect(ben.page.getByTestId("menu-reply")).toBeVisible();
  await expect(ben.page.getByTestId("menu-edit")).toHaveCount(0);
  await ben.page.getByTestId("menu-reply").click();
  await say(ben.page, "See you there");
  await expect(bubble(asha.page, "See you there").getByTestId("bubble-quote")).toContainText("Dinner at seven on the quay?", { timeout: 15_000 });

  // Asha edits again: the quote in Ben's reply follows, on both sides.
  await openMenu(asha.page, ownBubble(asha.page, "Dinner at seven on the quay?"));
  await asha.page.getByTestId("menu-edit").click();
  await asha.page.getByTestId("edit-input").fill("Dinner at eight on the quay?");
  await asha.page.getByTestId("edit-save").click();
  await expect(bubble(ben.page, "See you there").getByTestId("bubble-quote")).toContainText("Dinner at eight on the quay?", { timeout: 15_000 });
  await expect(bubble(asha.page, "See you there").getByTestId("bubble-quote")).toContainText("Dinner at eight on the quay?");
  await expect(ben.page.getByTestId("bubble-text").filter({ hasText: "Dinner at eight on the quay?" })).toHaveCount(1);
  // The reply is the last message: the preview stays the reply.
  await expect(row(asha.page, "Ben Okafor").getByTestId("chat-row-preview")).toHaveText("See you there");

  // It is stored, not only shown: a reload brings the edited text back, still marked.
  await ben.page.reload();
  await expect(ben.page.getByTestId("bubble").first().getByTestId("bubble-edited")).toHaveText("edited", { timeout: 30_000 });
  await expect(ben.page.getByTestId("bubble").first().getByTestId("bubble-text")).toContainText("Dinner at eight on the quay?");
  await expect(ben.page.getByTestId("bubble")).toHaveCount(2);

  // The server was sent ciphertext only: no version of the text is in any request.
  expectNoPlaintext(network, ["Dinner at", "on the quay", "See you there"]);
  // Everything was acked: nothing waits in either mailbox.
  for (const person of [ASHA, BEN]) {
    const device = network.server.activeDevices(person.userId)[0]!;
    await expect.poll(() => network.server.mailboxes.get(device.id)!.length).toBe(0);
  }

  expect(asha.problems).toEqual([]);
  expect(ben.problems).toEqual([]);
  await asha.context.close();
  await ben.context.close();
});
