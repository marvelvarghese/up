# up-calls (CL): implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from the README and `design.md`.

| Task | State | PR |
|---|---|---|
| CL-1: The calls spec and signalling | Merged | #86 |
| CL-2: Voice calls | Merged | |
| CL-3: Video calls | Built | this pull request |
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

- **A test handle in the app, until CL-2 (removed there).** The end-to-end test needs to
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

## CL-2: voice calls

### What shipped

- **The media layer over the platform's WebRTC** (`lib/up/calls/webrtc.ts`):
  the microphone asked for first; a certificate generated for each call; one
  negotiation with an audio line and an empty video line; the other side's
  tracks kept disabled and attached to nothing until `admit()`; the
  certificate actually presented read from the DTLS transport or from the
  connection's statistics; mute; a relay credential renewed in place.
- **The screens** (`components/up/calls/`): a call button in a direct chat's
  header; the call screen over whatever is open (calling, ringing, incoming
  with Accept and Decline, connecting, connected with the running time, Mute,
  the sound output where the browser lets a page choose, Hang up; ended, with
  the reason); a ringtone and a ring-back tone made with the Web Audio API.
- **A notice in the thread** for every call (`lib/up/calls/notice.ts`): a
  stored message of kind `call` carrying data, worded when drawn in the
  thread and the chat list. A missed call counts as unread.
- **"Always relay calls"** in Settings → Notifications
  (`components/up/calls/call-settings.tsx`), kept on the device; it says so
  when this server has no relay.
- **Every sentence** in `lib/up/calls/strings.ts`, whole.
- **The call manager** gained mute, the relay credential's renewal, and the
  "always relay" choice. The CL-1 test handle (`__upTestCallMedia`,
  `__upTestCalls`) is gone: a page that can make calls starts the manager
  with the real media layer, and the browser tests drive the real screens.
- **The native apps** declare the microphone: `RECORD_AUDIO` and
  `MODIFY_AUDIO_SETTINGS` in `AndroidManifest.xml`,
  `NSMicrophoneUsageDescription` in `Info.plist` (also what voice notes
  need). HD-10 was to add these and had not landed; it builds on them.
- **The privacy policy** names calls under "Who else handles it" (the other
  member sees an IP address on a direct call; Cloudflare's relay sees both on
  a relayed one; no call record on the server). The retention page says that
  calls add no table.
- **Shared files touched**, each only to call in: `message-store.ts` (the
  kind `call`, the optional `call` field on a message and on the list's last
  message, one `case`), `messenger.ts` (`noteCall`, one line in `lastOf`),
  `conversation.tsx` (the header's `actions` slot, one notice row),
  `chat-list.tsx` (one preview call), `settings.tsx` (one panel),
  `thread-layout.ts` (a call is never part of a run of bubbles).
- **Playwright** gives Chromium and Firefox a fake microphone
  (`playwright.config.ts`); nothing else in the suite asks for one.
- **No migration, no table, no new route.**

### Departures from the contract and the design

- **Speaker.** The contract lists "speaker" among the call's controls. On
  the web a page cannot switch between an earpiece and a loudspeaker: where
  the browser lets a page choose an output (`setSinkId`, with more than one)
  the call screen lists the outputs, and elsewhere the system routes the
  sound and no control is shown. In the native apps a real speaker switch
  needs the audio session, which the platform's call integration owns: it
  comes with CL-4. Until then a call in the native app is heard wherever the
  web view puts it.
- **No ICE restart.** A call whose media drops has 15 seconds to recover on
  the path it has, then ends as failed (design §3.2).
- **A missed call from an older build's point of view.** A device running a
  build from before CL-2 acks and ignores calls: it shows no missed call.
- **The ringtone may be silent.** A browser can refuse sound on a page the
  person has not touched; an incoming call then shows without ringing.
  There is no notification for a call in a background tab until CL-4.

### Verified

- `tests/web-console-next/src/up/calls-voice.test.ts` (23 tests) and
  `calls-signalling.test.ts` (42): all pass.
- `tests/web-console-next/e2e/calls-voice.spec.ts`, Chromium, locally: two
  browser contexts, real crypto, real WebRTC, fake microphones. The call
  rings, connects with the certificate check reading the certificate
  presented on both sides, each side hears the other's microphone (measured
  on the page's audio element), mute sends silence and unmute restores it,
  the sound output is changed, hang-up ends both; cancel and decline; the
  notices in both threads, the chat list's preview and the unread count; the
  notices survive a reload; "Always relay calls" is kept and warns of no
  relay. Nothing the fake server was sent contains a fingerprint, a
  description or a candidate.
- The whole Playwright suite on Chromium (71 tests) and the unit suites of
  what this touches (messaging-worker 581, console 762, edge 784), on main
  as of CL-1's merge (the framework upgrade HD-7 included).
- From review of CL-1: the worker's request to Cloudflare for relay
  credentials now has a 4-second limit (`RELAY_REQUEST_TIMEOUT_MS`,
  `calls.test.ts`: "gives the relay's API a few seconds…").

### CL-1 on the live app

CL-1 merged as `74d58c1` on 2026-12-23 and is deployed on stage: checked the
same day at 13:20 UTC, `POST /v1/organizations/{org}/calls/relay-credentials`
on the stage edge answers 401 without a sign-in, where an unknown path beside
it answers 404. Nothing more can be seen without signing in, and CL-1 changes
nothing a person can see.

### Firefox and WebKit

- **Firefox** runs the whole voice-call test, connecting included. A
  headless Firefox has no sound output to drive an audio context, so there
  the test reads what was heard from the connection's own receiver
  statistics for the track on the page's audio element (`heardLevel` in
  `e2e/calls-helpers.ts`); Chromium measures the element's stream itself.
- **WebKit** (desktop and phone size) runs cancel, decline, the notices and
  Settings. Its connecting test is skipped with the reason: two connections
  in one page never leave "new" in WebKit's test build, so no call can
  connect there whatever Up does.
- Both were run locally as well as in CI (the first push had these two
  wrong: the test's stand-in microphone did not hold in WebKit, and the
  sound measurement could not run in Firefox; the app itself was unchanged).

### Not verified

- **WebKit connecting a call**: see above; only a real Safari can show it.
  Firefox verified both certificates as presented (`certificate,
  certificate`), as Chromium does.
- **A relayed call.** There is no TURN key: every call here was direct, on
  one machine. "Always relay calls" with a relay present, and the renewal of
  a credential on a live relayed call (`setConfiguration`), are tested
  against stand-ins only.
- **A call between two networks**, or through any NAT.
- **The native apps.** Both build in CI. Nobody has made a call in them:
  whether the web views grant the microphone to the page, how the call
  sounds, and where it is heard, are unknown until someone has a phone.
- **Echo, quality, battery.**

## CL-3: video calls

### What shipped

- **A video button** beside the voice one in a direct chat's header; an
  incoming video call offers Accept, "Answer without video" and Decline.
- **The camera** on the call's video line, which every call has negotiated
  since CL-2: on, off and the other camera replace one track and negotiate
  nothing again (`calls/webrtc.ts`: `setCamera`, `switchCamera`). A video
  call whose camera cannot be opened is placed as a voice call; a camera
  refused mid-call leaves the call as it was and says so.
- **Two additive bits on the wire**: the ephemeral signal
  `{ type: "media", video }` and an optional `video` on `answer`.
- **The screen**: the other side's picture fills the call screen with their
  name, the time and "End-to-end encrypted" over it; one's own sits in the
  lower right corner, mirrored for the front camera; camera, switch camera
  and (where the browser offers it) picture-in-picture buttons. The picture
  is attached only after the call manager has admitted the other side.
- **Permissions.** HD-10 landed first with `camera=(self)` and the native
  camera entries. CL-3 adds to them: the iOS camera sentence now also says
  "for video when you turn it on in a call", and Android marks the front
  camera as not required.
- **Blocked people** (SF-1 landed before this): a blocked person's call
  never rings, leaves no notice and gets no answer of any kind; the call
  buttons are gone from a chat with someone the member blocked.
- **A call's notice** says "Video call" when the call was offered with video
  or either camera was on at any point.
- **Shared files touched**: `lib/csp.ts` (the one header). No migration, no
  route, no table.

### Departures from the contract and the design

- **"Picture-in-picture"** is two things here: one's own picture in a corner
  of the other side's (always, when both cameras are on), and a button for
  the browser's own floating window where the browser has one. The button
  is not exercised by a test: a headless browser has no floating window.
- **Switch camera** asks for the camera facing the other way
  (`facingMode`). On a device whose cameras do not say which way they face
  (most computers) it may open the same camera again.
- **No screen sharing, no group video** (out of scope for the epic).
- **A client from before CL-3** in a call with a newer one receives the
  picture and does not show it, and offers no camera button.

### Verified

- `tests/web-console-next/src/up/calls-video.test.ts` (13 tests).
- `tests/web-console-next/e2e/calls-video.spec.ts`, Chromium, locally, with a
  fake camera: a video call from the header's button; the other side's
  picture plays on both sides (frames keep arriving) and fills the call
  screen, one's own plays in its corner (the boxes are measured); sound
  still arrives; camera off hides the picture on the other side and on
  again shows it; a video call answered without video; video added to the
  running call with one small ephemeral send and no new negotiation; the
  camera switched; the notice says "Video call". The served
  `Permissions-Policy` header is checked.
- The whole Playwright suite on Chromium, and every unit suite.

### CL-2 on the live app

CL-2 merged as `6959935` on 2026-12-23 and is on stage: checked the same day
at 16:30 UTC, the stage console's privacy page carries the "Calls" item this
task added. Its run on main was green except one mobile-Safari test of
another lane (`actions-mentions.spec.ts:13`). The call button itself is
behind sign-in and was not looked at live (no account was created or used).

### With what landed beside it

- **Voice notes (MD-4)** hide their button while a call rings or is up, and a
  recording stops for review when a call begins. That rests on the call's
  phase alone, so a video call behaves as a voice call does, and turning the
  camera on (which changes no phase) leaves a note in review as it was.
- **Unread (FL-5)** counts a missed incoming call; a missed video call is
  the same notice with `video` set.

### WebKit

- **Connecting.** WebKit hides a device's address behind a one-time `.local`
  name unless a real microphone or camera is open; the tests' stand-in is
  not one. Whether the other page could resolve that name depended on the
  machine's mDNS: never in a container (the connecting tests skipped there),
  usually on a CI runner, and once not within the 30 seconds a call has to
  connect (`calls-voice.spec.ts:45` on another task's pull request ended
  `failed`). The test harness now puts such a name back to the machine's own
  address as it arrives (`e2e/calls-helpers.ts`), so WebKit's connecting
  tests run everywhere and depend on no mDNS. The app is not involved: a
  person's Safari with a real microphone open sends its address itself.
  The measured gate (`canCarryMedia`) stays, and no test is skipped by
  browser name.
- **A picture that stops.** The first CI run found a picture frozen on its
  first frame in WebKit: about half the runs, either side, one's own picture
  or the other's, while the same camera played in the other element. Its
  pixels were measured as constant, so it is a real freeze. Why WebKit's
  media pipeline stalls that element is not known. The app now re-attaches a
  live picture that has shown no new frame for 3 seconds (design §9.4). What
  a person would see if a real Safari did the same: the first frame held
  still for up to 3 seconds, a flicker as the picture is attached again,
  then the live picture; sound is unaffected. Whether a real Safari freezes
  this way at all is not known.
- With both: the voice and video specs passed 36 of 36 on Firefox, WebKit
  and the phone-sized WebKit locally (two repeats), none skipped.

### Not verified

- **Firefox, WebKit and the phone-sized projects**: CI only, with the same
  per-engine skip as CL-2's connecting test.
- **A real camera.** Every picture here came from a fake device. Rotation
  when a phone is turned, low light, a camera in use by another app: not
  seen.
- **The native apps**: both build in CI; nobody has turned video on in one.
  Whether the web views pass the camera to the page is unknown until someone
  has a phone.
- **Picture-in-picture** in any browser.
- **Bandwidth.** No bitrate cap is set; a relayed video call's cost at
  Cloudflare has not been measured (there is no TURN key).

## CL-4: calls that ring when Up is closed

### What shipped

- **The call hint.** The send that carries an offer says `call: true`
  (`SendMessageRequest.call`); the worker refuses it with `ephemeral` or
  `ownDevicesOnly`. Nothing else of a call is marked.
- **Call pushes** from messaging-worker, for devices of the person called
  that have no socket open: APNs `voip` to a PushKit token, an FCM data
  message, or a Web Push whose body is encrypted to the browser
  (`web-push-payload.ts`, RFC 8291, checked against the RFC's own example).
  Each says only that a call is ringing and lives 30 seconds. The Mailbox
  allows one caller 10 to a device in 10 minutes (`call_pushes`); past that,
  and for a muted chat, the ordinary rules of a message push apply.
- **Migration `400_messaging_native_push_voip`**: one nullable column,
  `voip_token`, on `messaging_native_push`. `PUT …/native-push` takes
  `voipToken` for an APNs device. The push-token statements are tried
  with the column and, failing that, as they were before, so a Worker that
  is live before the migration has run keeps saving and reading tokens
  (`call-push.test.ts`: "works while the database is still as it was…").
- **The browser**: the service worker shows "Incoming call" with Accept and
  Decline and takes it down when the call is over; a press reaches the page
  as a wish (`calls/intent.ts`) that is applied when the offer arrives.
- **Android**: a self-managed telecom call and a call notification
  (`apps/mobile/android/.../calls/`, seven classes), fed by
  `UpMessagingService`.
- **iOS**: CallKit and PushKit (`UpCallsPlugin.swift`, `UpCallCenter`).
- **The page's side of both** (`calls/native.ts`, `calls/voip-token.ts`): it
  names the caller to the system, applies what the person pressed there, and
  takes the system's screen down when no call turns up. A loudspeaker button
  on the call screen in the native apps.
- The runbook's "Calls that ring a closed app" has the steps to finish.

### Inert today

Stage and prod have no VAPID, APNs or FCM keys. The worker sends no push of
any kind, so nothing in this task can be seen on the live app except that
calls work as before. The first real call push will be sent the day the
owner sets the keys.

### Departures from the contract and the design

- The design (CL-1's §6) called the hint `urgent: "call"`; it is `call:
  true`, a boolean like `mention`. §6.1 is rewritten to what was built.
- **Outgoing calls are not shown to the system** on either platform. Up
  draws its own screen; a car or headset does not see the call.
- **The media stays in the web view.** A call answered on a locked iPhone
  can only carry sound once Up is on screen (the runbook says how to check,
  and what follows if it cannot work).
- **Decline with no page running** closes the notification or the system's
  screen and tells the caller nothing; their ring runs out.
- CL-2 left the native loudspeaker to this task: `setSpeaker` is in both
  plugins, unheard.

### Verified

- Unit: `tests/messaging-worker/src/call-push.test.ts` (9),
  `web-push-payload.test.ts` (3, byte-for-byte against RFC 8291's example),
  `tests/web-console-next/src/up/calls-closed.test.ts` (19, the service
  worker included, run from its real file), `apps/mobile/test/shell.test.mjs`.
- The Android app builds (`assembleDebug`) with the new classes, and the
  merged manifest has the services and permissions.
- `no-plaintext.test.ts` passes.

### CL-3 on the live app

CL-3 merged as `510e1fb` on 2026-12-23 with 14 of 14 checks. Nothing of it
shows without signing in (the video button and the call screen are behind
sign-in, and the camera allowance was already on stage from HD-10), so there
was nothing to look at live, and no account was created or used. Its deploy
had not been checked when this pull request went up.

### How this pull request was checked

The owner asked the lanes at 18:31 UTC to stop running test suites locally
and let CI test. This head was type-checked and linted locally and nothing
else; an earlier build of the same change, on a main a few merges older,
passed the unit suites (messaging-worker, db, console, edge, contracts,
mobile), Playwright on Chromium and mobile-chrome, and an Android debug
build. CI on this head is the test, and its iOS build is the first time the
Swift has been compiled.

### Not verified

- **Everything on a device.** No phone, no Apple or Google account, no push
  key: no call push has ever been sent or received by this code outside a
  test, on any platform.
- **The iOS half has never run**, and was not compiled locally (no Swift
  toolchain here); CI's `xcodebuild` is its only check.
- **Android's telecom call** has not been exercised on a phone or emulator:
  the full-screen intent on a locked phone, audio routes, behaviour on
  makers' Android builds that restrict background starts.
- **A browser's real push service.** The encryption is checked against the
  RFC; delivery by Chrome's, Firefox's or Safari's service is not.
- **Battery and delay**: how long a push takes to ring a sleeping phone.
