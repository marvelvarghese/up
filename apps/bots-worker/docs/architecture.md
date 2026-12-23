# bots-worker: architecture

| Piece | Where |
|---|---|
| Routes | `src/router.ts`: `/v1/bots`, `/v1/bots/search`, `/v1/bots/by-username/{name}`, `/v1/bots/{id}` and its `token`, `commands`, `photo` |
| Rules | `src/handlers/registry.ts`: names (5–32, ends in `bot`, reserved names and `up_…` refused), at most 20 bots a person, menus of up to 100 commands, photos (WebP or JPEG, at most 64 KiB, checked by their bytes) |
| Storage | D1, `packages/db/src/bots` over migration `300_bots_core`: `bots_bots`, `bots_commands` |
| Tokens | `src/ids.ts`: `<number>:<35 base62>`, shown to the owner at creation and on rotation, stored only as SHA-256 |

Another person's bot answers exactly as a bot that doesn't exist (404).
Deleting a bot frees its name, makes its token unusable and keeps the row,
so its number is never reused.

## Bot chats (BT-3)

| Piece | Where |
|---|---|
| BotChat | `src/objects.ts`: one Durable Object per person and bot (`<bot uuid>:<user id>`), the messages in its SQLite, numbered from 1, the newest 1,000 kept; a poll with `wait` is held until a newer message arrives |
| BotInbox | `src/objects.ts`: one per bot, its pending updates in Telegram's shape, kept 24 hours |
| Index | D1 `bots_chats` (migration 310): a person's chats and the opaque number each bot knows them by |
| Routes | `src/handlers/chats.ts`: `/v1/bots/chats`, and per bot `start`, `messages`, `callback`, `DELETE` |

## The Bot API (BT-4)

`/bot<token>/<method>`, forwarded by the edge with no session
(`apps/api-edge/src/bots-facade.ts`), answered by `src/handlers/bot-api.ts`:
`getMe`, `getUpdates` (offsets, long poll up to 50 s), `setWebhook` /
`deleteWebhook` / `getWebhookInfo`, `sendMessage` (inline keyboards),
`editMessageText`, `editMessageReplyMarkup`, `deleteMessage`,
`answerCallbackQuery`, `sendChatAction`, `setMyCommands` / `getMyCommands` /
`deleteMyCommands`. JSON, form or query parameters, as Telegram takes them.

`sendChatAction` ("typing") and `answerCallbackQuery` (its text, and
`show_alert`) reach the person's screen as signals (BT-9): short-lived rows
in the BotChat, sent with the poll the chat already holds
(`messages?since=&signal=&wait=`). Typing lasts five seconds or until the
bot's next message; an answer is shown once and its text is kept at most a
minute. An AI bot sends "typing" itself while Claude thinks.

Webhooks are delivered by the BotInbox in order, with the owner's secret in
`X-Up-Bot-Api-Secret-Token` (and `X-Telegram-Bot-Api-Secret-Token`, for
libraries that check that name); a failure keeps the update and retries on
the object's alarm, 10 s doubling to 10 minutes, for up to 24 hours. Only
public HTTPS names on ports 443, 80, 88 or 8443 are accepted.

Limits: 30 messages a second per bot (BotInbox), bursts of five per chat
(BotChat); over either the call answers `429` with `retry_after`.
