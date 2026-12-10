import type {
  AcceptMyInvitationResponse,
  DeclineMyInvitationResponse,
  DirectoryMember,
  LeaveOrganizationResponse,
  ListDirectoryResponse,
  ListMyInvitationsResponse,
} from "@saas/contracts/people";

import type { BinaryResponse, RequestOptions, Transport } from "./transport.js";

/** Paging for the directory. A workspace of up to a hundred people is one page. */
export interface ListDirectoryQuery {
  /** Page size, 1 to 100. The server answers 100 when omitted. */
  limit?: number;
  /** Opaque continuation cursor from the previous page's `nextCursor`. */
  cursor?: string;
}

/** One page of the directory and the cursor for the next, or null at the end. */
export interface DirectoryPage {
  members: ReadonlyArray<DirectoryMember>;
  nextCursor: string | null;
}

/**
 * People (up-messenger UP-6): what an ordinary member of a workspace needs.
 *
 *   - who is here, by name            `directory`, `directoryPage`
 *   - the invitations addressed to me `myInvitations`, `acceptInvitation`, `declineInvitation`
 *   - leaving                         `leave`
 *
 * Every method needs a signed-in person; an API key is refused (403).
 *
 * The admin's views of the same things (`listMembers`, `listInvitations`,
 * `createInvitation`, `removeMember`) are on `client.memberships`. Setting
 * one's own display name is `client.auth.updateProfile({ displayName })`; the
 * directory shows it on the next read.
 */
export class PeopleClient {
  constructor(private readonly transport: Transport) {}

  /**
   * GET /v1/organizations/:orgId/members/:userId/photo?v=… — a member's
   * profile photo, as bytes (up-messenger UP7). Served only to members of the
   * workspace who share it with the photo's owner; everyone else gets 404.
   * Use the `photo.version` the directory gave, so the browser may cache it;
   * pass `{ headers: { "if-none-match": etag } }` to get a 304 (`bytes: null`).
   */
  memberPhoto(orgId: string, userId: string, version?: string, opts: RequestOptions = {}): Promise<BinaryResponse> {
    return this.transport.requestBinary(
      {
        path: `/v1/organizations/${encodeURIComponent(orgId)}/members/${encodeURIComponent(userId)}/photo`,
        ...(version ? { query: { v: version } } : {}),
      },
      opts,
    );
  }

  /**
   * GET /v1/organizations/:orgId/directory
   *
   * Every active member of the workspace, sorted by display name. Readable by
   * any member; a non-member gets the 404 a missing workspace gets.
   */
  directory(
    orgId: string,
    query: ListDirectoryQuery = {},
    opts: RequestOptions = {},
  ): Promise<ListDirectoryResponse> {
    return this.transport.request<ListDirectoryResponse>(buildDirectoryRequest(orgId, query), opts);
  }

  /** The same read, with the continuation cursor (`null` when there is no next page). */
  async directoryPage(
    orgId: string,
    query: ListDirectoryQuery = {},
    opts: RequestOptions = {},
  ): Promise<DirectoryPage> {
    const { data, meta } = await this.transport.requestWithEnvelope<ListDirectoryResponse>(
      buildDirectoryRequest(orgId, query),
      opts,
    );
    return { members: data.members, nextCursor: meta.cursor ?? null };
  }

  /**
   * GET /v1/invitations/mine
   *
   * Pending, unexpired invitations addressed to the signed-in account's
   * verified email, across workspaces.
   */
  myInvitations(opts: RequestOptions = {}): Promise<ListMyInvitationsResponse> {
    return this.transport.request<ListMyInvitationsResponse>(
      { method: "GET", path: "/v1/invitations/mine" },
      opts,
    );
  }

  /**
   * POST /v1/invitations/:invitationId/accept
   *
   * No token: being signed in as the invited address is the proof. Safe to
   * repeat; a second accept answers as the first did.
   */
  acceptInvitation(invitationId: string, opts: RequestOptions = {}): Promise<AcceptMyInvitationResponse> {
    return this.transport.request<AcceptMyInvitationResponse>(
      { method: "POST", path: `/v1/invitations/${encodeURIComponent(invitationId)}/accept` },
      opts,
    );
  }

  /** POST /v1/invitations/:invitationId/decline */
  declineInvitation(invitationId: string, opts: RequestOptions = {}): Promise<DeclineMyInvitationResponse> {
    return this.transport.request<DeclineMyInvitationResponse>(
      { method: "POST", path: `/v1/invitations/${encodeURIComponent(invitationId)}/decline` },
      opts,
    );
  }

  /**
   * DELETE /v1/organizations/:orgId/members/me
   *
   * Leave the workspace. The last owner cannot (422, `details.reason` is
   * `last_owner`): make someone else an owner first.
   */
  leave(orgId: string, opts: RequestOptions = {}): Promise<LeaveOrganizationResponse> {
    return this.transport.request<LeaveOrganizationResponse>(
      { method: "DELETE", path: `/v1/organizations/${encodeURIComponent(orgId)}/members/me` },
      opts,
    );
  }
}

function buildDirectoryRequest(
  orgId: string,
  query: ListDirectoryQuery,
): { method: "GET"; path: string; query: Record<string, string | number | undefined> } {
  const params: Record<string, string | number | undefined> = {};
  if (query.limit !== undefined) params.limit = query.limit;
  if (query.cursor !== undefined) params.cursor = query.cursor;
  return {
    method: "GET",
    path: `/v1/organizations/${encodeURIComponent(orgId)}/directory`,
    query: params,
  };
}
