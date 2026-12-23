-- 410_bots_chat_state
-- A bot chat's place in the chat list (up-bots BT-10).
-- Bounded context: bots
--
-- Bot chats sit in the chat list with every other chat: ordered by their
-- last message, with an unread count, and they can be pinned, muted and
-- archived. A bot chat lives on the server already (it is not end-to-end
-- encrypted), so its list state is kept here with it and is the same on
-- every device the person uses.
--
-- Additive. Like every ADD COLUMN migration here it is applied once.

ALTER TABLE bots_chats ADD COLUMN unread INTEGER NOT NULL DEFAULT 0;
ALTER TABLE bots_chats ADD COLUMN pinned_at TEXT;
ALTER TABLE bots_chats ADD COLUMN muted_until TEXT;
ALTER TABLE bots_chats ADD COLUMN archived INTEGER NOT NULL DEFAULT 0;

-- column bots_chats.unread: The bot's messages since the person last read the chat. Reset when they read it or write to the bot.
-- column bots_chats.pinned_at: When the person pinned the chat (ISO 8601), or NULL.
-- column bots_chats.muted_until: 'forever', or the time the mute ends (ISO 8601), or NULL.
-- column bots_chats.archived: 1 while the person keeps the chat in Archived.
