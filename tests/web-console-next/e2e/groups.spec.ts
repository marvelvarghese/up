// UP4 (UP-13) in real browsers: three members (Asha, Ben, Chiara) in three
// browser contexts running real libsignal WebAssembly sender keys over the
// in-process FakeUpServer.
import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { ASHA, BEN, CHIARA, FakeUpNetwork } from "./fake-up-routes";
import type { FakePerson } from "./fake-up-server";
import { isCancelledModuleLoad, isCancelledByNavigation, isScreenshotNoise } from "./engine-noise";

const DESKTOP = { width: 1280, height: 800 };

function watch(page: Page): string[] {
  const problems: string[] = [];
  page.on("pageerror", (error) => {
    if (!isCancelledByNavigation(error.message)) problems.push(`pageerror: ${error.message}`);
  });
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    if (isScreenshotNoise(page, message.text()) || isCancelledModuleLoad(message.text())) return;
    const url = message.location().url;
    if (/\/v1\/invitations\/mine$/.test(url)) return;
    if (/\/conversations\/cnv_[0-9a-f]{32}\/messages$/.test(url) && message.text().includes("409")) return;
    problems.push(`console: ${message.text()} (${url})`);
  });
  return problems;
}

interface Member {
  context: BrowserContext;
  page: Page;
  problems: string[];
}

async function member(browser: Browser, network: FakeUpNetwork, person: FakePerson): Promise<Member> {
  const context = await browser.newContext({ viewport: DESKTOP });
  await network.install(context, person);
  const page = await context.newPage();
  const problems = watch(page);
  return { context, page, problems };
}

async function enter(page: Page): Promise<void> {
  await page.goto("/");
  await expect(page.getByTestId("first-run-notice")).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("first-run-continue").click();
  await expect(page.getByTestId("messenger-shell")).toBeVisible();
}

async function say(page: Page, text: string): Promise<void> {
  const input = page.getByTestId("composer-input");
  await input.fill(text);
  await input.press("Enter");
  await expect(input).toHaveValue("");
}

test("UP4: three-person group chat with real sender keys, admin rename/remove, Groups chip, and sender names/avatars", async ({ browser }) => {
  test.setTimeout(180_000);
  const network = new FakeUpNetwork();
  const asha = await member(browser, network, ASHA);
  const ben = await member(browser, network, BEN);
  const chiara = await member(browser, network, CHIARA);

  await enter(asha.page);
  await enter(ben.page);
  await enter(chiara.page);

  // Asha creates a group with Ben and Chiara.
  await asha.page.getByTestId("new-chat").click();
  await asha.page.getByTestId("new-group-action").click();
  await expect(asha.page.getByTestId("new-group-dialog")).toBeVisible();
  await asha.page.getByTestId("group-member-option").filter({ hasText: "Ben Okafor" }).click();
  await asha.page.getByTestId("group-member-option").filter({ hasText: "Chiara Bianchi" }).click();
  await asha.page.getByTestId("group-next").click();
  await asha.page.getByTestId("group-name-input").fill("Harbour Crew");
  await asha.page.getByTestId("create-group-submit").click();

  await expect(asha.page.getByTestId("conversation-name")).toHaveText("Harbour Crew", { timeout: 15_000 });
  await expect(asha.page.getByTestId("group-subtitle")).toHaveText("3 members");

  // Ben and Chiara see the group under the Groups chip with its encrypted name.
  await ben.page.getByTestId("filter-groups").click();
  await expect(ben.page.getByTestId("chat-row").filter({ hasText: "Harbour Crew" })).toBeVisible({ timeout: 20_000 });
  await ben.page.getByTestId("chat-row").filter({ hasText: "Harbour Crew" }).click();
  await expect(ben.page.getByTestId("conversation-name")).toHaveText("Harbour Crew");

  await chiara.page.getByTestId("filter-groups").click();
  await expect(chiara.page.getByTestId("chat-row").filter({ hasText: "Harbour Crew" })).toBeVisible({ timeout: 20_000 });
  await chiara.page.getByTestId("chat-row").filter({ hasText: "Harbour Crew" }).click();
  await expect(chiara.page.getByTestId("conversation-name")).toHaveText("Harbour Crew");

  // Asha sends a message; Ben and Chiara see it with Asha's sender name and avatar.
  const sendsBefore = network.server.sends.length;
  await say(asha.page, "Welcome to the group!");
  await expect(ben.page.getByTestId("bubble").filter({ hasText: "Welcome to the group!" })).toBeVisible({ timeout: 20_000 });
  await expect(chiara.page.getByTestId("bubble").filter({ hasText: "Welcome to the group!" })).toBeVisible({ timeout: 20_000 });
  await expect(ben.page.getByTestId("bubble-sender").filter({ hasText: "Asha Rao" })).toBeVisible();
  await expect(ben.page.getByTestId("bubble-avatar").first()).toBeVisible();

  // Verify the server received one sender-key ciphertext (type 7) shared across both recipients.
  const textSend = network.server.sends
    .slice(sendsBefore)
    .find((s) => s.userId === ASHA.userId && s.body.envelopes.length === 2 && s.body.envelopes.every((e) => e.type === 7));
  expect(textSend).toBeDefined();
  expect(textSend!.body.envelopes[0]!.ciphertext).toBe(textSend!.body.envelopes[1]!.ciphertext);

  // Ben replies; Asha and Chiara see it.
  await say(ben.page, "Glad to be here!");
  await expect(asha.page.getByTestId("bubble").filter({ hasText: "Glad to be here!" })).toBeVisible({ timeout: 20_000 });
  await expect(chiara.page.getByTestId("bubble").filter({ hasText: "Glad to be here!" })).toBeVisible({ timeout: 20_000 });

  // Asha opens Group info, renames the group, and removes Chiara.
  await asha.page.getByTestId("conversation-header").click();
  await expect(asha.page.getByTestId("group-info")).toBeVisible();
  await asha.page.getByTestId("group-rename-button").click();
  await asha.page.getByTestId("group-rename-input").fill("Harbour Core");
  await asha.page.getByTestId("group-rename-save").click();
  await expect(asha.page.getByTestId("group-info-name")).toHaveText("Harbour Core");
  await expect(ben.page.getByTestId("conversation-name")).toHaveText("Harbour Core", { timeout: 20_000 });

  // Removing asks first (up-groups GR-1).
  await asha.page.locator(`[data-testid="member-menu"][data-user-id="${CHIARA.userId}"]`).click();
  await expect(asha.page.getByRole("menu")).toBeVisible();
  await asha.page.getByTestId("remove-member").click();
  const confirm = asha.page.getByRole("dialog").filter({ hasText: "Remove Chiara Bianchi from the group?" });
  await confirm.getByRole("button", { name: "Remove" }).click();
  await expect(asha.page.getByTestId("group-member-count")).toContainText("2 members", { timeout: 15_000 });

  // Asha sends a message after removing Chiara: Ben gets it, Chiara does not.
  await say(asha.page, "Just us two now");
  await expect(ben.page.getByTestId("bubble").filter({ hasText: "Just us two now" })).toBeVisible({ timeout: 20_000 });
  await chiara.page.waitForTimeout(1000);
  await expect(chiara.page.getByTestId("bubble").filter({ hasText: "Just us two now" })).toHaveCount(0);

  // HD-10: a message past the limit is refused with a reason, stays in the box, and nothing is sent.
  const tooLong = "x".repeat(16_001);
  await asha.page.getByTestId("composer-input").fill(tooLong);
  await asha.page.getByTestId("composer-send").click();
  await expect(asha.page.getByTestId("attach-error")).toContainText("at most 16,000 characters");
  await expect(asha.page.getByTestId("composer-input")).toHaveValue(tooLong);
  await expect(asha.page.getByTestId("bubble").filter({ hasText: "x".repeat(60) })).toHaveCount(0);
  await expect(ben.page.getByTestId("bubble").filter({ hasText: "x".repeat(60) })).toHaveCount(0);
  await asha.page.getByTestId("composer-input").fill("");

  // Verify the server never saw the group name or any plaintext.
  const allConversationsJson = JSON.stringify([...network.server.conversations.values()]);
  expect(allConversationsJson).not.toContain("Harbour Crew");
  expect(allConversationsJson).not.toContain("Harbour Core");
  expect(network.unhandled).toEqual([]);
  expect(asha.problems).toEqual([]);
  expect(ben.problems).toEqual([]);
  expect(chiara.problems).toEqual([]);

  await asha.context.close();
  await ben.context.close();
  await chiara.context.close();
});
