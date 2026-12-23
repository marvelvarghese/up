import { deflateSync } from "node:zlib";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { ASHA, BEN, CHAT_ORG, FakeUpNetwork } from "./fake-up-routes";
import type { FakePerson } from "./fake-up-server";
import { isCancelledByNavigation, isScreenshotNoise } from "./engine-noise";

// up-media MD-5: addresses in a message are links; the sender's device makes
// the preview (asking the edge, never the site) and sends it inside the
// encrypted message; the recipient's device shows it without asking anyone;
// and a switch in Settings stops this device from asking.

const HOME = `/w/${CHAT_ORG.slug}`;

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
  ihdr.set([8, 2, 0, 0, 0], 8);
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (width * 3 + 1);
    for (let x = 0; x < width; x++) rows.set([(x * 255) / width, (y * 255) / height, 120], row + 1 + x * 3);
  }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}

function watch(page: Page): { problems: string[]; requests: string[] } {
  const problems: string[] = [];
  const requests: string[] = [];
  page.on("request", (request) => requests.push(request.url()));
  page.on("pageerror", (error) => {
    if (!isCancelledByNavigation(error.message)) problems.push(`pageerror: ${error.message}`);
  });
  page.on("console", (message) => {
    if (message.type() !== "error" || isScreenshotNoise(page, message.text())) return;
    if (/\/v1\/invitations\/mine$/.test(message.location().url)) return;
    if (/\/conversations\/cnv_[0-9a-f]{32}\/messages$/.test(message.location().url) && message.text().includes("409")) return;
    problems.push(`console: ${message.text()}`);
  });
  return { problems, requests };
}

async function member(browser: Browser, network: FakeUpNetwork, person: FakePerson) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await network.install(context, person);
  const page = await context.newPage();
  const watched = watch(page);
  await page.goto("/");
  await expect(page.getByTestId("first-run-notice")).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("first-run-continue").click();
  await expect(page.getByTestId("messenger-shell")).toBeVisible();
  return { context, page, ...watched };
}

const STORY = "https://news.example.com/harbour-reopens";
const PICTURE = "https://cdn.example.com/harbour.png";

test("MD-5: addresses are links; previews are off until turned on; then the sender makes the preview and the recipient asks no one", async ({ browser }) => {
  test.setTimeout(180_000);
  const network = new FakeUpNetwork();
  network.linkPages.set(STORY, {
    url: STORY,
    title: "Harbour reopens after the storm",
    description: "Ferries return on Monday, the port authority says.",
    site: "The Harbour Times",
    imageUrl: PICTURE,
  });
  network.linkImages.set(PICTURE, { bytes: png(600, 300), type: "image/png" });
  const asha = await member(browser, network, ASHA);
  const ben = await member(browser, network, BEN);
  const page = asha.page;
  await page.getByTestId("new-chat").click();
  await page.getByTestId("new-chat-dialog").getByTestId("chat-row").filter({ hasText: "Ben Okafor" }).click();
  const composer = page.getByTestId("composer-input");
  await expect(composer).toBeEnabled({ timeout: 15_000 });

  // Previews are off until a person turns them on: a typed link asks no one and shows no card.
  await composer.fill(`Look: ${STORY}`);
  await page.waitForTimeout(1500);
  expect(network.linkPreviewCalls).toEqual([]);
  await expect(page.getByTestId("composer-link-preview")).toHaveCount(0);
  await composer.fill("");
  await page.goto(`${HOME}/settings/privacy`);
  const setting = page.getByTestId("link-previews-panel");
  await expect(setting.getByTestId("link-previews-state")).toHaveText("Off");
  await setting.getByTestId("link-previews-toggle").click();
  await expect(setting.getByTestId("link-previews-state")).toHaveText("On");
  await page.goto(HOME);
  // Nothing has been sent yet, so the chat is not in the list: open it the way it was opened.
  await page.getByTestId("new-chat").click();
  await page.getByTestId("new-chat-dialog").getByTestId("chat-row").filter({ hasText: "Ben Okafor" }).click();
  await expect(composer).toBeEnabled({ timeout: 15_000 });
  // The draft of the first try is not what is being tested.
  await composer.fill("");

  // Turned on: while the link is in the composer, this device asks the edge (not the site) and shows the card.
  await composer.fill(`Good news: ${STORY}. Write to port@example.com or ring +44 20 7946 0958`);
  const draft = page.getByTestId("composer-link-preview");
  await expect(draft).toBeVisible({ timeout: 15_000 });
  await expect(draft.getByTestId("link-preview-title")).toHaveText("Harbour reopens after the storm");
  expect(network.linkPreviewCalls).toEqual([`${ASHA.userId} page ${STORY}`, `${ASHA.userId} image ${PICTURE}`]);
  await page.getByTestId("composer-send").click();
  await expect(draft).toHaveCount(0);

  // Asha's bubble: the card, and three links in the text.
  const mine = page.getByTestId("bubble");
  await expect(mine.getByTestId("link-preview")).toBeVisible();
  const checkLinks = async (bubble: typeof mine) => {
    const links = bubble.getByTestId("message-link");
    await expect(links).toHaveCount(3);
    const web = links.nth(0);
    await expect(web).toHaveText(STORY);
    await expect(web).toHaveAttribute("href", STORY);
    // A new tab, and the site is not told where the press came from.
    await expect(web).toHaveAttribute("target", "_blank");
    await expect(web).toHaveAttribute("rel", /(^| )noopener( |$)/);
    await expect(web).toHaveAttribute("rel", /(^| )noreferrer( |$)/);
    await expect(web).toHaveAttribute("referrerpolicy", "no-referrer");
    await expect(links.nth(1)).toHaveAttribute("href", "mailto:port@example.com");
    await expect(links.nth(2)).toHaveAttribute("href", "tel:+442079460958");
  };
  await checkLinks(mine);

  // Ben: the same card, drawn from the message. His device asks nobody about it.
  await expect(ben.page.getByTestId("chat-row").filter({ hasText: "Asha Rao" })).toBeVisible({ timeout: 20_000 });
  await ben.page.getByTestId("chat-row").filter({ hasText: "Asha Rao" }).click();
  const theirs = ben.page.getByTestId("bubble");
  const card = theirs.getByTestId("link-preview");
  await expect(card).toBeVisible({ timeout: 20_000 });
  await expect(card.getByTestId("link-preview-title")).toHaveText("Harbour reopens after the storm");
  await expect(card.getByTestId("link-preview-description")).toHaveText("Ferries return on Monday, the port authority says.");
  await expect(card.getByTestId("link-preview-site")).toContainText("The Harbour Times");
  await expect(card.getByTestId("link-preview-site")).toContainText("news.example.com");
  await expect(card).toHaveAttribute("href", STORY);
  await expect(card).toHaveAttribute("target", "_blank");
  await expect(card).toHaveAttribute("referrerpolicy", "no-referrer");
  const picture = card.getByTestId("link-preview-image");
  await expect(picture).toHaveAttribute("src", /^data:image\/(webp|jpeg);base64,/);
  expect(Buffer.from((await picture.getAttribute("src"))!.split(",")[1]!, "base64").length).toBeLessThanOrEqual(16 * 1024);
  await expect.poll(() => picture.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  await checkLinks(theirs);
  // Nothing Ben's page requested went to the site, its picture host, or the preview route.
  expect(ben.requests.filter((url) => /example\.com|link-preview/.test(url))).toEqual([]);
  expect(network.linkPreviewCalls.filter((call) => call.startsWith(BEN.userId))).toEqual([]);
  // And Asha's page asked only the edge: never the site itself.
  expect(asha.requests.filter((url) => /example\.com/.test(url) && !/workers\.dev/.test(url))).toEqual([]);
  expect(network.blocked.filter((url) => /example\.com/.test(url))).toEqual([]);

  // A preview can be left off a message: the link still works.
  await composer.fill(`Again ${STORY}`);
  await expect(draft).toBeVisible({ timeout: 15_000 });
  expect(network.linkPreviewCalls).toHaveLength(2); // made once; typing it again does not ask again
  await page.getByTestId("composer-link-preview-dismiss").click();
  await expect(draft).toHaveCount(0);
  await page.getByTestId("composer-send").click();
  await expect(page.getByTestId("bubble")).toHaveCount(2);
  await expect(page.getByTestId("bubble").nth(1).getByTestId("link-preview")).toHaveCount(0);
  await expect(page.getByTestId("bubble").nth(1).getByTestId("message-link")).toHaveAttribute("href", STORY);

  // A page with nothing to show: no card, and the message goes as text.
  await composer.fill("See https://example.org/nothing-here");
  await expect.poll(() => network.linkPreviewCalls.length, { timeout: 15_000 }).toBe(3);
  await page.waitForTimeout(500);
  await expect(draft).toHaveCount(0);
  await page.getByTestId("composer-send").click();
  await expect(page.getByTestId("bubble")).toHaveCount(3);

  // Settings: turn previews off. This device stops asking; links still work.
  await page.goto(`${HOME}/settings/privacy`);
  const panel = page.getByTestId("link-previews-panel");
  await expect(panel.getByTestId("link-previews-state")).toHaveText("On");
  await panel.getByTestId("link-previews-toggle").click();
  await expect(panel.getByTestId("link-previews-state")).toHaveText("Off");
  await page.goto(HOME);
  await page.getByTestId("chat-row").filter({ hasText: "Ben Okafor" }).click();
  await expect(composer).toBeEnabled({ timeout: 15_000 });
  const before = network.linkPreviewCalls.length;
  await composer.fill("And https://another.example.net/page too");
  await page.waitForTimeout(1500);
  expect(network.linkPreviewCalls.length).toBe(before);
  await expect(draft).toHaveCount(0);
  await page.getByTestId("composer-send").click();
  const last = page.getByTestId("bubble").last();
  await expect(last.getByTestId("message-link")).toHaveAttribute("href", "https://another.example.net/page");
  await expect(last.getByTestId("link-preview")).toHaveCount(0);
  // The cards already in the chat are still there: they came inside their messages.
  await expect(page.getByTestId("bubble").first().getByTestId("link-preview")).toBeVisible();

  expect(asha.problems).toEqual([]);
  expect(ben.problems).toEqual([]);
  expect(network.unhandled).toEqual([]);
  await asha.context.close();
  await ben.context.close();
});
