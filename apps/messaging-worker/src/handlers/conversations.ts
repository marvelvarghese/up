import type { ConversationResponse, ListConversationsResponse } from "@saas/contracts/messaging";
import { MESSAGING_LIMITS } from "@saas/contracts/messaging";
import { createSqlExecutor } from "@saas/db/d1";
import { createConversationRepository, type ConversationPageParams } from "@saas/db/messaging";
import { isUuid } from "@saas/db/ids";
import type { Env } from "../env.js";
import type { ActorContext } from "../router.js";
import { activeMembersAmong, authorizeMember, membershipStatus } from "../authz.js";
import { recordConversationEvent } from "../audit.js";
import { errorResponse, listResponse, successResponse, validationError } from "../http.js";
import { directConversationId } from "../ids.js";
import { toPublicConversation } from "../mappers.js";
import { readJsonBody, validateCreateConversation, validateUpdateMembers } from "../validation.js";
import { bindingsMissing, bodyError, conversationError, unavailable } from "./shared.js";

// Conversations: who is talking to whom, and nothing about what they say.
//
// Every route answers 404 to a caller who is not a current member of the
// conversation, exactly as it does for an id that names nothing.

/**
 * POST /v1/organizations/{org}/conversations
 *
 * `direct`: the one conversation between the caller and another member of the
 * workspace, opened if it does not exist yet. `group`: a new group with the
 * caller as its admin.
 */
export async function handleCreateConversation(
  request: Request,
  env: Env,
  requestId: string,
  actor: ActorContext,
  orgId: string,
): Promise<Response> {
  const parsed = await readJsonBody(request);
  if (!parsed.ok) return bodyError(parsed.reason, requestId);
  const valid = validateCreateConversation(parsed.body);
  if (!valid.ok) return validationError(requestId, valid.fields);
  const input = valid.value;

  if (bindingsMissing(env)) return unavailable(requestId);
  const authorized = await authorizeMember(env, actor, orgId, requestId);
  if (!authorized.ok) return authorized.response;

  const me = actor.subjectId;
  let conversationId: string;
  let members: Array<{ userId: string; role: "admin" | "member" }>;

  if (input.kind === "direct") {
    if (input.userId === me) {
      return validationError(requestId, { userId: ["You cannot open a conversation with yourself"] });
    }
    // The other person must be a member of this workspace right now. Someone
    // from another workspace, a removed member and an id that names nobody
    // all get the same 404: nothing here says which.
    const status = await membershipStatus(env, input.userId, orgId, requestId);
    if (status === "unknown") return unavailable(requestId);
    if (status === "inactive") return errorResponse("not_found", "Not found", 404, requestId);
    conversationId = await directConversationId(orgId, me, input.userId);
    members = [
      { userId: me, role: "member" },
      { userId: input.userId, role: "member" },
    ];
  } else {
    const others = input.userIds.filter((id) => id !== me);
    const total = others.length + 1;
    if (total < MESSAGING_LIMITS.minConversationMembers || total > MESSAGING_LIMITS.maxConversationMembers) {
      return validationError(requestId, {
        userIds: [
          `A group has ${MESSAGING_LIMITS.minConversationMembers} to ${MESSAGING_LIMITS.maxConversationMembers} members, you included`,
        ],
      });
    }
    const active = await activeMembersAmong(env, others, orgId, requestId);
    if (!active) return unavailable(requestId);
    if (active.size !== others.length) {
      // Deliberately not naming the id: the members list is where a caller
      // learns who is in the workspace, not this error.
      return validationError(requestId, { userIds: ["Every id must name an active member of this workspace"] });
    }
    conversationId = crypto.randomUUID();
    members = [{ userId: me, role: "admin" }, ...others.map((userId) => ({ userId, role: "member" as const }))];
  }

  const executor = createSqlExecutor(env.PLATFORM_DB!);
  try {
    const now = new Date();
    const result = await createConversationRepository(executor).createConversation({
      id: conversationId,
      orgId,
      kind: input.kind,
      createdBy: me,
      members,
      now,
    });
    if (!result.ok) return conversationError(result.error, requestId);

    if (result.value.created) {
      await recordConversationEvent(executor, {
        type: "conversation.created",
        orgId,
        actor,
        conversationId: result.value.conversation.id,
        requestId,
        occurredAt: now,
        description: input.kind === "direct" ? "Direct conversation opened" : "Group conversation created",
        payload: { kind: input.kind, memberCount: result.value.members.length },
      });
    }

    const body: ConversationResponse = { conversation: toPublicConversation(result.value) };
    return successResponse(body, requestId, result.value.created ? 201 : 200);
  } finally {
    await executor.dispose();
  }
}

// ── Listing ─────────────────────────────────────────────────

function encodeCursor(cursor: { createdAt: string; id: string }): string {
  return btoa(`${cursor.createdAt}|${cursor.id}`).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function decodeCursor(value: string): { createdAt: string; id: string } | null {
  if (!/^[A-Za-z0-9_-]{1,200}$/.test(value)) return null;
  let decoded: string;
  try {
    decoded = atob(value.replace(/-/g, "+").replace(/_/g, "/"));
  } catch {
    return null;
  }
  const separator = decoded.indexOf("|");
  if (separator < 1) return null;
  const createdAt = decoded.slice(0, separator);
  const id = decoded.slice(separator + 1);
  if (Number.isNaN(Date.parse(createdAt)) || !isUuid(id)) return null;
  return { createdAt, id };
}

function parsePage(url: URL): { ok: true; value: ConversationPageParams } | { ok: false; fields: Record<string, string[]> } {
  let limit: number = MESSAGING_LIMITS.defaultConversationPageSize;
  const rawLimit = url.searchParams.get("limit");
  if (rawLimit !== null) {
    limit = Number(rawLimit);
    if (!Number.isInteger(limit) || limit < 1 || limit > MESSAGING_LIMITS.maxConversationPageSize) {
      return {
        ok: false,
        fields: { limit: [`Must be an integer between 1 and ${MESSAGING_LIMITS.maxConversationPageSize}`] },
      };
    }
  }
  const rawCursor = url.searchParams.get("cursor");
  if (rawCursor === null) return { ok: true, value: { limit, cursor: null } };
  const cursor = decodeCursor(rawCursor);
  if (!cursor) return { ok: false, fields: { cursor: ["Not a cursor this route returned"] } };
  return { ok: true, value: { limit, cursor } };
}

/** GET /v1/organizations/{org}/conversations: the caller's conversations, newest first, with their current members. */
export async function handleListConversations(
  env: Env,
  requestId: string,
  actor: ActorContext,
  orgId: string,
  url: URL,
): Promise<Response> {
  const page = parsePage(url);
  if (!page.ok) return validationError(requestId, page.fields);
  if (bindingsMissing(env)) return unavailable(requestId);

  const executor = createSqlExecutor(env.PLATFORM_DB!);
  try {
    const [authorized, result] = await Promise.all([
      authorizeMember(env, actor, orgId, requestId),
      createConversationRepository(executor).listConversationsForMember(orgId, actor.subjectId, page.value),
    ]);
    if (!authorized.ok) return authorized.response;
    if (!result.ok) return conversationError(result.error, requestId);

    const body: ListConversationsResponse = { conversations: result.value.items.map(toPublicConversation) };
    return listResponse(body, requestId, result.value.nextCursor ? encodeCursor(result.value.nextCursor) : null);
  } finally {
    await executor.dispose();
  }
}

/** GET /v1/organizations/{org}/conversations/{cnv} */
export async function handleGetConversation(
  env: Env,
  requestId: string,
  actor: ActorContext,
  orgId: string,
  conversationId: string,
): Promise<Response> {
  if (bindingsMissing(env)) return unavailable(requestId);

  const executor = createSqlExecutor(env.PLATFORM_DB!);
  try {
    const [authorized, result] = await Promise.all([
      authorizeMember(env, actor, orgId, requestId),
      createConversationRepository(executor).getConversationForMember(orgId, conversationId, actor.subjectId),
    ]);
    if (!authorized.ok) return authorized.response;
    if (!result.ok) return conversationError(result.error, requestId);

    const body: ConversationResponse = { conversation: toPublicConversation(result.value) };
    return successResponse(body, requestId);
  } finally {
    await executor.dispose();
  }
}

/**
 * PUT /v1/organizations/{org}/conversations/{cnv}/members
 *
 * A group's admin adds and removes; anyone may remove themselves. The server
 * changes the list and nothing else: telling the group, and rotating its
 * sender keys after a removal, is the clients' work (UP4).
 */
export async function handleUpdateConversationMembers(
  request: Request,
  env: Env,
  requestId: string,
  actor: ActorContext,
  orgId: string,
  conversationId: string,
): Promise<Response> {
  const parsed = await readJsonBody(request);
  if (!parsed.ok) return bodyError(parsed.reason, requestId);
  const valid = validateUpdateMembers(parsed.body);
  if (!valid.ok) return validationError(requestId, valid.fields);
  const { add, remove } = valid.value;

  if (bindingsMissing(env)) return unavailable(requestId);
  const authorized = await authorizeMember(env, actor, orgId, requestId);
  if (!authorized.ok) return authorized.response;

  const executor = createSqlExecutor(env.PLATFORM_DB!);
  try {
    const repository = createConversationRepository(executor);

    // Whether the caller may touch this conversation at all comes first, so
    // that someone outside it learns nothing from the checks that follow.
    const existing = await repository.getConversationForMember(orgId, conversationId, actor.subjectId);
    if (!existing.ok) return conversationError(existing.error, requestId);

    if (add.length > 0 && existing.value.conversation.kind === "group") {
      const active = await activeMembersAmong(env, add, orgId, requestId);
      if (!active) return unavailable(requestId);
      if (active.size !== add.length) {
        return validationError(requestId, { add: ["Every id must name an active member of this workspace"] });
      }
    }

    const now = new Date();
    const result = await repository.updateConversationMembers({
      orgId,
      conversationId,
      actorId: actor.subjectId,
      add,
      remove,
      maxMembers: MESSAGING_LIMITS.maxConversationMembers,
      now,
    });
    if (!result.ok) return conversationError(result.error, requestId);

    const { added, removed, promoted } = result.value;
    if (added.length > 0) {
      await recordConversationEvent(executor, {
        type: "conversation.member_added",
        orgId,
        actor,
        conversationId,
        requestId,
        occurredAt: now,
        description: `${added.length} member(s) added to a group conversation`,
        payload: { userIds: added, memberCount: result.value.members.length },
      });
    }
    if (removed.length > 0) {
      await recordConversationEvent(executor, {
        type: "conversation.member_removed",
        orgId,
        actor,
        conversationId,
        requestId,
        occurredAt: now,
        description: `${removed.length} member(s) removed from a group conversation`,
        payload: {
          userIds: removed,
          left: removed.includes(actor.subjectId),
          promotedToAdmin: promoted,
          memberCount: result.value.members.length,
        },
      });
    }

    const body: ConversationResponse = { conversation: toPublicConversation(result.value) };
    return successResponse(body, requestId);
  } finally {
    await executor.dispose();
  }
}
