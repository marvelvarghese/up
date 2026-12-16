# up-messenger (UP) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| UP0 — the spec | | |
| UP1 — the crypto core | Merged (UP-2); deployed with the console, and used by every chat on stage since UP3 | #4 |
| UP2 — devices and keys | Built: the server half (UP-3) and the client half (UP-4: the messenger shell and first run). Two "done when" lines can only be checked on stage, after the merge deploys | UP-3 #5, UP-4 |
| UP2 — people (UP-6) | Built: a directory every member can read, invitations a signed-in person can see and accept without a token, leaving, plan limits that fit a messenger, and identity-worker taken off the public internet. Not live until merged: the merge applies migrations 210 and 220 and deploys six Workers | UP-6 |
| UP3 — one-to-one messages | Built: the server half (UP-5) and the client half (UP-7: the chat, encrypt and send with the device-list retry, live receive, ticks, safety numbers; the lab page removed). Every "done when" line that can be true before a deploy is true; the two about prod need a live environment | UP-5, UP-7 |
| UP4 — groups and a second device | Built: groups (UP-13, #15 — verified live on stage: 801 ms sender-key delivery, encrypted rename, Groups chip, sender names & avatars) and device linking (UP-14 — QR/code ECDH-wrapped identity handover, Settings → Linked devices, live revoke) | UP-13 #15, UP-14 |
| UP5 — attachments and push | Built: Web Push wake-ups and the installable PWA (UP-16, #18); encrypted attachments — images, files, voice notes, 25 MB cap (UP-15, #21); attachment clean-up and photo previews (UP-20). Live on stage and prod since 2026-12-15: the pre-deploy checks each bucket with a bucket-scoped R2 token and keeps the binding (#42); upload, download and delete verified on stage | UP-16 #18, UP-15 #21 #42, UP-20 |
| UP6 — the chat feels finished | Built: replies with quotes, reactions, the read-receipts toggle and typing (UP-17, #19); local search, pin/mute/archive and disappearing messages (UP-18, #20). Recorded here by UP-15; not re-verified on stage by it | UP-17 #19, UP-18 #20 |
| UP7 — the sign-in screen (UP-8) | Built: the login page is a WhatsApp-style welcome, email, six-box code and "Profile info" flow; onboarding and `/join` restyled to match; the "Bearer token" tab removed. Not live until merged | UP-8 |
| UP7 — profiles and Status | Server half built (UP-9): profile photos and the about line, end-to-end encrypted Status that expires after 24 hours, the membership batch check, and the members-list fix. Migrations 230 and 231. Not live until merged; the client half (uploading a photo, encrypting Status, sending its key) is a separate task | UP-9 |
| UP3 — delivery latency (UP-11) | Causes of the ~4 s live delivery measured on stage and fixed in code (send route, Mailbox, client outbox). The "under a second on stage" line needs the deploy and a re-run of the live measurement | UP-11 |
| Phone-first design (UP-21) | Built: Up's own palette (petrol, with amber only for the mesh), native type sizes and 16 px inputs on phones, a large-title chat list with a line saying how messages travel now (Online, Nearby mesh, Offline), grouped settings, a plain chat background and tail-less bubbles, and the welcome screen's copy fixed to say mobile number | UP-21 |
| Touch targets (UP-22) | Built: icon buttons on phones are 44 × 44 px (header, back arrows, composer, bot chats, Status viewer), and a browser test measures them | UP-22 |

## UP1 — the crypto core (UP-2)

The spike succeeded: `libsignal-protocol` at tag `v0.109.2` compiles to
`wasm32-unknown-unknown` and runs a real session. The fallback in UP-A
(`vodozemac`) was not taken.

**What shipped**

- `packages/crypto` (`@saas/crypto`): a Rust crate (`rust/`) wrapping
  libsignal behind one `wasm-bindgen` class, `CryptoStore`; the built module,
  committed (`pkg/`); a TypeScript wrapper (`src/`) that runs it in a Web
  Worker and keeps its state encrypted in IndexedDB.
- `/lab/crypto` in `apps/web-console-next`: two identities in two workers,
  the handshake, messages both ways with their ciphertext sizes, the safety
  number, and the session continuing after a reload. Public: no sign-in.
- `.github/workflows/crypto.yml`: rebuilds the module on a clean runner in
  the pinned image, runs the tests against that build, compares it with the
  committed one, then drives the lab page in headless Chromium.
- `LICENSE` (AGPL-3.0), `NOTICE` (libsignal's credit, no affiliation with
  Signal), `packages/crypto/THIRD-PARTY-LICENSES.md`, a Source link on the
  lab page.

**Measured**

| What | Value |
|---|---|
| `up_crypto_bg.wasm`, raw | 656,533 bytes |
| `up_crypto_bg.wasm`, gzip -9 | **263,850 bytes (0.26 MB)** — budget 1.5 MB |
| Build settings | `opt-level = "z"`, LTO, one codegen unit, `panic = "abort"`, then `wasm-opt -Oz` |
| Toolchain | Rust 1.98.1 (image pinned by digest), wasm-bindgen 0.2.130, binaryen version_134.a |
| First message of a session (prekey message, 9-byte plaintext) | 1767 bytes: it carries a Kyber-1024 ciphertext |
| Later messages (16-byte plaintext) | 72–121 bytes |
| A prekey bundle's public keys and signatures | 1796 bytes |
| Exported state with 100 EC and 100 Kyber one-time prekeys | 497 KB |

**Reproducibility**

The module is byte-reproducible when it is built as `linux/amd64`, and only
then: rustc's wasm32 output depends on the machine it runs on. A native arm64
build of the same source is 658,518 bytes; the x86_64 build is 656,533.

So the build script always runs the pinned image as `linux/amd64`. Built
that way, a GitHub runner starting from nothing and an Apple-silicon Mac
under emulation produce the same bytes. This pull request checked it in both
directions: first the runner's build was committed and the Mac reproduced
it, then (after a source change) the Mac's build was committed and the
runner reproduced it. `crypto.yml` fails if a fresh build ever differs from
the committed `pkg/` by a byte.

**The "done when" list**

| Line (implementation-plan.md) | State |
|---|---|
| CI builds the module from the pinned tag on a clean runner, with the Rust toolchain version pinned | True: `crypto.yml`, job "Build libsignal to WebAssembly and test it" |
| a headless-browser test runs X3DH with a Kyber prekey, then a 20-message double-ratchet exchange, both directions | True: `packages/crypto/test/browser/lab.spec.ts` (Playwright, Chromium), and the same exchange in Node (`test/roundtrip.test.mjs`) |
| `/lab/crypto` on stage shows the same exchange between two identities, with keys surviving a reload | True locally and in CI against a production build of the console. **Not yet on stage: a pull request deploys nothing.** Check after the merge |
| the gzipped module is under 1.5 MB, and the number is recorded in the status file | True: above |
| the repository carries libsignal's AGPL notice and the app has an About panel linking to the source | Notice: true. **About panel: not built.** The lab page carries a Source link and the licence line instead; the panel with the running commit belongs to the real client (UP3) |

UP1 is left unmarked in `implementation-plan.md` until the stage check is
done and the owner accepts the Source link in place of the About panel.

## UP2 — devices and keys: the server half (UP-3)

What the task built. The client half (the first-run flow that generates an
identity and registers a device after sign-in, and the top-up below 20 keys)
is a separate task that follows; until it lands, nothing calls these routes
except tests.

- **`apps/messaging-worker`** — a bounded-context Worker behind the edge. It
  stores devices and public prekeys and hands out prekey bundles. It does not
  link libsignal: a key is base64 text whose decoded length and type byte it
  checks and nothing more.
- **Migration `200_messaging_devices_prekeys`** — `messaging_devices` and
  `messaging_prekeys`, with `packages/db/src/messaging` as their repository.
- **Routes**, all under `/v1/organizations/{org}`:
  `POST /devices`, `GET /devices`, `DELETE /devices/{dev}`,
  `PUT /devices/{dev}/prekeys`, `GET /devices/{dev}/prekeys/count`,
  `GET /members/{user}/prekey-bundles`. Wire types in
  `packages/contracts/src/messaging.ts`, client in `packages/sdk/src/messaging.ts`.
- **The one-time-key rule** — one `UPDATE … SET consumed_at … WHERE rowid IN
  (SELECT MIN(rowid) … GROUP BY device_id, kind) RETURNING …` per fetch, for
  all of a member's active devices at once. `tests/messaging-worker` fetches a
  bundle fifty times in parallel against a device with 30 EC and 20 Kyber
  one-time keys: 30 distinct EC keys and 20 distinct Kyber keys come back,
  none twice, and the other 30 fetches fall back to the last-resort Kyber key.
  A negative control in the same file shows the harness catching a
  read-then-write consume.
- **Workspace isolation** — a bundle fetch for a member of another workspace,
  for a removed member, for an unknown id, and by a non-member all answer the
  same 404 and consume nothing.
- **Authorization** — the baseline's: membership facts from membership-worker,
  a decision from policy-worker on a new action, `organization.messaging.use`,
  which every organization role holds. API keys are refused (403): devices
  belong to people.
- **Rate limit** — bundle fetches have their own family on the edge's durable
  limiter, 60 a minute per caller, because the fetch spends keys.
- **Audit** — `device.registered` and `device.revoked` in the events tables,
  category `messaging`, ids and counts only.
- **Solo mode off** — `SOLO_MODE` is `"false"` in api-edge, identity-worker and
  membership-worker for every environment, and the console's build default
  (`NEXT_PUBLIC_SOLO_MODE`) is `"false"`. Members and invitations are served
  again, so a workspace owner can invite a member through the existing API.
  The console now shows the baseline's multi-tenant navigation (organization
  list and switcher; Projects, Usage & quota, Settings; Members, Invitations,
  API keys, Webhooks, Integrations and Audit under Settings). It is left as it
  is: the messenger UI replaces it in UP3.

Verified where it could be before a merge: the suites above, and the real
router run against a local D1 (workerd's SQLite, through `wrangler dev`),
where registration with 200 + 200 keys, rotation, the conflict rollback and
the fifty parallel fetches behaved as they do on `node:sqlite`. Not verified:
anything on stage or prod. The merge applies the migration and deploys the
Worker; the done-when lines about stage and prod are true only after that.

### Things the next tasks should know

- **A new browser cannot join an existing identity yet.** Until device linking
  (UP4), a member's second browser has a different identity key and is refused
  (`409 identity_key_mismatch`) unless it sends `replaceIdentity: true`, which
  revokes the member's other devices in that workspace. The first-run flow has
  to offer that choice in plain words.
- **A member fetching their own bundles spends a one-time key of the device
  that is asking**, unless it says which device that is. Fixed in UP-5:
  `?excludeDevice=dev_…` (see below).
- **The free plan capped a workspace at five members and an account at one
  workspace.** UP-6 raised both (100 and 5); see "UP2 — people" below.
- **Invitation email does not deliver on prod yet.** Creating an invitation
  works; the email is sent from the placeholder domain until a real one is
  verified (ai/context/operations.md, "Setting the domain later"). Stage
  answers with the invitation token in the response (`DEBUG_DELIVERY`). Since
  UP-6 an invited person no longer needs the email: they sign in and the
  invitation is waiting (`GET /v1/invitations/mine`).
- **Sixty bundle fetches a minute** is tight for the first message to a large
  group (one fetch per recipient). UP4 should either batch the fetch or raise
  the cap with the group size in mind. Since UP-5 the cap is per account as
  well as per session, so a second browser does not double it.
- **Consumed one-time keys keep their row** (`consumed_at`) for seven days,
  then go at the device's next top-up (UP-5). Within those seven days a key
  id still cannot be uploaded twice; after them it can.

## UP3 — one-to-one messages: the server half (UP-5)

What the task built. The client half (the chat shell, encrypting to the
device list and retrying on `device_list_mismatch`, receipts, ticks, safety
numbers, removing the lab page) is a separate task; until it lands, nothing
calls these routes except tests.

- **Migration `201_messaging_conversations`** — `messaging_conversations` (id,
  workspace, `direct|group`, created_by, created_at; no title) and
  `messaging_conversation_members` (conversation, member, `admin|member`,
  joined_at, left_at). Repository: `packages/db/src/messaging/conversations.ts`.
- **Migration `202_messaging_device_numbers`** — `device_number` on
  `messaging_devices`, backfilled, with a unique index per member per
  workspace. Added at the crypto task's request: libsignal addresses a device
  as (name, device id 1..127), and the client uses (member's subject id,
  device number). `dev_…` stays the server's id for routes and mailboxes.
- **Routes**, all under `/v1/organizations/{org}`:
  `POST /conversations`, `GET /conversations`, `GET /conversations/{cnv}`,
  `PUT /conversations/{cnv}/members`, `POST /conversations/{cnv}/messages`,
  `POST /devices/{dev}/socket-tickets`, `GET /devices/{dev}/socket`,
  `POST /devices/{dev}/acks`. Wire types, limits and the frame protocol in
  `packages/contracts/src/messaging.ts`; client in `packages/sdk/src/messaging.ts`.
- **The Mailbox Durable Object** (`apps/messaging-worker/src/mailbox.ts`) — one
  per device, SQLite-backed (`new_sqlite_classes`, so the Workers Free plan
  can run it), WebSocket Hibernation API, nothing held in memory. It stores
  envelopes, pushes them down the device's socket, sends everything pending on
  connect (oldest first), deletes on ack, and drops anything older than thirty
  days from an alarm. One live socket per device. It is the only writer of
  envelopes: D1 has no envelope table.
- **Send** — validated entirely by reads, then delivered. The envelopes must
  name exactly every active device of every current conversation member who is
  still an active member of the workspace, the sender's own other devices
  included, the sending device left out. Otherwise `409 device_list_mismatch`
  with `devices: [{ userId, deviceId, deviceNumber }]`, `missing` and `extra`,
  and no Mailbox is called. `ephemeral: true` is pushed to open sockets and
  never stored.
- **Socket authentication: a single-use ticket.** The console's session is a
  bearer token kept in localStorage and sent as `Authorization`
  (`apps/api-edge/src/resolve-actor.ts`, `apps/web-console-next/src/lib/session.tsx`).
  There is no cookie, and a browser cannot set `Authorization` on a WebSocket.
  So the device's owner asks `POST /devices/{dev}/socket-tickets` with their
  session and gets 256 random bits, good for thirty seconds and one
  connection, bound to the account, the workspace and the device (the Mailbox
  of that device keeps its SHA-256 beside the account and workspace). It is
  presented as a WebSocket subprotocol (`up.v1` plus `up.ticket.<ticket>`),
  never in the URL; the edge drops the upgrade's query string. The Worker
  checks the device and its owner's membership again at connect time. The
  edge also refuses an `Origin` that is not the console's.
- **Revocation** — `DELETE /devices/{dev}` marks the row, then the Mailbox
  closes the socket (4002), deletes its envelopes and tickets, and refuses
  everything afterwards. Devices revoked by `replaceIdentity` get the same.
- **Rate limits** — sends have their own family (300 a minute per session,
  6000 per workspace) and socket upgrades theirs (300 a minute per address).
  Bundle fetches and sends also have a per-account cap (60 and 600 a minute)
  applied after authentication, so several sessions of one account share one
  budget. A 429 is no longer written to the edge's idempotency store.
- **Audit** — `conversation.created`, `conversation.member_added`,
  `conversation.member_removed`: ids, kinds and counts. A send, a delivery and
  an ack leave no event and no log line.

### The frame protocol (version 1)

One JSON text message per frame, each with `v: 1` and a `type`. Subprotocol
`up.v1`.

| Direction | Frame | Meaning |
|---|---|---|
| server → device | `{ v, type: "hello", deviceId, pending }` | First frame of every connection; `pending` stored envelopes follow |
| server → device | `{ v, type: "envelope", envelope: { id, conversationId, senderUserId, senderDeviceId, senderDeviceNumber, type, ciphertext, receivedAt } }` | A stored envelope. Sent again on every connection until acked |
| server → device | `{ v, type: "ephemeral", envelope: { conversationId, senderUserId, senderDeviceId, senderDeviceNumber, type, ciphertext, sentAt } }` | Never stored, no id, not acked |
| server → device | `{ v, type: "pong" }` | Answer to `ping` |
| server → device | `{ v, type: "error", code, message }` | The last frame was refused (`invalid_frame`, `unsupported_version`, `frame_too_large`); the socket stays open |
| device → server | `{ v, type: "ack", ids: [env_…] }` | Delete these envelopes. No reply |
| device → server | `{"v":1,"type":"ping"}` | Keepalive; this exact text is answered without waking the Mailbox |

Close codes: `4001` replaced by a newer connection of the same device, `4002`
device revoked. A device never sends an envelope down the socket.

### Limits

Conversation 2..100 members. Ciphertext 1 byte..64 KiB per envelope, `type`
0..255, 1000 envelopes and 4 MiB per send, 1000 ids per ack. Envelopes kept
30 days, at most 10,000 per Mailbox (oldest dropped first). Ticket 30 seconds.
Device numbers 1..127 per member per workspace, never reused. Consumed
one-time keys pruned after 7 days.

### What was verified, and how

- **`tests/messaging-worker`** (337 tests) runs the real router against a real
  SQLite engine and the real `Mailbox` class over a real SQLite database per
  object, constructing a new instance for every event. It covers
  conversations and their 404s, direct idempotency under twenty racing
  requests, the send rule (missing, extra, revoked, removed from the group,
  removed from the workspace: 409 and nothing stored), the two races between
  validation and delivery, offline store and deliver on connect, live push,
  acks over HTTP and over the socket, redelivery, ordering, ephemeral, the
  alarm, socket auth (wrong owner, expired, reused, wrong device, wrong
  workspace), revoke, device numbers (allocation, non-reuse, races,
  exhaustion, the backfill), and `no-plaintext.test.ts`, which reads every row
  of every table in the database and in every Mailbox after a conversation
  and accounts for every cell.
- **Under workerd** (`wrangler dev` 4.150, workerd 1.20261006, api-edge →
  messaging-worker → Mailbox, real WebSocket clients, a local D1 with every
  migration applied): 31 checks passed, among them the upgrade passing through
  both Workers, `up.v1` selected, frames sent before the 101 arriving in
  order, the runtime's own ping answer, replace (4001), revoke (4002), ticket
  reuse refused, redelivery and ordering. This was a manual run, not a
  committed test.
- **Not verified:** anything on stage or prod. The merge applies the
  migrations and deploys the Workers; the first deploy creates the `Mailbox`
  class. Hibernation itself (the object being evicted with its socket open)
  was not observed, only designed for and tested by re-instantiation.

### Known gaps and things the next tasks should know

- **membership-worker cannot answer for a set of members in one call.** It has
  `authorization-context` for a single subject and a paged, actor-authorized
  members list, and no internal route that lists a workspace's active members.
  So a send asks about each other conversation member separately: one call for
  a direct conversation, up to 99 for a group. UP4 (groups) should add an
  internal batch route to membership-worker and use it in
  `activeMembersAmong` (`apps/messaging-worker/src/authz.ts`). **Closed by
  UP-9**: `POST /v1/internal/membership/active-members`; a send now makes one
  membership call for all the other members (see UP7 below).
- **A send costs one subrequest per recipient device** (one Mailbox call each),
  plus the membership calls above. Cloudflare's Free plan allows 1,000
  subrequests to internal services per request; whether Durable Object and
  service-binding calls are counted there or against the 50 of the general
  limit is not stated on its limits page. A direct conversation is far below
  either. The largest group (100 members with 10 devices each) is not, on any
  plan's default, and UP4 has to size for it.
- **Leaving the workspace does not edit conversations.** A removed member stays
  in `messaging_conversation_members` and in `GET /conversations` answers; they
  are left out of every send's device list and get nothing, because each send
  asks membership. Nothing consumes membership events yet.
- **Delivery to several Mailboxes is not atomic.** See the architecture page:
  a device revoked mid-send is dropped (reported in `dropped`), a device
  registered mid-send is caught by the next send, and an unreachable Mailbox
  gives `502 delivery_incomplete` after one retry. A client that retries a 502
  re-sends to devices that already have the message; libsignal rejects the
  repeat. Use an `Idempotency-Key` on sends so a retry of a send that DID
  succeed is answered by the edge without delivering again.
- **A `409 device_list_mismatch` is stored by the edge's idempotency store**
  like any other 4xx. The corrected send needs a new `Idempotency-Key`.
- **Server-initiated close and a silent client.** Under local workerd, when
  the server closes a socket (4001, 4002) on which the device has never sent a
  frame, the device receives the Close frame and answers it, the Mailbox sees
  the answer, and the transport is still not torn down; the client's `close`
  event waits for its own timeout. After the device has sent any frame, the
  close completes at once. So the protocol says: ping as soon as `hello`
  arrives. Not checked on Cloudflare's network.
- **The mailbox cap drops the oldest envelopes** once a device has 10,000
  waiting. A device away for a month in a very busy group loses the start of
  its backlog before the thirty days are up.
- **`GET /conversations` is ordered by creation**, not by latest activity: the
  server has no last-message time. The client sorts from its own store.
- **The worker's one-line description** in `component.yaml` still says "key
  directory". It is mirrored into other components' docs pages
  (membership-worker, policy-worker, db-migrate); changing it would redeploy
  those for a sentence. The overview page says what the Worker does now.

## UP2 — devices and keys: the client half (UP-4)

What a signed-in member gets now is Up, not the baseline console.

**What shipped**

- **The messenger shell** at `/w/{workspace}` (`apps/web-console-next/src/app/(up)`,
  `src/components/up`). Two panes from 641 px: the list, about a third wide,
  and the detail. One pane up to 640 px: the list, then the detail with a
  back arrow, and a round new-chat button bottom right. The list has the
  member's avatar (opens settings), the workspace's name, new chat, an
  overflow menu (Invite people, Workspaces, Settings, Sign out), search, and
  the chips All / Unread / Groups. Light and dark, from an indigo accent
  defined once (`--up-*` in `globals.css`).
- **The list is the workspace's people**, because conversations do not exist
  on the server yet. A row opens the conversation pane for that person: the
  header, the thread with the encryption notice, the composer row. They are
  the components UP3 fills in. No message is shown or invented; the thread
  says messaging arrives with the next milestone and the composer is off.
- **First run** (`src/lib/up/device-session.ts`): once per browser per
  workspace it opens the crypto store, registers a device (signed prekey,
  Kyber last-resort key, 100 EC and 100 Kyber one-time prekeys, a name like
  "Chrome on macOS"), writes the device id inside the store, and shows a
  notice that this browser is the only copy of the member's keys and messages
  until a second device is linked. The same words stay in Settings → Devices.
- **The other cases**, each a screen that says what happened and what can be
  done: a device elsewhere with another identity (offer "Start over on this
  browser", which sends `replaceIdentity` only after a confirmation that the
  other devices are signed out and their messages become unreadable there);
  a device the server no longer knows (offer to register again); a second tab
  ("Up is open in another tab", with "Use here"); a window that cannot store
  keys; the device limit; a failure that can be retried.
- **Top-up** (`src/lib/up/prekeys.ts`): on start, and whenever
  `session.maintainPreKeys()` is called, it reads `…/prekeys/count`; below 20
  of either kind it uploads enough of both to return to 100. A signed prekey
  older than 30 days is replaced, and the Kyber last-resort key with it.
  UP3 calls `maintainPreKeys()` after decrypting a prekey message
  (`useDevice().session`).
- **Settings**, from the avatar: Profile (name, email, sign out), Devices
  (this member's devices, this one marked, sign-out for each; signing this
  one out also deletes its keys, after a confirmation), Workspace (people,
  invite, pending invitations, leave), Appearance (light, dark, system),
  About (the product, the commit the build was made from, a link to the
  source at that commit, the licence, libsignal's version, the SHA-256 of
  the crypto module the browser loaded).
- **Workspaces**: an account with none starts one from a single field, or
  joins one it was invited to; "Workspaces" in the menu switches between
  several. An invitation link, `/join#org=…&token=…`, joins and lands in the
  messenger.
- **The baseline console is no longer reachable from the UI.** Its pages are
  still in `src/app/(app)`; the sidebar, top bar, bottom tabs and command
  palette are not mounted, and a console page opened by its address has one
  link, back to the chats.
- **`packages/crypto`**: the Rust crate gained `setLocalDeviceId`,
  `sessionCount` and an `appData` field in the exported state, and `pkg/` was
  rebuilt (below). The worker reports `storage_unavailable` when IndexedDB is
  missing or refuses, and answers `module-info` without opening a store.
- **`.github/workflows/messenger.yml`**: builds the app and drives it in
  headless Chromium against a mocked API.

**The crypto module after the rebuild**

| What | Value |
|---|---|
| `up_crypto_bg.wasm`, raw | 658,372 bytes (was 656,533) |
| `up_crypto_bg.wasm`, gzip -9 | 264,544 bytes (0.26 MB); budget 1.5 MB |
| Built | `scripts/build-in-docker.sh` as linux/amd64 on an Apple-silicon Mac; "Crypto core" rebuilds it on a runner and compares the bytes |

**How the About panel knows its commit**

`next.config.mjs` inlines `NEXT_PUBLIC_BUILD_COMMIT` at build time, from, in
order: that variable if the builder sets it; `GITHUB_SHA` (the commit a push
to `main` deploys; `apps/web-console-next/turbo.json` lists it in the build
task's `env`, so turbo passes it through and never reuses another commit's
build); `git rev-parse HEAD`, only from a checkout with no local changes.
Otherwise it is empty, About says the commit is unknown, and the source link
is the repository. Checked locally both ways (a clean checkout shows its
commit; a dirty one shows "unknown"). **Not checked: that the deploy lane
hands `GITHUB_SHA` or a clean git checkout to the build.** Look at Settings →
About on stage after the merge.

**Tests**

| Where | What | Count |
|---|---|---|
| `tests/web-console-next/src/up` (Jest, Node) | The first-run state machine in every case (fresh, registered, a device elsewhere, revoked, second tab, no IndexedDB, failures, sign-out), the top-up thresholds and rotation, the shell's URL-to-pane rules, routing, people, device names, build info, the API layer | 89 |
| `tests/web-console-next` in all | With the baseline's console tests, four of them updated for the new home | 361 |
| `packages/crypto/test/roundtrip.test.mjs` | Three more: the device number, the sender-key pin, the app record | 14 |
| `tests/web-console-next/e2e` (Playwright, Chromium) | The built app against a mocked API: sign-in state → first run → the shell at 1280 px and 390 px, and each first-run case in a real browser with the real crypto module | 13 |

The end-to-end test asserts one `POST …/devices` carrying 100 EC one-time
keys of 33 bytes and 100 Kyber one-time keys of 1569 bytes with 64-byte
signatures; that a reload registers nothing; that 12 and 40 keys left become
an upload of 88 and 60; that 20 of each uploads nothing; that 640 px is one
pane and 641 px two; and that the back arrow and the browser's own back agree.
Screenshots from that run are in `design/up2-shell/`.

**The "done when" list**

| Line (implementation-plan.md) | State |
|---|---|
| the migration is applied on stage and prod | **Needs a live environment.** The merge of UP-3 applies it; not checked from this task |
| signing in from a fresh browser profile on stage creates one `device` row and 100 one-time prekeys | **Needs a live environment.** True against the mocked API in a real browser (one registration, 100 + 100 keys of valid sizes). Check on stage after this merge deploys |
| a concurrency test fetches bundles 50 times in parallel and no one-time key is returned twice | True (UP-3) |
| a bundle fetch for a member of another workspace answers 404 | True (UP-3) |
| the client tops its one-time keys back up when fewer than 20 remain | True: unit tests and the browser test |

### What the baseline's API cannot do yet (a server task, UP-6, is fixing these)

The shell was built against the baseline's membership API and found three
gaps. The client is written for the routes UP-6 adds and falls back when one
answers 404; none of the new routes existed when this was tested, so the
fallbacks are what ran against a mock, and the new paths ran only against a
mock of the agreed shapes.

- **People.** `GET …/members` is for owners and admins only, and a row has an
  id and no name. The shell asks `GET …/directory` first (every member, with
  names and emails). Without it an owner or admin sees rows named "Member
  A1B2C3" and an ordinary member sees "Couldn't load the people here".
- **Accepting an invitation.** The baseline needs the invitation's raw token,
  which only stage returns (to the inviter), and the email carries no link.
  The shell shows the `/join` link when the server returns a token, lists
  `GET /v1/invitations/mine` with Join and Decline when that exists, and
  otherwise shows nothing. **On prod, before UP-6, an invited person has no
  way in.**
- **Leaving.** The shell calls `DELETE …/members/me`; without it an owner or
  admin is removed through the members API and anyone else is told to ask an
  owner.

The calls for these routes are in the app (`src/lib/up/api.ts`), not in
`@saas/sdk`, to keep clear of the server task's files. Fold them into the SDK
once both have landed.

### Things the next tasks should know

- **The device number.** A store is created as device 1 and takes
  `response.device.deviceNumber` (1..127) at registration. The server sends
  it since UP-5; a response without one is read as 1. `setLocalDeviceId` is
  refused once a session or sender key exists.
- **A member has one identity per workspace per browser.** The store is named
  `{org}.{user}`, so someone in two workspaces has two identities and two
  devices in the same browser.
- **Whole-state writes are still there.** UP-2's note said per-record writes
  were due with this task. They were not done: registration is five writes of
  about half a megabyte, which is fine, and nothing else writes yet. UP3
  writes on every message and must do it first.
- **Old signed prekeys and last-resort keys are never pruned**, so a prekey
  message addressed to a rotated key still decrypts. Something should drop
  them after a grace period.
- **Registering again after a revocation keeps the identity only while there
  are no sessions.** With sessions the store is wiped and the browser starts
  with a new identity, because sessions are bound to the old device number.
  That branch is covered by a unit test with a fake store; no real session
  exists before UP3.
- **A chat's address carries the other person's id** (`/w/{workspace}/c/usr_…`),
  so a hard reload tells the web server which chat is open. The API server
  knows who talks to whom anyway (design §5); the web server did not need to.
- **The member cap has no upgrade path in the UI.** The billing pages are
  among the console pages nothing links to. Since UP-6 the cap is 100, the
  group cap in the design; an invitation over it shows the server's message.

## UP2 — people (UP-6)

The baseline was built as a developer console. Three things in it stopped a
closed-group messenger from working, and one was a security hole.

### 1. identity-worker was on the public internet (risk UP-M)

`apps/identity-worker/wrangler.template.jsonc` was the one template without
`"workers_dev": false`, so the Worker answered on
`up-identity-worker-{stage,prod}.cookpool.workers.dev`. Its API-key routes take
the acting user from `x-actor-subject-id`, so anyone who knew a member's user
id and a workspace id could act as that member there. In a messenger every
member learns every other member's user id.

- The template now sets `workers_dev: false` and `preview_urls: false` for
  stage and prod. The deploy that follows the merge takes the address down.
- **Nothing depended on the address.** The edge reaches the Worker by service
  binding (`IDENTITY_WORKER`). OAuth callbacks are built on
  `OAUTH_REDIRECT_BASE_URL`, which is the edge's origin in both environments,
  and no OAuth provider is enabled on either today (the edge's
  `/v1/auth/oauth/providers` answers an empty list), so there is no registered
  callback to move. The console's API base is the edge. No committed file names
  the address; a test now fails if one does.
- **Second line.** identity-worker and membership-worker now answer 404 to any
  request whose hostname is under `workers.dev`, before routing. A service
  binding delivers the URL its caller wrote (`https://identity.internal/…`);
  only a request from the internet carries a workers.dev name. It needs no
  secret, and it holds if `workers_dev` is ever flipped back. The other
  Workers do not have it yet (see the table).
- **The baseline's internal-caller mechanism** is a header allow-list
  (`x-internal-caller` in billing-worker, `x-internal-actor` in
  notifications-worker). It records who is calling; it is not authentication,
  because the header is not a secret. The new internal route uses it for
  consistency and does not rely on it.
- **The guard** is `tests/api-edge/src/fleet-exposure.test.ts`: in stage and
  prod only `api-edge` and `web-console-next` may be public; every other
  Worker's template must set `workers_dev: false` and may set no route and no
  preview URL. A new Worker is private by default in that test.

Worker exposure, as audited (workers.dev `/health`, read on 2026-12-10 with a
plain GET; no forged header was sent anywhere):

| Worker | Trusts from its caller | Template `workers_dev` (stage, prod) | workers.dev today | Public-hostname refusal |
|---|---|---|---|---|
| api-edge | nothing: resolves the session itself and sets `x-actor-*` on a fresh header set | on (public by design) | 200 | n/a |
| web-console-next | nothing: talks to the edge | on (public by design) | 200 | n/a |
| identity-worker | `x-actor-subject-id/-type` on the API-key routes; `x-internal-caller` on the new batch lookup. Its auth routes take a bearer token and trust nothing | **was on; now `false`** | **200 until this merges and deploys** | yes (UP-6) |
| membership-worker | `x-actor-subject-id/-type/-email` on every public-shaped route; its `/v1/internal/membership/*` routes take no caller identity at all | `false` | 404 | yes (UP-6) |
| messaging-worker | `x-actor-subject-id/-type` | `false` | 404 | no |
| projects-worker | `x-actor-subject-id/-type` | `false` | 404 | no |
| config-worker | `x-actor-subject-id/-type` | `false` | 404 | no |
| events-worker | `x-actor-subject-id/-type` | `false` | 404 | no |
| webhooks-worker | `x-actor-subject-id/-type` | `false` | 404 | no |
| metering-worker | `x-actor-subject-id/-type` | `false` | 404 | no |
| integrations-worker | `x-actor-subject-id/-type` (its install callback is authenticated by a signed state instead) | `false` | 404 | no |
| billing-worker | `x-actor-subject-id/-type`; `x-internal-caller` allow-list on internal routes (its webhook intake verifies a signature) | `false` | 404 | no |
| notifications-worker | `x-internal-actor` allow-list plus `x-actor-subject-id/-type` | `false` | 404 | no |
| admin-worker | `x-actor-id/-type` | `false` | 404 | no |
| policy-worker | nothing: a pure decision over the facts in the request body | `false` | 404 | no |

Every Worker that trusts forwarded identity is therefore reachable only over a
service binding once this merges. Giving the remaining ten the public-hostname
refusal is a few lines each, and was left out of this pull request on purpose:
it would redeploy the whole fleet while two other tasks are changing it.

### 2. A directory every member can read

`GET /v1/organizations/{org}/directory` answers
`{ members: [{ userId, displayName, email, role, joinedAt }] }`, sorted by
display name, to any active member of the workspace.

- New policy action `organization.directory.read`, held by all five
  organization roles. A non-member gets the 404 a missing workspace gets.
- Names and emails come from identity in **one** call:
  `POST /v1/internal/identity/users/batch` on identity-worker, reached over a
  new `IDENTITY_WORKER` binding on membership-worker, and not routed by the
  edge. The lookup is one SQL statement whatever the size of the list (the ids
  travel as one JSON parameter; D1 refuses more than a hundred bound ones).
- `displayName` falls back to the local part of the email. A person sets their
  name with the baseline's `PATCH /v1/auth/profile`, which was already exposed
  through the edge and in the SDK; nothing had to be added.
- One page holds 100 members, which is the workspace cap, so `meta.cursor` is
  null in practice. A larger workspace (an explicit override) still pages.
- Rate-limit family `directory` at the edge: 120 a minute per caller, 600 per
  workspace.
- `GET …/members` is unchanged: owners and admins, by subject id.

### 3. Invitations that reach people

- `GET /v1/invitations/mine`: pending, unexpired invitations addressed to the
  signed-in account's email, across workspaces, with the workspace's name and
  the inviter's display name. Every account's email is verified (an emailed
  code, or an OAuth provider's verified address), and it is compared trimmed
  and lower-cased, as the baseline stores `email_lower`.
- `POST /v1/invitations/{id}/accept` and `…/decline`, with no token. Accept
  runs the same repository transition as the token path, so expiry, revocation
  and single use cannot differ between the two. Repeating an accept answers as
  the first did.
- The invitation email carries
  `<console origin>/join#org=<id>&token=<token>`, built on a new
  `CONSOLE_ORIGIN` var of membership-worker (the console's workers.dev origin
  in each environment). The link travels to notifications-worker as
  `ephemeralTemplateData`, which is rendered into the one message and written
  nowhere, so the token is still stored only as a hash.
- `DELETE /v1/organizations/{org}/members/me`: any member may leave except the
  last owner (422). The member row and the role revocation are one atomic
  batch with the last-owner rule in the removing statement; the event is the
  baseline's `membership.removed`, with `reason: "left"`.
- Rate-limit family `invitations`: 30 a minute per caller.
- The role an ordinary member gets is the baseline's `viewer`; no role was
  added. A viewer can read the directory and use messaging, and holds no
  administrative action (asserted in `tests/policy-engine`).

**Mail today.** Invitation email is sent by notifications-worker through
Cloudflare Email Service from `no-reply@mail.up.example.com`. That is the
placeholder domain, so on prod the send fails and is recorded as
`notification.failed`: **invitation email does not deliver on prod today.** On
stage `DEBUG_DELIVERY` is on, so no invitation email is attempted at all and
the token comes back in the response. Neither was changed. An invited person
is not stuck: they sign in with the invited address and accept from
`/v1/invitations/mine`. The `/join` page itself belongs to the web client task.

### 4. Limits that fit a messenger

**A product decision made by the lead, reversible.** Up has no paid plan, so
the free plan is the product: a workspace holds up to **100** people (the group
cap in the design; pending invitations count, as before) and one account may
own up to **5** workspaces. The baseline's values were 5 and 1.

- The one place is `apps/billing-worker/src/plan-catalog.ts`
  (`MESSENGER_MEMBERS_PER_WORKSPACE`, `MESSENGER_WORKSPACES_PER_ACCOUNT`). The
  free plan also gains `feature.multi_org`, without which the workspace limit
  is never consulted. The safety-net default in `check-entitlement.ts` reads
  the same constant. The billing gates are untouched.
- `pro` and `business`, which Up does not sell, were raised to the same two
  values so that no plan grants less than free.
- Migration `220_billing_messenger_plan_limits` raises the rows already
  written for existing free-plan workspaces (a plan's entitlements are copied
  at assignment, so the catalog alone reaches new workspaces only). It touches
  plan-sourced rows of free-plan workspaces, upwards only.
- To reverse: change the two constants and add a migration lowering the same
  rows.

### Departures and things found on the way

- **An account's workspace allowance now counts the workspaces it owns.** The
  baseline's gate counted every workspace the account was a member of and made
  the oldest of them the billing parent of a new one. With invitations in use
  that would have spent a person's allowance on other people's workspaces and
  made a stranger's workspace the parent of theirs. Raising the limit without
  fixing this would have switched that behaviour on, so the gate was changed
  (`listOrganizationsOwnedBySubject`).
- **Someone who left can be invited back.** A member row is unique per
  workspace and subject and is kept as `removed`, so in the baseline accepting
  a second invitation failed for ever with 409. Accepting now reactivates a
  removed row, on both the token and the id path.
- **A declined invitation is stored as `revoked`.** The status column has no
  `declined` and SQLite cannot widen a CHECK without rebuilding the table. The
  event log tells the two apart (`invite.declined`, `invite.revoked`).
- **An expired or revoked invitation answers 412 with a reason** on the id
  path (the token path answers 404 for both). The caller is proven to be the
  person it was sent to, so there is nothing to hide from them.
- **Accepting does not ask billing again.** Neither does the token path: an
  invitation holds its seat from the moment it is created.
- **Audit entries on the new routes are written after the change and a lost
  one is logged**, as messaging does, where the baseline's routes answer 500
  after a change they cannot roll back.
- **API keys cannot read the directory, answer invitations or leave** (403).
- **Two migrations**: 210 (an index for the lookup behind
  `/v1/invitations/mine`) and 220 (above).
- **Baseline bug, not fixed here**: the admin's `GET …/members?limit=100`
  binds 101 parameters in its role lookup and will fail on D1 with a full
  page. The default page of 50 works. The directory does not use that query.
  **Fixed in UP-9** (see UP7 below).

### Verified, and not

Verified locally: every route above through the real api-edge entry, the real
identity, membership and billing routers and the real policy engine, on a real
SQLite database with the repository's migrations
(`tests/membership-worker/src/people.test.ts`); the migrations on real SQLite;
the deployment-config guard. **Not verified: anything on stage or prod.** A
pull request deploys nothing. After the merge: both identity-worker addresses
should answer 404, sign-in through the edge should still work, and migrations
210 and 220 should be recorded as applied.

## UP7 — the sign-in screen (UP-8)

The owner asked for the login page to feel like opening WhatsApp. It now
borrows WhatsApp's first-run conventions and keeps Up's own look (indigo,
the chevron mark, no green, no doodles, no WhatsApp icons).

**What shipped** (`apps/web-console-next`)

- `/login` is one flow in four screens: **Welcome** (the mark inside an
  original illustration, "Welcome to Up", one line, "Get started" pinned
  near the bottom on a phone) → **Enter your email** (one field, "We'll send
  you a 6-digit code. There's no password.", inline validation) → **Verify
  your email** (the address, "Wrong email?", six digit boxes that take a
  paste or a one-time-code autofill, advance as you type, step back on
  Backspace and submit on the sixth digit; "Resend code" after a 30-second
  countdown) → **Profile info** (only when the account has no display name:
  a placeholder avatar circle, a name field, `PATCH /v1/auth/profile`).
- From 641 px the screens sit in a card under an indigo band, WhatsApp
  Web's linking layout; from 1024 px a "How to use Up on this computer"
  panel with three steps sits beside them and follows the current step.
- The test environment's code shows as a small dismissible note, "Test
  environment — code: …", only when the API returns one, and never when the
  console is pointed at prod (`lib/auth/sign-in.ts`, `visibleDebugCode`).
- OAuth buttons render only when `/v1/auth/oauth/providers` lists any; it
  lists none today, so none show.
- `/onboarding` and `/join` use the same frame: a workspace's initial in a
  circle, "{inviter} invited you to {workspace}", a large Join, a quiet
  Decline or "Not now". The `/join` link carries only the workspace id, so
  the names come from `/v1/invitations/mine` when the account can see the
  invitation; otherwise it says "You're invited to a workspace on Up".
- New code lives in `src/components/auth/` and `src/lib/auth/`. The
  messenger's own files (`components/up`, `lib/up`) were not edited; the
  invitation card re-implements `PendingInvitations`' accept and decline
  rather than restyle the shared component.

**The Bearer token tab is gone.** The page has no way to paste a token. No
test or tool used the tab. Developers keep their way in: `up login` in the
CLI takes a pasted token, the API takes one in `Authorization`, and the
e2e suite seeds a session straight into `localStorage` (`up.next.token`),
as it already did.

**Verified**

- `tests/web-console-next/src/sign-in.test.ts` (Jest, 20 tests): the code
  boxes' rules (typing, typing over a digit, paste anywhere, autofill into
  the first box, over-long and short pastes, Backspace), the countdown and
  its clock text, the code step rendering the countdown then the resend
  button, the test code only when present and never on prod, the email and
  name checks, OAuth buttons only for returned providers, the invitation
  sentence, and the page source carrying no Bearer tab.
- `tests/web-console-next/e2e/login.spec.ts` (Playwright, 9 tests, runs in
  `messenger.yml` with the shell's suite): the whole flow at 390 px with a
  pasted code and the name step, at 1280 px with a typed wrong code, Backspace
  and a typed right code (auto-submitted), the resend countdown under a fake
  clock, the test code absent and dismissible, the invitation on
  `/onboarding` and `/join`, and dark mode at both widths.
- Screenshots: `design/up7-login/` (welcome phone, light and dark; welcome
  desktop, light and dark; email; code, phone and desktop and dark; Profile
  info; invitation, phone and desktop; onboarding desktop).

**Departures**

- **The mark is the existing one.** The welcome screen draws an original
  illustration around Up's chevron mark (`components/up/up-mark.tsx`)
  instead of introducing a second logo, so the sign-in screen and the shell
  carry the same mark.
- **The camera badge on "Profile info" is shown, not working**: it is
  `aria-disabled`, and its tooltip says profile photos are coming soon.
  Photo upload belongs to another task.
- **The name step runs only straight after an email-code sign-in.** An
  OAuth sign-in (none configured today) and an account that reloads before
  saving a name skip it; the name can still be set in Settings → Profile.
- **The API target picker** ("Server: dev / stage / prod") stays, small,
  under "Get started", and only on a build that is not locked to one
  environment. Stage and prod deploys are locked, so it does not show there.

## UP3 — one-to-one messages: the client half (UP-7)

What a member sees now is a working chat.

**What shipped**

- **The chat list** (`components/up/chat-list.tsx`) is this browser's
  conversations, latest activity first: avatar, name, the last message's
  preview (its ticks first when it is the member's own), the time on the
  right (the time today, "Yesterday", a weekday, then a short date), the
  unread count in an indigo pill. All / Unread / Groups work; Groups is empty
  until UP4. Searching also finds people there is no chat with yet, under
  "People". With no chats the list says so and offers New chat.
- **The conversation** (`components/up/conversation.tsx`): header with avatar
  and name (it opens contact info; its second line says "Connecting…" while
  the socket is down, and nothing else: no presence); the encryption notice
  first, which opens the safety number; centred date chips; own bubbles right
  in the indigo tint, others left on the neutral surface, a tail on the first
  of a run (same sender within five minutes), the time inside the bubble
  bottom right with the ticks beside it. The composer: an emoji button with a
  small built-in picker (36 emoji, no dependency), the text field growing to
  five lines, a round send button only when there is text, Enter sends from
  641 px and Shift+Enter is a new line; the attach button is not there until
  UP5. A message menu on hover (a chevron) or long-press / right-click: Copy,
  Delete for me, and Try again on a failed one. New messages scroll the
  thread when the member is at the bottom (or sent it), otherwise a "new
  messages" pill counts them. Sixty messages are read at a time; scrolling
  near the top reads the page before, keeping the position.
- **The third pane** (`components/up/contact-info.tsx`), at
  `/c/{chat}/info` and `/c/{chat}/safety`: beside the chat from 1100 px, over
  its right side from 641 px, its own screen with a back arrow on a phone.
  Contact info: large avatar, name, email, the identity-change banner while
  there is one, and the Encryption row. Safety number: sixty digits in twelve
  groups of five and a QR code of libsignal's scannable bytes
  (`lib/up/qr.ts`, a small dependency-free encoder: byte mode, level M,
  versions 1–10; no QR library was in the lockfile), and "Mark as verified",
  kept in this browser only.
- **The message store** (`lib/up/message-store.ts`, `message-backend.ts`): its
  own IndexedDB database per member per workspace
  (`up-messages.{org}.{user}`) with object stores for conversations, contacts,
  messages (indexed by conversation and sort key), the outbox, and processed
  envelope ids. Every record is AES-256-GCM under a non-extractable key with
  its own IV, the database, store and record key as additional data, and is
  written on its own, so a message costs one small write, not a rewrite.
  Conversations and contacts are read once and kept in memory. A record that
  does not open reads as absent.
- **The plaintext envelope** (`lib/up/wire.ts`), what the Signal Protocol
  encrypts: UTF-8 JSON padded (0x80 then zeros) to a multiple of 64 bytes:

  ```
  { v: 1, kind: "text",    id, conversationId, sentAt, body }
  { v: 1, kind: "receipt", id, conversationId, sentAt, receipt: { type: "delivered" | "read", ids } }
  ```

  `id` is the sender's random client message id (128 bits, hex), the same in
  every device's copy; `conversationId` must equal the envelope's or the
  message is refused (the server cannot move a message into another chat).
  Any other `kind` (UP4–UP6: sender-key distribution, attachments,
  reactions, replies, typing) is read as unknown, acked and ignored, so older
  clients survive newer senders. The server's `type` carries libsignal's
  message type (3 prekey, 2 normal).
- **Sending** (`lib/up/messenger.ts`): the message and its outbox entry are
  written together, then the outbox is pumped oldest first. Each try encrypts
  to the conversation's device list (unknown at first: the first send names
  no device and the 409 brings the list, at no cost in one-time keys), starts
  a session from a bundle for any device without one (one fetch per member,
  `excludeDevice` for the member's own other devices, the device number as
  the libsignal device id and the member id as the name), and keeps the exact
  request in the outbox before posting it with a fresh Idempotency-Key.
  - `409 device_list_mismatch`: `devices` becomes the list (sessions for the
    `missing`, the `extra` no longer encrypted to), encrypt again, NEW key.
  - `201` with `dropped`: those devices leave the list.
  - `502 delivery_incomplete`: the API takes only the whole list, so encrypt
    again for everyone and send under a new key; receivers drop the repeat by
    client message id.
  - no answer, 5xx, 429: the same request with the SAME key, later (backoff
    to 30 s, and when the socket reconnects); if it did land, the edge
    replays the answer.
  - anything else (403, 404, 422): the message is marked failed, with Try
    again. Four refusals in a row with a reason (409/502) pause and retry.
- **Receiving**: the socket client (`lib/up/mailbox-socket.ts`) mints a
  ticket, opens `wss://…/devices/{dev}/socket` with `up.v1` and
  `up.ticket.<ticket>`, pings at `hello` and every 25 s, drops a socket with
  no pong in 10 s, and reconnects with jittered backoff (0.5–30 s) and a new
  ticket, and at once when the browser comes back online. 4001 shows "Up
  connected from another window" with Use here; 4002 puts the device gate in
  its revoked state. Each envelope is handled in order: skipped if its id was
  processed before; decrypted (a `duplicate_message` is acked with nothing
  shown; a prekey message calls `session.maintainPreKeys()`); read; then the
  message, the conversation's preview and unread count, the delivered receipt
  to send back and the envelope id are committed in ONE IndexedDB
  transaction with strict durability. Only after that commit is the id acked
  (batched, ~30 ms). A handler that throws leaves the envelope un-acked, so
  the Mailbox sends it again. What does not decrypt or read becomes a visible
  "Couldn't decrypt this message" item, counted unread and acked.
- **Ticks**: a clock while pending, one tick when the server accepted the
  send, two when a recipient device's `delivered` receipt arrives (an
  ordinary encrypted message, sent automatically after an incoming text is
  stored, several coalesced per conversation). `read` is in the state model
  and the wire format but not sent (UP6). The member's own other devices get
  every sent message (shown as theirs, already sent) and the receipts too.
- **Identity changes**: the app keeps the identity key last seen per person
  (libsignal's store is per address, and a re-registered member has a new
  device number, so libsignal alone would not notice). A new key for someone
  known puts "Ben's security code changed" in the conversation (just before
  the message that revealed it) and a banner in contact info until the member
  presses OK. **Decision: the new key is trusted for sending at once, with the
  notice always shown; but if the member had marked that person verified,
  "verified" is cleared and their messages to that person wait (a shield
  icon, and a banner in the chat) until the member acknowledges.** Most
  changes in a closed group are someone starting over in a new browser
  (UP2's "Start over"); blocking every one would strand messages for a
  routine event, while a member who took the trouble to verify gets Signal's
  stricter behaviour. A `untrusted_identity` from libsignal (the same address
  with a new key) follows the same policy: the key is read from the bundle or
  from the PreKeySignalMessage (protobuf field 3) and trusted.
- **The lab page is gone.** `/lab/crypto`, its Playwright test and
  `packages/crypto`'s Playwright setup are removed, and "Crypto core"
  (`crypto.yml`) no longer has a browser job. What that test proved in a
  browser is now in `tests/web-console-next/e2e/chat.spec.ts`: the module in
  its worker, fetched with its integrity value (a tampered module is
  refused), the vault's non-extractable key, sessions across a reload. The
  round trip stays in `packages/crypto/test/roundtrip.test.mjs`.
- **A hydration bug fixed (React #418 on stage).** Every page threw #418 on
  stage. `appConfig()` on the server re-resolved the config from the request
  host recorded by the root layout, but the layout runs in Next's
  server-component module graph and client components are server-rendered in
  a separate graph where that host was never recorded; so the SSR pass did
  not know the environment ("target: stage") while the browser, given the
  layout's config, did ("locked to stage"). Localhost names no environment,
  which is why no test saw it. (With UP-8's sign-in page the same mismatch is
  the API target picker, rendered on the server and not in the browser.)
  Client components now read on the server the
  config `<Providers>` installed. A unit test pins it, and
  `chat.spec.ts` serves the build under `up-web-console-next-stage.localhost`
  (a name that resolves to this machine and names `stage`) and requires a
  clean console through sign-in, first run, a chat and a reload. That test
  fails with #418 against a build without the fix and passes with it; not
  yet seen fixed on stage.

**Tests**

| Where | What | Count |
|---|---|---|
| `tests/web-console-next/src/up/messaging.test.ts` (Jest) | The envelope; the store (sealed at rest, a moved record refused, paging order, reopening, a failed write); sending (409 → bundles → new key, own devices with `excludeDevice`, a lost answer repeated with the same key and bytes, 502 re-encrypted under a new key, dedupe, `dropped`, 403 → failed → Try again, one tick offline then two); receiving (ack only after store, a failed write not acked and redelivered, seen envelopes skipped, undecryptable items, duplicates, unread while viewing, a plaintext naming another conversation); identity (safety numbers agree, the notice and banner, a verified contact waits); the socket (ping at hello, ack order, 4001/4002/backoff, no pong) | 31 |
| `tests/web-console-next/src/up/qr-layout.test.ts` (Jest) | The QR encoder against the standard's Reed–Solomon example, format and version tables, and an independent reader over versions 1–6; date chips, runs and tails, list times, list order and filters | 16 |
| `tests/web-console-next/src/app-config.test.ts` | One more: the server reads the installed config (the #418 fix) | +1 |
| `tests/web-console-next/e2e/chat.spec.ts` (Playwright, Chromium, two browser contexts, the real crypto module, the in-process fake server `e2e/fake-up-server.ts`) | Live both ways; one tick then two; unread surviving a reload; list order; the Unread and Groups chips; history and keys sealed at rest; matching safety numbers; dark mode; offline delivery arriving once with acks emptying the mailbox; delete for me; a changed identity raising the notice and banner and holding a verified contact's messages; 390 px screens and back arrows; a tampered module refused; a stage-named host hydrating cleanly | 6 |
| `tests/web-console-next/e2e/messenger.spec.ts` | UP2's 13, updated: the list starts empty, people come from New chat and search | 13 |

The fake server (`e2e/fake-up-server.ts`) implements the contract's
devices, prekeys, bundles (spending one-time keys), conversations, the send
rule with its 409 details, idempotency replay, socket tickets, and frame
protocol v1 with hello, pending envelopes, pong, acks and 4001/4002. The
Jest tests drive it directly; the browser tests put it behind route
interception and `routeWebSocket`.

Screenshots from the browser run: `design/up3-chat/`.

**The "done when" list**

| Line (implementation-plan.md) | State |
|---|---|
| two members in two browsers exchange messages on prod, each arriving in under a second | **Needs a live environment.** True locally against the fake server (two browser contexts, real crypto, no network latency): the first message, which carries the 409 round trip, a bundle fetch and the session handshake, arrived in 82–85 ms, a reply in 33–40 ms (four runs). Check on prod after the merge |
| a message sent while the recipient's tab is closed arrives when they reopen it, once | True against the fake server in a real browser (and redelivery after a reload shows nothing twice). **Not yet seen on prod** |
| a test reads every D1 table and the Mailbox storage after a conversation and finds no plaintext | True (UP-5, `no-plaintext.test.ts`); the client side adds the at-rest check of the browser's own store |
| sending with a stale device list answers `409 device_list_mismatch`, and the client retries correctly | True: unit tests and every first send in the browser test |
| the two members' safety numbers match, and re-registering one of them raises the changed-identity banner | True in the browser test (Start over in a new browser) |
| a sent message shows one tick when the server accepts it and two when the recipient's device has it | True in the browser test, offline and live |
| the chat list orders by latest message and shows the right unread count after a reload | True in the browser test |
| at 390 px wide the list and the conversation are separate screens with a working back arrow | True in the browser test |

### Things the next tasks should know

- **The device list is cached per conversation** in the encrypted store and
  corrected by every 409. A new device of a peer is learned on the next send
  (a 409), never silently skipped, which is the design's rule.
- **Sessions with devices that left the list are not deleted.** The crypto
  module has no "delete session" call; they are no longer encrypted to, and
  they cost a few hundred bytes of crypto state each.
- **A crash between decrypt and the store's commit loses that message.** The
  ratchet state is saved by the crypto worker before it answers; if the tab
  dies before the message store commits, the redelivered envelope is a
  `duplicate_message` to libsignal and is acked with nothing shown. Making
  the two atomic needs the crypto state and the history in one transaction.
- **A conversation with nothing in it is not listed** (unless it is open), so
  opening a chat and leaving does not add an empty row.
- **Unread counts are per browser.** Reading on one device does not clear
  another's until read receipts sync (UP6).
- **The Messenger's `MessengerApi` is a port**; the provider adapts
  `@saas/sdk`'s `MessagingClient` to it. Groups (UP4) can reuse send,
  receipts and the outbox; the envelope has room for sender-key kinds.

## UP7 — profiles and Status: the server half (UP-9)

What the task built. The owner asked for WhatsApp-like profile pictures, an
"about" line and Status (updates that last 24 hours). The client half
(choosing and resizing a photo, encrypting a Status item, sending its key to
every member device, the Status viewer, "viewed by") is a separate task; until
it lands nothing calls these routes except tests.

### 1. The about line and the profile photo

NOT END-TO-END ENCRYPTED, by decision, exactly like WhatsApp: the server stores
both and shows them to every member of a workspace the person belongs to (risk
UP-N, ACCEPTED).

- **Migration `230_identity_profile_about_photo`** — `identity_users.about`
  (text, `''` by default) and `identity_profile_photos` (one row per person:
  type, base64 bytes, size, version = 32 hex of the SHA-256 of the bytes,
  `updated_at`; CHECKs on the type and on 1..65536 bytes; goes with the
  account). In D1, not R2 (UP-G).
- **About**: `PATCH /v1/auth/profile` accepts `about`: plain text on one line,
  at most 140 characters counted as code points after trimming; `null` or
  `""` clears it. Control characters and line breaks are refused (422). The
  profile, the session and the batch lookup return it.
- **Photo, the person's own**: `PUT /v1/auth/profile/photo` with the raw image
  as the body and `Content-Type: image/webp|image/jpeg`. At most 64 KiB (413
  past it; the body is read with a cap, never buffered whole). The magic bytes
  must match the declared type (JPEG `FF D8 FF`; WebP `RIFF`, a length that
  covers exactly the file, `WEBP`, a `VP8`/`VP8L`/`VP8X` chunk): a PNG renamed
  as WebP, a JPEG sent as WebP, an SVG, text, or no type at all is 415.
  `DELETE` removes it; `GET` returns it to the person themselves.
  `GET /v1/auth/profile` now carries `photo: { url, version } | null`.
- **Photo, as other members see it**:
  `GET /v1/organizations/{org}/members/{user}/photo?v=<version>`, served by
  identity-worker through the edge's org facade. Rule: the caller and the
  photo's owner are both active members of `{org}`. The workspace is in the
  path because it makes the check ONE indexed question (one call to
  membership-worker's new batch route, for both people), where "do these two
  share any workspace?" would intersect every membership of both across
  contexts. Then the policy decision on the caller's facts, reusing
  `organization.directory.read` (a photo is part of the directory, every role
  holds it: no new policy action, so policy-worker does not redeploy), then
  one primary-key read. Anyone else, a missing photo, or someone who has left
  (either side) gets the same 404. API keys: 403.
- **Caching**: `Cache-Control: private` always (the answer depends on who
  asks). At the versioned URL (`v` = the current version, as every URL the API
  hands out), `max-age=86400, immutable`: a new picture is a new URL. Without
  `v`, or with a stale one, `no-cache`. `ETag` is the version; `If-None-Match`
  gives a 304. The day is also how long a person who left a workspace keeps a
  copy they had already fetched; nothing new reaches them. Plus
  `X-Content-Type-Options: nosniff` and `Content-Security-Policy:
  default-src 'none'; sandbox`. CORS now allows `If-None-Match` and exposes
  `ETag`.
- **The directory and the batch lookup** return `about` and
  `photo: { url, version } | null` for every member. The URL is per workspace,
  so identity's `POST /v1/internal/identity/users/batch` builds it only when
  the request names the workspace (`orgId`); the directory does. Its SQL reads
  the version with a LEFT JOIN, never the bytes.
- **Edge**: families `profile_photo` (30 a minute per session) and `photos`
  (600 a minute per session, 6000 per workspace: a hundred-member directory's
  first load, then the browser's cache answers).
- **SDK**: `auth.setProfilePhoto(bytes, type)`, `auth.deleteProfilePhoto()`,
  `auth.getProfilePhoto(version)`, `people.memberPhoto(org, user, version)`
  (bytes, content type, ETag; a 304 has `bytes: null`), and `updateProfile({
  about })`. The transport gained raw bodies and binary answers.

A browser cannot put `Authorization` on an `<img src>`. The client fetches a
photo with the SDK (the session header) and shows it from an object URL; the
browser's HTTP cache still applies to that fetch.

### 2. Status

END-TO-END ENCRYPTED. The server stores and serves ciphertext only.

- **Migration `231_messaging_status_items`** — `id, org_id, author_user_id,
  author_device_id, ciphertext (base64), size, created_at, expires_at`. No key,
  no kind, no caption, no colour, no view. Indexes on (org, expires_at), (org,
  author, expires_at) and (expires_at).
- **Routes** (messaging-worker, under `/v1/organizations/{org}`):
  `POST /status` `{ authorDeviceId, ciphertext }` → `201 { status: { id:
  sts_…, createdAt, expiresAt } }`; `GET /status` → `{ items: [{ id,
  authorUserId, authorDeviceId, createdAt, expiresAt, size }] }`, newest first;
  `GET /status/{id}` → the item with its ciphertext; `DELETE /status/{id}`.
  Wire types and `STATUS_LIMITS` in `packages/contracts/src/messaging.ts`; SDK
  `messaging.postStatus / listStatus / getStatus / deleteStatus`.
- **Authorization**: the Worker's usual gate (an active member, policy action
  `organization.messaging.use`, reused; non-members 404, API keys 403). The
  audience is every active member of the workspace. Items whose author is no
  longer an active member are left out of the list and answer 404 (one batch
  membership call for all authors). Only the author deletes (another member
  403, a stranger 404).
- **Validation**: canonical padded base64, 1 byte to 700 KiB decoded (an image
  of at most 512 KiB plus overhead); body at most 1 MiB (413, before any
  membership call); unknown fields 422. `authorDeviceId` must be one of the
  caller's active devices in this workspace (`403 author_device_invalid`).
- **The cap**: 30 live items per author per workspace (`409
  status_limit_reached`), counted INSIDE the INSERT, with the device check, so
  35 posts at once leave exactly 30 (tested).
- **Expiry**: `expires_at = created_at + 24h`. Every read filters `expires_at >
  now`: an expired item is never returned, whether or not it has been deleted
  yet (tested a minute before and at the 24-hour mark, and with the row still
  present). Deletion: a **Cron Trigger on messaging-worker, `*/10 * * * *`**
  (`triggers` in the template, inherited by every environment, the convention
  metering-worker and webhooks-worker already use), deleting expired rows
  everywhere in bounded batches (500 a statement, 20 a run); and every post
  and list first deletes its own workspace's expired rows. So an item is gone
  from the database at most about ten minutes after its 24 hours.
- **The key**: the author's client sends it to every member device as an
  ordinary envelope through `POST …/conversations/{cnv}/messages`. **The send
  route was not changed for this**: it takes any `type` 0..255 and any
  ciphertext as opaque bytes, so a Status key is indistinguishable from a
  message (tested). "Viewed by" travels back the same way. The server keeps
  no key and no view record.
- **Reaching every member device**: either one send per direct conversation
  (N requests; each now costs the sender's gate, one D1 batch, ONE membership
  call and one Mailbox call per device) or one send to a group of the whole
  workspace (one request, at most 1000 envelopes and 4 MiB; a key envelope is
  well under 1 KiB). With 100 members, N direct sends fit the per-session send
  budget (300 a minute) but the group is far cheaper. The choice is the
  client's.
- **Nothing else is kept**: no audit event for a post, a view or a delete (it
  would outlive the item), and no log line names one. The sweep logs a count.
- **Edge**: family `status`, 240 a minute per session, 2400 per workspace.

### 3. The membership batch check

`POST /v1/internal/membership/active-members` on membership-worker:
`{ orgId, subjectIds }` (at most 500) → `{ members: [{ subjectId,
memberships }] }`, only the active ones (an active member row AND a live
organization-scoped role), each with every live role as policy facts. One SQL
statement, the ids as one JSON parameter (`json_each`), so 150 ids bind two
parameters. Service binding only: not routed by the edge (404, tested), and
the Worker's public-hostname refusal applies.

It replaced, in messaging-worker's `activeMembersAmong` (every send, group
creation and member changes, and the Status list), one `authorization-context`
call per member: a send to the largest group made 99 membership calls and now
makes one. identity-worker's member photo route uses it for both people at
once. The single-subject checks (bundle fetch, socket connect, opening a
direct conversation) still use `authorization-context`, which is one call
already.

### 4. The admin members list with a full page

`GET /v1/organizations/{org}/members?limit=100` bound 101 parameters in its
role lookup (`IN ($2, …, $101)` plus the workspace) and failed on D1.
Reproduced in `tests/membership-worker/src/profiles.test.ts` through the real
edge and router on a binding that, like D1, refuses more than 100 bound
parameters: 500 before the fix, 200 with 100 members after. The lookup now
passes the ids as one JSON parameter, as the directory's and identity's
lookups already did.

### Verified, and how

- `tests/membership-worker/src/profiles.test.ts` (29 tests): the about line,
  uploads (types, sizes, magic bytes, a PNG renamed as WebP, an SVG), the
  photo access rule end to end (edge → identity → membership → policy, one
  SQLite database), caching headers and the 304, leaving on either side, ONE
  membership call per photo, the batch route's correctness and limits, and the
  100-member page.
- `tests/messaging-worker/src/status.test.ts` (25 tests): posting, the device
  rule, validation and sizes, the cap (and 35 racing posts), listing and
  fetching, non-members, other workspaces, expiry never returned, authors who
  left, author-only delete, the Worker's own `scheduled()` handler, a Status
  key sent as an ordinary envelope, and the send path's single batch call.
  `no-plaintext.test.ts` now posts a Status item and sends its key: the item's
  ciphertext is in exactly one cell (its own row) and in no Mailbox, the audit
  trail is unchanged, every cell of `messaging_status_items` is accounted for,
  and after the sweep no trace of it remains.
- `tests/db/src/profiles-status.test.ts` (16 tests): both migrations, the photo
  repository, the cap under concurrency, expiry at the boundary, the sweep's
  batches, the batch membership query (150 ids, two parameters) and the
  101-parameter fix at the repository.
- `tests/api-edge/src/up7-routes.test.ts` (15 tests): which Worker each route
  reaches, methods, families, the actor, raw bodies and binary answers through
  the edge, CORS. The fleet-exposure guard still passes (no Worker became
  public). `packages/sdk/src/__tests__/up7.test.ts`.
- **Not verified**: anything on stage or prod; the cron firing on Cloudflare
  (only the handler was run); a real browser fetching a photo with the
  session header. A pull request deploys nothing.

### Departures and things found on the way

- **Status is built although design §3.5 and §5 rule it out.** The owner
  decided to add it; the design's reason (nothing behind the tab) no longer
  holds, and its privacy promise is kept: Status is end-to-end encrypted, and
  the server keeps no presence and no view.
- **The photo URL is per workspace** (`/v1/organizations/{org}/members/{user}/
  photo`), not `/v1/users/{user}/photo`: the access check is then one indexed
  question. A browser caches a picture once per workspace it sees it in.
- **No new policy action.** Photos reuse `organization.directory.read`;
  Status reuses `organization.messaging.use`. policy-worker does not redeploy.
- **Squareness is not checked by the server.** It checks type and size; the
  client crops. Nothing is decoded server-side.
- **The about line counts code points**, not UTF-16 units or graphemes: an
  emoji with a skin tone counts as two.
- **The batch user lookup gives `photo: null` when it is not told the
  workspace** (`orgId`), because a photo URL is per workspace. "My
  invitations" does not ask for photos.
- **A Status item from a member who has left is hidden, not deleted**; it is
  deleted at expiry like any other.
- **Deleting an expired item answers 404** rather than succeeding.
- **`activeMembersAmong` now requires an active member row as well as a live
  organization role.** Removal and leaving change both in one batch, so the
  answer is the same in practice; the old path read roles only.
- **The send route was not touched for Status**: confirmed by test, not by
  change.

## UP7 — profiles and Status: the client half (UP-10)

What the task built, in `apps/web-console-next` (no worker, no migration).

### 1. Photos and the about line

- **Settings → Profile** and the first-run **Profile info** step (its camera
  badge now works): pick a picture, crop it in a built-in square cropper
  (drag to move, slider or wheel to zoom, a round window over the square;
  `components/up/photo-crop.tsx`, no new dependency), then `lib/up/image.ts`
  draws the square into a canvas and steps quality (0.86 → 0.4) and then size
  (640 → 128 px) down until it is at most 64 KiB, as WebP, or JPEG where the
  browser cannot write WebP. `PUT /v1/auth/profile/photo`; "Remove photo" is
  the DELETE. On first run the photo goes up right after the name.
- **About**: one line, at most 140 code points (counted as the server
  counts), with WhatsApp-like quick picks (Available, Busy, At work, In a
  meeting…). Shown under the name in the settings menu and on contact info.
- **Everywhere an avatar is** (chat list, chat header, contact info, the new
  chat dialog, people in Settings → Workspace, the rail, Status), the photo,
  with initials on the person's colour as the fallback. Contact info shows the
  about line and a large photo that opens full size.
- **Fetching and caching** (`lib/up/photo-cache.ts`, `components/up/photos.tsx`):
  the photo route needs the session header, so the SDK's
  `people.memberPhoto(org, user, version)` fetches it and it is shown from an
  object URL. Keyed by (workspace, person, version): once per tab in memory,
  and in the Cache API (`up-photos-v1`, a synthetic `https://photos.up.invalid/…`
  key) so a reload does not fetch an unchanged photo (asserted in e2e: one
  fetch across a reload). A new version replaces the old one in both and its
  object URL is released. One's own photo is read through the same member
  route, with the version `GET /v1/auth/profile` gives.

### 2. Status, end-to-end encrypted

- **Sealing** (`lib/up/status.ts`): an item is `{type:"text", text,
  background}` or `{type:"image", mime, data, width, height, caption?}`, as
  JSON, padded to a multiple of 256 bytes, sealed with AES-256-GCM under a
  FRESH random 32-byte key per item (WebCrypto), additional data
  `up-status:v1`; the ciphertext is `IV(12) ‖ sealed`. Images are re-encoded to
  at most 512 KiB (longest side 1600 → 400 px, the same quality steps). The
  server gets `POST …/status {authorDeviceId, ciphertext}` and nothing else.
- **The key's delivery**: two new plaintext envelope kinds in `lib/up/wire.ts`:
  `{v:1, kind:"status-key", id, conversationId, sentAt, statusId, key,
  expiresAt}` and `{v:1, kind:"status-view", id, conversationId, sentAt,
  statusId}`. `Messenger.shareStatus` sends a `status-key` to every other
  member through each one's DIRECT conversation (opened if needed), via the
  ordinary outbox and its device-list rule; each of those sends also reaches
  the author's own other devices (the send covers every device in the
  conversation but the sender's). The author of a key is the envelope's
  sender, never a field. Neither kind makes a message, a preview, an unread
  count or a receipt, so a conversation that only carried keys stays out of
  the chat list (it lists only conversations with a `last` message). Older
  clients ack and ignore both kinds, as before.
- **Where keys rest**: a new sealed object store `status` in the message
  database (IndexedDB version 2; the upgrade only adds it), one record per
  item: key, author, expiry, seen, whether the view was sent, and for one's
  own items the viewers. Sealed like every other record. Expired keys are
  deleted (a sweep every 30 s, a minute's grace), and a key that arrives
  already expired is not kept.
- **The Status tab** (`components/up/status-pane.tsx`,
  `components/up/status-provider.tsx`): the server's live list (`GET
  …/status`, read on open, every minute, and whenever a new key arrives)
  merged with the keys this device holds (`buildStatusBoard`): "My status"
  (avatar with a "+", or a ring), "Recent updates" (anything unseen) and
  "Viewed updates", each author's avatar in a segmented ring (one arc per live
  item, indigo unseen, grey seen). The full-screen viewer has progress bars,
  tap right/left, hold to pause, auto-advance (5 s text, 6 s image), swipe
  down or ✕ to close, the caption and the time ago; a text item fills the
  screen with its colour. An item whose key has not arrived shows "Waiting for
  this update" and opens by itself when the key lands. Expired items vanish by
  their own `expiresAt` even if a list still has them.
- **Seen and "Viewed by"**: seen is local. Opening someone's item queues ONE
  `status-view` to its author (and, through the same send, to the viewer's own
  other devices, which mark it seen). The author's viewer shows "Viewed by N"
  and the list. The server records nothing.
- **Own items**: the expiry countdown ("Disappears in 23 h"), delete
  (`DELETE …/status/{id}`, then the key is forgotten).
- **Posting**: a text (eight background colours of Up's own, font size fitted
  to the length) or one picture with a caption.

### 3. Navigation and polish

- **Phones (≤ 640 px)**: a bottom tab bar with **Chats** (the unread-chat
  count) and **Status** (a dot while something is unseen), on the two list
  screens only; Settings stays behind the avatar. The new-chat button sits
  above it; the Status list has WhatsApp's pair, a small pencil over a camera.
  New route `/w/{workspace}/status`.
- **Wide screens**: a narrow left rail (Chats, Status, and the avatar for
  Settings at the bottom) switching the left pane, like WhatsApp's desktop app.
- **Chats**: an original background for the thread, a faint lattice of
  diamonds with a dot at each crossing in the accent's tint (`.up-pattern`,
  light and dark), not WhatsApp's doodles. Unread chats show the name in
  semibold, the preview in the foreground colour and the time in the accent.

### Verified, and how

- Unit (`tests/web-console-next/src/up/status.test.ts`, 22 tests; the
  suite is 451 tests): the encoder stays ≤ 64 KiB (WebP and the JPEG
  fallback) and ≤ 512 KiB for Status, cropper geometry, the photo cache (one
  fetch across a reload, a new version replaces the old, failures not
  remembered), the Status round trip, wrong key and tampering refused, the two
  envelopes, a key reaching every member device and the author's other device
  with no chat listed and no receipt, one `status-view` per item reaching the
  author and the viewer's other device, expiry, sealing at rest, the board.
- End to end (`tests/web-console-next/e2e/status.spec.ts`, real libsignal in
  two browser contexts, fake server extended with the UP7 routes): Asha
  (1280 px, the rail) crops and uploads a photo (checked ≤ 64 KiB and WebP or
  JPEG by the fake's magic-byte check) and sets an about line; Ben (390 px,
  the tab bar) sees both in the new-chat list, the chat header and contact
  info, and a reload does not refetch the photo; Asha posts a text and a
  picture Status (the fake holds ciphertext without the words); Ben sees the
  dot and a two-segment ring, views both, and the author moves to "Viewed";
  Asha sees "Viewed by 1" with Ben listed, deletes one; at 25 hours later the
  list is empty. The existing suites pass (29 e2e tests in all).
- Screenshots: `design/up7-status/`.
- **Not verified**: stage or prod (nothing is deployed by a pull request);
  Safari's WebP encoding (the JPEG fallback is unit-tested, not run in
  WebKit); a real phone's touch gestures (driven with pointer events only).

### Departures and things found on the way

- **Keys go per member through direct conversations**, N sends per post, not
  one send to a workspace-wide group (groups are UP4). Fine for closed groups
  of tens; a 100-member workspace is 99 sends, inside the send budget.
- **A member alone in a workspace** has no conversation to carry a key to
  their own other devices, so those devices show "Waiting for this update".
- **A device that joins after a post** never gets that item's key (it was
  sent to the devices that existed); it shows as waiting until it expires.
- **Photos are not end-to-end encrypted** (decided in UP-9, risk UP-N); the
  copy in Settings says so.
- **Status keys and views travel in the outbox's receipt lane** (UP-11's
  lanes), so they never hold up a text; like everything in the outbox, a key to a
  verified contact whose code changed waits with the messages until the
  change is acknowledged.
## UP3 — delivery latency (UP-11)

A live check on stage (two browser contexts, both signed in, the sender
pressing send, the receiver waiting for the text) took 3.8–4.3 s; the same
check against the e2e fake server took 33–85 ms. So the time was in the real
path. It was measured, not guessed: a probe wrapped `fetch` and `WebSocket` in
both pages (times only, no bodies) and read each response's `Server-Timing`.

### What one message cost on stage (2026-12-10, before the fix)

| | first message of a chat | every later message |
|---|---|---|
| send click → text on the other screen | 4.3 s | 1.3–1.8 s (median ~1.5 s) |
| `POST …/messages`, time to first byte | 1.7–1.8 s, twice | 1.4–1.7 s |
| of which: edge rate limit (`edge_ratelimit`) | 0.37–0.41 s (cold) | ~0.04 s |
| edge idempotency lookup (`edge_idem`, Cache API + KV get) | ~0.2 s | ~0.2 s |
| edge auth + per-account limit | ~0.05 s | ~0.05 s |
| messaging-worker (`edge_downstream`) | ~0.75 s | 0.75–0.8 s |
| after `edge_total`, untimed: the idempotency KV **put** | ~0.6 s | ~0.6 s |
| envelope on the receiver's socket → stored → drawn | — | 0.02–0.4 s |

The receiver's socket was open and the Mailbox pushed at once: frames
arrived ~50–100 ms after the Mailbox call ended. No poll, no hibernation
problem, no render debounce. The delay was in the send.

### The causes, their share, and the fix

1. **The first message of a chat paid for the device list twice (≈2.5 s of
   the 4.3 s).** The list starts unknown; the first send went out with no
   envelopes, came back 409 (a full send round trip, 1.8 s), then the bundle
   fetch, then the real send. *Fix:* opening a thread whose list is unknown
   (`setViewing`) sends an empty **ephemeral** request (it can deliver nothing
   even when it succeeds), takes the list from the 409 and starts the
   sessions, while the member is still typing. The first message is then one
   request. The 409 path is unchanged and still covers a list that changes.
2. **Edge idempotency on the send route (≈0.8 s of every send: ~0.2 s before
   delivery, ~0.6 s after).** The KV get ran before the worker was called;
   the KV put ran after it, before the answer went back. *Fix:* the send route
   no longer goes through the edge store (the key is still checked and
   forwarded). Each Mailbox remembers `sendKey` = sending device + key for a
   day (`send_keys`) and answers a repeat with the first copy's id, storing
   and pushing nothing. A repeated send therefore still lands once, which is
   what the edge store was for, at a cost of one SQLite read in an object that
   is already being called. Tested: same key → one copy and the same ids; new
   key or no key → a new copy; the key is scoped to the device; a 409 under a
   key does not burn it.
3. **Five calls in a row inside messaging-worker (≈0.75 s).** membership-worker,
   policy-worker, the D1 snapshot, membership-worker again (active members),
   then the Mailboxes. *Fix:* the workspace check runs beside the D1 snapshot
   and the active-member check; the answers keep their order (a caller who
   fails the workspace check gets that 404 whatever the reads found) and no
   Mailbox is called before every check has passed. The route now reports
   `msg_authz`, `msg_load`, `msg_members` and `msg_deliver` in
   `Server-Timing`, so the next measurement shows the split this one could
   not.
4. **A text waited behind a receipt (up to one whole send, ~1.5 s, on
   messages sent soon after receiving one).** The outbox drained one entry at
   a time, and the delivered receipt for the last incoming message is usually
   ahead of the reply. Seen live: a text's POST started 5 ms after a receipt's
   POST ended. *Fix:* two lanes, texts and receipts, each oldest first and
   each with its own pump; encrypting and starting sessions stay one at a
   time across both (the crypto worker serialises anyway), only the network
   calls overlap.

### What is left, and what to expect

- Expected after deploy, for a warm chat: about 0.6–0.9 s from send to the
  other screen (edge ~0.1 s, the worker's slowest read chain plus one Mailbox
  call, the push, the receiver's decrypt and IndexedDB commit), and the
  sender's tick ~0.6 s sooner than the message used to arrive. Not measured
  yet: the deploy is the owner's.
- Not changed: the receiver commits with `durability: "strict"` before it
  shows and acks a message (0.02–0.4 s measured). The ack-after-durable rule
  depends on it.
- Not changed: the first request after an idle spell pays the rate limiter's
  cold Durable Object (~0.4 s) and a socket ticket costs ~0.9 s downstream on
  a reconnect. Neither is on a warm send's path.
- If the D1 reads alone keep a send near a second, the next levers are D1
  read replicas (a setting, not changed here) or a short in-isolate cache of
  the membership answer (a choice about how fast removal must bite).

## Departures from the design

UP1 (UP-2):

- **The stores are in memory, with the whole state snapshotted to
  IndexedDB.** Design §3 says the package "implements libsignal's store
  traits over IndexedDB". libsignal's store traits are synchronous in
  practice (its futures are polled once), and IndexedDB is not, so the traits
  sit over in-memory maps and the worker writes the exported state after
  every call that changes it, before it answers. Cost: every change rewrites
  the whole record, which is about half a megabyte once a device holds 100
  one-time Kyber prekeys. Per-record writes are the fix, due with the client
  half of UP2, which uploads real prekey batches.
- **The whole state is encrypted, not only the private keys.** Design §3
  says private keys are wrapped before they are written. The record is one
  AES-256-GCM ciphertext under a non-extractable WebCrypto key held in
  IndexedDB as a `CryptoKey`, so session state and the peer list are
  unreadable at rest too.
- **One tab holds a store at a time.** Not in the design. Two tabs advancing
  the same ratchets would overwrite each other, so the worker holds a Web
  Lock named for the store and a second opener fails with `store_locked`.
  UP3's client has to decide what a second tab shows.
- **libsignal device ids are 1 to 127.** The design's `device.id` is a
  `dev_…` string, and that is what UP-3's `messaging_devices` stores. A
  protocol address needs a small integer beside it, and the table has none
  yet: the client half of UP2 has to add a per-member device number in that
  range (a column, or a rule both sides derive from the device list) before
  a member's devices can be addressed.
- **Integrity is checked by the worker's `fetch`, not by an HTML attribute.**
  The worker fetches the `.wasm` with the SHA-256 the build recorded; a
  module that does not match does not load (tested). The strict CSP and the
  build hash under About in the design's delivery rules are not part of UP1.
- **No About panel yet.** The lab page has a Source link to the repository
  and a licence line. It links to the repository, not to the exact running
  commit.
- **The package is `@saas/crypto`**, after the workspace's existing
  `@saas/*` packages, not `@up/crypto`.
- **The browser test drives `/lab/crypto`.** UP3 removes that page, so UP3
  must move the browser test to the real conversation view in the same
  change.

UP1 also added, beyond the design:

- `trustIdentity` / `remoteIdentity` and the `untrusted_identity` error: the
  mechanics behind UP3's changed-identity banner (trust on first use; a
  changed key is refused until the application accepts it).
- Sender-key primitives (create and process a distribution message, group
  encrypt and decrypt), tested, for UP4.
- `packages/crypto/THIRD-PARTY-LICENSES.md`: the crates compiled into the
  module and their licences. It lists licences; it does not reproduce each
  licence's text.

UP2 (server half, UP-3):

- **Keys are base64 text, not blobs.** `identity_key`, `public_key` and
  `signature` are `TEXT` holding the standard padded base64 the API carries.
  The repository's D1 executor binds JavaScript primitives only, and the
  server never decodes a key anyway. The validator accepts exactly one
  spelling of a key (canonical base64), so comparing identity keys as text is
  comparing them as bytes. Cost: a third more storage per key.
- **`device.id` is a UUID in the table and `dev_<32 hex>` on the wire**, like
  every other id in the baseline, rather than the `dev_…` text itself.
- **`device.user_id` is the member's subject id (`usr_…`) as text**, the value
  membership uses for a member, not a bare uuid. `{user}` in the bundle route
  is that same id.
- **`prekey` gained `created_at`**, and `last_seen_at` is set at registration
  and at each prekey upload rather than on every request.
- **One route more than §2 lists**: `GET /devices/{dev}/prekeys/count`, which
  the client needs for the "top up below 20" rule in the plan.
- **`PUT …/prekeys` also rotates the Kyber last-resort key**, not only the
  signed prekey.
- **The bundle response carries the member's device ids** beside the bundles,
  so a sender knows the full device set (the UP3 send rule needs it).
- **One identity key per member is enforced at registration**
  (`409 identity_key_mismatch`, `replaceIdentity`). The design leaves a second
  device to UP4's linking and says nothing about refusing one before then.
- **A member may hold at most ten active devices per workspace**
  (`409 device_limit_reached`). Not in the design; it bounds a bundle response.
- **Revoking a device deletes its prekeys.** The device row stays with
  `revoked_at`, as designed; its public keys have no further use.
- **A reused one-time key id is refused** (`409 prekey_id_conflict`) and the
  whole upload is rolled back, rather than silently ignored.
- **The audit append is best-effort.** D1 cannot put the device write and the
  event in one transaction, and failing a registration that succeeded would
  make the browser register twice. A lost entry is logged, ids only.
- **API keys cannot use messaging** (403). The design says "a session"; the
  edge also authenticates API keys, so the Worker refuses them itself.

UP3 (server half, UP-5):

- **Socket authentication is a ticket in `Sec-WebSocket-Protocol`**, with a
  route the design does not list: `POST /devices/{dev}/socket-tickets`. The
  design says only "WebSocket upgrade"; the session being a bearer token made
  this necessary.
- **Two more routes than §2 lists**: `GET /conversations/{cnv}` and the ticket
  route above.
- **`envelope` gained `sender_user_id` and `sender_device_number`.** The design
  has `sender_device_id` only. The recipient needs the member's id and the
  device number to pick the libsignal session (`(userId, deviceNumber)`), and
  the server already knows both.
- **`device` gained `device_number`** (migration 202): 1..127 per member per
  workspace, never reused, `409 device_numbers_exhausted` at the 128th.
- **Envelope ids are `env_<32 hex>`: time and randomness, bumped to stay
  increasing.** "Ordered" in the design; a plain counter would have told each
  sender how many envelopes a recipient's device has ever received.
- **`ciphertext` is a BLOB in the Mailbox** (as designed), unlike the keys in
  D1, which are base64 text: a Durable Object's SQLite binds bytes directly.
- **A direct conversation's id is derived** (SHA-256 of workspace and the two
  members, cut to a UUID) rather than random. That is what makes opening one
  idempotent without a second unique column or a transaction.
- **A direct conversation has no admin**; both members have role `member`.
- **The last admin leaving a group promotes the longest-standing member.** The
  design does not say what happens; without it the group could never change
  again.
- **`PUT …/members` lets any member remove themselves.** The design says
  "admins add or remove".
- **`GET /conversations` is paged** (`limit`, `cursor`), 50 by default.
- **The send body carries `senderDeviceId`** and optionally `ephemeral`; the
  design shows `{ envelopes }` only. The server has to know which of the
  caller's devices to leave out of the list.
- **An empty send is accepted** when the conversation has no device but the
  sending one. The rule is "exactly the device list", and the list is empty.
- **The send answers 201 with `dropped`** (devices revoked mid-send) beside
  the envelope ids, and `502 delivery_incomplete` when a Mailbox could not be
  reached. Neither is in the design.
- **A send never reports whether a recipient was connected**, including for
  ephemeral envelopes: that would be presence (§3.5).
- **A Mailbox keeps at most 10,000 envelopes.** The design has only the
  thirty-day alarm.
- **Revocation leaves a tombstone in the Mailbox** rather than deleting the
  object's storage outright, so a delivery that was validated a moment
  earlier is refused instead of recreating an empty mailbox.
- **Rate limits are per account as well as per session** for bundle fetches
  and sends. The design says "through the baseline's edge limiter", which
  keys on the session token.
- **Durable Objects do not need Workers Paid.** §4 says they do; the class is
  SQLite-backed, which the Free plan allows. R2 (UP5) is unaffected.
- **`excludeDevice` on the bundle route** and **pruning of consumed one-time
  keys after seven days**: both follow-ups from UP2, neither in the design.
- **The bundle response lists `devices: [{ deviceId, deviceNumber }]`** beside
  `deviceIds`, and every bundle and device carries `deviceNumber`.

UP2 (client half, UP-4):

- **The chat list shows people, not conversations**, with no previews, times
  or unread counts: there are no conversations until UP3. Unread and Groups
  are empty and say why.
- **Settings is a pane, not a page.** The settings menu takes the list pane
  and a section takes the detail pane, so a phone gets the same list-then-
  detail movement as chats. The design's third pane for contact and group
  info is not built (UP3, UP4).
- **The first-run notice is a step before the shell**, shown once, rather than
  something inside it; its text stays in Settings → Devices while it is true.
- **The device's server id lives inside the crypto state** (`appData`, field 9
  of the exported state), not beside it. The design says nothing; the task
  asked for it to be stored "with the crypto state", and inside is the only
  place it cannot be present without the keys or missing beside them.
- **Both kinds of one-time key go back to 100 when either falls below 20**,
  in one upload, rather than each kind on its own.
- **A device elsewhere is detected from the device list before any key is
  generated**; the server's `409 identity_key_mismatch` is handled the same
  way when it comes.
- **A registration whose answer was lost is taken back, not repeated.** If
  the server lists a device with this store's identity key and registration
  id, the browser adopts it.
- **"Use here" is built**: the tabs of one store talk over a
  `BroadcastChannel`; the one that holds the store closes it and says "Up
  moved to another tab".
- **Two sign-outs.** "Sign out" ends the session and leaves the keys in the
  browser. Settings → Devices → Sign out (this device) revokes the device,
  deletes the keys and ends the session.
- **An invited person is a `viewer`**, shown as "Member". The baseline has no
  role called member.
- **Starting a workspace is one field**, on the free plan. The baseline's
  flow with a plan and a Git starting point is still in the code, unlinked.
- **The theme follows the system by default**, with light and dark as
  choices. The baseline was dark only by default.
- **The tab title is "Up"**, and the deploy smoke looks for that instead of
  "up Console".
- **"Build hash" is the commit.** About shows the commit and, separately, the
  crypto module's SHA-256. It does not show a hash of the web build's own
  files.
- **Still not built from the design's delivery rules**: the strict CSP.
- **The sign-in page kept the baseline's "Bearer token" tab** until UP-8,
  which removed it (see UP7 above).

UP3 (client half, UP-7):

- **History has its own database, written per record**, instead of the
  crypto state's whole-state snapshot (which stays as it was, for keys and
  sessions). Message ids, conversation ids and sort times rest in the clear
  as index keys; everything else is sealed.
- **Delivery receipts are sent to every device of the conversation**,
  including the receiver's own other devices, because the send rule requires
  the whole list. Those devices ignore a receipt from their own member.
- **Received messages sort by the server's time** (`receivedAt`), own ones by
  this browser's; the bubble shows the same times. The sender's claimed
  `sentAt` is shown only for the member's own messages synced from another
  device.
- **The safety number is shown only after a message has been exchanged.**
  Before that the app has no identity key for the person, and fetching a
  bundle just to show it would spend a one-time key.
- **Changed-identity policy**: trusted for sending at once with a notice,
  except for a contact the member had verified (above). The design said only
  "a notice and a banner until acknowledged".
- **The third pane overlays the chat between 641 and 1099 px** rather than
  squeezing three panes in.
- **Emoji are a fixed set of 36** in a small picker, not a full catalogue.
- **The chat address stays `/c/{usr_…}` for a direct chat** (UP2's choice);
  `/c/{cnv_…}` also resolves, for UP4's groups.
- **The header's second line says "Connecting…"** while the socket is down.
  The design keeps that line empty in a direct chat; this is connection
  state, not presence.
- **`/lab/crypto` and its browser job are removed**, and its checks moved to
  the chat's browser test (above).

## UP4 — groups: sender keys, group chats, admins (UP-13)

**What shipped**

- **Sender-key group messaging** (`apps/web-console-next/src/lib/up/messenger.ts`, `wire.ts`, `message-store.ts`):
  - Uses libsignal's `createSenderKeyDistributionMessage`, `processSenderKeyDistributionMessage`, `groupEncrypt`, and `groupDecrypt` from `@saas/crypto` (no WASM rebuild required).
  - Steady-state group sends run `groupEncrypt` once and send one `SenderKeyMessage` (`type: 7`) with identical ciphertext to every recipient device.
  - When a device does not yet hold this device's current sender key (initial send, new member added, or after rotation), that device receives a 1:1 pairwise `sender-key` envelope carrying both the `SenderKeyDistributionMessage` and the `SenderKeyMessage` ciphertext in a single request and single envelope per recipient device.
  - **Rotation on removal**: removing a member, receiving a `members_removed` event, syncing a shrunken member list, or seeing a previously distributed device disappear from the target list rotates to a fresh distribution UUID and clears the distributed set, so removed members cannot decrypt any subsequent group message (`no_sender_key`).
- **Encrypted group state** (`group-state` wire payload): group name (1..80 chars), optional WebP/JPEG photo (capped at 24 KiB decoded to stay comfortably under the 64 KiB envelope limit), monotonic revision, and event notices (`created`, `renamed`, `photo_changed`, `photo_removed`, `members_added`, `members_removed`, `member_left`). The server never sees group names or photos.
- **UI** (`new-group-dialog.tsx`, `group-info.tsx`, `chat-list.tsx`, `conversation.tsx`, `contact-info.tsx`, `avatar.tsx`):
  - "New group" flow in New chat, overflow menu, and the Groups chip empty state (pick members, set name and optional cropped photo).
  - Groups chip lists group chats; group rows show group avatar, encrypted name, and `"Sender: preview"` for incoming texts.
  - Group bubbles show the sender's name (coloured by `hueFor(userId)`) on the first bubble of a run and their avatar beside the last bubble of a run.
  - Group info third pane: encrypted photo/name editing for admins, member list with Admin badges, add/remove members for admins, and Leave group for any member.
- **Prekey bundle rate limit** (`apps/api-edge/src/rate-limit.ts`): raised `prekey_bundles` identity and per-account limits from 60 to 120 fetches/min so the first send to a 100-member group fits within one minute.

**Verified**

- Unit: `tests/web-console-next/src/up/groups.test.ts` (5 tests, 459/459 total in `tests/web-console-next`), `tests/api-edge/src/messaging-facade.test.ts` and `fleet-exposure.test.ts` (112/112).
- End-to-end: `tests/web-console-next/e2e/groups.spec.ts` — three browser contexts (Asha, Ben, Chiara) running real libsignal WASM: group creation, Groups chip, one shared `type: 7` ciphertext per recipient, sender names and avatars, admin rename and member removal, post-removal message excluded from removed member, and no group name/plaintext on the server (30/30 e2e tests pass).
- **Live on stage** (2026-12-11, `up-test-a@example.com` and `up-test-b@example.com` in two separate Chromium contexts): group creation, Groups chip discovery with encrypted name, 801 ms sender-key group message delivery with sender name and avatar, reply, encrypted group rename seen live, 0 page errors. Both `stage` and `prod` API/web health returned 200.

## UP4 — link a second device with a QR code (UP-14)

**What shipped**

- **Crypto core (`packages/crypto`)**: added `CryptoStore::exportIdentityKeyPair` and `CryptoStore::createWithIdentity` to the Rust crate, exposed through the worker and `openCryptoStore({ identityKeyPair })`, and rebuilt `pkg/` reproducibly as `linux/amd64` via `packages/crypto/scripts/build-in-docker.sh` (`659,467` bytes raw, `264,886` bytes gzipped — 0.26 MB vs 1.5 MB budget).
- **Server rendezvous (`packages/db` migration `240_messaging_device_links`, `apps/messaging-worker`, `apps/api-edge`, `packages/contracts`, `packages/sdk`)**:
  - `POST /v1/organizations/{org}/devices/links` — creates a 5-minute `XXXX-XXXX` code carrying the linking browser's ephemeral 65-byte P-256 public key and device name.
  - `GET /v1/organizations/{org}/devices/links/{code}` — polls/inspects the link (strictly scoped to the same workspace and account).
  - `POST /v1/organizations/{org}/devices/links/{code}/approve` — stores the approving device's ephemeral P-256 public key and AES-256-GCM wrapped `IdentityKeyPair` ciphertext (opaque to the server).
  - `DELETE /v1/organizations/{org}/devices/links/{code}` — cleans up the link once consumed or cancelled.
- **End-to-end key wrapping (`apps/web-console-next/src/lib/up/device-link.ts`)**: ECDH P-256 + HKDF-SHA-256 (bound to `orgId`, `userId`, `code`) + AES-256-GCM with AAD. The server never sees the identity private key.
- **Client UI (`device-gate.tsx`, `settings.tsx`, `device-session.ts`, `routes.ts`)**:
  - `identity_mismatch` screen offers **Link this browser** (displays a QR code `up-link:v1:XXXX-XXXX` and the 8-character code, polls for approval, unwraps the identity key pair, registers as a second device alongside existing devices).
  - **Settings → Linked devices** lists devices with registered and last-active times, adds **Link a device** (approves a code from an existing device), and signs any device out (revoking closes its Mailbox socket with 4002 and drops it from future sends).

**Verified**

- `packages/crypto` (15/15), `tests/db` (667/667), `tests/messaging-worker` (371/371, including `no-plaintext.test.ts` updated for `messaging_device_links`), `tests/api-edge` (`messaging-facade.test.ts` + `fleet-exposure.test.ts`, 112/112), `tests/web-console-next` (461/461, including `src/up/device-link.test.ts`).
- Playwright e2e (`tests/web-console-next/e2e/device-linking.spec.ts`): real libsignal WASM across three browser contexts (Asha Browser 1, Asha Browser 2 linked via code, Ben) — incoming messages and Asha's own sent messages arrive on both browsers; revoking Browser 2 closes its socket and removes it from Ben's subsequent sends.
- Live stage verification after deploy.


## UP5 — encrypted attachments (UP-15)

**What shipped**

- `POST /v1/organizations/{org}/attachments` (raw `application/octet-stream`
  body) and `GET …/attachments/{att_id}`, in `messaging-worker`
  (`src/handlers/attachments.ts`) behind `api-edge`. Active members only;
  any member of the workspace may fetch by id. The object key is
  `<org uuid>/att_<32 hex>`, with the uploader in R2 custom metadata. No
  database row, no audit event, no log line.
- The 25 MB cap is enforced from `Content-Length` twice: at the edge (413
  `attachment_too_large` before the session is resolved or anything is
  forwarded) and in the worker (before authorization or storage). No length:
  411. A body that does not match its length: 400. The edge streams the body
  at its declared length (`FixedLengthStream`) and never reads it; uploads
  skip the idempotency store and have their own rate-limit family,
  `attachments`.
- Browser: `lib/up/attachments.ts` seals each file under a fresh AES-256-GCM
  key (12-byte IV, format name as AAD, padded to 4 KiB) and uploads only the
  ciphertext. The reference — id, key, SHA-256 of the ciphertext, MIME, name,
  size, image dimensions or voice duration — rides in the ordinary
  Signal-encrypted text payload as `attachment`, with the caption (or a label
  such as "📷 Photo", so a client older than UP5 still shows something) as
  `body`. The receiver checks the digest before decrypting. Retry, receipts,
  replies and disappearing messages work unchanged because it is a text
  message.
- Composer: a paperclip (photo or file; the text typed so far becomes the
  caption) and a microphone (MediaRecorder; Opus in WebM or Ogg, or MP4 on
  Safari) that turns into send while recording. Bubbles show images (tap for
  full screen), an audio player, or a file row with a download link.

**Storage, and the fallback.** R2, one bucket per environment
(`up-attachments-stage`, `up-attachments-prod`), bound as `ATTACHMENTS`.
`tooling/deploy/r2-attachments.mjs` runs as messaging-worker's pre-deploy
with the run's brokered Cloudflare credentials: it creates a missing bucket,
and if R2 is not available to that token it removes the binding line from the
rendered config instead, so messaging still deploys and the attachment routes
answer 503 `attachments_unavailable`. The next deploy that finds R2 available
binds it. Read the pre-deploy step's log to see which happened.

**Done when**

| Line | State |
|---|---|
| an image sent on prod opens for the recipient, and the stored object does not decode as an image | True in tests (`tests/web-console-next/src/up/attachments.test.ts`: Asha → Ben, byte-identical after decrypting, ciphertext does not start with the PNG magic). Live: storage verified on stage on 2026-12-15 (below); on stage, a photo from `up-test-a` opened for `up-test-b` on 2026-12-15 (below); prod not yet checked |
| an upload over 25 MB is refused before it is stored | True: edge and worker tests (`messaging-facade-up5.test.ts`, `attachments.test.ts`) |
| a 30-second voice note records, sends and plays back on the other side | Send and receive of a 30 s note is tested; recording and playback need a browser with a microphone on stage |
| storage is R2 with a scoped token, or a documented fallback | R2 through the workspace's Cloudflare connection, with the fallback above |

**Known gaps**

- (Closed by UP-20, below.) Attachments are never deleted: not when the message is deleted or
  disappears, and not on a schedule. An R2 lifecycle rule or a sweep is
  hardening work.
- (Closed by UP-20, below.) No thumbnails: a photo downloads in full before it shows, and each device
  downloads it once per page load (object URLs are not persisted).
- Images are sent as picked; nothing is re-encoded or resized.

### UP-15 on stage and prod (2026-12-11, after #21 merged as `1b1b302`)

- The merge's CI run deployed `up-messaging-worker-stage` and
  `up-messaging-worker-prod`; every job passed.
- **R2 was not bound in either environment.** The pre-deploy logged, for
  both `up-attachments-stage` and `up-attachments-prod`, "A request to the
  Cloudflare API (/accounts/***/r2/buckets) failed", then dropped the binding
  as designed. That log printed only the first error line, so the Cloudflare
  code was not recorded; the pre-deploy now prints wrangler's whole reason
  with its `[code: …]` lines.
- Stage, signed in as `up-test-a@example.com` in `up-test-group`:
  - `POST …/attachments` with a 4 KiB body: **503 `attachments_unavailable`**
    (the fallback, as intended).
  - `POST …/attachments` with 25 MiB + 4125 bytes: **413
    `attachment_too_large`**, refused at the edge.
  - Signed out, both routes answer 401, not 404: the routes are deployed.
- Not yet verified, because no upload can succeed: a photo opening for the
  recipient, and a voice note recorded and played back.

**What unblocks it (the workspace owner).** In the Cloudflare dashboard, open
R2 once and accept the plan if it was never enabled (API code 10042), and
give the workspace's Cloudflare API token "Workers R2 Storage: Edit" (a
missing permission shows as 10000). The next messaging-worker deploy then
creates both buckets and binds them; no code change is needed. Then re-run
the two checks above with `up-test-a` and `up-test-b`.

## UP5 — attachment clean-up and photo previews (UP-20)

**What shipped**

- `DELETE /v1/organizations/{org}/attachments/{id}`: the uploader only (the
  object's `uploader` metadata). Anyone else, a repeat and an unknown id all
  get the same 404, so the route says nothing about what exists; the client
  treats 404 as done. The edge allows the method; the route tables in both
  test suites list it.
- When a member's own disappearing message with an attachment expires,
  their device deletes the attachment (`Messenger.pruneExpired`). Recipients
  never try. A failed delete is retried on each later sweep while the page
  is open.
- Account deletion (`DELETE /v1/me/messaging-data`) deletes every
  attachment the account uploaded, in every workspace it had a device in:
  every page of the workspace's objects is listed first, then the uploader's
  are deleted, a thousand at a time. The count is reported as `attachments`.
  Where the listing comes back without metadata, each object is looked up.
  A failure stops the deletion before the rows go, so a retry repeats it.
- Photo previews: the sender's browser makes a WebP (or JPEG) of at most
  16 KiB, 320 px on its longer side at best, and it travels in the
  encrypted message as `attachment.thumbnail`. The chat shows it at once and
  downloads the photo itself only when the bubble comes within 400 px of the
  screen, so opening a long chat no longer fetches every picture in it. A
  preview that is not a JPEG or WebP of at most 16 KiB is dropped and the
  message kept; messages from older clients have none and work as before.
- `specs/epics/up-launch/retention.md` says what deletes an attachment.

**Checks**

| Done when | Evidence |
|---|---|
| uploader-only delete; others and repeats 404 | `tests/messaging-worker/src/attachments.test.ts` (4 tests) |
| a sender's expired disappearing attachment is deleted from the server | `tests/web-console-next/src/up/attachments.test.ts` (with a failed first try retried; the recipient never asks) |
| account deletion deletes the account's uploads and reports them | `tests/messaging-worker/src/account-deletion.test.ts` (paged listing, with and without metadata in the listing; Bob's stay) |
| a ≤ 16 KiB encrypted preview, shown at once, file fetched when on screen | `tests/web-console-next/e2e/attachments.spec.ts`: downloads held, the bubble shows a `data:` preview, the one download starts, then the full photo replaces it at 1200 × 800; Chromium, WebKit, phone Safari |
| a bad preview is dropped, not the message; old messages still show | `tests/web-console-next/src/up/attachments.test.ts` |
| live | Storage verified on stage on 2026-12-15, after the R2 token (UP-15 follow-up, #42): upload, download and uploader delete all answer as designed |

**Departures and gaps**

- Deleting on expiry is best-effort. The queue lives in the page: if the
  device is offline at expiry and the tab is closed before it reconnects,
  the file stays until the account is deleted. Making it durable means a
  non-message entry in the outbox; not done.
- Nothing deletes an attachment whose message was deleted "for me" (the
  other members still have it), and there is no age limit: photos are not
  kept on the device, so chat history needs the server's copy.
- A photo's file is still downloaded once per page load: decrypted files
  are not kept on the device.

### UP5 — the R2 token (UP-15 follow-up)

The deploy token is brokered from Orunbase's `workers-deploy` template,
which carries no R2 permission: every deploy failed to see the buckets
(`Authentication error [code: 10000]`) and fell back to running without
storage. A second workspace-shared secret, `CLOUDFLARE_R2_TOKEN`, is now
brokered from the `r2-data` template, limited to `up-attachments-stage` and
`up-attachments-prod` (created 2026-12-15 with
`orun integrations cloudflare secret create`). messaging-worker's pre-deploy
checks its bucket with it (`wrangler r2 bucket info`) and keeps the binding;
the Worker itself still deploys with the deploy token, as opensplit's
receipts bucket does. Without the R2 token, or if it cannot reach the
bucket, the fallback is unchanged.

**Live, 2026-12-15.** The merge of #42 deployed messaging-worker to stage
and prod; its pre-deploy logged "up-attachments-stage exists (checked with
the R2 token)" and the same for prod, so both environments now run with the
`ATTACHMENTS` binding. On stage, signed in as `up-test-a@example.com` in
`up-test-group`, with the requests the app makes:

- `POST …/attachments` with 200,000 random bytes: **201**, size 200000.
- `GET …/attachments/{id}`: **200**, byte-for-byte identical.
- `DELETE …/attachments/{id}` as the uploader: **200**; a `GET` afterwards: **404**.

**A photo to a second person, stage, 2026-12-15.** `up-test-b` started over
on a fresh headless Chromium (with the owner's approval: its only earlier
device was a browser that no longer exists), and `up-test-a`, in the browser
pane, sent it a 1200 × 800 PNG of 1,006,607 bytes through the attach
button. A's own bubble showed it at once. On B: the chat list read
"📷 Photo"; the bubble showed the preview first (`data-loaded="preview"`),
then the full photo from a `blob:` URL at 1200 × 800 after downloading and
decrypting; no page errors. The test file was then deleted by its uploader
(200, then 404 on a read).

Not yet checked live: a voice note recorded in a real browser, and any
upload on prod. `up-test-b`'s only device is now that closed headless
browser, so the next check with it starts over again.


## UP-21: a phone-first design

**What shipped**

- Colours (`globals.css`): petrol (`184 84% 25%`, 6.2:1 with white) replaces
  indigo for Up and for the console's primary; amber (`--up-mesh`) is used
  only where the mesh carries messages; the thread is a cool mist with no
  pattern. Dark mode has matching values.
- Type: the platform's own system font (San Francisco on Apple, Roboto on
  Android) instead of Inter, which was never loaded. On phones, chat text,
  list names, inputs and the composer are 16 px, so iOS no longer zooms into a
  field when it is tapped.
- Chat list: a large title, and under it `LinkStateLine`
  (`components/up/link-state.tsx`), always shown: Online, Nearby mesh with
  the number of people in reach, Offline (messages wait), or Connecting.
- Settings menu: three groups (you; your chats; the app) with a large title.
- Bubbles: 18 px radius with a 6 px corner on the first of a run, in place of
  the drawn tail; the encryption note is a quiet pill.
- Welcome: says sign-in is by mobile number; the picture links the people to
  each other and to Up, as the mesh does.

**Departures from design.md**

- design.md §3 (UP7) chose indigo, the diamond lattice background and
  WhatsApp-style bubble tails. UP-21 replaces all three, on purpose: Up
  should not look like another messenger, and the one thing only Up does —
  carrying messages without internet — now has its own colour and a place on
  screen.
- The tab bar keeps two tabs (Chats, Status); Settings stays behind the
  avatar, as UP7 decided.

## UP-22: 44 px touch targets on phones

A review of UP-21 against mobile design guidance found the icon buttons on
phones at 32–40 px, under the 44 px minimum. On phones they are now 44 px:
the chat list's avatar, New chat and menu buttons; every back arrow; the
composer's emoji, attach, voice and send buttons and its text field; the bot
chat's header and send buttons; the Status viewer's controls. From 641 px
they keep their earlier sizes. `e2e/tap-targets.spec.ts` measures them at
390 px in every engine.

## UP-23: native tab bars and a Settings tab

The phone's tab bar is now drawn as each platform draws its own. On iPhone
and iPad (the native app on iOS, or a browser whose user agent is Apple's) it
is a floating translucent capsule above the bottom edge, the icon over its
label and a soft pill behind the current tab. On Android, and every other
browser, it is Material's flat navigation bar across the bottom with a pill
behind the current icon. `navStyle` in `src/lib/up/platform.ts` decides.

Settings is the third tab (UP-21 kept it behind the avatar; the avatar still
opens it). The settings menu shows the tab bar and, on a phone, no back
arrow; wide screens keep the rail and the arrow. Unread counts use the
platform's red badge. Screenshots: `design/up23-native-nav/`.

## UP-24: settings drawn as each platform draws its own

The settings menu loses UP-21's grouped cards. On Apple's devices it has a
34 px large title, then plain rows on the pane, each with its icon on a small
coloured tile and a hairline between rows, under small-capital headings. On
Android it is Material's list: a 24 px icon, the section's name and its hint
on two lines, under headings in the accent colour, with no dividers. The
groups are headed Account, Chats and people, and App. The profile row at the
top opens Profile. Screenshots: `design/up24-native-settings/`.
