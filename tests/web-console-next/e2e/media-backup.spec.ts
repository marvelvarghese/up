import { deflateSync } from "node:zlib";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { ASHA, BEN, CHAT_ORG, FakeUpNetwork } from "./fake-up-routes";
import type { FakePerson } from "./fake-up-server";
import { isCancelledByNavigation, isCancelledModuleLoad, isCancelledPrefetch, isScreenshotNoise } from "./engine-noise";

// up-media MD-7: a chat backup can carry the photos and files, and a restore
// from it shows them with no request to the server: the second device here
// talks to a server that has never held them.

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
    // The page reloads after a restore: what was still loading then is cancelled, and two engines say so.
    if (isCancelledPrefetch(message.text()) || isCancelledModuleLoad(message.text())) return;
    if (/\/v1\/invitations\/mine$/.test(message.location().url)) return;
    if (/\/conversations\/cnv_[0-9a-f]{32}\/messages$/.test(message.location().url) && message.text().includes("409")) return;
    problems.push(`console: ${message.text()} @ ${message.location().url.replace(/^https:\/\/[^/]+/, "")}`);
  });
  return problems;
}

async function member(browser: Browser, network: FakeUpNetwork, person: FakePerson) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, acceptDownloads: true });
  await network.install(context, person);
  const page = await context.newPage();
  const problems = watch(page);
  await page.goto("/");
  await expect(page.getByTestId("first-run-notice")).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("first-run-continue").click();
  await expect(page.getByTestId("messenger-shell")).toBeVisible();
  return { context, page, problems };
}

test("MD-7: a backup with photos and files restores on a device whose server has never held them, and every photo opens", async ({ browser }) => {
  test.setTimeout(240_000);
  const network = new FakeUpNetwork();
  const asha = await member(browser, network, ASHA);
  const ben = await member(browser, network, BEN);

  // Asha sends Ben two photos and a file.
  await asha.page.getByTestId("new-chat").click();
  await asha.page.getByTestId("new-chat-dialog").getByTestId("chat-row").filter({ hasText: "Ben Okafor" }).click();
  await expect(asha.page.getByTestId("composer-input")).toBeEnabled({ timeout: 15_000 });
  await asha.page.getByTestId("attach-input").setInputFiles([
    { name: "one.png", mimeType: "image/png", buffer: png(600, 400, 20) },
    { name: "two.png", mimeType: "image/png", buffer: png(400, 600, 220) },
    { name: "plans.pdf", mimeType: "application/pdf", buffer: Buffer.alloc(40_000, 3) },
  ]);
  await asha.page.getByTestId("preview-caption").fill("From the pier");
  await asha.page.getByTestId("preview-send").click();
  await expect(asha.page.getByTestId("send-preview")).toBeHidden({ timeout: 20_000 });
  await expect.poll(() => network.attachments.size, { timeout: 20_000 }).toBe(3);

  // Ben has them. He turns photos off first, so one of them is NOT on his device when he backs up:
  // the backup has to fetch what is missing.
  await ben.page.evaluate((key) => window.localStorage.setItem(key, JSON.stringify({ photos: "never" })), `up.auto-download.${BEN.userId}`);
  await expect(ben.page.getByTestId("chat-row").filter({ hasText: "Asha Rao" })).toBeVisible({ timeout: 20_000 });
  await ben.page.getByTestId("chat-row").filter({ hasText: "Asha Rao" }).click();
  await expect(ben.page.getByTestId("bubble-album").getByTestId("attachment-download")).toHaveCount(2, { timeout: 20_000 });
  await ben.page.getByTestId("bubble-album").getByTestId("attachment-download").first().click();
  await expect(ben.page.getByTestId("bubble-album").locator('[data-loaded="full"]')).toHaveCount(1, { timeout: 20_000 });
  await expect(ben.page.getByTestId("bubble-file-download")).toBeVisible({ timeout: 20_000 });
  const before = network.attachmentFetches.length;
  expect(before).toBe(2); // one photo, the file

  // --- Back up, with photos and files.
  await ben.page.goto(`${HOME}/settings/backup`);
  await expect(ben.page.getByTestId("backup-panel")).toBeVisible({ timeout: 30_000 });
  const include = ben.page.getByTestId("backup-include-media");
  await expect(include).toHaveAttribute("aria-checked", "false"); // off unless asked for
  await include.click();
  await expect(ben.page.getByTestId("backup-media-size")).toContainText("3 photos and files, about", { timeout: 15_000 });
  await ben.page.getByTestId("backup-passphrase").fill("pier harbour ferry");
  await ben.page.getByTestId("backup-again").fill("pier harbour ferry");
  const download = ben.page.waitForEvent("download");
  await ben.page.getByTestId("backup-start").click();
  const file = await download;
  const path = (await file.path())!;
  await expect(ben.page.getByTestId("backup-done")).toContainText("3 messages in 1 chats and 3 photos and files", { timeout: 30_000 });
  // The one photo not on the device was fetched for the backup; the others were already here.
  expect(network.attachmentFetches.length).toBe(before + 1);

  // --- A new device, on a server that has never held these files.
  const elsewhere = new FakeUpNetwork();
  const fresh = await member(browser, elsewhere, BEN);
  await fresh.page.goto(`${HOME}/settings/backup`);
  await expect(fresh.page.getByTestId("restore-panel")).toBeVisible({ timeout: 30_000 });
  await fresh.page.getByTestId("restore-file").setInputFiles(path);
  await fresh.page.getByTestId("restore-passphrase").fill("pier harbour ferry");
  await fresh.page.getByTestId("restore-start").click();
  await expect(fresh.page.getByTestId("restore-done")).toContainText("Restored 3 messages in 1 new chats, with 3 photos and files", { timeout: 30_000 });

  // Storage shows them as that chat's.
  await fresh.page.goto(`${HOME}/settings/storage`);
  await expect(fresh.page.getByTestId("storage-usage")).toHaveAttribute("data-ready", "true", { timeout: 20_000 });
  await expect(fresh.page.getByTestId("storage-chat-size")).toContainText("3 items");

  // The chat: both photos open, at full size, and the file is ready, with no request for any of them.
  await fresh.page.goto(HOME);
  await fresh.page.getByTestId("chat-row").filter({ hasText: "Asha Rao" }).click();
  const album = fresh.page.getByTestId("bubble-album");
  await expect(album.locator('[data-loaded="full"]')).toHaveCount(2, { timeout: 20_000 });
  const sizes = await album.locator("img").evaluateAll((imgs) => imgs.map((img) => [(img as HTMLImageElement).naturalWidth, (img as HTMLImageElement).naturalHeight]));
  expect(sizes).toEqual([
    [600, 400],
    [400, 600],
  ]);
  await expect(fresh.page.getByTestId("bubble").filter({ hasText: "From the pier" })).toHaveCount(1);
  await expect(fresh.page.getByTestId("bubble-file-download")).toBeVisible({ timeout: 20_000 });
  await album.getByTestId("album-tile").first().getByRole("button", { name: "Open photo" }).click();
  await expect.poll(() => fresh.page.getByTestId("viewer-photo").evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(600);
  expect(elsewhere.attachmentFetches).toEqual([]);
  expect(elsewhere.attachments.size).toBe(0);

  expect(asha.problems).toEqual([]);
  expect(ben.problems).toEqual([]);
  // The other server has never heard of this chat, so the read receipt the fresh device sends is refused there.
  expect(fresh.problems.filter((problem) => !/404.*\/conversations\/cnv_[0-9a-f]{32}\/messages$/.test(problem))).toEqual([]);
  await asha.context.close();
  await ben.context.close();
  await fresh.context.close();
});
