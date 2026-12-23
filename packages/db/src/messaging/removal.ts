// A person removed from a workspace, messaging side (up-hardening HD-8).
//
// When someone is removed from a workspace or leaves it, what messaging holds
// for them THERE ends, in one atomic batch:
//
//   messaging_devices            every active device of theirs in the
//                                workspace is revoked (the row stays, with
//                                `revoked_at`, so the device is on the mesh
//                                revocation list of every later offline pack)
//   messaging_prekeys            dropped with the devices
//   messaging_push_subscriptions dropped with the devices
//   messaging_native_push        dropped with the devices
//   messaging_mesh_credentials   dropped with the devices
//   messaging_device_links       their pending link requests in the workspace
//   messaging_status_items       Status they posted in the workspace
//   messaging_conversation_members  they have left every conversation of the
//                                workspace (`left_at`), and where they were a
//                                group's last admin its longest-standing
//                                member takes over
//
// The caller then revokes each device's Mailbox (closing its socket and
// deleting the envelopes waiting for it). Their other workspaces are not
// touched.
//
// D1 has no interactive transactions: `remove` is one `batch`, all or
// nothing, and every statement is idempotent, so a retry is safe.

import { executeBatch, type SqlExecutor, type SqlStatement } from "../d1/executor.js";

export interface MemberRemovalCounts {
  /** Devices this call revoked (already-revoked ones are not counted). */
  devicesRevoked: { id: string; name: string }[];
  /** Conversations this call marked them as having left. */
  conversationsLeft: number;
  /** Groups whose longest-standing member became admin, with who. */
  promoted: { conversationId: string; userId: string }[];
  statusItems: number;
}

export interface StaleMember {
  orgId: string;
  userId: string;
}

export interface MemberRemovalRepository {
  /** Every device of the person in this workspace, revoked or not. */
  listDevices(orgId: string, userId: string): Promise<string[]>;
  /** End the person's messaging in this workspace (see the file comment). Idempotent. */
  remove(orgId: string, userId: string, now: Date): Promise<MemberRemovalCounts>;
  /**
   * People who still have an active device or a place in a conversation in a
   * workspace where they hold no role any more (every role assignment
   * revoked, which is what a removal or a leave does). The backstop for a
   * removal whose call to messaging never arrived.
   */
  listStale(limit: number): Promise<StaleMember[]>;
}

/**
 * A group is never left without an admin while it has members: in every group
 * the statement's scope selects, with members and no admin, the
 * longest-standing member becomes one. `scope` is a condition on
 * `messaging_conversation_members.conversation_id`.
 */
export function promoteWhereNoAdminLeft(scope: string, params: unknown[]): SqlStatement {
  return {
    text: `UPDATE messaging_conversation_members SET role = 'admin'
WHERE left_at IS NULL
  AND ${scope}
  AND EXISTS (SELECT 1 FROM messaging_conversations c
              WHERE c.id = messaging_conversation_members.conversation_id AND c.kind = 'group')
  AND NOT EXISTS (SELECT 1 FROM messaging_conversation_members a
                  WHERE a.conversation_id = messaging_conversation_members.conversation_id
                    AND a.left_at IS NULL AND a.role = 'admin')
  AND user_id = (SELECT s.user_id FROM messaging_conversation_members s
                 WHERE s.conversation_id = messaging_conversation_members.conversation_id AND s.left_at IS NULL
                 ORDER BY s.joined_at, s.user_id LIMIT 1)
RETURNING conversation_id, user_id`,
    params,
  };
}

export function createMemberRemovalRepository(executor: SqlExecutor): MemberRemovalRepository {
  const theirDevices = "SELECT id FROM messaging_devices WHERE org_id = $1 AND user_id = $2";
  const theirConversations = "SELECT id FROM messaging_conversations WHERE org_id = $1";

  return {
    async listDevices(orgId, userId) {
      const result = await executor.execute<{ id: string }>(`${theirDevices} ORDER BY id`, [orgId, userId]);
      return result.rows.map((row) => row.id);
    },

    async remove(orgId, userId, now) {
      const at = now.toISOString();
      const results = await executeBatch(executor, [
        // The devices' keys and registrations first, while the rows still say
        // which devices they are; then the devices themselves.
        { text: `DELETE FROM messaging_prekeys WHERE device_id IN (${theirDevices}) RETURNING 1`, params: [orgId, userId] },
        { text: `DELETE FROM messaging_push_subscriptions WHERE device_id IN (${theirDevices}) RETURNING 1`, params: [orgId, userId] },
        { text: `DELETE FROM messaging_native_push WHERE device_id IN (${theirDevices}) RETURNING 1`, params: [orgId, userId] },
        { text: `DELETE FROM messaging_mesh_credentials WHERE device_id IN (${theirDevices}) RETURNING 1`, params: [orgId, userId] },
        { text: "DELETE FROM messaging_device_links WHERE org_id = $1 AND user_id = $2 RETURNING 1", params: [orgId, userId] },
        { text: "DELETE FROM messaging_status_items WHERE org_id = $1 AND author_user_id = $2 RETURNING 1", params: [orgId, userId] },
        {
          text: `UPDATE messaging_devices SET revoked_at = $3
WHERE org_id = $1 AND user_id = $2 AND revoked_at IS NULL
RETURNING id, name`,
          params: [orgId, userId, at],
        },
        {
          text: `UPDATE messaging_conversation_members SET left_at = $3
WHERE user_id = $2 AND left_at IS NULL
  AND conversation_id IN (${theirConversations})
RETURNING conversation_id`,
          params: [orgId, userId, at],
        },
        // After they have left: any group of the workspace with members and
        // no admin gets one.
        promoteWhereNoAdminLeft(`conversation_id IN (${theirConversations})`, [orgId]),
      ]);
      return {
        statusItems: results[5]!.rowCount,
        devicesRevoked: results[6]!.rows.map((row) => ({ id: String(row.id), name: String(row.name ?? "") })),
        conversationsLeft: results[7]!.rowCount,
        promoted: results[8]!.rows.map((row) => ({ conversationId: String(row.conversation_id), userId: String(row.user_id) })),
      };
    },

    async listStale(limit) {
      // "No longer a member" by the same record every messaging route is
      // gated on: membership-worker answers the gate from the role
      // assignments that have not been revoked, and a removal or a leave
      // revokes them all. Anyone with ANY live assignment in the workspace is
      // left alone, so this can never end the messaging of someone the gate
      // would still let in.
      const notActive = (org: string, user: string) =>
        `NOT EXISTS (SELECT 1 FROM membership_role_assignments ra
                     WHERE ra.org_id = ${org} AND ra.subject_id = ${user} AND ra.revoked_at IS NULL)`;
      const result = await executor.execute<{ org_id: string; user_id: string }>(
        `SELECT org_id, user_id FROM (
           SELECT d.org_id AS org_id, d.user_id AS user_id FROM messaging_devices d
           WHERE d.revoked_at IS NULL AND ${notActive("d.org_id", "d.user_id")}
           UNION
           SELECT c.org_id AS org_id, m.user_id AS user_id FROM messaging_conversation_members m
           JOIN messaging_conversations c ON c.id = m.conversation_id
           WHERE m.left_at IS NULL AND ${notActive("c.org_id", "m.user_id")}
         )
         ORDER BY org_id, user_id LIMIT $1`,
        [limit],
      );
      return result.rows.map((row) => ({ orgId: row.org_id, userId: row.user_id }));
    },
  };
}
