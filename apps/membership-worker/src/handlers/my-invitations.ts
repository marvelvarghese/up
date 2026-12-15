import type { Env } from "../env.js";
import type { MembershipRepository, OrganizationInvitation } from "@saas/db/membership";
import type { EventsRepository } from "@saas/db/events";
import {
  highestOrganizationRole,
  directoryDisplayName,
  type AcceptMyInvitationResponse,
  type DeclineMyInvitationResponse,
  type InvitationUnavailableReason,
  type ListMyInvitationsResponse,
} from "@saas/contracts/people";
import { asUuid } from "@saas/db/ids";
import { createSqlExecutor } from "@saas/db/d1";
import { createMembershipRepository } from "@saas/db/membership";
import { createEventsRepository } from "@saas/db/events";
import {
  enqueueNotification,
  buildIdempotencyKey,
  type EnqueueNotificationResult,
} from "@saas/notifications-client";
import { fetchUserPhones, fetchUsersByIds, type UsersByIdResult } from "../identity-client.js";
import { isPhonePlaceholderEmail, phoneInvitationAddress } from "@saas/contracts/auth";
import { successResponse, errorResponse } from "../http.js";
import { orgPublicId, invitationPublicId, memberPublicId, parseInvitationPublicId } from "../ids.js";

/**
 * The invitations addressed to me (up-messenger UP-6):
 *
 *   GET  /v1/invitations/mine
 *   POST /v1/invitations/{id}/accept
 *   POST /v1/invitations/{id}/decline
 *
 * "Me" is the signed-in account, and what ties an invitation to it is the
 * account's email. Every account's email is VERIFIED: identity-worker creates
 * or links an account only after an emailed code was entered, or after an
 * OAuth provider vouched for the address. So a session for a@x.com is proof of
 * holding a@x.com's mailbox, which is all the emailed token ever proved. These
 * routes therefore need no token.
 *
 * The email is compared the way the baseline normalises one everywhere:
 * trimmed and lower-cased (`email_lower` on both tables).
 *
 * Nothing here trusts the request for WHO is asking: api-edge resolves the
 * session and sets `x-actor-subject-id`, `x-actor-subject-type` and
 * `x-actor-email` itself. API keys are refused: an invitation is for a person.
 *
 * An invitation that is not addressed to the caller does not exist as far as
 * the caller can tell: unknown id and someone else's id are the same 404.
 */

export interface InvitationActor {
  subjectId: string;
  subjectType: string;
  /** The account's verified email, as api-edge forwarded it; empty for an API key. */
  email: string;
}

type RepoSlice = Pick<
  MembershipRepository,
  | "listPendingInvitationsForEmail"
  | "getInvitationForRecipient"
  | "acceptInvitationById"
  | "declineInvitation"
  | "getMemberBySubject"
  | "listRoleAssignments"
>;

export interface MyInvitationsDeps {
  repo: RepoSlice;
  eventsRepo?: Pick<EventsRepository, "appendEventWithAudit">;
  fetchUsers?: (userIds: string[]) => Promise<UsersByIdResult>;
  enqueueNotification?: (
    env: { NOTIFICATIONS_WORKER?: Fetcher },
    ctx: { internalActor: string; actorSubjectType: string; actorSubjectId: string; requestId: string },
    request: Parameters<typeof enqueueNotification>[2],
  ) => Promise<EnqueueNotificationResult>;
  now?: () => Date;
  generateId?: () => string;
  /** The caller's verified numbers (up-phone PH-4); defaults to asking identity. */
  fetchPhones?: (userId: string) => Promise<string[]>;
}

/**
 * Every address an invitation to the caller can be filed under: their email,
 * and `<number>@phone.up.invalid` for each verified number (up-phone PH-4).
 */
async function recipientAddresses(
  env: Env,
  requestId: string,
  actor: InvitationActor,
  emailLower: string,
  deps?: MyInvitationsDeps,
): Promise<string[]> {
  const fetchPhones = deps?.fetchPhones ?? ((id: string) => fetchUserPhones(env.IDENTITY_WORKER, id, requestId));
  const phones = deps && !deps.fetchPhones ? [] : await fetchPhones(actor.subjectId);
  return [emailLower, ...phones.map(phoneInvitationAddress)];
}

/** The invitation, if it is addressed to one of the caller's addresses, and which one. */
async function findForRecipient(
  repo: RepoSlice,
  invitationUuid: string,
  addresses: string[],
): Promise<{ found: Awaited<ReturnType<RepoSlice["getInvitationForRecipient"]>>; address: string }> {
  let last: Awaited<ReturnType<RepoSlice["getInvitationForRecipient"]>> | null = null;
  for (const address of addresses) {
    const found = await repo.getInvitationForRecipient(invitationUuid, address);
    if (found.ok || found.error.kind !== "not_found") return { found, address };
    last = found;
  }
  return { found: last!, address: addresses[0]! };
}

/** Shown when the inviter's account cannot be named (an API key, or identity is unreachable). */
const UNNAMED_INVITER = "A workspace admin";

function randomHex(bytes: number): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  let hex = "";
  for (let i = 0; i < buf.length; i++) {
    hex += buf[i]!.toString(16).padStart(2, "0");
  }
  return hex;
}

/** The caller's normalised email, or the response that refuses them. */
function requirePerson(actor: InvitationActor, requestId: string): { emailLower: string } | { refuse: Response } {
  if (actor.subjectType !== "user") {
    return { refuse: errorResponse("forbidden", "API keys cannot use invitations", 403, requestId) };
  }
  const emailLower = actor.email.trim().toLowerCase();
  if (!emailLower) {
    return { refuse: errorResponse("unauthenticated", "Authentication required", 401, requestId) };
  }
  return { emailLower };
}

function unavailable(reason: InvitationUnavailableReason, message: string, requestId: string): Response {
  return errorResponse("precondition_failed", message, 412, requestId, { reason });
}

/** Audit entries are written after the change they describe; a lost one is logged, ids only. */
async function appendAudit(
  events: Pick<EventsRepository, "appendEventWithAudit"> | null,
  input: Parameters<EventsRepository["appendEventWithAudit"]>[0],
): Promise<void> {
  if (!events) return;
  try {
    const result = await events.appendEventWithAudit(input);
    if (!result.ok) {
      console.error("[membership-worker] audit append failed", { type: input.event.type, subjectId: input.event.subjectId });
    }
  } catch {
    console.error("[membership-worker] audit append failed", { type: input.event.type, subjectId: input.event.subjectId });
  }
}

// ── GET /v1/invitations/mine ────────────────────────────────

export async function handleListMyInvitations(
  env: Env,
  requestId: string,
  actor: InvitationActor,
  deps?: MyInvitationsDeps,
): Promise<Response> {
  const person = requirePerson(actor, requestId);
  if ("refuse" in person) return person.refuse;

  if (!deps && !env.PLATFORM_DB) {
    return errorResponse("internal_error", "Database not configured", 503, requestId);
  }

  const now = deps?.now ? deps.now() : new Date();
  const executor = deps ? null : createSqlExecutor(env.PLATFORM_DB!);
  try {
    const repo = deps ? deps.repo : createMembershipRepository(executor!);
    const addresses = await recipientAddresses(env, requestId, actor, person.emailLower, deps);
    type Pending = Extract<Awaited<ReturnType<RepoSlice["listPendingInvitationsForEmail"]>>, { ok: true }>["value"];
    const rows: Pending = [];
    const seen = new Set<string>();
    for (const address of addresses) {
      const listed = await repo.listPendingInvitationsForEmail(address, actor.subjectId, now);
      if (!listed.ok) {
        return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
      }
      for (const row of listed.value) {
        if (seen.has(row.invitation.id)) continue;
        seen.add(row.invitation.id);
        rows.push(row);
      }
    }
    const result = { ok: true as const, value: rows };

    // Who invited me, by name: one call for every inviter on the list. If
    // identity cannot answer, the invitations are still shown, unsigned: a
    // missing name must not hide an invitation.
    const inviterIds = result.value.map((row) => row.invitation.invitedBy).filter((id) => id.startsWith("usr_"));
    const fetchUsers =
      deps?.fetchUsers ?? ((ids: string[]) => fetchUsersByIds(env.IDENTITY_WORKER, ids, requestId));
    const inviters = inviterIds.length > 0 ? await fetchUsers(inviterIds) : ({ ok: true, users: new Map() } as const);

    const invitations = result.value.map(({ invitation, organization }) => {
      const inviter = inviters.ok ? inviters.users.get(invitation.invitedBy) : undefined;
      return {
        id: invitationPublicId(invitation.id),
        organization: { id: orgPublicId(organization.id), name: organization.name },
        role: invitation.role,
        invitedBy: {
          displayName: inviter ? directoryDisplayName(inviter.displayName, inviter.email) : UNNAMED_INVITER,
        },
        expiresAt: invitation.expiresAt.toISOString(),
      };
    });

    return successResponse<ListMyInvitationsResponse>({ invitations }, requestId, 200);
  } catch {
    return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
  } finally {
    if (executor) await executor.dispose();
  }
}

// ── POST /v1/invitations/{id}/accept ────────────────────────

/**
 * The answer for an invitation that is already accepted: the membership it
 * produced, if the caller still holds it. This is what makes accepting
 * idempotent: a second accept, a retry after a lost response, and a double
 * tap all land here and get the same 200.
 */
async function alreadyAccepted(
  repo: RepoSlice,
  invitation: OrganizationInvitation,
  organization: { id: string; name: string },
  actor: InvitationActor,
  requestId: string,
): Promise<Response> {
  const orgUuid = asUuid(invitation.orgId);
  const member = await repo.getMemberBySubject(orgUuid, actor.subjectId);
  if (!member.ok || member.value.status !== "active") {
    // Accepted once, and the membership it gave has since ended. An invitation
    // is good for one joining; coming back takes a new one.
    return unavailable("invitation_used", "This invitation has already been used", requestId);
  }
  const roles = await repo.listRoleAssignments(orgUuid, actor.subjectId);
  const held = roles.ok ? roles.value.filter((r) => r.scopeKind === "organization").map((r) => r.role) : [];
  return successResponse<AcceptMyInvitationResponse>(
    {
      invitation: { id: invitationPublicId(invitation.id), status: "accepted" },
      organization: { id: orgPublicId(organization.id), name: organization.name },
      membership: {
        id: memberPublicId(member.value.id),
        role: highestOrganizationRole(held) ?? invitation.role,
        joinedAt: member.value.createdAt.toISOString(),
        status: member.value.status,
      },
    },
    requestId,
    200,
  );
}

export async function handleAcceptMyInvitation(
  env: Env,
  requestId: string,
  actor: InvitationActor,
  invitationIdParam: string,
  deps?: MyInvitationsDeps,
): Promise<Response> {
  const person = requirePerson(actor, requestId);
  if ("refuse" in person) return person.refuse;

  const invitationUuid = parseInvitationPublicId(invitationIdParam);
  if (!invitationUuid) {
    return errorResponse("not_found", "Invitation not found", 404, requestId);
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

    // Mine, or not there at all.
    const addresses = await recipientAddresses(env, requestId, actor, person.emailLower, deps);
    const { found, address } = await findForRecipient(repo, invitationUuid, addresses);
    if (!found.ok) {
      if (found.error.kind === "not_found") {
        return errorResponse("not_found", "Invitation not found", 404, requestId);
      }
      return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
    }
    const { invitation, organization } = found.value;
    if (organization.status !== "active") {
      return errorResponse("not_found", "Invitation not found", 404, requestId);
    }

    // The caller is the person the invitation was sent to, so they are told
    // plainly why it no longer works. (A stranger never gets this far.)
    if (invitation.acceptedAt !== null) {
      return alreadyAccepted(repo, invitation, organization, actor, requestId);
    }
    if (invitation.revokedAt !== null) {
      return unavailable("invitation_revoked", "This invitation was withdrawn", requestId);
    }
    if (invitation.expiresAt < now) {
      return unavailable("invitation_expired", "This invitation has expired", requestId);
    }

    // The same transition the token path makes, through the same repository
    // code: expiry, revocation and single use are re-checked inside the
    // statement that accepts, not only in the reads above.
    const accepted = await repo.acceptInvitationById({
      invitationId: invitationUuid,
      emailLower: address,
      memberId: crypto.randomUUID(),
      roleAssignmentId: crypto.randomUUID(),
      subjectId: actor.subjectId,
      subjectType: actor.subjectType,
      acceptedAt: now,
    });

    if (!accepted.ok) {
      switch (accepted.error.kind) {
        case "already_accepted": {
          // Lost a race with our own retry: answer as the winner did.
          const again = await repo.getInvitationForRecipient(invitationUuid, address);
          if (again.ok) return alreadyAccepted(repo, again.value.invitation, again.value.organization, actor, requestId);
          return errorResponse("not_found", "Invitation not found", 404, requestId);
        }
        case "revoked":
          return unavailable("invitation_revoked", "This invitation was withdrawn", requestId);
        case "expired":
          return unavailable("invitation_expired", "This invitation has expired", requestId);
        case "not_found":
          return errorResponse("not_found", "Invitation not found", 404, requestId);
        case "conflict":
          // Already an active member by some other road; the invitation is
          // left pending and untouched.
          return errorResponse("conflict", "Already a member of this workspace", 409, requestId);
        default:
          return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
      }
    }

    const { invitation: inv, member, roleAssignment } = accepted.value;
    const orgUuid = asUuid(inv.orgId);

    await appendAudit(events, {
      event: {
        id: genId(),
        type: "invite.accepted",
        version: 1,
        source: "membership-worker",
        occurredAt: now,
        actorType: actor.subjectType,
        actorId: actor.subjectId,
        orgId: orgUuid,
        subjectKind: "invitation",
        subjectId: inv.id,
        requestId,
        payload: {
          invitationId: invitationPublicId(inv.id),
          role: inv.role,
          memberId: memberPublicId(member.id),
          via: "signed_in",
        },
      },
      audit: {
        id: genId(),
        category: "membership",
        description: `Invitation ${invitationPublicId(inv.id)} accepted`,
      },
    });

    // The same best-effort "you have joined" email the token path sends; it
    // carries ids and a role, nothing secret.
    const enqueue = deps ? deps.enqueueNotification : enqueueNotification;
    // A phone-only account's email is a placeholder no inbox has (up-phone).
    if (enqueue && !isPhonePlaceholderEmail(person.emailLower)) {
      await enqueue(
        env,
        {
          internalActor: "membership-worker",
          actorSubjectType: actor.subjectType,
          actorSubjectId: actor.subjectId,
          requestId,
        },
        {
          orgId: orgUuid,
          category: "invitation",
          templateKey: "invitation.accepted",
          templateData: {
            invitationId: invitationPublicId(inv.id),
            role: inv.role,
            memberId: memberPublicId(member.id),
            orgId: orgPublicId(orgUuid),
          },
          recipient: { channel: "email", address: person.emailLower },
          idempotencyKey: buildIdempotencyKey(
            "invitation.accepted",
            invitationPublicId(inv.id),
            memberPublicId(member.id),
          ),
          correlationId: requestId,
        },
      );
    }

    return successResponse<AcceptMyInvitationResponse>(
      {
        invitation: { id: invitationPublicId(inv.id), status: "accepted" },
        organization: { id: orgPublicId(organization.id), name: organization.name },
        membership: {
          id: memberPublicId(member.id),
          role: roleAssignment.role,
          joinedAt: member.createdAt.toISOString(),
          status: member.status,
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

// ── POST /v1/invitations/{id}/decline ───────────────────────

export async function handleDeclineMyInvitation(
  env: Env,
  requestId: string,
  actor: InvitationActor,
  invitationIdParam: string,
  deps?: MyInvitationsDeps,
): Promise<Response> {
  const person = requirePerson(actor, requestId);
  if ("refuse" in person) return person.refuse;

  const invitationUuid = parseInvitationPublicId(invitationIdParam);
  if (!invitationUuid) {
    return errorResponse("not_found", "Invitation not found", 404, requestId);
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

    const addresses = await recipientAddresses(env, requestId, actor, person.emailLower, deps);
    const { found, address } = await findForRecipient(repo, invitationUuid, addresses);
    if (!found.ok) {
      if (found.error.kind === "not_found") {
        return errorResponse("not_found", "Invitation not found", 404, requestId);
      }
      return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
    }
    const { invitation } = found.value;
    const declined: DeclineMyInvitationResponse = {
      invitation: { id: invitationPublicId(invitation.id), status: "declined" },
    };

    if (invitation.acceptedAt !== null) {
      // Too late to decline: it was accepted. Leaving the workspace is the
      // way out (DELETE …/members/me).
      return errorResponse("conflict", "This invitation was already accepted", 409, requestId);
    }
    if (invitation.revokedAt !== null) {
      // Already gone, by the caller's own earlier decline or by an admin.
      // Declining again changes nothing and is not an error.
      return successResponse(declined, requestId, 200);
    }

    const result = await repo.declineInvitation(invitationUuid, address, now);
    if (!result.ok) {
      if (result.error.kind === "not_found") {
        // Changed under us between the read and the write: it is no longer
        // pending either way, which is what the caller asked for unless it was
        // accepted meanwhile.
        const again = await repo.getInvitationForRecipient(invitationUuid, address);
        if (again.ok && again.value.invitation.acceptedAt !== null) {
          return errorResponse("conflict", "This invitation was already accepted", 409, requestId);
        }
        return successResponse(declined, requestId, 200);
      }
      return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
    }

    await appendAudit(events, {
      event: {
        id: genId(),
        type: "invite.declined",
        version: 1,
        source: "membership-worker",
        occurredAt: now,
        actorType: actor.subjectType,
        actorId: actor.subjectId,
        orgId: asUuid(result.value.orgId),
        subjectKind: "invitation",
        subjectId: result.value.id,
        requestId,
        payload: { invitationId: invitationPublicId(result.value.id), role: result.value.role },
      },
      audit: {
        id: genId(),
        category: "membership",
        description: `Invitation ${invitationPublicId(result.value.id)} declined by the invited person`,
      },
    });

    return successResponse(declined, requestId, 200);
  } catch {
    return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
  } finally {
    if (executor) await executor.dispose();
  }
}
