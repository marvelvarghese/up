# up-calls (CL): design

How a call is set up, how each side knows it is talking to the right device,
where the media goes, what rings, what the server learns, and the limits.
Written with CL-1; a later task that departs from it says so in
`IMPLEMENTATION-STATUS.md`. The four decisions the README took (signalling
through the Mailbox, fingerprints checked inside the encrypted session,
Cloudflare Realtime TURN, one-to-one only) are not argued again here.

Code lives in `apps/web-console-next/src/lib/up/calls/` (logic, no DOM, no
WebRTC types outside the media layer) and `src/components/up/calls/`
(screens). The shared files only call into it: `wire.ts` asks
`calls/wire.ts#decodeCall` for the `call` kind, `messenger.ts` exposes
`messenger.calls` (a `CallHost`) and hands every received `call` payload to
whoever listens. Every sentence a screen shows will be whole, in
`lib/up/calls/strings.ts`, none built from pieces.

## 1. The parts

```
  person ── screens (CL-2) ──┐
                             ▼
                     CallManager            calls/call-manager.ts   one call at a time; the rules of §3
                      │    │    │
        signals ◄─────┘    │    └─────► CallMediaLayer   calls/media.ts   a port; WebRTC behind it (CL-2)
   (calls/send.ts,         ▼
    Messenger, Mailbox)  RelaySource        calls/relay.ts          ICE servers and the server's clock
                           │
                           ▼
              POST …/calls/relay-credentials                        messaging-worker (§5)
```

The manager knows nothing of WebRTC and nothing of the network. That is what
lets every rule in §3 and §4 run in a unit test with a media layer that has no
media (`tests/web-console-next/e2e/fake-call-media.ts`).

## 2. Signalling

### 2.1 The payload

One new wire kind, inside the ciphertext like every other payload
(`{ v: 1, kind, id, conversationId, sentAt, … }`, padded to 64 bytes,
encrypted per device with the pairwise Signal session):

```
{ v: 1, kind: "call", id, conversationId, sentAt, callId, signal }

callId   32 lowercase hex, made by the caller, the same in every signal of the call
signal   { type: "offer",  media: "audio" | "video", sdp, fingerprint }
         { type: "answer", sdp, fingerprint, offerFingerprint }
         { type: "hangup", reason, device? }
         { type: "ringing" }
         { type: "candidates", candidates: [{ candidate, sdpMid?, sdpMLineIndex? }] }   1 to 32
```

- `sdp`: a session description, at most 20 000 characters.
- `fingerprint`: `sha-256 AB:CD:…` (32 bytes, upper-case hex): the certificate
  the sender's media connection will present (§4). `offerFingerprint` repeats
  the fingerprint of the offer being answered.
- `reason`: `ended`, `cancelled`, `timeout`, `declined`, `busy`, `failed`,
  `glare`. A reason this client does not know reads as `ended`.
- `device`: a libsignal device number. A hang-up that carries one is meant for
  that one device of the member it was sent to; every other device ignores it.

Video (CL-3) adds two things, both additive: `{ type: "media", video:
boolean }`, an ephemeral signal that says the sender's camera is now on or
off, and an optional `video: boolean` on `answer` (the answering device's
camera at the moment it answered). Adding video needs no second negotiation:
every call negotiates an audio and a video line from the start, and a voice
call simply sends no picture. A client from before CL-3 reads `media` as an
unknown kind and ignores it: it would receive the picture and not show it.

### 2.2 Stored and ephemeral

| Signal | Sent as | Why |
|---|---|---|
| `offer` | stored | it must ring a device that connects a few seconds later (a push woke it), and it tells the caller's other devices a call was placed |
| `answer` | stored | the called member's other devices stop ringing on it, and a device that was away learns the call was answered, not missed |
| `hangup` | stored | a device that was away must learn the call is over, to record it and not ring |
| `ringing` | ephemeral | only worth anything this second |
| `candidates` | ephemeral | useless once the call is connected or over |
| `media` | ephemeral | both devices are in the call with sockets open; a camera's state a minute ago is worth nothing |

"Stored" is the ordinary send: one envelope per device in the conversation,
the sender's own other devices included, kept in each Mailbox until acked,
at most 30 days. "Ephemeral" is the send typing indicators use: offered to
open sockets, never written. Which one a signal uses is decided by its type
(`calls/wire.ts#isStoredSignal`), never by the caller of the send.

Because an ephemeral signal can overtake a stored one, and is lost if the
socket is not open:

- the caller holds its own candidates until it has taken an answer, then
  sends them all (the called device could not have used them before);
- the called device sends its candidates only after its answer has been
  posted;
- each side keeps candidates that arrive before it can use them (up to 200)
  and applies them once the other side's description is set.

### 2.3 How a signal is sent

Not through the outbox. A call that waits behind a photo upload, or that is
retried a minute later, is worse than one that fails now. `calls/send.ts`
encrypts the payload for every other device in the conversation (starting
sessions as a message would) and posts it at once. A stale device list (409)
is taken and the signal encrypted again, three tries in all. Anything else is
a failed send: the call ends as "could not reach".

A conversation whose member has an unacknowledged security-code change for a
contact they had verified refuses calls exactly as it refuses messages.

### 2.4 What an older client shows

Nothing. A client that does not know `kind: "call"` acks the envelope and
ignores it (`wire.ts`'s rule for unknown kinds), so the caller sees "Calling…"
(never "Ringing…") until the ring time passes, then "No answer". The person
called gets no missed-call notice on that device. A signal `type` a newer
client added reads as an unknown kind in the same way.

A page that cannot make calls at all (no `RTCPeerConnection`, or no way to
ask for a microphone) behaves as an older client: no call manager is started
(`calls/runtime.ts`), a `call` payload is acked and ignored, and the chat
shows no call button. Between CL-1 and CL-2 that was every deployed build.

## 3. The state machine

One call at a time per device. Phases: `outgoing` (calling, no answer yet),
`incoming` (ringing), `connecting` (answered, media finding its way),
`connected` (verified, talking), `ended` (with a reason, as data).

```
                 start()                         offer (fresh)
   idle ───────────────────► outgoing      idle ───────────────► incoming
                               │  ▲ ringing                         │ accept()
                 answer (ok)   │  │                                 ▼
                               ▼                                connecting ── answer sent ──┐
                           connecting ◄── candidates both ways ──►                          │
                               │  media connected + fingerprint check (§4)                  │
                               ▼                                                            ▼
                           connected ◄──────────────────────────────────────────────── connected
                               │ hangup either side, media lost 15 s
                               ▼
                             ended
```

### 3.1 Who may say what

The server lets only the two members of a direct conversation send in it and
names the sending device on every envelope. On top of that:

- a `call` payload in a conversation that is not direct, or from someone who
  is not its other member (or the member's own device), is ignored;
- the called device holds the call to the device that sent the offer;
- the calling device holds the call to the device whose answer it took: from
  then on a candidate or a hang-up from any other device changes nothing;
- another of a member's own devices can never end the call this device is in.

### 3.2 The rules

| Situation | What happens |
|---|---|
| **Ring time** | 60 s from the server's time on the offer. The caller then sends `hangup: timeout` and shows "No answer". A called device rings for what is left of the 60 s plus 5 s, so the caller's own hang-up normally arrives first; if the caller vanished, it stops by itself. Either way: a missed call. |
| **Old offers** | An offer older than the ring time never rings. Age is measured against the **server's** clock (§5.3), not the device's. The device watches for what follows in the backlog (an answer: it was taken elsewhere; a hang-up: missed) and, hearing nothing for 3 s, records a missed call. |
| **Decline** | `hangup: declined`, stored, to every device: the caller shows "Declined", the member's other devices stop ringing. Decline is the member's, not the device's. |
| **Cancel** | The caller hangs up before an answer: `hangup: cancelled`. Called devices record a missed call. An offer that was still being posted when the caller gave up is taken back as soon as it lands. |
| **Busy** | A device already in a call (ringing counts) answers any other offer `hangup: busy` and records it as missed. Busy is also the member's: their other devices stop ringing for that call. There is no call waiting. |
| **Glare** | Both members call each other at once. Each device has an outgoing call and receives an offer in the same conversation: the call with the smaller `callId` stands. The device whose call loses sends `hangup: glare` for it and answers the other at once (both wanted to talk). The winner ignores the losing offer. A `glare` hang-up leaves no missed call anywhere. |
| **Several devices ring, one answers** | The answer goes to every device. The member's other devices stop ringing ("answered on another device") and watch for the hang-up, to record the call and its length. |
| **Two devices answer at once** | The caller takes the first answer it receives and sends the other device a hang-up addressed to it alone (`device`). That device stops; the call is untouched. |
| **The caller's other devices** | See the offer (from their own member), never ring, and record the call when it ends. |
| **Connect time** | 30 s from the answer to connected media, on both sides; then `hangup: failed`. The screen says whether a relay was available (§5), because without one that is the likely reason. |
| **Media lost** | A connected call that loses its media has 15 s to find its way back, then ends as failed. There is no ICE restart in this version. |
| **Microphone refused** | The caller's call ends before anything is sent. A called device that cannot open the microphone answers `hangup: failed`. Nothing is opened on a called device before the person answers. |
| **Hang up** | Either side: `hangup: ended`. |

### 3.3 What is recorded

When a call is over from a device's point of view, the manager reports one
entry: direction, voice or video, outcome (`completed`, `missed`, `declined`,
`cancelled`, `no-answer`, `busy`, `failed`), whether it happened on another
of the member's devices, the offer's time, and the length if it connected.
CL-2 stores it as a notice in the thread: data on a stored message, worded
when drawn ("Missed voice call", "Voice call, 4 min"), never a stored
sentence. Each device derives its own notice from the signals it saw, so a
device that was offline for the whole call still gets it right from the
backlog.

## 4. Verifying the other side before any media plays

WebRTC encrypts media with keys agreed in a DTLS handshake between the two
devices (DTLS-SRTP). What stops someone in the path — the relay, or a server
that rewrote the set-up — from doing one handshake with each side is the
certificate fingerprint: each side states which certificate it will present,
and the handshake is refused if another shows up. That is only as strong as
the channel the statement travelled on. In Up that channel is the Signal
session, so the statement is as authentic as a message from that device.

Each call uses a fresh certificate (CL-2: generated per call, never reused,
so a fingerprint links nothing across calls). The checks, in order:

1. **On every description received** (`calls/fingerprint.ts`): it must contain
   at least one `a=fingerprint` line, and every such line must be exactly the
   SHA-256 fingerprint the signal's `fingerprint` field states. No
   fingerprint, a second different one, or another hash: refused. An offer
   that fails is never rung (`hangup: failed`); an answer that fails ends the
   call as "unverified".
2. **On the answer**: `offerFingerprint` must equal the fingerprint of the
   offer this device sent, so an answer cannot be moved from one call to
   another.
3. **By the platform, in the handshake**: the description that was accepted
   is the one given to the browser, which refuses a DTLS connection whose
   certificate does not match it. This is the check every WebRTC connection
   has; steps 1 and 2 make sure the description it is checked against is the
   one from the Signal session and names one certificate.
4. **By Up, once connected**: the manager asks the media layer for the
   certificate the other side actually presented and compares it with the
   fingerprint from the Signal session. A mismatch ends the call as
   "unverified", and nothing is played. Where a platform cannot show the
   presented certificate, step 3 stands alone and the call records which
   check it had (`verified: "certificate" | "description"`).
5. **Only then** does the manager call `admit()`, the one thing that lets the
   other side's sound or picture reach a speaker or the screen. A media
   session must play nothing before it.

What this does and does not prove: it binds the call's media to the Signal
session with that device. Whether that session is with the right person is
the safety number's job, as for messages; a contact marked verified whose key
changed cannot be called until the member has looked.

## 5. The relay, and where the media goes

### 5.1 Paths

A call tries, in ICE's usual order: a direct path on the same network, a
direct path through each side's public address (learned from STUN), and the
relay (TURN). Media on a direct path never touches a server.

- **STUN**: `stun.cloudflare.com`. It tells a device its own public address
  and relays nothing. It is the provider Up already runs on, so no further
  party learns a member is setting up a call.
- **TURN**: Cloudflare Realtime TURN, with credentials minted per request.
  A relayed call's packets pass through it as DTLS-SRTP ciphertext.

### 5.2 Credentials

```
POST /v1/organizations/{org}/calls/relay-credentials        any active member; no body

200 { relay: "ok" | "not_configured" | "unavailable",
      iceServers: [{ urls: [...], username?, credential? }],
      expiresAt: <ISO> | null,
      serverTime: <ISO> }
```

- With the owner's TURN key set on messaging-worker (`TURN_KEY_ID`,
  `TURN_KEY_API_TOKEN`), the worker asks Cloudflare
  (`POST https://rtc.live.cloudflare.com/v1/turn/keys/{id}/credentials/generate-ice-servers`,
  `{ "ttl": 7200 }`) and passes on the servers, keeping only well-formed
  `stun:`, `turn:` and `turns:` entries. `relay` is `ok`.
- Without the key: `not_configured`, and `iceServers` holds STUN only. This
  is a 200, not an error: "no relay" is a state the app explains.
- With a key but no answer from Cloudflare: `unavailable`, STUN only. The worker
  gives Cloudflare 4 seconds (CL-2): a relay API that hangs answers
  `unavailable` instead of holding a call's set-up.
- Nothing is stored. No audit event, no log line, no `customIdentifier` to
  Cloudflare: its analytics cannot group relay use by member or workspace.
  The answer is `no-store` and never enters the edge's idempotency store.
  The TURN key never leaves the worker.

A credential lasts two hours. A device reuses one only while at least half
its life is left, so a call always starts with an hour or more; a longer
relayed call fetches a new one and hands it to its connection before the old
one runs out (CL-2: `setConfiguration`). Cloudflare stops relaying shortly
after a credential expires.

### 5.3 The server's clock

`serverTime` is how a device tells a call ringing now from one that rang
while it was away: an offer's age is the server's time now minus the server's
time on the offer, whatever the device's own clock says. A device that has
not heard the server's clock yet asks for relay credentials before deciding
(it needs them to answer anyway), waiting at most 3 s.

### 5.4 Without a relay

Until the owner sets the key, a call connects only where a direct path
exists: the same network, or networks whose address translation lets two
devices reach each other. Between two phone networks, or from behind a strict
company firewall, it usually does not. The call then fails after the connect
time and the screen says so plainly: that the call could not connect and that
this server has no relay. `CallView.relay` carries the fact; it is never a
guess.

### 5.5 What the relay can see

The two devices' IP addresses and ports, when and for how long they relayed,
and how many bytes. Not the audio or video: the SRTP keys come out of a DTLS
handshake it is not party to, and §4 is what stops it from becoming one.

### 5.6 The other member sees an address

On a direct path each device learns the other's public IP address: that is
what a direct path is. Within a closed workspace that is accepted by default.
Settings → Notifications has "Always relay calls", which hides it (relay
candidates only, `iceTransportPolicy: "relay"`); it needs the relay, and
says so while this server has none. The choice is kept on the device.

### 5.7 Content-Security-Policy and Permissions-Policy

- ICE, STUN, TURN and the media itself are not fetches: `connect-src` does
  not govern them, and the policy needs no new origin. CSP's own `webrtc`
  directive is not set (absent means allowed). Nothing is loaded from a third
  party; `RTCPeerConnection` is the platform's.
- `Permissions-Policy` allows `microphone=(self)` and, since CL-3,
  `camera=(self)`; the native apps declare both (§9.4). The security lane's
  HD-10 planned the same lines and builds on these.

## 6. Ringing

- **Up is open** (a socket is open): the offer arrives at once and the device
  rings (CL-2: the incoming-call screen and a ringtone played from the app's
  own assets).
- **Up is closed, push is set up**: the offer is a stored send, so the device
  gets the same content-free push as for a message. Today that shows the
  generic notification; opening it connects the socket, the offer arrives,
  and if it is still inside the ring time the device rings.
- **No push at all** (today, on stage and prod): a call rings only devices
  that have Up open.

### 6.1 Calls that ring a closed app (CL-4)

**What the sender says.** The send that carries the offer has `call: true`
on the request (`SendMessageRequest.call`), next to `ephemeral` and
`ownDevicesOnly` and never with either. Nothing else about a call is marked:
not the answer, the candidates or the hang-up. That is one more thing the
server is told (§7).

**What the server does with it.** Only for a device with no open socket, and
only for the devices of the person called, never the caller's own:

| Device | Push | Says |
|---|---|---|
| iPhone app | APNs, `apns-push-type: voip`, to the device's PushKit token (`voipToken` on its native-push record), topic `<APNS_TOPIC>.voip` | `{}` |
| Android app | FCM data message, high priority | `up: "call"` |
| Browser | Web Push with a payload encrypted to the subscription (RFC 8291, `web-push-payload.ts`) | `{"up":"call"}` |

Each expires after 30 seconds (`CALL_PUSH_LIMITS.ttlSeconds`): a push that
arrives later than that would ring for a call that is over. A call push
names nobody and no conversation. A device with no call route (an iPhone
with no PushKit token yet) gets the ordinary message push instead.

**The limit.** The called device's Mailbox counts the call pushes each caller
caused: 10 in 10 minutes (`CALL_PUSH_LIMITS`), the same numbers as the ring
limit on the device (§8). Past it the offer is still stored and delivered,
and the device gets the ordinary message push. The count holds the caller's
account id and a time for 10 minutes and goes with the Mailbox.

**Mute.** A muted chat's call does not wake a closed device (the same rule as
its messages, FL-2); an open device still rings.

**Blocked.** A call from someone the person blocked wakes nothing: the
server hands a blocked sender's envelopes to nobody (SF-1), so there is no
offer to push for, and the device would not ring for it anyway (§8).

**What the device does.**

- *Browser* (`public/sw.js`): shows "Incoming call" with Accept and Decline
  (where the browser draws actions), under one tag, and takes it down when a
  later push arrives or the page says the call is over. A press opens or
  focuses Up with the wish (`/?call=accept`, or a message to an open page);
  `calls/intent.ts` holds the wish for at most the ring time and applies it
  to the call when the offer has been decrypted. Decline without a page open
  only closes the notification; the caller's ring runs out.
- *Android* (`apps/mobile/android/.../calls/`): `UpMessagingService` hands
  the data message to `UpCallCenter`, which registers a self-managed
  `ConnectionService` call with the telecom framework and shows a call
  notification with a full-screen intent. Answer opens Up; decline is kept
  for the page.
- *iPhone* (`ios/App/App/UpCallsPlugin.swift`): `UpCallCenter` reports a
  CallKit call the moment the push arrives, as iOS requires. Calls stay out
  of the phone's Recents, so they are not copied to iCloud.
- On both, the system's screen first says "Up": the push does not say who is
  calling. The page (`calls/native.ts`) names the caller once it has
  decrypted the offer, accepts or declines as the person pressed, and takes
  the system's screen down if no ringing call turns up within a few seconds
  of connecting. If no page ever reports, the native side ends the system
  call itself after 45 seconds.

**The rules stay in the page.** The native halves hold no key and no rule:
verification (§4), timing and who may end a call are the manager's. The
media is the web view's WebRTC, as on the web.

**Inert without keys.** With no VAPID, APNs or FCM secrets the worker sends
nothing (as for message pushes), the `call` flag changes nothing a client
can see, and the plugins never receive a push. On stage and prod today that
is the state.

## 7. What the server learns

Exactly this, and nothing inside it:

1. **That a device sent stored and ephemeral envelopes in a direct
   conversation, when, and to which devices** — as for any message. The send
   that carries an offer is marked `call: true` (CL-4, §6.1), so the server
   knows that this member started a call to that member at that moment. No
   other envelope of a call is marked, and the server cannot read which are
   answers or hang-ups.
2. **A recognisable shape.** A request for relay credentials, then a stored
   envelope of a few kilobytes, a burst of small ephemeral ones both ways, a
   stored reply, and later one more stored envelope. An operator who looks at
   timing can tell this is a call being set up between those two members,
   roughly when it was answered, and — from the gap between the reply and the
   last stored envelope — about how long it lasted. This is metadata the
   design does not hide; the threat model records it (R14).
3. **That a member asked for relay credentials, and when.** Not for which
   conversation or with whom: the request has no body.
4. **Through the relay, when a call is relayed:** Cloudflare sees both
   devices' IP addresses, the times and the byte counts (§5.5). On a direct
   path it sees none of that.

5. **Through a call push (CL-4):** Apple, Google or the browser's push
   service learns that Up asked to wake that device for a call, and when. Not
   who called.

What it never holds: a session description, a certificate fingerprint, a
network candidate, a call id, the media or its keys. No table is added; no
call log exists on the server. The notices in a thread are on the devices.
For 10 minutes a Mailbox holds a count of the call pushes each caller caused
(§6.1).

## 8. Limits and abuse

| What | Limit | Where |
|---|---|---|
| Calls at once | one per device; a second is answered busy | `call-manager.ts` |
| Ring time | 60 s; connect 30 s; media lost 15 s | `CALL_TIMINGS` |
| How often one person can make a device ring | 10 times in 10 minutes; further calls do not ring and are recorded as missed | `RING_LIMIT` |
| How often one person's calls can wake a closed device | 10 call pushes in 10 minutes; further calls arrive with the ordinary message push | `CALL_PUSH_LIMITS`, the Mailbox |
| A call push's life | 30 s | `CALL_PUSH_LIMITS` |
| A description | 20 000 characters | `calls/wire.ts` |
| Candidates | 32 a signal, 1 024 characters each, 200 held while unusable | `calls/wire.ts`, `call-manager.ts` |
| Signals as sends | the send limits: 300 a minute per session, 600 per account, 6 000 per workspace; 64 KiB an envelope; 10 000 pending a mailbox | the edge and the worker, unchanged |
| Relay credentials | the `messaging` family: 60 a minute per session, 300 per workspace; a device asks about once an hour | the edge |
| Relay credential life | 2 hours | `CALL_LIMITS` |

- **Call spam.** A member who calls again and again is held by the ring limit
  on each receiving device, and by the send limits at the server. Each call
  leaves at most three stored envelopes per device.
- **Relay abuse.** Credentials go only to active members, are short-lived,
  and can be revoked at Cloudflare by username. A member could use theirs to
  relay other traffic for two hours; the rate limit bounds how many they can
  hold, and the owner sees total relay use in Cloudflare's analytics.
- **Blocked people** (`up-safety` SF-1; wired in CL-3): an offer from a
  person the member blocked never rings and leaves no notice, and nothing is
  sent back — no ringing, no busy, no decline — so the caller cannot tell a
  block from an unanswered call. The check is at the top of the manager's
  offer handling (`host.personBlocked`, which is `messenger.isPersonBlocked`).
  The call buttons are not offered in a chat with a blocked person.
- **Only inside the workspace.** A call is a send in a direct conversation,
  so every rule about who can message whom holds: members of the workspace,
  never a removed member or a revoked device.

## 9. Voice calls: the media and the screens (CL-2)

### 9.1 The media layer

`calls/webrtc.ts` implements the port over the platform's own
`RTCPeerConnection` and `getUserMedia`: no library, nothing loaded.

- **The microphone first.** `open()` asks for the microphone before it makes
  anything; if the person refuses, nothing exists and (for a caller) nothing
  was sent. A called device opens nothing until the person answers.
- **A certificate per call** (`RTCPeerConnection.generateCertificate`, ECDSA
  P-256), so a fingerprint links nothing across calls.
- **One negotiation.** The caller adds the microphone's track and a video
  transceiver with no track (§2.1); the called side sets both lines to
  `sendrecv` and puts its microphone on the audio line.
- **Nothing is heard before `admit()`.** Tracks from the other side are
  collected with `enabled = false` in a stream attached to no element. The
  manager calls `admit()` after §4's checks; only then are they enabled and
  the stream given to the page's one `<audio>` element.
- **The certificate presented** is read from the DTLS transport
  (`RTCDtlsTransport.getRemoteCertificates()`, hashed with SHA-256 in the
  page) or, where that is missing, from the connection's statistics
  (`transport.remoteCertificateId` → the `certificate` report). Where an
  engine has neither, the call is recorded as verified by "description".
- **Mute** disables the microphone's track: the call goes on and carries
  silence. The other side is not told.
- **The relay credential** is renewed ten minutes before it runs out and
  handed to the running connection (`setConfiguration`).

### 9.2 The screens

| Where | What |
|---|---|
| A direct chat's header | a phone button, "Voice call with <name>". Not in a group, not in a chat with oneself, not where the page cannot make calls. Disabled while a call is on. |
| The call screen | over whatever is open: the whole screen on a phone, a card on a wide screen. The person's picture and name, one status line, and the buttons for this moment. |
| Calling / ringing | "Calling…", then "Ringing…" once a device of theirs says so. Mute, Cancel. A quiet ring-back tone. |
| Incoming | "Incoming voice call". Decline (red), Accept (green). A ringtone, where the browser lets a page that was not touched make sound. |
| Connecting | "Connecting…". Mute, Hang up. |
| Connected | the running time, "End-to-end encrypted", Mute, the sound output where the browser lets a page choose one, Hang up. |
| Ended | "Call ended", "Declined", "No answer", "Busy on another call", "Missed call", "Answered on another device": shown for 2.5 s, then the screen goes. A call that failed says why (could not connect, and whether this server has a relay; microphone refused; encryption not verified; could not be sent) and stays until closed. |

Tones are made with the Web Audio API (`calls/tones.ts`): no sound file.

**Speaker.** A browser decides where a call is heard. Where it lets a page
choose (`HTMLMediaElement.setSinkId`, with more than one output) the call
screen lists the outputs. On a phone's browser and in the native apps' web
views the system routes the sound, and there is no earpiece-or-speaker
switch until the native call integration of CL-4, which owns the audio route
on a phone.

### 9.3 The notice in the thread

`calls/notice.ts`: a stored message of kind `call` with id `call_<callId>`,
sorted at the offer's time, carrying `{ callId, media, direction, outcome,
elsewhere, durationSeconds }` and no text. The thread and the chat list word
it when drawn (`callNoticeText`): "Missed voice call", "Voice call, 4:12",
"Voice call, declined". A call the member did not take (incoming, missed)
counts as unread unless its chat was open and visible; every other call does
not. Written once per call per device (`CallHost.note`), from the manager's
log entry, so a device that only watched the call, or was away, keeps the
same notice. A stored history from before CL-2 has no such messages and
needs no version step; a backup carries them like any stored message.

### 9.4 Video (CL-3)

- **Starting with video.** The header has a video button beside the voice
  one. The offer says `media: "video"`; the camera is opened with the
  microphone, the front camera first. If the camera cannot be opened (none,
  or refused) the call is placed as a voice call: `media: "audio"`.
- **Answering.** An incoming video call offers Accept (camera on), "Answer
  without video" and Decline. Ringing opens no camera. The answer says
  whether the answering camera is on.
- **Adding and removing video.** The camera button on the call screen turns
  this side's camera on or off at any time. The track on the call's video
  line is replaced (`RTCRtpSender.replaceTrack`), nothing is negotiated
  again, and a `media` signal tells the other side, which shows or hides the
  picture. Only the device the call is held to may send it (§3.1). A camera
  that is refused leaves the call as it was and says so.
- **Switching camera.** Front to back and back again: the new camera is
  opened first, its track replaces the old one, the old camera is stopped.
  Offered on a device with a touch screen (a phone or tablet) or with more
  than one camera.
- **The screen.** The other side's picture fills the call screen (the whole
  screen on a phone, a larger card on a wide screen), their name, the time
  and "End-to-end encrypted" over it; one's own picture sits small in the
  lower right corner, mirrored when it is the front camera. When the other
  side's camera is off, their avatar and name are shown as in a voice call.
  The picture, like the sound, is attached only after `admit()`.
- **Picture in picture.** Where the browser offers it
  (`document.pictureInPictureEnabled`), a button puts the other side's
  picture in the system's floating window, so the call can be watched while
  using something else.
- **What a call is called.** A call is a video call if it was offered as one
  or either camera was on at any point: its notice says "Video call".
- **Permissions.** `Permissions-Policy: camera=(self), microphone=(self)`:
  this origin's own pages, never a frame, and no other feature added. The
  only code that asks for a camera is `calls/webrtc.ts`. The native apps
  declare the camera with the sentence the system shows ("Up uses the camera
  when you turn video on in a call."); a phone without a camera can still
  install Up.
- **The server learns nothing new.** A `media` signal is one more small
  ephemeral envelope during a call (§7.2). The relay, when used, sees larger
  byte counts.

**A picture that stops.** WebKit now and then stops drawing a live stream
after its first frame or two while the element's clock runs on (seen in about
half of the runs of WebKit's Linux test build, on either side, for one's own
picture as for the other's; the same camera plays in the other element
meanwhile). `StreamVideo` in `call-screen.tsx` therefore watches each
picture: a live, enabled track whose element has shown no new frame for
3 seconds has its stream attached again. Frames are counted by the browser's
per-frame callback (`requestVideoFrameCallback`) where there is one, so a
picture that never drew its first frame is caught too (CL-4: the first
version read the element's frame count and took a count stuck at zero for an
engine that keeps none); an engine with neither is left alone.

## 10. Tests

- `tests/web-console-next/src/up/calls-signalling.test.ts`: the real
  `CallManager`, `Messenger`, `MessageStore` and socket over the in-process
  fake server, with the media layer that has no media. Every row of §3.2,
  every check of §4, the relay source, the wire format.
- `tests/web-console-next/src/up/calls-voice.test.ts`: mute, the notices and
  what counts as unread, every sentence, the relay credential renewed during
  a call, "always relay", and the media layer against a stand-in for
  `RTCPeerConnection` (the microphone first, the lines offered and answered,
  nothing attached before `admit()`, the certificate read three ways).
- `tests/web-console-next/e2e/calls-voice.spec.ts`: two browser contexts with
  the real WebAssembly crypto and real WebRTC. A call from the header's
  button rings the other browser, connects, and each side hears the other's
  fake microphone; mute; the sound output; hang up; cancel and decline; the
  notices and the unread count; and nothing the fake server was sent
  contains a fingerprint, a description or a candidate. Chromium and Firefox
  play a fake microphone; WebKit's pages are given a tone in place of one.
  Where an engine's test build cannot connect two WebRTC connections at all,
  the connecting test skips with that reason; Chromium may never skip it.
- `tests/web-console-next/src/up/calls-video.test.ts` and
  `e2e/calls-video.spec.ts`: the `media` signal; a call started with video,
  answered with and without it; video added to a voice call and taken away;
  the camera switched; a camera that cannot be used; only the device in the
  call may say its camera is on; the picture seen on both sides with the
  layout measured; and that the camera is allowed to this origin only, asked
  for by the calls' media layer only, and declared by both native apps.
- `tests/messaging-worker/src/calls.test.ts`: the credential route with and
  without the TURN key, with a relay that refuses, and for callers who may
  not ask. The key is in no answer and no log line; no row is written.
