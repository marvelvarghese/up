// SPDX-License-Identifier: AGPL-3.0-only

// @saas/crypto — the page's side of the crypto core.
//
// The Signal Protocol (libsignal, compiled to WebAssembly) runs in a Web
// Worker; this is the promise-based API the page uses to drive it. Nothing
// else in the product imports libsignal or the module directly.
//
//   const store = await openCryptoStore({
//     storeName: `${userId}.${deviceId}`,
//     address: { name: userId, deviceId },
//   });
//   const message = await store.encrypt(remote, new TextEncoder().encode("hi"));

import {
  CryptoError,
  type Address,
  type Ciphertext,
  type Fingerprint,
  type MethodName,
  type Methods,
  type ModuleInfo,
  type ModuleInfoRequest,
  type OpenRequest,
  type PreKeyBundle,
  type PublicPreKey,
  type SignedPublicPreKey,
  type StoreInfo,
  type WorkerRequest,
  type WorkerResponse,
} from "./types.js";

export {
  CryptoError,
  MESSAGE_TYPE,
  type Address,
  type Ciphertext,
  type CryptoErrorCode,
  type Fingerprint,
  type ModuleInfo,
  type PreKeyBundle,
  type PublicPreKey,
  type SignedPublicPreKey,
  type StoreInfo,
} from "./types.js";

export interface OpenOptions {
  /**
   * Names the stored state. One per (account, device); opening the same name
   * again, in this tab or after a reload, continues where it left off.
   */
  storeName: string;
  /** This device's protocol address, used when the store is first created. */
  address: Address;
  /** Optional identity key pair when creating a linked second device (UP4). */
  identityKeyPair?: Uint8Array;
  /** A worker running `@saas/crypto/worker`; one is started when absent. */
  worker?: Worker;
  /** Where the worker fetches the module from; the bundled asset when absent. */
  wasmUrl?: string | URL;
  /** How long to wait for another tab holding the store. Default 4000 ms. */
  lockTimeoutMs?: number;
}

export interface CryptoClient {
  readonly info: StoreInfo;
  /** Whether the browser granted persistent storage (it may evict otherwise). */
  readonly persisted: boolean;

  generateSignedPreKey(): Promise<SignedPublicPreKey>;
  /** Kyber-1024 prekeys. A last-resort key survives use; a one-time key does not. */
  generateKyberPreKeys(count: number, options?: { lastResort?: boolean }): Promise<SignedPublicPreKey[]>;
  /** One-time EC prekeys. */
  generatePreKeys(count: number): Promise<PublicPreKey[]>;
  /** One-time prekeys not yet consumed: what tells a client to top up. */
  preKeyCounts(): Promise<{ preKeys: number; kyberPreKeys: number }>;

  /** Start a session from a remote device's bundle (PQXDH). */
  processPreKeyBundle(bundle: PreKeyBundle): Promise<void>;
  hasSession(remote: Address): Promise<boolean>;
  encrypt(remote: Address, plaintext: Uint8Array): Promise<Ciphertext>;
  /**
   * Decrypt. With `holdAs` (the envelope's id), the plaintext is kept with
   * the advanced session, written in one transaction, until `release`. A
   * redelivery of a message whose plaintext never reached the page's store
   * (the tab closed in between) then answers with it again instead of
   * failing with `duplicate_message`.
   */
  decrypt(remote: Address, message: Ciphertext, holdAs?: string): Promise<Uint8Array>;

  /** The identity key currently trusted for a remote device. */
  remoteIdentity(remote: Address): Promise<Uint8Array | null>;
  /** Accept a changed identity key: the step after `untrusted_identity`. */
  trustIdentity(remote: Address, identityKey: Uint8Array): Promise<boolean>;
  /** The safety number. Both sides pass the same two account ids. */
  fingerprint(localId: Uint8Array, remoteId: Uint8Array, remoteIdentityKey: Uint8Array): Promise<Fingerprint>;
  compareFingerprints(mine: Uint8Array, scanned: Uint8Array): Promise<boolean>;

  createSenderKeyDistributionMessage(distributionId: string): Promise<Uint8Array>;
  processSenderKeyDistributionMessage(sender: Address, message: Uint8Array): Promise<void>;
  groupEncrypt(distributionId: string, plaintext: Uint8Array): Promise<Uint8Array>;
  groupDecrypt(sender: Address, ciphertext: Uint8Array, holdAs?: string): Promise<Uint8Array>;
  /** Forget held plaintexts (see `decrypt`) once they are stored. */
  release(ids: string[]): Promise<void>;

  /**
   * Give this device the number its server assigned at registration, and
   * resolve with the address it now has. A store is created before the
   * server has seen it, so it starts with a provisional number. Refused with
   * `invalid_argument` once a session or a sender key exists: they are bound
   * to the address.
   */
  setLocalDeviceId(deviceId: number): Promise<Address>;
  /** Sessions this device holds with other devices. */
  sessionCount(): Promise<number>;
  /**
   * The application's own record, kept (and encrypted) with the keys so the
   * two cannot drift apart: the web client keeps the server's id for this
   * device here. Opaque to the crypto core; at most 4096 bytes.
   */
  appData(): Promise<string>;
  setAppData(value: string): Promise<void>;
  /** Export the serialized identity key pair for device linking (UP4). */
  exportIdentityKeyPair(): Promise<Uint8Array>;

  /** Stop the worker. The state stays in IndexedDB. */
  close(): Promise<void>;
  /** Delete this device's keys and sessions for good, then stop the worker. */
  destroy(): Promise<void>;
}

/**
 * Start the crypto worker. The `new Worker(new URL(...))` form is the one
 * bundlers (webpack, Vite, Turbopack) recognise and compile as a worker entry.
 */
export function spawnCryptoWorker(): Worker {
  return new Worker(new URL("./worker.ts", import.meta.url), { type: "module", name: "up-crypto" });
}

/**
 * Ask the browser not to evict this origin's storage. Until a second device
 * is linked, IndexedDB is the only copy of the identity key (design UP-E).
 * Only a page can ask; a worker cannot.
 */
export async function requestPersistentStorage(answerWithinMs = PERSIST_ANSWER_MS): Promise<boolean> {
  if (typeof navigator === "undefined" || !navigator.storage?.persist) return false;
  try {
    if (await navigator.storage.persisted()) return true;
    // Firefox asks the person, and persist() settles only when they answer.
    // Nothing waits on that: past the deadline this counts as "not
    // persisted" (the first-run notice says so), and the request stays
    // open for the person to grant.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), answerWithinMs);
    });
    const answer = navigator.storage.persist().catch(() => false);
    try {
      return await Promise.race([answer, deadline]);
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return false;
  }
}

/** How long opening the keys waits for the persistent-storage answer. */
export const PERSIST_ANSWER_MS = 1500;

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: CryptoError) => void;
}

class Client implements CryptoClient {
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private stopped = false;

  constructor(
    private readonly worker: Worker,
    readonly info: StoreInfo,
    readonly persisted: boolean,
  ) {
    worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
      const response = event.data;
      if (response.kind !== "result" && response.kind !== "error") return;
      const pending = this.pending.get(response.id);
      if (!pending) return;
      this.pending.delete(response.id);
      if (response.kind === "result") pending.resolve(response.result);
      else pending.reject(new CryptoError(response.code, response.message));
    };
    worker.onerror = (event) => this.fail(event.message || "the crypto worker failed");
  }

  private fail(message: string): void {
    this.stopped = true;
    for (const pending of this.pending.values()) pending.reject(new CryptoError("worker_failed", message));
    this.pending.clear();
  }

  private call<M extends MethodName>(method: M, ...args: Methods[M]["args"]): Promise<Methods[M]["result"]> {
    if (this.stopped) return Promise.reject(new CryptoError("store_closed", "the store is closed"));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
      const request: WorkerRequest = { kind: "call", id, method, args };
      this.worker.postMessage(request);
    });
  }

  generateSignedPreKey() {
    return this.call("generateSignedPreKey");
  }
  generateKyberPreKeys(count: number, options: { lastResort?: boolean } = {}) {
    return this.call("generateKyberPreKeys", count, options.lastResort ?? false);
  }
  generatePreKeys(count: number) {
    return this.call("generatePreKeys", count);
  }
  preKeyCounts() {
    return this.call("preKeyCounts");
  }
  async processPreKeyBundle(bundle: PreKeyBundle) {
    await this.call("processPreKeyBundle", bundle);
  }
  hasSession(remote: Address) {
    return this.call("hasSession", remote);
  }
  encrypt(remote: Address, plaintext: Uint8Array) {
    return this.call("encrypt", remote, plaintext);
  }
  decrypt(remote: Address, message: Ciphertext, holdAs?: string) {
    return holdAs === undefined ? this.call("decrypt", remote, message) : this.call("decrypt", remote, message, holdAs);
  }
  remoteIdentity(remote: Address) {
    return this.call("remoteIdentity", remote);
  }
  trustIdentity(remote: Address, identityKey: Uint8Array) {
    return this.call("trustIdentity", remote, identityKey);
  }
  fingerprint(localId: Uint8Array, remoteId: Uint8Array, remoteIdentityKey: Uint8Array) {
    return this.call("fingerprint", localId, remoteId, remoteIdentityKey);
  }
  compareFingerprints(mine: Uint8Array, scanned: Uint8Array) {
    return this.call("compareFingerprints", mine, scanned);
  }
  createSenderKeyDistributionMessage(distributionId: string) {
    return this.call("createSenderKeyDistributionMessage", distributionId);
  }
  async processSenderKeyDistributionMessage(sender: Address, message: Uint8Array) {
    await this.call("processSenderKeyDistributionMessage", sender, message);
  }
  groupEncrypt(distributionId: string, plaintext: Uint8Array) {
    return this.call("groupEncrypt", distributionId, plaintext);
  }
  groupDecrypt(sender: Address, ciphertext: Uint8Array, holdAs?: string) {
    return holdAs === undefined
      ? this.call("groupDecrypt", sender, ciphertext)
      : this.call("groupDecrypt", sender, ciphertext, holdAs);
  }
  async release(ids: string[]) {
    if (ids.length > 0) await this.call("release", ids);
  }
  setLocalDeviceId(deviceId: number) {
    return this.call("setLocalDeviceId", deviceId);
  }
  sessionCount() {
    return this.call("sessionCount");
  }
  appData() {
    return this.call("appData");
  }
  async setAppData(value: string) {
    await this.call("setAppData", value);
  }
  exportIdentityKeyPair() {
    return this.call("exportIdentityKeyPair");
  }

  async close() {
    await this.stop("close");
  }
  async destroy() {
    await this.stop("destroy");
  }

  /** Let the worker finish what is queued and release its lock, then end it. */
  private async stop(method: "close" | "destroy"): Promise<void> {
    if (this.stopped) return;
    try {
      await this.call(method);
    } finally {
      this.stopped = true;
      this.worker.terminate();
    }
  }
}

/**
 * Open (or create) a crypto store in its own worker. Resolves once the
 * module is loaded and the state is read back from IndexedDB or, for a new
 * store, generated and written.
 */
export async function openCryptoStore(options: OpenOptions): Promise<CryptoClient> {
  const worker = options.worker ?? spawnCryptoWorker();
  const persisted = await requestPersistentStorage();
  const info = await new Promise<StoreInfo>((resolve, reject) => {
    worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
      const response = event.data;
      if (response.kind === "opened") resolve(response.info);
      else if (response.kind === "open-failed") reject(new CryptoError(response.code, response.message));
    };
    worker.onerror = (event) => {
      reject(new CryptoError("worker_failed", event.message || "the crypto worker did not start"));
    };
    const request: OpenRequest = {
      kind: "open",
      storeName: options.storeName,
      address: options.address,
      lockTimeoutMs: options.lockTimeoutMs ?? 4000,
      ...(options.identityKeyPair !== undefined ? { identityKeyPair: options.identityKeyPair } : {}),
      ...(options.wasmUrl !== undefined ? { wasmUrl: String(options.wasmUrl) } : {}),
    };
    worker.postMessage(request);
  }).catch((error: unknown) => {
    worker.terminate();
    throw error;
  });
  return new Client(worker, info, persisted);
}

/**
 * What the crypto module is: the libsignal tag it was built from and the
 * integrity value it is fetched with. Loads the module in a short-lived
 * worker and opens no store, so it works while another tab holds the store.
 */
export async function cryptoModuleInfo(options: { worker?: Worker; wasmUrl?: string | URL } = {}): Promise<ModuleInfo> {
  const worker = options.worker ?? spawnCryptoWorker();
  try {
    return await new Promise<ModuleInfo>((resolve, reject) => {
      worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
        const response = event.data;
        if (response.kind === "module-info") resolve(response.info);
        else if (response.kind === "module-info-failed") reject(new CryptoError(response.code, response.message));
      };
      worker.onerror = (event) => {
        reject(new CryptoError("worker_failed", event.message || "the crypto worker did not start"));
      };
      const request: ModuleInfoRequest = {
        kind: "module-info",
        ...(options.wasmUrl !== undefined ? { wasmUrl: String(options.wasmUrl) } : {}),
      };
      worker.postMessage(request);
    });
  } finally {
    worker.terminate();
  }
}
