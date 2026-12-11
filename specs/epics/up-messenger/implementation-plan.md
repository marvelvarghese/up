# up-messenger — implementation plan

Milestones land in order. Each is one or more tasks, each task one pull
request. A milestone is marked ✅ here when its "done when" list is true, and
recorded in `IMPLEMENTATION-STATUS.md`.

## UP0 — the spec

This doc set, merged to `main`. The epic and its milestones are minted in Orunbase (EP-2); the repository holds the design of record.

**Done when**
- the five documents are on `main`
- `task_get up-messenger` shows the epic (EP-2) with seven milestones

## UP1 — the crypto core

`packages/crypto`: a Rust crate that depends on `libsignal-protocol` at a
pinned tag, built for `wasm32-unknown-unknown` with `wasm-bindgen`, plus the
TypeScript wrapper that runs it in a Web Worker and the IndexedDB stores. A
`/lab/crypto` page in the web app drives it. No server code.

This milestone is the spike. It is time-boxed to two working days; if the
build does not produce a working module in that time, stop and take the
fallback recorded in UP-A before UP2 starts.

**Done when**
- CI builds the module from the pinned tag on a clean runner, with the Rust toolchain version pinned
- a headless-browser test runs X3DH with a Kyber prekey, then a 20-message double-ratchet exchange, both directions
- `/lab/crypto` on stage shows the same exchange between two identities, with keys surviving a reload
- the gzipped module is under 1.5 MB, and the number is recorded in the status file
- the repository carries libsignal's AGPL notice and the app has an About panel linking to the source

## UP2 — devices and keys ✅

Built by UP-3 (server) and UP-4 (client). Every line below that can be true
before a deploy is true; the first two need a live environment and are to be
checked on stage after the merge (IMPLEMENTATION-STATUS.md has the table).

`apps/messaging-worker` behind the edge API; the D1 migration for `device`
and `prekey`; registration, listing, revocation, prekey replenishment and
bundle fetch; the first-run flow in the web app that registers a device after
sign-in.

**Done when**
- the migration is applied on stage and prod
- signing in from a fresh browser profile on stage creates one `device` row and 100 one-time prekeys
- a concurrency test fetches bundles 50 times in parallel and no one-time key is returned twice
- a bundle fetch for a member of another workspace answers 404
- the client tops its one-time keys back up when fewer than 20 remain

## UP3 — one-to-one messages ✅

Built by UP-5 (server) and UP-7 (client). Every line below that can be true
before a deploy is true; the first two speak of prod and need a live
environment, to be checked after the merge (IMPLEMENTATION-STATUS.md has the
table).

The Mailbox Durable Object, the send route with the device-list rule, the
WebSocket with hibernation, acks, the 30-day expiry alarm. The WhatsApp-style
shell from design §3: two panes on wide screens and one on phones, the chat
list with previews, times and unread counts, bubbles with tails, date chips,
the encryption notice, sent and delivered ticks, and the safety-number screen.
Delivery receipts are encrypted messages. The lab page is removed.

**Done when**
- two members in two browsers exchange messages on prod, each arriving in under a second
- a message sent while the recipient's tab is closed arrives when they reopen it, once
- a test reads every D1 table and the Mailbox storage after a conversation and finds no plaintext
- sending with a stale device list answers `409 device_list_mismatch`, and the client retries correctly
- the two members' safety numbers match, and re-registering one of them raises the changed-identity banner
- a sent message shows one tick when the server accepts it and two when the recipient's device has it
- the chat list orders by latest message and shows the right unread count after a reload
- at 390 px wide the list and the conversation are separate screens with a working back arrow

## UP4 — groups and a second device ✅

Built by UP-13 (groups with sender keys) and UP-14 (device linking).

Group conversations with libsignal's sender keys, distributed over the
pairwise sessions from UP3; add and remove members, with a sender-key rotation
on removal; sender names and avatars in group bubbles, and the group info
pane. The linked-devices screen under settings. Device linking: a new browser shows a code, an existing device
approves and hands over the identity key wrapped to the new device.

**Done when**
- a group of three exchanges messages on prod, and each message is one ciphertext per recipient device at most
- a removed member's browser cannot decrypt messages sent after the removal
- a linked second browser receives messages sent after linking, including the member's own sent messages
- revoking a device closes its socket and later sends no longer include it

## UP5 — attachments and push

Attachments encrypted in the browser with a per-file key, uploaded to R2
through an upload URL, the key and digest carried inside the message. Web Push
with VAPID: a wake-up that carries no sender and no content. The web app
becomes an installable PWA.

**Done when**
- an image sent on prod opens for the recipient, and the R2 object fails to decode as an image
- an upload over the size limit (25 MB) is refused before it reaches R2
- a member with the tab closed receives a notification whose payload contains no message data
- the app installs on Android Chrome and iOS Safari home screens and opens to the conversation list

## UP6 — the chat feels finished

Everything a WhatsApp user reaches for in the first week that UP3–UP5 left
out, all of it client work over the existing envelope: read receipts (with a
setting to turn them off, which also hides other people's), typing indicators
sent as ephemeral envelopes the mailbox never stores, reply with a quoted
bubble, emoji reactions, voice notes recorded in the browser and sent as
attachments, local search over decrypted history, pin and mute.

**Done when**
- a reply shows the quoted message above the new one, and tapping the quote scrolls to the original
- a reaction appears under the bubble on both sides within a second
- two ticks turn to the accent colour when the recipient opens the conversation, and stay grey with receipts off
- a typing indicator shows in the header and leaves no row in the Mailbox storage
- a 30-second voice note records, sends and plays back on the other side
- searching a word from a week-old message finds it with the network tab showing no request

## UP7 — profiles and Status ✅

Added by the owner after UP3: WhatsApp's profile photo, about line and
Status, and its phone tab bar. The welcome screen (UP-8), the server half
(UP-9) and the client (UP-10). Photos and about lines are seen by the
workspace's server, by decision (risk UP-N); Status is end-to-end encrypted,
its keys travel over the pairwise message path, and the server keeps no view.

**Done when**
- a member crops and uploads a profile photo and sets an about line, and both show for others in the list, chat header and contact info
- a member posts a text or image Status and every other member sees it in the Status tab with a ring around the avatar
- a viewed Status shows the viewer to its author, and Status disappears after 24 hours
- on phones a bottom tab bar switches between Chats and Status

## Sequencing note

UP1 goes first because it is the only milestone that can invalidate the plan,
and it needs no infrastructure. UP2 and UP3 are strictly ordered: sessions
cannot start without bundles. UP4's two halves, groups and device linking, are
independent tasks and can land in either order, but both need UP3's fan-out.
UP5 is gated on an R2-scoped Cloudflare token (UP-G); its push half is not,
and can land first if the token is late. UP6's tasks are independent of each
other; voice notes need UP5's attachments, the rest need only UP3.
