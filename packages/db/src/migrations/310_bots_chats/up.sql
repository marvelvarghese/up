-- 310_bots_chats
-- Bot chats (up-bots BT-3): which people have a chat with which bot.
-- Bounded context: bots
-- Idempotent: uses IF NOT EXISTS.
--
-- The messages themselves live in one Durable Object per person and bot
-- (BotChat in apps/bots-worker); this index lists a person's bot chats and
-- names each person to a bot by an opaque number (chat_number), so two bots
-- can't correlate people by id. Bot chats are NOT end-to-end encrypted.

CREATE TABLE IF NOT EXISTS bots_chats (
  bot_id            TEXT     NOT NULL REFERENCES bots_bots(id),
  user_id           TEXT     NOT NULL,
  chat_number       INTEGER  NOT NULL,
  started_at        TEXT     NOT NULL,
  last_message_at   TEXT     NOT NULL,
  last_text         TEXT     NOT NULL DEFAULT '',
  last_from         TEXT     NOT NULL DEFAULT 'user',
  hidden            INTEGER  NOT NULL DEFAULT 0,
  PRIMARY KEY (bot_id, user_id),
  CONSTRAINT bots_chats_last_from_check CHECK (last_from IN ('user', 'bot'))
);

CREATE UNIQUE INDEX IF NOT EXISTS bots_chats_number_idx ON bots_chats (bot_id, chat_number);
CREATE INDEX IF NOT EXISTS bots_chats_user_idx ON bots_chats (user_id, last_message_at DESC);

-- table bots_chats: A person's chat with a bot (up-bots): the opaque number the bot knows them by, and the last message for the chat list. Not end-to-end encrypted.
-- column bots_chats.hidden: 1 after the person cleared the chat; the row (and its number) stays, so the bot keeps knowing them by the same number.
-- column bots_chats.chat_number: The person's id as this bot sees it (Telegram's chat_id). Random, unique per bot.
