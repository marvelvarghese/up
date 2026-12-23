-- 340_identity_code_attempts
-- Sign-in codes that expire and lock (up-hardening HD-5).
-- Bounded context: identity
--
-- An emailed sign-in code is good for its ten minutes and for five tries.
-- The tries are counted on the challenge's own row, so the check, the count
-- and the consumption are one conditional UPDATE
-- (packages/db/src/identity/repository.ts consumeLoginChallenge).
--
-- Additive. Like every ADD COLUMN migration here it is applied once.

ALTER TABLE identity_login_challenges ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;

-- column identity_login_challenges.attempts: Wrong codes tried against this challenge. At five it stops accepting any code.

-- The daily budget for texted codes counts every challenge of the last day,
-- whatever number or address it was for.
CREATE INDEX IF NOT EXISTS phone_challenges_created_idx
  ON identity_phone_challenges (created_at);
