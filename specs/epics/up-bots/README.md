# Epic: up-bots (EP-7, prefix BT)

**Anyone on Up can make a bot, and anyone on Up can talk to one, the way
Telegram works: a bot has a public `@name…bot`, a link, a profile and a
command menu, and people open a chat with it from search or a link. A bot is
built one of two ways: with code, against a Telegram-style Bot API (a token,
`getUpdates` or a webhook, `sendMessage`, buttons), or without code, as an AI
bot that answers with Claude using the owner's own Anthropic key, a persona,
knowledge it was given, and MCP connections the owner chose, each with the
tools it may use already restricted. Bots are made and configured in Bot
Studio, a separate site from the messenger.**

The design idea that keeps it honest is that a bot chat is a different kind
of chat. Up's person-to-person chats are end-to-end encrypted, and a bot
cannot be: its owner's code or Claude has to read the message to answer it.
So bot chats do not pretend. They travel over TLS to Up's server, are stored
for the bot, and the chat says so at the top, the way Telegram's bot chats
are cloud chats.

## Status

| Field | Value |
|-------|-------|
| Status | Proposed 2026-12-16. Decisions Q1 and Q2 are the owner's answers |
| Cluster | **BT** (BT0–BT4) |
| Owner(s) | `apps/bots-worker` (new: the registry, bot chats, the Bot API, the AI runtime) · `apps/bot-studio` (new: the separate site) · `apps/api-edge` (routes) · `apps/web-console-next` (bot chats in the messenger) · `packages/contracts` + `packages/sdk` · `packages/db` |
| Builds on | `up-phone` (people sign in with their number; Studio uses the same sign-in), `up-messenger` (the chat list and conversation view), `cirrus-baseline` (identity sessions, the edge, D1) |
| Changes | One new Worker with a Durable Object class (bot chats), one new site, one migration family (`31x_bots_*`), the edge forwarding `/v1/bots/*` and `/bot<token>/*`, a bot-chat view in the messenger. New runtime secret per environment: `BOT_SECRETS_KEY` (wraps owners' API keys and MCP tokens) |
| Decisions locked (proposed) | (1) Bots are public: a unique `@…bot` name anyone signed in can open; the owner can restrict who may use it. (2) Bot chats are not end-to-end encrypted, and say so. (3) AI bots run on the owner's own Anthropic key, stored encrypted, never shown again. (4) MCP tools are reached through Anthropic's MCP connector, with an allowlist per connection; presets come restricted to read-only tools. (5) Bot Studio is its own site and its own Worker, signed in with the same Up account |
| Gate | BT1 is the gate: a person opens `@…bot` from a link and chats with a bot whose code runs elsewhere. If bot chats can't live beside the encrypted messenger without confusing people, re-plan before AI bots |
| Shipped as | |

## Read order

1. `design.md`: the pieces, the bot chat, the Bot API, the AI runtime, MCP, Studio, the alternatives rejected
2. `implementation-plan.md`: the milestones and what "done" means
3. `risks-and-open-questions.md`
4. `IMPLEMENTATION-STATUS.md`

## Milestones at a glance

| Milestone | What it lands | Done when |
|---|---|---|
| BT0: the spec | this doc set (BT-1) | merged |
| BT1: talk to a bot | the registry and tokens (BT-2), bot chats in the messenger (BT-3), the Bot API (BT-4) | a bot written as a small script with `getUpdates` answers a person who opened it by link on stage |
| BT2: Bot Studio | the separate site: create, configure, token, commands, profile, access (BT-5) | an owner creates a bot in Studio, sets its commands and photo, and people see them |
| BT3: AI bots | persona, knowledge, the owner's key, the playground (BT-6) | an AI bot made in Studio with no code answers in a chat, using its knowledge |
| BT4: tools and limits | MCP connections with allowlists and presets, who may use a bot, per-person limits, reports and blocks (BT-7) | an AI bot uses a connected MCP server's allowed tools only, and a person outside its allowed list is refused |
