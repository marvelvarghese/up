# up-bots: implementation plan

Order: BT-2 (the registry) before everything; BT-3 (bot chats) before BT-4
(the Bot API writes into chats); BT-5 (Studio) needs BT-2; BT-6 (AI) needs
BT-3 and BT-5; BT-7 (tools and limits) last.

## BT0: the spec (BT-1)

**Done when** this doc set and the task contracts are on `main`.

## BT1: talk to a bot (BT-2, BT-3, BT-4)

BT-2: `apps/bots-worker` (new component, deployed to stage and prod),
migration `310_bots_core`, names, tokens, commands, photos, the owner and
public routes, the edge forwarding, contracts and SDK.

BT-3: the `BotChat` Durable Object, the person's routes and socket, the
`bot_chats` index, the messenger's bot chats (`/b/<name>`, search, list
badge, banner, command menu, buttons).

BT-4: `/bot<token>/<method>`: `getMe`, `getUpdates`, webhooks with retries,
`sendMessage`, `editMessageText`, `deleteMessage`, `answerCallbackQuery`,
`sendChatAction`, `setMyCommands`, `getMyCommands`; the rate limits.

**Done when** on stage a person opens a bot by `/b/<name>`, presses Start,
and a script polling `getUpdates` with the bot's token answers with text and
a button, and the button's press reaches the script.

## BT2: Bot Studio (BT-5)

`apps/bot-studio`: the site, its sign-in, My bots, Overview (token once,
rotate, link and QR), Commands, Behaviour (code), Access, Activity; the edge's
CORS for the Studio origin.

**Done when** on stage an owner signs in to Studio, creates a bot, sets its
photo and commands, and people see them in the messenger.

## BT3: AI bots (BT-6)

Migration `320_bots_ai`, the key's wrapping under `BOT_SECRETS_KEY`, the turn
(Messages API, cached persona and knowledge, adaptive thinking, streamed
edits), Behaviour (AI) and the Playground in Studio.

**Done when** an AI bot made in Studio with no code answers a person, using
facts only its knowledge holds; the key is never returned by any route. (The
reply from Claude itself needs an Anthropic key: checked by the owner, with
the runbook; the tests use a fake Anthropic API.)

## BT4: tools and limits (BT-7)

Migration `330_bots_mcp_access`, MCP connections with allowlists and presets,
tool listing, `access = 'listed'`, per-person limits, block and report, admin
suspend.

**Done when** an AI bot calls only its allowed tools (the request sent to the
Messages API carries the allowlist; checked with a fake), a person outside a
listed bot is refused, and a blocked bot can't send to that person.

## BT-8: deleting an account deletes its bots

Found while listing the bots tables on the retention page (up-backup BK-4):
account deletion (up-launch LN-4) did not reach the bots service.
`DELETE /v1/me/bots-data` on bots-worker, called by the edge between the
messaging and membership steps, erases the bots a person owns and their
chats, and the person's chats, blocks and reports on other bots.

**Done when** the edge's deletion order includes it and stops on its
failure, and a bots-worker test shows an owned bot scrubbed to its number,
another person's chat with it gone, and someone else's bot untouched.
