// The UP1 exchange in a real browser, through everything the Node test cannot
// reach: the Web Worker, the module fetched with its integrity hash, the
// IndexedDB vault and its non-extractable key, and a reload.
import { expect, test, type Page } from "@playwright/test";

const SAFETY_NUMBER = /^(\d{5} ){11}\d{5}$/;

function watch(page: Page): string[] {
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(`pageerror: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() === "error") problems.push(`console: ${message.text()}`);
  });
  return problems;
}

async function rows(page: Page) {
  return page.getByTestId("exchange").evaluateAll((elements) =>
    elements.map((element) => ({
      kind: element.getAttribute("data-kind"),
      text: (element as HTMLElement).innerText.replace(/\s+/g, " "),
    })),
  );
}

test("PQXDH, 20 messages each way, and the keys survive a reload", async ({ page }) => {
  const problems = watch(page);

  await page.goto("/lab/crypto");
  await expect(page.getByTestId("origin")).toHaveText("new identities");
  const alice = await page.getByTestId("identity-alice").textContent();
  const bob = await page.getByTestId("identity-bob").textContent();
  expect(alice).toMatch(/^05[0-9a-f]{22}…$/);
  expect(alice).not.toEqual(bob);
  await expect(page.getByTestId("source-link")).toHaveAttribute("href", "https://github.com/marvelvarghese/up");

  // X3DH with a Kyber prekey: Alice takes Bob's bundle.
  await page.getByTestId("handshake").click();
  await expect(page.getByTestId("session-alice")).toHaveText("session ready");
  await expect(page.getByTestId("session-bob")).toHaveText("no session");

  // The first message carries the handshake; the reply is an ordinary message.
  await page.getByTestId("send-alice").click();
  await expect(page.getByTestId("exchange")).toHaveCount(1);
  await page.getByTestId("send-bob").click();
  await expect(page.getByTestId("exchange")).toHaveCount(2);
  await expect(page.getByTestId("session-bob")).toHaveText("session ready");

  // Twenty each way, interleaved.
  await page.getByTestId("run-twenty").click();
  await expect(page.getByTestId("exchange")).toHaveCount(42);

  const exchanged = await rows(page);
  expect(exchanged[0]?.kind).toBe("prekey");
  expect(exchanged[0]?.text).toContain("Hello Bob");
  expect(exchanged[1]?.text).toContain("Hello Alice");
  expect(exchanged.slice(1).every((row) => row.kind === "message")).toBe(true);
  for (let i = 1; i <= 20; i++) {
    expect(exchanged[2 * i]?.text).toContain(`Alice → Bob #${i}`);
    expect(exchanged[2 * i + 1]?.text).toContain(`Bob → Alice #${i}`);
  }

  // The safety number, computed in each worker, agrees.
  await expect(page.getByTestId("safety-match")).toHaveText("the same on both sides");
  const safety = await page.getByTestId("safety-alice").textContent();
  expect(safety).toMatch(SAFETY_NUMBER);
  await expect(page.getByTestId("safety-bob")).toHaveText(safety ?? "");

  // At rest: an AES-GCM key script cannot export, and a record that is not the plaintext state.
  const atRest = await page.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open("up-crypto");
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    const get = <T,>(store: string, key: string) =>
      new Promise<T>((resolve, reject) => {
        const request = database.transaction(store).objectStore(store).get(key);
        request.onsuccess = () => resolve(request.result as T);
        request.onerror = () => reject(request.error);
      });
    const key = await get<CryptoKey>("wrapping-keys", "lab-alice");
    const record = await get<{ iv: Uint8Array; ciphertext: ArrayBuffer }>("states", "lab-alice");
    const exported = await crypto.subtle.exportKey("raw", key).then(
      () => "exported",
      (error: Error) => error.name,
    );
    database.close();
    const text = new TextDecoder("latin1").decode(record.ciphertext);
    return {
      algorithm: key.algorithm.name,
      extractable: key.extractable,
      exported,
      iv: record.iv.length,
      namesTheOwner: text.includes("alice"),
    };
  });
  expect(atRest).toEqual({
    algorithm: "AES-GCM",
    extractable: false,
    exported: "InvalidAccessError",
    iv: 12,
    namesTheOwner: false,
  });

  // Reload: the same identities, the sessions still there, no new handshake.
  await page.reload();
  await expect(page.getByTestId("origin")).toHaveText("restored from IndexedDB");
  await expect(page.getByTestId("identity-alice")).toHaveText(alice ?? "");
  await expect(page.getByTestId("identity-bob")).toHaveText(bob ?? "");
  await expect(page.getByTestId("session-alice")).toHaveText("session ready");
  await expect(page.getByTestId("session-bob")).toHaveText("session ready");
  await expect(page.getByTestId("safety-alice")).toHaveText(safety ?? "");

  await page.getByTestId("send-bob").click();
  await expect(page.getByTestId("exchange")).toHaveCount(1);
  await page.getByTestId("send-alice").click();
  await expect(page.getByTestId("exchange")).toHaveCount(2);
  const after = await rows(page);
  expect(after.map((row) => row.kind)).toEqual(["message", "message"]);
  expect(after[0]?.text).toContain("Hello Alice");
  expect(after[1]?.text).toContain("Hello Bob");

  // Forgetting both really forgets: new identity keys.
  await page.getByTestId("reset").click();
  await expect(page.getByTestId("origin")).toHaveText("new identities");
  await expect(page.getByTestId("identity-alice")).not.toHaveText(alice ?? "");
  await expect(page.getByTestId("session-alice")).toHaveText("no session");

  expect(problems).toEqual([]);
});

test("a second tab cannot open the same stores", async ({ context, page }) => {
  await page.goto("/lab/crypto");
  await expect(page.getByTestId("origin")).toBeVisible();

  const second = await context.newPage();
  await second.goto("/lab/crypto");
  await expect(second.getByTestId("error")).toContainText("store_locked", { timeout: 15_000 });

  // Once the first tab lets go, the second can take over.
  await page.close();
  await second.reload();
  await expect(second.getByTestId("origin")).toHaveText("restored from IndexedDB");
});

test("a module that is not the one the page was built with does not load", async ({ page }) => {
  await page.route("**/*.wasm", async (route) => {
    const response = await route.fetch();
    const body = Buffer.from(await response.body());
    body[body.length - 1] = body[body.length - 1]! ^ 0x01;
    await route.fulfill({ response, body });
  });
  await page.goto("/lab/crypto");
  // The fetch itself is refused (the integrity check), before WebAssembly
  // ever sees the bytes: a corrupt module would be a CompileError instead.
  await expect(page.getByTestId("error")).toHaveText("worker_failed: Failed to fetch", { timeout: 15_000 });
  await expect(page.getByTestId("status")).toHaveText("The crypto stores did not open.");
  await expect(page.getByTestId("origin")).toHaveCount(0);
});
