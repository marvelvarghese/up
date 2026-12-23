/**
 * What goes into a backup, and back out of one (up-backup BK-2, BK-3):
 * conversations and their messages, as this device's message store keeps
 * them, without anything that belongs to this device only.
 */

import { withoutDraft } from "../flow/drafts";
import type { ConversationRecord, MessageStore, StoredMessage } from "../message-store";
import { messageSortKey } from "../message-store";
import type { BackupRecord } from "./format";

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

/** Every conversation, then all of its messages, oldest first, a page at a time. */
export async function* historyRecords(store: MessageStore): AsyncGenerator<BackupRecord> {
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
      for (const message of page) yield { t: "message", v: message as unknown as Record<string, unknown> };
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
