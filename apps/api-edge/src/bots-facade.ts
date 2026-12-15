import type { Env } from "./env.js";
import { errorResponse, withEdgeTimings } from "./http.js";
import { replayOrExecute } from "./idempotency.js";
import { resolveActor } from "./resolve-actor.js";
import { enforceRateLimit, mergeRateLimitHeaders } from "./rate-limit.js";
import { createTimings } from "@saas/contracts/timing";

// Bots (up-bots BT-2), served by `apps/bots-worker`. Every route needs a
// signed-in person: the edge resolves the session and sets the actor
// headers itself; whatever a browser sent under those names is dropped.

const BOTS_PREFIX_RE = /^\/v1\/bots(\/|$)/;

const FORWARDED_HEADERS = ["content-type", "traceparent", "idempotency-key", "if-none-match", "content-length"];

export function isBotsRoute(pathname: string): boolean {
  return BOTS_PREFIX_RE.test(pathname);
}

export async function handleBotsRoute(request: Request, env: Env, requestId: string, pathname: string): Promise<Response> {
  if (!["GET", "POST", "PUT", "PATCH", "DELETE"].includes(request.method)) {
    return errorResponse("unsupported", "Method not allowed", 405, requestId);
  }
  // A photo upload is raw bytes: it goes straight through, never into the
  // idempotency store (which would buffer and keep the body).
  if (/\/photo$/.test(pathname)) {
    const gate = await enforceRateLimit(request, requestId, env, "bots");
    if (gate.kind === "denied") return gate.response;
    return mergeRateLimitHeaders(await forward(request, env, requestId, pathname), gate.headers);
  }
  return replayOrExecute(request, requestId, env, "bots", () => forward(request, env, requestId, pathname));
}

async function forward(request: Request, env: Env, requestId: string, pathname: string): Promise<Response> {
  if (!env.IDENTITY_WORKER) return errorResponse("internal_error", "Authentication service unavailable", 503, requestId);
  if (!env.BOTS_WORKER) return errorResponse("internal_error", "Bots service unavailable", 503, requestId);

  const timings = createTimings();
  const endTotal = timings.start("edge_total");
  const actor = await timings.measure("edge_auth", () => resolveActor(request, env, requestId));
  if ("error" in actor) return actor.error;

  const headers = new Headers();
  headers.set("x-request-id", requestId);
  headers.set("x-actor-subject-id", actor.subjectId);
  headers.set("x-actor-subject-type", actor.subjectType);
  for (const name of FORWARDED_HEADERS) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }

  const url = new URL(request.url);
  const target = new URL(pathname + url.search, "https://bots.internal");
  const init: RequestInit = { method: request.method, headers };
  if (request.method === "POST" || request.method === "PUT" || request.method === "PATCH") init.body = request.body;

  try {
    const downstream = await timings.measure("edge_downstream", () => env.BOTS_WORKER!.fetch(target.toString(), init));
    const response = new Response(downstream.body, { status: downstream.status, headers: downstream.headers });
    endTotal();
    return withEdgeTimings(response, requestId, "edge.bots", timings);
  } catch {
    return errorResponse("internal_error", "Bots service unavailable", 503, requestId);
  }
}
