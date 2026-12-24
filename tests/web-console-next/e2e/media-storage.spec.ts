import { deflateSync } from "node:zlib";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { ASHA, BEN, CHAT_ORG, FakeUpNetwork } from "./fake-up-routes";
import type { FakePerson } from "./fake-up-server";
import { isCancelledByNavigation, isCancelledModuleLoad, isCancelledPrefetch, isScreenshotNoise } from "./engine-noise";

// up-media MD-6: a chat's media, links and files from contact info and group
// info; what Up keeps on the device, by chat, and clearing it; and what
// downloads by itself.

const HOME = `/w/${CHAT_ORG.slug}`;

function png(width: number, height: number, tint = 160): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (bytes: Buffer) => {
    let c = 0xffffffff;
    for (const b of bytes) c = crcTable[(c ^ b) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, "ascii");
    const tail = Buffer.alloc(4);
    tail.writeUInt32BE(crc(Buffer.concat([head.subarray(4), data])), 0);
    return Buffer.concat([head, data, tail]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (width * 3 + 1);
    for (let x = 0; x < width; x++) rows.set([(x * 255) / width, (y * 255) / height, tint], row + 1 + x * 3);
  }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}

function watch(page: Page): string[] {
  const problems: string[] = [];
  page.on("pageerror", (error) => {
    if (!isCancelledByNavigation(error.message)) problems.push(`pageerror: ${error.message}`);
  });
  page.on("console", (message) => {
    if (message.type() !== "error" || isScreenshotNoise(page, message.text())) return;
    // Leaving a page cancels what it was still loading, and two engines say so (see engine-noise.ts).
    if (isCancelledPrefetch(message.text()) || isCancelledModuleLoad(message.text())) return;
    if (/\/v1\/invitations\/mine$/.test(message.location().url)) return;
    if (/\/conversations\/cnv_[0-9a-f]{32}\/messages$/.test(message.location().url) && message.text().includes("409")) return;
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

async function send(page: Page, files: { name: string; mimeType: string; buffer: Buffer }[]) {
  await page.getByTestId("attach-input").setInputFiles(files);
  await page.getByTestId("preview-send").click();
  await expect(page.getByTestId("send-preview")).toBeHidden({ timeout: 20_000 });
}

test("MD-6: a chat's media, links and files; what is kept on the device and clearing it; what downloads by itself", async ({ browser }) => {
  test.setTimeout(240_000);
  const network = new FakeUpNetwork();
  const asha = await member(browser, network, ASHA);
  const ben = await member(browser, network, BEN);
  const fetchesBy = (person: FakePerson) => network.attachmentFetches.filter((entry) => entry.startsWith(person.userId)).length;

  // Asha sends two photos, a file and a link.
  await asha.page.getByTestId("new-chat").click();
  await asha.page.getByTestId("new-chat-dialog").getByTestId("chat-row").filter({ hasText: "Ben Okafor" }).click();
  await expect(asha.page.getByTestId("composer-input")).toBeEnabled({ timeout: 15_000 });
  await send(asha.page, [
    { name: "one.png", mimeType: "image/png", buffer: png(600, 400, 20) },
    { name: "two.png", mimeType: "image/png", buffer: png(400, 600, 200) },
  ]);
  await send(asha.page, [{ name: "timetable.pdf", mimeType: "application/pdf", buffer: Buffer.alloc(30_000, 7) }]);
  await asha.page.getByTestId("composer-input").fill("Times are on https://example.com/ferries");
  await asha.page.getByTestId("composer-send").click();
  await expect.poll(() => network.attachments.size, { timeout: 20_000 }).toBe(3);

  // Ben opens the chat: with the defaults, photos and files download by themselves.
  await expect(ben.page.getByTestId("chat-row").filter({ hasText: "Asha Rao" })).toBeVisible({ timeout: 20_000 });
  await ben.page.getByTestId("chat-row").filter({ hasText: "Asha Rao" }).click();
  await expect(ben.page.getByTestId("bubble-album").locator('[data-loaded="full"]')).toHaveCount(2, { timeout: 20_000 });
  await expect(ben.page.getByTestId("bubble-file-download")).toBeVisible({ timeout: 20_000 });
  expect(fetchesBy(BEN)).toBe(3);

  // --- Contact info opens "Media, links and files" for this chat.
  await ben.page.getByTestId("conversation-header").click();
  await expect(ben.page.getByTestId("contact-info")).toBeVisible();
  await ben.page.getByTestId("chat-media-row").click();
  const panel = ben.page.getByTestId("chat-media-panel");
  await expect(panel).toBeVisible();
  await expect(panel.getByTestId("chat-media")).toHaveAttribute("data-ready", "true");
  await expect(panel.getByTestId("chat-media-count-media")).toHaveText("2");
  await expect(panel.getByTestId("chat-media-count-links")).toHaveText("1");
  await expect(panel.getByTestId("chat-media-count-files")).toHaveText("1");
  await expect(panel.getByTestId("chat-media-tile")).toHaveCount(2);
  await expect(panel.getByTestId("chat-media-grid").locator('[data-loaded="full"]')).toHaveCount(2);
  // Opening a photo from the grid.
  await panel.getByTestId("chat-media-tile").first().getByRole("button", { name: "Open photo" }).click();
  await expect(ben.page.getByTestId("image-lightbox")).toBeVisible();
  await ben.page.keyboard.press("Escape");
  await panel.getByTestId("chat-media-tab-links").click();
  const link = panel.getByTestId("chat-media-link").locator("a");
  await expect(link).toHaveAttribute("href", "https://example.com/ferries");
  await expect(link).toHaveAttribute("target", "_blank");
  await expect(link).toHaveAttribute("referrerpolicy", "no-referrer");
  await expect(panel.getByTestId("chat-media-link")).toContainText("Asha Rao");
  await panel.getByTestId("chat-media-tab-files").click();
  await expect(panel.getByTestId("chat-media-file")).toContainText("timetable.pdf");
  // Listing them asked the server for nothing new.
  expect(fetchesBy(BEN)).toBe(3);
  await ben.page.getByTestId("panel-close").click();
  await expect(ben.page.getByTestId("contact-info")).toBeVisible();

  // --- Kept on the device: after a reload nothing is downloaded again.
  await ben.page.reload();
  await expect(ben.page.getByTestId("messenger-shell")).toBeVisible({ timeout: 30_000 });
  await ben.page.goto(HOME);
  await ben.page.getByTestId("chat-row").filter({ hasText: "Asha Rao" }).click();
  await expect(ben.page.getByTestId("bubble-album").locator('[data-loaded="full"]')).toHaveCount(2, { timeout: 20_000 });
  await expect(ben.page.getByTestId("bubble-file-download")).toBeVisible({ timeout: 20_000 });
  expect(fetchesBy(BEN)).toBe(3);

  // --- Settings, Storage: this chat's share, and clearing it.
  await ben.page.goto(`${HOME}/settings/storage`);
  const usage = ben.page.getByTestId("storage-usage");
  await expect(usage).toHaveAttribute("data-ready", "true", { timeout: 20_000 });
  const row = usage.getByTestId("storage-chat");
  await expect(row).toHaveCount(1);
  await expect(row.getByTestId("storage-chat-name")).toHaveText("Asha Rao");
  await expect(row.getByTestId("storage-chat-size")).toContainText("3 items");
  await expect(usage.getByTestId("storage-total")).not.toHaveText("0 B");
  // What is kept is what the server holds, byte for byte: ciphertext, never the pictures.
  const stored = [...network.attachments.values()].reduce((sum, item) => sum + item.bytes.byteLength, 0);
  await expect(usage.getByTestId("storage-total")).toHaveText(stored < 1024 * 1024 ? `${Math.round(stored / 1024)} kB` : `${(stored / (1024 * 1024)).toFixed(1)} MB`);
  await row.getByTestId("storage-chat-clear").click();
  await expect(usage.getByTestId("storage-empty")).toBeVisible();
  await expect(usage.getByTestId("storage-total")).toHaveText("0 B");

  // --- What downloads by itself: Ben turns photos and files off.
  const auto = ben.page.getByTestId("auto-download");
  await expect(auto.getByTestId("auto-download-photos-always")).toBeChecked();
  await expect(auto.getByTestId("auto-download-voice-always")).toBeChecked();
  await expect(auto.getByTestId("auto-download-video-wifi")).toBeChecked();
  await expect(auto.getByTestId("auto-download-files-wifi")).toBeChecked();
  await auto.getByTestId("auto-download-photos-never").check({ force: true });
  await auto.getByTestId("auto-download-files-never").check({ force: true });
  await expect(auto.getByTestId("auto-download-photos-never")).toBeChecked();
  await ben.page.reload();
  await expect(ben.page.getByTestId("auto-download-files-never")).toBeChecked({ timeout: 30_000 }); // remembered

  // Cleared and not downloading: the chat shows previews and sizes, and asks before fetching.
  await ben.page.goto(HOME);
  await ben.page.getByTestId("chat-row").filter({ hasText: "Asha Rao" }).click();
  const album = ben.page.getByTestId("bubble-album");
  await expect(album.locator('[data-loaded="preview"]')).toHaveCount(2, { timeout: 20_000 });
  await expect(album.getByTestId("attachment-download")).toHaveCount(2);
  await expect(album.getByTestId("attachment-download").first()).toHaveAccessibleName(/^Download photo, \d+ kB$/);
  await expect(ben.page.getByTestId("bubble-file-fetch")).toBeVisible();
  await expect(ben.page.getByTestId("bubble-file-download")).toHaveCount(0);
  await ben.page.waitForTimeout(800);
  expect(fetchesBy(BEN)).toBe(3);

  // One press fetches that photo and no other.
  await album.getByTestId("attachment-download").first().click();
  await expect(album.locator('[data-loaded="full"]')).toHaveCount(1, { timeout: 20_000 });
  expect(fetchesBy(BEN)).toBe(4);
  // The file: one press fetches it and saves it.
  const download = ben.page.waitForEvent("download");
  await ben.page.getByTestId("bubble-file-fetch").click();
  expect((await download).suggestedFilename()).toBe("timetable.pdf");
  expect(fetchesBy(BEN)).toBe(5);

  // --- Group info has the same row.
  await asha.page.goto(HOME);
  await asha.page.getByTestId("new-chat").click();
  await asha.page.getByTestId("new-group-action").click();
  await asha.page.getByTestId("group-member-option").filter({ hasText: "Ben Okafor" }).click();
  await asha.page.getByTestId("group-next").click();
  await asha.page.getByTestId("group-name-input").fill("Harbour Crew");
  await asha.page.getByTestId("create-group-submit").click();
  await expect(asha.page.getByTestId("composer-input")).toBeEnabled({ timeout: 20_000 });
  await send(asha.page, [{ name: "crew.png", mimeType: "image/png", buffer: png(300, 300, 90) }]);
  await asha.page.getByTestId("conversation-header").click();
  await expect(asha.page.getByTestId("group-info")).toBeVisible();
  await asha.page.getByTestId("chat-media-row").click();
  const groupPanel = asha.page.getByTestId("chat-media-panel");
  await expect(groupPanel.getByTestId("chat-media")).toHaveAttribute("data-ready", "true");
  await expect(groupPanel.getByTestId("chat-media-count-media")).toHaveText("1");
  await expect(groupPanel.getByTestId("chat-media-tab-links")).toHaveAttribute("aria-selected", "false");
  await groupPanel.getByTestId("chat-media-tab-links").click();
  await expect(groupPanel.getByTestId("chat-media-empty")).toHaveText("No links in this chat yet.");
  // Asha's own photos are on her device from sending them: nothing was ever downloaded by her.
  expect(fetchesBy(ASHA)).toBe(0);

  expect(asha.problems).toEqual([]);
  expect(ben.problems).toEqual([]);
  expect(network.unhandled).toEqual([]);
  await asha.context.close();
  await ben.context.close();
});
