// Blocked people (up-safety SF-1): which members a member has blocked in a
// workspace. The send path reads it to leave a blocked person's direct
// messages out of the blocker's Mailboxes; a member's devices read their own
// list. The blocked person is never told, and no query here answers "who has
// blocked me" to anyone but the send path.

import type { SqlExecutor, SqlRow } from "../d1/executor.js";

export interface BlockRecord {
  orgId: string;
  blockerUserId: string;
  blockedUserId: string;
  createdAt: string;
}

export type BlockResult<T> = { ok: true; value: T } | { ok: false; error: { code: "database_error"; message: string } };

export interface BlockRepository {
  /** Block. Blocking someone already blocked keeps the first row and its time. */
  block(input: { orgId: string; blockerUserId: string; blockedUserId: string; now: Date }): Promise<BlockResult<BlockRecord>>;
  unblock(orgId: string, blockerUserId: string, blockedUserId: string): Promise<BlockResult<{ removed: boolean }>>;
  /** The people a member has blocked in a workspace, newest first. */
  listForBlocker(orgId: string, blockerUserId: string): Promise<BlockResult<BlockRecord[]>>;
  countForBlocker(orgId: string, blockerUserId: string): Promise<BlockResult<number>>;
  /**
   * Which of `candidateUserIds` have blocked `senderUserId`. The one question
   * the send path, the mesh bridge and (later) a call's ring ask.
   */
  blockersOf(orgId: string, senderUserId: string, candidateUserIds: readonly string[]): Promise<BlockResult<Set<string>>>;
}

const fail = (message: string) => ({ ok: false as const, error: { code: "database_error" as const, message } });
const COLUMNS = "org_id, blocker_user_id, blocked_user_id, created_at";

function map(row: SqlRow): BlockRecord {
  return {
    orgId: String(row.org_id),
    blockerUserId: String(row.blocker_user_id),
    blockedUserId: String(row.blocked_user_id),
    createdAt: String(row.created_at),
  };
}

export function createBlockRepository(executor: SqlExecutor): BlockRepository {
  return {
    async block(input) {
      try {
        await executor.execute(
          `INSERT INTO messaging_blocks (${COLUMNS}) VALUES ($1, $2, $3, $4)
           ON CONFLICT (org_id, blocker_user_id, blocked_user_id) DO NOTHING`,
          [input.orgId, input.blockerUserId, input.blockedUserId, input.now.toISOString()],
        );
        const result = await executor.execute(
          `SELECT ${COLUMNS} FROM messaging_blocks WHERE org_id = $1 AND blocker_user_id = $2 AND blocked_user_id = $3`,
          [input.orgId, input.blockerUserId, input.blockedUserId],
        );
        const row = result.rows[0];
        return row ? { ok: true, value: map(row) } : fail("Block was not stored");
      } catch {
        return fail("Could not store the block");
      }
    },

    async unblock(orgId, blockerUserId, blockedUserId) {
      try {
        const result = await executor.execute(
          "DELETE FROM messaging_blocks WHERE org_id = $1 AND blocker_user_id = $2 AND blocked_user_id = $3 RETURNING 1",
          [orgId, blockerUserId, blockedUserId],
        );
        return { ok: true, value: { removed: result.rows.length > 0 } };
      } catch {
        return fail("Could not remove the block");
      }
    },

    async listForBlocker(orgId, blockerUserId) {
      try {
        const result = await executor.execute(
          `SELECT ${COLUMNS} FROM messaging_blocks WHERE org_id = $1 AND blocker_user_id = $2 ORDER BY created_at DESC, blocked_user_id`,
          [orgId, blockerUserId],
        );
        return { ok: true, value: result.rows.map(map) };
      } catch {
        return fail("Could not read blocks");
      }
    },

    async countForBlocker(orgId, blockerUserId) {
      try {
        const result = await executor.execute<{ n: number }>(
          "SELECT COUNT(*) AS n FROM messaging_blocks WHERE org_id = $1 AND blocker_user_id = $2",
          [orgId, blockerUserId],
        );
        return { ok: true, value: Number(result.rows[0]?.n ?? 0) };
      } catch {
        return fail("Could not count blocks");
      }
    },

    async blockersOf(orgId, senderUserId, candidateUserIds) {
      const candidates = [...new Set(candidateUserIds)].filter((id) => id !== senderUserId);
      if (candidates.length === 0) return { ok: true, value: new Set() };
      try {
        const placeholders = candidates.map((_, i) => `$${i + 3}`).join(", ");
        const result = await executor.execute<{ blocker_user_id: string }>(
          `SELECT blocker_user_id FROM messaging_blocks
           WHERE org_id = $1 AND blocked_user_id = $2 AND blocker_user_id IN (${placeholders})`,
          [orgId, senderUserId, ...candidates],
        );
        return { ok: true, value: new Set(result.rows.map((row) => String(row.blocker_user_id))) };
      } catch {
        return fail("Could not read blocks");
      }
    },
  };
}
