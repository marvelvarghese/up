-- 392_bots_workspace_suspensions
-- A bot suspended by a workspace's owner (up-safety SF-2): which workspace
-- did it, who, and when, so an owner of that same workspace can lift it and
-- nobody else's suspension (an operator's has no row here) can be lifted
-- that way.
-- Bounded context: bots
-- Epic: up-safety (SF-2). Design: specs/epics/up-safety/design.md §2.
-- Idempotent: uses IF NOT EXISTS throughout.

CREATE TABLE IF NOT EXISTS bots_workspace_suspensions (
  bot_id        TEXT  PRIMARY KEY REFERENCES bots_bots(id),
  org_id        TEXT  NOT NULL,
  suspended_by  TEXT  NOT NULL,
  suspended_at  TEXT  NOT NULL
);

-- table bots_workspace_suspensions: A bot a workspace's owner suspended, while the suspension lasts (up-safety).
-- column bots_workspace_suspensions.bot_id: The suspended bot. One row at most: a bot is suspended or it is not.
-- column bots_workspace_suspensions.org_id: The workspace whose owner suspended it; only its owners can lift it. Opaque reference, no cross-context FK.
-- column bots_workspace_suspensions.suspended_by: The owner who did it (usr_...).
-- column bots_workspace_suspensions.suspended_at: When.
