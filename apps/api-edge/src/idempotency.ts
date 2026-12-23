// Edge-side idempotency seam.
//
// Two responsibilities, both anchored on the shared parser from
// `@saas/contracts/idempotency` so the wire contract (Task 0094) and the
// durable replay store (Task 0095) can never drift:
//
//   1. `validateIdempotencyKey(request, requestId)` — the original Task 0094
//      validation gate, retained as a thin wrapper for callers that don't
//      need replay (none in production today, but kept for tests and for
//      any future facade that handles its own forwarding).
//
//   2. `replayOrExecute(request, requestId, env, downstream)` — the
//      Stripe-style replay chokepoint introduced in Task 0095. Every unsafe
//      method (POST/PATCH/PUT/DELETE) carrying a valid `Idempotency-Key` is
//      first looked up in `env.IDEMPOTENCY_KV`. On hit, the stored response
//      envelope is reconstructed and returned without invoking the
//      downstream worker. On miss, the downstream is called once, its
//      response is stored under a 24h TTL, and the original response is
//      returned to the caller.
//
// Failure semantics:
//   - Header absent on an unsafe method → no cache lookup, no cache write,
//     downstream is invoked exactly once.
//   - Header malformed on an unsafe method → 400 `validation_failed`
//     (Task 0094 wire behavior preserved verbatim) BEFORE any KV touch.
//   - Header malformed on a safe method (GET/HEAD) → ignored; reads have
//     no idempotency semantics. Downstream is invoked normally.
//   - KV binding missing OR KV `get` throws OR KV `put` throws → log via
//     console.warn (caught by the standard observability hook) and degrade
//     to "execute downstream once, no replay." A KV outage MUST NOT 5xx the
//     request — Stripe-quality systems fail open on the cache.
//
// What a stored answer is bound to (HD-5). The lookup runs before the facade
// authenticates, so the key itself has to say whose answer it is:
//
//   - the caller: a hash of the bearer token. A request with no bearer is
//     never stored and never answered from the store;
//   - the request: a hash of the body. The same key with another body is
//     another request, and is executed;
//   - a stored answer goes back only to a caller whose bearer still resolves;
//   - 401 and 403 are never stored, nor 5xx or 429;
//   - routes whose answer carries a credential (a session token, a sign-in
//     challenge, a bot's token, an API key, a socket ticket, a device link)
//     are never stored: `isCredentialRoute`, or `store: false` from the facade.
//
// Key/envelope shape (latitude exercised under the Task 0095 architect
// brief):
//
//   - Key: `idem:v2:{orgScope}:{sha256(routeKey, idempotencyKey, caller,
//     body)}`. Before HD-5 it was the literal
//     `idem:v1:{orgScope}:{routeKey}:{idempotencyKey}`, where
//     `orgScope` is the path-derived org id (`/v1/organizations/{orgId}/...`)
//     or the literal `"anon"` when the route has no org segment;
//     `routeKey` is the URL path with concrete IDs collapsed to `:id`
//     placeholders (so `/v1/organizations/org_abc/projects/proj_xyz/foo`
//     → `/v1/organizations/:id/projects/:id/foo`); both segments are
//     length-bounded and the whole key is fingerprinted with SHA-256 +
//     re-encoded as `idem:v1:{orgScope}:{hash40}` if the literal form
//     would exceed the 512-byte cap.
//
//     Rationale: org-scope by URL path keeps the lookup work synchronous
//     and avoids dragging `resolveActor` ahead of the KV touch (Stripe's
//     replay is identity-agnostic — the key itself is the principal).
//     Anon scope handles `/v1/auth/login/start` which has no org. Route
//     canonicalisation prevents `org_a/.../foo` and `org_b/.../foo`
//     colliding when callers reuse keys but lets `/foo` and `/bar`
//     coexist. SHA-256 fallback guarantees we stay under the 512-byte
//     cap regardless of caller-supplied key length.
//
//   - Envelope: JSON `{ status, headers, contentType, body, bodyEncoding,
//     storedAt, requestId }`. Headers are a strict allow-list (see
//     `STORED_HEADER_ALLOWLIST`) — caller-controlled or session-bearing
//     headers like `set-cookie` / `authorization` are NEVER persisted.
//     `bodyEncoding` is `"utf8"` for text/JSON bodies and `"base64"` for
//     anything else, preserving binary safety.

import {
  IDEMPOTENCY_KEY_HEADER,
  describeIdempotencyKeyParseError,
  parseIdempotencyKey,
} from "@saas/contracts/idempotency";
import { createTimings, appendServerTiming, shouldEmitTimingLog, type Timings } from "@saas/contracts/timing";

import type { Env } from "./env.js";
import { errorResponse } from "./http.js";
import {
  enforceRateLimit,
  mergeRateLimitHeaders,
  type RateLimitOptions,
  type RouteFamily,
} from "./rate-limit.js";
import { bearerToken } from "./actor-cache.js";
import { resolveActor } from "./resolve-actor.js";

const UNSAFE_METHODS: ReadonlySet<string> = new Set(["POST", "PATCH", "PUT", "DELETE"]);

const KV_KEY_PREFIX = "idem:v2";
/** A body larger than this is not hashed, so its request is not stored. */
const BODY_HASH_MAX_BYTES = 1_048_576;

/**
 * Routes whose answer carries a credential. Their answers are never written
 * to the store, whatever header the request carries: a credential kept for a
 * day to be handed out again is a second copy of it.
 */
const CREDENTIAL_ROUTES: readonly RegExp[] = [
  /^\/v1\/auth\//,
  /^\/v1\/bots$/,
  /^\/v1\/bots\/[^/]+\/token$/,
  /\/api-keys(\/|$)/,
  /\/config\/secrets(\/|$)/,
  /\/devices\/links(\/|$)/,
  /\/devices\/[^/]+\/(socket-tickets|mesh-credential)$/,
  /\/calls\/relay-credentials$/,
  /\/invitations(\/|$)/,
  /\/webhooks\/endpoints(\/|$)/,
];

export function isCredentialRoute(pathname: string): boolean {
  return CREDENTIAL_ROUTES.some((re) => re.test(pathname));
}

export interface ReplayOptions {
  /** false: rate-limit, check the key's shape, execute; never store or replay. */
  store?: boolean;
  /** Passed to the rate limiter. */
  rateLimit?: RateLimitOptions;
}
const KV_TTL_SECONDS = 86_400; // 24h, matches Stripe's documented replay window.
const KV_ENVELOPE_VERSION = 1 as const;

/**
 * Headers that are SAFE to store and replay. Any header outside this list is
 * dropped on store. This protects callers from accidental leakage of
 * `set-cookie`, `authorization`, or other principal-bearing values that the
 * downstream worker would have set on the original response.
 */
const STORED_HEADER_ALLOWLIST: ReadonlySet<string> = new Set([
  "content-type",
  "content-language",
  "cache-control",
  "etag",
  "x-request-id",
  "x-saas-replay-source",
]);

interface StoredEnvelopeV1 {
  v: typeof KV_ENVELOPE_VERSION;
  status: number;
  headers: Record<string, string>;
  contentType: string;
  body: string;
  bodyEncoding: "utf8" | "base64";
  storedAt: string;
  requestId: string;
}

/**
 * Returns `null` when the request can proceed (header absent, valid, or
 * method is safe), and a 400 `Response` when the header is present-but-
 * malformed on an unsafe method.
 *
 * Retained for symmetry with Task 0094 callers / tests. New code should
 * prefer `replayOrExecute`, which performs the same validation gate AND
 * the durable replay lookup behind a single chokepoint.
 */
export function validateIdempotencyKey(
  request: Request,
  requestId: string,
): Response | null {
  if (!UNSAFE_METHODS.has(request.method)) {
    return null;
  }

  const raw = request.headers.get("idempotency-key");
  const result = parseIdempotencyKey(raw);
  if (result.ok) {
    return null;
  }

  return errorResponse(
    "validation_failed",
    describeIdempotencyKeyParseError(result.reason),
    400,
    requestId,
    { header: IDEMPOTENCY_KEY_HEADER, reason: result.reason },
  );
}

/**
 * Single chokepoint for unsafe-method requests: validate the header, replay
 * a stored response on cache hit, otherwise invoke `downstream` once, store
 * the response, and return it.
 *
 * Callers pass `downstream` as a thunk because the facade has already
 * decided WHICH worker to forward to (auth → identity, org → membership,
 * etc.) and how to shape the request — this helper has no business
 * deciding that.
 *
 * On safe methods or absent keys, this function is effectively a pass-
 * through that just calls `downstream()`.
 */
export async function replayOrExecute(
  request: Request,
  requestId: string,
  env: Env,
  routeFamily: RouteFamily,
  downstream: () => Promise<Response>,
  options: ReplayOptions = {},
): Promise<Response> {
  // PERF6: time the edge gate (rate-limit + idempotency) so a single response
  // carries the full breakdown. The gate runs BEFORE the facade's own
  // `createTimings` block, so without this its cost is invisible to
  // Server-Timing — the exact blind spot that hid the rate limiter's ~264ms.
  const gate = createTimings();

  // Rate-limit gate runs FIRST — before any KV cache lookup, before any
  // cross-binding fetch. Failure-open is handled inside `enforceRateLimit`.
  const endRateLimit = gate.start("edge_ratelimit");
  const rateDecision = await enforceRateLimit(request, requestId, env, routeFamily, options.rateLimit);
  endRateLimit();

  if (rateDecision.kind === "denied") {
    return finishGate(rateDecision.response, requestId, routeFamily, gate);
  }
  const rateHeaders = rateDecision.headers;

  let response: Response;

  // Safe methods: never cache, never validate; pass through (still decorated).
  if (!UNSAFE_METHODS.has(request.method)) {
    response = mergeRateLimitHeaders(await downstream(), rateHeaders);
  } else {
    const parsed = parseIdempotencyKey(request.headers.get("idempotency-key"));

    if (!parsed.ok) {
      response = mergeRateLimitHeaders(
        errorResponse(
          "validation_failed",
          describeIdempotencyKeyParseError(parsed.reason),
          400,
          requestId,
          { header: IDEMPOTENCY_KEY_HEADER, reason: parsed.reason },
        ),
        rateHeaders,
      );
    } else if (parsed.key === null) {
      // Header absent on an unsafe method is allowed (Task 0094 contract).
      response = mergeRateLimitHeaders(await downstream(), rateHeaders);
    } else if (!env.IDEMPOTENCY_KV) {
      // KV binding missing → degrade open.
      response = mergeRateLimitHeaders(await downstream(), rateHeaders);
    } else if (options.store === false || isCredentialRoute(new URL(request.url).pathname)) {
      // An answer that carries a credential is never stored.
      response = mergeRateLimitHeaders(await downstream(), rateHeaders);
    } else {
      const kv = env.IDEMPOTENCY_KV;
      const url = new URL(request.url);
      const binding = await requestBinding(request);
      if (!binding) {
        // Nobody to bind the answer to (no bearer), or a body too large to
        // hash: execute once, store nothing.
        return finishGate(mergeRateLimitHeaders(await downstream(), rateHeaders), requestId, routeFamily, gate);
      }
      const cacheKey = await buildCacheKey(parsed.key, url.pathname, binding);

      // --- Lookup (timed as edge_idem): colo-local Cache API L1, then KV. ---
      // KV stays the GLOBAL source of truth (a cross-colo retry must still find
      // the stored response). The Cache API layer is colo-local and serves
      // same-colo replays without the ~40-90ms KV `get`. An idempotency envelope
      // is write-once per key, so L1 can never diverge from KV for a given key.
      let stored: StoredEnvelopeV1 | null = null;
      let backfillL1 = false;
      const endIdem = gate.start("edge_idem");
      stored = await idemCacheGet(cacheKey);
      if (!stored) {
        try {
          const rawStored = await kv.get(cacheKey, "text");
          if (rawStored) {
            stored = parseEnvelope(rawStored);
            backfillL1 = stored !== null;
          }
        } catch (err) {
          // KV read failure is not fatal — log and proceed as if cache-miss.
          logKvFailure("get", err, requestId);
        }
      }
      endIdem();

      // Backfill L1 from a KV hit so the next same-colo replay skips KV. Off the
      // timed path — it's a side effect, not part of the lookup the caller waits on.
      if (backfillL1 && stored) {
        await idemCachePut(cacheKey, stored);
      }

      if (stored) {
        // The stored answer is this bearer's own; it goes back only while the
        // bearer still resolves (a signed-out session gets its 401).
        const actor = await resolveActor(request, env, requestId);
        response = mergeRateLimitHeaders("error" in actor ? actor.error : reconstructResponse(stored), rateHeaders);
      } else {
        // --- Cache miss: execute downstream, then store to KV (global) + L1. ---
        const fresh = await downstream();

        // Only cache final responses: skip 5xx (transient) and 429. A facade
        // that rate-limits after authentication (the per-account gate) answers
        // 429 from inside `downstream`; storing it would replay "slow down"
        // to every retry of that key for a day, long after the bucket refilled.
        // Never 401 or 403 either: "you are not signed in" and "you may not"
        // are answers about the caller at that moment, not about the request.
        if (fresh.status < 500 && fresh.status !== 429 && fresh.status !== 401 && fresh.status !== 403) {
          try {
            const envelope = await buildEnvelope(fresh, requestId);
            // `buildEnvelope` operates on a clone, so `fresh` is still streamable.
            await kv.put(cacheKey, JSON.stringify(envelope), {
              expirationTtl: KV_TTL_SECONDS,
            });
            // Populate the colo-local L1 for fast same-colo replays.
            await idemCachePut(cacheKey, envelope);
          } catch (err) {
            // KV write failure is not fatal — caller still gets the real response.
            logKvFailure("put", err, requestId);
          }
        }
        response = mergeRateLimitHeaders(fresh, rateHeaders);
      }
    }
  }

  return finishGate(response, requestId, routeFamily, gate);
}

/**
 * Append the gate's `edge_ratelimit` / `edge_idem` phases to the response's
 * `Server-Timing` header (without clobbering the facade/worker phases already
 * there) and emit a structured timing line for the prod observability sink.
 */
function finishGate(
  response: Response,
  requestId: string,
  routeFamily: RouteFamily,
  gate: Timings,
): Response {
  const addition = gate.header();
  if (addition) {
    response.headers.set(
      "Server-Timing",
      appendServerTiming(response.headers.get("Server-Timing"), addition),
    );
  }
  // PERF14: header is always set; the log line is sampled to bound Workers Logs
  // ingestion cost (always emitted when a phase is slow).
  const phases = gate.toJSON();
  if (shouldEmitTimingLog(phases)) {
    // eslint-disable-next-line no-console -- structured timing line for prod observability
    console.log(
      JSON.stringify({
        level: "info",
        msg: "timing",
        route: `edge.gate.${routeFamily}`,
        requestId,
        phases,
      }),
    );
  }
  return response;
}

/**
 * Who is asking and what they sent, as two hashes; `null` when the request
 * cannot be bound (no bearer, or a body too large to hash).
 */
async function requestBinding(request: Request): Promise<{ caller: string; body: string } | null> {
  const token = bearerToken(request.headers.get("authorization"));
  if (!token) return null;

  let bytes: Uint8Array<ArrayBuffer> = new Uint8Array(0);
  if (request.body) {
    const declared = request.headers.get("content-length");
    if (declared !== null && (!/^\d{1,12}$/.test(declared) || Number(declared) > BODY_HASH_MAX_BYTES)) return null;
    // A clone: the facade still reads the original. Read up to the cap and
    // no further, whatever length was declared.
    const read = await readCapped(request.clone().body, BODY_HASH_MAX_BYTES);
    if (!read) return null;
    bytes = read;
  }
  return { caller: await sha256Hex(token), body: await sha256Bytes(bytes) };
}

/** The stream's bytes, or `null` if it is longer than `max` or fails. */
async function readCapped(stream: ReadableStream<Uint8Array> | null, max: number): Promise<Uint8Array<ArrayBuffer> | null> {
  if (!stream) return new Uint8Array(0);
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > max) {
        // Not awaited: a clone's branch settles its cancel only once the
        // other branch is done with too, and the facade has yet to read it.
        void reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
    }
  } catch {
    return null;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

async function buildCacheKey(
  idempotencyKey: string,
  pathname: string,
  binding: { caller: string; body: string },
): Promise<string> {
  const orgScope = extractOrgScope(pathname);
  const routeKey = canonicaliseRoute(pathname);
  // Always a hash: the key holds a hash of the caller's token, and a fixed
  // length keeps it under KV's 512-byte cap whatever the caller sent.
  const hash = await sha256Hex(JSON.stringify([routeKey, idempotencyKey, binding.caller, binding.body]));
  return `${KV_KEY_PREFIX}:${orgScope.slice(0, 128)}:${hash}`;
}

const ORG_SEGMENT_RE = /^\/v1\/organizations\/([^/]+)(?:\/|$)/;

function extractOrgScope(pathname: string): string {
  const m = ORG_SEGMENT_RE.exec(pathname);
  if (!m || !m[1]) return "anon";
  return m[1];
}

/**
 * Collapse concrete IDs in the path into the literal `:id`. Heuristic: any
 * path segment that looks like an opaque identifier (containing a `_`, a
 * `-`, or being purely alphanumeric and >= 8 chars) is replaced. This is
 * good enough for our route surface — all current IDs are either ULIDs,
 * UUIDs, or `prefix_…` opaque tokens.
 */
function canonicaliseRoute(pathname: string): string {
  return pathname
    .split("/")
    .map((segment) => {
      if (segment === "") return segment;
      if (/^[a-z]+$/.test(segment)) return segment;
      if (/^v\d+$/.test(segment)) return segment;
      // Looks like an opaque ID.
      if (segment.length >= 8 || segment.includes("_") || segment.includes("-")) {
        return ":id";
      }
      return segment;
    })
    .join("/");
}

async function sha256Hex(input: string): Promise<string> {
  return sha256Bytes(new TextEncoder().encode(input));
}

async function sha256Bytes(data: BufferSource): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", data);
  const bytes = new Uint8Array(digest);
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i]!.toString(16).padStart(2, "0");
  }
  return hex;
}

// --- Idempotency replay L1 (colo-local Cache API, in front of the KV store) ---
//
// The Cache API (`caches.default`) is colo-local and free — a fast accelerator
// for same-colo replays. KV remains the global source of truth, so cross-colo
// retries and L1 evictions fall through to KV (correctness preserved). An
// envelope is write-once per key, so the L1 copy can never diverge from KV.
// Best-effort throughout: any error degrades to a miss / no-op, never a 5xx.

type CacheLike = {
  match(key: string): Promise<Response | undefined>;
  put(key: string, res: Response): Promise<void>;
};

function idemCache(): CacheLike | null {
  return typeof caches !== "undefined" &&
    (caches as unknown as { default?: CacheLike }).default
    ? (caches as unknown as { default: CacheLike }).default
    : null;
}

/** Cache-API key URL for an idempotency `cacheKey` (hashed to stay URL-safe). */
async function idemCacheKeyUrl(cacheKey: string): Promise<string> {
  return `https://idem-cache.internal/v1/${await sha256Hex(cacheKey)}`;
}

async function idemCacheGet(cacheKey: string): Promise<StoredEnvelopeV1 | null> {
  const c = idemCache();
  if (!c) return null;
  try {
    const res = await c.match(await idemCacheKeyUrl(cacheKey));
    if (!res) return null;
    return parseEnvelope(await res.text());
  } catch {
    return null;
  }
}

async function idemCachePut(cacheKey: string, envelope: StoredEnvelopeV1): Promise<void> {
  const c = idemCache();
  if (!c) return;
  try {
    const res = new Response(JSON.stringify(envelope), {
      status: 200,
      headers: {
        "content-type": "application/json",
        // Cache API honours max-age for TTL; match the KV replay window.
        "cache-control": `max-age=${KV_TTL_SECONDS}`,
      },
    });
    await c.put(await idemCacheKeyUrl(cacheKey), res);
  } catch {
    /* best-effort */
  }
}

async function buildEnvelope(
  response: Response,
  requestId: string,
): Promise<StoredEnvelopeV1> {
  // Clone before reading so the original body is still streamable to the
  // caller of `replayOrExecute`.
  const clone = response.clone();

  const headers: Record<string, string> = {};
  clone.headers.forEach((value, name) => {
    if (STORED_HEADER_ALLOWLIST.has(name.toLowerCase())) {
      headers[name.toLowerCase()] = value;
    }
  });

  const contentType = clone.headers.get("content-type") ?? "";
  const isText =
    contentType.startsWith("text/") ||
    contentType.includes("json") ||
    contentType.includes("xml") ||
    contentType.includes("javascript") ||
    contentType === "";

  let body: string;
  let bodyEncoding: "utf8" | "base64";
  if (isText) {
    body = await clone.text();
    bodyEncoding = "utf8";
  } else {
    const buffer = await clone.arrayBuffer();
    body = arrayBufferToBase64(buffer);
    bodyEncoding = "base64";
  }

  return {
    v: KV_ENVELOPE_VERSION,
    status: response.status,
    headers,
    contentType,
    body,
    bodyEncoding,
    storedAt: new Date().toISOString(),
    requestId,
  };
}

function reconstructResponse(envelope: StoredEnvelopeV1): Response {
  const headers = new Headers();
  for (const [name, value] of Object.entries(envelope.headers)) {
    headers.set(name, value);
  }
  // Always tag the replayed response so downstream observability can
  // distinguish a cache hit from a real downstream call. Caller-side
  // logs / dashboards key off this header.
  headers.set("x-saas-replay-source", "edge-idempotency");

  let body: BodyInit;
  if (envelope.bodyEncoding === "base64") {
    body = base64ToArrayBuffer(envelope.body);
  } else {
    body = envelope.body;
  }
  return new Response(body, { status: envelope.status, headers });
}

function parseEnvelope(raw: string): StoredEnvelopeV1 | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed === "object" &&
      (parsed as { v?: unknown }).v === KV_ENVELOPE_VERSION
    ) {
      return parsed as StoredEnvelopeV1;
    }
  } catch {
    // fall through
  }
  return null;
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary);
}

function base64ToArrayBuffer(b64: string): ArrayBuffer {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

function logKvFailure(op: "get" | "put", err: unknown, requestId: string): void {
  // We deliberately use console.warn (Workers Logs ingest hook) rather than
  // throw — KV is a best-effort cache and the request must still succeed.
  const message = err instanceof Error ? err.message : String(err);
  console.warn(
    JSON.stringify({
      level: "warn",
      msg: "idempotency.kv_failure",
      op,
      requestId,
      error: message,
    }),
  );
}
