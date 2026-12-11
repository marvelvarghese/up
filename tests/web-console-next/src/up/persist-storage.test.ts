import { requestPersistentStorage } from "../../../../packages/crypto/src/index";

// HD-2: Firefox asks the person before it grants persistent storage, and
// navigator.storage.persist() settles only when they answer. Opening the keys
// waited on it, so a Firefox user who ignored the prompt (and every headless
// Firefox) sat on "Opening your keys…" for ever.

function withStorage(storage: Partial<StorageManager> | undefined, run: () => Promise<void>) {
  const had = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", { value: { storage }, configurable: true });
  return run().finally(() => {
    if (had) Object.defineProperty(globalThis, "navigator", had);
    else delete (globalThis as { navigator?: unknown }).navigator;
  });
}

describe("requestPersistentStorage", () => {
  it("does not wait for a prompt nobody answers", () =>
    withStorage(
      { persisted: async () => false, persist: () => new Promise<boolean>(() => {}) },
      async () => {
        const started = Date.now();
        await expect(requestPersistentStorage(50)).resolves.toBe(false);
        expect(Date.now() - started).toBeLessThan(1000);
      },
    ));

  it("takes a granted answer", () =>
    withStorage({ persisted: async () => false, persist: async () => true }, async () => {
      await expect(requestPersistentStorage(1000)).resolves.toBe(true);
    }));

  it("says yes at once when storage is already persistent, without asking", () => {
    const persist = () => Promise.reject(new Error("should not ask"));
    return withStorage({ persisted: async () => true, persist }, async () => {
      await expect(requestPersistentStorage(1000)).resolves.toBe(true);
    });
  });

  it("is false where the browser has no storage manager, or refuses", async () => {
    await withStorage(undefined, async () => expect(await requestPersistentStorage()).toBe(false));
    await withStorage({ persisted: async () => false, persist: () => Promise.reject(new Error("no")) }, async () =>
      expect(await requestPersistentStorage(1000)).toBe(false),
    );
  });
});
