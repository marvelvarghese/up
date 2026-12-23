import type {
  ConversationInvite,
  ConversationInviteResponse,
  ConversationResponse,
  GetConversationInviteResponse,
} from "@saas/contracts/messaging";
import { MESSAGING_ERROR_CODES, MESSAGING_LIMITS } from "@saas/contracts/messaging";
import { createSqlExecutor } from "@saas/db/d1";
import { createConversationInviteRepository, type ConversationInviteError, type ConversationInviteRecord } from "@saas/db/messaging";
import type { Env } from "../env.js";
import type { ActorContext } from "../router.js";
import { authorizeMember } from "../authz.js";
import { recordConversationEvent } from "../audit.js";
import { errorResponse, successResponse, validationError } from "../http.js";
import { conversationPublicId } from "../ids.js";
import { toPublicConversation } from "../mappers.js";
import { readJsonBody } from "../validation.js";
import { bindingsMissing, bodyError, unavailable } from "./shared.js";

// Group invite links (up-groups GR-3). The server keeps a random token per
// group and nothing about the group: its name rides in the link's fragment,
// which no browser sends.

/** 16 random bytes, base64url: short enough for the link to fit a QR code with the group's name. */
const TOKEN = /^[A-Za-z0-9_-]{22}$/;

function newToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function toPublic(record: ConversationInviteRecord): ConversationInvite {
  return {
    conversationId: conversationPublicId(record.conversationId),
    token: record.token,
    createdBy: record.createdBy,
    createdAt: record.createdAt,
  };
}

function inviteError(error: ConversationInviteError, requestId: string): Response {
  switch (error.kind) {
    case "not_found":
      return errorResponse("not_found", "Not found", 404, requestId);
    case "forbidden":
      return errorResponse("forbidden", "Only an admin of the group can read or change its invite link.", 403, requestId);
    case "direct_immutable":
      return errorResponse(
        MESSAGING_ERROR_CODES.DIRECT_CONVERSATION_IMMUTABLE,
        "A direct conversation always has the same two members.",
        409,
        requestId,
      );
    case "conversation_full":
      return errorResponse(
        MESSAGING_ERROR_CODES.CONVERSATION_FULL,
        `A conversation can have at most ${MESSAGING_LIMITS.maxConversationMembers} members.`,
        409,
        requestId,
        { limit: MESSAGING_LIMITS.maxConversationMembers },
      );
    case "internal":
      return unavailable(requestId);
  }
}

/** GET /v1/organizations/{org}/conversations/{cnv}/invite: the group's link, for one of its admins; `invite: null` when it has none. */
export async function handleGetConversationInvite(
  env: Env,
  requestId: string,
  actor: ActorContext,
  orgId: string,
  conversationId: string,
): Promise<Response> {
  if (bindingsMissing(env)) return unavailable(requestId);
  const authorized = await authorizeMember(env, actor, orgId, requestId);
  if (!authorized.ok) return authorized.response;
  const executor = createSqlExecutor(env.PLATFORM_DB!);
  try {
    const found = await createConversationInviteRepository(executor).get(orgId, conversationId, actor.subjectId);
    if (!found.ok) return inviteError(found.error, requestId);
    const body: GetConversationInviteResponse = { invite: found.value ? toPublic(found.value) : null };
    return successResponse(body, requestId);
  } finally {
    await executor.dispose();
  }
}

/**
 * PUT /v1/organizations/{org}/conversations/{cnv}/invite
 *
 * An admin makes the group's link, or resets it: a new token replaces the
 * old one, which stops working at once. The token is made here, so a client
 * cannot choose a weak one.
 */
export async function handlePutConversationInvite(
  env: Env,
  requestId: string,
  actor: ActorContext,
  orgId: string,
  conversationId: string,
): Promise<Response> {
  if (bindingsMissing(env)) return unavailable(requestId);
  const authorized = await authorizeMember(env, actor, orgId, requestId);
  if (!authorized.ok) return authorized.response;
  const executor = createSqlExecutor(env.PLATFORM_DB!);
  try {
    const now = new Date();
    const saved = await createConversationInviteRepository(executor).put({
      orgId,
      conversationId,
      actorId: actor.subjectId,
      token: newToken(),
      now,
    });
    if (!saved.ok) return inviteError(saved.error, requestId);
    await recordConversationEvent(executor, {
      type: "conversation.invite_changed",
      orgId,
      actor,
      conversationId,
      requestId,
      occurredAt: now,
      description: "A group's invite link was made or reset",
      payload: { action: "reset" },
    });
    const body: ConversationInviteResponse = { invite: toPublic(saved.value) };
    return successResponse(body, requestId);
  } finally {
    await executor.dispose();
  }
}

/** DELETE /v1/organizations/{org}/conversations/{cnv}/invite: an admin turns the link off. */
export async function handleDeleteConversationInvite(
  env: Env,
  requestId: string,
  actor: ActorContext,
  orgId: string,
  conversationId: string,
): Promise<Response> {
  if (bindingsMissing(env)) return unavailable(requestId);
  const authorized = await authorizeMember(env, actor, orgId, requestId);
  if (!authorized.ok) return authorized.response;
  const executor = createSqlExecutor(env.PLATFORM_DB!);
  try {
    const now = new Date();
    const removed = await createConversationInviteRepository(executor).remove(orgId, conversationId, actor.subjectId);
    if (!removed.ok) return inviteError(removed.error, requestId);
    if (removed.value.removed) {
      await recordConversationEvent(executor, {
        type: "conversation.invite_changed",
        orgId,
        actor,
        conversationId,
        requestId,
        occurredAt: now,
        description: "A group's invite link was turned off",
        payload: { action: "removed" },
      });
    }
    return successResponse({ removed: removed.value.removed }, requestId);
  } finally {
    await executor.dispose();
  }
}

/**
 * POST /v1/organizations/{org}/conversations/{cnv}/join
 *
 * A member of the workspace joins a group with its link's token. The
 * Worker's usual gate has already refused anyone who is not an active member
 * of this workspace, so a link is useless outside it. Everything that can be
 * wrong with the link is the same 404: this route is not a way to learn
 * which groups exist.
 */
export async function handleJoinConversation(
  request: Request,
  env: Env,
  requestId: string,
  actor: ActorContext,
  orgId: string,
  conversationId: string,
): Promise<Response> {
  const parsed = await readJsonBody(request);
  if (!parsed.ok) return bodyError(parsed.reason, requestId);
  const token = (parsed.body as { token?: unknown } | null)?.token;
  if (typeof token !== "string" || !TOKEN.test(token)) {
    return validationError(requestId, { token: ["Must be an invite link's token"] });
  }

  if (bindingsMissing(env)) return unavailable(requestId);
  const authorized = await authorizeMember(env, actor, orgId, requestId);
  if (!authorized.ok) return authorized.response;

  const executor = createSqlExecutor(env.PLATFORM_DB!);
  try {
    const now = new Date();
    const result = await createConversationInviteRepository(executor).join({
      orgId,
      conversationId,
      userId: actor.subjectId,
      token,
      maxMembers: MESSAGING_LIMITS.maxConversationMembers,
      now,
    });
    if (!result.ok) return inviteError(result.error, requestId);
    if (result.value.joined) {
      await recordConversationEvent(executor, {
        type: "conversation.member_added",
        orgId,
        actor,
        conversationId,
        requestId,
        occurredAt: now,
        description: "A member joined a group conversation with its invite link",
        payload: { userIds: [actor.subjectId], memberCount: result.value.members.length, via: "invite_link" },
      });
    }
    const body: ConversationResponse = { conversation: toPublicConversation(result.value) };
    return successResponse(body, requestId, result.value.joined ? 201 : 200);
  } finally {
    await executor.dispose();
  }
}
