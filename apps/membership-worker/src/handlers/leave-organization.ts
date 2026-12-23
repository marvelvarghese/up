import type { Env } from "../env.js";
import type { ActorContext } from "../router.js";
import type { MembershipRepository } from "@saas/db/membership";
import type { EventsRepository } from "@saas/db/events";
import type { LeaveOrganizationResponse } from "@saas/contracts/people";
import { createSqlExecutor } from "@saas/db/d1";
import { createMembershipRepository } from "@saas/db/membership";
import { createEventsRepository } from "@saas/db/events";
import { successResponse, errorResponse } from "../http.js";
import { endMessagingForRemovedMember } from "../messaging-client.js";
import { parseOrgPublicId, memberPublicId } from "../ids.js";

/**
 * DELETE /v1/organizations/{org}/members/me — leave a workspace (up-messenger
 * UP-6).
 *
 * Any member may leave, whatever their role, except the last owner: a
 * workspace must always have someone who can run it. That one is told to hand
 * ownership over first (422, as the admin's remove route answers).
 *
 * Leaving asks nobody's permission, so there is no policy action behind it:
 * the only question is "are you an active member here", and a caller who is
 * not gets the same 404 a workspace that does not exist gets.
 *
 * It keeps the invariants the admin's remove route keeps: the member row goes
 * to `removed`, every role the member held in the workspace is revoked, and a
 * `membership.removed` event is recorded. Here the first two happen in ONE
 * atomic batch with the last-owner rule inside the removing statement
 * (packages/db `leaveOrganization`), so two owners leaving at the same moment
 * cannot leave the workspace with none.
 *
 * Someone who left can come back by accepting a new invitation.
 */

export interface LeaveOrganizationDeps {
  repo: Pick<
    MembershipRepository,
    "getMemberBySubject" | "leaveOrganization" | "listRoleAssignments" | "countActiveOwners"
  >;
  eventsRepo?: Pick<EventsRepository, "appendEventWithAudit">;
  now?: () => Date;
  generateId?: () => string;
}

function randomHex(bytes: number): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  let hex = "";
  for (let i = 0; i < buf.length; i++) {
    hex += buf[i]!.toString(16).padStart(2, "0");
  }
  return hex;
}

export async function handleLeaveOrganization(
  env: Env,
  requestId: string,
  actor: ActorContext,
  orgIdParam: string,
  deps?: LeaveOrganizationDeps,
): Promise<Response> {
  const orgUuid = parseOrgPublicId(orgIdParam);
  if (!orgUuid) {
    return errorResponse("not_found", "Organization not found", 404, requestId);
  }

  // "Me" is a person. An API key is bound to a workspace by its admins and is
  // revoked by them (DELETE …/api-keys/{id}); it does not walk out.
  if (actor.subjectType !== "user") {
    return errorResponse("forbidden", "API keys cannot leave a workspace", 403, requestId);
  }

  if (!deps && !env.PLATFORM_DB) {
    return errorResponse("internal_error", "Database not configured", 503, requestId);
  }

  const now = deps?.now ? deps.now() : new Date();
  const genId = deps?.generateId ?? (() => randomHex(16));
  const executor = deps ? null : createSqlExecutor(env.PLATFORM_DB!);
  try {
    const repo = deps ? deps.repo : createMembershipRepository(executor!);
    const events = deps ? (deps.eventsRepo ?? null) : createEventsRepository(executor!);

    const current = await repo.getMemberBySubject(orgUuid, actor.subjectId);
    if (!current.ok) {
      if (current.error.kind === "not_found") {
        return errorResponse("not_found", "Organization not found", 404, requestId);
      }
      return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
    }
    if (current.value.status !== "active") {
      return errorResponse("not_found", "Organization not found", 404, requestId);
    }

    const left = await repo.leaveOrganization(orgUuid, actor.subjectId, now);
    if (!left.ok) {
      if (left.error.kind !== "not_found") {
        return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
      }
      // Nothing changed. Either this is the last owner, or the member was
      // removed by someone else a moment ago. Find out which, to say so.
      const [roles, owners] = await Promise.all([
        repo.listRoleAssignments(orgUuid, actor.subjectId),
        repo.countActiveOwners(orgUuid),
      ]);
      const isOwner =
        roles.ok && roles.value.some((r) => r.scopeKind === "organization" && r.role === "owner");
      if (isOwner && owners.ok && owners.value <= 1) {
        return errorResponse(
          "precondition_failed",
          "The last owner cannot leave. Make someone else an owner first.",
          422,
          requestId,
          { reason: "last_owner" },
        );
      }
      return errorResponse("not_found", "Organization not found", 404, requestId);
    }

    const { member, revokedRoles } = left.value;
    const previousRoles = revokedRoles.filter((r) => r.scopeKind === "organization").map((r) => r.role);

    // The same event the admin's remove route records, so anything that
    // follows membership (audit, webhooks) sees one kind of ending. `reason`
    // tells the two apart. Written after the change; a lost entry is logged.
    if (events) {
      try {
        const eventResult = await events.appendEventWithAudit({
          event: {
            id: genId(),
            type: "membership.removed",
            version: 1,
            source: "membership-worker",
            occurredAt: now,
            actorType: actor.subjectType,
            actorId: actor.subjectId,
            orgId: orgUuid,
            subjectKind: "member",
            subjectId: member.id,
            requestId,
            payload: {
              memberId: memberPublicId(member.id),
              previousRoles,
              revokedRoleCount: revokedRoles.length,
              reason: "left",
            },
          },
          audit: {
            id: genId(),
            category: "membership",
            description: `Member ${memberPublicId(member.id)} left the organization`,
          },
        });
        if (!eventResult.ok) {
          console.error("[membership-worker] audit append failed", { type: "membership.removed", subjectId: member.id });
        }
      } catch {
        console.error("[membership-worker] audit append failed", { type: "membership.removed", subjectId: member.id });
      }
    }

    // They are out: their messaging in this workspace ends with it.
    await endMessagingForRemovedMember(env, orgUuid, member, requestId);

    return successResponse<LeaveOrganizationResponse>(
      {
        member: {
          id: memberPublicId(member.id),
          subjectType: member.subjectType,
          subjectId: member.subjectId,
          status: "removed",
          joinedAt: member.createdAt.toISOString(),
          roles: [],
        },
      },
      requestId,
      200,
    );
  } catch {
    return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
  } finally {
    if (executor) await executor.dispose();
  }
}
