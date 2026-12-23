/// <reference types="@cloudflare/workers-types" />
/**
 * AI bots (up-bots BT-6): the owner's settings and key (wrapped, never
 * returned), the request sent to Claude (persona, cached knowledge, the
 * chat's memory, adaptive thinking at the owner's effort, server-side
 * fallbacks), the reply streamed into the chat by quiet edits, the greeting,
 * refusals and failures, and the playground. Claude is a fake here.
 */
import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { route } from "@bots-worker/router";
import { BotChat, BotInbox } from "@bots-worker/objects";
import { unwrapApiKey, wrapApiKey } from "@bots-worker/ai";
import type { Env } from "@bots-worker/env";
import { FakeNamespace, d1, migrated } from "./harness";

const OWNER = "usr_000000000000000000000000000000a1";
const ASHA = "usr_000000000000000000000000000000b2";
const KEY = `sk-ant-api03-${"x".repeat(40)}WXYZ`;
const SECRET = randomBytes(32).toString("base64");

let db: DatabaseSync;
let env: Env;
let requests: any[];
let script: { chunks?: string[]; stop?: string; throws?: Error; thinking?: () => Promise<void> };
let deferred: Promise<unknown>[];
let checks: string[];

/** A stand-in for the Anthropic client: records the request and streams `script`. */
function fakeClient(apiKey: string) {
  return {
    beta: {
      messages: {
        stream(params: any) {
          requests.push({ apiKey, params });
          const chunks = script.chunks ?? ["Hello", " there"];
          return {
            async *[Symbol.asyncIterator]() {
              if (script.thinking) await script.thinking();
              if (script.throws) throw script.throws;
              for (const text of chunks) yield { type: "content_block_delta", delta: { type: "text_delta", text } };
            },
            async finalMessage() {
              return { stop_reason: script.stop ?? "end_turn", content: [{ type: "text", text: chunks.join("") }] };
            },
          };
        },
      },
    },
  };
}

beforeEach(() => {
  db = migrated();
  requests = [];
  deferred = [];
  checks = [];
  script = {};
  env = {
    PLATFORM_DB: d1(db) as unknown as D1Database,
    BOT_CHAT: new FakeNamespace((state) => new BotChat(state)) as unknown as DurableObjectNamespace,
    BOT_INBOX: new FakeNamespace((state) => new BotInbox(state)) as unknown as DurableObjectNamespace,
    BOT_SECRETS_KEY: SECRET,
    ENVIRONMENT: "test",
  };
});

async function call(method: string, path: string, who: string, body?: unknown) {
  const headers: Record<string, string> = { "x-actor-subject-id": who, "x-actor-subject-type": "user" };
  if (body !== undefined) headers["content-type"] = "application/json";
  const response = await route(
    new Request(`https://bots.internal${path}`, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) }),
    env,
    {
      aiClient: fakeClient as never,
      checkKey: async (k) => {
        checks.push(k);
        return k.endsWith("BAD!") ? "refused" : "ok";
      },
      defer: (work) => deferred.push(work),
    },
  );
  await Promise.all(deferred.splice(0));
  return { status: response.status, json: (await response.json()) as any };
}

async function aiBot(settings: Record<string, unknown> = {}) {
  const made = await call("POST", "/v1/bots", OWNER, { username: "HoursBot", displayName: "Hours", kind: "ai" });
  if (!made.json.data) throw new Error(JSON.stringify(made.json));
  const id = made.json.data.bot.id as string;
  await call("PUT", `/v1/bots/${id}/ai`, OWNER, {
    model: "claude-opus-5-5",
    systemPrompt: "You answer questions about Harbour Street's opening hours.",
    knowledge: "We open 9am to 5pm, Monday to Saturday.",
    memoryTurns: 20,
    effort: "low",
    ...settings,
  });
  await call("PUT", `/v1/bots/${id}/ai/key`, OWNER, { apiKey: KEY });
  return id;
}

const messages = async (id: string) => (await call("GET", `/v1/bots/chats/${id}/messages`, ASHA)).json.data.messages as any[];

describe("AI bots (BT-6)", () => {
  it("stores the owner's key wrapped, checks it first, and never returns it", async () => {
    const id = await aiBot();
    expect(checks).toEqual([KEY]);
    const got = await call("GET", `/v1/bots/${id}/ai`, OWNER);
    expect(got.json.data.ai.key).toEqual({ last4: "WXYZ" });
    expect(JSON.stringify(got.json)).not.toContain("sk-ant");
    const row = db.prepare("SELECT key_ciphertext, key_iv FROM bots_ai").get() as { key_ciphertext: string; key_iv: string };
    expect(row.key_ciphertext).not.toContain("sk-ant");
    // Bound to the bot: it opens for this bot and not another.
    const uuid = id.slice(4).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
    expect(await unwrapApiKey(SECRET, uuid, { ciphertext: row.key_ciphertext, iv: row.key_iv })).toBe(KEY);
    await expect(unwrapApiKey(SECRET, "another-bot", { ciphertext: row.key_ciphertext, iv: row.key_iv })).rejects.toBeDefined();
    // Someone else can't read or set it.
    expect((await call("GET", `/v1/bots/${id}/ai`, ASHA)).status).toBe(404);
  });

  it("refuses a key that isn't one, or that Anthropic refuses", async () => {
    const id = await aiBot();
    expect((await call("PUT", `/v1/bots/${id}/ai/key`, OWNER, { apiKey: "hunter2" })).status).toBe(422);
    expect((await call("PUT", `/v1/bots/${id}/ai/key`, OWNER, { apiKey: `sk-ant-${"y".repeat(30)}BAD!` })).status).toBe(422);
  });

  it("answers a person with Claude: persona, cached knowledge, memory, effort, fallbacks, streamed into one message", async () => {
    const id = await aiBot();
    script = { chunks: ["We open ", "9am to 5pm."] };
    await call("POST", `/v1/bots/chats/${id}/messages`, ASHA, { text: "When do you open?" });
    expect(requests).toHaveLength(1);
    const { apiKey, params } = requests[0];
    expect(apiKey).toBe(KEY);
    expect(params).toMatchObject({
      model: "claude-opus-5-5",
      max_tokens: 4096,
      thinking: { type: "adaptive" },
      output_config: { effort: "low" },
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      messages: [{ role: "user", content: "When do you open?" }],
    });
    expect(params.system[0].text).toContain("You answer questions about Harbour Street's opening hours.");
    expect(params.system[1]).toMatchObject({ cache_control: { type: "ephemeral" } });
    expect(params.system[1].text).toContain("We open 9am to 5pm");

    const chat = await messages(id);
    expect(chat.map((m) => [m.from, m.text])).toEqual([
      ["user", "When do you open?"],
      ["bot", "We open 9am to 5pm."],
    ]);
    // A reply that grew by edits isn't marked edited.
    expect(chat[1].editedAt).toBeUndefined();
    // An AI bot answers itself: nothing waits in its inbox.
    const list = await call("GET", "/v1/bots/chats", ASHA);
    expect(list.json.data.chats[0]).toMatchObject({ lastText: "We open 9am to 5pm.", lastFrom: "bot" });
  });

  it("BT-9: shows typing while Claude thinks, with no placeholder message, and stops when the reply appears", async () => {
    const id = await aiBot();
    let whileThinking: any = null;
    script = {
      chunks: ["Nine ", "to five."],
      // What the person's screen is told before the first word.
      thinking: async () => {
        whileThinking = (await call("GET", `/v1/bots/chats/${id}/messages?since=0&signal=0`, ASHA)).json.data;
      },
    };
    await call("POST", `/v1/bots/chats/${id}/messages`, ASHA, { text: "Hours?" });
    expect(whileThinking.messages.map((m: any) => [m.from, m.text])).toEqual([["user", "Hours?"]]);
    expect(whileThinking.signals).toHaveLength(1);
    expect(whileThinking.signals[0]).toMatchObject({ kind: "typing" });
    expect(whileThinking.signals[0].remainingMs).toBeGreaterThan(0);
    expect(whileThinking.signals[0].remainingMs).toBeLessThanOrEqual(5000);

    // The reply is there: one message, and a first look no longer says typing.
    const after = (await call("GET", `/v1/bots/chats/${id}/messages`, ASHA)).json.data;
    expect(after.messages.map((m: any) => [m.from, m.text])).toEqual([
      ["user", "Hours?"],
      ["bot", "Nine to five."],
    ]);
    expect(after.signals).toEqual([]);

    // A turn that fails still ends typing, with the message that says so.
    script = { throws: new Error("network") };
    await call("POST", `/v1/bots/chats/${id}/messages`, ASHA, { text: "Again?" });
    const failed = (await call("GET", `/v1/bots/chats/${id}/messages`, ASHA)).json.data;
    expect(failed.messages.at(-1)).toMatchObject({ from: "bot", text: "The bot is unavailable right now. Try again later." });
    expect(failed.signals).toEqual([]);
  });

  it("remembers the chat, up to memoryTurns, as alternating turns", async () => {
    const id = await aiBot({ memoryTurns: 3 });
    script = { chunks: ["First answer"] };
    await call("POST", `/v1/bots/chats/${id}/messages`, ASHA, { text: "one" });
    script = { chunks: ["Second answer"] };
    await call("POST", `/v1/bots/chats/${id}/messages`, ASHA, { text: "two" });
    expect(requests[1].params.messages).toEqual([
      { role: "user", content: "one" },
      { role: "assistant", content: "First answer" },
      { role: "user", content: "two" },
    ]);
  });

  it("greets /start with the greeting, without calling Claude", async () => {
    const id = await aiBot({ greeting: "Hi! Ask me when we're open." });
    await call("POST", `/v1/bots/chats/${id}/start`, ASHA, {});
    expect(requests).toHaveLength(0);
    expect((await messages(id)).map((m) => m.text)).toEqual(["/start", "Hi! Ask me when we're open."]);
  });

  it("says so when Claude declines, and when it fails, and keeps the error for Studio", async () => {
    const id = await aiBot();
    script = { chunks: [], stop: "refusal" };
    await call("POST", `/v1/bots/chats/${id}/messages`, ASHA, { text: "something it won't do" });
    expect((await messages(id)).at(-1).text).toBe("I can't help with that.");

    script = { throws: new Error("socket hang up") };
    await call("POST", `/v1/bots/chats/${id}/messages`, ASHA, { text: "hello?" });
    expect((await messages(id)).at(-1).text).toBe("The bot is unavailable right now. Try again later.");
    expect((await call("GET", `/v1/bots/${id}/ai`, OWNER)).json.data.ai.lastError).toBe("Couldn't reach Anthropic.");
  });

  it("without a key, says it isn't set up yet", async () => {
    const made = await call("POST", "/v1/bots", OWNER, { username: "BareBot", displayName: "Bare", kind: "ai" });
    const id = made.json.data.bot.id;
    await call("POST", `/v1/bots/chats/${id}/messages`, ASHA, { text: "hi" });
    expect((await messages(id)).at(-1).text).toBe("This bot isn't set up yet.");
    expect(requests).toHaveLength(0);
  });

  it("uses no fallbacks on Haiku, which has none", async () => {
    const id = await aiBot({ model: "claude-haiku-5-5", effort: "medium" });
    await call("POST", `/v1/bots/chats/${id}/messages`, ASHA, { text: "hi" });
    expect(requests[0].params.fallbacks).toBeUndefined();
    expect(requests[0].params.betas).toBeUndefined();
    expect(requests[0].params.output_config).toEqual({ effort: "medium" });
  });

  it("refuses settings out of bounds", async () => {
    const id = await aiBot();
    for (const bad of [{ model: "gpt-5" }, { effort: "max" }, { memoryTurns: 101 }, { knowledge: "k".repeat(200_001) }]) {
      expect((await call("PUT", `/v1/bots/${id}/ai`, OWNER, { ...bad })).status).toBe(422);
    }
  });

  it("the playground runs the same turn for the owner", async () => {
    const id = await aiBot();
    script = { chunks: ["Saturday too."] };
    const tried = await call("POST", `/v1/bots/${id}/ai/playground`, OWNER, { messages: [{ from: "user", text: "Open Saturday?" }] });
    expect(tried.json.data.reply).toBe("Saturday too.");
    expect(requests[0].params.messages).toEqual([{ role: "user", content: "Open Saturday?" }]);
    expect((await call("POST", `/v1/bots/${id}/ai/playground`, ASHA, { messages: [{ from: "user", text: "x" }] })).status).toBe(404);
  });

  it("wraps with AES-GCM: a fresh IV each time", async () => {
    const a = await wrapApiKey(SECRET, "bot", KEY);
    const b = await wrapApiKey(SECRET, "bot", KEY);
    expect(a.iv).not.toBe(b.iv);
    expect(a.ciphertext).not.toBe(b.ciphertext);
    expect(a.last4).toBe("WXYZ");
  });
});

describe("a poll since a revision", () => {
  it("returns edits and deletes as well as new messages", async () => {
    const chats = env.BOT_CHAT as unknown as FakeNamespace<BotChat>;
    const chat = chats.instance("bot-1:usr_1");
    const post = (path: string, body: unknown) => chat.fetch(new Request(`https://bot-chat.internal${path}`, { method: "POST", body: JSON.stringify(body) }));
    await post("/append", { sender: "user", text: "hi" });
    await post("/append", { sender: "bot", text: "…" });
    const read = async (q: string) => (await (await chat.fetch(new Request(`https://bot-chat.internal/messages?${q}`))).json()) as any;
    const before = (await read("")).rev;
    await post("/edit", { id: 2, text: "Hello!", quiet: true });
    await post("/delete", { id: 2 });
    const since = await read(`since=${before}`);
    expect(since.messages.map((m: any) => [m.id, m.deleted ?? false])).toEqual([[2, true]]);
    expect((await read("")).messages.map((m: any) => m.id)).toEqual([1]);
  });
});
