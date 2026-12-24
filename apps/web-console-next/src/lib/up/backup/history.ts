/**
 * What goes into a backup, and back out of one (up-backup BK-2, BK-3):
 * conversations and their messages, as this device's message store keeps
 * them, without anything that belongs to this device only.
 */

import { withoutDraft } from "../flow/drafts";
import type { AttachmentRef } from "../attachments";
import { fromBase64, toBase64 } from "../base64";
import type { ConversationRecord, MessageStore, StoredMessage } from "../message-store";
import { messageSortKey } from "../message-store";
import type { AttachmentPart, BackupRecord } from "./format";

const PAGE = 200;

/**
 * A conversation as a backup keeps it: this device's sender key and the
 * devices it last encrypted to stay behind (a new device has its own).
 */
export function portableConversation(conversation: ConversationRecord): ConversationRecord {
  const { senderKeyId: _senderKeyId, senderKeyDistributedTo: _distributed, ...rest } = conversation;
  void _senderKeyId;
  void _distributed;
  // A draft stays on the device it was typed on (up-flow FL-3).
  return { ...withoutDraft(rest), devices: null };
}

/** How much of an attachment goes in one line of a backup, before base64. */
export const ATTACHMENT_PART_BYTES = 512 * 1024;
/** No attachment is larger than this as stored (25 MiB, padding, IV and tag). */
const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024 + 4096 + 28;

export interface HistoryOptions {
  /**
   * Include the photos and files (up-media MD-7): the CIPHERTEXT of a
   * message's attachment, from this device or the server, or null when it
   * cannot be had any more (then the message goes without it).
   */
  attachment?: (ref: AttachmentRef) => Promise<Uint8Array | null>;
  /** Told after each attachment is written or found missing. */
  onAttachment?: (progress: { written: number; missing: number; bytes: number }) => void;
}

/** An attachment's ciphertext as the lines of a backup. */
export function* attachmentParts(id: string, ciphertext: Uint8Array): Generator<BackupRecord> {
  const of = Math.max(1, Math.ceil(ciphertext.byteLength / ATTACHMENT_PART_BYTES));
  for (let part = 0; part < of; part++) {
    const bytes = toBase64(ciphertext.subarray(part * ATTACHMENT_PART_BYTES, (part + 1) * ATTACHMENT_PART_BYTES));
    const piece: AttachmentPart = { id, part, of, bytes };
    yield { t: "attachment", v: piece as unknown as Record<string, unknown> };
  }
}

/**
 * Puts an attachment's pieces back together as they are read. A piece out of
 * order, of another attachment, or past what an attachment can be, drops the
 * attachment it belongs to (the message is kept and falls back to the
 * server's copy); it never fails the restore.
 */
export class AttachmentAssembler {
  private current: { id: string; of: number; parts: Uint8Array[]; size: number } | null = null;

  /** Give it the next piece; resolves to the whole attachment when that piece completes one. */
  add(raw: Record<string, unknown> | AttachmentPart): { id: string; bytes: Uint8Array } | null {
    const piece = raw as Partial<AttachmentPart>;
    if (
      !piece ||
      typeof piece.id !== "string" ||
      !/^att_[0-9a-f]{32}$/.test(piece.id) ||
      typeof piece.part !== "number" ||
      typeof piece.of !== "number" ||
      !Number.isInteger(piece.part) ||
      !Number.isInteger(piece.of) ||
      piece.of < 1 ||
      piece.part < 0 ||
      piece.part >= piece.of ||
      typeof piece.bytes !== "string"
    ) {
      this.current = null;
      return null;
    }
    if (piece.part === 0) this.current = { id: piece.id, of: piece.of, parts: [], size: 0 };
    const current = this.current;
    if (!current || current.id !== piece.id || current.of !== piece.of || current.parts.length !== piece.part) {
      this.current = null;
      return null;
    }
    let bytes: Uint8Array;
    try {
      bytes = fromBase64(piece.bytes);
    } catch {
      this.current = null;
      return null;
    }
    current.parts.push(bytes);
    current.size += bytes.byteLength;
    if (bytes.byteLength > ATTACHMENT_PART_BYTES || current.size > MAX_ATTACHMENT_BYTES) {
      this.current = null;
      return null;
    }
    if (current.parts.length < current.of) return null;
    this.current = null;
    const whole = new Uint8Array(current.size);
    let at = 0;
    for (const part of current.parts) {
      whole.set(part, at);
      at += part.byteLength;
    }
    return { id: current.id, bytes: whole };
  }
}

/** How many attachments the history holds and what they add up to (plaintext sizes), each counted once. */
export async function attachmentTotals(store: MessageStore): Promise<{ count: number; bytes: number }> {
  const seen = new Set<string>();
  let bytes = 0;
  for (const conversation of store.conversations()) {
    let before: string | null = null;
    for (;;) {
      const page = await store.page(conversation.id, before, PAGE);
      for (const message of page) {
        const attachment = message.attachment;
        if (!attachment || seen.has(attachment.id)) continue;
        seen.add(attachment.id);
        bytes += attachment.size;
      }
      if (page.length < PAGE) break;
      before = messageSortKey(page[0]!);
    }
  }
  return { count: seen.size, bytes };
}

/**
 * Every conversation, then all of its messages, oldest first, a page at a
 * time. With `options.attachment`, each message's attachment follows it, in
 * pieces (up-media MD-7); an attachment two messages share is written once.
 */
export async function* historyRecords(store: MessageStore, options: HistoryOptions = {}): AsyncGenerator<BackupRecord> {
  const written = new Set<string>();
  const progress = { written: 0, missing: 0, bytes: 0 };
  for (const conversation of store.conversations()) {
    yield { t: "conversation", v: portableConversation(conversation) as unknown as Record<string, unknown> };
  }
  for (const conversation of store.conversations()) {
    // Newest page first from the store; written oldest first.
    const pages: StoredMessage[][] = [];
    let before: string | null = null;
    for (;;) {
      const page = await store.page(conversation.id, before, PAGE);
      if (page.length === 0) break;
      pages.unshift(page);
      before = messageSortKey(page[0]!);
      if (page.length < PAGE) break;
    }
    for (const page of pages) {
      for (const message of page) {
        yield { t: "message", v: message as unknown as Record<string, unknown> };
        const attachment = message.attachment;
        if (!options.attachment || !attachment || written.has(attachment.id)) continue;
        written.add(attachment.id);
        let ciphertext: Uint8Array | null = null;
        try {
          ciphertext = await options.attachment(attachment);
        } catch {
          ciphertext = null;
        }
        if (ciphertext && ciphertext.byteLength > 0 && ciphertext.byteLength <= MAX_ATTACHMENT_BYTES) {
          yield* attachmentParts(attachment.id, ciphertext);
          progress.written++;
          progress.bytes += ciphertext.byteLength;
        } else {
          progress.missing++;
        }
        options.onAttachment?.({ ...progress });
      }
    }
  }
}

export interface RestoreOutcome {
  conversationsAdded: number;
  messagesAdded: number;
  /** Already here: a restore adds what's missing and never replaces or deletes. */
  skipped: number;
}

const BATCH = 200;

/**
 * Puts a backup's history into this device's store (up-backup BK-3): what is
 * missing is added; nothing here is replaced or deleted. A conversation comes
 * back without devices, so the next send asks the server who to encrypt to.
 */
export async function restoreHistory(store: MessageStore, records: BackupRecord[]): Promise<RestoreOutcome> {
  const outcome: RestoreOutcome = { conversationsAdded: 0, messagesAdded: 0, skipped: 0 };
  const conversations: ConversationRecord[] = [];
  for (const record of records) {
    if (record.t !== "conversation") continue;
    const conversation = record.v as unknown as ConversationRecord;
    if (typeof conversation.id !== "string" || store.conversation(conversation.id)) {
      outcome.skipped++;
      continue;
    }
    conversations.push({ ...portableConversation(conversation), unread: 0 });
  }
  if (conversations.length > 0) await store.commit({ conversations });
  outcome.conversationsAdded = conversations.length;

  let batch: StoredMessage[] = [];
  const flush = async () => {
    if (batch.length === 0) return;
    await store.commit({ messages: batch });
    outcome.messagesAdded += batch.length;
    batch = [];
  };
  for (const record of records) {
    if (record.t !== "message") continue;
    const message = record.v as unknown as StoredMessage;
    if (typeof message.id !== "string" || typeof message.conversationId !== "string" || !store.conversation(message.conversationId)) {
      outcome.skipped++;
      continue;
    }
    if (await store.hasMessage(message.id)) {
      outcome.skipped++;
      continue;
    }
    batch.push(message);
    if (batch.length >= BATCH) await flush();
  }
  await flush();
  return outcome;
}
