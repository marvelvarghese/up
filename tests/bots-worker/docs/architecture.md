# bots-worker-tests: architecture

Jest with ts-jest (ESM). The bots worker's router runs in-process over a D1
binding backed by Node's built-in SQLite (`node:sqlite`), with every
migration in `packages/db/src/migrations` applied, and the actor headers set
as the edge sets them.
