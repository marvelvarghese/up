-- 320_bots_ai
-- AI bots (up-bots BT-6): how a bot answers with Claude, on its owner's key.
-- Bounded context: bots
-- Idempotent: uses IF NOT EXISTS.
--
-- The owner's Anthropic API key is stored only wrapped: AES-256-GCM under the
-- bots worker's BOT_SECRETS_KEY, with the bot's id as associated data, so a
-- ciphertext moved to another bot doesn't open. Its last four characters are
-- kept to show which key is set. No route ever returns the key.

CREATE TABLE IF NOT EXISTS bots_ai (
  bot_id            TEXT     PRIMARY KEY REFERENCES bots_bots(id),
  model             TEXT     NOT NULL DEFAULT 'claude-opus-5-5',
  system_prompt     TEXT     NOT NULL DEFAULT '',
  greeting          TEXT     NOT NULL DEFAULT '',
  knowledge         TEXT     NOT NULL DEFAULT '',
  memory_turns      INTEGER  NOT NULL DEFAULT 20,
  effort            TEXT     NOT NULL DEFAULT 'low',
  key_ciphertext    TEXT,
  key_iv            TEXT,
  key_last4         TEXT,
  last_error        TEXT,
  last_error_at     TEXT,
  updated_at        TEXT     NOT NULL,

  CONSTRAINT bots_ai_effort_check CHECK (effort IN ('low', 'medium', 'high')),
  CONSTRAINT bots_ai_memory_check CHECK (memory_turns BETWEEN 0 AND 100)
);

-- table bots_ai: How an AI bot answers (up-bots): model, persona, greeting, knowledge, memory, effort, and the owner's API key, wrapped.
-- column bots_ai.key_ciphertext: AES-256-GCM of the owner's Anthropic API key under BOT_SECRETS_KEY, bound to the bot's id. Never returned.
