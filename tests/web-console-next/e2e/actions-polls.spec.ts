// up-actions AC-7 in real browsers: a poll in a group of three. A member asks
// a question from the attach menu; everyone votes; every browser tallies the
// votes it has received and shows the same result, live; a vote can be
// changed. Real crypto module on every side; the in-process fake server holds
// only ciphertext.
//
//   pnpm --filter @saas/web-console-next exec next build
//   pnpm --filter @saas/web-console-next-tests test:e2e actions-polls
import { expect, test, type Page } from "@playwright/test";
import { ASHA, BEN, CHIARA, FakeUpNetwork } from "./fake-up-routes";
import { enter, expectNoPlaintext, member, openAttachMenu, row } from "./actions-helpers";

const counts = (page: Page) => page.getByTestId("poll").getByTestId("poll-count");
const option = (page: Page, text: string) => page.getByTestId("poll").getByTestId("poll-option").filter({ hasText: text });

test("a poll in a group of three: asked from the attach menu, voted on by everyone, tallied the same in every browser, and a vote changed", async ({ browser }) => {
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
    await row(page, "Harbour Crew").click();
    await expect(page.getByTestId("conversation-name")).toHaveText("Harbour Crew");
  }

  // The paperclip is a menu now; "Photo or file" still opens the picker.
  await openAttachMenu(asha.page);
  const chooser = asha.page.waitForEvent("filechooser");
  await asha.page.getByTestId("attach-file").click();
  await (await chooser).setFiles([]);

  // Asha writes the poll: a question and three options. It cannot be sent until it has two different options.
  await openAttachMenu(asha.page);
  await asha.page.getByTestId("attach-poll").click();
  const dialog = asha.page.getByTestId("poll-dialog");
  await dialog.getByTestId("poll-question-input").fill("When do we sail?");
  await expect(dialog.getByTestId("poll-send")).toBeDisabled();
  await dialog.getByTestId("poll-option-input").nth(0).fill("Dawn");
  await dialog.getByTestId("poll-option-input").nth(1).fill("dawn");
  await expect(dialog.getByTestId("poll-error")).toContainText("the same");
  await expect(dialog.getByTestId("poll-send")).toBeDisabled();
  await dialog.getByTestId("poll-option-input").nth(1).fill("Noon");
  await dialog.getByTestId("poll-option-add").click();
  await dialog.getByTestId("poll-option-input").nth(2).fill("Dusk");
  await dialog.getByTestId("poll-send").click();
  await expect(dialog).toHaveCount(0);

  // Everyone has it: the question, three options, no votes.
  for (const page of [asha.page, ben.page, chiara.page]) {
    await expect(page.getByTestId("poll-question")).toHaveText("When do we sail?", { timeout: 20_000 });
    await expect(page.getByTestId("poll").getByTestId("poll-option")).toHaveText([/Dawn/, /Noon/, /Dusk/]);
    await expect(counts(page)).toHaveText(["0", "0", "0"]);
    await expect(page.getByTestId("poll-total")).toHaveText("No votes yet");
  }

  // Asha: Dawn. Ben: Noon. Chiara: Dawn. Every browser shows 2, 1, 0 and its own choice.
  await option(asha.page, "Dawn").click();
  await option(ben.page, "Noon").click();
  await option(chiara.page, "Dawn").click();
  for (const page of [asha.page, ben.page, chiara.page]) {
    await expect(counts(page)).toHaveText(["2", "1", "0"], { timeout: 20_000 });
    await expect(page.getByTestId("poll-total")).toHaveText("3 people voted");
  }
  await expect(option(ben.page, "Noon")).toHaveAttribute("data-chosen", "true");
  await expect(option(ben.page, "Dawn")).toHaveAttribute("data-chosen", "false");
  await expect(option(asha.page, "Dawn")).toHaveAttribute("data-chosen", "true");

  // Ben changes his vote: counted once, in the new place, everywhere.
  await option(ben.page, "Dusk").click();
  for (const page of [asha.page, ben.page, chiara.page]) await expect(counts(page)).toHaveText(["2", "0", "1"], { timeout: 20_000 });
  await expect(option(ben.page, "Dusk")).toHaveAttribute("data-chosen", "true");
  await expect(option(ben.page, "Noon")).toHaveAttribute("data-chosen", "false");
  // Chiara takes hers back by pressing it again.
  await option(chiara.page, "Dawn").click();
  for (const page of [asha.page, ben.page, chiara.page]) {
    await expect(counts(page)).toHaveText(["1", "0", "1"], { timeout: 20_000 });
    await expect(page.getByTestId("poll-total")).toHaveText("2 people voted");
  }

  // It is still one bubble, and the tally is stored: a reload shows it again.
  await expect(ben.page.getByTestId("bubble")).toHaveCount(1);
  await ben.page.reload();
  await expect(counts(ben.page)).toHaveText(["1", "0", "1"], { timeout: 30_000 });
  await expect(option(ben.page, "Dusk")).toHaveAttribute("data-chosen", "true");

  expectNoPlaintext(network, ["When do we sail", "Dawn", "Noon", "Dusk"]);
  expect(asha.problems).toEqual([]);
  expect(ben.problems).toEqual([]);
  expect(chiara.problems).toEqual([]);
  await asha.context.close();
  await ben.context.close();
  await chiara.context.close();
});
