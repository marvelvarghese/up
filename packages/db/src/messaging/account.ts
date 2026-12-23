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
//   messaging_device_links       link requests the member started
//   messaging_status_items       Status the member posted
//   messaging_conversation_members  the member's place in every conversation
//   messaging_conversations      conversations nobody is left in
//
// Conversations other people are still in stay: their copies of the history
// are on their devices, and the server never had a readable one. Envelopes
// the member SENT that wait in other devices' Mailboxes are ciphertext for
// those devices; they go when acknowledged, or after 30 days.
//
// D1 has no interactive transactions: `purge` is one `batch`, all or nothing,
// and every statement is idempotent, so a retry after a failure is safe.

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
      const results = await executeBatch(executor, [
        { text: "DELETE FROM messaging_device_links WHERE user_id = $1 RETURNING 1", params: [userId] },
        { text: "DELETE FROM messaging_status_items WHERE author_user_id = $1 RETURNING 1", params: [userId] },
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
      ]);
      return {
        deviceLinks: results[0]!.rowCount,
        statusItems: results[1]!.rowCount,
        conversationMemberships: results[2]!.rowCount,
        conversations: results[3]!.rowCount,
        devices: results[8]!.rowCount,
      };
    },
  };
}
