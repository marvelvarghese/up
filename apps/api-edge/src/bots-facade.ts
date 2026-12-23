import type { Env } from "./env.js";
import { errorResponse, withEdgeTimings } from "./http.js";
import { replayOrExecute } from "./idempotency.js";
import { resolveActor } from "./resolve-actor.js";
import { BOT_API_PER_BOT, enforceRateLimit, mergeRateLimitHeaders } from "./rate-limit.js";
import { createTimings } from "@saas/contracts/timing";

// Bots (up-bots BT-2), served by `apps/bots-worker`. Every route needs a
// signed-in person: the edge resolves the session and sets the actor
// headers itself; whatever a browser sent under those names is dropped.

const BOTS_PREFIX_RE = /^\/v1\/bots(\/|$)/;

const FORWARDED_HEADERS = ["content-type", "traceparent", "idempotency-key", "if-none-match", "content-length"];

export function isBotsRoute(pathname: string): boolean {
  return BOTS_PREFIX_RE.test(pathname);
}

/** The Bot API (BT-4): `/bot<number>:<35 characters>/<method>`, Telegram's address shape. */
const BOT_API_RE = /^\/bot\d{9,10}:[0-9A-Za-z]{35}\/[A-Za-z]{1,40}$/;

export function isBotApiRoute(pathname: string): boolean {
  return BOT_API_RE.test(pathname);
}

/**
 * The Bot API is for bots' code, not browsers: no session, no CORS, no
 * idempotency store. The token in the path is the credential; the bots
 * worker checks it. Bodies (JSON or form) go through as they are, at most
 * 64 KiB.
 */
export async function handleBotApiRoute(request: Request, env: Env, requestId: string, pathname: string): Promise<Response> {
  if (request.method !== "GET" && request.method !== "POST") {
    return Response.json({ ok: false, error_code: 405, description: "Method Not Allowed" }, { status: 405 });
  }
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (declared > 65_536) return Response.json({ ok: false, error_code: 413, description: "Request Entity Too Large" }, { status: 413 });
  // No session here, so the limit is on the caller's address and on the bot
  // the path names (its number, the part of the token before the colon).
  // Answered in the Bot API's own shape, as Telegram answers a flood.
  const botNumber = /^\/bot(\d{9,10}):/.exec(pathname)?.[1] ?? "";
  const gate = await enforceRateLimit(request, requestId, env, "bot_api", {
    anonymous: true,
    targets: [{ name: "bot_api", value: botNumber, limits: BOT_API_PER_BOT }],
  });
  if (gate.kind === "denied") {
    const retry = Number(gate.response.headers.get("Retry-After") ?? 1);
    return Response.json(
      { ok: false, error_code: 429, description: `Too Many Requests: retry after ${retry}`, parameters: { retry_after: retry } },
      { status: 429, headers: { "Retry-After": String(retry) } },
    );
  }
  if (!env.BOTS_WORKER) return Response.json({ ok: false, error_code: 503, description: "Service Unavailable" }, { status: 503 });
  const headers = new Headers({ "x-request-id": requestId });
  const type = request.headers.get("content-type");
  if (type) headers.set("content-type", type);
  const url = new URL(request.url);
  try {
    const downstream = await env.BOTS_WORKER.fetch(new URL(pathname + url.search, "https://bots.internal").toString(), {
      method: request.method,
      headers,
      ...(request.method === "POST" ? { body: request.body } : {}),
    });
    return new Response(downstream.body, { status: downstream.status, headers: downstream.headers });
  } catch {
    return Response.json({ ok: false, error_code: 503, description: "Service Unavailable" }, { status: 503 });
  }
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
