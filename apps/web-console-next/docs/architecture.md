# web-console-next — architecture

A `cloudflare-workers-assets-turbo` component: TypeScript built by the turbo pipeline
from `apps/web-console-next`, deployed per environment by its CI lane.

## Bindings and wiring


## Boundaries

This Worker owns its bounded context: its data, its invariants, its
API surface (exposed to the fleet through the edge). Cross-context calls
go over service bindings; nothing else may reach into its storage.

## The messenger (up-messenger UP2)

The signed-in home is Up, at `/w/{workspace}`:

- `src/app/(up)/w/[orgSlug]/` — the routes. The layout mounts the shell; the
  pages under it only make their addresses real.
- `src/components/up/` — the shell (`shell.tsx`: two panes from 641 px, one
  below), the chat list, the conversation pane, settings, the device gate and
  the dialogs.
- `src/lib/up/` — the pure rules, tested under Node in
  `tests/web-console-next/src/up`: the first-run state machine
  (`device-session.ts`), the prekey top-up thresholds (`prekeys.ts`), what
  each URL shows (`routes.ts`), people, device names, build info, and the
  calls for routes the SDK has no client for yet (`api.ts`).

The crypto core is `@saas/crypto`, in its own Web Worker. This app never sees
a private key: `device-session.ts` handles public keys only, and the device's
server id is kept inside the crypto store.

The baseline console's pages (`src/app/(app)/`) are kept but nothing links to
them: their frame is a bare one with a single link back to the messenger, and
the sidebar, top bar, bottom tabs and command palette are not mounted.

`tests/web-console-next/e2e` drives the built app in headless Chromium against
a mocked API (`.github/workflows/messenger.yml`).
