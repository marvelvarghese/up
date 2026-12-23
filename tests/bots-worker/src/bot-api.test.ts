/// <reference types="@cloudflare/workers-types" />
/**
 * The Bot API (up-bots BT-4): a bot's code, by its token, through the bots
 * worker's router on SQLite. getMe, getUpdates with offsets, sendMessage with
 * an inline keyboard and the person's button press coming back, edits and
 * deletes, the command menu, webhooks with the secret header, retries with
 * backoff and the getUpdates conflict, and the refusals.
 */
import type { DatabaseSync } from "node:sqlite";
import { route } from "@bots-worker/router";
import { BotChat, BotInbox, WEBHOOK_RUN_MAX } from "@bots-worker/objects";
import { webhookProblem } from "@bots-worker/handlers/bot-api";
import type { Env } from "@bots-worker/env";
import { FakeNamespace, d1, migrated } from "./harness";

const OWNER = "usr_000000000000000000000000000000a1";
const ASHA = "usr_000000000000000000000000000000b2";

let db: DatabaseSync;
let chats: FakeNamespace<BotChat>;
let inboxes: FakeNamespace<BotInbox>;
let env: Env;
let deliveries: { url: string; headers: Record<string, string>; body: any; timed: boolean }[];
let webhookStatus: number;

beforeEach(() => {
  db = migrated();
  deliveries = [];
  webhookStatus = 200;
  chats = new FakeNamespace((state) => new BotChat(state));
  inboxes = new FakeNamespace(
    (state) =>
      new BotInbox(state, undefined, async (url, init) => {
        deliveries.push({
          url,
          headers: Object.fromEntries(new Headers(init.headers).entries()),
          body: JSON.parse(init.body as string),
          timed: init.signal instanceof AbortSignal,
        });
        return new Response("", { status: webhookStatus });
      }),
  );
  env = {
    PLATFORM_DB: d1(db) as unknown as D1Database,
    BOT_CHAT: chats as unknown as DurableObjectNamespace,
    BOT_INBOX: inboxes as unknown as DurableObjectNamespace,
    ENVIRONMENT: "test",
  };
});

async function person(method: string, path: string, who: string, body?: unknown) {
  const headers: Record<string, string> = { "x-actor-subject-id": who, "x-actor-subject-type": "user" };
  if (body !== undefined) headers["content-type"] = "application/json";
  const response = await route(
    new Request(`https://bots.internal${path}`, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) }),
    env,
  );
  return { status: response.status, json: (await response.json()) as any };
}

/** A call as bot code makes it: JSON by default, or a form. */
async function api(token: string, method: string, params?: Record<string, unknown>, as: "json" | "form" | "query" = "json") {
  let url = `https://bots.internal/bot${token}/${method}`;
  const init: RequestInit = { method: params && as !== "query" ? "POST" : "GET" };
  if (params && as === "json") {
    init.headers = { "content-type": "application/json" };
    init.body = JSON.stringify(params);
  } else if (params && as === "form") {
    init.headers = { "content-type": "application/x-www-form-urlencoded" };
    init.body = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v)] as [string, string])).toString();
  } else if (params && as === "query") {
    url += `?${new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)] as [string, string]))}`;
  }
  const response = await route(new Request(url, init), env);
  return { status: response.status, json: (await response.json()) as any };
}

async function setup() {
  const made = await person("POST", "/v1/bots", OWNER, { username: "WeatherBot", displayName: "Weather" });
  const { bot, token } = made.json.data as { bot: { id: string; number: number }; token: string };
  await person("POST", `/v1/bots/chats/${bot.id}/start`, ASHA, { name: "Asha" });
  const updates = await api(token, "getUpdates");
  const chatId = updates.json.result[0].message.chat.id as number;
  return { bot, token, chatId };
}

describe("the Bot API (BT-4)", () => {
  it("getMe answers as Telegram's does", async () => {
    const { bot, token } = await setup();
    const me = await api(token, "getMe");
    expect(me.json).toEqual({
      ok: true,
      result: { id: bot.number, is_bot: true, first_name: "Weather", username: "WeatherBot", can_join_groups: false, can_read_all_group_messages: false, supports_inline_queries: false },
    });
  });

  it("refuses a wrong token, an unknown method, and a chat that never started the bot", async () => {
    const { token, chatId } = await setup();
    const wrong = `${token.split(":")[0]}:${"A".repeat(35)}`;
    expect((await api(wrong, "getMe")).json).toEqual({ ok: false, error_code: 401, description: "Unauthorized" });
    expect((await api(token, "flyToTheMoon")).json.error_code).toBe(404);
    expect((await api(token, "sendMessage", { chat_id: chatId + 1, text: "hi" })).json.description).toBe("Bad Request: chat not found");
    expect((await api(token, "sendMessage", { chat_id: chatId, text: "  " })).json.description).toBe("Bad Request: message text is empty");
  });

  it("getUpdates hands each update until a higher offset confirms it, and holds a long poll", async () => {
    const { bot, token } = await setup();
    await person("POST", `/v1/bots/chats/${bot.id}/messages`, ASHA, { text: "weather?" });
    const all = await api(token, "getUpdates", { offset: 0 }, "query");
    expect(all.json.result.map((u: any) => [u.update_id, u.message.text])).toEqual([
      [1, "/start"],
      [2, "weather?"],
    ]);
    expect((await api(token, "getUpdates", { offset: 3 })).json.result).toEqual([]);
    expect((await api(token, "getUpdates")).json.result).toEqual([]);
    const held = api(token, "getUpdates", { offset: 3, timeout: 5 });
    await new Promise((r) => setTimeout(r, 50));
    await person("POST", `/v1/bots/chats/${bot.id}/messages`, ASHA, { text: "hello?" });
    expect((await held).json.result.map((u: any) => u.message.text)).toEqual(["hello?"]);
  });

  it("sendMessage with a keyboard reaches the person, and their press comes back as a callback_query", async () => {
    const { bot, token, chatId } = await setup();
    const sent = await api(token, "sendMessage", {
      chat_id: chatId,
      text: "Which city?",
      reply_markup: { inline_keyboard: [[{ text: "Paris", callback_data: "city:paris" }, { text: "Map", url: "https://example.com/map" }]] },
    });
    expect(sent.json.result).toMatchObject({
      message_id: 2,
      chat: { id: chatId, type: "private" },
      text: "Which city?",
      from: { is_bot: true, username: "WeatherBot" },
      reply_markup: { inline_keyboard: [[{ text: "Paris", callback_data: "city:paris" }, { text: "Map", url: "https://example.com/map" }]] },
    });
    const seen = await person("GET", `/v1/bots/chats/${bot.id}/messages`, ASHA);
    expect(seen.json.data.messages.at(-1)).toMatchObject({ from: "bot", text: "Which city?", buttons: [[{ text: "Paris", callbackData: "city:paris" }, { text: "Map", url: "https://example.com/map" }]] });

    await person("POST", `/v1/bots/chats/${bot.id}/callback`, ASHA, { messageId: 2, data: "city:paris" });
    const [update] = (await api(token, "getUpdates", { offset: 2 })).json.result;
    expect(update.callback_query).toMatchObject({ data: "city:paris", message: { message_id: 2 }, from: { id: chatId } });
    expect((await api(token, "answerCallbackQuery", { callback_query_id: update.callback_query.id })).json.result).toBe(true);

    // The person's chat list shows the bot's last word.
    const list = await person("GET", "/v1/bots/chats", ASHA);
    expect(list.json.data.chats[0]).toMatchObject({ lastText: "Which city?", lastFrom: "bot" });
  });

  describe("BT-9: typing, and answers to button presses", () => {
    const poll = async (botId: string, query: string) => (await person("GET", `/v1/bots/chats/${botId}/messages?${query}`, ASHA)).json.data;

    it("sendChatAction shows typing for five seconds, and the bot's message ends it", async () => {
      const { bot, token, chatId } = await setup();
      const first = await poll(bot.id, "limit=50");
      expect(first).toMatchObject({ signal: 0, signals: [] });

      expect((await api(token, "sendChatAction", { chat_id: chatId, action: "typing" })).json).toEqual({ ok: true, result: true });
      const told = await poll(bot.id, `since=${first.rev}&signal=${first.signal}`);
      expect(told.messages).toEqual([]);
      expect(told.signals).toEqual([{ id: 1, kind: "typing", remainingMs: expect.any(Number) }]);
      expect(told.signals[0].remainingMs).toBeGreaterThan(4000);
      expect(told.signals[0].remainingMs).toBeLessThanOrEqual(5000);
      expect(told.signal).toBe(1);
      // Someone opening the chat now is told too; a poll that has seen it is not told again.
      expect((await poll(bot.id, "limit=50")).signals).toHaveLength(1);
      expect((await poll(bot.id, `since=${first.rev}&signal=1`)).signals).toEqual([]);

      await api(token, "sendMessage", { chat_id: chatId, text: "Sunny." });
      const after = await poll(bot.id, "limit=50");
      expect(after.messages.at(-1)).toMatchObject({ from: "bot", text: "Sunny." });
      expect(after.signals).toEqual([]);
      // The numbering never goes back, so the next poll's cursor still works.
      expect(after.signal).toBe(1);
    });

    it("typing is gone after five seconds without a message", async () => {
      const { bot, token, chatId } = await setup();
      const realNow = Date.now;
      try {
        await api(token, "sendChatAction", { chat_id: chatId, action: "typing" });
        expect((await poll(bot.id, "limit=50")).signals).toHaveLength(1);
        Date.now = () => realNow() + 5001;
        expect((await poll(bot.id, "limit=50")).signals).toEqual([]);
        expect((await poll(bot.id, "since=0&signal=0")).signals).toEqual([]);
      } finally {
        Date.now = realNow;
      }
    });

    it("a held poll is woken by typing", async () => {
      const { bot, token, chatId } = await setup();
      const first = await poll(bot.id, "limit=50");
      const held = poll(bot.id, `since=${first.rev}&signal=${first.signal}&wait=20`);
      await new Promise((r) => setTimeout(r, 20));
      const started = Date.now();
      await api(token, "sendChatAction", { chat_id: chatId, action: "typing" });
      const woken = await held;
      expect(Date.now() - started).toBeLessThan(2000);
      expect(woken.signals).toMatchObject([{ kind: "typing" }]);
    });

    it("sendChatAction refuses an unknown action and a chat that isn't the bot's; other actions show nothing", async () => {
      const { bot, token, chatId } = await setup();
      expect((await api(token, "sendChatAction", { chat_id: chatId, action: "dancing" })).status).toBe(400);
      expect((await api(token, "sendChatAction", { chat_id: chatId })).status).toBe(400);
      expect((await api(token, "sendChatAction", { chat_id: 999, action: "typing" })).status).toBe(400);
      expect((await api(token, "sendChatAction", { chat_id: chatId, action: "upload_photo" })).json.result).toBe(true);
      expect((await poll(bot.id, "limit=50")).signals).toEqual([]);
    });

    async function pressed(bot: { id: string }, token: string, chatId: number) {
      await api(token, "sendMessage", { chat_id: chatId, text: "Which city?", reply_markup: { inline_keyboard: [[{ text: "Paris", callback_data: "city:paris" }]] } });
      const before = await poll(bot.id, "limit=50");
      await person("POST", `/v1/bots/chats/${bot.id}/callback`, ASHA, { messageId: 2, data: "city:paris" });
      const [update] = (await api(token, "getUpdates", { offset: 2 })).json.result;
      return { before, queryId: update.callback_query.id as string };
    }

    it("answerCallbackQuery's text reaches the person once, as a notice, or as a dialog with show_alert", async () => {
      const { bot, token, chatId } = await setup();
      const { before, queryId } = await pressed(bot, token, chatId);
      expect((await api(token, "answerCallbackQuery", { callback_query_id: queryId, text: "Paris it is" })).json).toEqual({ ok: true, result: true });
      const told = await poll(bot.id, `since=${before.rev}&signal=${before.signal}`);
      expect(told.signals).toEqual([{ id: expect.any(Number), kind: "answer", text: "Paris it is", alert: false }]);
      // Once: a second answer to the same press shows nothing more, and a poll past it is not told again.
      await api(token, "answerCallbackQuery", { callback_query_id: queryId, text: "Paris again" });
      expect((await poll(bot.id, `since=${before.rev}&signal=${told.signal}`)).signals).toEqual([]);
      // Someone opening the chat later is not shown an old answer.
      expect((await poll(bot.id, "limit=50")).signals).toEqual([]);

      // A new press, answered as an alert, by a form-encoded call.
      await person("POST", `/v1/bots/chats/${bot.id}/callback`, ASHA, { messageId: 2, data: "city:paris" });
      const [again] = (await api(token, "getUpdates", { offset: 3 })).json.result;
      await api(token, "answerCallbackQuery", { callback_query_id: again.callback_query.id, text: "No trains today.", show_alert: "true" }, "form");
      const alert = await poll(bot.id, `since=${before.rev}&signal=${told.signal}`);
      expect(alert.signals).toEqual([{ id: expect.any(Number), kind: "answer", text: "No trains today.", alert: true }]);
    });

    it("an answer with no text shows nothing; an old, malformed or foreign query id is refused; long text is refused", async () => {
      const { bot, token, chatId } = await setup();
      const { before, queryId } = await pressed(bot, token, chatId);
      expect((await api(token, "answerCallbackQuery", { callback_query_id: queryId })).json.result).toBe(true);
      expect((await poll(bot.id, `since=${before.rev}&signal=${before.signal}`)).signals).toEqual([]);
      expect((await api(token, "answerCallbackQuery", { callback_query_id: queryId, text: "x".repeat(201) })).status).toBe(400);
      expect((await api(token, "answerCallbackQuery", { callback_query_id: "nonsense", text: "hi" })).status).toBe(400);
      expect((await api(token, "answerCallbackQuery", {})).status).toBe(400);
      // Pressed more than five minutes ago.
      const old = `${queryId.slice(0, 12)}${Date.now() - 6 * 60_000}`;
      expect((await api(token, "answerCallbackQuery", { callback_query_id: old, text: "late" })).status).toBe(400);

      // Another bot cannot answer this bot's press: the id names a chat that is not its own.
      const other = await person("POST", "/v1/bots", OWNER, { username: "OtherBot", displayName: "Other" });
      expect((await api(other.json.data.token, "answerCallbackQuery", { callback_query_id: queryId, text: "Gotcha" })).status).toBe(400);
      expect((await poll(bot.id, `since=${before.rev}&signal=${before.signal}`)).signals).toEqual([]);
    });

    it("a person who blocked the bot is shown neither", async () => {
      const { bot, token, chatId } = await setup();
      const { before, queryId } = await pressed(bot, token, chatId);
      await person("POST", `/v1/bots/chats/${bot.id}/block`, ASHA, {});
      expect((await api(token, "answerCallbackQuery", { callback_query_id: queryId, text: "Still here?" })).json.result).toBe(true);
      expect((await api(token, "sendChatAction", { chat_id: chatId, action: "typing" })).status).toBe(403);
      expect((await poll(bot.id, `since=${before.rev}&signal=${before.signal}`)).signals).toEqual([]);
    });

    it("an answer's text is not kept once its minute has passed, nor after the chat is cleared", async () => {
      const { bot, token, chatId } = await setup();
      const { queryId } = await pressed(bot, token, chatId);
      await api(token, "answerCallbackQuery", { callback_query_id: queryId, text: "Paris it is" });
      const rows = () => chats.stored("SELECT text, key FROM signals");
      expect(rows().some((r) => r.text === "Paris it is")).toBe(true);
      const realNow = Date.now;
      try {
        Date.now = () => realNow() + 61_000;
        expect((await poll(bot.id, "since=0&signal=0")).signals).toEqual([]);
        expect(rows().every((r) => r.text === "" && r.key === null)).toBe(true);
      } finally {
        Date.now = realNow;
      }
      // Cleared at once with the chat.
      await person("POST", `/v1/bots/chats/${bot.id}/callback`, ASHA, { messageId: 2, data: "city:paris" });
      const [again] = (await api(token, "getUpdates", { offset: 3 })).json.result;
      await api(token, "answerCallbackQuery", { callback_query_id: again.callback_query.id, text: "Secret plan" });
      await person("DELETE", `/v1/bots/chats/${bot.id}`, ASHA);
      expect(rows().some((r) => r.text === "Secret plan")).toBe(false);
    });

    it("signals survive the object being evicted", async () => {
      const { bot, token, chatId } = await setup();
      await api(token, "sendChatAction", { chat_id: chatId, action: "typing" });
      chats.evict();
      expect((await poll(bot.id, "limit=50")).signals).toHaveLength(1);
    });
  });

  describe("BT-10: a bot chat's place in the person's list", () => {
    const BEN = "usr_000000000000000000000000000000c3";
    const listed = async (who = ASHA) => (await person("GET", "/v1/bots/chats", who)).json.data.chats as any[];
    const patch = (botId: string, body: unknown, who = ASHA) => person("PATCH", `/v1/bots/chats/${botId}`, who, body);

    it("counts the bot's messages as unread until the person reads the chat or writes to the bot", async () => {
      const { bot, token, chatId } = await setup();
      expect((await listed())[0]).toMatchObject({ unread: 0, pinnedAt: null, mutedUntil: null, archived: false, lastFrom: "user" });

      await api(token, "sendMessage", { chat_id: chatId, text: "One" });
      await api(token, "sendMessage", { chat_id: chatId, text: "Two" });
      expect((await listed())[0]).toMatchObject({ unread: 2, lastText: "Two", lastFrom: "bot" });

      const read = await patch(bot.id, { read: true });
      expect(read.status).toBe(200);
      expect(read.json.data.chat).toMatchObject({ unread: 0, lastText: "Two" });
      expect((await listed())[0].unread).toBe(0);

      await api(token, "sendMessage", { chat_id: chatId, text: "Three" });
      expect((await listed())[0].unread).toBe(1);
      await patch(bot.id, { read: true });
      // Marked unread by the person: it counts one, and a count that is there already is kept.
      expect((await patch(bot.id, { read: false })).json.data.chat.unread).toBe(1);
      await patch(bot.id, { read: true });
      expect((await patch(bot.id, { read: false })).json.data.chat.unread).toBe(1);
      await api(token, "sendMessage", { chat_id: chatId, text: "Four" });
      expect((await patch(bot.id, { read: false })).json.data.chat.unread).toBe(2);
      // Writing to the bot means the person is in the chat.
      await person("POST", `/v1/bots/chats/${bot.id}/messages`, ASHA, { text: "Thanks" });
      expect((await listed())[0]).toMatchObject({ unread: 0, lastFrom: "user" });
    });

    it("pins, mutes and archives, each on its own, and undoes them", async () => {
      const { bot } = await setup();
      const pinned = await patch(bot.id, { pinned: true });
      expect(pinned.json.data.chat.pinnedAt).toEqual(expect.any(String));
      expect(pinned.json.data.chat).toMatchObject({ mutedUntil: null, archived: false });

      expect((await patch(bot.id, { mutedUntil: "forever" })).json.data.chat).toMatchObject({ mutedUntil: "forever", pinnedAt: expect.any(String) });
      const until = new Date(Date.now() + 8 * 3_600_000).toISOString();
      expect((await patch(bot.id, { mutedUntil: until })).json.data.chat.mutedUntil).toBe(until);
      expect((await patch(bot.id, { archived: true })).json.data.chat).toMatchObject({ archived: true, mutedUntil: until });
      expect((await listed())[0]).toMatchObject({ archived: true, mutedUntil: until, pinnedAt: expect.any(String) });

      expect((await patch(bot.id, { pinned: false, mutedUntil: null, archived: false })).json.data.chat).toMatchObject({
        pinnedAt: null,
        mutedUntil: null,
        archived: false,
      });
      // Nothing given: nothing changes.
      expect((await patch(bot.id, {})).json.data.chat).toMatchObject({ pinnedAt: null, mutedUntil: null, archived: false });
    });

    it("refuses what is malformed, a mute that ends in the past, and a chat the person does not have", async () => {
      const { bot } = await setup();
      expect((await patch(bot.id, { pinned: "yes" })).status).toBe(422);
      expect((await patch(bot.id, { archived: 1 })).status).toBe(422);
      expect((await patch(bot.id, { mutedUntil: "tomorrow" })).status).toBe(422);
      expect((await patch(bot.id, { mutedUntil: new Date(Date.now() - 1000).toISOString() })).status).toBe(422);
      // Ben never started this bot; and his request changes nothing of Asha's.
      expect((await patch(bot.id, { pinned: true }, BEN)).status).toBe(404);
      expect((await listed())[0].pinnedAt).toBeNull();
      expect((await patch(`bot_${"0".repeat(32)}`, { pinned: true })).status).toBe(404);
      expect((await patch("nonsense", { pinned: true })).status).toBe(404);
    });

    it("the bot is told nothing, and a muted or archived chat still gets its messages", async () => {
      const { bot, token, chatId } = await setup();
      await api(token, "getUpdates", { offset: 2 }); // confirm /start
      await patch(bot.id, { pinned: true, mutedUntil: "forever", archived: true, read: true });
      expect((await api(token, "getUpdates", { offset: 2 })).json.result).toEqual([]);
      expect((await api(token, "sendMessage", { chat_id: chatId, text: "Still here" })).json.ok).toBe(true);
      expect((await listed())[0]).toMatchObject({ unread: 1, archived: true, mutedUntil: "forever", lastText: "Still here" });
    });

    it("clearing the chat clears its place in the list; starting again starts clean", async () => {
      const { bot } = await setup();
      await patch(bot.id, { pinned: true, mutedUntil: "forever", archived: true });
      await person("DELETE", `/v1/bots/chats/${bot.id}`, ASHA);
      expect(await listed()).toEqual([]);
      expect((await patch(bot.id, { pinned: true })).status).toBe(404);
      await person("POST", `/v1/bots/chats/${bot.id}/start`, ASHA, { name: "Asha" });
      expect((await listed())[0]).toMatchObject({ unread: 0, pinnedAt: null, mutedUntil: null, archived: false });
    });
  });

  it("accepts form-encoded calls with a JSON reply_markup, as the libraries send them", async () => {
    const { token, chatId } = await setup();
    const sent = await api(token, "sendMessage", { chat_id: String(chatId), text: "Hi", reply_markup: { inline_keyboard: [[{ text: "OK", callback_data: "ok" }]] } }, "form");
    expect(sent.json.result.reply_markup.inline_keyboard[0][0]).toEqual({ text: "OK", callback_data: "ok" });
  });

  it("refuses bad keyboards", async () => {
    const { token, chatId } = await setup();
    for (const reply_markup of [
      { keyboard: [[{ text: "x" }]] },
      { inline_keyboard: [[{ text: "x", callback_data: "y".repeat(65) }]] },
      { inline_keyboard: [[{ text: "x", url: "javascript:alert(1)" }]] },
      { inline_keyboard: [[{ text: "", callback_data: "a" }]] },
      { inline_keyboard: [[{ text: "x" }]] },
    ]) {
      expect((await api(token, "sendMessage", { chat_id: chatId, text: "hi", reply_markup })).json.error_code).toBe(400);
    }
  });

  it("edits and deletes its own messages only", async () => {
    const { bot, token, chatId } = await setup();
    const sent = await api(token, "sendMessage", { chat_id: chatId, text: "Sunny" });
    const edited = await api(token, "editMessageText", { chat_id: chatId, message_id: sent.json.result.message_id, text: "Rainy" });
    expect(edited.json.result).toMatchObject({ text: "Rainy", edit_date: expect.any(Number) });
    // Message 1 is the person's /start: not the bot's to edit or delete.
    expect((await api(token, "editMessageText", { chat_id: chatId, message_id: 1, text: "x" })).json.error_code).toBe(400);
    expect((await api(token, "deleteMessage", { chat_id: chatId, message_id: 1 })).json.error_code).toBe(400);
    expect((await api(token, "deleteMessage", { chat_id: chatId, message_id: sent.json.result.message_id })).json.result).toBe(true);
    expect((await person("GET", `/v1/bots/chats/${bot.id}/messages`, ASHA)).json.data.messages.map((m: any) => m.text)).toEqual(["/start"]);
  });

  it("sets, reads and deletes the command menu", async () => {
    const { token } = await setup();
    expect((await api(token, "setMyCommands", { commands: [{ command: "today", description: "Today's weather" }] })).json.result).toBe(true);
    expect((await api(token, "getMyCommands")).json.result).toEqual([{ command: "today", description: "Today's weather" }]);
    expect((await api(token, "setMyCommands", { commands: [{ command: "Bad Name", description: "x" }] })).json.error_code).toBe(400);
    await api(token, "deleteMyCommands");
    expect((await api(token, "getMyCommands")).json.result).toEqual([]);
  });

  it("limits a chat to bursts of five bot messages", async () => {
    const { token, chatId } = await setup();
    for (let i = 0; i < 5; i++) expect((await api(token, "sendMessage", { chat_id: chatId, text: `m${i}` })).json.ok).toBe(true);
    const sixth = await api(token, "sendMessage", { chat_id: chatId, text: "m5" });
    expect(sixth.status).toBe(429);
    expect(sixth.json).toMatchObject({ ok: false, error_code: 429, parameters: { retry_after: 1 } });
  });

  describe("webhooks", () => {
    it("delivers updates with the secret header, and getUpdates is refused meanwhile", async () => {
      const { bot, token } = await setup();
      const set = await api(token, "setWebhook", { url: "https://bot.example.com/hook", secret_token: "s3cret_value" });
      expect(set.json).toMatchObject({ ok: true, result: true });
      // The /start that was waiting goes at once.
      expect(deliveries.map((d) => d.body.message.text)).toEqual(["/start"]);
      expect(deliveries[0]!.headers["x-up-bot-api-secret-token"]).toBe("s3cret_value");
      expect(deliveries[0]!.headers["x-telegram-bot-api-secret-token"]).toBe("s3cret_value");

      await person("POST", `/v1/bots/chats/${bot.id}/messages`, ASHA, { text: "hi" });
      expect(deliveries.map((d) => d.body.message.text)).toEqual(["/start", "hi"]);
      expect((await api(token, "getUpdates")).json.error_code).toBe(409);
      expect((await api(token, "getWebhookInfo")).json.result).toMatchObject({ url: "https://bot.example.com/hook", pending_update_count: 0 });

      await api(token, "deleteWebhook");
      await person("POST", `/v1/bots/chats/${bot.id}/messages`, ASHA, { text: "polling again" });
      expect((await api(token, "getUpdates")).json.result.map((u: any) => u.message.text)).toEqual(["polling again"]);
    });

    it("keeps an update that failed, tries again on the alarm, and says what went wrong", async () => {
      const { bot, token } = await setup();
      webhookStatus = 500;
      await api(token, "setWebhook", { url: "https://bot.example.com/hook" });
      const uuid = bot.id.slice(4).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
      expect(inboxes.alarms.get(uuid)).toEqual(expect.any(Number));
      const info = (await api(token, "getWebhookInfo")).json.result;
      expect(info).toMatchObject({ pending_update_count: 1, last_error_message: "Wrong response from the webhook: 500" });

      // While backing off, new updates wait their turn rather than overtaking.
      await person("POST", `/v1/bots/chats/${bot.id}/messages`, ASHA, { text: "second" });
      expect(deliveries.length).toBe(1);

      webhookStatus = 200;
      await inboxes.instance(uuid).alarm();
      expect(deliveries.slice(1).map((d) => d.body.message.text)).toEqual(["/start", "second"]);
      expect((await api(token, "getWebhookInfo")).json.result.pending_update_count).toBe(0);
    });

    it("HD-9: delivers from the object's alarm, never inside the request that brought the update", async () => {
      const { bot, token } = await setup();
      const uuid = bot.id.slice(4).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
      inboxes.autoAlarms = false;
      await api(token, "setWebhook", { url: "https://bot.example.com/hook" });
      await person("POST", `/v1/bots/chats/${bot.id}/messages`, ASHA, { text: "hi" });
      // Both requests have answered; nothing has been sent yet, and a run is due.
      expect(deliveries).toHaveLength(0);
      expect(inboxes.alarms.get(uuid)).toBeLessThanOrEqual(Date.now());

      expect(await inboxes.runDue(uuid, true)).toBe(1);
      expect(deliveries.map((d) => d.body.message.text)).toEqual(["/start", "hi"]);
      // Each call carries a deadline.
      expect(deliveries.every((d) => d.timed)).toBe(true);
      expect(inboxes.alarms.get(uuid) ?? null).toBeNull();
    });

    it("HD-9: one run sends a bounded number, in order, and leaves the rest to the next", async () => {
      const { bot, token } = await setup();
      const uuid = bot.id.slice(4).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
      inboxes.autoAlarms = false;
      await api(token, "setWebhook", { url: "https://bot.example.com/hook", drop_pending_updates: true });
      const inbox = inboxes.get(inboxes.idFromName(uuid));
      for (let i = 0; i < WEBHOOK_RUN_MAX + 5; i++) {
        await inbox.fetch("https://bot-inbox.internal/push", { method: "POST", body: JSON.stringify({ update: { n: i } }) });
      }
      await inboxes.instance(uuid).alarm();
      expect(deliveries.map((d) => d.body.n)).toEqual(Array.from({ length: WEBHOOK_RUN_MAX }, (_, i) => i));
      expect(inboxes.alarms.get(uuid)).toBeLessThanOrEqual(Date.now());
      await inboxes.runDue(uuid, true);
      expect(deliveries.map((d) => d.body.n)).toEqual(Array.from({ length: WEBHOOK_RUN_MAX + 5 }, (_, i) => i));
      expect((await api(token, "getWebhookInfo")).json.result.pending_update_count).toBe(0);
    });

    it("only takes public HTTPS URLs", async () => {
      for (const url of ["http://bot.example.com/h", "https://127.0.0.1/h", "https://localhost/h", "https://[::1]/h", "https://bot.example.com:9999/h", "https://user:pw@bot.example.com/h", "https://intranet/h"]) {
        expect([url, webhookProblem(url) !== null]).toEqual([url, true]);
      }
      // The rule is the one shared with link previews (up-media MD-5): everything refused before it still is,
      // and so are the spellings and local names the old check let through.
      for (const url of [
        "https://2130706433/h", "https://0x7f.0.0.1/h", "https://0177.0.0.1/h", "https://127.1/h", "https://10.0.0.5/h", "https://169.254.169.254/h",
        "https://[::ffff:127.0.0.1]/h", "https://[fd00::1]/h", "https://app.localhost/h", "https://printer.local/h", "https://service.internal/h",
        "https://localhost./h", "https://metadata.google.internal/h", "https://router.lan/h", "https://nas.home.arpa/h", "https://8.8.8.8/h",
      ]) {
        expect([url, webhookProblem(url) !== null]).toEqual([url, true]);
      }
      for (const url of ["https://bot.example.com/hook", "https://bot.example.com:443/hook", "https://bot.example.com:88/hook", "https://hooks.example.co.uk/a?b=c"]) {
        expect([url, webhookProblem(url)]).toEqual([url, null]);
      }
      expect(webhookProblem("https://bot.example.com:8443/hook")).toBeNull();
      const { token } = await setup();
      expect((await api(token, "setWebhook", { url: "http://bot.example.com/h" })).json.error_code).toBe(400);
    });
  });
});
