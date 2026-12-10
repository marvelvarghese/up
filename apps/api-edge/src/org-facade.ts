import type { Env } from "./env.js";
import { errorResponse, withEdgeTimings } from "./http.js";
import { replayOrExecute } from "./idempotency.js";
import { resolveActor } from "./resolve-actor.js";
import type { RouteFamily } from "./rate-limit.js";
import { createTimings } from "@saas/contracts/timing";

const ORG_ROUTES: Record<string, string> = {
  "/v1/organizations": "POST|GET",
};

const ORG_ID_RE = /^\/v1\/organizations\/[^/]+$/;
const ORG_MEMBERS_RE = /^\/v1\/organizations\/[^/]+\/members$/;
const ORG_MEMBER_ID_RE = /^\/v1\/organizations\/[^/]+\/members\/[^/]+$/;
const ORG_INVITATIONS_ACCEPT_RE = /^\/v1\/organizations\/[^/]+\/invitations\/accept$/;
const ORG_INVITATIONS_RE = /^\/v1\/organizations\/[^/]+\/invitations$/;
const ORG_INVITATION_ID_RE = /^\/v1\/organizations\/[^/]+\/invitations\/[^/]+$/;
const ORG_API_KEYS_RE = /^\/v1\/organizations\/[^/]+\/api-keys$/;
const ORG_API_KEY_ID_RE = /^\/v1\/organizations\/[^/]+\/api-keys\/[^/]+$/;

// People (up-messenger UP-6), all served by membership-worker:
//   GET    /v1/organizations/{org}/directory     who is in this workspace, by name
//   DELETE /v1/organizations/{org}/members/me    leave it
//   GET    /v1/invitations/mine                  invitations addressed to me
//   POST   /v1/invitations/{id}/accept|decline   answer one, no token needed
const ORG_DIRECTORY_RE = /^\/v1\/organizations\/[^/]+\/directory$/;
const ORG_MEMBERS_ME_RE = /^\/v1\/organizations\/[^/]+\/members\/me$/;
const MY_INVITATIONS_PATH = "/v1/invitations/mine";
// Up messenger UP7, served by identity-worker:
//   GET    /v1/organizations/{org}/members/{user}/photo   a member's profile photo
const ORG_MEMBER_PHOTO_RE = /^\/v1\/organizations\/[^/]+\/members\/[^/]+\/photo$/;
const MY_INVITATION_ACTION_RE = /^\/v1\/invitations\/[^/]+\/(?:accept|decline)$/;

function isMyInvitationsRoute(pathname: string): boolean {
  return pathname === MY_INVITATIONS_PATH || MY_INVITATION_ACTION_RE.test(pathname);
}

/**
 * The rate-limit family of an org-facade path. The directory and the
 * invitation-answering routes have their own, so that neither shares a budget
 * with the admin routes: the directory is read by every member on every app
 * start, and accept/decline are writes anyone with an account may attempt.
 */
export function orgRouteFamily(pathname: string): RouteFamily {
  if (ORG_DIRECTORY_RE.test(pathname)) return "directory";
  if (ORG_MEMBER_PHOTO_RE.test(pathname)) return "photos";
  if (isMyInvitationsRoute(pathname)) return "invitations";
  return "org";
}

const FORWARDED_HEADERS = [
  "content-type",
  "x-request-id",
  "traceparent",
  "idempotency-key",
  // A member photo read may be conditional (UP7).
  "if-none-match",
];

export function isOrgRoute(pathname: string): boolean {
  return pathname in ORG_ROUTES || ORG_DIRECTORY_RE.test(pathname) || ORG_MEMBER_PHOTO_RE.test(pathname) || isMyInvitationsRoute(pathname) || ORG_ID_RE.test(pathname) || ORG_MEMBERS_RE.test(pathname) || ORG_MEMBER_ID_RE.test(pathname) || ORG_INVITATIONS_ACCEPT_RE.test(pathname) || ORG_INVITATIONS_RE.test(pathname) || ORG_INVITATION_ID_RE.test(pathname) || ORG_API_KEYS_RE.test(pathname) || ORG_API_KEY_ID_RE.test(pathname);
}

export async function handleOrgRoute(
  request: Request,
  env: Env,
  requestId: string,
  pathname: string,
): Promise<Response> {
  const allowedMethods = ORG_ROUTES[pathname];
  if (allowedMethods && !allowedMethods.includes(request.method)) {
    return errorResponse("unsupported", "Method not allowed", 405, requestId);
  }

  if (ORG_INVITATIONS_ACCEPT_RE.test(pathname) && request.method !== "POST") {
    return errorResponse("unsupported", "Method not allowed", 405, requestId);
  }

  if (ORG_DIRECTORY_RE.test(pathname) && request.method !== "GET") {
    return errorResponse("unsupported", "Method not allowed", 405, requestId);
  }

  if (ORG_MEMBER_PHOTO_RE.test(pathname) && request.method !== "GET") {
    return errorResponse("unsupported", "Method not allowed", 405, requestId);
  }

  if (pathname === MY_INVITATIONS_PATH && request.method !== "GET") {
    return errorResponse("unsupported", "Method not allowed", 405, requestId);
  }

  if (MY_INVITATION_ACTION_RE.test(pathname) && request.method !== "POST") {
    return errorResponse("unsupported", "Method not allowed", 405, requestId);
  }

  // "me" is not a member id: the only thing to do with it is leave.
  if (ORG_MEMBERS_ME_RE.test(pathname) && request.method !== "DELETE") {
    return errorResponse("unsupported", "Method not allowed", 405, requestId);
  }

  if (ORG_MEMBERS_RE.test(pathname) && request.method !== "GET") {
    return errorResponse("unsupported", "Method not allowed", 405, requestId);
  }

  if (ORG_MEMBER_ID_RE.test(pathname) && request.method !== "PATCH" && request.method !== "DELETE") {
    return errorResponse("unsupported", "Method not allowed", 405, requestId);
  }

  if (ORG_INVITATIONS_RE.test(pathname) && request.method !== "POST" && request.method !== "GET") {
    return errorResponse("unsupported", "Method not allowed", 405, requestId);
  }

  if (ORG_INVITATION_ID_RE.test(pathname) && !ORG_INVITATIONS_ACCEPT_RE.test(pathname) && request.method !== "DELETE") {
    return errorResponse("unsupported", "Method not allowed", 405, requestId);
  }

  if (ORG_API_KEYS_RE.test(pathname) && request.method !== "POST" && request.method !== "GET") {
    return errorResponse("unsupported", "Method not allowed", 405, requestId);
  }

  if (ORG_API_KEY_ID_RE.test(pathname) && request.method !== "DELETE") {
    return errorResponse("unsupported", "Method not allowed", 405, requestId);
  }

  if (ORG_ID_RE.test(pathname) && !ORG_API_KEYS_RE.test(pathname) && !ORG_API_KEY_ID_RE.test(pathname) && request.method !== "GET") {
    return errorResponse("unsupported", "Method not allowed", 405, requestId);
  }

  return replayOrExecute(request, requestId, env, orgRouteFamily(pathname), async () => {

    if (!env.IDENTITY_WORKER) {
      return errorResponse(
        "internal_error",
        "Authentication service unavailable",
        503,
        requestId,
      );
    }

    if (!env.MEMBERSHIP_WORKER) {
      return errorResponse(
        "internal_error",
        "Membership service unavailable",
        503,
        requestId,
      );
    }

    const timings = createTimings();
    const endTotal = timings.start("edge_total");
    const sessionResult = await timings.measure("edge_auth", () => resolveActor(request, env, requestId));
    if ("error" in sessionResult) {
      return sessionResult.error;
    }

    // The actor headers are set here, from the resolved session, and nowhere
    // else: a fresh Headers object, so whatever the caller sent under these
    // names is dropped. `x-actor-email` is the account's verified email, which
    // membership-worker matches invitations against.
    const headers = new Headers();
    headers.set("x-request-id", requestId);
    headers.set("x-actor-subject-id", sessionResult.subjectId);
    headers.set("x-actor-subject-type", sessionResult.subjectType);
    headers.set("x-actor-email", sessionResult.email);
    if (sessionResult.orgId) {
    }
    for (const name of FORWARDED_HEADERS) {
      if (name === "x-request-id") continue;
      const value = request.headers.get(name);
      if (value) headers.set(name, value);
    }

    const url = new URL(request.url);
    // API keys and profile photos belong to identity; everything else here
    // to membership.
    const isIdentityRoute =
      ORG_API_KEYS_RE.test(pathname) || ORG_API_KEY_ID_RE.test(pathname) || ORG_MEMBER_PHOTO_RE.test(pathname);
    const targetWorker = isIdentityRoute ? env.IDENTITY_WORKER! : env.MEMBERSHIP_WORKER!;
    const targetHost = isIdentityRoute ? "https://identity.internal" : "https://membership.internal";
    const target = new URL(pathname + url.search, targetHost);

    const init: RequestInit = {
      method: request.method,
      headers,
    };

    if (request.method === "POST" || request.method === "PATCH") {
      init.body = request.body;
    }

    try {
      const downstream = await timings.measure("edge_downstream", () => targetWorker.fetch(target.toString(), init));
      const res = new Response(downstream.body, {
        status: downstream.status,
        headers: downstream.headers,
      });
      endTotal();
      return withEdgeTimings(res, requestId, "edge.org", timings);
    } catch {
      return errorResponse(
        "internal_error",
        "Membership service unavailable",
        503,
        requestId,
      );
    }
  });
}
