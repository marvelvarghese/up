/// <reference types="@cloudflare/workers-types" />
/**
 * Account deletion (up-bots BT-8): DELETE /v1/me/bots-data erases the bots a
 * person owns (every chat with them, their queued updates, every row about
 * them but the number), the person's chats with other people's bots, and
 * their blocks and reports; it leaves everyone else's bots alone.
 */
import type { DatabaseSync } from "node:sqlite";
import { route } from "@bots-worker/router";
import { BotChat, BotInbox } from "@bots-worker/objects";
import type { Env } from "@bots-worker/env";
import { FakeNamespace, d1, migrated } from "./harness";

const ALICE = "usr_000000000000000000000000000000a1";
const BEN = "usr_000000000000000000000000000000b2";
const CARA = "usr_000000000000000000000000000000c3";

let db: DatabaseSync;
let env: Env;

beforeEach(() => {
  db = migrated();
  env = {
    PLATFORM_DB: d1(db) as unknown as D1Database,
    BOT_CHAT: new FakeNamespace((state) => new BotChat(state)) as unknown as DurableObjectNamespace,
    BOT_INBOX: new FakeNamespace((state) => new BotInbox(state)) as unknown as DurableObjectNamespace,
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

async function messages(botId: string, who: string) {
  return (await call("GET", `/v1/bots/chats/${botId}/messages`, who)).json.data.messages as unknown[];
}

describe("DELETE /v1/me/bots-data (BT-8)", () => {
  it("erases what Alice owns and what she said, and nothing of Cara's", async () => {
    const alices = await makeBot(ALICE, "AliceHelperBot");
    const caras = await makeBot(CARA, "CaraNewsBot");
    // Ben talks to Alice's bot; Alice talks to, blocks and reports Cara's.
    await call("POST", `/v1/bots/chats/${alices}/start`, BEN, {});
    await call("POST", `/v1/bots/chats/${alices}/messages`, BEN, { text: "hi alice's bot" });
    await call("POST", `/v1/bots/chats/${caras}/start`, ALICE, {});
    await call("POST", `/v1/bots/chats/${caras}/messages`, ALICE, { text: "my secret question" });
    await call("POST", `/v1/bots/chats/${caras}/block`, ALICE);
    await call("POST", `/v1/bots/chats/${caras}/report`, ALICE, { reason: "spam" });
    // Cara's bot has another person's chat, which stays.
    await call("POST", `/v1/bots/chats/${caras}/start`, BEN, {});
    expect(await messages(alices, BEN)).not.toHaveLength(0);

    const res = await call("DELETE", "/v1/me/bots-data", ALICE);
    expect(res.status).toBe(200);
    expect(res.json.data).toEqual({ bots: 1, chats: 1 });

    const alicesRow = db.prepare("SELECT * FROM bots_bots WHERE id = ?").get(alices.replace(/^bot_/, "")) ??
      db.prepare("SELECT * FROM bots_bots WHERE owner_user_id = ?").get(ALICE);
    expect(alicesRow).toMatchObject({ status: "deleted", display_name: "Deleted bot", about: "", description: "" });
    expect(JSON.stringify(alicesRow)).not.toContain("AliceHelperBot");
    expect((await call("GET", "/v1/bots/by-username/AliceHelperBot", BEN)).status).toBe(404);

    // Ben's chat with Alice's bot is gone, messages and all.
    expect(db.prepare("SELECT count(*) AS n FROM bots_chats WHERE user_id = ?").get(BEN)).toEqual({ n: 1 });
    // Alice's chat with Cara's bot: no row, no messages; her block and report gone.
    for (const table of ["bots_chats", "bots_blocks", "bots_reports"]) {
      expect(db.prepare(`SELECT count(*) AS n FROM ${table} WHERE user_id = ?`).get(ALICE)).toEqual({ n: 0 });
    }
    expect(await messages(caras, ALICE)).toHaveLength(0);
    // Cara's bot and Ben's chat with it are untouched.
    expect((await call("GET", "/v1/bots/by-username/CaraNewsBot", BEN)).status).toBe(200);
    expect(await messages(caras, BEN)).not.toHaveLength(0);

    // Asked again (a retry after a failure part-way), it's done already.
    expect((await call("DELETE", "/v1/me/bots-data", ALICE)).json.data).toEqual({ bots: 0, chats: 0 });
  });

  it("is DELETE only, for a signed-in person", async () => {
    expect((await call("GET", "/v1/me/bots-data", ALICE)).status).toBe(405);
    const anonymous = await route(new Request("https://bots.internal/v1/me/bots-data", { method: "DELETE" }), env, {});
    expect(anonymous.status).toBe(401);
  });
});
