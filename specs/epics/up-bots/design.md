# up-bots: design

## 1. The pieces

| Piece | What it does |
|---|---|
| `apps/bots-worker` (new) | The bot registry, tokens, bot chats (a `BotChat` Durable Object per person-and-bot pair), the Bot API, webhook delivery, the AI runtime |
| `apps/bot-studio` (new) | The separate site where owners make and configure bots; static assets plus a small Worker, talking only to the edge |
| `apps/api-edge` | Forwards `/v1/bots/*` (signed-in people and owners) and `/bot<token>/*` (bot code, token in the path, as Telegram) to the bots worker |
| `apps/web-console-next` | Opens bot chats from search or `/b/<name>`, shows them in the chat list, renders buttons and commands |
| `packages/contracts`, `packages/sdk` | The bot, update and message types; the client calls |

## 2. The registry (BT-2)

```sql
bots(id, owner_user_id, username, username_lower UNIQUE, display_name,
     about, description, photo_key, kind ('code'|'ai'), token_hash,
     token_prefix, webhook_url, webhook_secret_hash, access ('everyone'|'listed'),
     status ('active'|'suspended'|'deleted'), created_at, updated_at)
bot_commands(bot_id, command, description, position)
bot_access(bot_id, subject_kind ('user'|'phone'|'workspace'), subject, created_at)
```

- **Names.** 5 to 32 characters, `[A-Za-z0-9_]`, starting with a letter,
  ending in `bot` (case-insensitive), unique case-insensitively. A short
  reserved list (`upbot`, `adminbot`, `supportbot`, …) is refused.
- **Tokens.** `<bot id number>:<35 random base62>`, shown once at creation
  and on rotation; stored as SHA-256. Rotation invalidates the old one at
  once. Up to 20 bots per owner.

Routes (owner, session): `POST/GET /v1/bots`, `GET/PATCH/DELETE
/v1/bots/{id}`, `POST /v1/bots/{id}/token`, `PUT /v1/bots/{id}/commands`,
`PUT/DELETE /v1/bots/{id}/photo`, `PUT /v1/bots/{id}/access`. Public (any
session): `GET /v1/bots/by-username/{name}`, `GET /v1/bots/search?q=`.

## 3. Bot chats (BT-3)

A bot chat is one `BotChat` Durable Object per (bot, person), named
`<bot id>:<user id>`. It keeps the last 1,000 messages (and drops older ones),
the person's connected WebSocket, and the bot's pending updates.

- **Message.** `{ id, from: 'user'|'bot', text (≤ 4096), buttons?, replyTo?,
  callbackFor?, createdAt }`. Buttons are an inline keyboard: rows of
  `{ text, callbackData (≤ 64 bytes) | url }`.
- **Person's routes.** `GET /v1/bots/chats` (the person's bot chats, newest
  first, from a D1 index `bot_chats(bot_id, user_id, last_message_at,
  last_text)`), `GET /v1/bots/chats/{botId}/messages?before=`, `POST
  /v1/bots/chats/{botId}/messages {text}`, `POST
  /v1/bots/chats/{botId}/callback {messageId, data}`, `POST
  /v1/bots/chats/{botId}/start` (sends `/start`, with an optional deep-link
  payload as Telegram's `?start=`), `GET /v1/bots/chats/{botId}/socket`
  (live updates), `DELETE /v1/bots/chats/{botId}` (clear and stop).
- **In the messenger.** The chat list merges bot chats with encrypted ones by
  last activity, with a "bot" badge (built in BT-10, with unread counts, pin,
  mute and archive: `PATCH /v1/bots/chats/{botId}`, and the list state kept
  in `bots_chats`). The conversation view is the same view
  with a banner: "Messages with bots aren't end-to-end encrypted. The bot's
  owner can read them." A `/` in the composer opens the command menu.
  `/b/<name>` opens (or creates) the chat; search finds bots by name.
- Bot chats are not part of the message store's encrypted history and are
  not in backups (up-backup), and the mesh does not carry them.

## 4. The Bot API (BT-4)

Telegram's shape, so existing knowledge and libraries transfer:

`POST|GET https://<edge>/bot<token>/<method>` with JSON or form bodies,
answering `{ ok: true, result }` or `{ ok: false, error_code, description }`.

| Method | Does |
|---|---|
| `getMe` | the bot |
| `getUpdates {offset, limit, timeout ≤ 50}` | long poll: updates after `offset` (message, callback_query) |
| `setWebhook {url, secret_token}` / `deleteWebhook` / `getWebhookInfo` | push delivery: `POST url` with `X-Up-Bot-Api-Secret-Token`, retried with backoff for 24 h; a bot with a webhook can't `getUpdates` |
| `sendMessage {chat_id, text, reply_markup?, reply_to_message_id?}` | to a person who has started the bot (chat_id = that person's id for this bot) |
| `editMessageText`, `deleteMessage` | the bot's own messages |
| `answerCallbackQuery {callback_query_id, text?, show_alert?}` | a brief notice on the person's screen, or a dialog with `show_alert` (BT-9) |
| `sendChatAction {action: "typing"}` | "typing…" until the bot's message arrives, or for 5 s (BT-9) |
| `setMyCommands` / `getMyCommands` | the command menu |

A bot can only message people who started it and haven't blocked it. 30
messages a second per bot, one a second per chat, as Telegram.
`chat_id` is an opaque per-bot id for the person, so two bots can't correlate
people by id. A person's phone number is never given to a bot.

## 5. AI bots (BT-6)

An AI bot (`kind = 'ai'`) is answered by the bots worker itself:

```sql
bot_ai(bot_id, model, system_prompt (≤ 20k chars), greeting,
       knowledge (≤ 200k chars, text), memory_turns (default 20),
       api_key_ciphertext, api_key_last4, effort ('low'|'medium'|'high'),
       updated_at)
```

- **The key.** The owner pastes an Anthropic API key in Studio. The worker
  checks it with one cheap request (`GET /v1/models`), wraps it with AES-GCM
  under `BOT_SECRETS_KEY` (a 32-byte runtime secret, the bot id as
  associated data) and keeps only the ciphertext and the last four
  characters. It is never returned by any route. The owner can replace or
  remove it.
- **A turn.** On a person's message the `BotChat` builds a Messages API
  request with the official `@anthropic-ai/sdk`: `model` (default
  `claude-opus-5-5`; the owner can pick `claude-sonnet-5-5` or
  `claude-haiku-5-5`), `system` = the persona then the knowledge, cached
  (`cache_control` on the knowledge block, so every turn after the first
  reads it at a tenth of the price), the last `memory_turns` messages of this
  chat, `thinking: {type: "adaptive"}`, `output_config.effort` (default
  `low`: chat), `max_tokens` 4,096, streamed, and the reply posted as it
  grows (edits of one message, at most every 700 ms). `stop_reason:
  "refusal"` answers "I can't help with that."; an API error answers "The
  bot is unavailable right now." and the owner sees the error in Studio.
- **The playground.** Studio has a chat pane that runs the same turn as the
  owner, so they can try the persona before sharing the bot.
- Up never pays for AI calls: every call uses the owner's key.

## 6. MCP connections and restrictions (BT-7)

```sql
bot_mcp(id, bot_id, name, url, auth_ciphertext, preset, allowed_tools (JSON
        array), enabled, created_at)
```

- Up to five connections per bot. Each is passed to the Messages API's MCP
  connector (beta `mcp-client-2025-11-20`):
  `mcp_servers: [{type: "url", url, name, authorization_token}]` and a
  `tools` entry `{type: "mcp_toolset", mcp_server_name: name, default_config:
  {enabled: false}, configs: {<each allowed tool>: {enabled: true}}}`, so
  only tools on the allowlist exist for Claude.
- **Presets** are ready-made connections with the URL filled in and a
  read-only allowlist chosen already (for example a docs search server: its
  search and fetch tools on, nothing that writes). The owner adds a preset,
  pastes its token if it needs one, and can widen or narrow the list.
- **Listing tools.** Studio asks the bots worker to list a server's tools
  (an MCP `tools/list` over streamable HTTP) so the owner ticks boxes rather
  than typing names; a tool whose name suggests writing (`create`, `update`,
  `delete`, `send`, `write`, …) is unticked by default and marked.
- **Who may use a bot.** `access = 'everyone'` or `'listed'`: listed users,
  phone numbers or workspaces in `bot_access`. Anyone else gets "This bot is
  private." Per-person limits: messages per minute (default 10) and per day
  (default 200), set per bot.
- **Reports and blocks.** A person can block a bot (it can no longer message
  them) or report it; reports go to the admin worker's support queue, and an
  admin can suspend a bot.

## 7. Bot Studio (BT-5)

A separate site, `up-bot-studio-<env>.<account>.workers.dev`, built with Vite
and React and served as Workers static assets by `apps/bot-studio`, using the
console's design tokens so it looks like Up. It talks only to the edge, with
the same bearer session the console uses; it has its own sign-in page using
the up-phone routes (the console's cookie is on another host).

Pages: My bots (list, create) · a bot's Overview (name, photo, about,
description, link and QR, token reveal-once and rotate) · Commands (ordered
list) · Behaviour (code: webhook URL and secret, or `getUpdates`; AI: model,
persona, greeting, knowledge, memory, effort, key) · Tools (MCP connections,
presets, allowlists) · Access (everyone or listed, limits) · Playground (AI) ·
Activity (last deliveries and errors, chats count).

The edge's CORS list gains the Studio origin per environment.

## 8. What the server learns

Everything in a bot chat: the text, buttons pressed, when. The bot's owner
learns the same through their code or Studio's activity view (Studio shows
errors and counts, not message text, for AI bots; a code bot's owner sees
what their code receives). The person's number, email and workspaces are
never given to the bot.

## 9. Alternatives considered and rejected

- **End-to-end encrypted bot chats** (the bot as a libsignal device whose
  keys the bots worker holds). It would look the same as a person's chat
  while the server reads every message anyway; it would also put libsignal in
  a Worker. Saying plainly that bot chats are cloud chats is more honest and
  far smaller.
- **Anthropic Managed Agents for AI bots.** Anthropic would host the loop and
  a sandbox per session, but a bot turn is one short reply in a chat Up
  already stores; a session per chat would bill runtime to every owner and
  keep a second copy of the history. The Messages API with the MCP connector
  covers persona, knowledge and tools with no sandbox.
- **Bot Studio as pages inside the console.** Asked against by the owner (a
  separate URL), and it keeps owner tooling out of the messenger bundle and
  the native app.
- **Up's own platform key for AI.** The owner chose their own key: Up pays
  nothing and needs no metering of AI usage.
- **An MCP client inside the Worker.** Needed only to list tools for Studio;
  tool calls themselves go through the MCP connector, so Up does not run the
  tool loop.

## 10. Out of scope

Bots in groups, inline mode, payments, games, mini apps (web views), file and
photo messages from bots (text and buttons only in v1), other AI providers
(Anthropic only in v1), and bot analytics beyond counts.
