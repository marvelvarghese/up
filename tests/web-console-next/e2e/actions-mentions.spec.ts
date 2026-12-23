// up-actions AC-6 in real browsers: typing "@" in a group offers its members;
// the mention travels inside the encrypted message; the mentioned member's
// chat row gets an @ mark, muted or not, until they read it. Three members
// with the real crypto module; the in-process fake server holds only
// ciphertext, and of the mention it sees which device's envelope is marked.
//
//   pnpm --filter @saas/web-console-next exec next build
//   pnpm --filter @saas/web-console-next-tests test:e2e actions-mentions
import { expect, test } from "@playwright/test";
import { ASHA, BEN, CHIARA, FakeUpNetwork } from "./fake-up-routes";
import { bubble, enter, expectNoPlaintext, member, newChat, row, say } from "./actions-helpers";

test("@ offers the group's members; the mentioned member's muted chat is marked until read; the bubble shows the mention", async ({ browser }) => {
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
  for (const page of [ben.page, chiara.page]) {
    await page.getByTestId("filter-groups").click();
    await expect(row(page, "Harbour Crew")).toBeVisible({ timeout: 20_000 });
  }
  await say(asha.page, "Morning all");
  await expect(row(chiara.page, "Harbour Crew").getByTestId("chat-row-unread")).toHaveText("1", { timeout: 20_000 });

  // Chiara mutes the group.
  // With a mouse: the row's menu button. On a touch screen that button is not there (FL-1): a long press opens the sheet.
  const groupRow = row(chiara.page, "Harbour Crew");
  if (await chiara.page.evaluate(() => window.matchMedia("(hover: hover)").matches)) {
    await groupRow.hover();
    await chiara.page.getByTestId("chat-row-menu").click();
    await chiara.page.getByTestId("chat-action-mute").click();
  } else {
    await groupRow.evaluate(async (element) => {
      const box = element.getBoundingClientRect();
      const at = { clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 };
      const fire = (type: string) =>
        element.dispatchEvent(new PointerEvent(type, { pointerId: 7, pointerType: "touch", isPrimary: true, bubbles: true, cancelable: true, ...at }));
      fire("pointerdown");
      await new Promise((resolve) => setTimeout(resolve, 650));
      fire("pointerup");
    });
    await chiara.page.getByTestId("chat-sheet-mute").click();
  }
  // How long (up-flow FL-2): until she says otherwise.
  await chiara.page.getByTestId("mute-dialog").getByTestId("mute-always").click();
  await expect(row(chiara.page, "Harbour Crew").getByTestId("chat-muted")).toBeVisible();

  // Asha types "@": the picker offers the other members, not herself; typing narrows it; Enter chooses.
  const input = asha.page.getByTestId("composer-input");
  await input.pressSequentially("Can @");
  const picker = asha.page.getByTestId("mention-picker");
  await expect(picker.getByTestId("mention-option")).toHaveText(["Ben Okafor", "Chiara Bianchi"]);
  await input.pressSequentially("chi");
  await expect(picker.getByTestId("mention-option")).toHaveText(["Chiara Bianchi"]);
  await input.press("Enter");
  await expect(picker).toHaveCount(0);
  await expect(input).toHaveValue("Can @Chiara Bianchi ");
  // Nothing was sent by that Enter.
  await expect(asha.page.getByTestId("bubble")).toHaveCount(1);
  await input.pressSequentially("check the moorings?");
  const sendsBefore = network.server.sends.length;
  await asha.page.getByTestId("composer-send").click();
  await expect(input).toHaveValue("");

  // Her own bubble shows the mention as one.
  const mine = bubble(asha.page, "check the moorings?");
  await expect(mine.getByTestId("mention")).toHaveText("@Chiara Bianchi");

  // Chiara's row: the @ mark, although the chat is muted. Ben's: unread, no mark.
  await expect(row(chiara.page, "Harbour Crew").getByTestId("chat-row-mention")).toBeVisible({ timeout: 20_000 });
  await expect(row(chiara.page, "Harbour Crew").getByTestId("chat-muted")).toBeVisible();
  await expect(row(ben.page, "Harbour Crew").getByTestId("chat-row-unread")).toHaveText("2", { timeout: 20_000 });
  await expect(row(ben.page, "Harbour Crew").getByTestId("chat-row-mention")).toHaveCount(0);

  // The server was told which devices the message mentions (Chiara's, so her mute lets the wake-up through) and nothing of the text.
  const chiaraDevice = network.server.activeDevices(CHIARA.userId)[0]!;
  const mentioned = network.server.sends
    .slice(sendsBefore)
    .flatMap((send) => send.body.envelopes)
    .filter((envelope) => (envelope as { mention?: boolean }).mention === true)
    .map((envelope) => envelope.deviceId);
  expect(mentioned).toEqual([chiaraDevice.id]);

  // Chiara opens the chat: the mention is hers (marked as such), and the row's mark goes.
  await row(chiara.page, "Harbour Crew").click();
  const hers = bubble(chiara.page, "check the moorings?").getByTestId("mention");
  await expect(hers).toHaveText("@Chiara Bianchi");
  await expect(hers).toHaveAttribute("data-user-id", CHIARA.userId);
  await expect(row(chiara.page, "Harbour Crew").getByTestId("chat-row-mention")).toHaveCount(0);
  // For Ben it is a mention of someone else.
  await row(ben.page, "Harbour Crew").click();
  await expect(bubble(ben.page, "check the moorings?").getByTestId("mention")).toHaveAttribute("data-user-id", CHIARA.userId);

  // A name typed out by hand mentions too; picking with a press works; Escape closes the list.
  await ben.page.getByTestId("composer-input").pressSequentially("@");
  await expect(ben.page.getByTestId("mention-picker").getByTestId("mention-option")).toHaveText(["Asha Rao", "Chiara Bianchi"]);
  await ben.page.getByTestId("composer-input").press("Escape");
  await expect(ben.page.getByTestId("mention-picker")).toHaveCount(0);
  // It stays closed while the chat goes on around it (a message arriving redraws the thread).
  await say(asha.page, "Tide turns at four");
  await expect(bubble(ben.page, "Tide turns at four")).toBeVisible({ timeout: 20_000 });
  await expect(ben.page.getByTestId("composer-input")).toHaveValue("@");
  await expect(ben.page.getByTestId("mention-picker")).toHaveCount(0);
  await ben.page.getByTestId("composer-input").fill("");
  await say(ben.page, "@Asha Rao on my way");
  await expect(bubble(asha.page, "on my way").getByTestId("mention")).toHaveText("@Asha Rao", { timeout: 20_000 });
  await chiara.page.getByTestId("composer-input").pressSequentially("Thanks @");
  await chiara.page.getByTestId("mention-picker").getByTestId("mention-option").filter({ hasText: "Ben Okafor" }).click();
  await expect(chiara.page.getByTestId("composer-input")).toHaveValue("Thanks @Ben Okafor ");
  await chiara.page.getByTestId("composer-send").click();
  await expect(bubble(ben.page, "Thanks").getByTestId("mention")).toHaveText("@Ben Okafor", { timeout: 20_000 });

  // A direct chat has no picker.
  await newChat(asha.page, "Ben Okafor");
  await asha.page.getByTestId("composer-input").pressSequentially("@");
  await asha.page.waitForTimeout(300);
  await expect(asha.page.getByTestId("mention-picker")).toHaveCount(0);

  expectNoPlaintext(network, ["moorings", "Morning all", "on my way", "Chiara Bianchi", "Thanks"]);
  expect(asha.problems).toEqual([]);
  expect(ben.problems).toEqual([]);
  expect(chiara.problems).toEqual([]);
  await asha.context.close();
  await ben.context.close();
  await chiara.context.close();
});
