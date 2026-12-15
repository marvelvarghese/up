# up-bots: risks and open questions

## Risks

| # | Risk | Mitigation |
|---|---|---|
| BT-A | People mistake bot chats for private chats | The banner on every bot chat, the "bot" badge, and the plain line in the design: bot chats are cloud chats |
| BT-B | Spam bots message people | A bot can message only people who started it; block and report; admin suspend; per-bot and per-chat rate limits |
| BT-C | An owner's API key leaks | Wrapped with AES-GCM under a runtime secret, bound to the bot id, never returned; Studio shows the last four characters only |
| BT-D | An MCP server does something harmful | Allowlist per connection, read-only presets, write-looking tools unticked by default, and the owner's own server credentials; Up never stores more than the token the owner gave |
| BT-E | Prompt injection through a person's message makes an AI bot misuse its tools | Only allowlisted tools exist; presets are read-only; the persona can't widen them; the owner is told in Studio that any tool a bot has can be triggered by anyone who can talk to it |
| BT-F | Cost and abuse of the owner's key | Per-person limits, `access = 'listed'`, and the owner's own spend limits at Anthropic |

## Open questions and the defaults taken

| # | Question | Default |
|---|---|---|
| Q1 | Who can find a bot? | **Public `@name`** (the owner's answer, 2026-12-16), restrictable per bot |
| Q2 | Whose AI key? | **The bot owner's** (the owner's answer, 2026-12-16) |
| Q3 | Which AI providers? | Anthropic (Claude) only in v1; others are a later task |
| Q4 | Bots in groups? | Not in v1: a group's messages are end-to-end encrypted and a bot would have to read them |
| Q5 | Who can create bots? | Anyone signed in, up to 20 bots each |
