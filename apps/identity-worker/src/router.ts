import { handleDeleteAccount } from "./handlers/delete-account.js";
import type { Env } from "./env.js";
import { handleHealth } from "./handlers/health.js";
import { handleLoginStart } from "./handlers/login-start.js";
import { handleLoginComplete } from "./handlers/login-complete.js";
import { handleSession } from "./handlers/session.js";
import { handleResolveBearer } from "./handlers/resolve-bearer.js";
import { handleLogout } from "./handlers/logout.js";
import { handleSecurityEvents } from "./handlers/security-events.js";
import { handleProfile } from "./handlers/profile.js";
import { handleOAuthProviders } from "./handlers/oauth-providers.js";
import { handleOAuthStart } from "./handlers/oauth-start.js";
import { handleOAuthCallback } from "./handlers/oauth-callback.js";
import { handleCreateApiKey, handleListApiKeys, handleRevokeApiKey } from "./handlers/api-key-admin.js";
import { handleInternalUsersBatch } from "./handlers/internal-users-batch.js";
import { handleProfilePhoto } from "./handlers/profile-photo.js";
import { handleMemberPhoto } from "./handlers/member-photo.js";
import { INTERNAL_USERS_BATCH_PATH } from "@saas/contracts/people";
import { errorResponse, notFound, methodNotAllowed, arrivedOnPublicHostname } from "./http.js";
import { handlePhone, handleSignInMethods, signInMethods } from "./handlers/phone.js";

/** Which retired method a path signs in with, or null (up-phone PH-5). */
export function retiredSignIn(pathname: string, methods: readonly string[]): "email" | "oauth" | null {
  if (!methods.includes("email") && (pathname === "/v1/auth/login/start" || pathname === "/v1/auth/login/complete")) {
    return "email";
  }
  if (!methods.includes("oauth") && /^\/v1\/auth\/oauth\/[^/]+\/(start|callback)$/.test(pathname)) return "oauth";
  return null;
}

const PHONE_ROUTES: Record<string, "start" | "verify" | "add_start" | "add_verify"> = {
  "/v1/auth/phone/start": "start",
  "/v1/auth/phone/verify": "verify",
  "/v1/auth/phone/add/start": "add_start",
  "/v1/auth/phone/add/verify": "add_verify",
};

const ORG_API_KEYS_RE = /^\/v1\/organizations\/[^/]+\/api-keys$/;
const ORG_API_KEY_ID_RE = /^\/v1\/organizations\/[^/]+\/api-keys\/[^/]+$/;
const OAUTH_START_RE = /^\/v1\/auth\/oauth\/[^/]+\/start$/;
const OAUTH_CALLBACK_RE = /^\/v1\/auth\/oauth\/[^/]+\/callback$/;
// Profile photos (up-messenger UP7): a member's, read through a workspace.
const MEMBER_PHOTO_RE = /^\/v1\/organizations\/([^/]+)\/members\/([^/]+)\/photo$/;
import { generateRequestId } from "./ids.js";

const REQUEST_ID_RE = /^[\w-]{1,128}$/;

function resolveRequestId(request: Request): string {
  const header = request.headers.get("x-request-id");
  if (header && REQUEST_ID_RE.test(header)) return header;
  return generateRequestId();
}

export async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const requestId = resolveRequestId(request);

  try {
    // Reached over service bindings only. A request that arrives on a public
    // hostname is not from the fleet, whatever its headers say (./http.ts).
    if (arrivedOnPublicHostname(url)) {
      return notFound(requestId, url.pathname);
    }

    if (url.pathname === "/health" && request.method === "GET") {
      return handleHealth(env, requestId);
    }

    // Internal batch lookup for the workspace directory (membership-worker).
    // Not on api-edge's list of forwarded paths: service binding only.
    if (url.pathname === INTERNAL_USERS_BATCH_PATH) {
      if (request.method !== "POST") return methodNotAllowed(requestId);
      return handleInternalUsersBatch(request, env, requestId);
    }

    // Sign in with a mobile number (up-phone PH-2).
    if (url.pathname === "/v1/auth/methods") {
      if (request.method !== "GET") return methodNotAllowed(requestId);
      return handleSignInMethods(env, requestId);
    }
    // Phone only (up-phone PH-5): with SIGNIN_METHODS leaving out email or
    // oauth, their sign-in routes refuse new sign-ins. Sessions they made
    // before keep working; nothing else changes.
    const retired = retiredSignIn(url.pathname, signInMethods(env));
    if (retired) {
      return errorResponse(
        "sign_in_method_retired",
        "Up signs in with your mobile number now.",
        410,
        requestId,
        { method: retired },
      );
    }
    const phoneAction = PHONE_ROUTES[url.pathname];
    if (phoneAction) {
      if (request.method !== "POST") return methodNotAllowed(requestId);
      return handlePhone(request, env, requestId, phoneAction);
    }

    if (url.pathname === "/v1/auth/login/start") {
      if (request.method !== "POST") return methodNotAllowed(requestId);
      return handleLoginStart(request, env, requestId);
    }

    if (url.pathname === "/v1/auth/login/complete") {
      if (request.method !== "POST") return methodNotAllowed(requestId);
      return handleLoginComplete(request, env, requestId);
    }

    if (url.pathname === "/v1/auth/session") {
      if (request.method !== "GET") return methodNotAllowed(requestId);
      return handleSession(request, env, requestId);
    }

    if (url.pathname === "/v1/auth/resolve") {
      if (request.method !== "GET") return methodNotAllowed(requestId);
      return handleResolveBearer(request, env, requestId);
    }

    if (url.pathname === "/v1/auth/logout") {
      if (request.method !== "POST") return methodNotAllowed(requestId);
      return handleLogout(request, env, requestId);
    }

    if (url.pathname === "/v1/auth/security-events") {
      if (request.method !== "GET") return methodNotAllowed(requestId);
      return handleSecurityEvents(request, env, requestId);
    }

    if (url.pathname === "/v1/auth/account") {
      if (request.method !== "DELETE") return methodNotAllowed(requestId);
      return handleDeleteAccount(request, env, requestId);
    }

    if (url.pathname === "/v1/auth/profile") {
      if (request.method !== "GET" && request.method !== "PATCH") return methodNotAllowed(requestId);
      return handleProfile(request, env, requestId);
    }

    if (url.pathname === "/v1/auth/profile/photo") {
      if (request.method !== "GET" && request.method !== "PUT" && request.method !== "DELETE") {
        return methodNotAllowed(requestId);
      }
      return handleProfilePhoto(request, env, requestId);
    }

    const memberPhoto = url.pathname.match(MEMBER_PHOTO_RE);
    if (memberPhoto) {
      if (request.method !== "GET") return methodNotAllowed(requestId);
      return handleMemberPhoto(request, env, requestId, memberPhoto[1]!, memberPhoto[2]!);
    }

    // OAuth sign-in (pre-organization, identity-owned). Browser-redirect flow.
    if (url.pathname === "/v1/auth/oauth/providers") {
      if (request.method !== "GET") return methodNotAllowed(requestId);
      return handleOAuthProviders(env, requestId);
    }

    if (OAUTH_START_RE.test(url.pathname)) {
      if (request.method !== "GET") return methodNotAllowed(requestId);
      return handleOAuthStart(request, env, requestId);
    }

    if (OAUTH_CALLBACK_RE.test(url.pathname)) {
      if (request.method !== "GET") return methodNotAllowed(requestId);
      return handleOAuthCallback(request, env, requestId);
    }

    // API-key admin routes (forwarded from api-edge)
    if (ORG_API_KEYS_RE.test(url.pathname)) {
      if (request.method === "POST") return handleCreateApiKey(request, env, requestId);
      if (request.method === "GET") return handleListApiKeys(request, env, requestId);
      return methodNotAllowed(requestId);
    }

    if (ORG_API_KEY_ID_RE.test(url.pathname)) {
      if (request.method === "DELETE") return handleRevokeApiKey(request, env, requestId);
      return methodNotAllowed(requestId);
    }

    return notFound(requestId, url.pathname);
  } catch {
    return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
  }
}
