// Account deletion, membership side (up-launch LN-4).
//
// A person's memberships go with their account. Two rules decide what
// happens to the workspaces themselves:
//
// - A workspace where they are the LAST active owner and other people are
//   still active members blocks the deletion: someone else must be made an
//   owner first, exactly as when leaving (leave-organization). `blockers`
//   lists them; nothing is deleted while there are any.
// - A workspace where they are the ONLY active member goes with them: it is
//   marked `deleted`, its name and slug are replaced (they may be personal,
//   and the slug becomes free again), and its pending invitations are
//   deleted.
//
// Then `purge` deletes, in one atomic batch: every member row and role
// assignment of the subject in any workspace and any state, and every
// invitation addressed to their email. Invitations they SENT stay with the
// workspace that sent them (they are the workspace's records, and name the
// invitee, not the inviter); they expire and are removed by retention.
//
// D1 has no interactive transactions. The sole-member rule is evaluated
// inside the purge's own statements, so a workspace that gained a member
// since the caller looked is not deleted. The blocker rule is checked by the
// caller just before `purge`; a workspace that loses its other owner in that
// moment is left without an owner, which the workspace's members see and an
// operator can fix (Settings → Members). That window is one request long.

import { executeBatch, type SqlExecutor } from "../d1/executor.js";

export interface WorkspaceRef {
  id: string;
  slug: string;
  name: string;
}

export interface MembershipPurgeCounts {
  workspacesDeleted: number;
  memberships: number;
  roleAssignments: number;
  invitationsToThem: number;
}

export interface MembershipAccountRepository {
  /** Workspaces where the subject is the last owner while others are still members. */
  blockers(subjectId: string): Promise<WorkspaceRef[]>;
  /** Delete the subject's memberships (see the file comment). Idempotent. */
  purge(subjectId: string, emailLower: string, now: Date): Promise<MembershipPurgeCounts>;
}

/** Active workspaces where `$1` is the only active member. */
const SOLE_MEMBER_ORGS = `
  SELECT m.org_id FROM membership_organization_members m
  JOIN membership_organizations o ON o.id = m.org_id AND o.status = 'active'
  WHERE m.subject_id = $1 AND m.status = 'active'
    AND NOT EXISTS (
      SELECT 1 FROM membership_organization_members other
      WHERE other.org_id = m.org_id AND other.status = 'active' AND other.subject_id <> $1
    )`;

export function createMembershipAccountRepository(executor: SqlExecutor): MembershipAccountRepository {
  return {
    async blockers(subjectId) {
      const result = await executor.execute<{ id: string; slug: string; name: string }>(
        `SELECT o.id, o.slug, o.name FROM membership_organizations o
         WHERE o.status = 'active'
           AND EXISTS (
             SELECT 1 FROM membership_role_assignments ra
             WHERE ra.org_id = o.id AND ra.subject_id = $1 AND ra.role = 'owner'
               AND ra.scope_kind = 'organization' AND ra.revoked_at IS NULL
           )
           AND EXISTS (
             SELECT 1 FROM membership_organization_members me
             WHERE me.org_id = o.id AND me.subject_id = $1 AND me.status = 'active'
           )
           AND EXISTS (
             SELECT 1 FROM membership_organization_members other
             WHERE other.org_id = o.id AND other.status = 'active' AND other.subject_id <> $1
           )
           AND NOT EXISTS (
             SELECT 1 FROM membership_role_assignments ra2
             JOIN membership_organization_members m2
               ON m2.org_id = ra2.org_id AND m2.subject_id = ra2.subject_id AND m2.status = 'active'
             WHERE ra2.org_id = o.id AND ra2.subject_id <> $1 AND ra2.role = 'owner'
               AND ra2.scope_kind = 'organization' AND ra2.revoked_at IS NULL
           )
         ORDER BY o.slug`,
        [subjectId],
      );
      return result.rows.map((row) => ({ id: row.id, slug: row.slug, name: row.name }));
    },

    async purge(subjectId, emailLower, now) {
      const at = now.toISOString();
      const results = await executeBatch(executor, [
        {
          text: `DELETE FROM membership_organization_invitations
                 WHERE status = 'pending' AND org_id IN (${SOLE_MEMBER_ORGS})
                 RETURNING 1`,
          params: [subjectId],
        },
        {
          text: `UPDATE membership_organizations
                 SET status = 'deleted', name = 'Deleted workspace',
                     slug = 'deleted-' || id, slug_lower = 'deleted-' || id, updated_at = $2
                 WHERE id IN (${SOLE_MEMBER_ORGS})
                 RETURNING 1`,
          params: [subjectId, at],
        },
        { text: "DELETE FROM membership_organization_invitations WHERE email_lower = $1 RETURNING 1", params: [emailLower] },
        { text: "DELETE FROM membership_role_assignments WHERE subject_id = $1 RETURNING 1", params: [subjectId] },
        { text: "DELETE FROM membership_organization_members WHERE subject_id = $1 RETURNING 1", params: [subjectId] },
      ]);
      return {
        workspacesDeleted: results[1]!.rowCount,
        invitationsToThem: results[2]!.rowCount,
        roleAssignments: results[3]!.rowCount,
        memberships: results[4]!.rowCount,
      };
    },
  };
}
