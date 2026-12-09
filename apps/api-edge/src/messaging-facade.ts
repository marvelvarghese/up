import type { Env } from "./env.js";
import { errorResponse, withEdgeTimings } from "./http.js";
import { replayOrExecute } from "./idempotency.js";
import { resolveActor } from "./resolve-actor.js";
import type { RouteFamily } from "./rate-limit.js";
import { createTimings } from "@saas/contracts/timing";

// Up messenger (up-messenger UP2): devices, prekeys and prekey bundles, served
// by `apps/messaging-worker`. The edge authenticates the session and forwards
// the actor; the worker checks workspace membership and device ownership.
//
// The bodies that pass through here carry PUBLIC keys only. The edge neither
// reads nor logs them.

const DEVICES_RE = /^\/v1\/organizations\/[^/]+\/devices$/;
const DEVICE_RE = /^\/v1\/organizations\/[^/]+\/devices\/[^/]+$/;
const DEVICE_PREKEYS_RE = /^\/v1\/organizations\/[^/]+\/devices\/[^/]+\/prekeys$/;
const DEVICE_PREKEY_COUNT_RE = /^\/v1\/organizations\/[^/]+\/devices\/[^/]+\/prekeys\/count$/;
const MEMBER_PREKEY_BUNDLES_RE = /^\/v1\/organizations\/[^/]+\/members\/[^/]+\/prekey-bundles$/;

const FORWARDED_HEADERS = ["content-type", "traceparent", "idempotency-key"];

/** The methods each route accepts, or null when the path is not a messaging route. */
function allowedMethods(pathname: string): readonly string[] | null {
  if (DEVICES_RE.test(pathname)) return ["GET", "POST"];
  if (DEVICE_PREKEY_COUNT_RE.test(pathname)) return ["GET"];
  if (DEVICE_PREKEYS_RE.test(pathname)) return ["PUT"];
  if (DEVICE_RE.test(pathname)) return ["DELETE"];
  if (MEMBER_PREKEY_BUNDLES_RE.test(pathname)) return ["GET"];
  return null;
}

export function isMessagingRoute(pathname: string): boolean {
  return allowedMethods(pathname) !== null;
}

/**
 * A bundle fetch spends one-time prekeys, so it is the one read that could be
 * used to drain another member's keys. It gets its own, durable rate-limit
 * family (see `prekey_bundles` in ./rate-limit.ts); everything else shares
 * `messaging`.
 */
export function messagingRouteFamily(pathname: string): RouteFamily {
  return MEMBER_PREKEY_BUNDLES_RE.test(pathname) ? "prekey_bundles" : "messaging";
}

export async function handleMessagingRoute(
  request: Request,
  env: Env,
  requestId: string,
  pathname: string,
): Promise<Response> {
  const methods = allowedMethods(pathname);
  if (!methods || !methods.includes(request.method)) {
    return errorResponse("unsupported", "Method not allowed", 405, requestId);
  }

  return replayOrExecute(request, requestId, env, messagingRouteFamily(pathname), async () => {
    if (!env.IDENTITY_WORKER) {
      return errorResponse("internal_error", "Authentication service unavailable", 503, requestId);
    }
    if (!env.MESSAGING_WORKER) {
      return errorResponse("internal_error", "Messaging service unavailable", 503, requestId);
    }

    const timings = createTimings();
    const endTotal = timings.start("edge_total");
    const sessionResult = await timings.measure("edge_auth", () => resolveActor(request, env, requestId));
    if ("error" in sessionResult) {
      return sessionResult.error;
    }

    // The actor headers are set here and nowhere else: whatever the browser
    // sent under these names is dropped, never forwarded.
    const headers = new Headers();
    headers.set("x-request-id", requestId);
    headers.set("x-actor-subject-id", sessionResult.subjectId);
    headers.set("x-actor-subject-type", sessionResult.subjectType);
    headers.set("x-actor-email", sessionResult.email);
    for (const name of FORWARDED_HEADERS) {
      const value = request.headers.get(name);
      if (value) headers.set(name, value);
    }

    const url = new URL(request.url);
    const target = new URL(pathname + url.search, "https://messaging.internal");

    const init: RequestInit = { method: request.method, headers };
    if (request.method === "POST" || request.method === "PUT") {
      init.body = request.body;
    }

    try {
      const downstream = await timings.measure("edge_downstream", () =>
        env.MESSAGING_WORKER!.fetch(target.toString(), init),
      );
      const response = new Response(downstream.body, {
        status: downstream.status,
        headers: downstream.headers,
      });
      endTotal();
      return withEdgeTimings(response, requestId, "edge.messaging", timings);
    } catch {
      return errorResponse("internal_error", "Messaging service unavailable", 503, requestId);
    }
  });
}
