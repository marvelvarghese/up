# up-calls (CL): implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from the README and `design.md`.

| Task | State | PR |
|---|---|---|
| CL-1: The calls spec and signalling | Built | this pull request |
| CL-2: Voice calls | Not started | |
| CL-3: Video calls | Not started | |
| CL-4: Calls that ring when Up is closed | Not started | |

## CL-1: the calls spec and signalling

### What shipped

- **`design.md`**: signalling and its state machine, verifying the other side
  before media plays, the relay and what it sees, ringing, what the server
  learns, limits and abuse, what an older client shows.
- **The wire kind `call`** (`lib/up/calls/wire.ts`): offer, answer, hang-up
  (stored) and ringing, candidates (ephemeral), inside the ciphertext.
  `wire.ts` calls `decodeCall`; an unknown signal type reads as an unknown
  kind.
- **The call manager** (`lib/up/calls/call-manager.ts`): one call at a time;
  ring, connect and media-lost timeouts; decline, cancel, busy, glare; several
  devices ringing and one answering; two answering at once; calls a device
  only watches (placed, answered or declined on another of the member's
  devices, or missed while away); the ring limit; one log entry per call per
  device for CL-2's notices.
- **The fingerprint checks** (`lib/up/calls/fingerprint.ts` and the manager):
  a description must present exactly the stated SHA-256 fingerprint; an
  answer must repeat its offer's; the certificate presented is compared once
  connected; `admit()` only after.
- **Sending** (`lib/up/calls/send.ts`): at once, not through the outbox; a
  stale device list is taken and retried.
- **The relay source** (`lib/up/calls/relay.ts`): ICE servers kept while at
  least half a credential's life is left, and the server's clock.
- **The media layer as a port** (`lib/up/calls/media.ts`). No implementation
  ships in CL-1.
- **messaging-worker** `POST /v1/organizations/{org}/calls/relay-credentials`
  (`handlers/calls.ts`): short-lived Cloudflare Realtime TURN credentials when
  `TURN_KEY_ID` and `TURN_KEY_API_TOKEN` are set, `relay: "not_configured"`
  with STUN only when they are not, `unavailable` when Cloudflare does not
  answer. Stores nothing, logs nothing. Routed at the edge (`messaging`
  family), never kept by the idempotency store; in the SDK as
  `messaging.createCallRelayCredentials`.
- **Shared files touched**, each only to call in: `wire.ts` (import, the
  union, one `if`), `messenger.ts` (`get calls()`, one field, two hand-offs
  on receive), `shell.tsx` (mounts `CallProvider`).
- **No migration, no table.** Migration numbers 400–409 are still unused.

### In a deployed build CL-1 does nothing a person can see

There is no call button and no media layer, so `lib/up/calls/runtime.ts`
starts no call manager and a `call` payload is acked and ignored, exactly as
on an older client. The route is live and answers `not_configured`.

### Departures from the design, and things to know

- **A test handle in the app, until CL-2.** The end-to-end test needs to
  place and answer a call and CL-1 has no screen. When a page sets
  `globalThis.__upTestCallMedia` before the app's scripts run (the test does,
  with the media layer that has no media), `runtime.ts` uses it as the media
  layer and exposes the manager as `globalThis.__upTestCalls`. Without that
  global neither exists. Setting it takes script already running in the page.
  CL-2 removes both names: its tests drive the real screens over real WebRTC
  with fake devices.
- **The fake media layer decides "connected" from signals alone** (a
  description and one candidate), so in the test of two devices answering at
  once the device that was not taken also "connects" before the caller's
  hang-up reaches it. Real media would not: the caller never answers its
  handshake. The rule under test (the caller tells that one device it was
  not taken, and the call goes on) is unaffected.
- **Privacy policy and retention page are unchanged.** The route stores
  nothing, so the lists that are held to each other have nothing to add. The
  policy must name the relay (Cloudflare sees both IP addresses of a relayed
  call) when calls reach people: CL-2.
- **No metric** for the credential route: `metrics.ts` has a closed list and
  a count of credential requests is a count of calls. Relay use is in
  Cloudflare's own analytics.
- **`Permissions-Policy` and the native permission entries are untouched**
  (microphone is already allowed on the web; the camera is CL-3, and HD-10
  is changing the same lines).

### Verified

- `tests/web-console-next/src/up/calls-signalling.test.ts` (42 tests): the
  wire format; the fingerprint rule; the relay source; a call rung, answered,
  verified, hung up; decline, cancel, ring-out, a caller that vanishes; a
  wrong certificate presented (nothing played); a description or answer that
  does not match (never rung, or ended); microphone refused; media lost and
  recovered; no path with a relay configured; busy; glare; several devices
  (one answers, one declines, two answer at once, a device not in the call
  cannot end it); a device that was away; a wrong device clock; a client
  with no call manager; the ring limit.
- `tests/web-console-next/e2e/calls-signalling.spec.ts`, Chromium, locally:
  two browser contexts with the real crypto module exchange a whole call's
  signalling; nothing the fake server was sent contains a fingerprint, a
  description, a candidate or the call id; a browser with no media layer acks
  and ignores a call.
- `tests/messaging-worker/src/calls.test.ts` (10 tests): with and without
  the key, half a key, a relay that refuses, answers nonsense or cannot be
  reached, unauthenticated and non-member callers, nothing written to the
  database, the key in no answer and no log line.
- The route's rows in `route-authorization.test.ts`, `hardening-limits.test.ts`
  and `idempotency-replay.test.ts`.

### Not verified

- **The relay itself.** There is no TURN key, so no credential has been
  minted against Cloudflare and no call has been relayed. The request's shape
  is taken from Cloudflare's documentation as of 2026-12-23
  (`realtime/turn/generate-credentials`), and the test plays Cloudflare's
  documented answer. The first real use is the runbook's step 3.
- **Any media.** No audio has been sent or heard; no `RTCPeerConnection` has
  been made. Step 4 of the design's verification (comparing the certificate
  actually presented) is tested against the fake layer only; which engines
  can show that certificate is CL-2's to find out and record.
- **Firefox, WebKit and the phone-sized projects** ran in CI, not locally.
- **Phones.** Nobody has run this on a real phone.
