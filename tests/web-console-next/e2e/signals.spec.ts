// up-flow FL-7: a message arriving in a chat that is not open puts the count
// in the tab's title and on the app's icon, and makes a sound and a
// vibration; opening the chat takes the count away; the two switches in
// Settings → Notifications turn the sound and the vibration off. Real
// libsignal, in-process fake server. The browser's badge, audio and vibration
// are replaced by recorders: what is tested is when the app asks for them.
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { ASHA, BEN, FakeUpNetwork } from "./fake-up-routes";
import { isCancelledByNavigation, isCancelledPrefetch, isScreenshotNoise } from "./engine-noise";

const DESKTOP = { width: 1280, height: 800 };

function watch(page: Page): string[] {
  const problems: string[] = [];
  page.on("pageerror", (error) => {
    if (!isCancelledByNavigation(error.message)) problems.push(`pageerror: ${error.message}`);
  });
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    if (isScreenshotNoise(page, message.text()) || isCancelledPrefetch(message.text())) return;
    const url = message.location().url;
    if (/\/v1\/invitations\/mine$/.test(url)) return;
    if (/\/conversations\/cnv_[0-9a-f]{32}\/messages$/.test(url) && message.text().includes("409")) return;
    problems.push(`console: ${message.text()} (${url})`);
  });
  return problems;
}

interface Recorded {
  badge: (number | "dot" | "clear")[];
  tones: number;
  vibrations: number;
}

/** Record what the app asks of the icon badge, the audio and the vibration, in place of the browser's own. */
async function record(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    const recorded: Recorded = { badge: [], tones: 0, vibrations: 0 };
    (window as unknown as { __signals: Recorded }).__signals = recorded;
    const nav = navigator as unknown as Record<string, unknown>;
    Object.defineProperty(nav, "setAppBadge", {
      configurable: true,
      value: async (count?: number) => void recorded.badge.push(count === undefined ? "dot" : count),
    });
    Object.defineProperty(nav, "clearAppBadge", { configurable: true, value: async () => void recorded.badge.push("clear") });
    Object.defineProperty(nav, "vibrate", { configurable: true, value: () => ((recorded.vibrations += 1), true) });
    class RecordingAudio {
      currentTime = 0;
      state = "running";
      destination = {};
      async resume() {}
      createOscillator() {
        recorded.tones += 1;
        return { type: "", frequency: { setValueAtTime() {} }, connect() {}, start() {}, stop() {} };
      }
      createGain() {
        return { gain: { setValueAtTime() {}, linearRampToValueAtTime() {} }, connect() {} };
      }
    }
    (window as unknown as { AudioContext: unknown }).AudioContext = RecordingAudio;
  });
}

const signals = (page: Page) => page.evaluate(() => (window as unknown as { __signals: Recorded }).__signals);
const lastBadge = async (page: Page) => (await signals(page)).badge.at(-1) ?? null;

async function enter(page: Page): Promise<void> {
  await page.goto("/");
  await page.getByTestId("first-run-continue").click({ timeout: 30_000 });
  await expect(page.getByTestId("messenger-shell")).toBeVisible();
}

async function say(page: Page, text: string): Promise<void> {
  await page.getByTestId("composer-input").fill(text);
  await page.getByTestId("composer-send").click();
  await expect(page.getByTestId("composer-input")).toHaveValue("");
}

test("FL-7: the unread count in the title and on the icon, a sound and a vibration for a new message, and their two switches", async ({ browser }) => {
  test.setTimeout(240_000);
  const network = new FakeUpNetwork();
  const benContext = await browser.newContext({ viewport: DESKTOP });
  await network.install(benContext, BEN);
  const ben = await benContext.newPage();
  const benProblems = watch(ben);
  await enter(ben);
  const context = await browser.newContext({ viewport: DESKTOP });
  await network.install(context, ASHA);
  await record(context);
  const page = await context.newPage();
  const problems = watch(page);
  await enter(page);
  const title = await page.title();
  expect(title).not.toMatch(/^\(/);

  // Ben writes to Asha, who has the list open and no chat.
  await ben.getByTestId("new-chat").click();
  await ben.getByTestId("new-chat-dialog").getByTestId("chat-row").filter({ hasText: "Asha Rao" }).click();
  await expect(ben.getByTestId("composer-input")).toBeEnabled({ timeout: 15_000 });
  await say(ben, "Are you there?");
  const row = page.getByTestId("chat-list").getByTestId("chat-row").filter({ hasText: "Ben Okafor" });
  await expect(row).toBeVisible({ timeout: 20_000 });

  // One unread chat: in the title, on the icon; one sound (two tones) and one vibration.
  await expect(page).toHaveTitle(`(1) ${title}`);
  await expect.poll(() => lastBadge(page)).toBe(1);
  await expect.poll(async () => (await signals(page)).tones).toBe(2);
  expect((await signals(page)).vibrations).toBe(1);

  // A second message in the same chat is still one unread chat.
  await page.waitForTimeout(3200);
  await say(ben, "Hello?");
  await expect(row.getByTestId("chat-row-unread")).toHaveText("2");
  await expect(page).toHaveTitle(`(1) ${title}`);
  await expect.poll(async () => (await signals(page)).tones).toBe(4);
  expect((await signals(page)).vibrations).toBe(2);

  // Opening the chat reads it: the plain title, nothing on the icon.
  await row.click();
  await expect(page.getByTestId("bubble").filter({ hasText: "Hello?" })).toBeVisible();
  await expect(page).toHaveTitle(title);
  await expect.poll(() => lastBadge(page)).toBe("clear");

  // A message in the chat that is open: no count, no sound.
  await page.waitForTimeout(3200);
  await say(ben, "Good, you are here.");
  await expect(page.getByTestId("bubble").filter({ hasText: "Good, you are here." })).toBeVisible();
  await expect(page).toHaveTitle(title);
  expect((await signals(page)).tones).toBe(4);
  expect((await signals(page)).vibrations).toBe(2);

  // Settings → Notifications: both switches are on; the sound is turned off.
  await page.getByTestId("open-settings").click();
  await page.getByTestId("settings-link-notifications").click();
  const sound = page.getByTestId("alert-sound-switch");
  const vibration = page.getByTestId("alert-vibration-switch");
  await expect(sound).toHaveAttribute("aria-checked", "true");
  await expect(vibration).toHaveAttribute("aria-checked", "true");
  await sound.click();
  await expect(sound).toHaveAttribute("aria-checked", "false");

  // Now a message counts and vibrates, and makes no sound.
  await say(ben, "One more thing.");
  await expect(page).toHaveTitle(`(1) ${title}`);
  await expect.poll(async () => (await signals(page)).vibrations).toBe(3);
  expect((await signals(page)).tones).toBe(4);

  // The switch is kept on the device: still off after a reload, with the vibration still on.
  await page.reload();
  await expect(page.getByTestId("alert-sound-switch")).toHaveAttribute("aria-checked", "false");
  await expect(page.getByTestId("alert-vibration-switch")).toHaveAttribute("aria-checked", "true");
  // The app just opened with one unread chat: the count is back, without a sound or a vibration for old news.
  await expect(page).toHaveTitle(`(1) ${title}`);
  await expect.poll(() => lastBadge(page)).toBe(1);
  expect((await signals(page)).tones).toBe(0);
  expect((await signals(page)).vibrations).toBe(0);

  expect(problems).toEqual([]);
  expect(benProblems).toEqual([]);
  expect(network.unhandled).toEqual([]);
  await context.close();
  await benContext.close();
});
