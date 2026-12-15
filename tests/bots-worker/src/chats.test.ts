/// <reference types="@cloudflare/workers-types" />
/**
 * Bot chats (up-bots BT-3): a person starts a chat, sends messages and presses
 * buttons; each one lands in the chat (a Durable Object per person and bot)
 * and in the bot's inbox as a Telegram-shaped update. Against SQLite: D1 with
 * every migration, and the Durable Objects' own SQLite storage.
 */
import type { DatabaseSync } from "node:sqlite";
import { route } from "@bots-worker/router";
import { BotChat, BotInbox, CHAT_ORIGIN, INBOX_ORIGIN } from "@bots-worker/objects";
import type { Env } from "@bots-worker/env";
import { FakeNamespace, d1, migrated } from "./harness";

const OWNER = "usr_000000000000000000000000000000a1";
const ASHA = "usr_000000000000000000000000000000b2";
const BEN = "usr_000000000000000000000000000000c3";

let db: DatabaseSync;
let chats: FakeNamespace<BotChat>;
let inboxes: FakeNamespace<BotInbox>;
let env: Env;

beforeEach(() => {
  db = migrated();
  chats = new FakeNamespace((state) => new BotChat(state));
  inboxes = new FakeNamespace((state) => new BotInbox(state));
  env = {
    PLATFORM_DB: d1(db) as unknown as D1Database,
    BOT_CHAT: chats as unknown as DurableObjectNamespace,
    BOT_INBOX: inboxes as unknown as DurableObjectNamespace,
    ENVIRONMENT: "test",
  };
});

async function call(method: string, path: string, who: string, body?: unknown): Promise<{ status: number; json: any }> {
  const headers: Record<string, string> = { "x-actor-subject-id": who, "x-actor-subject-type": "user" };
  const init: RequestInit = { method, headers };
  if (body !== undefined) {
    headers["content-type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  const response = await route(new Request(`https://bots.internal${path}`, init), env);
  return { status: response.status, json: await response.json() };
}

async function makeBot(username = "WeatherBot") {
  const r = await call("POST", "/v1/bots", OWNER, { username, displayName: "Weather" });
  return r.json.data.bot as { id: string };
}

/** What the bot's inbox holds, as getUpdates will hand it over. */
async function updates(botId: string): Promise<any[]> {
  const uuid = botId.slice(4).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
  const response = await inboxes.get(inboxes.idFromName(uuid)).fetch(`${INBOX_ORIGIN}/updates`);
  return ((await response.json()) as { updates: any[] }).updates;
}

/** The bot answers (as the Bot API will): straight into the chat's object. */
async function botSays(botId: string, who: string, text: string, buttons?: unknown) {
  const uuid = botId.slice(4).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
  const response = await chats.get(chats.idFromName(`${uuid}:${who}`)).fetch(`${CHAT_ORIGIN}/append`, {
    method: "POST",
    body: JSON.stringify({ sender: "bot", text, ...(buttons ? { buttons } : {}) }),
  });
  return ((await response.json()) as { message: { id: number } }).message;
}

describe("bot chats (BT-3)", () => {
  it("Start sends /start and the bot gets it as a Telegram update, with the person known by an opaque number", async () => {
    const bot = await makeBot();
    const started = await call("POST", `/v1/bots/chats/${bot.id}/start`, ASHA, { payload: "paris", name: "Asha" });
    expect(started.status).toBe(201);
    expect(started.json.data.message).toMatchObject({ id: 1, from: "user", text: "/start paris" });

    const [update] = await updates(bot.id);
    expect(update.update_id).toBe(1);
    expect(update.message).toMatchObject({
      message_id: 1,
      text: "/start paris",
      entities: [{ type: "bot_command", offset: 0, length: 6 }],
      from: { is_bot: false, first_name: "Asha" },
      chat: { type: "private" },
    });
    const chatNumber = update.message.chat.id as number;
    expect(String(chatNumber)).toMatch(/^\d{12}$/);
    expect(JSON.stringify(update)).not.toContain(ASHA);
  });

  it("a message and its answer are both in the chat, paged and polled", async () => {
    const bot = await makeBot();
    await call("POST", `/v1/bots/chats/${bot.id}/messages`, ASHA, { text: "  Weather in Paris?  " });
    await botSays(bot.id, ASHA, "Sunny, 21°C");
    const page = await call("GET", `/v1/bots/chats/${bot.id}/messages`, ASHA);
    expect(page.json.data.messages.map((m: any) => [m.id, m.from, m.text])).toEqual([
      [1, "user", "Weather in Paris?"],
      [2, "bot", "Sunny, 21°C"],
    ]);
    expect(page.json.data.latest).toBe(2);
    expect((await call("GET", `/v1/bots/chats/${bot.id}/messages?after=1`, ASHA)).json.data.messages.map((m: any) => m.id)).toEqual([2]);
    expect((await call("GET", `/v1/bots/chats/${bot.id}/messages?before=2`, ASHA)).json.data.messages.map((m: any) => m.id)).toEqual([1]);

    // A held poll returns as soon as the bot answers.
    const poll = call("GET", `/v1/bots/chats/${bot.id}/messages?after=2&wait=5`, ASHA);
    await new Promise((r) => setTimeout(r, 50));
    await botSays(bot.id, ASHA, "Want tomorrow too?");
    const started = Date.now();
    expect((await poll).json.data.messages.map((m: any) => m.text)).toEqual(["Want tomorrow too?"]);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it("two people's chats with one bot are separate, and the bot tells them apart", async () => {
    const bot = await makeBot();
    await call("POST", `/v1/bots/chats/${bot.id}/messages`, ASHA, { text: "hi from Asha" });
    await call("POST", `/v1/bots/chats/${bot.id}/messages`, BEN, { text: "hi from Ben" });
    expect((await call("GET", `/v1/bots/chats/${bot.id}/messages`, ASHA)).json.data.messages.map((m: any) => m.text)).toEqual(["hi from Asha"]);
    const all = await updates(bot.id);
    expect(all.map((u) => u.message.text)).toEqual(["hi from Asha", "hi from Ben"]);
    expect(all[0].message.chat.id).not.toBe(all[1].message.chat.id);
  });

  it("a button the bot sent can be pressed; one it didn't send can't", async () => {
    const bot = await makeBot();
    await call("POST", `/v1/bots/chats/${bot.id}/start`, ASHA, {});
    const asked = await botSays(bot.id, ASHA, "Which city?", [[{ text: "Paris", callbackData: "city:paris" }, { text: "Docs", url: "https://example.com" }]]);
    const pressed = await call("POST", `/v1/bots/chats/${bot.id}/callback`, ASHA, { messageId: asked.id, data: "city:paris", name: "Asha" });
    expect(pressed.status).toBe(202);
    const last = (await updates(bot.id)).at(-1);
    expect(last.callback_query).toMatchObject({ data: "city:paris", message: { message_id: asked.id, text: "Which city?" }, from: { first_name: "Asha" } });

    expect((await call("POST", `/v1/bots/chats/${bot.id}/callback`, ASHA, { messageId: asked.id, data: "city:london" })).status).toBe(404);
    expect((await call("POST", `/v1/bots/chats/${bot.id}/callback`, ASHA, { messageId: 1, data: "city:paris" })).status).toBe(404);
    expect((await call("POST", `/v1/bots/chats/${bot.id}/callback`, BEN, { messageId: asked.id, data: "city:paris" })).status).toBe(404);
  });

  it("lists my bot chats newest first, and clearing one keeps the number the bot knows me by", async () => {
    const weather = await makeBot("WeatherBot");
    const news = await makeBot("NewsBot");
    await call("POST", `/v1/bots/chats/${weather.id}/messages`, ASHA, { text: "first" });
    await new Promise((r) => setTimeout(r, 5));
    await call("POST", `/v1/bots/chats/${news.id}/messages`, ASHA, { text: "second" });
    const listed = await call("GET", "/v1/bots/chats", ASHA);
    expect(listed.json.data.chats.map((c: any) => [c.bot.username, c.lastText, c.lastFrom])).toEqual([
      ["NewsBot", "second", "user"],
      ["WeatherBot", "first", "user"],
    ]);
    expect((await call("GET", "/v1/bots/chats", BEN)).json.data.chats).toEqual([]);

    const before = (await updates(weather.id))[0].message.chat.id;
    expect((await call("DELETE", `/v1/bots/chats/${weather.id}`, ASHA)).status).toBe(200);
    expect((await call("GET", "/v1/bots/chats", ASHA)).json.data.chats.map((c: any) => c.bot.username)).toEqual(["NewsBot"]);
    expect((await call("GET", `/v1/bots/chats/${weather.id}/messages`, ASHA)).json.data.messages).toEqual([]);
    await call("POST", `/v1/bots/chats/${weather.id}/messages`, ASHA, { text: "back" });
    const after = (await updates(weather.id)).at(-1).message;
    expect(after.chat.id).toBe(before);
    // Numbering carries on after a clear.
    expect(after.message_id).toBe(2);
  });

  it("keeps everything when the objects are evicted between requests", async () => {
    const bot = await makeBot();
    await call("POST", `/v1/bots/chats/${bot.id}/messages`, ASHA, { text: "one" });
    chats.evict();
    inboxes.evict();
    await call("POST", `/v1/bots/chats/${bot.id}/messages`, ASHA, { text: "two" });
    expect((await call("GET", `/v1/bots/chats/${bot.id}/messages`, ASHA)).json.data.messages.map((m: any) => m.text)).toEqual(["one", "two"]);
    expect((await updates(bot.id)).map((u) => u.update_id)).toEqual([1, 2]);
  });

  it("refuses an empty or too long message, a bad deep link, and a bot that doesn't exist", async () => {
    const bot = await makeBot();
    expect((await call("POST", `/v1/bots/chats/${bot.id}/messages`, ASHA, { text: "   " })).status).toBe(422);
    expect((await call("POST", `/v1/bots/chats/${bot.id}/messages`, ASHA, { text: "x".repeat(4097) })).status).toBe(422);
    expect((await call("POST", `/v1/bots/chats/${bot.id}/start`, ASHA, { payload: "has space" })).status).toBe(422);
    expect((await call("POST", `/v1/bots/chats/bot_${"0".repeat(32)}/messages`, ASHA, { text: "hi" })).status).toBe(404);
    await call("DELETE", `/v1/bots/${bot.id}`, OWNER);
    expect((await call("POST", `/v1/bots/chats/${bot.id}/messages`, ASHA, { text: "hi" })).status).toBe(404);
  });
});

describe("the bot's inbox", () => {
  it("hands updates from an offset, confirms what's below it, and holds a poll until one arrives", async () => {
    const inbox = inboxes.instance("bot-1");
    const push = (n: number) => inbox.fetch(new Request(`${INBOX_ORIGIN}/push`, { method: "POST", body: JSON.stringify({ update: { n } }) }));
    await push(1);
    await push(2);
    const read = async (q: string) => ((await (await inbox.fetch(new Request(`${INBOX_ORIGIN}/updates?${q}`))).json()) as any).updates;
    expect((await read("")).map((u: any) => u.update_id)).toEqual([1, 2]);
    expect((await read("offset=2")).map((u: any) => u.update_id)).toEqual([2]);
    // Asking from 2 confirmed 1: it is gone.
    expect((await read("")).map((u: any) => u.update_id)).toEqual([2]);
    const held = read("offset=3&timeout=5");
    await new Promise((r) => setTimeout(r, 50));
    await push(3);
    expect((await held).map((u: any) => u.n)).toEqual([3]);
  });
});
