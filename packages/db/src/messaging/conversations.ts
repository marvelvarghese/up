import type { SqlExecutor, SqlRow, SqlStatement } from "../d1/executor.js";
import { executeBatch } from "../d1/executor.js";
import type {
  Conversation,
  ConversationDevice,
  ConversationMember,
  ConversationPage,
  ConversationPageParams,
  ConversationRepository,
  ConversationResult,
  ConversationWithMembers,
  CreateConversationInput,
  CreateConversationOutput,
  SendContext,
  UpdateConversationMembersInput,
  UpdateConversationMembersOutput,
} from "./types.js";

// Conversations and their members: `messaging_conversations` and
// `messaging_conversation_members` (migration 201).
//
// The same rule as next door (./repository.ts): D1 HAS NO INTERACTIVE
// TRANSACTIONS. A write is one statement or one atomic batch decided up
// front, and every statement that depends on a fact carries that fact as its
// own guard in SQL (the conversation is a group in this workspace; the actor
// is still its admin; the group is not full) rather than trusting a read that
// happened earlier in JavaScript. The earlier read only chooses which error
// to report.
//
// Nothing in these tables is message content. There is no title column and
// there never will be: a group's name travels inside encrypted messages.

const CONVERSATION_COLUMNS = "id, org_id, kind, created_by, created_at";
const MEMBER_COLUMNS = "conversation_id, user_id, role, joined_at";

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

function internal(message: string): ConversationResult<never> {
  return { ok: false, error: { kind: "internal", message } };
}

/** Current members of the conversation in $1, longest-standing first. */
const CURRENT_MEMBERS_SQL = `SELECT ${MEMBER_COLUMNS} FROM messaging_conversation_members
WHERE conversation_id = $1 AND left_at IS NULL
ORDER BY joined_at, user_id`;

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

export function createConversationRepository(executor: SqlExecutor): ConversationRepository {
  return {
    async createConversation(input: CreateConversationInput): Promise<ConversationResult<CreateConversationOutput>> {
      const nowIso = input.now.toISOString();
      let results;
      try {
        results = await executeBatch(executor, [
          // A direct conversation's id is derived from its pair, so a second
          // request for the same pair lands on the first one's primary key
          // and inserts nothing. Two racing requests cannot both create one.
          {
            text: `INSERT INTO messaging_conversations (id, org_id, kind, created_by, created_at)
VALUES ($1, $2, $3, $4, $5)
ON CONFLICT (id) DO NOTHING
RETURNING id`,
            params: [input.id, input.orgId, input.kind, input.createdBy, nowIso],
          },
          // Guarded on the row being the conversation this request means, so
          // an id that somehow belongs to another workspace gains no members.
          {
            text: `INSERT INTO messaging_conversation_members (conversation_id, user_id, role, joined_at)
SELECT $1, json_extract(j.value, '$.userId'), json_extract(j.value, '$.role'), $2
FROM json_each($3) AS j
WHERE EXISTS (SELECT 1 FROM messaging_conversations c WHERE c.id = $1 AND c.org_id = $4 AND c.kind = $5)
ON CONFLICT (conversation_id, user_id) DO NOTHING`,
            params: [input.id, nowIso, JSON.stringify(input.members), input.orgId, input.kind],
          },
          {
            text: `SELECT ${CONVERSATION_COLUMNS} FROM messaging_conversations
WHERE id = $1 AND org_id = $2 AND kind = $3`,
            params: [input.id, input.orgId, input.kind],
          },
          { text: CURRENT_MEMBERS_SQL, params: [input.id] },
        ]);
      } catch {
        return internal("Failed to create conversation");
      }

      const row = results[2]?.rows[0];
      if (!row) return internal("Conversation id is taken");
      return {
        ok: true,
        value: {
          conversation: mapConversation(row),
          members: (results[3]?.rows ?? []).map(mapMember),
          created: (results[0]?.rows.length ?? 0) > 0,
        },
      };
    },

    async getConversationForMember(
      orgId: string,
      conversationId: string,
      userId: string,
    ): Promise<ConversationResult<ConversationWithMembers>> {
      let results;
      try {
        results = await executeBatch(executor, [
          {
            text: `SELECT ${CONVERSATION_COLUMNS} FROM messaging_conversations c
WHERE c.id = $1 AND c.org_id = $2
  AND EXISTS (SELECT 1 FROM messaging_conversation_members m
              WHERE m.conversation_id = c.id AND m.user_id = $3 AND m.left_at IS NULL)`,
            params: [conversationId, orgId, userId],
          },
          { text: CURRENT_MEMBERS_SQL, params: [conversationId] },
        ]);
      } catch {
        return internal("Failed to read conversation");
      }
      const row = results[0]?.rows[0];
      if (!row) return { ok: false, error: { kind: "not_found" } };
      return {
        ok: true,
        value: { conversation: mapConversation(row), members: (results[1]?.rows ?? []).map(mapMember) },
      };
    },

    async listConversationsForMember(
      orgId: string,
      userId: string,
      params: ConversationPageParams,
    ): Promise<ConversationResult<ConversationPage>> {
      try {
        const fetchLimit = params.limit + 1;
        const page = await executor.execute(
          `SELECT c.id, c.org_id, c.kind, c.created_by, c.created_at
FROM messaging_conversations c
JOIN messaging_conversation_members m ON m.conversation_id = c.id
WHERE c.org_id = $1 AND m.user_id = $2 AND m.left_at IS NULL
  AND ($4 IS NULL OR (c.created_at, c.id) < ($4, $5))
ORDER BY c.created_at DESC, c.id DESC
LIMIT $3`,
          [orgId, userId, fetchLimit, params.cursor?.createdAt ?? null, params.cursor?.id ?? null],
        );
        const conversations = page.rows.map(mapConversation);
        let nextCursor: ConversationPage["nextCursor"] = null;
        if (conversations.length > params.limit) {
          conversations.pop();
          const last = conversations[conversations.length - 1]!;
          nextCursor = { createdAt: last.createdAt.toISOString(), id: last.id };
        }
        if (conversations.length === 0) return { ok: true, value: { items: [], nextCursor: null } };

        // One statement for the whole page's members. The ids travel as one
        // JSON parameter: D1 caps bound parameters at 100 per statement.
        const members = await executor.execute(
          `SELECT ${MEMBER_COLUMNS} FROM messaging_conversation_members
WHERE conversation_id IN (SELECT value FROM json_each($1)) AND left_at IS NULL
ORDER BY joined_at, user_id`,
          [JSON.stringify(conversations.map((c) => c.id))],
        );
        const byConversation = new Map<string, ConversationMember[]>();
        for (const row of members.rows) {
          const member = mapMember(row);
          const list = byConversation.get(member.conversationId);
          if (list) list.push(member);
          else byConversation.set(member.conversationId, [member]);
        }
        return {
          ok: true,
          value: {
            items: conversations.map((conversation) => ({
              conversation,
              members: byConversation.get(conversation.id) ?? [],
            })),
            nextCursor,
          },
        };
      } catch {
        return internal("Failed to list conversations");
      }
    },

    async updateConversationMembers(
      input: UpdateConversationMembersInput,
    ): Promise<ConversationResult<UpdateConversationMembersOutput>> {
      const { orgId, conversationId, actorId } = input;
      const nowIso = input.now.toISOString();

      // Read first, to say WHY a request is refused. The batch below does not
      // trust this read: each statement repeats the fact it relies on.
      let before: ConversationWithMembers;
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
        before = { conversation: mapConversation(row), members: (results[1]?.rows ?? []).map(mapMember) };
      } catch {
        return internal("Failed to read conversation");
      }

      const actor = before.members.find((m) => m.userId === actorId);
      if (!actor) return { ok: false, error: { kind: "not_found" } };
      if (before.conversation.kind === "direct") return { ok: false, error: { kind: "direct_immutable" } };

      const current = new Set(before.members.map((m) => m.userId));
      const removeOthers = input.remove.filter((id) => id !== actorId);
      const leaving = input.remove.includes(actorId);
      if (actor.role !== "admin" && (input.add.length > 0 || removeOthers.length > 0)) {
        return { ok: false, error: { kind: "forbidden" } };
      }
      const newcomers = input.add.filter((id) => !current.has(id));
      const departing = removeOthers.filter((id) => current.has(id)).length;
      if (newcomers.length > 0 && current.size - departing + newcomers.length > input.maxMembers) {
        return { ok: false, error: { kind: "conversation_full" } };
      }

      // Order matters and is fixed: other people out, new people in, the
      // actor out last. So an admin can swap members at the limit, and an
      // admin who adds people and leaves in one call is still the admin when
      // the adds run.
      const statements: SqlStatement[] = [];
      let removeIndex = -1;
      let addIndex = -1;
      let leaveIndex = -1;

      if (removeOthers.length > 0) {
        removeIndex = statements.length;
        statements.push({
          text: `UPDATE messaging_conversation_members SET left_at = $2
WHERE conversation_id = $1 AND left_at IS NULL
  AND user_id IN (SELECT value FROM json_each($3))
  AND user_id <> $4
  AND ${isGroupIn("$5")}
  AND ${isCurrentAdmin("$4")}
RETURNING user_id`,
          params: [conversationId, nowIso, JSON.stringify(removeOthers), actorId, orgId],
        });
      }
      if (input.add.length > 0) {
        addIndex = statements.length;
        // All of the adds or none: the size guard counts the whole set, so a
        // racing add cannot leave half of this one applied past the limit.
        // Someone who left gets their row back with a new joined_at.
        statements.push({
          text: `INSERT INTO messaging_conversation_members (conversation_id, user_id, role, joined_at, left_at)
SELECT $1, j.value, 'member', $2, NULL
FROM json_each($3) AS j
WHERE ${isGroupIn("$5")}
  AND ${isCurrentAdmin("$4")}
  AND (SELECT COUNT(*) FROM messaging_conversation_members m
       WHERE m.conversation_id = $1 AND m.left_at IS NULL)
    + (SELECT COUNT(*) FROM json_each($3) AS n
       WHERE NOT EXISTS (SELECT 1 FROM messaging_conversation_members x
                         WHERE x.conversation_id = $1 AND x.user_id = n.value AND x.left_at IS NULL))
    <= $6
ON CONFLICT (conversation_id, user_id) DO UPDATE SET
  left_at = NULL,
  joined_at = excluded.joined_at,
  role = 'member'
WHERE messaging_conversation_members.left_at IS NOT NULL
RETURNING user_id`,
          params: [conversationId, nowIso, JSON.stringify(input.add), actorId, orgId, input.maxMembers],
        });
      }
      if (leaving) {
        leaveIndex = statements.length;
        statements.push({
          text: `UPDATE messaging_conversation_members SET left_at = $2
WHERE conversation_id = $1 AND user_id = $3 AND left_at IS NULL
  AND ${isGroupIn("$4")}
RETURNING user_id`,
          params: [conversationId, nowIso, actorId, orgId],
        });
      }
      // A group is never left without an admin while it has members: when the
      // last one has gone, the longest-standing member takes over.
      const promoteIndex = statements.length;
      statements.push({
        text: `UPDATE messaging_conversation_members SET role = 'admin'
WHERE conversation_id = $1 AND left_at IS NULL
  AND ${isGroupIn("$2")}
  AND NOT EXISTS (SELECT 1 FROM messaging_conversation_members a
                  WHERE a.conversation_id = $1 AND a.left_at IS NULL AND a.role = 'admin')
  AND user_id = (SELECT s.user_id FROM messaging_conversation_members s
                 WHERE s.conversation_id = $1 AND s.left_at IS NULL
                 ORDER BY s.joined_at, s.user_id LIMIT 1)
RETURNING user_id`,
        params: [conversationId, orgId],
      });
      const membersIndex = statements.length;
      statements.push({ text: CURRENT_MEMBERS_SQL, params: [conversationId] });

      let results;
      try {
        results = await executeBatch(executor, statements);
      } catch {
        return internal("Failed to update conversation members");
      }

      const ids = (index: number): string[] =>
        index >= 0 ? (results[index]?.rows ?? []).map((r) => r.user_id as string) : [];
      const added = ids(addIndex);
      const members = (results[membersIndex]?.rows ?? []).map(mapMember);

      // The add statement applied nothing although the read above said it
      // could: a concurrent change filled the group or took the actor's
      // admin role between the read and the batch. Whatever the batch DID
      // apply (removals) stands; the caller sees the refusal and the next
      // read of the conversation shows where things are.
      if (newcomers.length > 0 && added.length === 0) {
        const stillAdmin = members.some((m) => m.userId === actorId && m.role === "admin") || leaving;
        return { ok: false, error: { kind: stillAdmin ? "conversation_full" : "forbidden" } };
      }

      return {
        ok: true,
        value: {
          conversation: before.conversation,
          members,
          added,
          removed: [...ids(removeIndex), ...ids(leaveIndex)],
          promoted: ids(promoteIndex),
        },
      };
    },

    async loadSendContext(orgId: string, conversationId: string): Promise<ConversationResult<SendContext>> {
      let results;
      try {
        // One atomic batch: the members and the devices describe the same
        // instant, so a device list built from them is never a mix of two.
        results = await executeBatch(executor, [
          {
            text: `SELECT ${CONVERSATION_COLUMNS} FROM messaging_conversations WHERE id = $1 AND org_id = $2`,
            params: [conversationId, orgId],
          },
          { text: CURRENT_MEMBERS_SQL, params: [conversationId] },
          {
            text: `SELECT d.id, d.user_id, d.device_number
FROM messaging_devices d
JOIN messaging_conversation_members m ON m.user_id = d.user_id
WHERE m.conversation_id = $1 AND m.left_at IS NULL
  AND d.org_id = $2 AND d.revoked_at IS NULL
ORDER BY d.user_id, d.created_at, d.id`,
            params: [conversationId, orgId],
          },
        ]);
      } catch {
        return internal("Failed to read conversation");
      }
      const row = results[0]?.rows[0];
      if (!row) return { ok: false, error: { kind: "not_found" } };
      const devices: ConversationDevice[] = (results[2]?.rows ?? []).map((r) => ({
        id: r.id as string,
        userId: r.user_id as string,
        deviceNumber: Number(r.device_number),
      }));
      return {
        ok: true,
        value: {
          conversation: mapConversation(row),
          members: (results[1]?.rows ?? []).map(mapMember),
          devices,
        },
      };
    },
  };
}
