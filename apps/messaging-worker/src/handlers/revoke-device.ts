import type { RevokeDeviceResponse } from "@saas/contracts/messaging";
import { createSqlExecutor } from "@saas/db/d1";
import { createMessagingRepository } from "@saas/db/messaging";
import type { Env } from "../env.js";
import type { ActorContext } from "../router.js";
import { authorizeMember } from "../authz.js";
import { recordDeviceEvent } from "../audit.js";
import { successResponse } from "../http.js";
import { toPublicDevice } from "../mappers.js";
import { bindingsMissing, repositoryError, unavailable } from "./shared.js";

/**
 * DELETE /v1/organizations/{org}/devices/{dev}
 *
 * Soft: the row stays with `revoked_at` set, its prekeys are dropped, and it
 * stops appearing in bundles. Only the member who owns the device can revoke
 * it; anyone else's device id answers 404, like one that does not exist.
 */
export async function handleRevokeDevice(
  env: Env,
  requestId: string,
  actor: ActorContext,
  orgId: string,
  deviceId: string,
): Promise<Response> {
  if (bindingsMissing(env)) return unavailable(requestId);

  const authorized = await authorizeMember(env, actor, orgId, requestId);
  if (!authorized.ok) return authorized.response;

  const executor = createSqlExecutor(env.PLATFORM_DB!);
  try {
    const now = new Date();
    const result = await createMessagingRepository(executor).revokeDevice(orgId, actor.subjectId, deviceId, now);
    if (!result.ok) return repositoryError(result.error, requestId);

    const { device, newlyRevoked } = result.value;
    if (newlyRevoked) {
      await recordDeviceEvent(executor, {
        type: "device.revoked",
        orgId,
        actor,
        deviceId: device.id,
        deviceName: device.name,
        requestId,
        occurredAt: now,
        description: `Device revoked: ${device.name}`,
        payload: { reason: "revoked_by_member" },
      });
    }

    const body: RevokeDeviceResponse = { device: toPublicDevice(device) };
    return successResponse(body, requestId);
  } finally {
    await executor.dispose();
  }
}
