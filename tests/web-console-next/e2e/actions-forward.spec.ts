// up-actions AC-3 in real browsers: select several messages, forward them to
// another chat (a text and a photo: the photo opens for the new recipient
// from the upload that already exists), forward one to two chats at once,
// and delete several for me in one step. Real crypto module on every side;
// the in-process fake server holds only ciphertext.
//
//   pnpm --filter @saas/web-console-next exec next build
//   pnpm --filter @saas/web-console-next-tests test:e2e actions-forward
import { expect, test } from "@playwright/test";
import { ASHA, BEN, CHIARA, FakeUpNetwork } from "./fake-up-routes";
import { bubble, enter, expectNoPlaintext, member, newChat, openMenu, row, say } from "./actions-helpers";

/** A small real PNG (1x1), so the browser can decode it for the preview. */
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

test("a text and a photo are selected and forwarded to another chat; the photo opens there without a second upload", async ({ browser }) => {
  test.setTimeout(240_000);
  const network = new FakeUpNetwork();
  const asha = await member(browser, network, ASHA);
  const ben = await member(browser, network, BEN);
  const chiara = await member(browser, network, CHIARA);
  await enter(asha.page);
  await enter(ben.page);
  await enter(chiara.page);
  await expect.poll(() => network.server.sockets.size).toBe(3);

  // Asha → Ben: a text, then a photo with a caption.
  await newChat(asha.page, "Ben Okafor");
  await say(asha.page, "Ferry leaves at nine");
  await asha.page.getByTestId("composer-input").fill("The timetable");
  await asha.page.getByTestId("attach-input").setInputFiles({ name: "timetable.png", mimeType: "image/png", buffer: PNG });
  // The preview first (up-media MD-1), with the caption carried over; then it is sent.
  await expect(asha.page.getByTestId("preview-caption")).toHaveValue("The timetable");
  await asha.page.getByTestId("preview-send").click();
  await expect(row(ben.page, "Asha Rao")).toBeVisible({ timeout: 20_000 });
  await row(ben.page, "Asha Rao").click();
  await expect(bubble(ben.page, "Ferry leaves at nine")).toBeVisible();
  await expect(bubble(ben.page, "The timetable")).toBeVisible({ timeout: 20_000 });
  await expect.poll(() => network.attachments.size).toBe(1);
  const [attachmentId] = [...network.attachments.keys()];

  // Ben enters selection from the menu, then taps the photo's bubble: two selected.
  await openMenu(ben.page, "Ferry leaves at nine");
  await ben.page.getByTestId("menu-select").click();
  await expect(ben.page.getByTestId("selection-count")).toHaveText("1 selected");
  await bubble(ben.page, "The timetable").click();
  await expect(ben.page.getByTestId("selection-count")).toHaveText("2 selected");
  await expect(ben.page.locator('[data-testid="message-row"][data-selected="true"]')).toHaveCount(2);
  // A tap in selection mode selects; it does not open the photo or a menu.
  await expect(ben.page.getByTestId("image-lightbox")).toHaveCount(0);
  // Tapping again deselects; tapping once more selects again.
  await bubble(ben.page, "The timetable").click();
  await expect(ben.page.getByTestId("selection-count")).toHaveText("1 selected");
  await bubble(ben.page, "The timetable").click();
  await expect(ben.page.getByTestId("selection-count")).toHaveText("2 selected");

  // Forward both to Chiara, with whom Ben has no chat yet.
  await ben.page.getByTestId("selection-forward").click();
  const dialog = ben.page.getByTestId("forward-dialog");
  await expect(dialog).toContainText("Forward 2 messages");
  await expect(dialog.getByTestId("forward-send")).toBeDisabled();
  await dialog.getByTestId("forward-search").fill("chi");
  await expect(dialog.getByTestId("forward-target")).toHaveCount(1);
  await dialog.getByTestId("forward-target").filter({ hasText: "Chiara Bianchi" }).click();
  await dialog.getByTestId("forward-send").click();
  await expect(dialog).toHaveCount(0);
  // Selection ends once they are sent.
  await expect(ben.page.getByTestId("selection-bar")).toHaveCount(0);

  // Chiara gets both from Ben, in order, each marked Forwarded, and the photo loads.
  await expect(row(chiara.page, "Ben Okafor")).toBeVisible({ timeout: 20_000 });
  await row(chiara.page, "Ben Okafor").click();
  await expect(chiara.page.getByTestId("bubble")).toHaveCount(2, { timeout: 20_000 });
  await expect(chiara.page.getByTestId("bubble").nth(0)).toContainText("Ferry leaves at nine");
  await expect(chiara.page.getByTestId("bubble").nth(1)).toContainText("The timetable");
  await expect(chiara.page.getByTestId("bubble-forwarded")).toHaveCount(2);
  await expect(chiara.page.getByTestId("bubble-image")).toHaveAttribute("data-loaded", "full", { timeout: 20_000 });
  // The same ciphertext Asha uploaded: nothing was uploaded again, and Chiara fetched that one.
  expect(network.attachments.size).toBe(1);
  expect(network.attachmentFetches).toContain(`${CHIARA.userId}->${attachmentId}`);
  // The originals in Asha's and Ben's chat are not marked.
  await expect(asha.page.getByTestId("bubble-forwarded")).toHaveCount(0);
  await expect(ben.page.getByTestId("bubble-forwarded")).toHaveCount(0);

  // One message, from its menu, to two chats at once: Chiara and back to Asha.
  await openMenu(ben.page, "Ferry leaves at nine");
  await ben.page.getByTestId("menu-forward").click();
  await expect(dialog).toContainText("Forward message");
  await dialog.getByTestId("forward-target").filter({ hasText: "Chiara Bianchi" }).click();
  await dialog.getByTestId("forward-target").filter({ hasText: "Asha Rao" }).click();
  await expect(dialog.getByTestId("forward-send")).toHaveText("Forward to 2 chats");
  await dialog.getByTestId("forward-send").click();
  await expect(dialog).toHaveCount(0);
  await expect(chiara.page.getByTestId("bubble")).toHaveCount(3, { timeout: 20_000 });
  await expect(asha.page.getByTestId("bubble-forwarded")).toHaveCount(1, { timeout: 20_000 });
  await expect(ben.page.getByTestId("bubble-forwarded")).toHaveCount(1);

  // Copy ends selection (what is copied is covered by the unit tests: browsers guard the clipboard).
  await openMenu(ben.page, ben.page.getByTestId("bubble").first());
  await ben.page.getByTestId("menu-select").click();
  await ben.page.getByTestId("selection-copy").click();
  await expect(ben.page.getByTestId("selection-bar")).toHaveCount(0);

  // Delete for me, several in one step: gone from Ben's device, still on Asha's.
  await openMenu(ben.page, ben.page.getByTestId("bubble").first());
  await ben.page.getByTestId("menu-select").click();
  await bubble(ben.page, "The timetable").click();
  await ben.page.getByTestId("selection-delete").click();
  await ben.page.getByRole("button", { name: "Delete for me" }).last().click();
  await expect(ben.page.getByTestId("bubble")).toHaveCount(1);
  await expect(ben.page.getByTestId("selection-bar")).toHaveCount(0);
  await expect(asha.page.getByTestId("bubble")).toHaveCount(3);
  // Cancel leaves everything as it was.
  await openMenu(ben.page, ben.page.getByTestId("bubble").first());
  await ben.page.getByTestId("menu-select").click();
  await ben.page.getByTestId("selection-cancel").click();
  await expect(ben.page.getByTestId("selection-bar")).toHaveCount(0);
  await expect(ben.page.getByTestId("bubble")).toHaveCount(1);

  expectNoPlaintext(network, ["Ferry leaves", "The timetable"]);
  expect(asha.problems).toEqual([]);
  expect(ben.problems).toEqual([]);
  expect(chiara.problems).toEqual([]);
  await asha.context.close();
  await ben.context.close();
  await chiara.context.close();
});

// A forward reuses the original upload. When the original sender takes the
// message back for everyone, the upload goes with it: whoever was forwarded
// the photo and had not opened it yet is told plainly, with no spinner.
test("a forwarded photo whose original was deleted for everyone says it is no longer available", async ({ browser }) => {
  test.setTimeout(180_000);
  const network = new FakeUpNetwork();
  const asha = await member(browser, network, ASHA);
  const ben = await member(browser, network, BEN);
  const chiara = await member(browser, network, CHIARA);
  await enter(asha.page);
  await enter(ben.page);
  await enter(chiara.page);
  await expect.poll(() => network.server.sockets.size).toBe(3);

  await newChat(asha.page, "Ben Okafor");
  await asha.page.getByTestId("composer-input").fill("The timetable");
  await asha.page.getByTestId("attach-input").setInputFiles({ name: "timetable.png", mimeType: "image/png", buffer: PNG });
  await asha.page.getByTestId("preview-send").click();
  await expect(row(ben.page, "Asha Rao")).toBeVisible({ timeout: 20_000 });
  await row(ben.page, "Asha Rao").click();
  await expect(bubble(ben.page, "The timetable").getByTestId("bubble-image")).toHaveAttribute("data-loaded", "full", { timeout: 20_000 });
  await expect(bubble(asha.page, "The timetable").getByTestId("bubble-image")).toHaveAttribute("data-loaded", "full", { timeout: 20_000 });
  await expect.poll(() => network.attachments.size).toBe(1);

  // Ben forwards it to Chiara, who does not open the chat yet.
  await openMenu(ben.page, "The timetable");
  await ben.page.getByTestId("menu-forward").click();
  const dialog = ben.page.getByTestId("forward-dialog");
  await dialog.getByTestId("forward-target").filter({ hasText: "Chiara Bianchi" }).click();
  await dialog.getByTestId("forward-send").click();
  await expect(dialog).toHaveCount(0);
  await expect(row(chiara.page, "Ben Okafor")).toBeVisible({ timeout: 20_000 });
  expect(network.attachments.size).toBe(1);

  // Asha deletes the original for everyone: her device removes the upload.
  await openMenu(asha.page, "The timetable");
  await asha.page.getByTestId("menu-delete-everyone").click();
  await asha.page.getByRole("button", { name: "Delete for everyone" }).click();
  await expect(asha.page.getByTestId("bubble-deleted")).toBeVisible();
  await expect.poll(() => network.attachments.size, { timeout: 20_000 }).toBe(0);

  // Chiara opens Ben's forward now: the caption and the small preview are in the message; the file is gone.
  await row(chiara.page, "Ben Okafor").click();
  const forwarded = bubble(chiara.page, "The timetable");
  await expect(forwarded.getByTestId("bubble-forwarded")).toBeVisible({ timeout: 20_000 });
  await expect(forwarded.getByTestId("attachment-gone")).toHaveText("No longer available", { timeout: 20_000 });
  await expect(forwarded.getByLabel("Loading")).toHaveCount(0);
  await expect(forwarded.getByTestId("bubble-image")).not.toHaveAttribute("data-loaded", "full");

  // Nothing went wrong in the page beyond the one request the server answered "not found".
  expect(chiara.problems.filter((problem) => !/\/attachments\/att_[0-9a-f]+/.test(problem))).toEqual([]);
  expect(asha.problems).toEqual([]);
  await asha.context.close();
  await ben.context.close();
  await chiara.context.close();
});
