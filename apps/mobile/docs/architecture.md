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
- **Icons and splash** are drawn from the mark's geometry by
  `scripts/icons.swift` (run it only when the mark changes; the PNGs are
  committed).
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

Permissions: iOS `NSBluetoothAlwaysUsageDescription` and the
`bluetooth-central` / `bluetooth-peripheral` background modes; Android 12+
`BLUETOOTH_SCAN` (never for location), `BLUETOOTH_CONNECT`,
`BLUETOOTH_ADVERTISE`, asked for when the mesh starts; Android 11 and older,
location.

### With the screen off (expected; not yet measured on phones)

| | iOS | Android |
|---|---|---|
| Existing links | kept by the system | kept while the process lives |
| Advertising | continues, but the service moves to the "overflow" area: only iPhones scanning for it can see it | continues |
| Scanning | continues, slower, duplicates coalesced | continues; batched by the system under Doze |
| The page (packages/mesh) | suspended after ~30 s in the background: no handshakes, no relaying | runs until Doze or the system stops the process |

So on iOS the mesh is a foreground thing today: relaying in the background
needs the rules moved into native code (risk MS-A's fallback), and on
Android a foreground service would keep it alive (MS-11, battery).

Push (MS-12) comes next.
