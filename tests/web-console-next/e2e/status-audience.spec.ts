// up-groups GR-5 in real browsers: Status privacy offers three audiences and
// remembers the choice; an update posted to "only Ben" shows for Ben and not
// for Chiara. Asha's browser starts with a message database made before the
// settings store existed, which the app has to open and add to.
import { expect, test, type Page } from "@playwright/test";
import { ASHA, BEN, CHAT_ORG, CHIARA, FakeUpNetwork } from "./fake-up-routes";
import { DESKTOP, HOME, enter, member } from "./actions-helpers";

/** A message database as the app made it before GR-5 (version 3: no `settings` store), empty. */
async function seedOlderDatabase(page: Page, name: string): Promise<void> {
  await page.addInitScript((databaseName) => {
    if (window.localStorage.getItem("test.seeded")) return;
    window.localStorage.setItem("test.seeded", "1");
    const open = indexedDB.open(databaseName, 3);
    open.onupgradeneeded = () => {
      const db = open.result;
      db.createObjectStore("keys");
      for (const store of ["conversations", "contacts", "messages", "outbox", "status", "mesh"]) {
        const created = db.createObjectStore(store, { keyPath: "key" });
        if (store === "messages") created.createIndex("byConversation", ["conversationId", "sort"]);
      }
      db.createObjectStore("envelopes", { keyPath: "id" });
    };
    open.onsuccess = () => {
      // Something the older app had stored: an envelope it had already processed.
      const db = open.result;
      const write = db.transaction("envelopes", "readwrite");
      write.objectStore("envelopes").put({ id: "env_from_version_3", at: Date.now() });
      write.oncomplete = () => db.close();
    };
  }, name);
}

async function postText(page: Page, text: string): Promise<void> {
  await page.getByTestId("status-new-text").click();
  await page.getByTestId("status-text-input").fill(text);
  await page.getByTestId("status-send").click();
  await expect(page.getByTestId("status-composer")).toHaveCount(0, { timeout: 15_000 });
}

const authorRow = (page: Page, name: string) => page.getByTestId("status-author").filter({ hasText: name });

test("GR-5: choose who sees a Status; the choice is remembered; someone left out is shown nothing", async ({ browser }) => {
  test.setTimeout(240_000);
  const network = new FakeUpNetwork();
  const asha = await member(browser, network, ASHA, DESKTOP);
  const ben = await member(browser, network, BEN, DESKTOP);
  const chiara = await member(browser, network, CHIARA, DESKTOP);
  await seedOlderDatabase(asha.page, `up-messages.${CHAT_ORG.id}.${ASHA.userId}`);
  for (const m of [asha, ben, chiara]) await enter(m.page);

  // The app opened the older database, kept what was in it, and added the store it needs.
  const stores = await asha.page.evaluate(
    (name) =>
      new Promise<{ version: number; stores: string[]; kept: unknown }>((resolve, reject) => {
        const open = indexedDB.open(name);
        open.onsuccess = () => {
          const db = open.result;
          const read = db.transaction("envelopes", "readonly").objectStore("envelopes").get("env_from_version_3");
          read.onsuccess = () => {
            const result = { version: db.version, stores: Array.from(db.objectStoreNames), kept: read.result };
            db.close();
            resolve(result);
          };
          read.onerror = () => reject(read.error);
        };
        open.onerror = () => reject(open.error);
      }),
    `up-messages.${CHAT_ORG.id}.${ASHA.userId}`,
  );
  expect(stores.version).toBeGreaterThanOrEqual(4);
  expect(stores.stores).toContain("settings");
  // What the version 3 database held is still there.
  expect(stores.kept).toMatchObject({ id: "env_from_version_3" });

  // -- The three audiences, and the choice remembered ------------------------------
  await asha.page.goto(`${HOME}/status`);
  await expect(asha.page.getByTestId("status-privacy-summary")).toHaveText("Everyone in the workspace");
  await asha.page.getByTestId("status-privacy").click();
  const dialog = asha.page.getByTestId("status-privacy-dialog");
  await expect(dialog.getByTestId("status-audience-everyone")).toHaveAttribute("aria-checked", "true");
  await expect(dialog.getByTestId("status-audience-except")).toBeVisible();
  await dialog.getByTestId("status-audience-only").click();
  // "Only" with nobody is a Status no one can see: it cannot be saved.
  await expect(dialog.getByTestId("status-privacy-save")).toBeDisabled();
  await dialog.locator(`[data-testid="status-audience-person"][data-user-id="${BEN.userId}"]`).click();
  await expect(dialog.getByTestId("status-audience-count")).toHaveText("1 person will see your status");
  await dialog.getByTestId("status-privacy-save").click();
  await expect(dialog).toBeHidden();
  await expect(asha.page.getByTestId("status-privacy-summary")).toHaveText("Only 1 person");

  await asha.page.reload();
  await expect(asha.page.getByTestId("status-privacy-summary")).toHaveText("Only 1 person", { timeout: 30_000 });
  await asha.page.getByTestId("status-privacy").click();
  await expect(dialog.getByTestId("status-audience-only")).toHaveAttribute("aria-checked", "true");
  await expect(dialog.locator(`[data-testid="status-audience-person"][data-user-id="${BEN.userId}"]`)).toHaveAttribute("aria-pressed", "true");
  await dialog.getByRole("button", { name: "Cancel" }).click();

  // -- Posted to Ben only ------------------------------------------------------------
  await postText(asha.page, "Just for Ben");
  expect(network.server.statusItems).toHaveLength(1);

  await ben.page.goto(`${HOME}/status`);
  await expect(authorRow(ben.page, "Asha Rao")).toBeVisible({ timeout: 30_000 });
  await authorRow(ben.page, "Asha Rao").click();
  await expect(ben.page.getByTestId("status-viewer").getByTestId("status-text")).toContainText("Just for Ben", { timeout: 15_000 });
  await ben.page.getByTestId("status-close").click();

  // Chiara's device got its envelope (the same as everyone's, to the server) and shows nothing:
  // no row, no ring, no "waiting".
  await expect.poll(() => [...network.server.mailboxes.values()].every((mailbox) => mailbox.length === 0), { timeout: 30_000 }).toBe(true);
  await chiara.page.goto(`${HOME}/status`);
  await expect(chiara.page.getByTestId("status-empty")).toBeVisible({ timeout: 30_000 });
  await expect(authorRow(chiara.page, "Asha Rao")).toHaveCount(0);
  await expect(chiara.page.getByTestId("tab-status-dot")).toHaveCount(0);

  // -- Everyone again: the next update reaches Chiara, the earlier one still does not ---
  await asha.page.getByTestId("status-privacy").click();
  await dialog.getByTestId("status-audience-everyone").click();
  await dialog.getByTestId("status-privacy-save").click();
  await expect(asha.page.getByTestId("status-privacy-summary")).toHaveText("Everyone in the workspace");
  await postText(asha.page, "For everyone");
  await expect(authorRow(chiara.page, "Asha Rao")).toBeVisible({ timeout: 30_000 });
  await expect(authorRow(chiara.page, "Asha Rao").getByTestId("status-ring")).toHaveAttribute("data-segments", "1");
  await authorRow(chiara.page, "Asha Rao").click();
  await expect(chiara.page.getByTestId("status-viewer").getByTestId("status-text")).toContainText("For everyone", { timeout: 15_000 });

  // The server holds ciphertext, and nothing that says who was chosen.
  for (const item of network.server.statusItems) expect(Buffer.from(item.ciphertext, "base64").toString("latin1")).not.toContain("Just for Ben");
  expect(network.unhandled).toEqual([]);
  for (const m of [asha, ben, chiara]) expect(m.problems).toEqual([]);
  for (const m of [asha, ben, chiara]) await m.context.close();
});
