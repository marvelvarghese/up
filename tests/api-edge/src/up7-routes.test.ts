/**
 * The UP7 routes at the edge (up-messenger, task UP-9): profile photos and
 * Status. Which Worker each path reaches, with which methods, under which
 * rate-limit family; that a photo's bytes and headers pass through untouched;
 * that the actor comes from the session; and that the internal batch route
 * is not reachable from outside.
 */

import worker from "@api-edge/index";
import { isOrgRoute, orgRouteFamily } from "@api-edge/org-facade";
import { isMessagingRoute, messagingRouteFamily } from "@api-edge/messaging-facade";
import { isAuthRoute } from "@api-edge/auth-facade";
import { handlePreflight } from "@api-edge/cors";

interface Call {
  url: string;
  method: string;
  headers: Headers;
  body: ArrayBuffer | null;
}

function recording(answer?: (url: string) => Response | undefined): { fetcher: Fetcher; calls: Call[] } {
  const calls: Call[] = [];
  const fetcher = {
    async fetch(input: string | Request | URL, init?: RequestInit): Promise<Response> {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const body = init?.body ? await new Response(init.body).arrayBuffer() : null;
      calls.push({ url, method: init?.method ?? "GET", headers: new Headers(init?.headers), body });
      if (url.includes("/v1/auth/resolve")) {
        return Response.json({
          data: {
            actor: { actorType: "user", actorId: "usr_real", email: "real@up.test" },
            user: { id: "usr_real", email: "real@up.test", displayName: "Real" },
          },
          meta: { requestId: "req_inner", cursor: null },
        });
      }
      return answer?.(url) ?? Response.json({ data: {}, meta: { requestId: "req_inner", cursor: null } });
    },
    connect() {
      throw new Error("not implemented");
    },
  } as unknown as Fetcher;
  return { fetcher, calls };
}

const PHOTO = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);

function setup() {
  const identity = recording((url) =>
    url.includes("/photo")
      ? new Response(PHOTO, {
          status: 200,
          headers: { "content-type": "image/jpeg", etag: '"abc"', "cache-control": "private, max-age=86400, immutable" },
        })
      : undefined,
  );
  const membership = recording();
  const messaging = recording();
  const env = {
    ENVIRONMENT: "test",
    IDENTITY_WORKER: identity.fetcher,
    MEMBERSHIP_WORKER: membership.fetcher,
    MESSAGING_WORKER: messaging.fetcher,
  };
  const call = (method: string, path: string, headers: Record<string, string> = {}, body?: BodyInit) =>
    worker.fetch(
      new Request(`https://api.up.test${path}`, {
        method,
        headers: { authorization: "Bearer sps_ses_x.y", ...headers },
        ...(body !== undefined ? { body, duplex: "half" } : {}),
      } as RequestInit),
      env as never,
    );
  return { identity, membership, messaging, call };
}

const ORG = "org_aaaaaaaaaaaa4aaa8aaaaaaaaaaaaaaa";
const USR = "usr_bbbbbbbbbbbb4bbb8bbbbbbbbbbbbbbb";
const STS = "sts_cccccccccccc4ccc8ccccccccccccccc";

describe("profile photos at the edge", () => {
  it("PUT /v1/auth/profile/photo reaches identity-worker with the raw body and its content type", async () => {
    const { identity, call } = setup();
    const res = await call("PUT", "/v1/auth/profile/photo", { "content-type": "image/webp" }, PHOTO);
    expect(res.status).toBe(200);
    const forwarded = identity.calls.find((c) => c.url.endsWith("/v1/auth/profile/photo"))!;
    expect(forwarded.method).toBe("PUT");
    expect(forwarded.headers.get("content-type")).toBe("image/webp");
    expect(forwarded.headers.get("authorization")).toBe("Bearer sps_ses_x.y");
    expect(new Uint8Array(forwarded.body!)).toEqual(PHOTO);
  });

  it.each(["GET", "DELETE"])("%s /v1/auth/profile/photo reaches identity-worker", async (method) => {
    const { identity, call } = setup();
    expect((await call(method, "/v1/auth/profile/photo")).status).toBe(200);
    expect(identity.calls.map((c) => c.method)).toEqual([method]);
  });

  it("refuses other methods on the own-photo route", async () => {
    const { identity, call } = setup();
    expect((await call("POST", "/v1/auth/profile/photo")).status).toBe(405);
    expect(identity.calls).toHaveLength(0);
  });

  it("GET a member's photo reaches identity-worker (not membership) with the session's actor and If-None-Match", async () => {
    const { identity, membership, call } = setup();
    const res = await call("GET", `/v1/organizations/${ORG}/members/${USR}/photo?v=abc`, {
      "if-none-match": '"abc"',
      "x-actor-subject-id": "usr_victim",
    });
    expect(res.status).toBe(200);
    expect(membership.calls).toHaveLength(0);
    const forwarded = identity.calls.find((c) => c.url.includes("/photo"))!;
    expect(forwarded.url).toBe(`https://identity.internal/v1/organizations/${ORG}/members/${USR}/photo?v=abc`);
    expect(forwarded.headers.get("x-actor-subject-id")).toBe("usr_real");
    expect(forwarded.headers.get("x-actor-subject-type")).toBe("user");
    expect(forwarded.headers.get("if-none-match")).toBe('"abc"');
    expect(forwarded.headers.get("authorization")).toBeNull();
    // The bytes and the caching headers come back as they were.
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(PHOTO);
    expect(res.headers.get("content-type")).toBe("image/jpeg");
    expect(res.headers.get("etag")).toBe('"abc"');
    expect(res.headers.get("cache-control")).toBe("private, max-age=86400, immutable");
  });

  it("only GET on a member's photo; it is an org route under the `photos` family", async () => {
    const { identity, call } = setup();
    for (const method of ["PUT", "DELETE", "POST"]) {
      expect((await call(method, `/v1/organizations/${ORG}/members/${USR}/photo`)).status).toBe(405);
    }
    expect(identity.calls).toHaveLength(0);
    const path = `/v1/organizations/${ORG}/members/${USR}/photo`;
    expect(isOrgRoute(path)).toBe(true);
    expect(isMessagingRoute(path)).toBe(false);
    expect(orgRouteFamily(path)).toBe("photos");
    expect(isAuthRoute("/v1/auth/profile/photo")).toBe(true);
  });

  it("CORS lets a browser send If-None-Match and read the ETag", () => {
    const preflight = handlePreflight(
      new Request("https://api.up.test/x", { method: "OPTIONS", headers: { origin: "http://localhost:3000" } }),
      { ENVIRONMENT: "test" } as never,
    )!;
    expect(preflight.headers.get("access-control-allow-headers")).toContain("if-none-match");
    expect(preflight.headers.get("access-control-expose-headers")).toContain("etag");
  });
});

describe("Status at the edge", () => {
  it.each([
    ["POST", `/v1/organizations/${ORG}/status`],
    ["GET", `/v1/organizations/${ORG}/status`],
    ["GET", `/v1/organizations/${ORG}/status/${STS}`],
    ["DELETE", `/v1/organizations/${ORG}/status/${STS}`],
  ])("%s %s reaches messaging-worker with the session's actor under the `status` family", async (method, path) => {
    const { messaging, call } = setup();
    const body = method === "POST" ? JSON.stringify({ authorDeviceId: "dev_x", ciphertext: "AAAA" }) : undefined;
    const res = await call(method, path, body ? { "content-type": "application/json" } : {}, body);
    expect(res.status).toBe(200);
    expect(messaging.calls).toHaveLength(1);
    const forwarded = messaging.calls[0]!;
    expect(forwarded.url).toBe(`https://messaging.internal${path}`);
    expect(forwarded.headers.get("x-actor-subject-id")).toBe("usr_real");
    expect(forwarded.headers.get("authorization")).toBeNull();
    if (body) expect(new TextDecoder().decode(forwarded.body!)).toBe(body);
    expect(messagingRouteFamily(path)).toBe("status");
  });

  it.each([
    ["PUT", `/v1/organizations/${ORG}/status`],
    ["POST", `/v1/organizations/${ORG}/status/${STS}`],
    ["PATCH", `/v1/organizations/${ORG}/status/${STS}`],
  ])("refuses %s %s at the edge", async (method, path) => {
    const { messaging, call } = setup();
    expect((await call(method, path)).status).toBe(405);
    expect(messaging.calls).toHaveLength(0);
  });
});

describe("the internal batch membership route", () => {
  it("is not routed by the edge", async () => {
    const { membership, call } = setup();
    const res = await call("POST", "/v1/internal/membership/active-members", { "content-type": "application/json" }, "{}");
    expect(res.status).toBe(404);
    expect(membership.calls).toHaveLength(0);
  });
});
