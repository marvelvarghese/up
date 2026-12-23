import { randomBytes } from "node:crypto";
import { deflateSync } from "node:zlib";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { ASHA, BEN, FakeUpNetwork } from "./fake-up-routes";
import type { FakePerson } from "./fake-up-server";
import { isCancelledModuleLoad, isCancelledByNavigation, isScreenshotNoise } from "./engine-noise";

// up-media MD-1: what is picked opens in a preview (several at once, a
// caption each, remove, rotate, crop) before anything is sent; photos go
// resized and re-encoded; photos sent together are one album; and a photo
// picked with no connection waits on the device and goes when it returns.
// Two real browsers, the real crypto module, one fake API that keeps only
// ciphertext.

/** A real PNG: `width` x `height`, a gradient whose blue channel is `tint`. */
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
  ihdr.set([8, 2, 0, 0, 0], 8); // 8-bit RGB
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (width * 3 + 1);
    for (let x = 0; x < width; x++) rows.set([(x * 255) / width, (y * 255) / height, tint], row + 1 + x * 3);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/**
 * A JPEG the way a camera writes one: the picture, with `metadataBytes` of
 * details in front of it (an Exif block, then more application segments).
 * The details are random bytes, so they cannot be compressed away: whatever
 * is smaller than them does not contain them.
 */
async function cameraJpeg(page: Page, width: number, height: number, metadataBytes: number): Promise<Buffer> {
  const base64 = await page.evaluate(
    async ([w, h]) => {
      const canvas = document.createElement("canvas");
      canvas.width = w!;
      canvas.height = h!;
      const context = canvas.getContext("2d")!;
      const gradient = context.createLinearGradient(0, 0, w!, h!);
      gradient.addColorStop(0, "#124");
      gradient.addColorStop(1, "#fc8");
      context.fillStyle = gradient;
      context.fillRect(0, 0, w!, h!);
      const blob = await new Promise<Blob>((resolve) => canvas.toBlob((b) => resolve(b!), "image/jpeg", 0.9));
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let text = "";
      for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return btoa(text);
    },
    [width, height],
  );
  const picture = Buffer.from(base64, "base64");
  expect([...picture.subarray(0, 2)]).toEqual([0xff, 0xd8]);
  const segments: Buffer[] = [];
  for (let left = metadataBytes, first = true; left > 0; first = false) {
    const payload = Math.min(left, 60_000);
    left -= payload;
    // A well-formed, empty Exif directory (no entries, no next directory), then the bytes.
    const head = first ? Buffer.from("Exif\0\0II*\0\x08\0\0\0\0\0\0\0\0\0", "latin1") : Buffer.alloc(0);
    const length = Buffer.alloc(2);
    length.writeUInt16BE(2 + head.length + payload);
    segments.push(Buffer.from([0xff, first ? 0xe1 : 0xe2]), length, head, randomBytes(payload));
  }
  return Buffer.concat([picture.subarray(0, 2), ...segments, picture.subarray(2)]);
}

function watch(page: Page, allow: (url: string, text: string) => boolean = () => false): string[] {
  const problems: string[] = [];
  page.on("pageerror", (error) => {
    if (!isCancelledByNavigation(error.message)) problems.push(`pageerror: ${error.message}`);
  });
  page.on("console", (message) => {
    if (message.type() !== "error" || isScreenshotNoise(page, message.text()) || isCancelledModuleLoad(message.text())) return;
    if (/\/v1\/invitations\/mine$/.test(message.location().url)) return;
    // A first send learns the device list from a 409, as in chat.spec.ts.
    if (/\/conversations\/cnv_[0-9a-f]{32}\/messages$/.test(message.location().url) && message.text().includes("409")) return;
    if (allow(message.location().url, message.text())) return;
    problems.push(`console: ${message.text()}`);
  });
  return problems;
}

async function member(browser: Browser, network: FakeUpNetwork, person: FakePerson, allow?: (url: string, text: string) => boolean) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await network.install(context, person);
  const page = await context.newPage();
  const problems = watch(page, allow);
  await page.goto("/");
  await expect(page.getByTestId("first-run-notice")).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("first-run-continue").click();
  await expect(page.getByTestId("messenger-shell")).toBeVisible();
  return { context, page, problems };
}

async function openChatWithBen(page: Page) {
  await page.getByTestId("new-chat").click();
  await page.getByTestId("new-chat-dialog").getByTestId("chat-row").filter({ hasText: "Ben Okafor" }).click();
  await expect(page.getByTestId("composer-input")).toBeEnabled({ timeout: 15_000 });
}

const naturalSize = (img: HTMLImageElement) => [img.naturalWidth, img.naturalHeight];

test("MD-1: three photos with a caption, reviewed in the preview, arrive as one album", async ({ browser }) => {
  test.setTimeout(150_000);
  const network = new FakeUpNetwork();
  const asha = await member(browser, network, ASHA);
  const ben = await member(browser, network, BEN);
  await openChatWithBen(asha.page);

  // What she had typed becomes the first caption. Four files are picked at once.
  await asha.page.getByTestId("composer-input").fill("The harbour at dusk");
  await asha.page.getByTestId("attach-input").setInputFiles([
    { name: "one.png", mimeType: "image/png", buffer: png(1200, 800, 10) },
    { name: "two.png", mimeType: "image/png", buffer: png(800, 1200, 90) },
    { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("not a photo") },
    { name: "three.png", mimeType: "image/png", buffer: png(900, 900, 200) },
  ]);
  const preview = asha.page.getByTestId("send-preview");
  await expect(preview).toBeVisible();
  await expect(preview.getByTestId("preview-thumb")).toHaveCount(4);
  await expect(preview.getByTestId("preview-title")).toContainText("1 of 4");
  await expect(preview.getByTestId("preview-caption")).toHaveValue("The harbour at dusk");
  await expect(preview.getByTestId("preview-image")).toBeVisible();
  // Nothing has left the device, and nothing is in the thread.
  expect(network.attachments.size).toBe(0);
  await expect(asha.page.getByTestId("bubble")).toHaveCount(0);

  // The text file is looked at and removed.
  await preview.getByTestId("preview-thumb").nth(2).click();
  await expect(preview.getByTestId("preview-file")).toContainText("notes.txt");
  await expect(preview.getByTestId("preview-rotate")).toHaveCount(0);
  await preview.getByTestId("preview-remove").click();
  await expect(preview.getByTestId("preview-thumb")).toHaveCount(3);

  // The second photo (800 x 1200) is turned on its side.
  await preview.getByTestId("preview-thumb").nth(1).click();
  await expect(preview.getByTestId("preview-title")).toContainText("2 of 3");
  await expect(preview.getByTestId("preview-caption")).toHaveValue("");
  await expect.poll(() => preview.getByTestId("preview-image").evaluate(naturalSize)).toEqual([800, 1200]);
  await preview.getByTestId("preview-rotate").click();
  await expect(preview.getByTestId("preview-image")).toHaveAttribute("data-rotation", "90");
  await expect.poll(() => preview.getByTestId("preview-image").evaluate(naturalSize)).toEqual([1200, 800]);

  // The third (900 x 900) is cropped to its left half with the keyboard: the bottom-right corner moves left.
  await preview.getByTestId("preview-thumb").nth(2).click();
  await preview.getByTestId("preview-crop").click();
  await expect(preview.getByTestId("crop-frame")).toHaveAttribute("data-rect", "0.000,0.000,1.000,1.000");
  await preview.getByTestId("crop-handle-se").focus();
  for (let i = 0; i < 25; i++) await asha.page.keyboard.press("ArrowLeft");
  await expect(preview.getByTestId("crop-frame")).toHaveAttribute("data-rect", "0.000,0.000,0.500,1.000");
  await preview.getByTestId("crop-apply").click();
  await expect(preview.getByTestId("preview-image")).toHaveAttribute("data-cropped", "true");
  await expect.poll(() => preview.getByTestId("preview-image").evaluate(naturalSize)).toEqual([450, 900]);
  await preview.getByTestId("preview-caption").fill("And the lighthouse");

  await expect(preview.getByTestId("preview-count")).toHaveText("3");
  await preview.getByTestId("preview-send").click();
  await expect(preview).toBeHidden({ timeout: 20_000 });
  await expect(asha.page.getByTestId("composer-input")).toHaveValue("");

  // Asha: one bubble, a grid of three, both captions under it, shown from what she has.
  const mine = asha.page.getByTestId("bubble-album");
  await expect(mine).toHaveCount(1);
  await expect(mine).toHaveAttribute("data-count", "3");
  await expect(mine.getByTestId("album-tile")).toHaveCount(3);
  await expect(asha.page.getByTestId("bubble")).toHaveCount(1);
  await expect(asha.page.getByTestId("bubble-text")).toContainText("The harbour at dusk\nAnd the lighthouse");
  await expect.poll(() => network.attachments.size, { timeout: 20_000 }).toBe(3);
  await expect(mine.locator('[data-loaded="full"]')).toHaveCount(3);
  expect(network.attachmentFetches).toEqual([]);
  // The server holds ciphertext: none of the three starts with a picture's signature. (Whole signatures:
  // a ciphertext's first byte alone matches one of them once in 128.)
  const PNG = "89504e470d0a1a0a";
  const JPEG = "ffd8ff";
  for (const stored of network.attachments.values()) {
    const head = Buffer.from(stored.bytes.subarray(0, 8)).toString("hex");
    expect(stored.bytes.length).toBeGreaterThan(8);
    expect(head).not.toBe(PNG);
    expect(head.startsWith(JPEG)).toBe(false);
    expect(stored.uploader).toBe(ASHA.userId);
  }

  // Ben: the same album, in order, each photo as it was edited.
  await expect(ben.page.getByTestId("chat-row").filter({ hasText: "Asha Rao" })).toBeVisible({ timeout: 20_000 });
  await ben.page.getByTestId("chat-row").filter({ hasText: "Asha Rao" }).click();
  const album = ben.page.getByTestId("bubble-album");
  await expect(album).toHaveAttribute("data-count", "3", { timeout: 20_000 });
  await expect(ben.page.getByTestId("bubble")).toHaveCount(1);
  await expect(ben.page.getByTestId("bubble-text")).toContainText("The harbour at dusk\nAnd the lighthouse");
  await expect(album.locator('[data-loaded="full"]')).toHaveCount(3, { timeout: 20_000 });
  const sizes = await album.locator("img").evaluateAll((imgs) => imgs.map((img) => [(img as HTMLImageElement).naturalWidth, (img as HTMLImageElement).naturalHeight]));
  expect(sizes).toEqual([
    [1200, 800],
    [1200, 800], // turned
    [450, 900], // cropped
  ]);

  // The viewer opens at the pressed photo and steps through the album.
  await album.getByTestId("album-tile").nth(1).getByRole("button", { name: "Open photo" }).click();
  const viewer = ben.page.getByTestId("image-lightbox");
  await expect(viewer).toHaveAttribute("data-index", "1");
  await viewer.getByTestId("viewer-next").click();
  await expect(viewer).toHaveAttribute("data-index", "2");
  await expect.poll(() => viewer.getByTestId("viewer-photo").evaluate(naturalSize)).toEqual([450, 900]);
  await ben.page.keyboard.press("Escape");
  await expect(viewer).toBeHidden();

  expect(asha.problems).toEqual([]);
  expect(ben.problems).toEqual([]);
  expect(network.unhandled).toEqual([]);
  await asha.context.close();
  await ben.context.close();
});

test("MD-1: a photo is sent smaller and without the camera's details, unless it is sent as a file", async ({ browser }) => {
  test.setTimeout(150_000);
  const network = new FakeUpNetwork();
  const asha = await member(browser, network, ASHA);
  const ben = await member(browser, network, BEN);
  await openChatWithBen(asha.page);

  const METADATA = 240_000;
  const shot = await cameraJpeg(asha.page, 3000, 2000, METADATA);
  expect(shot.byteLength).toBeGreaterThan(METADATA);
  expect(shot.includes(Buffer.from("Exif\0\0", "latin1"))).toBe(true);

  // As a photo: 2048 on its longer side, and smaller than the details alone, so they are not in it.
  await asha.page.getByTestId("attach-input").setInputFiles({ name: "IMG_0042.jpg", mimeType: "image/jpeg", buffer: shot });
  const preview = asha.page.getByTestId("send-preview");
  await expect(preview.getByTestId("preview-image")).toBeVisible();
  await expect(preview.getByTestId("preview-as-file")).toHaveAttribute("aria-checked", "false");
  await preview.getByTestId("preview-send").click();
  await expect(preview).toBeHidden({ timeout: 20_000 });
  await expect.poll(() => network.attachments.size, { timeout: 20_000 }).toBe(1);
  const [photo] = [...network.attachments.values()];
  expect(photo!.bytes.byteLength).toBeLessThan(METADATA);

  await expect(ben.page.getByTestId("chat-row").filter({ hasText: "Asha Rao" })).toBeVisible({ timeout: 20_000 });
  await ben.page.getByTestId("chat-row").filter({ hasText: "Asha Rao" }).click();
  const image = ben.page.getByTestId("bubble-image");
  await expect(image).toHaveAttribute("data-loaded", "full", { timeout: 20_000 });
  expect(await image.locator("img").evaluate(naturalSize)).toEqual([2048, 1365]);

  // As a file: exactly the bytes that were picked, details and all.
  await asha.page.getByTestId("attach-input").setInputFiles({ name: "IMG_0042.jpg", mimeType: "image/jpeg", buffer: shot });
  await expect(preview.getByTestId("preview-image")).toBeVisible();
  await preview.getByTestId("preview-as-file").click();
  await expect(preview.getByTestId("preview-as-file")).toHaveAttribute("aria-checked", "true");
  await expect(preview.getByTestId("preview-rotate")).toHaveCount(0);
  await preview.getByTestId("preview-send").click();
  await expect(preview).toBeHidden({ timeout: 20_000 });
  await expect.poll(() => network.attachments.size, { timeout: 20_000 }).toBe(2);
  const file = [...network.attachments.values()][1]!;
  expect(file.bytes.byteLength).toBeGreaterThanOrEqual(shot.byteLength);
  const row = ben.page.getByTestId("bubble-file");
  await expect(row).toContainText("IMG_0042.jpg", { timeout: 20_000 });
  const download = ben.page.waitForEvent("download");
  await row.getByTestId("bubble-file-download").click();
  const saved = await (await download).createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of saved) chunks.push(chunk as Buffer);
  expect(Buffer.concat(chunks).equals(shot)).toBe(true);

  expect(asha.problems).toEqual([]);
  expect(ben.problems).toEqual([]);
  expect(network.unhandled).toEqual([]);
  await asha.context.close();
  await ben.context.close();
});

test("MD-1: a photo picked with no connection waits on the device, through a reload, and goes when it returns", async ({ browser }) => {
  test.setTimeout(150_000);
  const network = new FakeUpNetwork();
  // The refused uploads are the point of this test. Each engine reports one its own way:
  // against the request's address, or (Firefox) as a cross-origin read that did not succeed.
  const asha = await member(browser, network, ASHA, (url, text) => /\/attachments$/.test(url) || /\/attachments\b/.test(text));
  const ben = await member(browser, network, BEN);
  await openChatWithBen(asha.page);
  await asha.page.getByTestId("composer-input").fill("hello");
  await asha.page.getByTestId("composer-send").click();
  await expect(asha.page.getByTestId("bubble")).toHaveCount(1);

  network.uploadsDown = true;
  await asha.page.getByTestId("attach-input").setInputFiles({ name: "pier.png", mimeType: "image/png", buffer: png(600, 400) });
  const preview = asha.page.getByTestId("send-preview");
  await preview.getByTestId("preview-caption").fill("From the pier");
  await preview.getByTestId("preview-send").click();
  await expect(preview).toBeHidden({ timeout: 20_000 });

  // It is in the thread at once, with a clock, shown from what the device has; no error line.
  const bubble = asha.page.getByTestId("bubble").filter({ hasText: "From the pier" });
  await expect(bubble.getByTestId("bubble-image")).toHaveAttribute("data-loaded", "full", { timeout: 15_000 });
  await expect(bubble.getByTestId("ticks")).toHaveAttribute("data-status", "pending");
  await expect(asha.page.getByTestId("attach-error")).toHaveCount(0);
  await expect.poll(() => network.uploadsRefused, { timeout: 15_000 }).toBeGreaterThan(0);
  expect(network.attachments.size).toBe(0);

  // The tab is closed and opened again: the photo is still there, still waiting.
  await asha.page.reload();
  await expect(asha.page.getByTestId("messenger-shell")).toBeVisible({ timeout: 30_000 });
  await asha.page.getByTestId("chat-row").filter({ hasText: "Ben Okafor" }).click();
  const again = asha.page.getByTestId("bubble").filter({ hasText: "From the pier" });
  await expect(again.getByTestId("bubble-image")).toHaveAttribute("data-loaded", "full", { timeout: 20_000 });
  await expect(again.getByTestId("ticks")).toHaveAttribute("data-status", "pending");
  expect(network.attachments.size).toBe(0);
  expect(network.attachmentFetches).toEqual([]);

  // The connection returns: it uploads and sends by itself.
  network.uploadsDown = false;
  await expect.poll(() => network.attachments.size, { timeout: 45_000 }).toBe(1);
  await expect(again.getByTestId("ticks")).not.toHaveAttribute("data-status", "pending", { timeout: 20_000 });

  await expect(ben.page.getByTestId("chat-row").filter({ hasText: "Asha Rao" })).toBeVisible({ timeout: 20_000 });
  await ben.page.getByTestId("chat-row").filter({ hasText: "Asha Rao" }).click();
  const received = ben.page.getByTestId("bubble").filter({ hasText: "From the pier" });
  await expect(received.getByTestId("bubble-image")).toHaveAttribute("data-loaded", "full", { timeout: 20_000 });
  expect(await received.getByTestId("bubble-image").locator("img").evaluate(naturalSize)).toEqual([600, 400]);

  expect(asha.problems).toEqual([]);
  expect(ben.problems).toEqual([]);
  expect(network.unhandled).toEqual([]);
  await asha.context.close();
  await ben.context.close();
});
