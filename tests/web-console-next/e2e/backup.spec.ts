// up-backup BK-2: Settings → Chat backup makes an encrypted .upbackup file of
// this device's chats and hands it over (a download in a desktop browser).
import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { MockApi } from "./mock-api";

const HOME = "/w/harbour-street";

test.use({ viewport: { width: 1280, height: 800 } });

test("a backup is made with a suggested passphrase and downloaded as an Up backup file", async ({ context, page }) => {
  const api = new MockApi({ directory: true });
  await api.install(context);
  await api.signIn(context);
  await page.goto("/");
  await expect(page.getByTestId("first-run-notice")).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("first-run-continue").click();
  await page.goto(`${HOME}/settings/backup`);
  await expect(page.getByTestId("backup-panel")).toBeVisible({ timeout: 30_000 });

  // Mismatched passphrases keep the button off.
  await page.getByTestId("backup-passphrase").fill("one passphrase");
  await page.getByTestId("backup-again").fill("another one");
  await expect(page.getByTestId("backup-start")).toBeDisabled();

  await page.getByTestId("backup-suggest").click();
  await expect(page.getByTestId("backup-start")).toBeEnabled();
  const download = page.waitForEvent("download");
  await page.getByTestId("backup-start").click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^Up-backup-\d{4}-\d{2}-\d{2}\.upbackup$/);
  const bytes = readFileSync((await file.path())!);
  expect(bytes.subarray(0, 4).toString("latin1")).toBe("UPBK");
  await expect(page.getByTestId("backup-done")).toContainText("downloaded");
});

test("a backup restores with its passphrase, adding nothing that's already here; a wrong passphrase is refused (BK-3)", async ({ context, page }) => {
  const api = new MockApi({ directory: true });
  await api.install(context);
  await api.signIn(context);
  await page.goto("/");
  await expect(page.getByTestId("first-run-notice")).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("first-run-continue").click();
  await page.goto(`${HOME}/settings/backup`);
  await expect(page.getByTestId("backup-panel")).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("backup-passphrase").fill("restore me please");
  await page.getByTestId("backup-again").fill("restore me please");
  const download = page.waitForEvent("download");
  await page.getByTestId("backup-start").click();
  const path = await (await download).path();

  await page.getByTestId("restore-file").setInputFiles(path!);
  await page.getByTestId("restore-passphrase").fill("not the passphrase");
  await page.getByTestId("restore-start").click();
  await expect(page.getByTestId("restore-problem")).toHaveText("That passphrase doesn't open this backup.");

  await page.getByTestId("restore-passphrase").fill("restore me please");
  await page.getByTestId("restore-start").click();
  await expect(page.getByTestId("restore-done")).toContainText("Restored 0 messages in 0 new chats");
});
