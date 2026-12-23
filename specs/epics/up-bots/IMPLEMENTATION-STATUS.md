# up-bots (BT): implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| BT0: the spec | Merged | #47 |
| BT1: talk to a bot | Built: the registry (BT-2), bot chats (BT-3), the Bot API (BT-4) | #52, #55, #54, #56 |
| BT2: Bot Studio | Built (BT-5) | #57 |
| BT3: AI bots | Built (BT-6); a real reply needs an owner's Anthropic key | #58 |
| BT4: tools and limits | Built (BT-7); account deletion reaches bots (BT-8) | #61, #63 |
| After BT4: typing and answers to presses | Built (BT-9) | #81 |
| After BT4: bot chats in their place in the list | Built (BT-10) | this PR |

## BT-2: the bots worker and the registry

- `apps/bots-worker` (new Worker, never public) and `tests/bots-worker`
  (new). The edge forwards `/v1/bots/*` with the resolved actor
  (`apps/api-edge/src/bots-facade.ts`, rate family `bots`).
- Migration `300_bots_core`: `bots_bots` and `bots_commands`, a new bounded
  context `bots`.
- Routes: create (token shown once), list mine, get, edit, delete (frees the
  name, kills the token, keeps the number), rotate the token, set the menu,
  the photo (WebP or JPEG by its bytes, 64 KiB), search by name prefix and
  open by exact name.
- `@saas/sdk` has `client.bots`.

### Departures from `design.md`

- **Migration number** `300_bots_core` (design §2 said `31x`): it is the next
  free number after up-phone's `290`.
- **Names starting `up_` are reserved** as well as the listed ones; "upbot"-like
  names such as "UpdateBot" stay open.

## BT-3: bot chats in the messenger

- Two Durable Objects in the bots worker (`src/objects.ts`): **BotChat**, one
  per person and bot, the chat's messages numbered from 1 (the newest 1,000
  kept; numbering carries on after a clear); **BotInbox**, one per bot, its
  pending updates in Telegram's shape, kept 24 hours (read by the Bot API,
  BT-4).
- Migration `310_bots_chats`: `bots_chats`, a person's chats with the opaque
  number each bot knows them by (`chat_id` to the bot). Clearing a chat hides
  it and keeps the number.
- Routes: `GET /v1/bots/chats`, and per bot `start` (`/start [payload]`),
  `messages` (a page, or what's new, held up to 25 s), send, `callback` (only
  a button the bot sent on that message), and `DELETE` to clear.
- The messenger: `/w/{workspace}/b/{name}` opens a bot chat (the "not
  end-to-end encrypted" banner, the bot's description and Start, bubbles,
  inline buttons, the `/` command menu, Clear chat); bot chats are listed at
  the top of the chat list, and searching `@…` or `…bot` finds bots;
  `/b/{name}` (and `?start=`) opens it from a link.
- Tests: `tests/bots-worker/src/chats.test.ts` (8, the Durable Objects on
  SQLite) and `e2e/bots.spec.ts` (2).

### Departures from `design.md`

- **A held poll, not a socket** (design §3 had `/socket`). A browser can't
  send the session on a WebSocket, and the messenger's socket needs a ticket
  dance; bot chats instead poll `messages?after=&wait=20`, which the
  BotChat holds open until the bot answers. Answers still appear at once.
- **Bot chats are grouped at the top of the chat list**, not interleaved by
  time with encrypted chats, which come from the device's own store.

## BT-4: the Bot API

- `/bot<token>/<method>` at the edge, no session, no CORS, bodies up to
  64 KiB (`apps/api-edge/src/bots-facade.ts`), answered by
  `apps/bots-worker/src/handlers/bot-api.ts` in Telegram's envelope:
  `getMe`, `getUpdates` (offsets confirm, long poll up to 50 s),
  `setWebhook` / `deleteWebhook` / `getWebhookInfo`, `sendMessage` (inline
  keyboards: callback and URL buttons), `editMessageText`,
  `editMessageReplyMarkup`, `deleteMessage`, `answerCallbackQuery`,
  `sendChatAction`, `setMyCommands` / `getMyCommands` / `deleteMyCommands`.
  JSON, form and query parameters all work, as the Telegram libraries send them.
- Webhooks: delivered in order by the bot's BotInbox with the owner's
  secret in `X-Up-Bot-Api-Secret-Token` and `X-Telegram-Bot-Api-Secret-Token`;
  a failure keeps the update and retries on the object's alarm (10 s doubling
  to 10 minutes) until it is 24 hours old. Only public HTTPS names on ports
  443, 80, 88 or 8443; while a webhook is set, `getUpdates` answers 409.
- Limits: 30 messages a second per bot, bursts of five per chat; `429` with
  `retry_after`.
- Tests: `tests/bots-worker/src/bot-api.test.ts` (12).

### Departures from `design.md`

- **`answerCallbackQuery` and `sendChatAction` are accepted and do nothing
  visible yet**: no toast, no "typing…". The person's screen has no channel
  for them besides messages; they are a later polish. *Since BT-9 both are
  shown: see below.*
- **Reply keyboards are refused** (only inline keyboards), as the design's
  out-of-scope list implies.
- **The token is in the URL path**, as Telegram's is, so it appears in the
  Workers request logs Cloudflare keeps for the account. Only the account's
  owners can read those; a leaked token is rotated in Studio.

## BT-5: Bot Studio

- `apps/bot-studio` (new component, `cloudflare-workers-assets-turbo`): a Vite
  and React single-page app at `up-bot-studio-<env>.cookpool.workers.dev`,
  served by `worker/index.ts` from static assets with a strict CSP (scripts and
  styles from itself, connections to itself and its environment's api-edge, no
  framing).
- Sign-in with the up-phone routes (test numbers show their code on stage);
  My bots; New bot (name, `@…bot`, code or AI) with the token shown once;
  a bot's Profile (photo, name, about, description, its link), Commands,
  Behaviour (webhook URL and secret, pending count, last error) and Token
  (make a new one, delete the bot) tabs.
- The bots worker gains the owner's webhook routes (`GET/PUT
  /v1/bots/{id}/webhook`), so Studio sets a webhook without the token; the
  secret is never read back.
- api-edge allows Studio's origin, its own environment's only.
- Checked in a browser against stage: sign-in with a test number, the code on
  screen, the name for a new account, My bots.

### Departures from `design.md`

- **Plain CSS, not the console's Tailwind** (design §7 said the console's
  tokens): Studio is a small separate site; the colours match.
- **Studio's Activity is the webhook's pending count and last error**; counts
  of chats are not in v1.

## BT-6: AI bots

- Migration `320_bots_ai`: a bot's model, persona, greeting, knowledge,
  memory and effort, and the owner's Anthropic API key, wrapped with
  AES-256-GCM under the bots worker's `BOT_SECRETS_KEY` with the bot's id as
  associated data. The key is checked with Anthropic before it is stored and
  never returned; Studio shows its last four characters.
- `BOT_SECRETS_KEY` is generated at deploy by the bots worker's pre-deploy
  (`tooling/deploy/bot-secrets-key.mjs`, 32 random bytes) when the Worker has
  none, never printed; no owner step.
- A reply (`apps/bots-worker/src/ai.ts`): `@anthropic-ai/sdk` 1.21.0, the
  owner's model (Claude Opus 5.5 by default; Sonnet 5.5 and Haiku 5.5 to
  choose), the persona and the knowledge as the system prompt (the knowledge
  cached with `cache_control`), the chat's last `memoryTurns` messages as
  alternating turns, adaptive thinking at the owner's effort (low by default),
  server-side fallbacks (`fallbacks: "default"`) on Opus and Sonnet, streamed
  and written into one chat message as it grows. `/start` answers with the
  greeting without calling Claude. A refusal answers "I can't help with
  that."; a failure "The bot is unavailable right now." and the error is kept
  for Studio.
- Studio's Behaviour tab for an AI bot: the key, model, instructions,
  greeting, knowledge, memory, effort, and a Playground that runs the same
  turn as the owner.
- Bot chats now poll by revision (`since`), so edits and deletes reach the
  screen as well as new messages: a reply grows live, and a bot's
  `deleteMessage` removes the bubble.
- Tests: `tests/bots-worker/src/ai.test.ts` (12, with a fake Claude client).
  A real reply needs an owner's Anthropic key: not checked here.

### Departures from `design.md`

- **Revisions for polling** (BT-3 polled `after` a message id): needed for
  replies that grow by edits.
- **AI bots don't put people's messages in their inbox**: an AI bot answers
  itself, so there is nothing for code to collect.

## BT-7: tools, access and limits

- Migration `330_bots_mcp_access`: `bots_mcp`, `bots_access`, `bots_limits`,
  `bots_blocks`, `bots_reports`.
- MCP connections (up to five a bot): a URL (public HTTPS name), an optional
  token (wrapped like the API key, never returned), and an allowlist of tools.
  Studio lists a server's tools over streamable HTTP (`apps/bots-worker/src/mcp.ts`)
  and ticks only the read-only ones (a tool whose name says it changes things
  is never ticked, whatever the server's hint). Presets: DeepWiki, Cloudflare
  Docs, GitHub (token). A reply passes each enabled connection with at least
  one allowed tool to Anthropic's MCP connector (beta `mcp-client-2025-11-20`)
  with `default_config: { enabled: false }` and the allowed tools enabled:
  nothing else exists for the bot.
- Who may use a bot: everyone, or listed numbers (resolved through
  identity-worker's internal batch, which now allows `bots-worker`; the bots
  worker gains an `IDENTITY_WORKER` binding). The owner always may.
- Per-person limits (default 10 a minute, 200 a day; not the owner), counted
  in the chat's own object; over them, `429`.
- Block (the bot can't message the person; the Bot API answers 403 "bot was
  blocked by the user"; writing is refused until Start unblocks) and report
  (kept in `bots_reports`) from the messenger.
- Studio's Tools and Access tabs.
- Tests: `tests/bots-worker/src/tools-access.test.ts` (8) and an e2e for
  block, unblock and report.

### Departures from `design.md`

- **No admin screen for suspending bots** (design §6 had the admin worker's
  support queue): reports are rows, and an operator suspends a bot with one
  SQL statement (`apps/bots-worker/docs/runbook.md`).
- **Listed access is by number** (and the owner), not by workspace.

## BT-8: deleting an account deletes its bots

- `DELETE /v1/me/bots-data` (bots-worker, internal: the edge forwards no
  `/v1/me` path to it). It clears every chat the person has with a bot
  (BotChat), then for each bot they own clears every chat with it and its
  update queue (BotInbox), deletes every row about it (commands, chats, AI
  settings and key, tool connections, access list, limits, blocks, reports)
  and keeps its `bots_bots` row with nothing but its number: name
  "Deleted bot", username and token unusable, photo gone. Last, the person's
  chats, blocks, reports and access listings on other bots go.
- The edge's `DELETE /v1/auth/account` runs it third (after messaging,
  before memberships) and stops with 503 if it fails; asking again finishes.
- Tests: `tests/bots-worker/src/account.test.ts` (2) and the edge's
  deletion order (`tests/api-edge/src/account-deletion.test.ts`).

## BT-9: typing, and answers to button presses

Until now `sendChatAction` and `answerCallbackQuery` were accepted and showed
nothing. Both now reach the person's screen.

- **Signals.** A BotChat keeps a short list of things for the person's
  screen that are not messages: "typing" and "answer". They ride on the poll
  the chat already holds: `GET …/messages?since=&signal=&wait=` answers with
  `signal` (the newest signal's number) and `signals` (those after the
  poll's `signal`), and a held poll is woken by a new one. A first look
  (no `signal`) is told only whether the bot is typing now; old answers are
  not replayed. `BotChatSignal` is in `@saas/contracts/bots`.
- **`sendChatAction {action: "typing"}`** shows "typing…" under the bot's
  name and as a bubble in the chat, until the bot's next message arrives or
  five seconds pass. The other Telegram actions are accepted and show
  nothing (Up's bots send text); an unknown action is refused, as Telegram
  refuses it.
- **An AI bot shows typing while it thinks.** The "…" placeholder message is
  gone: the worker sends "typing" before it calls Claude and renews it every
  four seconds; the message is posted with the first words and grows by
  edits as before. A turn that fails or is refused ends typing with the
  message that says so.
- **`answerCallbackQuery {text, show_alert}`** shows the text once to the
  person who pressed: a brief notice over the composer (four seconds), or
  with `show_alert` a dialog that stays until dismissed. Up to 200
  characters, as Telegram's. Without text nothing is shown. A press's id
  names the person's chat with this bot and when it was pressed, so a bot
  can answer only its own presses, within five minutes, once each.
- **What is kept.** An answer's text waits at most a minute for the person's
  screen and is then emptied (the newest signal's row stays for its number
  only); clearing the chat empties it at once. No D1 table, no migration, no
  new route. `up-launch/retention.md` has the line, and the privacy policy's
  list (`lib/legal`) names it.
- **Older clients and servers.** A messenger from before BT-9 does not send
  `signal` and ignores the two new fields; it shows no typing and no answers,
  as before. A messenger from BT-9 on against an older server gets no
  `signal` back and sends none.
- Tests: `tests/bots-worker/src/bot-api.test.ts` (10 new: five seconds and
  the message ending it, the held poll woken, refusals, once-only answers,
  another bot's press, a blocked person, eviction, the text not kept),
  `tests/bots-worker/src/ai.test.ts` (typing while Claude thinks, no
  placeholder), `tests/web-console-next/src/up/bot-signals.test.ts` (4) and
  `tests/web-console-next/e2e/bots.spec.ts` (typing until the message, typing
  timing out, the notice, the dialog), against a mocked API.
- **Not verified here:** a real bot's code calling these on stage (no bot
  token is used from this session), and an AI bot's typing with a real
  Anthropic key (none is available; the test uses a scripted client).

### Live check of the task before it (MS-14, merged as 98cc9b4)

Recorded here as the programme asks (the mesh-and-bots lane's next pull
request). On 2026-12-23, after the merge's run on `main` had deployed the
console (plan and every deploy lane green; the browser jobs were still
running when this was written):

- `up-build.json` on the stage and the prod console both name commit
  `98cc9b4`.
- The workspace layout's script served by each contains the Mesh page: the
  web text ("The mesh works in the phone apps") and the phone's default
  choice ("Whenever Up is open"), and `/w/{workspace}/settings/mesh` answers
  200 on both.
- **Not done:** looking at the page signed in. That would have linked a new
  device to a stage test account; the served script was read instead. And
  nothing on a phone, as before.

### Departures from `design.md`

- **Signals ride on the held poll**, not a socket (BT-3's departure, carried
  on).
- **An AI bot no longer posts a "…" message first** (BT-6 did): typing takes
  its place, so the chat list's last line is never "…".
## BT-10: bot chats in their place in the list

Until now a person's bot chats sat in a block of their own at the top of the
chat list, with no unread count and nothing to do to them but open them.

- **One list.** Bot chats are rows among the encrypted chats: pinned first,
  then by the last message, whichever kind (`lib/up/bot-chat-rows.ts`,
  `mergeChatRows`). They follow the list's chips (all of them under All,
  those with unread messages under Unread, none under Groups), the search
  (by name or `@username`) and Archived. The block at the top now holds only
  bots found by searching that the person has no chat with yet.
- **Unread.** `bots_chats.unread` counts the bot's messages since the person
  last read the chat: one more for each message the bot sends (an AI reply
  counts once), none once the person writes to the bot or opens the chat
  (the messenger marks it read while the chat is on screen). The list asks
  again every 20 seconds while it is on screen and when the page comes back.
- **Pin, mute, archive.** `PATCH /v1/bots/chats/{botId}` with any of
  `{ pinned, mutedUntil, archived, read }`. Kept on the server with the chat
  (migration `410_bots_chat_state`: four columns on `bots_chats`), so it is
  the same on every device the person uses. The bot is told nothing, and can
  still write to a muted or archived chat. Clearing a chat clears its place
  in the list, and deleting the account deletes the rows. In the messenger a
  bot row uses the chat-row actions of up-flow FL-1 themselves
  (`components/up/flow/chat-row-actions.tsx`: the same menu items, swipe and
  long press, in the same words): a right-click or the button a mouse shows,
  a swipe, or a long press. Mark as unread sets the count to at least one
  (`read: false`); Delete chat clears the chat with the bot, after asking.
- **Still marked.** A bot chat's row carries the "bot" badge and an open
  padlock labelled "Not end-to-end encrypted"; the chat keeps its banner.
- **Mute** asks for how long, with up-flow FL-2's choices (8 hours, a week,
  always), and shows the bell-off mark and a grey count. Nothing notifies
  for a bot chat today: the bots worker sends no push of any kind (checked:
  it has no push binding and calls no push route), so mute changes what the
  list shows, not what the phone does, and the dialog says so. If bot chats
  ever notify, a muted one must not.
- **Older clients and servers.** A messenger from before BT-10 ignores the
  new fields and shows bot chats as it did. A messenger from BT-10 on against
  an older server gets no list state and shows each bot chat unpinned,
  unmuted and read, in its place by time.
- Tests: `tests/bots-worker/src/bot-api.test.ts` (5: the count, each of pin,
  mute and archive, mark as unread, the refusals, the bot told nothing,
  clearing),
  `tests/web-console-next/src/up/bot-chat-rows.test.ts` (10) and
  `tests/web-console-next/e2e/bot-chat-list.spec.ts` (a real encrypted chat
  and two bot chats in one list: order, counts, chips, pin, mute, archive,
  reading, mark as unread, search, delete; the bots API is mocked there).
- **Not verified here:** the swipe and the long press on a bot row with a
  finger (the browser test uses a mouse's right-click and hover button; the
  gestures themselves are FL-1's and tested there on encrypted rows), a real
  bot writing to a person on stage, and anything on a phone.

### Live check of the task before it (BT-9, merged as 9078d51)

On 2026-12-23, once main's run for the merge had deployed (it sat in the
runner queue for about forty minutes first):

- `up-build.json` on the stage and the prod console both name commit
  `9078d51`, and the script each serves holds the bot chat's typing line,
  notice and alert dialog.
- The bots worker's deploy lanes for stage and prod were green.
- Main's run had one red lane: the console's `dev` verify lane failed
  fetching Node (a 500 from the download, at `setup-node`), not on the
  change; `dev` deploys nothing. It was queued again when this was written.
- **Not done:** a bot's code calling `sendChatAction` or
  `answerCallbackQuery` on stage (no bot token is used from these sessions),
  so the signals have not been seen travelling on a live environment; and
  the page was not viewed signed in.

### Departures from `design.md`

- **The list state is on the server**, in `bots_chats`, not in the device's
  sealed store where an encrypted chat's is. A bot chat already lives on the
  server (design §3), so this tells it nothing new about the messages, and
  the state follows the person to every device. The contract's `affects`
  gained `packages/db/**`, `apps/api-edge/**` and the retention page (the
  edge needed no change: it already forwards `PATCH` under `/v1/bots/`).
- **A long press on a bot row opens the menu, not FL-1's bottom sheet.** The
  sheet belongs to the encrypted chats' action host (it looks a chat up in
  the message store); the menu holds the same items.
