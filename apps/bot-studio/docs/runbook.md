# bot-studio: runbook

## How it deploys

A merge to `main` that touches `apps/bot-studio` builds it (`vite build`) and
deploys `up-bot-studio-stage`, then `up-bot-studio-prod`. The smoke step
checks the page's title.

## Verify

Open `https://up-bot-studio-stage.cookpool.workers.dev`, sign in with a test
number (`+1 202 555 0100` to `0199` on stage: the code is shown on screen),
make a bot, and open its link in the messenger.

## Common failures

- **"Couldn't reach Up" on every call**: the edge isn't allowing Studio's
  origin; check `apps/api-edge/src/cors.ts` and the edge's `ENVIRONMENT`.
- **A blank page**: the CSP blocked something; the browser console names it.
