import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { ASHA, BEN, FakeUpNetwork } from "./fake-up-routes";
import type { FakePerson } from "./fake-up-server";
import { isCancelledModuleLoad, isCancelledByNavigation, isScreenshotNoise } from "./engine-noise";

// up-media MD-3: a video shows its first frame and its length from the
// encrypted message, is downloaded only when play is pressed, and then
// plays in the thread. Real clips (e2e/fixtures), two real browsers, one
// fake API that keeps only ciphertext.

const clip = (name: string) => readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url)));

/** The clip this engine can decode, if any: Playwright's browsers differ. */
async function playableClip(page: Page): Promise<{ name: string; mimeType: string; buffer: Buffer; playable: boolean }> {
  const can = await page.evaluate(() => {
    const video = document.createElement("video");
    return { webm: video.canPlayType('video/webm; codecs="vp8"') !== "", mp4: video.canPlayType('video/mp4; codecs="avc1.42E01E"') !== "" };
  });
  if (can.webm) return { name: "pier.webm", mimeType: "video/webm", buffer: clip("clip.webm"), playable: true };
  if (can.mp4) return { name: "pier.mp4", mimeType: "video/mp4", buffer: clip("clip.mp4"), playable: true };
  return { name: "pier.webm", mimeType: "video/webm", buffer: clip("clip.webm"), playable: false };
}

function watch(page: Page): string[] {
  const problems: string[] = [];
  page.on("pageerror", (error) => {
    if (!isCancelledByNavigation(error.message)) problems.push(`pageerror: ${error.message}`);
  });
  page.on("console", (message) => {
    if (message.type() !== "error" || isScreenshotNoise(page, message.text()) || isCancelledModuleLoad(message.text())) return;
    if (/\/v1\/invitations\/mine$/.test(message.location().url)) return;
    if (/\/conversations\/cnv_[0-9a-f]{32}\/messages$/.test(message.location().url) && message.text().includes("409")) return;
    // An engine without the codec says so when the clip is tried; the page handles it.
    if (/^blob:/.test(message.location().url) || /media|decode|format|supported/i.test(message.text())) return;
    problems.push(`console: ${message.text()}`);
  });
  return problems;
}

async function member(browser: Browser, network: FakeUpNetwork, person: FakePerson) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await network.install(context, person);
  const page = await context.newPage();
  const problems = watch(page);
  await page.goto("/");
  await expect(page.getByTestId("first-run-notice")).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("first-run-continue").click();
  await expect(page.getByTestId("messenger-shell")).toBeVisible();
  return { context, page, problems };
}

test("MD-3: a video shows its first frame and length, downloads on play, and plays in the thread", async ({ browser }) => {
  test.setTimeout(150_000);
  const network = new FakeUpNetwork();
  const asha = await member(browser, network, ASHA);
  const ben = await member(browser, network, BEN);
  // Ben does not download videos by himself (Settings, Storage), so the fetch is seen to wait for play.
  await ben.page.evaluate((key) => window.localStorage.setItem(key, JSON.stringify({ video: "never" })), `up.auto-download.${BEN.userId}`);
  await asha.page.getByTestId("new-chat").click();
  await asha.page.getByTestId("new-chat-dialog").getByTestId("chat-row").filter({ hasText: "Ben Okafor" }).click();
  await expect(asha.page.getByTestId("composer-input")).toBeEnabled({ timeout: 15_000 });
  const video = await playableClip(asha.page);
  const preview = asha.page.getByTestId("send-preview");

  // A video over the limit is refused before anything is uploaded, with its size and the reason.
  await asha.page.getByTestId("attach-input").setInputFiles({ name: "whole-evening.mp4", mimeType: "video/mp4", buffer: Buffer.alloc(26 * 1024 * 1024 + 7) });
  await expect(preview.getByTestId("preview-left-out")).toContainText("whole-evening.mp4: 26.0 MB. A video can be at most 25 MB");
  await expect(preview.getByTestId("preview-thumb")).toHaveCount(0);
  await expect(preview.getByTestId("preview-send")).toBeDisabled();
  await preview.getByTestId("preview-close").click();
  expect(network.attachments.size).toBe(0);

  // One that fits: the preview plays it and says how big it is against the limit.
  await asha.page.getByTestId("attach-input").setInputFiles({ name: video.name, mimeType: video.mimeType, buffer: video.buffer });
  await expect(preview.getByTestId("preview-title")).toContainText("Video");
  await expect(preview.getByTestId("preview-video")).toBeVisible();
  const sizeLine = preview.getByTestId("preview-video-size");
  await expect(sizeLine).toContainText("of the 25.0 MB a video can be");
  await expect(sizeLine).toContainText(video.buffer.byteLength < 10_240 ? "7 kB" : "12 kB");
  if (video.playable) await expect(sizeLine).toContainText("0:02");
  else await expect(sizeLine).toContainText("This browser can't play it");
  await expect(preview.getByTestId("preview-rotate")).toHaveCount(0);
  await preview.getByTestId("preview-caption").fill("Low tide");
  await preview.getByTestId("preview-send").click();
  await expect(preview).toBeHidden({ timeout: 20_000 });
  await expect.poll(() => network.attachments.size, { timeout: 20_000 }).toBe(1);
  // The server holds ciphertext: not a WebM, not an MP4.
  const [stored] = [...network.attachments.values()];
  expect(Buffer.from(stored!.bytes).includes(video.buffer.subarray(0, 32))).toBe(false);
  await expect(asha.page.getByTestId("bubble-video")).toHaveAttribute("data-state", "poster");
  await expect(asha.page.getByTestId("chat-row").filter({ hasText: "Ben Okafor" })).toContainText("🎥 Low tide");

  // Ben: the first frame and the length come with the message; the file has not been fetched.
  await expect(ben.page.getByTestId("chat-row").filter({ hasText: "Asha Rao" })).toBeVisible({ timeout: 20_000 });
  await ben.page.getByTestId("chat-row").filter({ hasText: "Asha Rao" }).click();
  const bubble = ben.page.getByTestId("bubble-video");
  await expect(bubble).toHaveAttribute("data-state", "poster", { timeout: 20_000 });
  await expect(ben.page.getByTestId("bubble").filter({ hasText: "Low tide" })).toHaveCount(1);
  await expect(bubble.getByTestId("video-size")).toHaveText(video.buffer.byteLength < 10_240 ? "7 kB" : "12 kB");
  if (video.playable) {
    await expect(bubble.getByTestId("video-length")).toHaveText("0:02");
    const poster = bubble.getByTestId("video-poster");
    await expect(poster).toHaveAttribute("src", /^data:image\/(webp|jpeg);base64,/);
    expect(await poster.evaluate((img: HTMLImageElement) => [img.naturalWidth, img.naturalHeight])).toEqual([160, 120]);
  } else {
    await expect(bubble.getByTestId("video-poster")).toHaveCount(0);
  }
  expect(network.attachmentFetches).toEqual([]);

  // Play: downloaded once, decrypted, and playing here.
  await bubble.getByTestId("video-play").click();
  await expect.poll(() => network.attachmentFetches.length, { timeout: 20_000 }).toBe(1);
  if (video.playable) {
    await expect(bubble).toHaveAttribute("data-state", "playing", { timeout: 20_000 });
    const player = bubble.getByTestId("video-player");
    await expect(player).toHaveAttribute("src", /^blob:/);
    await expect(player).toHaveJSProperty("controls", true);
    await expect.poll(() => player.evaluate((v: HTMLVideoElement) => v.readyState), { timeout: 20_000 }).toBeGreaterThanOrEqual(2);
    expect(await player.evaluate((v: HTMLVideoElement) => [v.videoWidth, v.videoHeight])).toEqual([160, 120]);
    expect(await player.evaluate((v: HTMLVideoElement) => Math.round(v.duration))).toBe(2);
    // It moves. (Muted first: a test has no way to grant the engine's "may play with sound".)
    await player.evaluate(async (v: HTMLVideoElement) => {
      v.muted = true;
      await v.play();
    });
    await expect.poll(() => player.evaluate((v: HTMLVideoElement) => v.currentTime), { timeout: 15_000 }).toBeGreaterThan(0);

    // Full screen, where the engine has it.
    if (await ben.page.evaluate(() => document.fullscreenEnabled === true)) {
      await bubble.getByTestId("video-fullscreen").click();
      await expect.poll(() => ben.page.evaluate(() => document.fullscreenElement?.tagName ?? null), { timeout: 10_000 }).toBe("VIDEO");
      await ben.page.evaluate(() => document.exitFullscreen());
    } else {
      await expect(bubble.getByTestId("video-fullscreen")).toBeVisible();
    }
    // Pressing play again elsewhere does not download again.
    expect(network.attachmentFetches.length).toBe(1);
  } else {
    // This engine has no decoder for it: the bubble says so and offers the file.
    await expect(bubble).toHaveAttribute("data-state", "unplayable", { timeout: 20_000 });
    await expect(bubble.getByTestId("video-unplayable")).toBeVisible();
    await expect(bubble.getByTestId("video-download")).toHaveAttribute("download", video.name);
  }

  expect(asha.problems).toEqual([]);
  expect(ben.problems).toEqual([]);
  expect(network.unhandled).toEqual([]);
  await asha.context.close();
  await ben.context.close();
});
