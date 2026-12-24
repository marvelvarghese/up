/**
 * One-to-one messaging for this device (up-messenger UP3): open a direct
 * conversation, encrypt a message to every device that must have it, send it,
 * retry what the server refuses for a reason it names, and turn what arrives
 * down the socket into stored messages, receipts and ticks.
 *
 * Everything is injected (the crypto store, the API, the message store, the
 * clock), so the whole machine runs under Node in the tests. It imports no
 * React. Plaintext exists here only in memory on its way between the crypto
 * worker and the encrypted message store; nothing in this file logs.
 *
 * SEND. A message is written to the store and to the outbox in one
 * transaction, then the outbox is pumped, oldest first:
 *   1. encrypt one copy per device in the conversation's device list (the
 *      list starts unknown; the server's 409 names it), starting a session
 *      from a prekey bundle where there is none;
 *   2. POST it with a fresh Idempotency-Key, keeping that exact request in
 *      the outbox first;
 *   3. 201: one tick. Devices in `dropped` leave the list.
 *      409 device_list_mismatch: take `devices` as the list (the `missing`
 *        ones get sessions on the next encrypt, the `extra` ones are no longer
 *        encrypted to), encrypt again, send with a NEW key: the edge stored
 *        the 409 under the old one.
 *      502 delivery_incomplete: the API takes only the whole device list, so
 *        encrypt again for everyone and send with a new key; a device that had
 *        the first copy drops the second by its client message id.
 *      no answer, 5xx, 429: keep the request and repeat it unchanged, with
 *        the same key, later: if it did land, the edge replays the answer.
 *      anything else (403, 404, 422): the message is marked failed.
 *
 * LANES (UP-11). Texts and receipts drain side by side: a text never waits
 * for a receipt's POST to come back (each is a full round trip to the
 * server). Within a lane it is still oldest first, one at a time. Encrypting
 * (and starting sessions) stays one at a time across both lanes; only the
 * network calls overlap.
 *
 * FIRST SEND. A conversation's device list starts unknown. Rather than learn
 * it from the first message's 409 (a whole extra round trip, then the bundle
 * fetch, while the member waits), opening a thread whose list is unknown asks
 * for it with an empty, ephemeral send (it delivers nothing) and starts the
 * sessions, so the first message goes out in one request.
 *
 * RECEIVE. For each envelope: skip it if its id was processed before;
 * decrypt; read the plaintext envelope (wire.ts); store the message, the
 * conversation's preview and unread count, the delivered receipt to send
 * back, and the envelope id, all in one transaction. Only after that does the
 * caller ack (mailbox-socket.ts). A message that does not decrypt or read is
 * stored as a visible "couldn't decrypt" item and acked too.
 *
 * IDENTITY CHANGES. A new identity key for someone already known puts a
 * notice in the conversation and a banner in their contact info until the
 * member acknowledges it. The new key is trusted for sending at once (most
 * changes in a closed group are someone starting over in a new browser),
 * EXCEPT when the member had marked that person verified: then sending to
 * them waits until the member has looked and acknowledged.
 */

import { attachmentTotals, historyRecords, restoreHistory, type HistoryOptions, type RestoreOutcome } from "./backup/history";
import type { BackupRecord } from "./backup/format";
import type {
  ConversationResponse,
  CreateConversationRequest,
  DeliveryIncompleteDetails,
  DeviceListEntry,
  DeviceListMismatchDetails,
  EphemeralEnvelope,
  ListConversationsResponse,
  OutgoingEnvelope,
  PreKeyBundle,
  PreKeyBundlesResponse,
  PublicConversation,
  ReceivedEnvelope,
  SendMessageRequest,
  SendMessageResponse,
  UpdateConversationMembersRequest,
  UpdateConversationRolesRequest,
} from "@saas/contracts/messaging";
import { fromBase64, toBase64 } from "./base64";
import type { ActionHost } from "./actions/host";
import type { CallHost, ReceivedCall } from "./calls/host";
import { receiveAction } from "./actions/receive";
import { markMentions, noteMention } from "./actions/mentions";
import { applyReceipt, sentState } from "./actions/receipts";
import { placeholderFor, recordServerTime, resendEnvelopes } from "./actions/resend";
import { isActionKind, isActionPayload, isOwnDevicesKind, pickTextExtras, type TextExtras } from "./actions/wire";
import type { GroupHost, GroupInviteApi } from "./groups/host";
import { answerJoin } from "./groups/invite";
import { groupNoticeFields } from "./groups/notices";
import { confirmMemberLeft } from "./groups/roles";
import { checkGroupState, checkPost, droppedPost } from "./groups/receive";
import { mayEditGroup, mayPost } from "./groups/settings";
import { applyOwnSync } from "./groups/own-sync";
import { skippedStatusRecord, statusSkipFor, type StatusSkipPayload } from "./groups/status-audience";
import { statusReactionChange } from "./groups/status-reply";
import { keptGroupFields, receivedStateExtras, stateExtras } from "./groups/state";
import {
  CHAT_SYNC_MAX_TRIES,
  applyChatChange,
  clearedConversation,
  mergeOwnDevices,
  ownOtherDevices,
  sortBoundThrough,
  type ChatSyncChange,
  normalizeMuteUntil,
  type ChatSyncPayload,
} from "./flow/chat-sync";
import { applyDraft } from "./flow/drafts";
import { effectiveMute, mutesToApply, type ServerMute } from "./flow/mute";
import {
  ATTACHMENT_MAX_BYTES,
  attachmentLabel,
  sealAttachment,
  validateAttachmentRef,
  type AttachmentRef,
  type AttachmentSource,
} from "./attachments";
import { validateLinkPreview, type LinkPreview } from "./media/links";
import { memoryPendingUploads, newLocalAttachmentId, type PendingUploads } from "./media/pending-uploads";
import {
  previewOf,
  statusRank,
  type ContactRecord,
  type ConversationRecord,
  type MessageStatus,
  type MessageStore,
  type OutboxRecord,
  type PreparedSend,
  type StatusRecord,
  type StoreChanges,
  type StoredMessage,
} from "./message-store";
import {
  MAX_DISAPPEARING_SECONDS,
  MAX_GROUP_NAME_LENGTH,
  MAX_REACTION_EMOJI_LENGTH,
  MAX_RECEIPT_IDS,
  MAX_REPLY_EXCERPT_LENGTH,
  MAX_TEXT_LENGTH,
  SENDER_KEY_MESSAGE_TYPE,
  WireError,
  decodePayload,
  encodePayload,
  newMessageId,
  type DisappearingPayload,
  type GroupEvent,
  type GroupPhoto,
  type GroupStatePayload,
  type ReactionPayload,
  type ReceiptPayload,
  type ReplyQuote,
  type SenderKeyPayload,
  type StatusKeyPayload,
  type StatusViewPayload,
  type TextPayload,
  type TypingPayload,
  type WirePayload,
} from "./wire";
import { deviceAddedNotice, groupIdentityNotices, observeDevices, withDevices } from "./safety/device-changes";

// ---------------------------------------------------------------------------
// Ports
// ---------------------------------------------------------------------------

export interface Address {
  name: string;
  deviceId: number;
}

/** The part of `@saas/crypto`'s `CryptoClient` messaging drives. */
export interface MessengerCrypto {
  readonly info: { identityKey: Uint8Array };
  processPreKeyBundle(bundle: {
    address: Address;
    registrationId: number;
    identityKey: Uint8Array;
    signedPreKey: { keyId: number; publicKey: Uint8Array; signature: Uint8Array };
    kyberPreKey: { keyId: number; publicKey: Uint8Array; signature: Uint8Array };
    preKey?: { keyId: number; publicKey: Uint8Array };
  }): Promise<void>;
  hasSession(remote: Address): Promise<boolean>;
  encrypt(remote: Address, plaintext: Uint8Array): Promise<{ messageType: number; body: Uint8Array }>;
  /**
   * `holdAs`: keep the plaintext with the advanced session until `release`,
   * so a redelivery after the tab closed mid-receive yields it again.
   */
  decrypt(remote: Address, message: { messageType: number; body: Uint8Array }, holdAs?: string): Promise<Uint8Array>;
  remoteIdentity(remote: Address): Promise<Uint8Array | null>;
  trustIdentity(remote: Address, identityKey: Uint8Array): Promise<boolean>;
  fingerprint(
    localId: Uint8Array,
    remoteId: Uint8Array,
    remoteIdentityKey: Uint8Array,
  ): Promise<{ display: string; scannable: Uint8Array }>;
  createSenderKeyDistributionMessage(distributionId: string): Promise<Uint8Array>;
  processSenderKeyDistributionMessage(sender: Address, message: Uint8Array): Promise<void>;
  groupEncrypt(distributionId: string, plaintext: Uint8Array): Promise<Uint8Array>;
  groupDecrypt(sender: Address, ciphertext: Uint8Array, holdAs?: string): Promise<Uint8Array>;
  /** Forget held plaintexts once what they carried is stored. */
  release?(ids: string[]): Promise<void>;
}

/** The messaging API, bound to the workspace. */
export interface MessengerApi {
  createConversation(body: CreateConversationRequest): Promise<ConversationResponse>;
  getConversation(conversationId: string): Promise<ConversationResponse>;
  listConversations(cursor: string | null): Promise<ListConversationsResponse & { cursor: string | null }>;
  updateConversationMembers?(conversationId: string, body: UpdateConversationMembersRequest): Promise<ConversationResponse>;
  /** up-groups GR-1: make members admins, or admins members. */
  updateConversationRoles?(conversationId: string, body: UpdateConversationRolesRequest): Promise<ConversationResponse>;
  /** up-groups GR-3: a group's invite link, and joining with one. */
  groupInvites?: GroupInviteApi;
  fetchPreKeyBundles(userId: string, excludeDevice?: string): Promise<PreKeyBundlesResponse>;
  sendMessage(conversationId: string, body: SendMessageRequest, idempotencyKey: string): Promise<SendMessageResponse>;
  /** Store one sealed attachment (UP5); resolves to the server's id for it. */
  uploadAttachment?(ciphertext: Uint8Array): Promise<{ id: string }>;
  /**
   * Delete an attachment this member uploaded (UP-20). A 404 (gone already,
   * or not theirs) rejects with an error whose `status` is 404.
   */
  deleteAttachment?(attachmentId: string): Promise<void>;
  /** up-flow FL-2: mute a conversation for this member until an ISO time or "forever"; null unmutes. */
  setConversationMute?(conversationId: string, until: string | null): Promise<void>;
  /** up-flow FL-2: this member's mutes, as the server holds them. */
  listConversationMutes?(): Promise<ServerMute[]>;
}

export interface MessengerDeps {
  /** The member (`usr_…`): the name half of every address of theirs. */
  userId: string;
  /** This device: the server's id and its libsignal device number. */
  deviceId: string;
  deviceNumber: number;
  crypto: MessengerCrypto;
  api: MessengerApi;
  store: MessageStore;
  now(): number;
  /** A fresh client message id. Default: 128 random bits. */
  newId?: () => string;
  /** A fresh Idempotency-Key. Default: a random UUID. */
  newIdempotencyKey?: () => string;
  /** After a prekey message is decrypted: someone spent one of this device's one-time keys. */
  onPreKeyMessage?: () => void;
  /** A name for a notice ("Ben's security code changed"). */
  nameOf?: (userId: string) => string;
  /** Wait before the outbox tries again after a failure it can retry. */
  retryDelayMs?: (tries: number) => number;
  setTimer?: (callback: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  /** Whether to send and display read receipts (UP6). Default: true. */
  readReceiptsEnabled?: boolean;
  /** Where sealed attachments wait for their upload (up-media MD-1). Default: memory. */
  uploads?: PendingUploads;
  /**
   * Whether this device can keep what it receives right now (HD-10): the
   * code of the failure when an envelope could not be opened or stored
   * because the key store or the database is unavailable, and null once one
   * is stored again. Such an envelope is not acknowledged: it comes again.
   */
  onStorage?: (failure: string | null) => void;
}

export type MessengerEvent =
  | { type: "conversations" }
  | { type: "contacts" }
  /** Messages added or changed in a conversation. */
  | { type: "messages"; conversationId: string; messages: StoredMessage[] }
  | { type: "removed"; conversationId: string; ids: string[] }
  /** Status keys, seen state or viewers changed (UP7). */
  | { type: "status" }
  /** Active typing users changed for a conversation (UP6). */
  | { type: "typing"; conversationId: string };

/** libsignal's CiphertextMessageType. */
export const PREKEY_MESSAGE_TYPE = 3;

/**
 * The error code of a send the server could not take but the offline mesh
 * carried to the phones nearby (up-mesh MS-9). The outbox keeps the entry for
 * the server road, which still owes the devices that were not nearby.
 */
export const MESH_CARRIED = "mesh_carried";
/** Sending stops after this many tries in a row that the server refused with a reason (409, 502). */
const MAX_PREPARED_TRIES = 4;
/**
 * The outbox gives up on an entry (HD-10) once it has waited this long, or
 * has been put off this many times for a reason that is not the network or
 * the server being down. A message then shows as failed, with "try again".
 */
const OUTBOX_DEADLINE_MS = 7 * 24 * 3_600_000;
const OUTBOX_MAX_STALLS = 12;
/** A pass of the outbox stops after this many conversations in a row had to wait: the road is down. */
const OUTBOX_MAX_WAITING = 3;
/** Even with nothing known to be due, the expiry sweep looks through the store this often. */
const EXPIRY_FULL_SWEEP_MS = 5 * 60_000;

/**
 * Failures of the key store itself, not of one message (HD-10): the envelope
 * was not opened, so it must not be recorded as read and lost. It stays with
 * the server and comes again.
 */
const STORE_FAILURES: ReadonlySet<string> = new Set(["store_closed", "worker_failed", "storage_unavailable", "corrupt_state"]);

/** The stable code of a thrown error (an API error's or a crypto error's). */
function codeOf(error: unknown): string {
  if (error && typeof error === "object" && "code" in error) {
    const code = (error as { code: unknown }).code;
    if (typeof code === "string") return code;
  }
  return "";
}

function statusOf(error: unknown): number {
  if (error && typeof error === "object" && "status" in error) {
    const status = (error as { status: unknown }).status;
    if (typeof status === "number") return status;
  }
  return 0;
}

function detailsOf<T>(error: unknown): T | null {
  if (error && typeof error === "object" && "details" in error) {
    const details = (error as { details: unknown }).details;
    if (details && typeof details === "object") return details as T;
  }
  return null;
}

const utf8 = (text: string) => new TextEncoder().encode(text);

function sameDevices(a: DeviceListEntry[] | null, b: DeviceListEntry[] | null): boolean {
  if (a === null || b === null) return a === b;
  if (a.length !== b.length) return false;
  const ids = new Set(a.map((device) => `${device.deviceId}:${device.deviceNumber}`));
  return b.every((device) => ids.has(`${device.deviceId}:${device.deviceNumber}`));
}

/**
 * The identity key a PreKeySignalMessage carries: a version byte, then
 * protobuf field 3 (bytes). Only needed when a known address presents a new
 * key (libsignal's `untrusted_identity` on decrypt).
 */
export function preKeyMessageIdentity(body: Uint8Array): Uint8Array | null {
  let i = 1;
  const varint = (): number | null => {
    let value = 0;
    let shift = 0;
    while (i < body.length) {
      const byte = body[i++]!;
      value += (byte & 0x7f) * 2 ** shift;
      if ((byte & 0x80) === 0) return value;
      shift += 7;
      if (shift > 49) return null;
    }
    return null;
  };
  while (i < body.length) {
    const tag = varint();
    if (tag === null) return null;
    const field = Math.floor(tag / 8);
    const wire = tag % 8;
    if (wire === 0) {
      if (varint() === null) return null;
    } else if (wire === 2) {
      const length = varint();
      if (length === null || i + length > body.length) return null;
      if (field === 3) return body.slice(i, i + length);
      i += length;
    } else {
      return null;
    }
  }
  return null;
}

export function conversationFromServer(conversation: PublicConversation, selfId: string, existing: ConversationRecord | null): ConversationRecord {
  const memberIds = conversation.members.map((member) => member.userId);
  const peer = conversation.kind === "direct" ? (memberIds.find((id) => id !== selfId) ?? null) : null;
  const memberRoles: Record<string, "admin" | "member"> = {};
  for (const member of conversation.members) memberRoles[member.userId] = member.role;
  const currentSet = new Set(memberIds);
  const memberRemoved =
    conversation.kind === "group" &&
    existing !== null &&
    existing.memberIds.some((id) => !currentSet.has(id));
  return {
    id: conversation.id,
    kind: conversation.kind,
    peerUserId: peer,
    memberIds,
    ...(conversation.kind === "group" ? { memberRoles } : {}),
    ...(existing?.groupName !== undefined ? { groupName: existing.groupName } : {}),
    ...(existing?.groupPhoto !== undefined ? { groupPhoto: existing.groupPhoto } : {}),
    ...(existing?.groupStateRevision !== undefined ? { groupStateRevision: existing.groupStateRevision } : {}),
    ...keptGroupFields(existing),
    ...(memberRemoved
      ? { senderKeyId: null, senderKeyDistributedTo: [], devices: null }
      : {
          ...(existing?.senderKeyId !== undefined ? { senderKeyId: existing.senderKeyId } : {}),
          ...(existing?.senderKeyDistributedTo !== undefined ? { senderKeyDistributedTo: existing.senderKeyDistributedTo } : {}),
          devices: existing?.devices ?? null,
        }),
    left: false,
    ...(existing?.pinnedAt !== undefined ? { pinnedAt: existing.pinnedAt } : {}),
    ...(existing?.mutedUntil !== undefined ? { mutedUntil: existing.mutedUntil } : {}),
    ...(existing?.archived !== undefined ? { archived: existing.archived } : {}),
    ...(existing?.muteSynced !== undefined ? { muteSynced: existing.muteSynced } : {}),
    ...(existing?.draft ? { draft: existing.draft } : {}),
    ...(existing?.markedUnread !== undefined ? { markedUnread: existing.markedUnread } : {}),
    ...(existing?.deletedAt !== undefined ? { deletedAt: existing.deletedAt } : {}),
    ...(existing?.mentioned ? { mentioned: true } : {}),
    ...(existing?.disappearingSeconds !== undefined ? { disappearingSeconds: existing.disappearingSeconds } : {}),
    last: existing?.last ?? null,
    lastActivityAt: existing?.lastActivityAt ?? conversation.createdAt,
    unread: existing?.unread ?? 0,
    createdAt: conversation.createdAt,
  };
}

// ---------------------------------------------------------------------------
// The messenger
// ---------------------------------------------------------------------------

class Blocked extends Error {}

export class Messenger {
  private readonly listeners = new Set<(event: MessengerEvent) => void>();
  private viewing: string | null = null;
  private pumping: Record<Lane, Promise<void> | null> = { text: null, receipt: null, upload: null };
  private pumpAgain: Record<Lane, boolean> = { text: false, receipt: false, upload: false };
  /** Sealed attachments not yet on the server (up-media MD-1). */
  private readonly uploads: PendingUploads;
  private uploadsSwept = false;
  /** Encrypting and starting sessions: one at a time, whichever lane asks. */
  private preparing: Promise<unknown> = Promise.resolve();
  /** Conversations whose device list is being learned ahead of the first send. */
  private priming = new Set<string>();
  private retryTimer: unknown = null;
  private failures = 0;
  private stopped = false;
  /** Writes and receives go one at a time: a check and its write never interleave with another. */
  private queue: Promise<unknown> = Promise.resolve();
  /** Whether read receipts are sent and applied (UP6). */
  private _readReceiptsEnabled: boolean;
  /** Ephemeral typing state: conversationId -> (userId -> expiry timestamp ms). Never persisted. */
  private readonly typingByConversation = new Map<string, Map<string, number>>();
  private readonly typingTimers = new Map<string, unknown>();
  /** Where call signals go once received (up-calls, calls/call-manager.ts). */
  private callListener: ((received: ReceivedCall) => void) | null = null;
  private readonly lastTypingSentAt = new Map<string, number>();

  /** The road of the envelope being received (set only inside `receive`'s serial section). */
  private incomingRoad: "mesh" | null = null;

  constructor(private readonly deps: MessengerDeps) {
    this._readReceiptsEnabled = deps.readReceiptsEnabled ?? true;
    this.uploads = deps.uploads ?? memoryPendingUploads();
  }

  get readReceiptsEnabled(): boolean {
    return this._readReceiptsEnabled;
  }

  setReadReceiptsEnabled(enabled: boolean): void {
    this._readReceiptsEnabled = enabled;
  }

  /** Currently typing user ids in a conversation (excluding self). */
  typingUsers(conversationId: string): string[] {
    const map = this.typingByConversation.get(conversationId);
    if (!map) return [];
    const now = this.deps.now();
    const active: string[] = [];
    for (const [userId, expiresAt] of map) {
      if (expiresAt > now && userId !== this.deps.userId) active.push(userId);
    }
    return active;
  }

  private setTypingUser(conversationId: string, userId: string, active: boolean): void {
    if (userId === this.deps.userId) return;
    const key = `${conversationId}:${userId}`;
    const existingTimer = this.typingTimers.get(key);
    if (existingTimer !== undefined) {
      (this.deps.clearTimer ?? clearTimeout)(existingTimer as ReturnType<typeof setTimeout>);
      this.typingTimers.delete(key);
    }
    let map = this.typingByConversation.get(conversationId);
    if (active) {
      if (!map) {
        map = new Map();
        this.typingByConversation.set(conversationId, map);
      }
      map.set(userId, this.deps.now() + 6_000);
      const handle = (this.deps.setTimer ?? setTimeout)(() => {
        this.typingTimers.delete(key);
        const current = this.typingByConversation.get(conversationId);
        if (current?.delete(userId)) {
          if (current.size === 0) this.typingByConversation.delete(conversationId);
          this.emit({ type: "typing", conversationId });
        }
      }, 6_000);
      this.typingTimers.set(key, handle);
      this.emit({ type: "typing", conversationId });
    } else if (map?.delete(userId)) {
      if (map.size === 0) this.typingByConversation.delete(conversationId);
      this.emit({ type: "typing", conversationId });
    }
  }

  // -- observation ------------------------------------------------------------

  subscribe(listener: (event: MessengerEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(event: MessengerEvent): void {
    // Every message added or changed passes here: remember the soonest expiry for the sweep (HD-10).
    if (event.type === "messages") {
      for (const message of event.messages) if (message.expiresAt) this.noteExpiry(message.expiresAt);
    }
    for (const listener of [...this.listeners]) listener(event);
  }

  /** When the soonest disappearing message is due (ms); null: none; undefined: not looked yet. */
  private nextExpiryAt: number | null | undefined = undefined;
  private lastFullSweepAt = 0;

  private noteExpiry(expiresAt: string): void {
    const at = Date.parse(expiresAt);
    if (!Number.isFinite(at) || this.nextExpiryAt === undefined) return;
    if (this.nextExpiryAt === null || at < this.nextExpiryAt) this.nextExpiryAt = at;
  }

  /** The last storage failure told to `onStorage`, so it is told once. */
  private storageFailure: string | null = null;

  private reportStorage(failure: string | null): void {
    if (failure === this.storageFailure) return;
    this.storageFailure = failure;
    try {
      this.deps.onStorage?.(failure);
    } catch {
      /* a listener's problem */
    }
  }

  get store(): MessageStore {
    return this.deps.store;
  }

  get selfId(): string {
    return this.deps.userId;
  }

  /** What the message actions (actions/*.ts, up-actions) drive this messenger through. */
  get actions(): ActionHost {
    return {
      userId: this.deps.userId,
      deviceId: this.deps.deviceId,
      store: this.deps.store,
      now: () => this.deps.now(),
      newId: () => (this.deps.newId ?? newMessageId)(),
      serial: (work) => this.serial(work),
      emit: (event) => this.emit(event),
      pump: () => this.pump(),
      lastOf: (message) => this.lastOf(message),
      forgetAttachments: (ids) => {
        for (const id of ids) this.attachmentsToDelete.add(id);
        void this.deleteExpiredAttachments();
      },
      renewSession: async (userId, deviceId) => {
        try {
          const response = await this.deps.api.fetchPreKeyBundles(userId, userId === this.deps.userId ? this.deps.deviceId : undefined);
          const bundle = response.bundles.find((candidate) => candidate.deviceId === deviceId);
          if (!bundle) return false;
          await this.startSession(userId, bundle);
          return true;
        } catch {
          return false;
        }
      },
    };
  }

  /** What up-groups (groups/*.ts) drives this messenger through. */
  get groups(): GroupHost {
    const { api } = this.deps;
    return {
      userId: this.deps.userId,
      deviceId: this.deps.deviceId,
      store: this.deps.store,
      now: () => this.deps.now(),
      newId: () => (this.deps.newId ?? newMessageId)(),
      serial: (work) => this.serial(work),
      emit: (event) => this.emit(event),
      pump: () => this.pump(),
      primeDevices: (conversationId) => this.primeDevices(conversationId),
      idle: () => this.idle(),
      lastOf: (message) => this.lastOf(message),
      merge: (conversation, existing) => conversationFromServer(conversation, this.deps.userId, existing),
      getConversation: (conversationId) => api.getConversation(conversationId),
      updateRoles: api.updateConversationRoles ? (conversationId, body) => api.updateConversationRoles!(conversationId, body) : undefined,
      leave: (conversationId) => this.leaveGroup(conversationId),
      later: (work, ms) => {
        (this.deps.setTimer ?? setTimeout)(() => {
          if (!this.stopped) work();
        }, ms);
      },
      invites: api.groupInvites,
    };
  }

  /** What calls (calls/*.ts, up-calls) drive this messenger through. */
  get calls(): CallHost {
    return {
      userId: this.deps.userId,
      deviceId: this.deps.deviceId,
      deviceNumber: this.deps.deviceNumber,
      now: () => this.deps.now(),
      newId: () => (this.deps.newId ?? newMessageId)(),
      conversation: (id) => this.deps.store.conversation(id),
      blocked: (conversation) => this.blockedBy(conversation) !== null,
      personBlocked: (userId) => this.isPersonBlocked(userId),
      primeDevices: (id) => this.primeDevices(id),
      encrypt: async (conversation, payload) => (await this.exclusive(() => this.prepare(conversation, payload))).body,
      post: (id, body) => this.deps.api.sendMessage(id, body, (this.deps.newIdempotencyKey ?? randomUuid)()),
      setDevices: (id, devices) => this.setDevices(id, devices),
      note: (message, unread) => this.noteCall(message, unread),
      listen: (listener) => {
        this.callListener = listener;
        return () => {
          if (this.callListener === listener) this.callListener = null;
        };
      },
    };
  }

  /** Keep a call's notice in its thread, once (up-calls CL-2, calls/notice.ts). A chat that is open and visible takes it as read. */
  private noteCall(message: StoredMessage, unread: boolean): Promise<void> {
    return this.serial(async () => {
      const conversation = this.deps.store.conversation(message.conversationId);
      if (!conversation || (await this.deps.store.message(message.id))) return;
      const counted = unread && this.viewing !== conversation.id ? 1 : 0;
      await this.deps.store.commit({ messages: [message], conversations: [this.withLast(conversation, message, counted)] });
      this.emitMessages([message]);
      this.emit({ type: "conversations" });
    });
  }

  private iso(): string {
    return new Date(this.deps.now()).toISOString();
  }

  private name(userId: string): string {
    return this.deps.nameOf?.(userId) ?? "This person";
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work, work);
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** The conversation the member is looking at (open and visible): its messages arrive read. */
  setViewing(conversationId: string | null): void {
    this.viewing = conversationId;
    if (conversationId) {
      void this.markRead(conversationId);
      void this.primeDevices(conversationId).catch(() => undefined);
    }
  }

  /**
   * Learn an unknown device list and start the sessions before the first
   * message (see FIRST SEND above). Best effort: whatever fails here, the
   * send's own 409 path still works.
   */
  async primeDevices(conversationId: string): Promise<void> {
    const known = this.deps.store.conversation(conversationId);
    if (!known || known.devices !== null || this.priming.has(conversationId) || this.stopped) return;
    this.priming.add(conversationId);
    try {
      const body: SendMessageRequest = { senderDeviceId: this.deps.deviceId, envelopes: [], ephemeral: true };
      try {
        await this.deps.api.sendMessage(conversationId, body, (this.deps.newIdempotencyKey ?? randomUuid)());
        // 201: nobody else has a device here; the list is empty.
        await this.setDevices(conversationId, []);
      } catch (error) {
        if (statusOf(error) !== 409 || codeOf(error) !== "device_list_mismatch") return;
        const details = detailsOf<DeviceListMismatchDetails>(error);
        if (!details?.devices) return;
        await this.setDevices(conversationId, details.devices);
      }
      const conversation = this.deps.store.conversation(conversationId);
      if (conversation?.devices) await this.exclusive(() => this.startSessions(conversation));
    } finally {
      this.priming.delete(conversationId);
    }
  }

  private exclusive<T>(work: () => Promise<T>): Promise<T> {
    const run = this.preparing.then(work, work);
    this.preparing = run.catch(() => undefined);
    return run;
  }

  // -- conversations ------------------------------------------------------------

  /** Learn the conversations the server has that this browser does not (another device's, or the peer's). */
  async syncConversations(): Promise<void> {
    let cursor: string | null = null;
    const fromServer: PublicConversation[] = [];
    let complete = false;
    for (let page = 0; page < 20; page++) {
      const response = await this.deps.api.listConversations(cursor);
      fromServer.push(...response.conversations);
      cursor = response.cursor;
      if (!cursor) {
        complete = true;
        break;
      }
    }
    // Merge against the store inside the queue envelopes are handled in: a
    // message that arrived while the list was loading has changed the stored
    // conversation (its unread count, its preview), and a copy read before
    // the fetch would overwrite that (HD-2: a lost unread on WebKit).
    const changed = await this.serial(async () => {
      const merged: ConversationRecord[] = [];
      const seen = new Set<string>();
      for (const conversation of fromServer) {
        seen.add(conversation.id);
        const existing = this.deps.store.conversation(conversation.id);
        const next = conversationFromServer(conversation, this.deps.userId, existing);
        const rolesChanged =
          conversation.kind === "group" &&
          JSON.stringify(existing?.memberRoles ?? {}) !== JSON.stringify(next.memberRoles ?? {});
        if (!existing || existing.memberIds.join() !== next.memberIds.join() || rolesChanged || existing.left) {
          merged.push(next);
        }
      }
      if (complete) {
        for (const existing of this.deps.store.conversations()) {
          if (existing.kind === "group" && !existing.left && !seen.has(existing.id)) {
            merged.push({ ...existing, left: true, senderKeyId: null, senderKeyDistributedTo: [] });
          }
        }
      }
      if (merged.length > 0) await this.deps.store.commit({ conversations: merged });
      return merged;
    });
    // up-flow FL-2: with the conversations known, the mutes. The server's list is read once (later
    // changes arrive as chat-sync notes); what it has not confirmed is told again every time.
    void (this.mutesRead ? this.pushMutes() : this.syncMutes()).catch(() => undefined);
    if (changed.length === 0) return;
    this.emit({ type: "conversations" });
  }

  /** Whether this member is an admin of a group conversation. */
  isGroupAdmin(conversation: ConversationRecord | null): boolean {
    return conversation?.kind === "group" && conversation.memberRoles?.[this.deps.userId] === "admin";
  }

  /** Create a new group conversation and send its encrypted name and photo to the members. */
  async createGroup(options: { name: string; memberIds: string[]; photo?: GroupPhoto | null }): Promise<ConversationRecord> {
    const name = options.name.trim();
    if (!name || name.length > MAX_GROUP_NAME_LENGTH) {
      throw new Error(`Group name must be 1 to ${MAX_GROUP_NAME_LENGTH} characters.`);
    }
    const others = [...new Set(options.memberIds.filter((id) => id && id !== this.deps.userId))];
    if (others.length === 0) throw new Error("Choose at least one other person for the group.");
    const { conversation } = await this.deps.api.createConversation({ kind: "group", userIds: others });
    const photo = options.photo ?? null;
    const { record, notice } = await this.serial(async () => {
      const base = conversationFromServer(conversation, this.deps.userId, this.deps.store.conversation(conversation.id));
      const now = this.iso();
      const id = (this.deps.newId ?? newMessageId)();
      const event: GroupEvent = { type: "created" };
      const notice: StoredMessage = {
        id,
        conversationId: base.id,
        sortAt: now,
        kind: "group_event",
        senderUserId: this.deps.userId,
        mine: true,
        ...groupNoticeFields(event, name),
        sentAt: now,
      };
      const record = this.withLast(
        { ...base, groupName: name, groupPhoto: photo, groupStateRevision: 1 },
        notice,
        0,
      );
      const payload: GroupStatePayload = {
        v: 1,
        kind: "group-state",
        id,
        conversationId: base.id,
        sentAt: now,
        revision: 1,
        name,
        photo,
        event,
      };
      await this.deps.store.commit({
        messages: [notice],
        conversations: [record],
        outbox: [{ id, conversationId: base.id, createdAt: now, payload, attempt: null, tries: 0 }],
      });
      return { record, notice };
    });
    this.emit({ type: "messages", conversationId: record.id, messages: [notice] });
    this.emit({ type: "conversations" });
    this.pump();
    return record;
  }

  /** Rename a group or change/remove its encrypted photo (admins only). */
  async updateGroupInfo(conversationId: string, patch: { name?: string; photo?: GroupPhoto | null }): Promise<void> {
    const notice = await this.serial(async () => {
      const conversation = this.deps.store.conversation(conversationId);
      if (!conversation || conversation.kind !== "group") throw new Error("That group is not open in this browser.");
      if (!mayEditGroup(conversation, this.deps.userId)) throw new Error("Only group admins can edit group info.");
      const nextName = patch.name !== undefined ? patch.name.trim() : (conversation.groupName ?? "Group");
      if (!nextName || nextName.length > MAX_GROUP_NAME_LENGTH) {
        throw new Error(`Group name must be 1 to ${MAX_GROUP_NAME_LENGTH} characters.`);
      }
      const nextPhoto = patch.photo !== undefined ? patch.photo : (conversation.groupPhoto ?? null);
      const nextRev = (conversation.groupStateRevision ?? 0) + 1;
      const event: GroupEvent =
        patch.name !== undefined && nextName !== conversation.groupName
          ? { type: "renamed", name: nextName }
          : patch.photo === null
            ? { type: "photo_removed" }
            : { type: "photo_changed" };
      const now = this.iso();
      const id = (this.deps.newId ?? newMessageId)();
      const notice: StoredMessage = {
        id,
        conversationId,
        sortAt: now,
        kind: "group_event",
        senderUserId: this.deps.userId,
        mine: true,
        ...groupNoticeFields(event, nextName),
        sentAt: now,
      };
      const updated = this.withLast(
        { ...conversation, groupName: nextName, groupPhoto: nextPhoto, groupStateRevision: nextRev },
        notice,
        0,
      );
      const payload: GroupStatePayload = {
        v: 1,
        kind: "group-state",
        id,
        conversationId,
        sentAt: now,
        revision: nextRev,
        name: nextName,
        photo: nextPhoto,
        ...stateExtras(conversation),
        event,
      };
      await this.deps.store.commit({
        messages: [notice],
        conversations: [updated],
        outbox: [{ id, conversationId, createdAt: now, payload, attempt: null, tries: 0 }],
      });
      return notice;
    });
    this.emit({ type: "messages", conversationId, messages: [notice] });
    this.emit({ type: "conversations" });
    this.pump();
  }

  /** Add members to a group (admins only) and send them the encrypted group state. */
  async addGroupMembers(conversationId: string, userIds: string[]): Promise<void> {
    if (!this.deps.api.updateConversationMembers) throw new Error("Updating group members is not supported.");
    const toAdd = [...new Set(userIds.filter(Boolean))];
    if (toAdd.length === 0) return;
    const { conversation: serverConv } = await this.deps.api.updateConversationMembers(conversationId, { add: toAdd });
    const notice = await this.serial(async () => {
      const existing = this.deps.store.conversation(conversationId);
      const merged = conversationFromServer(serverConv, this.deps.userId, existing);
      const nextRev = (merged.groupStateRevision ?? 0) + 1;
      const name = merged.groupName ?? "Group";
      const photo = merged.groupPhoto ?? null;
      const event: GroupEvent = { type: "members_added", userIds: toAdd };
      const now = this.iso();
      const id = (this.deps.newId ?? newMessageId)();
      const notice: StoredMessage = {
        id,
        conversationId,
        sortAt: now,
        kind: "group_event",
        senderUserId: this.deps.userId,
        mine: true,
        ...groupNoticeFields(event, name),
        sentAt: now,
      };
      const updated = this.withLast(
        { ...merged, devices: null, groupStateRevision: nextRev },
        notice,
        0,
      );
      const payload: GroupStatePayload = {
        v: 1,
        kind: "group-state",
        id,
        conversationId,
        sentAt: now,
        revision: nextRev,
        name,
        photo,
        ...stateExtras(merged),
        event,
      };
      await this.deps.store.commit({
        messages: [notice],
        conversations: [updated],
        outbox: [{ id, conversationId, createdAt: now, payload, attempt: null, tries: 0 }],
      });
      return notice;
    });
    this.emit({ type: "messages", conversationId, messages: [notice] });
    this.emit({ type: "conversations" });
    this.pump();
  }

  /** Remove a member from a group (admins only) and immediately rotate this device's sender key. */
  async removeGroupMember(conversationId: string, userId: string): Promise<void> {
    if (!this.deps.api.updateConversationMembers) throw new Error("Updating group members is not supported.");
    const { conversation: serverConv } = await this.deps.api.updateConversationMembers(conversationId, { remove: [userId] });
    const notice = await this.serial(async () => {
      const existing = this.deps.store.conversation(conversationId);
      const merged = conversationFromServer(serverConv, this.deps.userId, existing);
      const nextRev = (merged.groupStateRevision ?? 0) + 1;
      const name = merged.groupName ?? "Group";
      const photo = merged.groupPhoto ?? null;
      const event: GroupEvent = { type: "members_removed", userIds: [userId] };
      const now = this.iso();
      const id = (this.deps.newId ?? newMessageId)();
      const notice: StoredMessage = {
        id,
        conversationId,
        sortAt: now,
        kind: "group_event",
        senderUserId: this.deps.userId,
        mine: true,
        ...groupNoticeFields(event, name),
        sentAt: now,
      };
      // Rotate sender key: clear senderKeyId, senderKeyDistributedTo, and devices.
      const updated = this.withLast(
        { ...merged, senderKeyId: null, senderKeyDistributedTo: [], devices: null, groupStateRevision: nextRev },
        notice,
        0,
      );
      const payload: GroupStatePayload = {
        v: 1,
        kind: "group-state",
        id,
        conversationId,
        sentAt: now,
        revision: nextRev,
        name,
        photo,
        ...stateExtras(merged),
        event,
      };
      await this.deps.store.commit({
        messages: [notice],
        conversations: [updated],
        outbox: [{ id, conversationId, createdAt: now, payload, attempt: null, tries: 0 }],
      });
      return notice;
    });
    this.emit({ type: "messages", conversationId, messages: [notice] });
    this.emit({ type: "conversations" });
    this.pump();
  }

  /** Leave a group conversation. */
  async leaveGroup(conversationId: string): Promise<void> {
    if (!this.deps.api.updateConversationMembers) throw new Error("Leaving a group is not supported.");
    await this.deps.api.updateConversationMembers(conversationId, { remove: [this.deps.userId] });
    const notice = await this.serial(async () => {
      const existing = this.deps.store.conversation(conversationId);
      if (!existing) return null;
      const now = this.iso();
      const id = (this.deps.newId ?? newMessageId)();
      const notice: StoredMessage = {
        id,
        conversationId,
        sortAt: now,
        kind: "group_event",
        senderUserId: this.deps.userId,
        mine: true,
        groupEvent: { type: "member_left" },
        sentAt: now,
      };
      const updated = this.withLast(
        {
          ...existing,
          left: true,
          memberIds: existing.memberIds.filter((id) => id !== this.deps.userId),
          senderKeyId: null,
          senderKeyDistributedTo: [],
          devices: null,
        },
        notice,
        0,
      );
      await this.deps.store.commit({ messages: [notice], conversations: [updated] });
      return notice;
    });
    if (notice) this.emit({ type: "messages", conversationId, messages: [notice] });
    this.emit({ type: "conversations" });
  }

  /** Open (or create: the server's call is idempotent) the direct conversation with someone. */
  async openDirect(userId: string): Promise<ConversationRecord> {
    const known = this.deps.store.directConversationWith(userId);
    if (known) return known;
    const { conversation } = await this.deps.api.createConversation({ kind: "direct", userId });
    return this.serial(async () => {
      const record = conversationFromServer(conversation, this.deps.userId, this.deps.store.conversation(conversation.id));
      await this.deps.store.commit({ conversations: [record] });
      this.emit({ type: "conversations" });
      return record;
    });
  }

  private async ensureConversation(conversationId: string, sender: string): Promise<ConversationRecord> {
    const known = this.deps.store.conversation(conversationId);
    if (known) return known;
    try {
      const { conversation } = await this.deps.api.getConversation(conversationId);
      return conversationFromServer(conversation, this.deps.userId, null);
    } catch {
      // Not reachable now: a provisional record; the next sync corrects it.
      const peer = sender !== this.deps.userId ? sender : null;
      const at = this.iso();
      return {
        id: conversationId,
        kind: "direct",
        peerUserId: peer,
        memberIds: peer ? [this.deps.userId, peer] : [this.deps.userId],
        devices: null,
        last: null,
        lastActivityAt: at,
        unread: 0,
        createdAt: at,
      };
    }
  }

  async setPinned(conversationId: string, pinned: boolean): Promise<void> {
    await this.serial(async () => {
      const conversation = this.deps.store.conversation(conversationId);
      if (!conversation) return;
      await this.deps.store.commit({
        conversations: [{ ...conversation, pinnedAt: pinned ? this.iso() : null }],
      });
    });
    this.emit({ type: "conversations" });
    await this.noteOwnDevices(conversationId, { type: "pinned", value: pinned });
  }

  async setMuted(conversationId: string, muted: boolean): Promise<void> {
    await this.setMutedUntil(conversationId, muted ? "forever" : null);
  }

  /**
   * Mute a chat until an ISO 8601 time or "forever", or unmute it (null), on
   * every device of this member (up-flow FL-2): the server is told, so it
   * leaves out the push, and so are this member's other devices.
   */
  async setMutedUntil(conversationId: string, until: string | null): Promise<void> {
    const mutedUntil = normalizeMuteUntil(until);
    if (mutedUntil === undefined) throw new Error("Invalid mute time.");
    const changed = await this.serial(async () => {
      const conversation = this.deps.store.conversation(conversationId);
      if (!conversation) return false;
      await this.deps.store.commit({ conversations: [{ ...conversation, mutedUntil, muteSynced: false }] });
      return true;
    });
    if (!changed) return;
    this.emit({ type: "conversations" });
    void this.pushMutes().catch(() => undefined);
    await this.noteOwnDevices(conversationId, { type: "muted", until: mutedUntil });
  }

  /** Tell the server every mute it has not confirmed, then take the mutes it holds (set on another device). */
  async syncMutes(): Promise<void> {
    await this.pushMutes();
    const list = this.deps.api.listConversationMutes;
    if (!list || this.stopped) return;
    const server = await list.call(this.deps.api);
    this.mutesRead = true;
    const changed = await this.serial(async () => {
      const next: ConversationRecord[] = [];
      for (const { conversationId, until } of mutesToApply(this.deps.store.conversations(), server, this.deps.now())) {
        const conversation = this.deps.store.conversation(conversationId);
        if (conversation) next.push({ ...conversation, mutedUntil: until, muteSynced: true });
      }
      if (next.length > 0) await this.deps.store.commit({ conversations: next });
      return next.length > 0;
    });
    if (changed) this.emit({ type: "conversations" });
  }

  /** The server's list of mutes has been read since this messenger started. */
  private mutesRead = false;
  /** One at a time: a second call waits for the first and then looks again. */
  private pushingMutes: Promise<void> = Promise.resolve();
  private pushMutes(): Promise<void> {
    const run = this.pushingMutes.then(() => this.pushMutesNow());
    this.pushingMutes = run.catch(() => undefined);
    return run;
  }

  private async pushMutesNow(): Promise<void> {
    const put = this.deps.api.setConversationMute;
    if (!put) return;
    for (const pending of this.deps.store.conversations().filter((conversation) => conversation.muteSynced === false)) {
      if (this.stopped) return;
      const until = effectiveMute(pending, this.deps.now());
      try {
        await put.call(this.deps.api, pending.id, until);
      } catch (error) {
        // Not in that conversation any more: nothing to tell. Anything else: the next sync tries again.
        if (statusOf(error) !== 404) continue;
      }
      await this.serial(async () => {
        const conversation = this.deps.store.conversation(pending.id);
        // Changed again meanwhile: that change is still to be told.
        if (!conversation || (conversation.mutedUntil ?? null) !== (pending.mutedUntil ?? null)) return;
        await this.deps.store.commit({ conversations: [{ ...conversation, mutedUntil: until, muteSynced: true }] });
      });
    }
  }

  async setArchived(conversationId: string, archived: boolean): Promise<void> {
    await this.serial(async () => {
      const conversation = this.deps.store.conversation(conversationId);
      if (!conversation) return;
      await this.deps.store.commit({
        conversations: [{ ...conversation, archived, ...(archived ? { pinnedAt: null } : {}) }],
      });
    });
    this.emit({ type: "conversations" });
    await this.noteOwnDevices(conversationId, { type: "archived", value: archived });
  }

  // -- up-flow FL-1: mark as unread, delete a chat, and tell this member's other devices ----

  /** Flag a chat as unread, or clear the flag and its unread count. */
  async setMarkedUnread(conversationId: string, unread: boolean): Promise<void> {
    const changed = await this.serial(async () => {
      const conversation = this.deps.store.conversation(conversationId);
      if (!conversation) return false;
      const next = applyChatChange(conversation, { type: "unread", value: unread }, this.iso());
      if (next === conversation) return false;
      await this.deps.store.commit({ conversations: [next] });
      return true;
    });
    if (!changed) return;
    this.emit({ type: "conversations" });
    await this.noteOwnDevices(conversationId, { type: "unread", value: unread });
  }

  /**
   * Delete a chat's messages from this device, and tell this member's other
   * devices to do the same. The conversation itself stays (the server and the
   * other people still have it): it leaves the list until something new arrives.
   */
  async deleteChat(conversationId: string): Promise<void> {
    let through = this.iso();
    const removed = await this.serial(async () => {
      const conversation = this.deps.store.conversation(conversationId);
      if (!conversation) return null;
      // Everything here now goes, whatever this device's clock says: received messages sort by the server's time.
      const [newest] = await this.deps.store.page(conversationId, null, 1);
      if (newest && newest.sortAt > through) through = newest.sortAt;
      const cleared = await this.clearChat(conversation, through);
      await this.deps.store.commit({ ...cleared.changes, conversations: [cleared.conversation] });
      return cleared.ids;
    });
    if (!removed) return;
    this.emit({ type: "removed", conversationId, ids: removed });
    this.emit({ type: "conversations" });
    await this.noteOwnDevices(conversationId, { type: "deleted", through });
  }

  /** Keep (or, for empty text, forget) what is typed and not sent in a chat (up-flow FL-3). This device only. */
  async setDraft(conversationId: string, text: string): Promise<void> {
    const changed = await this.serial(async () => {
      const conversation = this.deps.store.conversation(conversationId);
      if (!conversation) return false;
      const next = applyDraft(conversation, text, this.iso());
      if (next === conversation) return false;
      await this.deps.store.commit({ conversations: [next] });
      return true;
    });
    if (changed) this.emit({ type: "conversations" });
  }

  /** What deleting every message sorted at or before `through` changes. The caller commits it. */
  private async clearChat(
    conversation: ConversationRecord,
    through: string,
  ): Promise<{ changes: StoreChanges; conversation: ConversationRecord; ids: string[] }> {
    const store = this.deps.store;
    const ids = await store.messageIdsBefore(conversation.id, sortBoundThrough(through));
    const [newest] = await store.page(conversation.id, null, 1);
    // Something newer than the deletion (it arrived here first) stays, and so does the chat's place in the list.
    const survives = Boolean(newest && newest.sortAt > through);
    const unsent = store
      .outbox()
      .filter((entry) => entry.conversationId === conversation.id && ids.includes(entry.payload.kind === "reaction" ? entry.payload.targetId : entry.id) && (entry.payload.kind === "text" || entry.payload.kind === "reaction"))
      .map((entry) => entry.id);
    return {
      ids,
      conversation: survives ? { ...conversation, deletedAt: through } : clearedConversation(conversation, through),
      changes: { deleteMessages: ids, ...(unsent.length > 0 ? { deleteOutbox: unsent } : {}) },
    };
  }

  /** Queue a note about a chat for this member's other devices, when there are any. */
  private async noteOwnDevices(conversationId: string, change: ChatSyncChange): Promise<void> {
    if (this.stopped) return;
    let conversation = this.deps.store.conversation(conversationId);
    if (!conversation) return;
    if (conversation.devices === null) {
      await this.primeDevices(conversationId).catch(() => undefined);
      conversation = this.deps.store.conversation(conversationId);
      if (!conversation) return;
    }
    if (conversation.devices !== null && ownOtherDevices(conversation.devices, this.deps.userId, this.deps.deviceId).length === 0) return;
    await this.enqueue(conversationId, (id, sentAt): ChatSyncPayload => ({ v: 1, kind: "chat-sync", id, conversationId, sentAt, change }));
    this.pump();
  }

  /** Encrypt a note for this member's other devices only; the request says so, and the server holds it to that. */
  private async prepareOwnDevices(conversation: ConversationRecord, payload: WirePayload): Promise<{ body: SendMessageRequest }> {
    const targets = ownOtherDevices(conversation.devices, this.deps.userId, this.deps.deviceId);
    await this.startSessionsFor(targets);
    const plaintext = encodePayload(payload);
    const envelopes: OutgoingEnvelope[] = [];
    for (const device of targets) {
      if (!(await this.deps.crypto.hasSession(address(device)))) continue;
      const message = await this.deps.crypto.encrypt(address(device), plaintext);
      envelopes.push({ deviceId: device.deviceId, type: message.messageType, ciphertext: toBase64(message.body) });
    }
    return { body: { senderDeviceId: this.deps.deviceId, envelopes, ownDevicesOnly: true } };
  }

  /** Set disappearing-message timer for a conversation (0 = off) and broadcast to all members/devices (UP6). */
  async setDisappearing(conversationId: string, seconds: number): Promise<void> {
    if (!Number.isInteger(seconds) || seconds < 0 || seconds > MAX_DISAPPEARING_SECONDS) {
      throw new Error("Invalid disappearing messages duration.");
    }
    const notice = await this.serial(async () => {
      const conversation = this.deps.store.conversation(conversationId);
      if (!conversation || conversation.left) return null;
      const now = this.iso();
      const id = (this.deps.newId ?? newMessageId)();
      const notice: StoredMessage = {
        id,
        conversationId,
        sortAt: now,
        kind: "disappearing_event",
        senderUserId: this.deps.userId,
        mine: true,
        body: formatDisappearingNotice("You", seconds),
        sentAt: now,
      };
      const updated = this.withLast({ ...conversation, disappearingSeconds: seconds }, notice, 0);
      const payload: DisappearingPayload = {
        v: 1,
        kind: "disappearing",
        id,
        conversationId,
        sentAt: now,
        expiresInSeconds: seconds,
      };
      await this.deps.store.commit({
        messages: [notice],
        conversations: [updated],
        outbox: [{ id, conversationId, createdAt: now, payload, attempt: null, tries: 0 }],
      });
      return notice;
    });
    if (notice) {
      this.emit({ type: "messages", conversationId, messages: [notice] });
      this.emit({ type: "conversations" });
      this.pump();
    }
  }

  /** The account this messenger is for. */
  get userId(): string {
    return this.deps.userId;
  }

  /** The history to put in a backup (up-backup BK-2): conversations, then their messages. */
  backupHistory(options?: HistoryOptions): AsyncGenerator<BackupRecord> {
    return historyRecords(this.deps.store, options);
  }

  /** What "include photos and files" would add to a backup (up-media MD-7). */
  backupAttachmentTotals(): Promise<{ count: number; bytes: number }> {
    return attachmentTotals(this.deps.store);
  }

  /** Puts a backup's history in this device's store (up-backup BK-3): adds what is missing, never replaces. */
  async restoreBackup(records: BackupRecord[]): Promise<RestoreOutcome> {
    const outcome = await this.serial(() => restoreHistory(this.deps.store, records));
    this.emit({ type: "conversations" });
    return outcome;
  }

  /** Search encrypted local message history with zero server requests (UP6). */
  searchLocalMessages(query: string, limit = 50): Promise<StoredMessage[]> {
    return this.deps.store.searchMessages(query, limit, this.iso());
  }

  /**
   * Delete any disappearing messages whose timer has elapsed (UP6), and from
   * the server the attachments this member sent with them (UP-20). A delete
   * that fails is tried again on the next sweep, while this page lives.
   */
  async pruneExpired(): Promise<void> {
    const nowMs = this.deps.now();
    // Nothing is due (HD-10): do not read the whole store to find that out
    // again. A full look still happens now and then, for what another window stored.
    const due = this.nextExpiryAt === undefined || (this.nextExpiryAt !== null && this.nextExpiryAt <= nowMs);
    if (!due && nowMs - this.lastFullSweepAt < EXPIRY_FULL_SWEEP_MS) {
      if (this.attachmentsToDelete.size > 0) await this.deleteExpiredAttachments();
      return;
    }
    this.lastFullSweepAt = nowMs;
    const removed = await this.serial(async () => {
      // Set before the look, so a message stored while it runs still lowers it.
      this.nextExpiryAt = null;
      try {
        const swept = await this.deps.store.sweepExpiredMessages(new Date(nowMs).toISOString());
        if (swept.nextExpiresAt) this.noteExpiry(swept.nextExpiresAt);
        return swept.removed;
      } catch (error) {
        // Not looked after all: look again next time.
        this.nextExpiryAt = undefined;
        throw error;
      }
    });
    for (const item of removed) {
      for (const id of item.ownAttachments) this.attachmentsToDelete.add(id);
    }
    if (removed.length > 0) {
      for (const item of removed) {
        this.emit({ type: "removed", conversationId: item.conversationId, ids: item.ids });
      }
      this.emit({ type: "conversations" });
    }
    await this.deleteExpiredAttachments();
  }

  /** Attachments of expired messages still to delete from the server. */
  private readonly attachmentsToDelete = new Set<string>();

  private async deleteExpiredAttachments(): Promise<void> {
    const remove = this.deps.api.deleteAttachment;
    if (!remove) return;
    for (const id of [...this.attachmentsToDelete]) {
      // Another sweep is already asking for this one (up-actions AC-2 starts a sweep per delete).
      if (this.attachmentsBeingDeleted.has(id)) continue;
      this.attachmentsBeingDeleted.add(id);
      try {
        await remove.call(this.deps.api, id);
        this.attachmentsToDelete.delete(id);
      } catch (error) {
        // 404: gone already, which is what was wanted. Anything else: next sweep.
        if ((error as { status?: unknown }).status === 404) this.attachmentsToDelete.delete(id);
      } finally {
        this.attachmentsBeingDeleted.delete(id);
      }
    }
  }

  private readonly attachmentsBeingDeleted = new Set<string>();

  async markRead(conversationId: string): Promise<void> {
    let queuedReceipt = false;
    let changedConv = false;
    let clearedMark = false;
    await this.serial(async () => {
      const conversation = this.deps.store.conversation(conversationId);
      if (!conversation) return;
      const changes: StoreChanges = {};
      if (conversation.unread > 0 || conversation.markedUnread || conversation.mentioned) {
        changes.conversations = [
          { ...conversation, unread: 0, ...(conversation.markedUnread ? { markedUnread: false } : {}), ...(conversation.mentioned ? { mentioned: false } : {}) },
        ];
        changedConv = true;
        clearedMark = Boolean(conversation.markedUnread);
      }
      if (this._readReceiptsEnabled && !conversation.left) {
        const recent = await this.deps.store.page(conversationId, null, 60);
        const toAck = recent.filter((m) => !m.mine && m.kind === "text" && !m.readReceiptSent);
        if (toAck.length > 0) {
          changes.messages = toAck.map((m) => ({ ...m, readReceiptSent: true }));
          const id = (this.deps.newId ?? newMessageId)();
          const now = this.iso();
          const receipt: ReceiptPayload = {
            v: 1,
            kind: "receipt",
            id,
            conversationId,
            sentAt: now,
            receipt: { type: "read", ids: toAck.map((m) => m.id).slice(-MAX_RECEIPT_IDS) },
          };
          changes.outbox = [{ id, conversationId, createdAt: now, payload: receipt, attempt: null, tries: 0 }];
          queuedReceipt = true;
        }
      }
      if (changedConv || queuedReceipt) await this.deps.store.commit(changes);
    });
    if (changedConv) this.emit({ type: "conversations" });
    if (queuedReceipt) this.pump();
    if (clearedMark) await this.noteOwnDevices(conversationId, { type: "unread", value: false });
  }

  /**
   * Read receipts for messages that have been on screen (up-flow FL-5):
   * however far back they are, not only the newest page that `markRead`
   * covers when a chat is opened. Nothing is sent for a message that already
   * has its receipt, with receipts turned off, or in a group this member left.
   */
  async markShown(conversationId: string, ids: readonly string[]): Promise<void> {
    if (!this._readReceiptsEnabled || ids.length === 0) return;
    let queued = false;
    await this.serial(async () => {
      const conversation = this.deps.store.conversation(conversationId);
      if (!conversation || conversation.left) return;
      const toAck: StoredMessage[] = [];
      for (const id of new Set(ids)) {
        const message = await this.deps.store.message(id);
        if (message && message.conversationId === conversationId && !message.mine && message.kind === "text" && !message.readReceiptSent) toAck.push(message);
      }
      if (toAck.length === 0) return;
      const outbox: OutboxRecord[] = [];
      for (let i = 0; i < toAck.length; i += MAX_RECEIPT_IDS) {
        const id = (this.deps.newId ?? newMessageId)();
        const now = this.iso();
        const receipt: ReceiptPayload = {
          v: 1,
          kind: "receipt",
          id,
          conversationId,
          sentAt: now,
          receipt: { type: "read", ids: toAck.slice(i, i + MAX_RECEIPT_IDS).map((message) => message.id) },
        };
        outbox.push({ id, conversationId, createdAt: now, payload: receipt, attempt: null, tries: 0 });
      }
      await this.deps.store.commit({ messages: toAck.map((message) => ({ ...message, readReceiptSent: true })), outbox });
      queued = true;
    });
    if (queued) this.pump();
  }

  // -- contacts and safety numbers ------------------------------------------------

  /** The sixty-digit safety number and the QR bytes, or null before any key of theirs is known. */
  async safetyNumber(userId: string): Promise<{ display: string; scannable: Uint8Array } | null> {
    const contact = this.deps.store.contact(userId);
    if (!contact?.identityKey) return null;
    return this.deps.crypto.fingerprint(utf8(this.deps.userId), utf8(userId), fromBase64(contact.identityKey));
  }

  // -- blocked people (up-safety SF-1; the list itself is the server's: lib/up/safety/blocks.ts) --

  /** Whether the member has blocked this person. The one question calls, Status and the thread ask. */
  isPersonBlocked(userId: string): boolean {
    return Boolean(this.deps.store.contact(userId)?.blocked);
  }

  blockedPeople(): string[] {
    return this.deps.store.contacts().filter((contact) => contact.blocked).map((contact) => contact.userId);
  }

  /** Keep on this device that the person is (or is no longer) blocked. Telling the server is the caller's job. */
  async setPersonBlocked(userId: string, blocked: boolean): Promise<void> {
    if (userId === this.deps.userId || this.isPersonBlocked(userId) === blocked) return;
    await this.serial(async () => {
      const contact = this.deps.store.contact(userId) ?? { userId, identityKey: null, verified: false, change: null };
      await this.deps.store.commit({ contacts: [{ ...contact, blocked }] });
    });
    if (blocked) for (const conversationId of [...this.typingByConversation.keys()]) this.setTypingUser(conversationId, userId, false);
    this.emit({ type: "contacts" });
    this.emit({ type: "status" });
  }

  async setVerified(userId: string, verified: boolean): Promise<void> {
    await this.serial(async () => {
      const contact = this.deps.store.contact(userId) ?? { userId, identityKey: null, verified: false, change: null };
      await this.deps.store.commit({ contacts: [{ ...contact, verified }] });
    });
    this.emit({ type: "contacts" });
  }

  /** The member has seen the change: clear the banner, and send what was waiting. */
  async acknowledgeIdentityChange(userId: string): Promise<void> {
    const unblocked: StoredMessage[] = [];
    await this.serial(async () => {
      const contact = this.deps.store.contact(userId);
      if (!contact?.change) return;
      const changes: StoreChanges = { contacts: [{ ...contact, change: null }], messages: [] };
      for (const entry of this.deps.store.outbox()) {
        if (entry.payload.kind !== "text") continue;
        const message = await this.deps.store.message(entry.id);
        if (message?.status === "blocked") {
          const next = { ...message, status: "pending" as const };
          changes.messages!.push(next);
          unblocked.push(next);
        }
      }
      await this.deps.store.commit(changes);
    });
    this.emit({ type: "contacts" });
    this.emitMessages(unblocked);
    this.pump();
  }

  private emitMessages(messages: StoredMessage[]): void {
    const byConversation = new Map<string, StoredMessage[]>();
    for (const message of messages) {
      const list = byConversation.get(message.conversationId) ?? [];
      list.push(message);
      byConversation.set(message.conversationId, list);
    }
    for (const [conversationId, list] of byConversation) this.emit({ type: "messages", conversationId, messages: list });
  }

  /**
   * Note the identity key seen for someone. Returns the contact to write and,
   * when the key changed, the notice for their direct conversation.
   */
  private observeIdentity(
    userId: string,
    identityKey: string,
  ): { contact: ContactRecord | null; notice: StoredMessage | null; groupNotices: StoredMessage[] } {
    if (userId === this.deps.userId) return { contact: null, notice: null, groupNotices: [] };
    const contact = this.deps.store.contact(userId);
    if (!contact || contact.identityKey === null) {
      // `...contact` keeps what else is known of them: a block made before any key was seen (SF-1).
      return { contact: { ...contact, userId, identityKey, verified: contact?.verified ?? false, change: null }, notice: null, groupNotices: [] };
    }
    if (contact.identityKey === identityKey) return { contact: null, notice: null, groupNotices: [] };
    const at = this.iso();
    const next: ContactRecord = {
      // A new security code does not lift a block (SF-1), nor forget which devices were seen (SF-5).
      ...(contact.blocked ? { blocked: true } : {}),
      ...(contact.devices ? { devices: contact.devices } : {}),
      userId,
      identityKey,
      verified: false,
      change: {
        previousKey: contact.change?.previousKey ?? contact.identityKey,
        at,
        wasVerified: contact.verified || (contact.change?.wasVerified ?? false),
      },
    };
    const conversation = this.deps.store.directConversationWith(userId);
    const notice: StoredMessage | null = conversation
      ? {
          id: `idc_${(this.deps.newId ?? newMessageId)()}`,
          conversationId: conversation.id,
          sortAt: at,
          kind: "identity_changed",
          senderUserId: userId,
          subjectUserId: userId,
          mine: false,
          sentAt: at,
        }
      : null;
    // SF-5: the groups shared with them are told too, not only the direct chat.
    const groupNotices = groupIdentityNotices(this.deps.store.conversations(), userId, at, this.deps.newId ?? newMessageId);
    return { contact: next, notice, groupNotices };
  }

  /** The store changes that put `notices` in their threads (each conversation's last message with them). */
  private noticeChanges(notices: StoredMessage[]): { messages: StoredMessage[]; conversations: ConversationRecord[] } {
    const conversations: ConversationRecord[] = [];
    const messages: StoredMessage[] = [];
    for (const notice of notices) {
      const conversation = this.deps.store.conversation(notice.conversationId);
      if (!conversation) continue;
      messages.push(notice);
      conversations.push(this.withLast(conversation, notice, 0));
    }
    return { messages, conversations };
  }

  private blockedBy(conversation: ConversationRecord): string | null {
    for (const member of conversation.memberIds) {
      if (member === this.deps.userId) continue;
      if (this.deps.store.contact(member)?.change?.wasVerified) return member;
    }
    return null;
  }

  // -- sending ----------------------------------------------------------------

  /** Write a text message and start sending it. Resolves once it is stored (one clock icon). */
  async sendText(
    conversationId: string,
    text: string,
    options?: { replyTo?: ReplyQuote; attachment?: AttachmentRef; id?: string; upload?: string; extras?: TextExtras; preview?: LinkPreview },
  ): Promise<StoredMessage> {
    const extras = pickTextExtras(options?.extras ?? {});
    const attachment = options?.attachment;
    // A link's preview (up-media MD-5), checked as a receiver would check it.
    const preview = attachment ? undefined : validateLinkPreview(options?.preview);
    const body = text.trim();
    if (!body) throw new Error("A message needs some text.");
    if (body.length > MAX_TEXT_LENGTH) throw new Error("That message is too long.");
    const replyTo = options?.replyTo
      ? {
          messageId: options.replyTo.messageId,
          senderUserId: options.replyTo.senderUserId,
          excerpt: options.replyTo.excerpt.slice(0, MAX_REPLY_EXCERPT_LENGTH),
        }
      : undefined;
    const message = await this.serial(async () => {
      const conversation = this.deps.store.conversation(conversationId);
      if (!conversation) throw new Error("That conversation is not open in this browser.");
      if (!mayPost(conversation, this.deps.userId)) throw new Error("Only admins can send messages to this group.");
      const nowMs = this.deps.now();
      const now = new Date(nowMs).toISOString();
      const id = options?.id ?? (this.deps.newId ?? newMessageId)();
      const ttl = conversation.disappearingSeconds && conversation.disappearingSeconds > 0 ? conversation.disappearingSeconds : undefined;
      const expiresAt = ttl ? new Date(nowMs + ttl * 1000).toISOString() : undefined;
      const payload: TextPayload = {
        v: 1,
        kind: "text",
        id,
        conversationId,
        sentAt: now,
        body,
        ...(replyTo ? { replyTo } : {}),
        ...(ttl ? { expiresInSeconds: ttl } : {}),
        ...(attachment ? { attachment } : {}),
        ...extras,
        ...(preview ? { preview } : {}),
      };
      const stored: StoredMessage = {
        id,
        conversationId,
        sortAt: now,
        kind: "text",
        senderUserId: this.deps.userId,
        mine: true,
        body,
        sentAt: now,
        status: this.blockedBy(conversation) ? "blocked" : "pending",
        ...sentState(conversation, this.deps.userId),
        ...(replyTo ? { replyTo } : {}),
        ...(expiresAt ? { expiresAt } : {}),
        ...(attachment ? { attachment } : {}),
        ...extras,
        ...(preview ? { preview } : {}),
      };
      await this.deps.store.commit({
        messages: [stored],
        conversations: [this.withLast(conversation, stored, 0)],
        outbox: [
          { id, conversationId, createdAt: now, payload, attempt: null, tries: 0, ...(options?.upload ? { upload: { localId: options.upload } } : {}) },
        ],
      });
      return stored;
    });
    this.emit({ type: "messages", conversationId, messages: [message] });
    this.emit({ type: "conversations" });
    this.pump();
    return message;
  }

  /**
   * Send an image, file or voice note (UP5). The bytes are sealed here under a
   * fresh key; the ciphertext is kept on this device and the message, carrying
   * the key, is stored and queued at once (up-media MD-1). The outbox then
   * uploads the ciphertext and sends the message like a text, now or when the
   * connection returns. Resolves once the message is stored; throws before
   * anything is stored if the file is too large.
   */
  async sendAttachment(
    conversationId: string,
    file: AttachmentSource,
    options?: { caption?: string; replyTo?: ReplyQuote },
  ): Promise<{ message: StoredMessage; attachment: AttachmentRef }> {
    if (!this.deps.api.uploadAttachment) throw new Error("Attachments are not available here.");
    if (file.bytes.byteLength > ATTACHMENT_MAX_BYTES) throw new Error("Files can be at most 25 MB.");
    const sealed = await sealAttachment(file.bytes);
    // A made-up id until the upload gives the server's: see `uploadFirst`.
    const id = newLocalAttachmentId();
    // Everything that describes the file goes through the same check a receiver makes.
    const attachment = validateAttachmentRef({ ...file, bytes: undefined, id, key: sealed.key, digest: sealed.digest, size: file.bytes.byteLength });
    const caption = options?.caption?.trim().slice(0, MAX_TEXT_LENGTH);
    const messageId = (this.deps.newId ?? newMessageId)();
    await this.uploads.put({ id, messageId, conversationId, ciphertext: sealed.ciphertext, createdAt: this.deps.now() });
    try {
      const message = await this.sendText(conversationId, caption || attachmentLabel(attachment), {
        attachment,
        id: messageId,
        upload: id,
        ...(options?.replyTo ? { replyTo: options.replyTo } : {}),
      });
      return { message, attachment };
    } catch (error) {
      await this.uploads.delete(id).catch(() => undefined);
      throw error;
    }
  }

  /**
   * An outbox entry whose attachment is not on the server yet (up-media MD-1):
   * upload the kept ciphertext, then put the server's id in the stored message
   * and in the payload still to send. "later": the server could not be
   * reached, try again; "done": there is nothing (left) to send.
   */
  private async uploadFirst(entry: OutboxRecord): Promise<OutboxRecord | "later" | "done"> {
    const upload = entry.upload;
    const payload = entry.payload;
    if (!upload || upload.id || payload.kind !== "text" || !payload.attachment) return entry;
    const [message, pending] = await Promise.all([
      this.deps.store.message(entry.id),
      this.uploads.get(upload.localId).catch(() => undefined),
    ]);
    if (!message || !pending || !this.deps.api.uploadAttachment) {
      // Deleted before it went, or its bytes are gone: there is nothing to send.
      await this.uploads.delete(upload.localId).catch(() => undefined);
      await this.finish([entry.id], entry, "failed");
      return "done";
    }
    let id: string;
    try {
      // Checked and started inside the queue deletes run in (up-actions AC-2): a
      // message deleted, or a send cancelled, before this point is never uploaded.
      const start = this.deps.api.uploadAttachment.bind(this.deps.api);
      const started = await this.serial(async () => {
        if (!this.queued(entry.id) || !(await this.deps.store.hasMessage(entry.id))) return null;
        const result = start(pending.ciphertext);
        result.catch(() => undefined);
        return { result };
      });
      if (!started) {
        await this.uploads.delete(upload.localId).catch(() => undefined);
        await this.finish([entry.id], entry, "failed");
        return "done";
      }
      ({ id } = await started.result);
    } catch (error) {
      const status = statusOf(error);
      if (status === 0 || status >= 500 || status === 429) return "later";
      // Refused: the bytes are kept, so "Try again" can upload them.
      await this.finish([entry.id], entry, "failed");
      return "done";
    }
    const next: OutboxRecord = { ...entry, payload: { ...payload, attachment: { ...payload.attachment, id } }, upload: { ...upload, id } };
    const changed = await this.serial(async () => {
      // Deleted for everyone while it uploaded (up-actions AC-2): the send is cancelled and must not come back.
      if (!this.queued(entry.id)) return "cancelled" as const;
      const stored = await this.deps.store.message(entry.id);
      // Deleted from this device while its bytes were on their way up (up-media MD-2): the same.
      if (!stored?.attachment) {
        await this.deps.store.commit({ deleteOutbox: [entry.id] });
        return "cancelled" as const;
      }
      const updated = { ...stored, attachment: { ...stored.attachment, id } };
      await this.deps.store.commit({ outbox: [next], messages: [updated] });
      return updated;
    });
    if (changed === "cancelled") {
      await this.uploads.delete(upload.localId).catch(() => undefined);
      // Nobody will be sent its key: take the ciphertext off the server again.
      this.actions.forgetAttachments([id]);
      return "done";
    }
    this.emitMessages([changed]);
    // The ciphertext stays as this device's copy where the store keeps media (up-media MD-6).
    await (this.uploads.promote ? this.uploads.promote(upload.localId, id) : this.uploads.delete(upload.localId)).catch(() => undefined);
    return next;
  }

  /** Forget kept ciphertext whose message is gone or already carries the server's id. Never throws. */
  private async sweepUploads(): Promise<void> {
    try {
      const cutoff = this.deps.now() - 60_000;
      for (const pending of await this.uploads.list()) {
        if (pending.createdAt > cutoff) continue;
        const message = await this.deps.store.message(pending.messageId);
        if (message?.attachment?.id !== pending.id) await this.uploads.delete(pending.id);
      }
    } catch {
      // Best effort: the next start tries again.
    }
  }

  /** Toggle or set an emoji reaction on a message (UP6). Pass `""` or the same emoji to remove. */
  async sendReaction(conversationId: string, targetId: string, emoji: string): Promise<StoredMessage | null> {
    const trimmed = emoji.trim();
    if (trimmed.length > MAX_REACTION_EMOJI_LENGTH) throw new Error("Reaction is too long.");
    const updated = await this.serial(async () => {
      const conversation = this.deps.store.conversation(conversationId);
      if (!conversation || conversation.left) return null;
      const target = await this.deps.store.message(targetId);
      if (!target || target.conversationId !== conversationId || target.deletedBy) return null;
      const prev = target.reactions?.[this.deps.userId];
      const nextEmoji = trimmed === "" || prev === trimmed ? "" : trimmed;
      const nextReactions: Record<string, string> = { ...(target.reactions ?? {}) };
      if (nextEmoji) nextReactions[this.deps.userId] = nextEmoji;
      else delete nextReactions[this.deps.userId];
      const nextMessage: StoredMessage = { ...target };
      if (Object.keys(nextReactions).length > 0) nextMessage.reactions = nextReactions;
      else delete nextMessage.reactions;
      const now = this.iso();
      const id = (this.deps.newId ?? newMessageId)();
      const payload: ReactionPayload = {
        v: 1,
        kind: "reaction",
        id,
        conversationId,
        sentAt: now,
        targetId,
        emoji: nextEmoji,
      };
      await this.deps.store.commit({
        messages: [nextMessage],
        outbox: [{ id, conversationId, createdAt: now, payload, attempt: null, tries: 0 }],
      });
      return nextMessage;
    });
    if (updated) {
      this.emit({ type: "messages", conversationId, messages: [updated] });
      this.pump();
    }
    return updated;
  }

  /**
   * Send an ephemeral typing indicator (UP6). Never written to the outbox or
   * Mailbox storage; throttled to once per 3 seconds for `"started"`.
   */
  async sendTyping(conversationId: string, action: "started" | "stopped"): Promise<void> {
    const conversation = this.deps.store.conversation(conversationId);
    if (!conversation || conversation.left || !conversation.devices || conversation.devices.length === 0) return;
    if (this.blockedBy(conversation)) return;
    const now = this.deps.now();
    if (action === "started") {
      const last = this.lastTypingSentAt.get(conversationId) ?? 0;
      if (now - last < 3_000) return;
      this.lastTypingSentAt.set(conversationId, now);
    } else {
      this.lastTypingSentAt.delete(conversationId);
    }
    const payload: TypingPayload = {
      v: 1,
      kind: "typing",
      id: (this.deps.newId ?? newMessageId)(),
      conversationId,
      sentAt: this.iso(),
      action,
    };
    try {
      const bytes = encodePayload(payload);
      const envelopes: OutgoingEnvelope[] = [];
      for (const device of conversation.devices) {
        if (device.deviceId === this.deps.deviceId) continue;
        const remote = address(device);
        if (!(await this.deps.crypto.hasSession(remote))) return;
        const encrypted = await this.deps.crypto.encrypt(remote, bytes);
        envelopes.push({
          deviceId: device.deviceId,
          type: encrypted.messageType,
          ciphertext: toBase64(encrypted.body),
        });
      }
      if (envelopes.length === 0) return;
      const body: SendMessageRequest = {
        senderDeviceId: this.deps.deviceId,
        envelopes,
        ephemeral: true,
      };
      await this.deps.api.sendMessage(conversationId, body, (this.deps.newIdempotencyKey ?? randomUuid)());
    } catch {
      // Ephemeral: best-effort only.
    }
  }

  /** Decrypt and apply an ephemeral frame (typing indicator). Never writes to MessageStore. */
  async receiveEphemeral(envelope: EphemeralEnvelope): Promise<void> {
    if (envelope.senderUserId === this.deps.userId) return;
    // SF-1: nothing shows that a blocked person is typing, in a group either.
    if (this.isPersonBlocked(envelope.senderUserId)) return;
    try {
      const sender: Address = { name: envelope.senderUserId, deviceId: envelope.senderDeviceNumber };
      const bytes = fromBase64(envelope.ciphertext);
      const plaintext =
        envelope.type === SENDER_KEY_MESSAGE_TYPE
          ? await this.deps.crypto.groupDecrypt(sender, bytes)
          : await this.deps.crypto.decrypt(sender, { messageType: envelope.type, body: bytes });
      const payload = decodePayload(plaintext);
      if (payload.conversationId !== envelope.conversationId) return;
      if (payload.kind === "typing") {
        this.setTypingUser(envelope.conversationId, envelope.senderUserId, payload.action === "started");
      }
      if (payload.kind === "call") {
        const { senderUserId, senderDeviceId, senderDeviceNumber } = envelope;
        this.callListener?.({ payload, senderUserId, senderDeviceId, senderDeviceNumber, fromSelf: false, receivedAt: null });
      }
    } catch {
      // Ephemeral frames are never stored or retried.
    }
  }

  /** Send a failed message again. */
  async retry(messageId: string): Promise<void> {
    const message = await this.serial(async () => {
      const stored = await this.deps.store.message(messageId);
      if (!stored || !stored.mine || stored.kind !== "text" || stored.status !== "failed") return null;
      const next: StoredMessage = { ...stored, status: "pending" };
      // The timer it was written under goes with it again (HD-10), or the others would keep it for good.
      const ttl = stored.expiresAt ? Math.round((Date.parse(stored.expiresAt) - Date.parse(stored.sentAt)) / 1000) : 0;
      const payload: TextPayload = {
        v: 1,
        kind: "text",
        id: stored.id,
        conversationId: stored.conversationId,
        sentAt: stored.sentAt,
        body: stored.body ?? "",
        ...(stored.replyTo ? { replyTo: stored.replyTo } : {}),
        ...(ttl > 0 ? { expiresInSeconds: ttl } : {}),
        ...(stored.attachment ? { attachment: stored.attachment } : {}),
        ...pickTextExtras(stored),
        ...(stored.preview ? { preview: stored.preview } : {}),
      };
      // Its attachment never reached the server: upload it first (up-media MD-1).
      const pending = stored.attachment ? await this.uploads.get(stored.attachment.id).catch(() => undefined) : undefined;
      await this.deps.store.commit({
        messages: [next],
        outbox: [
          {
            id: stored.id,
            conversationId: stored.conversationId,
            createdAt: this.iso(),
            payload,
            attempt: null,
            tries: 0,
            ...(pending ? { upload: { localId: pending.id } } : {}),
          },
        ],
      });
      return next;
    });
    if (message) {
      this.emitMessages([message]);
      this.pump();
    }
  }

  /** Delete a message from this browser only. */
  async deleteForMe(conversationId: string, messageId: string): Promise<void> {
    await this.serial(async () => {
      const conversation = this.deps.store.conversation(conversationId);
      // Still waiting to be sent: deleted here means it does not go (HD-10),
      // and an attachment that was waiting to be uploaded is not kept either.
      const unsent = this.deps.store.outbox().find((entry) => entry.id === messageId);
      const changes: StoreChanges = { deleteMessages: [messageId], ...(unsent ? { deleteOutbox: [messageId] } : {}) };
      if (conversation?.last?.id === messageId) {
        const [previous] = await this.deps.store.page(conversationId, null, 2).then((page) =>
          page.filter((message) => message.id !== messageId).slice(-1),
        );
        changes.conversations = [
          {
            ...conversation,
            last: previous ? this.lastOf(previous) : null,
          },
        ];
      }
      await this.deps.store.commit(changes);
      if (unsent?.upload && !unsent.upload.id) await this.uploads.delete(unsent.upload.localId).catch(() => undefined);
    });
    this.emit({ type: "removed", conversationId, ids: [messageId] });
    this.emit({ type: "conversations" });
  }

  private lastOf(message: StoredMessage): ConversationRecord["last"] {
    return {
      id: message.id,
      kind: message.kind,
      preview: previewOf(message, (id) => this.name(id), this.deps.userId),
      mine: message.mine,
      senderUserId: message.senderUserId,
      ...(message.status ? { status: message.status } : {}),
      at: message.sentAt,
      ...(message.deletedBy ? { deleted: true } : {}),
      ...(message.call ? { call: message.call } : {}),
    };
  }

  private withLast(conversation: ConversationRecord, message: StoredMessage, unreadDelta: number): ConversationRecord {
    const newer = !conversation.last || message.sortAt >= conversation.lastActivityAt;
    return {
      ...conversation,
      last: newer ? this.lastOf(message) : conversation.last,
      lastActivityAt: newer ? message.sortAt : conversation.lastActivityAt,
      unread: conversation.unread + unreadDelta,
    };
  }

  /** Start (or continue) sending what is in the outbox. Never throws. */
  pump(): void {
    if (this.stopped) return;
    if (this.retryTimer !== null) {
      (this.deps.clearTimer ?? clearTimeout)(this.retryTimer as ReturnType<typeof setTimeout>);
      this.retryTimer = null;
    }
    if (!this.uploadsSwept) {
      this.uploadsSwept = true;
      void this.sweepUploads();
    }
    // Each lane pumps on its own (see LANES above): a text is never held until
    // a receipt's round trip ends, nor the other way round.
    for (const lane of LANES) this.pumpLane(lane);
  }

  private pumpLane(lane: Lane): void {
    if (this.pumping[lane]) {
      this.pumpAgain[lane] = true;
      return;
    }
    this.pumping[lane] = (async () => {
      do {
        this.pumpAgain[lane] = false;
        await this.drain(lane);
      } while (this.pumpAgain[lane] && !this.stopped);
    })()
      .catch(() => undefined)
      .finally(() => {
        this.pumping[lane] = null;
      });
  }

  /** Resolves once no pump is running. */
  async idle(): Promise<void> {
    for (;;) {
      const running = LANES.map((lane) => this.pumping[lane]).filter((run): run is Promise<void> => run !== null);
      if (running.length === 0) break;
      await Promise.all(running);
    }
    await this.queue;
  }

  private scheduleRetry(): void {
    if (this.stopped || this.retryTimer !== null) return;
    this.failures++;
    const delay = this.deps.retryDelayMs?.(this.failures) ?? Math.min(30_000, 1000 * 2 ** Math.min(this.failures - 1, 5));
    this.retryTimer = (this.deps.setTimer ?? setTimeout)(() => {
      this.retryTimer = null;
      this.pump();
    }, delay);
  }

  private async drain(lane: Lane): Promise<void> {
    const done = new Set<string>();
    // Conversations with an entry that has to wait: what is behind it there waits too, in order.
    const waiting = new Set<string>();
    let owed = false;
    let inARow = 0;
    for (;;) {
      if (this.stopped) return;
      const entry = this.deps.store
        .outbox()
        .find((candidate) => !done.has(candidate.id) && laneOf(candidate) === lane && !waiting.has(candidate.conversationId));
      if (!entry) {
        if (owed) this.scheduleRetry();
        return;
      }
      done.add(entry.id);
      const outcome = await this.deliver(entry);
      if (outcome === "later" || outcome === "stalled") {
        // One entry that cannot go now does not hold up the other conversations (HD-10)…
        if (await this.giveUp(entry, outcome === "stalled")) continue;
        waiting.add(entry.conversationId);
        owed = true;
        // …unless nothing is going anywhere: then stop asking until the pause is over.
        if (++inARow >= OUTBOX_MAX_WAITING) {
          this.scheduleRetry();
          return;
        }
        continue;
      }
      if (outcome === "carried") {
        // The mesh has it; the server road still owes it. Do not hold up what is behind it.
        owed = true;
        continue;
      }
      inARow = 0;
      if (!owed) this.failures = 0;
    }
  }

  /**
   * An entry that had to wait: has it waited long enough to stop (HD-10)?
   * Past the deadline, or put off too often for a reason of its own, it is
   * taken out of the outbox and a message shows as failed. `stalled`: this
   * wait was for a reason of its own, and counts.
   */
  private async giveUp(tried: OutboxRecord, stalled: boolean): Promise<boolean> {
    const entry = this.deps.store.outbox().find((candidate) => candidate.id === tried.id);
    if (!entry) return true;
    const stalls = (entry.stalls ?? 0) + (stalled ? 1 : 0);
    const age = this.deps.now() - Date.parse(entry.createdAt);
    if (stalls < OUTBOX_MAX_STALLS && !(age > OUTBOX_DEADLINE_MS)) {
      if (stalled) await this.keepQueued({ ...entry, stalls });
      return false;
    }
    await this.finish([entry.id], entry, "failed");
    return true;
  }

  /**
   * Try one outbox entry (receipts of one conversation travel together).
   * "done": sent, failed for good, or waiting on the member. "later": try again after a pause.
   * "stalled": the same, for a reason that is not the road, so it counts towards giving up.
   * "carried": the mesh carried it and the server road is down: try again later, but go on to the next.
   */
  private async deliver(first: OutboxRecord): Promise<"done" | "later" | "stalled" | "carried"> {
    let entry = first;
    let merged: string[] = [entry.id];
    // Receipts not yet tried, for the same conversation, go as one message.
    if (entry.payload.kind === "receipt" && !entry.attempt) {
      const group = this.deps.store
        .outbox()
        .filter(
          (other) =>
            other.payload.kind === "receipt" &&
            !other.attempt &&
            other.conversationId === entry.conversationId &&
            other.payload.receipt.type === (entry.payload as ReceiptPayload).receipt.type,
        );
      // As many of them as fit in one receipt; the rest go in the next (up-flow FL-5: nothing is cut off).
      const together = new Set<string>();
      merged = [];
      for (const other of group) {
        const theirs = (other.payload as ReceiptPayload).receipt.ids;
        const more = theirs.filter((id) => !together.has(id)).length;
        if (merged.length > 0 && together.size + more > MAX_RECEIPT_IDS) break;
        for (const id of theirs) together.add(id);
        merged.push(other.id);
      }
      const ids = [...together].slice(0, MAX_RECEIPT_IDS);
      entry = { ...entry, payload: { ...(entry.payload as ReceiptPayload), receipt: { ...(entry.payload as ReceiptPayload).receipt, ids } } };
    }

    if (entry.upload && !entry.upload.id) {
      const uploaded = await this.uploadFirst(entry);
      if (uploaded === "later" || uploaded === "done") return uploaded;
      entry = uploaded;
    }

    for (let tries = 0; tries < MAX_PREPARED_TRIES; tries++) {
      if (this.stopped) return "later";
      // Cancelled while it waited or was being prepared (its message was deleted): nothing to send.
      if (!this.queued(entry.id)) return "done";
      const conversation = this.deps.store.conversation(entry.conversationId);
      if (!conversation) {
        await this.finish(merged, entry, "failed");
        return "done";
      }
      if (entry.payload.kind === "text" && this.blockedBy(conversation)) {
        await this.setStatus(entry, "blocked");
        return "done";
      }
      if ((entry.payload.kind === "chat-sync" || isOwnDevicesKind(entry.payload.kind)) && entry.tries >= CHAT_SYNC_MAX_TRIES) {
        await this.finish(merged, entry, "failed");
        return "done";
      }

      let attempt = entry.attempt;
      if (!attempt) {
        try {
          const payload = entry.payload;
          const prepared = await this.exclusive(() => this.prepare(conversation, payload));
          attempt = {
            idempotencyKey: (this.deps.newIdempotencyKey ?? randomUuid)(),
            body: prepared.body,
            ...(prepared.senderKey ? { senderKey: prepared.senderKey } : {}),
          };
        } catch (error) {
          if (error instanceof Blocked) {
            if (entry.payload.kind === "text") await this.setStatus(entry, "blocked");
            return "done";
          }
          // The network or the server being down: wait as long as it takes. A refusal with a
          // reason (the server's, or the key store's) counts against the entry.
          const status = statusOf(error);
          const fromApi = typeof (error as { status?: unknown } | null)?.status === "number";
          const refused = fromApi ? status >= 400 && status < 500 && status !== 429 : codeOf(error) !== "";
          return refused ? "stalled" : "later";
        }
        // Kept before it is sent: if the answer is lost, the same request goes again.
        entry = { ...entry, attempt, tries: entry.tries + 1 };
        const toWrite = entry;
        if (!(await this.keepQueued(toWrite))) return "done";
      }

      let response: SendMessageResponse;
      try {
        response = await this.deps.api.sendMessage(entry.conversationId, attempt.body, attempt.idempotencyKey);
      } catch (error) {
        const status = statusOf(error);
        const code = codeOf(error);
        if (status === 409 && code === "device_list_mismatch") {
          const details = detailsOf<DeviceListMismatchDetails>(error);
          if (details?.devices) {
            // A note for own devices is answered with own devices only: everyone else's stay as known.
            const own = entry.payload.kind === "chat-sync" || isOwnDevicesKind(entry.payload.kind);
            await this.setDevices(conversation.id, own ? mergeOwnDevices(conversation.devices, this.deps.userId, details.devices) : details.devices);
          }
          entry = await this.clearAttempt(entry);
          continue;
        }
        if (status === 502 && code === "delivery_incomplete") {
          // Everyone again, freshly encrypted, under a new key. `failed` says who missed it;
          // the API has no way to send to them alone.
          void detailsOf<DeliveryIncompleteDetails>(error);
          entry = await this.clearAttempt(entry);
          continue;
        }
        if (status === 0 && code === MESH_CARRIED && !entry.meshCarried) {
          // The mesh took it to the phones nearby: one tick and the road mark now; the server road later.
          const carried = { ...entry, meshCarried: true };
          await this.keepQueued(carried);
          if (entry.payload.kind === "text") await this.markCarried(entry);
          return "carried";
        }
        if (status === 0 && entry.meshCarried) return "carried";
        if (status === 0 || status >= 500 || status === 429) return "later";
        await this.finish(merged, entry, "failed");
        return "done";
      }

      await this.recordSendSuccess(conversation.id, response.dropped, attempt.senderKey);
      await this.finish(merged, entry, "sent");
      if (entry.payload.kind === "text") await recordServerTime(this.actions, entry.id, response.sentAt);
      return "done";
    }
    // The server kept refusing with reasons; pause and come back.
    return "stalled";
  }

  private async clearAttempt(entry: OutboxRecord): Promise<OutboxRecord> {
    const next = { ...entry, attempt: null };
    await this.keepQueued(next);
    return next;
  }

  private queued(id: string): boolean {
    return this.deps.store.outbox().some((entry) => entry.id === id);
  }

  /**
   * Write an outbox entry back, unless it was removed meanwhile (its message
   * was deleted before it was sent): a cancelled send must not come back.
   */
  private keepQueued(entry: OutboxRecord): Promise<boolean> {
    return this.serial(async () => {
      if (!this.queued(entry.id)) return false;
      await this.deps.store.commit({ outbox: [entry] });
      return true;
    });
  }

  private async setDevices(conversationId: string, devices: DeviceListEntry[]): Promise<void> {
    await this.serial(async () => {
      const conversation = this.deps.store.conversation(conversationId);
      if (!conversation || sameDevices(conversation.devices, devices)) return;
      await this.deps.store.commit({ conversations: [{ ...conversation, devices }] });
    });
    await this.noteDevices(devices);
  }

  /**
   * SF-5: the first device list seen for a person is remembered, so that a
   * later device can be told from these. Nothing is announced from a list:
   * a new device is announced where its identity is known to be the same
   * (deviceSeen), since a list alone does not say whose key it carries.
   */
  private async noteDevices(devices: DeviceListEntry[]): Promise<void> {
    const byUser = new Map<string, string[]>();
    for (const device of devices) {
      if (device.userId === this.deps.userId) continue;
      byUser.set(device.userId, [...(byUser.get(device.userId) ?? []), device.deviceId]);
    }
    if (byUser.size === 0) return;
    await this.serial(async () => {
      const contacts: ContactRecord[] = [];
      for (const [userId, ids] of byUser) {
        const contact = this.deps.store.contact(userId);
        if (contact?.devices !== undefined) continue;
        contacts.push(withDevices(contact, userId, observeDevices(undefined, ids).devices));
      }
      if (contacts.length > 0) await this.deps.store.commit({ contacts });
    });
  }

  /**
   * SF-5: a device of `userId` is in use (a session is starting with it, or a
   * message came from it). If this device knew their devices and this one is
   * not among them, and their security code is the one already known, that
   * is "linked a new device": the contact to write and the notice for the
   * direct chat. With a changed code the security-code notice says it, and
   * the device is only remembered. Reads the store; the caller commits.
   */
  private deviceSeen(
    userId: string,
    deviceId: string,
    base: ContactRecord | null,
    identityChanged: boolean,
    at: string,
  ): { contact: ContactRecord | null; notice: StoredMessage | null } {
    if (userId === this.deps.userId) return { contact: null, notice: null };
    // One device says nothing about how many they have: until a whole list has been seen (noteDevices), nothing is
    // remembered or announced, or a second device that was always there would read as new.
    if (base?.devices === undefined) return { contact: null, notice: null };
    const seen = observeDevices(base.devices, [deviceId]);
    if (!seen.changed) return { contact: null, notice: null };
    const contact = withDevices(base, userId, seen.devices);
    if (seen.added.length === 0 || identityChanged || base.identityKey == null) return { contact, notice: null };
    const direct = this.deps.store.directConversationWith(userId);
    return { contact, notice: direct ? deviceAddedNotice(direct.id, userId, at, (this.deps.newId ?? newMessageId)()) : null };
  }

  private async setStatus(entry: OutboxRecord, status: MessageStatus): Promise<void> {
    const changed = await this.serial(async () => {
      const message = await this.deps.store.message(entry.id);
      if (!message || message.status === status) return null;
      if (status !== "failed" && status !== "blocked" && statusRank(message.status) >= statusRank(status)) return null;
      const next = { ...message, status };
      const conversation = this.deps.store.conversation(entry.conversationId);
      const changes: StoreChanges = { messages: [next] };
      if (conversation?.last?.id === next.id) changes.conversations = [{ ...conversation, last: { ...conversation.last, status } }];
      await this.deps.store.commit(changes);
      return next;
    });
    if (changed) {
      this.emitMessages([changed]);
      this.emit({ type: "conversations" });
    }
  }

  /** A message the mesh carried: at least one tick, and the mesh's mark. */
  private async markCarried(entry: OutboxRecord): Promise<void> {
    const changed = await this.serial(async () => {
      const message = await this.deps.store.message(entry.id);
      if (!message) return null;
      const status: MessageStatus = message.status && statusRank(message.status) >= statusRank("sent") ? message.status : "sent";
      const next: StoredMessage = { ...message, status, road: "mesh" };
      const conversation = this.deps.store.conversation(entry.conversationId);
      const changes: StoreChanges = { messages: [next] };
      if (conversation?.last?.id === next.id) changes.conversations = [{ ...conversation, last: { ...conversation.last, status } }];
      await this.deps.store.commit(changes);
      return next;
    });
    if (changed) {
      this.emitMessages([changed]);
      this.emit({ type: "conversations" });
    }
  }

  /** The outbox entries are done with; a text message moves to `status`. */
  private async finish(ids: string[], entry: OutboxRecord, status: "sent" | "failed"): Promise<void> {
    await this.serial(() => this.deps.store.commit({ deleteOutbox: ids }));
    if (entry.payload.kind === "text") await this.setStatus(entry, status);
  }

  private async recordSendSuccess(
    conversationId: string,
    droppedIds: string[],
    senderKey?: PreparedSend["senderKey"],
  ): Promise<void> {
    if (droppedIds.length === 0 && !senderKey) return;
    await this.serial(async () => {
      const conversation = this.deps.store.conversation(conversationId);
      if (!conversation) return;
      const dropped = new Set(droppedIds);
      let next = conversation;
      if (dropped.size > 0 && next.devices) {
        next = { ...next, devices: next.devices.filter((device) => !dropped.has(device.deviceId)) };
      }
      if (senderKey) {
        next = {
          ...next,
          senderKeyId: senderKey.id,
          senderKeyDistributedTo: senderKey.distributedTo.filter((id) => !dropped.has(id)),
        };
      }
      if (next !== conversation) {
        await this.deps.store.commit({ conversations: [next] });
      }
    });
  }

  /** Encrypt the payload for each device in the conversation's list (pairwise for 1:1, sender key for groups). */
  private async prepare(
    conversation: ConversationRecord,
    payload: WirePayload,
  ): Promise<{ body: SendMessageRequest; senderKey?: PreparedSend["senderKey"] }> {
    if (payload.kind === "chat-sync" || isOwnDevicesKind(payload.kind)) return this.prepareOwnDevices(conversation, payload);
    if (payload.kind === "text" && payload.resentTo) {
      // A message sent again (up-actions AC-9): for the device that asked, pairwise; a note that says nothing for the rest.
      const envelopes = await resendEnvelopes(this.actions, payload, await this.startSessions(conversation), async (device, each) => {
        if (!(await this.deps.crypto.hasSession(address(device)))) return null;
        const message = await this.deps.crypto.encrypt(address(device), encodePayload(each));
        return { deviceId: device.deviceId, type: message.messageType, ciphertext: toBase64(message.body) };
      });
      return { body: { senderDeviceId: this.deps.deviceId, envelopes } };
    }
    if (conversation.kind === "group") {
      return this.prepareGroup(conversation, payload);
    }
    const targets = await this.startSessions(conversation);
    const plaintext = encodePayload(payload);
    const envelopes: OutgoingEnvelope[] = [];
    for (const device of targets) {
      if (!(await this.deps.crypto.hasSession(address(device)))) continue;
      const message = await this.deps.crypto.encrypt(address(device), plaintext);
      envelopes.push({ deviceId: device.deviceId, type: message.messageType, ciphertext: toBase64(message.body) });
    }
    return { body: { senderDeviceId: this.deps.deviceId, envelopes: markMentions(envelopes, targets, payload) } };
  }

  /**
   * Encrypt a group payload with libsignal's sender keys (UP4):
   * - If any device that previously held our sender key is no longer in the
   *   target list (a member was removed or a device was revoked), rotate to a
   *   brand-new distribution UUID so the removed device cannot decrypt anything
   *   sent from this point on.
   * - Encrypt the payload ONCE with `groupEncrypt`.
   * - Devices that already hold our current sender key receive that single
   *   `SenderKeyMessage` (type 7).
   * - Devices that do not yet hold it receive a 1:1 pairwise `sender-key`
   *   envelope carrying both the `SenderKeyDistributionMessage` and that same
   *   group ciphertext, so every send is still one request and one envelope per
   *   recipient device.
   */
  private async prepareGroup(
    conversation: ConversationRecord,
    payload: WirePayload,
  ): Promise<{ body: SendMessageRequest; senderKey?: PreparedSend["senderKey"] }> {
    const targets = (conversation.devices ?? []).filter((device) => device.deviceId !== this.deps.deviceId);
    if (targets.length === 0) {
      return { body: { senderDeviceId: this.deps.deviceId, envelopes: [] } };
    }

    const targetIds = new Set(targets.map((device) => device.deviceId));
    const previouslyDistributed = conversation.senderKeyDistributedTo ?? [];
    const needsRotate =
      !conversation.senderKeyId || previouslyDistributed.some((deviceId) => !targetIds.has(deviceId));
    const senderKeyId = needsRotate ? (this.deps.newIdempotencyKey ?? randomUuid)() : conversation.senderKeyId!;
    const distributedSet = needsRotate ? new Set<string>() : new Set(previouslyDistributed);

    const undistributed = targets.filter((device) => !distributedSet.has(device.deviceId));
    if (undistributed.length > 0) {
      await this.startSessionsFor(undistributed);
    }

    const distributionBytes =
      undistributed.length > 0 ? await this.deps.crypto.createSenderKeyDistributionMessage(senderKeyId) : null;
    const distributionB64 = distributionBytes ? toBase64(distributionBytes) : null;

    const groupCiphertext = await this.deps.crypto.groupEncrypt(senderKeyId, encodePayload(payload));
    const groupCiphertextB64 = toBase64(groupCiphertext);

    const envelopes: OutgoingEnvelope[] = [];
    const newlyDistributed: string[] = [];
    for (const device of targets) {
      if (distributedSet.has(device.deviceId)) {
        envelopes.push({
          deviceId: device.deviceId,
          type: SENDER_KEY_MESSAGE_TYPE,
          ciphertext: groupCiphertextB64,
        });
      } else {
        if (!(await this.deps.crypto.hasSession(address(device)))) continue;
        const skPayload: SenderKeyPayload = {
          v: 1,
          kind: "sender-key",
          id: (this.deps.newId ?? newMessageId)(),
          conversationId: conversation.id,
          sentAt: this.iso(),
          distribution: distributionB64!,
          ciphertext: groupCiphertextB64,
        };
        const message = await this.deps.crypto.encrypt(address(device), encodePayload(skPayload));
        envelopes.push({ deviceId: device.deviceId, type: message.messageType, ciphertext: toBase64(message.body) });
        newlyDistributed.push(device.deviceId);
      }
    }

    return {
      body: { senderDeviceId: this.deps.deviceId, envelopes: markMentions(envelopes, targets, payload) },
      senderKey: { id: senderKeyId, distributedTo: [...distributedSet, ...newlyDistributed] },
    };
  }

  /** Start a session with every device in the list that has none. Returns the devices to encrypt for. */
  private async startSessions(conversation: ConversationRecord): Promise<DeviceListEntry[]> {
    const targets = (conversation.devices ?? []).filter((device) => device.deviceId !== this.deps.deviceId);
    await this.startSessionsFor(targets);
    return targets;
  }

  private async startSessionsFor(targets: readonly DeviceListEntry[]): Promise<void> {
    const needed = new Map<string, DeviceListEntry[]>();
    for (const device of targets) {
      if (await this.deps.crypto.hasSession(address(device))) continue;
      const list = needed.get(device.userId) ?? [];
      list.push(device);
      needed.set(device.userId, list);
    }

    for (const [userId, devices] of needed) {
      let response: PreKeyBundlesResponse;
      try {
        response = await this.deps.api.fetchPreKeyBundles(
          userId,
          userId === this.deps.userId ? this.deps.deviceId : undefined,
        );
      } catch (error) {
        // Someone who left has no bundles: the send's 409 will say so.
        if (statusOf(error) === 404) continue;
        throw error;
      }
      const wanted = new Set(devices.map((device) => device.deviceId));
      // SF-5: the bundles are every device they have; the first such list is what later devices are told from.
      await this.noteDevices(response.bundles.map((bundle) => ({ userId, deviceId: bundle.deviceId, deviceNumber: bundle.deviceNumber })));
      for (const bundle of response.bundles) {
        if (!wanted.has(bundle.deviceId)) continue;
        await this.startSession(userId, bundle);
      }
    }
  }

  private async startSession(userId: string, bundle: PreKeyBundle): Promise<void> {
    const observed = await this.serial(async () => {
      const before = this.deps.store.contact(userId);
      const { contact: identity, notice, groupNotices } = this.observeIdentity(userId, bundle.identityKey);
      // SF-5: is this a device of theirs this device had not seen, under the same security code?
      const device = this.deviceSeen(userId, bundle.deviceId, identity ?? before, Boolean(identity?.change), this.iso());
      const contact = device.contact ?? identity;
      const notices = [...(notice ? [notice] : []), ...groupNotices, ...(device.notice ? [device.notice] : [])];
      if (contact || notices.length > 0) {
        const placed = this.noticeChanges(notices);
        await this.deps.store.commit({
          ...(contact ? { contacts: [contact] } : {}),
          ...(placed.messages.length > 0 ? { messages: placed.messages, conversations: placed.conversations } : {}),
        });
        return { contact, identity, notices: placed.messages };
      }
      return { contact, identity, notices: [] as StoredMessage[] };
    });
    if (observed.contact) this.emit({ type: "contacts" });
    if (observed.notices.length > 0) {
      this.emitMessages(observed.notices);
      this.emit({ type: "conversations" });
    }
    // Only a change seen just now holds the send; one already pending is `blockedBy`'s to hold.
    if (observed.identity?.change?.wasVerified) throw new Blocked();

    const address = { name: userId, deviceId: bundle.deviceNumber };
    const identityKey = fromBase64(bundle.identityKey);
    const crypto = {
      address,
      registrationId: bundle.registrationId,
      identityKey,
      signedPreKey: {
        keyId: bundle.signedPreKey.keyId,
        publicKey: fromBase64(bundle.signedPreKey.publicKey),
        signature: fromBase64(bundle.signedPreKey.signature),
      },
      kyberPreKey: {
        keyId: bundle.kyberPreKey.keyId,
        publicKey: fromBase64(bundle.kyberPreKey.publicKey),
        signature: fromBase64(bundle.kyberPreKey.signature),
      },
      ...(bundle.oneTimePreKey
        ? { preKey: { keyId: bundle.oneTimePreKey.keyId, publicKey: fromBase64(bundle.oneTimePreKey.publicKey) } }
        : {}),
    };
    try {
      await this.deps.crypto.processPreKeyBundle(crypto);
    } catch (error) {
      if (codeOf(error) !== "untrusted_identity") throw error;
      // The same address with a new key: the policy above has already decided and noted it.
      await this.deps.crypto.trustIdentity(address, identityKey);
      await this.deps.crypto.processPreKeyBundle(crypto);
    }
  }

  // -- Status (UP7) ---------------------------------------------------------------

  /** Queue a payload that is not a chat message (no bubble, no `last`, no unread). */
  private async enqueue(conversationId: string, make: (id: string, sentAt: string) => WirePayload, extra: StoreChanges = {}): Promise<void> {
    await this.serial(async () => {
      const id = (this.deps.newId ?? newMessageId)();
      const at = this.iso();
      await this.deps.store.commit({ ...extra, outbox: [{ id, conversationId, createdAt: at, payload: make(id, at), attempt: null, tries: 0 }] });
    });
  }

  /**
   * Keep the key of an item this device just posted, and send it to every
   * other member through each one's direct conversation (opened if needed; it
   * shows in no chat list until it holds a message). Each send also reaches
   * the author's own other devices. Resolves once everything is queued.
   */
  async shareStatus(record: StatusRecord, memberIds: readonly string[], skippedIds: readonly string[] = []): Promise<void> {
    await this.serial(() => this.deps.store.commit({ statuses: [record] }));
    this.emit({ type: "status" });
    const audience = new Set(memberIds);
    // up-groups GR-5: members left out of the audience get a skip of the same length instead of the key.
    for (const userId of new Set([...memberIds, ...skippedIds])) {
      if (userId === this.deps.userId) continue;
      // SF-1: someone the member blocked is sent nothing at all: no key, and no skip either (the server knows of the block already).
      if (this.isPersonBlocked(userId)) continue;
      let conversation: ConversationRecord;
      try {
        conversation = await this.openDirect(userId);
      } catch {
        continue; // Someone who left: nobody to send to.
      }
      await this.enqueue(conversation.id, (id, sentAt): StatusKeyPayload | StatusSkipPayload => {
        const key: StatusKeyPayload = {
          v: 1,
          kind: "status-key",
          id,
          conversationId: conversation.id,
          sentAt,
          statusId: record.id,
          key: record.key,
          expiresAt: record.expiresAt,
        };
        return audience.has(userId) ? key : statusSkipFor(key, key);
      });
    }
    this.pump();
  }

  /**
   * The member opened an item: seen here, and (once) a `status-view` to its
   * author, which also tells this member's other devices.
   */
  async markStatusSeen(statusId: string): Promise<void> {
    const record = this.deps.store.status(statusId);
    if (!record || record.authorUserId === this.deps.userId) return;
    if (record.seen && record.viewSent) return;
    const next: StatusRecord = { ...record, seen: true, viewSent: true };
    if (record.viewSent) {
      await this.serial(() => this.deps.store.commit({ statuses: [next] }));
    } else {
      let conversation: ConversationRecord | null = null;
      try {
        conversation = await this.openDirect(record.authorUserId);
      } catch {
        conversation = null;
      }
      if (conversation) {
        const target = conversation;
        await this.enqueue(
          target.id,
          (id, sentAt): StatusViewPayload => ({ v: 1, kind: "status-view", id, conversationId: target.id, sentAt, statusId }),
          { statuses: [next] },
        );
        this.pump();
      } else {
        await this.serial(() => this.deps.store.commit({ statuses: [{ ...next, viewSent: false }] }));
      }
    }
    this.emit({ type: "status" });
  }

  /** Forget items: deleted by their author, or expired. */
  async forgetStatuses(ids: readonly string[]): Promise<void> {
    const known = ids.filter((id) => this.deps.store.status(id));
    if (known.length === 0) return;
    await this.serial(() => this.deps.store.commit({ deleteStatuses: known }));
    this.emit({ type: "status" });
  }

  // -- receiving ----------------------------------------------------------------

  /**
   * Process one envelope from the socket. Resolves once everything it
   * produced is durably stored: the caller acks it then, and not before.
   * Rejects (and the caller does not ack) only when storing failed.
   */
  /** `road`: how it came (up-mesh MS-9). Default: the server. */
  receive(envelope: ReceivedEnvelope, options: { road?: "mesh" } = {}): Promise<void> {
    return this.serial(async () => {
      this.incomingRoad = options.road ?? null;
      try {
        await this.receiveOne(envelope);
        this.reportStorage(null);
      } catch (error) {
        // Not stored, so not acknowledged: say why, where the person can see it (HD-10).
        this.reportStorage(codeOf(error) || "storage_failed");
        throw error;
      } finally {
        this.incomingRoad = null;
      }
    });
  }

  private async receiveOne(envelope: ReceivedEnvelope): Promise<void> {
    const held = [envelope.id, innerHold(envelope.id)];
    if (await this.deps.store.hasEnvelope(envelope.id)) {
      this.releaseHeld(held);
      return;
    }
    // Throws when storing failed: the plaintext stays held for the redelivery.
    await this.receiveNew(envelope);
    this.releaseHeld(held);
  }

  private releaseHeld(ids: string[]): void {
    void this.deps.crypto.release?.(ids).catch(() => undefined);
  }

  private async receiveNew(envelope: ReceivedEnvelope): Promise<void> {
    const store = this.deps.store;
    const sender: Address = { name: envelope.senderUserId, deviceId: envelope.senderDeviceNumber };
    const fromSelf = envelope.senderUserId === this.deps.userId;
    const ciphertext = { messageType: envelope.type, body: fromBase64(envelope.ciphertext) };

    let plaintext: Uint8Array | null = null;
    try {
      if (envelope.type === SENDER_KEY_MESSAGE_TYPE) {
        plaintext = await this.deps.crypto.groupDecrypt(sender, ciphertext.body, envelope.id);
      } else {
        plaintext = await this.deps.crypto.decrypt(sender, ciphertext, envelope.id);
      }
    } catch (error) {
      const code = codeOf(error);
      if (STORE_FAILURES.has(code)) throw error;
      if (code === "duplicate_message") {
        // Decrypted before, and nothing is held for it: it was stored, and only
        // the answer to the server was lost. Nothing new.
        await store.commit({ envelopes: [envelope.id] });
        return;
      }
      if (code === "untrusted_identity" && envelope.type === PREKEY_MESSAGE_TYPE) {
        const identity = preKeyMessageIdentity(ciphertext.body);
        if (identity) {
          try {
            await this.deps.crypto.trustIdentity(sender, identity);
            plaintext = await this.deps.crypto.decrypt(sender, ciphertext, envelope.id);
          } catch (again) {
            if (STORE_FAILURES.has(codeOf(again))) throw again;
            plaintext = null;
          }
        }
      }
    }
    if (plaintext && envelope.type === PREKEY_MESSAGE_TYPE) this.deps.onPreKeyMessage?.();

    const conversation = await this.ensureConversation(envelope.conversationId, envelope.senderUserId);
    if (!plaintext) return this.storeUndecryptable(envelope, conversation);

    // Whose key was that? A change for someone already known is a notice.
    const changes: StoreChanges = { envelopes: [envelope.id], conversations: [], messages: [], contacts: [] };
    let current = conversation;
    const remoteKey = await this.deps.crypto.remoteIdentity(sender).catch(() => null);
    if (remoteKey && !fromSelf) {
      const known = store.contact(envelope.senderUserId);
      const observed = this.observeIdentity(envelope.senderUserId, toBase64(remoteKey));
      // SF-5: a message from a device of theirs this device had not seen, under the same security code.
      const device = this.deviceSeen(envelope.senderUserId, envelope.senderDeviceId, observed.contact ?? known, Boolean(observed.contact?.change), envelope.receivedAt);
      const contact = device.contact ?? observed.contact;
      // The notice goes just before the message that revealed the new key.
      const before = new Date(Date.parse(envelope.receivedAt) - 1).toISOString();
      // SF-5: the same notice in every group shared with them (this one included, if it is a group).
      const notices = [...(observed.notice ? [observed.notice] : []), ...observed.groupNotices, ...(device.notice ? [device.notice] : [])].map((n) => ({
        ...n,
        sortAt: before,
        sentAt: before,
      }));
      if (contact) changes.contacts!.push(contact);
      for (const notice of notices) {
        if (notice.conversationId === current.id) {
          changes.messages!.push(notice);
          current = this.withLast(current, notice, 0);
          continue;
        }
        const other = store.conversation(notice.conversationId);
        if (other) {
          changes.messages!.push(notice);
          changes.conversations!.push(this.withLast(other, notice, 0));
        }
      }
    }

    let payload;
    try {
      payload = decodePayload(plaintext);
      if (payload.conversationId !== envelope.conversationId) throw new WireError("conversation mismatch");
      if (payload.kind === "sender-key") {
        await this.deps.crypto.processSenderKeyDistributionMessage(sender, fromBase64(payload.distribution));
        if (payload.ciphertext) {
          const inner = await this.deps.crypto.groupDecrypt(sender, fromBase64(payload.ciphertext), innerHold(envelope.id));
          payload = decodePayload(inner);
          if (payload.conversationId !== envelope.conversationId) throw new WireError("conversation mismatch");
        }
      }
    } catch (error) {
      if (STORE_FAILURES.has(codeOf(error))) throw error;
      return this.storeUndecryptable(envelope, current, changes);
    }

    // SF-1: a blocked person's direct message goes no further, whichever road
    // it came by (the server leaves it out; the mesh never asks the server).
    // The envelope is marked handled so it is acknowledged and not redelivered.
    // In a group the message is kept and the thread collapses it.
    if (!fromSelf && current.kind === "direct" && this.isPersonBlocked(envelope.senderUserId)) {
      await store.commit({ envelopes: [envelope.id], contacts: changes.contacts ?? [] });
      return;
    }

    let shouldSyncGroup = false;
    let leaver: string | null = null;
    let joined = false;
    let forget: string[] = [];
    let clearedIds: string[] = [];
    let mutesToPush = false;
    const emitted: StoredMessage[] = [...changes.messages!];
    // up-groups GR-2: where only admins may send, anyone else's post is acked and dropped (groups/receive.ts).
    if ((payload.kind === "text" || payload.kind === "edit") && current.kind === "group") {
      const post = await checkPost(this.groups, current, envelope.senderUserId);
      current = post.conversation;
      if (!post.allowed) payload = droppedPost(payload);
    }
    if (payload.kind === "text") {
      if (!fromSelf) this.setTypingUser(current.id, envelope.senderUserId, false);
      const existing = await store.message(payload.id);
      const baseTimeMs = Date.parse(fromSelf ? payload.sentAt : envelope.receivedAt);
      const expiresAt = payload.expiresInSeconds
        ? new Date(baseTimeMs + payload.expiresInSeconds * 1000).toISOString()
        : undefined;
      const alreadyExpired = Boolean(expiresAt && expiresAt <= this.iso());
      if (!existing && !alreadyExpired) {
        const viewingNow = !fromSelf && this.viewing === current.id;
        const sendReadNow = viewingNow && this._readReceiptsEnabled;
        // Sent again because it would not open here (up-actions AC-9): it takes its placeholder's place.
        const placeholder = await placeholderFor(this.actions, payload, envelope);
        if (placeholder) {
          changes.deleteMessages = [...(changes.deleteMessages ?? []), placeholder.id];
          clearedIds = [...clearedIds, placeholder.id];
        }
        const message: StoredMessage = {
          id: payload.id,
          conversationId: current.id,
          sortAt: placeholder?.sortAt ?? envelope.receivedAt,
          kind: "text",
          senderUserId: envelope.senderUserId,
          mine: fromSelf,
          body: payload.body,
          sentAt: fromSelf ? payload.sentAt : (placeholder?.sentAt ?? envelope.receivedAt),
          ...(payload.replyTo ? { replyTo: payload.replyTo } : {}),
          ...(expiresAt ? { expiresAt } : {}),
          ...(payload.attachment ? { attachment: payload.attachment } : {}),
          ...pickTextExtras(payload),
          ...(payload.preview ? { preview: payload.preview } : {}),
          ...(fromSelf ? { status: "sent" as const } : {}),
          ...(sendReadNow ? { readReceiptSent: true } : {}),
          ...(this.incomingRoad ? { road: this.incomingRoad } : {}),
        };
        const unread = !fromSelf && !viewingNow && !placeholder ? 1 : 0;
        current = noteMention(this.withLast(current, message, unread), payload, { selfId: this.deps.userId, fromSelf, viewing: viewingNow });
        changes.messages!.push(message);
        emitted.push(message);
        // up-groups GR-4: a reaction to this member's own Status shows on its viewer list.
        const reacted = statusReactionChange(payload.statusReply ? store.status(payload.statusReply.statusId) : null, payload.statusReply, {
          senderUserId: envelope.senderUserId,
          fromSelf,
          direct: current.kind === "direct",
          emoji: payload.body,
          at: envelope.receivedAt,
          selfId: this.deps.userId,
        });
        if (reacted) changes.statuses = [reacted];
        if (!fromSelf) {
          // Two ticks for the sender: delivered receipt, plus read receipt when viewing and enabled.
          const outboxEntries: OutboxRecord[] = [];
          const deliveredId = (this.deps.newId ?? newMessageId)();
          const deliveredReceipt: ReceiptPayload = {
            v: 1,
            kind: "receipt",
            id: deliveredId,
            conversationId: current.id,
            sentAt: this.iso(),
            receipt: { type: "delivered", ids: [payload.id], ...(this._readReceiptsEnabled ? {} : { reads: false as const }) },
          };
          outboxEntries.push({
            id: deliveredId,
            conversationId: current.id,
            createdAt: this.iso(),
            payload: deliveredReceipt,
            attempt: null,
            tries: 0,
          });
          if (sendReadNow) {
            const readId = (this.deps.newId ?? newMessageId)();
            const readReceipt: ReceiptPayload = {
              v: 1,
              kind: "receipt",
              id: readId,
              conversationId: current.id,
              sentAt: this.iso(),
              receipt: { type: "read", ids: [payload.id] },
            };
            outboxEntries.push({
              id: readId,
              conversationId: current.id,
              createdAt: this.iso(),
              payload: readReceipt,
              attempt: null,
              tries: 0,
            });
          }
          changes.outbox = outboxEntries;
        }
      }
    } else if (payload.kind === "disappearing") {
      current = { ...current, disappearingSeconds: payload.expiresInSeconds };
      const existing = await store.message(payload.id);
      if (!existing) {
        const actorName = fromSelf ? "You" : this.name(envelope.senderUserId);
        const notice: StoredMessage = {
          id: payload.id,
          conversationId: current.id,
          sortAt: envelope.receivedAt,
          kind: "disappearing_event",
          senderUserId: envelope.senderUserId,
          mine: fromSelf,
          body: formatDisappearingNotice(actorName, payload.expiresInSeconds),
          sentAt: envelope.receivedAt,
        };
        current = this.withLast(current, notice, 0);
        changes.messages!.push(notice);
        emitted.push(notice);
      }
    } else if (payload.kind === "reaction") {
      const target = await store.message(payload.targetId);
      if (target && target.conversationId === current.id && !target.deletedBy) {
        const nextReactions: Record<string, string> = { ...(target.reactions ?? {}) };
        if (payload.emoji) nextReactions[envelope.senderUserId] = payload.emoji;
        else delete nextReactions[envelope.senderUserId];
        const next: StoredMessage = { ...target };
        if (Object.keys(nextReactions).length > 0) next.reactions = nextReactions;
        else delete next.reactions;
        changes.messages!.push(next);
        emitted.push(next);
      }
    } else if (payload.kind === "receipt" && !fromSelf) {
      // Reciprocal privacy (UP6): when read receipts are off, ignore incoming read receipts too.
      if (payload.receipt.type === "read" && !this._readReceiptsEnabled) {
        // Leave ticks at delivered (grey).
      } else {
        for (const id of payload.receipt.ids) {
          const message = await store.message(id);
          if (!message || !message.mine || message.conversationId !== current.id) continue;
          // Per recipient (up-actions AC-5): the ticks move when everyone has it, not when the first one does.
          const next = applyReceipt(message, current, {
            from: envelope.senderUserId,
            type: payload.receipt.type,
            at: envelope.receivedAt,
            ...(payload.receipt.reads === false ? { reads: false } : {}),
          });
          if (!next) continue;
          changes.messages!.push(next);
          emitted.push(next);
          if (current.last?.id === id && next.status) current = { ...current, last: { ...current.last, status: next.status } };
        }
      }
    } else if (payload.kind === "status-key") {
      // The envelope's sender is the author: a key cannot be claimed for someone else's item.
      const known = store.status(payload.statusId);
      // up-groups GR-5: a skip that someone other than this sender sent does not stand in a key's way.
      const free = !known || (known.skipped === true && known.authorUserId !== envelope.senderUserId);
      if (free && Date.parse(payload.expiresAt) > this.deps.now()) {
        changes.statuses = [
          {
            id: payload.statusId,
            authorUserId: envelope.senderUserId,
            key: payload.key,
            expiresAt: payload.expiresAt,
            receivedAt: envelope.receivedAt,
            seen: false,
            viewSent: false,
            viewers: [],
          },
        ];
      }
    } else if (payload.kind === "own-sync") {
      // up-groups GR-6: this member's Status audience or a broadcast list, from another of their devices. From anyone else it is ignored.
      const settings = fromSelf ? applyOwnSync(store, payload.change) : null;
      if (settings) {
        changes.settings = settings;
        changes.statuses ??= [];
      }
    } else if (payload.kind === "status-skip") {
      // up-groups GR-5: the author left this member out; the item is not shown here.
      const skipped = skippedStatusRecord(store.status(payload.statusId), payload, {
        senderUserId: envelope.senderUserId,
        receivedAt: envelope.receivedAt,
        now: this.deps.now(),
      });
      if (skipped && !fromSelf) changes.statuses = [skipped];
    } else if (payload.kind === "status-view") {
      const known = store.status(payload.statusId);
      if (known && fromSelf && !known.seen) {
        // Seen on another of this member's devices.
        changes.statuses = [{ ...known, seen: true, viewSent: true }];
      } else if (known && !fromSelf && known.authorUserId === this.deps.userId && !known.viewers.some((v) => v.userId === envelope.senderUserId)) {
        changes.statuses = [{ ...known, viewers: [...known.viewers, { userId: envelope.senderUserId, at: envelope.receivedAt }] }];
      }
    } else if (payload.kind === "group-state" && current.kind === "group") {
      // up-groups: the state and its event are held against the group's settings and the server's roles (groups/receive.ts).
      const checked = await checkGroupState(this.groups, current, payload, envelope.senderUserId);
      current = checked.conversation;
      const event = checked.event;
      const rev = current.groupStateRevision ?? 0;
      if (checked.apply !== "none" && (payload.revision >= rev || !current.groupName)) {
        current = {
          ...current,
          groupName: payload.name,
          groupPhoto: payload.photo,
          groupStateRevision: payload.revision,
          ...receivedStateExtras(current, payload, fromSelf, checked.apply),
        };
      }
      if (event) {
        if (event.type === "members_removed") {
          // Rotate our own sender key on next send so removed members cannot decrypt future messages.
          current = { ...current, senderKeyId: null, senderKeyDistributedTo: [], devices: null };
          shouldSyncGroup = true;
        } else if (event.type === "members_added" || event.type === "member_left" || event.type === "joined_by_link") {
          current = { ...current, devices: null };
          shouldSyncGroup = true;
          // up-groups: "left" is said before the leaver is off the server's list; look again until they are (groups/roles.ts).
          if (event.type === "member_left" && !fromSelf) leaver = envelope.senderUserId;
          // up-groups GR-3: an admin's device answers a join with the group's state (groups/invite.ts).
          if (event.type === "joined_by_link" && !fromSelf) joined = true;
        }
        const existingNotice = await store.message(payload.id);
        if (!existingNotice) {
          const notice: StoredMessage = {
            id: payload.id,
            conversationId: current.id,
            sortAt: envelope.receivedAt,
            kind: "group_event",
            senderUserId: envelope.senderUserId,
            mine: fromSelf,
            ...groupNoticeFields(event, payload.name),
            sentAt: fromSelf ? payload.sentAt : envelope.receivedAt,
          };
          current = this.withLast(current, notice, 0);
          changes.messages!.push(notice);
          emitted.push(notice);
        }
      }
    } else if (payload.kind === "chat-sync" && fromSelf) {
      // up-flow FL-1: how a chat is kept, from another of this member's devices. From anyone else it is ignored.
      if (payload.change.type === "deleted") {
        const cleared = await this.clearChat(current, payload.change.through);
        current = cleared.conversation;
        changes.deleteMessages = cleared.ids;
        if (cleared.changes.deleteOutbox) changes.deleteOutbox = cleared.changes.deleteOutbox;
        clearedIds = cleared.ids;
      } else {
        current = applyChatChange(current, payload.change, envelope.receivedAt);
        mutesToPush = payload.change.type === "muted" && current.muteSynced === false;
      }
    } else if (isActionPayload(payload)) {
      const outcome = await receiveAction(this.actions, payload, { envelope, fromSelf, conversation: current });
      current = outcome.conversation;
      changes.messages!.push(...outcome.messages);
      emitted.push(...outcome.messages);
      if (outcome.outbox?.length) changes.outbox = [...(changes.outbox ?? []), ...outcome.outbox];
      if (outcome.deleteOutbox?.length) changes.deleteOutbox = outcome.deleteOutbox;
      forget = outcome.forgetAttachments ?? [];
    }
    // Other kinds (a newer client's, or bare sender-key): acked and ignored.

    changes.conversations!.unshift(current);
    await store.commit(changes);
    if (payload.kind === "call") {
      // up-calls: a stored signal (offer, answer, hang-up), handed on once the envelope is recorded. It is not a message.
      const { senderUserId, senderDeviceId, senderDeviceNumber, receivedAt } = envelope;
      this.callListener?.({ payload, senderUserId, senderDeviceId, senderDeviceNumber, fromSelf, receivedAt });
    }
    if (clearedIds.length > 0) this.emit({ type: "removed", conversationId: current.id, ids: clearedIds });
    if (mutesToPush) void this.pushMutes().catch(() => undefined);
    if (changes.contacts!.length) this.emit({ type: "contacts" });
    this.emitMessages(emitted);
    this.emit({ type: "conversations" });
    if (changes.statuses) this.emit({ type: "status" });
    if (changes.outbox) this.pump();
    if (forget.length) this.actions.forgetAttachments(forget);
    if (shouldSyncGroup) void this.syncConversations().catch(() => undefined);
    if (leaver) confirmMemberLeft(this.groups, current.id, leaver);
    if (joined) answerJoin(this.groups, current);
  }

  private async storeUndecryptable(
    envelope: ReceivedEnvelope,
    conversation: ConversationRecord,
    changes: StoreChanges = { envelopes: [envelope.id], conversations: [], messages: [], contacts: [] },
  ): Promise<void> {
    const message: StoredMessage = {
      id: envelope.id,
      conversationId: conversation.id,
      sortAt: envelope.receivedAt,
      kind: "undecryptable",
      senderUserId: envelope.senderUserId,
      mine: envelope.senderUserId === this.deps.userId,
      sentAt: envelope.receivedAt,
    };
    const unread = !message.mine && this.viewing !== conversation.id ? 1 : 0;
    const next = this.withLast(conversation, message, unread);
    await this.deps.store.commit({
      ...changes,
      envelopes: [envelope.id],
      messages: [...(changes.messages ?? []), message],
      conversations: [next, ...(changes.conversations ?? []).filter((c) => c.id !== next.id)],
    });
    if (changes.contacts?.length) this.emit({ type: "contacts" });
    this.emitMessages([...(changes.messages ?? []), message]);
    this.emit({ type: "conversations" });
  }

  stop(): void {
    this.stopped = true;
    if (this.retryTimer !== null) (this.deps.clearTimer ?? clearTimeout)(this.retryTimer as ReturnType<typeof setTimeout>);
    this.retryTimer = null;
    for (const handle of this.typingTimers.values()) {
      (this.deps.clearTimer ?? clearTimeout)(handle as ReturnType<typeof setTimeout>);
    }
    this.typingTimers.clear();
    this.typingByConversation.clear();
    this.listeners.clear();
  }
}

/** Where the group message inside a sender-key envelope is held. */
function innerHold(envelopeId: string): string {
  return `${envelopeId}:inner`;
}

function address(device: DeviceListEntry): Address {
  return { name: device.userId, deviceId: device.deviceNumber };
}

type Lane = "text" | "receipt" | "upload";
const LANES: readonly Lane[] = ["text", "receipt", "upload"];

/** Texts, reactions, disappearing timer changes and group-state updates have their own lane; receipts and Status keys and views (UP7), which are not chat, share the other. */
function laneOf(entry: OutboxRecord): Lane {
  // A message whose attachment is still to upload (up-media MD-1) does not hold up the texts behind it.
  if (entry.upload) return "upload";
  return entry.payload.kind === "text" ||
    entry.payload.kind === "group-state" ||
    entry.payload.kind === "reaction" ||
    entry.payload.kind === "disappearing" ||
    (isActionKind(entry.payload.kind) && !isOwnDevicesKind(entry.payload.kind))
    ? "text"
    : "receipt";
}

export function formatDisappearingDuration(seconds: number): string {
  if (seconds <= 0) return "Off";
  if (seconds < 60) return `${seconds} seconds`;
  if (seconds < 3600) {
    const mins = Math.round(seconds / 60);
    return mins === 1 ? "1 minute" : `${mins} minutes`;
  }
  if (seconds < 86_400) {
    const hrs = Math.round(seconds / 3600);
    return hrs === 1 ? "1 hour" : `${hrs} hours`;
  }
  const days = Math.round(seconds / 86_400);
  return days === 1 ? "24 hours" : `${days} days`;
}

function formatDisappearingNotice(actorName: string, seconds: number): string {
  return seconds > 0
    ? `${actorName} turned on disappearing messages (${formatDisappearingDuration(seconds)})`
    : `${actorName} turned off disappearing messages`;
}

function randomUuid(): string {
  return crypto.randomUUID();
}
