/**
 * Attachments kept on this device (up-media MD-6): the CIPHERTEXT of what was
 * downloaded, and of what this member sent, so a photo is fetched once and
 * not on every visit, Settings can say what Up stores and clear it, and a
 * restored backup (MD-7) can show its photos with no server.
 *
 * Only ciphertext rests here; the key that opens each one is in its message,
 * in the sealed message store. The same IndexedDB database as the pending
 * uploads (`up-media.<org>.<user>`), deleted with the message history.
 *
 * Bounded: when what is kept passes `capBytes`, the least recently used go
 * first. Clearing never loses anything for good while the server still has
 * the attachment: it is downloaded again when next opened.
 */

import { KEPT_STORE, openMediaDatabase } from "./pending-uploads";

export interface KeptRecord {
  /** The server's attachment id (`att_…`). */
  id: string;
  ciphertext: Uint8Array;
  size: number;
  storedAt: number;
  /** Last read: what the bound evicts by. */
  usedAt: number;
}

export type KeptEntry = Omit<KeptRecord, "ciphertext">;

export interface KeptMedia {
  put(id: string, ciphertext: Uint8Array): Promise<void>;
  /** The ciphertext, or undefined; a hit counts as a use. */
  get(id: string): Promise<Uint8Array | undefined>;
  has(id: string): Promise<boolean>;
  delete(ids: readonly string[]): Promise<void>;
  /** What is kept, without the bytes. */
  list(): Promise<KeptEntry[]>;
  clear(): Promise<void>;
}

/** The most this device keeps before the least recently used are dropped. */
export const KEPT_CAP_BYTES = 512 * 1024 * 1024;

/**
 * Which entries to drop so the rest fit in `capBytes`: least recently used
 * first, never `keep` (the one just stored). Pure.
 */
export function evictions(entries: readonly KeptEntry[], capBytes: number, keep?: string): string[] {
  let total = entries.reduce((sum, entry) => sum + entry.size, 0);
  if (total <= capBytes) return [];
  const out: string[] = [];
  for (const entry of [...entries].sort((a, b) => a.usedAt - b.usedAt || a.storedAt - b.storedAt)) {
    if (total <= capBytes) break;
    if (entry.id === keep) continue;
    out.push(entry.id);
    total -= entry.size;
  }
  return out;
}

/** In memory: the unit tests, and a browser without IndexedDB. */
export function memoryKeptMedia(options: { capBytes?: number; now?: () => number } = {}): KeptMedia {
  const map = new Map<string, KeptRecord>();
  const now = options.now ?? Date.now;
  const cap = options.capBytes ?? KEPT_CAP_BYTES;
  const entries = () => [...map.values()].map(({ ciphertext: _ciphertext, ...rest }) => rest);
  return {
    put: async (id, ciphertext) => {
      const at = now();
      map.set(id, { id, ciphertext: new Uint8Array(ciphertext), size: ciphertext.byteLength, storedAt: at, usedAt: at });
      for (const gone of evictions(entries(), cap, id)) map.delete(gone);
    },
    get: async (id) => {
      const found = map.get(id);
      if (found) found.usedAt = now();
      return found?.ciphertext;
    },
    has: async (id) => map.has(id),
    delete: async (ids) => {
      for (const id of ids) map.delete(id);
    },
    list: async () => entries(),
    clear: async () => map.clear(),
  };
}

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("IndexedDB request failed"));
  });
}

function committed(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error("IndexedDB transaction failed"));
    transaction.onabort = () => reject(transaction.error ?? new Error("IndexedDB transaction aborted"));
  });
}

/** Read every record's fields but its bytes, with a cursor, so a listing does not load the media itself. */
async function listEntries(database: IDBDatabase): Promise<KeptEntry[]> {
  return new Promise((resolve, reject) => {
    const out: KeptEntry[] = [];
    const cursor = database.transaction(KEPT_STORE, "readonly").objectStore(KEPT_STORE).openCursor();
    cursor.onsuccess = () => {
      const current = cursor.result;
      if (!current) return resolve(out);
      const { id, size, storedAt, usedAt } = current.value as KeptRecord;
      out.push({ id, size, storedAt, usedAt });
      current.continue();
    };
    cursor.onerror = () => reject(cursor.error ?? new Error("IndexedDB cursor failed"));
  });
}

/** The browser's store, over the media database `name` (see `pendingUploadsDatabaseName`). */
export function indexedDbKeptMedia(name: string, options: { capBytes?: number } = {}): KeptMedia {
  if (typeof indexedDB === "undefined") return memoryKeptMedia(options);
  const cap = options.capBytes ?? KEPT_CAP_BYTES;
  const store = async (mode: IDBTransactionMode) => {
    const transaction = (await openMediaDatabase(name)).transaction(KEPT_STORE, mode);
    return { transaction, objects: transaction.objectStore(KEPT_STORE) };
  };
  const remove = async (ids: readonly string[]) => {
    if (ids.length === 0) return;
    const { transaction, objects } = await store("readwrite");
    for (const id of ids) objects.delete(id);
    await committed(transaction);
  };
  return {
    put: async (id, ciphertext) => {
      const at = Date.now();
      const { transaction, objects } = await store("readwrite");
      objects.put({ id, ciphertext, size: ciphertext.byteLength, storedAt: at, usedAt: at } satisfies KeptRecord);
      await committed(transaction);
      await remove(evictions(await listEntries(await openMediaDatabase(name)), cap, id));
    },
    get: async (id) => {
      const { transaction, objects } = await store("readwrite");
      const found = (await request(objects.get(id))) as KeptRecord | undefined;
      if (found) objects.put({ ...found, usedAt: Date.now() });
      await committed(transaction);
      return found?.ciphertext;
    },
    has: async (id) => {
      const { objects } = await store("readonly");
      return (await request(objects.getKey(id))) !== undefined;
    },
    delete: remove,
    list: async () => listEntries(await openMediaDatabase(name)),
    clear: async () => {
      const { transaction, objects } = await store("readwrite");
      objects.clear();
      await committed(transaction);
    },
  };
}

/**
 * The kept ciphertext of an attachment, only if it is that attachment's: its
 * SHA-256 is the digest the message carries. Anything else under the id (a
 * damaged record, or bytes of another object that once had the id) is
 * dropped, and the caller fetches from the server as if nothing were kept.
 */
export async function verifiedKept(kept: Pick<KeptMedia, "get" | "delete">, id: string, digest: string): Promise<Uint8Array | undefined> {
  const here = await kept.get(id).catch(() => undefined);
  if (!here) return undefined;
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", here as BufferSource));
  let binary = "";
  for (const byte of hash) binary += String.fromCharCode(byte);
  if (btoa(binary) === digest) return here;
  await kept.delete([id]).catch(() => undefined);
  return undefined;
}
