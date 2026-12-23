import type { Env } from "./env";
import { errorResponse } from "./http";
import { replayOrExecute } from "./idempotency";
import { cacheApiStore, bearerToken } from "./actor-cache";
import { AUTH_TARGET_LIMITS, type RateLimitTarget } from "./rate-limit";

const LOGOUT_PATH = "/v1/auth/logout";

const AUTH_ROUTES: Record<string, string> = {
  "/v1/auth/login/start": "POST",
  "/v1/auth/login/complete": "POST",
  "/v1/auth/session": "GET",
  "/v1/auth/resolve": "GET",
  "/v1/auth/logout": "POST",
  "/v1/auth/security-events": "GET",
  // Sign in with a mobile number (up-phone PH-2).
  "/v1/auth/methods": "GET",
  "/v1/auth/phone/start": "POST",
  "/v1/auth/phone/verify": "POST",
  "/v1/auth/phone/add/start": "POST",
  "/v1/auth/phone/add/verify": "POST",
};

const AUTH_MULTI_METHOD_ROUTES: Record<string, Set<string>> = {
  "/v1/auth/profile": new Set(["GET", "PATCH"]),
  // The signed-in person's own profile photo (up-messenger UP7): the raw
  // image as the body of a PUT, at most 64 KiB, checked by identity-worker.
  "/v1/auth/profile/photo": new Set(["GET", "PUT", "DELETE"]),
};

const PROFILE_PHOTO_PATH = "/v1/auth/profile/photo";

// The routes a person uses before they have a session (HD-5). Whatever
// `Authorization` header comes with them is not forwarded and not counted:
// they are limited by the client address and by what they aim at (the email,
// the number, the challenge), read from the body here.
const SIGN_IN_ROUTES: ReadonlySet<string> = new Set([
  "/v1/auth/login/start",
  "/v1/auth/login/complete",
  "/v1/auth/phone/start",
  "/v1/auth/phone/verify",
]);
const SESSIONLESS_GET_ROUTES: ReadonlySet<string> = new Set(["/v1/auth/methods"]);
/** A sign-in body is an address or a number and a code: far below this. */
const SIGN_IN_BODY_MAX_BYTES = 4096;

function signInTargets(pathname: string, body: string): RateLimitTarget[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== "object") return [];
  const fields = parsed as Record<string, unknown>;
  const text = (value: unknown): string | null =>
    typeof value === "string" && value.trim().length > 0 ? value.trim().slice(0, 320) : null;

  if (pathname === "/v1/auth/login/start") {
    const email = text(fields.email)?.toLowerCase();
    return email ? [{ name: "login_email", value: email, limits: AUTH_TARGET_LIMITS.login_email }] : [];
  }
  if (pathname === "/v1/auth/phone/start") {
    const digits = text(fields.phone)?.replace(/[^0-9]/g, "");
    return digits ? [{ name: "phone_number", value: digits, limits: AUTH_TARGET_LIMITS.phone_number }] : [];
  }
  const challenge = text(fields.challengeId);
  if (!challenge) return [];
  return pathname === "/v1/auth/login/complete"
    ? [{ name: "login_challenge", value: challenge, limits: AUTH_TARGET_LIMITS.login_challenge }]
    : [{ name: "phone_challenge", value: challenge, limits: AUTH_TARGET_LIMITS.phone_challenge }];
}

// OAuth sign-in routes (all GET). `start` and `callback` are browser-redirect
// navigations; `providers` is a JSON read. The `:provider` segment is dynamic,
// so these are matched by pattern rather than the static route map.
const OAUTH_PROVIDERS_PATH = "/v1/auth/oauth/providers";
const OAUTH_START_RE = /^\/v1\/auth\/oauth\/[^/]+\/start$/;
const OAUTH_CALLBACK_RE = /^\/v1\/auth\/oauth\/[^/]+\/callback$/;

function isOAuthRoute(pathname: string): boolean {
  return (
    pathname === OAUTH_PROVIDERS_PATH ||
    OAUTH_START_RE.test(pathname) ||
    OAUTH_CALLBACK_RE.test(pathname)
  );
}

const FORWARDED_HEADERS = [
  "authorization",
  "content-type",
  "x-request-id",
  "traceparent",
  "idempotency-key",
  // Forwarded so the OAuth callback can read the state cookie set by `start`
  // (double-submit CSRF defense). Cookies are first-party to api-edge.
  "cookie",
  // A profile photo read may be conditional (UP7).
  "if-none-match",
  // The caller's address, set by Cloudflare at the edge: identity counts
  // texted codes per address (up-phone PH-2) and keeps only its hash.
  "cf-connecting-ip",
];

export function isAuthRoute(pathname: string): boolean {
  return pathname in AUTH_ROUTES || pathname in AUTH_MULTI_METHOD_ROUTES || isOAuthRoute(pathname);
}

export async function handleAuthRoute(
  request: Request,
  env: Env,
  requestId: string,
  pathname: string,
): Promise<Response> {
  const expectedMethod = AUTH_ROUTES[pathname];
  const allowedMethods = AUTH_MULTI_METHOD_ROUTES[pathname];
  const oauth = isOAuthRoute(pathname);

  if (!expectedMethod && !allowedMethods && !oauth) {
    return errorResponse("not_found", `Route not found: ${pathname}`, 404, requestId);
  }

  if (oauth) {
    if (request.method !== "GET") {
      return errorResponse("unsupported", "Method not allowed", 405, requestId);
    }
  } else if (expectedMethod && request.method !== expectedMethod) {
    return errorResponse("unsupported", "Method not allowed", 405, requestId);
  } else if (allowedMethods && !allowedMethods.has(request.method)) {
    return errorResponse("unsupported", "Method not allowed", 405, requestId);
  }

  const family = pathname === PROFILE_PHOTO_PATH ? "profile_photo" : "auth";

  // Before a session: no bearer is honoured, and the body is read here (it is
  // small by rule) so the limiter can see what the request aims at.
  const signIn = SIGN_IN_ROUTES.has(pathname);
  const sessionless = signIn || oauth || SESSIONLESS_GET_ROUTES.has(pathname);
  let signInBody: string | null = null;
  if (signIn) {
    const declared = Number(request.headers.get("content-length") ?? 0);
    if (declared > SIGN_IN_BODY_MAX_BYTES) {
      return errorResponse("bad_request", "Request body too large", 413, requestId);
    }
    signInBody = await request.text();
    if (signInBody.length > SIGN_IN_BODY_MAX_BYTES) {
      return errorResponse("bad_request", "Request body too large", 413, requestId);
    }
  }
  const gateOptions = {
    // Nothing these routes answer is stored for replay: a session token, a
    // challenge, a sign-out. (`/v1/auth/` is a credential route as a whole.)
    store: false,
    rateLimit: sessionless
      ? { anonymous: true, targets: signInBody !== null ? signInTargets(pathname, signInBody) : [] }
      : {},
  };

  return replayOrExecute(request, requestId, env, family, async () => {
    if (!env.IDENTITY_WORKER) {
      return errorResponse(
        "internal_error",
        "Authentication service unavailable",
        503,
        requestId,
      );
    }

    const headers = new Headers();
    headers.set("x-request-id", requestId);
    for (const name of FORWARDED_HEADERS) {
      if (name === "x-request-id") continue;
      if (name === "authorization" && sessionless) continue;
      const value = request.headers.get(name);
      if (value) headers.set(name, value);
    }

    const url = new URL(request.url);
    const target = new URL(pathname + url.search, "https://identity.internal");

    const init: RequestInit = {
      method: request.method,
      headers,
      // OAuth `start`/`callback` return 302s (to the provider, then back to the
      // console). Without manual mode the service-binding fetch would FOLLOW
      // them server-side instead of handing the redirect to the browser.
      // Other auth routes never redirect, so this is inert for them.
      redirect: "manual",
    };

    if (signInBody !== null) {
      init.body = signInBody;
    } else if (request.method === "POST" || request.method === "PATCH" || request.method === "PUT") {
      init.body = request.body;
    }

    try {
      const downstream = await env.IDENTITY_WORKER.fetch(target.toString(), init);
      // On a successful logout, evict the cached actor so the (now-revoked)
      // session can't be served from the edge cache for the rest of its TTL.
      if (pathname === LOGOUT_PATH && downstream.ok) {
        const token = bearerToken(request.headers.get("authorization"));
        if (token) await cacheApiStore().evict(token);
      }
      return new Response(downstream.body, {
        status: downstream.status,
        headers: downstream.headers,
      });
    } catch {
      return errorResponse(
        "internal_error",
        "Authentication service unavailable",
        503,
        requestId,
      );
    }
  }, gateOptions);
}
