// Group invite links (up-groups GR-3): `messaging_conversation_invites`
// (migration 380). One live link per group: a random token an admin makes,
// reads, resets or removes, and that any member of the workspace can join
// the group with.
//
// The same rule as ./conversations.ts: D1 has no interactive transactions.
// Every write carries in SQL the facts it relies on (the conversation is a
// group of this workspace, the actor is its admin right now, the token is
// the live one, the group is not full).

import type { SqlExecutor, SqlRow } from "../d1/executor.js";
import { executeBatch } from "../d1/executor.js";
import type { Conversation, ConversationMember } from "./types.js";

export interface ConversationInviteRecord {
  conversationId: string;
  orgId: string;
  token: string;
  createdBy: string;
  createdAt: string;
}

export type ConversationInviteError =
  /** No such group in this workspace, the caller is not in it, or (joining) there is no link or the token is not the live one. */
  | { kind: "not_found" }
  /** Only an admin of the group reads, makes, resets or removes its link. */
  | { kind: "forbidden" }
  /** A direct conversation has no link. */
  | { kind: "direct_immutable" }
  /** Joining would take the group past its member limit. */
  | { kind: "conversation_full" }
  | { kind: "internal"; message: string };

export type ConversationInviteResult<T> = { ok: true; value: T } | { ok: false; error: ConversationInviteError };

export interface JoinByInviteOutput {
  conversation: Conversation;
  members: ConversationMember[];
  /** False when the caller was in the group already. */
  joined: boolean;
}

export interface ConversationInviteRepository {
  /** The group's link, for one of its admins; null when it has none. */
  get(orgId: string, conversationId: string, actorId: string): Promise<ConversationInviteResult<ConversationInviteRecord | null>>;
  /** Make the link, or replace it: the old token stops working in the same statement. */
  put(input: { orgId: string; conversationId: string; actorId: string; token: string; now: Date }): Promise<ConversationInviteResult<ConversationInviteRecord>>;
  /** Turn the link off. */
  remove(orgId: string, conversationId: string, actorId: string): Promise<ConversationInviteResult<{ removed: boolean }>>;
  /** Add `userId` to the group as a plain member if `token` is its live link. The caller has checked they are in the workspace. */
  join(input: { orgId: string; conversationId: string; userId: string; token: string; maxMembers: number; now: Date }): Promise<ConversationInviteResult<JoinByInviteOutput>>;
}

const COLUMNS = "conversation_id, org_id, token, created_by, created_at";
const CONVERSATION_COLUMNS = "id, org_id, kind, created_by, created_at";
const MEMBER_COLUMNS = "conversation_id, user_id, role, joined_at";
const CURRENT_MEMBERS_SQL = `SELECT ${MEMBER_COLUMNS} FROM messaging_conversation_members
WHERE conversation_id = $1 AND left_at IS NULL
ORDER BY joined_at, user_id`;

function map(row: SqlRow): ConversationInviteRecord {
  return {
    conversationId: String(row.conversation_id),
    orgId: String(row.org_id),
    token: String(row.token),
    createdBy: String(row.created_by),
    createdAt: String(row.created_at),
  };
}

function mapConversation(row: SqlRow): Conversation {
  return {
    id: row.id as string,
    orgId: row.org_id as string,
    kind: row.kind as Conversation["kind"],
    createdBy: row.created_by as string,
    createdAt: new Date(row.created_at as string),
  };
}

function mapMember(row: SqlRow): ConversationMember {
  return {
    conversationId: row.conversation_id as string,
    userId: row.user_id as string,
    role: row.role as ConversationMember["role"],
    joinedAt: new Date(row.joined_at as string),
  };
}

const internal = (message: string) => ({ ok: false as const, error: { kind: "internal" as const, message } });

/** True while $1 is a GROUP in the workspace given. */
const isGroupIn = (orgParam: string) => `EXISTS (SELECT 1 FROM messaging_conversations c
    WHERE c.id = $1 AND c.org_id = ${orgParam} AND c.kind = 'group')`;

/** True while the user given is a current ADMIN of the conversation in $1. */
const isCurrentAdmin = (userParam: string) => `EXISTS (SELECT 1 FROM messaging_conversation_members a
    WHERE a.conversation_id = $1 AND a.user_id = ${userParam} AND a.left_at IS NULL AND a.role = 'admin')`;

export function createConversationInviteRepository(executor: SqlExecutor): ConversationInviteRepository {
  /** Why an admin's request found nothing to act on: who the actor is to this conversation. */
  async function standing(orgId: string, conversationId: string, actorId: string): Promise<ConversationInviteError | null> {
    const results = await executeBatch(executor, [
      { text: `SELECT kind FROM messaging_conversations WHERE id = $1 AND org_id = $2`, params: [conversationId, orgId] },
      {
        text: `SELECT role FROM messaging_conversation_members WHERE conversation_id = $1 AND user_id = $2 AND left_at IS NULL`,
        params: [conversationId, actorId],
      },
    ]);
    const kind = results[0]?.rows[0]?.kind;
    const role = results[1]?.rows[0]?.role;
    if (!kind || !role) return { kind: "not_found" };
    if (kind === "direct") return { kind: "direct_immutable" };
    if (role !== "admin") return { kind: "forbidden" };
    return null;
  }

  return {
    async get(orgId, conversationId, actorId) {
      try {
        const refused = await standing(orgId, conversationId, actorId);
        if (refused) return { ok: false, error: refused };
        const found = await executor.execute(
          `SELECT ${COLUMNS} FROM messaging_conversation_invites
WHERE conversation_id = $1 AND org_id = $2 AND ${isCurrentAdmin("$3")}`,
          [conversationId, orgId, actorId],
        );
        const row = found.rows[0];
        return { ok: true, value: row ? map(row) : null };
      } catch {
        return internal("Failed to read the invite link");
      }
    },

    async put(input) {
      try {
        const refused = await standing(input.orgId, input.conversationId, input.actorId);
        if (refused) return { ok: false, error: refused };
        const saved = await executor.execute(
          `INSERT INTO messaging_conversation_invites (${COLUMNS})
SELECT $1, $2, $3, $4, $5
WHERE ${isGroupIn("$2")} AND ${isCurrentAdmin("$4")}
ON CONFLICT (conversation_id) DO UPDATE SET
  token = excluded.token, created_by = excluded.created_by, created_at = excluded.created_at
RETURNING ${COLUMNS}`,
          [input.conversationId, input.orgId, input.token, input.actorId, input.now.toISOString()],
        );
        const row = saved.rows[0];
        // The read said the actor was the group's admin; by the write they were not.
        return row ? { ok: true, value: map(row) } : { ok: false, error: { kind: "forbidden" } };
      } catch {
        return internal("Failed to save the invite link");
      }
    },

    async remove(orgId, conversationId, actorId) {
      try {
        const refused = await standing(orgId, conversationId, actorId);
        if (refused) return { ok: false, error: refused };
        const removed = await executor.execute(
          `DELETE FROM messaging_conversation_invites
WHERE conversation_id = $1 AND org_id = $2 AND ${isCurrentAdmin("$3")}
RETURNING conversation_id`,
          [conversationId, orgId, actorId],
        );
        return { ok: true, value: { removed: removed.rows.length > 0 } };
      } catch {
        return internal("Failed to remove the invite link");
      }
    },

    async join(input) {
      const { orgId, conversationId, userId, token } = input;
      const nowIso = input.now.toISOString();
      // True while the token given is this group's live link, in this workspace.
      const tokenIsLive = `EXISTS (SELECT 1 FROM messaging_conversation_invites i
    WHERE i.conversation_id = $1 AND i.org_id = $4 AND i.token = $5)`;
      let results;
      try {
        results = await executeBatch(executor, [
          // Was the caller in the group already? Read in the same batch as the write, before it.
          {
            text: `SELECT 1 AS present FROM messaging_conversation_members
WHERE conversation_id = $1 AND user_id = $2 AND left_at IS NULL
  AND EXISTS (SELECT 1 FROM messaging_conversation_invites i WHERE i.conversation_id = $1 AND i.org_id = $3 AND i.token = $4)`,
            params: [conversationId, userId, orgId, token],
          },
          // Someone who left gets their row back, as a plain member with a new joined_at.
          {
            text: `INSERT INTO messaging_conversation_members (conversation_id, user_id, role, joined_at, left_at)
SELECT $1, $2, 'member', $3, NULL
WHERE ${isGroupIn("$4")}
  AND ${tokenIsLive}
  AND (SELECT COUNT(*) FROM messaging_conversation_members m
       WHERE m.conversation_id = $1 AND m.left_at IS NULL) < $6
ON CONFLICT (conversation_id, user_id) DO UPDATE SET
  left_at = NULL,
  joined_at = excluded.joined_at,
  role = 'member'
WHERE messaging_conversation_members.left_at IS NOT NULL
RETURNING user_id`,
            params: [conversationId, userId, nowIso, orgId, token, input.maxMembers],
          },
          {
            text: `SELECT ${CONVERSATION_COLUMNS} FROM messaging_conversations c
WHERE c.id = $1 AND c.org_id = $2 AND c.kind = 'group'
  AND EXISTS (SELECT 1 FROM messaging_conversation_invites i WHERE i.conversation_id = $1 AND i.org_id = $2 AND i.token = $3)`,
            params: [conversationId, orgId, token],
          },
          { text: CURRENT_MEMBERS_SQL, params: [conversationId] },
        ]);
      } catch {
        return internal("Failed to join the group");
      }
      const row = results[2]?.rows[0];
      // No such group here, no link, or not this token: one answer for all three.
      if (!row) return { ok: false, error: { kind: "not_found" } };
      const already = (results[0]?.rows.length ?? 0) > 0;
      const joined = (results[1]?.rows.length ?? 0) > 0;
      if (!already && !joined) return { ok: false, error: { kind: "conversation_full" } };
      return { ok: true, value: { conversation: mapConversation(row), members: (results[3]?.rows ?? []).map(mapMember), joined } };
    },
  };
}
