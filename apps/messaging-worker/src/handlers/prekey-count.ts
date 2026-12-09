import type { PreKeyCountResponse } from "@saas/contracts/messaging";
import { createSqlExecutor } from "@saas/db/d1";
import { createMessagingRepository } from "@saas/db/messaging";
import type { Env } from "../env.js";
import type { ActorContext } from "../router.js";
import { authorizeMember } from "../authz.js";
import { successResponse } from "../http.js";
import { toPublicCounts } from "../mappers.js";
import { bindingsMissing, repositoryError, unavailable } from "./shared.js";

/**
 * GET /v1/organizations/{org}/devices/{dev}/prekeys/count
 *
 * How many unconsumed one-time keys of each kind the device has left. The
 * client uploads more when either falls below
 * `MESSAGING_LIMITS.lowOneTimePreKeyThreshold`.
 */
export async function handlePreKeyCount(
  env: Env,
  requestId: string,
  actor: ActorContext,
  orgId: string,
  deviceId: string,
): Promise<Response> {
  if (bindingsMissing(env)) return unavailable(requestId);

  const executor = createSqlExecutor(env.PLATFORM_DB!);
  try {
    const [authorized, result] = await Promise.all([
      authorizeMember(env, actor, orgId, requestId),
      createMessagingRepository(executor).countAvailablePreKeys(orgId, actor.subjectId, deviceId),
    ]);
    if (!authorized.ok) return authorized.response;
    if (!result.ok) return repositoryError(result.error, requestId);

    const body: PreKeyCountResponse = { prekeys: toPublicCounts(result.value) };
    return successResponse(body, requestId);
  } finally {
    await executor.dispose();
  }
}
