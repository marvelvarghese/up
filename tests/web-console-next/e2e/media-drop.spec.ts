import { deflateSync } from "node:zlib";
import { expect, test, type Browser, type Locator, type Page } from "@playwright/test";
import { ASHA, BEN, FakeUpNetwork } from "./fake-up-routes";
import type { FakePerson } from "./fake-up-server";
import { isCancelledModuleLoad, isCancelledByNavigation, isScreenshotNoise } from "./engine-noise";

// up-media MD-2: a copied picture pasted into the composer, and files
// dragged onto the chat, open the preview of MD-1. The clipboard and the
// drag are the page's own events carrying real files: no engine lets a test
// drive the system clipboard or a drag from outside the window.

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
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

interface Carried {
  name: string;
  type: string;
  base64: string;
}
const carried = (name: string, type: string, bytes: Buffer): Carried => ({ name, type, base64: bytes.toString("base64") });

/**
 * Fire `type` at the element with a DataTransfer holding `files` (and `text`
 * as plain text). Resolves to whether the page called preventDefault.
 */
function transfer(target: Locator, type: "paste" | "dragenter" | "dragover" | "dragleave" | "drop", files: Carried[], text?: string): Promise<boolean> {
  return target.evaluate(
    (element, [kind, list, plain]) => {
      const data = new DataTransfer();
      for (const { name, type: mime, base64 } of list as Carried[]) {
        const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
        data.items.add(new File([bytes], name, { type: mime }));
      }
      if (plain) data.setData("text/plain", plain as string);
      const event = kind === "paste" ? new ClipboardEvent("paste", { bubbles: true, cancelable: true }) : new DragEvent(kind as string, { bubbles: true, cancelable: true });
      // Engines differ in what their event constructors take; the property is what the page reads.
      Object.defineProperty(event, kind === "paste" ? "clipboardData" : "dataTransfer", { value: data });
      element.dispatchEvent(event);
      return event.defaultPrevented;
    },
    [type, files, text ?? null] as const,
  );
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

test("MD-2: a pasted picture and dropped files open the preview, and go from there", async ({ browser }) => {
  test.setTimeout(150_000);
  const network = new FakeUpNetwork();
  const asha = await member(browser, network, ASHA);
  const ben = await member(browser, network, BEN);
  const page = asha.page;
  await page.getByTestId("new-chat").click();
  await page.getByTestId("new-chat-dialog").getByTestId("chat-row").filter({ hasText: "Ben Okafor" }).click();
  const composer = page.getByTestId("composer-input");
  await expect(composer).toBeEnabled({ timeout: 15_000 });
  const preview = page.getByTestId("send-preview");
  const shot = carried("image.png", "image/png", png(640, 360, 20));

  // Copied text pastes as text, even when a picture of it rides along (as from a document).
  expect(await transfer(composer, "paste", [shot], "Quarterly numbers")).toBe(false);
  await expect(preview).toHaveCount(0);

  // A copied picture opens the preview; the page takes the paste.
  expect(await transfer(composer, "paste", [shot])).toBe(true);
  await expect(preview).toBeVisible();
  await expect(preview.getByTestId("preview-thumb")).toHaveCount(1);
  await expect(preview.getByTestId("preview-image")).toBeVisible();
  expect(network.attachments.size).toBe(0);

  // Another paste while the preview is open adds to it.
  expect(await transfer(preview.getByTestId("preview-caption"), "paste", [carried("image.png", "image/png", png(300, 300, 220))])).toBe(true);
  await expect(preview.getByTestId("preview-thumb")).toHaveCount(2);
  await preview.getByTestId("preview-close").click();
  await expect(preview).toBeHidden();
  await expect(page.getByTestId("bubble")).toHaveCount(0);

  // Dragging files over the window shows where to drop them, and says so.
  const thread = page.getByTestId("thread");
  const list = page.getByTestId("list-pane");
  const target = page.getByTestId("drop-target");
  const announcement = page.getByTestId("drop-announcement");
  const dragged = [carried("pier.png", "image/png", png(600, 400, 60)), carried("timetable.pdf", "application/pdf", Buffer.from("%PDF-1.4 not really"))];
  await expect(announcement).toHaveAttribute("aria-live", "polite");
  await expect(announcement).toHaveText("");
  await expect(target).toHaveCount(0);

  await transfer(list, "dragenter", dragged);
  expect(await transfer(list, "dragover", dragged)).toBe(true);
  await expect(target).toBeVisible();
  await expect(target).toHaveAttribute("data-over", "false");
  await expect(target).toContainText("Drop files here to send them");
  await expect(announcement).toHaveText("Drop files here to send them");
  // The target covers the chat, not the list beside it.
  const box = (await target.boundingBox())!;
  const pane = (await page.getByTestId("detail-pane").boundingBox())!;
  expect(box).toEqual(pane);

  // Over the chat it lights up.
  await transfer(thread, "dragenter", dragged);
  await transfer(list, "dragleave", dragged);
  expect(await transfer(thread, "dragover", dragged)).toBe(true);
  await expect(target).toHaveAttribute("data-over", "true");

  // Dropped beside the chat: nothing is sent, and the browser is not left to open the file.
  expect(await transfer(list, "drop", dragged)).toBe(true);
  await expect(target).toHaveCount(0);
  await expect(announcement).toHaveText("");
  await expect(preview).toHaveCount(0);

  // Dropped on the chat: the preview, with both files.
  await transfer(thread, "dragenter", dragged);
  await transfer(thread, "dragover", dragged);
  await expect(target).toHaveAttribute("data-over", "true");
  expect(await transfer(thread, "drop", dragged)).toBe(true);
  await expect(target).toHaveCount(0);
  await expect(preview).toBeVisible();
  await expect(preview.getByTestId("preview-thumb")).toHaveCount(2);
  await preview.getByTestId("preview-thumb").nth(1).click();
  await expect(preview.getByTestId("preview-file")).toContainText("timetable.pdf");

  // A drag that leaves the window takes the target away; dragged text is not files.
  // (The preview is open, so the chat's own target stays out of the way.)
  await preview.getByTestId("preview-caption").fill("For tomorrow");
  await preview.getByTestId("preview-send").click();
  await expect(preview).toBeHidden({ timeout: 20_000 });
  await expect(page.getByTestId("bubble")).toHaveCount(2);
  await transfer(thread, "dragenter", dragged);
  await expect(target).toBeVisible();
  await transfer(thread, "dragleave", dragged);
  await expect(target).toHaveCount(0);

  // Ben gets the photo and the file.
  await expect(ben.page.getByTestId("chat-row").filter({ hasText: "Asha Rao" })).toBeVisible({ timeout: 20_000 });
  await ben.page.getByTestId("chat-row").filter({ hasText: "Asha Rao" }).click();
  await expect(ben.page.getByTestId("bubble-file")).toContainText("timetable.pdf", { timeout: 20_000 });
  await expect(ben.page.getByTestId("bubble-image")).toHaveAttribute("data-loaded", "full", { timeout: 20_000 });
  expect(await ben.page.getByTestId("bubble-image").locator("img").evaluate((img: HTMLImageElement) => [img.naturalWidth, img.naturalHeight])).toEqual([600, 400]);

  expect(asha.problems).toEqual([]);
  expect(ben.problems).toEqual([]);
  expect(network.unhandled).toEqual([]);
  await asha.context.close();
  await ben.context.close();
});
