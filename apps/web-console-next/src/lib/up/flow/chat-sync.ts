/**
 * Notes between one member's own devices about how a chat is kept
 * (up-flow FL-1): pinned, archived, marked unread, or deleted. They travel
 * end-to-end encrypted like a message, but only to the member's OTHER
 * devices (the send is marked `ownDevicesOnly`, so the other people in the
 * chat get nothing and nobody is woken by a push), and a device applies one
 * only when it came from its own member.
 *
 *   { v: 1, kind: "chat-sync", id, conversationId, sentAt, change }
 *
 * A device that does not know the kind, or a `change.type` a newer device
 * sent, acks the envelope and ignores it.
 */

import type { DeviceListEntry } from "@saas/contracts/messaging";
import type { ConversationRecord } from "../message-store";

export type ChatSyncChange =
  | { type: "pinned"; value: boolean }
  | { type: "archived"; value: boolean }
  | { type: "unread"; value: boolean }
  /** up-flow FL-2: muted until an ISO 8601 time or "forever"; null: not muted. */
  | { type: "muted"; until: string | null }
  /** Every message kept up to this time (ISO 8601) is deleted. */
  | { type: "deleted"; through: string };

export interface ChatSyncPayload {
  v: 1;
  kind: "chat-sync";
  id: string;
  conversationId: string;
  sentAt: string;
  change: ChatSyncChange;
}

/** How many prepared tries a note gets before it is dropped: it is a convenience, never worth blocking receipts behind. */
export const CHAT_SYNC_MAX_TRIES = 6;

/** The change inside a decoded `chat-sync` payload, or null when this client does not know it. */
export function decodeChatSyncChange(raw: unknown): ChatSyncChange | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const change = raw as Record<string, unknown>;
  switch (change.type) {
    case "pinned":
    case "archived":
    case "unread":
      return typeof change.value === "boolean" ? { type: change.type, value: change.value } : null;
    case "muted": {
      const until = normalizeMuteUntil(change.until);
      return until === undefined ? null : { type: "muted", until };
    }
    case "deleted":
      return typeof change.through === "string" && !Number.isNaN(Date.parse(change.through))
        ? { type: "deleted", through: new Date(change.through).toISOString() }
        : null;
    default:
      return null;
  }
}

/** A mute's end as it is kept: "forever", an ISO 8601 time, or null for none. `undefined`: not a mute at all. */
export function normalizeMuteUntil(value: unknown): string | null | undefined {
  if (value === null || value === "forever") return value;
  if (typeof value !== "string" || Number.isNaN(Date.parse(value))) return undefined;
  return new Date(value).toISOString();
}

/** A chat counts as unread while it holds unread messages or was marked unread by hand. */
export function isChatUnread(conversation: Pick<ConversationRecord, "unread" | "markedUnread">): boolean {
  return conversation.unread > 0 || Boolean(conversation.markedUnread);
}

/** A deleted chat stays out of the list until something new arrives in it. */
export function isChatHidden(conversation: Pick<ConversationRecord, "deletedAt" | "last">): boolean {
  return Boolean(conversation.deletedAt) && conversation.last === null;
}

/** The record after a pin, archive or unread change, made here or on another of the member's devices. */
export function applyChatChange(
  conversation: ConversationRecord,
  change: Exclude<ChatSyncChange, { type: "deleted" }>,
  at: string,
): ConversationRecord {
  switch (change.type) {
    case "pinned":
      if (Boolean(conversation.pinnedAt) === change.value) return conversation;
      return { ...conversation, pinnedAt: change.value ? at : null };
    case "archived":
      if (Boolean(conversation.archived) === change.value) return conversation;
      return { ...conversation, archived: change.value, ...(change.value ? { pinnedAt: null } : {}) };
    case "muted":
      // Whichever device hears of a mute makes sure the server has it too (`muteSynced`, see flow/mute.ts).
      if ((conversation.mutedUntil ?? null) === change.until) return conversation;
      return { ...conversation, mutedUntil: change.until, muteSynced: false };
    case "unread":
      if (change.value) return conversation.markedUnread ? conversation : { ...conversation, markedUnread: true };
      return conversation.unread === 0 && !conversation.markedUnread ? conversation : { ...conversation, unread: 0, markedUnread: false };
  }
}

/** The record of a chat whose every message was deleted: empty, unpinned, out of the archive, without its draft, and hidden until it is used again. */
export function clearedConversation(conversation: ConversationRecord, at: string): ConversationRecord {
  const { draft: _draft, ...rest } = conversation;
  void _draft;
  return { ...rest, last: null, unread: 0, markedUnread: false, pinnedAt: null, archived: false, deletedAt: at };
}

/**
 * The upper bound for the message index (`<sortAt>|<id>`, exclusive) that
 * takes in every message sorted at or before `through`: ids are hex, and "~"
 * sorts after every hex digit.
 */
export function sortBoundThrough(through: string): string {
  return `${through}|~`;
}

/** The member's own devices in a conversation's list, without the one asking. */
export function ownOtherDevices(devices: readonly DeviceListEntry[] | null, userId: string, deviceId: string): DeviceListEntry[] {
  return (devices ?? []).filter((device) => device.userId === userId && device.deviceId !== deviceId);
}

/**
 * A conversation's device list with the member's own devices replaced by
 * `own` (what the server answered to a note for own devices), and everyone
 * else's left as they were.
 */
export function mergeOwnDevices(existing: readonly DeviceListEntry[] | null, userId: string, own: readonly DeviceListEntry[]): DeviceListEntry[] {
  return [...(existing ?? []).filter((device) => device.userId !== userId), ...own.filter((device) => device.userId === userId)];
}
