import type { Env } from "../env.js";
import type { MembershipRepository } from "@saas/db/membership";
import {
  INTERNAL_ACTIVE_MEMBERS_MAX,
  type ActiveMember,
  type ActiveMembersResponse,
} from "@saas/contracts/people";
import { createSqlExecutor } from "@saas/db/d1";
import { createMembershipRepository } from "@saas/db/membership";
import { asUuid } from "@saas/db/ids";
import { mapRoleAssignmentsToFacts } from "../membership-facts.js";
import { errorResponse, successResponse, validationError } from "../http.js";

/**
 * POST /v1/internal/membership/active-members — which of these subjects are
 * active members of this workspace, with their role facts, in ONE call and
 * ONE statement (up-messenger UP-9).
 *
 * Before it, a caller that needed the answer for several people asked
 * `authorization-context` once per person: messaging-worker's send made one
 * call per other conversation member (up to 99 for the largest group), and
 * the profile photo route would have made two. Now each makes one.
 *
 * INTERNAL, like `authorization-context` beside it: api-edge forwards nothing
 * under /v1/internal/, this Worker has no public hostname and refuses a
 * request that arrives on one (router). The answer is membership facts about
 * people the caller names, the same facts `authorization-context` gives.
 *
 * "Active" is an active member row AND a live organization-scoped role.
 * Subjects that are not active members are simply absent from the answer.
 */

export interface ActiveMembersDeps {
  repo?: Pick<MembershipRepository, "listActiveMembersAmong">;
}

export async function handleActiveMembers(
  request: Request,
  env: Env,
  requestId: string,
  deps?: ActiveMembersDeps,
): Promise<Response> {
  if (!deps?.repo && !env.PLATFORM_DB) {
    return errorResponse("internal_error", "Service unavailable", 503, requestId);
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return validationError(requestId, { body: ["Invalid JSON"] });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return validationError(requestId, { body: ["Request body must be an object"] });
  }
  const { orgId, subjectIds } = body as { orgId?: unknown; subjectIds?: unknown };
  if (typeof orgId !== "string" || orgId.length === 0) {
    return validationError(requestId, { orgId: ["Required"] });
  }
  if (!Array.isArray(subjectIds) || subjectIds.some((id) => typeof id !== "string" || id.length === 0)) {
    return validationError(requestId, { subjectIds: ["Must be an array of subject ids"] });
  }
  if (subjectIds.length > INTERNAL_ACTIVE_MEMBERS_MAX) {
    return validationError(requestId, { subjectIds: [`At most ${INTERNAL_ACTIVE_MEMBERS_MAX} ids per call`] });
  }
  if (subjectIds.length === 0) {
    return successResponse<ActiveMembersResponse>({ members: [] }, requestId);
  }

  const executor = deps?.repo ? null : createSqlExecutor(env.PLATFORM_DB!);
  try {
    const repo = deps?.repo ?? createMembershipRepository(executor!);
    if (!repo.listActiveMembersAmong) {
      return errorResponse("internal_error", "Service unavailable", 503, requestId);
    }
    const result = await repo.listActiveMembersAmong(asUuid(orgId), subjectIds as string[]);
    if (!result.ok) {
      return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
    }
    const members: ActiveMember[] = [];
    for (const [subjectId, roles] of result.value) {
      members.push({ subjectId, memberships: mapRoleAssignmentsToFacts(orgId, roles) });
    }
    return successResponse<ActiveMembersResponse>({ members }, requestId);
  } catch {
    return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
  } finally {
    if (executor) await executor.dispose();
  }
}
