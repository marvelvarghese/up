/**
 * Messaging contract types (up-messenger UP2 and UP3): devices, prekeys and
 * prekey bundles; conversations; sending; the device socket and its frames.
 * Served by `apps/messaging-worker` through the api-edge `messaging-facade`.
 *
 * The server is a key directory and a mailbox. Every key below is a PUBLIC
 * key, or a signature over one, generated in the browser by libsignal; every
 * message is ciphertext the browser produced. The server does not link
 * libsignal and treats each value as opaque bytes of a bounded length.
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
  /**
   * Unused one-time keys of one kind (EC, Kyber) a device may have stored. An
   * upload that would pass it stores keys up to it and no further; the app
   * tops up to a hundred, so an honest device is never near it.
   */
  maxStoredOneTimePreKeys: 500,
  maxDeviceNameLength: 64,
  /** Active devices one member may hold in one workspace. */
  maxActiveDevicesPerMember: 10,
  /** Device numbers are libsignal device ids. One is never reused, so a member can register 127 devices per workspace, ever. */
  minDeviceNumber: 1,
  maxDeviceNumber: 127,
  /** The client uploads more one-time keys when a count falls below this. */
  lowOneTimePreKeyThreshold: 20,
  /** A consumed one-time key's row is dropped this long after it was handed out. */
  consumedPreKeyRetentionDays: 7,

  /** Members of a conversation, the creator included. A direct one has exactly two. */
  minConversationMembers: 2,
  maxConversationMembers: 100,
  /** Conversations per page of `GET /conversations`. */
  defaultConversationPageSize: 50,
  maxConversationPageSize: 100,

  /** One envelope's ciphertext, decoded: 64 KiB. Larger payloads are attachments (UP5). */
  maxCiphertextBytes: 65_536,
  /** `type` is one byte, opaque to the server. */
  maxEnvelopeType: 255,
  /** Envelopes in one send: one per recipient device. */
  maxEnvelopesPerSend: 1_000,
  /** The whole send request body, as JSON: 4 MiB. */
  maxSendBodyBytes: 4_194_304,
  /** Envelope ids in one ack, over HTTP or as a socket frame. */
  maxAckIds: 1_000,
  /** An envelope nobody acknowledged is dropped after this many days. */
  envelopeRetentionDays: 30,
  /** Stored envelopes per mailbox; past it the oldest are dropped first. */
  maxPendingEnvelopesPerMailbox: 10_000,
  /** Stored ciphertext per mailbox, in bytes (32 MiB); past it the oldest are dropped first. */
  maxPendingBytesPerMailbox: 33_554_432,
  /**
   * One sender's share of a mailbox: a quarter of each cap. Past it that
   * sender's own oldest envelopes are dropped first, so one member cannot
   * push out what the others have waiting.
   */
  maxPendingEnvelopesPerSender: 2_500,
  maxPendingBytesPerSender: 8_388_608,
  /**
   * Envelopes a mailbox has sent down a socket and not yet seen acknowledged.
   * A backlog longer than this goes out in pages, the next as the device
   * acknowledges the last.
   */
  backlogPageSize: 500,
  /** A socket ticket is good for one connection within this many seconds. */
  socketTicketTtlSeconds: 30,
  /** A frame a client sends down the socket, in UTF-16 code units. */
  maxClientFrameLength: 65_536,
} as const;

/** Error codes this surface adds to the shared set (`@saas/contracts/errors`). */
export const MESSAGING_ERROR_CODES = {
  /** 409: the member's active devices carry a different identity key. */
  IDENTITY_KEY_MISMATCH: "identity_key_mismatch",
  /** 409: the member already has `maxActiveDevicesPerMember` active devices. */
  DEVICE_LIMIT_REACHED: "device_limit_reached",
  /** 409: the member has used all 127 device numbers in this workspace; none is ever reused. */
  DEVICE_NUMBERS_EXHAUSTED: "device_numbers_exhausted",
  /** 409: an uploaded one-time key reuses a key id; nothing was stored. */
  PREKEY_ID_CONFLICT: "prekey_id_conflict",
  /** 409: the envelopes do not cover exactly the conversation's devices; nothing was stored. */
  DEVICE_LIST_MISMATCH: "device_list_mismatch",
  /** 403: `senderDeviceId` is not an active device of the caller. */
  SENDER_DEVICE_INVALID: "sender_device_invalid",
  /** 409: a direct conversation's two members never change. */
  DIRECT_CONVERSATION_IMMUTABLE: "direct_conversation_immutable",
  /** 409: the change would take the conversation past `maxConversationMembers`. */
  CONVERSATION_FULL: "conversation_full",
  /** 409: the role change would leave the group without an admin (up-groups GR-1). */
  LAST_ADMIN: "last_admin",
  /** 502: some recipient mailboxes did not take their envelope; see `details`. */
  DELIVERY_INCOMPLETE: "delivery_incomplete",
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
  /** `dev_<32 hex>`. The server's id for the device: routes and mailboxes use it. */
  id: string;
  /**
   * 1..127: the device's number among its member's devices in this workspace,
   * allocated by the server at registration. It is the libsignal device id:
   * a client addresses this device as (member's subject id, deviceNumber).
   * Never reused, even after the device is revoked.
   */
  deviceNumber: number;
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

/** A device by both of its names: the server's id and the libsignal device number. */
export interface DeviceRef {
  /** `dev_<32 hex>`. */
  deviceId: string;
  /** 1..127. */
  deviceNumber: number;
}

/** The Kyber key of a bundle, and whether it was the reusable last resort. */
export interface BundleKyberPreKey extends KyberPreKey {
  /** True when the device had no one-time Kyber key left. */
  lastResort: boolean;
}

/** Everything a sender needs to start a session with one device. */
export interface PreKeyBundle {
  /** `dev_<32 hex>`. */
  deviceId: string;
  /** 1..127: the libsignal device id (see `PublicDevice.deviceNumber`). */
  deviceNumber: number;
  registrationId: number;
  identityKey: string;
  signedPreKey: SignedPreKey;
  /** Omitted when the device has no EC one-time key left. */
  oneTimePreKey?: OneTimePreKey;
  kyberPreKey: BundleKyberPreKey;
}

/**
 * GET /v1/organizations/{org}/members/{user}/prekey-bundles
 *
 * `?excludeDevice=dev_…` leaves one device out of the answer and spends none
 * of its keys. It is accepted only when `{user}` is the caller and the device
 * is one of their own active devices: a member reaching their OTHER devices
 * names the device that is asking. Anything else answers 422 or 404 and
 * spends nothing.
 */
export interface PreKeyBundlesResponse {
  /** The member's subject id (`usr_…`), as given in the path. */
  userId: string;
  /** Every active device of the member: the set a sender must encrypt to. */
  deviceIds: string[];
  /** The same set, each with its device number. */
  devices: DeviceRef[];
  /** One bundle per device in `deviceIds`. Each fetch consumes the one-time keys it returns. */
  bundles: PreKeyBundle[];
}

// ---------------------------------------------------------------------------
// Conversations (UP3)
// ---------------------------------------------------------------------------

export type ConversationKind = "direct" | "group";
export type ConversationRole = "admin" | "member";

export interface ConversationMember {
  /** The member's subject id (`usr_…`). */
  userId: string;
  /** Always `member` in a direct conversation. */
  role: ConversationRole;
  joinedAt: string;
}

/**
 * A conversation. It has no title: a group's name is encrypted client state,
 * carried in messages, and the server never learns it.
 */
export interface PublicConversation {
  /** `cnv_<32 hex>`. */
  id: string;
  kind: ConversationKind;
  /** The subject id of the member who opened it. */
  createdBy: string;
  createdAt: string;
  /** Current members only; someone who left or was removed is not listed. */
  members: ConversationMember[];
}

/**
 * POST /v1/organizations/{org}/conversations
 *
 * `direct` is idempotent: the same two members always get the same
 * conversation back (200 when it existed, 201 when this call opened it).
 * `group` makes the caller its admin; the caller plus `userIds` must come to
 * 2..100 distinct members. Everyone named must be an active member of the
 * workspace: otherwise a direct request answers 404 and a group request 422,
 * and neither says which id was the problem.
 */
export type CreateConversationRequest =
  | { kind: "direct"; userId: string }
  | { kind: "group"; userIds: string[] };

export interface ConversationResponse {
  conversation: PublicConversation;
}

/** GET /v1/organizations/{org}/conversations?limit=&cursor= : newest first. */
export interface ListConversationsResponse {
  conversations: PublicConversation[];
}

/**
 * PUT /v1/organizations/{org}/conversations/{cnv}/members
 *
 * A group admin adds and removes members. Any member may put their own id in
 * `remove` to leave. When the last admin leaves, the longest-standing
 * remaining member becomes admin. A direct conversation answers
 * `409 direct_conversation_immutable`.
 */
export interface UpdateConversationMembersRequest {
  add?: string[];
  remove?: string[];
}

/**
 * PUT /v1/organizations/{org}/conversations/{cnv}/roles (up-groups GR-1)
 *
 * An admin of a group makes members admins (`promote`) and admins plain
 * members again (`demote`, which may name the caller: stepping down). Every
 * id must name a current member of the group. A change that would leave the
 * group without an admin is refused with `409 last_admin`, so the last admin
 * names another in the same call. Answers the conversation, as it is now.
 */
export interface UpdateConversationRolesRequest {
  promote?: string[];
  demote?: string[];
}

/**
 * A group's invite link (up-groups GR-3), as an admin of the group reads it:
 * `GET`, `PUT` (make, or reset: the old token stops working) and `DELETE`
 * `/v1/organizations/{org}/conversations/{cnv}/invite`.
 *
 * The token is the secret half of the link. The link's other half, the
 * group's name, is put in the link's fragment by the admin's device and
 * never reaches the server.
 */
export interface ConversationInvite {
  /** `cnv_<32 hex>`. */
  conversationId: string;
  /** 16 random bytes as 22 base64url characters. */
  token: string;
  /** The admin who made or last reset it (`usr_…`). */
  createdBy: string;
  createdAt: string;
}

export interface ConversationInviteResponse {
  invite: ConversationInvite;
}

/** `GET …/invite`: the link, or null when the group has none (not an error: most groups have none). */
export interface GetConversationInviteResponse {
  invite: ConversationInvite | null;
}

/**
 * POST /v1/organizations/{org}/conversations/{cnv}/join (up-groups GR-3)
 *
 * A member of the workspace joins a group with its invite link's token. A
 * wrong token, a group without a link and an id that names nothing are the
 * same 404. Answers the conversation, with the caller in it.
 */
export interface JoinConversationRequest {
  token: string;
}

// ---------------------------------------------------------------------------
// Sending (UP3)
// ---------------------------------------------------------------------------

/** One recipient device's copy of a message. */
export interface OutgoingEnvelope {
  /** `dev_<32 hex>`. */
  deviceId: string;
  /** 0..255. The client's own tag (prekey message, message, …): the server stores it and nothing more. */
  type: number;
  /** Canonical padded base64, at most 64 KiB decoded, not empty. */
  ciphertext: string;
  /**
   * The sender's client says this message mentions the member this device
   * belongs to (up-flow FL-2): its push is sent even if that member has the
   * conversation muted. The server cannot check it and learns nothing else
   * from it. Ignored on ephemeral and own-devices sends.
   */
  mention?: boolean;
}

/**
 * POST /v1/organizations/{org}/conversations/{cnv}/messages
 *
 * ALL OR NOTHING AGAINST THE DEVICE LIST. `envelopes` must name exactly every
 * active device of every current member of the conversation, the sender's own
 * other devices included and `senderDeviceId` left out. Anything else answers
 * `409 device_list_mismatch` (see `DeviceListMismatchDetails`) and stores
 * nothing. A conversation member who is no longer a member of the workspace
 * has no devices as far as this rule goes.
 */
export interface SendMessageRequest {
  /** One of the caller's own active devices: `dev_<32 hex>`. */
  senderDeviceId: string;
  envelopes: OutgoingEnvelope[];
  /**
   * Push to the devices that have a socket open right now and store nothing
   * (typing indicators). An ephemeral envelope has no id and is never acked.
   */
  ephemeral?: boolean;
  /**
   * A note from one of the member's devices to their other devices only
   * (up-flow FL-1: a chat deleted, pinned, archived or marked unread on one
   * device). The envelopes must then name exactly the caller's OTHER active
   * devices, nobody else gets anything, and no push is sent. Cannot be
   * combined with `ephemeral`.
   */
  ownDevicesOnly?: boolean;
  /**
   * This send starts a call (up-calls CL-4, the `offer`). A device of the
   * OTHER member that has no socket open gets a call push in place of the
   * ordinary one, so the phone rings; the caller's own other devices get no
   * push at all. The server cannot check it and learns from it exactly this:
   * that the envelope begins a call. It cannot be combined with `ephemeral`
   * or `ownDevicesOnly`. One member can cause at most
   * `CALL_PUSH_LIMITS.perSenderPerWindow` call pushes to one device in
   * `windowSeconds`; past that the device gets the ordinary push.
   */
  call?: boolean;
}

export interface SentEnvelope {
  deviceId: string;
  /** `env_<32 hex>`: ordered within that device's mailbox. */
  id: string;
}

export interface SendMessageResponse {
  /** The server's timestamp for this send; each stored envelope carries it as `receivedAt`. */
  sentAt: string;
  /** One per stored envelope. Empty for an ephemeral send. */
  envelopes: SentEnvelope[];
  /**
   * Devices that were revoked between the device-list check and delivery.
   * Their envelope was dropped, which is what revoking a device means.
   */
  dropped: string[];
}

export interface DeviceListEntry {
  userId: string;
  deviceId: string;
  /** 1..127: with `userId`, the device's libsignal address. */
  deviceNumber: number;
}

/** `error.details` of `409 device_list_mismatch`. */
export interface DeviceListMismatchDetails {
  /** The set to encrypt to: every active device of every current member, minus the sending device. */
  devices: DeviceListEntry[];
  /** In `devices` but not in the request. */
  missing: string[];
  /** In the request but not in `devices`: revoked, someone else's, or the sending device itself. */
  extra: string[];
}

/** `error.details` of `502 delivery_incomplete`. A retry re-sends to every device. */
export interface DeliveryIncompleteDetails {
  delivered: SentEnvelope[];
  failed: string[];
}

// ---------------------------------------------------------------------------
// The device socket (UP3)
// ---------------------------------------------------------------------------

/**
 * POST /v1/organizations/{org}/devices/{dev}/socket-tickets
 *
 * A browser cannot put an `Authorization` header on a WebSocket, and the
 * session is a bearer token, not a cookie. So the device's owner asks for a
 * ticket over an authenticated request and presents it once, within
 * `socketTicketTtlSeconds`, as a WebSocket subprotocol:
 *
 *   new WebSocket(url, [MAILBOX_SUBPROTOCOL, MAILBOX_TICKET_SUBPROTOCOL_PREFIX + ticket])
 *
 * The ticket is bound to the account, the workspace and the device. It never
 * appears in a URL, and the server keeps only its SHA-256.
 */
export interface SocketTicketResponse {
  /** 43 base64url characters. Single use. */
  ticket: string;
  expiresAt: string;
}

/** The subprotocol the server selects. A client must offer it. */
export const MAILBOX_SUBPROTOCOL = "up.v1";
/** The subprotocol that carries the ticket: this prefix, then the ticket. Never echoed back. */
export const MAILBOX_TICKET_SUBPROTOCOL_PREFIX = "up.ticket.";

/** The version every frame carries as `v`. */
export const MAILBOX_FRAME_VERSION = 1;

/** Why the server closed the socket. */
export const MAILBOX_CLOSE_CODES = {
  /** The same device opened a newer connection: one live socket per device. */
  REPLACED: 4001,
  /** The device was revoked; its mailbox is empty and stays closed. */
  REVOKED: 4002,
} as const;

/** POST /v1/organizations/{org}/devices/{dev}/acks */
export interface AckEnvelopesRequest {
  /** `env_<32 hex>` ids, at most `maxAckIds`. Unknown ids are ignored. */
  ids: string[];
}

export interface AckEnvelopesResponse {
  /** How many stored envelopes the ack deleted. */
  acked: number;
}

/** An envelope as a recipient device receives it. */
export interface ReceivedEnvelope {
  /** `env_<32 hex>`. Strictly increasing within one device's mailbox, in the order envelopes arrived. */
  id: string;
  /** `cnv_<32 hex>`. */
  conversationId: string;
  senderUserId: string;
  senderDeviceId: string;
  /** 1..127: with `senderUserId`, the sending device's libsignal address. */
  senderDeviceNumber: number;
  type: number;
  /** Base64: exactly the bytes the sender supplied. */
  ciphertext: string;
  receivedAt: string;
}

/** An ephemeral envelope: no id, never stored, never acked. */
export type EphemeralEnvelope = Omit<ReceivedEnvelope, "id" | "receivedAt"> & { sentAt: string };

/**
 * FRAMES, version 1. Every frame is one JSON text message with `v: 1` and a
 * `type`. Binary messages are not part of the protocol.
 *
 * Server to client:
 *   hello      first frame of every connection: the device, and how many
 *              stored envelopes follow before anything new.
 *   envelope   a stored envelope. On connect the server sends every stored
 *              envelope, oldest first; after that, each as it arrives. It is
 *              sent again on every connection until it is acked, so a client
 *              drops ids it has already processed.
 *   ephemeral  an envelope that was never stored. Do not ack it.
 *   pong       the answer to `ping`.
 *   error      the last client frame was refused; the socket stays open.
 *
 * Client to server:
 *   ack        delete these envelopes from the mailbox. Same effect as the
 *              HTTP ack route. No reply.
 *   ping       keepalive. Send exactly `MAILBOX_PING_FRAME` and the runtime
 *              answers `MAILBOX_PONG_FRAME` without waking the mailbox.
 *
 * A CLIENT SENDS A PING AS SOON AS IT HAS `hello`, and then every 30 seconds
 * or so. The first one is not only a keepalive. Under workerd (observed
 * locally with 1.20261006; not checked on Cloudflare's network), when the
 * SERVER closes a socket on which the client has never sent a frame, the
 * client receives the Close frame and answers it, but the transport is not
 * torn down, so the browser's `close` event waits for its own timeout. Once
 * the client has sent any frame, a server close (`MAILBOX_CLOSE_CODES`)
 * completes at once.
 *
 * A device never sends an envelope down the socket: sending is the HTTP
 * route, which is where the device-list rule is enforced.
 */
export type MailboxServerFrame =
  | { v: 1; type: "hello"; deviceId: string; pending: number }
  | { v: 1; type: "envelope"; envelope: ReceivedEnvelope }
  | { v: 1; type: "ephemeral"; envelope: EphemeralEnvelope }
  | { v: 1; type: "pong" }
  | { v: 1; type: "error"; code: "invalid_frame" | "unsupported_version" | "frame_too_large"; message: string };

export type MailboxClientFrame = { v: 1; type: "ack"; ids: string[] } | { v: 1; type: "ping" };

/** The exact text of a ping the runtime answers on its own. */
export const MAILBOX_PING_FRAME = '{"v":1,"type":"ping"}';
export const MAILBOX_PONG_FRAME = '{"v":1,"type":"pong"}';

// ---------------------------------------------------------------------------
// Status (up-messenger UP7): updates that disappear after 24 hours
// ---------------------------------------------------------------------------
//
// A Status item is END-TO-END ENCRYPTED. The author's browser encrypts the
// item (text on a background colour, or one image) under a fresh random key
// and posts only the ciphertext here. The key reaches viewers through the
// EXISTING pairwise message path: the client sends each member device an
// ordinary envelope (POST …/conversations/{cnv}/messages) whose plaintext
// carries the status id and its key. The server never sees a key, a kind, a
// caption or a colour, and it keeps no record of who has viewed what: "viewed
// by" travels from viewer to author as another encrypted message.
//
// The audience is every active member of the workspace. Items expire 24 hours
// after they were posted and are never served after that.

export const STATUS_LIMITS = {
  /** One item's ciphertext, decoded: 700 KiB (an image of at most 512 KiB, plus overhead). */
  maxCiphertextBytes: 716_800,
  /** The whole post body, as JSON. */
  maxPostBodyBytes: 1_048_576,
  /** Live items one member may hold in one workspace. */
  maxActivePerAuthor: 30,
  /** An item is served for this long after it was posted, and then deleted. */
  ttlSeconds: 86_400,
} as const;

/** Error codes the Status routes add. */
export const STATUS_ERROR_CODES = {
  /** 409: the author already holds `STATUS_LIMITS.maxActivePerAuthor` live items here. */
  STATUS_LIMIT_REACHED: "status_limit_reached",
  /** 403: `authorDeviceId` is not an active device of the caller in this workspace. */
  AUTHOR_DEVICE_INVALID: "author_device_invalid",
} as const;

/** `POST /v1/organizations/{org}/status` */
export interface CreateStatusRequest {
  /** `dev_<32 hex>`: the caller's device that encrypted the item and is sending its key. */
  authorDeviceId: string;
  /** Standard padded base64 of 1 byte to `STATUS_LIMITS.maxCiphertextBytes`. */
  ciphertext: string;
}

export interface CreateStatusResponse {
  status: {
    /** `sts_<32 hex>`. */
    id: string;
    createdAt: string;
    expiresAt: string;
  };
}

/** One live item, without its ciphertext. */
export interface StatusItemSummary {
  /** `sts_<32 hex>`. */
  id: string;
  authorUserId: string;
  /** `dev_<32 hex>`. */
  authorDeviceId: string;
  createdAt: string;
  expiresAt: string;
  /** Decoded ciphertext length in bytes. */
  size: number;
}

/** `GET /v1/organizations/{org}/status`: every live item of every active member, newest first. */
export interface ListStatusResponse {
  items: StatusItemSummary[];
}

/** `GET /v1/organizations/{org}/status/{id}` */
export interface StatusItemResponse {
  item: StatusItemSummary & {
    /** Base64: exactly the bytes the author posted. */
    ciphertext: string;
  };
}

/** `DELETE /v1/organizations/{org}/status/{id}` (the author only). */
export interface DeleteStatusResponse {
  status: { id: string; deleted: true };
}

// ---------------------------------------------------------------------------
// Device linking (UP4)
// ---------------------------------------------------------------------------

export const DEVICE_LINK_LIMITS = {
  /** P-256 uncompressed public key: 0x04 + 32 + 32 = 65 bytes. */
  ephemeralPublicKeyBytes: 65,
  /** Wrapped IdentityKeyPair ciphertext (12-byte IV + AES-GCM ciphertext), max 1024 bytes. */
  maxWrappedIdentityBytes: 1024,
  /** Link code TTL in seconds (5 minutes). */
  ttlSeconds: 300,
} as const;

export type DeviceLinkStatus = "pending" | "approved";

export interface PublicDeviceLink {
  /** 8-character code formatted `XXXX-XXXX` (unambiguous uppercase alphanumeric). */
  code: string;
  deviceName: string;
  /** Linking browser's ephemeral P-256 public key (65 bytes, base64). */
  ephemeralPublicKey: string;
  status: DeviceLinkStatus;
  /** Set once approved: approving device's ephemeral P-256 public key (65 bytes, base64). */
  approverEphemeralPublicKey: string | null;
  /** Set once approved: AES-256-GCM wrapped IdentityKeyPair (base64). Opaque to the server. */
  wrappedIdentity: string | null;
  createdAt: string;
  expiresAt: string;
  approvedAt: string | null;
}

/** `POST /v1/organizations/{org}/devices/links` */
export interface CreateDeviceLinkRequest {
  /** Linking browser's ephemeral P-256 public key (65 bytes, base64). */
  ephemeralPublicKey: string;
  /** 1..64 characters, e.g. "Chrome on macOS". */
  deviceName: string;
}

export interface DeviceLinkResponse {
  link: PublicDeviceLink;
}

/** `POST /v1/organizations/{org}/devices/links/{code}/approve` */
export interface ApproveDeviceLinkRequest {
  /** Approving device's ephemeral P-256 public key (65 bytes, base64). */
  approverEphemeralPublicKey: string;
  /** AES-256-GCM wrapped IdentityKeyPair (base64). */
  wrappedIdentity: string;
}

export interface DeleteDeviceLinkResponse {
  deleted: boolean;
}

// ---------------------------------------------------------------------------
// Web Push (UP5): content-free wake-up notifications
// ---------------------------------------------------------------------------

export const PUSH_LIMITS = {
  maxEndpointLength: 2048,
  /** Base64url P-256 public key (65 bytes -> 87-88 chars). */
  maxP256dhLength: 160,
  /** Base64url 16-byte auth secret (~22-24 chars). */
  maxAuthLength: 64,
  /** Web Push TTL in seconds (24 hours). */
  ttlSeconds: 86_400,
} as const;

/** `GET /v1/organizations/{org}/push/config` */
export interface PushConfigResponse {
  enabled: boolean;
  /** Base64url uncompressed P-256 VAPID applicationServerKey, or null when VAPID secrets are not configured. */
  vapidPublicKey: string | null;
}

/** `PUT /v1/organizations/{org}/devices/{dev}/push-subscription` */
export interface PutPushSubscriptionRequest {
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
}

export interface PutPushSubscriptionResponse {
  subscribed: true;
  updatedAt: string;
}

/** `DELETE /v1/organizations/{org}/devices/{dev}/push-subscription` */
export interface DeletePushSubscriptionResponse {
  deleted: boolean;
}

// ── Attachments (up-messenger UP5) ──────────────────────────
//
// END-TO-END ENCRYPTED. The sender's browser seals a file (image, document,
// voice note) under a fresh AES-256-GCM key and uploads only the ciphertext,
// as the raw request body. The key, the file's name, type and size travel
// inside the Signal-encrypted message, never to this API. The server stores
// opaque bytes in R2 under an unguessable id and serves them back to any
// active member of the workspace.

/**
 * Phone-to-phone transfer of a chat backup (up-backup BK-4). The new device
 * opens a slot and shows its id with a key in a QR code; the old device seals
 * its history under that key and puts it in the slot; the new device takes
 * it once. The server holds ciphertext only, for at most 15 minutes.
 */
export const BACKUP_TRANSFER_LIMITS = {
  maxBytes: 32 * 1024 * 1024,
  ttlSeconds: 15 * 60,
} as const;

export const BACKUP_TRANSFER_ERROR_CODES = {
  /** The slot is open but the other device hasn't sent yet: ask again. */
  WAITING: "transfer_waiting",
  TOO_LARGE: "transfer_too_large",
  ALREADY_SENT: "transfer_already_sent",
} as const;

export interface BackupTransferSlot {
  id: string;
  expiresAt: string;
}

export const ATTACHMENT_LIMITS = {
  /** The largest file a member may send: 25 MiB of plaintext. */
  maxPlaintextBytes: 25 * 1024 * 1024,
  /** The largest ciphertext the server stores: the file, a 12-byte IV, a 16-byte tag, and padding to 4 KiB. */
  maxCiphertextBytes: 25 * 1024 * 1024 + 4096 + 28,
} as const;

export const ATTACHMENT_ERROR_CODES = {
  /** 413: the upload is larger than `ATTACHMENT_LIMITS.maxCiphertextBytes`. Nothing was stored. */
  ATTACHMENT_TOO_LARGE: "attachment_too_large",
  /** 411: the upload did not state its Content-Length. Nothing was stored. */
  ATTACHMENT_LENGTH_REQUIRED: "attachment_length_required",
  /** 503: this environment has no attachment storage (no R2 bucket bound). */
  ATTACHMENTS_UNAVAILABLE: "attachments_unavailable",
} as const;

/** `POST /v1/organizations/{org}/attachments` — body: the ciphertext, `application/octet-stream`. */
export interface CreateAttachmentResponse {
  /** `att_<32 hex>`. */
  id: string;
  /** Stored bytes. */
  size: number;
}

// ── Mesh (up-mesh MS-4) ─────────────────────────────────────
//
// Offline, phones cannot ask the server who is a member. They ask while
// online and carry the answer: a MESH CREDENTIAL per device, signed by the
// environment's mesh signing key (Ed25519), and an OFFLINE PACK with the
// public keys a phone needs to start a session with any device of the
// workspace, plus the devices revoked recently. Design: specs/epics/up-mesh.

export const MESH_LIMITS = {
  /** How long a credential is accepted by peers. */
  credentialLifetimeDays: 14,
  /** A Noise static public key (X25519): 32 bytes, base64. */
  linkKeyBytes: 32,
  /** How far back the pack's revocation list reaches: a credential's lifetime, plus a day. */
  revocationWindowDays: 15,
} as const;

export const MESH_ERROR_CODES = {
  /** No mesh signing key is configured in this environment: the mesh is off. */
  unavailable: "mesh_unavailable",
} as const;

/** A device's request for a credential: the Noise static public key it will prove in each link handshake. */
export interface IssueMeshCredentialRequest {
  /** base64 (standard, padded) of the 32-byte X25519 public key. */
  linkKey: string;
  /**
   * base64 of the device's 32-byte Ed25519 public key for signing what it
   * sends into the mesh (MS-10). Without one, a bridge cannot carry its
   * envelopes to the server.
   */
  signKey?: string;
}

/**
 * What a credential says. Signed as the exact UTF-8 bytes of `payload` in
 * `MeshCredential` (base64url of this object's JSON), so a verifier never
 * re-serialises anything.
 */
export interface MeshCredentialClaims {
  v: 1;
  /** The workspace, as its public id (`org_…`). Peers compare it for equality. */
  org: string;
  /** The member (`usr_…`). */
  user: string;
  /** The device (`dev_…`). */
  device: string;
  /** The device's libsignal identity public key, base64 (33 bytes). */
  identityKey: string;
  /** The device's Noise static public key, base64 (32 bytes). */
  linkKey: string;
  /** Signing key id (see `MeshSigningKey.keyId`). */
  kid: string;
  /** Seconds since the epoch. */
  iat: number;
  exp: number;
}

export interface MeshCredential {
  /** base64url (no padding) of the UTF-8 JSON of `MeshCredentialClaims`. The signed bytes are this string's ASCII. */
  payload: string;
  /** base64url (no padding) of the 64-byte Ed25519 signature over `payload`. */
  signature: string;
  /** The claims, decoded, for the caller's convenience. Peers verify `payload`, never this. */
  claims: MeshCredentialClaims;
}

export interface MeshSigningKey {
  keyId: string;
  /** base64 (standard, padded) of the raw 32-byte Ed25519 public key. */
  publicKey: string;
}

/** A device's public keys for a session started offline: no one-time prekey (design §5). */
export interface OfflinePackDevice {
  userId: string;
  deviceId: string;
  deviceNumber: number;
  registrationId: number;
  identityKey: string;
  signedPreKey: SignedPreKey;
  kyberLastResortPreKey: KyberPreKey;
}

/** The server-signed list of devices revoked recently; phones gossip it to each other (risk MS-C). */
export interface MeshRevocationClaims {
  v: 1;
  org: string;
  kid: string;
  iat: number;
  /** `dev_…` ids. */
  devices: string[];
}

export interface MeshRevocationList {
  payload: string;
  signature: string;
  claims: MeshRevocationClaims;
}

export interface OfflinePackResponse {
  /** The workspace's public id, as credentials name it. */
  org: string;
  generatedAt: string;
  signingKeys: MeshSigningKey[];
  devices: OfflinePackDevice[];
  revocations: MeshRevocationList;
}

// ---------------------------------------------------------------------------
// The bridge (up-mesh MS-10)
// ---------------------------------------------------------------------------

export const MESH_BRIDGE_LIMITS = {
  /** Packets in one bridge request. */
  maxPackets: 50,
  /**
   * Bridged packets accepted from one sending device a minute, whoever
   * carries them: what its account may send through the server (the
   * `messaging_send` account cap). Past it the answer is `retry`.
   */
  perSenderPerMinute: 600,
  /** An Ed25519 public key, raw. */
  signKeyBytes: 32,
} as const;

/**
 * One envelope that travelled the offline mesh, as a phone with signal hands
 * it to the server on its sender's behalf. Everything the sender signed, plus
 * the packet's recipient hint and time: the server works out the recipient
 * device from the hint (the carrier never learns who it is for).
 */
export interface MeshBridgePacket {
  /** base64 of the packet's 16-byte recipient hint. */
  hint: string;
  /** The packet's `created` (seconds): which days' hints to try. */
  created: number;
  conversationId: string;
  senderUserId: string;
  senderDeviceId: string;
  senderDeviceNumber: number;
  type: number;
  /** base64, exactly the bytes the sender encrypted. */
  ciphertext: string;
  sentAt: string;
  /** base64url of the sender's Ed25519 signature over `meshEnvelopeSigningText`. */
  signature: string;
}

/** POST /v1/organizations/{org}/mesh/bridge */
export interface MeshBridgeRequest {
  packets: MeshBridgePacket[];
}

export type MeshBridgeOutcome =
  | "delivered"
  /** Signature, credential or sender not acceptable: the carrier should drop it. */
  | "refused"
  /** The recipient's mailbox could not be reached: try again later. */
  | "retry";

export interface MeshBridgeResponse {
  /** One per packet, in order. */
  results: MeshBridgeOutcome[];
}

/**
 * The exact text a sender signs for each envelope it puts into the mesh, and
 * the server rebuilds to check it: the workspace, the conversation, the
 * sending device, the recipient hint (hex), the message type, the time and
 * the SHA-256 (hex) of the ciphertext. Nothing a carrier could change without
 * the signature failing.
 */
export function meshEnvelopeSigningText(fields: {
  org: string;
  conversationId: string;
  senderDeviceId: string;
  hintHex: string;
  type: number;
  sentAt: string;
  ciphertextSha256Hex: string;
}): string {
  return [
    "up-mesh-envelope/v1",
    fields.org,
    fields.conversationId,
    fields.senderDeviceId,
    fields.hintHex,
    String(fields.type),
    fields.sentAt,
    fields.ciphertextSha256Hex,
  ].join("\n");
}

// ---------------------------------------------------------------------------
// Native push (up-mesh MS-12)
// ---------------------------------------------------------------------------

export const NATIVE_PUSH_LIMITS = {
  maxTokenLength: 4096,
} as const;

/** PUT /v1/organizations/{org}/devices/{dev}/native-push: the app's push token. */
export interface PutNativePushRequest {
  platform: "apns" | "fcm";
  token: string;
  /**
   * An iPhone's PushKit token (up-calls CL-4): the only one Apple delivers a
   * call push to. Omitted by Android and by an app that has none; sending the
   * request without it clears one sent before.
   */
  voipToken?: string;
}

export interface PutNativePushResponse {
  registered: true;
  updatedAt: string;
}

// ---------------------------------------------------------------------------
// Blocked people (up-safety SF-1)
// ---------------------------------------------------------------------------

export const BLOCK_LIMITS = {
  /** How many people one member can block in a workspace. */
  max: 1000,
} as const;

/** Someone the caller has blocked. */
export interface BlockedPerson {
  /** `usr_<32 hex>`. */
  userId: string;
  /** ISO 8601. */
  blockedAt: string;
}

/**
 * PUT /v1/organizations/{org}/blocks/{userId}
 *
 * The caller blocks a member of the workspace, on all their devices. The
 * server then leaves that person's direct messages (and with them their
 * Status keys) out of the caller's Mailboxes, and answers the sender exactly
 * as for a delivered message. The blocked person is not told.
 */
export interface PutBlockResponse {
  block: BlockedPerson;
}

/** DELETE /v1/organizations/{org}/blocks/{userId}: unblock. */
export interface DeleteBlockResponse {
  /** False if the person was not blocked. */
  removed: boolean;
}

/** GET /v1/organizations/{org}/blocks: the caller's own block list, newest first. Nobody else's is readable. */
export interface ListBlocksResponse {
  blocks: BlockedPerson[];
}

// ---------------------------------------------------------------------------
// Muted conversations (up-flow FL-2)
// ---------------------------------------------------------------------------

export const MUTE_LIMITS = {
  /** A mute with an end time ends within this many days. Longer is "forever". */
  maxDays: 366,
} as const;

/** When a mute ends: an ISO 8601 time, or "forever" (until the member unmutes). */
export type MuteUntil = string;

/**
 * PUT /v1/organizations/{org}/conversations/{cnv}/mute
 *
 * A member mutes a conversation for themselves, on all their devices: the
 * server then sends no push for it, except to a device whose envelope the
 * sender marked as a mention. `until: null` unmutes.
 */
export interface PutConversationMuteRequest {
  until: MuteUntil | null;
}

export interface ConversationMute {
  /** `cnv_<32 hex>`. */
  conversationId: string;
  until: MuteUntil;
}

export interface PutConversationMuteResponse {
  /** The mute as stored, or null once unmuted. */
  mute: ConversationMute | null;
}

/** GET /v1/organizations/{org}/conversation-mutes: the caller's own mutes that have not ended. */
export interface ListConversationMutesResponse {
  mutes: ConversationMute[];
}

// ── Calls (up-calls CL-1) ───────────────────────────────────────────────────
//
// A call's signalling travels as ordinary encrypted envelopes, so the only
// thing the server adds for calls is the relay's credentials: short-lived
// TURN credentials for Cloudflare Realtime, minted by messaging-worker when
// the owner has set a TURN key, and "no relay" when they have not. Design:
// specs/epics/up-calls/design.md §5.

export const CALL_LIMITS = {
  /**
   * How long a relay credential lasts, in seconds. A relayed call needs a
   * valid credential for as long as it runs, so the client fetches a new one
   * before this runs out (design §5.2).
   */
  relayCredentialTtlSeconds: 7_200,
  /** Servers and URLs the worker passes on from the relay's answer, at most. */
  maxIceServers: 8,
  maxIceUrlsPerServer: 12,
  maxIceUrlLength: 256,
  /** A relay username is opaque and may be long; a credential is a hex string. */
  maxIceCredentialLength: 512,
} as const;

/** One entry for `RTCPeerConnection`'s `iceServers`. */
export interface CallIceServer {
  urls: string[];
  username?: string;
  credential?: string;
}

/**
 * Why there is, or is not, a relay:
 *   ok              `iceServers` carries TURN servers and a credential;
 *   not_configured  this environment has no TURN key: calls connect only
 *                   where the two devices can reach each other directly;
 *   unavailable     a key is set but the relay did not answer just now.
 */
export type CallRelayState = "ok" | "not_configured" | "unavailable";

/** `POST /v1/organizations/{org}/calls/relay-credentials` */
export interface CallRelayCredentialsResponse {
  relay: CallRelayState;
  /** STUN always; TURN with `username` and `credential` when `relay` is "ok". */
  iceServers: CallIceServer[];
  /** When the credential stops working; null when there is none. ISO 8601. */
  expiresAt: string | null;
  /** The server's clock, ISO 8601: a device uses it to tell an old call from a new one whatever its own clock says. */
  serverTime: string;
}

// ---------------------------------------------------------------------------
// Reports (up-safety SF-2)
// ---------------------------------------------------------------------------

export const REPORT_REASONS = ["spam", "harassment", "illegal", "other"] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];

export const REPORT_LIMITS = {
  /** The reporter's own words. */
  noteMax: 500,
  /** Messages a report can carry. */
  evidenceMax: 10,
  /** Characters of one attached message's text; longer text is cut by the device, and says so. */
  evidenceTextMax: 2000,
  /** Open reports one member can have in a workspace. */
  openPerReporter: 20,
  /** Days a report is kept. */
  retentionDays: 90,
  /** Reports one list call returns. */
  listMax: 200,
} as const;

/**
 * A message the reporter attached. It left end-to-end encryption on the
 * reporter's device, by their choice. The server keeps it sealed at rest
 * (a key it holds only for reports) and opens it only for the workspace's
 * owners.
 */
export interface ReportedMessage {
  /** `usr_<32 hex>`: who the reporter's device says sent it. */
  senderUserId: string;
  /** ISO 8601, as the reporter's device has it. */
  sentAt: string;
  text: string;
}

/**
 * POST /v1/organizations/{org}/reports
 *
 * A member reports another member of the workspace, or a bot, to the
 * workspace's owners. `201` with
 * the report's id; `422` if there are too many open reports from the caller.
 * The reported person is not told.
 */
export interface CreateReportRequest {
  /** The member reported. Exactly one of this and `reportedBotId`. */
  reportedUserId?: string;
  /** The bot reported (`bot_<32 hex>`). A bot report carries no messages. */
  reportedBotId?: string;
  /** With `reportedBotId`: the bot's @username, so the owners can find it. */
  reportedBotUsername?: string;
  reason: ReportReason;
  note?: string;
  messages?: ReportedMessage[];
}

export interface CreateReportResponse {
  report: { id: string; createdAt: string };
}

export type ReportState = "open" | "dismissed" | "acted";

/** A report as a workspace's owners see it. */
export interface MemberReport {
  /** `rpt_<32 hex>`. */
  id: string;
  reporterUserId: string;
  /** The member reported, or null when a bot was. */
  reportedUserId: string | null;
  /** The bot reported, or null when a person was. */
  reportedBotId: string | null;
  /** The bot's @username as the reporter's device gave it. The server did not check it against the id. */
  reportedBotUsername: string | null;
  reason: ReportReason;
  note: string;
  messages: ReportedMessage[];
  /** True when the report's note or messages are stored but could not be opened (they are then given as empty). */
  textUnavailable: boolean;
  state: ReportState;
  resolvedBy: string | null;
  resolvedAt: string | null;
  createdAt: string;
}

/** GET /v1/organizations/{org}/reports: owners only; open reports first, then newest first. */
export interface ListReportsResponse {
  reports: MemberReport[];
}

/** PATCH /v1/organizations/{org}/reports/{id}: owners only; resolves an open report. Dismissing deletes its note and attached messages. */
export interface ResolveReportRequest {
  state: "dismissed" | "acted";
}

export interface ResolveReportResponse {
  report: MemberReport;
}

// ── Calls that ring when Up is closed (up-calls CL-4) ────────────────────────

export const CALL_PUSH_LIMITS = {
  /** Call pushes one member can cause to one device in the window. The same number a device rings for when Up is open. */
  perSenderPerWindow: 10,
  windowSeconds: 600,
  /** A call push not delivered within this long is dropped by the push service: the call has stopped ringing. */
  ttlSeconds: 30,
} as const;

/**
 * Everything a call push says, to every push service: that a call is ringing.
 * No caller, no conversation, no call id: the device learns those from the
 * encrypted offer waiting in its Mailbox.
 */
export const CALL_PUSH_PAYLOAD = { up: "call" } as const;
