// People (up-messenger UP-6): the wire types for the parts of a workspace an
// ordinary member touches. Who is here (the directory), the invitations
// addressed to me, and leaving.
//
// The baseline's admin views (`GET …/members`, `GET …/invitations`) live in
// ./membership.ts and are unchanged; they answer owners and admins, by subject
// id. These answer every member, by name.

import type { PublicMember } from "./membership.js";

// ── The directory ───────────────────────────────────────────

/** One person in a workspace, as every other member of it may see them. */
export interface DirectoryMember {
  /** The account's public id (`usr_…`): the id messaging addresses a member by. */
  userId: string;
  /** The name they chose, or the part of their email before the `@`. */
  displayName: string;
  email: string;
  /** Their organization role; the highest one if they hold several. */
  role: string;
  joinedAt: string;
}

/** `GET /v1/organizations/{org}/directory`, sorted by display name. */
export interface ListDirectoryResponse {
  members: DirectoryMember[];
}

/** The most members one directory page carries, and the default page. */
export const DIRECTORY_PAGE_MAX = 100;

/**
 * The name the directory shows for a person: the display name from their
 * profile, or the local part of their email when they have not set one.
 */
export function directoryDisplayName(displayName: string | null | undefined, email: string): string {
  const chosen = displayName?.trim();
  if (chosen) return chosen;
  const local = email.split("@")[0]?.trim();
  return local || email;
}

/**
 * Organization roles from most to least authority. A member normally holds
 * one; where they hold several the directory shows the first of these.
 */
export const DIRECTORY_ROLE_ORDER = ["owner", "admin", "billing_admin", "builder", "viewer"] as const;

export function highestOrganizationRole(roles: readonly string[]): string | null {
  for (const role of DIRECTORY_ROLE_ORDER) {
    if (roles.includes(role)) return role;
  }
  return roles[0] ?? null;
}

// ── Invitations addressed to me ─────────────────────────────

/** A pending invitation, as the invited person sees it. Never carries a token. */
export interface MyInvitation {
  id: string;
  organization: { id: string; name: string };
  role: string;
  invitedBy: { displayName: string };
  expiresAt: string;
}

/** `GET /v1/invitations/mine` */
export interface ListMyInvitationsResponse {
  invitations: MyInvitation[];
}

/** `POST /v1/invitations/{id}/accept` */
export interface AcceptMyInvitationResponse {
  invitation: { id: string; status: "accepted" };
  organization: { id: string; name: string };
  membership: {
    id: string;
    role: string;
    joinedAt: string;
    status: string;
  };
}

/** `POST /v1/invitations/{id}/decline` */
export interface DeclineMyInvitationResponse {
  invitation: { id: string; status: "declined" };
}

/**
 * Why an invitation addressed to the caller cannot be accepted, in
 * `error.details.reason` of the 412 the accept route answers with.
 */
export type InvitationUnavailableReason = "invitation_expired" | "invitation_revoked" | "invitation_used";

// ── Leaving ─────────────────────────────────────────────────

/** `DELETE /v1/organizations/{org}/members/me` */
export interface LeaveOrganizationResponse {
  member: PublicMember;
}

// ── The join link an invitation email carries ───────────────

/**
 * `<console origin>/join#org=<org id>&token=<token>`.
 *
 * The workspace id and the token ride in the FRAGMENT: a browser never sends
 * a fragment to a server, so the token reaches no access log, no proxy and no
 * `Referer`. The page at `/join` reads it and posts it to
 * `POST /v1/organizations/{org}/invitations/accept`.
 */
export function buildJoinLink(consoleOrigin: string, orgId: string, token: string): string {
  const origin = consoleOrigin.replace(/\/+$/, "");
  return `${origin}/join#org=${encodeURIComponent(orgId)}&token=${encodeURIComponent(token)}`;
}

/** Read `org` and `token` back out of a join link's fragment (`location.hash`). */
export function parseJoinFragment(fragment: string): { orgId: string; token: string } | null {
  // Parsed by hand: this package is compiled without the DOM library, and a
  // fragment this simple does not need URLSearchParams.
  const fields = new Map<string, string>();
  for (const pair of fragment.replace(/^#/, "").split("&")) {
    const eq = pair.indexOf("=");
    if (eq < 1) continue;
    try {
      fields.set(decodeURIComponent(pair.slice(0, eq)), decodeURIComponent(pair.slice(eq + 1)));
    } catch {
      return null;
    }
  }
  const orgId = fields.get("org");
  const token = fields.get("token");
  if (!orgId || !token) return null;
  return { orgId, token };
}

// ── identity-worker's internal batch lookup ─────────────────
// Service binding only: api-edge routes no path under /v1/internal/.

export const INTERNAL_USERS_BATCH_PATH = "/v1/internal/identity/users/batch";

/** The most ids one batch lookup accepts. */
export const INTERNAL_USERS_BATCH_MAX = 500;

export interface BatchUsersRequest {
  /** Public user ids (`usr_…`). Ids that name nobody are left out of the answer. */
  userIds: string[];
}

export interface BatchUser {
  id: string;
  email: string;
  displayName: string | null;
}

export interface BatchUsersResponse {
  users: BatchUser[];
}
