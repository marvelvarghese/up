// UP7 in real browsers: profile photos, the about line and encrypted Status,
// between two members in their own browser contexts, over the in-process fake
// server (fake-up-server.ts) with the real messenger and real libsignal.
// Asha is on a 1280 px screen (the rail), Ben on a 390 px phone (the tab bar).
//
//   pnpm --filter @saas/web-console-next exec next build
//   pnpm --filter @saas/web-console-next-tests test:e2e
import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { ASHA, BEN, FakeUpNetwork } from "./fake-up-routes";
import type { FakePerson } from "./fake-up-server";
import { isCancelledModuleLoad, isCancelledByNavigation, isScreenshotNoise, screenshot } from "./engine-noise";

const here = path.dirname(fileURLToPath(import.meta.url));
const SHOTS = path.join(here, "..", "..", "..", "specs", "epics", "up-messenger", "design", "up7-status");
mkdirSync(SHOTS, { recursive: true });

const DESKTOP = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 844 };
const HOME = "/w/harbour-street";

function watch(page: Page): string[] {
  const problems: string[] = [];
  page.on("pageerror", (error) => {
    if (!isCancelledByNavigation(error.message)) problems.push(`pageerror: ${error.message}`);
  });
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    if (isScreenshotNoise(page, message.text()) || isCancelledModuleLoad(message.text())) return;
    const url = message.location().url;
    if (/\/v1\/invitations\/mine$/.test(url)) return;
    if (/\/conversations\/cnv_[0-9a-f]{32}\/messages$/.test(url) && message.text().includes("409")) return;
    problems.push(`console: ${message.text()} (${url})`);
  });
  return problems;
}

async function shot(page: Page, name: string): Promise<void> {
  await page.waitForTimeout(400);
  await screenshot(page, { path: path.join(SHOTS, `${name}.png`), animations: "disabled" });
}

async function member(browser: Browser, network: FakeUpNetwork, person: FakePerson, viewport: { width: number; height: number }) {
  const context = await browser.newContext({ viewport, colorScheme: "light" });
  await network.install(context, person);
  const page = await context.newPage();
  return { context, page, problems: watch(page) };
}

async function enter(page: Page): Promise<void> {
  await page.goto("/");
  await expect(page.getByTestId("first-run-notice")).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("first-run-continue").click();
  await expect(page.getByTestId("messenger-shell")).toBeVisible();
}

/** A picture to pick: a landscape PNG drawn in the page (no fixture file). */
async function picture(page: Page, hue: number): Promise<Buffer> {
  const base64 = await page.evaluate((h) => {
    const canvas = document.createElement("canvas");
    canvas.width = 1200;
    canvas.height = 800;
    const c = canvas.getContext("2d")!;
    const gradient = c.createLinearGradient(0, 0, 1200, 800);
    gradient.addColorStop(0, `hsl(${h} 70% 55%)`);
    gradient.addColorStop(1, `hsl(${(h + 60) % 360} 70% 35%)`);
    c.fillStyle = gradient;
    c.fillRect(0, 0, 1200, 800);
    for (let i = 0; i < 400; i++) {
      c.fillStyle = `hsla(${(h + i * 7) % 360} 80% ${30 + (i % 50)}% / 0.6)`;
      c.beginPath();
      c.arc((i * 97) % 1200, (i * 53) % 800, 10 + (i % 40), 0, Math.PI * 2);
      c.fill();
    }
    c.fillStyle = "#fff";
    c.beginPath();
    c.arc(600, 330, 150, 0, Math.PI * 2);
    c.fill();
    return canvas.toDataURL("image/png").split(",")[1]!;
  }, hue);
  return Buffer.from(base64, "base64");
}

async function setPhoto(page: Page, hue: number, screenshot?: string): Promise<void> {
  await page.getByTestId("photo-input").setInputFiles({ name: "me.png", mimeType: "image/png", buffer: await picture(page, hue) });
  await expect(page.getByTestId("photo-crop")).toBeVisible();
  const area = page.getByTestId("crop-area");
  await expect(area.locator("img")).toBeVisible();
  await page.getByTestId("crop-zoom").fill("1.4");
  const box = (await area.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 40, box.y + box.height / 2 + 10, { steps: 4 });
  await page.mouse.up();
  if (screenshot) await shot(page, screenshot);
  await page.getByTestId("crop-done").click();
  await expect(page.getByTestId("photo-crop")).toHaveCount(0);
}

test("photos and about reach others; Status posts encrypted, rings, views and 'Viewed by'; tab bar and rail", async ({ browser }) => {
  test.setTimeout(240_000);
  const network = new FakeUpNetwork();
  const asha = await member(browser, network, ASHA, DESKTOP);
  const ben = await member(browser, network, BEN, PHONE);
  await enter(asha.page);
  await enter(ben.page);

  // -- the rail and the tab bar ------------------------------------------------------
  await expect(asha.page.getByTestId("nav-rail")).toBeVisible();
  await expect(asha.page.getByTestId("tab-bar")).toBeHidden();
  await expect(ben.page.getByTestId("tab-bar")).toBeVisible();
  await expect(ben.page.getByTestId("nav-rail")).toBeHidden();
  await expect(ben.page.getByTestId("tab-chats")).toHaveAttribute("aria-current", "page");

  // -- Asha: a photo (cropped, under 64 KiB) and an about line ------------------------------
  await asha.page.goto(`${HOME}/settings/profile`);
  await setPhoto(asha.page, 210, "profile-photo-crop");
  await expect(asha.page.getByTestId("profile-photo").getByTestId("avatar")).toHaveAttribute("data-photo", "true");
  const stored = network.server.photos.get(ASHA.userId)!;
  expect(stored.bytes.length).toBeLessThanOrEqual(64 * 1024);
  expect(["image/webp", "image/jpeg"]).toContain(stored.contentType);
  await asha.page.getByTestId("profile-about").fill("Out on the harbour till six");
  await asha.page.getByTestId("profile-about-save").click();
  await expect.poll(() => network.server.about.get(ASHA.userId)).toBe("Out on the harbour till six");
  await asha.page.getByTestId("about-presets").getByRole("button", { name: "At work" }).click();
  await expect.poll(() => network.server.about.get(ASHA.userId)).toBe("At work");
  await asha.page.reload();
  await expect(asha.page.getByTestId("profile-photo").getByTestId("avatar")).toHaveAttribute("data-photo", "true", { timeout: 30_000 });
  await shot(asha.page, "profile-settings-desktop");

  // -- Ben (phone): a photo of his own, then sees Asha's in the list, the header and contact info ----------
  await ben.page.goto(`${HOME}/settings/profile`);
  await setPhoto(ben.page, 20);
  await ben.page.goto(HOME);
  await ben.page.getByTestId("new-chat-fab").click();
  const ashaRow = ben.page.getByTestId("new-chat-dialog").getByTestId("chat-row").filter({ hasText: "Asha Rao" });
  await expect(ashaRow.getByTestId("avatar")).toHaveAttribute("data-photo", "true");
  await ashaRow.click();
  await expect(ben.page.getByTestId("conversation-name")).toHaveText("Asha Rao");
  await expect(ben.page.getByTestId("conversation-header").getByTestId("avatar")).toHaveAttribute("data-photo", "true");
  await expect(ben.page.getByTestId("composer-input")).toBeEnabled({ timeout: 15_000 });
  await ben.page.getByTestId("composer-input").fill("Love the new photo!");
  await ben.page.getByTestId("composer-send").click();
  await ben.page.getByTestId("conversation-header").click();
  await expect(ben.page.getByTestId("contact-about")).toHaveText("At work");
  await expect(ben.page.getByTestId("contact-photo").getByTestId("avatar")).toHaveAttribute("data-photo", "true");
  await ben.page.getByTestId("contact-photo").click();
  await expect(ben.page.getByTestId("photo-viewer").locator("img")).toBeVisible();
  await shot(ben.page, "contact-photo-full-phone");
  await ben.page.getByTestId("photo-viewer").getByRole("button", { name: "Close" }).click();

  // A reload does not fetch an unchanged photo again.
  const fetchesBefore = network.photoFetches.filter((f) => f === `${BEN.userId}->${ASHA.userId}`).length;
  expect(fetchesBefore).toBe(1);
  await ben.page.goto(HOME);
  await ben.page.reload();
  await expect(ben.page.getByTestId("chat-row").filter({ hasText: "Asha Rao" }).getByTestId("avatar")).toHaveAttribute("data-photo", "true", {
    timeout: 30_000,
  });
  // Not in WebKit under Playwright: its contexts are ephemeral and lose Cache
  // API contents on navigation (Chromium keeps them), so the reload fetches
  // again. Safari with a real profile keeps them; that is not tested here.
  if (test.info().project.name !== "webkit" && test.info().project.name !== "mobile-safari") {
    expect(network.photoFetches.filter((f) => f === `${BEN.userId}->${ASHA.userId}`)).toHaveLength(1);
  }

  // Asha's chat list with photos, light and dark.
  await asha.page.goto(HOME);
  await expect(asha.page.getByTestId("chat-row").filter({ hasText: "Ben Okafor" }).getByTestId("avatar")).toHaveAttribute("data-photo", "true", {
    timeout: 15_000,
  });
  await expect(asha.page.getByTestId("chat-row").filter({ hasText: "Ben Okafor" }).getByTestId("chat-row-unread")).toHaveText("1");
  await asha.page.getByTestId("chat-row").filter({ hasText: "Ben Okafor" }).click();
  await expect(asha.page.getByTestId("bubble-text").filter({ hasText: "Love the new photo!" })).toBeVisible();
  await asha.page.getByTestId("composer-input").fill("Thanks! Taken this morning");
  await asha.page.getByTestId("composer-input").press("Enter");
  await shot(asha.page, "chat-list-photos-desktop-light");
  await asha.page.emulateMedia({ colorScheme: "dark" });
  await shot(asha.page, "chat-list-photos-desktop-dark");
  await asha.page.emulateMedia({ colorScheme: "light" });

  // -- Asha posts a text Status and a picture Status from the rail's Status pane -----------
  await asha.page.getByTestId("rail-status").click();
  await expect(asha.page).toHaveURL(new RegExp(`${HOME}/status$`));
  await expect(asha.page.getByTestId("my-status-hint")).toHaveText("Tap to add a status update");
  await asha.page.getByTestId("status-new-text").click();
  await asha.page.getByTestId("status-text-input").fill("Sailing at six. Who's in?");
  await asha.page.getByTestId("status-colours").getByRole("radio").nth(1).click();
  await asha.page.getByTestId("status-send").click();
  await expect(asha.page.getByTestId("status-composer")).toHaveCount(0, { timeout: 15_000 });
  await asha.page.getByTestId("status-image-input").setInputFiles({ name: "harbour.png", mimeType: "image/png", buffer: await picture(asha.page, 190) });
  await asha.page.getByTestId("status-caption-input").fill("The harbour this morning");
  await asha.page.getByTestId("status-send").click();
  await expect(asha.page.getByTestId("status-composer")).toHaveCount(0, { timeout: 15_000 });
  await expect(asha.page.getByTestId("my-status-hint")).toContainText("2 updates");

  // The server holds ciphertext only.
  expect(network.server.statusItems).toHaveLength(2);
  for (const item of network.server.statusItems) {
    const bytes = Buffer.from(item.ciphertext, "base64");
    expect(bytes.toString("latin1")).not.toContain("Sailing");
    expect(bytes.toString("latin1")).not.toContain("harbour");
    expect(bytes.length).toBeLessThanOrEqual(700 * 1024);
  }

  // -- Ben (phone) sees the dot, the ring, and views both ------------------------------
  await expect(ben.page.getByTestId("tab-status-dot")).toBeVisible({ timeout: 30_000 });
  await shot(ben.page, "tab-bar-phone");
  await ben.page.getByTestId("tab-status").click();
  await expect(ben.page).toHaveURL(new RegExp(`${HOME}/status$`));
  const author = ben.page.getByTestId("status-recent").getByTestId("status-author").filter({ hasText: "Asha Rao" });
  await expect(author.getByTestId("status-ring")).toHaveAttribute("data-segments", "2", { timeout: 30_000 });
  await expect(author.getByTestId("status-ring")).toHaveAttribute("data-unseen", "2");
  await expect(ben.page.getByTestId("chat-row")).toHaveCount(0);
  await shot(ben.page, "status-list-phone");
  await author.click();
  const viewer = ben.page.getByTestId("status-viewer");
  await expect(viewer.getByTestId("status-text")).toContainText("Sailing at six", { timeout: 15_000 });
  await ben.page.getByTestId("status-stage").dispatchEvent("pointerdown", { clientX: 200, clientY: 400 }); // hold: paused
  await shot(ben.page, "status-viewer-phone");
  await ben.page.getByTestId("status-stage").dispatchEvent("pointerup", { clientX: 200, clientY: 400 });
  // A tap on the right moves on.
  await ben.page.getByTestId("status-stage").click({ position: { x: 330, y: 300 } });
  await expect(viewer.getByTestId("status-caption")).toHaveText("The harbour this morning", { timeout: 15_000 });
  await expect(viewer.getByTestId("status-image").locator("img")).toBeVisible();
  await shot(ben.page, "status-viewer-image-phone");
  await viewer.getByTestId("status-close").click();
  await expect(ben.page.getByTestId("status-viewed").getByTestId("status-author").filter({ hasText: "Asha Rao" })).toBeVisible();
  await expect(ben.page.getByTestId("tab-status-dot")).toHaveCount(0);
  // Keys made no chat of their own: Ben's list has only the chat with a message.
  await ben.page.getByTestId("tab-chats").click();
  await expect(ben.page.getByTestId("chat-row")).toHaveCount(1);

  // -- Asha sees "Viewed by 1" ------------------------------------------------------------
  await asha.page.getByTestId("my-status").click();
  const mine = asha.page.getByTestId("status-viewer");
  await expect(mine.getByTestId("status-expiry")).toContainText(/Disappears in 2[34] h/);
  await expect(mine.getByTestId("status-viewers")).toContainText("Viewed by 1", { timeout: 15_000 });
  await mine.getByTestId("status-viewers").click();
  await expect(asha.page.getByTestId("status-viewers-sheet").getByTestId("status-viewer-row")).toHaveText(/Ben Okafor/);
  await shot(asha.page, "my-status-viewers-desktop");
  await asha.page.getByTestId("status-viewers-sheet").getByRole("button", { name: "Close" }).click();

  // Asha deletes the picture: the server forgets it.
  await mine.getByTestId("status-delete").click();
  await expect.poll(() => network.server.statusItems.length).toBe(1);
  await asha.page.keyboard.press("Escape");
  await expect(asha.page.getByTestId("my-status-hint")).toContainText("1 update");

  // A Status from 25 hours ago is gone: the server stops listing it, and the client drops it by its own time.
  network.server.now = () => new Date(Date.now() + 25 * 3_600_000);
  await ben.page.goto(`${HOME}/status`);
  await expect(ben.page.getByTestId("status-empty")).toBeVisible({ timeout: 30_000 });

  expect(network.blocked).toEqual([]);
  expect(network.unhandled).toEqual([]);
  expect(asha.problems).toEqual([]);
  expect(ben.problems).toEqual([]);
  await asha.context.close();
  await ben.context.close();
});
