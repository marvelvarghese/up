# up-mesh: implementation plan

One milestone in flight at a time. Each rung leaves Up coherent: the app
works online before it works offline, one room before many hops, one-to-one
before groups, and the mesh is closed before it is shipped.

**Sequencing.** MS-2 → MS-3 (the shell needs the static bundle). MS-4 and
MS-5 are independent and can run in parallel; MS-6 needs both. MS-7 needs
MS-6 (the plugin interface and the first transport). MS-8 needs MS-5 and is
best proven on BLE, so it follows MS-7. MS-9 needs MS-8. MS-10 needs MS-9
and MS-4. MS-11 and MS-12 close the epic; MS-12 needs the owner's store
accounts and can start as soon as MS-3 lands.

## MS0: the spec (MS-1)

**Done when**
- this directory and `tasks/MS-1..MS-12.TaskContract.yaml` are on `main`
- the owner has answered or accepted the defaults in `risks-and-open-questions.md`

## MS1: Up in your pocket (MS-2, MS-3)

**MS-2: the messenger as a static, offline-first bundle.**
`apps/web-console-next` gains `build:mobile`: `output: "export"` for the
messenger routes, client routing for dynamic segments, a hash-based CSP in a
meta tag, and an API base URL baked per flavour. No change to the web build.

**MS-3: `apps/mobile`.** Capacitor 7 project with iOS and Android, a
`component.yaml` with a verify lane that builds a debug APK and an iOS
simulator app in CI, app icons from Up's mark, deep links for `/join`.

**Done when**
- the web build and its Playwright suite are unchanged and green
- CI produces an Android debug APK and an iOS simulator build on every PR that touches them
- on a real phone in airplane mode, a cold start opens the chat list and an old conversation's history
- back online, the app signs in, sends and receives, shows ticks and safety numbers, exactly as the web does
- Settings → About shows the build hash and says "Up for iOS" / "Up for Android"

## MS2: no internet, same room (MS-4, MS-5, MS-6)

**MS-4: mesh credentials and offline packs.** Migration adds
`mesh_credential` (issued, expires, revoked) to `messaging-worker`'s tables;
the four read/issue routes of design §3 except the bridge; `MESH_SIGNING_KEY`
generated at bootstrap per environment; audit events; retention row;
contracts and SDK types; an authorization test per route (HD-3's rule).

**MS-5: `packages/mesh`.** The packet codec, fragmenter, dedupe, padding,
the link state machine over a Noise XX handshake implemented in
`packages/crypto` (Rust `snow`, exported to WebAssembly), credential
verification, and a simulated radio network for tests (topology, loss, MTU,
latency). No native code.

**MS-6: the LAN transport and the first mesh chat.** The `@up/capacitor-mesh`
plugin with its interface and the LAN transport: mDNS / NSD discovery of
`_up-mesh._tcp` and TCP links. The messenger turns the mesh on, delivers
one-to-one envelopes that arrive over it, and shows the mesh pill.

**Done when**
- `packages/mesh` tests prove: a credential from another workspace, an expired one or a revoked one is refused at the handshake; a packet is delivered once though it arrives twice; a 2 KB packet crosses a 185-byte MTU link
- a phone with an offline pack and no session with a member can start a conversation with them offline
- two phones joined to a third phone's hotspot with mobile data off exchange messages both ways, with two ticks
- a packet captured on the Wi-Fi shows no plaintext and no device id (documented capture in the PR)

## MS3: Bluetooth and hops (MS-7, MS-8)

**MS-7: the BLE transport.** One GATT service, central and peripheral on
both platforms, MTU negotiation, write-without-response with flow control,
reconnection, and the platform permissions and background modes.

**MS-8: relay and store-and-forward.** TTL flooding, the relay store with
its limits, `id`-list exchange on a new link, acks travelling back.

**Done when**
- an iPhone and an Android phone in airplane mode with Bluetooth on chat directly
- three phones in a line (A and C out of each other's range, checked by first sending A→C with B off) deliver A→C and C→A through B
- a message sent while C is away is delivered when C comes back within 12 hours, without A being present
- the simulated network test shows a 20-phone mesh with 10 % loss delivers every message once and stops relaying when TTL reaches 0

**MS-13 (added after MS-12): the iPhone relays in the background.** Risk
MS-A came true as written: iOS suspends the page soon after Up leaves the
screen, so an iPhone relayed only while Up was open. MS-13 is the fallback
the risk named: a Swift copy of the relay (link, packet, fragments, dedupe,
store, acks) in `apps/mobile/ios/UpMeshCore`. While Up is on screen the page
runs the mesh as before; when it leaves, the plugin closes the page's
Bluetooth links and the native relay takes the next ones, with the link key,
credential and pack the page gave it. Packets stay opaque to it: it holds no
Signal key and opens no envelope. When Up returns the page takes back what
the relay held for others and the envelopes that arrived for this phone.

## MS4: offline and online are one app (MS-9, MS-10)

**MS-9: one outbox, two roads.** The dispatcher of design §7, merged ticks,
the road mark on messages, group sender-key messages over the mesh.

**MS-10: the bridge.** `POST …/mesh/bridge` with the sender-signature check,
the bridging rule on phones, metrics labelled by road.

**Done when**
- a message sent once while flipping between online and offline appears exactly once on every recipient device
- a group of three chats over the mesh with no internet
- with A and B offline in a mesh and D online elsewhere: when B gets signal, A's queued message reaches D, and D's reply reaches A when A is next online
- the bridge route refuses an envelope whose signature or credential is not the sender's, and a bridge that is not a member of the conversation can still carry (it never needs to read)

## MS5: ready for the stores (MS-11, MS-12)

**MS-11: hardening.** The mesh section of `up-hardening/threat-model.md`;
per-peer rate limits and relay-store caps with tests; recipient-hint rotation
verified; panic wipe (triple-tap the app's mark: wipe keys, history, packs,
credentials, then exit); battery budget measured (scan duty cycle) and
documented; the IndexedDB wrapping key moved to Keychain / Keystore if the
spike says it is safe.

**MS-12: push and store builds.** APNs and FCM through Capacitor push and a
`notifications` path in `messaging-worker` alongside Web Push; signed
release builds; TestFlight and Play internal testing lanes in `intent.yaml`.

**Done when**
- the threat model's mesh section is merged and every limit it names has a test
- an hour in a 3-phone mesh with the screen off costs under the budget the PR states, measured on one iPhone and one Android
- panic wipe leaves nothing readable, checked by reopening the app
- the app is installable from TestFlight and Play internal testing, and a closed app gets a content-free push
- `IMPLEMENTATION-STATUS.md` has a row per milestone and the epic is marked completed
