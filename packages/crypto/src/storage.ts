// SPDX-License-Identifier: AGPL-3.0-only

// Where a store's state rests: IndexedDB, encrypted.
//
// The state the WebAssembly module exports holds private keys. Before it is
// written it is sealed with AES-256-GCM under a key that WebCrypto generated
// as NON-EXTRACTABLE: script can use the key but can never read its bytes, so
// neither an XSS that dumps IndexedDB nor a copy of the profile's database
// files yields the identity key in the clear without also driving this
// browser's WebCrypto. The key is kept as a `CryptoKey` object, which
// IndexedDB stores by structured clone.
//
// This runs in the worker. It uses nothing but `indexedDB` and
// `crypto.subtle`, both present in a dedicated worker.

const DATABASE = "up-crypto";
const DATABASE_VERSION = 2;
const KEYS = "wrapping-keys";
const STATES = "states";
/**
 * Plaintexts decrypted but not yet stored by the page, keyed
 * `${storeName}\u0000${id}`. Decrypting advances the ratchet for good, so
 * the plaintext is written in the same transaction as that state: a tab
 * closed before the page stored the message can still recover it when the
 * server delivers the envelope again.
 */
const HELD = "held";
/** A held plaintext the page never released is dropped after this long. */
export const HELD_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
/** Part of the authenticated data: a record written under another layout fails to open. */
const RECORD_VERSION = 1;

interface StateRecord {
  version: number;
  iv: Uint8Array;
  ciphertext: ArrayBuffer;
  savedAt: number;
}

/** A plaintext to keep with the state, under the caller's id. */
export interface Hold {
  id: string;
  plaintext: Uint8Array;
}

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("IndexedDB request failed"));
  });
}

function done(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error("IndexedDB transaction failed"));
    transaction.onabort = () => reject(transaction.error ?? new Error("IndexedDB transaction aborted"));
  });
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(DATABASE, DATABASE_VERSION);
    open.onupgradeneeded = () => {
      const database = open.result;
      if (!database.objectStoreNames.contains(KEYS)) database.createObjectStore(KEYS);
      if (!database.objectStoreNames.contains(STATES)) database.createObjectStore(STATES);
      if (!database.objectStoreNames.contains(HELD)) database.createObjectStore(HELD);
    };
    open.onsuccess = () => {
      // A newer version opening elsewhere: let it upgrade rather than block it.
      open.result.onversionchange = () => open.result.close();
      resolve(open.result);
    };
    open.onerror = () => reject(open.error ?? new Error("IndexedDB would not open"));
    open.onblocked = () => reject(new Error("IndexedDB is blocked by another connection"));
  });
}

/** The store name and layout version, authenticated with every record. */
function additionalData(storeName: string, heldId?: string): BufferSource {
  const name = heldId === undefined ? storeName : `${storeName}:held:${heldId}`;
  return new TextEncoder().encode(`${DATABASE}:v${RECORD_VERSION}:${name}`) as BufferSource;
}

function heldKey(storeName: string, id: string): string {
  return `${storeName}\u0000${id}`;
}

/** Every held key of one store. */
function heldRange(storeName: string): IDBKeyRange {
  return IDBKeyRange.bound(`${storeName}\u0000`, `${storeName}\u0001`, false, true);
}

/**
 * One store's encrypted record. Call `open` once; `load` and `save` after.
 */
export class StateVault {
  private constructor(
    private readonly database: IDBDatabase,
    private readonly storeName: string,
    private key: CryptoKey | undefined,
  ) {}

  static async open(storeName: string): Promise<StateVault> {
    const database = await openDatabase();
    const transaction = database.transaction(KEYS, "readonly");
    const key = (await request(transaction.objectStore(KEYS).get(storeName))) as CryptoKey | undefined;
    return new StateVault(database, storeName, key);
  }

  /** The stored state, decrypted, or undefined when there is none. */
  async load(): Promise<Uint8Array | undefined> {
    const transaction = this.database.transaction(STATES, "readonly");
    const record = (await request(transaction.objectStore(STATES).get(this.storeName))) as
      | StateRecord
      | undefined;
    if (!record) return undefined;
    if (!this.key || record.version !== RECORD_VERSION) {
      throw new Error("corrupt_state: the stored state has no usable wrapping key");
    }
    try {
      const plaintext = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: record.iv as BufferSource, additionalData: additionalData(this.storeName) },
        this.key,
        record.ciphertext,
      );
      return new Uint8Array(plaintext);
    } catch {
      throw new Error("corrupt_state: the stored state did not decrypt");
    }
  }

  /**
   * Seal and write the state. Resolves once the transaction has committed
   * with strict durability, so a caller that waits for it never hands out a
   * ciphertext made from ratchet state that is not yet on disk.
   */
  async save(state: Uint8Array, hold?: Hold): Promise<void> {
    const record = await this.seal(state);
    const held = hold ? await this.seal(hold.plaintext, hold.id) : undefined;
    const transaction = this.database.transaction([STATES, HELD], "readwrite", { durability: "strict" });
    transaction.objectStore(STATES).put(record, this.storeName);
    if (hold && held) transaction.objectStore(HELD).put(held, heldKey(this.storeName, hold.id));
    await done(transaction);
  }

  /** A plaintext held under `id`, or undefined. */
  async held(id: string): Promise<Uint8Array | undefined> {
    const transaction = this.database.transaction(HELD, "readonly");
    const record = (await request(transaction.objectStore(HELD).get(heldKey(this.storeName, id)))) as
      | StateRecord
      | undefined;
    if (!record || !this.key || record.version !== RECORD_VERSION) return undefined;
    try {
      const plaintext = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: record.iv as BufferSource, additionalData: additionalData(this.storeName, id) },
        this.key,
        record.ciphertext,
      );
      return new Uint8Array(plaintext);
    } catch {
      return undefined;
    }
  }

  /** Forget held plaintexts. */
  async release(ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    const transaction = this.database.transaction(HELD, "readwrite");
    for (const id of ids) transaction.objectStore(HELD).delete(heldKey(this.storeName, id));
    await done(transaction);
  }

  /** Drop held plaintexts older than `maxAgeMs`: the server has long stopped redelivering them. */
  async pruneHeld(maxAgeMs: number = HELD_MAX_AGE_MS, now: number = Date.now()): Promise<void> {
    const transaction = this.database.transaction(HELD, "readwrite");
    const cursor = transaction.objectStore(HELD).openCursor(heldRange(this.storeName));
    cursor.onsuccess = () => {
      const current = cursor.result;
      if (!current) return;
      if ((current.value as StateRecord).savedAt < now - maxAgeMs) current.delete();
      current.continue();
    };
    await done(transaction);
  }

  private async seal(plaintext: Uint8Array, heldId?: string): Promise<StateRecord> {
    const key = await this.ensureKey();
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ciphertext = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: additionalData(this.storeName, heldId) },
      key,
      plaintext as BufferSource,
    );
    return { version: RECORD_VERSION, iv, ciphertext, savedAt: Date.now() };
  }

  /** Delete the state and the key that could read it. */
  async destroy(): Promise<void> {
    const transaction = this.database.transaction([STATES, KEYS, HELD], "readwrite", { durability: "strict" });
    transaction.objectStore(STATES).delete(this.storeName);
    transaction.objectStore(KEYS).delete(this.storeName);
    transaction.objectStore(HELD).delete(heldRange(this.storeName));
    await done(transaction);
    this.key = undefined;
  }

  close(): void {
    this.database.close();
  }

  private async ensureKey(): Promise<CryptoKey> {
    if (this.key) return this.key;
    const key = await crypto.subtle.generateKey(
      { name: "AES-GCM", length: 256 },
      false, // not extractable: the raw key never exists in script
      ["encrypt", "decrypt"],
    );
    const transaction = this.database.transaction(KEYS, "readwrite", { durability: "strict" });
    transaction.objectStore(KEYS).put(key, this.storeName);
    await done(transaction);
    this.key = key;
    return key;
  }
}
