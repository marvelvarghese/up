// Edge facade for the Up messenger key directory (up-messenger UP2).
//
// Asserts:
//   - which paths the facade owns, and that it takes the bundle route before
//     the org facade (which owns /members/{id})
//   - the method allow-list per route
//   - the session is resolved and the actor forwarded; actor headers a
//     browser sends are never passed through
//   - POST and PUT bodies are forwarded; GET and DELETE carry none
//   - a bundle fetch is rate-limited on the durable limiter at 60 a minute
//     per caller, although it is a GET

import worker from "@api-edge/index";
import { isMessagingRoute, handleMessagingRoute, messagingRouteFamily } from "@api-edge/messaging-facade";
import { isOrgRoute } from "@api-edge/org-facade";
import { RateLimiterDO } from "@api-edge/rate-limit-do";
import { __rateLimitConfigForTest, __resetRateLimitMemoryForTest } from "@api-edge/rate-limit";
import type { Env } from "@api-edge/env";

interface FetchCall {
  url: string;
  init: RequestInit;
}

const ORG = "org_11111111111111111111111111111111";
const DEV = "dev_22222222222222222222222222222222";
const USER = "usr_33333333333333333333333333333333";

const DEVICES = `/v1/organizations/${ORG}/devices`;
const DEVICE = `${DEVICES}/${DEV}`;
const PREKEYS = `${DEVICE}/prekeys`;
const PREKEY_COUNT = `${PREKEYS}/count`;
const BUNDLES = `/v1/organizations/${ORG}/members/${USER}/prekey-bundles`;

function recordingFetcher(
  response: () => Response = () => Response.json({ data: {}, meta: { requestId: "req_inner", cursor: null } }),
): { fetcher: Fetcher; calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  const fetcher = {
    fetch(input: string | Request | URL, init?: RequestInit): Promise<Response> {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      calls.push({ url, init: init ?? {} });
      return Promise.resolve(response());
    },
    connect() {
      throw new Error("not implemented");
    },
  } as unknown as Fetcher;
  return { fetcher, calls };
}

function sessionFetcher(userId = "usr_abc123"): Fetcher {
  return recordingFetcher(() =>
    Response.json({
      data: {
        actor: { actorType: "user", actorId: userId, email: "user@test.com" },
        session: { id: "ses_abc" },
        user: { id: userId, email: "user@test.com", displayName: "Test" },
      },
      meta: { requestId: "req_inner", cursor: null },
    }),
  ).fetcher;
}

/** A session whose account is the part of the token before the dot: several tokens, one account. */
function tokenNamedSessionFetcher(): Fetcher {
  return {
    fetch(_input: string | Request | URL, init?: RequestInit): Promise<Response> {
      const authorization = new Headers(init?.headers).get("authorization") ?? "";
      const userId = authorization.replace("Bearer ", "").split(".")[0]!;
      return Promise.resolve(
        Response.json({
          data: {
            actor: { actorType: "user", actorId: userId, email: `${userId}@test.com` },
            user: { id: userId, email: `${userId}@test.com` },
          },
        }),
      );
    },
  } as unknown as Fetcher;
}

/** Routes idFromName→get→fetch to a per-key in-memory RateLimiterDO instance. */
function rateLimiterNamespace(): { ns: DurableObjectNamespace; keys: string[] } {
  const instances = new Map<string, RateLimiterDO>();
  const keys: string[] = [];
  const ns = {
    idFromName(name: string) {
      return { __key: name } as unknown as DurableObjectId;
    },
    get(id: unknown) {
      const key = (id as { __key: string }).__key;
      return {
        async fetch(input: RequestInfo, init?: RequestInit) {
          keys.push(key);
          let instance = instances.get(key);
          if (!instance) {
            instance = new RateLimiterDO({} as DurableObjectState, {});
            instances.set(key, instance);
          }
          return instance.fetch(new Request(input as string, init));
        },
      };
    },
  } as unknown as DurableObjectNamespace;
  return { ns, keys };
}

function makeEnv(overrides: Partial<Env> = {}): { env: Env; messaging: FetchCall[] } {
  const messaging = recordingFetcher();
  const env = {
    ENVIRONMENT: "test",
    IDENTITY_WORKER: sessionFetcher(),
    MEMBERSHIP_WORKER: recordingFetcher().fetcher,
    MESSAGING_WORKER: messaging.fetcher,
    ...overrides,
  } as Env;
  return { env, messaging: messaging.calls };
}

function req(path: string, method = "GET", init: { body?: string; headers?: Record<string, string>; bearer?: string | null } = {}): Request {
  const headers: Record<string, string> = { "x-request-id": "req_test", ...(init.headers ?? {}) };
  if (init.bearer !== null) headers.authorization = `Bearer ${init.bearer ?? "tok_test"}`;
  const requestInit: RequestInit = { method, headers };
  if (init.body !== undefined) {
    headers["content-type"] = "application/json";
    requestInit.body = init.body;
  }
  return new Request(`https://api.test${path}`, requestInit);
}

// Sixty-one requests through the whole facade: quick alone, slow on a runner
// that is running every other suite at the same time.
const LOOP_TIMEOUT_MS = 30_000;

// The limiter's buckets refill as time passes (one bundle token a second),
// and sixty-one requests through the whole facade can take longer than that
// on a runner that is busy with every other suite. The clock is stopped for
// each test, so "the 61st request in a minute" is exactly that.
const realNow = Date.now;

beforeEach(() => {
  __resetRateLimitMemoryForTest();
  const at = realNow();
  Date.now = () => at;
});

afterEach(() => {
  Date.now = realNow;
});

describe("api-edge messaging facade", () => {
  describe("isMessagingRoute", () => {
    it.each([DEVICES, DEVICE, PREKEYS, PREKEY_COUNT, BUNDLES])("owns %s", (path) => {
      expect(isMessagingRoute(path)).toBe(true);
    });

    it.each([
      `/v1/organizations/${ORG}`,
      `/v1/organizations/${ORG}/members`,
      `/v1/organizations/${ORG}/members/${USER}`,
      `/v1/organizations/${ORG}/members/${USER}/prekey-bundles/extra`,
      `/v1/organizations/${ORG}/devices/${DEV}/prekeys/count/extra`,
      `/v1/organizations/${ORG}/projects/prj_1/devices`,
      `/v1/devices`,
      `/v2/organizations/${ORG}/devices`,
    ])("does not own %s", (path) => {
      expect(isMessagingRoute(path)).toBe(false);
    });

    it("does not overlap the org facade", () => {
      for (const path of [DEVICES, DEVICE, PREKEYS, PREKEY_COUNT, BUNDLES]) {
        expect(isOrgRoute(path)).toBe(false);
      }
    });
  });

  describe("method allow-list", () => {
    it.each([
      [DEVICES, "GET"],
      [DEVICES, "POST"],
      [DEVICE, "DELETE"],
      [PREKEYS, "PUT"],
      [PREKEY_COUNT, "GET"],
      [BUNDLES, "GET"],
    ])("forwards %s %s", async (path, method) => {
      const { env, messaging } = makeEnv();
      const body = method === "POST" || method === "PUT" ? "{}" : undefined;
      const res = await handleMessagingRoute(req(path, method, { ...(body ? { body } : {}) }), env, "req_test", path);
      expect(res.status).toBe(200);
      expect(messaging).toHaveLength(1);
      expect(messaging[0]!.init.method).toBe(method);
    });

    it.each([
      [DEVICES, "DELETE"],
      [DEVICES, "PUT"],
      [DEVICE, "GET"],
      [DEVICE, "PATCH"],
      [PREKEYS, "POST"],
      [PREKEYS, "GET"],
      [PREKEY_COUNT, "PUT"],
      [BUNDLES, "POST"],
      [BUNDLES, "DELETE"],
    ])("refuses %s %s with 405 and never calls the worker", async (path, method) => {
      const { env, messaging } = makeEnv();
      const res = await handleMessagingRoute(req(path, method), env, "req_test", path);
      expect(res.status).toBe(405);
      expect(messaging).toHaveLength(0);
    });
  });

  describe("forwarding", () => {
    it("targets the same path and query on the messaging worker", async () => {
      const { env, messaging } = makeEnv();
      await handleMessagingRoute(req(`${BUNDLES}?x=1`), env, "req_test", BUNDLES);
      expect(messaging[0]!.url).toBe(`https://messaging.internal${BUNDLES}?x=1`);
    });

    it("forwards the resolved actor, and drops actor headers the browser sent", async () => {
      const { env, messaging } = makeEnv({ IDENTITY_WORKER: sessionFetcher("usr_real") });
      await handleMessagingRoute(
        req(DEVICES, "GET", {
          headers: {
            "x-actor-subject-id": "usr_forged",
            "x-actor-subject-type": "system",
            "x-actor-email": "forged@test.com",
          },
        }),
        env,
        "req_test",
        DEVICES,
      );
      const headers = messaging[0]!.init.headers as Headers;
      expect(headers.get("x-actor-subject-id")).toBe("usr_real");
      expect(headers.get("x-actor-subject-type")).toBe("user");
      expect(headers.get("x-actor-email")).toBe("user@test.com");
      expect(headers.get("x-request-id")).toBe("req_test");
      // The session token stops at the edge.
      expect(headers.get("authorization")).toBeNull();
    });

    it("forwards the body of a POST and a PUT, and none for GET or DELETE", async () => {
      const { env, messaging } = makeEnv();
      await handleMessagingRoute(req(DEVICES, "POST", { body: '{"name":"Laptop"}' }), env, "req_test", DEVICES);
      await handleMessagingRoute(req(PREKEYS, "PUT", { body: '{"oneTimePreKeys":[]}' }), env, "req_test", PREKEYS);
      await handleMessagingRoute(req(DEVICES, "GET"), env, "req_test", DEVICES);
      await handleMessagingRoute(req(DEVICE, "DELETE"), env, "req_test", DEVICE);

      expect(await new Response(messaging[0]!.init.body as BodyInit).text()).toBe('{"name":"Laptop"}');
      expect(await new Response(messaging[1]!.init.body as BodyInit).text()).toBe('{"oneTimePreKeys":[]}');
      expect((messaging[0]!.init.headers as Headers).get("content-type")).toBe("application/json");
      expect(messaging[2]!.init.body).toBeUndefined();
      expect(messaging[3]!.init.body).toBeUndefined();
    });

    it("passes the worker's status and body through", async () => {
      const conflict = recordingFetcher(() =>
        Response.json(
          { error: { code: "identity_key_mismatch", message: "x", details: {}, requestId: "req_inner" } },
          { status: 409 },
        ),
      );
      const { env } = makeEnv({ MESSAGING_WORKER: conflict.fetcher });
      const res = await handleMessagingRoute(req(DEVICES, "POST", { body: "{}" }), env, "req_test", DEVICES);
      expect(res.status).toBe(409);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe("identity_key_mismatch");
    });
  });

  describe("sessions and availability", () => {
    it("answers 401 without a bearer token and never calls the worker", async () => {
      const { env, messaging } = makeEnv();
      const res = await handleMessagingRoute(req(BUNDLES, "GET", { bearer: null }), env, "req_test", BUNDLES);
      expect(res.status).toBe(401);
      expect(messaging).toHaveLength(0);
    });

    it("answers 401 when identity rejects the session", async () => {
      const rejecting = recordingFetcher(() => new Response("no", { status: 401 }));
      const { env, messaging } = makeEnv({ IDENTITY_WORKER: rejecting.fetcher });
      const res = await handleMessagingRoute(req(DEVICES, "GET", { bearer: "tok_rejected" }), env, "req_test", DEVICES);
      expect(res.status).toBe(401);
      expect(messaging).toHaveLength(0);
    });

    it("answers 503 when the messaging worker is not bound", async () => {
      const { env } = makeEnv();
      delete env.MESSAGING_WORKER;
      const res = await handleMessagingRoute(req(DEVICES), env, "req_test", DEVICES);
      expect(res.status).toBe(503);
    });

    it("answers 503 when the messaging worker throws", async () => {
      const throwing = {
        fetch: () => Promise.reject(new Error("connection refused")),
        connect() {
          throw new Error("not implemented");
        },
      } as unknown as Fetcher;
      const { env } = makeEnv({ MESSAGING_WORKER: throwing });
      const res = await handleMessagingRoute(req(DEVICES, "GET", { bearer: "tok_throwing" }), env, "req_test", DEVICES);
      expect(res.status).toBe(503);
    });
  });

  describe("through the worker entrypoint", () => {
    it("routes every messaging path to the messaging worker, not to membership", async () => {
      const membership = recordingFetcher();
      const { env, messaging } = makeEnv({ MEMBERSHIP_WORKER: membership.fetcher });
      for (const [path, method] of [
        [DEVICES, "GET"],
        [DEVICE, "DELETE"],
        [PREKEY_COUNT, "GET"],
        [BUNDLES, "GET"],
      ] as const) {
        const res = await worker.fetch(req(path, method), env);
        expect(res.status).toBe(200);
      }
      expect(messaging).toHaveLength(4);
      expect(membership.calls).toHaveLength(0);
    });

    it("still routes /members/{id} to membership", async () => {
      const membership = recordingFetcher();
      const { env, messaging } = makeEnv({ MEMBERSHIP_WORKER: membership.fetcher });
      await worker.fetch(req(`/v1/organizations/${ORG}/members/mbr_1`, "DELETE"), env);
      expect(membership.calls).toHaveLength(1);
      expect(messaging).toHaveLength(0);
    });
  });

  describe("rate limiting", () => {
    it("puts bundle fetches in their own family, and everything else in messaging", () => {
      expect(messagingRouteFamily(BUNDLES)).toBe("prekey_bundles");
      for (const path of [DEVICES, DEVICE, PREKEYS, PREKEY_COUNT]) {
        expect(messagingRouteFamily(path)).toBe("messaging");
      }
    });

    it("allows 120 bundle fetches a minute per caller", () => {
      expect(__rateLimitConfigForTest.prekey_bundles.identity).toEqual({ limit: 120, windowSec: 60 });
    });

    it("limits a bundle GET on the durable limiter: the 121st fetch in a minute is refused", async () => {
      const { ns, keys } = rateLimiterNamespace();
      const { env, messaging } = makeEnv({ RATE_LIMITER_DO: ns });

      const statuses: number[] = [];
      for (let i = 0; i < 121; i++) {
        const res = await handleMessagingRoute(req(BUNDLES, "GET", { bearer: "tok_drainer" }), env, "req_test", BUNDLES);
        statuses.push(res.status);
      }
      expect(statuses.slice(0, 120)).toEqual(Array.from({ length: 120 }, () => 200));
      expect(statuses[120]).toBe(429);
      // The refused fetch never reached the worker, so it spent no prekey.
      expect(messaging).toHaveLength(120);
      // Counted in Durable Objects (cross-isolate), under its own family.
      expect(keys.some((k) => k.startsWith("rl:v1:identity:prekey_bundles:bearer:"))).toBe(true);
      expect(keys.some((k) => k === `rl:v1:org:prekey_bundles:${ORG}`)).toBe(true);
    }, LOOP_TIMEOUT_MS);

    it("answers the refusal in the rate_limited envelope with Retry-After", async () => {
      const { ns } = rateLimiterNamespace();
      const { env } = makeEnv({ RATE_LIMITER_DO: ns });
      let last: Response | undefined;
      for (let i = 0; i < 121; i++) {
        last = await handleMessagingRoute(req(BUNDLES, "GET", { bearer: "tok_envelope" }), env, "req_test", BUNDLES);
      }
      expect(last!.status).toBe(429);
      expect(Number(last!.headers.get("Retry-After"))).toBeGreaterThanOrEqual(1);
      const body = (await last!.json()) as { error: { code: string; details: { scope: string } } };
      expect(body.error.code).toBe("rate_limited");
      expect(body.error.details.scope).toBe("identity");
    }, LOOP_TIMEOUT_MS);

    it("gives each account its own bundle budget", async () => {
      const { ns } = rateLimiterNamespace();
      const { env } = makeEnv({ RATE_LIMITER_DO: ns, IDENTITY_WORKER: tokenNamedSessionFetcher() });
      for (let i = 0; i < 120; i++) {
        await handleMessagingRoute(req(BUNDLES, "GET", { bearer: "usr_first.session1" }), env, "req_test", BUNDLES);
      }
      const other = await handleMessagingRoute(req(BUNDLES, "GET", { bearer: "usr_second.session1" }), env, "req_test", BUNDLES);
      expect(other.status).toBe(200);
    }, LOOP_TIMEOUT_MS);

    it("counts per ACCOUNT, not per session: a second session does not get a second budget", async () => {
      const { ns, keys } = rateLimiterNamespace();
      const { env, messaging } = makeEnv({ RATE_LIMITER_DO: ns, IDENTITY_WORKER: tokenNamedSessionFetcher() });
      await exhaustAcrossSessions(env);
      // The refused fetches never reached the worker, so they spent no prekey.
      expect(messaging).toHaveLength(121);
      expect(keys).toContain("rl:v1:account:prekey_bundles:usr_drainer");
    }, LOOP_TIMEOUT_MS);

    async function exhaustAcrossSessions(env: Env): Promise<void> {
      // Eighty fetches from one browser, forty from another: 120 for the account.
      for (let i = 0; i < 80; i++) {
        const res = await handleMessagingRoute(req(BUNDLES, "GET", { bearer: "usr_drainer.laptop" }), env, "req_test", BUNDLES);
        expect(res.status).toBe(200);
      }
      for (let i = 0; i < 40; i++) {
        const res = await handleMessagingRoute(req(BUNDLES, "GET", { bearer: "usr_drainer.phone" }), env, "req_test", BUNDLES);
        expect(res.status).toBe(200);
      }
      // Each session token is far below its own 120. The account is not.
      const refused = await handleMessagingRoute(req(BUNDLES, "GET", { bearer: "usr_drainer.phone" }), env, "req_test", BUNDLES);
      expect(refused.status).toBe(429);
      expect(Number(refused.headers.get("Retry-After"))).toBeGreaterThanOrEqual(1);
      const body = (await refused.json()) as { error: { code: string; details: { scope: string } } };
      expect(body.error.code).toBe("rate_limited");
      expect(body.error.details.scope).toBe("account");
      // A third session of the same account is refused too; another account is not.
      const third = await handleMessagingRoute(req(BUNDLES, "GET", { bearer: "usr_drainer.tablet" }), env, "req_test", BUNDLES);
      expect(third.status).toBe(429);
      const someoneElse = await handleMessagingRoute(req(BUNDLES, "GET", { bearer: "usr_other.laptop" }), env, "req_test", BUNDLES);
      expect(someoneElse.status).toBe(200);
    }

    it("does not spend the bundle budget on other messaging reads", async () => {
      const { ns, keys } = rateLimiterNamespace();
      const { env } = makeEnv({ RATE_LIMITER_DO: ns });
      await handleMessagingRoute(req(PREKEY_COUNT, "GET", { bearer: "tok_reader" }), env, "req_test", PREKEY_COUNT);
      // An ordinary read is limited in-isolate: no bucket of its family is on
      // the Durable Object. (The one durable count is the client address's,
      // for a bearer this location has not seen resolve yet: HD-5.)
      expect(keys.filter((k) => !k.startsWith("rl:v1:unresolved:"))).toHaveLength(0);
    });
  });
});
