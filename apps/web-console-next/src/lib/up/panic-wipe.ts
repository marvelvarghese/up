/**
 * Panic wipe (up-mesh MS-11): leave nothing on this phone that could be read.
 *
 * Every IndexedDB database of this origin (the crypto store with the
 * identity and sessions, the message history, the mesh's link key,
 * credential and pack), local and session storage (the sign-in token), and
 * every Cache Storage cache (decrypted photo thumbnails). What holds a
 * database open (the crypto worker, the message store, the mesh) is closed
 * first, through the hooks registered here, so every deletion completes.
 *
 * It does not reach the server: the account and the other devices are
 * untouched, and messages waiting in this device's Mailbox stay there (they
 * are ciphertext this phone can no longer read).
 */

type Hook = () => void | Promise<void>;
const hooks = new Set<Hook>();

/** Something that holds data open registers how to close it. Returns the unregister. */
export function onPanicWipe(hook: Hook): () => void {
  hooks.add(hook);
  return () => hooks.delete(hook);
}

export interface WipeTargets {
  indexedDB?: Pick<IDBFactory, "deleteDatabase"> & { databases?: () => Promise<Array<{ name?: string }>> };
  localStorage?: Pick<Storage, "clear">;
  sessionStorage?: Pick<Storage, "clear">;
  caches?: Pick<CacheStorage, "keys" | "delete">;
}

/** Names to delete when the browser cannot list its databases. */
export const KNOWN_DATABASES = ["up-crypto"];

function browserTargets(): WipeTargets {
  const g = globalThis as unknown as Record<string, unknown>;
  return {
    ...(g.indexedDB ? { indexedDB: g.indexedDB as IDBFactory } : {}),
    ...(g.localStorage ? { localStorage: g.localStorage as Storage } : {}),
    ...(g.sessionStorage ? { sessionStorage: g.sessionStorage as Storage } : {}),
    ...(g.caches ? { caches: g.caches as CacheStorage } : {}),
  };
}

function deleteDatabase(factory: NonNullable<WipeTargets["indexedDB"]>, name: string): Promise<void> {
  return new Promise((resolve) => {
    try {
      const request = factory.deleteDatabase(name);
      request.onsuccess = () => resolve();
      request.onerror = () => resolve();
      // Blocked: an open connection still has it; the deletion completes when it closes.
      request.onblocked = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function panicWipe(targets: WipeTargets = browserTargets()): Promise<{ databases: string[] }> {
  for (const hook of [...hooks]) {
    try {
      await hook();
    } catch {
      /* wipe anyway */
    }
  }
  const deleted: string[] = [];
  const idb = targets.indexedDB;
  if (idb) {
    let names: string[] = [];
    try {
      names = ((await idb.databases?.()) ?? []).map((d) => d.name).filter((n): n is string => Boolean(n));
    } catch {
      names = [];
    }
    if (names.length === 0) names = [...KNOWN_DATABASES];
    await Promise.all(names.map((n) => deleteDatabase(idb, n)));
    deleted.push(...names);
  }
  try {
    targets.localStorage?.clear();
  } catch {
    /* nothing to clear */
  }
  try {
    targets.sessionStorage?.clear();
  } catch {
    /* nothing to clear */
  }
  try {
    const keys = (await targets.caches?.keys()) ?? [];
    await Promise.all(keys.map((k) => targets.caches!.delete(k)));
  } catch {
    /* nothing to delete */
  }
  return { databases: deleted };
}
