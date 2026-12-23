/**
 * Bot chats in their place in the chat list (up-bots BT-10): narrowed by the
 * same chips and search as the encrypted chats, and ordered with them: pinned
 * first, then by the last message. A bot chat's list state (unread, pinned,
 * muted, archived) comes from Up's server with the chat, because that is
 * where a bot chat lives; an encrypted chat's is in this device's store.
 */

import type { BotChatSummary } from "@saas/contracts/bots";
import { chatAction, type ChatActionId } from "./flow/chat-actions";
import type { ConversationRecord } from "./message-store";
import type { ChatFilter } from "./people";

/** Whether a bot chat is muted now: `"forever"`, or until a time that has not passed. */
export function botChatMuted(chat: Pick<BotChatSummary, "mutedUntil">, now: number = Date.now()): boolean {
  const until = chat.mutedUntil;
  if (!until) return false;
  if (until === "forever") return true;
  const at = Date.parse(until);
  return !Number.isNaN(at) && at > now;
}

export function botChatUnread(chat: Pick<BotChatSummary, "unread">): number {
  return Math.max(0, chat.unread ?? 0);
}

/**
 * The bot chats the list shows: all of them under "All", those with unread
 * messages under "Unread", none under "Groups"; archived ones only in
 * Archived, unless a search is on (a search looks everywhere, as it does for
 * encrypted chats).
 */
export function visibleBotChats(
  chats: readonly BotChatSummary[],
  options: { filter: ChatFilter; query: string; showArchived: boolean },
): BotChatSummary[] {
  const needle = options.query.trim().replace(/^@/, "").toLowerCase();
  return chats
    .filter((chat) => (needle ? true : options.showArchived ? Boolean(chat.archived) : !chat.archived))
    .filter((chat) => (options.filter === "unread" ? botChatUnread(chat) > 0 : options.filter === "all"))
    .filter((chat) => !needle || chat.bot.username.toLowerCase().includes(needle) || chat.bot.displayName.toLowerCase().includes(needle));
}

export type ChatListEntry = { kind: "chat"; conversation: ConversationRecord } | { kind: "bot"; chat: BotChatSummary };

function pinned(entry: ChatListEntry): boolean {
  return entry.kind === "chat" ? Boolean(entry.conversation.pinnedAt) : Boolean(entry.chat.pinnedAt);
}

/** Epoch ms of the entry's last activity; NaN-safe (an unreadable time sorts last). */
function activity(entry: ChatListEntry): number {
  const at = Date.parse(entry.kind === "chat" ? entry.conversation.lastActivityAt : entry.chat.lastMessageAt);
  return Number.isNaN(at) ? 0 : at;
}

function id(entry: ChatListEntry): string {
  return entry.kind === "chat" ? entry.conversation.id : entry.chat.bot.id;
}

/**
 * One list from the encrypted chats (already narrowed and ordered) and the
 * bot chats: pinned first, then the latest activity, whichever kind it is.
 * Encrypted chats keep their own order among themselves.
 */
export function mergeChatRows(conversations: readonly ConversationRecord[], bots: readonly BotChatSummary[]): ChatListEntry[] {
  const entries: Array<ChatListEntry & { order: number }> = [
    ...conversations.map((conversation, order) => ({ kind: "chat" as const, conversation, order })),
    ...bots.map((chat, order) => ({ kind: "bot" as const, chat, order: conversations.length + order })),
  ];
  return entries.sort((a, b) => {
    const pin = Number(pinned(b)) - Number(pinned(a));
    if (pin !== 0) return pin;
    // Two encrypted chats: the order they came in (the messenger's own).
    if (a.kind === "chat" && b.kind === "chat") return a.order - b.order;
    const time = activity(b) - activity(a);
    if (time !== 0) return time;
    return id(a) < id(b) ? -1 : 1;
  });
}

/**
 * A bot chat as the chat-row actions of up-flow FL-1 read one: the same
 * fields an encrypted chat keeps for pin, mute, archive and unread, so bot
 * rows use the same menu, swipe and words. Only for those components: a bot
 * chat is not in the message store.
 */
export function botChatAsRecord(chat: BotChatSummary): ConversationRecord {
  return {
    id: chat.bot.id,
    kind: "direct",
    peerUserId: null,
    lastActivityAt: chat.lastMessageAt,
    last: null,
    unread: botChatUnread(chat),
    pinnedAt: chat.pinnedAt ?? null,
    mutedUntil: chat.mutedUntil ?? null,
    archived: Boolean(chat.archived),
  } as unknown as ConversationRecord;
}

/** What `PATCH /v1/bots/chats/{botId}` takes. */
export interface BotChatPatch {
  pinned?: boolean;
  mutedUntil?: string | null;
  archived?: boolean;
  read?: boolean;
}

/**
 * What one of the chat-row actions means for a bot chat, as it would be
 * taken now. "delete" clears the chat (ask first), so it has no patch.
 */
export function botChatPatchFor(chat: BotChatSummary, id: ChatActionId, now: number = Date.now()): BotChatPatch | "clear" {
  const { active } = chatAction(botChatAsRecord(chat), id, now);
  switch (id) {
    case "pin":
      return { pinned: !active };
    case "mute":
      return { mutedUntil: active ? null : "forever" };
    case "archive":
      return { archived: !active };
    case "unread":
      return { read: active };
    case "delete":
      return "clear";
  }
}

/** The chat as it will be once the server has taken `patch`, to show at once. */
export function applyBotChatPatch(chat: BotChatSummary, patch: BotChatPatch, now: Date = new Date()): BotChatSummary {
  return {
    ...chat,
    ...(patch.pinned !== undefined ? { pinnedAt: patch.pinned ? now.toISOString() : null } : {}),
    ...(patch.mutedUntil !== undefined ? { mutedUntil: patch.mutedUntil } : {}),
    ...(patch.archived !== undefined ? { archived: patch.archived } : {}),
    ...(patch.read === true ? { unread: 0 } : {}),
    ...(patch.read === false ? { unread: Math.max(botChatUnread(chat), 1) } : {}),
  };
}
