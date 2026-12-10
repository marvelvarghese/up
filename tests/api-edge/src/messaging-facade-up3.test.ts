// Edge facade for the Up messenger's UP3 routes: conversations, sends, the
// device socket, socket tickets and acks.
//
// Asserts:
//   - which paths the facade owns and which methods each takes
//   - a send has its own rate-limit family, and a per-account cap on top
//   - a send keeps no edge idempotency record (the Mailboxes dedupe by key, UP-11)
//   - a socket ticket never is either, whatever header the request carries
//   - the socket upgrade needs no session, forwards only the subprotocol
//     header, drops the query string, refuses a foreign Origin, and hands the
//     101 back as the very object the worker returned
//   - nothing in the edge's source logs a request body

import * as fs from "node:fs";
import * as path from "node:path";
import worker from "@api-edge/index";
import { isMessagingRoute, handleMessagingRoute, messagingRouteFamily } from "@api-edge/messaging-facade";
import { isOrgRoute } from "@api-edge/org-facade";
import { isProjectRoute } from "@api-edge/project-facade";
import { RateLimiterDO } from "@api-edge/rate-limit-do";
import { __rateLimitConfigForTest, __resetRateLimitMemoryForTest } from "@api-edge/rate-limit";
import type { Env } from "@api-edge/env";

interface FetchCall {
  url: string;
  init: RequestInit;
}

const ORG = "org_11111111111111111111111111111111";
const DEV = "dev_22222222222222222222222222222222";
const CNV = "cnv_44444444444444444444444444444444";

const BASE = `/v1/organizations/${ORG}`;
const CONVERSATIONS = `${BASE}/conversations`;
const CONVERSATION = `${CONVERSATIONS}/${CNV}`;
const MEMBERS = `${CONVERSATION}/members`;
const MESSAGES = `${CONVERSATION}/messages`;
const SOCKET = `${BASE}/devices/${DEV}/socket`;
const TICKETS = `${BASE}/devices/${DEV}/socket-tickets`;
const ACKS = `${BASE}/devices/${DEV}/acks`;

function recordingFetcher(
  response: (call: FetchCall) => Response = () => Response.json({ data: {}, meta: { requestId: "req_inner", cursor: null } }),
): { fetcher: Fetcher; calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  const fetcher = {
    fetch(input: string | Request | URL, init?: RequestInit): Promise<Response> {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const call = { url, init: init ?? {} };
      calls.push(call);
      return Promise.resolve(response(call));
    },
  } as unknown as Fetcher;
  return { fetcher, calls };
}

/** A session whose account is the part of the token before the dot. */
function sessionFetcher(): { fetcher: Fetcher; calls: FetchCall[] } {
  return recordingFetcher((call) => {
    const authorization = new Headers(call.init.headers).get("authorization") ?? "";
    const userId = authorization.replace("Bearer ", "").split(".")[0]!;
    return Response.json({
      data: { actor: { actorType: "user", actorId: userId, email: `${userId}@test.com` }, user: { id: userId, email: `${userId}@test.com` } },
    });
  });
}

function rateLimiterNamespace(): { ns: DurableObjectNamespace; keys: string[] } {
  const instances = new Map<string, RateLimiterDO>();
  const keys: string[] = [];
  const ns = {
    idFromName: (name: string) => ({ __key: name }) as unknown as DurableObjectId,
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

function fakeKv(): { kv: KVNamespace; store: Map<string, string> } {
  const store = new Map<string, string>();
  const kv = {
    get: (k: string) => Promise.resolve(store.get(k) ?? null),
    put: (k: string, v: string) => {
      store.set(k, v);
      return Promise.resolve();
    },
    delete: (k: string) => {
      store.delete(k);
      return Promise.resolve();
    },
  } as unknown as KVNamespace;
  return { kv, store };
}

function makeEnv(overrides: Partial<Env> = {}): { env: Env; messaging: FetchCall[]; identity: FetchCall[] } {
  const messaging = recordingFetcher();
  const identity = sessionFetcher();
  const env = {
    ENVIRONMENT: "test",
    IDENTITY_WORKER: identity.fetcher,
    MEMBERSHIP_WORKER: recordingFetcher().fetcher,
    MESSAGING_WORKER: messaging.fetcher,
    ...overrides,
  } as Env;
  return { env, messaging: messaging.calls, identity: identity.calls };
}

function req(
  pathname: string,
  method = "GET",
  init: { body?: string; headers?: Record<string, string>; bearer?: string | null } = {},
): Request {
  const headers: Record<string, string> = { "x-request-id": "req_test", ...(init.headers ?? {}) };
  if (init.bearer !== null) headers.authorization = `Bearer ${init.bearer ?? "usr_test.session"}`;
  const requestInit: RequestInit = { method, headers };
  if (init.body !== undefined) {
    headers["content-type"] = "application/json";
    requestInit.body = init.body;
  }
  return new Request(`https://api.test${pathname}`, requestInit);
}

const LOOP_TIMEOUT_MS = 60_000;

// A token bucket refills as time passes, and a loop of several hundred
// requests takes long enough on a busy runner to earn a token back. The
// counting tests stop the clock so that "the 601st" means the 601st.
const realNow = Date.now;
function stopTheClock(): void {
  const at = realNow();
  Date.now = () => at;
}

beforeEach(() => {
  __resetRateLimitMemoryForTest();
});

afterEach(() => {
  Date.now = realNow;
});

describe("api-edge messaging facade: conversations, sends, socket, acks", () => {
  describe("routes", () => {
    it.each([CONVERSATIONS, CONVERSATION, MEMBERS, MESSAGES, SOCKET, TICKETS, ACKS])("owns %s", (p) => {
      expect(isMessagingRoute(p)).toBe(true);
      // And nobody ahead of or behind it in the dispatch order does.
      expect(isOrgRoute(p)).toBe(false);
      expect(isProjectRoute(p)).toBe(false);
    });

    it.each([
      `${CONVERSATION}/messages/extra`,
      `${CONVERSATION}/acks`,
      `${BASE}/devices/${DEV}/socket/extra`,
      `${BASE}/devices/${DEV}/tickets`,
      `/v1/conversations`,
      `${BASE}/projects/prj_1/conversations`,
    ])("does not own %s", (p) => {
      expect(isMessagingRoute(p)).toBe(false);
    });

    it.each([
      [CONVERSATIONS, "GET"],
      [CONVERSATIONS, "POST"],
      [CONVERSATION, "GET"],
      [MEMBERS, "PUT"],
      [MESSAGES, "POST"],
      [TICKETS, "POST"],
      [ACKS, "POST"],
    ])("forwards %s %s with the resolved actor", async (p, method) => {
      const { env, messaging } = makeEnv();
      const body = method === "GET" ? undefined : "{}";
      const res = await handleMessagingRoute(req(p, method, { ...(body ? { body } : {}), bearer: "usr_alice.s1" }), env, "req_test", p);
      expect(res.status).toBe(200);
      expect(messaging).toHaveLength(1);
      expect(messaging[0]!.url).toBe(`https://messaging.internal${p}`);
      expect((messaging[0]!.init.headers as Headers).get("x-actor-subject-id")).toBe("usr_alice");
      expect((messaging[0]!.init.headers as Headers).get("authorization")).toBeNull();
    });

    it.each([
      [CONVERSATIONS, "DELETE"],
      [CONVERSATION, "DELETE"],
      [CONVERSATION, "PUT"],
      [MEMBERS, "POST"],
      [MEMBERS, "GET"],
      [MESSAGES, "GET"],
      [MESSAGES, "PUT"],
      [SOCKET, "POST"],
      [TICKETS, "GET"],
      [ACKS, "GET"],
      [ACKS, "DELETE"],
    ])("refuses %s %s with 405 and never calls the worker", async (p, method) => {
      const { env, messaging } = makeEnv();
      const res = await handleMessagingRoute(req(p, method), env, "req_test", p);
      expect(res.status).toBe(405);
      expect(messaging).toHaveLength(0);
    });

    it("forwards a send's body untouched, as the stream it arrived as", async () => {
      const { env, messaging } = makeEnv();
      const body = JSON.stringify({ senderDeviceId: DEV, envelopes: [{ deviceId: DEV, type: 1, ciphertext: "b3BhcXVl" }] });
      await handleMessagingRoute(req(MESSAGES, "POST", { body }), env, "req_test", MESSAGES);
      expect(await new Response(messaging[0]!.init.body as BodyInit).text()).toBe(body);
    });

    it("forwards the conversation list's paging query", async () => {
      const { env, messaging } = makeEnv();
      await handleMessagingRoute(req(`${CONVERSATIONS}?limit=10&cursor=abc`), env, "req_test", CONVERSATIONS);
      expect(messaging[0]!.url).toBe(`https://messaging.internal${CONVERSATIONS}?limit=10&cursor=abc`);
    });

    it("needs a session for every route but the socket upgrade", async () => {
      for (const [p, method] of [
        [CONVERSATIONS, "GET"],
        [MESSAGES, "POST"],
        [TICKETS, "POST"],
        [ACKS, "POST"],
      ] as const) {
        const { env, messaging } = makeEnv();
        const res = await handleMessagingRoute(req(p, method, { bearer: null, ...(method === "POST" ? { body: "{}" } : {}) }), env, "req_test", p);
        expect([p, res.status]).toEqual([p, 401]);
        expect(messaging).toHaveLength(0);
      }
    });
  });

  // ── Rate limits ───────────────────────────────────────────

  describe("rate limiting", () => {
    it("gives sends and the socket upgrade their own families", () => {
      expect(messagingRouteFamily(MESSAGES)).toBe("messaging_send");
      expect(messagingRouteFamily(SOCKET)).toBe("messaging_socket");
      for (const p of [CONVERSATIONS, CONVERSATION, MEMBERS, TICKETS, ACKS]) {
        expect(messagingRouteFamily(p)).toBe("messaging");
      }
      expect(__rateLimitConfigForTest.messaging_send.identity).toEqual({ limit: 300, windowSec: 60 });
      expect(__rateLimitConfigForTest.messaging_socket.identity).toEqual({ limit: 300, windowSec: 60 });
    });

    it("caps an account's sends across all of its sessions at 600 a minute", async () => {
      const { ns, keys } = rateLimiterNamespace();
      const { env, messaging } = makeEnv({ RATE_LIMITER_DO: ns });
      stopTheClock();
      const statuses: number[] = [];
      // Three sessions, 200 sends each: every session is under its own 300.
      for (let i = 0; i < 601; i++) {
        const res = await handleMessagingRoute(
          req(MESSAGES, "POST", { body: "{}", bearer: `usr_chatty.session${i % 3}` }),
          env,
          "req_test",
          MESSAGES,
        );
        statuses.push(res.status);
      }
      expect(statuses.slice(0, 600).every((s) => s === 200)).toBe(true);
      expect(statuses[600]).toBe(429);
      expect(messaging).toHaveLength(600);
      expect(keys).toContain("rl:v1:account:messaging_send:usr_chatty");
    }, LOOP_TIMEOUT_MS);

    it("does not put an account cap on ordinary messaging routes", async () => {
      const { ns, keys } = rateLimiterNamespace();
      const { env } = makeEnv({ RATE_LIMITER_DO: ns });
      await handleMessagingRoute(req(ACKS, "POST", { body: "{}" }), env, "req_test", ACKS);
      expect(keys.some((k) => k.includes(":account:"))).toBe(false);
    });

    it("keeps no idempotency record for a send (the Mailboxes dedupe by key, UP-11): every request is forwarded with its key", async () => {
      const { kv, store } = fakeKv();
      const limited = { status: 429 };
      const downstream = recordingFetcher(() =>
        limited.status === 429
          ? Response.json({ error: { code: "rate_limited", message: "slow down", details: {}, requestId: "r" } }, { status: 429 })
          : Response.json({ data: { sentAt: "now", envelopes: [], dropped: [] } }, { status: 201 }),
      );
      const { env } = makeEnv({ IDEMPOTENCY_KV: kv, MESSAGING_WORKER: downstream.fetcher });
      const headers = { "idempotency-key": "send-0001-aaaaaaaaaaaaaaaa" };

      const first = await handleMessagingRoute(req(MESSAGES, "POST", { body: "{}", headers }), env, "req_test", MESSAGES);
      expect(first.status).toBe(429);

      limited.status = 201;
      const retry = await handleMessagingRoute(req(MESSAGES, "POST", { body: "{}", headers }), env, "req_test", MESSAGES);
      expect(retry.status).toBe(201);
      const repeat = await handleMessagingRoute(req(MESSAGES, "POST", { body: "{}", headers }), env, "req_test", MESSAGES);
      expect(repeat.status).toBe(201);
      expect(repeat.headers.get("x-saas-replay-source")).toBeNull();

      // Nothing in KV, every request reached the worker, each carrying the key it came with.
      expect([...store.keys()].filter((k) => k.startsWith("idem:"))).toEqual([]);
      expect(downstream.calls).toHaveLength(3);
      for (const call of downstream.calls) expect(new Headers(call.init.headers).get("idempotency-key")).toBe(headers["idempotency-key"]);
    });

    it("still refuses a malformed Idempotency-Key on a send, before the worker is called", async () => {
      const downstream = recordingFetcher(() => Response.json({ data: {} }, { status: 201 }));
      const { env } = makeEnv({ MESSAGING_WORKER: downstream.fetcher });
      const res = await handleMessagingRoute(
        req(MESSAGES, "POST", { body: "{}", headers: { "idempotency-key": "x".repeat(300) } }),
        env,
        "req_test",
        MESSAGES,
      );
      expect(res.status).toBe(400);
      expect(downstream.calls).toHaveLength(0);
    });
  });

  // ── Socket tickets ────────────────────────────────────────

  describe("socket tickets", () => {
    it("are never written to the idempotency store, and each request mints anew", async () => {
      const { kv, store } = fakeKv();
      let minted = 0;
      const downstream = recordingFetcher(() =>
        Response.json({ data: { ticket: `ticket-${++minted}`, expiresAt: "soon" } }, { status: 201, headers: { "cache-control": "no-store" } }),
      );
      const { env } = makeEnv({ IDEMPOTENCY_KV: kv, MESSAGING_WORKER: downstream.fetcher });
      const headers = { "idempotency-key": "ticket-0001-aaaaaaaaaaaaaaaa" };

      const first = await handleMessagingRoute(req(TICKETS, "POST", { headers }), env, "req_test", TICKETS);
      const second = await handleMessagingRoute(req(TICKETS, "POST", { headers }), env, "req_test", TICKETS);
      expect([first.status, second.status]).toEqual([201, 201]);
      expect(((await first.json()) as { data: { ticket: string } }).data.ticket).toBe("ticket-1");
      expect(((await second.json()) as { data: { ticket: string } }).data.ticket).toBe("ticket-2");
      expect(second.headers.get("x-saas-replay-source")).toBeNull();
      expect(second.headers.get("cache-control")).toBe("no-store");
      // Nothing about a ticket was kept anywhere at the edge.
      expect([...store.entries()].filter(([k, v]) => k.startsWith("idem:") || v.includes("ticket-"))).toEqual([]);
    });

    it("are still rate-limited", async () => {
      const { ns } = rateLimiterNamespace();
      const { env } = makeEnv({ RATE_LIMITER_DO: ns });
      stopTheClock();
      let last: Response | undefined;
      for (let i = 0; i < 61; i++) last = await handleMessagingRoute(req(TICKETS, "POST"), env, "req_test", TICKETS);
      expect(last!.status).toBe(429);
    }, LOOP_TIMEOUT_MS);
  });

  // ── The socket upgrade ────────────────────────────────────

  describe("the socket upgrade", () => {
    /** What workerd hands back for an accepted upgrade: a 101 carrying the socket. Node cannot construct one. */
    function upgraded(): Response {
      return { status: 101, webSocket: { marker: "the socket" }, headers: new Headers({ "sec-websocket-protocol": "up.v1" }) } as unknown as Response;
    }

    function socketRequest(headers: Record<string, string> = {}, query = ""): Request {
      return new Request(`https://api.test${SOCKET}${query}`, {
        method: "GET",
        headers: { upgrade: "websocket", "sec-websocket-protocol": "up.v1, up.ticket.TICKET", ...headers },
      });
    }

    it("hands the worker's 101 back as the very same object, through the whole Worker", async () => {
      const answer = upgraded();
      const downstream = recordingFetcher(() => answer);
      const { env, identity } = makeEnv({ MESSAGING_WORKER: downstream.fetcher });

      const res = await worker.fetch(socketRequest({ origin: "http://localhost:3000" }), env);
      // Not a copy with CORS headers, not a rebuilt Response: a rebuilt one would have lost the socket.
      expect(res).toBe(answer);
      // No session was looked up: there is none on a WebSocket.
      expect(identity).toHaveLength(0);
    });

    it("forwards the subprotocol header and nothing a browser could use to pose as someone", async () => {
      const downstream = recordingFetcher(() => upgraded());
      const { env } = makeEnv({ MESSAGING_WORKER: downstream.fetcher });
      await handleMessagingRoute(
        socketRequest({
          authorization: "Bearer usr_someone.session",
          cookie: "session=abc",
          "x-actor-subject-id": "usr_forged",
          "x-actor-subject-type": "user",
        }),
        env,
        "req_test",
        SOCKET,
      );
      const headers = downstream.calls[0]!.init.headers as Headers;
      expect(headers.get("upgrade")).toBe("websocket");
      expect(headers.get("sec-websocket-protocol")).toBe("up.v1, up.ticket.TICKET");
      expect(headers.get("x-request-id")).toBe("req_test");
      expect(headers.get("x-actor-subject-id")).toBeNull();
      expect(headers.get("x-actor-subject-type")).toBeNull();
      expect(headers.get("authorization")).toBeNull();
      expect(headers.get("cookie")).toBeNull();
      expect(downstream.calls[0]!.init.method).toBe("GET");
    });

    it("drops the query string: a credential in the URL goes nowhere", async () => {
      const downstream = recordingFetcher(() => upgraded());
      const { env } = makeEnv({ MESSAGING_WORKER: downstream.fetcher });
      await handleMessagingRoute(socketRequest({}, "?ticket=abc&token=sps_ses_secret"), env, "req_test", SOCKET);
      expect(downstream.calls[0]!.url).toBe(`https://messaging.internal${SOCKET}`);
    });

    it.each([
      ["stage", "https://up-web-console-next-stage.cookpool.workers.dev", true],
      ["stage", "https://stage.up.example.com", true],
      ["stage", "https://evil.example", false],
      ["stage", "http://localhost:3000", true],
      ["prod", "https://up-web-console-next-stage.cookpool.workers.dev", false],
      ["prod", "https://prod.up.example.com", true],
      ["prod", "https://prod.up.example.com.evil.example", false],
      ["prod", "null", false],
    ])("in %s, an upgrade from origin %s is let through: %s", async (environment, origin, allowed) => {
      const downstream = recordingFetcher(() => upgraded());
      const { env } = makeEnv({
        MESSAGING_WORKER: downstream.fetcher,
        ENVIRONMENT: environment,
        CONSOLE_CUSTOM_DOMAIN: `${environment}.up.example.com`,
      });
      const res = await handleMessagingRoute(socketRequest({ origin }), env, "req_test", SOCKET);
      expect(res.status).toBe(allowed ? 101 : 403);
      expect(downstream.calls).toHaveLength(allowed ? 1 : 0);
    });

    it("lets a client with no Origin (not a browser) reach the worker, where it still needs a ticket", async () => {
      const refusing = recordingFetcher(() => Response.json({ error: { code: "unauthenticated" } }, { status: 401 }));
      const { env } = makeEnv({ MESSAGING_WORKER: refusing.fetcher, ENVIRONMENT: "prod" });
      const res = await handleMessagingRoute(
        new Request(`https://api.test${SOCKET}`, { headers: { upgrade: "websocket" } }),
        env,
        "req_test",
        SOCKET,
      );
      expect(res.status).toBe(401);
      expect(refusing.calls).toHaveLength(1);
    });

    it("answers 426 to a request that is not an upgrade, without calling the worker", async () => {
      const { env, messaging } = makeEnv();
      const res = await handleMessagingRoute(req(SOCKET, "GET"), env, "req_test", SOCKET);
      expect(res.status).toBe(426);
      expect(messaging).toHaveLength(0);
    });

    it("passes a refusal through as it is", async () => {
      const refusing = recordingFetcher(() => Response.json({ error: { code: "unauthenticated" } }, { status: 401 }));
      const { env } = makeEnv({ MESSAGING_WORKER: refusing.fetcher });
      const res = await worker.fetch(socketRequest(), env);
      expect(res.status).toBe(401);
    });

    it("answers 503 when the messaging worker is not bound or throws", async () => {
      const { env } = makeEnv();
      delete env.MESSAGING_WORKER;
      expect((await handleMessagingRoute(socketRequest(), env, "req_test", SOCKET)).status).toBe(503);
      const throwing = { fetch: () => Promise.reject(new Error("down")) } as unknown as Fetcher;
      const second = makeEnv({ MESSAGING_WORKER: throwing });
      expect((await handleMessagingRoute(socketRequest(), second.env, "req_test", SOCKET)).status).toBe(503);
    });

    it("is rate-limited per address, in its own family", async () => {
      const downstream = recordingFetcher(() => upgraded());
      const { env } = makeEnv({ MESSAGING_WORKER: downstream.fetcher });
      stopTheClock();
      const statuses: number[] = [];
      for (let i = 0; i < 301; i++) {
        const res = await handleMessagingRoute(socketRequest({ "cf-connecting-ip": "203.0.113.7" }), env, "req_test", SOCKET);
        statuses.push(res.status);
      }
      expect(statuses.slice(0, 300).every((s) => s === 101)).toBe(true);
      expect(statuses[300]).toBe(429);
      const elsewhere = await handleMessagingRoute(socketRequest({ "cf-connecting-ip": "203.0.113.8" }), env, "req_test", SOCKET);
      expect(elsewhere.status).toBe(101);
    });
  });

  it("the facade's source reads no request body and logs none", () => {
    const source = fs.readFileSync(
      path.resolve(path.dirname(new URL(import.meta.url).pathname), "../../../apps/api-edge/src/messaging-facade.ts"),
      "utf-8",
    );
    expect(source).not.toMatch(/request\.(json|text|arrayBuffer|formData)\(/);
    expect(source).not.toMatch(/console\./);
  });
});
