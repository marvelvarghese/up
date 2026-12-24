# Up — threat model

Up is an end-to-end encrypted messenger for closed groups. libsignal runs in
the browser as WebAssembly; the Cloudflare Workers behind `api-edge` are a key
directory, a mailbox and a blob store that never hold plaintext or a private
key. This document says what is worth protecting, from whom, and what stops
each attack, and names what does not. Each mitigation points at the code or
the test that holds it.

Scope: the stage and prod deployments of `marvelvarghese/up` as of HD-3.
Out of scope: the security of the user's device and browser, of Cloudflare
and GitHub themselves, and of libsignal's cryptography (we rely on it as
published).

## 1. Assets

| # | Asset | Where it lives | Who may see it |
|---|---|---|---|
| A1 | Message content (text, captions, reactions, receipts, typing, group names and photos) | Only in member browsers (IndexedDB, encrypted at rest by the crypto worker) | The conversation's members |
| A2 | Attachments (images, files, voice notes) | Ciphertext in R2; the key inside A1 | The conversation's members |
| A3 | Status items | Ciphertext in D1 for 24 h; the key inside A1 | The workspace's members |
| A4 | Identity and session private keys | Only in the crypto worker's encrypted IndexedDB vault | That device |
| A5 | Public keys and prekeys | D1 (`messaging_devices`, `messaging_prekeys`) | Members of the workspace |
| A6 | Envelopes in transit and at rest | Mailbox Durable Object per device, ≤ 30 days | The recipient device |
| A7 | Metadata: who is in which workspace and conversation, who sent to whom and when, sizes | D1, Mailbox, logs | The server (by design), not other members beyond their own conversations |
| A8 | Accounts and sessions (email, sign-in codes, bearer tokens) | identity-worker's D1 tables; token in the browser's localStorage | The account holder |
| A9 | Profile photos and "about" | D1 (plaintext, by design: profile data is not end-to-end encrypted) | Members who share a workspace with the owner |
| A10 | The code the browser runs | The console Worker's assets | Everyone; its integrity matters to every member |
| A11 | Deploy credentials (Cloudflare token, VAPID private key) | Orunbase secrets, brokered per CI run | CI only |

## 2. Actors

| # | Actor | Capabilities assumed |
|---|---|---|
| T1 | Outsider on the internet | Reaches `api-edge` and the console; no account |
| T2 | Signed-in non-member | Has an account, is not in the target workspace |
| T3 | Malicious member | An active member of the workspace, with their own devices and keys |
| T4 | Former member | Was a member; removed or left |
| T5 | Network attacker | Reads and alters traffic between browser and Cloudflare (TLS assumed intact; see R5) |
| T6 | Curious or compromised server operator | Reads D1, R2, Mailbox storage and logs; can deploy code |
| T7 | Thief of a device or of a bearer token | Has one device's storage, or a copied session token |
| T8 | Supply-chain attacker | Gets a changed dependency or build output deployed |

## 3. Threats and mitigations

### Confidentiality of content (A1–A4, A6)

| Threat | Actor | Mitigation | Held by |
|---|---|---|---|
| Read messages from the server's storage | T6 | Content is encrypted in the browser with the Signal Protocol before it leaves; the server stores opaque `ciphertext` bytes and a libsignal type byte | `tests/messaging-worker/src/no-plaintext.test.ts`; `packages/crypto` |
| Read attachments from R2 | T6 | AES-256-GCM per file, key only inside the Signal message; object padded to 4 KiB; digest checked before decrypting | `tests/web-console-next/src/up/attachments.test.ts` (stored bytes do not start as the image) |
| Read Status items | T6 | Same: per-item key sent as an envelope; server holds ciphertext for 24 h and deletes it | `tests/messaging-worker/src/status.test.ts` |
| Read old messages after a key leak | T6, T7 | Double Ratchet forward secrecy; one-time prekeys are consumed and their rows dropped after 7 days | libsignal; `MESSAGING_LIMITS.consumedPreKeyRetentionDays` |
| Swap a member's identity key to intercept (MITM by the directory) | T6 | Safety numbers shown in contact info; a changed identity raises a notice in the chat and blocks sending to a verified contact until re-verified | `tests/web-console-next/e2e/chat.spec.ts` ("a changed identity…") |
| Serve modified JavaScript that exfiltrates keys | T6, T8 | Strict CSP (no inline or eval script); published per-file hashes and "Check this build" in About; AGPL source at the running commit | HD-1: `e2e/csp.spec.ts`, `src/up/hardening-csp.test.ts` |
| Inject script into the page (XSS) | T1, T3 | React escapes all text; message text is rendered as text only; CSP blocks inline and foreign script; attachments are shown from `blob:` URLs, never as HTML | HD-1 CSP; `wire.ts` validation |
| Read another tab's or site's data via framing | T1 | `frame-ancestors 'none'`, `X-Frame-Options: DENY`, COOP same-origin | HD-1 |

### Access control (A5–A9)

| Threat | Actor | Mitigation | Held by |
|---|---|---|---|
| Call a Worker other than the edge directly | T1 | Only `api-edge` and the console are public; every other Worker has `workers_dev: false` and is reached by service binding | `tests/api-edge/src/fleet-exposure.test.ts` |
| Forge the actor headers | T1, T3 | The edge drops any `x-actor-*` the browser sent and sets them from the resolved session | `messaging-facade.ts`; `tests/api-edge/src/messaging-facade-up3.test.ts` |
| Use a route without signing in | T1 | Every route resolves the session at the edge (401) and the messaging worker refuses a request without an actor (401). The one exception is the device socket upgrade: a browser cannot put a session on a WebSocket, so it carries a single-use 30 s ticket that the worker checks (401 without one); the edge forwards it with no identity headers and no query string. Public by design: `/health`, sign-in start and complete, OAuth start and callback, the integrations install callback and the billing webhook, each authenticated by its own signed state | **HD-3: `tests/messaging-worker/src/route-authorization.test.ts` (every worker route, unauthenticated and non-member), `tests/api-edge/src/hardening-limits.test.ts` (every messaging route and every other route family at the edge); both fail when a route is added without a row** |
| Reach another workspace's keys, conversations, Status or attachments | T2, T4 | Every route checks active membership of the workspace in the path; a non-member gets the same 404 as a missing workspace; object keys are scoped by workspace | Same HD-3 tests; `attachments.test.ts` (no cross-workspace fetch) |
| Read a conversation one is not in | T3 | Conversation routes check membership of the conversation; sends to a conversation require membership and the device list rule | `tests/messaging-worker/src/conversations.test.ts`, `send.test.ts` |
| Keep receiving after removal | T4 | Every messaging route refuses a non-member. When someone is removed from a workspace or leaves it, membership-worker tells messaging-worker (and a scheduled sweep does the same for anyone that call missed): their devices there are revoked and go on the signed mesh revocation list, their keys, push registrations and mesh credentials are dropped, their mailboxes are emptied and open sockets closed, and they have left every conversation of the workspace (a group they were the last admin of gets its longest-standing member as admin). The mesh bridge hands nothing to the device of someone who is no longer a member. Group sender keys are rotated on removal | **HD-8:** `tests/messaging-worker/src/member-removed.test.ts`, `mesh-bridge.test.ts` ("HD-8: …"), `tests/membership-worker/src/messaging-end.test.ts`; `tests/web-console-next/src/up/groups.test.ts` |
| Use a stolen session token | T7 | Tokens are bearer and revocable by signing out; a device can be revoked from another device ("Linked devices"), which drops its mailbox and prekeys | `device-links.test.ts`; `devices.test.ts` |
| Replay a WebSocket ticket | T5, T7 | Tickets are single-use, live 30 s, and never pass through the idempotency store | `messaging-facade-up3.test.ts` ("socket tickets") |

### Abuse and availability

| Threat | Actor | Mitigation | Held by |
|---|---|---|---|
| Drain a member's one-time prekeys | T2, T3 | Bundle fetches need membership, have their own family (120/min per caller, 1200/min per workspace) and a durable per-account cap (120/min); libsignal falls back to the signed and last-resort keys when one-time keys run out | §4 below; `tests/api-edge/src/hardening-limits.test.ts` |
| Spam sends | T3 | 300/min per session, 6000/min per workspace, 600/min per account across sessions; ≤ 1000 envelopes and 4 MiB per send; ≤ 10 000 pending and 32 MiB per mailbox, of which one sender may hold a quarter (past a share that sender's own oldest go first); a reconnecting device is sent its backlog 500 at a time, the next as it acknowledges; envelopes the mesh carried count against the budget of the member who signed them (600/min per sending device, whoever hands them over) and are dated by the signed time | §4; `hardening-limits.test.ts`, `send.test.ts`; **HD-9:** `mailbox.test.ts` ("HD-9: the mailbox's shares"), `mesh-bridge.test.ts` ("HD-9: …") |
| Fill the key store | T3 | A device keeps at most 500 unused one-time keys of each kind; an upload past that stores keys up to it and no further, in the one statement that inserts them | **HD-9:** `devices.test.ts` ("HD-9: …") |
| Make the server call an address of someone's choosing | T3 | A Web Push subscription is accepted only for the push services' own hosts (FCM, Mozilla, Windows, Apple) over HTTPS on the default port; one stored earlier for any other host is never called and is dropped. A bot's webhook is called from the bot's own queue, one update at a time, each with 10 s to answer, and never inside the request that brought the update | **HD-9:** `push.test.ts`, `tests/bots-worker/src/bot-api.test.ts` ("HD-9: …") |
| Run up a bot owner's AI bill | T3 | Per-person limits on a bot (10/min and 200/day unless the owner set others) are counted from when the person wrote, kept apart from the chat, so clearing the chat does not reset them; if a bot's own limits cannot be read the defaults apply | **HD-9:** `tests/bots-worker/src/tools-access.test.ts` ("HD-9: …") |
| Fill storage with attachments | T3 | 25 MB per upload refused from `Content-Length` before storage, at the edge and the worker; 240/min per session | §4; `attachments.test.ts`, `messaging-facade-up5.test.ts` |
| Fill storage with Status | T3 | 30 live items per author, 700 KiB each, 24 h life | §4; `status.test.ts` |
| Register unlimited devices | T3 | 10 active per member per workspace; device numbers are never reused (127 ever) | `device-numbers.test.ts` |
| Guess sign-in codes | T1 | A code is good for its lifetime (email ten minutes, text five) and for five wrong tries, decided by one SQL statement on the challenge's row; sign-in routes are counted per client address (10/min; an IPv6 address by its /64) whatever `Authorization` header is sent, and per target (the email, the number, the challenge) wherever the requests come from | **HD-5:** `tests/identity-worker/src/login-codes.test.ts` (real SQLite), `tests/api-edge/src/hardening-preauth.test.ts`; §4 |
| Run up the SMS bill | T1 | Per number (3 in 10 min, 10 a day, one per 30 s) and per address (20 an hour), each enforced by the statement that creates the challenge; a daily budget across every number (`SMS_DAILY_BUDGET`, 1000 unless set) | **HD-5:** `login-codes.test.ts` |
| Be handed someone else's stored answer | T1, T2, T7 | The idempotency store keys an answer to a hash of the caller's bearer and of the body, hands it back only while that bearer resolves, never stores 401/403, and never stores an answer that carries a credential (sign-in, bot tokens, API keys, socket tickets, device links, mesh credentials, invitations) | **HD-5:** `tests/api-edge/src/idempotency-replay.test.ts` |
| Flood the Bot API | T1 | 1200/min per client address and 1200/min per bot, before the bots worker is called | **HD-5:** `hardening-preauth.test.ts` |
| Be sent somewhere else after signing in | T1 | In prod an OAuth sign-in returns only to the console's configured origins and the native apps' own (`https://localhost`, `capacitor://localhost`); a developer's localhost is accepted only outside prod | **HD-5:** `login-codes.test.ts` |
| Guess invitation or attachment ids | T1, T2 | 122+ bit random ids; `invitations` family 30/min; attachments need membership | §4 |
| A received message is lost on the device | — (a fault, not an actor) | An envelope is acknowledged only once it is stored. One that met a failure of the key store or the database (not of the message) is not recorded as unreadable: it stays with the server, the chat list says new messages cannot be saved right now, and it is stored on a later connection | **HD-10:** `tests/web-console-next/src/up/hardening-messages.test.ts` |
| A message goes out after the person deleted it, or never stops trying | — | "Delete for me" before a message was sent takes it out of the outbox, with an attachment still waiting to upload. The outbox goes on to other chats past an entry that has to wait, keeps order within a chat, and marks an entry failed after 7 days or 12 refusals that were not the network's | **HD-10:** `hardening-messages.test.ts`, `media-send.test.ts` |
| Decrypted files stay in memory, or app data leaves the phone in a backup | T7, N3 | Opened attachments are held to 120 and 192 MiB and their object URLs revoked on eviction, when the message is gone and on sign-out. The Android app is excluded from cloud backup and phone-to-phone transfer, all domains; the panic wipe deletes the database of attachments waiting to upload with the rest | **HD-10:** `hardening-messages.test.ts`, `apps/mobile/test/shell.test.mjs`, `e2e/messenger.spec.ts` (panic wipe) |

## 4. Limits and caps

Edge rate limits are token buckets (`apps/api-edge/src/rate-limit.ts`): a
per-caller bucket, a per-workspace bucket, and for two families a durable
per-account bucket. The caller is the session token on routes that need a
session, and the client address (an IPv4 address, or the /64 of an IPv6 one)
on routes that need none: sign-in, the OAuth redirects, the socket upgrade
and the Bot API. A bearer is only a claim until identity has resolved it, so
(HD-5) the auth routes that take one also count the client address (120/min),
and a bearer the edge has not yet seen resolve is counted per client address
(600/min) before identity is asked.
Worker caps are in `packages/contracts/src/messaging.ts`. The test
`tests/api-edge/src/hardening-limits.test.ts` asserts that this table and the
code agree, and that each limit actually refuses.

| What | Per caller / min | Per workspace / min | Per account / min | Other caps |
|---|---|---|---|---|
| Sends (`messaging_send`) | 300 | 6000 | 600 | 1000 envelopes and 4 MiB a request; 64 KiB an envelope; 10 000 pending and 32 MiB a mailbox, 2 500 and 8 MiB of it from one sender; backlog sent 500 at a time; 30-day retention |
| Prekey bundles (`prekey_bundles`) | 120 | 1200 | 120 | — |
| Status (`status`) | 240 | 2400 | — | 30 live items per author; 700 KiB an item; 24 h |
| Attachments (`attachments`) | 240 | 2400 | — | 25 MB an upload (refused before storage) |
| Other messaging (`messaging`) | 60 | 300 | — | 10 active devices per member; 200 keys an upload; 500 unused one-time keys of a kind per device |
| Sign-in (`auth`) | 10 | 60 | — | Per target, per 10 min: 5 codes to one email, 5 to one number, 10 tries at one challenge; a code stops at 5 wrong tries; texts: 3 per number per 10 min, 10 a day, 20 per address an hour, `SMS_DAILY_BUDGET` a day in all |
| Bot API (`bot_api`) | 1200 | 1200 | — | 1200/min per bot; 64 KiB a request |

## 5. Residual risks (accepted, or for later)

- **R1 — Metadata.** The server sees who talks to whom, when, and how much
  (A7). Sealed sender is not implemented.
- **R2 — Trust on first use.** Until members compare safety numbers, a
  malicious directory (T6) could hand out its own key for a new contact. The
  changed-identity notice covers later swaps, not the first.
- **R3 — The code is served by the operator.** HD-1's hashes let a member
  detect a changed build, but only if they check; a targeted, one-time
  change to one member's page is still possible for T6.
- **R4 — Profile data is not end-to-end encrypted** (A9): photos and "about"
  are visible to the server.
- **R5 — Bearer tokens in localStorage** are readable by any script that runs
  on the origin; the CSP is what keeps foreign script out.
- **R6 — Attachments and envelopes are not deleted with their message**:
  attachments have no expiry yet (UP-15 gap); envelopes expire after 30 days.
- **R7 — Abuse limits are per minute**: a patient attacker within the
  limits can still send 600 messages a minute per account; there is no
  reputation or reporting system.
- **R8 — Attachments currently run on the fallback** (no R2 bound): uploads
  answer 503 until the owner enables R2.

## 6. The offline mesh (up-mesh)

The native app can carry messages between members' phones with no internet:
over Bluetooth LE and local Wi-Fi, through other members' phones, held for up
to 12 hours for phones not in range, and handed to the server by any phone
that has signal (`specs/epics/up-mesh/design.md`).

**Assets added.** M1: the mesh link key (X25519) and sign key (Ed25519) on
each phone. M2: the offline pack (every member device's public keys, the
revocation list). M3: packets held for others in a phone's relay store.

**Actors added.** N1: a stranger nearby with a radio, not a member. N2: a
member's phone that relays or bridges (it is in the workspace, maybe not in
the conversation). N3: a lost or seized phone. N4: a former member, or a
revoked device.

| Threat | Mitigation | Where it is tested |
|---|---|---|
| N1 reads or injects traffic | Every hop is Noise XX; a link opens only for a credential the server signed for this workspace, in date, not revoked, whose link key the handshake proved; the workspace is in the prologue | `packages/mesh/test/mesh.test.ts` ("who may link") |
| N1 learns who talks to whom from the air | Packets padded to 256/512/1K/2K/4K inside link encryption; advertisements carry no name; recipient hints instead of device ids | `mesh.test.ts` (padding buckets), `tests/web-console-next/src/up/mesh-offline.test.ts` (nothing readable on the radio) |
| N2 reads content | Content is libsignal end to end; a relay sees ciphertext | `relay.test.ts` (B carries, reads nothing) |
| N2 learns who a packet is for | The recipient hint rotates daily and is not the device id | `limits.test.ts` (daily rotation) |
| N2 forges or alters what it bridges | Each envelope is signed by its sender's mesh sign key, checked by the server | `tests/messaging-worker/src/mesh-bridge.test.ts` |
| N2 floods a neighbour or fills its storage | Per-neighbour packet rate and store share; TTL clamp; age limits | `limits.test.ts` |
| N2 replays old packets | Dedupe (exact + Bloom) for the store's lifetime; packets older than 12 h dropped; Noise nonces refuse replays on a link | `codec.test.ts`, `limits.test.ts`, `mesh.test.ts` |
| N3 reads the phone | Everything at rest is sealed (IndexedDB, AES-GCM, non-extractable key); panic wipe deletes it all | `tests/web-console-next/src/up/panic-wipe.test.ts`, `e2e/messenger.spec.ts` (panic wipe) |
| N3 reads the iPhone's background relay (MS-13) | The relay holds the link key and credential, and packets for others, in memory only, never on disk; it holds no Signal key and opens no envelope; the panic wipe clears it | `apps/mobile/ios/UpMeshCore` tests, `tests/web-console-next/src/up/mesh-offline.test.ts` (MS-13) |
| A relay in Swift differs from packages/mesh and lets in what the page would refuse | The same rules ported (credentials, limits, TTL clamp, ages), and tested against packages/mesh itself: links both ways, relays, holds, acks, refuses a revoked phone | `packages/mesh/test/native-relay.test.ts`, `swift test` in `apps/mobile/ios/UpMeshCore` |
| N4 rejoins the mesh | No new credential after revocation; the signed revocation list in every newer pack, gossiped; credentials expire in 14 days | `mesh.test.ts` (revoked), `tests/messaging-worker/src/mesh.test.ts` |

### Limits (mesh)

| What | Limit | Test |
|---|---|---|
| Hops | TTL 7; more is clamped | `packages/mesh/test/limits.test.ts`, `relay.test.ts` |
| Packets from one neighbour | 600 a minute, then the link closes | `limits.test.ts` |
| Relay store | 12 hours, 8 MB, oldest first | `relay.test.ts` |
| One neighbour's share of the store | 2 MB, its own oldest first | `limits.test.ts` |
| Packet age | at most 10 min ahead of this phone's clock, at most 12 h old | `limits.test.ts` |
| Packet size | 4094 bytes, padded to the 5 buckets | `codec.test.ts` |
| Fragments | 255 a frame, 8 KB reassembled, 8 at once, 30 s | `codec.test.ts`, `mesh.test.ts` (MTU 20) |
| Handshake | 15 s | `mesh.test.ts` |
| Credential | 14 days; revocation list covers 15 | `tests/messaging-worker/src/mesh.test.ts` |
| Bridge request | 50 packets; a packet at most 13 h old | `tests/messaging-worker/src/mesh-bridge.test.ts` |

### Residual risks (mesh)

- **R9 — A relay sees the sender.** Inside the link encryption, a packet's
  body names its conversation and sending device, so a member's phone that
  relays it learns who sent something (not to whom, nor what).
- **R10 — The responder's credential is shown to whoever connects.** XX
  encrypts it, but to an unauthenticated initiator: a stranger nearby can
  learn "a member of workspace X, device Y is here" by connecting.
- **R11 — Revocation is only as fresh as the newest pack in range.** A
  revoked device keeps its credential until it expires (14 days) where no
  newer pack has been carried.
- **R12 — On iOS the background relay lives only as long as the app.** Since
  MS-13 a native relay stands in for the suspended page; if iOS ends the app
  (memory pressure, a swipe-up) it is not relaunched for Bluetooth, and the
  phone stops relaying until Up is opened. Two copies of the relay rules
  (TypeScript and Swift) must change together; the interop test catches a
  wire difference, not a rule that changed in one only.
- **R13 — A lost phone with an unlocked screen** can be read before anyone
  thinks to wipe it; the panic wipe helps only if it is used.


## 7. Calls (up-calls)

Two members can call each other (`specs/epics/up-calls/design.md`). A call's
set-up travels as encrypted envelopes like messages; its media goes directly
between the two devices where the network allows, and through Cloudflare
Realtime TURN where it does not. CL-1 ships the signalling and the relay's
credential route; CL-2 the media and the screens.

**Assets added.** C1: a call's media (sound, picture), which exists only on
the two devices. C2: the call's set-up (session descriptions, certificate
fingerprints, network candidates), inside envelopes. C3: the TURN key
(`TURN_KEY_ID`, `TURN_KEY_API_TOKEN`) on messaging-worker. C4: short-lived
relay credentials, handed to members' devices.

**Actors added.** K1: the relay (Cloudflare Realtime TURN), which carries a
relayed call's packets. The others are T3, T5 and T6 above.

| Threat | Actor | Mitigation | Held by |
|---|---|---|---|
| Listen to a call from the server or the relay | T6, K1 | Media is DTLS-SRTP between the two devices; the server and the relay carry ciphertext only | design §4, §5.5 |
| Sit in the middle: do one handshake with each side | T6, K1, T5 | Each side's certificate fingerprint travels inside the Signal session. A description is accepted only if it presents exactly that fingerprint; an answer must repeat the offer's; once connected, the certificate actually presented is compared again where the platform can show it; nothing is played before that | `tests/web-console-next/src/up/calls-signalling.test.ts` ("refuses to play anything…", "never rings for an offer…", "ends the call when an answer…") |
| Read the set-up (fingerprints, candidates, who is calling) from storage | T6 | Signals are ordinary encrypted envelopes; the server stores ciphertext for offer, answer and hang-up and nothing for the rest; no call table, no call log | `e2e/calls-signalling.spec.ts` (nothing readable in anything the server was sent); `tests/messaging-worker/src/no-plaintext.test.ts` |
| Move an answer to another call, or answer for another device | T3, T6 | `offerFingerprint` binds an answer to its offer; the caller holds the call to the device whose answer it took, the called device to the device that offered | `calls-signalling.test.ts` ("holds the call to the device that answered…") |
| End or disturb someone's call from a device not in it | T3 | A hang-up or candidate from any device but the pinned one changes nothing; a member's other device cannot end this device's call | same test |
| Make a phone ring without end | T3 | One call at a time (a second is answered busy); one person can ring a device 10 times in 10 minutes; ring time 60 s; the send limits of §4 | `calls-signalling.test.ts` ("lets one person ring a device only so often…") |
| Ring for a call that ended long ago (a replayed or late offer) | T6, T3 | An offer's age is measured against the server's clock; an old one never rings; envelope ids are processed once | `calls-signalling.test.ts` ("does not ring for a call that is over…", "tells old from new by the server's clock…") |
| Use Up's relay for other traffic, or without an account | T1, T2, T3 | Credentials only to an active member of the workspace, for two hours; the route is rate limited; the TURN key never leaves the worker and is in no answer or log | `tests/messaging-worker/src/calls.test.ts`; `route-authorization.test.ts` |
| Be handed someone else's relay credential by the edge | T1, T7 | The route's answer is `no-store` and never enters the idempotency store | `tests/api-edge/src/idempotency-replay.test.ts` |
| Put an arbitrary server in a client's connection | T6, T8 | The worker passes on only well-formed `stun:`, `turn:` and `turns:` entries from the relay's answer | `calls.test.ts` ("passes on only well-formed ICE servers") |

| Hear the other side before the check has passed | T6, K1 | Tracks that arrive are kept disabled in a stream attached to nothing; only `admit()`, called after the fingerprint checks, enables them and gives the stream to the page's audio element | `tests/web-console-next/src/up/calls-voice.test.ts` ("keeps the other side silent and unattached…"); `e2e/calls-voice.spec.ts` (nothing attached while ringing) |
| Link a member's calls to each other by their certificate | T3, K1 | A certificate is generated for each call and never reused | `calls-voice.test.ts` ("makes one connection with a certificate of its own…") |
| Open the microphone without the person meaning to | T3 | A called device opens nothing until the person answers; a caller's microphone opens on their own press of the call button; the browser's and the system's own permission stands in front of both | `calls-signalling.test.ts` ("rings, is answered, connects only after the fingerprints are checked…"); `e2e/calls-voice.spec.ts` (cancelled and declined calls attach nothing) |
| Read who called whom from a device's storage | T7 | A call's notice is a stored message like any other: sealed at rest with the message store, gone with a panic wipe or "Delete chat" | `tests/web-console-next/src/up/panic-wipe.test.ts` |

| Use the camera in a call without the person meaning to, or from a frame | T1, T8 | `Permissions-Policy: camera=(self)` (HD-10): this origin's pages only; nothing frames Up and Up frames nothing; in a call the camera is opened only by the calls' media layer, on the person's own press of a button; the native apps state the purpose in the system's prompt | **CL-3:** `tests/web-console-next/src/up/calls-video.test.ts` ("the camera is allowed to Up itself…"), `e2e/calls-video.spec.ts` |
| Make a member's device show a picture, or open its camera, from outside the call | T3 | Ringing opens no camera; the camera's on-and-off signal is taken only from the device the call is held to; a picture is attached only after the fingerprint check | `calls-video.test.ts` ("only the device in the call can say its camera is on", "Ringing opens no camera…") |
| Ring someone who blocked you, or learn that they did | T3 | A blocked person's offer is dropped before anything rings; no notice, and no signal goes back, so it looks like a call nobody answered | **CL-3:** `calls-signalling.test.ts` ("a blocked person's call never rings…") |

| Learn who is calling whom from a push service, or from a phone's lock screen before it is unlocked | T6, Apple, Google, a browser's push service | A call push says only that a call is ringing: no caller, no conversation, no call id. The system's call screen says "Up" until the page has decrypted the offer. iOS keeps Up's calls out of Recents (and so out of iCloud) | **CL-4:** `tests/messaging-worker/src/call-push.test.ts` ("rings an iPhone through PushKit…", "rings an Android phone…", "rings a browser…": each payload names nobody); `apps/mobile/test/shell.test.mjs` |
| Make a closed phone ring without end | T3 | The Mailbox allows one caller 10 call pushes to a device in 10 minutes; a push expires after 30 s; a muted chat's calls wake nothing, nor does a call from someone the person blocked (the offer is never handed over, SF-1); only a member of the direct conversation can send there at all | `call-push.test.ts` ("lets one person ring a closed device only so often…", "a call in a chat the person muted sends no push…", "a call from someone the person blocked…") |
| Ring someone with a send that is no call, or ring one's own devices | T3 | `call` is refused with `ephemeral` and `ownDevicesOnly`; it rings only devices of the other member; the device rings only for an offer it has decrypted and checked, so a marked send with no offer inside shows the system's screen for a few seconds at most and then takes it down | `call-push.test.ts` ("refuses a call hint…", "rings only the person called…"); `tests/web-console-next/src/up/calls-closed.test.ts` ("woken for a call that is no longer ringing…") |
| Answer or end a call from the native side without the page's rules | T7 | The plugins hold no key and decide nothing: they pass the person's press to the page, where the manager's checks (fingerprints, the device the call is held to) apply as on the web | `calls-closed.test.ts` ("answered on the system's call screen before the page was running…") |

### Limits (calls)

| What | Limit | Test |
|---|---|---|
| Calls at once per device | 1 | `calls-signalling.test.ts` (busy) |
| Ring, connect, media-lost times | 60 s, 30 s, 15 s | `calls-signalling.test.ts` |
| Rings from one person | 10 in 10 minutes | `calls-signalling.test.ts` |
| A description; candidates | 20 000 characters; 32 a signal, 1 024 characters each | `calls-signalling.test.ts` (wire) |
| Call pushes one caller can cause to a device | 10 in 10 minutes; each lives 30 s | `tests/messaging-worker/src/call-push.test.ts` |
| Relay credential | 2 hours | `tests/messaging-worker/src/calls.test.ts` |
| Relay credential requests | the `messaging` family of §4 (60 a minute per caller) | `tests/api-edge/src/hardening-limits.test.ts` |

### Residual risks (calls)

- **R14 — The server can tell that a call happened.** A call's envelopes are
  not marked, but their shape is recognisable: a credential request, a
  stored envelope of a few kilobytes, a burst of ephemeral ones both ways, a
  stored reply, and a last stored envelope. From the timing an operator
  learns that two members set up a call, when, and about how long it lasted.
  Part of R1.
- **R15 — A relayed call shows the relay both IP addresses**, its times and
  its size; a direct call shows each member the other's public IP address.
  "Always relay calls" in Settings hides the address from the other member
  (and shows both to the relay); it is off by default.
- **R16 — Where a platform cannot show the certificate the other side
  presented**, the check that the media goes to the device in the Signal
  session rests on the browser's own DTLS check against the description. The
  call records which check it had.
- **R17 — The same trust on first use as messages (R2).** The fingerprint
  check binds a call to the Signal session with a device; a directory that
  handed out its own key for a contact nobody verified would be on the call
  as it would be in the chat.
- **R19 — The server is told which send starts a call (CL-4).** To ring a
  closed app the offer's send is marked `call: true`. R14 already let an
  operator infer a call from its shape; this states it outright, for the
  offer only. The push service (Apple, Google, the browser's) learns that a
  call rang that device at that time, not from whom. A member who wants
  neither can refuse notifications: calls then ring only an open app.
- **R18 — Without a TURN key, calls connect only on a direct path**, and
  without push keys (stage and prod today) a call rings only devices that
  have Up open. Neither is a
  security gap; both are stated to the member.
