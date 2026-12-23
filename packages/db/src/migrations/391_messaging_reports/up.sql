-- 391_messaging_reports
-- Reports of a person, a message or a bot (up-safety SF-2): what a member
-- chose to tell their workspace's owners about another member, or about a bot.
-- Bounded context: messaging
-- Epic: up-safety (SF-2). Design: specs/epics/up-safety/design.md §2.
-- Idempotent: uses IF NOT EXISTS throughout.
--
-- THIS IS THE ONLY MESSAGING TABLE THAT HOLDS MESSAGE CONTENT. The server
-- never sees a message in transit; `evidence` is what the reporter's own
-- device decrypted and the reporter chose to send the owners, and `note` is
-- the reporter's own words. Both are stored sealed (AES-256-GCM under
-- messaging-worker's REPORTS_KEY, bound to the report), never readable in
-- this database, and opened only to answer the workspace's owners. Both are
-- emptied when a report is dismissed. A row is kept 90 days from
-- `created_at` and then swept, whatever its state.

CREATE TABLE IF NOT EXISTS messaging_reports (
  id                TEXT  PRIMARY KEY,
  org_id            TEXT  NOT NULL,
  reporter_user_id  TEXT  NOT NULL,
  reported_user_id  TEXT,
  reported_bot_id   TEXT,
  reported_bot_username TEXT,
  reason            TEXT  NOT NULL,
  note              TEXT  NOT NULL DEFAULT '',
  evidence          TEXT  NOT NULL DEFAULT '',
  state             TEXT  NOT NULL DEFAULT 'open',
  resolved_by       TEXT,
  resolved_at       TEXT,
  created_at        TEXT  NOT NULL,

  CONSTRAINT messaging_reports_subject_check CHECK ((reported_user_id IS NULL) <> (reported_bot_id IS NULL)),
  CONSTRAINT messaging_reports_reason_check CHECK (reason IN ('spam', 'harassment', 'illegal', 'other')),
  CONSTRAINT messaging_reports_state_check CHECK (state IN ('open', 'dismissed', 'acted'))
);

-- The owners' queue: a workspace's reports, newest first.
CREATE INDEX IF NOT EXISTS messaging_reports_org_idx
  ON messaging_reports (org_id, created_at);

-- A reporter's open reports (the cap), and account deletion.
CREATE INDEX IF NOT EXISTS messaging_reports_reporter_idx
  ON messaging_reports (reporter_user_id, org_id, state);

CREATE INDEX IF NOT EXISTS messaging_reports_reported_idx
  ON messaging_reports (reported_user_id);

-- The retention sweep.
CREATE INDEX IF NOT EXISTS messaging_reports_created_idx
  ON messaging_reports (created_at);

-- table messaging_reports: A member's report of another member to the workspace's owners (up-safety). Holds, sealed, what the reporter chose to send. Every query must scope by org_id.
-- column messaging_reports.id: UUID, shown as rpt_<hex>.
-- column messaging_reports.org_id: The workspace whose owners review it.
-- column messaging_reports.reporter_user_id: The member who reported (usr_...). Shown to owners, never to the reported person.
-- column messaging_reports.reported_user_id: The member reported (usr_...); null when a bot is reported.
-- column messaging_reports.reported_bot_id: The bot reported (bot_...); null when a person is. Opaque reference to the bots context, no FK.
-- column messaging_reports.reported_bot_username: The bot's @username as the reporter's device had it, so owners can find it. Not verified here.
-- column messaging_reports.reason: spam, harassment, illegal or other.
-- column messaging_reports.note: The reporter's own words (up to 500 characters), sealed; empty when there is none or the report was dismissed.
-- column messaging_reports.evidence: The messages the reporter attached from their own device (JSON: sender, time, text), sealed; empty when there are none or the report was dismissed.
-- column messaging_reports.state: open, dismissed or acted.
-- column messaging_reports.resolved_by: The owner who dismissed or acted (usr_...).
-- column messaging_reports.resolved_at: When.
-- column messaging_reports.created_at: When it was made; swept 90 days later.
