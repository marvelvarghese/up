// up-groups GR-3 in real browsers: an admin shares a group's invite link (and
// its QR code); a member of the workspace opens it, sees the group's name and
// joins; a reset stops the old link. Three members in three browser contexts
// with the real crypto module, over the in-process FakeUpServer.
import { expect, test, type Page } from "@playwright/test";
import { ASHA, BEN, CHIARA, FakeUpNetwork } from "./fake-up-routes";
import { bubble, enter, member, say } from "./actions-helpers";

const notice = (page: Page, text: string) => page.getByTestId("group-notice").filter({ hasText: text });

test("GR-3: an invite link and its QR code; a workspace member joins with it; a reset stops the old link", async ({ browser }) => {
  test.setTimeout(240_000);
  const network = new FakeUpNetwork();
  const asha = await member(browser, network, ASHA);
  const ben = await member(browser, network, BEN);
  const chiara = await member(browser, network, CHIARA);
  await enter(asha.page);
  await enter(ben.page);

  // Asha makes a group with Ben only.
  await asha.page.getByTestId("new-chat").click();
  await asha.page.getByTestId("new-group-action").click();
  await asha.page.getByTestId("group-member-option").filter({ hasText: "Ben Okafor" }).click();
  await asha.page.getByTestId("group-next").click();
  await asha.page.getByTestId("group-name-input").fill("Harbour Crew");
  await asha.page.getByTestId("create-group-submit").click();
  await expect(asha.page.getByTestId("conversation-name")).toHaveText("Harbour Crew", { timeout: 15_000 });

  // -- The link and its QR code ---------------------------------------------------
  await asha.page.getByTestId("conversation-header").click();
  await expect(asha.page.getByTestId("group-invite")).toBeVisible();
  await asha.page.getByTestId("group-invite-create").click();
  const linkField = asha.page.getByTestId("group-invite-link");
  await expect(linkField).toHaveValue(/\/w\/harbour-street#g=[0-9a-f]{32}&t=[A-Za-z0-9_-]{22}&n=Harbour\+Crew$/);
  const firstLink = await linkField.inputValue();
  await asha.page.getByTestId("group-invite-qr-toggle").click();
  await expect(asha.page.getByTestId("group-invite-qr")).toBeVisible();
  // The server holds the token and not the name.
  const conversationId = [...network.server.invites.keys()][0]!;
  expect(firstLink).toContain(network.server.invites.get(conversationId)!.token);
  expect(JSON.stringify([...network.server.invites.values()])).not.toContain("Harbour");

  // Ben, a plain member, is not offered the link.
  await ben.page.getByTestId("filter-groups").click();
  await ben.page.getByTestId("chat-row").filter({ hasText: "Harbour Crew" }).click();
  await ben.page.getByTestId("conversation-header").click();
  await expect(ben.page.getByTestId("group-info")).toBeVisible();
  await expect(ben.page.getByTestId("group-invite")).toHaveCount(0);

  // -- Chiara opens the link in a browser that has not been set up yet ---------------
  await chiara.page.goto(firstLink);
  await expect(chiara.page.getByTestId("first-run-notice")).toBeVisible({ timeout: 30_000 });
  await chiara.page.getByTestId("first-run-continue").click();
  const dialog = chiara.page.getByTestId("group-join-dialog");
  await expect(dialog).toBeVisible({ timeout: 20_000 });
  await expect(dialog.getByTestId("group-join-name")).toHaveText("Join “Harbour Crew”?");
  // The secret is off the address bar once it has been put aside.
  await expect(chiara.page).toHaveURL(/\/w\/harbour-street$/);
  await dialog.getByTestId("group-join-confirm").click();
  await expect(chiara.page.getByTestId("conversation-name")).toHaveText("Harbour Crew", { timeout: 20_000 });
  await expect(notice(chiara.page, "You joined with the invite link")).toBeVisible();

  // The group hears of it, and she is in it for real.
  await expect(notice(asha.page, "Chiara Bianchi joined with the invite link")).toBeVisible({ timeout: 20_000 });
  await expect(asha.page.getByTestId("group-member-count")).toContainText("3 members", { timeout: 20_000 });
  await expect(notice(ben.page, "Chiara Bianchi joined with the invite link")).toBeVisible({ timeout: 20_000 });
  await expect(chiara.page.getByTestId("composer-input")).toBeEnabled({ timeout: 20_000 });
  await say(chiara.page, "Hello, I used the link");
  await expect(bubble(asha.page, "Hello, I used the link")).toBeVisible({ timeout: 20_000 });
  await expect(bubble(ben.page, "Hello, I used the link")).toBeVisible({ timeout: 20_000 });

  // -- A reset stops the old link ---------------------------------------------------
  await asha.page.getByTestId("group-invite-reset").click();
  const resetting = asha.page.getByRole("dialog").filter({ hasText: "Reset the invite link?" });
  await resetting.getByRole("button", { name: "Reset link" }).click();
  await expect(linkField).not.toHaveValue(firstLink);
  const secondLink = await linkField.inputValue();

  // Asha removes Chiara, who then tries the link she still has.
  await expect(asha.page.getByRole("dialog")).toHaveCount(0);
  await asha.page.locator(`[data-testid="member-menu"][data-user-id="${CHIARA.userId}"]`).click();
  await asha.page.getByTestId("remove-member").click();
  await asha.page.getByRole("dialog").filter({ hasText: "Remove Chiara Bianchi from the group?" }).getByRole("button", { name: "Remove" }).click();
  await expect(asha.page.getByTestId("group-member-count")).toContainText("2 members", { timeout: 15_000 });
  await expect.poll(() => network.server.conversations.get(conversationId)?.members.includes(CHIARA.userId)).toBe(false);

  await chiara.page.goto(firstLink);
  await expect(dialog).toBeVisible({ timeout: 30_000 });
  await dialog.getByTestId("group-join-confirm").click();
  await expect(dialog.getByTestId("group-join-error")).toHaveText("This invite link no longer works. Ask an admin of the group for a new one.");
  await dialog.getByTestId("group-join-cancel").click();
  await expect(dialog).toBeHidden();
  expect(network.server.conversations.get(conversationId)?.members).not.toContain(CHIARA.userId);

  // The new link works.
  await chiara.page.goto(secondLink);
  await expect(dialog).toBeVisible({ timeout: 30_000 });
  await dialog.getByTestId("group-join-confirm").click();
  await expect(chiara.page.getByTestId("conversation-name")).toHaveText("Harbour Crew", { timeout: 20_000 });
  await expect.poll(() => network.server.conversations.get(conversationId)?.members.includes(CHIARA.userId)).toBe(true);

  expect(network.unhandled).toEqual([]);
  expect(asha.problems).toEqual([]);
  expect(ben.problems).toEqual([]);
  // Chiara's refused join is a 404 her page logs, and nothing else.
  expect(chiara.problems.filter((problem) => !/\/conversations\/cnv_[0-9a-f]{32}\/join/.test(problem))).toEqual([]);
  for (const m of [asha, ben, chiara]) await m.context.close();
});
