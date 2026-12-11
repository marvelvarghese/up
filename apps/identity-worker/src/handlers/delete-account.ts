import { createSqlExecutor } from "@saas/db/d1";
import { createIdentityAccountRepository, createIdentityRepository } from "@saas/db/identity";
import type { Env } from "../env.js";
import { createAuthService } from "../services/auth.js";
import { errorResponse, extractBearerToken, successResponse } from "../http.js";
import { parseSessionToken, parseUserPublicId } from "../ids.js";

/**
 * DELETE /v1/auth/account — the account itself (up-launch LN-4).
 *
 * Only a signed-in session may delete its own account, never an API key.
 * api-edge calls this LAST, after the messaging data and the memberships are
 * gone and after checking the person typed their email; called alone it
 * would leave those behind, so the edge is the only caller (the route is not
 * on the edge's identity pass-through list).
 */
export async function handleDeleteAccount(request: Request, env: Env, requestId: string): Promise<Response> {
  const token = extractBearerToken(request);
  if (!token) return errorResponse("unauthenticated", "Missing or invalid Authorization header", 401, requestId);
  if (!parseSessionToken(token)) return errorResponse("forbidden", "API keys cannot delete an account", 403, requestId);
  if (!env.PLATFORM_DB) return errorResponse("internal_error", "Database not configured", 503, requestId);

  const executor = createSqlExecutor(env.PLATFORM_DB);
  try {
    const auth = createAuthService({
      repo: createIdentityRepository(executor),
      now: () => new Date(),
      ctx: { requestId, ip: request.headers.get("cf-connecting-ip"), userAgent: request.headers.get("user-agent") },
    });
    const profile = await auth.getProfile(token);
    if ("error" in profile) return errorResponse(profile.error, profile.message, 401, requestId);
    const userId = parseUserPublicId(profile.user.id);
    if (!userId) return errorResponse("unauthenticated", "Authentication failed", 401, requestId);
    const deleted = await createIdentityAccountRepository(executor).deleteAccount(userId);
    return successResponse({ deleted }, requestId);
  } catch {
    return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
  } finally {
    await executor.dispose();
  }
}
