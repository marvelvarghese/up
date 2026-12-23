-- 380_messaging_conversation_invites
-- Group invite links (up-groups GR-3): the token that lets a member of the
-- workspace join a group by opening a link or scanning its QR code.
-- Bounded context: messaging
-- Epic: up-groups (GR-3). Design: specs/epics/up-groups/design.md §5.
-- Idempotent: uses IF NOT EXISTS throughout.
--
-- One row per group that has a link. This is all the server learns about a
-- link: that the group has one, which admin made it and when. The group's
-- name is not here (the link carries it in its fragment, which a browser
-- never sends). The token is kept as it is: any admin's device must be able
-- to draw the link, and the token grants nothing the server could not
-- already do, since the server decides who is in a group.

CREATE TABLE IF NOT EXISTS messaging_conversation_invites (
  conversation_id  TEXT  PRIMARY KEY REFERENCES messaging_conversations(id) ON DELETE CASCADE,
  org_id           TEXT  NOT NULL,
  token            TEXT  NOT NULL,
  created_by       TEXT  NOT NULL,
  created_at       TEXT  NOT NULL
);

-- Account deletion: the links a member made.
CREATE INDEX IF NOT EXISTS messaging_conversation_invites_creator_idx
  ON messaging_conversation_invites (created_by);

-- table messaging_conversation_invites: A group's invite link (up-groups). Every query must scope by org_id.
-- column messaging_conversation_invites.conversation_id: The group. Same-context FK, the row goes with the conversation.
-- column messaging_conversation_invites.org_id: The workspace the group is in. Only its members can join with the link.
-- column messaging_conversation_invites.token: 16 random bytes as 22 base64url characters. Resetting the link replaces it.
-- column messaging_conversation_invites.created_by: The admin who made or last reset the link (usr_...). Opaque reference, no cross-context FK.
-- column messaging_conversation_invites.created_at: When the link was made or last reset.
