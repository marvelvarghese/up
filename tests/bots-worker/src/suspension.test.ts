/// <reference types="@cloudflare/workers-types" />
/* eslint-disable @typescript-eslint/no-explicit-any */
// up-safety SF-2: a workspace's owner suspends a bot, but only a bot that one
// of the workspace's own members owns. Bots belong to people, not workspaces,
// so anyone else's bot stays with the operators.
import type { DatabaseSync } from "node:sqlite";
import type { MembershipFact } from "@saas/contracts/policy";
import { route } from "@bots-worker/router";
import { REPORTS_REVIEW_ACTION, workspaceGate, type WorkspaceGate } from "@bots-worker/handlers/suspension";
import type { Env } from "@bots-worker/env";
import { d1, migrated } from "./harness";

const ORG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ORG_PUBLIC = "org_aaaaaaaaaaaa4aaa8aaaaaaaaaaaaaaa";
const OTHER_ORG_PUBLIC = "org_bbbbbbbbbbbb4bbb8bbbbbbbbbbbbbbb";
const OWNER = "usr_000000000000000000000000000000a1"; // owns the workspace
const ADMIN = "usr_000000000000000000000000000000a2"; // an admin of it, not an owner
const MAKER = "usr_000000000000000000000000000000b1"; // a member who made a bot
const OUTSIDER = "usr_000000000000000000000000000000c1"; // made a bot, in no workspace here

let db: DatabaseSync;
let env: Env;
let roles: Map<string, string>;
let down: boolean;
let asked: string[];

const fact = (userId: string, role: string): MembershipFact =>
  ({ kind: "role_assignment", subject: { type: "user", id: userId }, role, scope: { kind: "organization", orgId: ORG } }) as unknown as MembershipFact;

const gate = (): WorkspaceGate => ({
  async memberships(userId, orgId) {
    asked.push(`${userId}@${orgId}`);
    if (down) return null;
    const role = orgId === ORG ? roles.get(userId) : undefined;
    return role ? [fact(userId, role)] : [];
  },
  async allowed(userId, action) {
    return action === REPORTS_REVIEW_ACTION && roles.get(userId) === "owner";
  },
});

async function call(method: string, path: string, who: string, body?: unknown, withGate = true) {
  const headers: Record<string, string> = { "x-actor-subject-id": who, "x-actor-subject-type": "user" };
  if (body !== undefined) headers["content-type"] = "application/json";
  const response = await route(
    new Request(`https://bots.internal${path}`, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) }),
    env,
    withGate ? { workspace: gate() } : {},
  );
  return { status: response.status, json: (await response.json()) as any };
}

async function makeBot(owner: string, username: string): Promise<string> {
  const made = await call("POST", "/v1/bots", owner, { username, displayName: username, kind: "code" });
  expect(made.status).toBe(201);
  return made.json.data.bot.id as string;
}

const statusOf = (publicId: string) =>
  (db.prepare("SELECT status FROM bots_bots WHERE replace(id, '-', '') = ?").get(publicId.slice(4)) as { status: string }).status;

beforeEach(() => {
  db = migrated();
  env = { PLATFORM_DB: d1(db) as unknown as D1Database, ENVIRONMENT: "test" };
  roles = new Map([
    [OWNER, "owner"],
    [ADMIN, "admin"],
    [MAKER, "builder"],
  ]);
  down = false;
  asked = [];
});

describe("a workspace's owner suspends a bot (SF-2)", () => {
  it("suspends a bot one of the workspace's members owns; doing it twice is the same", async () => {
    const id = await makeBot(MAKER, "MakersBot");
    const res = await call("POST", `/v1/bots/${id}/suspension`, OWNER, { orgId: ORG_PUBLIC });
    expect(res.status).toBe(200);
    expect(res.json.data).toEqual({ bot: { id, status: "suspended" } });
    expect(statusOf(id)).toBe("suspended");
    expect((await call("POST", `/v1/bots/${id}/suspension`, OWNER, { orgId: ORG_PUBLIC })).status).toBe(200);
    // The bot's owner sees it suspended in their own list.
    const mine = await call("GET", "/v1/bots", MAKER);
    expect(mine.json.data.bots.find((b: any) => b.id === id).status).toBe("suspended");
  });

  it("refuses a bot whose owner is not in the workspace: that one is the operators'", async () => {
    const id = await makeBot(OUTSIDER, "StrangersBot");
    const res = await call("POST", `/v1/bots/${id}/suspension`, OWNER, { orgId: ORG_PUBLIC });
    expect(res.status).toBe(403);
    expect(res.json.error.details).toEqual({ reason: "bot_owner_not_a_member" });
    expect(statusOf(id)).toBe("active");
  });

  it("is for owners only: an admin and a member get 403, someone outside the workspace 404", async () => {
    const id = await makeBot(MAKER, "MakersBot");
    for (const who of [ADMIN, MAKER]) expect((await call("POST", `/v1/bots/${id}/suspension`, who, { orgId: ORG_PUBLIC })).status).toBe(403);
    expect((await call("POST", `/v1/bots/${id}/suspension`, OUTSIDER, { orgId: ORG_PUBLIC })).status).toBe(404);
    // Owning one workspace gives no say in another.
    expect((await call("POST", `/v1/bots/${id}/suspension`, OWNER, { orgId: OTHER_ORG_PUBLIC })).status).toBe(404);
    expect(statusOf(id)).toBe("active");
  });

  it("only suspends: there is no way to lift a suspension here", async () => {
    const id = await makeBot(MAKER, "MakersBot");
    await call("POST", `/v1/bots/${id}/suspension`, OWNER, { orgId: ORG_PUBLIC });
    for (const method of ["DELETE", "PUT", "GET"]) {
      expect((await call(method, `/v1/bots/${id}/suspension`, OWNER, method === "GET" ? undefined : { orgId: ORG_PUBLIC })).status).toBe(405);
    }
    expect(statusOf(id)).toBe("suspended");
  });

  it("validates, and fails closed when the workspace cannot be asked", async () => {
    const id = await makeBot(MAKER, "MakersBot");
    expect((await call("POST", `/v1/bots/${id}/suspension`, OWNER, {})).status).toBe(422);
    expect((await call("POST", `/v1/bots/${id}/suspension`, OWNER, { orgId: "acme" })).status).toBe(422);
    expect((await call("POST", `/v1/bots/bot_${"0".repeat(32)}/suspension`, OWNER, { orgId: ORG_PUBLIC })).status).toBe(404);
    down = true;
    expect((await call("POST", `/v1/bots/${id}/suspension`, OWNER, { orgId: ORG_PUBLIC })).status).toBe(503);
    // No membership or policy binding at all: unavailable, not allowed.
    expect((await call("POST", `/v1/bots/${id}/suspension`, OWNER, { orgId: ORG_PUBLIC }, false)).status).toBe(503);
    expect(statusOf(id)).toBe("active");
  });
});

describe("the gate over membership-worker and policy-worker", () => {
  const worker = (answer: (url: string, body: any) => Response): Fetcher =>
    ({ fetch: async (url: string, init: RequestInit) => answer(String(url), JSON.parse(String(init.body))) }) as unknown as Fetcher;

  it("asks each its internal route, and reads no answer as 'could not ask' or 'no'", async () => {
    const seen: Array<[string, any]> = [];
    const membership = worker((url, body) => {
      seen.push([url, body]);
      return Response.json({ data: { memberships: [fact(OWNER, "owner")] } });
    });
    const policy = worker((url, body) => {
      seen.push([url, body]);
      return Response.json({ data: { allow: true } });
    });
    const g = workspaceGate(membership, policy, "req_1")!;
    const facts = await g.memberships(OWNER, ORG);
    expect(facts).toHaveLength(1);
    expect(await g.allowed(OWNER, REPORTS_REVIEW_ACTION, ORG, facts!)).toBe(true);
    expect(seen[0]![0]).toMatch(/\/v1\/internal\/membership\/authorization-context$/);
    expect(seen[0]![1]).toEqual({ subject: { type: "user", id: OWNER }, orgId: ORG });
    expect(seen[1]![0]).toMatch(/\/v1\/internal\/policy\/authorize$/);
    expect(seen[1]![1]).toMatchObject({ action: REPORTS_REVIEW_ACTION, resource: { kind: "organization", id: ORG, orgId: ORG } });

    const broken = worker(() => new Response("no", { status: 500 }));
    const failing = workspaceGate(broken, broken, "req_2")!;
    expect(await failing.memberships(OWNER, ORG)).toBeNull();
    expect(await failing.allowed(OWNER, REPORTS_REVIEW_ACTION, ORG, [])).toBe(false);
    expect(workspaceGate(undefined, policy, "req_3")).toBeNull();
  });
});
