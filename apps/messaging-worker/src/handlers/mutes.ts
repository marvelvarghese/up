import type {
  ConversationMute,
  ListConversationMutesResponse,
  PutConversationMuteRequest,
  PutConversationMuteResponse,
} from "@saas/contracts/messaging";
import { MUTE_LIMITS } from "@saas/contracts/messaging";
import { createSqlExecutor } from "@saas/db/d1";
import { createConversationMuteRepository, createConversationRepository, type ConversationMuteRecord } from "@saas/db/messaging";
import type { Env } from "../env.js";
import type { ActorContext } from "../router.js";
import { authorizeMember } from "../authz.js";
import { errorResponse, successResponse, validationError } from "../http.js";
import { conversationPublicId } from "../ids.js";
import { readJsonBody } from "../validation.js";
import { bindingsMissing, bodyError, conversationError, unavailable } from "./shared.js";

const DAY_MS = 86_400_000;

function toPublic(record: ConversationMuteRecord): ConversationMute {
  return { conversationId: conversationPublicId(record.conversationId), until: record.mutedUntil ?? "forever" };
}

/**
 * PUT /v1/organizations/{org}/conversations/{cnv}/mute (up-flow FL-2)
 *
 * A member mutes a conversation they are in, for themselves, until a time or
 * for good; `until: null` unmutes. The send path then leaves out the push
 * for that member's devices. All the server keeps is the conversation's id
 * and the end time. No audit event: a mute is nobody else's business.
 */
export async function handlePutConversationMute(
  request: Request,
  env: Env,
  requestId: string,
  actor: ActorContext,
  orgId: string,
  conversationId: string,
  now: Date = new Date(),
): Promise<Response> {
  const parsed = await readJsonBody(request);
  if (!parsed.ok) return bodyError(parsed.reason, requestId);
  const raw = (parsed.body ?? {}) as Partial<PutConversationMuteRequest>;
  let mutedUntil: string | null = null;
  const unmute = raw.until === null;
  if (!unmute && raw.until !== "forever") {
    const at = typeof raw.until === "string" ? Date.parse(raw.until) : Number.NaN;
    if (Number.isNaN(at) || at <= now.getTime() || at > now.getTime() + MUTE_LIMITS.maxDays * DAY_MS) {
      return validationError(requestId, {
        until: [`Must be null, "forever", or a time in the next ${MUTE_LIMITS.maxDays} days`],
      });
    }
    mutedUntil = new Date(at).toISOString();
  }

  if (bindingsMissing(env)) return unavailable(requestId);
  const executor = createSqlExecutor(env.PLATFORM_DB!);
  try {
    const [authorized, conversation] = await Promise.all([
      authorizeMember(env, actor, orgId, requestId),
      createConversationRepository(executor).getConversationForMember(orgId, conversationId, actor.subjectId),
    ]);
    if (!authorized.ok) return authorized.response;
    // Not in the conversation, or it does not exist: the same 404.
    if (!conversation.ok) return conversationError(conversation.error, requestId);

    const mutes = createConversationMuteRepository(executor);
    if (unmute) {
      const cleared = await mutes.clear(orgId, conversationId, actor.subjectId);
      if (!cleared.ok) return errorResponse("internal_error", "Could not unmute", 500, requestId);
      const body: PutConversationMuteResponse = { mute: null };
      return successResponse(body, requestId);
    }
    const saved = await mutes.set({ orgId, conversationId, userId: actor.subjectId, mutedUntil, now });
    if (!saved.ok) return errorResponse("internal_error", "Could not mute", 500, requestId);
    const body: PutConversationMuteResponse = { mute: toPublic(saved.value) };
    return successResponse(body, requestId);
  } finally {
    await executor.dispose();
  }
}

/**
 * GET /v1/organizations/{org}/conversation-mutes (up-flow FL-2)
 *
 * The caller's own mutes that have not ended: how a linked device, or one
 * that was restored, learns what the member muted elsewhere.
 */
export async function handleListConversationMutes(
  env: Env,
  requestId: string,
  actor: ActorContext,
  orgId: string,
  now: Date = new Date(),
): Promise<Response> {
  if (bindingsMissing(env)) return unavailable(requestId);
  const authorized = await authorizeMember(env, actor, orgId, requestId);
  if (!authorized.ok) return authorized.response;
  const executor = createSqlExecutor(env.PLATFORM_DB!);
  try {
    const listed = await createConversationMuteRepository(executor).listForMember(orgId, actor.subjectId, now);
    if (!listed.ok) return errorResponse("internal_error", "Could not read mutes", 500, requestId);
    const body: ListConversationMutesResponse = { mutes: listed.value.map(toPublic) };
    return successResponse(body, requestId);
  } finally {
    await executor.dispose();
  }
}

/**
 * The devices among `deviceIds` whose push goes out: every device, less those
 * of members who have the conversation muted and whose envelope was not
 * marked as a mention. If the mutes cannot be read, everyone is pushed: a
 * buzz from a muted chat is a smaller fault than a message nobody hears of.
 */
export async function withoutMuted(
  env: Env,
  orgId: string,
  conversationId: string,
  devices: readonly { deviceId: string; userId: string; mention: boolean }[],
  now: Date = new Date(),
): Promise<string[]> {
  const candidates = devices.filter((device) => !device.mention);
  if (candidates.length === 0 || !env.PLATFORM_DB) return devices.map((device) => device.deviceId);
  const executor = createSqlExecutor(env.PLATFORM_DB);
  try {
    const muted = await createConversationMuteRepository(executor).mutedMembers(
      orgId,
      conversationId,
      [...new Set(candidates.map((device) => device.userId))],
      now,
    );
    if (!muted.ok) return devices.map((device) => device.deviceId);
    return devices.filter((device) => device.mention || !muted.value.has(device.userId)).map((device) => device.deviceId);
  } catch {
    return devices.map((device) => device.deviceId);
  } finally {
    await executor.dispose();
  }
}
