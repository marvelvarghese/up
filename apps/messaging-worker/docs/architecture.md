# messaging-worker — architecture

A `cloudflare-worker-turbo` component: TypeScript built by the turbo pipeline
from `apps/messaging-worker`, deployed per environment by its CI lane.

## Bindings and wiring

- **Service bindings** → `membership-worker`, `policy-worker` —
  in-process RPC to sibling Workers; no public hops between contexts.
- **Wired configuration** (resolved at deploy time from job-output
  secrets published by the infrastructure terraform; names only):
  `WIRING_CLOUDFLARE_D1_STAGE`, `WIRING_CLOUDFLARE_D1_PROD`.
- **`PLATFORM_DB`** is a D1 binding. SQLite types apply: timestamps are
  ISO-8601 text, JSON is text, booleans are 0/1, and there is no
  interactive transaction (see `packages/db/src/d1`).
- **`MAILBOX`** is a Durable Object namespace whose class, `Mailbox`
  (`src/mailbox.ts`), is exported from this Worker's own script. It is a
  SQLite-backed class (`new_sqlite_classes`, migration tag `v1`), the only
  kind the Workers Free plan allows. One object per device, named
  `<workspace uuid>/<device uuid>`.
- **Cron Trigger** `*/10 * * * *` (`triggers` in the template, inherited by
  every environment) runs `scheduled()` (`src/scheduled.ts`): it deletes
  Status items whose 24 hours are up.
- No secrets. Everything in D1 is public key material, membership and Status
  ciphertext; a Mailbox holds ciphertext.

## Data

In D1, reached only through `packages/db/src/messaging`:

- **`messaging_devices`** (migration 200, and 202 for `device_number`) — one
  row per registered browser: workspace, member, device number, libsignal
  registration id, public identity key, name, `revoked_at`.
- **`messaging_prekeys`** (200) — the device's public prekeys by kind: `signed`
  and `kyber_last_resort` (one current key each), `one_time` and
  `kyber_one_time` (each handed out at most once; `consumed_at` records when,
  and the row is dropped at a later top-up once it is 7 days old).
- **`messaging_conversations`** (201) — id, workspace, `direct` or `group`,
  who opened it, when. No title: a group's name is encrypted client state.
- **`messaging_conversation_members`** (201) — conversation, member, `admin` or
  `member`, `joined_at`, `left_at`.
- **`messaging_status_items`** (231, UP7) — a Status item: id, workspace,
  author, author's device, `ciphertext` (base64 text, at most 700 KiB
  decoded), `size`, `created_at`, `expires_at` (24 hours later). No key, no
  kind, no caption, no colour and no view: all of it is inside the ciphertext
  or never sent. Indexed on (workspace, expires_at), (workspace, author,
  expires_at) and expires_at.

In each device's Mailbox Durable Object, and nowhere else:

- **`envelopes`** — id, conversation id, sender's subject id, sender's device
  id and device number, `type`, `ciphertext` (a BLOB: exactly the bytes sent),
  `received_at`. A row lives until its device acks it, or thirty days.
- **`tickets`** — the SHA-256 of each outstanding socket ticket, the account
  and workspace it was minted for, its expiry.
- **`mailbox_state`** — the last envelope id handed out, and whether the
  device was revoked.

There is no envelope table in D1 and no message or Status item in any log or
audit entry.
`tests/messaging-worker/src/no-plaintext.test.ts` reads every row of every
table in both places after a conversation and accounts for every cell.

Key material is stored as the base64 text the API carries. The Worker checks
its decoded length and type byte (`src/validation.ts`) and never decodes it
further. Ciphertext is checked for canonical base64 and length, and nothing
else.

## The rules that carry the security model

- **A one-time prekey is consumed by the statement that reads it.** The bundle
  fetch runs one `UPDATE … SET consumed_at … WHERE rowid IN (SELECT MIN(rowid)
  … GROUP BY device_id, kind) RETURNING …` for all of a member's active
  devices (`CONSUME_ONE_TIME_PREKEYS_SQL`). There is no read-then-write, so two
  senders can never receive the same key. When a device has none left, the
  bundle carries no EC one-time key and falls back to the Kyber last-resort
  key (`kyberPreKey.lastResort: true`).
- **One identity key per member.** The insert that creates a device is a
  single statement that refuses when the member already has an active device
  with a different identity key (`409 identity_key_mismatch`), so two racing
  registrations cannot both pass. `replaceIdentity: true` revokes the member's
  other devices in the same atomic batch.
- **A device number is never reused.** The same insert picks the smallest
  number in 1..127 that no device of that member in that workspace has ever
  held, revoked ones included. One statement, so racing registrations get
  different numbers; a unique index is behind it. The 128th registration is
  refused (`409 device_numbers_exhausted`).
- **A member of another workspace is nobody.** The bundle route and the
  conversation routes ask membership-worker whether a named user holds a live
  role in `{org}`; a no, an unknown id and a non-member caller are not told
  apart.
- **Only the owner touches a device.** Every device statement is scoped by
  workspace, member and device id together; someone else's device id is a 404.
- **A direct conversation is unique by construction.** Its id is SHA-256 over
  the workspace and the two members in a fixed order, cut to a UUID, and
  opening it is an `INSERT … ON CONFLICT DO NOTHING`. Two members asking at
  the same moment get the same row.
- **Send is all or nothing against the device list.** One D1 batch reads the
  conversation, its current members and their active devices. The envelopes
  must name exactly those devices, the sender's own others included and the
  sending device left out, with the devices of anyone no longer in the
  workspace taken out first. Otherwise `409 device_list_mismatch` with the
  list, and no Mailbox has been called. Every check is a read; delivery is
  the first write.
- **The Mailbox is the only writer of envelopes**, and it holds nothing in
  memory: every fact is in its SQLite database or on the socket, so the
  runtime may evict it between any two events (WebSocket Hibernation API).
- **A revoked device is closed for good.** Revocation marks the D1 row first
  (from then on no send can name the device), then tells the Mailbox, which
  closes the socket (4002), deletes everything and refuses every later
  delivery, ticket and connection.
- **Nothing about a message is logged or audited.** No handler logs a request
  body, the Mailbox has no `console` call at all, repository errors never
  carry the driver's message, and a send leaves no event.

Authorization is the baseline's: api-edge resolves the session and forwards
the actor; this Worker fetches the actor's membership facts from
membership-worker and asks policy-worker for `organization.messaging.use`,
which every organization role holds.

## What happens between the check and the delivery

D1 and the Mailboxes share no transaction, so the device list can change
after a send has been validated and before its envelopes land.

- A device **revoked** in that window refuses its envelope (its Mailbox
  answers 410). The send succeeds for everyone else and lists the device in
  `dropped`.
- A device **registered** in that window gets nothing from that send: the
  sender had no session with it. The next send answers 409 until it is
  included. Signal's server behaves the same way.
- A Mailbox that **cannot be reached** is tried twice. If one still fails the
  send answers `502 delivery_incomplete` with what was and was not delivered;
  a retry re-sends to every device, and a device that already has the message
  receives a ciphertext its ratchet rejects as a repeat. With an
  `Idempotency-Key`, a retry of a send that succeeded is answered from the
  edge's replay store and delivers nothing twice.

## The socket

`GET /devices/{dev}/socket` upgrades to a WebSocket held by the device's
Mailbox. The console's session is a bearer token in `Authorization`, which a
browser cannot put on a WebSocket, so the socket has its own credential:

1. the device's owner calls `POST /devices/{dev}/socket-tickets` with their
   session. The Worker checks membership and ownership, makes 256 random
   bits, and gives the Mailbox their SHA-256 with the account, the workspace
   and an expiry thirty seconds out;
2. the browser opens the socket offering two subprotocols, `up.v1` and
   `up.ticket.<ticket>`. Nothing is in the URL;
3. the Worker looks the device up again, asks membership about its owner
   again, and forwards the upgrade to the Mailbox with the ticket's hash;
4. the Mailbox deletes the ticket row in the statement that finds it (so it
   works once), closes any socket it already has (4001: one live socket per
   device), accepts the new one and selects `up.v1`.

Every refusal on that route is the same 401.

Frames are JSON text, `v: 1`; the full list is in
`packages/contracts/src/messaging.ts`. The server sends `hello` (with the
count of stored envelopes), then every stored envelope oldest first, then
each new one as it arrives, and `ephemeral` envelopes that were never stored.
The device sends `ack` and `ping`. The exact ping text is answered by the
runtime without waking the object. An unacked envelope is sent again on every
new connection, so a client drops ids it has seen.

Envelope ids are `env_` and 32 hex characters: 12 of the send's timestamp
and 20 random, or the previous id plus one when that would not be greater.
They are strictly increasing within a Mailbox and say nothing about how many
envelopes a device has received.

## Rate limits

At the edge (`apps/api-edge/src/rate-limit.ts`), on the durable limiter:
bundle fetches 60 a minute per session token and 60 a minute per account
(each spends a member's keys); sends 300 a minute per session and 600 per
account; socket upgrades 300 a minute per address; Status routes 240 a minute
per session and 2400 per workspace (family `status`).

## What a send costs

One membership call and one policy call for the sender, one D1 batch, ONE
membership call for all the other members of the conversation
(`POST /v1/internal/membership/active-members`, UP-9), and one Mailbox call for
each recipient device. Before UP-9 the membership calls grew with the
conversation (99 for the largest group); now a send makes three service calls
plus its Mailbox calls, whatever its size.

Delivering a Status key to a whole workspace is the client's sends: either one
send per direct conversation (N requests, each the cost above), or one send to
a group of everyone (one request, one Mailbox call per member device, at most
1000 envelopes). Both work; the server cannot tell either from a message.

## Status (UP7)

- **Who.** Every route runs the same gate as the rest of the Worker (an
  active member of the workspace, policy action `organization.messaging.use`;
  API keys 403, everyone else 404). The audience of an item is every active
  member of its workspace. The list and the fetch leave out items whose author
  is no longer an active member, asked of membership in one batch call. Only
  the author deletes (403 for another member).
- **The cap.** 30 live items per author per workspace, counted inside the
  INSERT that stores the item, with the device check (the author's, active,
  this workspace): one statement, so concurrent posts cannot pass the cap.
- **Expiry.** `expires_at = created_at + 24h`. Every read filters
  `expires_at > now`, so an expired item is never served even before it is
  deleted. The cron deletes expired rows every ten minutes, in bounded batches
  (500 rows a statement, 20 a run); a post and a list also delete their own
  workspace's expired rows first. An item is gone from the database at most
  about ten minutes after it expires.
- **What is not kept.** No audit event records a post, a view or a delete (an
  audit entry would outlive the item). No log line names an item. The
  server never receives a view.

## Events

`device.registered`, `device.revoked`, `conversation.created`,
`conversation.member_added`, `conversation.member_removed` and `conversation.roles_changed` (up-groups GR-1: the ids whose role changed) (never a Status
event) are appended to
the events tables with an audit entry (category `messaging`). The payload
holds ids, kinds, counts and flags; never a key, never a message. The append
is best-effort after the write it records: D1 cannot join the two in one
transaction, and failing a registration that succeeded would make the browser
register twice.

## Boundaries

This Worker owns its bounded context: its data, its invariants, its
API surface (exposed to the fleet through the edge). Cross-context calls
go over service bindings; nothing else may reach into its storage.
