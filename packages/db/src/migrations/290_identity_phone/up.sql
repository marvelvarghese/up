-- 290_identity_phone
-- Sign in with a mobile number (up-phone PH-2).
-- Bounded context: identity
-- Idempotent: uses IF NOT EXISTS.
--
-- A number is an auth identity (identity_auth_identities, provider 'phone',
-- subject = E.164), so it needs no column of its own. What is new is the
-- texted code: identity_login_challenges names a user and its method is
-- checked to ('email_code', 'magic_link'), while a text goes to a number that
-- may not have an account yet. So SMS codes get their own table.
--
-- Only the code's hash is stored: SHA-256(challenge id || code). The caller's
-- IP is kept only as a hash, for the per-IP limit.

CREATE TABLE IF NOT EXISTS identity_phone_challenges (
  id            TEXT     PRIMARY KEY,
  phone_e164    TEXT     NOT NULL,
  purpose       TEXT     NOT NULL,
  user_id       TEXT,
  code_hash     TEXT     NOT NULL,
  attempts      INTEGER  NOT NULL DEFAULT 0,
  expires_at    TEXT     NOT NULL,
  consumed_at   TEXT,
  ip_hash       TEXT,
  created_at    TEXT     NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),

  CONSTRAINT phone_challenges_purpose_check CHECK (purpose IN ('sign_in', 'add_number')),
  CONSTRAINT phone_challenges_e164_check CHECK (phone_e164 GLOB '+[1-9]*' AND length(phone_e164) BETWEEN 8 AND 16)
);

-- The per-number limits count a number's recent challenges.
CREATE INDEX IF NOT EXISTS phone_challenges_phone_created_idx
  ON identity_phone_challenges (phone_e164, created_at);

-- The per-IP limit counts an address's recent challenges.
CREATE INDEX IF NOT EXISTS phone_challenges_ip_created_idx
  ON identity_phone_challenges (ip_hash, created_at);

-- A user's numbers: auth identities by user and provider.
CREATE INDEX IF NOT EXISTS auth_identities_user_provider_idx
  ON identity_auth_identities (user_id, provider);

-- table identity_phone_challenges: Texted sign-in and add-number codes (up-phone). Only hashes stored.
-- column identity_phone_challenges.code_hash: SHA-256 of the challenge id and the six-digit code. Raw code never stored.
-- column identity_phone_challenges.ip_hash: SHA-256 of the caller's IP, for the per-IP limit.
