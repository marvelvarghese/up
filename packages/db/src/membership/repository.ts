import { executeBatch, type SqlExecutor } from "../d1/executor.js";
import type {
  AcceptInvitationByIdInput,
  AcceptInvitationInput,
  BootstrapOrganizationInput,
  CreateInvitationInput,
  CreateOrganizationInput,
  CreateOrganizationMemberInput,
  CreateRoleAssignmentInput,
  CursorPosition,
  DirectoryEntry,
  InvitationWithOrganization,
  MembershipRepository,
  MembershipResult,
  Organization,
  OrganizationInvitation,
  OrganizationMember,
  PagedResult,
  PageQueryParams,
  RoleAssignment,
} from "./types.js";
import { isUniqueViolation } from "../d1/errors.js";

function mapOrganization(row: Record<string, unknown>): Organization {
  return {
    id: row.id as string,
    name: row.name as string,
    slug: row.slug as string,
    slugLower: row.slug_lower as string,
    status: row.status as string,
    parentOrgId: (row.parent_org_id as string | null) ?? null,
    createdAt: new Date(row.created_at as string),
    updatedAt: new Date(row.updated_at as string),
  };
}

function mapMember(row: Record<string, unknown>): OrganizationMember {
  return {
    id: row.id as string,
    orgId: row.org_id as string,
    subjectId: row.subject_id as string,
    subjectType: row.subject_type as string,
    status: row.status as string,
    createdAt: new Date(row.created_at as string),
    updatedAt: new Date(row.updated_at as string),
  };
}

function mapInvitation(row: Record<string, unknown>): OrganizationInvitation {
  return {
    id: row.id as string,
    orgId: row.org_id as string,
    email: row.email as string,
    emailLower: row.email_lower as string,
    role: row.role as string,
    status: row.status as string,
    invitedBy: row.invited_by as string,
    expiresAt: new Date(row.expires_at as string),
    acceptedAt: row.accepted_at ? new Date(row.accepted_at as string) : null,
    revokedAt: row.revoked_at ? new Date(row.revoked_at as string) : null,
    createdAt: new Date(row.created_at as string),
  };
}

function mapRoleAssignment(row: Record<string, unknown>): RoleAssignment {
  return {
    id: row.id as string,
    orgId: row.org_id as string,
    subjectId: row.subject_id as string,
    subjectType: row.subject_type as string,
    role: row.role as string,
    scopeKind: row.scope_kind as string,
    scopeRef: (row.scope_ref as string) ?? null,
    createdAt: new Date(row.created_at as string),
    revokedAt: row.revoked_at ? new Date(row.revoked_at as string) : null,
  };
}

function safeError(message: string, cause?: unknown): MembershipResult<never> {
  // Surface the underlying DB error so failures are diagnosable in `wrangler
  // tail` instead of silently collapsing into an opaque internal error. Only
  // the error's name/message/code are logged — never query parameters — so no
  // ids, tokens, or secret material leak into logs.
  if (cause !== undefined) {
    const e = cause as { name?: unknown; message?: unknown; code?: unknown };
    console.error(`[membership-repo] ${message}`, {
      name: typeof e?.name === "string" ? e.name : undefined,
      message: typeof e?.message === "string" ? e.message : undefined,
      code: typeof e?.code === "string" ? e.code : undefined,
    });
  }
  return { ok: false, error: { kind: "internal", message } };
}


/** The most pending invitations one account is shown at once. */
const PENDING_INVITATIONS_MAX = 100;

function mapInvitationWithOrganization(row: Record<string, unknown>): InvitationWithOrganization {
  return {
    invitation: mapInvitation(row),
    organization: {
      id: row.org_id as string,
      name: row.org_name as string,
      status: row.org_status as string,
    },
  };
}

type AcceptedInvitation = { invitation: OrganizationInvitation; member: OrganizationMember; roleAssignment: RoleAssignment };

/** How an acceptance finds its invitation: by token hash within a workspace, or by id. */
interface InvitationSelector {
  column: "token_hash" | "id";
  value: string;
  /** The workspace the caller named, when it named one (the token path does). */
  orgId: string | null;
}

interface AcceptInput {
  emailLower: string;
  memberId: string;
  roleAssignmentId: string;
  subjectId: string;
  subjectType: string;
  acceptedAt: Date;
}

const INVITATION_COLUMNS =
  "id, org_id, email, email_lower, role, status, invited_by, expires_at, accepted_at, revoked_at, created_at";

/**
 * Accept an invitation: mark it accepted, make its recipient a member, give
 * them the invited role. One implementation for both ways in (token, id), so
 * the two can never disagree about expiry, revocation or who may accept.
 */
async function acceptInvitationWhere(
  executor: SqlExecutor,
  selector: InvitationSelector,
  input: AcceptInput,
): Promise<MembershipResult<AcceptedInvitation>> {
  const col = selector.column;
  try {
    const checkResult = await executor.execute<Record<string, unknown>>(
      `SELECT ${INVITATION_COLUMNS}
           FROM membership_organization_invitations WHERE ${col} = $1`,
      [selector.value],
    );
    if (checkResult.rowCount === 0) {
      return { ok: false, error: { kind: "not_found" } };
    }
    const inv = mapInvitation(checkResult.rows[0]!);
    if (selector.orgId !== null && inv.orgId !== selector.orgId) {
      return { ok: false, error: { kind: "not_found" } };
    }
    if (inv.emailLower !== input.emailLower) {
      return { ok: false, error: { kind: "not_found" } };
    }
    if (inv.revokedAt !== null) {
      return { ok: false, error: { kind: "revoked" } };
    }
    if (inv.acceptedAt !== null) {
      return { ok: false, error: { kind: "already_accepted" } };
    }
    if (inv.expiresAt < input.acceptedAt) {
      return { ok: false, error: { kind: "expired" } };
    }

    const orgId = inv.orgId;
    const acceptedAt = input.acceptedAt.toISOString();

    // ONE ATOMIC BATCH, for the reason bootstrapOrganization gives: this
    // was a Postgres data-modifying CTE that SQLite cannot parse. The
    // member and role inserts select from the invitation row the UPDATE
    // just accepted (status 'accepted' at exactly this acceptedAt), so
    // when the UPDATE matches nothing they insert nothing — the same
    // dependency the CTE chain expressed.
    try {
      const [invResult, memberResult, roleResult] = await executeBatch(executor, [
        {
          text: `UPDATE membership_organization_invitations
                   SET status = 'accepted', accepted_at = $2
                   WHERE ${col} = $1 AND org_id = $3 AND email_lower = $4 AND status = 'pending' AND revoked_at IS NULL AND accepted_at IS NULL AND expires_at > $2
                   RETURNING ${INVITATION_COLUMNS}`,
          params: [selector.value, acceptedAt, orgId, input.emailLower],
        },
        {
          text: `INSERT INTO membership_organization_members (id, org_id, subject_id, subject_type, created_at, updated_at)
                   SELECT $1, org_id, $2, $3, $4, $4
                   FROM membership_organization_invitations
                   WHERE ${col} = $5 AND org_id = $6 AND status = 'accepted' AND accepted_at = $4
                   RETURNING *`,
          params: [input.memberId, input.subjectId, input.subjectType, acceptedAt, selector.value, orgId],
        },
        {
          text: `INSERT INTO membership_role_assignments (id, org_id, subject_id, subject_type, role, scope_kind, scope_ref, created_at)
                   SELECT $1, org_id, $2, $3, role, 'organization', NULL, $4
                   FROM membership_organization_invitations
                   WHERE ${col} = $5 AND org_id = $6 AND status = 'accepted' AND accepted_at = $4
                   RETURNING *`,
          params: [input.roleAssignmentId, input.subjectId, input.subjectType, acceptedAt, selector.value, orgId],
        },
      ]);
      const invRow = invResult?.rows[0];
      const memberRow = memberResult?.rows[0];
      const roleRow = roleResult?.rows[0];
      if (!invRow || !memberRow || !roleRow) {
        return { ok: false, error: { kind: "not_found" } };
      }
      return {
        ok: true,
        value: {
          invitation: mapInvitation(invRow),
          member: mapMember(memberRow),
          roleAssignment: mapRoleAssignment(roleRow),
        },
      };
    } catch (err: unknown) {
      if (!isUniqueViolation(err)) throw err;
      // The batch rolled back whole: this subject already has a member row in
      // the workspace (one row per subject per workspace, for ever). Fall
      // through to the only case that may still proceed.
    }

    // COMING BACK. Someone who left, or was removed, keeps their member row
    // with status 'removed', so the insert above can never succeed for them
    // and they could never be invited back. Their row is reactivated instead,
    // again in one batch, and only while it is still 'removed': the
    // invitation's own UPDATE carries that condition, so an invitation is
    // never spent on someone who is already an active member.
    const [invResult, memberResult, roleResult] = await executeBatch(executor, [
      {
        text: `UPDATE membership_organization_invitations
                 SET status = 'accepted', accepted_at = $2
                 WHERE ${col} = $1 AND org_id = $3 AND email_lower = $4 AND status = 'pending' AND revoked_at IS NULL AND accepted_at IS NULL AND expires_at > $2
                   AND EXISTS (
                     SELECT 1 FROM membership_organization_members m
                     WHERE m.org_id = $3 AND m.subject_id = $5 AND m.status = 'removed'
                   )
                 RETURNING ${INVITATION_COLUMNS}`,
        params: [selector.value, acceptedAt, orgId, input.emailLower, input.subjectId],
      },
      {
        text: `UPDATE membership_organization_members
                 SET status = 'active', updated_at = $1
                 WHERE org_id = $2 AND subject_id = $3 AND status = 'removed'
                   AND EXISTS (
                     SELECT 1 FROM membership_organization_invitations i
                     WHERE i.${col} = $4 AND i.org_id = $2 AND i.status = 'accepted' AND i.accepted_at = $1
                   )
                 RETURNING *`,
        params: [acceptedAt, orgId, input.subjectId, selector.value],
      },
      {
        text: `INSERT INTO membership_role_assignments (id, org_id, subject_id, subject_type, role, scope_kind, scope_ref, created_at)
                 SELECT $1, org_id, $2, $3, role, 'organization', NULL, $4
                 FROM membership_organization_invitations
                 WHERE ${col} = $5 AND org_id = $6 AND status = 'accepted' AND accepted_at = $4
                 RETURNING *`,
        params: [input.roleAssignmentId, input.subjectId, input.subjectType, acceptedAt, selector.value, orgId],
      },
    ]);
    const invRow = invResult?.rows[0];
    const memberRow = memberResult?.rows[0];
    const roleRow = roleResult?.rows[0];
    if (!invRow || !memberRow || !roleRow) {
      // Not a returning member: an active one. The invitation is untouched.
      return { ok: false, error: { kind: "conflict", entity: "organization_member" } };
    }
    return {
      ok: true,
      value: {
        invitation: mapInvitation(invRow),
        member: mapMember(memberRow),
        roleAssignment: mapRoleAssignment(roleRow),
      },
    };
  } catch (err: unknown) {
    if (isUniqueViolation(err)) {
      return { ok: false, error: { kind: "conflict", entity: "organization_member" } };
    }
    return safeError("Failed to accept invitation", err);
  }
}

export function createMembershipRepository(executor: SqlExecutor): MembershipRepository {
  return {
    async createOrganization(input: CreateOrganizationInput): Promise<MembershipResult<Organization>> {
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `INSERT INTO membership_organizations (id, name, slug, slug_lower, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $5)
           ON CONFLICT (id) DO NOTHING
           RETURNING *`,
          [input.id, input.name, input.slug, input.slugLower, input.createdAt.toISOString()],
        );
        if (result.rowCount === 0) {
          return { ok: false, error: { kind: "conflict", entity: "organization" } };
        }
        return { ok: true, value: mapOrganization(result.rows[0]!) };
      } catch (err: unknown) {
        if (isUniqueViolation(err)) {
          return { ok: false, error: { kind: "conflict", entity: "organization" } };
        }
        return safeError("Failed to create organization", err);
      }
    },

    async getOrganizationById(id: string): Promise<MembershipResult<Organization>> {
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `SELECT * FROM membership_organizations WHERE id = $1`,
          [id],
        );
        if (result.rowCount === 0) {
          return { ok: false, error: { kind: "not_found" } };
        }
        return { ok: true, value: mapOrganization(result.rows[0]!) };
      } catch (err) {
        return safeError("Failed to get organization", err);
      }
    },

    async getOrganizationBySlug(slugLower: string): Promise<MembershipResult<Organization>> {
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `SELECT * FROM membership_organizations WHERE slug_lower = $1`,
          [slugLower],
        );
        if (result.rowCount === 0) {
          return { ok: false, error: { kind: "not_found" } };
        }
        return { ok: true, value: mapOrganization(result.rows[0]!) };
      } catch (err) {
        return safeError("Failed to get organization by slug", err);
      }
    },

    async listChildOrganizations(parentOrgId: string): Promise<MembershipResult<Organization[]>> {
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `SELECT * FROM membership_organizations WHERE parent_org_id = $1 ORDER BY created_at ASC`,
          [parentOrgId],
        );
        return { ok: true, value: result.rows.map(mapOrganization) };
      } catch (err) {
        return safeError("Failed to list child organizations", err);
      }
    },

    async setOrganizationStatus(orgId: string, status: string, updatedAt: Date): Promise<MembershipResult<Organization>> {
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `UPDATE membership_organizations SET status = $2, updated_at = $3 WHERE id = $1 RETURNING *`,
          [orgId, status, updatedAt.toISOString()],
        );
        if (result.rowCount === 0) {
          return { ok: false, error: { kind: "not_found" } };
        }
        return { ok: true, value: mapOrganization(result.rows[0]!) };
      } catch (err) {
        return safeError("Failed to set organization status", err);
      }
    },

    async listOrganizationsForSubject(subjectId: string): Promise<MembershipResult<Organization[]>> {
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `SELECT o.* FROM membership_organizations o
           INNER JOIN membership_organization_members m ON m.org_id = o.id
           WHERE m.subject_id = $1 AND m.status = 'active'`,
          [subjectId],
        );
        return { ok: true, value: result.rows.map(mapOrganization) };
      } catch (err) {
        return safeError("Failed to list organizations for subject", err);
      }
    },

    async listOrganizationsOwnedBySubject(subjectId: string): Promise<MembershipResult<Organization[]>> {
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `SELECT o.* FROM membership_organizations o
           WHERE EXISTS (
             SELECT 1 FROM membership_organization_members m
             WHERE m.org_id = o.id AND m.subject_id = $1 AND m.status = 'active'
           )
           AND EXISTS (
             SELECT 1 FROM membership_role_assignments ra
             WHERE ra.org_id = o.id AND ra.subject_id = $1
               AND ra.role = 'owner' AND ra.scope_kind = 'organization' AND ra.revoked_at IS NULL
           )`,
          [subjectId],
        );
        return { ok: true, value: result.rows.map(mapOrganization) };
      } catch (err) {
        return safeError("Failed to list organizations owned by subject", err);
      }
    },

    async listOrganizationsForSubjectPaged(subjectId: string, params: PageQueryParams): Promise<MembershipResult<PagedResult<Organization>>> {
      try {
        const fetchLimit = params.limit + 1;
        let sql: string;
        let values: unknown[];
        if (params.cursor) {
          sql = `SELECT o.* FROM membership_organizations o
           INNER JOIN membership_organization_members m ON m.org_id = o.id
           WHERE m.subject_id = $1 AND m.status = 'active'
             AND (o.created_at, o.id) < ($3, $4)
           ORDER BY o.created_at DESC, o.id DESC
           LIMIT $2`;
          values = [subjectId, fetchLimit, params.cursor.createdAt, params.cursor.id];
        } else {
          sql = `SELECT o.* FROM membership_organizations o
           INNER JOIN membership_organization_members m ON m.org_id = o.id
           WHERE m.subject_id = $1 AND m.status = 'active'
           ORDER BY o.created_at DESC, o.id DESC
           LIMIT $2`;
          values = [subjectId, fetchLimit];
        }
        const result = await executor.execute<Record<string, unknown>>(sql, values);
        const rows = result.rows.map(mapOrganization);
        let nextCursor: CursorPosition | null = null;
        if (rows.length > params.limit) {
          rows.pop();
          const last = rows[rows.length - 1]!;
          nextCursor = { createdAt: last.createdAt.toISOString(), id: last.id };
        }
        return { ok: true, value: { items: rows, nextCursor } };
      } catch (err) {
        return safeError("Failed to list organizations for subject", err);
      }
    },

    async bootstrapOrganization(input: BootstrapOrganizationInput): Promise<MembershipResult<{ org: Organization; member: OrganizationMember; roleAssignment: RoleAssignment }>> {
      // ONE ATOMIC BATCH, NOT ONE CTE. This was a single Postgres statement
      // (`WITH new_org AS (INSERT … RETURNING *) …` and `row_to_json`), and
      // SQLite has neither, so on D1 it failed with `near "INSERT": syntax
      // error` and every first sign-in ended at "Failed to create
      // organization". D1's batch runs the three inserts in one transaction.
      // Plain inserts, no ON CONFLICT: a taken slug or a reused id raises a
      // unique violation, the batch rolls back all three, and the caller gets
      // a conflict with nothing half-written.
      const { org, member, roleAssignment } = input;
      try {
        const [orgResult, memberResult, roleResult] = await executeBatch(executor, [
          {
            text: `INSERT INTO membership_organizations (id, name, slug, slug_lower, parent_org_id, created_at, updated_at)
                   VALUES ($1, $2, $3, $4, $5, $6, $6)
                   RETURNING *`,
            params: [org.id, org.name, org.slug, org.slugLower, org.parentOrgId ?? null, org.createdAt.toISOString()],
          },
          {
            text: `INSERT INTO membership_organization_members (id, org_id, subject_id, subject_type, created_at, updated_at)
                   VALUES ($1, $2, $3, $4, $5, $5)
                   RETURNING *`,
            params: [member.id, member.orgId, member.subjectId, member.subjectType, member.createdAt.toISOString()],
          },
          {
            text: `INSERT INTO membership_role_assignments (id, org_id, subject_id, subject_type, role, scope_kind, scope_ref, created_at)
                   VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
                   RETURNING *`,
            params: [
              roleAssignment.id, roleAssignment.orgId, roleAssignment.subjectId, roleAssignment.subjectType,
              roleAssignment.role, roleAssignment.scopeKind, roleAssignment.scopeRef ?? null, roleAssignment.createdAt.toISOString(),
            ],
          },
        ]);
        const orgRow = orgResult?.rows[0];
        const memberRow = memberResult?.rows[0];
        const roleRow = roleResult?.rows[0];
        if (!orgRow || !memberRow || !roleRow) {
          return { ok: false, error: { kind: "conflict", entity: "organization" } };
        }
        return {
          ok: true,
          value: {
            org: mapOrganization(orgRow),
            member: mapMember(memberRow),
            roleAssignment: mapRoleAssignment(roleRow),
          },
        };
      } catch (err: unknown) {
        if (isUniqueViolation(err)) {
          return { ok: false, error: { kind: "conflict", entity: "organization" } };
        }
        return safeError("Failed to bootstrap organization", err);
      }
    },

    async createMember(input: CreateOrganizationMemberInput): Promise<MembershipResult<OrganizationMember>> {
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `INSERT INTO membership_organization_members (id, org_id, subject_id, subject_type, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $5)
           ON CONFLICT (id) DO NOTHING
           RETURNING *`,
          [input.id, input.orgId, input.subjectId, input.subjectType, input.createdAt.toISOString()],
        );
        if (result.rowCount === 0) {
          return { ok: false, error: { kind: "conflict", entity: "organization_member" } };
        }
        return { ok: true, value: mapMember(result.rows[0]!) };
      } catch (err: unknown) {
        if (isUniqueViolation(err)) {
          return { ok: false, error: { kind: "conflict", entity: "organization_member" } };
        }
        return safeError("Failed to create member", err);
      }
    },

    async getMemberById(orgId: string, memberId: string): Promise<MembershipResult<OrganizationMember>> {
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `SELECT * FROM membership_organization_members WHERE org_id = $1 AND id = $2`,
          [orgId, memberId],
        );
        if (result.rowCount === 0) {
          return { ok: false, error: { kind: "not_found" } };
        }
        const member = mapMember(result.rows[0]!);
        if (member.status === "removed") {
          return { ok: false, error: { kind: "removed" } };
        }
        return { ok: true, value: member };
      } catch (err) {
        return safeError("Failed to get member", err);
      }
    },

    async getMemberBySubject(orgId: string, subjectId: string): Promise<MembershipResult<OrganizationMember>> {
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `SELECT * FROM membership_organization_members WHERE org_id = $1 AND subject_id = $2`,
          [orgId, subjectId],
        );
        if (result.rowCount === 0) {
          return { ok: false, error: { kind: "not_found" } };
        }
        return { ok: true, value: mapMember(result.rows[0]!) };
      } catch (err) {
        return safeError("Failed to get member by subject", err);
      }
    },

    async listActiveMembersAmong(
      orgId: string,
      subjectIds: string[],
    ): Promise<MembershipResult<Map<string, RoleAssignment[]>>> {
      const map = new Map<string, RoleAssignment[]>();
      if (subjectIds.length === 0) return { ok: true, value: map };
      try {
        // ONE statement for any number of subjects (the ids are one JSON
        // parameter: D1 refuses more than a hundred bound ones). A subject is
        // an active member when their member row is active AND they hold a
        // live organization-scoped role; removing and leaving change both in
        // one batch, so the two agree. Every live role of an active member
        // comes back, project roles too, as the authorization context does.
        const result = await executor.execute<Record<string, unknown>>(
          `SELECT ra.*
           FROM membership_role_assignments ra
           JOIN membership_organization_members m
             ON m.org_id = ra.org_id AND m.subject_id = ra.subject_id AND m.status = 'active'
           WHERE ra.org_id = $1
             AND ra.revoked_at IS NULL
             AND ra.subject_id IN (SELECT value FROM json_each($2))
             AND EXISTS (
               SELECT 1 FROM membership_role_assignments o
               WHERE o.org_id = ra.org_id AND o.subject_id = ra.subject_id
                 AND o.scope_kind = 'organization' AND o.revoked_at IS NULL
             )
           ORDER BY ra.subject_id, ra.created_at, ra.id`,
          [orgId, JSON.stringify([...new Set(subjectIds)])],
        );
        for (const row of result.rows) {
          const ra = mapRoleAssignment(row);
          const bucket = map.get(ra.subjectId);
          if (bucket) bucket.push(ra);
          else map.set(ra.subjectId, [ra]);
        }
        return { ok: true, value: map };
      } catch (err) {
        return safeError("Failed to list active members", err);
      }
    },

    async listDirectory(orgId: string): Promise<MembershipResult<DirectoryEntry[]>> {
      try {
        // Members and their roles in ONE statement. A member with two roles
        // comes back as two rows and is folded below; a member with none (it
        // should not happen) still comes back, with no role.
        const result = await executor.execute<Record<string, unknown>>(
          `SELECT m.id AS member_id, m.subject_id, m.created_at, ra.role
           FROM membership_organization_members m
           LEFT JOIN membership_role_assignments ra
             ON ra.org_id = m.org_id AND ra.subject_id = m.subject_id
            AND ra.scope_kind = 'organization' AND ra.revoked_at IS NULL
           WHERE m.org_id = $1 AND m.status = 'active' AND m.subject_type = 'user'
           ORDER BY m.created_at ASC, m.id ASC`,
          [orgId],
        );
        const bySubject = new Map<string, DirectoryEntry>();
        for (const row of result.rows) {
          const subjectId = row.subject_id as string;
          let entry = bySubject.get(subjectId);
          if (!entry) {
            entry = {
              memberId: row.member_id as string,
              subjectId,
              joinedAt: new Date(row.created_at as string),
              roles: [],
            };
            bySubject.set(subjectId, entry);
          }
          if (typeof row.role === "string") entry.roles.push(row.role);
        }
        return { ok: true, value: [...bySubject.values()] };
      } catch (err) {
        return safeError("Failed to list directory", err);
      }
    },

    async leaveOrganization(
      orgId: string,
      subjectId: string,
      leftAt: Date,
    ): Promise<MembershipResult<{ member: OrganizationMember; revokedRoles: RoleAssignment[] }>> {
      const at = leftAt.toISOString();
      try {
        const [memberResult, rolesResult] = await executeBatch(executor, [
          {
            // The last-owner rule lives in this WHERE clause, not in a read
            // before it: D1 runs one statement at a time, so of two owners
            // leaving together the second finds one owner left and changes
            // nothing.
            text: `UPDATE membership_organization_members
                   SET status = 'removed', updated_at = $3
                   WHERE org_id = $1 AND subject_id = $2 AND status = 'active'
                     AND (
                       NOT EXISTS (
                         SELECT 1 FROM membership_role_assignments mine
                         WHERE mine.org_id = $1 AND mine.subject_id = $2
                           AND mine.role = 'owner' AND mine.scope_kind = 'organization' AND mine.revoked_at IS NULL
                       )
                       OR (
                         SELECT COUNT(*) FROM membership_role_assignments ra
                         INNER JOIN membership_organization_members om
                           ON om.org_id = ra.org_id AND om.subject_id = ra.subject_id
                         WHERE ra.org_id = $1 AND ra.role = 'owner' AND ra.scope_kind = 'organization'
                           AND ra.revoked_at IS NULL AND om.status = 'active'
                       ) > 1
                     )
                   RETURNING *`,
            params: [orgId, subjectId, at],
          },
          {
            // Only for the member the statement above just removed.
            text: `UPDATE membership_role_assignments
                   SET revoked_at = $3
                   WHERE org_id = $1 AND subject_id = $2 AND revoked_at IS NULL
                     AND EXISTS (
                       SELECT 1 FROM membership_organization_members m
                       WHERE m.org_id = $1 AND m.subject_id = $2 AND m.status = 'removed' AND m.updated_at = $3
                     )
                   RETURNING *`,
            params: [orgId, subjectId, at],
          },
        ]);
        const memberRow = memberResult?.rows[0];
        if (!memberRow) {
          return { ok: false, error: { kind: "not_found" } };
        }
        return {
          ok: true,
          value: {
            member: mapMember(memberRow),
            revokedRoles: (rolesResult?.rows ?? []).map(mapRoleAssignment),
          },
        };
      } catch (err) {
        return safeError("Failed to leave organization", err);
      }
    },

    async listMembers(orgId: string): Promise<MembershipResult<OrganizationMember[]>> {
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `SELECT * FROM membership_organization_members WHERE org_id = $1 AND status = 'active'`,
          [orgId],
        );
        return { ok: true, value: result.rows.map(mapMember) };
      } catch (err) {
        return safeError("Failed to list members", err);
      }
    },

    async listMembersPaged(orgId: string, params: PageQueryParams): Promise<MembershipResult<PagedResult<OrganizationMember>>> {
      try {
        const fetchLimit = params.limit + 1;
        let sql: string;
        let values: unknown[];
        if (params.cursor) {
          sql = `SELECT * FROM membership_organization_members
           WHERE org_id = $1 AND status = 'active'
             AND (created_at, id) < ($3, $4)
           ORDER BY created_at DESC, id DESC
           LIMIT $2`;
          values = [orgId, fetchLimit, params.cursor.createdAt, params.cursor.id];
        } else {
          sql = `SELECT * FROM membership_organization_members
           WHERE org_id = $1 AND status = 'active'
           ORDER BY created_at DESC, id DESC
           LIMIT $2`;
          values = [orgId, fetchLimit];
        }
        const result = await executor.execute<Record<string, unknown>>(sql, values);
        const rows = result.rows.map(mapMember);
        let nextCursor: CursorPosition | null = null;
        if (rows.length > params.limit) {
          rows.pop();
          const last = rows[rows.length - 1]!;
          nextCursor = { createdAt: last.createdAt.toISOString(), id: last.id };
        }
        return { ok: true, value: { items: rows, nextCursor } };
      } catch (err) {
        return safeError("Failed to list members", err);
      }
    },

    async removeMember(orgId: string, memberId: string, updatedAt: Date): Promise<MembershipResult<OrganizationMember>> {
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `UPDATE membership_organization_members
           SET status = 'removed', updated_at = $3
           WHERE org_id = $1 AND id = $2 AND status = 'active'
           RETURNING *`,
          [orgId, memberId, updatedAt.toISOString()],
        );
        if (result.rowCount === 0) {
          return { ok: false, error: { kind: "not_found" } };
        }
        return { ok: true, value: mapMember(result.rows[0]!) };
      } catch (err) {
        return safeError("Failed to remove member", err);
      }
    },

    async createInvitation(input: CreateInvitationInput): Promise<MembershipResult<OrganizationInvitation>> {
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `INSERT INTO membership_organization_invitations (id, org_id, email, email_lower, role, token_hash, invited_by, expires_at, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
           ON CONFLICT (id) DO NOTHING
           RETURNING id, org_id, email, email_lower, role, status, invited_by, expires_at, accepted_at, revoked_at, created_at`,
          [input.id, input.orgId, input.email, input.emailLower, input.role, input.tokenHash, input.invitedBy, input.expiresAt.toISOString(), input.createdAt.toISOString()],
        );
        if (result.rowCount === 0) {
          return { ok: false, error: { kind: "conflict", entity: "invitation" } };
        }
        return { ok: true, value: mapInvitation(result.rows[0]!) };
      } catch (err: unknown) {
        if (isUniqueViolation(err)) {
          return { ok: false, error: { kind: "conflict", entity: "invitation" } };
        }
        return safeError("Failed to create invitation", err);
      }
    },

    async getInvitationById(orgId: string, invitationId: string): Promise<MembershipResult<OrganizationInvitation>> {
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `SELECT id, org_id, email, email_lower, role, status, invited_by, expires_at, accepted_at, revoked_at, created_at
           FROM membership_organization_invitations WHERE org_id = $1 AND id = $2`,
          [orgId, invitationId],
        );
        if (result.rowCount === 0) {
          return { ok: false, error: { kind: "not_found" } };
        }
        const inv = mapInvitation(result.rows[0]!);
        if (inv.revokedAt !== null) {
          return { ok: false, error: { kind: "revoked" } };
        }
        if (inv.acceptedAt !== null) {
          return { ok: false, error: { kind: "already_accepted" } };
        }
        if (inv.expiresAt < new Date()) {
          return { ok: false, error: { kind: "expired" } };
        }
        return { ok: true, value: inv };
      } catch (err) {
        return safeError("Failed to get invitation", err);
      }
    },

    async getInvitationByTokenHash(tokenHash: string): Promise<MembershipResult<OrganizationInvitation>> {
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `SELECT id, org_id, email, email_lower, role, status, invited_by, expires_at, accepted_at, revoked_at, created_at
           FROM membership_organization_invitations WHERE token_hash = $1`,
          [tokenHash],
        );
        if (result.rowCount === 0) {
          return { ok: false, error: { kind: "not_found" } };
        }
        const inv = mapInvitation(result.rows[0]!);
        if (inv.revokedAt !== null) {
          return { ok: false, error: { kind: "revoked" } };
        }
        if (inv.acceptedAt !== null) {
          return { ok: false, error: { kind: "already_accepted" } };
        }
        if (inv.expiresAt < new Date()) {
          return { ok: false, error: { kind: "expired" } };
        }
        return { ok: true, value: inv };
      } catch (err) {
        return safeError("Failed to get invitation by token", err);
      }
    },

    async listInvitations(orgId: string): Promise<MembershipResult<OrganizationInvitation[]>> {
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `SELECT id, org_id, email, email_lower, role, status, invited_by, expires_at, accepted_at, revoked_at, created_at
           FROM membership_organization_invitations WHERE org_id = $1`,
          [orgId],
        );
        return { ok: true, value: result.rows.map(mapInvitation) };
      } catch (err) {
        return safeError("Failed to list invitations", err);
      }
    },

    async listInvitationsPaged(orgId: string, params: PageQueryParams): Promise<MembershipResult<PagedResult<OrganizationInvitation>>> {
      try {
        const fetchLimit = params.limit + 1;
        let sql: string;
        let values: unknown[];
        if (params.cursor) {
          sql = `SELECT id, org_id, email, email_lower, role, status, invited_by, expires_at, accepted_at, revoked_at, created_at
           FROM membership_organization_invitations
           WHERE org_id = $1
             AND (created_at, id) < ($3, $4)
           ORDER BY created_at DESC, id DESC
           LIMIT $2`;
          values = [orgId, fetchLimit, params.cursor.createdAt, params.cursor.id];
        } else {
          sql = `SELECT id, org_id, email, email_lower, role, status, invited_by, expires_at, accepted_at, revoked_at, created_at
           FROM membership_organization_invitations
           WHERE org_id = $1
           ORDER BY created_at DESC, id DESC
           LIMIT $2`;
          values = [orgId, fetchLimit];
        }
        const result = await executor.execute<Record<string, unknown>>(sql, values);
        const rows = result.rows.map(mapInvitation);
        let nextCursor: CursorPosition | null = null;
        if (rows.length > params.limit) {
          rows.pop();
          const last = rows[rows.length - 1]!;
          nextCursor = { createdAt: last.createdAt.toISOString(), id: last.id };
        }
        return { ok: true, value: { items: rows, nextCursor } };
      } catch (err) {
        return safeError("Failed to list invitations", err);
      }
    },

    async revokeInvitation(orgId: string, invitationId: string, revokedAt: Date): Promise<MembershipResult<OrganizationInvitation>> {
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `UPDATE membership_organization_invitations
           SET status = 'revoked', revoked_at = $3
           WHERE org_id = $1 AND id = $2 AND status = 'pending' AND revoked_at IS NULL AND accepted_at IS NULL
           RETURNING id, org_id, email, email_lower, role, status, invited_by, expires_at, accepted_at, revoked_at, created_at`,
          [orgId, invitationId, revokedAt.toISOString()],
        );
        if (result.rowCount === 0) {
          return { ok: false, error: { kind: "not_found" } };
        }
        return { ok: true, value: mapInvitation(result.rows[0]!) };
      } catch (err) {
        return safeError("Failed to revoke invitation", err);
      }
    },

    async acceptInvitation(input: AcceptInvitationInput): Promise<MembershipResult<AcceptedInvitation>> {
      return acceptInvitationWhere(
        executor,
        { column: "token_hash", value: input.tokenHash, orgId: input.orgId },
        input,
      );
    },

    async acceptInvitationById(input: AcceptInvitationByIdInput): Promise<MembershipResult<AcceptedInvitation>> {
      return acceptInvitationWhere(executor, { column: "id", value: input.invitationId, orgId: null }, input);
    },

    async listPendingInvitationsForEmail(
      emailLower: string,
      subjectId: string,
      now: Date,
    ): Promise<MembershipResult<InvitationWithOrganization[]>> {
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `SELECT i.id, i.org_id, i.email, i.email_lower, i.role, i.status, i.invited_by, i.expires_at, i.accepted_at, i.revoked_at, i.created_at,
                  o.name AS org_name, o.status AS org_status
           FROM membership_organization_invitations i
           INNER JOIN membership_organizations o ON o.id = i.org_id
           WHERE i.email_lower = $1
             AND i.status = 'pending'
             AND i.revoked_at IS NULL
             AND i.accepted_at IS NULL
             AND i.expires_at > $2
             AND o.status = 'active'
             AND NOT EXISTS (
               SELECT 1 FROM membership_organization_members m
               WHERE m.org_id = i.org_id AND m.subject_id = $3 AND m.status = 'active'
             )
           ORDER BY i.created_at DESC, i.id DESC
           LIMIT ${PENDING_INVITATIONS_MAX}`,
          [emailLower, now.toISOString(), subjectId],
        );
        return { ok: true, value: result.rows.map(mapInvitationWithOrganization) };
      } catch (err) {
        return safeError("Failed to list invitations for email", err);
      }
    },

    async getInvitationForRecipient(
      invitationId: string,
      emailLower: string,
    ): Promise<MembershipResult<InvitationWithOrganization>> {
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `SELECT i.id, i.org_id, i.email, i.email_lower, i.role, i.status, i.invited_by, i.expires_at, i.accepted_at, i.revoked_at, i.created_at,
                  o.name AS org_name, o.status AS org_status
           FROM membership_organization_invitations i
           INNER JOIN membership_organizations o ON o.id = i.org_id
           WHERE i.id = $1 AND i.email_lower = $2`,
          [invitationId, emailLower],
        );
        if (result.rowCount === 0) {
          return { ok: false, error: { kind: "not_found" } };
        }
        return { ok: true, value: mapInvitationWithOrganization(result.rows[0]!) };
      } catch (err) {
        return safeError("Failed to get invitation for recipient", err);
      }
    },

    async declineInvitation(
      invitationId: string,
      emailLower: string,
      declinedAt: Date,
    ): Promise<MembershipResult<OrganizationInvitation>> {
      try {
        // The schema has no `declined` status and SQLite cannot widen a CHECK
        // without rebuilding the table, so a declined invitation ends as
        // `revoked`: no longer pending, no longer holding a seat. Who ended it
        // is in the event log (`invite.declined` against `invite.revoked`).
        const result = await executor.execute<Record<string, unknown>>(
          `UPDATE membership_organization_invitations
           SET status = 'revoked', revoked_at = $3
           WHERE id = $1 AND email_lower = $2 AND status = 'pending' AND revoked_at IS NULL AND accepted_at IS NULL
           RETURNING id, org_id, email, email_lower, role, status, invited_by, expires_at, accepted_at, revoked_at, created_at`,
          [invitationId, emailLower, declinedAt.toISOString()],
        );
        if (result.rowCount === 0) {
          return { ok: false, error: { kind: "not_found" } };
        }
        return { ok: true, value: mapInvitation(result.rows[0]!) };
      } catch (err) {
        return safeError("Failed to decline invitation", err);
      }
    },

    async createRoleAssignment(input: CreateRoleAssignmentInput): Promise<MembershipResult<RoleAssignment>> {
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `INSERT INTO membership_role_assignments (id, org_id, subject_id, subject_type, role, scope_kind, scope_ref, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           ON CONFLICT (id) DO NOTHING
           RETURNING *`,
          [input.id, input.orgId, input.subjectId, input.subjectType, input.role, input.scopeKind, input.scopeRef ?? null, input.createdAt.toISOString()],
        );
        if (result.rowCount === 0) {
          return { ok: false, error: { kind: "conflict", entity: "role_assignment" } };
        }
        return { ok: true, value: mapRoleAssignment(result.rows[0]!) };
      } catch (err: unknown) {
        if (isUniqueViolation(err)) {
          return { ok: false, error: { kind: "conflict", entity: "role_assignment" } };
        }
        return safeError("Failed to create role assignment", err);
      }
    },

    async listRoleAssignments(orgId: string, subjectId: string): Promise<MembershipResult<RoleAssignment[]>> {
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `SELECT * FROM membership_role_assignments WHERE org_id = $1 AND subject_id = $2 AND revoked_at IS NULL`,
          [orgId, subjectId],
        );
        return { ok: true, value: result.rows.map(mapRoleAssignment) };
      } catch (err) {
        return safeError("Failed to list role assignments", err);
      }
    },

    async listRoleAssignmentsForSubjects(
      orgId: string,
      subjectIds: string[],
    ): Promise<MembershipResult<Map<string, RoleAssignment[]>>> {
      const map = new Map<string, RoleAssignment[]>();
      if (subjectIds.length === 0) return { ok: true, value: map };
      try {
        // PERF3 (task 0132): one batched query instead of N per-member queries.
        // The ids travel as ONE JSON parameter that SQLite unpacks with
        // json_each. The old `IN ($2, $3, …)` list bound one parameter per id
        // plus the workspace, and D1 refuses a statement with more than a
        // hundred: a full page of 100 members bound 101 and failed
        // (up-messenger UP-9).
        const result = await executor.execute<Record<string, unknown>>(
          `SELECT * FROM membership_role_assignments
           WHERE org_id = $1 AND subject_id IN (SELECT value FROM json_each($2)) AND revoked_at IS NULL`,
          [orgId, JSON.stringify(subjectIds)],
        );
        for (const id of subjectIds) map.set(id, []);
        for (const row of result.rows) {
          const ra = mapRoleAssignment(row);
          const bucket = map.get(ra.subjectId);
          if (bucket) bucket.push(ra);
          else map.set(ra.subjectId, [ra]);
        }
        return { ok: true, value: map };
      } catch (err) {
        return safeError("Failed to list role assignments for subjects", err);
      }
    },

    async revokeRoleAssignment(orgId: string, assignmentId: string, revokedAt: Date): Promise<MembershipResult<RoleAssignment>> {
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `UPDATE membership_role_assignments
           SET revoked_at = $3
           WHERE org_id = $1 AND id = $2 AND revoked_at IS NULL
           RETURNING *`,
          [orgId, assignmentId, revokedAt.toISOString()],
        );
        if (result.rowCount === 0) {
          return { ok: false, error: { kind: "not_found" } };
        }
        return { ok: true, value: mapRoleAssignment(result.rows[0]!) };
      } catch (err) {
        return safeError("Failed to revoke role assignment", err);
      }
    },

    async revokeAllRoleAssignments(orgId: string, subjectId: string, revokedAt: Date): Promise<MembershipResult<RoleAssignment[]>> {
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `UPDATE membership_role_assignments
           SET revoked_at = $3
           WHERE org_id = $1 AND subject_id = $2 AND revoked_at IS NULL
           RETURNING *`,
          [orgId, subjectId, revokedAt.toISOString()],
        );
        return { ok: true, value: result.rows.map(mapRoleAssignment) };
      } catch (err) {
        return safeError("Failed to revoke all role assignments", err);
      }
    },

    async countActiveOwners(orgId: string): Promise<MembershipResult<number>> {
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `SELECT COUNT(*) AS cnt
           FROM membership_role_assignments ra
           INNER JOIN membership_organization_members m
             ON m.org_id = ra.org_id AND m.subject_id = ra.subject_id
           WHERE ra.org_id = $1
             AND ra.role = 'owner'
             AND ra.scope_kind = 'organization'
             AND ra.revoked_at IS NULL
             AND m.status = 'active'`,
          [orgId],
        );
        const cnt = Number(result.rows[0]?.cnt ?? 0);
        return { ok: true, value: cnt };
      } catch (err) {
        return safeError("Failed to count active owners", err);
      }
    },

    async countBillableMembers(orgId: string, now: Date): Promise<MembershipResult<number>> {
      // A "billable" seat is anything that grows the active membership of an
      // organization. We count:
      //   1) active organization members; plus
      //   2) pending invitations (not accepted, not revoked, not expired).
      // The two populations are disjoint by construction: an invitation that
      // has been accepted is no longer 'pending' and instead surfaces as an
      // active organization_members row, which the first sub-count picks up.
      // Both sub-counts are evaluated in a single round-trip to keep this
      // helper cheap enough to call on the create-invitation hot path.
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `SELECT
             (SELECT COUNT(*) FROM membership_organization_members
                WHERE org_id = $1 AND status = 'active')
             +
             (SELECT COUNT(*) FROM membership_organization_invitations
                WHERE org_id = $1
                  AND status = 'pending'
                  AND revoked_at IS NULL
                  AND accepted_at IS NULL
                  AND expires_at > $2)
             AS cnt`,
          [orgId, now.toISOString()],
        );
        const cnt = Number(result.rows[0]?.cnt ?? 0);
        return { ok: true, value: cnt };
      } catch (err) {
        return safeError("Failed to count billable members", err);
      }
    },
  };
}
