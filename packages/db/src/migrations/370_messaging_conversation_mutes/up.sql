-- 370_messaging_conversation_mutes
-- Muted conversations (up-flow FL-2): which conversations a member has muted
-- and until when, so the server can leave out the content-free push for an
-- envelope of a muted conversation.
-- Bounded context: messaging
-- Epic: up-flow (FL-2). Design: specs/epics/up-flow/design.md §2.
-- Idempotent: uses IF NOT EXISTS throughout.
--
-- One row per (conversation, member) while the mute lasts. This is all the
-- server learns about a mute: the conversation's id, which it already has,
-- and an end time. Nothing about what is in the conversation.

CREATE TABLE IF NOT EXISTS messaging_conversation_mutes (
  conversation_id  TEXT  NOT NULL REFERENCES messaging_conversations(id) ON DELETE CASCADE,
  user_id          TEXT  NOT NULL,
  org_id           TEXT  NOT NULL,
  muted_until      TEXT,
  updated_at       TEXT  NOT NULL,

  PRIMARY KEY (conversation_id, user_id)
);

-- A member's mutes in a workspace: how a linked device learns them.
CREATE INDEX IF NOT EXISTS messaging_conversation_mutes_user_idx
  ON messaging_conversation_mutes (org_id, user_id);

-- The sweep: mutes whose time has passed.
CREATE INDEX IF NOT EXISTS messaging_conversation_mutes_until_idx
  ON messaging_conversation_mutes (muted_until)
  WHERE muted_until IS NOT NULL;

-- table messaging_conversation_mutes: A conversation a member has muted (up-flow). Every query must scope by org_id.
-- column messaging_conversation_mutes.conversation_id: The muted conversation. Same-context FK, rows go with the conversation.
-- column messaging_conversation_mutes.user_id: The member who muted it (usr_...). Opaque reference, no cross-context FK.
-- column messaging_conversation_mutes.org_id: The workspace the conversation is in.
-- column messaging_conversation_mutes.muted_until: When the mute ends, ISO 8601. NULL: until the member unmutes.
-- column messaging_conversation_mutes.updated_at: When the member last set it.
