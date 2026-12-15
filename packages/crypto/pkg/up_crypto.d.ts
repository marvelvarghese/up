/* tslint:disable */
/* eslint-disable */

/**
 * One encrypted 1:1 message.
 */
export class Ciphertext {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    get body(): Uint8Array;
    set body(value: Uint8Array | number[]);
    /**
     * libsignal's `CiphertextMessageType`: 3 is a prekey message (the first
     * messages of a session, which carry the handshake), 2 a normal one.
     */
    messageType: number;
}

/**
 * One device's whole protocol state.
 */
export class CryptoStore {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    /**
     * This device's sender key for a group (a distribution id), created on
     * first use, as the message to send to each member over a 1:1 session.
     */
    createSenderKeyDistributionMessage(distribution: string): Uint8Array;
    /**
     * A linked device (UP4): a fresh store and registration id carrying an
     * existing account identity key pair (`exportIdentityKeyPair`'s bytes).
     */
    static createWithIdentity(name: string, device: number, identity_key_pair: Uint8Array | number[]): CryptoStore;
    /**
     * A new device: a fresh identity key pair and registration id.
     *
     * `name` is whatever names the account (a user id); `deviceId` is
     * 1..=127. Together they are this device's protocol address.
     */
    static create(name: string, device: number): CryptoStore;
    /**
     * Decrypt a message from a remote device. A prekey message (type 3)
     * creates the session and consumes the prekeys it names.
     */
    decrypt(remote_name: string, remote_device: number, message_type: number, body: Uint8Array | number[]): Uint8Array;
    /**
     * Encrypt for a remote device with which a session exists.
     */
    encrypt(remote_name: string, remote_device: number, plaintext: Uint8Array | number[], now_ms: number): Ciphertext;
    /**
     * The serialized identity key pair (public + private) for linking a
     * second device (UP4). Callers must wrap it to the linking device's
     * ephemeral key before it ever leaves the browser.
     */
    exportIdentityKeyPair(): Uint8Array;
    /**
     * Every record this device holds, private keys included, as bytes for
     * `importState`. The caller encrypts them before they touch disk.
     */
    exportState(): Uint8Array;
    /**
     * The safety number between this identity and a remote one.
     *
     * `localId` and `remoteId` are stable identifiers of the two accounts
     * (their user ids, as bytes). Both sides must pass the same pair.
     */
    fingerprint(local_id: Uint8Array | number[], remote_id: Uint8Array | number[], remote_identity_key: Uint8Array | number[]): Fingerprint;
    /**
     * Generate and keep `count` Kyber-1024 prekeys; returns their public
     * halves. A last-resort key survives being used; a one-time key is
     * deleted by the session that consumes it.
     */
    generateKyberPreKeys(count: number, last_resort: boolean, now_ms: number): SignedPublicPreKey[];
    /**
     * Generate and keep `count` one-time EC prekeys; returns their public
     * halves.
     */
    generatePreKeys(count: number): PublicPreKey[];
    /**
     * Generate and keep a signed EC prekey; returns its public half.
     */
    generateSignedPreKey(now_ms: number): SignedPublicPreKey;
    /**
     * Decrypt a group message from a member whose sender key was processed.
     */
    groupDecrypt(sender_name: string, sender_device: number, ciphertext: Uint8Array | number[]): Uint8Array;
    /**
     * Encrypt once for a whole group with this device's sender key.
     */
    groupEncrypt(distribution: string, plaintext: Uint8Array | number[]): Uint8Array;
    /**
     * Whether a session with the remote device exists and can send now.
     */
    hasSession(remote_name: string, remote_device: number, now_ms: number): boolean;
    /**
     * Rebuild a store from `exportState`'s bytes.
     */
    static importState(bytes: Uint8Array | number[]): CryptoStore;
    /**
     * One-time Kyber prekeys not yet consumed (last-resort keys excluded).
     */
    kyberPreKeyCount(): number;
    /**
     * One-time EC prekeys not yet consumed: what tells a client to top up.
     */
    preKeyCount(): number;
    /**
     * Start a session with a remote device from its prekey bundle (PQXDH:
     * X3DH with a Kyber prekey). Verifies both signatures against the
     * bundle's identity key. The first `encrypt` afterwards produces a
     * prekey message.
     *
     * `preKeyId` and `preKeyPublic` are the one-time EC prekey and are both
     * absent when the server had none left.
     */
    processPreKeyBundle(remote_name: string, remote_device: number, registration_id: number, identity_key: Uint8Array | number[], signed_pre_key_id: number, signed_pre_key_public: Uint8Array | number[], signed_pre_key_signature: Uint8Array | number[], kyber_pre_key_id: number, kyber_pre_key_public: Uint8Array | number[], kyber_pre_key_signature: Uint8Array | number[], pre_key_id: number | null | undefined, pre_key_public: Uint8Array | number[] | null | undefined, now_ms: number): void;
    /**
     * Take in a member's sender key, so their group messages can be read.
     */
    processSenderKeyDistributionMessage(sender_name: string, sender_device: number, message: Uint8Array | number[]): void;
    /**
     * The identity key this device currently trusts for a remote device.
     */
    remoteIdentity(remote_name: string, remote_device: number): Uint8Array | undefined;
    /**
     * Sessions this device holds with other devices.
     */
    sessionCount(): number;
    /**
     * Replace the application's record. At most 4096 bytes: it is for a few
     * identifiers, not for messages.
     */
    setAppData(value: string): void;
    /**
     * Give this device the number its server assigned at registration.
     *
     * A store is created before the server has seen it, so it starts with a
     * provisional device id. The number is part of the address every session
     * and sender key is bound to, so it can change only while there are
     * none: afterwards this fails with `invalid_argument`. Setting the id it
     * already has always succeeds.
     */
    setLocalDeviceId(device: number): void;
    /**
     * Accept `identityKey` for a remote device, replacing any other. This is
     * the deliberate step after an `untrusted_identity` error. Returns true
     * when a different key was replaced.
     */
    trustIdentity(remote_name: string, remote_device: number, identity_key: Uint8Array | number[]): boolean;
    /**
     * The application's own record, exported and imported with the keys.
     * Opaque here; empty until `setAppData` is called.
     */
    readonly appData: string;
    readonly deviceId: number;
    /**
     * The public identity key: 33 bytes, what a server stores and a bundle
     * carries.
     */
    readonly identityKey: Uint8Array;
    /**
     * The account name half of this device's address.
     */
    readonly name: string;
    readonly registrationId: number;
}

/**
 * A safety number for two identities.
 */
export class Fingerprint {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Sixty decimal digits, the same on both sides.
     */
    display: string;
    /**
     * The bytes behind the QR code. Each side's are its own; compare with
     * [`compare_fingerprints`].
     */
    get scannable(): Uint8Array;
    /**
     * The bytes behind the QR code. Each side's are its own; compare with
     * [`compare_fingerprints`].
     */
    set scannable(value: Uint8Array | number[]);
}

/**
 * One side of the XX handshake. The initiator writes first.
 */
export class NoiseHandshake {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * The handshake hash: identical on both sides of one handshake.
     */
    handshakeHash(): Uint8Array | undefined;
    /**
     * Ends the handshake; this object is spent afterwards.
     */
    intoTransport(): NoiseTransport;
    isFinished(): boolean;
    /**
     * `static_private`: this phone's 32-byte link key. `prologue`: bytes both
     * sides must agree on (the mesh binds the protocol version and the
     * workspace), or the handshake fails.
     */
    constructor(initiator: boolean, static_private: Uint8Array | number[], prologue: Uint8Array | number[]);
    /**
     * Reads the peer's handshake message and returns its payload.
     */
    readMessage(message: Uint8Array | number[]): Uint8Array;
    /**
     * The peer's static public key, once the handshake has proven it.
     */
    remoteStatic(): Uint8Array | undefined;
    /**
     * The next handshake message, carrying `payload` (encrypted from the
     * second message on; the mesh sends its credential in messages 2 and 3).
     */
    writeMessage(payload: Uint8Array | number[]): Uint8Array;
}

/**
 * The encrypted link after the handshake. Messages must be decrypted in the
 * order they were encrypted (the link is a reliable, ordered channel).
 */
export class NoiseTransport {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    decrypt(ciphertext: Uint8Array | number[]): Uint8Array;
    encrypt(plaintext: Uint8Array | number[]): Uint8Array;
}

/**
 * The public half of a one-time EC prekey, as a server stores it.
 */
export class PublicPreKey {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    keyId: number;
    /**
     * 33 bytes: libsignal's type byte (0x05) and the Curve25519 key.
     */
    get publicKey(): Uint8Array;
    /**
     * 33 bytes: libsignal's type byte (0x05) and the Curve25519 key.
     */
    set publicKey(value: Uint8Array | number[]);
}

/**
 * The public half of a signed EC prekey or a Kyber prekey, with the identity
 * key's signature over `publicKey`.
 */
export class SignedPublicPreKey {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    keyId: number;
    /**
     * EC: 33 bytes. Kyber-1024: 1569 bytes (a type byte and the key).
     */
    get publicKey(): Uint8Array;
    /**
     * EC: 33 bytes. Kyber-1024: 1569 bytes (a type byte and the key).
     */
    set publicKey(value: Uint8Array | number[]);
    get signature(): Uint8Array;
    set signature(value: Uint8Array | number[]);
}

/**
 * True when the scannable fingerprint this device computed and the one it
 * scanned from the other device describe the same pair of identities.
 */
export function compareFingerprints(mine: Uint8Array | number[], scanned: Uint8Array | number[]): boolean;

/**
 * A new Ed25519 key pair for signing what a phone sends into the mesh
 * (up-mesh MS-10: the bridge checks it): 64 bytes, the 32-byte seed then the
 * public key. The seed never leaves the phone.
 */
export function ed25519GenerateKeyPair(): Uint8Array;

/**
 * Signs `message` with the key made from `seed` (Ed25519, RFC 8032).
 */
export function ed25519Sign(seed: Uint8Array | number[], message: Uint8Array | number[]): Uint8Array;

/**
 * Verifies an Ed25519 signature (the mesh credential and the revocation
 * list, both signed by the environment's MESH_SIGNING_KEY). False on any
 * malformed input; never throws.
 */
export function ed25519Verify(public_key: Uint8Array | number[], message: Uint8Array | number[], signature: Uint8Array | number[]): boolean;

/**
 * The libsignal tag this module was built from.
 */
export function libsignalVersion(): string;

/**
 * A new X25519 static key pair for the mesh link: 64 bytes, the private key
 * then the public key. The private half never leaves the phone.
 */
export function noiseGenerateKeyPair(): Uint8Array;

/**
 * The name of the handshake, for logs and tests.
 */
export function noisePattern(): string;

/**
 * Runs once when the module is instantiated: a Rust panic is otherwise an
 * opaque `unreachable` trap, so print what it said first.
 */
export function start(): void;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_ciphertext_free: (a: number, b: number) => void;
    readonly __wbg_cryptostore_free: (a: number, b: number) => void;
    readonly __wbg_fingerprint_free: (a: number, b: number) => void;
    readonly __wbg_get_ciphertext_body: (a: number) => [number, number];
    readonly __wbg_get_ciphertext_messageType: (a: number) => number;
    readonly __wbg_get_fingerprint_display: (a: number) => [number, number];
    readonly __wbg_get_fingerprint_scannable: (a: number) => [number, number];
    readonly __wbg_get_publicprekey_keyId: (a: number) => number;
    readonly __wbg_get_publicprekey_publicKey: (a: number) => [number, number];
    readonly __wbg_get_signedpublicprekey_keyId: (a: number) => number;
    readonly __wbg_get_signedpublicprekey_publicKey: (a: number) => [number, number];
    readonly __wbg_get_signedpublicprekey_signature: (a: number) => [number, number];
    readonly __wbg_noisehandshake_free: (a: number, b: number) => void;
    readonly __wbg_noisetransport_free: (a: number, b: number) => void;
    readonly __wbg_publicprekey_free: (a: number, b: number) => void;
    readonly __wbg_set_ciphertext_body: (a: number, b: number, c: number) => void;
    readonly __wbg_set_ciphertext_messageType: (a: number, b: number) => void;
    readonly __wbg_set_fingerprint_display: (a: number, b: number, c: number) => void;
    readonly __wbg_set_fingerprint_scannable: (a: number, b: number, c: number) => void;
    readonly __wbg_set_publicprekey_keyId: (a: number, b: number) => void;
    readonly __wbg_set_publicprekey_publicKey: (a: number, b: number, c: number) => void;
    readonly __wbg_set_signedpublicprekey_keyId: (a: number, b: number) => void;
    readonly __wbg_set_signedpublicprekey_publicKey: (a: number, b: number, c: number) => void;
    readonly __wbg_set_signedpublicprekey_signature: (a: number, b: number, c: number) => void;
    readonly __wbg_signedpublicprekey_free: (a: number, b: number) => void;
    readonly compareFingerprints: (a: number, b: number, c: number, d: number) => [number, number, number];
    readonly cryptostore_appData: (a: number) => [number, number];
    readonly cryptostore_create: (a: number, b: number, c: number) => [number, number, number];
    readonly cryptostore_createSenderKeyDistributionMessage: (a: number, b: number, c: number) => [number, number, number, number];
    readonly cryptostore_createWithIdentity: (a: number, b: number, c: number, d: number, e: number) => [number, number, number];
    readonly cryptostore_decrypt: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number, number, number];
    readonly cryptostore_deviceId: (a: number) => number;
    readonly cryptostore_encrypt: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number, number];
    readonly cryptostore_exportIdentityKeyPair: (a: number) => [number, number];
    readonly cryptostore_exportState: (a: number) => [number, number, number, number];
    readonly cryptostore_fingerprint: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number, number];
    readonly cryptostore_generateKyberPreKeys: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly cryptostore_generatePreKeys: (a: number, b: number) => [number, number];
    readonly cryptostore_generateSignedPreKey: (a: number, b: number) => [number, number, number];
    readonly cryptostore_groupDecrypt: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number, number];
    readonly cryptostore_groupEncrypt: (a: number, b: number, c: number, d: number, e: number) => [number, number, number, number];
    readonly cryptostore_hasSession: (a: number, b: number, c: number, d: number, e: number) => [number, number, number];
    readonly cryptostore_identityKey: (a: number) => [number, number];
    readonly cryptostore_importState: (a: number, b: number) => [number, number, number];
    readonly cryptostore_kyberPreKeyCount: (a: number) => number;
    readonly cryptostore_name: (a: number) => [number, number];
    readonly cryptostore_preKeyCount: (a: number) => number;
    readonly cryptostore_processPreKeyBundle: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number, p: number, q: number, r: number, s: number, t: number, u: number) => [number, number];
    readonly cryptostore_processSenderKeyDistributionMessage: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly cryptostore_registrationId: (a: number) => number;
    readonly cryptostore_remoteIdentity: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly cryptostore_sessionCount: (a: number) => number;
    readonly cryptostore_setAppData: (a: number, b: number, c: number) => [number, number];
    readonly cryptostore_setLocalDeviceId: (a: number, b: number) => [number, number];
    readonly cryptostore_trustIdentity: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number];
    readonly ed25519GenerateKeyPair: () => [number, number, number, number];
    readonly ed25519Sign: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly ed25519Verify: (a: number, b: number, c: number, d: number, e: number, f: number) => number;
    readonly libsignalVersion: () => [number, number];
    readonly noiseGenerateKeyPair: () => [number, number, number, number];
    readonly noisePattern: () => [number, number];
    readonly noisehandshake_handshakeHash: (a: number) => [number, number];
    readonly noisehandshake_intoTransport: (a: number) => [number, number, number];
    readonly noisehandshake_isFinished: (a: number) => number;
    readonly noisehandshake_new: (a: number, b: number, c: number, d: number, e: number) => [number, number, number];
    readonly noisehandshake_readMessage: (a: number, b: number, c: number) => [number, number, number, number];
    readonly noisehandshake_remoteStatic: (a: number) => [number, number];
    readonly noisehandshake_writeMessage: (a: number, b: number, c: number) => [number, number, number, number];
    readonly noisetransport_decrypt: (a: number, b: number, c: number) => [number, number, number, number];
    readonly noisetransport_encrypt: (a: number, b: number, c: number) => [number, number, number, number];
    readonly start: () => void;
    readonly __wbindgen_exn_store: (a: number) => void;
    readonly __externref_table_alloc: () => number;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __externref_table_dealloc: (a: number) => void;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __externref_drop_slice: (a: number, b: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
