import type { MembershipFact, PolicyResource } from "@saas/contracts/policy";
import type { Env } from "./env.js";
import type { ActorContext } from "./router.js";
import { fetchActiveMembers, fetchAuthorizationContext } from "./membership-client.js";
import { authorizeViaPolicy } from "./policy-client.js";
import { errorResponse } from "./http.js";

/** The one policy action behind every messaging route (packages/policy-engine). */
export const MESSAGING_ACTION = "organization.messaging.use";

export type Authorized = { ok: true } | { ok: false; response: Response };

/**
 * The gate on every route: the caller is a signed-in person and a member of
 * the workspace, as membership-worker reports and policy-worker decides.
 *
 * A caller who is not a member gets the same 404 as a workspace that does not
 * exist, so the route never confirms that an organization id is real.
 */
export async function authorizeMember(
  env: Env,
  actor: ActorContext,
  orgId: string,
  requestId: string,
): Promise<Authorized> {
  // Devices belong to people. An API key (service principal) has no browser,
  // no identity key and nothing to say here.
  if (actor.subjectType !== "user") {
    return {
      ok: false,
      response: errorResponse("forbidden", "Messaging is available to signed-in members only", 403, requestId),
    };
  }

  const context = await fetchAuthorizationContext(
    env.MEMBERSHIP_WORKER!,
    actor.subjectId,
    actor.subjectType,
    orgId,
    requestId,
  );
  if (!context.ok) {
    return { ok: false, response: errorResponse("not_found", "Not found", 404, requestId) };
  }

  const resource: PolicyResource = { kind: "organization", id: orgId, orgId };
  const decision = await authorizeViaPolicy(
    env.POLICY_WORKER!,
    actor.subjectId,
    actor.subjectType,
    MESSAGING_ACTION,
    resource,
    context.memberships,
    requestId,
  );
  if (!decision.allow) {
    return { ok: false, response: errorResponse("not_found", "Not found", 404, requestId) };
  }
  return { ok: true };
}

/** What a workspace's owners hold and nobody else does: reading and resolving members' reports (up-safety SF-2). */
export const REPORTS_REVIEW_ACTION = "organization.messaging.reports.review";

/**
 * The gate on the owners' report routes: a member of the workspace (anyone
 * else gets the usual 404) who may review reports (a member who may not gets
 * 403: they already know the workspace exists).
 */
export async function authorizeReportReviewer(env: Env, actor: ActorContext, orgId: string, requestId: string): Promise<Authorized> {
  const member = await authorizeMember(env, actor, orgId, requestId);
  if (!member.ok) return member;
  const context = await fetchAuthorizationContext(env.MEMBERSHIP_WORKER!, actor.subjectId, actor.subjectType, orgId, requestId);
  if (!context.ok) return { ok: false, response: errorResponse("not_found", "Not found", 404, requestId) };
  const resource: PolicyResource = { kind: "organization", id: orgId, orgId };
  const decision = await authorizeViaPolicy(
    env.POLICY_WORKER!,
    actor.subjectId,
    actor.subjectType,
    REPORTS_REVIEW_ACTION,
    resource,
    context.memberships,
    requestId,
  );
  if (!decision.allow) {
    return { ok: false, response: errorResponse("forbidden", "Only the workspace's owners can review reports", 403, requestId) };
  }
  return { ok: true };
}

function isOrganizationRole(fact: MembershipFact, orgId: string): boolean {
  return fact.kind === "role_assignment" && fact.scope.kind === "organization" && fact.scope.orgId === orgId;
}

export type MembershipStatus = "active" | "inactive" | "unknown";

/**
 * Is `userId` an active member of the workspace? Removing a member revokes
 * their role assignments, so a live organization-scoped role is membership.
 * `unknown` means membership-worker could not be asked: the caller decides
 * whether that reads as "no" (a bundle fetch) or as "try again" (a send, where
 * guessing would change who a message goes to).
 */
export async function membershipStatus(
  env: Env,
  userId: string,
  orgId: string,
  requestId: string,
): Promise<MembershipStatus> {
  const context = await fetchAuthorizationContext(env.MEMBERSHIP_WORKER!, userId, "user", orgId, requestId);
  if (!context.ok) return "unknown";
  return context.memberships.some((fact) => isOrganizationRole(fact, orgId)) ? "active" : "inactive";
}

/**
 * `membershipStatus` where any failure to find out reads as "no": the bundle
 * route then answers 404, which is also what a member of another workspace
 * gets.
 */
export async function isActiveMember(env: Env, userId: string, orgId: string, requestId: string): Promise<boolean> {
  return (await membershipStatus(env, userId, orgId, requestId)) === "active";
}

/**
 * Which of `userIds` are active members of the workspace. `null` when
 * membership-worker could not be asked.
 *
 * ONE CALL, whatever the number of ids: membership-worker's internal
 * `POST /v1/internal/membership/active-members` answers for the whole set in
 * one statement (up-messenger UP-9). Until UP-9 this asked
 * `authorization-context` once per member: one call for a direct
 * conversation's send, ninety-nine for the largest group's.
 */
export async function activeMembersAmong(
  env: Env,
  userIds: string[],
  orgId: string,
  requestId: string,
): Promise<Set<string> | null> {
  const unique = [...new Set(userIds)];
  if (unique.length === 0) return new Set();
  const result = await fetchActiveMembers(env.MEMBERSHIP_WORKER!, orgId, unique, requestId);
  if (!result.ok) return null;
  return new Set(unique.filter((userId) => result.members.has(userId)));
}
