/// <reference types="@cloudflare/workers-types" />
/**
 * The bot registry (up-bots BT-2), through the bots worker's router, against
 * a REAL SQLite engine with every migration applied: names, the per-person
 * limit, tokens shown once and stored hashed, rotation, menus, photos, search,
 * lookup by name, and deletion.
 */
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { D1ApiAdapter } from "@saas/db/runner";
import type { D1Binding } from "@saas/db/d1";
import { route } from "@bots-worker/router";
import type { Env } from "@bots-worker/env";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_ROOT = resolve(__dirname, "../../..", "packages/db/src/migrations");

function migrated(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  for (const dir of readdirSync(MIGRATIONS_ROOT).filter((d) => existsSync(join(MIGRATIONS_ROOT, d, "up.sql"))).sort()) {
    for (const statement of D1ApiAdapter.splitStatements(readFileSync(join(MIGRATIONS_ROOT, dir, "up.sql"), "utf8"))) {
      db.exec(statement);
    }
  }
  return db;
}

/** A D1 binding over node:sqlite, with batch() atomic as D1's is. */
function d1(db: DatabaseSync): D1Binding {
  const prepare = (query: string) => {
    let bound: unknown[] = [];
    const statement = {
      bind(...values: unknown[]) {
        bound = values;
        return statement;
      },
      all<T>() {
        return Promise.resolve({ results: db.prepare(query).all(...(bound as never[])) as T[], success: true });
      },
      _run() {
        return { results: db.prepare(query).all(...(bound as never[])), success: true };
      },
    };
    return statement;
  };
  return {
    prepare,
    async batch(statements: { _run(): unknown }[]) {
      db.exec("BEGIN");
      try {
        const out = statements.map((s) => s._run());
        db.exec("COMMIT");
        return out;
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },
  } as unknown as D1Binding;
}

const ASHA = "usr_000000000000000000000000000000a1";
const BEN = "usr_000000000000000000000000000000b2";

let db: DatabaseSync;
let env: Env;

beforeEach(() => {
  db = migrated();
  env = { PLATFORM_DB: d1(db) as unknown as D1Database, ENVIRONMENT: "test" };
});

async function call(
  method: string,
  path: string,
  who: string | null,
  body?: unknown,
  extra: Record<string, string> = {},
): Promise<{ status: number; json: any; response: Response }> {
  const headers: Record<string, string> = { ...extra };
  if (who) {
    headers["x-actor-subject-id"] = who;
    headers["x-actor-subject-type"] = "user";
  }
  const init: RequestInit = { method, headers };
  if (body instanceof Uint8Array) init.body = body;
  else if (body !== undefined) {
    headers["content-type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  const response = await route(new Request(`https://bots.internal${path}`, init), env);
  const clone = response.clone();
  const json = (response.headers.get("content-type") ?? "").includes("json") ? await clone.json() : null;
  return { status: response.status, json, response };
}

async function make(who = ASHA, username = "WeatherBot", displayName = "Weather") {
  const r = await call("POST", "/v1/bots", who, { username, displayName });
  expect(r.status).toBe(201);
  return r.json.data as { bot: { id: string; number: number; username: string }; token: string };
}

describe("the bot registry (BT-2)", () => {
  it("creates a bot, shows its token once, and stores only the token's hash", async () => {
    const made = await make();
    expect(made.bot.username).toBe("WeatherBot");
    expect(made.token).toMatch(new RegExp(`^${made.bot.number}:[0-9A-Za-z]{35}$`));
    const row = db.prepare("SELECT token_hash FROM bots_bots").get() as { token_hash: string };
    expect(row.token_hash).toBe(createHash("sha256").update(made.token).digest("hex"));
    expect(JSON.stringify(db.prepare("SELECT * FROM bots_bots").all())).not.toContain(made.token);

    const mine = await call("GET", "/v1/bots", ASHA);
    expect(mine.json.data.bots.map((b: any) => [b.username, b.kind, b.status])).toEqual([["WeatherBot", "code", "active"]]);
    expect(JSON.stringify(mine.json)).not.toContain(made.token);
  });

  it("checks names: shape, the bot ending, reserved names, and taken names whatever their case", async () => {
    for (const username of ["Weather", "4cast_bot", "ab_bot".slice(0, 4), "x".repeat(30) + "bot", "has space bot", "upbot", "up_newsbot", "supportbot"]) {
      const r = await call("POST", "/v1/bots", ASHA, { username, displayName: "X" });
      expect([username, r.status]).toEqual([username, 422]);
    }
    await make(ASHA, "News_Bot");
    const taken = await call("POST", "/v1/bots", BEN, { username: "news_bot", displayName: "News" });
    expect([taken.status, taken.json.error.code]).toEqual([409, "username_taken"]);
    // "update", "upload": only "up_" is reserved, not every name starting with "up".
    await make(ASHA, "UpdateBot");
  });

  it("allows twenty bots a person", async () => {
    for (let i = 0; i < 20; i++) await make(ASHA, `Helper${i}Bot`);
    const r = await call("POST", "/v1/bots", ASHA, { username: "OneMoreBot", displayName: "x" });
    expect([r.status, r.json.error.code]).toEqual([409, "too_many_bots"]);
    expect((await call("POST", "/v1/bots", BEN, { username: "BensBot", displayName: "x" })).status).toBe(201);
  });

  it("someone else's bot answers as if it didn't exist", async () => {
    const made = await make();
    for (const [method, path, body] of [
      ["GET", `/v1/bots/${made.bot.id}`, undefined],
      ["PATCH", `/v1/bots/${made.bot.id}`, { about: "mine now" }],
      ["DELETE", `/v1/bots/${made.bot.id}`, undefined],
      ["POST", `/v1/bots/${made.bot.id}/token`, undefined],
      ["PUT", `/v1/bots/${made.bot.id}/commands`, { commands: [] }],
    ] as const) {
      expect([method, path, (await call(method, path, BEN, body)).status]).toEqual([method, path, 404]);
    }
  });

  it("edits the profile, with limits", async () => {
    const made = await make();
    const ok = await call("PATCH", `/v1/bots/${made.bot.id}`, ASHA, { displayName: " Weather Now ", about: "Forecasts", description: "Ask me /today" });
    expect(ok.json.data.bot).toMatchObject({ displayName: "Weather Now", about: "Forecasts", description: "Ask me /today" });
    expect((await call("PATCH", `/v1/bots/${made.bot.id}`, ASHA, { about: "x".repeat(121) })).status).toBe(422);
    expect((await call("PATCH", `/v1/bots/${made.bot.id}`, ASHA, { displayName: "" })).status).toBe(422);
    expect((await call("PATCH", `/v1/bots/${made.bot.id}`, ASHA, { username: "OtherBot" })).status).toBe(422);
  });

  it("rotates the token: the new one is new, and only its hash is kept", async () => {
    const made = await make();
    const rotated = await call("POST", `/v1/bots/${made.bot.id}/token`, ASHA);
    const token = rotated.json.data.token as string;
    expect(token).not.toBe(made.token);
    expect(token.split(":")[0]).toBe(String(made.bot.number));
    const row = db.prepare("SELECT token_hash FROM bots_bots").get() as { token_hash: string };
    expect(row.token_hash).toBe(createHash("sha256").update(token).digest("hex"));
  });

  it("sets the command menu, in order, and refuses a bad one", async () => {
    const made = await make();
    const set = await call("PUT", `/v1/bots/${made.bot.id}/commands`, ASHA, {
      commands: [
        { command: "/start", description: "Say hello" },
        { command: "Today", description: "Today's weather" },
      ],
    });
    expect(set.json.data.commands).toEqual([
      { command: "start", description: "Say hello" },
      { command: "today", description: "Today's weather" },
    ]);
    for (const commands of [[{ command: "bad-name", description: "x" }], [{ command: "a", description: "" }], [{ command: "a", description: "x" }, { command: "a", description: "y" }]]) {
      expect((await call("PUT", `/v1/bots/${made.bot.id}/commands`, ASHA, { commands })).status).toBe(422);
    }
    // The menu is unchanged by a refused one.
    const bot = await call("GET", `/v1/bots/by-username/weatherbot`, BEN);
    expect(bot.json.data.bot.commands.map((c: any) => c.command)).toEqual(["start", "today"]);
  });

  it("takes a WebP or JPEG photo, checked by its bytes, and serves it to anyone signed in", async () => {
    const made = await make();
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...new Array(60).fill(7)]);
    const put = await call("PUT", `/v1/bots/${made.bot.id}/photo`, ASHA, jpeg, { "content-type": "image/jpeg" });
    expect(put.status).toBe(200);
    const photo = put.json.data.bot.photo as { url: string; version: string };
    expect(photo.url).toBe(`/v1/bots/${made.bot.id}/photo?v=${photo.version}`);

    const got = await call("GET", `/v1/bots/${made.bot.id}/photo`, BEN);
    expect(got.response.headers.get("content-type")).toBe("image/jpeg");
    expect(new Uint8Array(await got.response.arrayBuffer())).toEqual(jpeg);
    expect((await call("GET", `/v1/bots/${made.bot.id}/photo`, BEN, undefined, { "if-none-match": `"${photo.version}"` })).status).toBe(304);

    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, ...new Array(60).fill(1)]);
    expect((await call("PUT", `/v1/bots/${made.bot.id}/photo`, ASHA, png)).status).toBe(415);
    expect((await call("PUT", `/v1/bots/${made.bot.id}/photo`, ASHA, new Uint8Array(65_537).fill(0xff))).status).toBe(413);
    expect((await call("DELETE", `/v1/bots/${made.bot.id}/photo`, ASHA)).json.data.bot.photo).toBeNull();
    expect((await call("GET", `/v1/bots/${made.bot.id}/photo`, BEN)).status).toBe(404);
  });

  it("finds bots by name prefix and by exact name, active ones only", async () => {
    await make(ASHA, "WeatherBot");
    await make(ASHA, "WeekendBot");
    const other = await make(BEN, "NewsBot");
    expect((await call("GET", "/v1/bots/search?q=@we", BEN)).json.data.bots.map((b: any) => b.username)).toEqual(["WeatherBot", "WeekendBot"]);
    expect((await call("GET", "/v1/bots/search?q=%25", BEN)).json.data.bots).toEqual([]);
    expect((await call("GET", "/v1/bots/by-username/NEWSBOT", ASHA)).json.data.bot.id).toBe(other.bot.id);
    // The public view has no token, number, owner or kind.
    const view = (await call("GET", "/v1/bots/by-username/newsbot", ASHA)).json.data.bot;
    expect(Object.keys(view).sort()).toEqual(["about", "commands", "description", "displayName", "id", "photo", "username"]);
    expect((await call("GET", "/v1/bots/by-username/nobodybot", ASHA)).status).toBe(404);
  });

  it("deleting a bot frees its name and kills its token", async () => {
    const made = await make();
    expect((await call("DELETE", `/v1/bots/${made.bot.id}`, ASHA)).status).toBe(200);
    expect((await call("GET", `/v1/bots/${made.bot.id}`, ASHA)).status).toBe(404);
    expect((await call("GET", "/v1/bots/by-username/weatherbot", BEN)).status).toBe(404);
    const row = db.prepare("SELECT status, token_hash, number FROM bots_bots").get() as { status: string; token_hash: string; number: number };
    expect(row.status).toBe("deleted");
    expect(row.token_hash.startsWith("deleted:")).toBe(true);
    const again = await make(BEN, "WeatherBot");
    expect(again.bot.number).not.toBe(row.number);
  });

  it("needs a signed-in person", async () => {
    expect((await call("GET", "/v1/bots", null)).status).toBe(401);
    const r = await route(
      new Request("https://bots.internal/v1/bots", { headers: { "x-actor-subject-id": "sp_1", "x-actor-subject-type": "service_principal" } }),
      env,
    );
    expect(r.status).toBe(403);
  });
});
