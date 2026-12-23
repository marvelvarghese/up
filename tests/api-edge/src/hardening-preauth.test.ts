import { handleAuthRoute } from "@api-edge/auth-facade";
import { handleBotApiRoute } from "@api-edge/bots-facade";
import { resolveActor } from "@api-edge/resolve-actor";
import {
  AUTH_IP_LIMITS,
  AUTH_TARGET_LIMITS,
  BOT_API_PER_BOT,
  UNRESOLVED_BEARER_LIMITS,
  __rateLimitConfigForTest,
  __resetRateLimitMemoryForTest,
  clientAddressKey,
  enforceRateLimit,
} from "@api-edge/rate-limit";
import type { Env } from "@api-edge/env";
import worker from "@api-edge/index";

// up-hardening HD-5 at the edge: the limits that apply before anyone has
// signed in. They are counted on the client address and on what the request
// aims at, never on an `Authorization` header nobody has checked.

function fakeKv(): { binding: KVNamespace; store: Map<string, string> } {
  const store = new Map<string, string>();
  const binding = {
    get: (key: string) => Promise.resolve(store.get(key) ?? null),
    put: (key: string, value: string) => {
      store.set(key, value);
      return Promise.resolve();
    },
    delete: (key: string) => {
      store.delete(key);
      return Promise.resolve();
    },
  } as unknown as KVNamespace;
  return { binding, store };
}

interface Seen {
  url: string;
  authorization: string | null;
  body: string | null;
}

function identity(status = 200): { fetcher: Fetcher; seen: Seen[] } {
  const seen: Seen[] = [];
  const fetcher = {
    fetch(input: string, init?: RequestInit): Promise<Response> {
      seen.push({
        url: String(input),
        authorization: new Headers(init?.headers).get("authorization"),
        body: typeof init?.body === "string" ? init.body : null,
      });
      return Promise.resolve(Response.json({ data: { ok: true } }, { status }));
    },
  } as unknown as Fetcher;
  return { fetcher, seen };
}

function makeEnv(extra: Partial<Env> = {}): { env: Env; seen: Seen[] } {
  const id = identity();
  return { env: { IDEMPOTENCY_KV: fakeKv().binding, IDENTITY_WORKER: id.fetcher, ENVIRONMENT: "test", ...extra } as Env, seen: id.seen };
}

let unique = 0;
function post(pathname: string, body: unknown, opts: { ip?: string; bearer?: string } = {}): Request {
  const headers: Record<string, string> = { "content-type": "application/json", "CF-Connecting-IP": opts.ip ?? "203.0.113.5" };
  if (opts.bearer) headers.authorization = `Bearer ${opts.bearer}`;
  return new Request(`https://api.example.com${pathname}`, { method: "POST", headers, body: JSON.stringify(body) });
}

/** A fresh address for each call, so only the bucket under test fills. */
function freshIp(): string {
  unique += 1;
  return `198.51.${Math.floor(unique / 250) % 250}.${(unique % 250) + 1}`;
}

// The buckets refill with time; the clock stands still so a budget is exact.
const realNow = Date.now;
beforeEach(() => {
  __resetRateLimitMemoryForTest();
  const at = realNow();
  Date.now = () => at;
});
afterEach(() => {
  Date.now = realNow;
});

describe("HD-5: what a client address is", () => {
  const key = (ip: string | null) =>
    clientAddressKey(new Request("https://api.example.com/", ip === null ? {} : { headers: { "CF-Connecting-IP": ip } }));

  it("an IPv4 address is itself", () => {
    expect(key("203.0.113.5")).toBe("203.0.113.5");
  });

  it("an IPv6 address is its /64", () => {
    expect(key("2001:db8:1:2:aaaa:bbbb:cccc:dddd")).toBe("2001:db8:1:2::/64");
    expect(key("2001:db8:1:2::1")).toBe("2001:db8:1:2::/64");
    expect(key("2001:DB8:0001:0002:0:0:0:1")).toBe("2001:db8:1:2::/64");
    expect(key("2001:db8::1")).toBe("2001:db8:0:0::/64");
    expect(key("::1")).toBe("0:0:0:0::/64");
    expect(key("2001:db8:1:3::1")).not.toBe(key("2001:db8:1:2::1"));
  });

  it("an IPv4-mapped address is the IPv4 address", () => {
    expect(key("::ffff:203.0.113.5")).toBe("203.0.113.5");
  });

  it("no address, or one that does not parse, is one shared bucket", () => {
    expect(key(null)).toBe("unknown");
    expect(key("2001:db8:::1")).toBe("unknown");
    expect(key("zz::1")).toBe("unknown");
  });
});

describe("HD-5: sign-in routes are limited by address, whatever bearer is sent", () => {
  const SIGN_IN: Array<[string, (i: number) => unknown]> = [
    ["/v1/auth/login/start", (i) => ({ email: `person${i}@example.com` })],
    ["/v1/auth/login/complete", (i) => ({ challengeId: `chl_${i}`, code: "123456" })],
    ["/v1/auth/phone/start", (i) => ({ phone: `+44770090${1000 + i}` })],
    ["/v1/auth/phone/verify", (i) => ({ challengeId: `chl_${i}`, code: "123456" })],
  ];
  const budget = __rateLimitConfigForTest.auth.identity.limit;

  it.each(SIGN_IN)("%s: a different made-up bearer on every request does not start a fresh budget", async (pathname, body) => {
    const { env, seen } = makeEnv();
    const statuses: number[] = [];
    for (let i = 0; i <= budget; i++) {
      const res = await handleAuthRoute(post(pathname, body(i), { bearer: `made-up-${i}` }), env, `req_${i}`, pathname);
      statuses.push(res.status);
    }
    expect(statuses.slice(0, budget)).toEqual(Array(budget).fill(200));
    expect(statuses[budget]).toBe(429);
    expect(seen).toHaveLength(budget);
  });

  it.each(SIGN_IN)("%s: the bearer is not forwarded to identity", async (pathname, body) => {
    const { env, seen } = makeEnv();
    await handleAuthRoute(post(pathname, body(1), { bearer: "made-up" }), env, "req_1", pathname);
    expect(seen).toHaveLength(1);
    expect(seen[0]!.authorization).toBeNull();
    expect(seen[0]!.body).toBe(JSON.stringify(body(1)));
  });

  it("addresses in one IPv6 /64 share a budget; another /64 has its own", async () => {
    const { env } = makeEnv();
    const pathname = "/v1/auth/login/start";
    const statuses: number[] = [];
    for (let i = 0; i <= budget; i++) {
      const ip = `2001:db8:5:5:${(i + 1).toString(16)}::1`;
      statuses.push((await handleAuthRoute(post(pathname, { email: `p${i}@example.com` }, { ip }), env, `req_${i}`, pathname)).status);
    }
    expect(statuses[budget]).toBe(429);
    const elsewhere = await handleAuthRoute(post(pathname, { email: "q@example.com" }, { ip: "2001:db8:5:6::1" }), env, "req_x", pathname);
    expect(elsewhere.status).toBe(200);
  });

  it("a sign-in body past 4 KiB is refused before identity is called", async () => {
    const { env, seen } = makeEnv();
    const pathname = "/v1/auth/login/start";
    const res = await handleAuthRoute(post(pathname, { email: "a@example.com", pad: "x".repeat(5000) }), env, "req_1", pathname);
    expect(res.status).toBe(413);
    expect(seen).toHaveLength(0);
  });
});

describe("HD-5: one target has one budget, wherever the requests come from", () => {
  const cases: Array<[string, keyof typeof AUTH_TARGET_LIMITS, unknown]> = [
    ["/v1/auth/login/start", "login_email", { email: "Target@Example.com" }],
    ["/v1/auth/login/complete", "login_challenge", { challengeId: "chl_target", code: "123456" }],
    ["/v1/auth/phone/start", "phone_number", { phone: "+44 7700 900123" }],
    ["/v1/auth/phone/verify", "phone_challenge", { challengeId: "chl_target", code: "123456" }],
  ];

  it.each(cases)("%s (%s)", async (pathname, name, body) => {
    const { env, seen } = makeEnv();
    const limit = AUTH_TARGET_LIMITS[name].limit;
    const statuses: number[] = [];
    for (let i = 0; i <= limit; i++) {
      // A new address each time: only the target's bucket can fill.
      const res = await handleAuthRoute(post(pathname, body, { ip: freshIp() }), env, `req_${i}`, pathname);
      statuses.push(res.status);
      if (i === limit) {
        expect(((await res.json()) as { error: { details: { scope: string } } }).error.details.scope).toBe("target");
      }
    }
    expect(statuses.slice(0, limit)).toEqual(Array(limit).fill(200));
    expect(statuses[limit]).toBe(429);
    expect(seen).toHaveLength(limit);
  });

  it("an address is the same target however it is written", async () => {
    const { env } = makeEnv();
    const pathname = "/v1/auth/login/start";
    const spellings = ["a@example.com", "A@Example.com", " a@example.com ", "A@EXAMPLE.COM", "a@example.com", "a@Example.com"];
    const statuses: number[] = [];
    for (const email of spellings) {
      statuses.push((await handleAuthRoute(post(pathname, { email }, { ip: freshIp() }), env, "req", pathname)).status);
    }
    expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
  });

  it("the bucket's name holds a hash, not the address or the number", async () => {
    const kv = fakeKv();
    const { env } = makeEnv({ IDEMPOTENCY_KV: kv.binding });
    await handleAuthRoute(post("/v1/auth/login/start", { email: "secret.person@example.com" }), env, "req", "/v1/auth/login/start");
    await handleAuthRoute(post("/v1/auth/phone/start", { phone: "+447700900123" }), env, "req", "/v1/auth/phone/start");
    const keys = [...kv.store.keys()].join("\n");
    expect(keys).toContain("rl:v1:target:login_email:");
    expect(keys).toContain("rl:v1:target:phone_number:");
    expect(keys).not.toContain("secret.person");
    expect(keys).not.toContain("447700900123");
  });
});

describe("HD-5: auth routes that take a bearer count the address too", () => {
  it("/v1/auth/session with a different bearer each time stops at the address's budget", async () => {
    const { env, seen } = makeEnv();
    const statuses: number[] = [];
    for (let i = 0; i <= AUTH_IP_LIMITS.limit; i++) {
      const request = new Request("https://api.example.com/v1/auth/session", {
        headers: { authorization: `Bearer made-up-${i}`, "CF-Connecting-IP": "203.0.113.77" },
      });
      statuses.push((await handleAuthRoute(request, env, `req_${i}`, "/v1/auth/session")).status);
    }
    expect(statuses.slice(0, AUTH_IP_LIMITS.limit).every((s) => s === 200)).toBe(true);
    expect(statuses[AUTH_IP_LIMITS.limit]).toBe(429);
    expect(seen).toHaveLength(AUTH_IP_LIMITS.limit);
  });

  it("a signed-in route still forwards its bearer", async () => {
    const { env, seen } = makeEnv();
    const request = new Request("https://api.example.com/v1/auth/session", { headers: { authorization: "Bearer real" } });
    await handleAuthRoute(request, env, "req", "/v1/auth/session");
    expect(seen[0]!.authorization).toBe("Bearer real");
  });
});

describe("HD-5: a bearer nobody has resolved is counted on the address before identity is asked", () => {
  it("stops asking identity past the address's budget", async () => {
    const id = identity(401);
    const env = { IDEMPOTENCY_KV: fakeKv().binding, IDENTITY_WORKER: id.fetcher, ENVIRONMENT: "test" } as Env;
    const statuses: number[] = [];
    for (let i = 0; i <= UNRESOLVED_BEARER_LIMITS.limit; i++) {
      const request = new Request("https://api.example.com/v1/organizations", {
        headers: { authorization: `Bearer made-up-${i}`, "CF-Connecting-IP": "203.0.113.99" },
      });
      const actor = await resolveActor(request, env, `req_${i}`);
      statuses.push("error" in actor ? actor.error.status : 200);
    }
    expect(statuses.slice(0, UNRESOLVED_BEARER_LIMITS.limit).every((s) => s === 401)).toBe(true);
    expect(statuses[UNRESOLVED_BEARER_LIMITS.limit]).toBe(429);
    expect(id.seen).toHaveLength(UNRESOLVED_BEARER_LIMITS.limit);

    // Another address is not held back.
    const other = await resolveActor(
      new Request("https://api.example.com/v1/organizations", { headers: { authorization: "Bearer x", "CF-Connecting-IP": "203.0.113.100" } }),
      env,
      "req_other",
    );
    expect("error" in other && other.error.status).toBe(401);
  });

  it("a bearer this location has already seen resolve is not counted", async () => {
    const kv = fakeKv();
    const env = { IDEMPOTENCY_KV: kv.binding, IDENTITY_WORKER: identity().fetcher, ENVIRONMENT: "test" } as Env;
    const actor = { subjectId: "usr_1", subjectType: "user", email: "u@example.com" };
    const cache = { get: () => Promise.resolve(actor), set: () => Promise.resolve(), evict: () => Promise.resolve() };
    const request = new Request("https://api.example.com/v1/organizations", { headers: { authorization: "Bearer known" } });
    expect(await resolveActor(request, env, "req", { cache })).toEqual(actor);
    expect([...kv.store.keys()].filter((k) => k.includes(":unresolved:"))).toHaveLength(0);
  });
});

describe("HD-5: the Bot API has a limit per address and per bot", () => {
  const TOKEN_A = `1234567890:${"A".repeat(35)}`;
  const TOKEN_B = `1234567890:${"B".repeat(35)}`;

  function botsEnv(): { env: Env; calls: string[] } {
    const calls: string[] = [];
    const bots = {
      fetch(input: string): Promise<Response> {
        calls.push(String(input));
        return Promise.resolve(Response.json({ ok: true, result: {} }));
      },
    } as unknown as Fetcher;
    return { env: { IDEMPOTENCY_KV: fakeKv().binding, BOTS_WORKER: bots, ENVIRONMENT: "test" } as Env, calls };
  }

  function call(env: Env, token: string, ip: string, method = "GET"): Promise<Response> {
    const pathname = `/bot${token}/getMe`;
    return handleBotApiRoute(new Request(`https://api.example.com${pathname}`, { method, headers: { "CF-Connecting-IP": ip } }), env, "req", pathname);
  }

  it("one bot's budget holds across addresses, whichever token is tried with its number", async () => {
    const { env, calls } = botsEnv();
    const statuses: number[] = [];
    for (let i = 0; i <= BOT_API_PER_BOT.limit; i++) {
      statuses.push((await call(env, i % 2 ? TOKEN_A : TOKEN_B, freshIp())).status);
    }
    expect(statuses.slice(0, BOT_API_PER_BOT.limit).every((s) => s === 200)).toBe(true);
    expect(statuses[BOT_API_PER_BOT.limit]).toBe(429);
    expect(calls).toHaveLength(BOT_API_PER_BOT.limit);
  }, 60_000);

  it("one address's budget holds across bots, and the refusal is in the Bot API's shape", async () => {
    const { env, calls } = botsEnv();
    const budget = __rateLimitConfigForTest.bot_api.identity.limit;
    let last: Response | null = null;
    for (let i = 0; i <= budget; i++) {
      last = await call(env, `${1_000_000_000 + i}:${"C".repeat(35)}`, "203.0.113.200", i % 2 ? "POST" : "GET");
    }
    expect(calls).toHaveLength(budget);
    expect(last!.status).toBe(429);
    expect(Number(last!.headers.get("Retry-After"))).toBeGreaterThan(0);
    const body = (await last!.json()) as { ok: boolean; error_code: number; description: string; parameters: { retry_after: number } };
    expect(body.ok).toBe(false);
    expect(body.error_code).toBe(429);
    expect(body.description).toMatch(/^Too Many Requests: retry after \d+$/);
    expect(body.parameters.retry_after).toBeGreaterThan(0);
  }, 60_000);

  it("is limited on the Worker's own route too, GET or POST, on the durable counter", async () => {
    const { env } = botsEnv();
    const kv = fakeKv();
    const pathname = `/bot${TOKEN_A}/getUpdates`;
    const res = await worker.fetch(
      new Request(`https://api.example.com${pathname}`, { headers: { "CF-Connecting-IP": "203.0.113.201" } }),
      { ...env, IDEMPOTENCY_KV: kv.binding } as Env,
    );
    expect(res.status).toBe(200);
    const keys = [...kv.store.keys()];
    expect(keys).toContain("rl:v1:identity:bot_api:anon:bot_api:203.0.113.201");
    expect(keys.some((k) => k.startsWith("rl:v1:target:bot_api:"))).toBe(true);
    // Neither bucket's name holds the token.
    expect(keys.join("\n")).not.toContain("A".repeat(35));
  });
});

describe("HD-5: `anonymous` ignores the bearer; without it the bearer is the caller", () => {
  it("keys on the address when the route needs no session", async () => {
    const kv = fakeKv();
    const env = { IDEMPOTENCY_KV: kv.binding, ENVIRONMENT: "test" } as Env;
    const request = () =>
      new Request("https://api.example.com/v1/auth/login/start", {
        method: "POST",
        headers: { authorization: `Bearer ${Math.random()}`, "CF-Connecting-IP": "203.0.113.9" },
      });
    await enforceRateLimit(request(), "req", env, "auth", { anonymous: true });
    await enforceRateLimit(request(), "req", env, "auth", { anonymous: true });
    expect([...kv.store.keys()]).toEqual(["rl:v1:identity:auth:anon:auth:203.0.113.9"]);
  });
});
