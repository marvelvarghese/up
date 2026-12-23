/**
 * What travels INSIDE the ciphertext: the plaintext envelope Up encrypts with
 * the Signal Protocol, one per recipient device. The server never sees it; it
 * sees `type` (libsignal's message type, prekey or normal) and the bytes.
 *
 *   { v: 1, kind: "text",    id, conversationId, sentAt, body, attachment? }   (attachment: UP5)
 *   { v: 1, kind: "receipt", id, conversationId, sentAt, receipt: { type: "delivered" | "read", ids } }
 *   { v: 1, kind: "status-key",  id, conversationId, sentAt, statusId, key, expiresAt }   (UP7)
 *   { v: 1, kind: "status-view", id, conversationId, sentAt, statusId }                   (UP7)
 *   { v: 1, kind: "call",        id, conversationId, sentAt, callId, signal }             (up-calls, calls/wire.ts)
 *
 * `status-key` carries the random AES-256-GCM key of one Status item (raw,
 * base64) to a member device; the author's own other devices get it too.
 * `status-view` goes from a viewer to the author ("viewed by"), and to the
 * viewer's own other devices, which mark the item seen. Neither shows in a
 * chat: they are not messages.
 *
 * `id` is the client's message id: random, made by the sender, the same in
 * every device's copy. Receivers dedupe on it, so a send that is retried
 * after a 502 shows once.
 *
 * Kinds UP4–UP6 will add (sender-key distribution, attachments, reactions,
 * replies, typing) are new `kind` values with their own optional fields. A
 * receiver that meets a kind it does not know ignores the message (and still
 * acks it), so older clients keep working when newer ones send more.
 *
 * Encoding: UTF-8 JSON, then padded (ISO/IEC 7816-4 style: one 0x80 byte,
 * then zeros) to a multiple of 64 bytes, so the ciphertext's length says less
 * about the text's. Dependency-free.
 */

import { AttachmentError, validateAttachmentRef, type AttachmentRef } from "./attachments";
import { decodeChatSyncChange, type ChatSyncPayload } from "./flow/chat-sync";
import { validateLinkPreview, type LinkPreview } from "./media/links";
import { decodeAction, decodeTextExtras, type ActionPayload, type TextExtras } from "./actions/wire";
import { decodeCall, type CallPayload } from "./calls/wire";
import { decodeOwnSync, type OwnSyncPayload } from "./groups/own-sync";
import { decodeStatusSkip, type StatusSkipPayload } from "./groups/status-audience";
import { decodeGroupDescription, decodeGroupSettings, decodeGroupsEvent, type GroupSettings, type GroupsEvent } from "./groups/wire";

export const WIRE_VERSION = 1;
/** Plaintext is padded to a multiple of this many bytes. */
export const WIRE_PAD_BLOCK = 64;
/** A text message's body, in UTF-16 code units. Far below the 64 KiB envelope cap. */
export const MAX_TEXT_LENGTH = 16_000;
/** Message ids one receipt may carry. */
export const MAX_RECEIPT_IDS = 500;
/** A group's encrypted name, in UTF-16 code units (UP4). */
export const MAX_GROUP_NAME_LENGTH = 80;
/** A group's encrypted photo, decoded bytes (UP4): fits inside one 64 KiB envelope with sender-key overhead. */
export const MAX_GROUP_PHOTO_BYTES = 24 * 1024;
/** Reply quote excerpt cap (UP6). */
export const MAX_REPLY_EXCERPT_LENGTH = 160;
/** Reaction emoji cap in UTF-16 code units (UP6). */
export const MAX_REACTION_EMOJI_LENGTH = 16;
/** Maximum disappearing-message timer in seconds (365 days, UP6). */
export const MAX_DISAPPEARING_SECONDS = 365 * 86_400;
/** libsignal's CiphertextMessageType for SenderKeyMessage (UP4). */
export const SENDER_KEY_MESSAGE_TYPE = 7;

export type ReceiptType = "delivered" | "read";

export interface ReplyQuote {
  /** Client message id of the quoted message (32 lowercase hex). */
  messageId: string;
  senderUserId: string;
  /** Short excerpt of the original message (up to 160 code units). */
  excerpt: string;
}

export interface GroupPhoto {
  contentType: "image/webp" | "image/jpeg";
  /** Standard padded base64, at most `MAX_GROUP_PHOTO_BYTES` decoded. */
  data: string;
}

export type GroupEvent =
  | { type: "created" }
  | { type: "renamed"; name: string }
  | { type: "photo_changed" }
  | { type: "photo_removed" }
  | { type: "members_added"; userIds: string[] }
  | { type: "members_removed"; userIds: string[] }
  | { type: "member_left" }
  /** up-groups: the description and who the admins are (groups/wire.ts). */
  | GroupsEvent;

interface Base {
  v: typeof WIRE_VERSION;
  /** The client message id: 32 lowercase hex characters. */
  id: string;
  /** `cnv_…`: must match the envelope's conversation, or the message is refused. */
  conversationId: string;
  /** The sender's clock, ISO 8601. Shown, never trusted for ordering. */
  sentAt: string;
}

export interface TextPayload extends Base, TextExtras {
  kind: "text";
  body: string;
  /** Optional reply quote (UP6). */
  replyTo?: ReplyQuote;
  /** Optional disappearing-message TTL in seconds (UP6). */
  expiresInSeconds?: number;
  /**
   * An encrypted image, file or voice note (UP5). `body` is then its caption,
   * or a label ("📷 Photo") so a client older than UP5 still shows something.
   */
  attachment?: AttachmentRef;
  /**
   * The preview of a link in `body` (up-media MD-5), made by the sender's
   * device. A client that does not know it shows the text alone.
   */
  preview?: LinkPreview;
}

export interface DisappearingPayload extends Base {
  kind: "disappearing";
  /** Seconds after which new messages disappear, or 0 to turn off (UP6). */
  expiresInSeconds: number;
}

export interface ReactionPayload extends Base {
  kind: "reaction";
  /** Client message id being reacted to. */
  targetId: string;
  /** Emoji string, or empty string `""` to remove the sender's reaction. */
  emoji: string;
}

export interface TypingPayload extends Base {
  kind: "typing";
  action: "started" | "stopped";
}

export interface ReceiptPayload extends Base {
  kind: "receipt";
  /** `reads: false` on a delivered receipt: this member does not send read receipts (up-actions AC-5). */
  receipt: { type: ReceiptType; ids: string[]; reads?: false };
}

/** A kind this client does not understand yet (a newer sender). */
export interface UnknownPayload extends Base {
  kind: "unknown";
  /** The kind the sender wrote. */
  sentKind: string;
}

export interface StatusKeyPayload extends Base {
  kind: "status-key";
  /** `sts_<32 hex>`. */
  statusId: string;
  /** The item's AES-256-GCM key, raw (32 bytes), standard base64. */
  key: string;
  /** When the server stops serving the item. ISO 8601. */
  expiresAt: string;
}

export interface StatusViewPayload extends Base {
  kind: "status-view";
  statusId: string;
}

/**
 * A device's libsignal SenderKeyDistributionMessage for a group, sent over
 * a 1:1 pairwise session (UP4). May carry the SenderKeyMessage ciphertext
 * of the message that triggered distribution so the recipient gets both in
 * one envelope.
 */
export interface SenderKeyPayload extends Base {
  kind: "sender-key";
  /** Serialized SenderKeyDistributionMessage, base64. */
  distribution: string;
  /** Optional SenderKeyMessage ciphertext encrypted under `distribution`, base64. */
  ciphertext?: string;
}

/**
 * Encrypted group state (UP4): name, optional photo, and the event that
 * produced the update. Travels encrypted like any other group message so the
 * server never sees group names or photos.
 */
export interface GroupStatePayload extends Base {
  kind: "group-state";
  /** Monotonic revision (starts at 1). */
  revision: number;
  /** The group's name (1..80 characters). */
  name: string;
  /** The group's photo, or null when cleared/none. */
  photo: GroupPhoto | null;
  /** The group's description (up-groups GR-1), "" for none. Absent from an older client's state: unchanged. */
  description?: string;
  /** Who may send and who may edit (up-groups GR-2). Absent from an older client's state: unchanged. */
  settings?: GroupSettings;
  event?: GroupEvent;
}

export type WirePayload =
  | TextPayload
  | ReactionPayload
  | TypingPayload
  | DisappearingPayload
  | ReceiptPayload
  | StatusKeyPayload
  | StatusViewPayload
  /** In place of a Status key, for a member left out of its audience (up-groups GR-5, groups/status-audience.ts). */
  | StatusSkipPayload
  /** A note between one member's own devices about their Status audience or a broadcast list (up-groups GR-6, groups/own-sync.ts). */
  | OwnSyncPayload
  | SenderKeyPayload
  | GroupStatePayload
  /** A note between one member's own devices (up-flow FL-1, `flow/chat-sync.ts`). */
  | ChatSyncPayload
  | ActionPayload
  /** A call's set-up (up-calls CL-1, `calls/wire.ts`). */
  | CallPayload;
export type DecodedPayload = WirePayload | UnknownPayload;

const ID = /^[0-9a-f]{32}$/;
const STATUS_ID = /^sts_[0-9a-f]{32}$/;
/** 32 bytes, standard padded base64. */
const STATUS_KEY = /^[A-Za-z0-9+/]{43}=$/;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const MAX_GROUP_PHOTO_BASE64 = Math.ceil(MAX_GROUP_PHOTO_BYTES / 3) * 4;

/** A fresh client message id: 128 random bits as hex. */
export function newMessageId(random: (bytes: Uint8Array) => Uint8Array = (b) => crypto.getRandomValues(b)): string {
  const bytes = random(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function isMessageId(value: unknown): value is string {
  return typeof value === "string" && ID.test(value);
}

export function encodePayload(payload: WirePayload): Uint8Array {
  const json = new TextEncoder().encode(JSON.stringify(payload));
  const length = Math.ceil((json.length + 1) / WIRE_PAD_BLOCK) * WIRE_PAD_BLOCK;
  const padded = new Uint8Array(length);
  padded.set(json);
  padded[json.length] = 0x80;
  return padded;
}

export class WireError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WireError";
  }
}

function unpad(bytes: Uint8Array): Uint8Array {
  let end = bytes.length - 1;
  while (end >= 0 && bytes[end] === 0) end--;
  if (end < 0 || bytes[end] !== 0x80) throw new WireError("the plaintext is not padded");
  return bytes.subarray(0, end);
}

/**
 * Read a decrypted plaintext back. Throws `WireError` for anything that is not
 * a well-formed version-1 envelope; a well-formed envelope of a kind this
 * client does not know comes back as `kind: "unknown"`.
 */
export function decodePayload(bytes: Uint8Array): DecodedPayload {
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(unpad(bytes)));
  } catch (error) {
    if (error instanceof WireError) throw error;
    throw new WireError("the plaintext is not JSON");
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new WireError("the plaintext is not an object");
  const r = value as Record<string, unknown>;
  if (r.v !== WIRE_VERSION) throw new WireError("unsupported version");
  if (!isMessageId(r.id)) throw new WireError("bad id");
  if (typeof r.conversationId !== "string" || !/^cnv_[0-9a-f]{32}$/.test(r.conversationId)) {
    throw new WireError("bad conversation");
  }
  if (typeof r.sentAt !== "string" || Number.isNaN(Date.parse(r.sentAt))) throw new WireError("bad time");
  const base = { v: WIRE_VERSION, id: r.id, conversationId: r.conversationId, sentAt: r.sentAt } as const;

  if (r.kind === "text") {
    if (typeof r.body !== "string" || r.body.length === 0 || r.body.length > MAX_TEXT_LENGTH) {
      throw new WireError("bad body");
    }
    let replyTo: ReplyQuote | undefined;
    if (r.replyTo !== undefined && r.replyTo !== null) {
      if (typeof r.replyTo !== "object" || Array.isArray(r.replyTo)) throw new WireError("bad replyTo");
      const q = r.replyTo as Record<string, unknown>;
      if (!isMessageId(q.messageId)) throw new WireError("bad replyTo messageId");
      if (typeof q.senderUserId !== "string" || q.senderUserId.length === 0) throw new WireError("bad replyTo sender");
      if (typeof q.excerpt !== "string" || q.excerpt.length > MAX_REPLY_EXCERPT_LENGTH) {
        throw new WireError("bad replyTo excerpt");
      }
      replyTo = { messageId: q.messageId, senderUserId: q.senderUserId, excerpt: q.excerpt };
    }
    let expiresInSeconds: number | undefined;
    if (r.expiresInSeconds !== undefined && r.expiresInSeconds !== null) {
      if (
        typeof r.expiresInSeconds !== "number" ||
        !Number.isInteger(r.expiresInSeconds) ||
        r.expiresInSeconds < 1 ||
        r.expiresInSeconds > MAX_DISAPPEARING_SECONDS
      ) {
        throw new WireError("bad expiresInSeconds");
      }
      expiresInSeconds = r.expiresInSeconds;
    }
    let attachment: AttachmentRef | undefined;
    if (r.attachment !== undefined && r.attachment !== null) {
      try {
        attachment = validateAttachmentRef(r.attachment);
      } catch (error) {
        if (error instanceof AttachmentError) throw new WireError(`bad attachment: ${error.message}`);
        throw error;
      }
    }
    // A preview that is not one is dropped; it never costs the message.
    const preview = validateLinkPreview(r.preview);
    return {
      ...base,
      kind: "text",
      body: r.body,
      ...(replyTo ? { replyTo } : {}),
      ...(expiresInSeconds !== undefined ? { expiresInSeconds } : {}),
      ...(attachment ? { attachment } : {}),
      ...decodeTextExtras(r, (message) => {
        throw new WireError(message);
      }),
      ...(preview ? { preview } : {}),
    };
  }
  if (r.kind === "disappearing") {
    if (
      typeof r.expiresInSeconds !== "number" ||
      !Number.isInteger(r.expiresInSeconds) ||
      r.expiresInSeconds < 0 ||
      r.expiresInSeconds > MAX_DISAPPEARING_SECONDS
    ) {
      throw new WireError("bad disappearing timer");
    }
    return { ...base, kind: "disappearing", expiresInSeconds: r.expiresInSeconds };
  }
  if (r.kind === "reaction") {
    if (!isMessageId(r.targetId)) throw new WireError("bad reaction targetId");
    if (typeof r.emoji !== "string" || r.emoji.length > MAX_REACTION_EMOJI_LENGTH) {
      throw new WireError("bad reaction emoji");
    }
    return { ...base, kind: "reaction", targetId: r.targetId, emoji: r.emoji };
  }
  if (r.kind === "typing") {
    if (r.action !== "started" && r.action !== "stopped") throw new WireError("bad typing action");
    return { ...base, kind: "typing", action: r.action };
  }
  if (r.kind === "receipt") {
    const receipt = r.receipt as Record<string, unknown> | undefined;
    if (!receipt || (receipt.type !== "delivered" && receipt.type !== "read")) throw new WireError("bad receipt");
    const ids = receipt.ids;
    if (!Array.isArray(ids) || ids.length === 0 || ids.length > MAX_RECEIPT_IDS || !ids.every(isMessageId)) {
      throw new WireError("bad receipt ids");
    }
    return { ...base, kind: "receipt", receipt: { type: receipt.type, ids: [...ids], ...(receipt.reads === false ? { reads: false as const } : {}) } };
  }
  if (r.kind === "status-key" || r.kind === "status-view") {
    if (typeof r.statusId !== "string" || !STATUS_ID.test(r.statusId)) throw new WireError("bad status id");
    if (r.kind === "status-view") return { ...base, kind: "status-view", statusId: r.statusId };
    if (typeof r.key !== "string" || !STATUS_KEY.test(r.key)) throw new WireError("bad status key");
    if (typeof r.expiresAt !== "string" || Number.isNaN(Date.parse(r.expiresAt))) throw new WireError("bad expiry");
    return { ...base, kind: "status-key", statusId: r.statusId, key: r.key, expiresAt: r.expiresAt };
  }
  if (r.kind === "sender-key") {
    if (typeof r.distribution !== "string" || r.distribution.length === 0 || !BASE64.test(r.distribution)) {
      throw new WireError("bad sender key distribution");
    }
    if (r.ciphertext !== undefined && (typeof r.ciphertext !== "string" || r.ciphertext.length === 0 || !BASE64.test(r.ciphertext))) {
      throw new WireError("bad sender key ciphertext");
    }
    return {
      ...base,
      kind: "sender-key",
      distribution: r.distribution,
      ...(r.ciphertext !== undefined ? { ciphertext: r.ciphertext } : {}),
    };
  }
  if (r.kind === "group-state") {
    if (typeof r.revision !== "number" || !Number.isInteger(r.revision) || r.revision < 1) {
      throw new WireError("bad group revision");
    }
    if (typeof r.name !== "string" || r.name.trim().length === 0 || r.name.length > MAX_GROUP_NAME_LENGTH) {
      throw new WireError("bad group name");
    }
    let photo: GroupPhoto | null = null;
    if (r.photo !== null && r.photo !== undefined) {
      if (typeof r.photo !== "object" || Array.isArray(r.photo)) throw new WireError("bad group photo");
      const p = r.photo as Record<string, unknown>;
      if (p.contentType !== "image/webp" && p.contentType !== "image/jpeg") throw new WireError("bad group photo type");
      if (typeof p.data !== "string" || p.data.length === 0 || p.data.length > MAX_GROUP_PHOTO_BASE64 || !BASE64.test(p.data)) {
        throw new WireError("bad group photo data");
      }
      photo = { contentType: p.contentType, data: p.data };
    }
    const event = decodeGroupEvent(r.event);
    const description = decodeGroupDescription(r.description, (message) => {
      throw new WireError(message);
    });
    const settings = decodeGroupSettings(r.settings, (message) => {
      throw new WireError(message);
    });
    return {
      ...base,
      kind: "group-state",
      revision: r.revision,
      name: r.name,
      photo,
      ...(description !== undefined ? { description } : {}),
      ...(settings ? { settings } : {}),
      ...(event ? { event } : {}),
    };
  }
  const skip = decodeStatusSkip(r, base, (message) => {
    throw new WireError(message);
  });
  if (skip) return skip;
  // A change this client does not know (a newer device's) falls through to "unknown".
  const ownSync = decodeOwnSync(r, base);
  if (ownSync) return ownSync;
  if (r.kind === "chat-sync") {
    // A change this client does not know (a newer device's) falls through to "unknown".
    const change = decodeChatSyncChange(r.change);
    if (change) return { ...base, kind: "chat-sync", change };
  }
  if (r.kind === "call") {
    // A signal this client does not know (a newer device's) falls through to "unknown".
    const call = decodeCall(r, base, (message) => {
      throw new WireError(message);
    });
    if (call) return call;
  }
  // The message actions' kinds (up-actions): actions/wire.ts.
  const action = decodeAction(r, base, (message) => {
    throw new WireError(message);
  });
  if (action) return action;
  if (typeof r.kind === "string" && /^[a-z][a-z0-9_-]{0,31}$/.test(r.kind)) {
    return { ...base, kind: "unknown", sentKind: r.kind };
  }
  throw new WireError("bad kind");
}

function decodeGroupEvent(raw: unknown): GroupEvent | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "object" || Array.isArray(raw)) throw new WireError("bad group event");
  const e = raw as Record<string, unknown>;
  switch (e.type) {
    case "created":
    case "photo_changed":
    case "photo_removed":
    case "member_left":
      return { type: e.type };
    case "renamed":
      if (typeof e.name !== "string" || e.name.trim().length === 0 || e.name.length > MAX_GROUP_NAME_LENGTH) {
        throw new WireError("bad group event name");
      }
      return { type: "renamed", name: e.name };
    case "members_added":
    case "members_removed":
      if (!Array.isArray(e.userIds) || e.userIds.length === 0 || e.userIds.length > 100 || !e.userIds.every((id) => typeof id === "string" && id.length > 0)) {
        throw new WireError("bad group event members");
      }
      return { type: e.type, userIds: [...e.userIds] };
    default:
      return decodeGroupsEvent(e, (message) => {
        throw new WireError(message);
      });
  }
}
