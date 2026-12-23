# up-mesh (MS): implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| MS0: the spec | Merged | #29 |
| MS1: Up in your pocket | Built and merged: the static bundle (MS-2) and the native shells (MS-3); the airplane-mode check on a real phone is still to do | #30, #33 |
| MS2: no internet, same room | Built and merged: credentials and packs (MS-4), the protocol (MS-5), the LAN transport and the first mesh chat (MS-6); the hotspot check on real phones is still to do | #32, #34, #35 |
| MS3: Bluetooth and hops | Built: the Bluetooth LE transport (MS-7), relay with store-and-forward (MS-8), and the iPhone's background relay (MS-13); the phone checks (iPhone ↔ Android over Bluetooth, three phones in a line, a pocketed iPhone relaying) are still to do | #36, #37, #45 |
| MS4: offline and online are one app | Built: one outbox, two roads and groups (MS-9), the bridge (MS-10) | #38, #39 |
| MS-14: the Mesh page in Settings | Built: the person chooses when the mesh runs (whenever Up is open stays the default), the radios and relaying; the page was checked in a browser standing in for the native shell, not on a phone | this PR |
| MS5: ready for the stores | Built: hardening (MS-11), native push and the release workflow (MS-12). Waiting on the owner: Apple and Google developer accounts, signing secrets and push keys; then the store uploads and the push to a closed app can be checked | #40, #41 |

## MS-2: the messenger as a static, offline-first bundle

`pnpm --filter @saas/web-console-next build:mobile` (with `UP_MOBILE_ENV=stage|prod`,
default `prod`) writes `apps/web-console-next/out-mobile/`: one `index.html`, one
script, one stylesheet, the crypto Worker and libsignal's WebAssembly, and the
icons. Nothing in it is fetched from a server, so it opens with no network.

- `apps/web-console-next/mobile/`: the Vite entry, the in-page router, stand-ins
  for `next/navigation` and `next/link`, and the meta-tag CSP.
- The app has the messenger's addresses (`/`, `/login`, `/onboarding`, `/join`,
  `/auth/callback`, `/w/{workspace}/…`); the console's admin pages are not in it.
- The web build is unchanged: `next build` passes, and the console's 505 unit
  tests pass with the new ones (`tests/web-console-next/src/up/mobile-bundle.test.ts`).
- Checked in a browser with every path served `index.html`, as Capacitor serves
  it: `/` goes to sign-in, and a deep link to a chat without a session goes to
  sign-in too. No console errors and no CSP violations. The signed-in flow on the
  bundle is checked on a phone in MS-3.

## MS-3: the native shells

- `apps/mobile`: Capacitor 9, app id `com.sourceplane.up`, iOS 16+ with Swift
  Package Manager, Android API 26+. `webDir` is the MS-2 bundle.
- The bundle now writes its own `/up-build.json` (HD-1), and Settings → About
  names the platform ("Up for iOS", "Up for Android", "Up for the web").
- The API edge allows `capacitor://localhost` (iOS); Android's
  `https://localhost` was already allowed.
- Icons and splash screens are drawn from the mark's geometry
  (`apps/mobile/scripts/icons.swift`; since UP-26, `scripts/icons.py`, in petrol).
- CI: `.github/workflows/mobile.yml` builds an Android debug APK and an iOS
  simulator app on every PR that touches the app or its bundle, and keeps
  both as run artifacts for 14 days.
- **Not verified here:** the airplane-mode cold start and an online
  send/receive on a physical phone. Both builds were made and the bundle was
  exercised in a browser; nobody has yet held the app on a phone.

## MS-4: mesh credentials and offline packs

- Migration `260_messaging_mesh_credentials`: one row per device, the
  credential last issued (link key, signing key id, times). The signed bytes
  are rebuilt, never stored. Swept 1 day after expiry; deleted with the account.
- `POST /v1/organizations/{org}/devices/{dev}/mesh-credential` `{ linkKey }`:
  the owner of an active device gets `{ payload, signature, claims }`, signed
  with Ed25519 over the ASCII of the base64url payload. 14 days.
- `GET /v1/organizations/{org}/mesh/offline-pack`: the signing keys, every
  active device's identity, signed and Kyber last-resort prekeys (no one-time
  key read or spent), and a signed list of devices revoked in the last 15 days.
- `MESH_SIGNING_KEY` is generated at deploy by
  `tooling/deploy/mesh-signing-key.mjs` when absent; without it both routes
  answer 503 `mesh_unavailable`.
- Audit: `mesh.credential_issued` (device), `mesh.pack_fetched` (workspace, counts only).
- Tests: `tests/messaging-worker/src/mesh.test.ts`, a row per route in the
  HD-3 authorization table and the edge's route table, the no-plaintext and
  retention tests taught the new table.

## MS-5: the mesh protocol

- `packages/crypto` gains Noise XX (`snow`, X25519 + ChaCha20-Poly1305 +
  SHA-256 only) and Ed25519 verification (`ed25519-dalek`). The module is
  rebuilt reproducibly (same sha256 twice) and grew 264 → 295 KB gzipped.
- `packages/mesh`: the packet codec and padding buckets, fragments (MTU down
  to 20), dedupe (exact set + rotating Bloom filters), daily recipient hints,
  `MeshTrust` (credential and revocation-list checks), `MeshLink` (the
  handshake and encrypted frames), `MeshNode` (links, dedupe, delivery) and
  `SimNetwork`, a virtual-clock radio network for tests.
- Tests (31, against the real WebAssembly): a 2 KB packet over a 185-byte MTU;
  a packet arriving twice delivered once; packets on the wire only in padding
  buckets; links refused for another workspace (by credential and by
  prologue), an expired, revoked, forged or stolen credential; a lost chunk
  closes the link; a stalled handshake times out.

## MS-6: the LAN transport and the first mesh chat

- `UpMesh`, an app-local Capacitor plugin on iOS (Network.framework) and
  Android (NSD + sockets): `_up-mesh._tcp` under a random instance name, TCP
  links, `length u16 | chunk` framing. Both apps build with it.
- The messenger, in the native app only: `MeshRuntime` keeps a link key, a
  credential and the offline pack (a new sealed `mesh` record in the message
  store, IndexedDB version 3), joins the mesh, and hands envelopes that
  arrive over it to the messenger as the Mailbox would. A first message's
  sender identity must match the pack's.
- `meshAwareApi`: when the server cannot be reached, the pack answers: the
  direct conversation's id (computed exactly as messaging-worker does), the
  prekey bundles (no one-time key), the device list (as a `409
  device_list_mismatch`), and the send goes over the mesh. The messenger's
  outbox, retries, receipts and ticks are unchanged.
- The chat list shows "Mesh · N nearby".
- The privacy policy names `messaging_mesh_credentials` (MS-4's table;
  LN-3's test caught it).
- Test (`tests/web-console-next/src/up/mesh-offline.test.ts`): two phones,
  every server call failing, real Noise and Ed25519 in WebAssembly, a fake
  radio: Asha starts a chat with Ben (no session, no server), it arrives,
  two ticks, Ben replies, two ticks; nothing on the radio carries the text,
  a device id or a member id in the clear.
- **Not verified here:** two physical phones on a third phone's hotspot, and
  the Wi-Fi capture the plan asks for. The test's radio check stands in for
  the capture until someone runs it on phones.

## MS-7: the Bluetooth LE transport

- One GATT service (inbox: write without response; outbox: notify; token:
  read), central and peripheral on iOS (CoreBluetooth) and Android (GATT
  server + client), no name in the advertisement, a token tie-break for one
  link per pair, MTU negotiation (Android asks for 517), flow control, and a
  `disconnect` the page calls on a link it closed.
- `packages/mesh` refuses a packet that cannot cross a link in 255 fragments
  instead of breaking the link (BLE's floor MTU is 20); tested.
- Both apps build. iOS declares the Bluetooth usage string and background
  modes; Android asks for the Bluetooth permissions when the mesh starts.
- **Not verified here:** an iPhone and an Android phone in airplane mode
  chatting over Bluetooth, and screen-off behaviour. What to expect is in
  `apps/mobile/docs/architecture.md`: on iOS the page is suspended in the
  background, so the mesh only runs in the foreground (risk MS-A).

## MS-8: relay and store-and-forward

- `MeshNode` floods packets that are not for it (`ttl − 1`, every link but
  the source), delivers to itself once, and holds packets for others in a
  `RelayStore` (12 h, 8 MB, oldest first). New links swap id lists
  (`announce` / `want`, link-local). A delivered envelope floods an `ack`; a
  phone that sees it drops its copy and will not take one again. A phone keeps
  its own sent packets too, so a recipient who arrives later still gets them.
- The simulator now models loss as a dropped connection that comes back, and
  ticks every phone every 5 s.
- Tests (`packages/mesh/test/relay.test.ts`): three phones in a line, both
  ways through B, which reads neither, and every store is empty after the
  acks; TTL 2 reaches exactly three hops; a message for a phone that turns up
  3 hours later without the sender is delivered and B's copy cleared; nothing
  is delivered after 12 hours; the byte cap drops the oldest; a 20-phone mesh
  with 10 % loss delivers every message to its phone exactly once.

## MS-9: one outbox, two roads

- When the server cannot be reached and the mesh carries a send, the
  messenger shows it sent (one tick) with the mesh's mark, and keeps the
  outbox entry, with the same ciphertexts, for the server road: the devices
  that were not nearby get it from the server when it is back. A device that
  gets it both ways gets the same ciphertext twice and libsignal drops the
  repeat, so it shows once. Online, a send the server took is also offered to
  recipient devices that are nearby right now.
- A carried entry no longer holds up the entries behind it (receipts would
  otherwise wait for the server).
- A direct conversation started offline is opened on the server by its first
  send there (the same id), under a key derived from the attempt's.
- The road mark (a small radio) on messages received or first sent over the
  mesh. Ticks from both roads merge and never go down.
- Groups: a group made online chats offline: sender-key messages and the
  pairwise distribution travel over the mesh to each member device.
- The fake server derives direct conversation ids exactly as messaging-worker
  does.
- Tests (`mesh-offline.test.ts`): offline, Asha's message reaches Ben's
  phone over the mesh; online again, the outbox delivers the same ciphertexts
  through the server, Ben's linked laptop gets it once, Ben's phone still
  shows it once, and Asha's ticks merge; a group of three chats over the mesh
  with no internet, every message on every phone, two ticks each.

## MS-10: the bridge

- `POST /v1/organizations/{org}/mesh/bridge` (messaging-worker, forwarded by
  the edge, SDK `bridgeMeshPackets`): up to 50 packets; each is accepted only
  with the sender's credential on record (with a sign key, valid when the
  packet was made), a valid Ed25519 signature over `meshEnvelopeSigningText`
  (contracts), the sender an active member of the workspace and the
  conversation on an active device, and a recipient hint that names a device
  of the conversation, which the server works out. A direct chat started
  offline is opened from its derived id. Stored once per recipient however
  many bridges hand it over. The carrier needs only to be a workspace member.
- Migration `270_messaging_mesh_sign_keys` (`sign_key` on the credential
  row); the credential request carries `signKey`.
- `packages/crypto`: Ed25519 key generation and signing (the module rebuilt
  reproducibly; 326 KB gzipped). Phones sign every envelope they put into
  the mesh; a phone with signal hands over what it has held 30 s for phones
  not nearby (every 30 s while connected), and acks what the server took.
- Metrics: `send` gains `road` (`server` / `bridge`); audit `mesh.bridged`.
- Tests: messaging-worker (`mesh-bridge.test.ts`, 8: delivered via a
  non-member carrier, an offline-started chat opened, stored once, forged /
  altered / unsigned / wrong-sender / wrong-hint / stale refused, members
  only, sign-key validation) and the route-authorization and edge route
  tables; the messenger (A offline, B bridging, D online: A's message reaches
  D, B reads nothing and holds it no longer, D's reply reaches A when A is
  next online).

## MS-11: hardening

- The threat model has a mesh section (`up-hardening/threat-model.md` §6):
  assets, actors, threats with the test that covers each, a limits table
  with the test for each limit, and five residual risks (R9–R13).
- New limits in `packages/mesh`, each tested (`limits.test.ts`): 600 packets
  a minute from one neighbour (then its link closes), a neighbour's share of
  the relay store (2 MB, its own oldest first), TTL clamped to 7, packets
  more than 10 min ahead or 12 h old dropped; daily hint rotation checked at
  the node.
- Panic wipe: three taps on the Up mark in Settings → About (no question),
  or "Wipe this device…": closes the crypto store, the message store and the
  mesh, then deletes every IndexedDB database, local and session storage and
  every cache. Tested by unit and in a real browser (reopen: no keys, no
  history, no token, not signed in).
- Battery: Android scans and advertises in low-power modes in the
  background; the budget (4 % an hour on Android, 2 % on iPhone, screen off,
  3-phone mesh) and how to measure it are in `apps/mobile/docs/runbook.md`.
- **Not done:** the battery measurement on real phones; moving the IndexedDB
  wrapping key to Keychain / Keystore (the plan's "if the spike says it is
  safe": no spike yet).

## MS-12: native push and store builds

- Native push: migration `280_messaging_native_push`, `PUT` / `DELETE
  …/devices/{dev}/native-push` (contracts, SDK, edge), and senders for APNs
  (ES256 provider token) and FCM v1 (OAuth from a service account, RS256),
  both content-free ("Up — New message"), alongside Web Push for devices
  with no open socket; gone tokens are dropped, and revocation and account
  deletion remove them. Tested with the services stubbed: tokens verify
  against their keys, payloads carry nothing, nothing is sent unconfigured.
- The app asks for notification permission after sign-in and registers its
  token (`@capacitor/push-notifications`); iOS forwards the APNs token and
  carries an `aps-environment` entitlement; Android applies Firebase only
  when a `google-services.json` is present.
- `.github/workflows/mobile-release.yml` (run by hand): a signed App Bundle
  to Play internal testing (`apps/mobile/scripts/play-upload.mjs`) and a
  signed archive to TestFlight, with Apple's and Google's own tools only;
  each job skips until its secrets exist. The Android signing path was
  checked locally with a throwaway keystore ("jar verified").
- **Not done, and cannot be from here:** an upload to TestFlight or Play,
  and a push reaching a closed app. Both need the owner's Apple and Google
  developer accounts and keys (open question MS-Q5). The epic stays open
  until they are checked.

## MS-13: the iPhone relays in the background

Risk MS-A came true as written (the page is suspended soon after Up leaves
the screen), so this is its fallback.

- `apps/mobile/ios/UpMeshCore`: a Swift package with the relaying half of
  packages/mesh: Noise XX written against the Noise spec on CryptoKit, the
  credential checks, packets and padding, fragments, dedupe (exact + Bloom),
  the relay store with MS-11's limits, announce/want and acks. It makes no
  message and opens no envelope. The app links it as a local package.
- The plugin hands the Bluetooth links to it when Up leaves the screen and
  back when Up returns; the page gives it its link key, credential and pack
  (`configureRelay`), hands over what it holds when hidden (`handoff`), and
  on return takes back what the relay held and the envelopes that arrived
  for this phone (`takeBack`), delivering each once. The panic wipe clears it.
- Checked: 8 Swift tests (`swift test`); `packages/mesh/test/native-relay.test.ts`
  links packages/mesh phones, over the WebAssembly crypto, with the Swift
  relay through its `upmesh-peer` executable: handshakes both ways round,
  A → C and C → A through it (fragmented at a 185-byte MTU), held for a phone
  that arrives later, an envelope for the iPhone kept and acked, the page's
  hand-over relayed, a revoked phone refused. The page side
  (`mesh-offline.test.ts`, MS-13) and the simulator build pass. The Swift
  tests and the interop test run in `mobile.yml`'s iOS job.
- **Not done, and cannot be from here:** a pocketed iPhone relaying between
  two phones, and the battery cost with the relay running. The steps are in
  `apps/mobile/docs/runbook.md` ("Check the background relay").

## MS-14: the Mesh page in Settings

Until now the mesh had no settings: its only trace was the "Nearby mesh" line
on the chat list. Settings now has a Mesh page (in the App group, amber), and
the mesh runs as the person set it.

- **The preference** (`lib/up/mesh/mesh-preference.ts`): when the mesh runs
  (`off`, `offline`, `always`), Wi-Fi, Bluetooth, relaying, and on iPhone the
  background relay. It is one more field of the sealed mesh record in the
  message store, so it never leaves the device and the server never learns
  it. An older store has no such field and opens with the defaults (tested);
  the stored format's version did not need to change.
- **When it runs** (`lib/up/mesh/mesh-control.ts`): `always`, the default,
  runs whenever Up is open, with a connection or without, exactly as the app
  did before MS-14; that is what makes a phone with signal a bridge and a
  relay for neighbours who have none. `offline` ("Only with no connection",
  the battery-saving choice) starts the mesh once Up has had no connection
  for 4 seconds (at once if the phone says it has no network) and stops it
  when the connection is back, after handing the server everything it still
  held for others (the bridge, with no 30 s wait); the page says that with
  signal such a phone carries nothing for people nearby. `off` never runs. A
  change on the page takes effect at once, and the choice is read at start-up.
- **Radios**: the plugin is started with only the radios left on
  (`start({ transports })`, which both native halves already took). A radio
  switched while the mesh runs ends the links and starts the plugin again on
  the new set. With both off the mesh does not run, and the page says why.
- **Permissions**: the native plugin gained `permissions()` (Bluetooth and
  local network, without asking for anything) and `openSettings()` (Up's page
  in the system's settings) on iOS and Android. iOS has no way to ask whether
  the local network is allowed: the page says so instead of guessing.
- **Relaying** (`packages/mesh`: `MeshNode`'s `relay` option, `setRelaying`,
  `heldForOthers`): off, a phone still sends, holds its own waiting messages
  and takes what is addressed to it, and neither passes on nor holds anything
  else; what it held for others is dropped (the other phones keep their
  copies). The page shows how many messages and bytes it holds for others,
  apart from its own.
- **The iPhone's background relay** is given its kit only while relaying and
  the background-relay switch are both on; switched off, it is cleared (its
  key and what it held). The Swift relay cannot receive without relaying, so
  with relaying off there is no background relay and the switch says so.
- **Offline readiness**: until when the credential is valid, when the offline
  keys were last fetched, and Refresh now (both again, whatever their age;
  it says so if the server could not be reached).
- **On the web** the page says the mesh works in the phone apps; there is
  nothing to switch.
- Screenshots from the browser test (not from phones):
  `design/ms14-settings/`.
- **Found and fixed on the way: on iOS the page never got its mesh plugin.**
  Since MS-13 `nativeMeshPlugin()` resolved with Capacitor's own plugin object
  on iOS. That object is a Proxy that answers every property with a function,
  `then` included, so the promise took it for a thenable and never settled:
  the mesh never started, native push (set up after it) never registered, and
  the panic wipe's `clearNativeRelay()` would not have returned. Android was
  not affected (it already got a plain object). The plugin is now a plain
  object on both. This was seen in the browser test below, which runs the
  same `@capacitor/core`; it has not been seen on an iPhone, because nobody
  has held the app on one.
- **Tests**: `packages/mesh/test/relay.test.ts` (the relay switch),
  `tests/web-console-next/src/up/mesh-settings.test.ts` (the preference in the
  real sealed store, the real runtime honouring it, MeshControl, the page's
  words, the plain plugin), `tests/web-console-next/e2e/mesh-settings.spec.ts`
  (the web page; and the phone's page on the real provider, runtime and
  control, with the test standing in for Capacitor's bridge and the `UpMesh`
  plugin on Android and iOS).
- **Not verified here:** anything on a phone. Nobody has real phones in this
  programme: the Swift and Java additions are compiled by `mobile.yml` and
  nothing more. Still to check on phones: the permission states each system
  reports, that "Open the system's settings" lands on Up's page, that a
  switched-off radio really goes quiet, the 4-second start when a connection
  drops on "Only with no connection", and the names of people in reach (the browser test has no second
  phone; names are covered by the unit tests only). `apps/mobile/docs/runbook.md`
  has the steps.

## Departures from the design

- **MS-14: the default is not open question MS-Q2's.** MS-Q2 proposed "on
  when the server is unreachable" as the default, and the first draft of this
  task followed it. But the app as built since MS-6 joins the mesh at every
  start and stays on it while online, and the bridge (MS-10) depends on that:
  a default of "only with no connection" would have switched bridging off for
  everyone who never opens the page. The default therefore stays "whenever Up
  is open"; "only with no connection" and "off" are the person's to choose.
- **MS-14: on iPhone, "only with no connection" is judged while Up is on
  screen.** The page is suspended off screen, so it cannot notice a
  connection going; the background relay carries on only from a mesh that was
  running when Up left the screen.
- **MS-14: stopping the mesh drops what the phone held in memory.** On the
  way out with signal it bridges what it can first; what the server will not
  take yet is left to the other phones that hold copies.

- **MS-13: the relay's rules exist twice**, in TypeScript (the page) and
  Swift (the iPhone in the background), against design decision 1 (every
  rule in packages/mesh). Running the WebAssembly mesh in a native
  JavaScript runtime in the background was the alternative; iOS gives a
  suspended app no JavaScript engine of its own to keep running, and a
  second copy is smaller than a second runtime. The interop test holds the
  two to the same wire.
- **MS-13: the relay is in memory only and ends with the app.** It is not
  persisted or relaunched by Bluetooth state restoration: keeping the link
  key outside the sealed store would need a Keychain copy, and a phone that
  iOS has ended relays again when Up is next opened.

- **MS-12: store builds are a hand-run GitHub workflow, not Orun lanes in
  `intent.yaml`** (the plan said lanes): they deploy to the stores, not to a
  workspace environment, and run only when the owner chooses to ship a
  build.

- **MS-10: the sender signs with an Ed25519 key registered with its mesh
  credential, not with its libsignal identity key (XEdDSA).** A Worker can
  verify Ed25519 with WebCrypto; XEdDSA would need a hand-written curve
  conversion on the server. The key is as bound to the device as the
  identity key is (only the device's owner can register it).
- **MS-10: one signature per envelope, not over "the envelope set"**: a bridge
  usually holds only some of a send's envelopes (the ones whose phones were
  not nearby), so each must stand alone.
- **MS-10: no "device list mismatch" goes back over the mesh** (design §8):
  a bridged envelope is delivered to the one device its hint names; the
  sender's own outbox still owes the server the full send and settles the
  device list when it is online.

- **MS-9: group messages cross the mesh as one packet per member device**,
  not one broadcast packet (design §7). A broadcast would reach phones that
  are not in the group and make them try; per-device packets are simpler and
  exact, at the cost of N copies of the ciphertext on the air.
- **MS-9: groups cannot be made or changed offline**, as risk MS-F already
  said: creating one needs the server's id.

- **MS-6: a message the mesh carried is not also sent to the server** when it
  comes back: the recipient's other devices and the sender's own see it only
  once the bridge (MS-10) or "one outbox, two roads" (MS-9) land.
  Superseded: since MS-9 the outbox keeps a mesh-carried message for the
  server road, and since MS-10 any phone with signal bridges it.
- **MS-6: the plugin lives in the app's own native projects**, not a separate
  `@up/capacitor-mesh` package: one app uses it, and a package would add a
  build step for nothing. Its JS interface is `src/lib/up/mesh/plugin.ts`.

- **MS-3: `apps/mobile` has no `component.yaml`.** It deploys nothing, and an
  Orun component without a deploy target would only add an empty lane; its
  builds run as plain Actions (`mobile.yml`), like the messenger's e2e suite.
- **MS-3: Swift Package Manager, not CocoaPods**, for the iOS shell
  (Capacitor 9's default; no Ruby toolchain on CI or laptops).

- **MS-5: Ed25519 verification is in the WebAssembly module**, not WebCrypto
  (the design left it unsaid): the iOS 16 WebView has no Ed25519.
- **MS-5: a link that drops a chunk closes** instead of retrying: Noise
  transport nonces must arrive in order, and the radios' own links are
  reliable, so a gap means a fault; the phones relink.

- **design §3: no separate signing-keys route.** The signing keys travel in
  the offline pack (and every credential names its key id), so
  `GET /v1/mesh/signing-keys` was not built. The pack is the one thing a phone
  fetches to go offline.
- **design §5: no names or avatars in the offline pack.** The app already
  keeps the workspace's people directory; the pack carries keys only.

None yet.

- **design §2: Vite, not Next's static export.** Capacitor serves the same
  `index.html` for every extension-less path, and Next's export is one HTML
  file per route whose client router fetches a per-route payload. So the app
  bundle is a true single-page build: Vite bundles the same components, and
  `mobile/next-navigation.ts` and `mobile/next-link.tsx` stand in for Next's
  router (aliased at build time). This is the fallback risk MS-B named.
- **design §2: no script hashes needed.** The bundle has no inline script, so
  its policy is `script-src 'self' 'wasm-unsafe-eval'`. Run-time `<style>`
  elements (the dialogs' scroll lock) carry a per-build style nonce; it unlocks
  styles only, never scripts.
