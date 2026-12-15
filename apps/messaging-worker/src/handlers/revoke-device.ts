import type { RevokeDeviceResponse } from "@saas/contracts/messaging";
import { createSqlExecutor } from "@saas/db/d1";
import { createMessagingRepository, createNativePushRepository, createPushSubscriptionRepository } from "@saas/db/messaging";
import type { Env } from "../env.js";
import type { ActorContext } from "../router.js";
import { authorizeMember } from "../authz.js";
import { recordDeviceEvent } from "../audit.js";
import { successResponse } from "../http.js";
import { devicePublicId } from "../ids.js";
import { revokeMailbox } from "../mailbox-client.js";
import { toPublicDevice } from "../mappers.js";
import { mailboxMissing, repositoryError, unavailable } from "./shared.js";

/**
 * DELETE /v1/organizations/{org}/devices/{dev}
 *
 * Soft: the row stays with `revoked_at` set, its prekeys are dropped, and it
 * stops appearing in bundles and in every conversation's device list. Only
 * the member who owns the device can revoke it; anyone else's device id
 * answers 404, like one that does not exist.
 *
 * Then its Mailbox: the socket is closed, every stored envelope is deleted,
 * and the Mailbox refuses anything further. The row is revoked FIRST, so that
 * from the moment the Mailbox is emptied no new send can name the device.
 * If the Mailbox cannot be reached the route answers 503 with the device
 * already revoked; the call is idempotent and the client repeats it, and the
 * Mailbox is asked again every time.
 */
export async function handleRevokeDevice(
  env: Env,
  requestId: string,
  actor: ActorContext,
  orgId: string,
  deviceId: string,
): Promise<Response> {
  if (mailboxMissing(env)) return unavailable(requestId);

  const authorized = await authorizeMember(env, actor, orgId, requestId);
  if (!authorized.ok) return authorized.response;

  const executor = createSqlExecutor(env.PLATFORM_DB!);
  try {
    const now = new Date();
    const result = await createMessagingRepository(executor).revokeDevice(orgId, actor.subjectId, deviceId, now);
    if (!result.ok) return repositoryError(result.error, requestId);

    const { device, newlyRevoked } = result.value;
    await createPushSubscriptionRepository(executor).deleteByDeviceId(device.id);
    await createNativePushRepository(executor).removeByDeviceId(device.id);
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

    const mailbox = await revokeMailbox(env, orgId, device.id);
    if (!mailbox) {
      console.warn(
        JSON.stringify({ level: "warn", msg: "messaging.mailbox_revoke_failed", requestId, deviceId: devicePublicId(device.id) }),
      );
      return unavailable(requestId);
    }

    const body: RevokeDeviceResponse = { device: toPublicDevice(device) };
    return successResponse(body, requestId);
  } finally {
    await executor.dispose();
  }
}
