import { deflateSync } from "node:zlib";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { ASHA, BEN, FakeUpNetwork } from "./fake-up-routes";
import type { FakePerson } from "./fake-up-server";
import { isCancelledModuleLoad, isCancelledByNavigation, isScreenshotNoise } from "./engine-noise";

// UP-20: a photo shows from the encrypted preview in its message at once,
// and its file is downloaded (and decrypted) only once the bubble is on
// screen. Two browsers, one fake API that keeps the ciphertext.

/** A real PNG the browser can decode: `width` x `height`, a colour gradient. */
function png(width: number, height: number): Buffer {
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
    for (let x = 0; x < width; x++) rows.set([(x * 255) / width, (y * 255) / height, 160], row + 1 + x * 3);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function watch(page: Page): string[] {
  const problems: string[] = [];
  page.on("pageerror", (error) => {
    if (!isCancelledByNavigation(error.message)) problems.push(`pageerror: ${error.message}`);
  });
  page.on("console", (message) => {
    if (message.type() !== "error" || isScreenshotNoise(page, message.text()) || isCancelledModuleLoad(message.text())) return;
    if (/\/v1\/invitations\/mine$/.test(message.location().url)) return;
    // A first send learns the device list from a 409, as in chat.spec.ts.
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

test("UP-20: a photo shows from its preview at once; the file is fetched when the bubble is on screen", async ({ browser }) => {
  test.setTimeout(120_000);
  const network = new FakeUpNetwork();
  const asha = await member(browser, network, ASHA);
  const ben = await member(browser, network, BEN);

  // Asha sends a 1200 x 800 photo to Ben.
  await asha.page.getByTestId("new-chat").click();
  await asha.page.getByTestId("new-chat-dialog").getByTestId("chat-row").filter({ hasText: "Ben Okafor" }).click();
  await expect(asha.page.getByTestId("composer-input")).toBeEnabled({ timeout: 15_000 });
  const photo = png(1200, 800);
  await asha.page.getByTestId("attach-input").setInputFiles({ name: "harbour.png", mimeType: "image/png", buffer: photo });
  // The preview first (up-media MD-1); then it is sent.
  await asha.page.getByTestId("preview-send").click();
  // Her own copy shows from the file she picked, without a download.
  await expect(asha.page.getByTestId("bubble-image")).toHaveAttribute("data-loaded", "full", { timeout: 15_000 });
  await expect.poll(() => network.attachments.size, { timeout: 15_000 }).toBe(1);
  const [id, stored] = [...network.attachments.entries()][0]!;
  expect(network.attachmentFetches).toEqual([]);
  // The server holds ciphertext, not the picture.
  expect(Buffer.from(stored!.bytes.subarray(0, 4)).equals(photo.subarray(0, 4))).toBe(false);

  // Ben opens the chat while downloads are held: the preview is there already.
  let release!: () => void;
  network.attachmentGate = new Promise<void>((resolve) => (release = resolve));
  await expect(ben.page.getByTestId("chat-row").filter({ hasText: "Asha Rao" })).toBeVisible({ timeout: 20_000 });
  await ben.page.getByTestId("chat-row").filter({ hasText: "Asha Rao" }).click();
  const bubble = ben.page.getByTestId("bubble-image");
  await expect(bubble).toHaveAttribute("data-loaded", "preview", { timeout: 20_000 });
  const previewSrc = await bubble.locator("img").getAttribute("src");
  expect(previewSrc).toMatch(/^data:image\/(webp|jpeg);base64,/);
  expect(Buffer.from(previewSrc!.split(",")[1]!, "base64").length).toBeLessThanOrEqual(16 * 1024);
  await expect.poll(() => network.attachmentFetches).toEqual([`${BEN.userId}->${id}`]);

  // The file arrives: the full photo replaces the preview, decrypted at its real size.
  release();
  network.attachmentGate = null;
  await expect(bubble).toHaveAttribute("data-loaded", "full", { timeout: 15_000 });
  const full = bubble.locator("img");
  await expect(full).toHaveAttribute("src", /^blob:/);
  expect(await full.evaluate((img: HTMLImageElement) => [img.naturalWidth, img.naturalHeight])).toEqual([1200, 800]);

  // Opening it shows the full photo.
  await bubble.getByRole("button", { name: "Open photo" }).click();
  await expect(ben.page.getByRole("img", { name: "Photo" }).last()).toBeVisible();

  expect(asha.problems).toEqual([]);
  expect(ben.problems).toEqual([]);
  expect(network.unhandled).toEqual([]);
  await asha.context.close();
  await ben.context.close();
});
