import type { PreKeyBundle, PreKeyBundlesResponse } from "@saas/contracts/messaging";
import { createSqlExecutor } from "@saas/db/d1";
import { createMessagingRepository } from "@saas/db/messaging";
import type { Env } from "../env.js";
import type { ActorContext } from "../router.js";
import { authorizeMember, isActiveMember } from "../authz.js";
import { errorResponse, successResponse } from "../http.js";
import { devicePublicId } from "../ids.js";
import { toPublicBundle } from "../mappers.js";
import { bindingsMissing, repositoryError, unavailable } from "./shared.js";

/**
 * GET /v1/organizations/{org}/members/{user}/prekey-bundles
 *
 * One bundle per active device of the member, plus the full device list a
 * sender must encrypt to. Each one-time key in the answer was consumed by the
 * statement that read it (packages/db/src/messaging/repository.ts), so no two
 * fetches ever receive the same one.
 *
 * A GET THAT WRITES. Nothing is read speculatively here: the keys are only
 * touched after both checks below have passed, because reading one spends it.
 *
 * `{user}` must be an active member of `{org}`. A member of another
 * workspace, a removed member and an id that names nobody all answer the same
 * 404, and so does a caller who is not a member themselves.
 */
export async function handlePreKeyBundles(
  env: Env,
  requestId: string,
  actor: ActorContext,
  orgId: string,
  userId: string,
): Promise<Response> {
  if (bindingsMissing(env)) return unavailable(requestId);

  const [authorized, targetIsMember] = await Promise.all([
    authorizeMember(env, actor, orgId, requestId),
    isActiveMember(env, userId, orgId, requestId),
  ]);
  if (!authorized.ok) return authorized.response;
  if (!targetIsMember) return errorResponse("not_found", "Not found", 404, requestId);

  const executor = createSqlExecutor(env.PLATFORM_DB!);
  try {
    const result = await createMessagingRepository(executor).consumePreKeyBundles(orgId, userId, new Date());
    if (!result.ok) return repositoryError(result.error, requestId);

    const bundles: PreKeyBundle[] = [];
    for (const bundle of result.value.bundles) {
      const mapped = toPublicBundle(bundle);
      if (mapped) bundles.push(mapped);
    }
    const body: PreKeyBundlesResponse = {
      userId,
      deviceIds: result.value.devices.map((d) => devicePublicId(d.id)),
      bundles,
    };
    return successResponse(body, requestId);
  } finally {
    await executor.dispose();
  }
}
