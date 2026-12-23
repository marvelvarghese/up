// up-actions AC-9 in real browsers: a message that will not decrypt is asked
// for again. The fake server damages one ciphertext on its way to Ben; his
// bubble offers "Ask to send again"; Asha's browser starts a fresh session
// and sends it again, and it takes the placeholder's place. Real crypto
// module on both sides; the in-process fake server holds only ciphertext.
//
//   pnpm --filter @saas/web-console-next exec next build
//   pnpm --filter @saas/web-console-next-tests test:e2e actions-resend
import { expect, test } from "@playwright/test";
import { ASHA, BEN, FakeUpNetwork } from "./fake-up-routes";
import { bubble, enter, expectNoPlaintext, member, newChat, row, say } from "./actions-helpers";

test("a message that could not be decrypted is asked for again and replaces its placeholder", async ({ browser }) => {
  test.setTimeout(120_000);
  const network = new FakeUpNetwork();
  const asha = await member(browser, network, ASHA);
  const ben = await member(browser, network, BEN);
  await enter(asha.page);
  await enter(ben.page);
  await expect.poll(() => network.server.sockets.size).toBe(2);

  await newChat(asha.page, "Ben Okafor");
  await say(asha.page, "Morning");
  await expect(row(ben.page, "Asha Rao")).toBeVisible({ timeout: 15_000 });
  await row(ben.page, "Asha Rao").click();
  await expect(bubble(ben.page, "Morning")).toBeVisible();
  // Ben's receipts are back before the next send, so nothing else is in flight to be damaged.
  await expect(bubble(asha.page, "Morning").getByTestId("ticks")).toHaveAttribute("data-status", "read", { timeout: 15_000 });

  // The next send reaches Ben damaged.
  network.server.garbleNextFor.push(BEN.userId);
  await say(asha.page, "The gate word is quayside");
  const placeholder = bubble(ben.page, "Couldn't decrypt this message");
  await expect(placeholder).toBeVisible({ timeout: 15_000 });
  await expect(ben.page.getByTestId("thread")).not.toContainText("quayside");
  await say(asha.page, "See you there");
  await expect(bubble(ben.page, "See you there")).toBeVisible({ timeout: 15_000 });

  // Ben asks; the message comes again and stands where the placeholder stood, before the later one.
  await placeholder.getByTestId("resend-ask").click();
  await expect(bubble(ben.page, "The gate word is quayside")).toBeVisible({ timeout: 20_000 });
  await expect(placeholder).toHaveCount(0);
  await expect(ben.page.getByTestId("resend-ask")).toHaveCount(0);
  await expect(ben.page.getByTestId("bubble-text")).toHaveText([/Morning/, /The gate word is quayside/, /See you there/]);
  // Asha still has it once.
  await expect(bubble(asha.page, "The gate word is quayside")).toHaveCount(1);

  // The fresh session carries on in both directions.
  await say(ben.page, "Got it now");
  await expect(bubble(asha.page, "Got it now")).toBeVisible({ timeout: 15_000 });
  await say(asha.page, "Good");
  await expect(bubble(ben.page, "Good")).toBeVisible({ timeout: 15_000 });
  await expect(ben.page.getByText("Couldn't decrypt this message")).toHaveCount(0);

  expectNoPlaintext(network, ["quayside", "Morning", "Got it now"]);
});
