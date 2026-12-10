export type { SqlExecutor, SqlExecutorResult, SqlRow } from "../d1/executor.js";

// ── Result type ─────────────────────────────────────────────

export type MessagingRepositoryError =
  | { kind: "not_found" }
  /** The member already has an active device with a different identity key. */
  | { kind: "identity_key_mismatch" }
  /** The member already has the maximum number of active devices. */
  | { kind: "device_limit_reached" }
  /** The member has used all 127 device numbers in this workspace; none is ever reused. */
  | { kind: "device_numbers_exhausted" }
  /** An uploaded one-time key reuses a key id the device already used. */
  | { kind: "prekey_conflict" }
  | { kind: "internal"; message: string };

export type MessagingResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: MessagingRepositoryError };

// ── Entities ────────────────────────────────────────────────

export type PreKeyKind = "signed" | "kyber_last_resort" | "one_time" | "kyber_one_time";

/**
 * A registered device. Key material is base64 text exactly as it crossed the
 * API: this package never decodes a key.
 */
export interface Device {
  /** Device UUID (the API's `dev_<32 hex>` with the dashes back in). */
  id: string;
  orgId: string;
  /** The member's subject id (`usr_…`). */
  userId: string;
  /**
   * The device's number among this member's devices in this workspace:
   * 1..127, allocated at registration, never reused after revocation. The
   * client's libsignal address for the device is (userId, deviceNumber).
   */
  deviceNumber: number;
  registrationId: number;
  identityKey: string;
  name: string;
  lastSeenAt: Date;
  revokedAt: Date | null;
  createdAt: Date;
}

/** An EC one-time prekey: unsigned. */
export interface PreKeyInput {
  keyId: number;
  publicKey: string;
}

/** A signed prekey or any Kyber prekey: carries the identity key's signature. */
export interface SignedPreKeyInput extends PreKeyInput {
  signature: string;
}

export interface StoredPreKey {
  keyId: number;
  publicKey: string;
}

export interface StoredSignedPreKey extends StoredPreKey {
  signature: string;
}

/** Unconsumed one-time keys left for a device, by kind. */
export interface PreKeyCounts {
  oneTime: number;
  kyberOneTime: number;
}

/** Everything a sender needs to start a session with one device. */
export interface DeviceBundle {
  device: Device;
  /** Null only if the device somehow has no signed prekey: callers skip it. */
  signedPreKey: StoredSignedPreKey | null;
  /** The EC one-time key consumed for this fetch, or null when none is left. */
  oneTimePreKey: StoredPreKey | null;
  /** The Kyber one-time key consumed for this fetch, or null when none is left. */
  kyberOneTimePreKey: StoredSignedPreKey | null;
  /** The reusable Kyber key, used when `kyberOneTimePreKey` is null. */
  kyberLastResortPreKey: StoredSignedPreKey | null;
}

// ── Inputs ──────────────────────────────────────────────────

export interface RegisterDeviceInput {
  /** New device UUID. */
  id: string;
  orgId: string;
  userId: string;
  registrationId: number;
  identityKey: string;
  name: string;
  signedPreKey: SignedPreKeyInput;
  kyberLastResortPreKey: SignedPreKeyInput;
  oneTimePreKeys: PreKeyInput[];
  kyberOneTimePreKeys: SignedPreKeyInput[];
  /**
   * Revoke the member's other active devices in this workspace in the same
   * atomic batch, so a new identity key can take over. Without it a device
   * whose identity key differs from the member's active devices is refused.
   */
  replaceIdentity: boolean;
  /** Refuse the registration once the member has this many active devices. */
  maxActiveDevices: number;
  now: Date;
}

export interface RegisterDeviceOutput {
  device: Device;
  /** UUIDs of the devices `replaceIdentity` revoked. */
  revokedDeviceIds: string[];
  prekeys: PreKeyCounts;
}

export interface ReplenishPreKeysInput {
  orgId: string;
  userId: string;
  deviceId: string;
  oneTimePreKeys: PreKeyInput[];
  kyberOneTimePreKeys: SignedPreKeyInput[];
  /** Rotate the signed prekey: the new key replaces the current one. */
  signedPreKey?: SignedPreKeyInput | null;
  /** Rotate the Kyber last-resort key: the new key replaces the current one. */
  kyberLastResortPreKey?: SignedPreKeyInput | null;
  /**
   * Also delete this device's one-time keys that were consumed longer ago
   * than this many milliseconds. Omit to prune nothing.
   */
  consumedRetentionMs?: number;
  now: Date;
}

export interface RevokeDeviceOutput {
  device: Device;
  /** False when the device was already revoked: the call changed nothing. */
  newlyRevoked: boolean;
}

export interface ConsumedBundles {
  /** Every active device of the member, oldest first. */
  devices: Device[];
  /** One bundle per active device, in the same order. */
  bundles: DeviceBundle[];
}

// ── Repository ──────────────────────────────────────────────

export interface MessagingRepository {
  registerDevice(input: RegisterDeviceInput): Promise<MessagingResult<RegisterDeviceOutput>>;
  listActiveDevices(orgId: string, userId: string): Promise<MessagingResult<Device[]>>;
  revokeDevice(orgId: string, userId: string, deviceId: string, now: Date): Promise<MessagingResult<RevokeDeviceOutput>>;
  replenishPreKeys(input: ReplenishPreKeysInput): Promise<MessagingResult<PreKeyCounts>>;
  countAvailablePreKeys(orgId: string, userId: string, deviceId: string): Promise<MessagingResult<PreKeyCounts>>;
  /** The active device with this id in the workspace, whoever owns it. */
  findActiveDevice(orgId: string, deviceId: string): Promise<MessagingResult<Device>>;
  /** Stamp `last_seen_at` on an active device the member owns; `not_found` otherwise. */
  touchDevice(orgId: string, userId: string, deviceId: string, now: Date): Promise<MessagingResult<Device>>;
  /**
   * `excludeDeviceId` leaves one device out entirely: it is not listed and
   * none of its keys is consumed. The caller has checked that it may be named.
   */
  consumePreKeyBundles(
    orgId: string,
    userId: string,
    now: Date,
    excludeDeviceId?: string | null,
  ): Promise<MessagingResult<ConsumedBundles>>;
}

// ── Conversations (migration 201) ───────────────────────────

export type ConversationKind = "direct" | "group";
export type ConversationRole = "admin" | "member";

export interface Conversation {
  /** Conversation UUID (the API's `cnv_<32 hex>` with the dashes back in). */
  id: string;
  orgId: string;
  kind: ConversationKind;
  /** Subject id of the member who opened it. */
  createdBy: string;
  createdAt: Date;
}

export interface ConversationMember {
  conversationId: string;
  /** The member's subject id (`usr_…`). */
  userId: string;
  role: ConversationRole;
  joinedAt: Date;
}

/** A conversation and its CURRENT members (nobody who has left). */
export interface ConversationWithMembers {
  conversation: Conversation;
  members: ConversationMember[];
}

export type ConversationRepositoryError =
  /** No such conversation in this workspace, or the caller is not a current member of it. */
  | { kind: "not_found" }
  /** A direct conversation's membership never changes. */
  | { kind: "direct_immutable" }
  /** Only a group's admin may add members or remove someone else. */
  | { kind: "forbidden" }
  /** The change would take the group past its member limit. */
  | { kind: "conversation_full" }
  | { kind: "internal"; message: string };

export type ConversationResult<T> = { ok: true; value: T } | { ok: false; error: ConversationRepositoryError };

export interface CreateConversationInput {
  /**
   * The conversation's UUID. For a direct conversation the caller derives it
   * from the workspace and the two members, which is what makes opening one
   * idempotent: the second insert meets the first one's primary key.
   */
  id: string;
  orgId: string;
  kind: ConversationKind;
  createdBy: string;
  /** Every member, the creator included, with the role each starts with. */
  members: Array<{ userId: string; role: ConversationRole }>;
  now: Date;
}

export interface CreateConversationOutput extends ConversationWithMembers {
  /** False when the conversation already existed and was returned as it is. */
  created: boolean;
}

export interface ConversationPageParams {
  limit: number;
  cursor: { createdAt: string; id: string } | null;
}

export interface ConversationPage {
  items: ConversationWithMembers[];
  nextCursor: { createdAt: string; id: string } | null;
}

export interface UpdateConversationMembersInput {
  orgId: string;
  conversationId: string;
  /** The member making the change. */
  actorId: string;
  add: string[];
  remove: string[];
  maxMembers: number;
  now: Date;
}

export interface UpdateConversationMembersOutput extends ConversationWithMembers {
  /** Who this call actually added (already-current members are not repeated). */
  added: string[];
  /** Who this call actually removed, the actor included when they left. */
  removed: string[];
  /** Who became admin because the last admin left. */
  promoted: string[];
}

/** One active device of a current conversation member. */
export interface ConversationDevice {
  /** Device UUID. */
  id: string;
  userId: string;
  deviceNumber: number;
}

/** What a send has to know, read as one consistent snapshot. */
export interface SendContext extends ConversationWithMembers {
  /** Every active device of every current member, the sender's own included. */
  devices: ConversationDevice[];
}

export interface ConversationRepository {
  createConversation(input: CreateConversationInput): Promise<ConversationResult<CreateConversationOutput>>;
  /** `not_found` unless `userId` is a current member. */
  getConversationForMember(
    orgId: string,
    conversationId: string,
    userId: string,
  ): Promise<ConversationResult<ConversationWithMembers>>;
  /** The member's current conversations, newest first. */
  listConversationsForMember(
    orgId: string,
    userId: string,
    params: ConversationPageParams,
  ): Promise<ConversationResult<ConversationPage>>;
  updateConversationMembers(
    input: UpdateConversationMembersInput,
  ): Promise<ConversationResult<UpdateConversationMembersOutput>>;
  /** `not_found` when the conversation is not in this workspace. Membership is the caller's to check. */
  loadSendContext(orgId: string, conversationId: string): Promise<ConversationResult<SendContext>>;
}
