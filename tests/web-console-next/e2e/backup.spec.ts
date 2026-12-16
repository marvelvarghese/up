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

/** The relay for BK-4, shared by two browser contexts (two devices of one person). */
function transferRelay() {
  const slots = new Map<string, Uint8Array | null>();
  const seen: { stored: Uint8Array[] } = { stored: [] };
  const install = (context: import("@playwright/test").BrowserContext) =>
    context.route(/\/v1\/organizations\/[^/]+\/backup-transfers(\/[^/?]+)?(\?.*)?$/, async (route) => {
      const request = route.request();
      const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "GET,POST,PUT,DELETE,OPTIONS" };
      if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
      const json = (status: number, payload: unknown) =>
        route.fulfill({ status, headers: { ...cors, "content-type": "application/json" }, body: JSON.stringify(payload) });
      const id = new URL(request.url()).pathname.split("/").pop()!;
      if (request.method() === "POST") {
        const slot = `btr_${"ab".repeat(16)}`;
        slots.set(slot, null);
        return json(201, { data: { id: slot, expiresAt: new Date(Date.now() + 900_000).toISOString() }, meta: { requestId: "req_e2e" } });
      }
      if (!slots.has(id)) return json(404, { error: { code: "not_found", message: "gone", details: {} } });
      if (request.method() === "PUT") {
        const bytes = new Uint8Array(request.postDataBuffer()!);
        slots.set(id, bytes);
        seen.stored.push(bytes);
        return json(200, { data: { sent: true, size: bytes.byteLength }, meta: { requestId: "req_e2e" } });
      }
      if (request.method() === "DELETE") {
        slots.delete(id);
        return json(200, { data: { deleted: true }, meta: { requestId: "req_e2e" } });
      }
      const bytes = slots.get(id);
      if (!bytes) return json(409, { error: { code: "transfer_waiting", message: "waiting", details: {} } });
      slots.delete(id);
      return route.fulfill({ status: 200, headers: { ...cors, "content-type": "application/octet-stream" }, body: Buffer.from(bytes) });
    });
  return { install, seen };
}

test("BK-4: the new device shows a code, the old one sends to it, and the chats arrive encrypted", async ({ browser }) => {
  const relay = transferRelay();
  const open = async () => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const api = new MockApi({ directory: true });
    await api.install(context);
    await api.signIn(context);
    await relay.install(context);
    const page = await context.newPage();
    await page.goto("/");
    await expect(page.getByTestId("first-run-notice")).toBeVisible({ timeout: 30_000 });
    await page.getByTestId("first-run-continue").click();
    await page.goto(`${HOME}/settings/backup`);
    await expect(page.getByTestId("backup-panel")).toBeVisible({ timeout: 30_000 });
    return { context, page };
  };
  const fresh = await open();
  const old = await open();

  await fresh.page.getByTestId("receive-start").click();
  await expect(fresh.page.getByTestId("receive-qr")).toBeVisible();
  await fresh.page.getByText("Can't scan? Copy the code instead").click();
  const code = (await fresh.page.getByTestId("receive-code").textContent())!.trim();
  expect(code).toMatch(/^UPMOVE:btr_[0-9a-f]{32}:[A-Za-z0-9_-]{43}$/);

  await old.page.getByTestId("send-code").fill("not a code");
  await old.page.getByTestId("send-start").click();
  await expect(old.page.getByTestId("send-problem")).toContainText("isn't a code");

  await old.page.getByTestId("send-code").fill(code);
  await old.page.getByTestId("send-start").click();
  await expect(old.page.getByTestId("send-done")).toContainText("Sent");
  await expect(fresh.page.getByTestId("receive-done")).toContainText("Moved", { timeout: 15_000 });

  // The relay only ever held ciphertext: an Up backup sealed with a raw key, the key nowhere in it.
  const [stored] = relay.seen.stored;
  expect(Buffer.from(stored!.subarray(0, 4)).toString("latin1")).toBe("UPBK");
  expect(Buffer.from(stored!).toString("latin1")).not.toContain(code.split(":")[2]);

  await fresh.context.close();
  await old.context.close();
});
