/**
 * Searching the messages on this device (up-flow FL-4).
 *
 * Messages are sealed one record each, so a search has to open them. This
 * scan does that a batch at a time, newest first across the chats it is
 * given, and lets the page breathe between batches; it stops as soon as it
 * has enough hits, and it stops at once when it is aborted (a new keystroke).
 * It makes no request: everything it reads is in the message store.
 *
 * The chats are merged newest first by reading a page of each and always
 * taking the newest message any of them still holds, so the first `limit`
 * hits are the newest `limit` there are, without reading the whole history.
 */
import { messageSortKey, type StoredMessage } from "../message-store";

/** Where a scan stopped: for each chat, the sort key of the last message it looked at. */
export interface ScanCursor {
  before: Record<string, string>;
}

export interface ScanOptions {
  conversationIds: readonly string[];
  query: string;
  /** Stop after this many hits. */
  limit: number;
  /** Continue a scan that stopped at its limit. */
  cursor?: ScanCursor | null;
  signal?: AbortSignal;
  /** Messages looked at between two pauses. */
  batch?: number;
  /** Expired disappearing messages are not found. ISO 8601; now by default. */
  nowIso?: string;
  /** Gives the page a turn between batches. A macrotask by default. */
  pause?: () => Promise<void>;
}

export interface ScanOutcome {
  /** Newest first. */
  hits: StoredMessage[];
  /** Where to continue for more, or null when every message has been looked at. */
  cursor: ScanCursor | null;
  /** How many messages this call opened and looked at. */
  scanned: number;
}

/** The part of the message store a scan reads. */
export interface ScanSource {
  page(conversationId: string, before: string | null, limit: number): Promise<StoredMessage[]>;
}

export class SearchAborted extends Error {
  constructor() {
    super("The search was replaced by a newer one.");
    this.name = "SearchAborted";
  }
}

export const SCAN_BATCH = 200;

/** What a query is compared as: trimmed, in lower case. Empty: nothing to search for. */
export function searchNeedle(query: string): string {
  return query.trim().toLowerCase();
}

/** Whether a message is a hit: a text message (or a caption) containing the needle, not yet expired. */
export function matchesNeedle(message: StoredMessage, needle: string, nowIso: string): boolean {
  if (message.kind !== "text" || !message.body) return false;
  if (message.expiresAt && message.expiresAt <= nowIso) return false;
  return message.body.toLowerCase().includes(needle);
}

const macrotask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

interface Lane {
  id: string;
  /** Read and not yet looked at, newest first. */
  buffer: StoredMessage[];
  /** The sort key the next page is read before; null: from the newest. */
  before: string | null;
  /** Nothing older is left to read. */
  drained: boolean;
  /** The sort key of the last message looked at. */
  consumed: string | null;
}

export async function scanMessages(source: ScanSource, options: ScanOptions): Promise<ScanOutcome> {
  const needle = searchNeedle(options.query);
  const hits: StoredMessage[] = [];
  if (!needle || options.limit <= 0 || options.conversationIds.length === 0) return { hits, cursor: null, scanned: 0 };
  const batch = Math.max(1, options.batch ?? SCAN_BATCH);
  const nowIso = options.nowIso ?? new Date().toISOString();
  const pause = options.pause ?? macrotask;
  const check = () => {
    if (options.signal?.aborted) throw new SearchAborted();
  };
  // With many chats a full batch of each would be a slow start: read less of each at a time.
  const pageSize = options.conversationIds.length > 8 ? Math.max(20, Math.ceil(batch / 4)) : batch;

  const lanes: Lane[] = [...new Set(options.conversationIds)].map((id) => {
    const from = options.cursor?.before[id] ?? null;
    return { id, buffer: [], before: from, drained: false, consumed: from };
  });
  const fill = async (lane: Lane) => {
    if (lane.drained || lane.buffer.length > 0) return;
    const page = await source.page(lane.id, lane.before, pageSize);
    check();
    if (page.length < pageSize) lane.drained = true;
    if (page.length === 0) return;
    // The store answers oldest first.
    lane.buffer = page.slice().reverse();
    lane.before = messageSortKey(page[0]!);
  };

  let scanned = 0;
  check();
  for (;;) {
    let newest: Lane | null = null;
    let newestKey = "";
    for (const lane of lanes) {
      if (lane.buffer.length === 0 && !lane.drained) await fill(lane);
      const head = lane.buffer[0];
      if (!head) continue;
      const key = messageSortKey(head);
      if (!newest || key > newestKey) {
        newest = lane;
        newestKey = key;
      }
    }
    if (!newest) return { hits, cursor: null, scanned };

    const message = newest.buffer.shift()!;
    newest.consumed = newestKey;
    scanned += 1;
    if (matchesNeedle(message, needle, nowIso)) {
      hits.push(message);
      if (hits.length >= options.limit) {
        const before: Record<string, string> = {};
        let more = false;
        for (const lane of lanes) {
          if (lane.consumed) before[lane.id] = lane.consumed;
          if (!lane.drained || lane.buffer.length > 0) more = true;
        }
        return { hits, cursor: more ? { before } : null, scanned };
      }
    }
    if (scanned % batch === 0) {
      await pause();
      check();
    }
  }
}
