import { ATTACHMENT_ERROR_CODES, ATTACHMENT_LIMITS } from "@saas/contracts/messaging";
import { isMessagingRoute, handleMessagingRoute, messagingRouteFamily } from "@api-edge/messaging-facade";
import { isOrgRoute } from "@api-edge/org-facade";
import { isProjectRoute } from "@api-edge/project-facade";
import { __resetRateLimitMemoryForTest } from "@api-edge/rate-limit";
import type { Env } from "@api-edge/env";

// UP5 at the edge: the attachment routes belong to messaging, an upload over
// 25 MB (or without a length) is refused before anything is forwarded, and an
// accepted one is forwarded with its length and the resolved actor.

const ORG = "org_11111111111111111111111111111111";
const UPLOADS = `/v1/organizations/${ORG}/attachments`;
const ONE = `${UPLOADS}/att_${"ab".repeat(16)}`;

type Call = { url: string; init: RequestInit };

function fetcher(respond: (call: Call) => Response): { fetcher: Fetcher; calls: Call[] } {
  const calls: Call[] = [];
  return {
    calls,
    fetcher: {
      fetch(input: string | Request | URL, init?: RequestInit) {
        const call = { url: String(input instanceof Request ? input.url : input), init: init ?? {} };
        calls.push(call);
        return Promise.resolve(respond(call));
      },
    } as unknown as Fetcher,
  };
}

function makeEnv() {
  const messaging = fetcher(() => Response.json({ data: { id: "att_x", size: 1 } }, { status: 201 }));
  const identity = fetcher(() =>
    Response.json({ data: { actor: { actorType: "user", actorId: "usr_alice", email: "a@test.com" }, user: { id: "usr_alice", email: "a@test.com" } } }),
  );
  const env = {
    ENVIRONMENT: "test",
    IDENTITY_WORKER: identity.fetcher,
    MEMBERSHIP_WORKER: fetcher(() => Response.json({})).fetcher,
    MESSAGING_WORKER: messaging.fetcher,
  } as Env;
  return { env, messaging: messaging.calls };
}

function upload(bytes: number, headers: Record<string, string> = {}): Request {
  return new Request(`https://api.test${UPLOADS}`, {
    method: "POST",
    headers: {
      authorization: "Bearer usr_alice.s1",
      "content-type": "application/octet-stream",
      "content-length": String(bytes),
      ...headers,
    },
    body: new Uint8Array(Math.min(bytes, 1024)),
  });
}

beforeEach(() => __resetRateLimitMemoryForTest());

describe("api-edge attachments (UP5)", () => {
  it.each([UPLOADS, ONE])("owns %s, in its own rate-limit family", (p) => {
    expect(isMessagingRoute(p)).toBe(true);
    expect(isOrgRoute(p)).toBe(false);
    expect(isProjectRoute(p)).toBe(false);
    expect(messagingRouteFamily(p)).toBe("attachments");
  });

  it("refuses an upload over 25 MB with 413, without forwarding it or resolving the session", async () => {
    const { env, messaging } = makeEnv();
    const res = await handleMessagingRoute(upload(ATTACHMENT_LIMITS.maxCiphertextBytes + 1), env, "req_test", UPLOADS);
    expect(res.status).toBe(413);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe(ATTACHMENT_ERROR_CODES.ATTACHMENT_TOO_LARGE);
    expect(messaging).toHaveLength(0);
  });

  it("refuses an upload without a Content-Length with 411", async () => {
    const { env, messaging } = makeEnv();
    const res = await handleMessagingRoute(upload(10, { "content-length": "ten" }), env, "req_test", UPLOADS);
    expect(res.status).toBe(411);
    expect(messaging).toHaveLength(0);
  });

  it("forwards an accepted upload with the resolved actor, and a fetch as a GET", async () => {
    const { env, messaging } = makeEnv();
    const res = await handleMessagingRoute(upload(1024), env, "req_test", UPLOADS);
    expect(res.status).toBe(201);
    expect(messaging).toHaveLength(1);
    expect(new Headers(messaging[0]!.init.headers).get("x-actor-subject-id")).toBe("usr_alice");
    expect(messaging[0]!.init.body).toBeDefined();

    const got = await handleMessagingRoute(
      new Request(`https://api.test${ONE}`, { headers: { authorization: "Bearer usr_alice.s1" } }),
      env,
      "req_test",
      ONE,
    );
    expect(got.status).toBe(201);
    expect(messaging[1]!.init.method).toBe("GET");
  });

  it("allows only POST on the collection, and GET and DELETE on an item", async () => {
    // DELETE on an item is the uploader taking an attachment back (UP-20).
    const call = async (pathname: string, method: string) => {
      const { env, messaging } = makeEnv();
      const response = await handleMessagingRoute(
        new Request(`https://api.test${pathname}`, { method, headers: { authorization: "Bearer usr_alice.s1" } }),
        env,
        "req_test",
        pathname,
      );
      return { status: response.status, forwarded: messaging.length };
    };

    for (const method of ["PUT", "PATCH"]) {
      expect([method, await call(ONE, method)]).toEqual([method, { status: 405, forwarded: 0 }]);
    }
    for (const method of ["GET", "PUT", "PATCH", "DELETE"]) {
      expect([method, await call(UPLOADS, method)]).toEqual([method, { status: 405, forwarded: 0 }]);
    }
    const del = await call(ONE, "DELETE");
    expect(del.status).toBeLessThan(400);
    expect(del.forwarded).toBe(1);
  });

});
