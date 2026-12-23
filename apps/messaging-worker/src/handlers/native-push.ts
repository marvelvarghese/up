import type { PutNativePushRequest, PutNativePushResponse } from "@saas/contracts/messaging";
import { NATIVE_PUSH_LIMITS } from "@saas/contracts/messaging";
import { createSqlExecutor } from "@saas/db/d1";
import { createMessagingRepository, createNativePushRepository } from "@saas/db/messaging";
import type { Env } from "../env.js";
import type { ActorContext } from "../router.js";
import { authorizeMember } from "../authz.js";
import { errorResponse, successResponse, validationError } from "../http.js";
import { readJsonBody } from "../validation.js";
import { bindingsMissing, bodyError, unavailable } from "./shared.js";

/** APNs tokens are hex; FCM's are URL-safe text with colons. Neither has spaces. */
const TOKEN_RE = /^[A-Za-z0-9:_\-.]+$/;

async function ownActiveDevice(env: Env, actor: ActorContext, orgId: string, deviceId: string): Promise<boolean | null> {
  const executor = createSqlExecutor(env.PLATFORM_DB!);
  try {
    const devices = await createMessagingRepository(executor).listActiveDevices(orgId, actor.subjectId);
    if (!devices.ok) return null;
    return devices.value.some((d) => d.id === deviceId && d.revokedAt === null);
  } finally {
    await executor.dispose();
  }
}

/**
 * PUT /v1/organizations/{org}/devices/{dev}/native-push (up-mesh MS-12)
 *
 * The native app's push token for this device: where APNs or FCM can wake it
 * with a content-free "New message". Only the member's own active device.
 */
export async function handlePutNativePush(
  request: Request,
  env: Env,
  requestId: string,
  actor: ActorContext,
  orgId: string,
  deviceId: string,
): Promise<Response> {
  const parsed = await readJsonBody(request);
  if (!parsed.ok) return bodyError(parsed.reason, requestId);
  const raw = (parsed.body ?? {}) as Partial<PutNativePushRequest>;
  const fields: Record<string, string[]> = {};
  if (raw.platform !== "apns" && raw.platform !== "fcm") fields.platform = ["Must be apns or fcm"];
  const token = typeof raw.token === "string" ? raw.token.trim() : "";
  if (!token || token.length > NATIVE_PUSH_LIMITS.maxTokenLength || !TOKEN_RE.test(token)) {
    fields.token = [`Must be the platform's push token (at most ${NATIVE_PUSH_LIMITS.maxTokenLength} characters)`];
  }
  // up-calls CL-4: an iPhone's second token, for call pushes. Only APNs has one.
  let voipToken: string | null = null;
  if (raw.voipToken !== undefined && raw.voipToken !== null) {
    const candidate = typeof raw.voipToken === "string" ? raw.voipToken.trim() : "";
    if (raw.platform !== "apns" || !candidate || candidate.length > NATIVE_PUSH_LIMITS.maxTokenLength || !TOKEN_RE.test(candidate)) {
      fields.voipToken = [`Must be an iPhone's call push token (at most ${NATIVE_PUSH_LIMITS.maxTokenLength} characters), with platform apns`];
    } else {
      voipToken = candidate;
    }
  }
  if (Object.keys(fields).length > 0) return validationError(requestId, fields);

  if (bindingsMissing(env)) return unavailable(requestId);
  const authorized = await authorizeMember(env, actor, orgId, requestId);
  if (!authorized.ok) return authorized.response;

  const owned = await ownActiveDevice(env, actor, orgId, deviceId);
  if (owned === null) return errorResponse("internal_error", "Could not verify device ownership", 500, requestId);
  if (!owned) return errorResponse("not_found", "Device not found", 404, requestId);

  const executor = createSqlExecutor(env.PLATFORM_DB!);
  try {
    const saved = await createNativePushRepository(executor).upsert({
      deviceId,
      orgId,
      userId: actor.subjectId,
      platform: raw.platform as "apns" | "fcm",
      token,
      voipToken,
      now: new Date(),
    });
    if (!saved.ok) return errorResponse("internal_error", "Could not save the push token", 500, requestId);
    const body: PutNativePushResponse = { registered: true, updatedAt: saved.value.updatedAt };
    return successResponse(body, requestId);
  } finally {
    await executor.dispose();
  }
}

/** DELETE /v1/organizations/{org}/devices/{dev}/native-push */
export async function handleDeleteNativePush(
  env: Env,
  requestId: string,
  actor: ActorContext,
  orgId: string,
  deviceId: string,
): Promise<Response> {
  if (bindingsMissing(env)) return unavailable(requestId);
  const authorized = await authorizeMember(env, actor, orgId, requestId);
  if (!authorized.ok) return authorized.response;
  const owned = await ownActiveDevice(env, actor, orgId, deviceId);
  if (owned === null) return errorResponse("internal_error", "Could not verify device ownership", 500, requestId);
  if (!owned) return errorResponse("not_found", "Device not found", 404, requestId);

  const executor = createSqlExecutor(env.PLATFORM_DB!);
  try {
    const removed = await createNativePushRepository(executor).remove(orgId, deviceId);
    if (!removed.ok) return errorResponse("internal_error", "Could not remove the push token", 500, requestId);
    return successResponse({ removed: removed.value.removed }, requestId);
  } finally {
    await executor.dispose();
  }
}
