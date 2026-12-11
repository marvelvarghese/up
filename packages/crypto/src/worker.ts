// SPDX-License-Identifier: AGPL-3.0-only

// The Web Worker that owns one crypto store.
//
// The page never touches the WebAssembly module or a private key: it posts a
// call, this worker runs it, writes the new state to IndexedDB (encrypted,
// see storage.ts) and only then answers. Calls are handled one at a time, in
// the order they arrive.
//
// One worker is one store is one device. Two tabs must not both hold the
// same store: each would advance the ratchets from the same starting state
// and the later write would undo the earlier one. A Web Lock named for the
// store is held for the worker's life, so a second opener waits and then
// fails with `store_locked`.

import init, {
  CryptoStore,
  compareFingerprints,
  libsignalVersion,
  type PublicPreKey as WasmPublicPreKey,
  type SignedPublicPreKey as WasmSignedPublicPreKey,
} from "../pkg/up_crypto.js";
import integrity from "../pkg/integrity.json";
import { StateVault, type Hold } from "./storage.js";
import {
  CryptoError,
  MUTATING,
  toCryptoError,
  type Address,
  type CallRequest,
  type MethodName,
  type Methods,
  type ModuleInfo,
  type OpenRequest,
  type PublicPreKey,
  type SignedPublicPreKey,
  type StoreInfo,
  type WorkerRequest,
  type WorkerResponse,
} from "./types.js";

interface WorkerScope {
  postMessage(message: WorkerResponse): void;
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
}

const scope = self as unknown as WorkerScope;

interface OpenStore {
  store: CryptoStore;
  vault: StateVault;
  release: () => void;
}

let opened: OpenStore | undefined;
let closed = false;

/**
 * Take the store's lock, waiting up to `timeoutMs` for another holder (a tab
 * that is closing, say) to let go. Resolves with the function that releases
 * it. Where the Web Locks API is missing there is nothing to take.
 */
function acquireLock(storeName: string, timeoutMs: number): Promise<() => void> {
  if (typeof navigator === "undefined" || !navigator.locks) return Promise.resolve(() => {});
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return new Promise((resolve, reject) => {
    navigator.locks
      .request(`up-crypto:${storeName}`, { mode: "exclusive", signal: controller.signal }, () => {
        clearTimeout(timer);
        // The lock is held until this promise settles: until release().
        return new Promise<void>((release) => resolve(release));
      })
      .catch(() => {
        reject(new CryptoError("store_locked", `the store "${storeName}" is open in another tab`));
      });
  });
}

/**
 * Fetch the module with its integrity value and instantiate it. A module
 * whose bytes are not the ones this script was built with does not load.
 */
let loading: Promise<void> | undefined;

function loadModule(wasmUrl: string | undefined): Promise<void> {
  loading ??= (async () => {
    const url = wasmUrl ?? String(new URL("../pkg/up_crypto_bg.wasm", import.meta.url));
    await init({ module_or_path: fetch(url, { integrity: integrity.wasm }) });
  })();
  return loading;
}

async function moduleInfo(wasmUrl: string | undefined): Promise<ModuleInfo> {
  await loadModule(wasmUrl);
  return { libsignal: libsignalVersion(), wasmIntegrity: integrity.wasm };
}

/**
 * Open the vault and read what it holds. IndexedDB can be missing or refuse
 * (a browser with site data blocked, some private windows): that is its own
 * error, so the page can say what is wrong instead of "the worker failed".
 */
async function openVault(storeName: string): Promise<{ vault: StateVault; saved: Uint8Array | undefined }> {
  if (typeof indexedDB === "undefined") {
    throw new CryptoError("storage_unavailable", "this browser has no IndexedDB");
  }
  let vault: StateVault;
  try {
    vault = await StateVault.open(storeName);
  } catch (error) {
    throw new CryptoError("storage_unavailable", describe(error));
  }
  try {
    return { vault, saved: await vault.load() };
  } catch (error) {
    vault.close();
    const known = toCryptoError(error);
    // A record that does not decrypt is corrupt state, not missing storage.
    throw known.code === "corrupt_state" ? known : new CryptoError("storage_unavailable", describe(error));
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function open(request: OpenRequest): Promise<StoreInfo> {
  if (opened || closed) throw new CryptoError("invalid_argument", "this worker has already opened a store");
  const release = await acquireLock(request.storeName, request.lockTimeoutMs);
  try {
    await loadModule(request.wasmUrl);
    const { vault, saved } = await openVault(request.storeName);
    let store: CryptoStore;
    try {
      if (saved) {
        store = CryptoStore.importState(saved);
      } else {
        store = request.identityKeyPair
          ? CryptoStore.createWithIdentity(request.address.name, request.address.deviceId, request.identityKeyPair)
          : CryptoStore.create(request.address.name, request.address.deviceId);
        try {
          await vault.save(store.exportState());
        } catch (error) {
          store.free();
          throw new CryptoError("storage_unavailable", describe(error));
        }
      }
    } catch (error) {
      vault.close();
      throw error;
    }
    opened = { store, vault, release };
    // Held plaintexts nobody released (the page stored them, then closed
    // before saying so) are dropped once no redelivery can need them.
    await vault.pruneHeld().catch(() => undefined);
    return {
      address: { name: store.name, deviceId: store.deviceId },
      registrationId: store.registrationId,
      identityKey: store.identityKey,
      created: !saved,
      appData: store.appData,
      libsignal: libsignalVersion(),
    };
  } catch (error) {
    release();
    throw error;
  }
}

function shut(): void {
  if (!opened) return;
  opened.store.free();
  opened.vault.close();
  opened.release();
  opened = undefined;
  closed = true;
}

/** The module's return objects live in its memory; copy them out and free them. */
function plain(key: WasmPublicPreKey): PublicPreKey {
  try {
    return { keyId: key.keyId, publicKey: key.publicKey };
  } finally {
    key.free();
  }
}

function plainSigned(key: WasmSignedPublicPreKey): SignedPublicPreKey {
  try {
    return { keyId: key.keyId, publicKey: key.publicKey, signature: key.signature };
  } finally {
    key.free();
  }
}

type Handlers = {
  [M in MethodName]: (
    current: OpenStore,
    ...args: Methods[M]["args"]
  ) => Methods[M]["result"] | Promise<Methods[M]["result"]>;
};

const handlers: Handlers = {
  generateSignedPreKey: ({ store }) => plainSigned(store.generateSignedPreKey(Date.now())),
  generateKyberPreKeys: ({ store }, count, lastResort) =>
    store.generateKyberPreKeys(count, lastResort, Date.now()).map(plainSigned),
  generatePreKeys: ({ store }, count) => store.generatePreKeys(count).map(plain),
  preKeyCounts: ({ store }) => ({ preKeys: store.preKeyCount(), kyberPreKeys: store.kyberPreKeyCount() }),
  processPreKeyBundle: ({ store }, bundle) => {
    store.processPreKeyBundle(
      bundle.address.name,
      bundle.address.deviceId,
      bundle.registrationId,
      bundle.identityKey,
      bundle.signedPreKey.keyId,
      bundle.signedPreKey.publicKey,
      bundle.signedPreKey.signature,
      bundle.kyberPreKey.keyId,
      bundle.kyberPreKey.publicKey,
      bundle.kyberPreKey.signature,
      bundle.preKey?.keyId,
      bundle.preKey?.publicKey,
      Date.now(),
    );
    return null;
  },
  hasSession: ({ store }, remote: Address) => store.hasSession(remote.name, remote.deviceId, Date.now()),
  encrypt: ({ store }, remote, plaintext) => {
    const message = store.encrypt(remote.name, remote.deviceId, plaintext, Date.now());
    try {
      return { messageType: message.messageType, body: message.body };
    } finally {
      message.free();
    }
  },
  decrypt: ({ store, vault }, remote, message, holdAs) =>
    orHeld(vault, holdAs, () => store.decrypt(remote.name, remote.deviceId, message.messageType, message.body)),
  remoteIdentity: ({ store }, remote) => store.remoteIdentity(remote.name, remote.deviceId) ?? null,
  trustIdentity: ({ store }, remote, identityKey) =>
    store.trustIdentity(remote.name, remote.deviceId, identityKey),
  fingerprint: ({ store }, localId, remoteId, remoteIdentityKey) => {
    const fingerprint = store.fingerprint(localId, remoteId, remoteIdentityKey);
    try {
      return { display: fingerprint.display, scannable: fingerprint.scannable };
    } finally {
      fingerprint.free();
    }
  },
  compareFingerprints: (_current, mine, scanned) => compareFingerprints(mine, scanned),
  createSenderKeyDistributionMessage: ({ store }, distributionId) =>
    store.createSenderKeyDistributionMessage(distributionId),
  processSenderKeyDistributionMessage: ({ store }, sender, message) => {
    store.processSenderKeyDistributionMessage(sender.name, sender.deviceId, message);
    return null;
  },
  groupEncrypt: ({ store }, distributionId, plaintext) => store.groupEncrypt(distributionId, plaintext),
  groupDecrypt: ({ store, vault }, sender, ciphertext, holdAs) =>
    orHeld(vault, holdAs, () => store.groupDecrypt(sender.name, sender.deviceId, ciphertext)),
  release: async ({ vault }, ids) => {
    await vault.release(ids);
    return null;
  },
  setLocalDeviceId: ({ store }, deviceId) => {
    store.setLocalDeviceId(deviceId);
    return { name: store.name, deviceId: store.deviceId };
  },
  sessionCount: ({ store }) => store.sessionCount(),
  appData: ({ store }) => store.appData,
  setAppData: ({ store }, value) => {
    store.setAppData(value);
    return null;
  },
  exportIdentityKeyPair: ({ store }) => store.exportIdentityKeyPair(),
  close: () => {
    shut();
    return null;
  },
  destroy: async ({ vault }) => {
    await vault.destroy();
    shut();
    return null;
  },
};

/**
 * Decrypt; when libsignal says the message was decrypted before and its
 * plaintext is still held under `holdAs`, answer with that. The page lost it
 * (the tab closed before it was stored) and the server delivered it again.
 */
async function orHeld(
  vault: StateVault,
  holdAs: string | undefined,
  decrypt: () => Uint8Array,
): Promise<Uint8Array> {
  try {
    return decrypt();
  } catch (error) {
    if (holdAs !== undefined && toCryptoError(error).code === "duplicate_message") {
      const held = await vault.held(holdAs);
      if (held) return held;
    }
    throw error;
  }
}

/** The plaintext to write with the state: a decrypt's result, under its `holdAs`. */
function holdFor(request: CallRequest, result: unknown): Hold | undefined {
  if (request.method !== "decrypt" && request.method !== "groupDecrypt") return undefined;
  const holdAs = request.args[2];
  if (typeof holdAs !== "string" || !(result instanceof Uint8Array)) return undefined;
  return { id: holdAs, plaintext: result };
}

async function call(request: CallRequest): Promise<unknown> {
  const current = opened;
  if (!current) throw new CryptoError("store_closed", "the store is not open");
  if (!Object.hasOwn(handlers, request.method)) {
    throw new CryptoError("invalid_argument", `unknown method ${String(request.method)}`);
  }
  const handler = handlers[request.method] as (current: OpenStore, ...args: unknown[]) => unknown;
  const result = await handler(current, ...request.args);
  // Durable before the answer leaves: see StateVault.save.
  // A held plaintext goes in the same transaction as the ratchet it advanced.
  if (MUTATING.has(request.method)) await current.vault.save(current.store.exportState(), holdFor(request, result));
  return result;
}

// One call at a time, in arrival order.
let queue: Promise<void> = Promise.resolve();

scope.onmessage = (event) => {
  const request = event.data;
  queue = queue.then(async () => {
    if (request.kind === "module-info") {
      try {
        scope.postMessage({ kind: "module-info", info: await moduleInfo(request.wasmUrl) });
      } catch (error) {
        const { code, message } = toCryptoError(error);
        scope.postMessage({ kind: "module-info-failed", code, message });
      }
      return;
    }
    if (request.kind === "open") {
      try {
        scope.postMessage({ kind: "opened", info: await open(request) });
      } catch (error) {
        const { code, message } = toCryptoError(error);
        scope.postMessage({ kind: "open-failed", code, message });
      }
      return;
    }
    try {
      scope.postMessage({ kind: "result", id: request.id, result: await call(request) });
    } catch (error) {
      const { code, message } = toCryptoError(error);
      scope.postMessage({ kind: "error", id: request.id, code, message });
    }
  });
};
