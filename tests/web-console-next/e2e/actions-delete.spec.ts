// up-actions AC-2 in real browsers: delete for everyone. In a direct chat a
// member takes back a text and a photo (the photo's ciphertext leaves the
// server too); in a group the admin removes another member's message and a
// plain member is not offered that. Real crypto module on every side; the
// in-process fake server holds only ciphertext.
//
//   pnpm --filter @saas/web-console-next exec next build
//   pnpm --filter @saas/web-console-next-tests test:e2e actions-delete
import { expect, test, type Page } from "@playwright/test";
import { ASHA, BEN, CHIARA, FakeUpNetwork } from "./fake-up-routes";
import { bubble, enter, expectNoPlaintext, member, newChat, openMenu, ownBubble, row, say } from "./actions-helpers";

/** A small real PNG (1x1), so the browser can decode it for the preview. */
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

async function deleteForEveryone(page: Page, target: Parameters<typeof openMenu>[1]): Promise<void> {
  await openMenu(page, target);
  await page.getByTestId("menu-delete-everyone").click();
  await page.getByRole("button", { name: "Delete for everyone" }).click();
}

const deleted = (page: Page) => page.getByTestId("bubble-deleted");

test("direct chat: a text and a photo are deleted for everyone; the reply's quote, the reactions, the preview and the photo on the server go too", async ({ browser }) => {
  test.setTimeout(180_000);
  const network = new FakeUpNetwork();
  const asha = await member(browser, network, ASHA);
  const ben = await member(browser, network, BEN);
  await enter(asha.page);
  await enter(ben.page);
  await expect.poll(() => network.server.sockets.size).toBe(2);

  await newChat(asha.page, "Ben Okafor");
  await say(asha.page, "The gate word is quayside");
  await expect(row(ben.page, "Asha Rao")).toBeVisible({ timeout: 15_000 });
  await row(ben.page, "Asha Rao").click();
  await expect(bubble(ben.page, "The gate word is quayside")).toBeVisible();

  // Ben reacts to it and replies to it.
  await openMenu(ben.page, "The gate word is quayside");
  await ben.page.getByTestId("reaction-option").first().click();
  await expect(bubble(asha.page, "The gate word is quayside").locator("xpath=..").getByTestId("reaction-pill")).toHaveCount(1, { timeout: 15_000 });
  await openMenu(ben.page, "The gate word is quayside");
  await ben.page.getByTestId("menu-reply").click();
  await say(ben.page, "Thanks");
  await expect(bubble(asha.page, "Thanks").getByTestId("bubble-quote")).toContainText("The gate word is quayside", { timeout: 15_000 });

  // Ben has no "Delete for everyone" on Asha's message.
  await openMenu(ben.page, ben.page.locator('[data-testid="bubble"][data-mine="false"]').first());
  await expect(ben.page.getByTestId("menu-delete")).toBeVisible();
  await expect(ben.page.getByTestId("menu-delete-everyone")).toHaveCount(0);
  await ben.page.keyboard.press("Escape");

  // Asha deletes it for everyone.
  await deleteForEveryone(asha.page, asha.page.locator('[data-testid="bubble"][data-mine="true"]').first());
  await expect(deleted(asha.page)).toHaveText("You deleted this message");
  await expect(deleted(ben.page)).toHaveText("This message was deleted", { timeout: 15_000 });
  for (const page of [asha.page, ben.page]) {
    await expect(page.getByTestId("thread")).not.toContainText("quayside");
    await expect(page.getByTestId("reaction-pill")).toHaveCount(0);
    await expect(bubble(page, "Thanks").getByTestId("bubble-quote")).toContainText("Deleted message");
  }
  // What is left offers no reply, copy, reaction or edit: only "Delete for me".
  await openMenu(ben.page, ben.page.getByTestId("bubble").first());
  await expect(ben.page.getByTestId("menu-delete")).toBeVisible();
  await expect(ben.page.getByTestId("menu-reply")).toHaveCount(0);
  await expect(ben.page.getByTestId("reaction-picker")).toHaveCount(0);
  await ben.page.keyboard.press("Escape");

  // A photo with a caption: its ciphertext is on the server until it is deleted for everyone.
  await asha.page.getByTestId("composer-input").fill("Wrong harbour");
  await asha.page.getByTestId("attach-input").setInputFiles({ name: "harbour.png", mimeType: "image/png", buffer: PNG });
  // The preview first (up-media MD-1), with the caption carried over; then it is sent.
  await expect(asha.page.getByTestId("preview-caption")).toHaveValue("Wrong harbour");
  await asha.page.getByTestId("preview-send").click();
  await expect(bubble(ben.page, "Wrong harbour")).toBeVisible({ timeout: 20_000 });
  // Both browsers have the whole photo before it is taken back (a download cut short by the delete would log a 404).
  await expect(ben.page.getByTestId("bubble-image")).toHaveAttribute("data-loaded", "full", { timeout: 20_000 });
  await expect(asha.page.getByTestId("bubble-image")).toHaveAttribute("data-loaded", "full", { timeout: 20_000 });
  await expect.poll(() => network.attachments.size).toBe(1);
  // It is the last message: the list previews it, then says it was deleted.
  await deleteForEveryone(asha.page, ownBubble(asha.page, "Wrong harbour"));
  await expect(deleted(ben.page)).toHaveCount(2, { timeout: 15_000 });
  await expect(ben.page.getByTestId("thread")).not.toContainText("Wrong harbour");
  await expect(row(ben.page, "Asha Rao").getByTestId("chat-row-preview")).toHaveText("This message was deleted");
  await expect(row(asha.page, "Ben Okafor").getByTestId("chat-row-preview")).toHaveText("This message was deleted");
  await expect.poll(() => network.attachments.size).toBe(0);

  // Two photos sent together are one album bubble (up-media MD-1): deleting it for everyone takes back both.
  await asha.page.getByTestId("attach-input").setInputFiles([
    { name: "one.png", mimeType: "image/png", buffer: PNG },
    { name: "two.png", mimeType: "image/png", buffer: PNG },
  ]);
  await asha.page.getByTestId("preview-send").click();
  const album = ben.page.getByTestId("bubble-album");
  await expect(album).toHaveAttribute("data-count", "2", { timeout: 20_000 });
  await expect(album.locator('[data-loaded="full"]')).toHaveCount(2, { timeout: 20_000 });
  await expect(asha.page.getByTestId("bubble-album").locator('[data-loaded="full"]')).toHaveCount(2, { timeout: 20_000 });
  await expect.poll(() => network.attachments.size).toBe(2);
  await openMenu(asha.page, asha.page.getByTestId("bubble").filter({ has: asha.page.getByTestId("bubble-album") }));
  await asha.page.getByTestId("menu-delete-everyone").click();
  await expect(asha.page.getByRole("alertdialog").or(asha.page.getByRole("dialog"))).toContainText("Delete 2 photos for everyone?");
  await asha.page.getByRole("button", { name: "Delete for everyone" }).click();
  await expect(deleted(ben.page)).toHaveCount(4, { timeout: 15_000 });
  await expect(ben.page.getByTestId("bubble-album")).toHaveCount(0);
  await expect(deleted(asha.page)).toHaveCount(4);
  await expect.poll(() => network.attachments.size).toBe(0);

  // Stored, not only shown.
  await ben.page.reload();
  await expect(deleted(ben.page)).toHaveCount(4, { timeout: 30_000 });
  await expect(ben.page.getByTestId("thread")).not.toContainText("quayside");

  expectNoPlaintext(network, ["quayside", "gate word", "Wrong harbour", "Thanks"]);
  expect(asha.problems).toEqual([]);
  expect(ben.problems).toEqual([]);
  await asha.context.close();
  await ben.context.close();
});

test("group: the admin deletes another member's message for everyone; a member is offered it only for their own", async ({ browser }) => {
  test.setTimeout(240_000);
  const network = new FakeUpNetwork();
  const asha = await member(browser, network, ASHA);
  const ben = await member(browser, network, BEN);
  const chiara = await member(browser, network, CHIARA);
  await enter(asha.page);
  await enter(ben.page);
  await enter(chiara.page);

  // Asha creates the group: she is its admin.
  await asha.page.getByTestId("new-chat").click();
  await asha.page.getByTestId("new-group-action").click();
  await asha.page.getByTestId("group-member-option").filter({ hasText: "Ben Okafor" }).click();
  await asha.page.getByTestId("group-member-option").filter({ hasText: "Chiara Bianchi" }).click();
  await asha.page.getByTestId("group-next").click();
  await asha.page.getByTestId("group-name-input").fill("Harbour Crew");
  await asha.page.getByTestId("create-group-submit").click();
  await expect(asha.page.getByTestId("conversation-name")).toHaveText("Harbour Crew", { timeout: 15_000 });
  for (const page of [ben.page, chiara.page]) {
    await page.getByTestId("filter-groups").click();
    await expect(row(page, "Harbour Crew")).toBeVisible({ timeout: 20_000 });
    await row(page, "Harbour Crew").click();
    await expect(page.getByTestId("conversation-name")).toHaveText("Harbour Crew");
  }

  await say(ben.page, "Selling my boat, cheap");
  await say(chiara.page, "Tide table for Friday");
  for (const page of [asha.page, ben.page, chiara.page]) {
    await expect(bubble(page, "Selling my boat, cheap")).toBeVisible({ timeout: 20_000 });
    await expect(bubble(page, "Tide table for Friday")).toBeVisible({ timeout: 20_000 });
  }

  // Chiara, a member: nothing for Ben's message, the offer for her own.
  await openMenu(chiara.page, "Selling my boat, cheap");
  await expect(chiara.page.getByTestId("menu-delete")).toBeVisible();
  await expect(chiara.page.getByTestId("menu-delete-everyone")).toHaveCount(0);
  await chiara.page.keyboard.press("Escape");
  await openMenu(chiara.page, "Tide table for Friday");
  await expect(chiara.page.getByTestId("menu-delete-everyone")).toBeVisible();
  await chiara.page.keyboard.press("Escape");

  // Asha, the admin, removes Ben's message from every device.
  await deleteForEveryone(asha.page, "Selling my boat, cheap");
  await expect(deleted(asha.page)).toHaveText("You deleted this message");
  await expect(deleted(ben.page)).toHaveText("This message was deleted by an admin", { timeout: 20_000 });
  await expect(deleted(chiara.page)).toHaveText("This message was deleted by an admin", { timeout: 20_000 });
  for (const page of [asha.page, ben.page, chiara.page]) {
    await expect(page.getByTestId("thread")).not.toContainText("Selling my boat");
    await expect(bubble(page, "Tide table for Friday")).toBeVisible();
  }
  // In a group the bubble still says whose message it was.
  await expect(chiara.page.getByTestId("bubble").filter({ has: deleted(chiara.page) }).getByTestId("bubble-sender")).toHaveText("Ben Okafor");

  // Chiara takes her own back.
  await deleteForEveryone(chiara.page, "Tide table for Friday");
  for (const page of [asha.page, ben.page, chiara.page]) {
    await expect(deleted(page)).toHaveCount(2, { timeout: 20_000 });
    await expect(page.getByTestId("thread")).not.toContainText("Tide table");
  }

  expectNoPlaintext(network, ["Selling my boat", "Tide table"]);
  expect(asha.problems).toEqual([]);
  expect(ben.problems).toEqual([]);
  expect(chiara.problems).toEqual([]);
  await asha.context.close();
  await ben.context.close();
  await chiara.context.close();
});
