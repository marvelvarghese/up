# messaging-worker

Cloudflare Worker for the Up messenger key directory (devices, public prekeys, prekey bundles)

Part of the up runtime: a Cloudflare Worker deployed per environment (`stage`, `prod`; `dev` is verify-only). Not publicly routable — reached only through `api-edge` service bindings.

It is the server half of end-to-end encryption, and it is deliberately small. It stores each member's devices and their **public** prekeys, and hands a sender the bundle it needs to start a Signal session with a device. It knows which conversations exist and who is in them. It takes ciphertext envelopes from a sender, checks they cover exactly the devices they must, and hands each to the recipient device's Mailbox, which keeps it until that device acknowledges it. It also keeps Status (UP7): end-to-end encrypted updates, stored as ciphertext and served to the workspace for 24 hours, then deleted. It does not link libsignal. A key is opaque bytes of a checked length and a message is opaque bytes of a bounded length; private keys, sessions and plaintext never reach it.

## Routes

All under `/v1/organizations/{org}`, answered in the `{ data, meta }` envelope. Every route but the socket upgrade needs a session and membership of `{org}`; device routes also need the caller to own `{dev}`, and conversation routes need the caller to be a current member of `{cnv}` (anyone else gets 404).

| Method | Path | What it does |
|---|---|---|
| `POST` | `/devices` | Register a device: registration id, identity key, signed prekey, Kyber last-resort key, one-time keys of both kinds. The server assigns its `deviceNumber` (1..127) |
| `GET` | `/devices` | The caller's own active devices |
| `DELETE` | `/devices/{dev}` | Revoke a device (soft: `revoked_at`), close its socket and empty its Mailbox for good |
| `PUT` | `/devices/{dev}/prekeys` | Upload more one-time keys; optionally rotate the signed prekey and the Kyber last-resort key. Prunes this device's keys consumed more than 7 days ago |
| `GET` | `/devices/{dev}/prekeys/count` | Unconsumed one-time keys left, by kind |
| `GET` | `/members/{user}/prekey-bundles` | One bundle per active device of the member, and the member's devices. Consumes the one-time keys it returns. `?excludeDevice=dev_…` (own bundles only) leaves out the device that is asking |
| `POST` | `/conversations` | `{ kind: "direct", userId }`: the one conversation between two members, opened if need be (idempotent). `{ kind: "group", userIds }`: a new group, the caller its admin, 2..100 members |
| `GET` | `/conversations` | The caller's conversations with their current members, newest first, paged (`limit`, `cursor`) |
| `GET` | `/conversations/{cnv}` | One conversation |
| `PUT` | `/conversations/{cnv}/members` | `{ add, remove }`: a group's admin adds and removes; any member may remove themselves. A direct conversation never changes (409) |
| `POST` | `/conversations/{cnv}/messages` | `{ senderDeviceId, envelopes: [{ deviceId, type, ciphertext }], ephemeral?, ownDevicesOnly? }`: one envelope per recipient device, all or nothing against the device list (`409 device_list_mismatch`). `ownDevicesOnly` (up-flow FL-1): the list is the caller's own other devices, nobody else gets anything and no push is sent. An envelope may carry `mention: true` (up-flow FL-2): its device is pushed even if its member muted the conversation |
| `PUT` | `/conversations/{cnv}/mute` | `{ until }` (up-flow FL-2): a member mutes a conversation they are in, for themselves, until an ISO time (at most 366 days on) or `"forever"`; `null` unmutes. The send path then leaves that member's devices out of the push. Not in the conversation: 404 |
| `PUT` | `/conversations/{cnv}/roles` | `{ promote, demote }` (up-groups GR-1): an admin of a group makes members admins, or admins plain members (themselves included). Refused with `409 last_admin` if no admin would be left |
| `GET` `PUT` `DELETE` | `/conversations/{cnv}/invite` | up-groups GR-3: an admin of a group reads its invite link's token (`invite: null` when there is none), makes or resets it (the old token stops working), or turns the link off |
| `POST` | `/conversations/{cnv}/join` | `{ token }` (up-groups GR-3): a member of the workspace joins the group as a plain member. A wrong token, no link and no such group are the same 404 |
| `GET` | `/conversation-mutes` | The caller's own mutes that have not ended (up-flow FL-2) |
| `PUT` | `/blocks/{userId}` | (up-safety SF-1) the caller blocks a member of the workspace, for themselves, on all their devices. The send path then hands that person's direct messages (Status keys and typing among them) to none of the caller's Mailboxes and sends no push, and answers the sender as for a delivered send. The blocked person is not told. Groups are not filtered: the blocker's device collapses the messages |
| `DELETE` | `/blocks/{userId}` | Unblock |
| `GET` | `/blocks` | The caller's own block list. Nobody can read another member's, or ask who has blocked them |
| `POST` | `/reports` | (up-safety SF-2) a member reports another member to the workspace's owners: a reason, an optional note, and up to 10 messages the reporter chose to attach from their own device. The one route that stores message content, sealed under `REPORTS_KEY`; kept 90 days, the text deleted sooner on dismissal. The reported person is not told. Never written to the edge's idempotency store |
| `GET` | `/reports` | Owners only (policy action `organization.messaging.reports.review`): the workspace's reports of the last 90 days, open ones first |
| `PATCH` | `/reports/{id}` | Owners only: dismiss an open report (which deletes its note and attached messages), or mark it acted on |
| `POST` | `/devices/{dev}/socket-tickets` | A single-use ticket, good for 30 seconds, to open the device's socket |
| `GET` | `/devices/{dev}/socket` | WebSocket upgrade to the device's Mailbox. No session: the ticket, in `Sec-WebSocket-Protocol`, is the credential |
| `POST` | `/devices/{dev}/acks` | `{ ids }`: delete envelopes the device has processed (also a socket frame) |
| `POST` | `/status` | `{ authorDeviceId, ciphertext }`: post one encrypted Status item (UP7). Answers `{ id: sts_…, createdAt, expiresAt }`; expires 24 hours later. 30 live items per member per workspace (`409 status_limit_reached`); `authorDeviceId` must be one of the caller's active devices here (`403 author_device_invalid`) |
| `GET` | `/status` | Every live item of every active member, newest first, as metadata (`id, authorUserId, authorDeviceId, createdAt, expiresAt, size`); no ciphertext |
| `GET` | `/status/{id}` | One live item with its ciphertext. Expired, deleted, another workspace's, or by someone who has left: 404 |
| `DELETE` | `/status/{id}` | The author takes it down. Another member: 403 |

The Status key is not sent to these routes. The author's client sends it to
every member device as an ordinary envelope through
`POST /conversations/{cnv}/messages`, which treats every envelope `type` as
opaque bytes and needed no change. Who has viewed an item travels back to its
author the same way. The server stores no key and no view.

Wire types, limits and the socket's frame protocol: `packages/contracts/src/messaging.ts`. Client: `packages/sdk/src/messaging.ts`.

## Limits

| What | Limit |
|---|---|
| Members of a conversation | 2 to 100 |
| Active devices per member per workspace | 10 |
| Device numbers per member per workspace, ever | 127 (never reused) |
| Ciphertext of one envelope | 1 byte to 64 KiB, canonical padded base64 |
| Envelope `type` | 0..255, opaque to the server |
| Envelopes in one send | 1000 |
| Body of one send | 4 MiB (1 MiB on every other route) |
| Ids in one ack | 1000 |
| How long an unacknowledged envelope is kept | 30 days |
| Stored envelopes per Mailbox | 10,000; past it the oldest are dropped |
| Socket ticket lifetime | 30 seconds, one connection |
| A frame a device sends | 64 KiB of text |
| Sends | 300 a minute per session, 600 a minute per account, 6000 a minute per workspace |
| Bundle fetches | 60 a minute per session and per account |
| Status ciphertext | 1 byte to 700 KiB, canonical padded base64; the body 1 MiB |
| Live Status items | 30 per member per workspace |
| A Status item is served for | 24 hours, then deleted by the cron (every 10 minutes) |
| Status routes | 240 a minute per session, 2400 a minute per workspace |

## Depends on

- **membership-worker** — Cloudflare Worker for the Membership org runtime
- **db-migrate** — Applies database migrations to the stage and prod Cloudflare D1 databases
- **policy-worker** — Cloudflare Worker for policy authorization decisions
- **cloudflare-d1** — Provisions the Cloudflare D1 platform database for stage and prod

## Depended on by

- **api-edge** — Cloudflare Worker for the API edge Runtime
