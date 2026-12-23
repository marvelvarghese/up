-- 390_messaging_blocks
-- Blocked people (up-safety SF-1): which members a member has blocked in a
-- workspace, so the server can leave the blocked person's direct messages
-- (and with them their Status keys) out of the blocker's Mailboxes.
-- Bounded context: messaging
-- Epic: up-safety (SF-1). Design: specs/epics/up-safety/design.md §2.
-- Idempotent: uses IF NOT EXISTS throughout.
--
-- One row per (workspace, blocker, blocked) while the block lasts. This is
-- all the server learns about a block: two member ids it already has, and
-- when. Nothing about why, and nothing about what was said.

CREATE TABLE IF NOT EXISTS messaging_blocks (
  org_id           TEXT  NOT NULL,
  blocker_user_id  TEXT  NOT NULL,
  blocked_user_id  TEXT  NOT NULL,
  created_at       TEXT  NOT NULL,

  PRIMARY KEY (org_id, blocker_user_id, blocked_user_id)
);

-- The send path's question: has any of these people blocked this sender?
CREATE INDEX IF NOT EXISTS messaging_blocks_blocked_idx
  ON messaging_blocks (org_id, blocked_user_id);

-- table messaging_blocks: A member another member has blocked (up-safety). Every query must scope by org_id.
-- column messaging_blocks.org_id: The workspace the block is in.
-- column messaging_blocks.blocker_user_id: The member who blocked (usr_...). Opaque reference, no cross-context FK.
-- column messaging_blocks.blocked_user_id: The member they blocked (usr_...). Never told.
-- column messaging_blocks.created_at: When the block was made.
