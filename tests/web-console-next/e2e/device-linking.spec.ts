// UP4 (UP-14) in real browsers: Asha links a second browser via QR/code from
// Settings -> Linked devices, both browsers receive messages from Ben and
// Asha's own sent messages, and revoking the second browser closes its socket
// and removes it from future sends.
import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { ASHA, BEN, FakeUpNetwork } from "./fake-up-routes";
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

async function openContext(browser: Browser, network: FakeUpNetwork, person: FakePerson): Promise<{
  context: BrowserContext;
  page: Page;
  problems: string[];
}> {
  const context = await browser.newContext({ viewport: DESKTOP });
  await network.install(context, person);
  const page = await context.newPage();
  const problems = watch(page);
  return { context, page, problems };
}

async function enterFirstRun(page: Page): Promise<void> {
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

test("UP4: link a second browser via code, receive incoming and own sent messages on both, then revoke", async ({ browser }) => {
  test.setTimeout(180_000);
  const network = new FakeUpNetwork();

  const asha1 = await openContext(browser, network, ASHA);
  const ben = await openContext(browser, network, BEN);
  await enterFirstRun(asha1.page);
  await enterFirstRun(ben.page);

  // Asha's second browser signs in and hits identity_mismatch -> Link this browser.
  const asha2 = await openContext(browser, network, ASHA);
  await asha2.page.goto("/");
  await expect(asha2.page.getByTestId("start-link")).toBeVisible({ timeout: 30_000 });
  await asha2.page.getByTestId("start-link").click();
  await expect(asha2.page.getByTestId("link-qr")).toBeVisible({ timeout: 15_000 });
  const code = (await asha2.page.getByTestId("link-code").innerText()).trim();
  expect(code).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);

  // Asha Browser 1 goes to Settings -> Linked devices and approves the code.
  await asha1.page.getByTestId("open-settings").click();
  await asha1.page.getByRole("link", { name: /Linked devices/i }).click();
  await expect(asha1.page.getByTestId("link-device-button")).toBeVisible();
  await asha1.page.getByTestId("link-device-button").click();
  await asha1.page.getByTestId("approve-code-input").fill(code);
  await asha1.page.getByTestId("approve-link-submit").click();

  // Asha Browser 2 unwraps the identity key, registers as a second device, and opens the messenger!
  await expect(asha2.page.getByTestId("messenger-shell")).toBeVisible({ timeout: 30_000 });

  // Both of Asha's devices are now registered with the SAME identity key.
  const ashaDevices = network.server.activeDevices(ASHA.userId);
  expect(ashaDevices).toHaveLength(2);
  expect(ashaDevices[0]!.identityKey).toBe(ashaDevices[1]!.identityKey);

  // Asha Browser 1 returns to chats and opens a chat with Ben.
  await asha1.page.goto("/w/harbour-street");
  await asha1.page.getByTestId("new-chat").click();
  await asha1.page.getByTestId("new-chat-dialog").getByTestId("chat-row").filter({ hasText: "Ben Okafor" }).click();
  await expect(asha1.page.getByTestId("composer-input")).toBeEnabled({ timeout: 15_000 });

  // Asha Browser 1 sends a message: BOTH Ben AND Asha Browser 2 receive it!
  await say(asha1.page, "Hello from primary browser");
  await expect(ben.page.getByTestId("chat-row").filter({ hasText: "Asha Rao" })).toBeVisible({ timeout: 20_000 });
  await ben.page.getByTestId("chat-row").filter({ hasText: "Asha Rao" }).click();
  await expect(ben.page.getByTestId("bubble").filter({ hasText: "Hello from primary browser" })).toBeVisible({ timeout: 15_000 });

  await expect(asha2.page.getByTestId("chat-row").filter({ hasText: "Ben Okafor" })).toBeVisible({ timeout: 20_000 });
  await asha2.page.getByTestId("chat-row").filter({ hasText: "Ben Okafor" }).click();
  await expect(asha2.page.getByTestId("bubble").filter({ hasText: "Hello from primary browser" })).toBeVisible({ timeout: 15_000 });

  // Ben replies: BOTH Asha Browser 1 AND Asha Browser 2 receive it!
  await say(ben.page, "Reply to both of Asha's browsers");
  await expect(asha1.page.getByTestId("bubble").filter({ hasText: "Reply to both of Asha's browsers" })).toBeVisible({ timeout: 20_000 });
  await expect(asha2.page.getByTestId("bubble").filter({ hasText: "Reply to both of Asha's browsers" })).toBeVisible({ timeout: 20_000 });

  // Asha Browser 1 revokes Asha Browser 2 from Settings -> Linked devices.
  await asha1.page.getByTestId("open-settings").click();
  await asha1.page.getByRole("link", { name: /Linked devices/i }).click();
  await expect(asha1.page.getByTestId("device-row")).toHaveCount(2, { timeout: 15_000 });
  await asha1.page.getByTestId("revoke-device").click();
  await asha1.page.getByRole("button", { name: /Sign out device/i }).click();
  await expect(asha1.page.getByTestId("device-row")).toHaveCount(1, { timeout: 15_000 });

  // Asha Browser 2's socket closes with 4002 and it shows the revoked screen!
  await expect(asha2.page.getByTestId("register-again")).toBeVisible({ timeout: 15_000 });

  // Ben sends another message: only 1 envelope (to Asha Browser 1, not the revoked device).
  const sendsBefore = network.server.sends.length;
  await say(ben.page, "Only to primary now");
  await asha1.page.goto("/w/harbour-street");
  await asha1.page.getByTestId("chat-row").filter({ hasText: "Ben Okafor" }).click();
  await expect(asha1.page.getByTestId("bubble").filter({ hasText: "Only to primary now" })).toBeVisible({ timeout: 20_000 });

  const lastBenSend = [...network.server.sends.slice(sendsBefore)]
    .reverse()
    .find((s) => s.userId === BEN.userId && s.body.envelopes.length === 1);
  expect(lastBenSend).toBeDefined();
  expect(network.server.activeDevices(ASHA.userId)).toHaveLength(1);

  expect(network.unhandled).toEqual([]);
  expect(asha1.problems).toEqual([]);
  expect(asha2.problems).toEqual([]);
  expect(ben.problems).toEqual([]);

  await asha1.context.close();
  await asha2.context.close();
  await ben.context.close();
});
