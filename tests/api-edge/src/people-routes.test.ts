/**
 * The people routes at the edge (up-messenger UP-6): which paths reach
 * membership-worker, with which methods, under which rate-limit family, and
 * that the actor headers come from the session and from nowhere else.
 */

import worker from "@api-edge/index";
import { isOrgRoute, orgRouteFamily } from "@api-edge/org-facade";
import { isSoloSuppressed } from "@api-edge/solo-mode";
import { isMessagingRoute } from "@api-edge/messaging-facade";

interface Call {
  url: string;
  method: string;
  headers: Headers;
}

function recording(): { fetcher: Fetcher; calls: Call[] } {
  const calls: Call[] = [];
  const fetcher = {
    fetch(input: string | Request | URL, init?: RequestInit): Promise<Response> {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      calls.push({ url, method: init?.method ?? "GET", headers: new Headers(init?.headers) });
      if (url.includes("/v1/auth/resolve")) {
        return Promise.resolve(
          Response.json({
            data: {
              actor: { actorType: "user", actorId: "usr_real", email: "real@up.test" },
              user: { id: "usr_real", email: "real@up.test", displayName: "Real" },
            },
            meta: { requestId: "req_inner", cursor: null },
          }),
        );
      }
      return Promise.resolve(Response.json({ data: {}, meta: { requestId: "req_inner", cursor: null } }));
    },
    connect() {
      throw new Error("not implemented");
    },
  } as unknown as Fetcher;
  return { fetcher, calls };
}

function setup() {
  const identity = recording();
  const membership = recording();
  const env = { ENVIRONMENT: "test", IDENTITY_WORKER: identity.fetcher, MEMBERSHIP_WORKER: membership.fetcher };
  const call = (method: string, path: string, headers: Record<string, string> = {}) =>
    worker.fetch(
      new Request(`https://api.up.test${path}`, { method, headers: { authorization: "Bearer sps_ses_x.y", ...headers } }),
      env as never,
    );
  return { identity, membership, call };
}

const ORG = "org_aaaaaaaaaaaa4aaa8aaaaaaaaaaaaaaa";
const INV = "inv_bbbbbbbbbbbb4bbb8bbbbbbbbbbbbbbb";

describe("people routes at the edge", () => {
  it.each([
    ["GET", `/v1/organizations/${ORG}/directory`],
    ["DELETE", `/v1/organizations/${ORG}/members/me`],
    ["GET", "/v1/invitations/mine"],
    ["POST", `/v1/invitations/${INV}/accept`],
    ["POST", `/v1/invitations/${INV}/decline`],
  ])("%s %s reaches membership-worker with the session's actor", async (method, path) => {
    const { membership, call } = setup();
    const response = await call(method, path);
    expect(response.status).toBe(200);
    expect(membership.calls).toHaveLength(1);
    const forwarded = membership.calls[0]!;
    expect(forwarded.url).toBe(`https://membership.internal${path}`);
    expect(forwarded.method).toBe(method);
    expect(forwarded.headers.get("x-actor-subject-id")).toBe("usr_real");
    expect(forwarded.headers.get("x-actor-subject-type")).toBe("user");
    expect(forwarded.headers.get("x-actor-email")).toBe("real@up.test");
    expect(forwarded.headers.get("authorization")).toBeNull();
  });

  it("drops actor headers the caller sent and forwards the session's instead", async () => {
    const { membership, call } = setup();
    await call("GET", "/v1/invitations/mine", {
      "x-actor-subject-id": "usr_victim",
      "x-actor-subject-type": "service_principal",
      "x-actor-email": "victim@up.test",
      "x-internal-caller": "membership-worker",
    });
    const forwarded = membership.calls[0]!;
    expect(forwarded.headers.get("x-actor-subject-id")).toBe("usr_real");
    expect(forwarded.headers.get("x-actor-email")).toBe("real@up.test");
    expect(forwarded.headers.get("x-internal-caller")).toBeNull();
  });

  it.each([
    ["POST", `/v1/organizations/${ORG}/directory`],
    ["DELETE", `/v1/organizations/${ORG}/directory`],
    ["PATCH", `/v1/organizations/${ORG}/members/me`],
    ["POST", "/v1/invitations/mine"],
    ["GET", `/v1/invitations/${INV}/accept`],
    ["DELETE", `/v1/invitations/${INV}/decline`],
  ])("%s %s is not allowed and reaches nothing", async (method, path) => {
    const { identity, membership, call } = setup();
    expect((await call(method, path)).status).toBe(405);
    expect(membership.calls).toHaveLength(0);
    expect(identity.calls).toHaveLength(0);
  });

  it("needs a session", async () => {
    const { membership } = setup();
    const { call } = setup();
    const response = await call("GET", `/v1/organizations/${ORG}/directory`, { authorization: "" });
    expect(response.status).toBe(401);
    expect(membership.calls).toHaveLength(0);
  });

  it.each([
    "/v1/internal/identity/users/batch",
    "/v1/internal/membership/authorization-context",
    "/v1/internal/billing/entitlements/check",
    "/v1/invitations",
    `/v1/invitations/${INV}`,
    `/v1/invitations/${INV}/accept/extra`,
  ])("%s is not a route: 404 without touching a Worker", async (path) => {
    const { identity, membership, call } = setup();
    for (const method of ["GET", "POST"]) {
      expect((await call(method, path, { "x-internal-caller": "membership-worker" })).status).toBe(404);
    }
    expect(identity.calls).toHaveLength(0);
    expect(membership.calls).toHaveLength(0);
  });

  it("gives the directory and the invitation answers their own rate-limit families", () => {
    expect(orgRouteFamily(`/v1/organizations/${ORG}/directory`)).toBe("directory");
    expect(orgRouteFamily("/v1/invitations/mine")).toBe("invitations");
    expect(orgRouteFamily(`/v1/invitations/${INV}/accept`)).toBe("invitations");
    expect(orgRouteFamily(`/v1/invitations/${INV}/decline`)).toBe("invitations");
    expect(orgRouteFamily(`/v1/organizations/${ORG}/members`)).toBe("org");
    expect(orgRouteFamily(`/v1/organizations/${ORG}/members/me`)).toBe("org");
  });

  it("publishes the directory family's limits on a response", async () => {
    const { call } = setup();
    const response = await call("GET", `/v1/organizations/${ORG}/directory`);
    expect(response.headers.get("x-ratelimit-limit-identity")).toBe("120");
    expect(response.headers.get("x-ratelimit-limit-org")).toBe("600");
    const mine = await call("GET", "/v1/invitations/mine");
    expect(mine.headers.get("x-ratelimit-limit-identity")).toBe("30");
    expect(mine.headers.get("x-ratelimit-limit-org")).toBeNull(); // no workspace in the path
  });

  it("belongs to the org facade, not the messaging one, and is hidden in the solo profile", () => {
    for (const path of [`/v1/organizations/${ORG}/directory`, "/v1/invitations/mine", `/v1/invitations/${INV}/accept`]) {
      expect(isOrgRoute(path)).toBe(true);
      expect(isMessagingRoute(path)).toBe(false);
      expect(isSoloSuppressed(path, "GET")).toBe(true);
    }
  });
});
