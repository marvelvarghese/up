/**
 * What can be done to a chat from its row, its sheet and its info screen
 * (up-flow FL-1), in the order they are offered.
 */
import type { ConversationRecord } from "../message-store";
import { isChatUnread } from "./chat-sync";
import { FLOW_STRINGS } from "./strings";

export type ChatActionId = "pin" | "mute" | "archive" | "unread" | "delete";

export interface ChatAction {
  id: ChatActionId;
  /** The action as it would be taken now: "Unpin chat" for a pinned chat. */
  label: string;
  /** The short label under a swipe's icon. */
  shortLabel: string;
  /** The chat is in the state the action would undo (pinned, muted, archived, unread). */
  active: boolean;
  destructive: boolean;
}

export function chatMuted(conversation: Pick<ConversationRecord, "mutedUntil">, now: number = Date.now()): boolean {
  const until = conversation.mutedUntil;
  if (!until) return false;
  if (until === "forever") return true;
  const at = Date.parse(until);
  return !Number.isNaN(at) && at > now;
}

export function chatAction(conversation: ConversationRecord, id: ChatActionId, now: number = Date.now()): ChatAction {
  switch (id) {
    case "pin": {
      const active = Boolean(conversation.pinnedAt);
      return { id, active, destructive: false, label: active ? FLOW_STRINGS.unpin : FLOW_STRINGS.pin, shortLabel: active ? FLOW_STRINGS.swipeUnpin : FLOW_STRINGS.swipePin };
    }
    case "mute": {
      const active = chatMuted(conversation, now);
      return { id, active, destructive: false, label: active ? FLOW_STRINGS.unmute : FLOW_STRINGS.mute, shortLabel: active ? FLOW_STRINGS.swipeUnmute : FLOW_STRINGS.swipeMute };
    }
    case "archive": {
      const active = Boolean(conversation.archived);
      return { id, active, destructive: false, label: active ? FLOW_STRINGS.unarchive : FLOW_STRINGS.archive, shortLabel: active ? FLOW_STRINGS.swipeUnarchive : FLOW_STRINGS.swipeArchive };
    }
    case "unread": {
      const active = isChatUnread(conversation);
      return { id, active, destructive: false, label: active ? FLOW_STRINGS.markRead : FLOW_STRINGS.markUnread, shortLabel: active ? FLOW_STRINGS.markRead : FLOW_STRINGS.markUnread };
    }
    case "delete":
      return { id, active: false, destructive: true, label: FLOW_STRINGS.deleteChat, shortLabel: FLOW_STRINGS.deleteChat };
  }
}

/** The order of a chat's menu, sheet and info screen. */
export const CHAT_ACTION_ORDER: readonly ChatActionId[] = ["pin", "mute", "archive", "unread", "delete"];

export function chatActions(conversation: ConversationRecord, now: number = Date.now()): ChatAction[] {
  return CHAT_ACTION_ORDER.map((id) => chatAction(conversation, id, now));
}

/** The part of the messenger the actions need. */
export interface ChatActionTarget {
  setPinned(conversationId: string, pinned: boolean): Promise<void>;
  setMuted(conversationId: string, muted: boolean): Promise<void>;
  /** FL-2: until an ISO 8601 time or "forever"; null unmutes. */
  setMutedUntil(conversationId: string, until: string | null): Promise<void>;
  setArchived(conversationId: string, archived: boolean): Promise<void>;
  setMarkedUnread(conversationId: string, unread: boolean): Promise<void>;
  deleteChat(conversationId: string): Promise<void>;
}

/**
 * Take an action. "delete" deletes at once: ask first (the screens do). "mute"
 * on a chat that is not muted mutes for good: the screens ask for how long
 * first and call `setMutedUntil` themselves (FL-2).
 */
export function runChatAction(target: ChatActionTarget, conversation: ConversationRecord, id: ChatActionId, now: number = Date.now()): Promise<void> {
  const { active } = chatAction(conversation, id, now);
  switch (id) {
    case "pin":
      return target.setPinned(conversation.id, !active);
    case "mute":
      return target.setMuted(conversation.id, !active);
    case "archive":
      return target.setArchived(conversation.id, !active);
    case "unread":
      return target.setMarkedUnread(conversation.id, !active);
    case "delete":
      return target.deleteChat(conversation.id);
  }
}
