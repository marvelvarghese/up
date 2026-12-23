/**
 * Message history, conversations, contacts and the outbox, encrypted at rest
 * (up-messenger design §3: "message history, previews, unread counts and
 * search all come from the browser's own store").
 *
 * The same pattern as `packages/crypto/src/storage.ts`: AES-256-GCM under a
 * key WebCrypto generated as NON-EXTRACTABLE and keeps in IndexedDB as a
 * CryptoKey; a fresh 12-byte IV per record; the database name, the object
 * store and the record key as additional data, so a record moved to another
 * place does not open. Unlike the crypto state, every record is sealed and
 * written on its own (message-backend.ts), so a new message costs one small
 * write, not a rewrite of the history.
 *
 * Conversations and contacts are few and small: they are read once when the
 * store opens and kept in memory. Messages are read a page at a time.
 *
 * One tab writes at a time (the crypto store's lock decides which), so a
 * check followed by a write cannot race another writer. Nothing here logs.
 */

import { t } from "../i18n";
import type { DeviceListEntry, OfflinePackResponse, SendMessageRequest } from "@saas/contracts/messaging";
import type { MessageBackend, SealedRecord, SealedStore } from "./message-backend";
import { attachmentLabel, type AttachmentRef } from "./attachments";
import { attachmentText, disappearingNotice, lastWords, type LastWords } from "./last-words";
import type { Receipts } from "./actions/receipts";
import type { StoredExtras } from "./actions/wire";
import type { LinkPreview } from "./media/links";
import type { GroupEvent, GroupPhoto, ReplyQuote, WirePayload } from "./wire";
import { groupNoticePreview } from "./groups/notices";
import type { GroupSettings } from "./groups/wire";
import type { MeshPreference } from "./mesh/mesh-preference";
import type { CallNotice } from "./calls/notice";

export type MessageStatus = "pending" | "sent" | "delivered" | "read" | "failed" | "blocked";

export type MessageKind =
  /** A text message, sent or received. */
  | "text"
  /** An envelope that arrived and could not be decrypted or read. */
  | "undecryptable"
  /** "Ben's security code changed": a notice in the thread. */
  | "identity_changed"
  /** "Ben linked a new device": a notice in the direct chat (up-safety SF-5). */
  | "device_added"
  /** A group state/membership notice: created, renamed, photo changed, added/removed/left (UP4). */
  | "group_event"
  /** A disappearing-messages timer change notice (UP6). */
  | "disappearing_event"
  /** A call that was made, missed or declined (up-calls CL-2): a notice, worded from `call` when drawn. */
  | "call";

export interface StoredMessage extends StoredExtras {
  /** The client message id (text), or the envelope id (`env_…`) / a local id for notices. */
  id: string;
  conversationId: string;
  /** Where it sorts: the server's time for received messages, this browser's for its own. ISO 8601. */
  sortAt: string;
  kind: MessageKind;
  senderUserId: string;
  mine: boolean;
  body?: string;
  /** A `disappearing_event`: what the timer was set to, 0 for off (up-reach RC-1). Older ones have their sentence in `body`. */
  disappearingSeconds?: number;
  /** The time shown in the bubble. ISO 8601. */
  sentAt: string;
  /** Own messages only. From AC-5 it is worked out from `receipts` (actions/receipts.ts). */
  status?: MessageStatus;
  /**
   * Own messages only (up-actions AC-5): when each recipient said they have
   * it and have read it. With `format: 2` there is a line for everyone it
   * was sent to, from the start; without, only for receipts seen since.
   */
  receipts?: Receipts;
  /**
   * The stored format of an own message. 2 (AC-5): `receipts` lists every
   * recipient and `status` is worked out from it. Absent: stored before
   * AC-5, `status` follows the old rule (actions/receipts.ts).
   */
  format?: 2;
  /** identity_changed: whose code changed. device_added: whose new device. */
  subjectUserId?: string;
  /** Reply quote metadata (UP6). */
  replyTo?: ReplyQuote;
  /** Emoji reactions keyed by sender userId (UP6). */
  reactions?: Record<string, string>;
  /** Incoming messages only: true once we queued a `read` receipt for this message (UP6). */
  readReceiptSent?: boolean;
  /** Disappearing message expiry timestamp (ISO 8601, UP6). */
  expiresAt?: string;
  /** An encrypted image, file or voice note (UP5). `body` is its caption or label. */
  attachment?: AttachmentRef;
  /** The preview of a link in `body`, as the sender's device made it (up-media MD-5). */
  preview?: LinkPreview;
  /** Carried over the offline mesh (up-mesh MS-9): received over it, or sent over it first. */
  road?: "mesh";
  /**
   * When the sender last corrected the text, by the sender's clock (up-actions
   * AC-1). ISO 8601. The bubble says "edited"; an edit not newer than this is ignored.
   */
  editedAt?: string;
  /**
   * Deleted for everyone (up-actions AC-2): who deleted it (its sender, or an
   * admin of the group) and when. The body, attachment, reactions and quote
   * are gone; the bubble draws "This message was deleted" from these fields.
   */
  deletedBy?: string;
  deletedAt?: string;
  /** The message this one replies to was deleted for everyone: its quote has no text (AC-2). */
  quoteDeleted?: boolean;
  /** kind "call" (up-calls CL-2): how the call went, as data (calls/notice.ts). No sentence is stored. */
  call?: CallNotice;
  /**
   * group_event: what happened, as data (up-groups GR-1). The sentence is
   * worded when it is drawn (groups/notices.ts); a notice stored before GR-1
   * has its sentence in `body` instead.
   */
  groupEvent?: GroupEvent;
  /** group_event "created": the group's name then. */
  groupEventName?: string;
  /**
   * When this member starred the message (up-actions AC-4). ISO 8601. Kept on
   * this member's devices only: the other side of the chat never learns of it.
   */
  starredAt?: string;
}

export interface LastMessage {
  id: string;
  kind: MessageKind;
  preview: string;
  mine: boolean;
  senderUserId?: string;
  status?: MessageStatus;
  at: string;
  /** The message was deleted for everyone (AC-2): `preview` is empty and the list words it. */
  deleted?: boolean;
  /** The last thing in the chat is a call (up-calls CL-2): `preview` is empty and the list words it. */
  call?: CallNotice;
  /** What a notice or an attachment is worded from when the row is drawn (up-reach RC-1, last-words.ts). */
  words?: LastWords;
}

export interface ConversationRecord {
  id: string;
  kind: "direct" | "group";
  /** A direct conversation's other member. */
  peerUserId: string | null;
  memberIds: string[];
  /** Group member roles by userId (UP4). */
  memberRoles?: Record<string, "admin" | "member">;
  /** Encrypted group state (UP4): never stored on the server. */
  groupName?: string | null;
  groupPhoto?: GroupPhoto | null;
  groupStateRevision?: number;
  /** The group's description, from the encrypted group state (up-groups GR-1). */
  groupDescription?: string;
  /** The description is new to this member: it shows under the group's name until the chat is opened (GR-1). */
  groupDescriptionUnseen?: boolean;
  /** Who may send and who may edit, from the encrypted group state (up-groups GR-2). Absent: everyone sends, admins edit. */
  groupSettings?: GroupSettings;
  /** This device's current libsignal sender-key distribution UUID for this group (UP4). */
  senderKeyId?: string | null;
  /** Device ids (`dev_…`) that have received `senderKeyId` (UP4). */
  senderKeyDistributedTo?: string[];
  /** True once this member left or was removed from the group (UP4). */
  left?: boolean;
  /** Pin timestamp (ISO 8601); pinned chats stay at the top of the list (UP6). */
  pinnedAt?: string | null;
  /** Mute state: `"forever"` or an ISO 8601 timestamp; muted chats do not notify (UP6). */
  mutedUntil?: string | null;
  /** True when the chat is moved to Archived (UP6). */
  archived?: boolean;
  /** Text typed and not sent (up-flow FL-3, `flow/drafts.ts`). Never leaves the device. */
  draft?: { text: string; updatedAt: string } | null;
  /** False while the server has not been told of `mutedUntil` yet (up-flow FL-2); it is told again until it has. */
  muteSynced?: boolean;
  /** Marked unread by hand (up-flow FL-1): shows as unread until the chat is opened. */
  markedUnread?: boolean;
  /** When the chat was last deleted here (up-flow FL-1): it stays out of the list until something new arrives. */
  deletedAt?: string | null;
  /** A message that mentions this member arrived and the chat has not been read since (up-actions AC-6): the row's @ mark. */
  mentioned?: boolean;
  /** Disappearing-messages timer in seconds (0 or undefined = off, UP6). */
  disappearingSeconds?: number;
  /** The devices to encrypt to, as the server last said (409 or bundles). Null: not known yet. */
  devices: DeviceListEntry[] | null;
  last: LastMessage | null;
  /** What the list sorts by. ISO 8601. */
  lastActivityAt: string;
  unread: number;
  createdAt: string;
}

export interface IdentityChange {
  /** The key trusted before, base64. */
  previousKey: string;
  at: string;
  /** The member had marked this person verified: sending waits for an acknowledgement. */
  wasVerified: boolean;
}

export interface ContactRecord {
  userId: string;
  /** The identity key last seen for this person, base64. Null until a session exists. */
  identityKey: string | null;
  /** "Mark as verified": stored here only. */
  verified: boolean;
  /** An identity change the member has not acknowledged yet. */
  change: IdentityChange | null;
  /** The member blocked this person (up-safety SF-1). Absent in older stores: not blocked. */
  blocked?: boolean;
  /**
   * The device ids this device has seen for them (up-safety SF-5), so a new
   * one can be said in the chat. Absent in older stores and until a list is
   * first seen: nothing to compare with, so nothing is announced.
   */
  devices?: string[];
}

export interface PreparedSend {
  idempotencyKey: string;
  body: SendMessageRequest;
  /** Group sends (UP4): sender key state to commit once the server accepts the send. */
  senderKey?: { id: string; distributedTo: string[] };
}

export interface OutboxRecord {
  /** The payload's client message id. */
  id: string;
  conversationId: string;
  createdAt: string;
  payload: WirePayload;
  /**
   * The exact request last tried, kept so a send whose answer was lost is
   * repeated with the same Idempotency-Key and the same ciphertexts. Null
   * when the next try has to encrypt afresh.
   */
  attempt: PreparedSend | null;
  tries: number;
  /** Times this entry was put off for a reason of its own, not the network (HD-10). */
  stalls?: number;
  /**
   * The mesh carried this attempt to the phones nearby (up-mesh MS-9). The
   * entry stays until the server takes it too, for the devices not nearby.
   */
  meshCarried?: boolean;
  /**
   * The payload's attachment is not on the server yet (up-media MD-1): its
   * ciphertext waits under `localId` in the pending uploads, and the payload
   * carries that id until the upload gives the server's (`id`).
   */
  upload?: { localId: string; id?: string };
}

/**
 * A Status item this device can open (UP7): its key, as the author's
 * `status-key` envelope brought it (or as this device made it), and what this
 * device knows about it. Deleted once it expires.
 */
export interface StatusRecord {
  /** `sts_<32 hex>`. */
  id: string;
  authorUserId: string;
  /** The raw AES-256-GCM key, base64. */
  key: string;
  expiresAt: string;
  /** When the key arrived (or the item was posted, for one's own). ISO 8601. */
  receivedAt: string;
  /** This member has opened it (here or on another of their devices). */
  seen: boolean;
  /** A `status-view` has been queued to the author. */
  viewSent: boolean;
  /** Own items: who has viewed it, as their `status-view` envelopes said, and the emoji they answered with, if any (up-groups GR-4). */
  viewers: { userId: string; at: string; reaction?: string }[];
  /**
   * The author left this member out of the item's audience (up-groups GR-5):
   * there is no key (`key` is empty) and the item is not shown.
   */
  skipped?: true;
}

/**
 * This device's place in its workspace's mesh (up-mesh MS-6), sealed like
 * everything else here: the Noise link key, the credential the server
 * signed for it, and the latest offline pack.
 */
export interface MeshStateRecord {
  /** base64 of the 32-byte X25519 private and public link keys. */
  linkPrivateKey: string;
  linkPublicKey: string;
  /** base64 of the Ed25519 seed and public key this device signs its mesh envelopes with (MS-10). */
  signSeed?: string;
  signPublicKey?: string;
  /** `signed`: the credential was issued with `signPublicKey` on record, so bridges can carry this device's envelopes. */
  credential: { payload: string; signature: string; expiresAt: number; signed?: boolean } | null;
  pack: OfflinePackResponse | null;
  /** Epoch ms of the last pack fetch. */
  packFetchedAt: number | null;
  /** How the person set the mesh on this phone (MS-14). Absent in older stores: the defaults apply. */
  preference?: MeshPreference;
}

export interface StoreChanges {
  /** The mesh state (one record), or null to forget it. */
  mesh?: MeshStateRecord | null;
  /** Things the member chose on this device, by name (up-groups GR-5); null forgets one. */
  settings?: Record<string, unknown | null>;
  statuses?: StatusRecord[];
  deleteStatuses?: string[];
  messages?: StoredMessage[];
  deleteMessages?: string[];
  conversations?: ConversationRecord[];
  contacts?: ContactRecord[];
  outbox?: OutboxRecord[];
  deleteOutbox?: string[];
  /** Envelope ids processed by this change. */
  envelopes?: string[];
}

const RECORD_VERSION = 1;
const MESH_KEY = "self";

/** The sort key of a message: time, then id, so equal times keep a stable order. */
export function messageSortKey(message: Pick<StoredMessage, "sortAt" | "id">): string {
  return `${message.sortAt}|${message.id}`;
}

export class MessageStore {
  private readonly conversationCache = new Map<string, ConversationRecord>();
  private readonly contactCache = new Map<string, ContactRecord>();
  private outboxCache: OutboxRecord[] = [];
  private readonly statusCache = new Map<string, StatusRecord>();
  private meshCache: MeshStateRecord | null = null;
  private settingCache = new Map<string, unknown>();

  private constructor(
    private readonly backend: MessageBackend,
    private readonly name: string,
    private readonly key: CryptoKey,
  ) {}

  /** Open (creating the key on first use) and read conversations, contacts and the outbox. */
  static async open(backend: MessageBackend, name: string, options: { now?: number } = {}): Promise<MessageStore> {
    let key = await backend.getKey();
    if (!key) {
      key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
      await backend.putKey(key);
    }
    const store = new MessageStore(backend, name, key);
    for (const record of await backend.getAll("conversations")) {
      const value = await store.open<ConversationRecord>("conversations", record);
      if (value) store.conversationCache.set(value.id, value);
    }
    for (const record of await backend.getAll("contacts")) {
      const value = await store.open<ContactRecord>("contacts", record);
      if (value) store.contactCache.set(value.userId, value);
    }
    for (const record of await backend.getAll("status")) {
      const value = await store.open<StatusRecord>("status", record);
      if (value) store.statusCache.set(value.id, value);
    }
    const outbox: OutboxRecord[] = [];
    for (const record of await backend.getAll("outbox")) {
      const value = await store.open<OutboxRecord>("outbox", record);
      if (value) outbox.push(value);
    }
    store.outboxCache = sortOutbox(outbox);
    const mesh = await backend.get("mesh", MESH_KEY);
    if (mesh) store.meshCache = await store.open<MeshStateRecord>("mesh", mesh);
    for (const record of await backend.getAll("settings")) {
      const value = await store.open<unknown>("settings", record);
      if (value !== null && value !== undefined) store.settingCache.set(record.key, value);
    }
    // A redelivered envelope arrives within the server's 30 days; past that, forget it.
    const now = options.now ?? Date.now();
    await backend.pruneEnvelopes(now - 31 * 24 * 60 * 60 * 1000).catch(() => undefined);
    return store;
  }

  // -- sealing ----------------------------------------------------------------

  private additionalData(store: SealedStore, key: string): BufferSource {
    return new TextEncoder().encode(`up-messages:v${RECORD_VERSION}:${this.name}:${store}:${key}`) as BufferSource;
  }

  private async seal(store: SealedStore, key: string, value: unknown, extra: Partial<SealedRecord> = {}): Promise<SealedRecord> {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ciphertext = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: this.additionalData(store, key) },
      this.key,
      new TextEncoder().encode(JSON.stringify(value)) as BufferSource,
    );
    return { key, ...extra, iv, ciphertext };
  }

  /** A record that does not open (moved, tampered, another key) reads as absent. */
  private async open<T>(store: SealedStore, record: SealedRecord): Promise<T | null> {
    try {
      const plaintext = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: record.iv as BufferSource, additionalData: this.additionalData(store, record.key) },
        this.key,
        record.ciphertext,
      );
      return JSON.parse(new TextDecoder().decode(plaintext)) as T;
    } catch {
      return null;
    }
  }

  // -- reads ------------------------------------------------------------------

  conversations(): ConversationRecord[] {
    return [...this.conversationCache.values()];
  }

  conversation(id: string): ConversationRecord | null {
    return this.conversationCache.get(id) ?? null;
  }

  directConversationWith(userId: string): ConversationRecord | null {
    for (const conversation of this.conversationCache.values()) {
      if (conversation.kind === "direct" && conversation.peerUserId === userId) return conversation;
    }
    return null;
  }

  contact(userId: string): ContactRecord | null {
    return this.contactCache.get(userId) ?? null;
  }

  contacts(): ContactRecord[] {
    return [...this.contactCache.values()];
  }

  statuses(): StatusRecord[] {
    return [...this.statusCache.values()];
  }

  status(id: string): StatusRecord | null {
    return this.statusCache.get(id) ?? null;
  }

  outbox(): OutboxRecord[] {
    return [...this.outboxCache];
  }

  hasMessage(id: string): Promise<boolean> {
    return this.backend.has("messages", id);
  }

  async message(id: string): Promise<StoredMessage | null> {
    const record = await this.backend.get("messages", id);
    return record ? this.open<StoredMessage>("messages", record) : null;
  }

  /** Up to `limit` messages of a conversation that sort before `before` (a sort key), oldest first. */
  async page(conversationId: string, before: string | null, limit: number): Promise<StoredMessage[]> {
    const records = await this.backend.page(conversationId, before, limit);
    const out: StoredMessage[] = [];
    for (const record of records) {
      const value = await this.open<StoredMessage>("messages", record);
      if (value) out.push(value);
    }
    return out.reverse();
  }

  /** Up to `limit` messages of a conversation that sort after `after` (a sort key), oldest first (up-flow FL-4). */
  async pageAfter(conversationId: string, after: string, limit: number): Promise<StoredMessage[]> {
    const records = await this.backend.pageAfter(conversationId, after, limit);
    const out: StoredMessage[] = [];
    for (const record of records) {
      const value = await this.open<StoredMessage>("messages", record);
      if (value) out.push(value);
    }
    return out;
  }

  /**
   * The ids of a conversation's messages that sort before `before` (all when
   * null), read from the index without opening a record (up-flow FL-1).
   */
  async messageIdsBefore(conversationId: string, before: string | null): Promise<string[]> {
    const ids: string[] = [];
    let cursor = before;
    for (;;) {
      const records = await this.backend.page(conversationId, cursor, 500);
      for (const record of records) ids.push(record.key);
      const oldest = records[records.length - 1];
      if (records.length < 500 || !oldest?.sort) return ids;
      cursor = oldest.sort;
    }
  }

  /**
   * Search local encrypted message history for a case-insensitive substring
   * (UP6). Zero network requests; skips expired disappearing messages.
   */
  async searchMessages(query: string, limit = 50, nowIso = new Date().toISOString()): Promise<StoredMessage[]> {
    const needle = query.trim().toLowerCase();
    if (!needle) return [];
    const records = await this.backend.getAll("messages");
    const matches: StoredMessage[] = [];
    for (const record of records) {
      const value = await this.open<StoredMessage>("messages", record);
      if (!value || value.kind !== "text" || !value.body) continue;
      if (value.expiresAt && value.expiresAt <= nowIso) continue;
      if (value.body.toLowerCase().includes(needle)) matches.push(value);
    }
    matches.sort((a, b) => (messageSortKey(a) < messageSortKey(b) ? 1 : -1));
    return matches.slice(0, limit);
  }

  /**
   * Delete every disappearing message whose `expiresAt <= nowIso` and update
   * affected conversation previews (UP6).
   */
  async pruneExpiredMessages(
    nowIso: string,
  ): Promise<{ conversationId: string; ids: string[]; ownAttachments: string[] }[]> {
    return (await this.sweepExpiredMessages(nowIso)).removed;
  }

  /** `pruneExpiredMessages`, and when the soonest message still to expire is due (HD-10). */
  async sweepExpiredMessages(
    nowIso: string,
  ): Promise<{ removed: { conversationId: string; ids: string[]; ownAttachments: string[] }[]; nextExpiresAt: string | null }> {
    let nextExpiresAt: string | null = null;
    const removed = await this.sweepExpired(nowIso, (expiresAt) => {
      if (nextExpiresAt === null || expiresAt < nextExpiresAt) nextExpiresAt = expiresAt;
    });
    return { removed, nextExpiresAt };
  }

  private async sweepExpired(
    nowIso: string,
    later: (expiresAt: string) => void,
  ): Promise<{ conversationId: string; ids: string[]; ownAttachments: string[] }[]> {
    const records = await this.backend.getAll("messages");
    const expiredByConv = new Map<string, string[]>();
    const ownAttachmentsByConv = new Map<string, string[]>();
    const allExpiredIds: string[] = [];
    for (const record of records) {
      const value = await this.open<StoredMessage>("messages", record);
      if (!value || !value.expiresAt) continue;
      if (value.expiresAt > nowIso) {
        later(value.expiresAt);
        continue;
      }
      allExpiredIds.push(value.id);
      // The attachments this device's member uploaded: theirs to delete (UP-20).
      if (value.mine && value.attachment) {
        ownAttachmentsByConv.set(value.conversationId, [...(ownAttachmentsByConv.get(value.conversationId) ?? []), value.attachment.id]);
      }
      const list = expiredByConv.get(value.conversationId) ?? [];
      list.push(value.id);
      expiredByConv.set(value.conversationId, list);
    }
    if (allExpiredIds.length === 0) return [];

    const expiredSet = new Set(allExpiredIds);
    const updatedConvs: ConversationRecord[] = [];
    for (const [conversationId] of expiredByConv) {
      const conv = this.conversationCache.get(conversationId);
      if (!conv || !conv.last || !expiredSet.has(conv.last.id)) continue;
      const remaining = (await this.page(conversationId, null, 20)).filter((m) => !expiredSet.has(m.id));
      const latest = remaining[remaining.length - 1] ?? null;
      updatedConvs.push({
        ...conv,
        last: latest
          ? {
              id: latest.id,
              kind: latest.kind,
              preview: previewOf(latest, () => t("common.someone")),
              mine: latest.mine,
              senderUserId: latest.senderUserId,
              ...(latest.status ? { status: latest.status } : {}),
              at: latest.sortAt,
              ...(latest.deletedBy ? { deleted: true } : {}),
              ...(latest.call ? { call: latest.call } : {}),
              ...lastWords(latest),
            }
          : null,
      });
    }

    await this.commit({
      deleteMessages: allExpiredIds,
      ...(updatedConvs.length > 0 ? { conversations: updatedConvs } : {}),
    });
    return [...expiredByConv.entries()].map(([conversationId, ids]) => ({
      conversationId,
      ids,
      ownAttachments: ownAttachmentsByConv.get(conversationId) ?? [],
    }));
  }

  hasEnvelope(id: string): Promise<boolean> {
    return this.backend.hasEnvelope(id);
  }

  // -- writes -----------------------------------------------------------------

  /**
   * Seal and write a set of changes in ONE transaction, then update the
   * in-memory view. Resolves only once IndexedDB has committed (strict
   * durability): what an ack or a receipt depends on is on disk first.
   */
  async commit(changes: StoreChanges, now: number = Date.now()): Promise<void> {
    const put: { store: SealedStore; record: SealedRecord }[] = [];
    for (const message of changes.messages ?? []) {
      put.push({
        store: "messages",
        record: await this.seal("messages", message.id, message, {
          conversationId: message.conversationId,
          sort: messageSortKey(message),
        }),
      });
    }
    for (const conversation of changes.conversations ?? []) {
      put.push({ store: "conversations", record: await this.seal("conversations", conversation.id, conversation) });
    }
    for (const contact of changes.contacts ?? []) {
      put.push({ store: "contacts", record: await this.seal("contacts", contact.userId, contact) });
    }
    for (const status of changes.statuses ?? []) {
      put.push({ store: "status", record: await this.seal("status", status.id, status) });
    }
    for (const entry of changes.outbox ?? []) {
      put.push({ store: "outbox", record: await this.seal("outbox", entry.id, entry, { sort: entry.createdAt }) });
    }
    if (changes.mesh) put.push({ store: "mesh", record: await this.seal("mesh", MESH_KEY, changes.mesh) });
    const settings = Object.entries(changes.settings ?? {});
    for (const [name, value] of settings) {
      if (value !== null) put.push({ store: "settings", record: await this.seal("settings", name, value) });
    }
    await this.backend.write({
      put,
      delete: [
        ...(changes.deleteMessages ?? []).map((key) => ({ store: "messages" as const, key })),
        ...(changes.deleteOutbox ?? []).map((key) => ({ store: "outbox" as const, key })),
        ...(changes.deleteStatuses ?? []).map((key) => ({ store: "status" as const, key })),
        ...(changes.mesh === null ? [{ store: "mesh" as const, key: MESH_KEY }] : []),
        ...settings.filter(([, value]) => value === null).map(([name]) => ({ store: "settings" as const, key: name })),
      ],
      envelopes: (changes.envelopes ?? []).map((id) => ({ id, at: now })),
    });
    for (const conversation of changes.conversations ?? []) this.conversationCache.set(conversation.id, conversation);
    for (const contact of changes.contacts ?? []) this.contactCache.set(contact.userId, contact);
    for (const status of changes.statuses ?? []) this.statusCache.set(status.id, status);
    for (const id of changes.deleteStatuses ?? []) this.statusCache.delete(id);
    if (changes.mesh !== undefined) this.meshCache = changes.mesh;
    for (const [name, value] of settings) {
      if (value === null) this.settingCache.delete(name);
      else this.settingCache.set(name, value);
    }
    if (changes.outbox?.length || changes.deleteOutbox?.length) {
      const removed = new Set(changes.deleteOutbox ?? []);
      const next = new Map(this.outboxCache.filter((entry) => !removed.has(entry.id)).map((entry) => [entry.id, entry]));
      for (const entry of changes.outbox ?? []) if (!removed.has(entry.id)) next.set(entry.id, entry);
      this.outboxCache = sortOutbox([...next.values()]);
    }
  }

  /** Something the member chose on this device (up-groups GR-5), as it was stored; undefined if never set. */
  setting(name: string): unknown {
    return this.settingCache.get(name);
  }

  /** The mesh state, if this device has joined its workspace's mesh. */
  meshState(): MeshStateRecord | null {
    return this.meshCache;
  }

  close(): void {
    this.backend.close();
  }

  destroy(): Promise<void> {
    this.conversationCache.clear();
    this.contactCache.clear();
    this.statusCache.clear();
    this.outboxCache = [];
    this.meshCache = null;
    return this.backend.destroy();
  }
}

function sortOutbox(entries: OutboxRecord[]): OutboxRecord[] {
  return entries.sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : 1));
}

/** The one-line preview of a message in the chat list. */
export function previewOf(message: StoredMessage, names: (userId: string) => string, selfId?: string): string {
  switch (message.kind) {
    case "text": {
      if (message.deletedBy) return "";
      const body = (message.body ?? "").replace(/\s+/g, " ").trim();
      if (message.attachment) {
        const label = attachmentText(message.attachment);
        // A caption shows after the kind's icon; without one, the label is the body.
        return (body && body !== attachmentLabel(message.attachment) ? `${label.split(" ")[0]} ${body}` : label).slice(0, 120);
      }
      return body.slice(0, 120);
    }
    case "undecryptable":
      return t("messageStore.couldntDecryptThisMessage");
    case "identity_changed":
      return t("messageStore.sSecurityCodeChanged", { names: names(message.subjectUserId ?? message.senderUserId) });
    case "device_added":
      return t("messageStore.linkedANewDevice", { names: names(message.subjectUserId ?? message.senderUserId) });
    case "group_event":
      return groupNoticePreview(message, { selfId, nameOf: names });
    case "disappearing_event":
      return disappearingNotice(message, names).slice(0, 120);
    case "call":
      // Worded where it is drawn, from `call` (calls/strings.ts).
      return "";
  }
}

/** Whether a status may replace another: ticks only move forward. */
export function statusRank(status: MessageStatus | undefined): number {
  switch (status) {
    case "failed":
    case "blocked":
      return -1;
    case "pending":
      return 0;
    case "sent":
      return 1;
    case "delivered":
      return 2;
    case "read":
      return 3;
    default:
      return -2;
  }
}
