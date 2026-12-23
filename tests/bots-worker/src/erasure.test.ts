/// <reference types="@cloudflare/workers-types" />
/**
 * Deleting a bot erases it (up-hardening HD-9): every row about it, every
 * chat's messages, its webhook and the webhook's secret. Bounded and
 * resumable: a request clears a set number of chats and the scheduled sweep
 * clears the rest. Over SQLite with every migration, and the real objects.
 */
import type { DatabaseSync } from "node:sqlite";
import { route } from "@bots-worker/router";
import { BotChat, BotInbox } from "@bots-worker/objects";
import type { Env } from "@bots-worker/env";
import { sweepRetiredBots } from "../../../apps/bots-worker/src/scheduled";
import { DELETE_BOT_CHATS_PER_REQUEST } from "../../../apps/bots-worker/src/handlers/registry";
import { ERASE_CALLS_PER_REQUEST } from "../../../apps/bots-worker/src/handlers/account";
import { inboxStub } from "../../../apps/bots-worker/src/handlers/chats";
import { INBOX_ORIGIN } from "@bots-worker/objects";
import { FakeNamespace, d1, migrated } from "./harness";

const ALICE = "usr_000000000000000000000000000000a1";
const BEN = "usr_000000000000000000000000000000b2";
const CARA = "usr_000000000000000000000000000000c3";
const person = (n: number) => `usr_${n.toString(16).padStart(32, "0")}`;

let db: DatabaseSync;
let env: Env;
let chats: FakeNamespace<BotChat>;
let inboxes: FakeNamespace<BotInbox>;

// A webhook is set in these tests; nothing here may reach the network.
const realFetch = globalThis.fetch;
let webhookCalls = 0;
afterEach(() => {
  globalThis.fetch = realFetch;
});

beforeEach(() => {
  webhookCalls = 0;
  globalThis.fetch = (async () => {
    webhookCalls += 1;
    return new Response("ok");
  }) as typeof fetch;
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

async function call(method: string, path: string, who: string, body?: unknown) {
  const headers: Record<string, string> = { "x-actor-subject-id": who, "x-actor-subject-type": "user" };
  if (body !== undefined) headers["content-type"] = "application/json";
  const response = await route(
    new Request(`https://bots.internal${path}`, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) }),
    env,
    { phonesOf: async () => [] },
  );
  return { status: response.status, json: (await response.json()) as any };
}

async function makeBot(owner: string, username: string) {
  const made = await call("POST", "/v1/bots", owner, { username, displayName: username, kind: "code" });
  expect(made.status).toBe(201);
  return made.json.data.bot.id as string;
}

const uuid = (publicId: string) => (db.prepare("SELECT id FROM bots_bots WHERE replace(id, '-', '') = ?").get(publicId.replace(/^bot_/, "")) as { id: string }).id;
const count = (table: string, botId: string) => (db.prepare(`SELECT count(*) AS n FROM ${table} WHERE bot_id = ?`).get(botId) as { n: number }).n;
const messages = async (botId: string, who: string) => (await call("GET", `/v1/bots/chats/${botId}/messages`, who)).json.data?.messages as unknown[] | undefined;
const webhook = async (botId: string) =>
  ((await (await inboxStub(env.BOT_INBOX!, botId).fetch(`${INBOX_ORIGIN}/webhook`)).json()) as { webhook: { url?: string } | null }).webhook;

/** Everything a configured AI bot keeps: persona, knowledge, a wrapped key, a tool connection, an access list, limits, a block, a report, a webhook. */
async function configure(publicId: string): Promise<string> {
  const id = uuid(publicId);
  const at = "2026-12-23T10:00:00.000Z";
  db.prepare("INSERT INTO bots_ai (bot_id, system_prompt, knowledge, key_ciphertext, key_iv, updated_at) VALUES (?, 'be kind', 'the price list', 'wrapped-key', 'iv', ?)").run(id, at);
  db.prepare("INSERT INTO bots_mcp (id, bot_id, name, url, auth_ciphertext, auth_iv, created_at, updated_at) VALUES ('mcp_1', ?, 'crm', 'https://mcp.example.com', 'wrapped-token', 'iv', ?, ?)").run(id, at, at);
  db.prepare("INSERT INTO bots_access (bot_id, phone_e164, created_at) VALUES (?, '+447700900123', ?)").run(id, at);
  db.prepare("INSERT INTO bots_limits (bot_id, per_minute, per_day) VALUES (?, 5, 50)").run(id);
  db.prepare("INSERT INTO bots_blocks (bot_id, user_id, created_at) VALUES (?, ?, ?)").run(id, CARA, at);
  db.prepare("INSERT INTO bots_reports (id, bot_id, user_id, reason, created_at) VALUES ('rep_1', ?, ?, 'spam', ?)").run(id, CARA, at);
  await inboxStub(env.BOT_INBOX!, id).fetch(`${INBOX_ORIGIN}/webhook`, {
    method: "PUT",
    body: JSON.stringify({ url: "https://hooks.example.com/bot", secret: "hook-secret" }),
  });
  return id;
}

const KEPT_WITH_A_BOT = ["bots_commands", "bots_ai", "bots_mcp", "bots_access", "bots_limits", "bots_blocks", "bots_reports", "bots_chats"];

describe("HD-9: deleting a bot erases it", () => {
  it("removes its settings, wrapped keys and tokens, access list, limits, blocks, reports, chats, messages and webhook", async () => {
    const bot = await makeBot(ALICE, "AliceHelperBot");
    const other = await makeBot(CARA, "CaraNewsBot");
    const id = await configure(bot);
    await call("PUT", `/v1/bots/${bot}/commands`, ALICE, { commands: [{ command: "start", description: "Begin" }] });
    await call("POST", `/v1/bots/chats/${bot}/start`, BEN, {});
    await call("POST", `/v1/bots/chats/${bot}/messages`, BEN, { text: "something private" });
    await call("POST", `/v1/bots/chats/${other}/start`, BEN, {});
    await call("POST", `/v1/bots/chats/${other}/messages`, BEN, { text: "to cara's bot" });
    expect((await webhook(id))?.url).toBe("https://hooks.example.com/bot");
    expect(count("bots_ai", id)).toBe(1);

    const res = await call("DELETE", `/v1/bots/${bot}`, ALICE);
    expect(res.status).toBe(200);
    expect(res.json.data).toEqual({ deleted: true, pending: false });

    for (const table of KEPT_WITH_A_BOT) expect([table, count(table, id)]).toEqual([table, 0]);
    const row = db.prepare("SELECT * FROM bots_bots WHERE id = ?").get(id) as Record<string, unknown>;
    expect(row).toMatchObject({ status: "deleted", username: "deleted", display_name: "Deleted bot", about: "", description: "" });
    const everything = JSON.stringify(db.prepare("SELECT * FROM bots_bots").all());
    expect(everything).not.toContain("AliceHelperBot");
    // Nothing of it is left in any table, in any column.
    for (const secret of ["wrapped-key", "wrapped-token", "the price list", "be kind", "+447700900123"]) {
      for (const table of KEPT_WITH_A_BOT) {
        expect(JSON.stringify(db.prepare(`SELECT * FROM ${table}`).all())).not.toContain(secret);
      }
    }
    // The chat's messages and the webhook, in the objects.
    expect(await webhook(id)).toBeNull();
    expect(inboxes.alarms.get(id) ?? null).toBeNull();
    expect((await call("GET", `/v1/bots/chats/${bot}/messages`, BEN)).status).toBe(404);
    expect((await call("GET", "/v1/bots/by-username/AliceHelperBot", BEN)).status).toBe(404);

    // And nothing is delivered to the webhook once the bot is gone.
    const before = webhookCalls;
    await call("POST", `/v1/bots/chats/${bot}/messages`, BEN, { text: "anyone there?" });
    expect(webhookCalls).toBe(before);

    // Cara's bot, and Ben's chat with it, are untouched.
    expect((await messages(other, BEN))!.length).toBeGreaterThan(0);
    expect(count("bots_chats", uuid(other))).toBe(1);
  });

  it("only its owner can delete it, and a second delete finds nothing", async () => {
    const bot = await makeBot(ALICE, "AliceHelperBot");
    const id = await configure(bot);
    expect((await call("DELETE", `/v1/bots/${bot}`, BEN)).status).toBe(404);
    expect(count("bots_ai", id)).toBe(1);
    expect((await call("DELETE", `/v1/bots/${bot}`, ALICE)).status).toBe(200);
    expect((await call("DELETE", `/v1/bots/${bot}`, ALICE)).status).toBe(404);
  });

  it("with more chats than one request clears, says so; the bot is already unusable and the sweep finishes", async () => {
    const bot = await makeBot(ALICE, "BusyBot");
    const id = await configure(bot);
    const total = DELETE_BOT_CHATS_PER_REQUEST + 130;
    const insert = db.prepare("INSERT INTO bots_chats (bot_id, user_id, chat_number, started_at, last_message_at) VALUES (?, ?, ?, ?, ?)");
    for (let i = 0; i < total; i++) insert.run(id, person(i + 1), 1000 + i, "2026-12-23T10:00:00.000Z", "2026-12-23T10:00:00.000Z");

    const res = await call("DELETE", `/v1/bots/${bot}`, ALICE);
    expect(res.json.data).toEqual({ deleted: true, pending: true });
    expect(count("bots_chats", id)).toBe(130);
    // Retired at once, whatever is still to clear.
    for (const table of ["bots_ai", "bots_mcp", "bots_access", "bots_limits", "bots_blocks", "bots_reports"]) expect(count(table, id)).toBe(0);
    expect((await call("GET", "/v1/bots/by-username/BusyBot", BEN)).status).toBe(404);

    expect(await sweepRetiredBots(env)).toBe(130);
    expect(count("bots_chats", id)).toBe(0);
    expect(await sweepRetiredBots(env)).toBe(0);
  });

  it("the sweep erases what a bot deleted before HD-9 left behind", async () => {
    const bot = await makeBot(ALICE, "OldBot");
    const id = await configure(bot);
    await call("POST", `/v1/bots/chats/${bot}/start`, BEN, {});
    // As deleting used to leave it: marked deleted, the name freed, the rest in place.
    db.prepare("UPDATE bots_bots SET status = 'deleted', username_lower = 'deleted:' || id, token_hash = 'deleted:' || id WHERE id = ?").run(id);
    expect(count("bots_ai", id)).toBe(1);

    await sweepRetiredBots(env);

    for (const table of KEPT_WITH_A_BOT) expect([table, count(table, id)]).toEqual([table, 0]);
    expect(JSON.stringify(await webhook(id))).not.toContain("hooks.example.com");
    expect(JSON.stringify(db.prepare("SELECT * FROM bots_bots WHERE id = ?").get(id))).not.toContain("OldBot");
    expect(await sweepRetiredBots(env)).toBe(0);
  });
});

describe("HD-9: deleting an account erases the bots it owned, deleted ones included", () => {
  it("erases a bot the person had already deleted the old way", async () => {
    const bot = await makeBot(ALICE, "OldBot");
    const id = await configure(bot);
    await call("POST", `/v1/bots/chats/${bot}/start`, BEN, {});
    db.prepare("UPDATE bots_bots SET status = 'deleted', username_lower = 'deleted:' || id, token_hash = 'deleted:' || id WHERE id = ?").run(id);

    const res = await call("DELETE", "/v1/me/bots-data", ALICE);
    expect(res.status).toBe(200);
    expect(res.json.data).toEqual({ bots: 1, chats: 0 });
    for (const table of KEPT_WITH_A_BOT) expect([table, count(table, id)]).toEqual([table, 0]);
    expect(JSON.stringify(await webhook(id))).not.toContain("hook-secret");
  });

  it("is bounded and resumable: it answers 503 with work left, keeps what it did, and finishes when asked again", async () => {
    const bot = await makeBot(ALICE, "BusyBot");
    const id = uuid(bot);
    const total = ERASE_CALLS_PER_REQUEST + 120;
    const insert = db.prepare("INSERT INTO bots_chats (bot_id, user_id, chat_number, started_at, last_message_at) VALUES (?, ?, ?, ?, ?)");
    for (let i = 0; i < total; i++) insert.run(id, person(i + 1), 1000 + i, "2026-12-23T10:00:00.000Z", "2026-12-23T10:00:00.000Z");

    const first = await call("DELETE", "/v1/me/bots-data", ALICE);
    expect(first.status).toBe(503);
    const left = count("bots_chats", id);
    expect(left).toBeGreaterThan(0);
    expect(left).toBeLessThanOrEqual(total - (ERASE_CALLS_PER_REQUEST - 60));
    // Already retired: nobody can use it meanwhile.
    expect((await call("GET", "/v1/bots/by-username/BusyBot", BEN)).status).toBe(404);

    let status = 503;
    for (let i = 0; i < 5 && status === 503; i++) status = (await call("DELETE", "/v1/me/bots-data", ALICE)).status;
    expect(status).toBe(200);
    expect(count("bots_chats", id)).toBe(0);
  });

  it("a person with more chats than a request clears is finished over several requests", async () => {
    const insertBot = db.prepare(
      "INSERT INTO bots_bots (id, number, owner_user_id, username, username_lower, display_name, token_hash, status, created_at, updated_at) SELECT ?, ?, ?, ?, ?, ?, ?, 'active', ?, ? ",
    );
    const insertChat = db.prepare("INSERT INTO bots_chats (bot_id, user_id, chat_number, started_at, last_message_at) VALUES (?, ?, ?, ?, ?)");
    const at = "2026-12-23T10:00:00.000Z";
    const total = ERASE_CALLS_PER_REQUEST + 40;
    for (let i = 0; i < total; i++) {
      const id = `00000000-0000-4000-8000-${i.toString(16).padStart(12, "0")}`;
      insertBot.run(id, 2_000_000_000 + i, CARA, `Bot${i}Bot`, `bot${i}bot`, `Bot ${i}`, `hash${i}`, at, at);
      insertChat.run(id, ALICE, 5000 + i, at, at);
    }
    expect((await call("DELETE", "/v1/me/bots-data", ALICE)).status).toBe(503);
    expect((db.prepare("SELECT count(*) AS n FROM bots_chats WHERE user_id = ?").get(ALICE) as { n: number }).n).toBe(40);
    const second = await call("DELETE", "/v1/me/bots-data", ALICE);
    expect(second.status).toBe(200);
    expect(second.json.data).toEqual({ bots: 0, chats: 40 });
    // Cara's bots are all still there.
    expect((db.prepare("SELECT count(*) AS n FROM bots_bots WHERE owner_user_id = ? AND status = 'active'").get(CARA) as { n: number }).n).toBe(total);
  });
});
