// Edge-side idempotency replay store tests (Task 0095, bound to the caller
// and the request in HD-5).
//
// Asserts the durable KV-backed replay behaviour of
// `apps/api-edge/src/idempotency.ts::replayOrExecute`:
//   - cache miss on POST → downstream invoked, response cached
//   - cache hit on POST  → downstream NOT invoked, cached envelope replayed
//   - a stored answer belongs to one bearer and one body, and goes back only
//     while that bearer still resolves
//   - no bearer → nothing stored, nothing replayed
//   - 401 and 403 are never stored
//   - a route whose answer carries a credential is never stored
//   - GET request → never cached, never validated, always passthrough
//   - absent Idempotency-Key on POST → not cached (header is optional)
//   - missing IDEMPOTENCY_KV binding → degrades open (downstream only)
//   - non-text response body → base64-encoded round trip
//   - replay marks response with x-saas-replay-source header
//   - 5xx responses are NOT cached (transient errors)
//   - TTL of 86400 seconds (24h) is set on KV.put
//
import { handleAuthRoute } from "@api-edge/auth-facade";
import { isCredentialRoute, replayOrExecute } from "@api-edge/idempotency";
import { __resetRateLimitMemoryForTest } from "@api-edge/rate-limit";

interface KvPutCall {
  key: string;
  value: string;
  options: { expirationTtl?: number } | undefined;
}

interface FakeKv {
  binding: KVNamespace;
  store: Map<string, string>;
  putCalls: KvPutCall[];
  getCalls: string[];
}

function createFakeKv(seed: Record<string, string> = {}): FakeKv {
  const store = new Map<string, string>(Object.entries(seed));
  const putCalls: KvPutCall[] = [];
  const getCalls: string[] = [];
  const binding = {
    get(key: string, _type?: string): Promise<string | null> {
      getCalls.push(key);
      return Promise.resolve(store.get(key) ?? null);
    },
    put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void> {
      putCalls.push({ key, value, options });
      store.set(key, value);
      return Promise.resolve();
    },
    delete(key: string): Promise<void> {
      store.delete(key);
      return Promise.resolve();
    },
    list(): Promise<{ keys: { name: string }[]; list_complete: true; cacheStatus: null }> {
      return Promise.resolve({
        keys: Array.from(store.keys()).map((name) => ({ name })),
        list_complete: true,
        cacheStatus: null,
      });
    },
  } as unknown as KVNamespace;
  return { binding, store, putCalls, getCalls };
}

interface FetchCall {
  url: string;
  init: RequestInit;
}

function createFakeFetcher(
  responseFactory: () => Response = () =>
    Response.json({
      data: { ok: true },
      meta: { requestId: "req_inner", cursor: null },
    }),
): { fetcher: Fetcher; calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  const fetcher = {
    fetch(input: string | Request | URL, init?: RequestInit): Promise<Response> {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      calls.push({ url, init: init ?? {} });
      return Promise.resolve(responseFactory());
    },
    connect() {
      throw new Error("not implemented");
    },
  } as unknown as Fetcher;
  return { fetcher, calls };
}

const VALID_KEY_A = "550e8400-e29b-41d4-a716-446655440000";
const VALID_KEY_B = "11111111-2222-3333-4444-555555555555";

const PROJECTS = "https://api.example.com/v1/organizations/org_abc/projects";

function post(opts: { key?: string; bearer?: string | null; body?: string; url?: string } = {}): Request {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (opts.key) headers["idempotency-key"] = opts.key;
  if (opts.bearer !== null) headers.authorization = `Bearer ${opts.bearer ?? "tok_caller_a"}`;
  return new Request(opts.url ?? PROJECTS, { method: "POST", headers, body: opts.body ?? '{"name":"one"}' });
}

/** An identity worker that resolves every bearer but the ones in `revoked`. */
function identityWorker(revoked: Set<string> = new Set()): { fetcher: Fetcher; calls: number } {
  const state = { calls: 0 };
  const fetcher = {
    fetch(_input: string, init?: RequestInit): Promise<Response> {
      state.calls += 1;
      const bearer = new Headers(init?.headers).get("authorization")?.slice("Bearer ".length) ?? "";
      if (revoked.has(bearer)) return Promise.resolve(Response.json({ error: { code: "unauthenticated" } }, { status: 401 }));
      return Promise.resolve(
        Response.json({ data: { actor: { actorType: "user", actorId: `usr_${bearer}` }, user: { id: `usr_${bearer}`, email: "u@example.com" } } }),
      );
    },
  } as unknown as Fetcher;
  return {
    fetcher,
    get calls() {
      return state.calls;
    },
  };
}

type EdgeEnv = Parameters<typeof replayOrExecute>[2];

function makeEnv(kvBinding: KVNamespace | undefined, identity: Fetcher = identityWorker().fetcher): EdgeEnv {
  return { IDEMPOTENCY_KV: kvBinding, IDENTITY_WORKER: identity, ENVIRONMENT: "test" } as unknown as EdgeEnv;
}

function counter(status = 200): { downstream: () => Promise<Response>; calls: () => number } {
  let calls = 0;
  return {
    downstream: () => {
      calls += 1;
      return Promise.resolve(Response.json({ data: { n: calls } }, { status }));
    },
    calls: () => calls,
  };
}

const idemPuts = (kv: FakeKv) => kv.putCalls.filter((c) => c.key.startsWith("idem:"));
const idemGets = (kv: FakeKv) => kv.getCalls.filter((k) => k.startsWith("idem:"));

describe("api-edge idempotency replay store (Task 0095, HD-5)", () => {
  beforeEach(() => __resetRateLimitMemoryForTest());

  describe("store and replay", () => {
    it("cache miss → downstream called, response stored with TTL=86400", async () => {
      const kv = createFakeKv();
      const d = counter();
      const response = await replayOrExecute(post({ key: VALID_KEY_A }), "req_test", makeEnv(kv.binding), "project", d.downstream);

      expect(response.status).toBe(200);
      expect(d.calls()).toBe(1);
      expect(idemPuts(kv)).toHaveLength(1);
      expect(idemPuts(kv)[0]!.options?.expirationTtl).toBe(86400);
    });

    it("cache hit → downstream NOT called, replayed envelope returned with x-saas-replay-source", async () => {
      const kv = createFakeKv();
      const env = makeEnv(kv.binding);
      const d = counter();

      const first = await replayOrExecute(post({ key: VALID_KEY_A }), "req_a", env, "project", d.downstream);
      const second = await replayOrExecute(post({ key: VALID_KEY_A }), "req_b", env, "project", d.downstream);

      expect(first.status).toBe(200);
      expect(second.status).toBe(200);
      expect(d.calls()).toBe(1);
      expect(second.headers.get("x-saas-replay-source")).toBe("edge-idempotency");
      expect(await second.json()).toEqual({ data: { n: 1 } });
    });

    it("different idempotency keys → cache miss for each, downstream called for both", async () => {
      const kv = createFakeKv();
      const env = makeEnv(kv.binding);
      const d = counter();
      await replayOrExecute(post({ key: VALID_KEY_A }), "req_a", env, "project", d.downstream);
      await replayOrExecute(post({ key: VALID_KEY_B }), "req_b", env, "project", d.downstream);
      expect(d.calls()).toBe(2);
      expect(idemPuts(kv)).toHaveLength(2);
    });

    it("absent Idempotency-Key on POST → passthrough, NOT cached", async () => {
      const kv = createFakeKv();
      const d = counter();
      const response = await replayOrExecute(post(), "req_test", makeEnv(kv.binding), "project", d.downstream);
      expect(response.status).toBe(200);
      expect(d.calls()).toBe(1);
      expect(idemPuts(kv)).toHaveLength(0);
      expect(idemGets(kv)).toHaveLength(0);
    });

    it("IDEMPOTENCY_KV unbound → degrades open, downstream still called", async () => {
      const d = counter();
      const response = await replayOrExecute(post({ key: VALID_KEY_A }), "req_test", makeEnv(undefined), "project", d.downstream);
      expect(response.status).toBe(200);
      expect(d.calls()).toBe(1);
    });

    it("5xx and 429 are NOT cached (transient)", async () => {
      for (const status of [500, 503, 429]) {
        const kv = createFakeKv();
        await replayOrExecute(post({ key: VALID_KEY_A }), "req_test", makeEnv(kv.binding), "project", counter(status).downstream);
        expect([status, idemPuts(kv).length]).toEqual([status, 0]);
      }
    });

    it("a stable client error (400, 404, 409, 422) IS cached", async () => {
      for (const status of [400, 404, 409, 422]) {
        const kv = createFakeKv();
        await replayOrExecute(post({ key: VALID_KEY_A }), "req_test", makeEnv(kv.binding), "project", counter(status).downstream);
        expect([status, idemPuts(kv).length]).toEqual([status, 1]);
      }
    });

    it("GET request → downstream invoked once, never touches KV", async () => {
      const kv = createFakeKv();
      const d = counter();
      const get = new Request(PROJECTS, { method: "GET", headers: { authorization: "Bearer tok_caller_a" } });
      const response = await replayOrExecute(get, "req_test", makeEnv(kv.binding), "project", d.downstream);
      expect(response.status).toBe(200);
      expect(d.calls()).toBe(1);
      expect(idemGets(kv)).toHaveLength(0);
      expect(idemPuts(kv)).toHaveLength(0);
    });

    it("malformed Idempotency-Key on POST → 400 validation_failed, downstream NOT called", async () => {
      const kv = createFakeKv();
      const d = counter();
      const response = await replayOrExecute(post({ key: "a".repeat(256) }), "req_test", makeEnv(kv.binding), "project", d.downstream);
      expect(response.status).toBe(400);
      expect(d.calls()).toBe(0);
      expect(idemGets(kv)).toHaveLength(0);
    });

    it("KV get failure → degrades to cache-miss, downstream still called once", async () => {
      const failing = {
        get: () => Promise.reject(new Error("kv unavailable")),
        put: () => Promise.resolve(),
      } as unknown as KVNamespace;
      const d = counter();
      const response = await replayOrExecute(post({ key: VALID_KEY_A }), "req_test", makeEnv(failing), "project", d.downstream);
      expect(response.status).toBe(200);
      expect(d.calls()).toBe(1);
    });

    it("non-text response body → base64-encoded in envelope, replay round-trips bytes", async () => {
      const kv = createFakeKv();
      const env = makeEnv(kv.binding);
      const bytes = new Uint8Array([0xff, 0x00, 0x42, 0xab, 0xcd]);
      let downstreamCalls = 0;
      const downstream = () => {
        downstreamCalls += 1;
        return Promise.resolve(new Response(bytes, { status: 200, headers: { "content-type": "application/octet-stream" } }));
      };

      const first = await replayOrExecute(post({ key: VALID_KEY_A }), "req_a", env, "project", downstream);
      expect(first.status).toBe(200);
      const stored = JSON.parse(idemPuts(kv)[0]!.value) as { bodyEncoding: string; v: number };
      expect(stored.bodyEncoding).toBe("base64");
      expect(stored.v).toBe(1);

      const replay = await replayOrExecute(post({ key: VALID_KEY_A }), "req_b", env, "project", downstream);
      expect(downstreamCalls).toBe(1);
      expect(Array.from(new Uint8Array(await replay.arrayBuffer()))).toEqual(Array.from(bytes));
    });

    it("the facade still receives the body the gate hashed", async () => {
      const kv = createFakeKv();
      const request = post({ key: VALID_KEY_A, body: '{"name":"kept"}' });
      let seen = "";
      await replayOrExecute(request, "req_a", makeEnv(kv.binding), "project", async () => {
        seen = await request.text();
        return Response.json({ ok: true });
      });
      expect(seen).toBe('{"name":"kept"}');
    });
  });

  describe("whose answer it is (HD-5)", () => {
    it("another caller with the same key and body gets their own answer, not the stored one", async () => {
      const kv = createFakeKv();
      const env = makeEnv(kv.binding);
      const d = counter();

      const a = await replayOrExecute(post({ key: VALID_KEY_A, bearer: "tok_caller_a" }), "req_a", env, "project", d.downstream);
      const b = await replayOrExecute(post({ key: VALID_KEY_A, bearer: "tok_caller_b" }), "req_b", env, "project", d.downstream);

      expect(d.calls()).toBe(2);
      expect(await a.json()).toEqual({ data: { n: 1 } });
      expect(await b.json()).toEqual({ data: { n: 2 } });
      expect(b.headers.get("x-saas-replay-source")).toBeNull();
    });

    it("the same key with another body is another request", async () => {
      const kv = createFakeKv();
      const env = makeEnv(kv.binding);
      const d = counter();
      await replayOrExecute(post({ key: VALID_KEY_A, body: '{"name":"one"}' }), "req_a", env, "project", d.downstream);
      const other = await replayOrExecute(post({ key: VALID_KEY_A, body: '{"name":"two"}' }), "req_b", env, "project", d.downstream);
      expect(d.calls()).toBe(2);
      expect(other.headers.get("x-saas-replay-source")).toBeNull();
    });

    it("the same key on another workspace or route is another request", async () => {
      const kv = createFakeKv();
      const env = makeEnv(kv.binding);
      const d = counter();
      await replayOrExecute(post({ key: VALID_KEY_A }), "req_a", env, "project", d.downstream);
      await replayOrExecute(post({ key: VALID_KEY_A, url: "https://api.example.com/v1/organizations/org_other/projects" }), "req_b", env, "project", d.downstream);
      await replayOrExecute(post({ key: VALID_KEY_A, url: "https://api.example.com/v1/organizations/org_abc/members" }), "req_c", env, "org", d.downstream);
      expect(d.calls()).toBe(3);
    });

    it("no bearer → never stored, never answered from the store", async () => {
      const kv = createFakeKv();
      const env = makeEnv(kv.binding);
      const d = counter();
      await replayOrExecute(post({ key: VALID_KEY_A }), "req_a", env, "project", d.downstream);
      const before = idemPuts(kv).length;

      const anon1 = await replayOrExecute(post({ key: VALID_KEY_A, bearer: null }), "req_b", env, "project", d.downstream);
      const anon2 = await replayOrExecute(post({ key: VALID_KEY_A, bearer: null }), "req_c", env, "project", d.downstream);
      expect(d.calls()).toBe(3);
      expect(anon1.headers.get("x-saas-replay-source")).toBeNull();
      expect(anon2.headers.get("x-saas-replay-source")).toBeNull();
      expect(idemPuts(kv)).toHaveLength(before);
    });

    it("401 and 403 are never stored", async () => {
      for (const status of [401, 403]) {
        const kv = createFakeKv();
        const env = makeEnv(kv.binding);
        const d = counter(status);
        await replayOrExecute(post({ key: VALID_KEY_A }), "req_a", env, "project", d.downstream);
        await replayOrExecute(post({ key: VALID_KEY_A }), "req_b", env, "project", d.downstream);
        expect([status, idemPuts(kv).length, d.calls()]).toEqual([status, 0, 2]);
      }
    });

    it("a stored answer is not handed to a bearer that no longer resolves", async () => {
      const kv = createFakeKv();
      const revoked = new Set<string>();
      const env = makeEnv(kv.binding, identityWorker(revoked).fetcher);
      const d = counter();
      await replayOrExecute(post({ key: VALID_KEY_A }), "req_a", env, "project", d.downstream);

      revoked.add("tok_caller_a");
      const after = await replayOrExecute(post({ key: VALID_KEY_A }), "req_b", env, "project", d.downstream);
      expect(after.status).toBe(401);
      expect(after.headers.get("x-saas-replay-source")).toBeNull();
      expect(JSON.stringify(await after.json())).not.toContain('"n"');
      expect(d.calls()).toBe(1);
    });

    it("the store's key holds no token, no key and no body: only hashes", async () => {
      const kv = createFakeKv();
      await replayOrExecute(post({ key: VALID_KEY_A, bearer: "tok_secret_value" }), "req_a", makeEnv(kv.binding), "project", counter().downstream);
      const key = idemPuts(kv)[0]!.key;
      expect(key).toMatch(/^idem:v2:org_abc:[0-9a-f]{64}$/);
      expect(key).not.toContain("tok_secret_value");
      expect(key).not.toContain(VALID_KEY_A);
    });

    it("a body past the hashing cap is executed and not stored", async () => {
      const kv = createFakeKv();
      const d = counter();
      const big = "x".repeat(1_048_577);
      await replayOrExecute(post({ key: VALID_KEY_A, body: big }), "req_a", makeEnv(kv.binding), "project", d.downstream);
      await replayOrExecute(post({ key: VALID_KEY_A, body: big }), "req_b", makeEnv(kv.binding), "project", d.downstream);
      expect(d.calls()).toBe(2);
      expect(idemPuts(kv)).toHaveLength(0);
    });
  });

  describe("answers that carry a credential are never stored (HD-5)", () => {
    it.each([
      "/v1/auth/login/start",
      "/v1/auth/login/complete",
      "/v1/auth/phone/start",
      "/v1/auth/phone/verify",
      "/v1/auth/phone/add/start",
      "/v1/auth/logout",
      "/v1/bots",
      "/v1/bots/bot_0123456789abcdef0123456789abcdef/token",
      "/v1/organizations/org_abc/api-keys",
      "/v1/organizations/org_abc/devices/links",
      "/v1/organizations/org_abc/devices/links/lnk_1/approve",
      "/v1/organizations/org_abc/devices/dev_1/socket-tickets",
      "/v1/organizations/org_abc/devices/dev_1/mesh-credential",
      "/v1/organizations/org_abc/calls/relay-credentials",
      "/v1/organizations/org_abc/invitations",
      "/v1/organizations/org_abc/config/secrets/NAME/rotate",
      "/v1/organizations/org_abc/webhooks/endpoints",
    ])("%s", async (pathname) => {
      expect(isCredentialRoute(pathname)).toBe(true);
      const kv = createFakeKv();
      const env = makeEnv(kv.binding);
      const d = counter();
      const url = `https://api.example.com${pathname}`;
      await replayOrExecute(post({ key: VALID_KEY_A, url }), "req_a", env, "auth", d.downstream);
      const again = await replayOrExecute(post({ key: VALID_KEY_A, url }), "req_b", env, "auth", d.downstream);
      expect(d.calls()).toBe(2);
      expect(again.headers.get("x-saas-replay-source")).toBeNull();
      expect(idemPuts(kv)).toHaveLength(0);
      expect(idemGets(kv)).toHaveLength(0);
    });

    it("an ordinary route is not one of them", () => {
      for (const pathname of [
        "/v1/organizations/org_abc/projects",
        "/v1/organizations/org_abc/members",
        "/v1/organizations/org_abc/devices",
        "/v1/organizations/org_abc/devices/dev_1/prekeys",
        "/v1/bots/bot_0123456789abcdef0123456789abcdef",
      ]) {
        expect([pathname, isCredentialRoute(pathname)]).toEqual([pathname, false]);
      }
    });

    it("through the auth facade: a sign-in answer is executed each time and nothing is kept", async () => {
      const kv = createFakeKv();
      let n = 0;
      const { fetcher, calls } = createFakeFetcher(() =>
        Response.json({ data: { token: `sps_ses_${++n}`, tokenType: "bearer" }, meta: { requestId: "req_inner", cursor: null } }),
      );
      const env = { IDENTITY_WORKER: fetcher, IDEMPOTENCY_KV: kv.binding, ENVIRONMENT: "test" };
      const complete = () =>
        new Request("https://api.example.com/v1/auth/login/complete", {
          method: "POST",
          headers: { "content-type": "application/json", "idempotency-key": VALID_KEY_A, "CF-Connecting-IP": "198.51.100.7" },
          body: '{"challengeId":"chl_1","code":"123456"}',
        });

      const first = await handleAuthRoute(complete(), env, "req_a", "/v1/auth/login/complete");
      const second = await handleAuthRoute(complete(), env, "req_b", "/v1/auth/login/complete");
      expect(first.status).toBe(200);
      expect(calls).toHaveLength(2);
      expect(second.headers.get("x-saas-replay-source")).toBeNull();
      expect(idemPuts(kv)).toHaveLength(0);
      expect([...kv.store.values()].join("\n")).not.toContain("sps_ses_");
    });
  });
});
