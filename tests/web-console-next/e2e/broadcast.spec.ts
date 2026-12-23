// up-groups GR-6 in real browsers: a broadcast list, and one message sent to
// it arriving in each person's own chat with the sender. Three members in
// three browser contexts with the real crypto module, over the in-process
// FakeUpServer.
import { expect, test, type Page } from "@playwright/test";
import { ASHA, BEN, CHIARA, FakeUpNetwork } from "./fake-up-routes";
import { bubble, enter, member, row, say } from "./actions-helpers";

async function openLists(page: Page): Promise<void> {
  await expect(page.getByRole("menu")).toHaveCount(0);
  await page.getByTestId("overflow-menu").click();
  await page.getByTestId("menu-broadcast").click();
  await expect(page.getByTestId("broadcast-dialog")).toBeVisible();
}

test("GR-6: a broadcast list; one message to it lands in each person's direct chat, and nobody sees the list or each other", async ({ browser }) => {
  test.setTimeout(240_000);
  const network = new FakeUpNetwork();
  const asha = await member(browser, network, ASHA);
  const ben = await member(browser, network, BEN);
  const chiara = await member(browser, network, CHIARA);
  for (const m of [asha, ben, chiara]) await enter(m.page);

  // -- Asha makes a list --------------------------------------------------------------
  await openLists(asha.page);
  const dialog = asha.page.getByTestId("broadcast-dialog");
  await expect(dialog.getByTestId("broadcast-empty")).toBeVisible();
  await dialog.getByTestId("broadcast-new").click();
  await expect(dialog.getByTestId("broadcast-save")).toBeDisabled();
  await dialog.getByTestId("broadcast-name-input").fill("Sailing crew");
  await dialog.locator(`[data-testid="broadcast-person"][data-user-id="${BEN.userId}"]`).click();
  await dialog.locator(`[data-testid="broadcast-person"][data-user-id="${CHIARA.userId}"]`).click();
  await expect(dialog.getByTestId("broadcast-chosen")).toHaveText("2 people chosen");
  await dialog.getByTestId("broadcast-save").click();
  await expect(dialog.getByTestId("broadcast-list-name")).toHaveText("Sailing crew");
  await expect(dialog.getByTestId("broadcast-recipients")).toContainText("2 recipients");
  await expect(dialog.getByTestId("broadcast-recipients")).toContainText("Ben Okafor and Chiara Bianchi");

  // -- One message to the list -----------------------------------------------------------
  await expect(dialog.getByTestId("broadcast-send")).toBeDisabled();
  await dialog.getByTestId("broadcast-input").fill("Sailing at six on Saturday");
  await dialog.getByTestId("broadcast-send").click();
  await expect(dialog.getByTestId("broadcast-sent-row")).toHaveCount(1);
  await expect(dialog.getByTestId("broadcast-sent-row")).toContainText("Sailing at six on Saturday");
  await expect(dialog.getByTestId("broadcast-sent-row")).toContainText("Sent to 2 people");
  await expect(dialog.getByTestId("broadcast-input")).toHaveValue("");

  // Each of them gets it in their own chat with Asha, as a message from her.
  for (const m of [ben, chiara]) {
    await expect(row(m.page, "Asha Rao")).toBeVisible({ timeout: 30_000 });
    await expect(m.page.getByTestId("chat-row")).toHaveCount(1);
    await row(m.page, "Asha Rao").click();
    await expect(m.page.getByTestId("conversation-name")).toHaveText("Asha Rao");
    await expect(bubble(m.page, "Sailing at six on Saturday")).toBeVisible({ timeout: 20_000 });
  }
  // Nothing on Ben's screen names Chiara or the list: not the chat, not the contact's info.
  await ben.page.getByTestId("conversation-header").click();
  await expect(ben.page.getByTestId("contact-info")).toBeVisible();
  await expect(ben.page.getByText("Chiara Bianchi")).toHaveCount(0);
  await expect(ben.page.getByText("Sailing crew")).toHaveCount(0);

  // A reply goes to Asha alone.
  await say(ben.page, "I'm in");
  await asha.page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(row(asha.page, "Ben Okafor")).toBeVisible({ timeout: 20_000 });
  await row(asha.page, "Ben Okafor").click();
  await expect(bubble(asha.page, "Sailing at six on Saturday")).toBeVisible({ timeout: 20_000 });
  await expect(bubble(asha.page, "I'm in")).toBeVisible({ timeout: 20_000 });
  await expect(chiara.page.getByTestId("bubble")).toHaveCount(1);

  // The server holds two direct conversations and nothing about a list.
  const conversations = [...network.server.conversations.values()];
  expect(conversations.map((conversation) => conversation.kind)).toEqual(["direct", "direct"]);
  expect(JSON.stringify(conversations)).not.toContain("Sailing");

  // -- The list is still there after a reload, and can be deleted ----------------------
  await asha.page.reload();
  await expect(asha.page.getByTestId("messenger-shell")).toBeVisible({ timeout: 30_000 });
  await openLists(asha.page);
  await expect(dialog.getByTestId("broadcast-list-row")).toHaveCount(1);
  await expect(dialog.getByTestId("broadcast-list-row")).toContainText("Sailing crew");
  await expect(dialog.getByTestId("broadcast-list-row")).toContainText("2 recipients");
  await dialog.getByTestId("broadcast-list-row").click();
  await expect(dialog.getByTestId("broadcast-sent-row")).toContainText("Sailing at six on Saturday");
  await dialog.getByTestId("broadcast-delete").click();
  const removal = asha.page.getByRole("dialog").filter({ hasText: "Delete “Sailing crew”?" });
  await expect(removal).toContainText("stay in each person's chat");
  await removal.getByRole("button", { name: "Delete list" }).click();
  await expect(dialog.getByTestId("broadcast-empty")).toBeVisible();

  expect(network.unhandled).toEqual([]);
  for (const m of [asha, ben, chiara]) expect(m.problems).toEqual([]);
  for (const m of [asha, ben, chiara]) await m.context.close();
});
