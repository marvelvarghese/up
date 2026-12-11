import type {
  DeletePushSubscriptionResponse,
  PushConfigResponse,
  PutPushSubscriptionRequest,
  PutPushSubscriptionResponse,
} from "@saas/contracts/messaging";
import { PUSH_LIMITS } from "@saas/contracts/messaging";
import { createSqlExecutor } from "@saas/db/d1";
import { createMessagingRepository, createPushSubscriptionRepository } from "@saas/db/messaging";
import type { Env } from "../env.js";
import type { ActorContext } from "../router.js";
import { authorizeMember } from "../authz.js";
import { errorResponse, successResponse, validationError } from "../http.js";
import { isPushConfigured } from "../vapid.js";
import { readJsonBody } from "../validation.js";
import { bindingsMissing, bodyError, unavailable } from "./shared.js";

const BASE64URL_RE = /^[A-Za-z0-9_-]+={0,2}$/;

function isValidHttpsEndpoint(raw: string): boolean {
  if (!raw || raw.length > PUSH_LIMITS.maxEndpointLength) return false;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "https:" && !parsed.username && !parsed.password && parsed.hostname.length > 0;
  } catch {
    return false;
  }
}

/** GET /v1/organizations/{org}/push/config */
export async function handleGetPushConfig(
  env: Env,
  requestId: string,
  actor: ActorContext,
  orgId: string,
): Promise<Response> {
  if (bindingsMissing(env)) return unavailable(requestId);
  const authorized = await authorizeMember(env, actor, orgId, requestId);
  if (!authorized.ok) return authorized.response;

  const enabled = isPushConfigured(env);
  const body: PushConfigResponse = {
    enabled,
    vapidPublicKey: enabled ? env.VAPID_PUBLIC_KEY!.trim() : null,
  };
  return successResponse(body, requestId);
}

/** PUT /v1/organizations/{org}/devices/{dev}/push-subscription */
export async function handlePutPushSubscription(
  request: Request,
  env: Env,
  requestId: string,
  actor: ActorContext,
  orgId: string,
  deviceId: string,
): Promise<Response> {
  const parsed = await readJsonBody(request);
  if (!parsed.ok) return bodyError(parsed.reason, requestId);

  const raw = (parsed.body ?? {}) as Partial<PutPushSubscriptionRequest>;
  const fields: Record<string, string[]> = {};
  if (typeof raw.endpoint !== "string" || !isValidHttpsEndpoint(raw.endpoint)) {
    fields.endpoint = [`Must be a valid https:// push endpoint URL (max ${PUSH_LIMITS.maxEndpointLength} chars)`];
  }
  const p256dh = typeof raw.keys?.p256dh === "string" ? raw.keys.p256dh.trim() : "";
  if (!p256dh || p256dh.length > PUSH_LIMITS.maxP256dhLength || !BASE64URL_RE.test(p256dh)) {
    fields["keys.p256dh"] = ["Must be a base64url-encoded P-256 public key"];
  }
  const auth = typeof raw.keys?.auth === "string" ? raw.keys.auth.trim() : "";
  if (!auth || auth.length > PUSH_LIMITS.maxAuthLength || !BASE64URL_RE.test(auth)) {
    fields["keys.auth"] = ["Must be a base64url-encoded auth secret"];
  }
  if (Object.keys(fields).length > 0) return validationError(requestId, fields);

  if (bindingsMissing(env)) return unavailable(requestId);
  const authorized = await authorizeMember(env, actor, orgId, requestId);
  if (!authorized.ok) return authorized.response;

  const executor = createSqlExecutor(env.PLATFORM_DB!);
  try {
    // Only the member's own active device may register a push subscription.
    const devices = await createMessagingRepository(executor).listActiveDevices(orgId, actor.subjectId);
    if (!devices.ok) return errorResponse("internal_error", "Could not verify device ownership", 500, requestId);
    const owned = devices.value.find((d) => d.id === deviceId && d.revokedAt === null);
    if (!owned) return errorResponse("not_found", "Device not found", 404, requestId);

    const saved = await createPushSubscriptionRepository(executor).upsertSubscription({
      deviceId,
      orgId,
      userId: actor.subjectId,
      endpoint: raw.endpoint!,
      p256dh,
      auth,
      now: new Date(),
    });
    if (!saved.ok) return errorResponse("internal_error", "Could not save push subscription", 500, requestId);

    const body: PutPushSubscriptionResponse = {
      subscribed: true,
      updatedAt: saved.value.updatedAt,
    };
    return successResponse(body, requestId);
  } finally {
    await executor.dispose();
  }
}

/** DELETE /v1/organizations/{org}/devices/{dev}/push-subscription */
export async function handleDeletePushSubscription(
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
    const devices = await createMessagingRepository(executor).listActiveDevices(orgId, actor.subjectId);
    if (!devices.ok) return errorResponse("internal_error", "Could not verify device ownership", 500, requestId);
    const owned = devices.value.find((d) => d.id === deviceId);
    if (!owned) return errorResponse("not_found", "Device not found", 404, requestId);

    const deleted = await createPushSubscriptionRepository(executor).deleteSubscription(orgId, deviceId);
    if (!deleted.ok) return errorResponse("internal_error", "Could not delete push subscription", 500, requestId);

    const body: DeletePushSubscriptionResponse = { deleted: deleted.value.deleted };
    return successResponse(body, requestId);
  } finally {
    await executor.dispose();
  }
}
