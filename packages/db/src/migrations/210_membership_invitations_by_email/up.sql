-- 210_membership_invitations_by_email
-- An index for "the invitations addressed to me" (up-messenger UP-6).
-- Bounded context: membership
-- Idempotent: uses IF NOT EXISTS.
--
-- GET /v1/invitations/mine reads pending invitations by the invited email
-- across every workspace. The existing index leads with org_id
-- (org_invitations_email_lower_idx on (org_id, email_lower)), which serves the
-- admin's per-workspace list and cannot serve a lookup that names no
-- workspace. Without this one, every sign-in would scan the whole table.

CREATE INDEX IF NOT EXISTS org_invitations_email_status_idx
  ON membership_organization_invitations (email_lower, status);
