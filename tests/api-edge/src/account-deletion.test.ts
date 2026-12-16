import worker from "@api-edge/index";
import { __resetRateLimitMemoryForTest } from "@api-edge/rate-limit";
import type { Env } from "@api-edge/env";

// up-launch LN-4 at the edge: DELETE /v1/auth/account runs the three workers'
// deletions in order, only after the person typed their email and only when
// nothing blocks it, and stops at the first step that fails.

type Call = { worker: string; method: string; path: string; headers: Headers };

function makeEnv(answers: Partial<Record<string, (path: string) => Response>> = {}) {
  const calls: Call[] = [];
  const binding = (name: string, fallback: (path: string, headers: Headers) => Response) =>
    ({
      fetch(input: string | Request, init?: RequestInit) {
        const url = new URL(typeof input === "string" ? input : input.url);
        const path = url.pathname + url.search;
        const headers = new Headers(init?.headers);
        calls.push({ worker: name, method: init?.method ?? "GET", path, headers });
        const answer = answers[`${name} ${init?.method ?? "GET"} ${path}`];
        return Promise.resolve(answer ? answer(path) : fallback(path, headers));
      },
    }) as unknown as Fetcher;
  const ok = () => Response.json({ data: {} });
  const env = {
    ENVIRONMENT: "test",
    IDENTITY_WORKER: binding("identity", (path) =>
      path === "/v1/auth/resolve"
        ? Response.json({ data: { actor: { actorType: "user", actorId: "usr_alice" }, user: { id: "usr_alice", email: "Alice@Example.com" } } })
        : ok(),
    ),
    MEMBERSHIP_WORKER: binding("membership", ok),
    MESSAGING_WORKER: binding("messaging", ok),
    BOTS_WORKER: binding("bots", ok),
  } as unknown as Env;
  return { env, calls };
}

function del(body: unknown, token = "sess_token") {
  return new Request("https://api.test/v1/auth/account", {
    method: "DELETE",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

const steps = (calls: Call[]) => calls.filter((c) => c.method === "DELETE").map((c) => `${c.worker} ${c.path}`);

beforeEach(() => __resetRateLimitMemoryForTest());

describe("LN-4: DELETE /v1/auth/account", () => {
  it("runs check, messaging, bots, memberships, account, in that order, as the signed-in person, and answers 204", async () => {
    const { env, calls } = makeEnv();
    const res = await worker.fetch(del({ confirmEmail: " alice@example.com " }), env);
    expect(res.status).toBe(204);
    expect(steps(calls)).toEqual([
      "membership /v1/me/memberships?dry_run=1",
      "messaging /v1/me/messaging-data",
      "bots /v1/me/bots-data",
      "membership /v1/me/memberships",
      "identity /v1/auth/account",
    ]);
    for (const c of calls.filter((c) => c.worker !== "identity" && c.method === "DELETE")) {
      expect(c.headers.get("x-actor-subject-id")).toBe("usr_alice");
      expect(c.headers.get("x-actor-email")).toBe("Alice@Example.com");
    }
    const identity = calls.find((c) => c.path === "/v1/auth/account")!;
    expect(identity.headers.get("authorization")).toBe("Bearer sess_token");
  });

  it.each([[{}], [{ confirmEmail: "someone@else.com" }], ["not json"]])("deletes nothing without the right email (%j)", async (body) => {
    const { env, calls } = makeEnv();
    const res = await worker.fetch(del(body), env);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("confirmation_mismatch");
    expect(steps(calls)).toEqual([]);
  });

  it("deletes nothing while the person is the last owner of a shared workspace, and says which", async () => {
    const blocked = { error: { code: "precondition_failed", details: { reason: "last_owner", workspaces: [{ slug: "shared" }] } } };
    const { env, calls } = makeEnv({ "membership DELETE /v1/me/memberships?dry_run=1": () => Response.json(blocked, { status: 422 }) });
    const res = await worker.fetch(del({ confirmEmail: "alice@example.com" }), env);
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual(blocked);
    expect(steps(calls)).toEqual(["membership /v1/me/memberships?dry_run=1"]);
  });

  it("stops at the first step that fails, before deleting the account", async () => {
    const { env, calls } = makeEnv({ "messaging DELETE /v1/me/messaging-data": () => new Response("{}", { status: 503 }) });
    const res = await worker.fetch(del({ confirmEmail: "alice@example.com" }), env);
    expect(res.status).toBe(503);
    expect(steps(calls)).toEqual(["membership /v1/me/memberships?dry_run=1", "messaging /v1/me/messaging-data"]);
  });

  it("stops when the bots can't be deleted (BT-8): memberships and the account stay", async () => {
    const { env, calls } = makeEnv({ "bots DELETE /v1/me/bots-data": () => new Response("{}", { status: 503 }) });
    const res = await worker.fetch(del({ confirmEmail: "alice@example.com" }), env);
    expect(res.status).toBe(503);
    expect(steps(calls)).toEqual(["membership /v1/me/memberships?dry_run=1", "messaging /v1/me/messaging-data", "bots /v1/me/bots-data"]);
  });

  it("needs a session (401) and the DELETE method (405)", async () => {
    const { env, calls } = makeEnv();
    const anonymous = new Request("https://api.test/v1/auth/account", { method: "DELETE", body: "{}" });
    expect((await worker.fetch(anonymous, env)).status).toBe(401);
    expect((await worker.fetch(new Request("https://api.test/v1/auth/account", { method: "POST" }), env)).status).toBe(405);
    expect(steps(calls)).toEqual([]);
  });
});
