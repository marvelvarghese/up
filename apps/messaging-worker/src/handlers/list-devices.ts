import type { ListDevicesResponse } from "@saas/contracts/messaging";
import { createSqlExecutor } from "@saas/db/d1";
import { createMessagingRepository } from "@saas/db/messaging";
import type { Env } from "../env.js";
import type { ActorContext } from "../router.js";
import { authorizeMember } from "../authz.js";
import { successResponse } from "../http.js";
import { toPublicDevice } from "../mappers.js";
import { bindingsMissing, repositoryError, unavailable } from "./shared.js";

/** GET /v1/organizations/{org}/devices: the caller's own active devices. */
export async function handleListDevices(
  env: Env,
  requestId: string,
  actor: ActorContext,
  orgId: string,
): Promise<Response> {
  if (bindingsMissing(env)) return unavailable(requestId);

  const executor = createSqlExecutor(env.PLATFORM_DB!);
  try {
    // The authorization round-trip and the read are independent: run them
    // together and drop the rows on deny (the baseline's deny-by-default read).
    const [authorized, result] = await Promise.all([
      authorizeMember(env, actor, orgId, requestId),
      createMessagingRepository(executor).listActiveDevices(orgId, actor.subjectId),
    ]);
    if (!authorized.ok) return authorized.response;
    if (!result.ok) return repositoryError(result.error, requestId);

    const body: ListDevicesResponse = { devices: result.value.map(toPublicDevice) };
    return successResponse(body, requestId);
  } finally {
    await executor.dispose();
  }
}
