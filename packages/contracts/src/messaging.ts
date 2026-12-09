/**
 * Messaging contract types: devices, prekeys and prekey bundles (up-messenger
 * UP2). Served by `apps/messaging-worker` through the api-edge
 * `messaging-facade`.
 *
 * The server is a key directory. Every key below is a PUBLIC key, or a
 * signature over one, generated in the browser by libsignal; the server does
 * not link libsignal and treats each value as opaque bytes of a known length.
 *
 * Binary values are standard, padded base64 (RFC 4648 §4) on the wire.
 */

// ---------------------------------------------------------------------------
// Limits. The server enforces these; the client reads the same numbers.
// ---------------------------------------------------------------------------

export const MESSAGING_LIMITS = {
  /** Public identity key: 0x05 type byte + 32 bytes. */
  identityKeyBytes: 33,
  /** EC public key (signed and one-time prekeys): 0x05 type byte + 32 bytes. */
  ecPublicKeyBytes: 33,
  /** Kyber1024 public key: 0x08 type byte + 1568 bytes. */
  kyberPublicKeyBytes: 1569,
  /** A signature by the identity key. */
  signatureBytes: 64,
  /** libsignal registration ids are 14-bit and non-zero. */
  minRegistrationId: 1,
  maxRegistrationId: 16380,
  /** Prekey ids are non-zero and fit a signed 32-bit integer. */
  minKeyId: 1,
  maxKeyId: 2147483647,
  /** Keys of one kind in a single upload. */
  maxKeysPerUpload: 200,
  maxDeviceNameLength: 64,
  /** Active devices one member may hold in one workspace. */
  maxActiveDevicesPerMember: 10,
  /** The client uploads more one-time keys when a count falls below this. */
  lowOneTimePreKeyThreshold: 20,
} as const;

/** Error codes this surface adds to the shared set (`@saas/contracts/errors`). */
export const MESSAGING_ERROR_CODES = {
  /** 409: the member's active devices carry a different identity key. */
  IDENTITY_KEY_MISMATCH: "identity_key_mismatch",
  /** 409: the member already has `maxActiveDevicesPerMember` active devices. */
  DEVICE_LIMIT_REACHED: "device_limit_reached",
  /** 409: an uploaded one-time key reuses a key id; nothing was stored. */
  PREKEY_ID_CONFLICT: "prekey_id_conflict",
} as const;

export type MessagingErrorCode = (typeof MESSAGING_ERROR_CODES)[keyof typeof MESSAGING_ERROR_CODES];

// ---------------------------------------------------------------------------
// Keys
// ---------------------------------------------------------------------------

/** An EC one-time prekey. Unsigned. */
export interface OneTimePreKey {
  keyId: number;
  /** base64, 33 bytes. */
  publicKey: string;
}

/** The device's signed EC prekey. */
export interface SignedPreKey {
  keyId: number;
  /** base64, 33 bytes. */
  publicKey: string;
  /** base64, 64 bytes: the identity key's signature over `publicKey`. */
  signature: string;
}

/** A Kyber1024 prekey, one-time or last-resort. Always signed. */
export interface KyberPreKey {
  keyId: number;
  /** base64, 1569 bytes. */
  publicKey: string;
  /** base64, 64 bytes: the identity key's signature over `publicKey`. */
  signature: string;
}

/** Unconsumed one-time keys the server still holds for a device. */
export interface PreKeyCounts {
  oneTime: number;
  kyberOneTime: number;
}

// ---------------------------------------------------------------------------
// Devices
// ---------------------------------------------------------------------------

export interface PublicDevice {
  /** `dev_<32 hex>`. */
  id: string;
  name: string;
  registrationId: number;
  /** base64, 33 bytes. One per member: all their active devices share it. */
  identityKey: string;
  createdAt: string;
  lastSeenAt: string;
  revokedAt: string | null;
}

/** POST /v1/organizations/{org}/devices */
export interface RegisterDeviceRequest {
  /** 1..16380. */
  registrationId: number;
  /** base64, 33 bytes. */
  identityKey: string;
  /** 1..64 characters, e.g. "Chrome on Mac". */
  name: string;
  signedPreKey: SignedPreKey;
  kyberLastResortPreKey: KyberPreKey;
  /** At most 200. */
  oneTimePreKeys: OneTimePreKey[];
  /** At most 200. */
  kyberOneTimePreKeys: KyberPreKey[];
  /**
   * A member has one identity key. Registering a device whose identity key
   * differs from the member's active devices is refused with
   * `409 identity_key_mismatch` unless this is true, in which case the
   * member's other devices in this workspace are revoked in the same write.
   */
  replaceIdentity?: boolean;
}

export interface RegisterDeviceResponse {
  device: PublicDevice;
  /** Devices `replaceIdentity` revoked (`dev_…`); empty otherwise. */
  revokedDeviceIds: string[];
  prekeys: PreKeyCounts;
}

/** GET /v1/organizations/{org}/devices: the caller's own active devices. */
export interface ListDevicesResponse {
  devices: PublicDevice[];
}

/** DELETE /v1/organizations/{org}/devices/{dev} */
export interface RevokeDeviceResponse {
  device: PublicDevice;
}

// ---------------------------------------------------------------------------
// Prekeys
// ---------------------------------------------------------------------------

/** PUT /v1/organizations/{org}/devices/{dev}/prekeys */
export interface ReplenishPreKeysRequest {
  /** More EC one-time keys. At most 200. */
  oneTimePreKeys?: OneTimePreKey[];
  /** More Kyber one-time keys. At most 200. */
  kyberOneTimePreKeys?: KyberPreKey[];
  /** Rotate the signed prekey: replaces the current one. */
  signedPreKey?: SignedPreKey;
  /** Rotate the Kyber last-resort key: replaces the current one. */
  kyberLastResortPreKey?: KyberPreKey;
}

/** The counts after the upload. */
export interface ReplenishPreKeysResponse {
  prekeys: PreKeyCounts;
}

/** GET /v1/organizations/{org}/devices/{dev}/prekeys/count */
export interface PreKeyCountResponse {
  prekeys: PreKeyCounts;
}

// ---------------------------------------------------------------------------
// Bundles
// ---------------------------------------------------------------------------

/** The Kyber key of a bundle, and whether it was the reusable last resort. */
export interface BundleKyberPreKey extends KyberPreKey {
  /** True when the device had no one-time Kyber key left. */
  lastResort: boolean;
}

/** Everything a sender needs to start a session with one device. */
export interface PreKeyBundle {
  /** `dev_<32 hex>`. */
  deviceId: string;
  registrationId: number;
  identityKey: string;
  signedPreKey: SignedPreKey;
  /** Omitted when the device has no EC one-time key left. */
  oneTimePreKey?: OneTimePreKey;
  kyberPreKey: BundleKyberPreKey;
}

/** GET /v1/organizations/{org}/members/{user}/prekey-bundles */
export interface PreKeyBundlesResponse {
  /** The member's subject id (`usr_…`), as given in the path. */
  userId: string;
  /** Every active device of the member: the set a sender must encrypt to. */
  deviceIds: string[];
  /** One bundle per device in `deviceIds`. Each fetch consumes the one-time keys it returns. */
  bundles: PreKeyBundle[];
}
