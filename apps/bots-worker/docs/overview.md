# bots-worker

Up's bots (epic `up-bots`): anyone signed in can make a bot with a public
`@…bot` name, and anyone signed in can find it and talk to it.

This Worker keeps the registry: each bot's name, owner, profile, photo,
command menu and the SHA-256 of its token. Later tasks add bot chats (a
Durable Object per person and bot), the Telegram-shaped Bot API and AI bots.

It is never public. `api-edge` resolves the caller's session and forwards
`/v1/bots/*` with `x-actor-subject-id` and `x-actor-subject-type`; nothing
else reaches it.

**Bot chats are not end-to-end encrypted**: a bot must read a message to
answer it. The messenger says so on every bot chat.
