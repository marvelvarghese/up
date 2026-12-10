import type { ReplenishPreKeysResponse } from "@saas/contracts/messaging";
import { MESSAGING_LIMITS } from "@saas/contracts/messaging";
import { createSqlExecutor } from "@saas/db/d1";
import { createMessagingRepository } from "@saas/db/messaging";
import type { Env } from "../env.js";
import type { ActorContext } from "../router.js";
import { authorizeMember } from "../authz.js";
import { successResponse, validationError } from "../http.js";
import { toPublicCounts } from "../mappers.js";
import { readJsonBody, validateReplenishPreKeys } from "../validation.js";
import { bindingsMissing, bodyError, repositoryError, unavailable } from "./shared.js";

/**
 * PUT /v1/organizations/{org}/devices/{dev}/prekeys
 *
 * Adds one-time keys of either kind and, when given, replaces the signed
 * prekey and the Kyber last-resort key. All of it lands in one atomic batch,
 * or none of it does. Answers with the counts after the upload.
 *
 * The same batch drops this device's one-time keys that were handed out more
 * than seven days ago: a top-up is when a device is here anyway, and the rows
 * are of no further use.
 */
export async function handleReplenishPreKeys(
  request: Request,
  env: Env,
  requestId: string,
  actor: ActorContext,
  orgId: string,
  deviceId: string,
): Promise<Response> {
  const parsed = await readJsonBody(request);
  if (!parsed.ok) return bodyError(parsed.reason, requestId);

  const valid = validateReplenishPreKeys(parsed.body);
  if (!valid.ok) return validationError(requestId, valid.fields);

  if (bindingsMissing(env)) return unavailable(requestId);

  const authorized = await authorizeMember(env, actor, orgId, requestId);
  if (!authorized.ok) return authorized.response;

  const executor = createSqlExecutor(env.PLATFORM_DB!);
  try {
    const result = await createMessagingRepository(executor).replenishPreKeys({
      orgId,
      userId: actor.subjectId,
      deviceId,
      oneTimePreKeys: valid.value.oneTimePreKeys,
      kyberOneTimePreKeys: valid.value.kyberOneTimePreKeys,
      signedPreKey: valid.value.signedPreKey,
      kyberLastResortPreKey: valid.value.kyberLastResortPreKey,
      consumedRetentionMs: MESSAGING_LIMITS.consumedPreKeyRetentionDays * 86_400_000,
      now: new Date(),
    });
    if (!result.ok) return repositoryError(result.error, requestId);

    const body: ReplenishPreKeysResponse = { prekeys: toPublicCounts(result.value) };
    return successResponse(body, requestId);
  } finally {
    await executor.dispose();
  }
}
