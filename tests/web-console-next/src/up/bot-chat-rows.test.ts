/**
 * up-bots BT-10: bot chats in their place in the chat list. Narrowed by the
 * same chips and search as encrypted chats, ordered with them by the last
 * message (pinned first), with their own unread, mute, pin and archive.
 */
import type { BotChatSummary } from "@saas/contracts/bots";
import {
  applyBotChatPatch,
  botChatAsRecord,
  botChatMuted,
  botChatPatchFor,
  botChatUnread,
  mergeChatRows,
  visibleBotChats,
} from "@web-console-next/lib/up/bot-chat-rows";
import { CHAT_ACTION_ORDER, chatActions } from "@web-console-next/lib/up/flow/chat-actions";
import type { ConversationRecord } from "@web-console-next/lib/up/message-store";

const NOW = Date.UTC(2026, 11, 23, 12);
const at = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000).toISOString();

function bot(username: string, minutesAgo: number, extra: Partial<BotChatSummary> = {}): BotChatSummary {
  return {
    bot: { id: `bot_${username}`, username, displayName: username.replace(/Bot$/, ""), about: "", description: "", photo: null, commands: [] },
    lastMessageAt: at(minutesAgo),
    lastText: "hello",
    lastFrom: "bot",
    unread: 0,
    pinnedAt: null,
    mutedUntil: null,
    archived: false,
    ...extra,
  };
}

function chat(id: string, minutesAgo: number, extra: Partial<ConversationRecord> = {}): ConversationRecord {
  return { id, kind: "direct", peerUserId: `usr_${id}`, lastActivityAt: at(minutesAgo), last: null, unread: 0, ...extra } as ConversationRecord;
}

const names = (entries: ReturnType<typeof mergeChatRows>) => entries.map((e) => (e.kind === "bot" ? e.chat.bot.username : e.conversation.id));

describe("BT-10: one list of encrypted chats and bot chats", () => {
  it("orders them together by the last message, whichever kind", () => {
    const merged = mergeChatRows([chat("ben", 5), chat("chiara", 30)], [bot("WeatherBot", 10), bot("NewsBot", 1), bot("OldBot", 600)]);
    expect(names(merged)).toEqual(["NewsBot", "ben", "WeatherBot", "chiara", "OldBot"]);
  });

  it("puts pinned chats first, of either kind, each still by its time", () => {
    const merged = mergeChatRows(
      [chat("pinned-old", 500, { pinnedAt: at(1) }), chat("ben", 5)],
      [bot("WeatherBot", 10, { pinnedAt: at(2) }), bot("NewsBot", 1)],
    );
    expect(names(merged)).toEqual(["WeatherBot", "pinned-old", "NewsBot", "ben"]);
  });

  it("keeps the encrypted chats in the order the messenger gave them", () => {
    // Equal times, and an order the times alone would not give: it is kept.
    const merged = mergeChatRows([chat("b", 5), chat("a", 5), chat("c", 1)], [bot("WeatherBot", 3)]);
    expect(names(merged).filter((n) => n.length === 1)).toEqual(["b", "a", "c"]);
  });

  it("a bot chat from a server before BT-10 (no list state) is unpinned, unmuted and read", () => {
    const old: BotChatSummary = { bot: bot("WeatherBot", 3).bot, lastMessageAt: at(3), lastText: "hi", lastFrom: "bot" };
    expect(botChatUnread(old)).toBe(0);
    expect(botChatMuted(old, NOW)).toBe(false);
    expect(names(mergeChatRows([chat("ben", 5)], [old]))).toEqual(["WeatherBot", "ben"]);
    expect(visibleBotChats([old], { filter: "all", query: "", showArchived: false })).toHaveLength(1);
  });
});

describe("BT-10: which bot chats the list shows", () => {
  const chats = [bot("WeatherBot", 10, { unread: 2 }), bot("NewsBot", 1), bot("ArchiveBot", 3, { archived: true, unread: 1 })];
  const shown = (options: Parameters<typeof visibleBotChats>[1]) => visibleBotChats(chats, options).map((c) => c.bot.username);

  it("all of them but the archived; the archived only in Archived", () => {
    expect(shown({ filter: "all", query: "", showArchived: false })).toEqual(["WeatherBot", "NewsBot"]);
    expect(shown({ filter: "all", query: "", showArchived: true })).toEqual(["ArchiveBot"]);
  });

  it("only those with unread messages under Unread, and none under Groups", () => {
    expect(shown({ filter: "unread", query: "", showArchived: false })).toEqual(["WeatherBot"]);
    expect(shown({ filter: "groups", query: "", showArchived: false })).toEqual([]);
  });

  it("a search looks at the name and the @username, and in the archive too", () => {
    expect(shown({ filter: "all", query: "weath", showArchived: false })).toEqual(["WeatherBot"]);
    expect(shown({ filter: "all", query: "@newsb", showArchived: false })).toEqual(["NewsBot"]);
    expect(shown({ filter: "all", query: "archive", showArchived: false })).toEqual(["ArchiveBot"]);
    expect(shown({ filter: "all", query: "nobody", showArchived: false })).toEqual([]);
  });
});

describe("BT-10: mute, and a bot chat's menu", () => {
  it("is muted forever, or until a time that has not passed", () => {
    expect(botChatMuted({ mutedUntil: "forever" }, NOW)).toBe(true);
    expect(botChatMuted({ mutedUntil: new Date(NOW + 60_000).toISOString() }, NOW)).toBe(true);
    expect(botChatMuted({ mutedUntil: new Date(NOW - 60_000).toISOString() }, NOW)).toBe(false);
    expect(botChatMuted({ mutedUntil: null }, NOW)).toBe(false);
    expect(botChatMuted({ mutedUntil: "garbage" }, NOW)).toBe(false);
  });

  it("takes the chat-row actions of up-flow FL-1, each as it would be taken now", () => {
    const plain = bot("WeatherBot", 1);
    // The same menu, in the same order and words, as an encrypted chat's.
    expect(chatActions(botChatAsRecord(plain), NOW).map((a) => a.label)).toEqual(["Pin chat", "Mute notifications", "Archive chat", "Mark as unread", "Delete chat"]);
    expect(CHAT_ACTION_ORDER.map((id) => botChatPatchFor(plain, id, NOW))).toEqual([
      { pinned: true },
      { mutedUntil: "forever" },
      { archived: true },
      { read: false },
      "clear",
    ]);
    const busy = bot("WeatherBot", 1, { pinnedAt: at(1), mutedUntil: "forever", archived: true, unread: 3 });
    expect(chatActions(botChatAsRecord(busy), NOW).map((a) => a.label)).toEqual(["Unpin chat", "Unmute", "Unarchive", "Mark as read", "Delete chat"]);
    expect(CHAT_ACTION_ORDER.map((id) => botChatPatchFor(busy, id, NOW))).toEqual([
      { pinned: false },
      { mutedUntil: null },
      { archived: false },
      { read: true },
      "clear",
    ]);
    // A mute whose time has passed is not a mute: the action mutes again.
    expect(botChatPatchFor(bot("WeatherBot", 1, { mutedUntil: at(5) }), "mute", NOW)).toEqual({ mutedUntil: "forever" });
  });

  it("shows a change at once, as the server will answer it", () => {
    const before = bot("WeatherBot", 1, { unread: 3 });
    const when = new Date(NOW);
    expect(applyBotChatPatch(before, { pinned: true }, when).pinnedAt).toBe(when.toISOString());
    expect(applyBotChatPatch({ ...before, pinnedAt: at(1) }, { pinned: false }, when).pinnedAt).toBeNull();
    expect(applyBotChatPatch(before, { mutedUntil: "forever" }, when).mutedUntil).toBe("forever");
    expect(applyBotChatPatch(before, { archived: true }, when).archived).toBe(true);
    expect(applyBotChatPatch(before, { read: true }, when).unread).toBe(0);
    // Marked unread: at least one, and a count that is there is kept.
    expect(applyBotChatPatch({ ...before, unread: 0 }, { read: false }, when).unread).toBe(1);
    expect(applyBotChatPatch(before, { read: false }, when).unread).toBe(3);
    // What was not asked for is untouched.
    expect(applyBotChatPatch(before, { pinned: true }, when)).toMatchObject({ unread: 3, archived: false, mutedUntil: null });
  });
});
