-- 342_retention_indexes
-- Indexes for the retention sweep (up-hardening HD-9).
-- Bounded contexts: identity, notifications, membership, messaging, events
-- Idempotent: uses IF NOT EXISTS throughout.
--
-- The sweep (packages/db/src/retention) runs every ten minutes and deletes,
-- per table, the rows older than a cutoff. Each of these tables was filtered
-- on a column no index led with, so every run read the whole table. One
-- index per filter; the two partial ones cover only the rows the sweep can
-- ever want.

CREATE INDEX IF NOT EXISTS login_challenges_expires_idx
  ON identity_login_challenges (expires_at);

-- Texted sign-in codes join the sweep with this migration (a day after they
-- expire, as the retention page has always said).
CREATE INDEX IF NOT EXISTS phone_challenges_expires_idx
  ON identity_phone_challenges (expires_at);

-- Account deletion removes the codes texted for an account.
CREATE INDEX IF NOT EXISTS phone_challenges_user_idx
  ON identity_phone_challenges (user_id) WHERE user_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS sessions_expires_idx
  ON identity_sessions (expires_at);

CREATE INDEX IF NOT EXISTS sessions_revoked_idx
  ON identity_sessions (revoked_at) WHERE revoked_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS security_events_occurred_idx
  ON identity_security_events (occurred_at);

CREATE INDEX IF NOT EXISTS notification_attempts_attempted_idx
  ON notifications_notification_attempts (attempted_at);

CREATE INDEX IF NOT EXISTS notifications_queued_idx
  ON notifications_notifications (queued_at);

CREATE INDEX IF NOT EXISTS org_invitations_created_idx
  ON membership_organization_invitations (created_at);

CREATE INDEX IF NOT EXISTS messaging_device_links_expires_idx
  ON messaging_device_links (expires_at);

CREATE INDEX IF NOT EXISTS messaging_mesh_credentials_expires_idx
  ON messaging_mesh_credentials (expires_at);

CREATE INDEX IF NOT EXISTS messaging_prekeys_consumed_idx
  ON messaging_prekeys (consumed_at) WHERE consumed_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS audit_entries_created_idx
  ON events_audit_entries (created_at);

-- "once no audit entry refers to it" looks an event up by its id.
CREATE INDEX IF NOT EXISTS audit_entries_event_idx
  ON events_audit_entries (event_id);

CREATE INDEX IF NOT EXISTS event_log_created_idx
  ON events_event_log (created_at);
