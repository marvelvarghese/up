# Epic: up-messenger (UP)

**Signal itself cannot run on Orun: its server is a JVM on DynamoDB, FoundationDB
and Redis, and its clients are native apps pinned to Signal's own servers. What
can run on Orun is a new messenger that keeps the one part of Signal worth
keeping, the protocol. Up runs `libsignal-protocol`, compiled to
WebAssembly, in the member's browser, and a Workers server that only ever sees
public keys and ciphertext. The design idea that makes it small is that the
server never needs libsignal at all: it is a key directory and a mailbox.**

Up is for closed groups: a team, a family, a club. A workspace owner
invites people by email; members message each other one to one and in groups.
There are no phone numbers, no contact discovery and no public directory, so
the parts of Signal that need SMS, secure enclaves and a global network are
simply absent rather than missing.

The app is called Up, the owner's choice. It looks and behaves like the chat
apps people already know, WhatsApp above all, with its own name, mark and
colour.

## Status

| Field | Value |
|-------|-------|
| Status | Approved by the owner 2026-12-10 — in progress |
| Cluster | **UP** (UP0–UP6) |
| Owner(s) | `apps/messaging-worker` (devices, keys, mailboxes) · `packages/crypto` (libsignal → WebAssembly) · `packages/contracts` + `packages/sdk` (the wire) · `apps/web-console-next` (the client) |
| Builds on | `cirrus-baseline baseline-v29` — identity (accounts, sessions), membership (workspaces, invites), notifications |
| Changes | One new Worker with a Durable Object class, one Rust-to-WebAssembly package, the messenger surface in the web app. Identity, membership and billing are untouched. |
| Decisions locked | (1) Closed groups, not a public network. (2) Web client first; no native apps in this epic. (3) The server never links libsignal and never holds plaintext or private keys. (4) Device model from UP2, so a second device is an addition, not a rewrite. (5) WhatsApp's layout and conventions, not its brand; no presence. |
| Gate | UP1 is a time-boxed spike: if libsignal does not build to WebAssembly in two working days, stop and take the fallback in UP-A before any server work. UP3 is the first milestone a member can use. |
| Shipped as | |

## Read order

1. `design.md` — the resources, the routes, the client, what is out of scope
2. `implementation-plan.md` — the milestones and what "done" means for each
3. `risks-and-open-questions.md` — what could go wrong and what was decided
4. `IMPLEMENTATION-STATUS.md` — what actually shipped (kept distinct from intent)

## Milestones at a glance

| Milestone | What it lands | Done when |
|---|---|---|
| UP0 — the spec | this doc set | merged and pushed |
| UP1 — the crypto core | `packages/crypto`: libsignal-protocol as WebAssembly, key stores in IndexedDB | a lab page on stage runs a full session between two in-browser identities |
| UP2 — devices and keys | `messaging-worker`, D1 tables, device registration, prekey upload and fetch | a new browser registers a device; a one-time prekey is handed out once |
| UP3 — one-to-one messages | Mailbox Durable Object, WebSocket delivery, the two-pane chat UI with bubbles and sent/delivered ticks, safety numbers | two members chat live on prod; offline messages arrive on reconnect; the server holds no plaintext |
| UP4 — groups and a second device | sender keys, group conversations, device linking | a group of three chats; a linked second browser receives new messages |
| UP5 — attachments and push | encrypted blobs in R2, Web Push wake-ups, installable PWA | an image round-trips encrypted; a closed tab gets a content-free notification |
| UP6 — the chat feels finished | read receipts, typing, replies, reactions, voice notes, search, pin and mute | a member replies to and reacts to a message, sees it read, and finds an old message by searching |
