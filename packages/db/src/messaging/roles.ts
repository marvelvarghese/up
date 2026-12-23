// Group roles (up-groups GR-1): an admin of a group makes other members
// admins, or plain members again. Kept beside ./conversations.ts, which
// decides who is in a group; this file only decides who its admins are.
//
// The same rule as there: D1 has no interactive transactions. The read at
// the top only chooses which refusal to report; every statement of the
// batch repeats, in SQL, the facts it relies on (the conversation is a group
// of this workspace, the actor is one of its admins right now, an admin is
// left afterwards). A statement never changes a row its own guard reads:
// the actor's row is changed last and alone.

import type { SqlExecutor, SqlRow, SqlStatement } from "../d1/executor.js";
import { executeBatch } from "../d1/executor.js";
import type { Conversation, ConversationMember } from "./types.js";

export type ConversationRoleError =
  /** No such conversation in this workspace, or the caller is not a current member of it. */
  | { kind: "not_found" }
  /** A direct conversation has no roles. */
  | { kind: "direct_immutable" }
  /** Only an admin of the group changes roles. */
  | { kind: "forbidden" }
  /** An id names someone who is not a current member of the group. */
  | { kind: "not_a_member" }
  /** The change would leave the group without an admin. */
  | { kind: "last_admin" }
  | { kind: "internal"; message: string };

export type ConversationRoleResult<T> = { ok: true; value: T } | { ok: false; error: ConversationRoleError };

export interface UpdateConversationRolesInput {
  orgId: string;
  conversationId: string;
  /** Who asks: must be a current admin of the group. */
  actorId: string;
  /** Members to make admins. */
  promote: string[];
  /** Admins to make plain members again. May name the actor (stepping down). */
  demote: string[];
}

export interface UpdateConversationRolesOutput {
  conversation: Conversation;
  /** The group's current members after the change. */
  members: ConversationMember[];
  /** Whose role this call changed. Someone who already had the role is not listed. */
  promoted: string[];
  demoted: string[];
}

export interface ConversationRoleRepository {
  updateRoles(input: UpdateConversationRolesInput): Promise<ConversationRoleResult<UpdateConversationRolesOutput>>;
}

const CONVERSATION_COLUMNS = "id, org_id, kind, created_by, created_at";
const MEMBER_COLUMNS = "conversation_id, user_id, role, joined_at";
const CURRENT_MEMBERS_SQL = `SELECT ${MEMBER_COLUMNS} FROM messaging_conversation_members
WHERE conversation_id = $1 AND left_at IS NULL
ORDER BY joined_at, user_id`;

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

/** True while $1 is a GROUP in the workspace given. */
function isGroupIn(orgParam: string): string {
  return `EXISTS (SELECT 1 FROM messaging_conversations c
    WHERE c.id = $1 AND c.org_id = ${orgParam} AND c.kind = 'group')`;
}

/** True while the user given is a current ADMIN of the conversation in $1. */
function isCurrentAdmin(userParam: string): string {
  return `EXISTS (SELECT 1 FROM messaging_conversation_members a
    WHERE a.conversation_id = $1 AND a.user_id = ${userParam} AND a.left_at IS NULL AND a.role = 'admin')`;
}

export function createConversationRoleRepository(executor: SqlExecutor): ConversationRoleRepository {
  return {
    async updateRoles(input) {
      const { orgId, conversationId, actorId } = input;

      let conversation: Conversation;
      let before: ConversationMember[];
      try {
        const results = await executeBatch(executor, [
          {
            text: `SELECT ${CONVERSATION_COLUMNS} FROM messaging_conversations WHERE id = $1 AND org_id = $2`,
            params: [conversationId, orgId],
          },
          { text: CURRENT_MEMBERS_SQL, params: [conversationId] },
        ]);
        const row = results[0]?.rows[0];
        if (!row) return { ok: false, error: { kind: "not_found" } };
        conversation = mapConversation(row);
        before = (results[1]?.rows ?? []).map(mapMember);
      } catch {
        return { ok: false, error: { kind: "internal", message: "Failed to read conversation" } };
      }

      const actor = before.find((member) => member.userId === actorId);
      if (!actor) return { ok: false, error: { kind: "not_found" } };
      if (conversation.kind === "direct") return { ok: false, error: { kind: "direct_immutable" } };
      if (actor.role !== "admin") return { ok: false, error: { kind: "forbidden" } };
      const current = new Map(before.map((member) => [member.userId, member.role]));
      if (![...input.promote, ...input.demote].every((id) => current.has(id))) {
        return { ok: false, error: { kind: "not_a_member" } };
      }
      const adminsAfter = before.filter(
        (member) => input.promote.includes(member.userId) || (member.role === "admin" && !input.demote.includes(member.userId)),
      );
      if (adminsAfter.length === 0) return { ok: false, error: { kind: "last_admin" } };

      // Order is fixed: new admins first, so the group has its next admin
      // before anyone stops being one; then other admins; the actor last.
      const statements: SqlStatement[] = [];
      let promoteIndex = -1;
      let demoteOthersIndex = -1;
      let demoteSelfIndex = -1;
      const demoteOthers = input.demote.filter((id) => id !== actorId);

      if (input.promote.length > 0) {
        promoteIndex = statements.length;
        statements.push({
          text: `UPDATE messaging_conversation_members SET role = 'admin'
WHERE conversation_id = $1 AND left_at IS NULL AND role <> 'admin'
  AND user_id IN (SELECT value FROM json_each($2))
  AND user_id <> $3
  AND ${isGroupIn("$4")}
  AND ${isCurrentAdmin("$3")}
RETURNING user_id`,
          params: [conversationId, JSON.stringify(input.promote), actorId, orgId],
        });
      }
      if (demoteOthers.length > 0) {
        demoteOthersIndex = statements.length;
        // The actor's own row is not in this set, and the admin that must be
        // left is one this statement does not touch.
        statements.push({
          text: `UPDATE messaging_conversation_members SET role = 'member'
WHERE conversation_id = $1 AND left_at IS NULL AND role = 'admin'
  AND user_id IN (SELECT value FROM json_each($2))
  AND user_id <> $3
  AND ${isGroupIn("$4")}
  AND ${isCurrentAdmin("$3")}
  AND EXISTS (SELECT 1 FROM messaging_conversation_members k
              WHERE k.conversation_id = $1 AND k.left_at IS NULL AND k.role = 'admin'
                AND k.user_id NOT IN (SELECT value FROM json_each($2)))
RETURNING user_id`,
          params: [conversationId, JSON.stringify(demoteOthers), actorId, orgId],
        });
      }
      if (input.demote.includes(actorId)) {
        demoteSelfIndex = statements.length;
        statements.push({
          text: `UPDATE messaging_conversation_members SET role = 'member'
WHERE conversation_id = $1 AND user_id = $2 AND left_at IS NULL AND role = 'admin'
  AND ${isGroupIn("$3")}
  AND EXISTS (SELECT 1 FROM messaging_conversation_members k
              WHERE k.conversation_id = $1 AND k.left_at IS NULL AND k.role = 'admin' AND k.user_id <> $2)
RETURNING user_id`,
          params: [conversationId, actorId, orgId],
        });
      }
      const membersIndex = statements.length;
      statements.push({ text: CURRENT_MEMBERS_SQL, params: [conversationId] });

      let results;
      try {
        results = await executeBatch(executor, statements);
      } catch {
        return { ok: false, error: { kind: "internal", message: "Failed to update roles" } };
      }
      const ids = (index: number): string[] =>
        index >= 0 ? (results[index]?.rows ?? []).map((row) => row.user_id as string) : [];
      const members = (results[membersIndex]?.rows ?? []).map(mapMember);
      const promoted = ids(promoteIndex);
      const demoted = [...ids(demoteOthersIndex), ...ids(demoteSelfIndex)];

      // The read said the actor was an admin and something would change, yet
      // nothing did: someone took the actor's role, or the last other admin's,
      // between the read and the batch.
      const wanted =
        input.promote.some((id) => current.get(id) !== "admin") || input.demote.some((id) => current.get(id) === "admin");
      if (wanted && promoted.length === 0 && demoted.length === 0) {
        const stillAdmin = members.some((member) => member.userId === actorId && member.role === "admin");
        return { ok: false, error: { kind: stillAdmin ? "last_admin" : "forbidden" } };
      }
      return { ok: true, value: { conversation, members, promoted, demoted } };
    },
  };
}
