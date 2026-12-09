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
const DATABASE_VERSION = 1;
const KEYS = "wrapping-keys";
const STATES = "states";
/** Part of the authenticated data: a record written under another layout fails to open. */
const RECORD_VERSION = 1;

interface StateRecord {
  version: number;
  iv: Uint8Array;
  ciphertext: ArrayBuffer;
  savedAt: number;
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
    };
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error ?? new Error("IndexedDB would not open"));
    open.onblocked = () => reject(new Error("IndexedDB is blocked by another connection"));
  });
}

/** The store name and layout version, authenticated with every record. */
function additionalData(storeName: string): BufferSource {
  return new TextEncoder().encode(`${DATABASE}:v${RECORD_VERSION}:${storeName}`) as BufferSource;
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
  async save(state: Uint8Array): Promise<void> {
    const key = await this.ensureKey();
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ciphertext = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: additionalData(this.storeName) },
      key,
      state as BufferSource,
    );
    const record: StateRecord = { version: RECORD_VERSION, iv, ciphertext, savedAt: Date.now() };
    const transaction = this.database.transaction(STATES, "readwrite", { durability: "strict" });
    transaction.objectStore(STATES).put(record, this.storeName);
    await done(transaction);
  }

  /** Delete the state and the key that could read it. */
  async destroy(): Promise<void> {
    const transaction = this.database.transaction([STATES, KEYS], "readwrite", { durability: "strict" });
    transaction.objectStore(STATES).delete(this.storeName);
    transaction.objectStore(KEYS).delete(this.storeName);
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
