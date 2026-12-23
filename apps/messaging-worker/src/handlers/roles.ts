import type { ConversationResponse } from "@saas/contracts/messaging";
import { MESSAGING_ERROR_CODES } from "@saas/contracts/messaging";
import { createSqlExecutor } from "@saas/db/d1";
import { createConversationRepository, createConversationRoleRepository, type ConversationRoleError } from "@saas/db/messaging";
import type { Env } from "../env.js";
import type { ActorContext } from "../router.js";
import { authorizeMember } from "../authz.js";
import { recordConversationEvent } from "../audit.js";
import { errorResponse, successResponse, validationError } from "../http.js";
import { toPublicConversation } from "../mappers.js";
import { readJsonBody, validateUpdateRoles } from "../validation.js";
import { bindingsMissing, bodyError, conversationError, unavailable } from "./shared.js";

function roleError(error: ConversationRoleError, requestId: string): Response {
  switch (error.kind) {
    case "not_found":
    case "direct_immutable":
    case "internal":
      return conversationError(error, requestId);
    case "forbidden":
      return errorResponse("forbidden", "Only an admin of the group can change who its admins are.", 403, requestId);
    case "not_a_member":
      return validationError(requestId, { body: ["Every id must name a current member of the group"] });
    case "last_admin":
      return errorResponse(
        MESSAGING_ERROR_CODES.LAST_ADMIN,
        "A group keeps at least one admin. Make someone else an admin in the same request.",
        409,
        requestId,
      );
  }
}

/**
 * PUT /v1/organizations/{org}/conversations/{cnv}/roles (up-groups GR-1)
 *
 * An admin of a group makes members admins and admins plain members, their
 * own role included. The server changes the roles and nothing else: telling
 * the group is the clients' work, and what a role allows inside the
 * encrypted group is theirs to hold each other to. A caller who is not in
 * the conversation gets the same 404 as for an id that names nothing.
 */
export async function handleUpdateConversationRoles(
  request: Request,
  env: Env,
  requestId: string,
  actor: ActorContext,
  orgId: string,
  conversationId: string,
): Promise<Response> {
  const parsed = await readJsonBody(request);
  if (!parsed.ok) return bodyError(parsed.reason, requestId);
  const valid = validateUpdateRoles(parsed.body);
  if (!valid.ok) return validationError(requestId, valid.fields);
  const { promote, demote } = valid.value;

  if (bindingsMissing(env)) return unavailable(requestId);
  const authorized = await authorizeMember(env, actor, orgId, requestId);
  if (!authorized.ok) return authorized.response;

  const executor = createSqlExecutor(env.PLATFORM_DB!);
  try {
    // Whether the caller may touch this conversation at all comes first, so
    // that someone outside it learns nothing from the checks that follow.
    const existing = await createConversationRepository(executor).getConversationForMember(orgId, conversationId, actor.subjectId);
    if (!existing.ok) return conversationError(existing.error, requestId);

    const now = new Date();
    const result = await createConversationRoleRepository(executor).updateRoles({
      orgId,
      conversationId,
      actorId: actor.subjectId,
      promote,
      demote,
    });
    if (!result.ok) return roleError(result.error, requestId);

    const { promoted, demoted } = result.value;
    if (promoted.length > 0 || demoted.length > 0) {
      await recordConversationEvent(executor, {
        type: "conversation.roles_changed",
        orgId,
        actor,
        conversationId,
        requestId,
        occurredAt: now,
        description: "Admins of a group conversation changed",
        payload: { promoted, demoted },
      });
    }

    const body: ConversationResponse = { conversation: toPublicConversation(result.value) };
    return successResponse(body, requestId);
  } finally {
    await executor.dispose();
  }
}
