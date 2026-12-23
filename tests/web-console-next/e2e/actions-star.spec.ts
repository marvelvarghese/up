// up-actions AC-4 in real browsers: a member stars a message; the other side
// of the chat never learns of it; Settings and the chat's info list it, and a
// row opens the chat at that message, loading older messages to get there.
// Real crypto module on both sides; the in-process fake server holds only
// ciphertext.
//
//   pnpm --filter @saas/web-console-next exec next build
//   pnpm --filter @saas/web-console-next-tests test:e2e actions-star
import { expect, test } from "@playwright/test";
import { ASHA, BEN, FakeUpNetwork } from "./fake-up-routes";
import { bubble, enter, expectNoPlaintext, member, newChat, openMenu, row, say } from "./actions-helpers";

const STARRED = "The harbour master is on 555 0100";
/** More than one page of the thread (60), so the starred message is not loaded when the chat opens. */
const FILLER = 64;

test("a starred message stays on the member's side, is listed in Settings and in the chat's info, and a row opens the chat at it", async ({ browser }) => {
  test.setTimeout(300_000);
  const network = new FakeUpNetwork();
  const asha = await member(browser, network, ASHA);
  const ben = await member(browser, network, BEN);
  await enter(asha.page);
  await enter(ben.page);
  await expect.poll(() => network.server.sockets.size).toBe(2);

  await newChat(asha.page, "Ben Okafor");
  await say(asha.page, "What is the harbour master's number?");
  await expect(row(ben.page, "Asha Rao")).toBeVisible({ timeout: 20_000 });
  await row(ben.page, "Asha Rao").click();
  await say(ben.page, STARRED);
  await expect(bubble(asha.page, STARRED)).toBeVisible({ timeout: 20_000 });

  // Asha stars Ben's message: a star by the time on her side, nothing on his.
  const sendsBefore = network.server.sends.length;
  await openMenu(asha.page, STARRED);
  await expect(asha.page.getByTestId("menu-star")).toHaveText("Star");
  await asha.page.getByTestId("menu-star").click();
  await expect(bubble(asha.page, STARRED).getByTestId("bubble-starred")).toBeVisible();
  // Nothing about it was sent to Ben: a note for one's own other devices names only those, and Asha has none.
  const benDevice = network.server.activeDevices(BEN.userId)[0]!;
  await asha.page.waitForTimeout(500);
  const ownOnly = network.server.sends.slice(sendsBefore).filter((send) => (send.body as { ownDevicesOnly?: boolean }).ownDevicesOnly);
  expect(ownOnly.flatMap((send) => send.body.envelopes.map((envelope) => envelope.deviceId))).not.toContain(benDevice.id);
  expect(network.server.conversations.size).toBe(1);
  await expect(ben.page.getByTestId("bubble-starred")).toHaveCount(0);

  // More than a page of later messages, so the starred one scrolls out of what a fresh thread loads.
  // The text ends in a word, not the number: a bubble's text is followed by its time, and "Later message 6"
  // at 4:02 reads "Later message 64:02", which a search for message 64 also found (twice a day, for an hour).
  for (let i = 1; i <= FILLER; i++) await say(asha.page, `Later message ${i} sent`);
  await expect(bubble(ben.page, `Later message ${FILLER} sent`)).toBeVisible({ timeout: 60_000 });
  await expect(ben.page.getByTestId("bubble-starred")).toHaveCount(0);

  // Settings → Starred messages lists it, with who said it and in which chat.
  await asha.page.getByTestId("open-settings").click();
  await asha.page.getByTestId("settings-link-starred").click();
  const listed = asha.page.getByTestId("settings-starred").getByTestId("starred-row");
  await expect(listed).toHaveCount(1);
  await expect(listed).toContainText(STARRED);
  await expect(listed).toContainText("Ben Okafor");

  // The row opens the chat at the message: older messages load until it is there, and it is marked.
  await listed.click();
  await expect(asha.page.getByTestId("conversation-name")).toHaveText("Ben Okafor");
  const target = bubble(asha.page, STARRED);
  await expect(target).toBeInViewport({ timeout: 30_000 });
  await expect(target).toHaveClass(/ring-2/);
  await expect(target.getByTestId("bubble-starred")).toBeVisible();

  // The chat's info lists it too; from there the same jump works with the thread already open.
  await bubble(asha.page, `Later message ${FILLER} sent`).scrollIntoViewIfNeeded();
  await expect(target).not.toBeInViewport();
  await asha.page.getByTestId("conversation-header").click();
  const inChat = asha.page.getByTestId("starred-in-chat").getByTestId("starred-row");
  await expect(inChat).toHaveCount(1);
  await expect(inChat).toContainText(STARRED);
  await inChat.click();
  await expect(target).toBeInViewport({ timeout: 30_000 });

  // Unstar: the mark and the lists empty.
  await openMenu(asha.page, STARRED);
  await expect(asha.page.getByTestId("menu-star")).toHaveText("Unstar");
  await asha.page.getByTestId("menu-star").click();
  await expect(asha.page.getByTestId("bubble-starred")).toHaveCount(0);
  await asha.page.getByTestId("open-settings").click();
  await asha.page.getByTestId("settings-link-starred").click();
  await expect(asha.page.getByTestId("starred-empty")).toBeVisible();

  // Ben's side never showed anything, and his list is empty.
  await expect(ben.page.getByTestId("bubble-starred")).toHaveCount(0);
  await ben.page.getByTestId("open-settings").click();
  await ben.page.getByTestId("settings-link-starred").click();
  await expect(ben.page.getByTestId("starred-empty")).toBeVisible();

  expectNoPlaintext(network, ["harbour master", "555 0100", "Later message"]);
  expect(network.unhandled).toEqual([]);
  expect(asha.problems).toEqual([]);
  expect(ben.problems).toEqual([]);
  await asha.context.close();
  await ben.context.close();
});
