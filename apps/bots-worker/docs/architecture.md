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
