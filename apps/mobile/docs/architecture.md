# mobile: architecture

```
apps/web-console-next ── build:mobile (Vite) ──► out-mobile/ ── cap sync ──► ios/, android/
                                                  index.html, assets/, sw.js, up-build.json
```

- **No server in the app.** `out-mobile/` is a single-page bundle with its own
  router (MS-2). Capacitor serves `index.html` for every path, so deep links
  resolve in the page.
- **CSP.** A meta-tag policy written at build time (`mobile/csp.ts`): scripts
  only from the bundle (plus `wasm-unsafe-eval` for the crypto module), styles
  by a build nonce, connections only to the API edge and its socket.
- **Build provenance.** The bundle's build writes `/up-build.json` (HD-1), so
  Settings → About on the phone checks the scripts it loaded against it and
  shows the digest, and names the platform (`src/lib/up/platform.ts`).
- **Icons and splash** are drawn from the mark's geometry, on Up's petrol
  accent (`#0A6E75`), by `scripts/icons.py` (UP-26; Python with Pillow, so it
  runs anywhere). It also draws the web app's icons in
  `apps/web-console-next/public/icons`. Run it only when the mark or the
  accent changes; the PNGs are committed.
- **Generated, not committed:** `ios/App/App/public`, Android's
  `assets/public`, the Capacitor config copies, and the SPM symlinks; `cap
  sync` writes them.

## The mesh plugin (`UpMesh`, up-mesh MS-6)

App-local Capacitor plugin, registered by the app itself (iOS:
`UpBridgeViewController` in `UpMeshPlugin.swift`; Android: `MainActivity`
registers `mesh/UpMeshPlugin.java`). It moves bytes and reports peers; every
rule is in `packages/mesh`, in the page (design decision 1).

| JS | |
|---|---|
| `start()`, `stop()` | advertise and browse; drop every link |
| `send({ peer, data })` | one chunk (base64) to one peer, at most the peer's MTU |
| `peerUp { peer, initiator, mtu, transport }` | a connection is up; `initiator` starts the Noise handshake |
| `peerDown { peer }`, `frame { peer, data }` | |

**LAN transport.** Bonjour / NSD service `_up-mesh._tcp`, advertised under a
random `up-<16 hex>` instance name, new at every start (never a device or
user id). Of two phones that see each other, the one whose name sorts lower
dials; each chunk on the TCP stream is `length u16 | chunk`, MTU 8192.
iOS declares `NSLocalNetworkUsageDescription` and `NSBonjourServices`;
Android holds a Wi-Fi multicast lock while the mesh is on.

**Bluetooth LE transport (MS-7)** (`BleTransport.swift`,
`mesh/BleTransport.java`). One GATT service, `8a3e0001-5c6b-4f1e-9d2a-7c1b3e5f0a01`:

| Characteristic | | |
|---|---|---|
| `…0002` inbox | write without response | central → peripheral |
| `…0003` outbox | notify | peripheral → central |
| `…0004` token | read | 8 random bytes, new at every start |

Every phone advertises the service (no name in the advertisement) and scans
for it. A central reads the other side's token; the side with the lower token
keeps the link and starts the handshake, the other lets go (and tries again
after 20 s if nobody came). Android asks for an ATT MTU of 517; iOS uses what
it negotiates. The link's MTU is the maximum write (central) or update
(peripheral) length; the page fragments to it. Writes and notifications are
flow-controlled (iOS: `canSendWriteWithoutResponse` / `updateValue`; Android:
one GATT operation at a time). `disconnect({ peer })` drops a link the page
refused.

Microphone (voice notes, and calls since up-calls CL-2): iOS
`NSMicrophoneUsageDescription`; Android `RECORD_AUDIO` and
`MODIFY_AUDIO_SETTINGS`, which the web view needs to capture sound for a
call. Camera (photos and linking codes since HD-10, video calls since up-calls CL-3): iOS
`NSCameraUsageDescription`, Android `CAMERA`, with the camera features marked
not required so a phone without one can install Up. The page asks through
`getUserMedia`; the system's prompt appears the first time the person
records, calls or turns video on. Not checked on a phone.

Calls that ring a closed app (up-calls CL-4): the `UpCalls` plugin. On iOS
`UpCallCenter` (PushKit and CallKit, `UpCallsPlugin.swift`) is started by
`AppDelegate`, because a call push can start the app with no page. On Android
`UpMessagingService` replaces Capacitor's messaging service in the manifest
(it passes everything but `up=call` on to it) and `UpCallCenter` holds the one
self-managed telecom call. Both pass the person's presses to the page and
hold no rule and no key; the page is `lib/up/calls/native.ts`. Android asks
for `MANAGE_OWN_CALLS`, `USE_FULL_SCREEN_INTENT` and `POST_NOTIFICATIONS`;
iOS has the `voip` background mode. Not run on a phone; see the runbook.

Permissions: iOS `NSBluetoothAlwaysUsageDescription` and the
`bluetooth-central` / `bluetooth-peripheral` background modes; Android 12+
`BLUETOOTH_SCAN` (never for location), `BLUETOOTH_CONNECT`,
`BLUETOOTH_ADVERTISE`, asked for when the mesh starts; Android 11 and older,
location.

Location (up-actions AC-8): Android declares `ACCESS_COARSE_LOCATION` and
`ACCESS_FINE_LOCATION` on every version (the second used to stop at Android
11, where the mesh's scan needs it) and no background location; iOS
declares `NSLocationWhenInUseUsageDescription`. The system asks the first
time the person presses "Use my location" in a chat's attach menu, and Up
reads one point then: there is no live or background location. Not checked
on a phone.

Settings → Mesh (up-mesh MS-14) reads what the system allows through the
plugin's `permissions()` (`{ bluetooth, localNetwork }`, each `granted`,
`denied`, `prompt`, `unsupported` or `unknown`; it never raises a prompt) and
sends the person to Up's page in the system's settings with `openSettings()`.
iOS has no way to ask about the local network, so it answers `unknown`;
Android needs no runtime permission for it. The page starts the plugin with
only the radios the person left on (`start({ transports })`).

### With the screen off (expected; not yet measured on phones)

| | iOS | Android |
|---|---|---|
| Existing links | the page's end when Up leaves the screen; the relay's are made anew | kept while the process lives |
| Advertising | continues, but the service moves to the "overflow" area: only iPhones scanning for it can see it | continues |
| Scanning | continues, slower, duplicates coalesced | continues; batched by the system under Doze |
| Who runs the mesh | the native relay (MS-13): the page is suspended after ~30 s | the page, until Doze or the system stops the process |
| Local network | off (iOS suspends it) | on while the process lives |

## The background relay on iOS (up-mesh MS-13)

iOS suspends the page soon after Up leaves the screen, so the rules in
packages/mesh stop running. `ios/UpMeshCore` is a Swift package with the
relaying half of packages/mesh: the Noise XX link with its credentials
(CryptoKit: X25519, ChaCha20-Poly1305, SHA-256, Ed25519), packets and
padding, fragments, dedupe, the relay store with its limits, announce/want
and acks. It never makes a message and opens no envelope; it holds no Signal
key.

```
 Up on screen                      Up off screen
 page (packages/mesh) ── links     MeshRelay (Swift) ── links
        ▲   configureRelay(kit)          │ held packets, envelopes for this phone
        │   handoff(held) on hide        ▼
        └──── takeBack() after "relayEnded" when Up returns
```

- `configureRelay(kit)`: the page gives the plugin its link private key, its
  credential and the pack's signing keys and revocation list, when the mesh
  starts and after each refresh. Kept in memory only.
- When Up leaves the screen (`didEnterBackground`), the plugin ends every
  link the page had and turns the local network off; each Bluetooth link
  made from then on is the relay's. Ending a link where this phone is the
  peripheral (it cannot drop a central) is done by sending the one frame no
  link accepts, `0x00 0x01`: the other phone's link closes and it reconnects.
- `handoff`: when the page is hidden it hands over what it holds for others,
  so the relay offers it to phones it meets.
- An envelope for this phone is kept for the page (512 at most) and acked,
  and a content-free local notification ("Up — New message nearby", once a
  minute at most) is shown if notifications are allowed.
- When Up returns (`willEnterForeground`) the relay's links end, the local
  network comes back, and the plugin emits `relayEnded`. The page calls
  `takeBack()`: it holds the relay's packets for others as its own, and
  delivers each envelope that arrived, once, exactly as one from a link.
- The panic wipe calls `clearRelay()`: the key, the credential and
  everything held are forgotten.

If iOS ends the app altogether (memory pressure, or a swipe-up), the relay
ends with it; it is not relaunched for Bluetooth (no state restoration).

Tests: `swift test --package-path ios/UpMeshCore` (the core alone), and
`packages/mesh/test/native-relay.test.ts`, which links packages/mesh phones
with the relay through its `upmesh-peer` executable (both run on a Mac, in
`mobile.yml`'s iOS job).

Push (MS-12) comes next.
