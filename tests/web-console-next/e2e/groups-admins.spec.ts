// up-groups GR-1 in real browsers: a group's description, more than one
// admin, and the questions asked before removing someone or leaving. Three
// members (Asha, Ben, Chiara) in three browser contexts with the real crypto
// module, over the in-process FakeUpServer.
import { expect, test, type Page } from "@playwright/test";
import { ASHA, BEN, CHIARA, FakeUpNetwork } from "./fake-up-routes";
import { enter, member, row, say } from "./actions-helpers";

const DESCRIPTION = "Boats, tides and who brings lunch.";

const memberRow = (page: Page, userId: string) => page.locator(`[data-testid="group-member-row"][data-user-id="${userId}"]`);
/**
 * Open a member's menu in group info. A menu that was just used is still in
 * the page for a moment while it closes, and a press on its button in that
 * moment closes it for good: wait for it to be gone first.
 */
async function openMemberMenu(page: Page, userId: string): Promise<void> {
  await expect(page.getByRole("menu")).toHaveCount(0);
  await page.locator(`[data-testid="member-menu"][data-user-id="${userId}"]`).click();
  await expect(page.getByRole("menu")).toBeVisible();
}
const notice = (page: Page, text: string) => page.getByTestId("group-notice").filter({ hasText: text });

async function openGroup(page: Page, name: string): Promise<void> {
  await page.getByTestId("filter-groups").click();
  await expect(row(page, name)).toBeVisible({ timeout: 20_000 });
  await row(page, name).click();
  await expect(page.getByTestId("conversation-name")).toHaveText(name);
}

test("GR-1: a description, a second admin, and removing and leaving ask first", async ({ browser }) => {
  test.setTimeout(240_000);
  const network = new FakeUpNetwork();
  const asha = await member(browser, network, ASHA);
  const ben = await member(browser, network, BEN);
  const chiara = await member(browser, network, CHIARA);
  for (const m of [asha, ben, chiara]) await enter(m.page);

  // Asha creates the group.
  await asha.page.getByTestId("new-chat").click();
  await asha.page.getByTestId("new-group-action").click();
  await asha.page.getByTestId("group-member-option").filter({ hasText: "Ben Okafor" }).click();
  await asha.page.getByTestId("group-member-option").filter({ hasText: "Chiara Bianchi" }).click();
  await asha.page.getByTestId("group-next").click();
  await asha.page.getByTestId("group-name-input").fill("Harbour Crew");
  await asha.page.getByTestId("create-group-submit").click();
  await expect(asha.page.getByTestId("conversation-name")).toHaveText("Harbour Crew", { timeout: 15_000 });

  // -- The description ---------------------------------------------------------
  await asha.page.getByTestId("conversation-header").click();
  await expect(asha.page.getByTestId("group-info")).toBeVisible();
  await asha.page.getByTestId("group-description-add").click();
  const input = asha.page.getByTestId("group-description-input");
  await expect(input).toHaveAttribute("maxlength", "512");
  await input.fill(DESCRIPTION);
  await expect(asha.page.getByTestId("group-description-remaining")).toHaveText(`${512 - DESCRIPTION.length} characters left`);
  await asha.page.getByTestId("group-description-save").click();
  await expect(asha.page.getByTestId("group-description")).toHaveText(DESCRIPTION);
  await expect(notice(asha.page, "You changed the group description")).toBeVisible();

  // Ben opens the group for the first time: the description is under the name, and in group info.
  await openGroup(ben.page, "Harbour Crew");
  await expect(ben.page.getByTestId("group-description-banner")).toHaveText(DESCRIPTION, { timeout: 20_000 });
  await expect(notice(ben.page, "Asha Rao changed the group description")).toBeVisible();
  await ben.page.getByTestId("conversation-header").click();
  await expect(ben.page.getByTestId("group-description")).toHaveText(DESCRIPTION);
  // A member who is not an admin reads it and cannot change it or anyone's role.
  await expect(ben.page.getByTestId("group-description-edit")).toHaveCount(0);
  await expect(ben.page.getByTestId("member-menu")).toHaveCount(0);
  // Seen once: leaving the chat and coming back does not show it under the name again.
  await ben.page.getByTestId("group-description-banner-dismiss").click();
  await expect(ben.page.getByTestId("group-description-banner")).toHaveCount(0);

  await openGroup(chiara.page, "Harbour Crew");
  await expect(chiara.page.getByTestId("group-description-banner")).toHaveText(DESCRIPTION, { timeout: 20_000 });

  // The server holds none of it.
  expect(JSON.stringify([...network.server.conversations.values()])).not.toContain("tides");

  // -- The only admin names another before stepping down or leaving -------------
  await asha.page.getByTestId("leave-group").click();
  const successor = asha.page.getByTestId("successor-dialog");
  await expect(successor).toContainText("You are the only admin");
  await expect(successor.getByTestId("successor-confirm")).toBeDisabled();
  await successor.getByRole("button", { name: "Cancel" }).click();
  await expect(successor).toBeHidden();
  await expect(asha.page.getByTestId("group-member-count")).toContainText("3 members");

  await openMemberMenu(asha.page, ASHA.userId);
  await asha.page.getByTestId("step-down-admin").click();
  await expect(successor).toContainText("Choose who takes over");
  await successor.locator(`[data-testid="successor-option"][data-user-id="${BEN.userId}"]`).click();
  await successor.getByTestId("successor-confirm").click();
  await expect(successor).toBeHidden();

  // Ben is the admin now, on every device, and Asha is not.
  await expect(memberRow(asha.page, BEN.userId).getByTestId("admin-badge")).toBeVisible({ timeout: 20_000 });
  await expect(memberRow(asha.page, ASHA.userId).getByTestId("admin-badge")).toHaveCount(0);
  await expect(asha.page.getByTestId("member-menu")).toHaveCount(0);
  await expect(memberRow(ben.page, BEN.userId).getByTestId("admin-badge")).toBeVisible({ timeout: 20_000 });
  await expect(notice(ben.page, "Asha Rao made you an admin")).toBeVisible();
  await expect(notice(chiara.page, "Asha Rao made Ben Okafor an admin")).toBeVisible({ timeout: 20_000 });
  await expect(notice(chiara.page, "Asha Rao is no longer an admin")).toBeVisible();
  expect(network.server.conversations.get([...network.server.conversations.keys()][0]!)?.roles).toMatchObject({
    [ASHA.userId]: "member",
    [BEN.userId]: "admin",
  });

  // Ben makes Chiara an admin and takes it back.
  await openMemberMenu(ben.page, CHIARA.userId);
  await ben.page.getByTestId("make-admin").click();
  await expect(memberRow(ben.page, CHIARA.userId).getByTestId("admin-badge")).toBeVisible({ timeout: 20_000 });
  await expect(notice(chiara.page, "Ben Okafor made you an admin")).toBeVisible({ timeout: 20_000 });
  await openMemberMenu(ben.page, CHIARA.userId);
  await ben.page.getByTestId("dismiss-admin").click();
  await expect(memberRow(ben.page, CHIARA.userId).getByTestId("admin-badge")).toHaveCount(0, { timeout: 20_000 });
  await expect(notice(chiara.page, "Ben Okafor removed you as an admin")).toBeVisible({ timeout: 20_000 });

  // -- Removing asks first -------------------------------------------------------
  await openMemberMenu(ben.page, CHIARA.userId);
  await ben.page.getByTestId("remove-member").click();
  const removal = ben.page.getByRole("dialog").filter({ hasText: "Remove Chiara Bianchi from the group?" });
  await expect(removal).toContainText("will no longer get messages sent to “Harbour Crew”");
  await removal.getByRole("button", { name: "Cancel" }).click();
  await expect(removal).toBeHidden();
  await expect(ben.page.getByTestId("group-member-count")).toContainText("3 members");
  await openMemberMenu(ben.page, CHIARA.userId);
  await ben.page.getByTestId("remove-member").click();
  await removal.getByRole("button", { name: "Remove" }).click();
  await expect(ben.page.getByTestId("group-member-count")).toContainText("2 members", { timeout: 15_000 });

  // -- Leaving asks first --------------------------------------------------------
  await asha.page.getByTestId("leave-group").click();
  const leaving = asha.page.getByRole("dialog").filter({ hasText: "Leave “Harbour Crew”?" });
  await expect(leaving).toContainText("You will stop getting this group's messages");
  await leaving.getByRole("button", { name: "Cancel" }).click();
  await expect(leaving).toBeHidden();
  await expect(asha.page.getByTestId("leave-group")).toBeVisible();
  await asha.page.getByTestId("leave-group").click();
  await leaving.getByRole("button", { name: "Leave" }).click();
  await expect(asha.page.getByTestId("group-info")).toHaveCount(0, { timeout: 20_000 });
  await expect(notice(ben.page, "Asha Rao left the group")).toBeVisible({ timeout: 20_000 });
  await expect(ben.page.getByTestId("group-member-count")).toContainText("1 member", { timeout: 20_000 });

  // Ben, alone, still talks to the group he is the admin of.
  await say(ben.page, "Just me now");

  expect(network.unhandled).toEqual([]);
  for (const m of [asha, ben, chiara]) expect(m.problems).toEqual([]);
  for (const m of [asha, ben, chiara]) await m.context.close();
});
