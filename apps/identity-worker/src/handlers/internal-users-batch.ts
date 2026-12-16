import type { Env } from "../env.js";
import type { IdentityRepository } from "@saas/db/identity";
import {
  INTERNAL_USERS_BATCH_MAX,
  memberPhotoPath,
  type BatchUsersResponse,
} from "@saas/contracts/people";
import { createSqlExecutor } from "@saas/db/d1";
import { createIdentityRepository, createPhoneRepository, type PhoneRepository } from "@saas/db/identity";
import { successResponse, errorResponse, validationError } from "../http.js";
import { parseOrgPublicId, parseUserPublicId, userPublicId } from "../ids.js";

/**
 * POST /v1/internal/identity/users/batch — names and emails for a list of
 * user ids, in one call (up-messenger UP-6).
 *
 * The workspace directory lives in membership-worker, which knows WHO is in a
 * workspace but not what they are called: names and emails belong to this
 * context. Membership asks once for the whole list, so a directory of a
 * hundred people costs one call and one statement here, not a hundred.
 *
 * INTERNAL. There are three things between this route and the internet:
 *   1. api-edge forwards a fixed list of paths to this Worker and nothing
 *      under /v1/internal/ is on it;
 *   2. this Worker has no public hostname (workers_dev off in every deployed
 *      environment), and the router refuses a request that arrives on one;
 *   3. the caller must name itself with `x-internal-caller`, as the fleet's
 *      other internal routes require (billing-worker, notifications-worker).
 * The third is provenance, not authentication: the header is not a secret. It
 * is the first two that keep a stranger out.
 *
 * The route answers with emails, so it must stay that way: a new caller is a
 * new entry in ALLOWED_INTERNAL_CALLERS and a reason written next to it.
 */

const INTERNAL_CALLER_HEADER = "x-internal-caller";

/** Workers that hold a service binding to this one and may use this route. */
const ALLOWED_INTERNAL_CALLERS: ReadonlySet<string> = new Set([
  // The directory and "invited by" names (apps/membership-worker).
  "membership-worker",
  // A person's numbers, for bots open only to listed numbers (apps/bots-worker, up-bots BT-7).
  "bots-worker",
]);

export interface InternalUsersBatchDeps {
  repo?: Pick<IdentityRepository, "getUsersByIds">;
  phones?: Pick<PhoneRepository, "listPhonesForUser">;
}

/** With `includePhones`, at most this many ids: it is for "whose invitations are these", one person at a time. */
const PHONES_BATCH_MAX = 10;

export async function handleInternalUsersBatch(
  request: Request,
  env: Env,
  requestId: string,
  deps?: InternalUsersBatchDeps,
): Promise<Response> {
  const caller = request.headers.get(INTERNAL_CALLER_HEADER);
  if (!caller || !ALLOWED_INTERNAL_CALLERS.has(caller)) {
    return errorResponse("forbidden", "Internal service-binding required", 403, requestId);
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return errorResponse("bad_request", "Invalid JSON body", 400, requestId);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return validationError(requestId, { body: ["Must be a JSON object"] });
  }
  const { userIds, orgId, includePhones } = body as { userIds?: unknown; orgId?: unknown; includePhones?: unknown };
  if (!Array.isArray(userIds) || userIds.some((id) => typeof id !== "string")) {
    return validationError(requestId, { userIds: ["Must be an array of user ids"] });
  }
  // The workspace the answer is for: photo URLs are per workspace (UP7).
  if (orgId !== undefined && (typeof orgId !== "string" || !parseOrgPublicId(orgId))) {
    return validationError(requestId, { orgId: ["Must be an organization id"] });
  }
  const photoOrg = typeof orgId === "string" ? orgId : null;
  if (userIds.length > INTERNAL_USERS_BATCH_MAX) {
    return validationError(requestId, { userIds: [`At most ${INTERNAL_USERS_BATCH_MAX} ids per call`] });
  }
  const withPhones = includePhones === true;
  if (withPhones && userIds.length > PHONES_BATCH_MAX) {
    return validationError(requestId, { userIds: [`At most ${PHONES_BATCH_MAX} ids with includePhones`] });
  }

  // An id that is not a user id names nobody; it is dropped, as an unknown
  // user id is. Duplicates are asked for once.
  const uuids = new Set<string>();
  for (const id of userIds as string[]) {
    const uuid = parseUserPublicId(id);
    if (uuid) uuids.add(uuid);
  }
  if (uuids.size === 0) {
    return successResponse<BatchUsersResponse>({ users: [] }, requestId, 200);
  }

  if (!deps?.repo && !env.PLATFORM_DB) {
    return errorResponse("internal_error", "Database not configured", 503, requestId);
  }

  const executor = deps?.repo ? null : createSqlExecutor(env.PLATFORM_DB!);
  try {
    const repo = deps?.repo ?? createIdentityRepository(executor!);
    const result = await repo.getUsersByIds([...uuids]);
    if (!result.ok) {
      return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
    }
    // A person's numbers, only for the caller that asked (membership,
    // matching invitations addressed to a number). The directory never asks.
    const phones = new Map<string, string[]>();
    if (withPhones) {
      const phoneRepo = deps?.phones ?? createPhoneRepository(executor!);
      for (const user of result.value) {
        const listed = await phoneRepo.listPhonesForUser(user.id);
        if (!listed.ok) return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
        phones.set(user.id, listed.value);
      }
    }
    const users = result.value.map((user) => {
      const id = userPublicId(user.id);
      return {
        id,
        email: user.email,
        displayName: user.displayName,
        about: user.about,
        photo:
          photoOrg && user.photoVersion
            ? { url: memberPhotoPath(photoOrg, id, user.photoVersion), version: user.photoVersion }
            : null,
        ...(withPhones ? { phones: phones.get(user.id) ?? [] } : {}),
      };
    });
    return successResponse<BatchUsersResponse>({ users }, requestId, 200);
  } catch {
    return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
  } finally {
    if (executor) await executor.dispose();
  }
}
