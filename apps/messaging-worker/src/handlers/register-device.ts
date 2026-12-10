import type { RegisterDeviceResponse } from "@saas/contracts/messaging";
import { MESSAGING_LIMITS } from "@saas/contracts/messaging";
import { createSqlExecutor } from "@saas/db/d1";
import { createMessagingRepository } from "@saas/db/messaging";
import type { Env } from "../env.js";
import type { ActorContext } from "../router.js";
import { authorizeMember } from "../authz.js";
import { recordDeviceEvent } from "../audit.js";
import { successResponse, validationError } from "../http.js";
import { devicePublicId } from "../ids.js";
import { revokeMailbox } from "../mailbox-client.js";
import { toPublicCounts, toPublicDevice } from "../mappers.js";
import { readJsonBody, validateRegisterDevice } from "../validation.js";
import { bindingsMissing, bodyError, repositoryError, unavailable } from "./shared.js";

/** POST /v1/organizations/{org}/devices */
export async function handleRegisterDevice(
  request: Request,
  env: Env,
  requestId: string,
  actor: ActorContext,
  orgId: string,
): Promise<Response> {
  const parsed = await readJsonBody(request);
  if (!parsed.ok) return bodyError(parsed.reason, requestId);

  const valid = validateRegisterDevice(parsed.body);
  if (!valid.ok) return validationError(requestId, valid.fields);
  const input = valid.value;

  if (bindingsMissing(env)) return unavailable(requestId);

  const authorized = await authorizeMember(env, actor, orgId, requestId);
  if (!authorized.ok) return authorized.response;

  const executor = createSqlExecutor(env.PLATFORM_DB!);
  try {
    const now = new Date();
    const result = await createMessagingRepository(executor).registerDevice({
      id: crypto.randomUUID(),
      orgId,
      userId: actor.subjectId,
      registrationId: input.registrationId,
      identityKey: input.identityKey,
      name: input.name,
      signedPreKey: input.signedPreKey,
      kyberLastResortPreKey: input.kyberLastResortPreKey,
      oneTimePreKeys: input.oneTimePreKeys,
      kyberOneTimePreKeys: input.kyberOneTimePreKeys,
      replaceIdentity: input.replaceIdentity,
      maxActiveDevices: MESSAGING_LIMITS.maxActiveDevicesPerMember,
      now,
    });
    if (!result.ok) return repositoryError(result.error, requestId);

    const { device, revokedDeviceIds, prekeys } = result.value;

    for (const revokedId of revokedDeviceIds) {
      // A device revoked by a replaced identity loses its socket and its
      // stored envelopes like any other revoked device. Best-effort here, for
      // the reason the audit append is: the registration has committed, and
      // failing it would make the browser register a second device. A Mailbox
      // that was not reached holds envelopes no socket can collect (a revoked
      // device gets no ticket) until its thirty-day alarm.
      if (env.MAILBOX && !(await revokeMailbox(env, orgId, revokedId))) {
        console.warn(
          JSON.stringify({ level: "warn", msg: "messaging.mailbox_revoke_failed", requestId, deviceId: devicePublicId(revokedId) }),
        );
      }
      await recordDeviceEvent(executor, {
        type: "device.revoked",
        orgId,
        actor,
        deviceId: revokedId,
        deviceName: null,
        requestId,
        occurredAt: now,
        description: `Device ${devicePublicId(revokedId)} revoked: the member replaced their identity`,
        payload: { reason: "identity_replaced", replacedBy: devicePublicId(device.id) },
      });
    }
    await recordDeviceEvent(executor, {
      type: "device.registered",
      orgId,
      actor,
      deviceId: device.id,
      deviceName: device.name,
      requestId,
      occurredAt: now,
      description: `Device registered: ${device.name}`,
      payload: {
        registrationId: device.registrationId,
        replacedIdentity: input.replaceIdentity,
        revokedDeviceCount: revokedDeviceIds.length,
        oneTimePreKeys: prekeys.oneTime,
        kyberOneTimePreKeys: prekeys.kyberOneTime,
      },
    });

    const body: RegisterDeviceResponse = {
      device: toPublicDevice(device),
      revokedDeviceIds: revokedDeviceIds.map(devicePublicId),
      prekeys: toPublicCounts(prekeys),
    };
    return successResponse(body, requestId, 201);
  } finally {
    await executor.dispose();
  }
}
