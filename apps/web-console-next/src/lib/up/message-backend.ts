/**
 * Where message history rests: IndexedDB, one database per member per
 * workspace, written ONE RECORD AT A TIME (unlike the crypto state, which is
 * one sealed blob rewritten whole). The backend stores sealed records; the
 * sealing (AES-GCM) is message-store.ts's job, so the same rules run over the
 * browser's IndexedDB and, in the unit tests, over memory.
 *
 * Object stores:
 *   keys           the non-extractable AES-GCM key (a CryptoKey, by structured clone)
 *   conversations  one sealed record per conversation
 *   contacts       one sealed record per person: the identity key seen, "verified"
 *   messages       one sealed record per message; index `byConversation` on [conversationId, sort]
 *   outbox         one sealed record per message or receipt not yet accepted by the server
 *   status         one sealed record per Status item this device holds a key for (UP7)
 *   envelopes      ids of envelopes already processed (`env_…`), to drop redeliveries
 *   mesh           one sealed record: this device's mesh link key, credential and offline pack (up-mesh)
 *   settings       one sealed record per thing the member chose on this device: who sees their Status (up-groups GR-5)
 *
 * What is NOT sealed, because an index needs it: a message's conversation id
 * and its sort key (a server or local timestamp plus the message id), the
 * record keys (random message ids, `cnv_…`, `usr_…`, `env_…`), and an
 * outbox record's creation time. The server knows all of those anyway.
 */

export type SealedStore = "conversations" | "contacts" | "messages" | "outbox" | "status" | "mesh" | "settings";

export interface SealedRecord {
  key: string;
  /** messages only: the conversation, in clear for the index. */
  conversationId?: string;
  /** messages: ISO time + "|" + id; outbox: ISO creation time. In clear for ordering. */
  sort?: string;
  iv: Uint8Array;
  ciphertext: ArrayBuffer;
}

export interface WriteBatch {
  put?: { store: SealedStore; record: SealedRecord }[];
  delete?: { store: SealedStore; key: string }[];
  /** Envelope ids to remember as processed, with the time (epoch ms). */
  envelopes?: { id: string; at: number }[];
}

export interface MessageBackend {
  getKey(): Promise<CryptoKey | undefined>;
  putKey(key: CryptoKey): Promise<void>;
  get(store: SealedStore, key: string): Promise<SealedRecord | undefined>;
  has(store: SealedStore, key: string): Promise<boolean>;
  getAll(store: SealedStore): Promise<SealedRecord[]>;
  /** A conversation's messages with `sort` < `before` (all when null), newest first, at most `limit`. */
  page(conversationId: string, before: string | null, limit: number): Promise<SealedRecord[]>;
  /** A conversation's messages with `sort` > `after`, oldest first, at most `limit` (up-flow FL-4). */
  pageAfter(conversationId: string, after: string, limit: number): Promise<SealedRecord[]>;
  /** Everything in one transaction, committed durably, or nothing. */
  write(batch: WriteBatch): Promise<void>;
  hasEnvelope(id: string): Promise<boolean>;
  /** Forget processed envelope ids older than `before` (epoch ms). */
  pruneEnvelopes(before: number): Promise<void>;
  close(): void;
  destroy(): Promise<void>;
}

// ---------------------------------------------------------------------------
// IndexedDB
// ---------------------------------------------------------------------------

/**
 * 2: the `status` store (UP7). 3: the `mesh` store (up-mesh MS-6). 4: the
 * `settings` store (up-groups GR-5). An upgrade only adds stores, so a
 * database of any earlier version opens with its records as they were.
 * WHOEVER ADDS A STORE RAISES THIS, even if another change raised it too: a
 * database already at a version is never upgraded to the same one.
 */
export const VERSION = 4;
export const STORES = ["conversations", "contacts", "messages", "outbox", "status", "mesh", "settings"] as const;

function req<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
  });
}

function done(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error("IndexedDB transaction failed"));
    transaction.onabort = () => reject(transaction.error ?? new Error("IndexedDB transaction aborted"));
  });
}

/** The database name for one member in one workspace. */
export function messageDatabaseName(orgId: string, userId: string): string {
  return `up-messages.${orgId}.${userId}`;
}

export async function openIndexedDbBackend(name: string): Promise<MessageBackend> {
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open(name, VERSION);
    open.onupgradeneeded = () => {
      const db = open.result;
      if (!db.objectStoreNames.contains("keys")) db.createObjectStore("keys");
      for (const store of STORES) {
        if (db.objectStoreNames.contains(store)) continue;
        const created = db.createObjectStore(store, { keyPath: "key" });
        if (store === "messages") created.createIndex("byConversation", ["conversationId", "sort"]);
      }
      if (!db.objectStoreNames.contains("envelopes")) db.createObjectStore("envelopes", { keyPath: "id" });
    };
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error ?? new Error("IndexedDB would not open"));
    open.onblocked = () => reject(new Error("IndexedDB is blocked by another connection"));
  });

  const read = (store: string) => database.transaction(store, "readonly").objectStore(store);

  return {
    getKey: async () => (await req(read("keys").get("messages"))) as CryptoKey | undefined,
    putKey: async (key) => {
      const transaction = database.transaction("keys", "readwrite", { durability: "strict" });
      transaction.objectStore("keys").put(key, "messages");
      await done(transaction);
    },
    get: async (store, key) => (await req(read(store).get(key))) as SealedRecord | undefined,
    has: async (store, key) => (await req(read(store).getKey(key))) !== undefined,
    getAll: async (store) => (await req(read(store).getAll())) as SealedRecord[],
    page: (conversationId, before, limit) =>
      new Promise((resolve, reject) => {
        const index = read("messages").index("byConversation");
        const range = before
          ? IDBKeyRange.bound([conversationId, ""], [conversationId, before], false, true)
          : IDBKeyRange.bound([conversationId, ""], [conversationId, "￿"]);
        const out: SealedRecord[] = [];
        const cursor = index.openCursor(range, "prev");
        cursor.onsuccess = () => {
          const current = cursor.result;
          if (!current || out.length >= limit) return resolve(out);
          out.push(current.value as SealedRecord);
          current.continue();
        };
        cursor.onerror = () => reject(cursor.error ?? new Error("IndexedDB cursor failed"));
      }),
    pageAfter: (conversationId, after, limit) =>
      new Promise((resolve, reject) => {
        const index = read("messages").index("byConversation");
        const range = IDBKeyRange.bound([conversationId, after], [conversationId, "\uffff"], true, false);
        const out: SealedRecord[] = [];
        const cursor = index.openCursor(range, "next");
        cursor.onsuccess = () => {
          const current = cursor.result;
          if (!current || out.length >= limit) return resolve(out);
          out.push(current.value as SealedRecord);
          current.continue();
        };
        cursor.onerror = () => reject(cursor.error ?? new Error("IndexedDB cursor failed"));
      }),
    write: async (batch) => {
      const transaction = database.transaction([...STORES, "envelopes"], "readwrite", { durability: "strict" });
      for (const { store, record } of batch.put ?? []) transaction.objectStore(store).put(record);
      for (const { store, key } of batch.delete ?? []) transaction.objectStore(store).delete(key);
      for (const envelope of batch.envelopes ?? []) transaction.objectStore("envelopes").put(envelope);
      await done(transaction);
    },
    hasEnvelope: async (id) => (await req(read("envelopes").getKey(id))) !== undefined,
    pruneEnvelopes: async (before) => {
      const transaction = database.transaction("envelopes", "readwrite");
      const store = transaction.objectStore("envelopes");
      const cursor = store.openCursor();
      cursor.onsuccess = () => {
        const current = cursor.result;
        if (!current) return;
        if ((current.value as { at: number }).at < before) current.delete();
        current.continue();
      };
      await done(transaction);
    },
    close: () => database.close(),
    destroy: async () => {
      database.close();
      await new Promise<void>((resolve, reject) => {
        const deletion = indexedDB.deleteDatabase(name);
        deletion.onsuccess = () => resolve();
        deletion.onerror = () => reject(deletion.error ?? new Error("IndexedDB would not delete"));
        deletion.onblocked = () => resolve();
      });
    },
  };
}

// ---------------------------------------------------------------------------
// Memory: the same contract, for tests (and nothing else)
// ---------------------------------------------------------------------------

export interface MemoryBackend extends MessageBackend {
  /** The raw records as they rest, for assertions about what is sealed. */
  readonly raw: Record<SealedStore, Map<string, SealedRecord>>;
  readonly envelopeIds: Map<string, number>;
  /** Make the next write fail (a full disk, a closed database). */
  failNextWrite: boolean;
  writes: number;
}

export function memoryBackend(): MemoryBackend {
  const raw = {
    conversations: new Map<string, SealedRecord>(),
    contacts: new Map<string, SealedRecord>(),
    messages: new Map<string, SealedRecord>(),
    outbox: new Map<string, SealedRecord>(),
    status: new Map<string, SealedRecord>(),
    mesh: new Map<string, SealedRecord>(),
    settings: new Map<string, SealedRecord>(),
  };
  const envelopeIds = new Map<string, number>();
  let key: CryptoKey | undefined;
  const backend: MemoryBackend = {
    raw,
    envelopeIds,
    failNextWrite: false,
    writes: 0,
    getKey: async () => key,
    putKey: async (value) => {
      key = value;
    },
    get: async (store, k) => raw[store].get(k),
    has: async (store, k) => raw[store].has(k),
    getAll: async (store) => [...raw[store].values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)),
    page: async (conversationId, before, limit) =>
      [...raw.messages.values()]
        .filter((record) => record.conversationId === conversationId && (before === null || (record.sort ?? "") < before))
        .sort((a, b) => ((a.sort ?? "") < (b.sort ?? "") ? 1 : -1))
        .slice(0, limit),
    pageAfter: async (conversationId, after, limit) =>
      [...raw.messages.values()]
        .filter((record) => record.conversationId === conversationId && (record.sort ?? "") > after)
        .sort((a, b) => ((a.sort ?? "") < (b.sort ?? "") ? -1 : 1))
        .slice(0, limit),
    write: async (batch) => {
      if (backend.failNextWrite) {
        backend.failNextWrite = false;
        throw new Error("the write failed");
      }
      backend.writes++;
      for (const { store, record } of batch.put ?? []) raw[store].set(record.key, record);
      for (const { store, key: k } of batch.delete ?? []) raw[store].delete(k);
      for (const envelope of batch.envelopes ?? []) envelopeIds.set(envelope.id, envelope.at);
    },
    hasEnvelope: async (id) => envelopeIds.has(id),
    pruneEnvelopes: async (before) => {
      for (const [id, at] of envelopeIds) if (at < before) envelopeIds.delete(id);
    },
    close: () => {},
    destroy: async () => {
      for (const map of Object.values(raw)) map.clear();
      envelopeIds.clear();
      key = undefined;
    },
  };
  return backend;
}
