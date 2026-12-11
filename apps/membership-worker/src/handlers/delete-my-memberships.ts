import { createSqlExecutor } from "@saas/db/d1";
import { createMembershipAccountRepository } from "@saas/db/membership";
import type { Env } from "../env.js";
import type { ActorContext } from "../router.js";
import { errorResponse, successResponse } from "../http.js";
import { orgPublicId } from "../ids.js";

/**
 * DELETE /v1/me/memberships[?dry_run=1] — account deletion, membership side
 * (up-launch LN-4; packages/db/src/membership/account.ts has the rules).
 *
 * With `dry_run=1` nothing changes: the answer says whether the account can
 * go. Either way, while the caller is the last owner of a workspace that
 * still has other members, the answer is 422 `last_owner` naming those
 * workspaces, and nothing is deleted. api-edge asks with `dry_run=1` before
 * it deletes anything anywhere, and again without it after the messaging
 * data is gone.
 */
export async function handleDeleteMyMemberships(
  env: Env,
  requestId: string,
  actor: ActorContext & { email: string },
  dryRun: boolean,
): Promise<Response> {
  if (actor.subjectType !== "user") return errorResponse("forbidden", "Only a person can delete their account", 403, requestId);
  if (!env.PLATFORM_DB) return errorResponse("internal_error", "Database not configured", 503, requestId);

  const executor = createSqlExecutor(env.PLATFORM_DB);
  try {
    const repository = createMembershipAccountRepository(executor);
    const blockers = await repository.blockers(actor.subjectId);
    if (blockers.length > 0) {
      return errorResponse(
        "precondition_failed",
        "You are the last owner of a workspace that still has members. Make someone else an owner there first.",
        422,
        requestId,
        { reason: "last_owner", workspaces: blockers.map((w) => ({ id: orgPublicId(w.id), slug: w.slug, name: w.name })) },
      );
    }
    if (dryRun) return successResponse({ canDelete: true }, requestId);
    const deleted = await repository.purge(actor.subjectId, actor.email.trim().toLowerCase(), new Date());
    return successResponse({ deleted }, requestId);
  } catch {
    return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
  } finally {
    await executor.dispose();
  }
}
