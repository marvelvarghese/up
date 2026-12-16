/**
 * What goes into a backup, and back out of one (up-backup BK-2, BK-3):
 * conversations and their messages, as this device's message store keeps
 * them, without anything that belongs to this device only.
 */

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
  return { ...rest, devices: null };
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
