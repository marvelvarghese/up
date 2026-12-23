// Account deletion, messaging side (up-launch LN-4).
//
// What the platform database holds about one member for messaging, and how it
// goes. The caller revokes every device's Mailbox first (that deletes the
// envelopes waiting for it, in Durable Object storage), then calls `purge`,
// which deletes the rows in one atomic batch:
//
//   messaging_devices            every device of the member, any workspace,
//                                revoked or not; their public keys with them
//   messaging_prekeys            ON DELETE CASCADE from the devices
//   messaging_push_subscriptions ON DELETE CASCADE from the devices
//   messaging_mesh_credentials   ON DELETE CASCADE from the devices (up-mesh)
//   messaging_native_push        ON DELETE CASCADE from the devices (up-mesh MS-12)
//   messaging_conversation_mutes the conversations the member muted (up-flow FL-2)
//   messaging_blocks             the people the member blocked, and the blocks
//                                other members made of them (up-safety SF-1)
//   messaging_reports            the reports the member made, and the reports
//                                made of them (up-safety SF-2); in a step of
//                                its own just before the batch, see `purge`
//   messaging_conversation_invites the group invite links the member made (up-groups GR-3)
//   messaging_device_links       link requests the member started
//   messaging_status_items       Status the member posted
//   messaging_conversation_members  the member's place in every conversation;
//                                where they were a group's last admin, its
//                                longest-standing member takes over (HD-8)
//   messaging_conversations      conversations nobody is left in
//
// Conversations other people are still in stay: their copies of the history
// are on their devices, and the server never had a readable one. Envelopes
// the member SENT that wait in other devices' Mailboxes are ciphertext for
// those devices; they go when acknowledged, or after 30 days.
//
// D1 has no interactive transactions: `purge` is one `batch`, all or nothing,
// and every statement is idempotent, so a retry after a failure is safe.

import { isMissingTable } from "../d1/errors.js";
import { executeBatch, type SqlExecutor } from "../d1/executor.js";

export interface MemberDevice {
  id: string;
  orgId: string;
}

export interface MessagingPurgeCounts {
  devices: number;
  deviceLinks: number;
  statusItems: number;
  conversationMemberships: number;
  conversations: number;
  /** Groups left with members and no admin, where the longest-standing member took over. */
  promoted: number;
}

export interface MessagingAccountRepository {
  /** Every device the member ever registered, in any workspace, revoked or not. */
  listDevices(userId: string): Promise<MemberDevice[]>;
  /** Delete the member's messaging rows (see the file comment). Idempotent. */
  purge(userId: string): Promise<MessagingPurgeCounts>;
}

export function createMessagingAccountRepository(executor: SqlExecutor): MessagingAccountRepository {
  return {
    async listDevices(userId) {
      const result = await executor.execute<{ id: string; org_id: string }>(
        "SELECT id, org_id FROM messaging_devices WHERE user_id = $1 ORDER BY org_id, id",
        [userId],
      );
      return result.rows.map((row) => ({ id: row.id, orgId: row.org_id }));
    },

    async purge(userId) {
      // Reports first, outside the batch: this table came with the same release as this line, and a Worker can
      // deploy minutes before its migration is applied. With no table there is nothing to delete, and deleting an
      // account must not fail for it. Idempotent like the rest: if the batch below fails, a retry finds none left.
      try {
        await executor.execute("DELETE FROM messaging_reports WHERE reporter_user_id = $1 OR reported_user_id = $1", [userId]);
      } catch (error) {
        if (!isMissingTable(error, "messaging_reports")) throw error;
      }
      const results = await executeBatch(executor, [
        { text: "DELETE FROM messaging_device_links WHERE user_id = $1 RETURNING 1", params: [userId] },
        { text: "DELETE FROM messaging_status_items WHERE author_user_id = $1 RETURNING 1", params: [userId] },
        // Before their rows go: in every group where they are the only admin,
        // the longest-standing other member takes over, so the group can
        // still be managed once they are gone.
        {
          text: `UPDATE messaging_conversation_members SET role = 'admin'
WHERE left_at IS NULL AND user_id <> $1
  AND conversation_id IN (SELECT mine.conversation_id FROM messaging_conversation_members mine
                          JOIN messaging_conversations c ON c.id = mine.conversation_id
                          WHERE mine.user_id = $1 AND mine.left_at IS NULL AND mine.role = 'admin' AND c.kind = 'group')
  AND NOT EXISTS (SELECT 1 FROM messaging_conversation_members a
                  WHERE a.conversation_id = messaging_conversation_members.conversation_id
                    AND a.left_at IS NULL AND a.role = 'admin' AND a.user_id <> $1)
  AND user_id = (SELECT s.user_id FROM messaging_conversation_members s
                 WHERE s.conversation_id = messaging_conversation_members.conversation_id
                   AND s.left_at IS NULL AND s.user_id <> $1
                 ORDER BY s.joined_at, s.user_id LIMIT 1)
RETURNING 1`,
          params: [userId],
        },
        { text: "DELETE FROM messaging_conversation_members WHERE user_id = $1 RETURNING 1", params: [userId] },
        {
          text: `DELETE FROM messaging_conversations
                 WHERE NOT EXISTS (
                   SELECT 1 FROM messaging_conversation_members m
                   WHERE m.conversation_id = messaging_conversations.id
                 )
                 RETURNING 1`,
        },
        // Prekeys and push subscriptions would cascade from the devices; they
        // are deleted by name too, so nothing depends on foreign keys being on.
        { text: "DELETE FROM messaging_prekeys WHERE device_id IN (SELECT id FROM messaging_devices WHERE user_id = $1) RETURNING 1", params: [userId] },
        { text: "DELETE FROM messaging_push_subscriptions WHERE device_id IN (SELECT id FROM messaging_devices WHERE user_id = $1) RETURNING 1", params: [userId] },
        { text: "DELETE FROM messaging_mesh_credentials WHERE user_id = $1 RETURNING 1", params: [userId] },
        { text: "DELETE FROM messaging_native_push WHERE user_id = $1 RETURNING 1", params: [userId] },
        { text: "DELETE FROM messaging_devices WHERE user_id = $1 RETURNING 1", params: [userId] },
        // Last, so the index the answer reads (results[8]) stays where it is.
        { text: "DELETE FROM messaging_conversation_mutes WHERE user_id = $1 RETURNING 1", params: [userId] },
        { text: "DELETE FROM messaging_blocks WHERE blocker_user_id = $1 OR blocked_user_id = $1 RETURNING 1", params: [userId] },
      ]);
      // up-groups GR-3: the invite links the member made (a group's admin makes a new one).
      // On its own and after the rest: a Worker can go live minutes before
      // migration 380 has applied, and deleting an account must not wait for
      // a table that, not existing yet, holds nothing of the member's.
      try {
        await executor.execute("DELETE FROM messaging_conversation_invites WHERE created_by = $1", [userId]);
      } catch (error) {
        if (!/no such table/i.test(error instanceof Error ? error.message : String(error))) throw error;
      }
      return {
        deviceLinks: results[0]!.rowCount,
        statusItems: results[1]!.rowCount,
        promoted: results[2]!.rowCount,
        conversationMemberships: results[3]!.rowCount,
        conversations: results[4]!.rowCount,
        devices: results[9]!.rowCount,
      };
    },
  };
}
