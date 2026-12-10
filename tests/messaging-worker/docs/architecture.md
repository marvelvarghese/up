# messaging-worker-tests — architecture

A `turbo-package` component: TypeScript built by the turbo pipeline
from `tests/messaging-worker`.

## What it runs against

- A real SQLite engine (`node:sqlite`) migrated with the repository's
  migrations, behind a D1-shaped binding (`src/helpers.ts`).
- The real policy engine, and a small in-memory membership directory.
- The real `Mailbox` Durable Object class, behind a stand-in for the Durable
  Object runtime (`src/mailbox-runtime.ts`): each object has a real SQLite
  database of its own, sockets follow the WebSocket Hibernation API, alarms
  are fired by hand, and EVERY event constructs a new `Mailbox` instance, so
  a mailbox that kept anything in memory would fail.

It does not run workerd. What only workerd can show (the upgrade passing
through two Workers, subprotocol selection, the runtime's own ping answer) was
exercised by hand under `wrangler dev`.

## Boundaries

A library, not a runtime: it holds no credentials, opens no connections,
and is consumed at build time by the components that depend on it.
