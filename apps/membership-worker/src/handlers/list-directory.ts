import type { Env } from "../env.js";
import type { ActorContext } from "../router.js";
import type { MembershipRepository } from "@saas/db/membership";
import {
  DIRECTORY_PAGE_MAX,
  directoryDisplayName,
  highestOrganizationRole,
  type DirectoryMember,
  type ListDirectoryResponse,
} from "@saas/contracts/people";
import { createSqlExecutor } from "@saas/db/d1";
import { createMembershipRepository } from "@saas/db/membership";
import { authorizeViaPolicy } from "../policy-client.js";
import { fetchUsersByIds, type UsersByIdResult } from "../identity-client.js";
import { successResponse, errorResponse, validationError } from "../http.js";
import { parseOrgPublicId } from "../ids.js";

/**
 * GET /v1/organizations/{org}/directory — who is in this workspace, by name
 * (up-messenger UP-6).
 *
 * Readable by EVERY active member, whatever their role: a messenger is no use
 * to someone who cannot see who they may write to. (`GET …/members` stays the
 * owner's and admin's view, by subject id, and is untouched.)
 *
 * A caller who is not an active member of the workspace gets the same 404 a
 * workspace that does not exist gets, so the route says nothing about which
 * workspace ids are real.
 *
 * Cost, whatever the size of the workspace: one statement for the members and
 * their roles, one for the caller's roles (the policy decision's input), and
 * ONE call to identity-worker for every name and email at once.
 *
 * Sorted by display name. The sort key lives in another context (identity), so
 * a page cannot be cut by a database cursor: the whole directory is read and
 * sorted, then sliced. That is cheap because a workspace is capped at a
 * hundred people (`limit.members`), which is also the page size, so in
 * practice there is one page and `meta.cursor` is null. A larger workspace
 * (an explicit override) still pages correctly.
 */

export interface ListDirectoryDeps {
  repo: Pick<MembershipRepository, "listRoleAssignments" | "listDirectory">;
  fetchUsers?: (userIds: string[]) => Promise<UsersByIdResult>;
}

const CURSOR_VERSION = 1;

function encodeOffsetCursor(offset: number): string {
  return btoa(JSON.stringify({ v: CURSOR_VERSION, o: offset }));
}

function decodeOffsetCursor(raw: string): number | null {
  try {
    const parsed = JSON.parse(atob(raw)) as { v?: unknown; o?: unknown };
    if (parsed.v !== CURSOR_VERSION || typeof parsed.o !== "number") return null;
    if (!Number.isInteger(parsed.o) || parsed.o < 0) return null;
    return parsed.o;
  } catch {
    return null;
  }
}

/** By display name, case-insensitively; email then id settle equal names. */
function byDisplayName(a: DirectoryMember, b: DirectoryMember): number {
  return (
    a.displayName.localeCompare(b.displayName, "en", { sensitivity: "base" }) ||
    a.email.localeCompare(b.email, "en", { sensitivity: "base" }) ||
    (a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0)
  );
}

export async function handleListDirectory(
  env: Env,
  requestId: string,
  actor: ActorContext,
  orgIdParam: string,
  url: URL,
  deps?: ListDirectoryDeps,
): Promise<Response> {
  const orgUuid = parseOrgPublicId(orgIdParam);
  if (!orgUuid) {
    return errorResponse("not_found", "Organization not found", 404, requestId);
  }

  // The directory is people, read by people. An API key is not a member, and
  // the answer carries every member's email.
  if (actor.subjectType !== "user") {
    return errorResponse("forbidden", "API keys cannot read the directory", 403, requestId);
  }

  let limit = DIRECTORY_PAGE_MAX;
  const limitParam = url.searchParams.get("limit");
  if (limitParam !== null) {
    const parsed = Number(limitParam);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > DIRECTORY_PAGE_MAX) {
      return validationError(requestId, { limit: [`Must be an integer between 1 and ${DIRECTORY_PAGE_MAX}`] });
    }
    limit = parsed;
  }
  let offset = 0;
  const cursorParam = url.searchParams.get("cursor");
  if (cursorParam !== null) {
    const decoded = decodeOffsetCursor(cursorParam);
    if (decoded === null) {
      return validationError(requestId, { cursor: ["Invalid cursor"] });
    }
    offset = decoded;
  }

  if (!deps && !env.PLATFORM_DB) {
    return errorResponse("internal_error", "Database not configured", 503, requestId);
  }
  if (!env.POLICY_WORKER) {
    return errorResponse("internal_error", "Service unavailable", 503, requestId);
  }

  const policyWorker = env.POLICY_WORKER;
  const executor = deps ? null : createSqlExecutor(env.PLATFORM_DB!);
  try {
    const repo = deps ? deps.repo : createMembershipRepository(executor!);

    // Independent reads, run together; the directory is thrown away on deny.
    const [rolesResult, directoryResult] = await Promise.all([
      repo.listRoleAssignments(orgUuid, actor.subjectId),
      repo.listDirectory(orgUuid),
    ]);
    if (!rolesResult.ok) {
      return errorResponse("not_found", "Organization not found", 404, requestId);
    }

    const authResult = await authorizeViaPolicy(policyWorker, {
      actor,
      action: "organization.directory.read",
      resource: { kind: "organization", id: orgUuid, orgId: orgUuid },
      orgId: orgUuid,
      roleAssignments: rolesResult.value,
      requestId,
    });
    if (!authResult.allow) {
      return errorResponse("not_found", "Organization not found", 404, requestId);
    }

    if (!directoryResult.ok) {
      return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
    }
    const entries = directoryResult.value;

    // A role is not enough: the caller must be one of the active members the
    // directory lists. (Removal revokes roles, so this only ever disagrees
    // with the policy decision if that invariant is broken; then, deny.)
    if (!entries.some((entry) => entry.subjectId === actor.subjectId)) {
      return errorResponse("not_found", "Organization not found", 404, requestId);
    }

    // Every name and email in one call.
    // The workspace goes along: each photo's URL is per workspace (UP7).
    const fetchUsers =
      deps?.fetchUsers ?? ((ids: string[]) => fetchUsersByIds(env.IDENTITY_WORKER, ids, requestId, orgIdParam));
    const usersResult = await fetchUsers(entries.map((entry) => entry.subjectId));
    if (!usersResult.ok) {
      return errorResponse("internal_error", "Directory unavailable", 503, requestId);
    }

    const members: DirectoryMember[] = [];
    for (const entry of entries) {
      const user = usersResult.users.get(entry.subjectId);
      // A member row with no account behind it cannot sign in and has no name
      // to show. It is left out rather than listed as a blank.
      if (!user) continue;
      members.push({
        userId: entry.subjectId,
        displayName: directoryDisplayName(user.displayName, user.email),
        email: user.email,
        role: highestOrganizationRole(entry.roles) ?? "none",
        joinedAt: entry.joinedAt.toISOString(),
        about: user.about,
        photo: user.photo,
      });
    }
    members.sort(byDisplayName);

    const page = members.slice(offset, offset + limit);
    const nextCursor = offset + limit < members.length ? encodeOffsetCursor(offset + limit) : null;
    return successResponse<ListDirectoryResponse>({ members: page }, requestId, 200, nextCursor);
  } catch {
    return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
  } finally {
    if (executor) await executor.dispose();
  }
}
