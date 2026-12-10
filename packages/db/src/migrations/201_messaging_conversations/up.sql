-- 201_messaging_conversations
-- Conversations and who is in them (UP3).
-- Bounded context: messaging
-- Epic: up-messenger (UP3, one-to-one messages). Design: specs/epics/up-messenger/design.md §1.
-- Idempotent: uses IF NOT EXISTS throughout.
--
-- These two tables are everything the database knows about a conversation:
-- that it exists, which workspace it is in, and who is in it. There is no
-- title, no last-message pointer, no unread count and no message. A group's
-- name is encrypted client state; envelopes live in each recipient device's
-- Mailbox Durable Object and nowhere else.
--
-- No cross-context foreign keys: org_id, created_by and user_id are opaque
-- references to membership and identity, as everywhere else in this schema.

-- ============================================================
-- Conversations
-- ============================================================

CREATE TABLE IF NOT EXISTS messaging_conversations (
  id          TEXT  PRIMARY KEY,
  org_id      TEXT  NOT NULL,
  kind        TEXT  NOT NULL,
  created_by  TEXT  NOT NULL,
  created_at  TEXT  NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),

  CONSTRAINT messaging_conversations_kind_check CHECK (kind IN ('direct', 'group'))
);

-- A workspace's conversations, newest first: the list route pages on this.
CREATE INDEX IF NOT EXISTS messaging_conversations_org_idx
  ON messaging_conversations (org_id, created_at, id);

-- table messaging_conversations: A conversation in a workspace. Every query must scope by org_id.
-- column messaging_conversations.id: Conversation UUID. Crosses the API as cnv_<32 hex>. A direct conversation's id is derived from its workspace and its two members, so the same pair can only ever have one.
-- column messaging_conversations.org_id: Owning workspace. Opaque reference, no cross-context FK.
-- column messaging_conversations.kind: direct (two members, fixed) or group.
-- column messaging_conversations.created_by: Subject id (usr_...) of the member who opened it. Opaque reference.

-- ============================================================
-- Conversation members. One row per (conversation, member), kept when the
-- member leaves: left_at is set, and cleared again if they are added back.
-- ============================================================

CREATE TABLE IF NOT EXISTS messaging_conversation_members (
  conversation_id  TEXT  NOT NULL REFERENCES messaging_conversations(id) ON DELETE CASCADE,
  user_id          TEXT  NOT NULL,
  role             TEXT  NOT NULL,
  joined_at        TEXT  NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  left_at          TEXT,

  PRIMARY KEY (conversation_id, user_id),

  CONSTRAINT messaging_conversation_members_role_check CHECK (role IN ('admin', 'member'))
);

-- A member's current conversations: the list route and every access check.
CREATE INDEX IF NOT EXISTS messaging_conversation_members_user_idx
  ON messaging_conversation_members (user_id, conversation_id)
  WHERE left_at IS NULL;

-- table messaging_conversation_members: Who is in a conversation. Reached only through a conversation row that was scoped by org_id.
-- column messaging_conversation_members.conversation_id: Owning conversation. Same-context FK, rows go with the conversation.
-- column messaging_conversation_members.user_id: The member's subject id (usr_...). Opaque reference, no cross-context FK.
-- column messaging_conversation_members.role: admin or member. Always member in a direct conversation.
-- column messaging_conversation_members.joined_at: When the member was last added.
-- column messaging_conversation_members.left_at: Set when the member leaves or is removed. NULL for a current member.
