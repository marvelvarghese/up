// UP3 in real browsers: two members, each in their own browser context, chat
// through the real messenger. The crypto is the real thing (libsignal as
// WebAssembly, in its worker, with its IndexedDB vault); the server is the
// in-process fake of the messaging API and the Mailbox socket
// (fake-up-server.ts), which hands out the very keys each browser registered
// and stores only ciphertext.
//
//   pnpm --filter @saas/web-console-next exec next build
//   pnpm --filter @saas/web-console-next-tests test:e2e
import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { ASHA, BEN, FakeUpNetwork } from "./fake-up-routes";
import type { FakePerson } from "./fake-up-server";
import { isCancelledModuleLoad, isCancelledByNavigation, isCancelledPrefetch, isScreenshotNoise, screenshot } from "./engine-noise";

const here = path.dirname(fileURLToPath(import.meta.url));
const SHOTS = path.join(here, ".screenshots", "up3-chat");
mkdirSync(SHOTS, { recursive: true });

const DESKTOP = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 844 };
const HOME = "/w/harbour-street";

/** Console errors and uncaught exceptions, React's hydration errors among them. */
function watch(page: Page): string[] {
  const problems: string[] = [];
  page.on("pageerror", (error) => {
    if (!isCancelledByNavigation(error.message)) problems.push(`pageerror: ${error.message}`);
  });
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    if (isScreenshotNoise(page, message.text()) || isCancelledModuleLoad(message.text()) || isCancelledPrefetch(message.text())) return;
    const url = message.location().url;
    if (/\/v1\/invitations\/mine$/.test(url)) return;
    // The device-list rule at work: a send to an unknown or stale list is refused with 409 and retried.
    if (/\/conversations\/cnv_[0-9a-f]{32}\/messages$/.test(url) && message.text().includes("409")) return;
    problems.push(`console: ${message.text()} (${url})`);
  });
  return problems;
}

async function shot(page: Page, name: string): Promise<void> {
  await page.waitForTimeout(300);
  await screenshot(page, { path: path.join(SHOTS, `${name}.png`), animations: "disabled" });
}

interface Member {
  context: BrowserContext;
  page: Page;
  problems: string[];
}

async function member(
  browser: Browser,
  network: FakeUpNetwork,
  person: FakePerson,
  viewport = DESKTOP,
  colorScheme: "light" | "dark" = "light",
): Promise<Member> {
  const context = await browser.newContext({ viewport, colorScheme });
  await network.install(context, person);
  const page = await context.newPage();
  const problems = watch(page);
  return { context, page, problems };
}

/** First run to the shell. */
async function enter(page: Page): Promise<void> {
  await page.goto("/");
  await expect(page.getByTestId("first-run-notice")).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("first-run-continue").click();
  await expect(page.getByTestId("messenger-shell")).toBeVisible();
}

/** Open a chat with someone through New chat. */
async function newChat(page: Page, name: string): Promise<void> {
  await page.getByTestId(page.viewportSize()!.width > 640 ? "new-chat" : "new-chat-fab").click();
  await page.getByTestId("new-chat-dialog").getByTestId("chat-row").filter({ hasText: name }).click();
  await expect(page.getByTestId("conversation-name")).toHaveText(name);
  await expect(page.getByTestId("composer-input")).toBeEnabled({ timeout: 15_000 });
}

async function say(page: Page, text: string): Promise<void> {
  const input = page.getByTestId("composer-input");
  await input.fill(text);
  // Enter sends on a wide screen; on a phone it is a new line and the round button sends.
  if (page.viewportSize()!.width > 640) await input.press("Enter");
  else await page.getByTestId("composer-send").click();
  await expect(input).toHaveValue("");
}

const bubble = (page: Page, text: string) => page.getByTestId("bubble").filter({ hasText: text });
const row = (page: Page, name: string) => page.getByTestId("chat-row").filter({ hasText: name });

test.describe.configure({ mode: "serial" });

test("two members chat live both ways; ticks go one to two; unread survives a reload; safety numbers match", async ({ browser }) => {
  test.setTimeout(180_000);
  const network = new FakeUpNetwork();
  const asha = await member(browser, network, ASHA);
  const ben = await member(browser, network, BEN);
  await enter(asha.page);
  await enter(ben.page);
  await expect.poll(() => network.server.sockets.size).toBe(2);
  // The socket was opened with the protocol and a single-use ticket, never in the URL.
  for (const socket of network.sockets) {
    expect(socket.protocols[0]).toBe("up.v1");
    expect(socket.protocols[1]).toMatch(/^up\.ticket\.[A-Za-z0-9_-]{43}$/);
  }

  // An empty list says how to begin.
  await expect(ben.page.getByTestId("list-empty")).toContainText("No chats yet");

  // Asha → Ben, live.
  await newChat(asha.page, "Ben Okafor");
  await expect(asha.page.getByTestId("encryption-notice")).toBeVisible();
  await expect(asha.page.getByTestId("composer-send")).toHaveCount(0); // no text, no send button
  await asha.page.getByTestId("composer-input").fill("Hello Ben");
  await expect(asha.page.getByTestId("composer-send")).toBeVisible();
  const sentAt = Date.now();
  await asha.page.getByTestId("composer-input").press("Enter");
  await expect(row(ben.page, "Asha Rao")).toBeVisible({ timeout: 10_000 });
  const firstArrival = Date.now() - sentAt;
  await expect(row(ben.page, "Asha Rao").getByTestId("chat-row-preview")).toHaveText("Hello Ben");
  await expect(row(ben.page, "Asha Rao").getByTestId("chat-row-unread")).toHaveText("1");
  // Two ticks: Ben's device stored it and sent an encrypted receipt back.
  await expect(bubble(asha.page, "Hello Ben").getByTestId("ticks")).toHaveAttribute("data-status", "delivered", { timeout: 10_000 });

  // The server saw ciphertext only: a prekey message for Ben's one device.
  const firstSend = network.server.sends.find((send) => send.body.envelopes.length > 0)!;
  expect(firstSend.body.envelopes[0]!.type).toBe(3);
  expect(Buffer.from(firstSend.body.envelopes[0]!.ciphertext, "base64").toString("latin1")).not.toContain("Hello Ben");
  // The first try named no devices (none known yet) and was refused with the list; the retry had a new key.
  const keys = network.server.sends.filter((send) => send.userId === ASHA.userId).map((send) => send.idempotencyKey);
  expect(new Set(keys).size).toBe(keys.length);

  // Ben opens it: read, and replies. Asha has the chat open: it arrives in place, not as unread.
  await row(ben.page, "Asha Rao").click();
  await expect(bubble(ben.page, "Hello Ben")).toHaveAttribute("data-mine", "false");
  await expect(row(ben.page, "Asha Rao").getByTestId("chat-row-unread")).toHaveCount(0);
  const replyAt = Date.now();
  await say(ben.page, "Hi Asha, got it");
  await expect(bubble(asha.page, "Hi Asha, got it")).toBeVisible({ timeout: 10_000 });
  const replyArrival = Date.now() - replyAt;
  await expect(bubble(asha.page, "Hi Asha, got it")).toHaveAttribute("data-mine", "false");
  await expect(row(asha.page, "Ben Okafor").getByTestId("chat-row-unread")).toHaveCount(0);
  await expect(bubble(ben.page, "Hi Asha, got it").getByTestId("ticks")).toHaveAttribute("data-status", "read");
  test.info().annotations.push({ type: "arrival", description: `first ${firstArrival} ms, reply ${replyArrival} ms (local, includes the session handshake)` });
  expect(firstArrival).toBeLessThan(5_000);
  expect(replyArrival).toBeLessThan(2_000);

  // A thread worth a picture: a few more each way, a multi-line one, an emoji from the picker.
  await say(ben.page, "Are we still on for Thursday?");
  await say(asha.page, "Yes! Seven at the usual place.");
  await asha.page.getByTestId("composer-input").fill("I'll bring the board game");
  await asha.page.getByTestId("emoji-button").click();
  await asha.page.getByTestId("emoji-picker").getByRole("button", { name: "🎉" }).click();
  await asha.page.getByTestId("composer-input").press("Shift+Enter");
  await asha.page.getByTestId("composer-input").pressSequentially("and snacks");
  await expect(asha.page.getByTestId("composer-input")).toHaveValue("I'll bring the board game🎉\nand snacks");
  await asha.page.getByTestId("composer-input").press("Enter");
  await expect(bubble(ben.page, "and snacks")).toBeVisible();
  await expect(bubble(asha.page, "and snacks").getByTestId("ticks")).toHaveAttribute("data-status", "read");
  await expect(asha.page.getByTestId("date-chip").first()).toHaveText("Today");
  await shot(asha.page, "desktop-light");

  // Ben goes back to the list; Asha writes twice; Ben's unread count is 2 and survives a reload.
  await ben.page.goto(HOME);
  await say(asha.page, "One more thing");
  await say(asha.page, "Bring a jacket, it's cold");
  await expect(row(ben.page, "Asha Rao").getByTestId("chat-row-unread")).toHaveText("2");
  await ben.page.reload();
  await expect(row(ben.page, "Asha Rao").getByTestId("chat-row-unread")).toHaveText("2", { timeout: 30_000 });
  await expect(row(ben.page, "Asha Rao").getByTestId("chat-row-preview")).toHaveText("Bring a jacket, it's cold");
  await shot(ben.page, "desktop-list-unread");
  // The Unread chip shows it; Groups is empty until UP4.
  await ben.page.getByTestId("filter-unread").click();
  await expect(row(ben.page, "Asha Rao")).toBeVisible();
  await ben.page.getByTestId("filter-groups").click();
  await expect(ben.page.getByTestId("list-empty")).toContainText("No groups yet");
  await ben.page.getByTestId("filter-all").click();

  // The list orders by latest message: Ben starts a chat with Chiara (nothing sent), then Asha's chat stays first;
  // after Ben writes to Chiara, Chiara's comes first.
  network.server.people.get("usr_000000000000000000000000000000c2"); // Chiara has no device: the send goes to nobody yet
  await newChat(ben.page, "Chiara Bianchi");
  await say(ben.page, "Hi Chiara");
  await expect(bubble(ben.page, "Hi Chiara").getByTestId("ticks")).toHaveAttribute("data-status", "sent");
  await expect(ben.page.getByTestId("chat-row").first()).toContainText("Chiara Bianchi");
  await expect(ben.page.getByTestId("chat-row").nth(1)).toContainText("Asha Rao");

  // History is encrypted at rest: the message database holds no plaintext, and its key cannot be exported.
  const atRest = await ben.page.evaluate(async () => {
    const names = (await indexedDB.databases()).map((database) => database.name ?? "");
    const name = names.find((candidate) => candidate.startsWith("up-messages."))!;
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open(name);
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    const all = <T,>(store: string) =>
      new Promise<T[]>((resolve, reject) => {
        const request = database.transaction(store).objectStore(store).getAll();
        request.onsuccess = () => resolve(request.result as T[]);
        request.onerror = () => reject(request.error);
      });
    const key = await new Promise<CryptoKey>((resolve, reject) => {
      const request = database.transaction("keys").objectStore("keys").get("messages");
      request.onsuccess = () => resolve(request.result as CryptoKey);
      request.onerror = () => reject(request.error);
    });
    const messages = await all<{ ciphertext: ArrayBuffer; iv: Uint8Array }>("messages");
    const text = messages.map((record) => new TextDecoder("latin1").decode(record.ciphertext)).join("");
    const exported = await crypto.subtle.exportKey("raw", key).then(
      () => "exported",
      (error: Error) => error.name,
    );
    // The crypto vault, too (what the /lab/crypto test used to check).
    const vault = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open("up-crypto");
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    const vaultKeys = await new Promise<CryptoKey[]>((resolve, reject) => {
      const request = vault.transaction("wrapping-keys").objectStore("wrapping-keys").getAll();
      request.onsuccess = () => resolve(request.result as CryptoKey[]);
      request.onerror = () => reject(request.error);
    });
    database.close();
    vault.close();
    return {
      records: messages.length,
      ivs: new Set(messages.map((record) => record.iv.length)).size === 1 ? messages[0]!.iv.length : -1,
      plaintext: ["Hello Ben", "jacket", "Hi Chiara"].some((word) => text.includes(word)),
      extractable: key.extractable,
      exported,
      vaultExtractable: vaultKeys.some((candidate) => candidate.extractable),
    };
  });
  expect(atRest.records).toBeGreaterThanOrEqual(8);
  expect(atRest).toMatchObject({ ivs: 12, plaintext: false, extractable: false, exported: "InvalidAccessError", vaultExtractable: false });

  // Safety numbers: the same sixty digits on both sides.
  await asha.page.getByTestId("conversation-header").click();
  await expect(asha.page.getByTestId("contact-info")).toBeVisible();
  await expect(asha.page.getByTestId("contact-name")).toHaveText("Ben Okafor");
  await expect(asha.page.getByTestId("contact-email")).toHaveText("ben@example.com");
  await expect(asha.page.getByTestId("identity-banner")).toHaveCount(0);
  await shot(asha.page, "contact-info");
  await asha.page.getByTestId("encryption-row").click();
  await expect(asha.page.getByTestId("safety-qr")).toBeVisible();
  const ashaDigits = await asha.page.getByTestId("safety-number").getAttribute("data-digits");
  await asha.page.getByRole("switch", { name: "Mark as verified" }).click();
  await expect(asha.page.getByRole("switch", { name: "Mark as verified" })).toHaveAttribute("aria-checked", "true");
  await shot(asha.page, "safety-number");
  // Back to the chat through the notice, on Ben's side.
  await ben.page.goto(`${HOME}/c/${ASHA.userId}`);
  await ben.page.getByTestId("encryption-notice").click();
  await expect(ben.page.getByTestId("safety-screen")).toBeVisible();
  const benDigits = await ben.page.getByTestId("safety-number").getAttribute("data-digits");
  expect(ashaDigits).toMatch(/^\d{60}$/);
  expect(benDigits).toBe(ashaDigits);

  // Dark, the same thread.
  await asha.page.emulateMedia({ colorScheme: "dark" });
  await asha.page.goto(`${HOME}/c/${BEN.userId}`);
  await expect(bubble(asha.page, "and snacks")).toBeVisible({ timeout: 30_000 });
  await shot(asha.page, "desktop-dark");

  expect(network.blocked).toEqual([]);
  expect(asha.problems).toEqual([]);
  expect(ben.problems).toEqual([]);
  await asha.context.close();
  await ben.context.close();
});

test("a message sent while the recipient's tab is closed arrives once when they come back", async ({ browser }) => {
  test.setTimeout(150_000);
  const network = new FakeUpNetwork();
  const asha = await member(browser, network, ASHA);
  const ben = await member(browser, network, BEN);
  await enter(asha.page);
  await enter(ben.page);
  await expect.poll(() => network.server.sockets.size).toBe(2);

  // Ben closes his tab.
  await ben.page.close();
  await expect.poll(() => network.server.sockets.size).toBe(1);

  await newChat(asha.page, "Ben Okafor");
  await say(asha.page, "Are you there?");
  await say(asha.page, "Call me when you see this");
  // Accepted by the server, not on Ben's device yet: one tick, and it stays one.
  await expect(bubble(asha.page, "Call me").getByTestId("ticks")).toHaveAttribute("data-status", "sent");
  await asha.page.waitForTimeout(1500);
  await expect(bubble(asha.page, "Are you there?").getByTestId("ticks")).toHaveAttribute("data-status", "sent");
  await shot(asha.page, "one-tick");

  // Ben comes back: both arrive, once each, and Asha's ticks turn to two.
  const page = await ben.context.newPage();
  const problems = watch(page);
  await page.goto(HOME);
  await expect(row(page, "Asha Rao").getByTestId("chat-row-unread")).toHaveText("2", { timeout: 30_000 });
  await row(page, "Asha Rao").click();
  await expect(bubble(page, "Are you there?")).toHaveCount(1);
  await expect(bubble(page, "Call me when you see this")).toHaveCount(1);
  await expect(bubble(asha.page, "Call me").getByTestId("ticks")).toHaveAttribute("data-status", "read", { timeout: 10_000 });
  await expect(bubble(asha.page, "Are you there?").getByTestId("ticks")).toHaveAttribute("data-status", "read");
  // The mailbox is empty: every envelope was acked after it was stored.
  const benDevice = network.server.activeDevices(BEN.userId)[0]!;
  await expect.poll(() => network.server.mailboxes.get(benDevice.id)!.length).toBe(0);

  // A reload redelivers nothing and shows the same two, once.
  await page.reload();
  await expect(bubble(page, "Call me when you see this")).toHaveCount(1, { timeout: 30_000 });
  await expect(page.getByTestId("bubble")).toHaveCount(2);

  // Delete for me: gone here, still on Asha's side.
  await bubble(page, "Are you there?").hover();
  await bubble(page, "Are you there?").getByTestId("bubble-menu").click();
  await page.getByTestId("menu-delete").click();
  await expect(bubble(page, "Are you there?")).toHaveCount(0);
  await page.reload();
  await expect(bubble(page, "Call me when you see this")).toHaveCount(1, { timeout: 30_000 });
  await expect(bubble(page, "Are you there?")).toHaveCount(0);
  await expect(bubble(asha.page, "Are you there?")).toHaveCount(1);

  expect(asha.problems).toEqual([]);
  expect(problems).toEqual([]);
  await asha.context.close();
  await ben.context.close();
});

test("a changed identity raises a notice in the chat and a banner in contact info; a verified contact waits", async ({ browser }) => {
  test.setTimeout(150_000);
  const network = new FakeUpNetwork();
  const asha = await member(browser, network, ASHA);
  const ben = await member(browser, network, BEN);
  await enter(asha.page);
  await enter(ben.page);
  await newChat(asha.page, "Ben Okafor");
  await say(asha.page, "Before");
  await expect(row(ben.page, "Asha Rao")).toBeVisible({ timeout: 10_000 });
  await expect(bubble(asha.page, "Before").getByTestId("ticks")).toHaveAttribute("data-status", "delivered");
  // Asha marks Ben verified.
  await asha.page.goto(`${HOME}/c/${BEN.userId}/safety`);
  await asha.page.getByRole("switch", { name: "Mark as verified" }).click();
  await expect(asha.page.getByRole("switch", { name: "Mark as verified" })).toHaveAttribute("aria-checked", "true");
  const before = await asha.page.getByTestId("safety-number").getAttribute("data-digits");
  await asha.page.goto(`${HOME}/c/${BEN.userId}`);

  // Ben starts over in a new browser: a new identity key; his old browser is signed out (4002).
  const fresh = await member(browser, network, BEN);
  await fresh.page.goto("/");
  await expect(fresh.page.getByTestId("device-state")).toHaveAttribute("data-status", "identity_mismatch", { timeout: 30_000 });
  await fresh.page.getByTestId("start-over").click();
  await fresh.page.getByRole("dialog").getByRole("button", { name: "Start over" }).click();
  await expect(fresh.page.getByTestId("first-run-notice")).toBeVisible({ timeout: 30_000 });
  await fresh.page.getByTestId("first-run-continue").click();
  await expect(ben.page.getByTestId("device-state")).toHaveAttribute("data-status", "revoked", { timeout: 15_000 });

  // Ben writes from the new browser: Asha sees the notice before the message.
  await newChat(fresh.page, "Asha Rao");
  await say(fresh.page, "New browser, same Ben");
  await expect(bubble(asha.page, "New browser, same Ben")).toBeVisible({ timeout: 10_000 });
  await expect(asha.page.getByTestId("identity-notice")).toHaveText("Ben Okafor's security code changed");
  // Asha had verified him: her messages to him wait until she has looked.
  await expect(asha.page.getByTestId("verified-changed-banner")).toBeVisible();
  await say(asha.page, "Is that really you?");
  await expect(bubble(asha.page, "Is that really you?").getByTestId("ticks")).toHaveAttribute("data-status", "blocked");
  await asha.page.waitForTimeout(1000);
  await expect(bubble(fresh.page, "Is that really you?")).toHaveCount(0);
  await shot(asha.page, "identity-changed");

  await asha.page.getByTestId("conversation-header").click();
  await expect(asha.page.getByTestId("identity-banner")).toContainText("Ben Okafor's security code changed");
  await expect(asha.page.getByTestId("verified-badge")).toHaveCount(0);
  await shot(asha.page, "identity-banner");
  await asha.page.getByTestId("encryption-row").click();
  const after = await asha.page.getByTestId("safety-number").getAttribute("data-digits");
  expect(after).not.toBe(before);
  await asha.page.goto(`${HOME}/c/${BEN.userId}/info`);
  await asha.page.getByTestId("acknowledge-identity").click();
  await expect(asha.page.getByTestId("identity-banner")).toHaveCount(0);

  // Acknowledged: the waiting message goes, and the new safety numbers match.
  await expect(bubble(fresh.page, "Is that really you?")).toBeVisible({ timeout: 10_000 });
  await expect(bubble(asha.page, "Is that really you?").getByTestId("ticks")).toHaveAttribute("data-status", "read");
  await fresh.page.goto(`${HOME}/c/${ASHA.userId}/safety`);
  await expect(fresh.page.getByTestId("safety-number")).toHaveAttribute("data-digits", after!);

  expect(asha.problems).toEqual([]);
  expect(fresh.problems).toEqual([]);
  await asha.context.close();
  await ben.context.close();
  await fresh.context.close();
});

test("at 390 px the list and the thread are separate screens, with a working back arrow", async ({ browser }) => {
  test.setTimeout(150_000);
  const network = new FakeUpNetwork();
  const asha = await member(browser, network, ASHA, PHONE);
  const ben = await member(browser, network, BEN, PHONE);
  await enter(asha.page);
  await enter(ben.page);

  await newChat(asha.page, "Ben Okafor");
  await expect(asha.page.getByTestId("list-pane")).toBeHidden();
  await say(asha.page, "Morning! Coffee at 9?");
  await expect(row(ben.page, "Asha Rao")).toBeVisible({ timeout: 10_000 });
  await row(ben.page, "Asha Rao").click();
  await expect(ben.page.getByTestId("list-pane")).toBeHidden();
  await say(ben.page, "Make it 9:15 and I'm in");
  await expect(bubble(asha.page, "9:15")).toBeVisible({ timeout: 10_000 });
  await say(asha.page, "Deal ☕");
  // Phone: Enter is a new line, the round button sends.
  await asha.page.getByTestId("composer-input").fill("See you");
  await asha.page.getByTestId("composer-input").press("Enter");
  await expect(asha.page.getByTestId("composer-input")).toHaveValue("See you\n");
  await asha.page.getByTestId("composer-send").click();
  await expect(bubble(ben.page, "See you")).toBeVisible({ timeout: 10_000 });
  await shot(asha.page, "phone-thread");

  await asha.page.getByTestId("back").click();
  await expect(asha.page).toHaveURL(new RegExp(`${HOME}$`));
  await expect(asha.page.getByTestId("detail-pane")).toBeHidden();
  await expect(row(asha.page, "Ben Okafor").getByTestId("chat-row-preview")).toHaveText("See you");
  await expect(row(asha.page, "Ben Okafor").getByTestId("ticks")).toBeVisible();
  await shot(asha.page, "phone-list");

  // Contact info and the safety number are screens of their own, each with a back arrow.
  await row(asha.page, "Ben Okafor").click();
  await asha.page.getByTestId("conversation-header").click();
  await expect(asha.page.getByTestId("contact-info")).toBeVisible();
  await expect(asha.page.getByTestId("detail-pane")).toBeHidden();
  await shot(asha.page, "phone-contact-info");
  await asha.page.getByTestId("encryption-row").click();
  await expect(asha.page.getByTestId("safety-number")).toBeVisible();
  await shot(asha.page, "phone-safety-number");
  await asha.page.getByTestId("panel-pane").getByTestId("back").click();
  await expect(asha.page.getByTestId("contact-info")).toBeVisible();
  await asha.page.getByTestId("panel-pane").getByTestId("back").click();
  await expect(asha.page.getByTestId("composer")).toBeVisible();

  expect(asha.problems).toEqual([]);
  expect(ben.problems).toEqual([]);
  await asha.context.close();
  await ben.context.close();
});

test("a module that is not the one the app was built with does not load", async ({ browser }) => {
  const network = new FakeUpNetwork();
  const asha = await member(browser, network, ASHA);
  await asha.page.route("**/*.wasm", async (route) => {
    const response = await route.fetch();
    const body = Buffer.from(await response.body());
    body[body.length - 1] = body[body.length - 1]! ^ 0x01;
    await route.fulfill({ response, body });
  });
  await asha.page.goto("/");
  // The integrity check refuses the fetch: the device never starts and nothing is registered.
  await expect(asha.page.getByTestId("device-state")).toHaveAttribute("data-status", "error", { timeout: 30_000 });
  await expect(asha.page.getByTestId("device-error-code")).toContainText("worker_failed");
  expect(network.server.devices.size).toBe(0);
  await asha.context.close();
});

test("served under a host that names an environment, every page hydrates without an error (React #418 on stage)", async ({ browser, baseURL }) => {
  // The console derives its environment from its host (up-web-console-next-STAGE.…). A *.localhost name
  // reaches this machine, so the local build runs as it does on stage: locked to the stage API.
  const network = new FakeUpNetwork();
  const asha = await member(browser, network, ASHA);
  const stage = `http://up-web-console-next-stage.localhost:${new URL(baseURL!).port}`;
  await asha.page.goto(`${stage}/login`);
  // Locked to stage on both sides: no API target picker (rendered on the server and not in the browser, it was the mismatch).
  await asha.page.waitForLoadState("networkidle");
  await expect(asha.page.getByTestId("api-target")).toHaveCount(0);
  await asha.page.goto(`${stage}/`);
  await expect(asha.page.getByTestId("first-run-notice")).toBeVisible({ timeout: 30_000 });
  await asha.page.getByTestId("first-run-continue").click();
  await expect(asha.page.getByTestId("messenger-shell")).toBeVisible();
  await asha.page.goto(`${stage}${HOME}/c/${BEN.userId}`);
  await expect(asha.page.getByTestId("composer-input")).toBeEnabled({ timeout: 15_000 });
  await asha.page.reload();
  await expect(asha.page.getByTestId("composer-input")).toBeEnabled({ timeout: 15_000 });
  await asha.page.waitForTimeout(500);
  // HD-2: this test moves between pages with goto/reload while Next prefetches
  // and the app has API calls in flight. Chromium drops those silently;
  // WebKit and Firefox report Next's handled fallback ("Falling back to
  // browser navigation") and, in WebKit, a cancelled cross-origin fetch ("due
  // to access control checks"). The composer working after each navigation
  // above is what shows nothing really failed.
  const cancelledByNavigation = /Falling back to browser navigation|due to access control checks\.$/;
  expect(asha.problems.filter((problem) => !cancelledByNavigation.test(problem))).toEqual([]);
  await asha.context.close();
});
