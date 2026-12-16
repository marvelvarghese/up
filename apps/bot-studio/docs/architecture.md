# bot-studio: architecture

| Piece | Where |
|---|---|
| The app | `src/app.tsx`: sign-in (up-phone's routes), My bots, New bot, a bot's Profile, Commands, Behaviour (webhook) and Token tabs; hash routing (`#/bot/<id>/<tab>`) |
| The API | `src/api.ts`: the environment and its api-edge from Studio's own host; the session in `localStorage` (`up.studio.token`); `@saas/sdk`'s `client.bots` |
| The Worker | `worker/index.ts`: serves `dist/` through `ASSETS` (single-page fallback) with a strict CSP: scripts and styles from itself only, connections to itself and the environment's api-edge, no framing |
| Build | `vite build` → `dist/` |

api-edge allows Studio's origin per environment in CORS
(`apps/api-edge/src/cors.ts`).
