// SPDX-License-Identifier: AGPL-3.0-only

/** A device's protocol address: the account name and a device id in 1..=127. */
export interface Address {
  name: string;
  deviceId: number;
}

/** The public half of a one-time EC prekey, as a server stores it. */
export interface PublicPreKey {
  keyId: number;
  /** 33 bytes: libsignal's type byte and the Curve25519 key. */
  publicKey: Uint8Array;
}

/** The public half of a signed EC prekey or a Kyber prekey. */
export interface SignedPublicPreKey extends PublicPreKey {
  /** The identity key's signature over `publicKey`. */
  signature: Uint8Array;
}

/**
 * What a server hands out for one device so a session can start: the shape of
 * one `prekey-bundles` entry in design §2.
 */
export interface PreKeyBundle {
  address: Address;
  registrationId: number;
  identityKey: Uint8Array;
  signedPreKey: SignedPublicPreKey;
  /** A one-time Kyber prekey, or the last-resort one when none are left. */
  kyberPreKey: SignedPublicPreKey;
  /** The one-time EC prekey; absent when the server had none left. */
  preKey?: PublicPreKey;
}

/** libsignal's `CiphertextMessageType` for the two 1:1 kinds. */
export const MESSAGE_TYPE = {
  /** A normal double-ratchet message. */
  message: 2,
  /** The first messages of a session: they carry the handshake. */
  preKey: 3,
} as const;

export interface Ciphertext {
  messageType: number;
  body: Uint8Array;
}

export interface Fingerprint {
  /** Sixty decimal digits, the same on both sides. */
  display: string;
  /** The bytes behind the QR code; compare with `compareFingerprints`. */
  scannable: Uint8Array;
}

export interface StoreInfo {
  address: Address;
  registrationId: number;
  /** The public identity key, 33 bytes. */
  identityKey: Uint8Array;
  /** True when this open created the identity; false when it was read back. */
  created: boolean;
  /**
   * The application's record kept with the keys (`setAppData`), as it was
   * when the store opened. Empty for a store that has never been given one.
   */
  appData: string;
  /** The libsignal tag the module was built from. */
  libsignal: string;
}

/** The stable error codes the WebAssembly module and the worker raise. */
export type CryptoErrorCode =
  | "untrusted_identity"
  | "session_not_found"
  | "duplicate_message"
  | "invalid_message"
  | "unknown_prekey"
  | "no_sender_key"
  | "invalid_argument"
  | "invalid_fingerprint"
  | "corrupt_state"
  | "protocol_error"
  | "store_locked"
  | "store_closed"
  | "storage_unavailable"
  | "worker_failed";

const CODES: ReadonlySet<string> = new Set<CryptoErrorCode>([
  "untrusted_identity",
  "session_not_found",
  "duplicate_message",
  "invalid_message",
  "unknown_prekey",
  "no_sender_key",
  "invalid_argument",
  "invalid_fingerprint",
  "corrupt_state",
  "protocol_error",
  "store_locked",
  "store_closed",
  "storage_unavailable",
  "worker_failed",
]);

export class CryptoError extends Error {
  readonly code: CryptoErrorCode;

  constructor(code: CryptoErrorCode, message: string) {
    super(message);
    this.name = "CryptoError";
    this.code = code;
  }
}

/** The module raises `Error("<code>: <detail>")`; split it back apart. */
export function toCryptoError(error: unknown): CryptoError {
  if (error instanceof CryptoError) return error;
  const message = error instanceof Error ? error.message : String(error);
  const split = message.indexOf(": ");
  const code = split > 0 ? message.slice(0, split) : "";
  return CODES.has(code)
    ? new CryptoError(code as CryptoErrorCode, message.slice(split + 2))
    : new CryptoError("worker_failed", message);
}

/**
 * The calls the page can make on a store, by name. One table types both ends
 * of the worker boundary.
 */
export interface Methods {
  generateSignedPreKey: { args: []; result: SignedPublicPreKey };
  generateKyberPreKeys: { args: [count: number, lastResort: boolean]; result: SignedPublicPreKey[] };
  generatePreKeys: { args: [count: number]; result: PublicPreKey[] };
  preKeyCounts: { args: []; result: { preKeys: number; kyberPreKeys: number } };
  processPreKeyBundle: { args: [bundle: PreKeyBundle]; result: null };
  hasSession: { args: [remote: Address]; result: boolean };
  encrypt: { args: [remote: Address, plaintext: Uint8Array]; result: Ciphertext };
  /**
   * With `holdAs`, the plaintext is written in the same transaction as the
   * advanced session, under that id, until `release`: a redelivery of the
   * same ciphertext then answers with it instead of `duplicate_message`.
   */
  decrypt: { args: [remote: Address, message: Ciphertext, holdAs?: string]; result: Uint8Array };
  remoteIdentity: { args: [remote: Address]; result: Uint8Array | null };
  trustIdentity: { args: [remote: Address, identityKey: Uint8Array]; result: boolean };
  fingerprint: {
    args: [localId: Uint8Array, remoteId: Uint8Array, remoteIdentityKey: Uint8Array];
    result: Fingerprint;
  };
  compareFingerprints: { args: [mine: Uint8Array, scanned: Uint8Array]; result: boolean };
  createSenderKeyDistributionMessage: { args: [distributionId: string]; result: Uint8Array };
  processSenderKeyDistributionMessage: { args: [sender: Address, message: Uint8Array]; result: null };
  groupEncrypt: { args: [distributionId: string, plaintext: Uint8Array]; result: Uint8Array };
  /** `holdAs` as for `decrypt`. */
  groupDecrypt: { args: [sender: Address, ciphertext: Uint8Array, holdAs?: string]; result: Uint8Array };
  /** Forget held plaintexts once the page has stored what they carried. */
  release: { args: [ids: string[]]; result: null };
  /**
   * Give this device the number its server assigned. Refused with
   * `invalid_argument` once a session or a sender key exists.
   */
  setLocalDeviceId: { args: [deviceId: number]; result: Address };
  sessionCount: { args: []; result: number };
  appData: { args: []; result: string };
  setAppData: { args: [value: string]; result: null };
  /** Export the identity key pair for device linking (UP4). */
  exportIdentityKeyPair: { args: []; result: Uint8Array };
  /** Release the store's lock; the worker can then be terminated. */
  close: { args: []; result: null };
  /** Delete the stored state and its wrapping key, then close. */
  destroy: { args: []; result: null };
}

export type MethodName = keyof Methods;

/** The methods that change the store, after which the worker persists it. */
export const MUTATING: ReadonlySet<MethodName> = new Set<MethodName>([
  "generateSignedPreKey",
  "generateKyberPreKeys",
  "generatePreKeys",
  "processPreKeyBundle",
  "encrypt",
  "decrypt",
  "trustIdentity",
  "createSenderKeyDistributionMessage",
  "processSenderKeyDistributionMessage",
  "groupEncrypt",
  "groupDecrypt",
  "setLocalDeviceId",
  "setAppData",
]);

export interface OpenRequest {
  kind: "open";
  /** Names the IndexedDB record; one store per (account, device). */
  storeName: string;
  /** Used only when the store does not exist yet. */
  address: Address;
  /** Optional identity key pair when creating a linked second device (UP4). */
  identityKeyPair?: Uint8Array;
  /** Where to fetch the module from; the bundler's own URL when absent. */
  wasmUrl?: string;
  /** How long to wait for another tab to let go of the store. */
  lockTimeoutMs: number;
}

export interface CallRequest<M extends MethodName = MethodName> {
  kind: "call";
  id: number;
  method: M;
  args: Methods[M]["args"];
}

/** Load the module and report what it is, without opening a store. */
export interface ModuleInfoRequest {
  kind: "module-info";
  wasmUrl?: string;
}

/** What the running module is: for an About panel. */
export interface ModuleInfo {
  /** The libsignal tag the module was built from (`libsignalVersion()`). */
  libsignal: string;
  /** The integrity value the module was fetched with: `sha256-<base64>`. */
  wasmIntegrity: string;
}

export type WorkerRequest = OpenRequest | CallRequest | ModuleInfoRequest;

export type WorkerResponse =
  | { kind: "module-info"; info: ModuleInfo }
  | { kind: "module-info-failed"; code: CryptoErrorCode; message: string }
  | { kind: "opened"; info: StoreInfo }
  | { kind: "open-failed"; code: CryptoErrorCode; message: string }
  | { kind: "result"; id: number; result: unknown }
  | { kind: "error"; id: number; code: CryptoErrorCode; message: string };
