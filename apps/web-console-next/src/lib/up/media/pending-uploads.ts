/**
 * Attachments waiting to be uploaded (up-media MD-1).
 *
 * A picked photo or file is sealed at once (attachments.ts) and its
 * CIPHERTEXT is kept here until the server has taken it, so an attachment
 * picked offline survives a closed tab and goes out from the outbox when the
 * connection returns. Only ciphertext rests here: the key that opens it is in
 * the message, in the sealed message store.
 *
 * One IndexedDB database per member per workspace, beside the message
 * database and deleted with it. The record key is the attachment's LOCAL id:
 * an `att_…` id this device made up, which the message carries until the
 * upload gives the server's.
 */

import { onPanicWipe } from "../panic-wipe";

export interface PendingUpload {
  /** The local attachment id (`att_<32 hex>`), as the message carries it for now. */
  id: string;
  /** The message that carries it. */
  messageId: string;
  conversationId: string;
  /** Exactly what will be uploaded. */
  ciphertext: Uint8Array;
  /** Epoch ms. */
  createdAt: number;
}

export interface PendingUploads {
  put(upload: PendingUpload): Promise<void>;
  get(id: string): Promise<PendingUpload | undefined>;
  delete(id: string): Promise<void>;
  list(): Promise<Omit<PendingUpload, "ciphertext">[]>;
  /**
   * The upload succeeded: stop waiting, and keep the ciphertext as this
   * device's copy of the attachment under the server's id (up-media MD-6), so
   * the sender's own photo needs no download later. Optional: without it the
   * ciphertext is simply deleted.
   */
  promote?(localId: string, id: string): Promise<void>;
}

/** A made-up attachment id: the same shape as the server's, 128 random bits. */
export function newLocalAttachmentId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return `att_${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

/** In memory: the unit tests, and a browser without IndexedDB (nothing survives a reload there). */
export function memoryPendingUploads(): PendingUploads & { readonly size: number } {
  const map = new Map<string, PendingUpload>();
  return {
    get size() {
      return map.size;
    },
    put: async (upload) => void map.set(upload.id, { ...upload, ciphertext: new Uint8Array(upload.ciphertext) }),
    get: async (id) => map.get(id),
    delete: async (id) => void map.delete(id),
    list: async () => [...map.values()].map(({ ciphertext: _ciphertext, ...rest }) => rest),
  };
}

/** The database name for one member in one workspace. */
export function pendingUploadsDatabaseName(orgId: string, userId: string): string {
  return `up-media.${orgId}.${userId}`;
}

const STORE = "pending";
/** Downloaded (and own, uploaded) attachments kept on this device: see kept-media.ts. */
export const KEPT_STORE = "kept";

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

const opened = new Map<string, Promise<IDBDatabase>>();

/** The media database of one member in one workspace, shared by everything that reads or writes it. */
export function openMediaDatabase(name: string): Promise<IDBDatabase> {
  return open(name);
}

function open(name: string): Promise<IDBDatabase> {
  let found = opened.get(name);
  if (!found) {
    found = new Promise<IDBDatabase>((resolve, reject) => {
      // Version 1 (MD-1) had `pending` alone; version 2 (MD-6) adds `kept`. Nothing is rewritten.
      const req = indexedDB.open(name, 2);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE, { keyPath: "id" });
        if (!req.result.objectStoreNames.contains(KEPT_STORE)) req.result.createObjectStore(KEPT_STORE, { keyPath: "id" });
      };
      req.onsuccess = () => {
        // Another tab deleting the database (sign-out, panic wipe) must not wait for this one.
        req.result.onversionchange = () => {
          req.result.close();
          opened.delete(name);
        };
        resolve(req.result);
      };
      req.onerror = () => reject(req.error ?? new Error("IndexedDB would not open"));
      req.onblocked = () => reject(new Error("IndexedDB is blocked by another connection"));
    });
    found.catch(() => opened.delete(name));
    opened.set(name, found);
  }
  return found;
}

/**
 * Panic wipe (up-mesh MS-11): close every media database this page opened
 * and delete it by name. The wipe deletes every database the browser lists;
 * this covers the browsers that cannot list them, and frees the connection
 * so neither deletion waits.
 */
export async function wipeMediaDatabases(factory: Pick<IDBFactory, "deleteDatabase"> | undefined = globalThis.indexedDB): Promise<string[]> {
  const names = [...opened.keys()];
  await Promise.all(names.map((name) => closePendingUploads(name)));
  if (!factory) return names;
  await Promise.all(
    names.map(
      (name) =>
        new Promise<void>((resolve) => {
          try {
            const req = factory.deleteDatabase(name);
            req.onsuccess = req.onerror = req.onblocked = () => resolve();
          } catch {
            resolve();
          }
        }),
    ),
  );
  return names;
}

onPanicWipe(() => wipeMediaDatabases().then(() => undefined));

/** Close a database this page opened (before deleting it). */
export async function closePendingUploads(name: string): Promise<void> {
  const found = opened.get(name);
  opened.delete(name);
  if (found) await found.then((database) => database.close()).catch(() => undefined);
}

/**
 * The browser's store. Every call opens (or reuses) the database, so the
 * messenger and the attachment views share one connection, and a database
 * deleted under it is simply made again.
 */
export function indexedDbPendingUploads(name: string): PendingUploads {
  if (typeof indexedDB === "undefined") return memoryPendingUploads();
  return {
    put: async (upload) => {
      const transaction = (await open(name)).transaction(STORE, "readwrite", { durability: "strict" });
      transaction.objectStore(STORE).put(upload);
      await committed(transaction);
    },
    get: async (id) => {
      const database = await open(name);
      return (await request(database.transaction(STORE, "readonly").objectStore(STORE).get(id))) as PendingUpload | undefined;
    },
    delete: async (id) => {
      const transaction = (await open(name)).transaction(STORE, "readwrite");
      transaction.objectStore(STORE).delete(id);
      await committed(transaction);
    },
    list: async () => {
      const database = await open(name);
      const all = (await request(database.transaction(STORE, "readonly").objectStore(STORE).getAll())) as PendingUpload[];
      return all.map(({ ciphertext: _ciphertext, ...rest }) => rest);
    },
    promote: async (localId, id) => {
      const database = await open(name);
      const transaction = database.transaction([STORE, KEPT_STORE], "readwrite");
      const pending = transaction.objectStore(STORE);
      const found = (await request(pending.get(localId))) as PendingUpload | undefined;
      if (found) {
        const now = Date.now();
        transaction.objectStore(KEPT_STORE).put({ id, ciphertext: found.ciphertext, size: found.ciphertext.byteLength, storedAt: now, usedAt: now });
      }
      pending.delete(localId);
      await committed(transaction);
    },
  };
}
