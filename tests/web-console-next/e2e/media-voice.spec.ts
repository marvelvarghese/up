import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { ASHA, BEN, FakeUpNetwork } from "./fake-up-routes";
import type { FakePerson } from "./fake-up-server";
import { isCancelledByNavigation, isScreenshotNoise } from "./engine-noise";
import { violations } from "./axe";

// up-media MD-4: recording with a live level and a timer, hands-free and
// held, paused, listened to before sending; and the received note with its
// shape, the time left, the speed, and the next note following by itself.
//
// The microphone is a tone the page makes with Web Audio and hands out from
// getUserMedia: a real audio stream into the real MediaRecorder and the real
// analyser, with no permission prompt and no device.

async function fakeMicrophone(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    if (!navigator.mediaDevices) return;
    navigator.mediaDevices.getUserMedia = async () => {
      const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const audio = new Ctor();
      // Not awaited: where the engine holds a context back until it decides sound is allowed, the promise stays pending.
      void audio.resume().catch(() => undefined);
      const tone = audio.createOscillator();
      tone.frequency.value = 330;
      const volume = audio.createGain();
      volume.gain.value = 0.4;
      const out = audio.createMediaStreamDestination();
      tone.connect(volume).connect(out);
      tone.start();
      // Held for the page's life (an engine may let go of nodes nothing refers to), and where the test can ask about them.
      const held = ((window as unknown as { upTestMicrophones?: unknown[] }).upTestMicrophones ??= []);
      held.push({ audio, tone, volume, out });
      return out.stream;
    };
  });
}

function watch(page: Page): string[] {
  const problems: string[] = [];
  page.on("pageerror", (error) => {
    if (!isCancelledByNavigation(error.message)) problems.push(`pageerror: ${error.message}`);
  });
  page.on("console", (message) => {
    if (message.type() !== "error" || isScreenshotNoise(page, message.text())) return;
    if (/\/v1\/invitations\/mine$/.test(message.location().url)) return;
    if (/\/conversations\/cnv_[0-9a-f]{32}\/messages$/.test(message.location().url) && message.text().includes("409")) return;
    problems.push(`console: ${message.text()}`);
  });
  return problems;
}

async function member(browser: Browser, network: FakeUpNetwork, person: FakePerson) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await fakeMicrophone(context);
  await network.install(context, person);
  const page = await context.newPage();
  const problems = watch(page);
  await page.goto("/");
  await expect(page.getByTestId("first-run-notice")).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("first-run-continue").click();
  await expect(page.getByTestId("messenger-shell")).toBeVisible();
  return { context, page, problems };
}

const seconds = (text: string | null) => {
  const [m, s] = (text ?? "").split(":").map(Number);
  return (m ?? 0) * 60 + (s ?? 0);
};

test("MD-4: record hands-free and held, listen before sending; the note plays with its shape, at speed, and the next follows", async ({ browser }) => {
  test.setTimeout(180_000);
  const network = new FakeUpNetwork();
  const asha = await member(browser, network, ASHA);
  const ben = await member(browser, network, BEN);
  // Ben does not download voice notes by himself (Settings, Storage), so the fetch is seen to wait for play.
  await ben.page.evaluate((key) => window.localStorage.setItem(key, JSON.stringify({ voice: "never" })), `up.auto-download.${BEN.userId}`);
  const page = asha.page;
  await page.getByTestId("new-chat").click();
  await page.getByTestId("new-chat-dialog").getByTestId("chat-row").filter({ hasText: "Ben Okafor" }).click();
  await expect(page.getByTestId("composer-input")).toBeEnabled({ timeout: 15_000 });
  // Up hides the microphone where the browser cannot record at all.
  test.skip(!(await page.evaluate(() => typeof window.MediaRecorder !== "undefined")), "this engine has no MediaRecorder, so Up offers no voice notes in it");

  // The stand-in microphone answers in this engine (a clear failure here, rather than a bar that never appears).
  const microphone = await page.evaluate(() =>
    Promise.race([
      navigator.mediaDevices.getUserMedia({ audio: true }).then(
        (stream) => `tracks ${stream.getAudioTracks().length}`,
        (error: Error) => `refused ${error.name}`,
      ),
      new Promise<string>((resolve) => setTimeout(() => resolve("no answer"), 5_000)),
    ]),
  );
  expect(microphone).toBe("tracks 1");
  // The stand-in is a Web Audio tone, and so are Up's level meter and the note's shape. An engine that does not
  // run Web Audio where the test runs (Firefox on a machine with no sound output leaves every context suspended,
  // whatever is allowed) has no microphone to record here: measured, not assumed from the engine's name.
  const tone = await page.evaluate(async () => {
    await new Promise((resolve) => setTimeout(resolve, 500));
    const made = (window as unknown as { upTestMicrophones?: { audio: AudioContext }[] }).upTestMicrophones ?? [];
    return made.map((m) => m.audio.state).join(",");
  });
  test.skip(tone !== "running", `Web Audio does not run here (the stand-in tone's context is "${tone}"), so there is no microphone to record`);

  const bar = page.getByTestId("voice-recording");
  const timer = page.getByTestId("voice-timer");
  const level = page.getByTestId("voice-level");

  // --- A tap records hands-free: a timer, a live level, pause, and listening before sending.
  await page.getByTestId("voice-record").click();
  await expect(bar).toHaveAttribute("data-phase", "recording");
  await expect(bar).toHaveAttribute("data-locked", "true");
  await expect(page.getByTestId("composer-input")).toHaveCount(0);
  await expect(timer).toHaveText("0:01", { timeout: 10_000 });
  // The tone is heard: the meter has readings and they are not silence.
  await expect
    .poll(async () => Number(await level.getAttribute("aria-valuenow")), { timeout: 10_000 })
    .toBeGreaterThan(5)
    .catch(async (error: Error) => {
      // Say why: no readings at all means no meter; readings of nothing mean a tone that is not running.
      const tones = await page.evaluate(() =>
        ((window as unknown as { upTestMicrophones?: { audio: AudioContext }[] }).upTestMicrophones ?? []).map((m) => `${m.audio.state}@${m.audio.sampleRate}`).join(","),
      );
      throw new Error(`${error.message}\nmeter readings: ${await level.getAttribute("data-samples")}; the stand-in's tone: ${tones || "none"}`);
    });
  expect(Number(await level.getAttribute("data-samples"))).toBeGreaterThan(5);
  // up-reach RC-4: the recorder bar while it records.
  expect(await violations(page)).toEqual([]);

  await page.getByTestId("voice-pause").click();
  await expect(bar).toHaveAttribute("data-phase", "paused");
  const pausedAt = await timer.textContent();
  await page.waitForTimeout(1300);
  expect(await timer.textContent()).toBe(pausedAt); // a pause is not part of the note
  await page.getByTestId("voice-pause").click();
  await expect(bar).toHaveAttribute("data-phase", "recording");
  await page.waitForTimeout(700);

  await page.getByTestId("voice-stop").click();
  await expect(bar).toHaveAttribute("data-phase", "review");
  expect(network.attachments.size).toBe(0); // nothing has gone anywhere
  const reviewLeft = seconds(await page.getByTestId("voice-review-time").textContent());
  expect(reviewLeft).toBeGreaterThanOrEqual(1);
  expect(reviewLeft).toBeLessThanOrEqual(4);
  // RC-4: and while the recording is listened to before it is sent.
  expect(await violations(page)).toEqual([]);
  await page.getByTestId("voice-review-play").click();
  await expect.poll(async () => Number(await page.getByTestId("voice-review-wave").getAttribute("data-fraction")), { timeout: 10_000 }).toBeGreaterThan(0);

  await page.getByTestId("voice-send").click();
  await expect(bar).toHaveCount(0);
  await expect(page.getByTestId("bubble-voice")).toHaveCount(1, { timeout: 15_000 });
  await expect(page.getByTestId("bubble-voice")).toHaveAttribute("data-shape", "own");
  await expect.poll(() => network.attachments.size, { timeout: 15_000 }).toBe(1);
  // RC-4: the player in the bubble (its button, its speed control, its waveform).
  expect(await violations(page)).toEqual([]);

  // --- Press and hold: it records while held, shows where to slide to lock, and letting go sends.
  const mic = page.getByTestId("voice-record");
  const box = (await mic.boundingBox())!;
  const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await expect(bar).toHaveAttribute("data-phase", "recording");
  await expect(bar).toHaveAttribute("data-locked", "false");
  await expect(page.getByTestId("voice-hold-hint")).toBeVisible();
  await expect(page.getByTestId("voice-lock")).toBeVisible();
  await expect(timer).toHaveText("0:01", { timeout: 10_000 });
  await page.mouse.up();
  await expect(bar).toHaveCount(0);
  await expect(page.getByTestId("bubble-voice")).toHaveCount(2, { timeout: 15_000 });
  await expect.poll(() => network.attachments.size, { timeout: 15_000 }).toBe(2);

  // --- Held, then slid up to the lock: it goes on hands-free; discarding sends nothing.
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await expect(bar).toHaveAttribute("data-locked", "false");
  await page.waitForTimeout(500);
  await page.mouse.move(at.x, at.y - 30, { steps: 3 });
  await expect(bar).toHaveAttribute("data-locked", "false");
  await page.mouse.move(at.x, at.y - 80, { steps: 3 });
  await expect(bar).toHaveAttribute("data-locked", "true");
  await page.mouse.up();
  await expect(bar).toHaveAttribute("data-phase", "recording"); // still recording with no finger on it
  await page.getByTestId("voice-cancel").click();
  await expect(bar).toHaveCount(0);
  await expect(page.getByTestId("composer-input")).toBeVisible();
  await page.waitForTimeout(500);
  await expect(page.getByTestId("bubble-voice")).toHaveCount(2);
  expect(network.attachments.size).toBe(2);

  // --- Ben: both notes with their shape and length, and nothing fetched until he plays.
  await expect(ben.page.getByTestId("chat-row").filter({ hasText: "Asha Rao" })).toBeVisible({ timeout: 20_000 });
  await ben.page.getByTestId("chat-row").filter({ hasText: "Asha Rao" }).click();
  const notes = ben.page.getByTestId("bubble-voice");
  await expect(notes).toHaveCount(2, { timeout: 20_000 });
  await expect(notes.nth(0)).toHaveAttribute("data-shape", "own");
  await expect(notes.nth(1)).toHaveAttribute("data-shape", "own");
  await expect(notes.nth(0)).toHaveAttribute("data-state", "idle");
  const whole = seconds(await notes.nth(0).getByTestId("voice-time").textContent());
  expect(whole).toBeGreaterThanOrEqual(1);
  const wave = notes.nth(0).getByTestId("voice-wave");
  await expect(wave).toHaveAttribute("role", "slider");
  // The shape is there to see: bars of different heights, across the bubble.
  const drawn = await wave.locator("span").evaluateAll((bars) => bars.map((bar) => Math.round(bar.getBoundingClientRect().height)));
  expect(drawn).toHaveLength(40);
  expect(Math.max(...drawn)).toBeGreaterThanOrEqual(24);
  expect(Math.min(...drawn)).toBeGreaterThanOrEqual(3);
  expect((await wave.boundingBox())!.width).toBeGreaterThan(120);
  expect(network.attachmentFetches).toEqual([]);

  // The speed: 1x, 1.5x, 2x, on every note at once, and remembered.
  const rate = notes.nth(0).getByTestId("voice-rate");
  await expect(rate).toHaveText("1×");
  await rate.click();
  await expect(rate).toHaveText("1.5×");
  await rate.click();
  await expect(rate).toHaveText("2×");
  await expect(notes.nth(1).getByTestId("voice-rate")).toHaveText("2×");
  expect(await ben.page.evaluate(() => window.localStorage.getItem("up.voice.rate"))).toBe("2");
  await rate.click();
  await expect(rate).toHaveText("1×");
  await rate.click();
  await rate.click();
  await expect(rate).toHaveText("2×");

  // What each note does is written down in the page as it happens: at 2x a short note can start and end between two looks.
  await ben.page.evaluate(() => {
    const log: string[] = [];
    (window as unknown as { voiceLog: string[] }).voiceLog = log;
    document.querySelectorAll('[data-testid="bubble-voice"]').forEach((note, index) => {
      let last = note.getAttribute("data-state");
      new MutationObserver(() => {
        const now = note.getAttribute("data-state");
        if (now !== last && (now === "playing" || now === "idle")) log.push(`${index} ${now}`);
        last = now;
      }).observe(note, { attributes: true, attributeFilter: ["data-state"] });
    });
  });
  const played = () => ben.page.evaluate(() => (window as unknown as { voiceLog: string[] }).voiceLog.join(", "));

  // Play the first: fetched then, it plays, the time left runs down.
  await notes.nth(0).getByTestId("voice-play").click();
  await expect(notes.nth(0)).toHaveAttribute("data-state", "playing", { timeout: 15_000 });
  expect(network.attachmentFetches).toHaveLength(1);
  await expect(notes.nth(0).getByRole("button", { name: "Pause voice message" })).toBeVisible();
  await expect.poll(async () => Number(await notes.nth(0).getByTestId("voice-wave").getAttribute("data-fraction")), { timeout: 10_000 }).toBeGreaterThan(0);

  // When it ends, the second starts by itself; when that ends, nothing is playing.
  await expect.poll(played, { timeout: 30_000 }).toBe("0 playing, 0 idle, 1 playing, 1 idle");
  expect(network.attachmentFetches).toHaveLength(2);
  await expect(notes.nth(0)).toHaveAttribute("data-state", "idle");
  await expect(notes.nth(1)).toHaveAttribute("data-state", "idle");
  await expect(notes.nth(0).getByRole("button", { name: "Play voice message" })).toBeVisible();

  // Pause and resume by hand.
  await rate.click(); // back to 1x, so there is time to press
  await notes.nth(1).getByTestId("voice-play").click();
  await expect(notes.nth(1)).toHaveAttribute("data-state", "playing", { timeout: 15_000 });
  await notes.nth(1).getByTestId("voice-play").click();
  await expect(notes.nth(1)).toHaveAttribute("data-state", "paused");
  expect(network.attachmentFetches).toHaveLength(2); // each note fetched once

  expect(asha.problems).toEqual([]);
  expect(ben.problems).toEqual([]);
  expect(network.unhandled).toEqual([]);
  await asha.context.close();
  await ben.context.close();
});

// This one needs no sound, so it runs in every engine, including one whose Web Audio does not start here: the
// recorder still starts from the microphone's stream, the timer runs, and the meter is flat rather than broken.
test("MD-4: a tap starts a hands-free recording and its own late click is not Send; with no sound to hear the bar still works", async ({ browser }) => {
  test.setTimeout(120_000);
  const network = new FakeUpNetwork();
  const asha = await member(browser, network, ASHA);
  const page = asha.page;
  await page.getByTestId("new-chat").click();
  await page.getByTestId("new-chat-dialog").getByTestId("chat-row").filter({ hasText: "Ben Okafor" }).click();
  await expect(page.getByTestId("composer-input")).toBeEnabled({ timeout: 15_000 });
  test.skip(!(await page.evaluate(() => typeof window.MediaRecorder !== "undefined")), "this engine has no MediaRecorder, so Up offers no voice notes in it");

  const bar = page.getByTestId("voice-recording");
  const box = (await page.getByTestId("voice-record").boundingBox())!;
  const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };

  // A tap whose click arrives late (Firefox delivers it after the recorder has started, when the button already
  // reads "Send"): it is the end of the tap, not a press of Send. The note goes on recording.
  const pointer = { button: 0, pointerId: 7, pointerType: "mouse", isPrimary: true, clientX: at.x, clientY: at.y, bubbles: true };
  await page.getByTestId("voice-record").dispatchEvent("pointerdown", pointer);
  await page.getByTestId("voice-record").dispatchEvent("pointerup", pointer);
  await expect(bar).toHaveAttribute("data-phase", "recording");
  await expect(bar).toHaveAttribute("data-locked", "true");
  await page.getByTestId("voice-send").dispatchEvent("click", { detail: 1, bubbles: true });
  await page.waitForTimeout(300);
  await expect(bar).toHaveAttribute("data-phase", "recording");
  await expect(page.getByTestId("bubble-voice")).toHaveCount(0);

  // Whether or not this engine makes sound here: the timer runs, the meter reads a level (zero when nothing is
  // heard), pausing holds the timer, and discarding sends nothing.
  await expect(page.getByTestId("voice-timer")).toHaveText("0:01", { timeout: 10_000 });
  const level = page.getByTestId("voice-level");
  await expect(level).toHaveAttribute("role", "meter");
  const heard = Number(await level.getAttribute("aria-valuenow"));
  expect(heard).toBeGreaterThanOrEqual(0);
  expect(heard).toBeLessThanOrEqual(100);
  await page.getByTestId("voice-pause").click();
  await expect(bar).toHaveAttribute("data-phase", "paused");
  const held = await page.getByTestId("voice-timer").textContent();
  await page.waitForTimeout(1200);
  await expect(page.getByTestId("voice-timer")).toHaveText(held!);
  await page.getByTestId("voice-cancel").click();
  await expect(bar).toHaveCount(0);
  await expect(page.getByTestId("composer-input")).toBeVisible();
  await page.waitForTimeout(300);
  await expect(page.getByTestId("bubble-voice")).toHaveCount(0);
  expect(network.attachments.size).toBe(0);

  expect(asha.problems).toEqual([]);
  expect(network.unhandled).toEqual([]);
  await asha.context.close();
});

// One microphone for voice notes and calls (up-calls): a call that begins while a note is being recorded stops
// the recording where it is, to be listened to afterwards, and while a call rings there is no microphone button.
test("MD-4: a call that arrives while a voice note is being recorded stops it for later; no note can be started during a call", async ({ browser }) => {
  test.setTimeout(150_000);
  const network = new FakeUpNetwork();
  const asha = await member(browser, network, ASHA);
  const ben = await member(browser, network, BEN);
  const page = asha.page;
  await page.getByTestId("new-chat").click();
  await page.getByTestId("new-chat-dialog").getByTestId("chat-row").filter({ hasText: "Ben Okafor" }).click();
  await expect(page.getByTestId("composer-input")).toBeEnabled({ timeout: 15_000 });
  test.skip(!(await page.evaluate(() => typeof window.MediaRecorder !== "undefined")), "this engine has no MediaRecorder, so Up offers no voice notes in it");
  // A message first, so Ben has the chat to call from.
  await page.getByTestId("composer-input").fill("One second");
  await page.getByTestId("composer-input").press("Enter");
  await expect(ben.page.getByTestId("chat-row").filter({ hasText: "Asha Rao" })).toBeVisible({ timeout: 20_000 });
  await ben.page.getByTestId("chat-row").filter({ hasText: "Asha Rao" }).click();
  await expect(ben.page.getByTestId("call-voice")).toBeEnabled({ timeout: 15_000 });

  const bar = page.getByTestId("voice-recording");
  await page.getByTestId("voice-record").click();
  await expect(bar).toHaveAttribute("data-phase", "recording");
  await expect(page.getByTestId("voice-timer")).toHaveText("0:01", { timeout: 10_000 });

  // Ben calls. Asha's recording stops: it waits to be listened to (or, where this engine recorded nothing, is gone).
  await ben.page.getByTestId("call-voice").click();
  await expect(page.getByTestId("call-screen")).toHaveAttribute("data-phase", "incoming", { timeout: 20_000 });
  await expect.poll(async () => ((await bar.count()) ? await bar.getAttribute("data-phase") : "none"), { timeout: 10_000 }).toMatch(/^(review|none)$/);
  await expect(page.getByTestId("bubble-voice")).toHaveCount(0);
  expect(network.attachments.size).toBe(0);
  // While the call rings there is no button to start a note with.
  await expect(page.getByTestId("voice-record")).toHaveCount(0);

  // She declines. The note she was recording is still hers to discard or send; the button comes back after.
  await page.getByTestId("call-decline").click();
  await expect(page.getByTestId("call-screen")).toHaveCount(0, { timeout: 15_000 });
  if (await bar.count()) {
    await expect(bar).toHaveAttribute("data-phase", "review");
    await page.getByTestId("voice-cancel").click();
  }
  await expect(bar).toHaveCount(0);
  await expect(page.getByTestId("voice-record")).toBeVisible();
  await page.waitForTimeout(300);
  await expect(page.getByTestId("bubble-voice")).toHaveCount(0);
  expect(network.attachments.size).toBe(0);

  expect(asha.problems).toEqual([]);
  expect(ben.problems).toEqual([]);
  expect(network.unhandled).toEqual([]);
  await asha.context.close();
  await ben.context.close();
});
