import { t } from "../i18n";
import { isPhonePlaceholderEmail } from "@saas/contracts/auth";
/**
 * The messenger's own calls for routes `@saas/sdk` has no client for yet:
 * the workspace directory, an account's pending invitations, and leaving a
 * workspace. They are served by a server task that lands separately (UP-6);
 * until it has, each route answers 404 and the caller falls back to what the
 * baseline API can do. Once the SDK carries these, this file should fold into
 * it.
 *
 * Dependency-free: it drives anything with the SDK transport's `request`.
 */

export interface TransportPort {
  request<T>(input: { method: string; path: string; body?: unknown }): Promise<T>;
}

/** A person in a workspace, as the directory lists them to every member. */
export interface DirectoryMember {
  /** The member's subject id (`usr_…`). */
  userId: string;
  displayName: string | null;
  email: string | null;
  role: string;
  joinedAt: string;
  /** The about line (UP7), "" when unset. */
  about: string;
  /** Their photo in this workspace (UP7): fetch with the session, cache by version. */
  photo: PhotoRef | null;
}

export interface PhotoRef {
  url: string;
  version: string;
}

function photoRef(value: unknown): PhotoRef | null {
  if (!value || typeof value !== "object") return null;
  const r = value as Record<string, unknown>;
  const url = text(r.url);
  const version = text(r.version);
  return url && version ? { url, version } : null;
}

/** An invitation waiting for the signed-in account. */
export interface PendingInvitation {
  id: string;
  organization: { id: string; name: string };
  role: string;
  invitedBy: { displayName: string | null };
  expiresAt: string;
}

const org = (orgId: string): string => `/v1/organizations/${encodeURIComponent(orgId)}`;

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

function asList(value: unknown, key: string): unknown[] {
  if (Array.isArray(value)) return value;
  if (value && typeof value === "object") {
    const inner = (value as Record<string, unknown>)[key];
    if (Array.isArray(inner)) return inner;
  }
  return [];
}

/** GET /v1/organizations/{org}/directory — every member may read it. */
export async function fetchDirectory(transport: TransportPort, orgId: string): Promise<DirectoryMember[]> {
  const data = await transport.request<unknown>({ method: "GET", path: `${org(orgId)}/directory` });
  const members: DirectoryMember[] = [];
  for (const row of asList(data, "members")) {
    if (!row || typeof row !== "object") continue;
    const r = row as Record<string, unknown>;
    const userId = text(r.userId);
    if (!userId) continue;
    members.push({
      userId,
      displayName: text(r.displayName),
      // A phone-only account's placeholder (up-phone) is not an address to show.
      email: isPhonePlaceholderEmail(text(r.email)) ? null : text(r.email),
      role: text(r.role) ?? "viewer",
      joinedAt: text(r.joinedAt) ?? "",
      about: typeof r.about === "string" ? r.about : "",
      photo: photoRef(r.photo),
    });
  }
  return members;
}

/** GET /v1/invitations/mine — invitations addressed to the account's email. */
export async function fetchMyInvitations(transport: TransportPort): Promise<PendingInvitation[]> {
  const data = await transport.request<unknown>({ method: "GET", path: "/v1/invitations/mine" });
  const invitations: PendingInvitation[] = [];
  for (const row of asList(data, "invitations")) {
    if (!row || typeof row !== "object") continue;
    const r = row as Record<string, unknown>;
    const id = text(r.id);
    const organization = (r.organization ?? {}) as Record<string, unknown>;
    const orgId = text(organization.id);
    if (!id || !orgId) continue;
    const invitedBy = (r.invitedBy ?? {}) as Record<string, unknown>;
    invitations.push({
      id,
      organization: { id: orgId, name: text(organization.name) ?? t("workspaces.unnamed") },
      role: text(r.role) ?? "viewer",
      invitedBy: { displayName: text(invitedBy.displayName) },
      expiresAt: text(r.expiresAt) ?? "",
    });
  }
  return invitations;
}

/** POST /v1/invitations/{id}/accept */
export function acceptMyInvitation(transport: TransportPort, invitationId: string): Promise<unknown> {
  return transport.request({ method: "POST", path: `/v1/invitations/${encodeURIComponent(invitationId)}/accept` });
}

/** POST /v1/invitations/{id}/decline */
export function declineMyInvitation(transport: TransportPort, invitationId: string): Promise<unknown> {
  return transport.request({ method: "POST", path: `/v1/invitations/${encodeURIComponent(invitationId)}/decline` });
}

/** DELETE /v1/organizations/{org}/members/me — any member but the last owner. */
export function leaveWorkspace(transport: TransportPort, orgId: string): Promise<unknown> {
  return transport.request({ method: "DELETE", path: `${org(orgId)}/members/me` });
}

/** True for an error that says the route (or the thing) is not there. */
export function isNotFound(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const e = error as { status?: unknown; code?: unknown };
  return e.status === 404 || e.code === "not_found";
}
