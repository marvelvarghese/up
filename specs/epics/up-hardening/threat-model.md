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
| Keep receiving after removal | T4 | Removal is enforced server-side on every send and fetch; group sender keys are rotated on removal | `tests/web-console-next/src/up/groups.test.ts` |
| Use a stolen session token | T7 | Tokens are bearer and revocable by signing out; a device can be revoked from another device ("Linked devices"), which drops its mailbox and prekeys | `device-links.test.ts`; `devices.test.ts` |
| Replay a WebSocket ticket | T5, T7 | Tickets are single-use, live 30 s, and never pass through the idempotency store | `messaging-facade-up3.test.ts` ("socket tickets") |

### Abuse and availability

| Threat | Actor | Mitigation | Held by |
|---|---|---|---|
| Drain a member's one-time prekeys | T2, T3 | Bundle fetches need membership, have their own family (120/min per caller, 1200/min per workspace) and a durable per-account cap (120/min); libsignal falls back to the signed and last-resort keys when one-time keys run out | §4 below; `tests/api-edge/src/hardening-limits.test.ts` |
| Spam sends | T3 | 300/min per session, 6000/min per workspace, 600/min per account across sessions; ≤ 1000 envelopes and 4 MiB per send; ≤ 10 000 pending per mailbox | §4; `hardening-limits.test.ts`, `send.test.ts` |
| Fill storage with attachments | T3 | 25 MB per upload refused from `Content-Length` before storage, at the edge and the worker; 240/min per session | §4; `attachments.test.ts`, `messaging-facade-up5.test.ts` |
| Fill storage with Status | T3 | 30 live items per author, 700 KiB each, 24 h life | §4; `status.test.ts` |
| Register unlimited devices | T3 | 10 active per member per workspace; device numbers are never reused (127 ever) | `device-numbers.test.ts` |
| Guess sign-in codes | T1 | `auth` family: 10/min per caller, 60/min per workspace | §4 |
| Guess invitation or attachment ids | T1, T2 | 122+ bit random ids; `invitations` family 30/min; attachments need membership | §4 |

## 4. Limits and caps

Edge rate limits are token buckets (`apps/api-edge/src/rate-limit.ts`): a
per-caller bucket (the session token; the IP for the socket upgrade), a
per-workspace bucket, and for two families a durable per-account bucket.
Worker caps are in `packages/contracts/src/messaging.ts`. The test
`tests/api-edge/src/hardening-limits.test.ts` asserts that this table and the
code agree, and that each limit actually refuses.

| What | Per caller / min | Per workspace / min | Per account / min | Other caps |
|---|---|---|---|---|
| Sends (`messaging_send`) | 300 | 6000 | 600 | 1000 envelopes and 4 MiB a request; 64 KiB an envelope; 10 000 pending a mailbox; 30-day retention |
| Prekey bundles (`prekey_bundles`) | 120 | 1200 | 120 | — |
| Status (`status`) | 240 | 2400 | — | 30 live items per author; 700 KiB an item; 24 h |
| Attachments (`attachments`) | 240 | 2400 | — | 25 MB an upload (refused before storage) |
| Other messaging (`messaging`) | 60 | 300 | — | 10 active devices per member; 200 keys an upload |
| Sign-in (`auth`) | 10 | 60 | — | — |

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
