# up-bots (BT): implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| BT0: the spec | Merged | #47 |
| BT1: talk to a bot | In progress: the registry (BT-2) | #52 |
| BT2: Bot Studio | Not started | |
| BT3: AI bots | Not started | |
| BT4: tools and limits | Not started | |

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
