# up-mesh: design

## 1. The pieces

```
 ┌───────────────────────── phone (apps/mobile) ──────────────────────────┐
 │  WebView: the messenger (apps/web-console-next, static build, MS-2)    │
 │    ├─ packages/crypto   libsignal sessions, sender keys  (unchanged)   │
 │    │                    + Noise XX link handshake          (MS-5)      │
 │    ├─ the outbox        one queue, two roads               (MS-9)      │
 │    └─ packages/mesh     packets, links, dedupe, fragments,             │
 │                         relay and store-and-forward        (MS-5, 8)   │
 │  ───────────── Capacitor bridge: bytes and peer events only ────────── │
 │  Native plugin @up/capacitor-mesh                                       │
 │    ├─ LAN transport   mDNS/NSD discovery + TCP     (MS-6)              │
 │    └─ BLE transport   GATT central + peripheral    (MS-7)              │
 └─────────────────────────────────────────────────────────────────────────┘
          ▲ internet, when there is any                ▲ radio, always
          ▼                                            ▼
 apps/api-edge → apps/messaging-worker           other members' phones
   mailboxes (unchanged), mesh credentials,
   offline packs, the bridge route (MS-4, MS-10)
```

**Decision 1: the native code moves bytes; everything with a rule in it is
shared code.** The plugin exposes `start`, `stop`, `send(peer, bytes)`,
`broadcast(bytes)` and events `peerUp`, `peerDown`, `frame`. Routing, dedupe,
TTL, fragmentation, the link handshake and the relay store are TypeScript in
`packages/mesh` (and Rust in `packages/crypto` for Noise). *Why:* one
implementation for iOS and Android, and a simulated radio network in the unit
tests can exercise topologies, loss and tiny MTUs that no CI runner has.

## 2. The native app (MS1)

The console today is Next.js rendered on Cloudflare (OpenNext) with a
per-request CSP nonce from middleware. A Capacitor app needs files on disk.

**Decision 2: build the messenger a second way, as a static export, and ship
that inside the app.** `apps/web-console-next` gains a `build:mobile` that
exports the `(up)` routes (and login, onboarding) with `output: "export"`,
client-side routing for the dynamic segments, and a CSP in a `<meta>` tag
using script hashes (HD-1 already publishes build hashes). The web build is
unchanged. *Why:* the app must cold-start with no network, and app stores
refuse thin wrappers around a website.

- `apps/mobile` is a new Orun component: `capacitor.config.ts`, the `ios/`
  and `android/` projects, the plugin under `apps/mobile/plugins/mesh`. Its
  `verify` lane builds a debug APK and an iOS simulator build; nothing
  deploys from CI until MS-12.
- The app talks to the same edge as the web (`https://<env>.up…/v1`), with a
  per-environment build flavour (`stage`, `prod`).
- Push in the app is APNs/FCM through `@capacitor/push-notifications`
  (MS-12); until then the app relies on its open socket, like a tab.
- Everything the web app stores (crypto state, sealed history) stays in the
  WebView's IndexedDB, wrapped by the same non-extractable WebCrypto key.
  MS-11 decides whether to move the wrapping key into the Keychain/Keystore.

## 3. Who is in the mesh: the mesh credential (MS-4)

Offline, a phone cannot ask the server "is this person a member?". So it
asks while it can, and carries the answer.

```
mesh_credential (signed by the environment's MESH_SIGNING_KEY, Ed25519)
  v            1
  org_id       the workspace
  user_id      the member
  device_id    dev_…
  identity_key the device's libsignal identity public key
  link_key     the device's Noise static public key (X25519)
  issued_at, expires_at   14 days
```

```
POST /v1/organizations/{org}/devices/{dev}/mesh-credential   issue (rotates link_key on request)
GET  /v1/organizations/{org}/mesh/offline-pack               everything a phone needs offline (§5)
GET  /v1/mesh/signing-keys                                   the environment's current and next public keys
POST /v1/organizations/{org}/mesh/bridge                     MS-10: hand over envelopes carried by the mesh
```

**Decision 3: membership is a signature, checked by peers.** A phone accepts a
link only from a peer whose credential verifies against the cached signing
key, names the same `org_id`, has not expired, and is not on the revocation
list in the phone's latest offline pack. *Why:* Up is for closed groups
(up-messenger decision 1). It also bounds abuse: a stranger with the app
cannot join, relay, or flood a workspace's mesh.

Rules:

- A revoked device (`DELETE …/devices/{dev}`) gets no new credential and goes
  on the revocation list in every offline pack issued after it. Offline,
  revocation reaches a phone only when someone carries a newer pack; the
  14-day expiry is the backstop (risk MS-C).
- A member in several workspaces holds one credential per workspace and runs
  one mesh per workspace. Two meshes never mix packets.
- The signing key is a runtime secret, `MESH_SIGNING_KEY`, per environment,
  set with `orun secrets set` and never printed. Rotation publishes the
  next key in `signing-keys` a full credential lifetime before use.

## 4. The link: Noise XX between neighbours (MS-5)

**Decision 4: every hop is encrypted and authenticated, as well as every
message.** On `peerUp` the two phones run `Noise_XX_25519_ChaChaPoly_SHA256`
(via the `snow` crate in `packages/crypto`). Each sends its mesh credential
inside the handshake's encrypted payload; the link is accepted only if the
credential verifies and its `link_key` is the Noise static key just proven.
*Why:* libsignal already hides content end to end, but the mesh header (who
the packet is for, hop count) would otherwise be readable by any radio
nearby. bitchat makes the same choice.

## 5. Starting a conversation with no server: the offline pack (MS-4)

A libsignal session needs the other device's prekey bundle. Most Up members
already have sessions with the people they talk to. For the ones they don't:

- The **offline pack** gives, for every active device of every member of the
  workspace: identity key, signed prekey, Kyber last-resort prekey, the
  member's display name and avatar hash, plus the revocation list and the
  signing keys. It consumes **no** one-time prekeys (it is fetched in bulk
  and may never be used).
- Offline, a first message uses that bundle without a one-time prekey. This
  is libsignal's own fallback path (PQXDH without OPK): forward secrecy for
  that first message rests on the signed prekey's rotation. Online sends are
  unchanged and still consume a one-time key.
- The pack is fetched on app start and every 6 hours while online, sealed
  into IndexedDB like history (`message-backend.ts` gains a `mesh` store),
  and deleted with the account (LN-4's retention table gains a row).

## 6. The packet (MS-5, MS-8)

```
MeshPacket (inside a Noise transport message, padded)
  v          u8     1
  kind       u8     envelope | ack | announce | pack-gossip
  id         16 B   random; the dedupe key on every phone
  ttl        u8     hops left, starts at 7
  to         16 B   recipient device hint: H(org_id ‖ device_id ‖ day) truncated, or all-zero for a group fan-out
  created    u32    seconds, the sender's clock (for expiry, not ordering)
  body              kind = envelope: { conversationId, senderDeviceId, type, ciphertext }
                    exactly the fields an envelope has on the server
```

- **Dedupe:** each phone keeps a rotating Bloom filter plus an exact set of
  recent `id`s; a packet seen once is never relayed or delivered twice.
- **Relay:** a packet not for me, with `ttl > 0`, goes to every link except
  the one it came from, `ttl − 1`. Simple flooding is right at the sizes Up
  is for (tens of phones), and it needs no routing table that would leak who
  talks to whom.
- **Store-and-forward:** a phone holds relayable packets for up to 12 hours
  and 8 MB, and offers them to every new link (by `id` list first, so only
  missing packets cross). Oldest are dropped first.
- **Fragments:** BLE writes carry 180–500 bytes; a first libsignal message
  with Kyber is about 2 KB. Packets over the link MTU are split into numbered
  fragments and reassembled per link with a timeout.
- **Padding:** packets are padded to 256 / 512 / 1 KB / 2 KB / 4 KB buckets
  before link encryption, so length says little about content.
- **Recipient hint:** `to` rotates daily and is not the device id, so a
  passive member-relay sees "a packet for someone", not "a packet for Ana".
  The intended phone recognises its own hint; all others relay.
- **Acks:** delivery to the recipient device produces an `ack` packet that
  travels back the same way, which becomes the second tick. Read receipts
  stay what they are today: an ordinary encrypted message.

## 7. One outbox, two roads (MS-9)

**Decision 5: the outbox does not know about transports; a dispatcher does.**

- A message is encrypted once per recipient device, exactly as today, and
  queued once. The dispatcher sends by the server when the socket is up, and
  also offers it to the mesh when the recipient's device is known to be
  nearby or the server is unreachable.
- Receiving dedupes by the envelope's content id (already in `wire.ts`'s
  payload `id`), not by transport, so a message that arrives by both roads
  shows once. Its ticks merge.
- The UI shows the road on a message: a small radio mark for "delivered over
  the mesh", nothing for the normal case. The chat list header shows a mesh
  pill ("Mesh: 3 nearby") whenever the mesh is on.
- **Groups:** sender-key messages are one ciphertext for the whole group, so
  over the mesh they travel as one packet with an all-zero `to` and each
  member's phone tries its sender-key state. Membership changes stay
  online-only in this epic (risk MS-F).

## 8. The bridge (MS-10)

When any phone in a mesh is online, it is a bridge:

- **Up:** a packet whose `to` is not a nearby device, and which has sat in the
  relay store for more than 30 s, is posted to
  `POST …/mesh/bridge` as `{ envelopes: [...], senderCredential, senderSig }`,
  where `senderSig` is the sending device's signature (its libsignal identity
  key, XEdDSA) over the envelope set, made when the message was queued. The
  server checks the credential and the signature against the device it has on
  record (not the bridge's identity: the bridge is just a carrier), checks
  the sender's membership of the conversation, and
  writes to the recipients' Mailboxes as if the sender had sent it. Device
  list mismatches are reported back to the sender over the mesh as an ack
  with an error, and the sender retries online later.
- **Down:** nothing new. The server never pushes to a bridge for someone
  else; offline phones get their mail when they are next online. (Downward
  bridging would mean a phone fetching another member's mailbox, which the
  server's authorisation rightly forbids. Risk MS-G records the question.)
- A bridge cannot read, forge or drop selectively without being noticed:
  envelopes are E2E ciphertext, signed by the sender's credential, and
  acknowledged end to end.

## 9. What the server learns

Nothing new about content. New metadata: that a device asked for a mesh
credential and an offline pack (an audit event each, `mesh.credential_issued`,
`mesh.pack_fetched`), and for bridged envelopes, that they came via a bridge
and which device carried them. Delivery metrics (HD-4) gain a `road` label:
`server` or `bridge`. Never a packet id, a hint or a location.

## 10. Alternatives considered and rejected

- **Capacitor pointed at the live site (`server.url`).** Smallest change, but
  the app is useless at cold start without internet, which is the one case
  this epic exists for, and App Store review rejects website wrappers.
- **React Native or native rewrite of the client.** Doubles the client and
  re-implements libsignal bindings twice. The WebAssembly crypto and the
  sealed store already work in a WebView.
- **Web Bluetooth in the PWA.** Central role only, no peripheral, no iOS
  support at all. A web page cannot be a mesh node.
- **Interoperating with bitchat's protocol or Nostr relays.** Different
  identity model (anyone, ephemeral), and bridging through public relays would
  expose workspace metadata to third parties. We borrow the ideas, not the
  wire.
- **iOS Multipeer Connectivity / Android Nearby Connections as the only
  transports.** Each is excellent on its own platform and cannot talk to the
  other. Up's groups mix iPhones and Androids. They may be added later as
  extra transports behind the same plugin interface.
- **A new message protocol for the mesh (e.g. bitchat-style Noise sessions
  per pair as the E2E layer).** Would fork history, safety numbers and
  multi-device. Reusing libsignal envelopes means a mesh message is an Up
  message, visible on every linked device and verifiable with the same
  safety number.
- **Letting anyone nearby join (bitchat's public mesh).** Contradicts Up's
  closed-group promise and opens the mesh to flooding. An open "nearby"
  channel can be a later epic if the owner wants one.

## 11. Out of scope

- Public or cross-workspace meshes, location channels, talking to bitchat.
- Attachments over the mesh (text, reactions, receipts and voice notes up to
  64 KB only; larger attachments wait for the server).
- Group membership changes, device linking, account creation and sign-in
  while offline.
- Desktop native apps.
- Wi-Fi Direct, Wi-Fi Aware, LoRa and other radios.
- Routing smarter than bounded flooding.
