// up-groups GR-4 in real browsers: a viewer answers a Status with a quick
// reaction and a written reply. Both arrive in the direct chat with the
// poster, quoting the Status; the reaction shows on the poster's viewer list.
import { expect, test } from "@playwright/test";
import { ASHA, BEN, FakeUpNetwork } from "./fake-up-routes";
import { DESKTOP, HOME, bubble, enter, member, row } from "./actions-helpers";

const PHONE = { width: 390, height: 844 };

test("GR-4: react and reply to a Status; both land in the chat with the poster, and the reaction on the viewer list", async ({ browser }) => {
  test.setTimeout(240_000);
  const network = new FakeUpNetwork();
  const asha = await member(browser, network, ASHA, DESKTOP);
  const ben = await member(browser, network, BEN, PHONE);
  await enter(asha.page);
  await enter(ben.page);

  // Asha posts a text Status.
  await asha.page.goto(`${HOME}/status`);
  await asha.page.getByTestId("status-new-text").click();
  await asha.page.getByTestId("status-text-input").fill("Sailing at six. Who's in?");
  await asha.page.getByTestId("status-send").click();
  await expect(asha.page.getByTestId("status-composer")).toHaveCount(0, { timeout: 15_000 });

  // Ben opens it: the reply field and the reactions are under it.
  await ben.page.goto(`${HOME}/status`);
  const author = ben.page.getByTestId("status-recent").getByTestId("status-author").filter({ hasText: "Asha Rao" });
  await expect(author).toBeVisible({ timeout: 30_000 });
  await author.click();
  const viewer = ben.page.getByTestId("status-viewer");
  await expect(viewer.getByTestId("status-text")).toContainText("Sailing at six", { timeout: 15_000 });
  const statusId = await viewer.getAttribute("data-status-id");
  await expect(viewer.getByTestId("status-reaction")).toHaveCount(6);
  const input = viewer.getByTestId("status-reply-input");
  await expect(input).toBeEnabled();
  await expect(input).toHaveAttribute("placeholder", "Reply to Asha Rao…");

  // Writing holds the clock: the item is still this one when the reply goes, however long the typing took.
  await input.fill("Count me in");
  await expect(viewer.getByTestId("status-reply-send")).toBeEnabled();
  await viewer.getByTestId("status-reply-send").click();
  await expect(input).toHaveValue("");
  await expect(ben.page.getByText("Reply sent", { exact: true })).toBeVisible();
  await expect(viewer).toHaveAttribute("data-status-id", statusId!);

  // A quick reaction.
  await viewer.locator('[data-testid="status-reaction"][data-emoji="❤️"]').click();
  await expect(ben.page.getByText("Reaction sent", { exact: true })).toBeVisible();
  await viewer.getByTestId("status-close").click();

  // In Ben's chat with Asha, both quote the Status.
  await ben.page.goto(HOME);
  await row(ben.page, "Asha Rao").click();
  const benReply = bubble(ben.page, "Count me in");
  await expect(benReply).toBeVisible({ timeout: 20_000 });
  await expect(benReply.getByTestId("status-reply-quote")).toContainText("Status");
  await expect(benReply.getByTestId("status-reply-quote")).toContainText("Sailing at six. Who's in?");
  await expect(bubble(ben.page, "❤️").getByTestId("status-reply-quote")).toBeVisible();

  // Asha gets them as messages from Ben, quoting her own Status.
  await asha.page.goto(HOME);
  await expect(row(asha.page, "Ben Okafor")).toBeVisible({ timeout: 20_000 });
  await row(asha.page, "Ben Okafor").click();
  const ashaReply = bubble(asha.page, "Count me in");
  await expect(ashaReply).toBeVisible({ timeout: 20_000 });
  await expect(ashaReply.getByTestId("status-reply-quote")).toContainText("Your status");
  await expect(ashaReply.getByTestId("status-reply-quote")).toContainText("Sailing at six. Who's in?");
  await expect(bubble(asha.page, "❤️").getByTestId("status-reply-quote")).toContainText("Your status");

  // And the reaction is on her Status's viewer list.
  await asha.page.goto(`${HOME}/status`);
  await asha.page.getByTestId("my-status").click();
  const mine = asha.page.getByTestId("status-viewer");
  await expect(mine.getByTestId("status-viewers")).toContainText("Viewed by 1", { timeout: 15_000 });
  // Her own Status has nothing to reply to.
  await expect(mine.getByTestId("status-answer")).toHaveCount(0);
  await mine.getByTestId("status-viewers").click();
  const viewerRow = asha.page.getByTestId("status-viewers-sheet").getByTestId("status-viewer-row");
  await expect(viewerRow).toContainText("Ben Okafor");
  await expect(viewerRow.getByTestId("status-viewer-reaction")).toHaveText("❤️");

  // The server holds ciphertext only: no reply text, no emoji.
  const held = JSON.stringify(network.server.sends.map((send) => send.body));
  expect(held).not.toContain("Count me in");
  expect(network.unhandled).toEqual([]);
  expect(asha.problems).toEqual([]);
  expect(ben.problems).toEqual([]);
  await asha.context.close();
  await ben.context.close();
});
