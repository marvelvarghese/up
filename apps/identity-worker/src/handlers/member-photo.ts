import type { Env } from "../env.js";
import type { ProfilePhotoRepository } from "@saas/db/identity";
import { createSqlExecutor } from "@saas/db/d1";
import { createProfilePhotoRepository } from "@saas/db/identity";
import type { PolicyResource } from "@saas/contracts/policy";
import { errorResponse } from "../http.js";
import { parseOrgPublicId, parseUserPublicId } from "../ids.js";
import { fetchActiveMembers } from "../active-members-client.js";
import { authorizeViaPolicy } from "../policy-client.js";
import { photoResponse } from "../profile-photo.js";

/**
 * GET /v1/organizations/{org}/members/{user}/photo?v=<version>
 * — a member's profile photo, as another member of that workspace sees it
 * (up-messenger UP7).
 *
 * THE RULE: the photo is served to someone who shares a workspace with its
 * owner, and to nobody else. Everyone else (a stranger, a member of another
 * workspace, someone who has left, someone asking about a person who has left)
 * gets the same 404 a missing photo gets.
 *
 * WHY THE WORKSPACE IS IN THE PATH. "Do these two people share ANY
 * workspace?" would mean intersecting every membership of both, across
 * contexts. With the workspace named, the question is "are both of them
 * active members of THIS one?": ONE call to membership-worker
 * (`POST /v1/internal/membership/active-members`, one indexed statement for
 * both people), then the policy decision on the caller's facts, then one
 * primary-key read of the photo. The directory hands out exactly these URLs,
 * one per workspace, so a client never has to guess which workspace to use.
 * The cost is that a browser caches the same picture once per workspace it
 * sees it in; a picture is at most 64 KiB.
 *
 * The caller is the actor the edge resolved from the session
 * (`x-actor-subject-id`). This Worker has no public address, and refuses a
 * request that arrives on one (router), so the header is the edge's word.
 *
 * Policy action: `organization.directory.read`, the directory's own, which
 * every organization role holds: a photo is part of the directory.
 */

export interface MemberPhotoDeps {
  photos?: Pick<ProfilePhotoRepository, "getPhoto">;
}

const PHOTO_ACTION = "organization.directory.read";

export async function handleMemberPhoto(
  request: Request,
  env: Env,
  requestId: string,
  orgParam: string,
  userParam: string,
  deps?: MemberPhotoDeps,
): Promise<Response> {
  const subjectId = request.headers.get("x-actor-subject-id");
  const subjectType = request.headers.get("x-actor-subject-type");
  if (!subjectId || !subjectType) {
    return errorResponse("unauthenticated", "Authentication required", 401, requestId);
  }
  if (subjectType !== "user") {
    return errorResponse("forbidden", "API keys cannot read profile photos", 403, requestId);
  }

  const notFound = (): Response => errorResponse("not_found", "Not found", 404, requestId);
  const orgUuid = parseOrgPublicId(orgParam);
  const ownerUuid = parseUserPublicId(userParam);
  if (!orgUuid || !ownerUuid) return notFound();
  if (!env.POLICY_WORKER || (!deps?.photos && !env.PLATFORM_DB)) {
    return errorResponse("internal_error", "Service unavailable", 503, requestId);
  }

  // Both people, in one question.
  const active = await fetchActiveMembers(env.MEMBERSHIP_WORKER, orgUuid, [subjectId, userParam], requestId);
  if (!active.ok) return errorResponse("internal_error", "Service unavailable", 503, requestId);
  const callerFacts = active.members.get(subjectId);
  if (!callerFacts || !active.members.has(userParam)) return notFound();

  const resource: PolicyResource = { kind: "organization", id: orgUuid, orgId: orgUuid };
  const decision = await authorizeViaPolicy(
    env.POLICY_WORKER,
    subjectId,
    subjectType,
    PHOTO_ACTION,
    resource,
    callerFacts,
    requestId,
  );
  if (!decision.allow) return notFound();

  const executor = deps?.photos ? null : createSqlExecutor(env.PLATFORM_DB!);
  try {
    const photos = deps?.photos ?? createProfilePhotoRepository(executor!);
    const photo = await photos.getPhoto(ownerUuid);
    if (!photo.ok) {
      return photo.error.kind === "not_found"
        ? notFound()
        : errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
    }
    return photoResponse(request, photo.value);
  } catch {
    return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
  } finally {
    if (executor) await executor.dispose();
  }
}
