-- 300_bots_core
-- Bots (up-bots BT-2): the registry. A bot has a public @name ending in
-- "bot", an owner, a token for its code, a profile and a command menu.
-- Bounded context: bots
-- Idempotent: uses IF NOT EXISTS.
--
-- The token is never stored: only its SHA-256. A bot's number is the part
-- of its token before the colon (`123456789:…`), public like Telegram's.
-- The profile photo is kept here, as identity keeps people's (at most 64 KiB).

CREATE TABLE IF NOT EXISTS bots_bots (
  id                   TEXT     PRIMARY KEY,
  number               INTEGER  NOT NULL,
  owner_user_id        TEXT     NOT NULL,
  username             TEXT     NOT NULL,
  username_lower       TEXT     NOT NULL,
  display_name         TEXT     NOT NULL,
  about                TEXT     NOT NULL DEFAULT '',
  description          TEXT     NOT NULL DEFAULT '',
  kind                 TEXT     NOT NULL DEFAULT 'code',
  token_hash           TEXT     NOT NULL,
  access               TEXT     NOT NULL DEFAULT 'everyone',
  status               TEXT     NOT NULL DEFAULT 'active',
  photo_type           TEXT,
  photo_data           TEXT,
  photo_version        TEXT,
  created_at           TEXT     NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at           TEXT     NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),

  CONSTRAINT bots_kind_check CHECK (kind IN ('code', 'ai')),
  CONSTRAINT bots_access_check CHECK (access IN ('everyone', 'listed')),
  CONSTRAINT bots_status_check CHECK (status IN ('active', 'suspended', 'deleted')),
  CONSTRAINT bots_display_name_check CHECK (length(display_name) BETWEEN 1 AND 64)
);

CREATE UNIQUE INDEX IF NOT EXISTS bots_username_lower_idx ON bots_bots (username_lower);
CREATE UNIQUE INDEX IF NOT EXISTS bots_number_idx ON bots_bots (number);
CREATE UNIQUE INDEX IF NOT EXISTS bots_token_hash_idx ON bots_bots (token_hash);
CREATE INDEX IF NOT EXISTS bots_owner_idx ON bots_bots (owner_user_id, status);

CREATE TABLE IF NOT EXISTS bots_commands (
  bot_id       TEXT     NOT NULL REFERENCES bots_bots(id),
  command      TEXT     NOT NULL,
  description  TEXT     NOT NULL,
  position     INTEGER  NOT NULL,
  PRIMARY KEY (bot_id, command)
);

-- table bots_bots: Bots (up-bots): public @name, owner, profile, the token's hash. Never the token.
-- column bots_bots.token_hash: SHA-256 of the bot's token. The raw token is shown to the owner once.
-- column bots_bots.username_lower: The @name, lower-cased, unique. A deleted bot's becomes "deleted:<id>", freeing the name.
-- table bots_commands: A bot's command menu, in order.
