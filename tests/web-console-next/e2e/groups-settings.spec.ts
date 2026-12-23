// up-groups GR-2 in real browsers: an admin limits who may send messages and
// who may edit the group's details. Three members (Asha, Ben, Chiara) in
// three browser contexts with the real crypto module, over the in-process
// FakeUpServer.
import { expect, test, type Page } from "@playwright/test";
import { ASHA, BEN, CHIARA, FakeUpNetwork } from "./fake-up-routes";
import { bubble, enter, member, row, say } from "./actions-helpers";

const notice = (page: Page, text: string) => page.getByTestId("group-notice").filter({ hasText: text });

async function openGroup(page: Page, name: string): Promise<void> {
  await page.getByTestId("filter-groups").click();
  await expect(row(page, name)).toBeVisible({ timeout: 20_000 });
  await row(page, name).click();
  await expect(page.getByTestId("conversation-name")).toHaveText(name);
}

test("GR-2: only admins send, the composer says why it is closed, and everyone may edit when an admin says so", async ({ browser }) => {
  test.setTimeout(240_000);
  const network = new FakeUpNetwork();
  const asha = await member(browser, network, ASHA);
  const ben = await member(browser, network, BEN);
  const chiara = await member(browser, network, CHIARA);
  for (const m of [asha, ben, chiara]) await enter(m.page);

  await asha.page.getByTestId("new-chat").click();
  await asha.page.getByTestId("new-group-action").click();
  await asha.page.getByTestId("group-member-option").filter({ hasText: "Ben Okafor" }).click();
  await asha.page.getByTestId("group-member-option").filter({ hasText: "Chiara Bianchi" }).click();
  await asha.page.getByTestId("group-next").click();
  await asha.page.getByTestId("group-name-input").fill("Harbour Crew");
  await asha.page.getByTestId("create-group-submit").click();
  await expect(asha.page.getByTestId("conversation-name")).toHaveText("Harbour Crew", { timeout: 15_000 });

  await openGroup(ben.page, "Harbour Crew");
  await openGroup(chiara.page, "Harbour Crew");
  await expect(ben.page.getByTestId("composer-input")).toBeEnabled({ timeout: 20_000 });
  await say(ben.page, "Morning all");
  await expect(bubble(asha.page, "Morning all")).toBeVisible({ timeout: 20_000 });

  // -- Only admins send ----------------------------------------------------------
  await asha.page.getByTestId("conversation-header").click();
  await expect(asha.page.getByTestId("group-settings")).toBeVisible();
  await expect(asha.page.getByTestId("group-setting-send")).toHaveValue("everyone");
  await expect(asha.page.getByTestId("group-setting-edit")).toHaveValue("admins");
  await asha.page.getByTestId("group-setting-send").selectOption("admins");
  await expect(notice(asha.page, "You changed this group so that only admins can send messages")).toBeVisible();

  // Ben's composer is closed and says why; group info shows the setting, which he cannot change.
  await expect(notice(ben.page, "Asha Rao changed this group so that only admins can send messages")).toBeVisible({ timeout: 20_000 });
  await expect(ben.page.getByTestId("composer-input")).toBeDisabled();
  await expect(ben.page.getByTestId("composer-input")).toHaveAttribute("placeholder", "Only admins can send messages");
  await ben.page.getByTestId("conversation-header").click();
  await expect(ben.page.getByTestId("group-setting-send")).toHaveText("Only admins");
  await expect(ben.page.locator("select[data-testid='group-setting-send']")).toHaveCount(0);

  // The admin's message still reaches everyone.
  await say(asha.page, "Harbour closed on Friday");
  await expect(bubble(ben.page, "Harbour closed on Friday")).toBeVisible({ timeout: 20_000 });
  await expect(bubble(chiara.page, "Harbour closed on Friday")).toBeVisible({ timeout: 20_000 });
  await expect(chiara.page.getByTestId("composer-input")).toBeDisabled();

  // -- Everyone may edit ---------------------------------------------------------
  await expect(ben.page.getByTestId("group-rename-button")).toHaveCount(0);
  await asha.page.getByTestId("group-setting-edit").selectOption("everyone");
  await expect(notice(ben.page, "Asha Rao changed this group so that everyone can edit its name, photo and description")).toBeVisible({ timeout: 20_000 });
  await ben.page.getByTestId("group-rename-button").click();
  await ben.page.getByTestId("group-rename-input").fill("Harbour Core");
  await ben.page.getByTestId("group-rename-save").click();
  await expect(ben.page.getByTestId("group-info-name")).toHaveText("Harbour Core");
  await expect(asha.page.getByTestId("conversation-name")).toHaveText("Harbour Core", { timeout: 20_000 });
  await expect(chiara.page.getByTestId("conversation-name")).toHaveText("Harbour Core", { timeout: 20_000 });
  // Ben still cannot change the settings.
  await expect(ben.page.locator("select[data-testid='group-setting-edit']")).toHaveCount(0);

  // -- Open again ----------------------------------------------------------------
  await asha.page.getByTestId("group-setting-send").selectOption("everyone");
  await expect(ben.page.getByTestId("composer-input")).toBeEnabled({ timeout: 20_000 });
  await say(ben.page, "Back again");
  await expect(bubble(chiara.page, "Back again")).toBeVisible({ timeout: 20_000 });

  // The server holds no setting: only who is in the group and who its admins are.
  const held = JSON.stringify([...network.server.conversations.values()]);
  expect(held).not.toContain("everyone");
  expect(held).not.toContain("Harbour");
  expect(network.unhandled).toEqual([]);
  for (const m of [asha, ben, chiara]) expect(m.problems).toEqual([]);
  for (const m of [asha, ben, chiara]) await m.context.close();
});
