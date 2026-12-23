// up-flow FL-4: the scan behind search (batched, abortable, newest first
// across chats), and the window of a chat's history that can be moved to any
// message without losing what lies between.
import { memoryBackend } from "@web-console-next/lib/up/message-backend";
import { MessageStore, messageSortKey, type StoredMessage } from "@web-console-next/lib/up/message-store";
import { onJump, requestJump, takeJump } from "@web-console-next/lib/up/flow/jump";
import { SCAN_BATCH, SearchAborted, matchesNeedle, scanMessages, searchNeedle } from "@web-console-next/lib/up/flow/search";
import {
  BETWEEN_LIMIT,
  EMPTY_WINDOW,
  WINDOW_PAGE,
  latestWindow,
  mergeIncoming,
  newerWindow,
  olderWindow,
  windowAround,
  withoutIds,
} from "@web-console-next/lib/up/flow/thread-window";

const A = "cnv_000000000000000000000000000000a1";
const B = "cnv_000000000000000000000000000000b2";
const C = "cnv_000000000000000000000000000000c3";
const START = Date.parse("2026-01-01T00:00:00.000Z");

/** Message `n` of a chat: one a minute from the start of the year. */
function message(conversationId: string, n: number, body = `message ${n}`, over: Partial<StoredMessage> = {}): StoredMessage {
  const at = new Date(START + n * 60_000).toISOString();
  return {
    id: `${conversationId.slice(-2)}${String(n).padStart(30, "0")}`,
    conversationId,
    sortAt: at,
    sentAt: at,
    kind: "text",
    senderUserId: "usr_000000000000000000000000000000aa",
    mine: n % 2 === 0,
    body,
    ...over,
  };
}

async function storeWith(messages: StoredMessage[]): Promise<MessageStore> {
  const store = await MessageStore.open(memoryBackend(), "test.search");
  for (let i = 0; i < messages.length; i += 1000) await store.commit({ messages: messages.slice(i, i + 1000) });
  return store;
}

const ids = (messages: StoredMessage[]) => messages.map((m) => m.id);

describe("FL-4 what a search matches", () => {
  it("text and captions, whatever the case; nothing else; nothing that has expired", () => {
    const now = "2026-06-01T00:00:00.000Z";
    expect(searchNeedle("  DiNNer ")).toBe("dinner");
    expect(matchesNeedle(message(A, 1, "Dinner at seven?"), "dinner", now)).toBe(true);
    expect(matchesNeedle(message(A, 1, "Lunch"), "dinner", now)).toBe(false);
    expect(matchesNeedle(message(A, 1, "dinner", { kind: "group_event" }), "dinner", now)).toBe(false);
    expect(matchesNeedle(message(A, 1, "dinner", { expiresAt: "2026-05-01T00:00:00.000Z" }), "dinner", now)).toBe(false);
    expect(matchesNeedle(message(A, 1, "dinner", { expiresAt: "2026-07-01T00:00:00.000Z" }), "dinner", now)).toBe(true);
  });
});

describe("FL-4 the scan", () => {
  it("finds the newest hits first across chats, and continues from where it stopped", async () => {
    // Interleaved in time: a1, b1, a2, b2, … with "apple" in every third message of each.
    const messages: StoredMessage[] = [];
    for (let n = 0; n < 60; n++) {
      messages.push(message(A, 2 * n, n % 3 === 0 ? `apple a${n}` : `pear a${n}`));
      messages.push(message(B, 2 * n + 1, n % 3 === 0 ? `Apple b${n}` : `pear b${n}`));
    }
    const store = await storeWith(messages);
    const first = await scanMessages(store, { conversationIds: [A, B], query: "APPLE", limit: 5 });
    expect(first.hits.map((m) => m.body)).toEqual(["Apple b57", "apple a57", "Apple b54", "apple a54", "Apple b51"]);
    expect(first.cursor).not.toBeNull();
    // It stopped as soon as it had five: nowhere near the whole history.
    expect(first.scanned).toBeLessThan(30);

    const rest = await scanMessages(store, { conversationIds: [A, B], query: "apple", limit: 100, cursor: first.cursor });
    expect(rest.hits[0]!.body).toBe("apple a51");
    expect(rest.hits).toHaveLength(40 - 5);
    expect(rest.cursor).toBeNull();
    // Together: every hit once, newest first.
    const all = [...first.hits, ...rest.hits];
    expect(new Set(ids(all)).size).toBe(40);
    expect(all.map(messageSortKey)).toEqual(all.map(messageSortKey).sort().reverse());
  });

  it("searches only the chats it is given, and an empty query or no chats finds nothing without reading", async () => {
    const store = await storeWith([message(A, 1, "apple here"), message(B, 2, "apple there"), message(C, 3, "apple elsewhere")]);
    const inA = await scanMessages(store, { conversationIds: [A], query: "apple", limit: 10 });
    expect(inA.hits.map((m) => m.conversationId)).toEqual([A]);
    let reads = 0;
    const counting = { page: (...args: Parameters<MessageStore["page"]>) => (reads++, store.page(...args)) };
    expect((await scanMessages(counting, { conversationIds: [A, B], query: "   ", limit: 10 })).hits).toEqual([]);
    expect((await scanMessages(counting, { conversationIds: [], query: "apple", limit: 10 })).hits).toEqual([]);
    expect(reads).toBe(0);
  });

  it("with many chats, still newest first", async () => {
    const chats = Array.from({ length: 12 }, (_, i) => `cnv_${String(i).padStart(32, "0")}`);
    const messages = chats.flatMap((chat, c) => Array.from({ length: 40 }, (_, n) => message(chat, n * 12 + c, n % 10 === 0 ? `needle ${c}-${n}` : "hay")));
    const store = await storeWith(messages);
    const found = await scanMessages(store, { conversationIds: chats, query: "needle", limit: 1000 });
    expect(found.hits).toHaveLength(12 * 4);
    expect(found.hits.map(messageSortKey)).toEqual(found.hits.map(messageSortKey).sort().reverse());
    expect(found.scanned).toBe(12 * 40);
  });

  describe("over 20,000 stored messages", () => {
    let store: MessageStore;
    const TOTAL = 20_000;

    beforeAll(async () => {
      const messages: StoredMessage[] = [];
      for (let n = 0; n < TOTAL; n++) {
        const chat = n % 4 === 0 ? B : A;
        // One rare word, in the oldest message of all; a common one in every fiftieth.
        messages.push(message(chat, n, n === 0 ? "the zebra crossing" : n % 50 === 0 ? `common word ${n}` : `filler ${n}`));
      }
      store = await storeWith(messages);
    }, 120_000);

    it("finds a word that is only in the oldest message, pausing between batches all the way", async () => {
      let pauses = 0;
      const found = await scanMessages(store, {
        conversationIds: [A, B],
        query: "zebra",
        limit: 30,
        pause: async () => {
          pauses += 1;
        },
      });
      expect(found.hits.map((m) => m.body)).toEqual(["the zebra crossing"]);
      expect(found.scanned).toBe(TOTAL);
      expect(found.cursor).toBeNull();
      // The page got a turn after every batch: never more than a batch of work at a stretch.
      expect(pauses).toBe(TOTAL / SCAN_BATCH);
    }, 120_000);

    it("stops early for a common word: thirty hits cost a fraction of the history", async () => {
      const found = await scanMessages(store, { conversationIds: [A, B], query: "common word", limit: 30 });
      expect(found.hits).toHaveLength(30);
      expect(found.hits[0]!.body).toBe(`common word ${TOTAL - 50}`);
      expect(found.scanned).toBeLessThanOrEqual(30 * 50);
      expect(found.cursor).not.toBeNull();
    }, 120_000);

    it("stops at once when it is aborted, wherever it is", async () => {
      const controller = new AbortController();
      let pauses = 0;
      let reads = 0;
      const counting = { page: (...args: Parameters<MessageStore["page"]>) => (reads++, store.page(...args)) };
      const running = scanMessages(counting, {
        conversationIds: [A, B],
        query: "zebra",
        limit: 30,
        signal: controller.signal,
        pause: async () => {
          pauses += 1;
          if (pauses === 3) controller.abort();
        },
      });
      await expect(running).rejects.toBeInstanceOf(SearchAborted);
      // Three batches were looked at and not one more page was read after the abort.
      expect(pauses).toBe(3);
      expect(reads).toBeLessThanOrEqual(8);

      // Aborted before it starts: nothing is read at all.
      const dead = new AbortController();
      dead.abort();
      reads = 0;
      await expect(scanMessages(counting, { conversationIds: [A], query: "zebra", limit: 1, signal: dead.signal })).rejects.toBeInstanceOf(SearchAborted);
      expect(reads).toBe(0);
    }, 120_000);

    it("a search inside one chat reads that chat only", async () => {
      const found = await scanMessages(store, { conversationIds: [B], query: "zebra", limit: 500 });
      expect(found.hits).toHaveLength(1);
      expect(found.scanned).toBe(TOTAL / 4);
    }, 120_000);
  });
});

describe("FL-4 the window on a chat's history", () => {
  const HISTORY = 1000;
  let store: MessageStore;
  const at = (n: number) => message(A, n);

  beforeAll(async () => {
    store = await storeWith(Array.from({ length: HISTORY }, (_, n) => at(n)));
  });

  it("opens on the newest page, live, and reads older pages without a gap", async () => {
    const latest = await latestWindow(store, A);
    expect(latest.messages).toHaveLength(WINDOW_PAGE);
    expect(latest.messages.at(-1)!.id).toBe(at(HISTORY - 1).id);
    expect(latest).toMatchObject({ hasOlder: true, hasNewer: false });
    const older = await olderWindow(store, A, latest);
    expect(ids(older.messages)).toEqual(Array.from({ length: 2 * WINDOW_PAGE }, (_, i) => at(HISTORY - 2 * WINDOW_PAGE + i).id));
    expect(await latestWindow(store, C)).toEqual(EMPTY_WINDOW);
  });

  it("goes to a message a little way back by loading what lies between", async () => {
    const latest = await latestWindow(store, A);
    const target = at(HISTORY - 200);
    const { window, found } = await windowAround(store, A, latest, target.id);
    expect(found).toBe(true);
    // One unbroken run from at or before the target to the newest: nothing in between is missing.
    expect(window.hasNewer).toBe(false);
    const first = Number(window.messages[0]!.body!.split(" ")[1]);
    expect(first).toBeLessThanOrEqual(HISTORY - 200);
    expect(ids(window.messages)).toEqual(Array.from({ length: HISTORY - first }, (_, i) => at(first + i).id));
    // Already in the window: the same window back.
    expect((await windowAround(store, A, window, target.id)).window).toBe(window);
  });

  it("moves to a message far back instead of loading thousands, then reads on in both directions to rejoin the end", async () => {
    const latest = await latestWindow(store, A);
    const target = at(40);
    expect(HISTORY - 40).toBeGreaterThan(BETWEEN_LIMIT);
    const { window, found } = await windowAround(store, A, latest, target.id);
    expect(found).toBe(true);
    expect(window.messages.length).toBeLessThanOrEqual(WINDOW_PAGE);
    expect(ids(window.messages)).toContain(target.id);
    expect(window).toMatchObject({ hasOlder: true, hasNewer: true });
    // Consecutive around the target.
    const numbers = window.messages.map((m) => Number(m.body!.split(" ")[1]));
    expect(numbers).toEqual(Array.from({ length: numbers.length }, (_, i) => numbers[0]! + i));

    let forward = window;
    let pages = 0;
    while (forward.hasNewer) {
      forward = await newerWindow(store, A, forward);
      pages += 1;
    }
    expect(forward.messages.at(-1)!.id).toBe(at(HISTORY - 1).id);
    expect(forward.messages).toHaveLength(HISTORY - numbers[0]!);
    expect(pages).toBe(Math.ceil((HISTORY - 1 - numbers.at(-1)!) / WINDOW_PAGE) + ((HISTORY - 1 - numbers.at(-1)!) % WINDOW_PAGE === 0 ? 1 : 0));

    let back = window;
    while (back.hasOlder) back = await olderWindow(store, A, back);
    expect(back.messages[0]!.id).toBe(at(0).id);
  });

  it("says so when the message is not on this device, or belongs to another chat, and leaves the window alone", async () => {
    const latest = await latestWindow(store, A);
    expect(await windowAround(store, A, latest, "f".repeat(32))).toEqual({ window: latest, found: false });
    const other = await MessageStore.open(memoryBackend(), "test.other");
    await other.commit({ messages: [message(B, 1)] });
    expect((await windowAround(other, A, EMPTY_WINDOW, message(B, 1).id)).found).toBe(false);
  });

  it("the very first and the very last message can be reached", async () => {
    const latest = await latestWindow(store, A);
    const toFirst = await windowAround(store, A, latest, at(0).id);
    expect(toFirst.window).toMatchObject({ hasOlder: false, hasNewer: true });
    expect(toFirst.window.messages[0]!.id).toBe(at(0).id);
    const toLast = await windowAround(store, A, toFirst.window, at(HISTORY - 1).id);
    expect(toLast.window.hasNewer).toBe(false);
    expect(toLast.window.messages.at(-1)!.id).toBe(at(HISTORY - 1).id);
  });

  it("a live window takes a new message; one that was moved back counts it instead", async () => {
    const latest = await latestWindow(store, A);
    const arrived = at(HISTORY);
    const live = mergeIncoming(latest, [arrived]);
    expect(live.below).toBe(0);
    expect(live.window.messages.at(-1)!.id).toBe(arrived.id);

    const moved = (await windowAround(store, A, latest, at(40).id)).window;
    const away = mergeIncoming(moved, [arrived]);
    expect(away.below).toBe(1);
    expect(away.window).toBe(moved);
  });

  it("a change to a message older than the window does not join it, so loading older never skips what lies between", async () => {
    const latest = await latestWindow(store, A);
    // Message 5 is edited, or gets a reaction, while only the newest page is loaded.
    const changed = { ...at(5), body: "message 5 (edited)" };
    const merged = mergeIncoming(latest, [changed]);
    expect(merged.window).toBe(latest);
    const older = await olderWindow(store, A, merged.window);
    expect(older.messages[0]!.id).toBe(at(HISTORY - 2 * WINDOW_PAGE).id);
    expect(older.messages).toHaveLength(2 * WINDOW_PAGE);
    // A change to a message that is in the window replaces it there.
    const inside = { ...latest.messages[3]!, body: "changed" };
    const replaced = mergeIncoming(latest, [inside]).window;
    expect(replaced.messages[3]!.body).toBe("changed");
    expect(replaced.messages).toHaveLength(latest.messages.length);
  });

  it("a short chat is all in the window: a late message that sorts first still joins it", async () => {
    const short = await MessageStore.open(memoryBackend(), "test.short");
    await short.commit({ messages: [message(B, 5), message(B, 6)] });
    const window = await latestWindow(short, B);
    expect(window).toMatchObject({ hasOlder: false, hasNewer: false });
    const merged = mergeIncoming(window, [message(B, 1)]).window;
    expect(ids(merged.messages)).toEqual(ids([message(B, 1), message(B, 5), message(B, 6)]));
    expect(ids(withoutIds(merged, [message(B, 5).id]).messages)).toEqual(ids([message(B, 1), message(B, 6)]));
    expect(withoutIds(merged, ["nothing"])).toBe(merged);
  });
});

describe("FL-4 asking a chat to open at a message", () => {
  it("waits for the chat's thread, is taken once, and is heard by a thread already on screen", () => {
    requestJump(A, "m1");
    expect(takeJump(B)).toBeNull();
    expect(takeJump(A)).toBe("m1");
    expect(takeJump(A)).toBeNull();

    const heard: string[] = [];
    const off = onJump((request) => heard.push(`${request.conversationId}:${request.messageId}`));
    requestJump(B, "m2");
    off();
    requestJump(B, "m3");
    expect(heard).toEqual([`${B}:m2`]);
    expect(takeJump(B)).toBe("m3");
  });
});
