import { emitMetric } from "../metrics.js";
import type { PreKeyBundle, PreKeyBundlesResponse } from "@saas/contracts/messaging";
import { createSqlExecutor } from "@saas/db/d1";
import { createMessagingRepository } from "@saas/db/messaging";
import type { Env } from "../env.js";
import type { ActorContext } from "../router.js";
import { authorizeMember, isActiveMember } from "../authz.js";
import { errorResponse, successResponse, validationError } from "../http.js";
import { devicePublicId, parseDevicePublicId } from "../ids.js";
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
 *
 * `?excludeDevice=dev_…`: a member fetching their OWN bundles, to reach their
 * other devices, names the device that is asking so that it is left out and
 * none of its keys is spent. Honoured only when `{user}` is the caller and
 * the device is one of their active devices. Asked of someone else's bundles
 * it is refused (422), and a device that is not the caller's answers 404;
 * neither spends a key.
 */
export async function handlePreKeyBundles(
  env: Env,
  requestId: string,
  actor: ActorContext,
  orgId: string,
  userId: string,
  url: URL,
): Promise<Response> {
  let excludeDeviceId: string | null = null;
  const exclude = url.searchParams.get("excludeDevice");
  if (exclude !== null) {
    excludeDeviceId = parseDevicePublicId(exclude);
    if (!excludeDeviceId) return validationError(requestId, { excludeDevice: ["Must be a device id"] });
    if (userId !== actor.subjectId) {
      return validationError(requestId, {
        excludeDevice: ["Only valid when fetching your own bundles: it names the device that is asking"],
      });
    }
  }

  if (bindingsMissing(env)) return unavailable(requestId);

  const [authorized, targetIsMember] = await Promise.all([
    authorizeMember(env, actor, orgId, requestId),
    isActiveMember(env, userId, orgId, requestId),
  ]);
  if (!authorized.ok) return authorized.response;
  if (!targetIsMember) return errorResponse("not_found", "Not found", 404, requestId);

  const executor = createSqlExecutor(env.PLATFORM_DB!);
  try {
    const repository = createMessagingRepository(executor);
    if (excludeDeviceId) {
      // Read before the consume, and nothing is consumed unless it passes.
      const own = await repository.findActiveDevice(orgId, excludeDeviceId);
      if (!own.ok) return repositoryError(own.error, requestId);
      if (own.value.userId !== actor.subjectId) return errorResponse("not_found", "Not found", 404, requestId);
    }
    const result = await repository.consumePreKeyBundles(orgId, userId, new Date(), excludeDeviceId);
    if (!result.ok) return repositoryError(result.error, requestId);

    const bundles: PreKeyBundle[] = [];
    for (const bundle of result.value.bundles) {
      const mapped = toPublicBundle(bundle);
      if (mapped) bundles.push(mapped);
    }
    // Key exhaustion (HD-4): a device with no one-time prekey left still gets
    // a session (signed and last-resort keys), but it means a client is not
    // replenishing, or someone is draining. Counted, never named.
    const exhausted = bundles.filter((b) => !b.oneTimePreKey).length;
    if (exhausted > 0) emitMetric("prekeys_exhausted", { devices: exhausted });
    const body: PreKeyBundlesResponse = {
      userId,
      deviceIds: result.value.devices.map((d) => devicePublicId(d.id)),
      devices: result.value.devices.map((d) => ({ deviceId: devicePublicId(d.id), deviceNumber: d.deviceNumber })),
      bundles,
    };
    return successResponse(body, requestId);
  } finally {
    await executor.dispose();
  }
}
