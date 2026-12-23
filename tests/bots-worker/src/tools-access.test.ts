/// <reference types="@cloudflare/workers-types" />
/**
 * Tools and limits (up-bots BT-7): MCP connections restricted to allowed
 * tools (and the request to Claude carrying only those), presets that start
 * read-only, server tokens wrapped; bots open only to listed numbers;
 * per-person limits; a person blocking and reporting a bot.
 */
import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { route } from "@bots-worker/router";
import { BotChat, BotInbox } from "@bots-worker/objects";
import type { Env } from "@bots-worker/env";
import { FakeNamespace, d1, migrated } from "./harness";

const OWNER = "usr_000000000000000000000000000000a1";
const ASHA = "usr_000000000000000000000000000000b2";
const BEN = "usr_000000000000000000000000000000c3";
const KEY = `sk-ant-api03-${"k".repeat(40)}`;
const ASHA_PHONE = "+447700900123";

let db: DatabaseSync;
let env: Env;
let requests: any[];
let mcpCalls: { url: string; auth: string | null; body: any }[];
let deferred: Promise<unknown>[];

const TOOLS = [
  { name: "search_docs", description: "Search", annotations: { readOnlyHint: true } },
  { name: "read_page", description: "Read" },
  { name: "create_issue", description: "Write" },
  { name: "delete_repo", description: "Danger", annotations: { readOnlyHint: true } },
];

/** An MCP server over streamable HTTP, answering in an event stream. */
async function mcpServer(url: string, init: RequestInit): Promise<Response> {
  const body = JSON.parse(init.body as string);
  const auth = new Headers(init.headers).get("authorization");
  mcpCalls.push({ url, auth, body });
  if (body.method === "notifications/initialized") return new Response(null, { status: 202 });
  const result = body.method === "initialize" ? { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "fake" } } : { tools: TOOLS };
  return new Response(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: body.id, result })}\n\n`, {
    headers: { "content-type": "text/event-stream", "mcp-session-id": "s1" },
  });
}

function fakeClient() {
  return {
    beta: {
      messages: {
        stream(params: any) {
          requests.push(params);
          return {
            async *[Symbol.asyncIterator]() {
              yield { type: "content_block_delta", delta: { type: "text_delta", text: "ok" } };
            },
            async finalMessage() {
              return { stop_reason: "end_turn", content: [{ type: "text", text: "ok" }] };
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
  mcpCalls = [];
  deferred = [];
  env = {
    PLATFORM_DB: d1(db) as unknown as D1Database,
    BOT_CHAT: new FakeNamespace((state) => new BotChat(state)) as unknown as DurableObjectNamespace,
    BOT_INBOX: new FakeNamespace((state) => new BotInbox(state)) as unknown as DurableObjectNamespace,
    BOT_SECRETS_KEY: randomBytes(32).toString("base64"),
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
      checkKey: async () => "ok",
      defer: (work) => deferred.push(work),
      phonesOf: async (userId) => (userId === ASHA ? [ASHA_PHONE] : []),
      mcpFetch: mcpServer as unknown as typeof fetch,
    },
  );
  await Promise.all(deferred.splice(0));
  return { status: response.status, json: (await response.json()) as any };
}

async function bot(kind: "ai" | "code" = "ai") {
  const made = await call("POST", "/v1/bots", OWNER, { username: kind === "ai" ? "DocsBot" : "CodeBot", displayName: "Docs", kind });
  const id = made.json.data.bot.id as string;
  const token = made.json.data.token as string;
  if (kind === "ai") {
    await call("PUT", `/v1/bots/${id}/ai`, OWNER, { model: "claude-opus-5-5", effort: "low" });
    await call("PUT", `/v1/bots/${id}/ai/key`, OWNER, { apiKey: KEY });
  }
  return { id, token };
}

describe("MCP connections (BT-7)", () => {
  it("adds a preset, lists its tools with the read-only ones marked, and stores the token wrapped", async () => {
    const { id } = await bot();
    const added = await call("POST", `/v1/bots/${id}/mcp`, OWNER, { preset: "github", token: "ghp_secret_token_value" });
    expect(added.status).toBe(201);
    const connection = added.json.data.connection;
    expect(connection).toMatchObject({ name: "GitHub", url: "https://api.githubcopilot.com/mcp/", preset: "github", hasToken: true, allowedTools: [] });
    expect(JSON.stringify(db.prepare("SELECT * FROM bots_mcp").all())).not.toContain("ghp_secret");

    const listed = await call("POST", `/v1/bots/${id}/mcp/${connection.id}/tools`, OWNER);
    expect(listed.json.data.tools.map((t: any) => [t.name, t.readOnly])).toEqual([
      ["search_docs", true],
      ["read_page", true],
      ["create_issue", false],
      // A server's read-only hint doesn't make a destructive-sounding tool read-only.
      ["delete_repo", false],
    ]);
    expect(mcpCalls.map((c) => c.body.method)).toEqual(["initialize", "notifications/initialized", "tools/list"]);
    expect(mcpCalls[0]!.auth).toBe("Bearer ghp_secret_token_value");

    const listedAll = await call("GET", `/v1/bots/${id}/mcp`, OWNER);
    expect(JSON.stringify(listedAll.json)).not.toContain("ghp_secret");
    expect(listedAll.json.data.presets.map((p: any) => p.id)).toEqual(["deepwiki", "cloudflare-docs", "github"]);
  });

  it("the reply's request carries only the allowed tools, each server's toolset defaulting to off", async () => {
    const { id } = await bot();
    const a = (await call("POST", `/v1/bots/${id}/mcp`, OWNER, { preset: "deepwiki", allowedTools: ["read_page", "search_docs"] })).json.data.connection;
    await call("POST", `/v1/bots/${id}/mcp`, OWNER, { name: "Off", url: "https://mcp.example.com/mcp", allowedTools: [] });
    await call("POST", `/v1/bots/${id}/mcp`, OWNER, { name: "Disabled", url: "https://other.example.com/mcp", allowedTools: ["x"] });
    const disabled = (await call("GET", `/v1/bots/${id}/mcp`, OWNER)).json.data.connections.find((c: any) => c.name === "Disabled");
    await call("PATCH", `/v1/bots/${id}/mcp/${disabled.id}`, OWNER, { enabled: false });

    await call("POST", `/v1/bots/chats/${id}/messages`, ASHA, { text: "what does the README say?" });
    const params = requests[0];
    expect(params.betas).toEqual(["server-side-fallback-2026-07-01", "mcp-client-2025-11-20"]);
    expect(params.mcp_servers).toEqual([{ type: "url", url: "https://mcp.deepwiki.com/mcp", name: "deepwiki" }]);
    expect(params.tools).toEqual([
      { type: "mcp_toolset", mcp_server_name: "deepwiki", default_config: { enabled: false }, configs: { read_page: { enabled: true }, search_docs: { enabled: true } } },
    ]);
    expect(a.allowedTools).toEqual(["read_page", "search_docs"]);
  });

  it("refuses private addresses, bad tool names, and a sixth connection", async () => {
    const { id } = await bot();
    expect((await call("POST", `/v1/bots/${id}/mcp`, OWNER, { name: "Local", url: "https://localhost/mcp" })).status).toBe(422);
    expect((await call("POST", `/v1/bots/${id}/mcp`, OWNER, { name: "X", url: "http://mcp.example.com/mcp" })).status).toBe(422);
    expect((await call("POST", `/v1/bots/${id}/mcp`, OWNER, { name: "Y", url: "https://mcp.example.com/mcp", allowedTools: ["bad name"] })).status).toBe(422);
    for (let i = 0; i < 5; i++) {
      expect((await call("POST", `/v1/bots/${id}/mcp`, OWNER, { name: `S${i}`, url: `https://s${i}.example.com/mcp` })).status).toBe(201);
    }
    expect((await call("POST", `/v1/bots/${id}/mcp`, OWNER, { name: "S5", url: "https://s5.example.com/mcp" })).status).toBe(409);
    expect((await call("GET", `/v1/bots/${id}/mcp`, ASHA)).status).toBe(404);
  });
});

describe("who may use a bot, and how much (BT-7)", () => {
  it("HD-9: an access list longer than a statement can bind is saved, trimmed and replaced whole", async () => {
    const { id } = await bot();
    const numbers = (from: number, n: number) => Array.from({ length: n }, (_, i) => `+4477009${String(10000 + from + i).slice(1)}0`.slice(0, 13));
    const first = numbers(0, 150);
    const set = await call("PUT", `/v1/bots/${id}/access`, OWNER, { access: "listed", phones: first, perMinute: 10, perDay: 200 });
    expect(set.status).toBe(200);
    expect((db.prepare("SELECT count(*) AS n FROM bots_access").get() as { n: number }).n).toBe(150);

    // Keep the last fifty, add a hundred and ten new ones.
    const second = [...first.slice(100), ...numbers(500, 110)];
    expect((await call("PUT", `/v1/bots/${id}/access`, OWNER, { access: "listed", phones: second, perMinute: 10, perDay: 200 })).status).toBe(200);
    const stored = (db.prepare("SELECT phone_e164 FROM bots_access ORDER BY phone_e164").all() as { phone_e164: string }[]).map((r) => r.phone_e164);
    expect(stored).toEqual([...second].sort());
  });

  it("a listed bot answers only the listed numbers (and its owner), linking the account on first use", async () => {
    const { id } = await bot();
    const set = await call("PUT", `/v1/bots/${id}/access`, OWNER, { access: "listed", phones: ["+44 7700 900123"], perMinute: 10, perDay: 200 });
    expect(set.json.data).toEqual({ access: "listed", phones: [ASHA_PHONE], perMinute: 10, perDay: 200 });

    expect((await call("POST", `/v1/bots/chats/${id}/messages`, ASHA, { text: "hi" })).status).toBe(201);
    const ben = await call("POST", `/v1/bots/chats/${id}/messages`, BEN, { text: "hi" });
    expect([ben.status, ben.json.error.code]).toEqual([403, "bot_private"]);
    expect((await call("POST", `/v1/bots/chats/${id}/messages`, OWNER, { text: "testing my own bot" })).status).toBe(201);
    expect(db.prepare("SELECT user_id FROM bots_access").get()).toEqual({ user_id: ASHA });

    // Back to everyone.
    await call("PUT", `/v1/bots/${id}/access`, OWNER, { access: "everyone", phones: [] });
    expect((await call("POST", `/v1/bots/chats/${id}/messages`, BEN, { text: "hi" })).status).toBe(201);
  });

  it("limits how much one person sends, not the owner", async () => {
    const { id } = await bot("code");
    await call("PUT", `/v1/bots/${id}/access`, OWNER, { access: "everyone", phones: [], perMinute: 2, perDay: 100 });
    expect((await call("POST", `/v1/bots/chats/${id}/messages`, ASHA, { text: "1" })).status).toBe(201);
    expect((await call("POST", `/v1/bots/chats/${id}/messages`, ASHA, { text: "2" })).status).toBe(201);
    const third = await call("POST", `/v1/bots/chats/${id}/messages`, ASHA, { text: "3" });
    expect([third.status, third.json.error.code]).toEqual([429, "rate_limited"]);
    expect((await call("POST", `/v1/bots/chats/${id}/messages`, BEN, { text: "1" })).status).toBe(201);
    for (let i = 0; i < 3; i++) expect((await call("POST", `/v1/bots/chats/${id}/messages`, OWNER, { text: `${i}` })).status).toBe(201);
  });

  it("HD-9: clearing the chat does not give back what was sent", async () => {
    const { id } = await bot("code");
    await call("PUT", `/v1/bots/${id}/access`, OWNER, { access: "everyone", phones: [], perMinute: 2, perDay: 100 });
    expect((await call("POST", `/v1/bots/chats/${id}/messages`, ASHA, { text: "1" })).status).toBe(201);
    expect((await call("POST", `/v1/bots/chats/${id}/messages`, ASHA, { text: "2" })).status).toBe(201);
    expect((await call("DELETE", `/v1/bots/chats/${id}`, ASHA)).status).toBe(200);
    expect((await call("GET", `/v1/bots/chats/${id}/messages`, ASHA)).json.data.messages).toEqual([]);
    const third = await call("POST", `/v1/bots/chats/${id}/messages`, ASHA, { text: "3" });
    expect([third.status, third.json.error.code]).toEqual([429, "rate_limited"]);
  });

  it("HD-9: holds people to the default limits when a bot's own cannot be read", async () => {
    const { id } = await bot("code");
    db.exec("DROP TABLE bots_limits");
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) statuses.push((await call("POST", `/v1/bots/chats/${id}/messages`, ASHA, { text: `${i}` })).status);
    expect(statuses.filter((s) => s === 201)).toHaveLength(10);
    expect(statuses.slice(10)).toEqual([429, 429]);
  });

  it("refuses limits out of bounds and numbers without a country code", async () => {
    const { id } = await bot("code");
    for (const body of [{ access: "nobody" }, { access: "listed", phones: ["07700900123"] }, { access: "everyone", perMinute: 0 }, { access: "everyone", perDay: 5000 }]) {
      expect((await call("PUT", `/v1/bots/${id}/access`, OWNER, body)).status).toBe(422);
    }
  });
});

describe("blocking and reporting a bot (BT-7)", () => {
  it("a blocked bot can't write to the person; writing is refused until Start unblocks", async () => {
    const { id, token } = await bot("code");
    await call("POST", `/v1/bots/chats/${id}/start`, ASHA, {});
    const updates = await route(new Request(`https://bots.internal/bot${token}/getUpdates`), env);
    const chatId = ((await updates.json()) as any).result[0].message.chat.id;

    expect((await call("POST", `/v1/bots/chats/${id}/block`, ASHA)).json.data).toEqual({ blocked: true });
    expect((await call("GET", `/v1/bots/chats/${id}/messages`, ASHA)).json.data.blocked).toBe(true);
    const sent = await route(
      new Request(`https://bots.internal/bot${token}/sendMessage`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ chat_id: chatId, text: "are you there?" }),
      }),
      env,
    );
    expect(await sent.json()).toEqual({ ok: false, error_code: 403, description: "Forbidden: bot was blocked by the user" });
    const write = await call("POST", `/v1/bots/chats/${id}/messages`, ASHA, { text: "hello" });
    expect([write.status, write.json.error.code]).toEqual([409, "bot_blocked"]);

    expect((await call("POST", `/v1/bots/chats/${id}/start`, ASHA, {})).status).toBe(201);
    expect((await call("GET", `/v1/bots/chats/${id}/messages`, ASHA)).json.data.blocked).toBe(false);
  });

  it("keeps a person's report for the operators", async () => {
    const { id } = await bot("code");
    expect((await call("POST", `/v1/bots/chats/${id}/report`, ASHA, { reason: "It sends spam" })).status).toBe(201);
    expect((await call("POST", `/v1/bots/chats/${id}/report`, ASHA, { reason: "  " })).status).toBe(422);
    expect(db.prepare("SELECT user_id, reason FROM bots_reports").all()).toEqual([{ user_id: ASHA, reason: "It sends spam" }]);
  });
});
