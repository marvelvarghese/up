// Edge-side per-org / per-identity rate limiter (Task 0097).
//
// Sits in front of `replayOrExecute` so every facade picks it up uniformly.
// Independent buckets:
//
//   - `org`:      keyed on `orgId` extracted from `/v1/organizations/{orgId}/…`.
//                 Skipped when the URL has no org segment.
//   - `identity`: keyed on a SHA-256 fingerprint of the bearer token when one
//                 is present (same token ⇒ same bucket, regardless of which
//                 actor type `resolveActor` will eventually classify it as);
//                 otherwise falls back to `anon:<routeFamily>:<client address>`
//                 so abuse from a single IP cannot bypass the limit.
//
// HD-5: a bearer token is only a claim until identity has resolved it, so a
// bucket keyed on one is not, alone, a limit on someone who is not signed in:
//
//   - routes that need no session (`anonymous`) are keyed on the client
//     address whatever `Authorization` header came with them;
//   - the auth routes that do take a bearer count the client address as well
//     (`ip` bucket);
//   - a bearer the edge has not yet seen resolve is counted per client
//     address before identity is asked (`enforceUnresolvedBearerLimit`);
//   - the sign-in routes also have a bucket per target (the email, the
//     number, the challenge), so one target has one budget wherever the
//     requests come from.
//
// A client address is the IPv4 address, or the /64 of an IPv6 one.
//
// Algorithm: token bucket with refill per second. State persisted in KV as
// compact JSON `{t, r}` (`t` = tokens float, `r` = refilledAt epoch seconds).
// Last-writer-wins under concurrent retry — acceptable for V1; documented in
// the implementer report.
//
// Backend: reuses `IDEMPOTENCY_KV` with a mandatory `rl:v1:` key prefix to
// avoid keyspace collision with the existing `idem:v1:` replay store. This
// ships the limiter without the chicken-and-egg of provisioning a new KV
// namespace + wiring its ID in the same PR.
//
// Failure-open: if the KV binding is missing, or `get`/`put` throws, the
// request is admitted without rate-limit headers (we have no real counters
// to publish under failure). Logged via `console.warn`.
//
// PERF5 (latency): the KV token bucket did a `get`+`put` per bucket on EVERY
// request, before auth — measured at ~130ms/bucket, ~264ms for an org-scoped
// read (org + identity buckets, serialized). The fix has two stages:
//
//   Stage A — take it off the read hot path without losing protection:
//     1. Unsafe (mutating) methods keep a durable cross-isolate limiter, but the
//        buckets are evaluated CONCURRENTLY (`Promise.all`) instead of serially.
//     2. Safe (read) methods use a colo-local, in-isolate token bucket with ZERO
//        network I/O. Approximate (per-isolate state ⇒ the effective global limit
//        scales with isolate count) — acceptable for reads: caps are generous and
//        reads are not the abuse vector writes are.
//
//   Stage B — make the durable (write) limiter both faster and CORRECT:
//     the durable counters move from KV to Durable Objects. Each (scope,key)
//     bucket maps to one DO instance whose single-threaded execution makes the
//     read-modify-write atomic (fixing the KV limiter's documented
//     last-writer-wins race) with no central KV write on the hot path. When the
//     DO binding is absent (dev/local), the limiter falls back to the Stage A KV
//     path, then to fail-open — so the change is safe to roll out incrementally.

import type { Env } from "./env.js";

export type RouteFamily =
  | "auth"
  | "org"
  | "directory"
  | "invitations"
  | "project"
  | "config"
  | "webhooks"
  | "metering"
  | "billing"
  | "audit"
  | "notifications"
  | "integrations"
  | "messaging"
  | "prekey_bundles"
  | "messaging_send"
  | "messaging_socket"
  | "profile_photo"
  | "photos"
  | "status"
  | "attachments"
  | "bots"
  | "bot_api"
  | "link_preview";

interface BucketLimits {
  /** Bucket capacity (max tokens). */
  limit: number;
  /** Window length in seconds; refill rate = limit / windowSec tokens/sec. */
  windowSec: number;
}

interface FamilyConfig {
  identity: BucketLimits;
  org: BucketLimits;
}

/**
 * Per-route-family caps. Picked to absorb legitimate burstiness while still
 * blunting abuse. Tunable; no per-tenant overrides yet (B5 territory).
 *
 *   - `auth`: tighter — login/logout flows are the brute-force target.
 *   - everything else (writes/reads): 60/300 per minute identity/org.
 *   - `audit` is read-only and trusted further; raised to 120/600.
 */
const LIMITS: Record<RouteFamily, FamilyConfig> = {
  auth: {
    identity: { limit: 10, windowSec: 60 },
    org: { limit: 60, windowSec: 60 },
  },
  org: {
    identity: { limit: 60, windowSec: 60 },
    org: { limit: 300, windowSec: 60 },
  },
  // Up messenger (UP-6): the workspace directory. A read every member makes
  // on every app start and whenever they open "new chat", so it has its own
  // budget rather than the admin routes'; the workspace bucket allows a full
  // hundred-member workspace to start at once several times over.
  directory: {
    identity: { limit: 120, windowSec: 60 },
    org: { limit: 600, windowSec: 60 },
  },
  // Up messenger (UP-6): invitations addressed to the caller (list, accept,
  // decline). No workspace in the path, so only the per-caller bucket
  // applies. Tighter than `org`: an invitation id is the only thing a caller
  // could guess at here, and thirty a minute makes guessing 122-bit ids
  // pointless while leaving an honest person ample room.
  invitations: {
    identity: { limit: 30, windowSec: 60 },
    org: { limit: 300, windowSec: 60 },
  },
  project: {
    identity: { limit: 60, windowSec: 60 },
    org: { limit: 300, windowSec: 60 },
  },
  config: {
    identity: { limit: 60, windowSec: 60 },
    org: { limit: 300, windowSec: 60 },
  },
  webhooks: {
    identity: { limit: 60, windowSec: 60 },
    org: { limit: 300, windowSec: 60 },
  },
  metering: {
    identity: { limit: 60, windowSec: 60 },
    org: { limit: 300, windowSec: 60 },
  },
  billing: {
    identity: { limit: 60, windowSec: 60 },
    org: { limit: 300, windowSec: 60 },
  },
  audit: {
    identity: { limit: 120, windowSec: 60 },
    org: { limit: 600, windowSec: 60 },
  },
  notifications: {
    identity: { limit: 60, windowSec: 60 },
    org: { limit: 300, windowSec: 60 },
  },
  integrations: {
    identity: { limit: 60, windowSec: 60 },
    org: { limit: 300, windowSec: 60 },
  },
  // Up messenger: device registration, listing, revocation, prekey uploads
  // and counts.
  messaging: {
    identity: { limit: 60, windowSec: 60 },
    org: { limit: 300, windowSec: 60 },
  },
  // Prekey-bundle fetches. Each one spends a one-time prekey of every device
  // of the member it asks about, so this is the route a caller could use to
  // drain someone's keys: 120 a minute per caller (enough for the first send
  // to a full 100-member group in UP4). The workspace bucket is wider than
  // the others because a workspace's honest traffic here grows with its size.
  prekey_bundles: {
    identity: { limit: 120, windowSec: 60 },
    org: { limit: 1200, windowSec: 60 },
  },
  // Sends (up-messenger UP3). A member in a busy group sends far more often
  // than they type: every message they receive is answered with a delivery
  // receipt, which is itself a send, and typing indicators are sends too.
  messaging_send: {
    identity: { limit: 300, windowSec: 60 },
    org: { limit: 6000, windowSec: 60 },
  },
  // The device socket's upgrade. It carries no bearer token (its credential
  // is a single-use ticket), so its identity bucket is the caller's IP, and a
  // whole office reconnects from one address after a network blip. Each
  // connection has already paid for a ticket under `messaging`.
  messaging_socket: {
    identity: { limit: 300, windowSec: 60 },
    org: { limit: 3000, windowSec: 60 },
  },
  // Up messenger UP7: the signed-in person's own profile photo (upload,
  // delete, read). No workspace in the path, so only the caller's bucket
  // applies. An upload is at most 64 KiB; thirty a minute is far more than a
  // person changing their picture needs.
  profile_photo: {
    identity: { limit: 30, windowSec: 60 },
    org: { limit: 300, windowSec: 60 },
  },
  // Up messenger UP7: members' photos, read through a workspace. Opening the
  // app fetches one per member the first time (a hundred at most), then the
  // browser's cache answers: the URL carries the version.
  photos: {
    identity: { limit: 600, windowSec: 60 },
    org: { limit: 6000, windowSec: 60 },
  },
  // Up messenger UP7: Status (post, list, fetch an item, delete). Viewing
  // fetches one item at a time; posting is capped at 30 live items anyway.
  status: {
    identity: { limit: 240, windowSec: 60 },
    org: { limit: 2400, windowSec: 60 },
  },
  // Up messenger UP5: encrypted attachments (upload, fetch). A chat that
  // scrolls past many photos fetches one per bubble; uploads are 25 MB at most.
  attachments: {
    identity: { limit: 240, windowSec: 60 },
    org: { limit: 2400, windowSec: 60 },
  },
  // Bots (up-bots): the registry, bot chats and Studio. Per person; bots are
  // not workspace-scoped, so the org bucket only bounds a burst.
  bots: {
    identity: { limit: 120, windowSec: 60 },
    org: { limit: 1200, windowSec: 60 },
  },
  // The Bot API (`/bot<token>/<method>`): bots' own code, with no session.
  // The identity bucket is the caller's address; each bot also has its own
  // budget (BOT_API_PER_BOT). Twenty calls a second is what a busy bot's
  // long-poll loop and its replies need.
  bot_api: {
    identity: { limit: 1200, windowSec: 60 },
    org: { limit: 1200, windowSec: 60 },
  },
  // Link previews (up-media MD-5): each request makes the edge fetch a page
  // (or its picture) somewhere else. One link typed is two requests; a person
  // does not type thirty links a minute. The per-account cap below is the
  // one that holds across sessions; the route has no workspace.
  link_preview: {
    identity: { limit: 60, windowSec: 60 },
    org: { limit: 600, windowSec: 60 },
  },
};

/** One bot's budget on the Bot API, whatever addresses call with its token. */
export const BOT_API_PER_BOT: BucketLimits = { limit: 1200, windowSec: 60 };

/**
 * The auth routes that carry a bearer (session, profile, sign-out, adding a
 * number): the client address is counted beside the bearer, so made-up
 * bearer values do not each start a fresh budget. Wide enough for an office
 * behind one address opening the app together.
 */
export const AUTH_IP_LIMITS: BucketLimits = { limit: 120, windowSec: 60 };

/**
 * Bearers the edge has not seen resolve, per client address. A signed-in
 * person's token is remembered for thirty seconds per location once it has
 * resolved, so an honest person spends about two of these a minute.
 */
export const UNRESOLVED_BEARER_LIMITS: BucketLimits = { limit: 600, windowSec: 60 };

/**
 * Per-target budgets on the sign-in routes: one email address, one mobile
 * number or one challenge, wherever the requests come from. (Identity also
 * counts wrong codes on the challenge itself and stops at five.)
 */
export const AUTH_TARGET_LIMITS = {
  login_email: { limit: 5, windowSec: 600 },
  login_challenge: { limit: 10, windowSec: 600 },
  phone_number: { limit: 5, windowSec: 600 },
  phone_challenge: { limit: 10, windowSec: 600 },
} as const satisfies Record<string, BucketLimits>;

/** An extra bucket for one request: `name` says what kind of target, `value` which one. */
export interface RateLimitTarget {
  name: string;
  value: string;
  limits: BucketLimits;
}

export interface RateLimitOptions {
  /**
   * The route needs no session: key the caller's bucket on the client
   * address and ignore any `Authorization` header.
   */
  anonymous?: boolean;
  /** Extra buckets, each keyed on a hash of its value. Always durable. */
  targets?: RateLimitTarget[];
}

type BucketScope = "org" | "identity" | "ip" | "target";

// Per-ACCOUNT caps, for the routes where the cap has to follow the person and
// not the session. The identity bucket above is keyed on the bearer token and
// is consumed before the token is resolved, so a member with several sessions
// (several browsers) holds several of those buckets. These are consumed after
// authentication, keyed on the account, on the durable limiter.
//
//   - prekey_bundles: every fetch spends one-time keys of the member it asks
//     about. Sixty a minute per account, however many sessions it has.
//   - messaging_send: bounds what one account can put into other people's
//     mailboxes across all of its sessions.
const ACCOUNT_LIMITS: Partial<Record<RouteFamily, BucketLimits>> = {
  prekey_bundles: { limit: 120, windowSec: 60 },
  messaging_send: { limit: 600, windowSec: 60 },
  //   - link_preview: bounds how many outbound fetches one account can make
  //     Up's servers perform, however many sessions it has.
  link_preview: { limit: 60, windowSec: 60 },
};

const KV_PREFIX = "rl:v1";
const KV_TTL_SECONDS = 600;
const ORG_PATH_RE = /^\/v1\/organizations\/([^/]+)/;

// PERF5 Stage A: only mutating methods pay the durable cross-isolate KV
// limiter. Safe reads use the in-isolate limiter below. Mirrors the
// `UNSAFE_METHODS` set in idempotency.ts (kept local to avoid an import cycle).
const DURABLE_LIMIT_METHODS: ReadonlySet<string> = new Set([
  "POST",
  "PATCH",
  "PUT",
  "DELETE",
]);

// Families whose READS also pay the durable cross-isolate limiter. A read is
// normally limited in-isolate (approximate: the effective cap scales with the
// number of live isolates), which is fine for a read that changes nothing. A
// prekey-bundle fetch is a GET that consumes keys, so its cap has to hold
// across isolates exactly as a write's does.
const DURABLE_READ_FAMILIES: ReadonlySet<RouteFamily> = new Set<RouteFamily>([
  "prekey_bundles",
  // A Bot API call may be made as a GET whatever it does.
  "bot_api",
]);

/** Families whose bearer-carrying requests also count the client address. */
const IP_COUNTED_FAMILIES: ReadonlySet<RouteFamily> = new Set<RouteFamily>(["auth", "profile_photo"]);

// In-isolate token-bucket state for safe (read) methods. Colo-local and
// per-isolate by design (see `enforceRateLimit`). Bounded so a long-lived
// isolate seeing many distinct orgs/identities cannot grow it without limit.
interface MemBucketState {
  t: number;
  r: number;
}
const MEM_BUCKET_CAP = 10_000;
const memBuckets = new Map<string, MemBucketState>();

/** Public result. `headers` is merged into the final response by the caller. */
export type RateLimitResult =
  | {
      kind: "allowed";
      headers: Record<string, string>;
      /** True when nothing was counted: the limiter's backend is missing or failed, and the limiter failed open. */
      unlimited?: boolean;
    }
  | { kind: "denied"; response: Response };

/** Token-bucket persistence shape: `t` = tokens (float), `r` = refilledAt (epoch s). */
export interface BucketState {
  t: number;
  r: number;
}

interface BucketDecision {
  scope: BucketScope;
  limit: number;
  remaining: number;
  resetEpoch: number;
  retryAfterSec: number;
  allowed: boolean;
}

export interface TokenBucketStep {
  next: BucketState;
  allowed: boolean;
  remaining: number;
  resetEpoch: number;
  retryAfterSec: number;
}

/**
 * Pure token-bucket step — the single source of truth for the refill/consume
 * math, shared by the KV limiter, the in-isolate read limiter, and the Durable
 * Object write limiter (PERF5). Given the previous state (or `null` for a fresh
 * bucket) and the current time, returns the new state and the decision.
 */
export function tokenBucketStep(
  prev: BucketState | null,
  limit: number,
  windowSec: number,
  now: number,
): TokenBucketStep {
  const refillRate = limit / windowSec;
  const base = prev ?? { t: limit, r: now };
  const elapsed = Math.max(0, now - base.r);
  const refilled = Math.min(limit, base.t + elapsed * refillRate);

  if (refilled >= 1) {
    const tokens = refilled - 1;
    return {
      next: { t: tokens, r: now },
      allowed: true,
      remaining: Math.floor(tokens),
      resetEpoch: Math.ceil(now + (limit - tokens) / refillRate),
      retryAfterSec: 0,
    };
  }
  return {
    next: { t: refilled, r: now },
    allowed: false,
    remaining: 0,
    resetEpoch: Math.ceil(now + (limit - refilled) / refillRate),
    retryAfterSec: Math.max(1, Math.ceil((1 - refilled) / refillRate)),
  };
}

/**
 * Returns `allowed` (with headers to merge) or `denied` (with a complete
 * 429 response carrying the standard envelope and `Retry-After`).
 *
 * Never throws; KV failures degrade to admit-with-no-headers per the
 * fail-open contract.
 */
export async function enforceRateLimit(
  request: Request,
  requestId: string,
  env: Env,
  routeFamily: RouteFamily,
  options: RateLimitOptions = {},
): Promise<RateLimitResult> {
  const config = LIMITS[routeFamily];

  const url = new URL(request.url);
  const orgId = extractOrgId(url.pathname);
  const bearer = options.anonymous ? null : bearerOf(request);
  const identityKey = bearer
    ? `bearer:${(await sha256Hex(bearer)).slice(0, 32)}`
    : `anon:${routeFamily}:${clientAddressKey(request)}`;

  const buckets: Array<{
    scope: BucketScope;
    key: string;
    limits: BucketLimits;
    /** Counted on the durable limiter whatever the method. */
    durable?: boolean;
  }> = [];
  if (orgId) {
    buckets.push({
      scope: "org",
      key: `${KV_PREFIX}:org:${routeFamily}:${orgId}`,
      limits: config.org,
    });
  }
  buckets.push({
    scope: "identity",
    key: `${KV_PREFIX}:identity:${routeFamily}:${identityKey}`,
    limits: config.identity,
  });
  if (bearer && IP_COUNTED_FAMILIES.has(routeFamily)) {
    buckets.push({
      scope: "ip",
      key: `${KV_PREFIX}:ip:auth:${clientAddressKey(request)}`,
      limits: AUTH_IP_LIMITS,
    });
  }
  for (const target of options.targets ?? []) {
    buckets.push({
      scope: "target",
      key: `${KV_PREFIX}:target:${target.name}:${(await sha256Hex(target.value)).slice(0, 32)}`,
      limits: target.limits,
      durable: true,
    });
  }

  let decisions: BucketDecision[] = [];
  let failureOpen = false;

  // Unsafe (mutating) methods, and the reads that spend something
  // (DURABLE_READ_FAMILIES) → durable, cross-isolate limiter: precise
  // per-(scope,key) counters in Durable Objects (PERF5 Stage B), whose
  // single-threaded execution makes the read-modify-write atomic; the KV
  // limiter (Stage A) when the DO binding is not wired (dev / local).
  //
  // Safe (read) methods use a colo-local, in-isolate token bucket — zero
  // network I/O — approximate (per-isolate) by design; see the module header.
  // A target bucket is durable whatever the method.
  const durableRequest = DURABLE_LIMIT_METHODS.has(request.method) || DURABLE_READ_FAMILIES.has(routeFamily);
  const ns = env.RATE_LIMITER_DO;
  const kv = env.IDEMPOTENCY_KV;
  if (durableRequest && !ns && !kv) {
    // Backend missing entirely → fail open (`unlimited` tells a caller that must not run uncounted).
    return { kind: "allowed", headers: {}, unlimited: true };
  }

  // Buckets are independent → evaluated concurrently.
  decisions = await Promise.all(
    buckets.map(async (b) => {
      if (!(durableRequest || b.durable) || (!ns && !kv)) {
        return consumeTokenInMemory(b.key, b.limits, b.scope);
      }
      try {
        return ns
          ? await consumeViaDurableObject(ns, b.key, b.limits, b.scope)
          : await consumeToken(kv!, b.key, b.limits, b.scope);
      } catch (err) {
        logLimiterFailure(ns ? "durable_object" : "kv", err, requestId);
        failureOpen = true;
        return fullBucketDecision(b.scope, b.limits);
      }
    }),
  );

  const headers = buildHeaders(decisions);

  // Under failure-open we do NOT deny even if a partial decision said no —
  // the fail-open contract supersedes the partial counter.
  if (failureOpen) {
    return { kind: "allowed", headers, unlimited: true };
  }

  const denied = decisions.find((d) => !d.allowed);
  if (denied) {
    return { kind: "denied", response: deniedResponse(denied, requestId, headers) };
  }

  return { kind: "allowed", headers };
}

/** True when `routeFamily` has a per-account cap (see `ACCOUNT_LIMITS`). */
export function hasAccountRateLimit(routeFamily: RouteFamily): boolean {
  return ACCOUNT_LIMITS[routeFamily] !== undefined;
}

/**
 * The per-account gate, for a facade to call once it knows who is asking.
 * `null` means "carry on"; otherwise the complete 429 to return.
 *
 * Always durable (Durable Object, else KV), whatever the method: the families
 * that have an account cap are the ones where the cap must hold across
 * isolates. Fails open like the rest of the limiter.
 */
export async function enforceAccountRateLimit(
  env: Env,
  requestId: string,
  routeFamily: RouteFamily,
  subjectId: string,
): Promise<Response | null> {
  const verdict = await accountRateLimitVerdict(env, requestId, routeFamily, subjectId);
  return verdict === "unlimited" ? null : verdict;
}

/**
 * The same gate, for a route that must not run uncounted: "unlimited" when
 * the limiter's backend is missing or failed (where `enforceAccountRateLimit`
 * fails open), so the caller can decline to do the work.
 */
export async function accountRateLimitVerdict(
  env: Env,
  requestId: string,
  routeFamily: RouteFamily,
  subjectId: string,
): Promise<Response | null | "unlimited"> {
  const limits = ACCOUNT_LIMITS[routeFamily];
  if (!limits) return null;
  const key = `${KV_PREFIX}:account:${routeFamily}:${subjectId}`;

  let decision: BucketDecision;
  try {
    if (env.RATE_LIMITER_DO) {
      decision = await consumeViaDurableObject(env.RATE_LIMITER_DO, key, limits, "identity");
    } else if (env.IDEMPOTENCY_KV) {
      decision = await consumeToken(env.IDEMPOTENCY_KV, key, limits, "identity");
    } else {
      return "unlimited";
    }
  } catch (err) {
    logLimiterFailure(env.RATE_LIMITER_DO ? "durable_object" : "kv", err, requestId);
    return "unlimited";
  }
  if (decision.allowed) return null;

  const retry = Math.max(1, decision.retryAfterSec);
  return new Response(
    JSON.stringify({
      error: {
        code: "rate_limited",
        message: `Rate limit exceeded for account scope. Retry after ${retry} seconds.`,
        details: { scope: "account", retryAfterSeconds: retry },
        requestId,
      },
    }),
    {
      status: 429,
      headers: {
        "content-type": "application/json",
        "Retry-After": String(retry),
        "X-RateLimit-Limit-account": String(decision.limit),
        "X-RateLimit-Remaining-account": "0",
        "X-RateLimit-Reset-account": String(decision.resetEpoch),
      },
    },
  );
}

/**
 * Merge rate-limit headers into an existing response without reading its body.
 * Used by `replayOrExecute` to decorate every allowed response.
 */
export function mergeRateLimitHeaders(
  response: Response,
  headers: Record<string, string>,
): Response {
  if (Object.keys(headers).length === 0) return response;
  const merged = new Headers(response.headers);
  for (const [name, value] of Object.entries(headers)) {
    merged.set(name, value);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: merged,
  });
}

// --- Internals ---

async function consumeToken(
  kv: KVNamespace,
  key: string,
  limits: BucketLimits,
  scope: BucketScope,
): Promise<BucketDecision> {
  const now = Date.now() / 1000;
  const refillRate = limits.limit / limits.windowSec;

  const raw = await kv.get(key, "text");
  let state: BucketState;
  if (raw) {
    const parsed = parseState(raw);
    state = parsed ?? { t: limits.limit, r: now };
  } else {
    state = { t: limits.limit, r: now };
  }

  // Refill since last touch, capped at limit.
  const elapsed = Math.max(0, now - state.r);
  const refilled = Math.min(limits.limit, state.t + elapsed * refillRate);

  if (refilled >= 1) {
    const newState: BucketState = { t: refilled - 1, r: now };
    await kv.put(key, JSON.stringify(newState), {
      expirationTtl: KV_TTL_SECONDS,
    });
    const remaining = Math.floor(newState.t);
    const tokensToFull = limits.limit - newState.t;
    const resetEpoch = Math.ceil(now + tokensToFull / refillRate);
    return {
      scope,
      limit: limits.limit,
      remaining,
      resetEpoch,
      retryAfterSec: 0,
      allowed: true,
    };
  }

  // Deny. Persist refilled state (refilledAt update only) so subsequent
  // requests see the same wall-clock origin.
  const denyState: BucketState = { t: refilled, r: now };
  try {
    await kv.put(key, JSON.stringify(denyState), {
      expirationTtl: KV_TTL_SECONDS,
    });
  } catch {
    // Non-fatal: the deny is still correct, we just won't update the touch.
  }
  const needed = 1 - refilled;
  const waitSec = needed / refillRate;
  const retryAfterSec = Math.max(1, Math.ceil(waitSec));
  const tokensToFull = limits.limit - refilled;
  const resetEpoch = Math.ceil(now + tokensToFull / refillRate);
  return {
    scope,
    limit: limits.limit,
    remaining: 0,
    resetEpoch,
    retryAfterSec,
    allowed: false,
  };
}

/** Synthetic full-bucket decision (failure-open: admit, no real counter). */
function fullBucketDecision(
  scope: BucketScope,
  limits: BucketLimits,
): BucketDecision {
  const now = Math.ceil(Date.now() / 1000);
  return {
    scope,
    limit: limits.limit,
    remaining: limits.limit,
    resetEpoch: now + limits.windowSec,
    retryAfterSec: 0,
    allowed: true,
  };
}

/**
 * Synchronous, in-isolate token bucket for safe-method (read) rate limiting
 * (PERF5 Stage A). Same refill math as `consumeToken`, but state lives in a
 * module-scoped Map instead of KV — no network I/O on the read hot path.
 *
 * Approximate by design: state is per-isolate, so the effective global limit
 * scales with the number of live isolates. Acceptable for reads (generous caps;
 * not the abuse vector writes are). Mutating methods keep the precise durable
 * KV limiter.
 */
function consumeTokenInMemory(
  key: string,
  limits: BucketLimits,
  scope: BucketScope,
): BucketDecision {
  const now = Date.now() / 1000;
  const existing = memBuckets.get(key);

  // Bound memory: when the map is full and this is a new key, drop all state.
  // A reset just refills everyone to capacity — harmless for an approximate
  // read limiter, and isolates are recycled frequently anyway.
  if (!existing && memBuckets.size >= MEM_BUCKET_CAP) {
    memBuckets.clear();
  }

  const step = tokenBucketStep(existing ?? null, limits.limit, limits.windowSec, now);
  memBuckets.set(key, step.next);
  return {
    scope,
    limit: limits.limit,
    remaining: step.remaining,
    resetEpoch: step.resetEpoch,
    retryAfterSec: step.retryAfterSec,
    allowed: step.allowed,
  };
}

/**
 * Consume one token from the per-(scope,key) Durable Object (PERF5 Stage B).
 * The bucket key maps to a single DO instance via `idFromName`; its
 * single-threaded execution makes the consume atomic. Throws on a non-OK DO
 * response so the caller can fail open.
 */
async function consumeViaDurableObject(
  ns: DurableObjectNamespace,
  key: string,
  limits: BucketLimits,
  scope: BucketScope,
): Promise<BucketDecision> {
  const stub = ns.get(ns.idFromName(key));
  const res = await stub.fetch("https://rate-limiter.internal/consume", {
    method: "POST",
    body: JSON.stringify({
      limit: limits.limit,
      windowSec: limits.windowSec,
      // The object echoes a label it knows; the scope is ours to keep.
      scope: scope === "org" ? "org" : "identity",
    }),
  });
  if (!res.ok) {
    throw new Error(`rate-limiter DO responded ${res.status}`);
  }
  const d = (await res.json()) as {
    limit: number;
    remaining: number;
    resetEpoch: number;
    retryAfterSec: number;
    allowed: boolean;
  };
  return {
    scope,
    limit: d.limit,
    remaining: d.remaining,
    resetEpoch: d.resetEpoch,
    retryAfterSec: d.retryAfterSec,
    allowed: d.allowed,
  };
}

/** Test-only: clear the in-isolate read buckets between cases. */
export function __resetRateLimitMemoryForTest(): void {
  memBuckets.clear();
}

function parseState(raw: string): BucketState | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed === "object" &&
      typeof (parsed as { t?: unknown }).t === "number" &&
      typeof (parsed as { r?: unknown }).r === "number"
    ) {
      return { t: (parsed as BucketState).t, r: (parsed as BucketState).r };
    }
  } catch {
    // fall through
  }
  return null;
}

function buildHeaders(decisions: BucketDecision[]): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const d of decisions) {
    headers[`X-RateLimit-Limit-${d.scope}`] = String(d.limit);
    headers[`X-RateLimit-Remaining-${d.scope}`] = String(d.remaining);
    headers[`X-RateLimit-Reset-${d.scope}`] = String(d.resetEpoch);
  }
  return headers;
}

function extractOrgId(pathname: string): string | null {
  const m = ORG_PATH_RE.exec(pathname);
  if (!m || !m[1]) return null;
  return m[1];
}

function bearerOf(request: Request): string | null {
  const auth = request.headers.get("authorization");
  if (!auth || !auth.startsWith("Bearer ")) return null;
  const token = auth.slice("Bearer ".length).trim();
  return token.length > 0 ? token : null;
}

/**
 * What a client address is counted as: an IPv4 address whole, an IPv6 address
 * by its /64 (one subscriber usually holds a whole /64, so counting each of
 * its 2^64 addresses apart would be no limit). `unknown` when Cloudflare sent
 * no address (it always does in production), which is then one shared bucket.
 */
export function clientAddressKey(request: Request): string {
  const raw = (request.headers.get("CF-Connecting-IP") ?? "").trim().toLowerCase();
  if (!raw) return "unknown";
  if (!raw.includes(":")) return raw;

  // IPv4-mapped (::ffff:192.0.2.1): the IPv4 address.
  const mapped = /^(?:0{0,4}:){0,5}:?ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(raw);
  if (mapped) return mapped[1]!;

  const zoneless = raw.split("%")[0]!;
  const halves = zoneless.split("::");
  if (halves.length > 2) return "unknown";
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const groups =
    halves.length === 2
      ? [...head, ...Array<string>(Math.max(0, 8 - head.length - tail.length)).fill("0"), ...tail]
      : head;
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return "unknown";
  return `${groups
    .slice(0, 4)
    .map((g) => g.replace(/^0+(?=.)/, ""))
    .join(":")}::/64`;
}

/**
 * The gate in front of identity for a bearer the edge has not seen resolve:
 * one token from the client address's `unresolved` bucket. `null` means carry
 * on; otherwise the complete 429. Durable; fails open like the rest.
 */
export async function enforceUnresolvedBearerLimit(
  request: Request,
  env: Env,
  requestId: string,
): Promise<Response | null> {
  const key = `${KV_PREFIX}:unresolved:${clientAddressKey(request)}`;
  let decision: BucketDecision;
  try {
    if (env.RATE_LIMITER_DO) {
      decision = await consumeViaDurableObject(env.RATE_LIMITER_DO, key, UNRESOLVED_BEARER_LIMITS, "ip");
    } else if (env.IDEMPOTENCY_KV) {
      decision = await consumeToken(env.IDEMPOTENCY_KV, key, UNRESOLVED_BEARER_LIMITS, "ip");
    } else {
      return null;
    }
  } catch (err) {
    logLimiterFailure(env.RATE_LIMITER_DO ? "durable_object" : "kv", err, requestId);
    return null;
  }
  if (decision.allowed) return null;
  return deniedResponse(decision, requestId, buildHeaders([decision]));
}

function deniedResponse(denied: BucketDecision, requestId: string, headers: Record<string, string>): Response {
  const retry = Math.max(1, denied.retryAfterSec);
  return new Response(
    JSON.stringify({
      error: {
        code: "rate_limited",
        message: `Rate limit exceeded for ${denied.scope} scope. Retry after ${retry} seconds.`,
        details: { scope: denied.scope, retryAfterSeconds: retry },
        requestId,
      },
    }),
    { status: 429, headers: { ...headers, "content-type": "application/json", "Retry-After": String(retry) } },
  );
}

async function sha256Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", data);
  const bytes = new Uint8Array(digest);
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i]!.toString(16).padStart(2, "0");
  }
  return hex;
}

function logLimiterFailure(
  backend: "kv" | "durable_object",
  err: unknown,
  requestId: string,
): void {
  const message = err instanceof Error ? err.message : String(err);
  console.warn(
    JSON.stringify({
      level: "warn",
      msg: "rate_limit.backend_failure",
      backend,
      requestId,
      error: message,
    }),
  );
}

// Test-only export: allows unit tests to introspect the configured limits
// without needing to mirror the table.
export const __rateLimitConfigForTest: Record<RouteFamily, FamilyConfig> = LIMITS;
