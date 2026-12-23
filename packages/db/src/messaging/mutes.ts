// Muted conversations (up-flow FL-2): which conversations a member has muted
// and until when. The send path reads it to leave out the content-free push
// for a muted conversation; a member's devices read their own list.

import type { SqlExecutor, SqlRow } from "../d1/executor.js";

export interface ConversationMuteRecord {
  conversationId: string;
  userId: string;
  orgId: string;
  /** ISO 8601, or null for "until I unmute". */
  mutedUntil: string | null;
  updatedAt: string;
}

export type MuteResult<T> = { ok: true; value: T } | { ok: false; error: { code: "database_error"; message: string } };

export interface ConversationMuteRepository {
  /** Mute, or change when a mute ends. */
  set(input: { orgId: string; conversationId: string; userId: string; mutedUntil: string | null; now: Date }): Promise<MuteResult<ConversationMuteRecord>>;
  /** Unmute. */
  clear(orgId: string, conversationId: string, userId: string): Promise<MuteResult<{ removed: boolean }>>;
  /** A member's mutes in a workspace that have not ended. */
  listForMember(orgId: string, userId: string, now: Date): Promise<MuteResult<ConversationMuteRecord[]>>;
  /** Which of `userIds` have the conversation muted right now. */
  mutedMembers(orgId: string, conversationId: string, userIds: readonly string[], now: Date): Promise<MuteResult<Set<string>>>;
}

const fail = (message: string) => ({ ok: false as const, error: { code: "database_error" as const, message } });
const COLUMNS = "conversation_id, user_id, org_id, muted_until, updated_at";

function map(row: SqlRow): ConversationMuteRecord {
  return {
    conversationId: String(row.conversation_id),
    userId: String(row.user_id),
    orgId: String(row.org_id),
    mutedUntil: row.muted_until === null || row.muted_until === undefined ? null : String(row.muted_until),
    updatedAt: String(row.updated_at),
  };
}

export function createConversationMuteRepository(executor: SqlExecutor): ConversationMuteRepository {
  return {
    async set(input) {
      try {
        const res = await executor.execute(
          `INSERT INTO messaging_conversation_mutes (${COLUMNS})
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (conversation_id, user_id) DO UPDATE SET
             org_id = excluded.org_id, muted_until = excluded.muted_until, updated_at = excluded.updated_at
           RETURNING ${COLUMNS}`,
          [input.conversationId, input.userId, input.orgId, input.mutedUntil, input.now.toISOString()],
        );
        const row = res.rows[0];
        return row ? { ok: true, value: map(row) } : fail("Could not save the mute");
      } catch {
        return fail("Could not save the mute");
      }
    },

    async clear(orgId, conversationId, userId) {
      try {
        const res = await executor.execute(
          "DELETE FROM messaging_conversation_mutes WHERE org_id = $1 AND conversation_id = $2 AND user_id = $3 RETURNING 1",
          [orgId, conversationId, userId],
        );
        return { ok: true, value: { removed: res.rows.length > 0 } };
      } catch {
        return fail("Could not remove the mute");
      }
    },

    async listForMember(orgId, userId, now) {
      try {
        const res = await executor.execute(
          `SELECT ${COLUMNS} FROM messaging_conversation_mutes
           WHERE org_id = $1 AND user_id = $2 AND (muted_until IS NULL OR muted_until > $3)
           ORDER BY conversation_id`,
          [orgId, userId, now.toISOString()],
        );
        return { ok: true, value: res.rows.map(map) };
      } catch {
        return fail("Could not read mutes");
      }
    },

    async mutedMembers(orgId, conversationId, userIds, now) {
      if (userIds.length === 0) return { ok: true, value: new Set() };
      try {
        // Everyone who has this conversation muted, then the ones asked about. Not `user_id IN (…)`
        // with a parameter per member: D1 takes at most 100 bound parameters, and a group can be
        // larger. The rows are bounded by the conversation's size.
        const res = await executor.execute(
          `SELECT user_id FROM messaging_conversation_mutes
           WHERE org_id = $1 AND conversation_id = $2 AND (muted_until IS NULL OR muted_until > $3)`,
          [orgId, conversationId, now.toISOString()],
        );
        const asked = new Set(userIds);
        return { ok: true, value: new Set(res.rows.map((row) => String(row.user_id)).filter((userId) => asked.has(userId))) };
      } catch {
        return fail("Could not read mutes");
      }
    },
  };
}
