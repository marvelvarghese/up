/**
 * How a thread and the chat list are laid out, as pure functions: date chips
 * between days, runs of bubbles (a tail on the first of a run), the times
 * shown, and which conversations the list shows in what order.
 * Dependency-free; the clock and the locale are arguments.
 */

import { locale as deviceLocale, t } from "../i18n";
import { isChatHidden, isChatUnread } from "./flow/chat-sync";
import { hasDraft } from "./flow/drafts";
import type { ChatFilter } from "./people";
import type { ConversationRecord, StoredMessage } from "./message-store";

export type ThreadItem =
  | { type: "date"; key: string; label: string }
  | { type: "message"; key: string; message: StoredMessage; firstOfRun: boolean; lastOfRun: boolean };

function dayKey(date: Date): string {
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

/** "Today", "Yesterday", a weekday within the week, then the date. */
export function dateChipLabel(iso: string, now: Date, locale: string = deviceLocale()): string {
  const date = new Date(iso);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const day = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const days = Math.round((today.getTime() - day.getTime()) / 86_400_000);
  if (days === 0) return t("threadLayout.today");
  if (days === 1) return t("threadLayout.yesterday");
  if (days > 1 && days < 7) return date.toLocaleDateString(locale, { weekday: "long" });
  return date.toLocaleDateString(locale, {
    day: "numeric",
    month: "long",
    ...(date.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}),
  });
}

/** The time inside a bubble: "14:05" or "2:05 PM", by the locale. */
export function bubbleTime(iso: string, locale: string = deviceLocale()): string {
  return new Date(iso).toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });
}

/** The time on the right of a chat row: the time today, "Yesterday", a weekday, then a short date. */
export function listTime(iso: string, now: Date, locale: string = deviceLocale()): string {
  const label = dateChipLabel(iso, now, locale);
  if (label === t("threadLayout.today")) return bubbleTime(iso, locale);
  if (label === t("threadLayout.yesterday")) return label;
  const date = new Date(iso);
  const days = (now.getTime() - date.getTime()) / 86_400_000;
  if (days < 7) return label;
  return date.toLocaleDateString(locale, { day: "numeric", month: "numeric", year: "2-digit" });
}

/** Messages within this long of each other from the same sender form one run. */
const RUN_GAP_MS = 5 * 60 * 1000;

function sameRun(a: StoredMessage, b: StoredMessage): boolean {
  if (a.kind === "identity_changed" || b.kind === "identity_changed") return false;
  if (a.kind === "device_added" || b.kind === "device_added") return false;
  if (a.kind === "group_event" || b.kind === "group_event") return false;
  if (a.kind === "disappearing_event" || b.kind === "disappearing_event") return false;
  if (a.kind === "call" || b.kind === "call") return false;
  if (a.mine !== b.mine || a.senderUserId !== b.senderUserId) return false;
  return Math.abs(Date.parse(b.sortAt) - Date.parse(a.sortAt)) <= RUN_GAP_MS;
}

/** The thread's items in order: a date chip before each new day, then the bubbles. */
export function layoutThread(messages: readonly StoredMessage[], now: Date, locale: string = deviceLocale()): ThreadItem[] {
  const items: ThreadItem[] = [];
  let lastDay = "";
  messages.forEach((message, i) => {
    const day = dayKey(new Date(message.sortAt));
    const newDay = day !== lastDay;
    if (newDay) {
      items.push({ type: "date", key: `date-${day}`, label: dateChipLabel(message.sortAt, now, locale) });
      lastDay = day;
    }
    const previous = messages[i - 1];
    const next = messages[i + 1];
    const nextSameDay = next && dayKey(new Date(next.sortAt)) === day;
    items.push({
      type: "message",
      key: message.id,
      message,
      firstOfRun: newDay || !previous || !sameRun(previous, message),
      lastOfRun: !next || !nextSameDay || !sameRun(message, next),
    });
  });
  return items;
}

/**
 * The rows of the chat list: conversations that have something in them (or
 * the one open), latest activity first, narrowed by the chip and the search.
 * `nameOf` names a direct conversation by its other member.
 */
export function visibleConversations(
  conversations: readonly ConversationRecord[],
  options: {
    filter: ChatFilter;
    query: string;
    activeId: string | null;
    nameOf: (conversation: ConversationRecord) => string;
    showArchived?: boolean;
  },
): ConversationRecord[] {
  const needle = options.query.trim().toLowerCase();
  const showArchived = options.showArchived ?? false;
  return conversations
    // A chat with a draft is listed even while it is empty (up-flow FL-3).
    .filter((conversation) => conversation.last !== null || conversation.kind === "group" || conversation.id === options.activeId || hasDraft(conversation))
    // A deleted chat (up-flow FL-1) is gone from the list until something new arrives in it.
    .filter((conversation) => !isChatHidden(conversation) || conversation.id === options.activeId || hasDraft(conversation))
    .filter((conversation) => {
      if (needle) return true;
      return showArchived ? Boolean(conversation.archived) : !conversation.archived;
    })
    .filter((conversation) => {
      if (options.filter === "unread") return isChatUnread(conversation);
      if (options.filter === "groups") return conversation.kind === "group";
      return true;
    })
    .filter((conversation) => !needle || options.nameOf(conversation).toLowerCase().includes(needle))
    .sort((a, b) => {
      const aPinned = a.pinnedAt ? 1 : 0;
      const bPinned = b.pinnedAt ? 1 : 0;
      if (aPinned !== bPinned) return bPinned - aPinned;
      return a.lastActivityAt < b.lastActivityAt ? 1 : a.lastActivityAt > b.lastActivityAt ? -1 : a.id < b.id ? -1 : 1;
    });
}

/** The pill's text: "1"…"99", then "99+". */
export function unreadLabel(count: number): string {
  return count > 99 ? "99+" : String(count);
}

/** Sixty digits as twelve groups of five, in three rows of four. */
export function safetyNumberRows(display: string): string[][] {
  const digits = display.replace(/\D/g, "");
  const groups: string[] = [];
  for (let i = 0; i < digits.length; i += 5) groups.push(digits.slice(i, i + 5));
  const rows: string[][] = [];
  for (let i = 0; i < groups.length; i += 4) rows.push(groups.slice(i, i + 4));
  return rows;
}
