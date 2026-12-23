/**
 * Where the new messages start (up-flow FL-5).
 *
 * A chat's record counts its unread messages; the thread turns that count
 * into a place: the first of them, where an "Unread messages" divider goes
 * and where the chat opens. While the thread is scrolled up, the same count
 * (what has not been on screen yet, plus what arrived since) sits on the
 * button that returns to the latest.
 */
import { callCountsAsUnread } from "../calls/notice";
import { messageSortKey, type StoredMessage } from "../message-store";

/**
 * What the record counted as unread when it arrived: someone else's message,
 * readable or not, and a call the member did not take (up-calls CL-2 counts
 * a missed incoming call, and no other call notice).
 */
export function countsAsUnread(message: Pick<StoredMessage, "mine" | "kind" | "call">): boolean {
  if (message.mine) return false;
  if (message.kind === "call") return Boolean(message.call && callCountsAsUnread(message.call));
  return message.kind === "text" || message.kind === "undecryptable";
}

/**
 * The first of the newest `unread` unread messages in `messages` (oldest
 * first). `complete` is false when fewer than `unread` are loaded: the first
 * unread message is further back, and `id` is then the oldest one loaded.
 */
export function firstUnread(messages: readonly StoredMessage[], unread: number): { id: string | null; complete: boolean } {
  if (unread <= 0) return { id: null, complete: true };
  let left = unread;
  let id: string | null = null;
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!;
    if (!countsAsUnread(message)) continue;
    id = message.id;
    left -= 1;
    if (left === 0) return { id, complete: true };
  }
  return { id, complete: false };
}

/** How far back the thread looks for the first unread message before settling for the oldest one loaded. */
export const UNREAD_LOOKBACK = 600;

/** The sort key just before a message: everything up to here has been read. */
export function keyBefore(messages: readonly StoredMessage[], id: string): string | null {
  const index = messages.findIndex((message) => message.id === id);
  if (index <= 0) return null;
  return messageSortKey(messages[index - 1]!);
}

/** Other people's messages in the window that sort after `seenThrough` (null: none has been seen). */
export function unreadAfter(messages: readonly StoredMessage[], seenThrough: string | null): number {
  let count = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!;
    if (seenThrough !== null && messageSortKey(message) <= seenThrough) break;
    if (countsAsUnread(message)) count += 1;
  }
  return count;
}

/** Which of the messages just shown are owed a read receipt, given those already asked for. */
export function receiptsOwed(shown: readonly StoredMessage[], asked: ReadonlySet<string>): string[] {
  return shown.filter((message) => !message.mine && message.kind === "text" && !message.readReceiptSent && !asked.has(message.id)).map((message) => message.id);
}

/** How far from the end (px) the thread has to be for the way back to be offered. */
export const AWAY_FROM_END_PX = 320;
