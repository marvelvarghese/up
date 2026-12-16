-- 330_bots_mcp_access
-- Tools and limits for bots (up-bots BT-7): MCP connections an AI bot may
-- use, restricted to allowed tools; who may use a bot; per-person limits;
-- people blocking and reporting bots.
-- Bounded context: bots
-- Idempotent: uses IF NOT EXISTS.

-- An MCP server an AI bot reaches through Anthropic's MCP connector. Only the
-- tools in allowed_tools (a JSON array of names) exist for the bot. The
-- server's token, if it needs one, is kept wrapped like the API key.
CREATE TABLE IF NOT EXISTS bots_mcp (
  id                TEXT     PRIMARY KEY,
  bot_id            TEXT     NOT NULL REFERENCES bots_bots(id),
  name              TEXT     NOT NULL,
  url               TEXT     NOT NULL,
  preset            TEXT,
  auth_ciphertext   TEXT,
  auth_iv           TEXT,
  allowed_tools     TEXT     NOT NULL DEFAULT '[]',
  enabled           INTEGER  NOT NULL DEFAULT 1,
  created_at        TEXT     NOT NULL,
  updated_at        TEXT     NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS bots_mcp_name_idx ON bots_mcp (bot_id, name);

-- Who may use a bot whose access is 'listed': phone numbers, and the account
-- each turned out to belong to once that person wrote to the bot.
CREATE TABLE IF NOT EXISTS bots_access (
  bot_id       TEXT  NOT NULL REFERENCES bots_bots(id),
  phone_e164   TEXT  NOT NULL,
  user_id      TEXT,
  created_at   TEXT  NOT NULL,
  PRIMARY KEY (bot_id, phone_e164)
);
CREATE INDEX IF NOT EXISTS bots_access_user_idx ON bots_access (bot_id, user_id);

-- How much one person may send a bot.
CREATE TABLE IF NOT EXISTS bots_limits (
  bot_id      TEXT     PRIMARY KEY REFERENCES bots_bots(id),
  per_minute  INTEGER  NOT NULL DEFAULT 10,
  per_day     INTEGER  NOT NULL DEFAULT 200,
  CONSTRAINT bots_limits_minute_check CHECK (per_minute BETWEEN 1 AND 60),
  CONSTRAINT bots_limits_day_check CHECK (per_day BETWEEN 1 AND 1000)
);

-- A person who blocked a bot: it can no longer message them.
CREATE TABLE IF NOT EXISTS bots_blocks (
  bot_id      TEXT  NOT NULL REFERENCES bots_bots(id),
  user_id     TEXT  NOT NULL,
  created_at  TEXT  NOT NULL,
  PRIMARY KEY (bot_id, user_id)
);

-- A person's report about a bot, for the operators (runbook: suspending a bot).
CREATE TABLE IF NOT EXISTS bots_reports (
  id          TEXT  PRIMARY KEY,
  bot_id      TEXT  NOT NULL REFERENCES bots_bots(id),
  user_id     TEXT  NOT NULL,
  reason      TEXT  NOT NULL,
  created_at  TEXT  NOT NULL
);
CREATE INDEX IF NOT EXISTS bots_reports_bot_idx ON bots_reports (bot_id, created_at);

-- table bots_mcp: MCP servers an AI bot may use (up-bots), each restricted to its allowed tools; the server token wrapped.
-- table bots_access: The phone numbers allowed to use a bot whose access is 'listed'.
-- table bots_limits: Messages one person may send a bot, per minute and per day.
-- table bots_blocks: People who blocked a bot.
-- table bots_reports: People's reports about bots.
