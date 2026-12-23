/**
 * The part of a chat's history that is on screen (up-flow FL-4): a run of
 * consecutive messages, usually ending at the newest, extended a page at a
 * time in either direction, and movable to any message.
 *
 * `hasNewer` false means the window reaches the newest message: it is
 * "live", and a message that arrives joins it. A window that was moved back
 * to an old message is not live until it has been extended forward to the
 * end (or sent back to the latest).
 *
 * A change to a message outside the window is ignored, whatever it is: the
 * window is always one unbroken run, so loading older or newer pages from
 * its ends never skips anything.
 */
import { messageSortKey, type StoredMessage } from "../message-store";

export interface ThreadWindow {
  /** Oldest first, consecutive in the chat's history. */
  messages: StoredMessage[];
  hasOlder: boolean;
  hasNewer: boolean;
}

/** The part of the message store the window reads. */
export interface WindowSource {
  page(conversationId: string, before: string | null, limit: number): Promise<StoredMessage[]>;
  pageAfter(conversationId: string, after: string, limit: number): Promise<StoredMessage[]>;
  message(id: string): Promise<StoredMessage | null>;
}

export const WINDOW_PAGE = 60;
/** Going to a message this close to the window loads what lies between; further away, the window moves to it. */
export const BETWEEN_LIMIT = 600;

export const EMPTY_WINDOW: ThreadWindow = { messages: [], hasOlder: false, hasNewer: false };

const byKey = (a: StoredMessage, b: StoredMessage) => (messageSortKey(a) < messageSortKey(b) ? -1 : 1);

function sorted(messages: Iterable<StoredMessage>): StoredMessage[] {
  const unique = new Map<string, StoredMessage>();
  for (const message of messages) unique.set(message.id, message);
  return [...unique.values()].sort(byKey);
}

/** A sort key that takes in `key` itself when used as an exclusive upper bound. */
function justAfter(key: string): string {
  return `${key}\u0000`;
}

export async function latestWindow(source: WindowSource, conversationId: string, size = WINDOW_PAGE): Promise<ThreadWindow> {
  const page = await source.page(conversationId, null, size);
  return { messages: sorted(page), hasOlder: page.length === size, hasNewer: false };
}

export async function olderWindow(source: WindowSource, conversationId: string, window: ThreadWindow, size = WINDOW_PAGE): Promise<ThreadWindow> {
  const first = window.messages[0];
  if (!first || !window.hasOlder) return window;
  const page = await source.page(conversationId, messageSortKey(first), size);
  return { ...window, messages: sorted([...page, ...window.messages]), hasOlder: page.length === size };
}

export async function newerWindow(source: WindowSource, conversationId: string, window: ThreadWindow, size = WINDOW_PAGE): Promise<ThreadWindow> {
  const last = window.messages[window.messages.length - 1];
  if (!last || !window.hasNewer) return window;
  const page = await source.pageAfter(conversationId, messageSortKey(last), size);
  return { ...window, messages: sorted([...window.messages, ...page]), hasNewer: page.length === size };
}

/**
 * The window that shows `messageId`. Already in it: the same window. A
 * little way off: extended until it is reached, so what lies between is
 * loaded too. Far off: a window around it. `found` is false when the message
 * is not on this device (deleted, expired, or never received).
 */
export async function windowAround(
  source: WindowSource,
  conversationId: string,
  window: ThreadWindow,
  messageId: string,
  options: { page?: number; between?: number } = {},
): Promise<{ window: ThreadWindow; found: boolean }> {
  if (window.messages.some((message) => message.id === messageId)) return { window, found: true };
  const target = await source.message(messageId);
  if (!target || target.conversationId !== conversationId) return { window, found: false };
  const size = options.page ?? WINDOW_PAGE;
  const between = options.between ?? BETWEEN_LIMIT;
  const key = messageSortKey(target);
  const first = window.messages[0];
  const last = window.messages[window.messages.length - 1];

  // Older than the window: load backwards to it, if it is not too far.
  if (first && key < messageSortKey(first)) {
    let next = window;
    for (let loaded = 0; next.hasOlder && loaded < between; loaded += size) {
      next = await olderWindow(source, conversationId, next, size);
      if (next.messages.some((message) => message.id === messageId)) return { window: next, found: true };
    }
  }
  // Newer than a window that was moved back: forwards, the same way.
  if (last && key > messageSortKey(last)) {
    let next = window;
    for (let loaded = 0; next.hasNewer && loaded < between; loaded += size) {
      next = await newerWindow(source, conversationId, next, size);
      if (next.messages.some((message) => message.id === messageId)) return { window: next, found: true };
    }
  }

  const half = Math.max(1, Math.floor(size / 2));
  const [upTo, after] = await Promise.all([
    source.page(conversationId, justAfter(key), half),
    source.pageAfter(conversationId, key, half),
  ]);
  const messages = sorted([...upTo, ...after]);
  if (!messages.some((message) => message.id === messageId)) return { window, found: false };
  return { window: { messages, hasOlder: upTo.length === half, hasNewer: after.length === half }, found: true };
}

/**
 * The window after messages were added or changed. Returns how many of them
 * are new messages past the end of a window that is not live (they are not
 * shown; the thread says how many wait below).
 */
export function mergeIncoming(window: ThreadWindow, incoming: readonly StoredMessage[]): { window: ThreadWindow; below: number } {
  if (incoming.length === 0) return { window, below: 0 };
  const held = new Set(window.messages.map((message) => message.id));
  const first = window.messages[0];
  const last = window.messages[window.messages.length - 1];
  const firstKey = first ? messageSortKey(first) : null;
  const lastKey = last ? messageSortKey(last) : null;
  const take: StoredMessage[] = [];
  let below = 0;
  for (const message of incoming) {
    const key = messageSortKey(message);
    if (held.has(message.id)) take.push(message);
    else if (lastKey === null || key > lastKey) {
      // Past the end: shown if the window is live, counted otherwise.
      if (!window.hasNewer) take.push(message);
      else below += 1;
    } else if (firstKey !== null && key < firstKey) {
      // Before the start: part of the window only when the window starts at the very beginning.
      if (!window.hasOlder) take.push(message);
    } else take.push(message);
  }
  if (take.length === 0) return { window, below };
  return { window: { ...window, messages: sorted([...window.messages, ...take]) }, below };
}

export function withoutIds(window: ThreadWindow, ids: readonly string[]): ThreadWindow {
  const gone = new Set(ids);
  const messages = window.messages.filter((message) => !gone.has(message.id));
  return messages.length === window.messages.length ? window : { ...window, messages };
}
