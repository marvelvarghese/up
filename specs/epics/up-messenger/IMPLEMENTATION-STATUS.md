# up-messenger (UP) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| UP0 — the spec | | |
| UP1 — the crypto core | In review (UP-2). Built, tested in CI and in a browser; not yet on stage | #4 |
| UP2 — devices and keys | Built: the server half (UP-3) and the client half (UP-4: the messenger shell and first run). Two "done when" lines can only be checked on stage, after the merge deploys | UP-3 #5, UP-4 |
| UP3 — one-to-one messages | | |
| UP4 — groups and a second device | | |
| UP5 — attachments and push | | |
| UP6 — the chat feels finished | | |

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
  that is asking.** The server does not know which device a session belongs
  to. Harmless with one device; UP4 should let the caller name its own device
  so it is skipped.
- **The free plan caps a workspace at five members** (active plus pending
  invitations: `limit.members`), and an account at one workspace
  (`limit.organizations`). Both are the baseline's billing rules, untouched
  here; a closed group larger than five needs a plan decision.
- **Invitation email does not deliver on prod yet.** Creating an invitation
  works; the email is sent from the placeholder domain until a real one is
  verified (ai/context/operations.md, "Setting the domain later"). Stage
  answers with the invitation token in the response (`DEBUG_DELIVERY`).
- **Sixty bundle fetches a minute per caller** is tight for the first message
  to a large group (one fetch per recipient). UP4 should either batch the
  fetch or raise the cap with the group size in mind.
- **Consumed one-time keys keep their row** (`consumed_at`), so a key id can
  never be uploaded twice. Nothing prunes them yet.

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
  `response.device.deviceNumber` (1..127) at registration if the server sends
  one; today it does not, so every device is 1. `setLocalDeviceId` is refused
  once a session or sender key exists.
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
- **The free plan's five-member cap has no upgrade path in the UI now.** The
  billing pages are among the console pages nothing links to. An invitation
  over the cap shows the server's message.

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
- **The sign-in page keeps the baseline's "Bearer token" tab**, a developer's
  way in. It was left alone.
