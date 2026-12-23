import * as fs from "node:fs";
import * as path from "node:path";
import { handleMessagingRoute, isMessagingRoute, messagingRouteFamily } from "@api-edge/messaging-facade";
import { RateLimiterDO } from "@api-edge/rate-limit-do";
import {
  AUTH_IP_LIMITS,
  AUTH_TARGET_LIMITS,
  BOT_API_PER_BOT,
  UNRESOLVED_BEARER_LIMITS,
  __rateLimitConfigForTest,
  __resetRateLimitMemoryForTest,
} from "@api-edge/rate-limit";
import type { Env } from "@api-edge/env";
import worker from "@api-edge/index";

// up-hardening HD-3 at the edge:
//  1. every messaging route the edge serves needs a session (401 without one)
//     and forwards nothing without it; the socket upgrade needs its ticket;
//  2. the limits table in specs/epics/up-hardening/threat-model.md is the
//     code's table, family by family;
//  3. the limits refuse: sends, bundles, Status and uploads each answer 429
//     past their per-caller budget.

const ROOT = path.resolve(process.cwd(), "../..");
const ORG = "org_11111111111111111111111111111111";
const HEX = "0123456789abcdef0123456789abcdef";
const B = `/v1/organizations/${ORG}`;

const ROUTES: Array<[pattern: string, method: string, path: string]> = [
  ["DEVICES_RE", "GET", `${B}/devices`],
  ["DEVICES_RE", "POST", `${B}/devices`],
  ["DEVICE_LINKS_RE", "POST", `${B}/devices/links`],
  ["DEVICE_LINK_RE", "GET", `${B}/devices/links/ABCD`],
  ["DEVICE_LINK_RE", "DELETE", `${B}/devices/links/ABCD`],
  ["DEVICE_LINK_APPROVE_RE", "POST", `${B}/devices/links/ABCD/approve`],
  ["DEVICE_RE", "DELETE", `${B}/devices/dev_${HEX}`],
  ["DEVICE_PREKEYS_RE", "PUT", `${B}/devices/dev_${HEX}/prekeys`],
  ["DEVICE_PREKEY_COUNT_RE", "GET", `${B}/devices/dev_${HEX}/prekeys/count`],
  ["DEVICE_SOCKET_RE", "GET", `${B}/devices/dev_${HEX}/socket`],
  ["DEVICE_SOCKET_TICKETS_RE", "POST", `${B}/devices/dev_${HEX}/socket-tickets`],
  ["DEVICE_ACKS_RE", "POST", `${B}/devices/dev_${HEX}/acks`],
  ["DEVICE_PUSH_SUBSCRIPTION_RE", "PUT", `${B}/devices/dev_${HEX}/push-subscription`],
  ["DEVICE_PUSH_SUBSCRIPTION_RE", "DELETE", `${B}/devices/dev_${HEX}/push-subscription`],
  ["PUSH_CONFIG_RE", "GET", `${B}/push/config`],
  ["DEVICE_MESH_CREDENTIAL_RE", "POST", `${B}/devices/dev_${HEX}/mesh-credential`],
  ["MESH_OFFLINE_PACK_RE", "GET", `${B}/mesh/offline-pack`],
  ["MESH_BRIDGE_RE", "POST", `${B}/mesh/bridge`],
  ["DEVICE_NATIVE_PUSH_RE", "PUT", `${B}/devices/dev_${HEX}/native-push`],
  ["MEMBER_PREKEY_BUNDLES_RE", "GET", `${B}/members/usr_${HEX}/prekey-bundles`],
  ["CONVERSATIONS_RE", "GET", `${B}/conversations`],
  ["CONVERSATIONS_RE", "POST", `${B}/conversations`],
  ["CONVERSATION_RE", "GET", `${B}/conversations/cnv_${HEX}`],
  ["CONVERSATION_MEMBERS_RE", "PUT", `${B}/conversations/cnv_${HEX}/members`],
  ["CONVERSATION_MESSAGES_RE", "POST", `${B}/conversations/cnv_${HEX}/messages`],
  ["CONVERSATION_MUTE_RE", "PUT", `${B}/conversations/cnv_${HEX}/mute`],
  ["CONVERSATION_MUTES_RE", "GET", `${B}/conversation-mutes`],
  ["BLOCK_RE", "PUT", `${B}/blocks/usr_${HEX}`],
  ["BLOCK_RE", "DELETE", `${B}/blocks/usr_${HEX}`],
  ["BLOCKS_RE", "GET", `${B}/blocks`],
  ["REPORTS_RE", "POST", `${B}/reports`],
  ["REPORTS_RE", "GET", `${B}/reports`],
  ["REPORT_RE", "PATCH", `${B}/reports/rpt_${HEX}`],
  ["CONVERSATION_ROLES_RE", "PUT", `${B}/conversations/cnv_${HEX}/roles`],
  ["CALL_RELAY_CREDENTIALS_RE", "POST", `${B}/calls/relay-credentials`],
  ["CONVERSATION_INVITE_RE", "GET", `${B}/conversations/cnv_${HEX}/invite`],
  ["CONVERSATION_INVITE_RE", "PUT", `${B}/conversations/cnv_${HEX}/invite`],
  ["CONVERSATION_INVITE_RE", "DELETE", `${B}/conversations/cnv_${HEX}/invite`],
  ["CONVERSATION_JOIN_RE", "POST", `${B}/conversations/cnv_${HEX}/join`],
  ["STATUS_RE", "GET", `${B}/status`],
  ["STATUS_RE", "POST", `${B}/status`],
  ["STATUS_ITEM_RE", "GET", `${B}/status/sts_${HEX}`],
  ["STATUS_ITEM_RE", "DELETE", `${B}/status/sts_${HEX}`],
  ["ATTACHMENTS_RE", "POST", `${B}/attachments`],
  ["ATTACHMENT_RE", "GET", `${B}/attachments/att_${HEX}`],
  ["ATTACHMENT_RE", "DELETE", `${B}/attachments/att_${HEX}`],
  ["TRANSFERS_RE", "POST", `${B}/backup-transfers`],
  ["TRANSFER_RE", "GET", `${B}/backup-transfers/btr_${HEX}`],
  ["TRANSFER_RE", "PUT", `${B}/backup-transfers/btr_${HEX}`],
  ["TRANSFER_RE", "DELETE", `${B}/backup-transfers/btr_${HEX}`],
];

type Call = { url: string; init: RequestInit };
function recorder(respond: (call: Call) => Response) {
  const calls: Call[] = [];
  const fetcher = {
    fetch(input: string | Request | URL, init?: RequestInit) {
      const call = { url: String(input instanceof Request ? input.url : input), init: init ?? {} };
      calls.push(call);
      return Promise.resolve(respond(call));
    },
  } as unknown as Fetcher;
  return { fetcher, calls };
}

function limiter(): DurableObjectNamespace {
  const instances = new Map<string, RateLimiterDO>();
  return {
    idFromName: (name: string) => ({ __key: name }) as unknown as DurableObjectId,
    get(id: unknown) {
      const key = (id as { __key: string }).__key;
      return {
        async fetch(input: RequestInfo, init?: RequestInit) {
          let instance = instances.get(key);
          if (!instance) instances.set(key, (instance = new RateLimiterDO({} as DurableObjectState, {})));
          return instance.fetch(new Request(input as string, init));
        },
      };
    },
  } as unknown as DurableObjectNamespace;
}

function makeEnv() {
  const messaging = recorder(() => Response.json({ data: {} }));
  const identity = recorder((call) => {
    const auth = new Headers(call.init.headers).get("authorization") ?? "";
    const id = auth.replace("Bearer ", "").split(".")[0]!;
    return Response.json({ data: { actor: { actorType: "user", actorId: id, email: `${id}@t.test` }, user: { id, email: `${id}@t.test` } } });
  });
  const env = {
    ENVIRONMENT: "test",
    IDENTITY_WORKER: identity.fetcher,
    MEMBERSHIP_WORKER: recorder(() => Response.json({})).fetcher,
    MESSAGING_WORKER: messaging.fetcher,
    RATE_LIMITER_DO: limiter(),
  } as Env;
  return { env, forwarded: messaging.calls };
}

function request(method: string, p: string, bearer: string | null): Request {
  const headers: Record<string, string> = { "x-request-id": "req_test" };
  if (bearer) headers.authorization = `Bearer ${bearer}`;
  let body: BodyInit | undefined;
  if (method === "POST" || method === "PUT") {
    if (p.endsWith("/attachments")) {
      headers["content-type"] = "application/octet-stream";
      headers["content-length"] = "16";
      body = new Uint8Array(16);
    } else {
      headers["content-type"] = "application/json";
      body = "{}";
    }
  }
  if (p.endsWith("/messages")) headers["idempotency-key"] = `idem-${Math.random().toString(36).slice(2)}`;
  return new Request(`https://api.test${p}`, { method, headers, ...(body ? { body } : {}) });
}

const realNow = Date.now;
beforeEach(() => {
  __resetRateLimitMemoryForTest();
  const at = realNow();
  Date.now = () => at;
});
afterEach(() => {
  Date.now = realNow;
});

describe("HD-3: every edge messaging route needs a session", () => {
  it.each(ROUTES.filter((r) => r[0] !== "DEVICE_SOCKET_RE"))("%s %s %s answers 401 without one and forwards nothing", async (_p, method, p) => {
    const { env, forwarded } = makeEnv();
    const res = await handleMessagingRoute(request(method, p, null), env, "req_test", p);
    expect(res.status).toBe(401);
    expect(forwarded).toHaveLength(0);
  });

  it("the socket upgrade, the one route with no session, forwards no identity and no query string", async () => {
    const { env, forwarded } = makeEnv();
    const p = `${B}/devices/dev_${HEX}/socket`;
    expect((await handleMessagingRoute(request("GET", p, null), env, "req_test", p)).status).toBe(426);
    const upgrade = new Request(`https://api.test${p}?ticket=leak`, {
      headers: { upgrade: "websocket", "x-actor-id": "usr_forged", authorization: "Bearer usr_x.s", "sec-websocket-protocol": "up.v1, ticket.abc" },
    });
    await handleMessagingRoute(upgrade, env, "req_test", p);
    expect(forwarded).toHaveLength(1);
    const sent = new Headers(forwarded[0]!.init.headers);
    expect(forwarded[0]!.url).not.toContain("?");
    expect(sent.get("x-actor-id")).toBeNull();
    expect(sent.get("authorization")).toBeNull();
    expect(sent.get("sec-websocket-protocol")).toBe("up.v1, ticket.abc");
  });

  it("names every route pattern the facade has", () => {
    const source = fs.readFileSync(path.join(ROOT, "apps/api-edge/src/messaging-facade.ts"), "utf8");
    const patterns = [...source.matchAll(/^const ([A-Z_]+_RE) = new RegExp\(`\^\$\{ORG\}/gm)].map((m) => m[1]);
    expect(patterns.length).toBeGreaterThan(10);
    expect([...new Set(ROUTES.map((r) => r[0]))].sort()).toEqual([...new Set(patterns)].sort());
    for (const [, , p] of ROUTES) expect(isMessagingRoute(p)).toBe(true);
  });
});

describe("HD-3: the limits table in the threat model is the code's", () => {
  const doc = fs.readFileSync(path.join(ROOT, "specs/epics/up-hardening/threat-model.md"), "utf8");
  const ACCOUNT: Record<string, number> = { messaging_send: 600, prekey_bundles: 120 };
  const rows = [...doc.matchAll(/^\| [^|]+\(`([a-z_]+)`\) \| (\d+) \| (\d+) \| (\d+|—) \|/gm)].map((m) => ({
    family: m[1]!,
    identity: Number(m[2]),
    org: Number(m[3]),
    account: m[4] === "—" ? null : Number(m[4]),
  }));

  it("lists sends, bundles, Status, uploads, other messaging, sign-in and the Bot API", () => {
    expect(rows.map((r) => r.family).sort()).toEqual(["attachments", "auth", "bot_api", "messaging", "messaging_send", "prekey_bundles", "status"]);
  });

  it("states the sign-in targets, the per-bot budget and the address budgets as the code has them (HD-5)", () => {
    const perTenMinutes = Object.values(AUTH_TARGET_LIMITS).every((l) => l.windowSec === 600);
    expect(perTenMinutes).toBe(true);
    expect(doc).toContain(
      `Per target, per 10 min: ${AUTH_TARGET_LIMITS.login_email.limit} codes to one email, ${AUTH_TARGET_LIMITS.phone_number.limit} to one number, ${AUTH_TARGET_LIMITS.login_challenge.limit} tries at one challenge`,
    );
    expect(AUTH_TARGET_LIMITS.phone_challenge).toEqual(AUTH_TARGET_LIMITS.login_challenge);
    expect(BOT_API_PER_BOT).toEqual({ limit: 1200, windowSec: 60 });
    expect(doc).toContain(`${BOT_API_PER_BOT.limit}/min per bot`);
    expect(doc).toContain(`also count the client address (${AUTH_IP_LIMITS.limit}/min)`);
    expect(doc).toContain(`(${UNRESOLVED_BEARER_LIMITS.limit}/min) before identity is asked`);
  });

  it.each(["attachments", "auth", "bot_api", "messaging", "messaging_send", "prekey_bundles", "status"])("%s matches rate-limit.ts", (family) => {
    const row = rows.find((r) => r.family === family)!;
    const config = __rateLimitConfigForTest[family as keyof typeof __rateLimitConfigForTest];
    expect(config.identity).toEqual({ limit: row.identity, windowSec: 60 });
    expect(config.org).toEqual({ limit: row.org, windowSec: 60 });
    expect(row.account).toBe(ACCOUNT[family] ?? null);
  });
});

describe("HD-3: the limits refuse", () => {
  const cases: Array<[name: string, method: string, path: string]> = [
    ["sends", "POST", `${B}/conversations/cnv_${HEX}/messages`],
    ["prekey bundles", "GET", `${B}/members/usr_${HEX}/prekey-bundles`],
    ["Status posts", "POST", `${B}/status`],
    ["attachment uploads", "POST", `${B}/attachments`],
  ];

  it.each(cases)("%s answer 429 past the per-caller budget, and stop forwarding", async (_name, method, p) => {
    const { env, forwarded } = makeEnv();
    const family = messagingRouteFamily(p);
    const budget = __rateLimitConfigForTest[family].identity.limit;
    const statuses: number[] = [];
    for (let i = 0; i <= budget; i++) {
      statuses.push((await handleMessagingRoute(request(method, p, "usr_spammer.s1"), env, "req_test", p)).status);
    }
    expect(statuses.slice(0, budget).every((s) => s < 400)).toBe(true);
    expect(statuses[budget]).toBe(429);
    expect(forwarded).toHaveLength(budget);
  }, 120_000);
});

describe("HD-3: every other edge route needs a session too", () => {
  // The rest of the edge's surface, one path per route family. Public by
  // design, and not listed: /health, sign-in start/complete, the OAuth
  // start/callback, the integrations install callback and the billing
  // provider webhook (each authenticated by its own signed state).
  const PATHS: Array<[string, string]> = [
    ["GET", "/v1/organizations"],
    ["POST", "/v1/organizations"],
    ["GET", `${B}`],
    ["GET", `${B}/members`],
    ["DELETE", `${B}/members/me`],
    ["DELETE", `${B}/members/usr_${HEX}`],
    ["GET", `${B}/members/usr_${HEX}/photo`],
    ["GET", `${B}/directory`],
    ["GET", `${B}/invitations`],
    ["POST", `${B}/invitations`],
    ["DELETE", `${B}/invitations/inv_${HEX}`],
    ["POST", `${B}/invitations/accept`],
    ["GET", "/v1/invitations"],
    ["POST", `/v1/invitations/inv_${HEX}/accept`],
    ["POST", `/v1/invitations/inv_${HEX}/decline`],
    ["GET", `${B}/api-keys`],
    ["POST", `${B}/api-keys`],
    ["GET", `${B}/projects`],
    ["POST", `${B}/projects`],
    ["GET", `${B}/audit`],
    ["GET", `${B}/notifications`],
    ["GET", `${B}/webhooks`],
    ["GET", `${B}/integrations`],
    ["GET", `${B}/billing/subscription`],
    ["GET", `${B}/usage`],
    ["GET", `${B}/config`],
    ["GET", "/v1/auth/session"],
    ["GET", "/v1/me"],
    ["DELETE", "/v1/auth/account"],
  ];

  it.each(PATHS)("%s %s answers 401 (or 404) without a session and calls no worker but identity", async (method, p) => {
    // (A method a route does not serve answers 405 before any session check;
    // every row here uses a method its route serves.)
    const touched: string[] = [];
    const binding = (name: string) =>
      ({
        fetch() {
          touched.push(name);
          return Promise.resolve(Response.json({ error: { code: "unauthenticated" } }, { status: name === "IDENTITY_WORKER" ? 401 : 500 }));
        },
      }) as unknown as Fetcher;
    const env = {
      ENVIRONMENT: "test",
      RATE_LIMITER_DO: limiter(),
      ...Object.fromEntries(
        ["IDENTITY", "MEMBERSHIP", "PROJECTS", "POLICY", "EVENTS", "CONFIG", "METERING", "BILLING", "NOTIFICATIONS", "WEBHOOKS", "INTEGRATIONS", "ADMIN", "MESSAGING"].map((w) => [
          `${w}_WORKER`,
          binding(`${w}_WORKER`),
        ]),
      ),
    } as unknown as Env;
    const init: RequestInit = { method, headers: { "content-type": "application/json" } };
    if (method !== "GET" && method !== "DELETE") init.body = "{}";
    const res = await worker.fetch(new Request(`https://api.test${p}`, init), env);
    expect([401, 404]).toContain(res.status);
    expect(touched.filter((t) => t !== "IDENTITY_WORKER")).toEqual([]);
  });
});
